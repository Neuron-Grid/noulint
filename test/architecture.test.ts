import { expect, test } from "bun:test";
import {
    mkdtempSync,
    readdirSync,
    readFileSync,
    rmSync,
    writeFileSync,
} from "node:fs";
import { builtinModules } from "node:module";
import { tmpdir } from "node:os";
import { relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { collectReviewInput } from "@/src/adapters/source.ts";
import {
    parseSourceFacts,
    type SourceFacts,
} from "@/test/architecture-parser.ts";

type Domain = { id: string; owns: string[]; talksTo: string[] };
type DomainMap = { version: 1; domains: Domain[] };
const permittedDependencies: Record<string, string[]> = {
    "public-api": ["audit", "config", "review"],
    cli: ["audit", "config", "reporting", "review"],
    config: [],
    git: [],
    audit: [],
    engine: ["audit", "shared"],
    adapters: ["audit", "config", "engine", "git", "shared"],
    reporting: ["audit", "engine"],
    review: ["adapters", "audit", "config", "engine", "reporting"],
    type: [
        "adapters",
        "audit",
        "cli",
        "config",
        "engine",
        "git",
        "reporting",
        "review",
    ],
    shared: [],
};
const expectedOwnership = Object.fromEntries([
    ["public-api", ["src/index.ts"]],
    ...Object.keys(permittedDependencies)
        .filter((domain) => domain !== "public-api")
        .map((domain) => [domain, [`src/${domain}`]]),
]);

const root = resolve(import.meta.dir, "..");
const nodeBuiltinModules = new Set(
    builtinModules.map((module) => module.replace(/^node:/, "")),
);

const sourceFiles = (directory: string): string[] =>
    readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
        const path = resolve(directory, entry.name);
        return entry.isDirectory()
            ? sourceFiles(path)
            : entry.name.endsWith(".ts")
              ? [path]
              : [];
    });

const parseSources = (files: Map<string, string>) => {
    // Isolate compiler callbacks from synchronous work in concurrent test files.
    const result = Bun.spawnSync(
        [
            process.execPath,
            "--no-env-file",
            resolve(import.meta.dir, "architecture-parser.ts"),
        ],
        {
            cwd: root,
            stdin: new TextEncoder().encode(JSON.stringify([...files])),
            stdout: "pipe",
            stderr: "pipe",
            timeout: 5_000,
        },
    );
    if (result.exitCode !== 0) {
        throw new Error(
            new TextDecoder().decode(result.stderr) ||
                "Architecture parser failed",
        );
    }
    const facts = parseSourceFacts(new TextDecoder().decode(result.stdout));
    if (
        facts.length !== files.size ||
        new Set(facts.map(({ file }) => file)).size !== files.size ||
        facts.some(({ file }) => !files.has(file))
    ) {
        throw new Error("Architecture parser source membership mismatch");
    }
    return facts;
};

const parseSource = (text: string) => {
    const [parsed] = parseSources(
        new Map([[resolve(root, "architecture-input.ts"), text]]),
    );
    if (parsed === undefined) throw new Error("Architecture source is missing");
    return parsed;
};

const forbiddenGlobals = (source: SourceFacts, domainId: string) =>
    domainId === "audit" || domainId === "engine" ? source.globals : [];

const ownerFor = (file: string, domains: Domain[]) => {
    const path = relative(root, file).split("\\").join("/");
    const owners = domains.filter(({ owns }) =>
        owns.some((owned) => path === owned || path.startsWith(`${owned}/`)),
    );
    return owners.length === 1 ? owners[0] : undefined;
};

const cyclesIn = (graph: Map<string, string[]>) => {
    const cycles: string[][] = [];
    const completed = new Set<string>();
    const active: string[] = [];
    const visit = (file: string) => {
        const repeated = active.indexOf(file);
        if (repeated >= 0) {
            cycles.push([...active.slice(repeated), file]);
            return;
        }
        if (completed.has(file)) return;
        active.push(file);
        for (const dependency of graph.get(file) ?? []) visit(dependency);
        active.pop();
        completed.add(file);
    };
    for (const file of graph.keys()) visit(file);
    return cycles;
};

