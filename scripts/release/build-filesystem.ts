import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";

import {
    type ReleaseArtifact,
    releaseArtifactChecksumPath,
    releaseArtifactPath,
    releaseChecksumManifestPath,
} from "@/scripts/release/artifacts.ts";

export const ensureReleaseOutputDirectory = (directory: string): void => {
    mkdirSync(directory, { recursive: true });
};

export const removeStaleReleaseOutputs = (
    directory: string,
    artifacts: readonly ReleaseArtifact[],
): void => {
    rmSync(releaseChecksumManifestPath(directory), { force: true });

    // 過去のリリースで生成され、現在は配布対象から外れたバイナリを削除します。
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
