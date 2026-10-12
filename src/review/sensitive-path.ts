import { reviewPathParts } from "@/src/review/path.ts";

const SENSITIVE_COMPONENTS: ReadonlySet<string> = new Set([
    ".aws",
    ".gnupg",
    ".ssh",
    "credentials",
    "secrets",
]);
const SENSITIVE_FILENAMES: ReadonlySet<string> = new Set([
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

export const isSensitivePath = (path: string): boolean => {
    const { components, basename } = reviewPathParts(path);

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
