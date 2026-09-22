import { join } from "node:path";

export const RELEASE_DIRECTORY = "dist";
export const CHECKSUM_MANIFEST_NAME = "SHA256SUMS";

type ReleaseArtifactDefinition = {
    readonly target: string;
    readonly platform: string;
    readonly arch: string;
    readonly outputName: string;
};

export const RELEASE_ARTIFACTS = [
    {
        target: "bun-darwin-arm64",
        platform: "darwin",
        arch: "arm64",
        outputName: "plumbline-darwin-arm64",
    },
    {
        target: "bun-darwin-x64",
        platform: "darwin",
        arch: "x64",
        outputName: "plumbline-darwin-x64",
    },
    {
        target: "bun-linux-x64",
        platform: "linux",
        arch: "x64",
        outputName: "plumbline-linux-x64",
    },
    {
        target: "bun-windows-x64",
        platform: "win32",
        arch: "x64",
        outputName: "plumbline-windows-x64.exe",
    },
] as const satisfies readonly ReleaseArtifactDefinition[];

export type ReleaseArtifact = (typeof RELEASE_ARTIFACTS)[number];
export type ReleaseTarget = ReleaseArtifact["target"];

export const RELEASE_TARGETS: readonly ReleaseTarget[] = RELEASE_ARTIFACTS.map(
    ({ target }) => target,
);

export const findReleaseArtifactByTarget = (
    target: string,
): ReleaseArtifact | undefined =>
    RELEASE_ARTIFACTS.find((artifact) => artifact.target === target);

export const findReleaseArtifactByHost = (
    platform: string,
    arch: string,
): ReleaseArtifact | undefined =>
    RELEASE_ARTIFACTS.find(
        (artifact) =>
            artifact.platform === platform && artifact.arch === arch,
    );

export const findReleaseArtifactByOutputName = (
    outputName: string,
): ReleaseArtifact | undefined =>
    RELEASE_ARTIFACTS.find(
        (artifact) => artifact.outputName === outputName,
    );

export const releaseArtifactPath = (
    directory: string,
    artifact: ReleaseArtifact,
): string => join(directory, artifact.outputName);

export const releaseArtifactChecksumPath = (
    directory: string,
    artifact: ReleaseArtifact,
): string => `${releaseArtifactPath(directory, artifact)}.sha256`;

export const releaseChecksumManifestPath = (directory: string): string =>
    join(directory, CHECKSUM_MANIFEST_NAME);