const reportResolvedDependency = (
    file: string,
    target: string,
    owner: Domain,
    domains: Domain[],
) => {
    const targetOwner = ownerFor(target, domains);
    if (targetOwner === undefined) {
        return `${relative(root, target)} must have exactly one owner`;
    }
    const targetPath = relative(root, target).split("\\").join("/");
    if (
        owner.id === "adapters" &&
        targetOwner.id === "engine" &&
        !targetPath.startsWith("src/engine/ports/")
    ) {
        return `adapters may depend on engine only through ports (${relative(root, file)} -> ${targetPath})`;
    }
    if (
        owner.id !== targetOwner.id &&
        !owner.talksTo.includes(targetOwner.id)
    ) {
        return `${owner.id} cannot depend on ${targetOwner.id} (${relative(root, file)} -> ${relative(root, target)})`;
    }
    return undefined;
};

const coreModuleFailure = ({
    specifier,
    target,
}: SourceFacts["dependencies"][number]) => {
    if (
        ["node:crypto", "crypto", "node:path/posix", "path/posix"].includes(
            specifier,
        )
    )
        return undefined;
    if (
        target !== undefined &&
        relative(root, target).replaceAll("\\", "/").startsWith("src/")
    )
        return undefined;
    const builtin =
        specifier.startsWith("bun:") ||
        specifier.startsWith("node:") ||
        nodeBuiltinModules.has(specifier);
    return builtin
        ? `imports forbidden I/O module ${specifier}`
        : `has unverified external dependency ${specifier}`;
};

const inspectSourceFile = (
    file: string,
    domains: Domain[],
    source: SourceFacts,
) => {
    const errors: string[] = [];
    const dependencies: string[] = [];
    const owner = ownerFor(file, domains);
    if (owner === undefined) {
        errors.push(`${relative(root, file)} must have exactly one owner`);
        return { dependencies, errors };
    }

    const dependencyResult = inspectDependencies(file, owner, domains, source);
    dependencies.push(...dependencyResult.dependencies);
    errors.push(...dependencyResult.errors);
    errors.push(
        ...forbiddenGlobals(source, owner.id).map(
            (violation) =>
                `${owner.id} uses forbidden global ${violation} (${relative(root, file)})`,
        ),
    );
    return { dependencies, errors };
};

const inspectDependencies = (
    file: string,
    owner: Domain,
    domains: Domain[],
    source: SourceFacts,
) => {
    const dependencies: string[] = [];
    const errors = source.unresolved.map(
        (specifier) =>
            `${relative(root, file)} cannot resolve internal dependency ${specifier}`,
    );
    errors.push(
        ...source.dynamic.map(
            (dependency) => `${relative(root, file)} has ${dependency}`,
        ),
    );
    for (const { target } of source.dependencies) {
        if (
            target === undefined ||
            !relative(root, target).replaceAll("\\", "/").startsWith("src/")
        )
            continue;
        dependencies.push(target);
        const error = reportResolvedDependency(file, target, owner, domains);
        if (error !== undefined) errors.push(error);
    }
    if (owner.id === "audit" || owner.id === "engine") {
        errors.push(
            ...source.dependencies
                .filter(
                    ({ specifier }) => !source.unresolved.includes(specifier),
                )
                .flatMap((dependency) => {
                    const failure = coreModuleFailure(dependency);
                    return failure === undefined
                        ? []
                        : [`${owner.id} ${failure} (${relative(root, file)})`];
                }),
        );
    }
    return { dependencies, errors };
};

const architectureErrors = (sources: SourceFacts[], domains: Domain[]) => {
    const graph = new Map<string, string[]>();
    const errors: string[] = [];
    for (const source of sources) {
        const { file } = source;
        const result = inspectSourceFile(file, domains, source);
        graph.set(file, result.dependencies);
        errors.push(...result.errors);
    }
    errors.push(...dependencyCycleErrors(graph, domains));
    return errors;
};

