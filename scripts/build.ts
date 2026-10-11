import { resolve } from "node:path";

import {
    RELEASE_ARTIFACTS,
    RELEASE_DIRECTORY,
} from "@/scripts/release/artifacts.ts";
import {
    executeReleaseBuild,
    type ReleaseBuildExecution,
} from "@/scripts/release/build.ts";
import {
    ensureReleaseOutputDirectory,
    removeStaleReleaseOutputs,
} from "@/scripts/release/build-filesystem.ts";
import { selectRequestedReleaseArtifacts } from "@/scripts/release/target-selection.ts";

type BuildRuntime = Omit<ReleaseBuildExecution, "outputDirectory"> & {
    readonly args: readonly string[];
    readonly platform: string;
    readonly arch: string;
};

/** Builds requested releases using explicit process inputs and a spawn capability. */
export const main = ({ args, platform, arch, ...execution }: BuildRuntime) => {
    const selection = selectRequestedReleaseArtifacts(args, platform, arch);
    if (!selection.ok) {
        throw new Error(selection.message);
    }

    const outputDirectory = resolve(execution.cwd, RELEASE_DIRECTORY);
    ensureReleaseOutputDirectory(outputDirectory);
    removeStaleReleaseOutputs(outputDirectory, RELEASE_ARTIFACTS);
    executeReleaseBuild(selection.artifacts, { ...execution, outputDirectory });
};

if (import.meta.main) {
    main({
        args: process.argv.slice(2),
        platform: process.platform,
        arch: process.arch,
        cwd: process.cwd(),
        runtimePath: process.execPath,
        spawnSync: (request) => Bun.spawnSync(request),
    });
}
