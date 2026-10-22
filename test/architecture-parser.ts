import { resolve } from "node:path";
import * as ts from "typescript/unstable/ast";
import { API } from "typescript/unstable/async";
import { createVirtualFileSystem } from "typescript/unstable/fs";

export type SourceFacts = {
    file: string;
    modules: string[];
    globals: string[];
};
const root = resolve(import.meta.dir, "..");

const isSourceFacts = (value: unknown): value is SourceFacts =>
    typeof value === "object" &&
    value !== null &&
    "file" in value &&
    typeof value.file === "string" &&
    "modules" in value &&
    Array.isArray(value.modules) &&
    value.modules.every((item: unknown) => typeof item === "string") &&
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

const parseSources = async (files: Map<string, string>) => {
    const config = resolve(root, "architecture-tsconfig.json")
        .split("\\")
        .join("/");
    const sources = [...files].map(([file, text]) => ({
        file,
        text,
        path: file.split("\\").join("/"),
    }));
    const fs = createVirtualFileSystem({
        ...Object.fromEntries(sources.map(({ path, text }) => [path, text])),
        [config]: JSON.stringify({
            compilerOptions: { noLib: true, noResolve: true, types: [] },
            files: sources.map(({ path }) => path),
        }),
    });
    const api = new API({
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
    try {
        const snapshot = await api.updateSnapshot({ openProjects: [config] });
        const program = snapshot.getProject(config)?.program;
        if (program === undefined) {
            throw new Error("Architecture project could not be parsed");
        }
        if ((await program.getSyntacticDiagnostics()).length > 0) {
            throw new Error("Architecture source has syntax errors");
        }
        const parsed = await Promise.all(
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
        return parsed.map(({ file, source }) => ({
            file,
            modules: moduleSpecifiers(source),
            globals: forbiddenGlobals(source),
        }));
    } finally {
        await api.close();
    }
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

const moduleSpecifiers = (source: ts.SourceFile): string[] => {
    const modules: string[] = [];
    visitNodes(source, (node) => {
        const specifier = moduleSpecifierAt(node);
        if (specifier !== undefined && ts.isStringLiteral(specifier)) {
            modules.push(specifier.text);
        }
    });
    return modules;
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
    ];
    if (name === "process" && forbiddenProperties.includes(property)) {
        return `process.${property}`;
    }
    if ((name === "Deno" || name === "Bun") && property === "env") {
        return `${name}.${property}`;
    }
    return undefined;
};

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
    if (name === "console") return "console";
    if (name === "globalThis") return "globalThis property access";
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
    return undefined;
};

const forbiddenGlobals = (source: ts.SourceFile): string[] => {
    const violations = new Set<string>();
    visitNodes(source, (node) => {
        const violation = globalViolationAt(node);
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
    console.log(JSON.stringify(await parseSources(new Map(value))));
}