const dependencyCycleErrors = (
    graph: Map<string, string[]>,
    domains: Domain[],
) => {
    const domainGraph = new Map(domains.map(({ id }) => [id, [] as string[]]));
    for (const [file, targets] of graph) {
        const owner = ownerFor(file, domains);
        if (owner === undefined) continue;
        for (const targetFile of targets) {
            const target = ownerFor(targetFile, domains);
            if (target !== undefined && target.id !== owner.id)
                domainGraph.get(owner.id)?.push(target.id);
        }
    }
    return [
        ...cyclesIn(graph).map(
            (cycle) =>
                `source dependency cycle: ${cycle.map((file) => relative(root, file)).join(" -> ")}`,
        ),
        ...cyclesIn(domainGraph).map(
            (cycle) => `domain dependency cycle: ${cycle.join(" -> ")}`,
        ),
    ];
};

const readDomainMap = (): DomainMap =>
    parseDomainMap(
        JSON.parse(
            readFileSync(resolve(root, ".agent/domain-map.json"), "utf8"),
        ),
    );

const isDomain = (value: unknown): value is Domain => {
    if (typeof value !== "object" || value === null) return false;
    return (
        "id" in value &&
        typeof value.id === "string" &&
        "owns" in value &&
        Array.isArray(value.owns) &&
        value.owns.every((path) => typeof path === "string") &&
        "talksTo" in value &&
        Array.isArray(value.talksTo) &&
        value.talksTo.every((id) => typeof id === "string")
    );
};

const parseDomainMap = (value: unknown): DomainMap => {
    if (
        typeof value !== "object" ||
        value === null ||
        !("version" in value) ||
        value.version !== 1 ||
        !("domains" in value) ||
        !Array.isArray(value.domains) ||
        !value.domains.every(isDomain)
    ) {
        throw new Error("Invalid .agent/domain-map.json");
    }
    return { version: 1, domains: value.domains };
};

test("every production source is included in the repository self-audit", () => {
    const input = collectReviewInput(root, "project", {
        completeContext: true,
    });
    const included = new Set(
        input.reviewablePaths.map((path) => resolve(root, path)),
    );
    expect(
        sourceFiles(resolve(root, "src"))
            .filter((path) => !included.has(path))
            .map((path) => relative(root, path)),
    ).toEqual([]);
});

test("domain map owns every source file and permits all direct dependencies", () => {
    const map = readDomainMap();
    const files = sourceFiles(resolve(root, "src"));
    const sources = parseSources(
        new Map(files.map((file) => [file, readFileSync(file, "utf8")])),
    );
    expect(map.version).toBe(1);
    expect(new Set(map.domains.map(({ id }) => id)).size).toBe(
        map.domains.length,
    );
    expect(
        Object.fromEntries(map.domains.map(({ id, talksTo }) => [id, talksTo])),
    ).toEqual(permittedDependencies);
    expect(
        Object.fromEntries(map.domains.map(({ id, owns }) => [id, owns])),
    ).toEqual(expectedOwnership);
    expect(architectureErrors(sources, map.domains)).toEqual([]);
});

test.each([
    { text: "export const value = 1;", errors: [] },
    {
        text: 'import { readFileSync } from "node:fs";',
        errors: [
            "audit imports forbidden I/O module node:fs (src/audit/inspection-fixture.ts)",
        ],
    },
    {
        text: 'import { spawn } from "child_process";',
        errors: [
            "audit imports forbidden I/O module child_process (src/audit/inspection-fixture.ts)",
        ],
    },
])(
    "source inspection uses supplied text without reading a file: %j",
    ({ text, errors }) => {
        const file = resolve(root, "src/audit/inspection-fixture.ts");
        expect(
            inspectSourceFile(
                file,
                [{ id: "audit", owns: ["src/audit"], talksTo: [] }],
                parseSource(text),
            ),
        ).toEqual({ dependencies: [], errors: [...errors] });
    },
);

test("dependency inspection recognizes real edges and ignores comments and string contents", () => {
    const fixture = `
        // import "./comment.ts";
        const note = "require('./string.ts')";
        import type { Model } from "./model.ts";
        export type { Shape } from "../shared/shape.ts";
        const lazy = import("./lazy.ts");
        const legacy = require("./legacy.ts");
        const text = "process.env.SECRET";
        const pattern = /[?#]/u;
    `;
    const source = parseSource(fixture);
    expect(source.modules).toEqual([
        "./model.ts",
        "../shared/shape.ts",
        "./lazy.ts",
        "./legacy.ts",
    ]);
    expect(forbiddenGlobals(source, "audit")).toEqual([]);
});

