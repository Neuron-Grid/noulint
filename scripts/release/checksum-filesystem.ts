import { readdirSync, readFileSync, writeFileSync } from "node:fs";

import {
    findReleaseArtifactByOutputName,
    releaseArtifactPath,
} from "@/scripts/release-artifacts.ts";
import type {
    ReleaseArtifactContents,
    ReleaseArtifactFile,
    ReleaseChecksumOutput,
} from "@/scripts/release-checksums.ts";

export type ReleaseChecksumFilesystem = {
    readonly discoverArtifactFiles: (
        directory: string,
    ) => readonly ReleaseArtifactFile[];
    readonly readArtifactContents: (
        files: readonly ReleaseArtifactFile[],
    ) => readonly ReleaseArtifactContents[];
    readonly writeChecksumOutputs: (
        outputs: readonly ReleaseChecksumOutput[],
    ) => void;
};

export const releaseChecksumFilesystem: ReleaseChecksumFilesystem = {
    discoverArtifactFiles: (directory) => {
        const discovered: ReleaseArtifactFile[] = [];

        for (const outputName of readdirSync(directory).sort()) {
            const artifact = findReleaseArtifactByOutputName(outputName);

            if (artifact) {
                discovered.push({
                    artifact,
                    path: releaseArtifactPath(directory, artifact),
                });
            }
        }

        return discovered;
    },
    readArtifactContents: (files) =>
        files.map((file) => ({
            ...file,
            bytes: readFileSync(file.path),
        })),
    writeChecksumOutputs: (outputs) => {
        for (const output of outputs) {
            writeFileSync(output.path, output.contents);
        }
    },
};
