import { join } from "node:path/posix";
import { compareStrings } from "@/src/review/audit/value.ts";
import { parseStrictJson } from "@/src/review/providers/strict-json.ts";

type PathAlias = {
    exact: boolean;
    prefix: string;
    suffix: string;
    targets: readonly string[];
};

const invalidAliases = (reason: string) => ({ ok: false as const, reason });

const isPathTargets = (value: unknown): value is string[] =>
    Array.isArray(value) &&
    value.length > 0 &&
    value.every(
        (target) =>
            typeof target === "string" &&
            target.indexOf("*", target.indexOf("*") + 1) < 0,
    );

const normalizePathAliases = (paths: Record<string, unknown>, root: string) => {
    const aliases = Object.entries(paths).map(([pattern, targets]) => {
        const star = pattern.indexOf("*");
        if (pattern.indexOf("*", star + 1) >= 0 || !isPathTargets(targets)) {
            return invalidAliases("invalid-path-alias");
        }
        return {
            ok: true as const,
            alias: {
                exact: star < 0,
                prefix: star < 0 ? pattern : pattern.slice(0, star),
                suffix: star < 0 ? "" : pattern.slice(star + 1),
                targets: targets.map((target) => join(root, target)),
            } satisfies PathAlias,
        };
    });
    const invalid = aliases.find((result) => !result.ok);
    if (invalid !== undefined && !invalid.ok)
        return invalidAliases(invalid.reason);
    return {
        ok: true as const,
        aliases: aliases
            .flatMap((result) => (result.ok ? [result.alias] : []))
            .toSorted(
                (left, right) =>
                    right.prefix.length - left.prefix.length ||
                    compareStrings(left.prefix, right.prefix),
            ),
    };
};

const parseTsconfig = (tsconfig: string) =>
    parseStrictJson(
        withoutJsonComments(
            tsconfig.startsWith("\uFEFF") ? tsconfig.slice(1) : tsconfig,
        ),
    );

/**
 * Reads `compilerOptions.paths` from the snapshot's root `tsconfig.json`.
 * `extends` is not followed. Missing configuration or options means no aliases;
 * present but malformed configuration is returned as an explicit failure.
 * @param tsconfig Root tsconfig text from the immutable snapshot, if collected.
 */
export const pathAliases = (tsconfig: string | undefined) => {
    if (tsconfig === undefined) return { ok: true as const, aliases: [] };
    const parsed = parseTsconfig(tsconfig);
    if (!parsed.ok) return invalidAliases(parsed.reason);
    if (!isRecord(parsed.value)) return invalidAliases("invalid-root");
    const compilerOptions = parsed.value["compilerOptions"];
    if (compilerOptions === undefined)
        return { ok: true as const, aliases: [] };
    if (!isRecord(compilerOptions))
        return invalidAliases("invalid-compiler-options");
    const baseUrl = compilerOptions["baseUrl"];
    if (baseUrl !== undefined && typeof baseUrl !== "string")
        return invalidAliases("invalid-base-url");
    const paths = compilerOptions["paths"];
    if (paths === undefined) return { ok: true as const, aliases: [] };
    if (!isRecord(paths)) return invalidAliases("invalid-paths");
    const root = typeof baseUrl === "string" ? baseUrl : ".";
    return normalizePathAliases(paths, root);
};

/** Resolves a module specifier against the configured path aliases. */
export const aliasBases = (
    specifier: string,
    aliases: Extract<ReturnType<typeof pathAliases>, { ok: true }>["aliases"],
) => {
    const exact = aliases.find(
        (alias) => alias.exact && specifier === alias.prefix,
    );
    if (exact !== undefined)
        return exact.targets.map((target) => target.replace("*", ""));
    const wildcard = aliases.find(
        (alias) =>
            !alias.exact &&
            specifier.startsWith(alias.prefix) &&
            specifier.endsWith(alias.suffix) &&
            specifier.length >= alias.prefix.length + alias.suffix.length,
    );
    if (wildcard === undefined) return [];
    const matched = specifier.slice(
        wildcard.prefix.length,
        specifier.length - wildcard.suffix.length,
    );
    return wildcard.targets.map((target) => target.replace("*", () => matched));
};

/** JSONC strings and comments in scan order, including unterminated tokens. */
const JSONC_TOKEN =
    /"(?:[^"\\]|\\[\s\S]|\\$)*(?:"|$)|\/\/[^\r\n]*(?:\r\n?|\n|$)|\/\*[\s\S]*?(?:\*\/|$)/gu;

/** Removes JSONC comments and trailing commas while leaving strings and token boundaries intact. */
const withoutJsonComments = (text: string) =>
    text
        .replace(JSONC_TOKEN, (token) => {
            if (token.startsWith('"')) return token;
            if (token.startsWith("//")) return "\n";
            if (!token.endsWith("*/")) return token;
            return token.replace(/[^\n]/gu, " ");
        })
        .replace(/"(?:[^"\\]|\\[\s\S])*"|,(\s*[}\]])/gu, (token) =>
            token.startsWith(",") ? token.slice(1) : token,
        );

const isRecord = (value: unknown): value is Record<string, unknown> =>
    typeof value === "object" && value !== null && !Array.isArray(value);
