import { execFileSync } from "node:child_process";

import type { GitRunner } from "@/src/type/git.ts";

export type { GitRunner } from "@/src/type/git.ts";

type GitExecError = {
    code?: string;
};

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

export const runGit: GitRunner = (args, cwd, input) => {
    if (GIT_LOCAL_ENV_VARS.some((name) => process.env[name] !== undefined)) {
        throw new Error(
            "Git repository-local environment overrides are not supported; unset them before running Noulint.",
        );
    }

    try {
        return execFileSync("git", [...args], {
            cwd,
            encoding: "buffer",
            maxBuffer: 32 * 1024 * 1024,
            input,
            stdio: [input === undefined ? "ignore" : "pipe", "pipe", "pipe"],
        });
    } catch (error) {
        if ((error as GitExecError).code === "ENOENT") {
            throw new Error("Git is required but was not found in PATH.");
        }

        throw error;
    }
};
