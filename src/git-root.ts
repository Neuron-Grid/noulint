import { statSync } from "node:fs";

import { runGit } from "./git-command.ts";

type FileSystemError = {
    code?: string;
};

export const resolveGitRoot = (cwd: string): string => {
    let stats: ReturnType<typeof statSync>;

    try {
        stats = statSync(cwd);
    } catch (error) {
        if ((error as FileSystemError).code === "ENOENT") {
            throw new Error(`Target path does not exist: ${cwd}`);
        }

        throw error;
    }

    if (!stats.isDirectory()) {
        throw new Error(`Target path is not a directory: ${cwd}`);
    }

    return runGit(["rev-parse", "--show-toplevel"], cwd)
        .toString("utf8")
        .trim();
};
