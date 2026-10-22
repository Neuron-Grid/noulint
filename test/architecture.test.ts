import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, relative, resolve } from "node:path";
import * as ts from "typescript/unstable/ast";
import { createScanner } from "typescript/unstable/ast/scanner";

type Domain = { id: string; owns: string[]; talksTo: string[] };
type DomainMap = { version: 1; domains: Domain[] };
type Token = {
    kind: ts.SyntaxKind;
    value: string;
    text: string;
    lineBreak: boolean;
};

const root = process.cwd();

const sourceFiles = (directory: string): string[] =>
    readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
        const path = resolve(directory, entry.name);
        return entry.isDirectory()
            ? sourceFiles(path)
            : entry.name.endsWith(".ts")
              ? [path]
              : [];
    });

const tokensFor = (text: string): Token[] => {
    const scanner = createScanner(true, ts.LanguageVariant.Standard, text);
    const tokens: Token[] = [];
    let kind = scanner.scan();
    while (kind !== ts.SyntaxKind.EndOfFile) {
        const tokenStart = scanner.getTokenStart();
        const tokenEnd = scanner.getTokenEnd();
        if (tokenEnd <= tokenStart) {
            // The scanner reports `#` in regex literals as a zero-width private identifier.
            scanner.setText(text, tokenStart + 1);
            kind = scanner.scan();
            continue;
        }
        tokens.push({
            kind,
            value: scanner.getTokenValue(),
            text: scanner.getTokenText(),
            lineBreak: scanner.hasPrecedingLineBreak(),
        });
        kind = scanner.scan();
    }
    return tokens;
};

const isUnqualifiedCall = (tokens: Token[], index: number) =>
    tokens[index - 1]?.kind !== ts.SyntaxKind.DotToken;

const dynamicModuleSpecifier = (tokens: Token[], index: number) => {
    const token = tokens[index];
    const next = tokens[index + 1];
    if (
        token?.kind === ts.SyntaxKind.ImportKeyword &&
        next?.kind === ts.SyntaxKind.OpenParenToken &&
        isUnqualifiedCall(tokens, index) &&
        tokens[index + 2]?.kind === ts.SyntaxKind.StringLiteral
    ) {
        return tokens[index + 2]?.value;
    }
    if (
        token?.kind === ts.SyntaxKind.RequireKeyword &&
        next?.kind === ts.SyntaxKind.OpenParenToken &&
        isUnqualifiedCall(tokens, index) &&
        tokens[index + 2]?.kind === ts.SyntaxKind.StringLiteral
    ) {
        return tokens[index + 2]?.value;
    }
    return undefined;
};

const isDeclarationBoundary = (
    tokens: Token[],
    cursor: number,
    index: number,
) => {
    const candidate = tokens[cursor];
    return (
        candidate === undefined ||
        candidate.kind === ts.SyntaxKind.SemicolonToken ||
        (cursor > index + 1 &&
            candidate.lineBreak &&
            (candidate.kind === ts.SyntaxKind.ImportKeyword ||
                candidate.kind === ts.SyntaxKind.ExportKeyword))
    );
};

const moduleFromDeclarationBody = (tokens: Token[], index: number) => {
    for (let cursor = index + 1; cursor < tokens.length; cursor += 1) {
        const candidate = tokens[cursor];
        if (candidate === undefined) break;
        if (isDeclarationBoundary(tokens, cursor, index)) break;
        if (candidate.kind === ts.SyntaxKind.FromKeyword) {
            return tokens[cursor + 1]?.kind === ts.SyntaxKind.StringLiteral
                ? tokens[cursor + 1]?.value
                : undefined;
        }
    }
    return undefined;
};

const declarationModuleSpecifier = (tokens: Token[], index: number) => {
    const token = tokens[index];
    const next = tokens[index + 1];
    if (
        (token?.kind !== ts.SyntaxKind.ImportKeyword &&
            token?.kind !== ts.SyntaxKind.ExportKeyword) ||
        !isUnqualifiedCall(tokens, index)
    ) {
        return undefined;
    }
    if (next?.kind === ts.SyntaxKind.StringLiteral) return next.value;
    return moduleFromDeclarationBody(tokens, index);
};

const moduleSpecifierAt = (tokens: Token[], index: number) =>
    dynamicModuleSpecifier(tokens, index) ??
    declarationModuleSpecifier(tokens, index);

const moduleSpecifiers = (text: string): string[] => {
    const tokens = tokensFor(text);
    const modules: string[] = [];
    for (let index = 0; index < tokens.length; index += 1) {
        const specifier = moduleSpecifierAt(tokens, index);
        if (specifier !== undefined) modules.push(specifier);
    }
    return modules;
};

