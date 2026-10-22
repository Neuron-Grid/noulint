import type { ReviewPathParts } from "@/src/audit/path-model.ts";

export type { ReviewPathParts } from "@/src/audit/path-model.ts";

export const reviewPathParts = (path: string): ReviewPathParts => {
    const normalized = path.toLowerCase().replaceAll("\\", "/");
    const components = normalized.split("/");
    return { components, basename: components.at(-1) ?? normalized };
};
