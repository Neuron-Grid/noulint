import { execFileSync } from "node:child_process";

type GitExecError = {
    code?: string;
};

export type GitRunner = (
    args: readonly string[],
    cwd: string,
) => Buffer;

export const runGit: GitRunner = = (args: readonly string[], cwd: string): Buffer => {
    try {
        return execFileSync("git", [...args], {
            cwd,
            encoding: "buffer",
            maxBuffer: 32 * 1024 * 1024,
            stdio: ["ignore", "pipe", "pipe"],
        });
    } catch (error) {
        if ((error as GitExecError).code === "ENOENT") {
            throw new Error("Git is required but was not found in PATH.");
        }

        throw error;
    }
};
