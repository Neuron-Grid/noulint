import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import * as ts from "typescript/unstable/ast";
import { API, type Project } from "typescript/unstable/async";
import { createVirtualFileSystem } from "typescript/unstable/fs";

export type SourceFacts = {
    file: string;
    modules: string[];
    dependencies: {
        specifier: string;
        target?: string;
        kind: "runtime" | "type-only";
    }[];
    unresolved: string[];
    dynamic: string[];
    globals: string[];
};
type ArchitectureProjectSnapshot = Readonly<{
    root: string;
    caseSensitiveFileNames: boolean;
    tsconfigText: string;
    packageJsonText: string;
}>;

const isSourceFacts = (value: unknown): value is SourceFacts =>
    typeof value === "object" &&
    value !== null &&
    "file" in value &&
    typeof value.file === "string" &&
    "modules" in value &&
    Array.isArray(value.modules) &&
    value.modules.every((item: unknown) => typeof item === "string") &&
    "dependencies" in value &&
    Array.isArray(value.dependencies) &&
    value.dependencies.every(
        (item: unknown) =>
            typeof item === "object" &&
            item !== null &&
            "specifier" in item &&
            typeof item.specifier === "string" &&
            "kind" in item &&
            (item.kind === "runtime" || item.kind === "type-only") &&
            (!("target" in item) || typeof item.target === "string"),
    ) &&
    "unresolved" in value &&
    Array.isArray(value.unresolved) &&
    value.unresolved.every((item: unknown) => typeof item === "string") &&
    "dynamic" in value &&
    Array.isArray(value.dynamic) &&
    value.dynamic.every((item: unknown) => typeof item === "string") &&
    "globals" in value &&
    Array.isArray(value.globals) &&
    value.globals.every((item: unknown) => typeof item === "string");

export const parseSourceFacts = (text: string) => {
    const value: unknown = JSON.parse(text);
    if (!Array.isArray(value) || !value.every(isSourceFacts)) {
        throw new Error("Architecture parser returned invalid source facts");
    }
    return value;
};

/** Resolves supplied sources against explicit project configuration without re-reading it. */
export const parseSources = async (
    files: Map<string, string>,
    project: ArchitectureProjectSnapshot,
) => {
    const { root, caseSensitiveFileNames } = project;
    const config = resolve(root, "architecture-tsconfig.json").replaceAll(
        "\\",
        "/",
    );
    const sources = [...files].map(([file, text]) => ({
        file,
        text,
        path: file.replaceAll("\\", "/"),
    }));
    const knownFiles = new Map(
        sources.map(({ path }) => [
            caseSensitiveFileNames ? path : path.toLowerCase(),
            path,
        ]),
    );
    const fs = createArchitectureFileSystem(config, sources, project);
    let api = createParserApi(fs, root);
    try {
        const result = await resolveArchitectureFacts(api, fs, {
            config,
            root,
            sources,
            knownFiles,
            caseSensitiveFileNames,
        });
        api = result.api;
        return result.facts;
    } finally {
        await api.close();
    }
};

const resolveArchitectureFacts = async (
    api: API,
    fs: ReturnType<typeof createVirtualFileSystem>,
    options: {
        config: string;
        root: string;
        sources: { file: string; text: string; path: string }[];
        knownFiles: Map<string, string>;
        caseSensitiveFileNames: boolean;
    },
) => {
    let activeApi = api;
    let transferApiOwnership = false;
    try {
        const { config, sources, knownFiles, caseSensitiveFileNames } = options;
        const project = await openArchitectureProject(api, config);
        if ((await project.program.getSyntacticDiagnostics()).length > 0) {
            throw new Error("Architecture source has syntax errors");
        }
        const parsed = await parseProgramFiles(project.program, sources);
        // TypeScript exposes no resolver for require literals, so bind them in temporary imports.
        let hasProbes = false;
        for (const { file, source } of parsed) {
            const references = moduleReferences(source);
            const entry = sources.find(({ file: name }) => name === file);
            if (references.length === 0 || entry === undefined) continue;
            hasProbes = true;
            const imports = references
                .map(
                    ({ specifier }, index) =>
                        `import * as __noulint_probe_${index} from ${JSON.stringify(specifier.text)};`,
                )
                .join("\n");
            fs.writeFile?.(entry.path, `${entry.text}\n${imports}`);
        }
        let resolvedProject = project;
        if (hasProbes) {
            // Recreate the API because its source cache predates the injected imports.
            await api.close();
            activeApi = createParserApi(fs, options.root);
            resolvedProject = await openArchitectureProject(activeApi, config);
        }
        const resolved = await parseProgramFiles(
            resolvedProject.program,
            sources,
        );
        const facts = await Promise.all(
            resolved.map(({ file, source }) =>
                resolveSourceFacts(file, source, {
                    sources,
                    project: resolvedProject,
                    knownFiles,
                    caseSensitiveFileNames,
                }),
            ),
        );
        transferApiOwnership = true;
        return { facts, api: activeApi };
    } finally {
        if (activeApi !== api && !transferApiOwnership) await activeApi.close();
    }
};

