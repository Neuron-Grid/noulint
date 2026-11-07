import type { MessagePort } from "node:worker_threads";
import { parentPort, workerData } from "node:worker_threads";

const control = workerData.control as MessagePort;
const workerId = workerData.workerId as number;
const crashAt = workerData.crashAt as string | undefined;
const exitAt = workerData.exitAt as string | undefined;
let releaseCurrent: (() => void) | undefined;
let released: string | undefined;
let current: string | undefined;

control.on("message", (message: { type: "release"; id: string }) => {
    if (releaseCurrent !== undefined && current === message.id) {
        releaseCurrent();
        releaseCurrent = undefined;
        current = undefined;
    } else {
        released = message.id;
    }
});

const port = parentPort;
if (port === null) throw new Error("Worker requires a parent port.");

port.on("message", async (batch: { paths: readonly string[] } | null) => {
    if (batch === null) {
        control.postMessage({ type: "closed", workerId });
        port.close();
        control.close();
        return;
    }

    const id = batch.paths[0];
    if (id === undefined) throw new Error("Test batch is empty.");
    current = id;
    control.postMessage({ type: "started", workerId, id });
    if (id === crashAt) {
        control.postMessage({ type: "crashing", workerId, id });
        throw new Error(`worker crash: ${id}`);
    }
    if (id === exitAt) {
        control.postMessage({ type: "exiting", workerId, id });
        port.close();
        control.close();
        return;
    }
    await new Promise<void>((resolve) => {
        if (released === id) {
            released = undefined;
            current = undefined;
            resolve();
        } else {
            releaseCurrent = resolve;
        }
    });

    if (id.startsWith("error-")) {
        port.postMessage({
            ok: false,
            error: new Error(`failed ${id}`),
        });
        return;
    }
    port.postMessage({
        ok: true,
        value: {
            files: [{ path: id }],
            exclusions: [],
            skippedSensitive: [],
            skippedGenerated: [],
            skippedUnsupported: [],
            sourceContext: [],
        },
    });
});
