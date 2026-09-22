import {
    RELEASE_ARTIFACTS,
    RELEASE_DIRECTORY,
} from "./release-artifacts.ts";
import {
    ensureReleaseOutputDirectory,
    removeStaleReleaseOutputs,
} from "./release-build-filesystem.ts";
import { executeReleaseBuild } from "./release-build.ts";
import { selectRequestedReleaseArtifacts } from "./release-target-selection.ts";

ensureReleaseOutputDirectory(RELEASE_DIRECTORY);

const selection = selectRequestedReleaseArtifacts(
    process.argv.slice(2),
    process.platform,
    process.arch,
);

if (!selection.ok) {
    throw new Error(selection.message);
}

removeStaleReleaseOutputs(RELEASE_DIRECTORY, RELEASE_ARTIFACTS);
executeReleaseBuild(selection.artifacts, {
    runtimePath: process.execPath,
    cwd: process.cwd(),
    outputDirectory: RELEASE_DIRECTORY,
    spawnSync: (request) => Bun.spawnSync(request),
});
