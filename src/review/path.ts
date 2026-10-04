import type { ReviewPathParts } from "@/src/type/review/path.ts";

export type { ReviewPathParts } from "@/src/type/review/path.ts";

export const reviewPathParts = (path: string): ReviewPathParts => {
    const normalized = path.toLowerCase().replaceAll("\\", "/");
    const components = normalized.split("/");
    return { components, basename: components.at(-1) ?? normalized };
};
