import { spyOn } from "bun:test";
import * as fs from "node:fs";
import { relative } from "node:path";
import { parentPort, workerData } from "node:worker_threads";
import {
    prepareReviewableFiles,
    readReviewableFiles,
} from "@/src/adapters/source/files.ts";
import type { SourceFileBatch } from "@/src/adapters/source/parallel.ts";

const port = parentPort;
if (port === null) throw new Error("Worker requires a parent port.");

const originalOpen = fs.openSync;
const originalRead = fs.readFileSync;
const { root } = workerData;
if (typeof root !== "string") throw new Error("Worker root is missing.");
const descriptors = new Map<number, string>();
const readCounts = new Map<string, number>();
let openCount = 0;
let maxOpen = 0;

const openSpy = spyOn(fs, "openSync").mockImplementation(
    (path, flags, mode) => {
        const descriptor = originalOpen(path, flags, mode);
        const relativePath =
            typeof path === "string" ? relative(root, path) : String(path);
        descriptors.set(descriptor, relativePath);
        openCount += 1;
        maxOpen = Math.max(
            maxOpen,
            openDescriptors(descriptors.keys(), fs.fstatSync),
        );
        return descriptor;
    },
);
const instrumentedRead = (descriptor: number) => {
    const relativePath = descriptors.get(descriptor);
    if (relativePath !== undefined) {
        readCounts.set(relativePath, (readCounts.get(relativePath) ?? 0) + 1);
        if (relativePath === "read-error.ts")
            throw new Error("instrumented read failure");
    }
    return originalRead(descriptor);
};
const readSpy = spyOn(fs, "readFileSync").mockImplementation(
    // The reader uses descriptor-only reads; Bun's spy type retains every fs overload.
    instrumentedRead as typeof fs.readFileSync,
);
const openDescriptors = (
    descriptors: Iterable<number>,
    stat: typeof fs.fstatSync,
) =>
    [...descriptors].filter((descriptor) => {
        try {
            stat(descriptor);
            return true;
        } catch (error) {
            if (
                error instanceof Error &&
                "code" in error &&
                error.code === "EBADF"
            )
                return false;
            throw error;
        }
    }).length;

port.on("message", (batch: SourceFileBatch | null) => {
    if (batch === null) {
        openSpy.mockRestore();
        readSpy.mockRestore();
        port.close();
        return;
    }

    try {
        const files = readReviewableFiles(batch.request, batch.paths, {
            index: undefined,
            pathStates: batch.pathStates,
            configuration: batch.configuration,
        });
        const value = prepareReviewableFiles(files, batch.request);
        const remaining = openDescriptors(descriptors.keys(), fs.fstatSync);
        port.postMessage({
            ok: true,
            value: {
                ...value,
                metrics: {
                    readCounts: Object.fromEntries(readCounts),
                    openCount,
                    closeCount: openCount - remaining,
                    maxOpen,
                    openDescriptors: remaining,
                },
            },
        });
    } catch (error) {
        port.postMessage({ ok: false, error });
    }
});
