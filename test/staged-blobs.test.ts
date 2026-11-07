import { expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import {
    mkdirSync,
    mkdtempSync,
    readdirSync,
    readFileSync,
    renameSync,
    rmSync,
    symlinkSync,
    writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
    captureGitIndex,
    withIndexFileReader,
} from "@/src/adapters/source/git.ts";
import type { ReviewInput } from "@/src/audit/input.ts";
import { runGit, withTemporaryRepository } from "@/test/git-test-helpers.ts";

const withGitTrace = (
    run: (
        cwd: string,
        collect: () => {
            input: ReviewInput;
            commands: { args: string[]; input: string | null }[];
        },
    ) => void,
    fault?: "metadata" | "body" | "command",
) =>
    withTemporaryRepository((cwd) => {
        const directory = mkdtempSync(join(tmpdir(), "noulint-git-trace-"));
        const log = join(directory, "commands.jsonl");
        const realGit = Bun.which("git");
        if (realGit === null) throw new Error("Git is required for this test.");
        const wrapper = `#!${process.execPath} --no-env-file
import { appendFileSync, readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
const args = process.argv.slice(2);
const input = args[0] === "cat-file" && args[1].startsWith("--batch") ? readFileSync(0) : undefined;
appendFileSync(${JSON.stringify(log)}, JSON.stringify({ args, input: input?.toString() ?? null }) + "\\n");
const fault = ${JSON.stringify(fault ?? null)};
if (args[0] === "cat-file" && (fault === "command" || (fault === "metadata" && args[1] === "--batch-check") || (fault === "body" && args[1] === "--batch"))) {
    process.stdout.write("broken\\n");
    process.exit(fault === "command" ? 1 : 0);
}
execFileSync(${JSON.stringify(realGit)}, args, {
    input, stdio: [input === undefined ? "inherit" : "pipe", "inherit", "inherit"],
});
`;
        writeFileSync(join(directory, "git"), wrapper, { mode: 0o700 });
        const module = new URL("../src/adapters/source.ts", import.meta.url)
            .href;
        const script = `import { collectReviewInput } from ${JSON.stringify(module)};
process.stdout.write(JSON.stringify(collectReviewInput(process.cwd(), "staged")));`;
        try {
            run(cwd, () => {
                const output = execFileSync(
                    process.execPath,
                    ["--no-env-file", "-e", script],
                    {
                        cwd,
                        env: {
                            ...process.env,
                            TMPDIR: directory,
                            PATH: `${directory}:${process.env["PATH"] ?? ""}`,
                        },
                    },
                );
                const input: ReviewInput = JSON.parse(output.toString());
                const commands: { args: string[]; input: string | null }[] =
                    readFileSync(log, "utf8")
                        .trim()
                        .split("\n")
                        .map((line) => JSON.parse(line));
                return { input, commands };
            });
        } finally {
            const remaining = readdirSync(directory).filter((name) =>
                name.startsWith("noulint-blobs-"),
            );
            rmSync(directory, { recursive: true, force: true });
            expect(remaining).toEqual([]);
        }
    });

// The executable Git wrapper uses a POSIX shebang; byte-protocol tests run on every platform.
test.skipIf(process.platform === "win32").each([1, 100])(
    "%i staged files use two Git processes and request identical objects once",
    (count) => {
        withGitTrace((cwd, collect) => {
            const names = Array.from(
                { length: count },
                (_, i) => `file${i}.ts`,
            );
            const contents = new Map(
                names.map((name, i) => [
                    name,
                    `INDEX_CONTENT_${Math.floor(i / 2)}\n`,
                ]),
            );
            for (const [name, content] of contents) {
                writeFileSync(join(cwd, name), content);
            }
            runGit(cwd, ["add", "--", ...names]);
            for (const name of names) {
                writeFileSync(join(cwd, name), "UNSTAGED_CONTENT\n");
            }

            const { input, commands } = collect();
            expect(input.sourceContext).toHaveLength(count);
            expect(
                input.sourceContext.every(
                    ({ path, content }) => content === contents.get(path),
                ),
            ).toBe(true);
            expect(JSON.stringify(input)).not.toContain("UNSTAGED_CONTENT");
            const blobCommands = commands.filter(
                ({ args }) => args[0] === "cat-file",
            );
            expect(blobCommands).toHaveLength(2);
            expect(blobCommands.map(({ args }) => args)).toEqual([
                ["cat-file", "--batch-check"],
                ["cat-file", "--batch"],
            ]);
            const requested = blobCommands[1]?.input?.trim().split("\n") ?? [];
            expect(requested).toHaveLength(Math.ceil(count / 2));
            expect(new Set(requested).size).toBe(requested.length);
            expect(
                requested.every((id) =>
                    /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/u.test(id),
                ),
            ).toBe(true);
            expect(commands.length).toBeLessThanOrEqual(16);
        });
    },
);

test.skipIf(process.platform === "win32")(
    "oversized staged blobs are rejected before their contents are retrieved",
    () => {
        withGitTrace((cwd, collect) => {
            writeFileSync(
                join(cwd, "large.bin"),
                Buffer.alloc(32 * 1024 * 1024 + 1),
            );
            writeFileSync(join(cwd, "tracked.ts"), "SMALL_STAGED_CONTENT\n");
            runGit(cwd, ["add", "--", "large.bin", "tracked.ts"]);
            const oid =
                captureGitIndex(cwd).entriesByPath.get("large.bin")?.[0]
                    ?.objectId;
            expect(oid).toBeDefined();

            const { input, commands } = collect();
            expect(input.skippedUnsupported).toContainEqual({
                path: "large.bin",
                reason: "read-error",
                message: "Staged blob exceeds the Git output size limit.",
            });
            expect(input.sourceContext).toContainEqual({
                path: "tracked.ts",
                content: "SMALL_STAGED_CONTENT\n",
                truncated: false,
            });
            const batch = commands.find(({ args }) => args[1] === "--batch");
            expect(batch).toBeDefined();
            expect(batch?.input).not.toContain(oid ?? "MISSING_OID");
        });
    },
);

test
    .skipIf(process.platform === "win32")
    .each(["metadata", "body", "command"] as const)(
    "a failed or malformed %s batch aborts collection",
    (fault) => {
        withGitTrace((cwd, collect) => {
            writeFileSync(join(cwd, "tracked.ts"), "INDEX_CONTENT\n");
            runGit(cwd, ["add", "tracked.ts"]);
            expect(collect).toThrow();
        }, fault);
    },
);

test.skipIf(process.platform === "win32")(
    "batch selection preserves rename, empty/binary files, special names and pre-read exclusions",
    () =>
        withGitTrace((cwd, collect) => {
            const special = "空白 '[$];\n名前.ts";
            renameSync(join(cwd, "tracked.ts"), join(cwd, "renamed.ts"));
            writeFileSync(join(cwd, special), "SPECIAL_INDEX\n");
            writeFileSync(join(cwd, "empty.ts"), "");
            writeFileSync(
                join(cwd, "binary.dat"),
                Buffer.from([0, 255, 10, 1]),
            );
            writeFileSync(join(cwd, "ignored.ts"), "IGNORED_BYTES\n");
            writeFileSync(join(cwd, "excluded.ts"), "EXCLUDED_BYTES\n");
            writeFileSync(join(cwd, "package-lock.json"), "GENERATED_BYTES\n");
            writeFileSync(join(cwd, ".gitignore"), "ignored.ts\n");
            mkdirSync(join(cwd, ".noulint"));
            const configurationPath = join(cwd, ".noulint/config.toml");
            writeFileSync(configurationPath, 'exclude = ["excluded.ts"]');
            symlinkSync("missing-target.ts", join(cwd, "link.ts"));
            runGit(cwd, ["add", "-f", "--", "."]);
            const index = captureGitIndex(cwd);

            const { input, commands } = collect();
            expect(input.sourceContext).toContainEqual({
                path: special,
                content: "SPECIAL_INDEX\n",
                truncated: false,
            });
            expect(input.sourceContext).toContainEqual({
                path: "empty.ts",
                content: "",
                truncated: false,
            });
            expect(input.reviewablePaths).toContain("renamed.ts");
            expect(input.reviewablePaths).not.toContain("tracked.ts");
            expect(input.skippedGenerated).toContain("binary.dat");
            expect(input.skippedGenerated).toContain("package-lock.json");
            expect(input.skippedUnsupported).toContainEqual({
                path: "link.ts",
                reason: "symbolic-link",
            });
            const batch = commands.find(({ args }) => args[1] === "--batch");
            expect(batch).toBeDefined();
            for (const path of [
                "ignored.ts",
                "excluded.ts",
                "package-lock.json",
                "link.ts",
            ]) {
                const oid = index.entriesByPath.get(path)?.[0]?.objectId;
                expect(oid).toBeDefined();
                expect(batch?.input).not.toContain(oid ?? "MISSING_OID");
            }
            expect(JSON.stringify(input.sourceContext)).not.toMatch(
                /IGNORED_BYTES|EXCLUDED_BYTES|GENERATED_BYTES/u,
            );
        }),
);

test("unmerged and deleted index entries remain unavailable without retrieving conflict blobs", () => {
    withTemporaryRepository((cwd) => {
        const oid =
            captureGitIndex(cwd).entriesByPath.get("tracked.ts")?.[0]?.objectId;
        if (oid === undefined) throw new Error("Missing test index entry.");
        execFileSync("git", ["update-index", "--index-info"], {
            cwd,
            input: `100644 ${oid} 1\tconflict.ts\n100644 ${oid} 2\tconflict.ts\n100644 ${oid} 3\tconflict.ts\n`,
        });
        const index = captureGitIndex(cwd);
        const results = withIndexFileReader(
            index,
            ["conflict.ts", "deleted.ts"],
            cwd,
            (read) =>
                ["conflict.ts", "deleted.ts"].map((path) => read(path, cwd)),
        );
        expect(results).toEqual([
            {
                kind: "read-error",
                message: "Staged source entry is unavailable.",
            },
            {
                kind: "read-error",
                message: "Staged source entry is unavailable.",
            },
        ]);
    });
});