test("dependency inspection handles side-effect imports, re-exports, and ignores member calls", () => {
    const fixture = `
        import "node:fs";
        export { value } from "./value.ts";
        import legacy = require("./legacy.ts");
        type Model = import("./model.ts").Model;
        const constructed = new require("./constructed.ts");
        object.import("./member-import.ts");
        object.require("./member-require.ts");
        object?.require("./optional-member.ts");
    `;
    expect(parseSource(fixture).modules).toEqual([
        "node:fs",
        "./value.ts",
        "./legacy.ts",
        "./model.ts",
        "./constructed.ts",
    ]);
});

test("empty named imports retain their runtime module edge", () => {
    const files = new Map([
        [
            resolve(root, "src/engine/entry.ts"),
            'import {} from "../audit/value.ts"; export {} from "../audit/value.ts";',
        ],
        [resolve(root, "src/audit/value.ts"), "export const value = 1;"],
    ]);
    const entry = parseSources(files).find(({ file }) =>
        file.endsWith("entry.ts"),
    );
    expect(
        entry?.dependencies.map(({ kind, target }) => ({ kind, target })),
    ).toEqual([
        { kind: "runtime", target: resolve(root, "src/audit/value.ts") },
        { kind: "runtime", target: resolve(root, "src/audit/value.ts") },
    ]);
});

test("TypeScript resolution preserves source casing through aliases and type-only edges", () => {
    const files = new Map([
        [
            resolve(root, "src/engine/entry.ts"),
            [
                'import type DefaultValue from "@/src/audit/Value.ts";',
                'import type * as ValueNamespace from "@/src/audit/Value.ts";',
                'import implementation = require("../audit/Value.ts");',
                'const runtime = require("../audit/Value.ts");',
                'const lazy = import("../audit/Value.ts");',
            ].join("\n"),
        ],
        [
            resolve(root, "src/audit/Value.ts"),
            "export type Value = string; export default 1;",
        ],
    ]);
    const entry = parseSources(files).find(({ file }) =>
        file.endsWith("entry.ts"),
    );
    expect(entry?.dependencies).toEqual([
        {
            specifier: "@/src/audit/Value.ts",
            target: resolve(root, "src/audit/Value.ts"),
            kind: "type-only",
        },
        {
            specifier: "@/src/audit/Value.ts",
            target: resolve(root, "src/audit/Value.ts"),
            kind: "type-only",
        },
        {
            specifier: "../audit/Value.ts",
            target: resolve(root, "src/audit/Value.ts"),
            kind: "runtime",
        },
        {
            specifier: "../audit/Value.ts",
            target: resolve(root, "src/audit/Value.ts"),
            kind: "runtime",
        },
        {
            specifier: "../audit/Value.ts",
            target: resolve(root, "src/audit/Value.ts"),
            kind: "runtime",
        },
    ]);
});

const fixtureProjectSnapshot = (
    projectRoot: string,
    caseSensitiveFileNames: boolean,
) => ({
    root: projectRoot,
    caseSensitiveFileNames,
    tsconfigText: JSON.stringify({
        compilerOptions: {
            paths: { "@/*": ["./*"] },
            module: "Preserve",
            moduleResolution: "bundler",
            allowImportingTsExtensions: true,
        },
    }),
    packageJsonText: JSON.stringify({ type: "module" }),
});

