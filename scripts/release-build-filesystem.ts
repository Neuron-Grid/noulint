import { mkdirSync, rmSync } from "node:fs";

import {
    releaseArtifactChecksumPath,
    releaseArtifactPath,
    releaseChecksumManifestPath,
    type ReleaseArtifact,
} from "./release-artifacts.ts";

export type ReleaseBuildFilesystem = {
    readonly ensureOutputDirectory: (directory: string) => void;
    readonly removeStaleOutputs: (
        directory: string,
        artifacts: readonly ReleaseArtifact[],
    ) => void;
};

export const releaseBuildFilesystem: ReleaseBuildFilesystem = {
    ensureOutputDirectory: (directory) => {
        mkdirSync(directory, { recursive: true });
    },
    removeStaleOutputs: (directory, artifacts) => {
        rmSync(releaseChecksumManifestPath(directory), { force: true });

        for (const artifact of artifacts) {
            rmSync(releaseArtifactPath(directory, artifact), { force: true });
            rmSync(releaseArtifactChecksumPath(directory, artifact), {
                force: true,
            });
        }
    },
};
