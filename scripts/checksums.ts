import { RELEASE_DIRECTORY } from "./release-artifacts.ts";
import { releaseChecksumFilesystem } from "./release-checksum-filesystem.ts";
import {
    calculateReleaseArtifactChecksums,
    createReleaseChecksumOutputs,
} from "./release-checksums.ts";

const artifacts =
    releaseChecksumFilesystem.discoverArtifactFiles(RELEASE_DIRECTORY);

if (artifacts.length === 0) {
    throw new Error("No Plumbline release artifacts found in dist.");
}

const contents = releaseChecksumFilesystem.readArtifactContents(artifacts);
const checksums = calculateReleaseArtifactChecksums(contents);
const outputs = createReleaseChecksumOutputs(checksums, RELEASE_DIRECTORY);
releaseChecksumFilesystem.writeChecksumOutputs(outputs);
