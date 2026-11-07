import {
    type ReleaseArtifact,
    releaseArtifactPath,
} from "@/scripts/release/artifacts.ts";

export type ReleaseBuildSpawnRequest = {
    readonly cmd: string[];
    readonly cwd: string;
    readonly stderr: "inherit";
    readonly stdout: "inherit";
};

export type ReleaseBuildSpawner = (request: ReleaseBuildSpawnRequest) => {
    readonly exitCode: number;
};

export type ReleaseBuildExecution = {
    readonly runtimePath: string;
    readonly cwd: string;
    readonly outputDirectory: string;
    readonly spawnSync: ReleaseBuildSpawner;
};

const createReleaseBuildCommand = (
    artifact: ReleaseArtifact,
    runtimePath: string,
    outputPath: string,
): string[] => [
    runtimePath,
    "--no-env-file",
    "build",
    "--compile",
    "--entry-naming=[name].ts",
    `--target=${artifact.target}`,
    "--env=disable",
    "--no-compile-autoload-dotenv",
    "--no-compile-autoload-bunfig",
    "--no-compile-autoload-tsconfig",
    "--no-compile-autoload-package-json",
    "./src/cli/cli.ts",
    "./src/adapters/source/file-worker.ts",
    "--outfile",
    outputPath,
];

export const executeReleaseBuild = (
    artifacts: readonly ReleaseArtifact[],
    execution: ReleaseBuildExecution,
): void => {
    for (const artifact of artifacts) {
        const result = execution.spawnSync({
            cmd: createReleaseBuildCommand(
                artifact,
                execution.runtimePath,
                releaseArtifactPath(execution.outputDirectory, artifact),
            ),
            cwd: execution.cwd,
            stderr: "inherit",
            stdout: "inherit",
        });

        if (result.exitCode !== 0) {
            throw new Error(
                `Build failed for ${artifact.target} (exit ${result.exitCode}).`,
            );
        }
    }
};