const createArchitectureFileSystem = (
    config: string,
    sources: { file: string; text: string; path: string }[],
    project: ArchitectureProjectSnapshot,
) => {
    const { root, tsconfigText, packageJsonText } = project;
    const tsconfig = resolve(root, "tsconfig.json").replaceAll("\\", "/");
    const packageJson = resolve(root, "package.json").replaceAll("\\", "/");
    return createVirtualFileSystem({
        ...Object.fromEntries(sources.map(({ path, text }) => [path, text])),
        [tsconfig]: tsconfigText,
        [packageJson]: packageJsonText,
        [config]: JSON.stringify({
            extends: "./tsconfig.json",
            compilerOptions: { noLib: true, types: [], noEmit: true },
            files: sources.map(({ path }) => path),
        }),
    });
};

const openArchitectureProject = async (api: API, config: string) => {
    const project = (
        await api.updateSnapshot({ openProjects: [config] })
    ).getProject(config);
    if (project === undefined)
        throw new Error("Architecture project could not be parsed");
    return project;
};

const createParserApi = (
    fs: ReturnType<typeof createVirtualFileSystem>,
    root: string,
) =>
    new API({
        cwd: root,
        fs: {
            ...fs,
            readFile: (path) => fs.readFile?.(path) ?? null,
            getAccessibleEntries: (path) =>
                fs.getAccessibleEntries?.(path) ?? {
                    files: [],
                    directories: [],
                },
        },
    });

const parseProgramFiles = async (
    program: Project["program"],
    sources: { file: string; path: string }[],
) =>
    Promise.all(
        sources.map(async ({ file, path }) => {
            const source = await program.getSourceFile(path);
            if (source === undefined) {
                throw new Error(
                    `Architecture source could not be parsed: ${file}`,
                );
            }
            return { file, source };
        }),
    );

const resolveSourceFacts = async (
    file: string,
    source: ts.SourceFile,
    context: {
        sources: { file: string; path: string; text: string }[];
        project: Project;
        knownFiles: Map<string, string>;
        caseSensitiveFileNames: boolean;
    },
) => {
    const originalSource = context.sources.find(
        ({ file: name }) => name === file,
    )?.text;
    if (originalSource === undefined) {
        throw new Error(`Architecture source text is missing: ${file}`);
    }
    const { references, probes } = referencesForSource(
        source,
        originalSource.length,
    );
    const dependencies = await resolveDependencies(references, probes, context);
    return {
        file,
        modules: references.map(({ specifier }) => specifier.text),
        dependencies,
        unresolved: unresolvedModules(
            references,
            dependencies,
            context.project,
        ),
        dynamic: dynamicModules(source, originalSource.length),
        globals: forbiddenGlobals(source, originalSource.length),
    };
};

const referencesForSource = (source: ts.SourceFile, originalLength: number) => {
    const all = moduleReferences(source);
    return {
        references: all.filter(({ position }) => position < originalLength),
        probes: new Map(
            all
                .filter(({ position }) => position >= originalLength)
                .map(({ specifier }) => [specifier.text, specifier]),
        ),
    };
};

const resolveDependencies = async (
    references: ReturnType<typeof moduleReferences>,
    probes: Map<string, ts.StringLiteral>,
    context: {
        project: Project;
        knownFiles: Map<string, string>;
        caseSensitiveFileNames: boolean;
    },
) => {
    const symbols = await Promise.all(
        references.map(({ specifier }) =>
            context.project.checker.getSymbolAtLocation(
                probes.get(specifier.text) ?? specifier,
            ),
        ),
    );
    const dependencies = references.map(({ specifier, kind }, index) => {
        const target = symbols[index]?.declarations[0]?.path;
        const key =
            target === undefined || context.caseSensitiveFileNames
                ? target
                : target.toLowerCase();
        return {
            specifier: specifier.text,
            kind,
            ...(key === undefined
                ? {}
                : { target: context.knownFiles.get(key) ?? target }),
        };
    });
    return dependencies;
};

