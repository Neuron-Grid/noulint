import { dirname, join, normalize } from "node:path/posix";
import { compareStrings } from "@/src/review/audit/value.ts";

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

type PathAlias = {
    prefix: string;
    suffix: string;
    targets: readonly string[];
};

const isModulePath = (path: string) =>
    MODULE_EXTENSIONS.some((extension) => path.endsWith(extension));

/**
 * JSONC tokens in scan order: a string (possibly unterminated), a line comment
 * (replaced by its newline), or a block comment (possibly unterminated).
 */
const JSONC_TOKEN =
    /"(?:[^"\\]|\\[\s\S]|\\$)*(?:"|$)|\/\/[^\n]*\n?|\/\*[\s\S]*?(?:\*\/|$)/gu;

/** Removes JSONC comments and trailing commas while leaving string contents intact. */
const withoutJsonComments = (text: string) =>
    text
        .replace(JSONC_TOKEN, (token) => {
            if (token.startsWith('"')) return token;
            return token.startsWith("//") ? "\n" : "";
        })
        .replace(/,(\s*[}\]])/gu, "$1");

type JsonText = { ok: true; value: unknown } | { ok: false };

/** Parses JSON text; text that is not JSON is reported rather than thrown. */
const parseJsonText = (text: string): JsonText => {
    try {
        return { ok: true, value: JSON.parse(text) };
    } catch {
        return { ok: false };
    }
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
    typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * Reads `compilerOptions.paths` from the snapshot's root `tsconfig.json`.
 * `extends` is not followed; an unreadable configuration yields no aliases.
 * @param tsconfig Root tsconfig text from the immutable snapshot, if collected.
 */
const pathAliases = (tsconfig: string | undefined): PathAlias[] => {
    if (tsconfig === undefined) return [];
    const parsed = parseJsonText(withoutJsonComments(tsconfig));
    const { compilerOptions } =
        parsed.ok && isRecord(parsed.value) ? parsed.value : {};
    if (!isRecord(compilerOptions)) return [];
    const { baseUrl, paths } = compilerOptions;
    if (!isRecord(paths)) return [];
    const root = typeof baseUrl === "string" ? baseUrl : ".";
    return Object.entries(paths)
        .flatMap(([pattern, targets]) => {
            const star = pattern.indexOf("*");
            if (!Array.isArray(targets) || pattern.indexOf("*", star + 1) >= 0)
                return [];
            return [
                {
                    prefix: star < 0 ? pattern : pattern.slice(0, star),
                    suffix: star < 0 ? "" : pattern.slice(star + 1),
                    targets: targets
                        .filter(
                            (target): target is string =>
                                typeof target === "string",
                        )
                        .map((target) => join(root, target)),
                },
            ];
        })
        .toSorted(
            (left, right) =>
                right.prefix.length - left.prefix.length ||
                compareStrings(left.prefix, right.prefix),
        );
};

const aliasBases = (specifier: string, aliases: readonly PathAlias[]) =>
    aliases.flatMap((alias) => {
        if (
            !specifier.startsWith(alias.prefix) ||
            !specifier.endsWith(alias.suffix) ||
            specifier.length < alias.prefix.length + alias.suffix.length
        )
            return [];
        const matched = specifier.slice(
            alias.prefix.length,
            specifier.length - alias.suffix.length,
        );
        return alias.targets.map((target) => target.replace("*", matched));
    });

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
    aliases: readonly PathAlias[],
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
    const aliases = pathAliases(
        files.find(({ path }) => path === "tsconfig.json")?.content,
    );
    const edges = files
        .filter(({ path }) => isModulePath(path))
        .flatMap((file) =>
            specifiersOf(file.content).flatMap((specifier) => {
                const target = resolveSpecifier(
                    file.path,
                    specifier,
                    aliases,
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
