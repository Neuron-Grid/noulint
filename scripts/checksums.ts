import { resolve } from "node:path";

import { RELEASE_DIRECTORY } from "@/scripts/release-artifacts.ts";
import {
    releaseChecksumFilesystem,
    type ReleaseChecksumFilesystem,
} from "@/scripts/release-checksum-filesystem.ts";
import {
    calculateReleaseArtifactChecksums,
    createReleaseChecksumOutputs,
} from "@/scripts/release-checksums.ts";

/** Writes release checksums using an explicit working directory and filesystem. */
export const main = (cwd: string, filesystem: ReleaseChecksumFilesystem) => {
    const releaseDirectory = resolve(cwd, RELEASE_DIRECTORY);
    const artifacts = filesystem.discoverArtifactFiles(releaseDirectory);
    if (artifacts.length === 0) {
        throw new Error("No Noulint release artifacts found in dist.");
    }

    const contents = filesystem.readArtifactContents(artifacts);
    const checksums = calculateReleaseArtifactChecksums(contents);
    const outputs = createReleaseChecksumOutputs(checksums, releaseDirectory);
    filesystem.writeChecksumOutputs(outputs);
};

if (import.meta.main) {
    main(process.cwd(), releaseChecksumFilesystem);
}
