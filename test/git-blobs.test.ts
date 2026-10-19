import { describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { parseGitBlobBatch, withGitBlobs } from "@/src/git/blobs.ts";
import { runGit, withTemporaryRepository } from "@/test/git-test-helpers.ts";

const makeBatch = (entries: readonly { oid: string; body: Buffer }[]) =>
    Buffer.concat(
        entries.flatMap(({ oid, body }) => [
            Buffer.from(`${oid} blob ${body.length}\n`),
            body,
            Buffer.from("\n"),
        ]),
    );

const readBatch = (batch: Buffer) => (position: number, length: number) =>
    batch.subarray(position, position + length);

const validOid = "a".repeat(40);

describe("parseGitBlobBatch", () => {
    test("uses byte framing for empty, binary, and header-like blob contents", () => {
        const binary = Buffer.from([0, 10, 255, 0]);
        const text = Buffer.from(`${validOid} blob 4\n`);
        const batch = makeBatch([
            { oid: validOid, body: Buffer.alloc(0) },
            { oid: "b".repeat(40), body: binary },
            { oid: "c".repeat(40), body: text },
        ]);

        const parsed = parseGitBlobBatch(
            [validOid, "b".repeat(40), "c".repeat(40)],
            readBatch(batch),
            batch.length,
        );

        expect(parsed.get(validOid)).toEqual({ position: 48, size: 0 });
        expect(parsed.get("b".repeat(40))).toEqual({ position: 97, size: 4 });
        expect(parsed.get("c".repeat(40))).toEqual({ position: 151, size: 48 });
        expect(batch.subarray(97, 101)).toEqual(binary);
        expect(batch.subarray(151, 199)).toEqual(text);
    });
});

describe("parseGitBlobBatch failures", () => {
    test.each([
        ["missing object", Buffer.from(`${validOid} missing\n`), [validOid]],
        [
            "wrong object ID",
            makeBatch([{ oid: "b".repeat(40), body: Buffer.from("x") }]),
            [validOid],
        ],
        [
            "wrong object type",
            Buffer.from(`${validOid} tree 0\n\n`),
            [validOid],
        ],
        ["malformed size", Buffer.from(`${validOid} blob 01\nx\n`), [validOid]],
        [
            "unsafe size",
            Buffer.from(`${validOid} blob 9007199254740992\n`),
            [validOid],
        ],
        ["short header", Buffer.from(`${validOid} blob `), [validOid]],
        ["short body", Buffer.from(`${validOid} blob 3\nab\n`), [validOid]],
        [
            "bad body delimiter",
            Buffer.from(`${validOid} blob 1\nx!`),
            [validOid],
        ],
        [
            "extra output",
            Buffer.concat([
                makeBatch([{ oid: validOid, body: Buffer.from("x") }]),
                Buffer.from("x"),
            ]),
            [validOid],
        ],
    ])("rejects %s", (_name, batch, objectIds) => {
        expect(() =>
            parseGitBlobBatch(objectIds, readBatch(batch), batch.length),
        ).toThrow();
    });
});

describe("withGitBlobs staged content", () => {
    test("reads staged bytes by object ID, including empty, binary, and duplicate blobs", () => {
        withTemporaryRepository((cwd) => {
            const empty = Buffer.alloc(0);
            const binary = Buffer.from([0, 1, 10, 255]);
            const shared = Buffer.from("same blob\n");
            const ids = [
                writeAndStage(cwd, "empty.bin", empty),
                writeAndStage(cwd, "binary.bin", binary),
                writeAndStage(cwd, "one.ts", shared),
                writeAndStage(cwd, "two.ts", shared),
            ];
            const contents = withGitBlobs(ids, cwd, (readBlob) =>
                ids.map((id) => readBlob(id)),
            );

            expect(contents).toEqual([empty, binary, shared, shared]);
        });
    });

    test("returns the staged version when the working tree has unstaged edits", () => {
        withTemporaryRepository((cwd) => {
            const staged = Buffer.from("staged content\n");
            const path = join(cwd, "tracked.ts");
            writeFileSync(path, staged);
            runGit(cwd, ["add", "tracked.ts"]);
            writeFileSync(path, "working tree content\n");
            const oid = indexOid(cwd, "tracked.ts");

            expect(
                withGitBlobs([oid], cwd, (readBlob) => readBlob(oid)),
            ).toEqual(staged);
        });
    });

    test("handles unusual names, symlinks, and a staged rename", () => {
        withTemporaryRepository((cwd) => {
            const oddName = "space name\n雪.ts";
            const staged = Buffer.from("unusual path\n");
            writeFileSync(join(cwd, oddName), staged);
            runGit(cwd, ["add", "--", oddName]);

            mkdirSync(join(cwd, "links"));
            symlinkSync("../tracked.ts", join(cwd, "links", "source-link"));
            runGit(cwd, ["add", "--", "links/source-link"]);
            runGit(cwd, ["mv", "tracked.ts", "renamed.ts"]);

            const ids = [
                indexOid(cwd, oddName),
                indexOid(cwd, "links/source-link"),
                indexOid(cwd, "renamed.ts"),
            ];
            const contents = withGitBlobs(ids, cwd, (readBlob) =>
                ids.map((id) => readBlob(id)),
            );

            expect(contents).toEqual([
                staged,
                Buffer.from("../tracked.ts"),
                Buffer.from("export const tracked = 1;\n"),
            ]);
        });
    });
});

describe("withGitBlobs size limits", () => {
    test("allows aggregate output above 32 MiB while enforcing the per-blob limit", () => {
        withTemporaryRepository((cwd) => {
            const first = Buffer.alloc(18 * 1024 * 1024, 0x31);
            const second = Buffer.alloc(18 * 1024 * 1024, 0x72);
            const firstId = writeAndStage(cwd, "first.bin", first);
            const secondId = writeAndStage(cwd, "second.bin", second);
            const contents = withGitBlobs(
                [firstId, secondId],
                cwd,
                (readBlob) => [readBlob(firstId), readBlob(secondId)],
            );
            expect(contents).toEqual([first, second]);

            const tooLarge = writeAndStage(
                cwd,
                "too-large.bin",
                Buffer.alloc(32 * 1024 * 1024 + 1, 0x43),
            );
            expect(() =>
                withGitBlobs([tooLarge], cwd, (readBlob) => readBlob(tooLarge)),
            ).toThrow("Staged blob exceeds the Git output size limit.");
        });
    });
});

describe("withGitBlobs failures", () => {
    test("does not start Git for an empty ID list", () => {
        expect(
            withGitBlobs([], "/path/that/does/not/exist", () => "empty"),
        ).toBe("empty");
    });

    test("rejects Git failures and index entries whose object is missing", () => {
        expect(() =>
            withGitBlobs([validOid], "/path/that/does/not/exist", () => null),
        ).toThrow();

        withTemporaryRepository((cwd) => {
            const missingOid = execFileSync("git", ["hash-object", "--stdin"], {
                cwd,
                input: "missing object body",
                encoding: "utf8",
            }).trim();
            runGit(cwd, [
                "update-index",
                "--add",
                "--cacheinfo",
                `100644,${missingOid},missing.bin`,
            ]);

            expect(() =>
                withGitBlobs([missingOid], cwd, (readBlob) =>
                    readBlob(missingOid),
                ),
            ).toThrow();
        });
    });
});

const writeAndStage = (cwd: string, path: string, content: Buffer) => {
    writeFileSync(join(cwd, path), content);
    runGit(cwd, ["add", "--", path]);
    return indexOid(cwd, path);
};

const indexOid = (cwd: string, path: string) =>
    execFileSync("git", ["rev-parse", `:${path}`], {
        cwd,
        encoding: "utf8",
    }).trim();