const isPropertyAccess = (next: Token | undefined) =>
    next?.kind === ts.SyntaxKind.DotToken || next?.text === "?.";

const processGlobalViolation = (
    token: Token,
    property: string,
    hasProperty: boolean,
) => {
    const forbiddenProperties = [
        "env",
        "cwd",
        "exit",
        "argv",
        "stdout",
        "stderr",
        "stdin",
        "chdir",
    ];
    if (
        token.value === "process" &&
        hasProperty &&
        forbiddenProperties.includes(property)
    ) {
        return `process.${property}`;
    }
    if (
        (token.value === "Deno" || token.value === "Bun") &&
        hasProperty &&
        property === "env"
    ) {
        return `${token.value}.${property}`;
    }
    return undefined;
};

const globalViolationAt = (tokens: Token[], index: number) => {
    const token = tokens[index];
    const next = tokens[index + 1];
    if (token === undefined || next === undefined) return undefined;
    const property = tokens[index + 2]?.value ?? "";
    const hasProperty = isPropertyAccess(next);

    if (token.value === "console" && hasProperty) return "console";
    const processViolation = processGlobalViolation(
        token,
        property,
        hasProperty,
    );
    if (processViolation !== undefined) return processViolation;
    if (token.value === "globalThis" && hasProperty) {
        return "globalThis property access";
    }
    if (
        token.value === "fetch" &&
        next.kind === ts.SyntaxKind.OpenParenToken &&
        isUnqualifiedCall(tokens, index)
    ) {
        return "fetch";
    }
    return undefined;
};

const forbiddenGlobals = (text: string, domainId: string): string[] => {
    if (domainId !== "audit" && domainId !== "engine") return [];
    const tokens = tokensFor(text);
    const violations = new Set<string>();
    for (let index = 0; index < tokens.length; index += 1) {
        const violation = globalViolationAt(tokens, index);
        if (violation !== undefined) violations.add(violation);
    }
    return [...violations];
};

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
    /^(node:|bun:)/.test(specifier) &&
    specifier !== "node:crypto" &&
    specifier !== "node:path/posix";

const inspectSourceFile = (
    file: string,
    domains: Domain[],
    knownFiles: Set<string>,
) => {
    const errors: string[] = [];
    const dependencies: string[] = [];
    const owner = ownerFor(file, domains);
    if (owner === undefined) {
        errors.push(`${relative(root, file)} must have exactly one owner`);
        return { dependencies, errors };
    }

    const text = readFileSync(file, "utf8");
    const specifiers = moduleSpecifiers(text);
    const context = { domains, knownFiles };
    for (const specifier of specifiers) {
        const result = inspectModuleSpecifier(file, specifier, owner, context);
        if (result.dependency !== undefined)
            dependencies.push(result.dependency);
        if (result.error !== undefined) errors.push(result.error);
    }
    errors.push(
        ...forbiddenGlobals(text, owner.id).map(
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
    for (const file of files) {
        const result = inspectSourceFile(file, domains, knownFiles);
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

test("dependency scanner recognizes real edges and ignores comments and string contents", () => {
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
    expect(moduleSpecifiers(fixture)).toEqual([
        "./model.ts",
        "../shared/shape.ts",
        "./lazy.ts",
        "./legacy.ts",
    ]);
    expect(forbiddenGlobals(fixture, "audit")).toEqual([]);
});

test("dependency scanner handles side-effect imports, re-exports, and ignores member calls", () => {
    const fixture = `
        import "node:fs";
        export { value } from "./value.ts";
        object.import("./member-import.ts");
        object.require("./member-require.ts");
    `;
    expect(moduleSpecifiers(fixture)).toEqual(["node:fs", "./value.ts"]);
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

test("core boundary scanner rejects I/O and global access but permits deterministic hashing and path handling", () => {
    const forbidden = `import "node:fs"; console.log("x"); process.env.KEY; fetch("/"); globalThis.fetch("/");`;
    const permitted = `import "node:crypto"; import "node:path/posix"; Buffer.byteLength("x");`;
    expect(moduleSpecifiers(forbidden)).toEqual(["node:fs"]);
    expect(
        forbiddenGlobals(forbidden, "audit").toSorted((a, b) =>
            a.localeCompare(b),
        ),
    ).toEqual([
        "console",
        "fetch",
        "globalThis property access",
        "process.env",
    ]);
    expect(forbiddenGlobals(permitted, "audit")).toEqual([]);
    expect(forbiddenGlobals(forbidden, "review")).toEqual([]);
});
