const SENSITIVE_COMPONENTS = new Set([
    ".aws",
    ".gnupg",
    ".ssh",
    "credentials",
    "secrets",
]);
const SENSITIVE_FILENAMES = new Set([
    ".git-credentials",
    ".netrc",
    ".npmrc",
    ".pypirc",
    "credentials.json",
    "secrets.json",
    "id_rsa",
    "id_ed25519",
]);
const SENSITIVE_SUFFIXES = [
    ".pem",
    ".key",
    ".p12",
    ".pfx",
    ".jks",
    ".keystore",
];
const DEPENDENCY_FILENAMES = new Set([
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
const GENERATED_DIRECTORIES = new Set([
    "vendor",
    "node_modules",
    "dist",
    "build",
]);

const pathParts = (path: string): { components: string[]; basename: string } => {
    const normalized = path.toLowerCase().replaceAll("\\", "/");
    const components = normalized.split("/");
    return { components, basename: components.at(-1) ?? normalized };
};

export const isSensitivePath = (path: string): boolean => {
    const { components, basename } = pathParts(path);

    return (
        components.some(
            (component) =>
                component === ".env" ||
                component.startsWith(".env.") ||
                SENSITIVE_COMPONENTS.has(component),
        ) ||
        SENSITIVE_FILENAMES.has(basename) ||
        SENSITIVE_SUFFIXES.some((suffix) => basename.endsWith(suffix))
    );
};

export const isGeneratedPath = (path: string): boolean => {
    const { components, basename } = pathParts(path);

    return (
        DEPENDENCY_FILENAMES.has(basename) ||
        basename.endsWith(".min.js") ||
        basename.endsWith(".min.css") ||
        components.some((component) => GENERATED_DIRECTORIES.has(component))
    );
};
