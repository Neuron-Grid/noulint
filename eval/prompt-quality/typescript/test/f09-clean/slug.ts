export const slugify = (title: string): string =>
    title
        .normalize("NFKD")
        .replace(/[̀-ͯ]/g, "")
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-+|-+$/g, "");

export const uniqueSlug = (
    title: string,
    taken: ReadonlySet<string>,
): string => {
    const base = slugify(title) || "untitled";
    let candidate = base;
    let suffix = 2;
    while (taken.has(candidate)) {
        candidate = `${base}-${suffix}`;
        suffix += 1;
    }
    return candidate;
};