test("parser resolution uses the supplied project snapshot rather than ambient configuration", () => {
    const projectRoot = mkdtempSync(
        resolve(tmpdir(), "noulint-architecture-config-"),
    );
    const entry = resolve(projectRoot, "entry.ts");
    const value = resolve(projectRoot, "value.ts");
    try {
        writeFileSync(
            resolve(projectRoot, "tsconfig.json"),
            "invalid live config",
        );
        writeFileSync(
            resolve(projectRoot, "package.json"),
            "invalid live package",
        );
        const parser = pathToFileURL(
            resolve(import.meta.dir, "architecture-parser.ts"),
        ).href;
        const result = Bun.spawnSync(
            [
                process.execPath,
                "--no-env-file",
                "-e",
                `import { parseSources } from ${JSON.stringify(parser)};
const input = JSON.parse(await Bun.stdin.text());
console.log(JSON.stringify(await parseSources(new Map(input.files), input.project)));`,
            ],
            {
                cwd: root,
                stdin: new TextEncoder().encode(
                    JSON.stringify({
                        files: [
                            [
                                entry,
                                'import { value } from "@/value.ts"; export { value };',
                            ],
                            [value, "export const value = 1;"],
                        ],
                        project: fixtureProjectSnapshot(
                            projectRoot,
                            process.platform === "linux",
                        ),
                    }),
                ),
                stdout: "pipe",
                stderr: "pipe",
                timeout: 5_000,
            },
        );
        expect(result.exitCode).toBe(0);
        const facts = parseSourceFacts(new TextDecoder().decode(result.stdout));
        expect(facts.find(({ file }) => file === entry)).toMatchObject({
            unresolved: [],
            dependencies: [
                { specifier: "@/value.ts", kind: "runtime", target: value },
            ],
        });
    } finally {
        rmSync(projectRoot, { recursive: true, force: true });
    }
});

test("type-only re-exports remain graph edges and expose cycles", () => {
    const a = resolve(root, "src/audit/a.ts");
    const b = resolve(root, "src/audit/b.ts");
    const facts = parseSources(
        new Map([
            [a, 'export type { B } from "@/src/audit/b.ts";'],
            [b, 'export type { A } from "@/src/audit/a.ts";'],
        ]),
    );
    const graph = new Map(
        facts.map(({ file, dependencies }) => [
            file,
            dependencies.flatMap(({ target }) =>
                target === undefined ? [] : [target],
            ),
        ]),
    );
    expect(facts.map(({ dependencies }) => dependencies[0]?.kind)).toEqual([
        "type-only",
        "type-only",
    ]);
    expect(cyclesIn(graph)).toEqual([[a, b, a]]);
});

test("resolved runtime and type-only edges enforce domain boundaries", () => {
    const sources = new Map([
        [
            "src/audit/boundary.ts",
            'import type { Token } from "@/src/engine/boundary.ts";',
        ],
        [
            "src/engine/boundary.ts",
            'export type Token = string; import "@/src/adapters/boundary.ts";',
        ],
        [
            "src/adapters/boundary.ts",
            'import type { Token } from "@/src/engine/internal-boundary.ts";',
        ],
        ["src/engine/internal-boundary.ts", "export type Token = string;"],
        [
            "src/adapters/allowed-boundary.ts",
            'import type { Token } from "@/src/engine/ports/boundary.ts";',
        ],
        ["src/engine/ports/boundary.ts", "export type Token = string;"],
        ["src/audit/runtime-boundary.ts", 'import "@/src/engine/boundary.ts";'],
        [
            "src/adapters/index-boundary.ts",
            'import type { Token } from "@/src/audit/index-boundary";',
        ],
        ["src/audit/index-boundary/index.ts", "export type Token = string;"],
    ]);
    const domains = readDomainMap().domains;
    const facts = parseSources(
        new Map(
            [...sources].map(([file, text]) => [resolve(root, file), text]),
        ),
    );
    expect(
        facts.flatMap(
            (source) => inspectSourceFile(source.file, domains, source).errors,
        ),
    ).toEqual([
        "audit cannot depend on engine (src/audit/boundary.ts -> src/engine/boundary.ts)",
        "engine cannot depend on adapters (src/engine/boundary.ts -> src/adapters/boundary.ts)",
        "adapters may depend on engine only through ports (src/adapters/boundary.ts -> src/engine/internal-boundary.ts)",
        "audit cannot depend on engine (src/audit/runtime-boundary.ts -> src/engine/boundary.ts)",
    ]);
    expect(
        facts.find(({ file }) => file.endsWith("index-boundary.ts"))
            ?.dependencies,
    ).toEqual([
        {
            specifier: "@/src/audit/index-boundary",
            target: resolve(root, "src/audit/index-boundary/index.ts"),
            kind: "type-only",
        },
    ]);
});

