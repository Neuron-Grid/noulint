import { lstatSync, readFileSync } from "node:fs";
import { isAbsolute, relative, resolve, sep } from "node:path";
import type { CheckoutRead } from "./verify.ts";

const isNotFound = (error: unknown) =>
    error instanceof Error &&
    "code" in error &&
    (error.code === "ENOENT" || error.code === "ENOTDIR");

/**
 * Reads one snapshot path inside the checkout without following symlinks.
 * Returns the file's bytes, `undefined` when it does not exist, or why it
 * could not be read.
 */
export const sourceReaderFor =
    (root: string) =>
    (path: string): CheckoutRead => {
        const target = resolve(root, path);
        const fromRoot = relative(root, target);
        if (
            isAbsolute(path) ||
            fromRoot === "" ||
            fromRoot === ".." ||
            fromRoot.startsWith(`..${sep}`) ||
            isAbsolute(fromRoot)
        ) {
            return { problem: "is outside the checkout" };
        }
        try {
            if (!lstatSync(target).isFile())
                return { problem: "is not a regular file" };
            return readFileSync(target);
        } catch (error) {
            return isNotFound(error)
                ? undefined
                : { problem: "could not be read" };
        }
    };
