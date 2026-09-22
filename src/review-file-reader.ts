import { lstatSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

export type ReviewFileReadResult =
    | { kind: "content"; content: Buffer }
    | {
          kind: "unsupported";
          reason: "not-regular-file" | "symbolic-link";
      }
    | { kind: "read-error"; message: string };

export type ReviewFileReader = (
    path: string,
    cwd: string,
) => ReviewFileReadResult;

const errorMessage = (error: unknown): string =>
    error instanceof Error ? error.message : String(error);

export const readWorkingTreeFile: ReviewFileReader = (path, cwd) => {
    try {
        const absolutePath = resolve(cwd, path);
        const stats = lstatSync(absolutePath);

        if (stats.isSymbolicLink()) {
            return { kind: "unsupported", reason: "symbolic-link" };
        }

        if (!stats.isFile()) {
            return { kind: "unsupported", reason: "not-regular-file" };
        }

        return { kind: "content", content: readFileSync(absolutePath) };
    } catch (error) {
        return { kind: "read-error", message: errorMessage(error) };
    }
};