const unresolvedModules = (
    references: ReturnType<typeof moduleReferences>,
    dependencies: { target?: string | undefined }[],
    project: Project,
) => {
    const aliases = Object.keys(project.compilerOptions.paths ?? {});
    return references.flatMap(({ specifier }, index) => {
        const isInternal =
            specifier.text.startsWith(".") ||
            aliases.some((pattern) => {
                const wildcard = pattern.indexOf("*");
                return wildcard < 0
                    ? specifier.text === pattern
                    : specifier.text.startsWith(pattern.slice(0, wildcard)) &&
                          specifier.text.endsWith(pattern.slice(wildcard + 1));
            });
        return isInternal && dependencies[index]?.target === undefined
            ? [specifier.text]
            : [];
    });
};

const dynamicModules = (source: ts.SourceFile, originalLength: number) => {
    const dynamic: string[] = [];
    visitNodes(source, (node) => {
        if (!ts.isCallExpression(node) && !ts.isNewExpression(node)) return;
        const isLoader =
            node.expression.kind === ts.SyntaxKind.ImportKeyword ||
            (ts.isIdentifier(node.expression) &&
                node.expression.text === "require");
        const arg = node.arguments?.[0];
        if (
            isLoader &&
            node.getStart(source) < originalLength &&
            (arg === undefined || !ts.isStringLiteral(arg))
        ) {
            dynamic.push(
                `non-literal dependency at offset ${node.getStart(source)}`,
            );
        }
    });
    return dynamic;
};

const visitNodes = (node: ts.Node, inspect: (node: ts.Node) => void) => {
    inspect(node);
    node.forEachChild((child) => visitNodes(child, inspect));
};

const moduleSpecifierAt = (node: ts.Node) => {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
        return node.moduleSpecifier;
    }
    if (ts.isExternalModuleReference(node)) return node.expression;
    if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument)) {
        return node.argument.literal;
    }
    if (!ts.isCallExpression(node) && !ts.isNewExpression(node))
        return undefined;
    if (
        node.expression.kind === ts.SyntaxKind.ImportKeyword ||
        (ts.isIdentifier(node.expression) && node.expression.text === "require")
    ) {
        return node.arguments?.[0];
    }
    return undefined;
};

const moduleReferences = (source: ts.SourceFile) => {
    const modules: {
        specifier: ts.StringLiteral;
        kind: "runtime" | "type-only";
        position: number;
    }[] = [];
    visitNodes(source, (node) => {
        const specifier = moduleSpecifierAt(node);
        if (specifier !== undefined && ts.isStringLiteral(specifier)) {
            const typeOnly = isTypeOnlyReference(node);
            modules.push({
                specifier,
                kind: typeOnly ? "type-only" : "runtime",
                position: specifier.getStart(source),
            });
        }
    });
    return modules;
};

const isTypeOnlyReference = (node: ts.Node) => {
    if (ts.isImportDeclaration(node)) {
        const clause = node.importClause;
        return (
            clause?.phaseModifier === ts.SyntaxKind.TypeKeyword ||
            (clause?.name === undefined &&
                clause?.namedBindings?.kind === ts.SyntaxKind.NamedImports &&
                clause.namedBindings.elements.length > 0 &&
                clause.namedBindings.elements.every((item) => item.isTypeOnly))
        );
    }
    if (ts.isExportDeclaration(node)) {
        return (
            node.isTypeOnly ||
            (node.exportClause?.kind === ts.SyntaxKind.NamedExports &&
                node.exportClause.elements.length > 0 &&
                node.exportClause.elements.every((item) => item.isTypeOnly))
        );
    }
    if (ts.isImportTypeNode(node)) return true;
    return (
        ts.isExternalModuleReference(node) &&
        ts.isImportEqualsDeclaration(node.parent) &&
        node.parent.isTypeOnly
    );
};

const processGlobalViolation = (name: string, property: string) => {
    const forbiddenProperties = [
        "env",
        "cwd",
        "exit",
        "argv",
        "stdout",
        "stderr",
        "stdin",
        "chdir",
        "hrtime",
        "uptime",
    ];
    if (name === "process" && forbiddenProperties.includes(property)) {
        return `process.${property}`;
    }
    return undefined;
};

