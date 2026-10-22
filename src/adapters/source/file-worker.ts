import { parentPort } from "node:worker_threads";
import {
    prepareReviewableFiles,
    readReviewableFiles,
} from "@/src/adapters/source/files.ts";
import type { SourceFileBatch } from "@/src/adapters/source/parallel.ts";
import { settle } from "@/src/shared/async.ts";

const port = parentPort;
if (port === null)
    throw new Error("Source file worker requires a parent port.");

port.on("message", async (batch: SourceFileBatch | null) => {
    if (batch === null) {
        port.close();
        return;
    }
    const result = await settle(() => {
        const files = readReviewableFiles(batch.request, batch.paths, {
            index: undefined,
            pathStates: batch.pathStates,
            configuration: batch.configuration,
        });
        return prepareReviewableFiles(files, batch.request);
    });
    port.postMessage(result);
});
