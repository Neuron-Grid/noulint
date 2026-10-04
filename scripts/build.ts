import { resolve } from "node:path";

import {
    RELEASE_ARTIFACTS,
    RELEASE_DIRECTORY,
} from "@/scripts/release-artifacts.ts";
import {
    ensureReleaseOutputDirectory,
    removeStaleReleaseOutputs,
} from "@/scripts/release-build-filesystem.ts";
import { executeReleaseBuild } from "@/scripts/release-build.ts";
import { selectRequestedReleaseArtifacts } from "@/scripts/release-target-selection.ts";

const cwd = process.cwd();
const outputDirectory = resolve(cwd, RELEASE_DIRECTORY);

ensureReleaseOutputDirectory(outputDirectory);

const selection = selectRequestedReleaseArtifacts(
    process.argv.slice(2),
    process.platform,
    process.arch,
);

if (!selection.ok) {
    throw new Error(selection.message);
}

removeStaleReleaseOutputs(outputDirectory, RELEASE_ARTIFACTS);
executeReleaseBuild(selection.artifacts, {
    runtimePath: process.execPath,
    cwd,
    outputDirectory,
    spawnSync: (request) => Bun.spawnSync(request),
});