test("domain cycles are rejected even when the file graph is acyclic", () => {
    const graph = new Map([
        [resolve(root, "src/shared/a.ts"), [resolve(root, "src/audit/b.ts")]],
        [resolve(root, "src/audit/c.ts"), [resolve(root, "src/shared/d.ts")]],
    ]);
    expect(dependencyCycleErrors(graph, readDomainMap().domains)).toEqual([
        "domain dependency cycle: audit -> shared -> audit",
    ]);
});

test.each([
    'import { createAgent } from "@typesafe-ai/sdk";',
    'import type { Agent } from "@typesafe-ai/sdk";',
])("core does not silently accept unverified provider packages: %s", (text) => {
    expect(
        inspectSourceFile(
            resolve(root, "src/audit/external.ts"),
            readDomainMap().domains,
            parseSource(text),
        ).errors,
    ).toEqual([
        "audit has unverified external dependency @typesafe-ai/sdk (src/audit/external.ts)",
    ]);
});

test("internal unresolved and non-literal imports are reported as unverified", () => {
    const source = parseSource(
        'import "./missing.ts"; import(variable); require(name);',
    );
    expect(source.unresolved).toEqual(["./missing.ts"]);
    expect(source.dynamic).toHaveLength(2);
    expect(
        inspectSourceFile(
            resolve(root, "src/audit/inspection-fixture.ts"),
            [{ id: "audit", owns: ["src/audit"], talksTo: [] }],
            source,
        ).errors,
    ).toEqual([
        "src/audit/inspection-fixture.ts cannot resolve internal dependency ./missing.ts",
        "src/audit/inspection-fixture.ts has non-literal dependency at offset 23",
        "src/audit/inspection-fixture.ts has non-literal dependency at offset 41",
    ]);
});

test("architecture inspection distinguishes regex and template text from executable expressions", () => {
    const fixture = [
        'const pattern = /process.env|import("node:fs")|require("bun:sqlite")/;',
        "if (ready) /process.env/.test(text);",
        `const template = \`\${value} process.env import("node:fs")\`;`,
        `const after = \`\${value}\`; process.cwd();`,
        `const nested = \`\${{ value: \`\${process.env.KEY}\` }.value}\`;`,
        "const quotient = total / process.argv.length / scale;",
        `const dependency = \`\${import("./real.ts")}\`;`,
    ].join("\n");
    const source = parseSource(fixture);
    expect(source.modules).toEqual(["./real.ts"]);
    expect(
        forbiddenGlobals(source, "audit").toSorted((a, b) =>
            a.localeCompare(b),
        ),
    ).toEqual(["process.argv", "process.cwd", "process.env"]);
});

test("architecture inspection rejects a source with syntax errors", () => {
    expect(() => parseSource("const broken = ;")).toThrow(
        "Architecture source has syntax errors",
    );
});

test("adapter dependencies can target engine ports but not engine internals", () => {
    const adapter: Domain = {
        id: "adapters",
        owns: ["src/adapters"],
        talksTo: ["engine"],
    };
    const engine: Domain = {
        id: "engine",
        owns: ["src/engine"],
        talksTo: [],
    };
    const domains = [adapter, engine];
    const file = resolve(root, "src/adapters/providers/example.ts");
    const portsFile = resolve(root, "src/engine/ports/system-one.ts");
    const internalFile = resolve(root, "src/engine/execute.ts");

    expect(
        reportResolvedDependency(file, portsFile, adapter, domains),
    ).toBeUndefined();
    expect(reportResolvedDependency(file, internalFile, adapter, domains)).toBe(
        "adapters may depend on engine only through ports (src/adapters/providers/example.ts -> src/engine/execute.ts)",
    );
});

