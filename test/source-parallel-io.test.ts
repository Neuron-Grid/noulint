import { expect, test } from "bun:test";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { Worker } from "node:worker_threads";
import { openCollectionPass } from "@/src/adapters/source/collection-pass.ts";
import type { SourceFileBatch } from "@/src/adapters/source/parallel.ts";
import { runSourceFileBatches } from "@/src/adapters/source/parallel.ts";
import { sourceStrategies } from "@/src/adapters/source/strategies.ts";
import { runGit, withTemporaryRepository } from "@/test/git-test-helpers.ts";

const createBatch = async (root: string) => {
    const contents = new Map([
        ["tracked.ts", "export const tracked = 1;\n"],
        ["second.ts", "export const second = 2;\n"],
        ["read-error.ts", "export const error = 3;\n"],
    ]);
    for (const [path, content] of contents) {
        await Bun.write(join(root, path), content);
        runGit(root, ["add", path]);
    }
    await mkdir(join(root, ".noulint"));
    await Bun.write(join(root, ".noulint/config.toml"), "exclude = []\n");
    const pass = openCollectionPass({
        root,
        source: "project",
        strategy: sourceStrategies.project,
        completeContext: true,
    });
    return {
        request: {
            root,
            source: "project",
            options: { completeContext: true },
        },
        paths: [".noulint/config.toml", ...contents.keys()].sort(),
        pathStates: pass.pathStates,
        configuration: pass.configuration,
    } satisfies SourceFileBatch;
};

test("reads selected files once and closes descriptors after a read error", async () => {
    await withTemporaryRepository(async (root) => {
        const batch = await createBatch(root);
        const worker = () =>
            new Worker(
                new URL("./fixtures/source-io-worker.ts", import.meta.url),
                { env: {}, workerData: { root } },
            );
        const results = await runSourceFileBatches([batch], 1, worker);
        const result = results[0];
        if (result === undefined) throw new Error("Worker result is missing.");
        expect(result.sourceContext.map(({ path }) => path)).toEqual([
            ".noulint/config.toml",
            "second.ts",
            "tracked.ts",
        ]);
        expect(result.skippedUnsupported).toEqual([
            {
                path: "read-error.ts",
                reason: "read-error",
                message: "instrumented read failure",
            },
        ]);
        if (!("metrics" in result))
            throw new Error("Worker metrics are missing.");
        expect(result.metrics).toEqual({
            readCounts: { "read-error.ts": 1, "second.ts": 1, "tracked.ts": 1 },
            openCount: 3,
            closeCount: 3,
            maxOpen: 1,
            openDescriptors: 0,
        });
    });
});
