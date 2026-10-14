import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";

import {
    type ReleaseArtifact,
    releaseArtifactChecksumPath,
    releaseArtifactPath,
    releaseChecksumManifestPath,
} from "@/scripts/release/artifacts.ts";

// 過去のリリースで生成され、現在は配布対象から外れたバイナリです。
const RETIRED_RELEASE_OUTPUTS = [
    "noulint-darwin-x64",
    "noulint-darwin-x64.sha256",
] as const;

/** Every output a build replaces: the checksum manifest, retired outputs, then each artifact and its checksum. */
export const staleReleaseOutputPaths = (
    directory: string,
    artifacts: readonly ReleaseArtifact[],
): readonly string[] => [
    releaseChecksumManifestPath(directory),
    ...RETIRED_RELEASE_OUTPUTS.map((outputName) => join(directory, outputName)),
    ...artifacts.flatMap((artifact) => [
        releaseArtifactPath(directory, artifact),
        releaseArtifactChecksumPath(directory, artifact),
    ]),
];

/** The filesystem effects a release build performs before compiling. */
export type ReleaseBuildFilesystem = {
    readonly ensureDirectory: (directory: string) => void;
    /** Removes each path that exists; a missing path is not an error. */
    readonly removeFiles: (paths: readonly string[]) => void;
};

export const releaseBuildFilesystem: ReleaseBuildFilesystem = {
    ensureDirectory: (directory) => {
        mkdirSync(directory, { recursive: true });
    },
    removeFiles: (paths) => {
        for (const path of paths) rmSync(path, { force: true });
    },
};

export const ensureReleaseOutputDirectory = (directory: string): void =>
    releaseBuildFilesystem.ensureDirectory(directory);

export const removeStaleReleaseOutputs = (
    directory: string,
    artifacts: readonly ReleaseArtifact[],
): void =>
    releaseBuildFilesystem.removeFiles(
        staleReleaseOutputPaths(directory, artifacts),
    );
