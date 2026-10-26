import { execFileSync } from "node:child_process";

import type { GitRunner } from "@/src/git/model.ts";

export type { GitRunner } from "@/src/git/model.ts";

export const GIT_MAX_BUFFER_BYTES = 32 * 1024 * 1024;

const GIT_LOCAL_ENV_VARS = [
    "GIT_ALTERNATE_OBJECT_DIRECTORIES",
    "GIT_CONFIG",
    "GIT_CONFIG_PARAMETERS",
    "GIT_CONFIG_COUNT",
    "GIT_OBJECT_DIRECTORY",
    "GIT_DIR",
    "GIT_WORK_TREE",
    "GIT_IMPLICIT_WORK_TREE",
    "GIT_GRAFT_FILE",
    "GIT_INDEX_FILE",
    "GIT_NO_REPLACE_OBJECTS",
    "GIT_REPLACE_REF_BASE",
    "GIT_PREFIX",
    "GIT_SHALLOW_FILE",
    "GIT_COMMON_DIR",
] as const;

type GitExecution = Readonly<{
    output: number | "pipe";
    environment: NodeJS.ProcessEnv;
}>;

/** Rejects repository-local Git overrides from the supplied environment. */
const assertNoRepositoryLocalEnvironment = (environment: NodeJS.ProcessEnv) => {
    if (GIT_LOCAL_ENV_VARS.some((name) => environment[name] !== undefined)) {
        throw new Error(
            "Git repository-local environment overrides are not supported; unset them before running Noulint.",
        );
    }
};

const executeGit = (
    args: readonly string[],
    cwd: string,
    input: Buffer | undefined,
    { output, environment }: GitExecution,
) => {
    assertNoRepositoryLocalEnvironment(environment);

    try {
        return execFileSync("git", [...args], {
            cwd,
            encoding: "buffer",
            maxBuffer: GIT_MAX_BUFFER_BYTES,
            input,
            stdio: [input === undefined ? "ignore" : "pipe", output, "pipe"],
        });
    } catch (error) {
        if (
            error instanceof Error &&
            "code" in error &&
            error.code === "ENOENT"
        ) {
            throw new Error("Git is required but was not found in PATH.");
        }

        throw error;
    }
};

/** Binds Git execution to an explicit process environment. */
export const createGitRunner =
    (environment: NodeJS.ProcessEnv): GitRunner =>
    (args, cwd, input) =>
        executeGit(args, cwd, input, { output: "pipe", environment });

/** Binds descriptor-output Git execution to an explicit process environment. */
export const createGitFileRunner =
    (environment: NodeJS.ProcessEnv) =>
    (args: readonly string[], cwd: string, input: Buffer, output: number) => {
        executeGit(args, cwd, input, { output, environment });
    };

export const runGit: GitRunner = createGitRunner(process.env);

/** Writes Git output directly to a descriptor without buffering the full response. */
export const runGitToFile = createGitFileRunner(process.env);
