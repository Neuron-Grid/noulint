import { mkdirSync, rmSync } from "node:fs";

import {
    releaseArtifactChecksumPath,
    releaseArtifactPath,
    releaseChecksumManifestPath,
    type ReleaseArtifact,
} from "./release-artifacts.ts";

export const ensureReleaseOutputDirectory = (directory: string): void => {
    mkdirSync(directory, { recursive: true });
};

export const removeStaleReleaseOutputs = (
    directory: string,
    artifacts: readonly ReleaseArtifact[],
): void => {
    rmSync(releaseChecksumManifestPath(directory), { force: true });

    for (const artifact of artifacts) {
        rmSync(releaseArtifactPath(directory, artifact), { force: true });
        rmSync(releaseArtifactChecksumPath(directory, artifact), {
            force: true,
        });
    }
};
