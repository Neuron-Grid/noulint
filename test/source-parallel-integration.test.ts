import { expect, test } from "bun:test";
import { mkdirSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
    collectReviewInput,
    collectReviewInputAsync,
} from "@/src/adapters/source.ts";
import { runGit, withTemporaryRepository } from "@/test/git-test-helpers.ts";

const populate = (cwd: string, count = 1024) => {
    const paths = Array.from(
        { length: count },
        (_, index) => `source-${String(index).padStart(4, "0")}.ts`,
    );
    for (const [index, path] of paths.entries())
        writeFileSync(
            join(cwd, path),
            `export const value = "日本語${index}";\r\n`,
        );
    return paths;
};

test.serial.each(["project", "working-tree", "staged"] as const)(
    "parallel collection preserves complete %s snapshots and staged isolation",
    async (source) => {
        await withTemporaryRepository(async (cwd) => {
            const paths = populate(cwd);
            mkdirSync(join(cwd, ".noulint"));
            writeFileSync(join(cwd, ".noulint/config.toml"), "exclude = []\n");
            runGit(cwd, ["add", "."]);
            for (const path of paths)
                writeFileSync(join(cwd, path), "unstaged content\n");
            const sequential = collectReviewInput(cwd, source, {
                completeContext: true,
            });
            const parallel = await collectReviewInputAsync(
                cwd,
                source,
                { completeContext: true },
                4,
            );
            expect(parallel).toEqual(sequential);
            if (source === "project")
                expect(
                    await collectReviewInputAsync(
                        cwd,
                        source,
                        { completeContext: true },
                        1,
                    ),
                ).toEqual(sequential);
            expect(parallel.reviewablePaths).toEqual([
                ...(source === "working-tree" ? [] : [".noulint/config.toml"]),
                ...paths,
                ...(source === "project" ? ["tracked.ts"] : []),
            ]);
            expect(
                parallel.sourceContext.find(({ path }) => path === paths[0])
                    ?.content,
            ).toBe(
                source === "staged"
                    ? 'export const value = "日本語0";\r\n'
                    : "unstaged content\n",
            );
            expect(parallel.snapshot?.files).toHaveLength(
                parallel.reviewablePaths.length,
            );
            expect(Object.isFrozen(parallel)).toBe(true);
        });
    },
);

test.serial(
    "parallel collection retains exclusions, empty files, BOM, binary classification, and no-follow policy",
    async () => {
        await withTemporaryRepository(async (cwd) => {
            populate(cwd);
            mkdirSync(join(cwd, ".noulint"));
            mkdirSync(join(cwd, "ignored"));
            writeFileSync(
                join(cwd, ".noulint/config.toml"),
                'exclude = ["ignored/"]\n',
            );
            writeFileSync(join(cwd, "ignored", "hidden.ts"), "excluded\n");
            writeFileSync(join(cwd, "empty.ts"), "");
            writeFileSync(join(cwd, "bom.ts"), "\uFEFFconst value = 1;\n");
            writeFileSync(join(cwd, "binary.ts"), Buffer.from([65, 0, 66]));
            writeFileSync(join(cwd, ".env"), "sensitive fixture\n");
            symlinkSync("tracked.ts", join(cwd, "link.ts"));
            const input = await collectReviewInputAsync(
                cwd,
                "project",
                { completeContext: true },
                4,
            );
            expect(input).toEqual(
                collectReviewInput(cwd, "project", { completeContext: true }),
            );
            expect(
                input.sourceContext.find(({ path }) => path === "empty.ts"),
            ).toEqual({ path: "empty.ts", content: "", truncated: false });
            expect(
                input.sourceContext.find(({ path }) => path === "bom.ts")
                    ?.content,
            ).toBe("\uFEFFconst value = 1;\n");
            expect(input.skippedGenerated).toEqual(["binary.ts"]);
            expect(input.skippedSensitive).toEqual([".env"]);
            expect(input.skippedUnsupported).toEqual([
                { path: "link.ts", reason: "symbolic-link" },
            ]);
            expect(input.reviewablePaths).not.toContain("ignored/hidden.ts");
        });
    },
);

test.serial.each([
    "modified",
    "restored",
    "added",
    "deleted",
    "symlink",
    "configuration",
])(
    "parallel snapshot rejects %s input while workers are running",
    async (change) => {
        await withTemporaryRepository(async (cwd) => {
            const paths = populate(cwd);
            mkdirSync(join(cwd, ".noulint"));
            writeFileSync(join(cwd, ".noulint/config.toml"), "exclude = []\n");
            const path = join(cwd, paths[0] ?? "");
            const pending = collectReviewInputAsync(
                cwd,
                "project",
                { completeContext: true },
                4,
            );
            switch (change) {
                case "added":
                    writeFileSync(join(cwd, "added.ts"), "new\n");
                    break;
                case "deleted":
                    unlinkSync(path);
                    break;
                case "symlink":
                    unlinkSync(path);
                    symlinkSync("tracked.ts", path);
                    break;
                case "configuration":
                    writeFileSync(
                        join(cwd, ".noulint/config.toml"),
                        'exclude = ["tracked.ts"]\n',
                    );
                    break;
                case "restored":
                    writeFileSync(path, "modified\n");
                    writeFileSync(path, 'export const value = "日本語0";\r\n');
                    break;
                default:
                    writeFileSync(path, "modified\n");
            }
            await expect(pending).rejects.toThrow(
                /Source changed while the review snapshot was being collected/u,
            );
        });
    },
);

test.serial(
    "parallel collection rejects invalid UTF-8 without publishing a partial snapshot",
    async () => {
        await withTemporaryRepository(async (cwd) => {
            const paths = populate(cwd);
            writeFileSync(
                join(cwd, paths[64] ?? ""),
                Buffer.from([0xff, 0xfe]),
            );
            await expect(
                collectReviewInputAsync(
                    cwd,
                    "project",
                    { completeContext: true },
                    4,
                ),
            ).rejects.toThrow(/encoded data|utf-8/iu);
        });
    },
);
