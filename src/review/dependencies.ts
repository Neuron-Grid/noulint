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

/** Removes JSONC comments and trailing commas while leaving string contents intact. */
const withoutJsonComments = (text: string) => {
    let output = "";
    let inString = false;
    for (let index = 0; index < text.length; index += 1) {
        const character = text[index];
        const next = text[index + 1];
        if (inString) {
            output += character;
            if (character === "\\") {
                output += next ?? "";
                index += 1;
            } else if (character === '"') {
                inString = false;
            }
        } else if (character === '"') {
            inString = true;
            output += character;
        } else if (character === "/" && next === "/") {
            while (index < text.length && text[index] !== "\n") index += 1;
            output += "\n";
        } else if (character === "/" && next === "*") {
            index += 2;
            while (
                index < text.length &&
                !(text[index] === "*" && text[index + 1] === "/")
            )
                index += 1;
            index += 1;
        } else {
            output += character;
        }
    }
    return output.replace(/,(\s*[}\]])/gu, "$1");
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
    let parsed: unknown;
    try {
        parsed = JSON.parse(withoutJsonComments(tsconfig));
    } catch {
        return [];
    }
    const { compilerOptions } = isRecord(parsed) ? parsed : {};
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
    const edges = new Map<string, SourceDependency>();
    for (const file of files) {
        if (!isModulePath(file.path)) continue;
        for (const pattern of SPECIFIER_PATTERNS) {
            for (const match of file.content.matchAll(pattern)) {
                const specifier = match[1];
                if (specifier === undefined) continue;
                const bases = specifier.startsWith(".")
                    ? [join(dirname(file.path), specifier)]
                    : aliasBases(specifier, aliases);
                const target = bases
                    .flatMap(candidatesFor)
                    .find((candidate) => paths.has(candidate));
                if (target === undefined || target === file.path) continue;
                edges.set(`${file.path}\u0000${target}`, {
                    from: file.path,
                    to: target,
                });
            }
        }
    }
    return [...edges.values()].toSorted(
        (left, right) =>
            compareStrings(left.from, right.from) ||
            compareStrings(left.to, right.to),
    );
};