test("core boundary inspection rejects I/O and global access but permits deterministic hashing and path handling", () => {
    const forbidden = parseSource(
        `import "node:fs"; console.log("x"); console["log"]("x"); process?.env.KEY; process["cwd"](); process?.["env"].KEY; globalThis["fetch"]("/"); fetch("/"); fetch?.("/"); new fetch("/"); globalThis.fetch("/"); logger["log"]("x"); const text = "process.env";`,
    );
    const permitted = parseSource(
        `import "node:crypto"; import "node:path/posix"; import "crypto"; import "path/posix"; Buffer.byteLength("x");`,
    );
    expect(forbidden.modules).toEqual(["node:fs"]);
    expect(
        forbiddenGlobals(forbidden, "audit").toSorted((a, b) =>
            a.localeCompare(b),
        ),
    ).toEqual([
        "console",
        "fetch",
        "globalThis property access",
        "process.cwd",
        "process.env",
    ]);
    expect(forbiddenGlobals(permitted, "audit")).toEqual([]);
    expect(forbiddenGlobals(forbidden, "review")).toEqual([]);
});

test("core boundary detects forbidden globals accessed only by string-literal element access", () => {
    const source = parseSource(
        `process["env"]; console["log"]("x"); globalThis["fetch"]("/");`,
    );
    expect(
        forbiddenGlobals(source, "audit").toSorted((a, b) =>
            a.localeCompare(b),
        ),
    ).toEqual(["console", "globalThis property access", "process.env"]);
});

test.each([
    {
        text: 'import { createHash as digest } from "node:crypto"; digest("sha256");',
        globals: [],
    },
    { text: 'import type { Hash } from "node:crypto";', globals: [] },
    {
        text: 'import { randomUUID as id } from "node:crypto"; id();',
        globals: ["unrestricted crypto binding"],
    },
    {
        text: 'import * as crypto from "crypto";',
        globals: ["unrestricted crypto binding"],
    },
    {
        text: 'const crypto = require("crypto");',
        globals: ["unrestricted crypto binding"],
    },
    {
        text: 'const crypto = import("node:crypto");',
        globals: ["unrestricted crypto binding"],
    },
    {
        text: 'export * from "node:crypto";',
        globals: ["unrestricted crypto binding"],
    },
])(
    "crypto exception permits deterministic bindings only: %j",
    ({ text, globals }) => {
        expect(forbiddenGlobals(parseSource(text), "audit")).toEqual([
            ...globals,
        ]);
    },
);

test("core boundary rejects additional runtime I/O, time, and random sources", () => {
    const source = parseSource(
        "Bun.file(path); Bun.write(path, data); Bun.spawn([]); Bun.nanoseconds(); Deno.readTextFile(path); Date.now(); new Date(); performance.now(); process.hrtime(); Math.random(); crypto.randomUUID();",
    );
    expect(
        forbiddenGlobals(source, "engine").toSorted((a, b) =>
            a.localeCompare(b),
        ),
    ).toEqual([
        "Bun.file",
        "Bun.nanoseconds",
        "Bun.spawn",
        "Bun.write",
        "crypto.randomUUID",
        "Date access",
        "Deno.readTextFile",
        "Math.random",
        "performance.now",
        "process.hrtime",
    ]);
});

test("core boundary rejects bare Node builtins while preserving deterministic builtin exceptions", () => {
    const forbidden = parseSource(
        `import "fs"; import "fs/promises"; import "child_process";`,
    );
    const file = resolve(root, "src/audit/inspection-fixture.ts");
    expect(
        inspectSourceFile(
            file,
            [{ id: "audit", owns: ["src/audit"], talksTo: [] }],
            forbidden,
        ).errors,
    ).toEqual([
        "audit imports forbidden I/O module fs (src/audit/inspection-fixture.ts)",
        "audit imports forbidden I/O module fs/promises (src/audit/inspection-fixture.ts)",
        "audit imports forbidden I/O module child_process (src/audit/inspection-fixture.ts)",
    ]);
    const permitted = parseSource(`import "crypto"; import "path/posix";`);
    expect(permitted.modules).toEqual(["crypto", "path/posix"]);
    expect(
        inspectSourceFile(
            file,
            [{ id: "audit", owns: ["src/audit"], talksTo: [] }],
            permitted,
        ).errors,
    ).toEqual([]);
});
