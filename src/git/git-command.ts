import { execFileSync } from "node:child_process";

type GitExecError = {
    code?: string;
};

export type GitRunner = (
    args: readonly string[],
    cwd: string,
    input?: Buffer,
) => Buffer;

export const runGit: GitRunner = (args, cwd, input) => {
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
