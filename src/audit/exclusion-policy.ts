/** Literal root-relative paths, with a final slash marking a directory prefix. */
export const isConfiguredExclusionPath = (value: unknown): value is string => {
    if (
        typeof value !== "string" ||
        value.length === 0 ||
        value.startsWith("/") ||
        value.startsWith("!") ||
        /^[a-z]:/iu.test(value) ||
        /[\\\p{Cc}*?]/u.test(value)
    )
        return false;
    const path = value.endsWith("/") ? value.slice(0, -1) : value;
    return path
        .split("/")
        .every((part) => part.length > 0 && part !== "." && part !== "..");
};

/** The first matching entry owns the path, so overlapping entries classify it once. */
export const configuredExclusionIndex = (
    path: string,
    exclude: readonly string[],
) =>
    exclude.findIndex(
        (entry) =>
            path === entry || (entry.endsWith("/") && path.startsWith(entry)),
    );
