import { expect, spyOn, test } from "bun:test";
import * as fs from "node:fs";
import { join } from "node:path";

import { collectReviewInput } from "@/src/adapters/source.ts";
import { runGit, withTemporaryRepository } from "@/test/git-test-helpers.ts";

const configuration = "exclude = []\n";

test("complete collection reads config twice for stability and parses unchanged bytes once", () => {
    withTemporaryRepository((cwd) => {
        fs.mkdirSync(join(cwd, ".noulint"));
        fs.writeFileSync(join(cwd, ".noulint/config.toml"), configuration);
        const reads = spyOn(fs, "readFileSync");
        const parses = spyOn(JSON, "parse");
        try {
            const input = collectReviewInput(cwd, "project", {
                completeContext: true,
            });
            expect(input.sourceContext).toEqual([
                {
                    path: ".noulint/config.toml",
                    content: configuration,
                    truncated: false,
                },
                {
                    path: "tracked.ts",
                    content: "export const tracked = 1;\n",
                    truncated: false,
                },
            ]);
            expect(input.snapshot?.exclusionConfig?.exclude).toEqual([]);
            expect(
                reads.mock.calls.filter(([path]) => typeof path === "number"),
            ).toHaveLength(3);
            expect(
                parses.mock.calls.filter(([text]) => text === '"exclude"'),
            ).toHaveLength(0);
        } finally {
            reads.mockRestore();
            parses.mockRestore();
        }
    });
});

test("config reuse is confined to one collection and staged content stays separate", () => {
    withTemporaryRepository((cwd) => {
        fs.mkdirSync(join(cwd, ".noulint"));
        fs.writeFileSync(join(cwd, ".noulint/config.toml"), configuration);
        runGit(cwd, ["add", ".noulint/config.toml"]);
        const first = collectReviewInput(cwd, "project", {
            completeContext: true,
        });
        const updated = 'exclude = ["tracked.ts"]\n';
        fs.writeFileSync(join(cwd, ".noulint/config.toml"), updated);
        const current = collectReviewInput(cwd, "project", {
            completeContext: true,
        });
        const staged = collectReviewInput(cwd, "staged", {
            completeContext: true,
        });
        expect(first.reviewablePaths).toEqual([
            ".noulint/config.toml",
            "tracked.ts",
        ]);
        expect(current.reviewablePaths).toEqual([".noulint/config.toml"]);
        expect(current.sourceContext[0]?.content).toBe(updated);
        expect(
            staged.sourceContext.find(
                ({ path }) => path === ".noulint/config.toml",
            )?.content,
        ).toBe(configuration);
        expect(staged.snapshot?.exclusionConfig?.exclude).toEqual([]);
    });
});

test.each(["changed", "restored", "unreadable", "malformed"])(
    "config reuse rejects a %s configuration during collection",
    (change) => {
        withTemporaryRepository((cwd) => {
            fs.mkdirSync(join(cwd, ".noulint"));
            const path = join(cwd, ".noulint/config.toml");
            fs.writeFileSync(path, configuration);
            const open = fs.openSync;
            const opens = spyOn(fs, "openSync").mockImplementation(
                (file, flags, mode) => {
                    const descriptor = open(file, flags, mode);
                    if (
                        typeof file !== "string" ||
                        !file.endsWith("/tracked.ts")
                    )
                        return descriptor;
                    switch (change) {
                        case "unreadable":
                            fs.unlinkSync(path);
                            fs.symlinkSync("tracked.ts", path);
                            break;
                        case "malformed":
                            fs.writeFileSync(
                                path,
                                "exclude = []\nexclude = []\n",
                            );
                            break;
                        case "restored":
                            fs.writeFileSync(
                                path,
                                'exclude = ["tracked.ts"]\n',
                            );
                            fs.writeFileSync(path, configuration);
                            // Keep the ABA observable on filesystems with coarse timestamps.
                            fs.utimesSync(path, 0, 0);
                            break;
                        default:
                            fs.writeFileSync(
                                path,
                                'exclude = ["tracked.ts"]\n',
                            );
                    }
                    return descriptor;
                },
            );
            try {
                expect(() =>
                    collectReviewInput(cwd, "project", {
                        completeContext: true,
                    }),
                ).toThrow(
                    /Source changed while the review snapshot|Invalid \.noulint\/config\.toml/u,
                );
            } finally {
                opens.mockRestore();
            }
        });
    },
);
