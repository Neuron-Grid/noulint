import { resolve } from "node:path";

import { RELEASE_DIRECTORY } from "@/scripts/release-artifacts.ts";
import { releaseChecksumFilesystem } from "@/scripts/release-checksum-filesystem.ts";
import {
    calculateReleaseArtifactChecksums,
    createReleaseChecksumOutputs,
} from "@/scripts/release-checksums.ts";

const cwd = process.cwd();
const releaseDirectory = resolve(cwd, RELEASE_DIRECTORY);
const artifacts =
    releaseChecksumFilesystem.discoverArtifactFiles(releaseDirectory);

if (artifacts.length === 0) {
    throw new Error("No Noulint release artifacts found in dist.");
}

const contents = releaseChecksumFilesystem.readArtifactContents(artifacts);
const checksums = calculateReleaseArtifactChecksums(contents);
const outputs = createReleaseChecksumOutputs(checksums, releaseDirectory);
releaseChecksumFilesystem.writeChecksumOutputs(outputs);
