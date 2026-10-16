export type QueryValue = string | number | boolean | readonly string[];

const encodePair = (key: string, value: string) =>
    `${encodeURIComponent(key)}=${encodeURIComponent(value)}`;

export const buildQueryString = (
    params: Readonly<Record<string, QueryValue | undefined>>,
): string => {
    const parts: string[] = [];
    for (const key of Object.keys(params).toSorted()) {
        const value = params[key];
        if (value === undefined) continue;
        if (Array.isArray(value)) {
            for (const item of value) parts.push(encodePair(key, item));
        } else {
            parts.push(encodePair(key, String(value)));
        }
    }
    return parts.length === 0 ? "" : `?${parts.join("&")}`;
};
