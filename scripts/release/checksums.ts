import { createHash } from "node:crypto";

import {
    type ReleaseArtifact,
    releaseChecksumManifestPath,
} from "@/scripts/release/artifacts.ts";

export type ReleaseArtifactFile = {
    readonly artifact: ReleaseArtifact;
    readonly path: string;
};

export type ReleaseArtifactContents = ReleaseArtifactFile & {
    readonly bytes: Uint8Array;
};

export type ReleaseArtifactChecksum = ReleaseArtifactFile & {
    readonly sha256: string;
};

export type ReleaseChecksumOutput = {
    readonly path: string;
    readonly contents: string;
};

export const calculateReleaseArtifactChecksums = (
    artifacts: readonly ReleaseArtifactContents[],
): readonly ReleaseArtifactChecksum[] =>
    artifacts.map(({ artifact, path, bytes }) => ({
        artifact,
        path,
        sha256: createHash("sha256").update(bytes).digest("hex"),
    }));

export const formatReleaseArtifactChecksum = (
    checksum: ReleaseArtifactChecksum,
): string => `${checksum.sha256}  ${checksum.artifact.outputName}`;

export const createReleaseChecksumOutputs = (
    checksums: readonly ReleaseArtifactChecksum[],
    directory: string,
): readonly ReleaseChecksumOutput[] => {
    const artifactOutputs = checksums.map((checksum) => ({
        path: `${checksum.path}.sha256`,
        contents: `${formatReleaseArtifactChecksum(checksum)}\n`,
    }));
    const manifestContents = checksums
        .map(formatReleaseArtifactChecksum)
        .join("\n");

    return [
        ...artifactOutputs,
        {
            path: releaseChecksumManifestPath(directory),
            contents: `${manifestContents}\n`,
        },
    ];
};
