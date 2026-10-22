import { dirname, join, normalize } from "node:path/posix";
import { compareStrings } from "@/src/audit/coverage/value.ts";
import {
    aliasBases,
    pathAliases,
} from "@/src/audit/dependencies/path-aliases.ts";

/** A static module dependency between two snapshot files, identified by path. */
export type SourceDependency = {
    from: string;
    to: string;
};

/** The extractor recorded with dependency evidence; it is lexical, not a compiler. */
export const DEPENDENCY_EXTRACTION_METHOD = "static-import-scan-v1" as const;

const MODULE_EXTENSIONS = [
    ".ts",
    ".tsx",
    ".mts",
    ".cts",
    ".js",
    ".jsx",
    ".mjs",
    ".cjs",
] as const;

const SPECIFIER_PATTERNS = [
    /\b(?:import|export)\s[^"'`;]*?\bfrom\s*["']([^"'\n]+)["']/gu,
    /\bimport\s*["']([^"'\n]+)["']/gu,
    /\b(?:import|require)\s*\(\s*["']([^"'\n]+)["']\s*\)/gu,
];

const isModulePath = (path: string) =>
    MODULE_EXTENSIONS.some((extension) => path.endsWith(extension));

const candidatesFor = (base: string) => {
    const normalized = normalize(base);
    if (normalized.startsWith("../") || normalized.startsWith("/")) return [];
    const swapped = [
        [".js", ".ts"],
        [".jsx", ".tsx"],
        [".mjs", ".mts"],
        [".cjs", ".cts"],
    ].flatMap(([from = "", to = ""]) =>
        normalized.endsWith(from)
            ? [`${normalized.slice(0, -from.length)}${to}`]
            : [],
    );
    return [
        normalized,
        ...swapped,
        ...MODULE_EXTENSIONS.map((extension) => `${normalized}${extension}`),
        ...MODULE_EXTENSIONS.map(
            (extension) => `${normalized}/index${extension}`,
        ),
    ];
};

/** Every module specifier a file names in an import, export, or require form. */
const specifiersOf = (content: string) =>
    SPECIFIER_PATTERNS.flatMap((pattern) =>
        [...content.matchAll(pattern)].flatMap((match) =>
            match[1] === undefined ? [] : [match[1]],
        ),
    );

/** The snapshot file a specifier resolves to: relative to its importer, or through a path alias. */
const resolveSpecifier = (
    importer: string,
    specifier: string,
    aliases: Extract<ReturnType<typeof pathAliases>, { ok: true }>["aliases"],
    paths: ReadonlySet<string>,
) =>
    (specifier.startsWith(".")
        ? [join(dirname(importer), specifier)]
        : aliasBases(specifier, aliases)
    )
        .flatMap(candidatesFor)
        .find((candidate) => paths.has(candidate));

/**
 * Extracts static module dependencies between files of an immutable snapshot.
 * Relative specifiers and root `tsconfig.json` path aliases are resolved only to
 * files that are present in `files`; package imports are ignored. The scan is
 * lexical, so an import-like string or comment can also produce an edge.
 * @param files Snapshot files available to the audit.
 */
export const extractSourceDependencies = (
    files: readonly { path: string; content: string }[],
): SourceDependency[] => {
    const paths = new Set(files.map(({ path }) => path));
    const aliasResult = pathAliases(
        files.find(({ path }) => path === "tsconfig.json")?.content,
    );
    if (!aliasResult.ok)
        throw new Error(
            `Invalid root tsconfig.json path aliases (${aliasResult.reason}).`,
        );
    const edges = files
        .filter(({ path }) => isModulePath(path))
        .flatMap((file) =>
            specifiersOf(file.content).flatMap((specifier) => {
                const target = resolveSpecifier(
                    file.path,
                    specifier,
                    aliasResult.aliases,
                    paths,
                );
                return target === undefined || target === file.path
                    ? []
                    : [{ from: file.path, to: target }];
            }),
        );
    return [
        ...new Map(
            edges.map((edge) => [`${edge.from}\u0000${edge.to}`, edge]),
        ).values(),
    ].toSorted(
        (left, right) =>
            compareStrings(left.from, right.from) ||
            compareStrings(left.to, right.to),
    );
};
