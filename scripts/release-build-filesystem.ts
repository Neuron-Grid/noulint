import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";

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

    // Clean up binaries produced by older releases but no longer in the target list.
    for (const outputName of [
        "noulint-darwin-x64",
        "noulint-darwin-x64.sha256",
    ]) {
        rmSync(join(directory, outputName), { force: true });
    }

    for (const artifact of artifacts) {
        rmSync(releaseArtifactPath(directory, artifact), { force: true });
        rmSync(releaseArtifactChecksumPath(directory, artifact), {
            force: true,
        });
    }
};
