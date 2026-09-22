export type ReviewPathParts = {
    components: string[];
    basename: string;
};

export const reviewPathParts = (path: string): ReviewPathParts => {
    const normalized = path.toLowerCase().replaceAll("\\", "/");
    const components = normalized.split("/");
    return { components, basename: components.at(-1) ?? normalized };
};
