import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { builtinModules } from "node:module";
import { dirname, relative, resolve } from "node:path";
import { collectReviewInput } from "@/src/adapters/source.ts";
import {
    parseSourceFacts,
    type SourceFacts,
} from "@/test/architecture-parser.ts";

type Domain = { id: string; owns: string[]; talksTo: string[] };
type DomainMap = { version: 1; domains: Domain[] };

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

const resolveSource = (
    from: string,
    specifier: string,
    allFiles: Set<string>,
) => {
    const base = specifier.startsWith("@/src/")
        ? resolve(root, specifier.slice(2))
        : specifier.startsWith(".")
          ? resolve(dirname(from), specifier)
          : undefined;
    if (base === undefined) return undefined;
    return [base, `${base}.ts`, resolve(base, "index.ts")].find((path) =>
        allFiles.has(path),
    );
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

const reportUnresolvedDependency = (file: string, specifier: string) =>
    specifier.startsWith("@/src/")
        ? `${relative(root, file)} cannot resolve ${specifier}`
        : undefined;

type InspectionContext = { domains: Domain[]; knownFiles: Set<string> };

const inspectModuleSpecifier = (
    file: string,
    specifier: string,
    owner: Domain,
    context: InspectionContext,
) => {
    const target = resolveSource(file, specifier, context.knownFiles);
    if (target === undefined) {
        const error = reportUnresolvedDependency(file, specifier);
        return { dependency: undefined, error };
    }
    return {
        dependency: target,
        error: reportResolvedDependency(file, target, owner, context.domains),
    };
};

const isForbiddenIoModule = (specifier: string) =>
    specifier.startsWith("bun:") ||
    ((specifier.startsWith("node:") || nodeBuiltinModules.has(specifier)) &&
        !["crypto", "path/posix"].includes(specifier.replace(/^node:/, "")));

const inspectSourceFile = (
    file: string,
    domains: Domain[],
    knownFiles: Set<string>,
    source: SourceFacts,
) => {
    const errors: string[] = [];
    const dependencies: string[] = [];
    const owner = ownerFor(file, domains);
    if (owner === undefined) {
        errors.push(`${relative(root, file)} must have exactly one owner`);
        return { dependencies, errors };
    }

    const specifiers = source.modules;
    const context = { domains, knownFiles };
    for (const specifier of specifiers) {
        const result = inspectModuleSpecifier(file, specifier, owner, context);
        if (result.dependency !== undefined)
            dependencies.push(result.dependency);
        if (result.error !== undefined) errors.push(result.error);
    }
    errors.push(
        ...forbiddenGlobals(source, owner.id).map(
            (violation) =>
                `${owner.id} uses forbidden global ${violation} (${relative(root, file)})`,
        ),
    );
    if (owner.id === "audit" || owner.id === "engine") {
        errors.push(
            ...specifiers
                .filter(isForbiddenIoModule)
                .map(
                    (specifier) =>
                        `${owner.id} imports forbidden I/O module ${specifier} (${relative(root, file)})`,
                ),
        );
    }
    return { dependencies, errors };
};

const architectureErrors = (files: string[], domains: Domain[]) => {
    const knownFiles = new Set(files);
    const graph = new Map<string, string[]>();
    const errors: string[] = [];
    const sources = parseSources(
        new Map(files.map((file) => [file, readFileSync(file, "utf8")])),
    );
    for (const source of sources) {
        const { file } = source;
        const result = inspectSourceFile(file, domains, knownFiles, source);
        graph.set(file, result.dependencies);
        errors.push(...result.errors);
    }
    for (const cycle of cyclesIn(graph)) {
        errors.push(
            `source dependency cycle: ${cycle.map((file) => relative(root, file)).join(" -> ")}`,
        );
    }
    return errors;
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
    expect(map.version).toBe(1);
    expect(new Set(map.domains.map(({ id }) => id)).size).toBe(
        map.domains.length,
    );
    expect(
        architectureErrors(sourceFiles(resolve(root, "src")), map.domains),
    ).toEqual([]);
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
                new Set([file]),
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

test("core boundary rejects bare Node builtins while preserving deterministic builtin exceptions", () => {
    const forbidden = parseSource(
        `import "fs"; import "fs/promises"; import "child_process";`,
    );
    const file = resolve(root, "src/audit/inspection-fixture.ts");
    expect(
        inspectSourceFile(
            file,
            [{ id: "audit", owns: ["src/audit"], talksTo: [] }],
            new Set([file]),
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
            new Set([file]),
            permitted,
        ).errors,
    ).toEqual([]);
});
