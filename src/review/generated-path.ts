import { reviewPathParts } from "@/src/review/path.ts";

const DEPENDENCY_FILENAMES: ReadonlySet<string> = new Set([
    "bun.lock",
    "bun.lockb",
    "package-lock.json",
    "pnpm-lock.yaml",
    "yarn.lock",
    "cargo.lock",
    "poetry.lock",
    "uv.lock",
    "composer.lock",
    "gemfile.lock",
]);
const GENERATED_DIRECTORIES: ReadonlySet<string> = new Set([
    "vendor",
    "node_modules",
    "dist",
    "build",
]);

export const isGeneratedPath = (path: string): boolean => {
    const { components, basename } = reviewPathParts(path);

    return (
        DEPENDENCY_FILENAMES.has(basename) ||
        basename.endsWith(".min.js") ||
        basename.endsWith(".min.css") ||
        components.some((component) => GENERATED_DIRECTORIES.has(component))
    );
};
