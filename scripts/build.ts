import {
    RELEASE_ARTIFACTS,
    RELEASE_DIRECTORY,
} from "./release-artifacts.ts";
import { releaseBuildFilesystem } from "./release-build-filesystem.ts";
import { executeReleaseBuild } from "./release-build.ts";
import { selectRequestedReleaseArtifacts } from "./release-target-selection.ts";

releaseBuildFilesystem.ensureOutputDirectory(RELEASE_DIRECTORY);

const artifacts = selectRequestedReleaseArtifacts(
    process.argv.slice(2),
    process.platform,
    process.arch,
);

releaseBuildFilesystem.removeStaleOutputs(
    RELEASE_DIRECTORY,
    RELEASE_ARTIFACTS,
);
executeReleaseBuild(artifacts, {
    runtimePath: process.execPath,
    cwd: process.cwd(),
    outputDirectory: RELEASE_DIRECTORY,
    spawnSync: (request) => Bun.spawnSync(request),
});