const cryptoBindingViolation = (node: ts.Node) => {
    const specifier = moduleSpecifierAt(node);
    if (specifier === undefined || !ts.isStringLiteral(specifier))
        return undefined;
    if (
        !["crypto", "node:crypto"].includes(specifier.text) ||
        isTypeOnlyReference(node)
    )
        return undefined;
    if (ts.isImportDeclaration(node) && node.importClause === undefined)
        return undefined;
    return hasDeterministicCryptoBindings(node)
        ? undefined
        : "unrestricted crypto binding";
};

const hasDeterministicCryptoBindings = (node: ts.Node) => {
    if (ts.isImportDeclaration(node) && node.importClause?.name !== undefined)
        return false;
    const bindings = ts.isImportDeclaration(node)
        ? node.importClause?.namedBindings
        : ts.isExportDeclaration(node)
          ? node.exportClause
          : undefined;
    if (bindings === undefined) return false;
    if (!ts.isNamedImports(bindings) && !ts.isNamedExports(bindings))
        return false;
    return bindings.elements.every(
        (item) =>
            item.isTypeOnly ||
            (item.propertyName ?? item.name).text === "createHash",
    );
};

const forbiddenMembers = new Map([
    ["console", "console"],
    ["globalThis", "globalThis property access"],
    ["Date", "Date access"],
    ["Math.random", "Math.random"],
    ["performance.now", "performance.now"],
    ["crypto.randomUUID", "crypto.randomUUID"],
    ["crypto.getRandomValues", "crypto.getRandomValues"],
    ...["env", "file", "write", "spawn", "spawnSync", "nanoseconds"].map(
        (property) => [`Bun.${property}`, `Bun.${property}`] as const,
    ),
    ...["env", "readTextFile", "writeTextFile", "Command"].map(
        (property) => [`Deno.${property}`, `Deno.${property}`] as const,
    ),
]);

const memberGlobalViolation = (
    node: ts.PropertyAccessExpression | ts.ElementAccessExpression,
) => {
    const property = ts.isPropertyAccessExpression(node)
        ? node.name.text
        : ts.isStringLiteral(node.argumentExpression)
          ? node.argumentExpression.text
          : undefined;
    if (property === undefined || !ts.isIdentifier(node.expression))
        return undefined;
    const name = node.expression.text;
    const violation = forbiddenMembers.get(
        name === "Math" ? `${name}.${property}` : name,
    );
    if (violation !== undefined) return violation;
    if (["crypto", "Bun", "Deno", "performance"].includes(name)) {
        return forbiddenMembers.get(`${name}.${property}`);
    }
    return processGlobalViolation(name, property);
};

const globalViolationAt = (node: ts.Node) => {
    if (
        ts.isPropertyAccessExpression(node) ||
        ts.isElementAccessExpression(node)
    )
        return memberGlobalViolation(node);
    if (
        (ts.isCallExpression(node) || ts.isNewExpression(node)) &&
        ts.isIdentifier(node.expression) &&
        node.expression.text === "fetch"
    ) {
        return "fetch";
    }
    if (
        (ts.isCallExpression(node) || ts.isNewExpression(node)) &&
        ts.isIdentifier(node.expression) &&
        node.expression.text === "Date"
    )
        return "Date access";
    return undefined;
};

const forbiddenGlobals = (
    source: ts.SourceFile,
    originalLength: number,
): string[] => {
    const violations = new Set<string>();
    visitNodes(source, (node) => {
        if (node.getStart(source) >= originalLength) return;
        const violation =
            cryptoBindingViolation(node) ?? globalViolationAt(node);
        if (violation !== undefined) violations.add(violation);
    });
    return [...violations];
};

if (import.meta.main) {
    const value: unknown = JSON.parse(await Bun.stdin.text());
    if (
        !Array.isArray(value) ||
        !value.every(
            (entry: unknown): entry is [string, string] =>
                Array.isArray(entry) &&
                entry.length === 2 &&
                entry.every((item: unknown) => typeof item === "string"),
        )
    ) {
        throw new Error("Architecture parser requires file/text pairs");
    }
    const root = resolve(import.meta.dir, "..");
    console.log(
        JSON.stringify(
            await parseSources(new Map(value), {
                root,
                caseSensitiveFileNames: process.platform === "linux",
                tsconfigText: readFileSync(
                    resolve(root, "tsconfig.json"),
                    "utf8",
                ),
                packageJsonText: readFileSync(
                    resolve(root, "package.json"),
                    "utf8",
                ),
            }),
        ),
    );
}
