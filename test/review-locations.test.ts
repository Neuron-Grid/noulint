import { expect, test } from "bun:test";

import { buildLocationCandidates } from "@/src/review/locations.ts";
import type { ReviewInput } from "@/src/type/review/source.ts";

const labels = {
    change: "test",
    noChanges: "No changes.",
    noReviewableChanges: "No reviewable source.",
    noDiff: "No diff.",
};

const createInput = (overrides: Partial<ReviewInput> = {}): ReviewInput => ({
    source: "project",
    labels,
    changedPaths: [],
    reviewablePaths: [],
    diff: "",
    sourceContext: [],
    skippedSensitive: [],
    skippedGenerated: [],
    skippedUnsupported: [],
    ...overrides,
});

test("project candidates cover 64 physical lines with a 48-line stride", () => {
    const content = Array.from(
        { length: 65 },
        (_, index) => `line${index + 1}`,
    ).join("\n");
    const coverage = buildLocationCandidates(
        createInput({
            sourceContext: [
                { path: "src/large.ts", content, truncated: false },
            ],
        }),
    );

    expect(
        coverage.candidates.map(({ id, locations }) => ({ id, locations })),
    ).toEqual([
        {
            id: "c1",
            locations: [
                {
                    path: "src/large.ts",
                    side: "project",
                    startLine: 1,
                    endLine: 64,
                },
            ],
        },
        {
            id: "c2",
            locations: [
                {
                    path: "src/large.ts",
                    side: "project",
                    startLine: 49,
                    endLine: 65,
                },
            ],
        },
    ]);
    expect(coverage.candidates[0]?.content.startsWith("line1\n")).toBe(true);
    expect(coverage.candidates[0]?.content.endsWith("line64\n")).toBe(true);
    expect(coverage.candidates[0]?.content).not.toContain("line65");
    expect(coverage.candidates[1]?.content.startsWith("line49\n")).toBe(true);
    expect(coverage.candidates[1]?.content.endsWith("line65")).toBe(true);
    expect(coverage.unsupported).toBe(false);
});

test("project candidates preserve CRLF and do not invent trailing or empty-file lines", () => {
    const coverage = buildLocationCandidates(
        createInput({
            sourceContext: [
                {
                    path: "crlf.ts",
                    content: "first\r\nsecond\r\n",
                    truncated: false,
                },
                { path: "tail.ts", content: "last line", truncated: false },
                { path: "empty.ts", content: "", truncated: false },
            ],
        }),
    );

    expect(coverage).toEqual({
        candidates: [
            {
                id: "c1",
                locations: [
                    {
                        path: "crlf.ts",
                        side: "project",
                        startLine: 1,
                        endLine: 2,
                    },
                ],
                content: "first\r\nsecond\r\n",
            },
            {
                id: "c2",
                locations: [
                    {
                        path: "tail.ts",
                        side: "project",
                        startLine: 1,
                        endLine: 1,
                    },
                ],
                content: "last line",
            },
        ],
        unsupported: false,
    });
});

test("truncated project source is unsupported without discarding complete files", () => {
    const coverage = buildLocationCandidates(
        createInput({
            sourceContext: [
                {
                    path: "complete.ts",
                    content: "const ready = true;\n",
                    truncated: false,
                },
                { path: "truncated.ts", content: "", truncated: true },
            ],
        }),
    );

    expect(coverage).toEqual({
        candidates: [
            {
                id: "c1",
                locations: [
                    {
                        path: "complete.ts",
                        side: "project",
                        startLine: 1,
                        endLine: 1,
                    },
                ],
                content: "const ready = true;\n",
            },
        ],
        unsupported: true,
    });
});

test("diff candidates contain separate changed blocks and use old and new line ranges", () => {
    const diff = [
        "diff --git a/src/change.ts b/src/change.ts",
        "index 1111111..2222222 100644",
        "--- a/src/change.ts",
        "+++ b/src/change.ts",
        "@@ -3,3 +3,4 @@",
        " context before",
        "-old one",
        "+new one",
        "+new two",
        " context after",
        "@@ -10 +11 @@",
        "-old final",
        "+new final",
        "",
    ].join("\n");
    const coverage = buildLocationCandidates(
        createInput({
            source: "diff",
            changedPaths: ["src/change.ts"],
            diff,
        }),
    );

    expect(coverage).toEqual({
        candidates: [
            {
                id: "c1",
                locations: [
                    {
                        path: "src/change.ts",
                        side: "old",
                        startLine: 4,
                        endLine: 4,
                    },
                    {
                        path: "src/change.ts",
                        side: "new",
                        startLine: 4,
                        endLine: 5,
                    },
                ],
                content: "-old one\n+new one\n+new two",
            },
            {
                id: "c2",
                locations: [
                    {
                        path: "src/change.ts",
                        side: "old",
                        startLine: 10,
                        endLine: 10,
                    },
                    {
                        path: "src/change.ts",
                        side: "new",
                        startLine: 11,
                        endLine: 11,
                    },
                ],
                content: "-old final\n+new final",
            },
        ],
        unsupported: false,
    });
});

test("addition and deletion hunks omit locations on the absent side", () => {
    const diff = [
        "diff --git a/new.ts b/new.ts",
        "new file mode 100644",
        "--- /dev/null",
        "+++ b/new.ts",
        "@@ -0,0 +1,2 @@",
        "+first",
        "+second",
        "diff --git a/gone.ts b/gone.ts",
        "deleted file mode 100644",
        "--- a/gone.ts",
        "+++ /dev/null",
        "@@ -8,2 +8,0 @@",
        "-old",
        "-last",
        "",
    ].join("\n");
    const coverage = buildLocationCandidates(
        createInput({
            source: "staged",
            changedPaths: ["new.ts", "gone.ts"],
            diff,
        }),
    );

    expect(coverage).toEqual({
        candidates: [
            {
                id: "c1",
                locations: [
                    { path: "new.ts", side: "new", startLine: 1, endLine: 2 },
                ],
                content: "+first\n+second",
            },
            {
                id: "c2",
                locations: [
                    { path: "gone.ts", side: "old", startLine: 8, endLine: 9 },
                ],
                content: "-old\n-last",
            },
        ],
        unsupported: false,
    });
});

test("renames decode quoted UTF-8 and octal Git paths", () => {
    const diff = String.raw`diff --git "a/old\011name.ts" "b/caf\303\251\040\"quoted\".ts"
similarity index 90%
rename from "old\011name.ts"
rename to "caf\303\251\040\"quoted\".ts"
--- "a/old\011name.ts"
+++ "b/caf\303\251\040\"quoted\".ts"
@@ -4 +4 @@
-old value
+new value
`;
    const coverage = buildLocationCandidates(
        createInput({
            source: "diff",
            changedPaths: ["old\tname.ts", 'café "quoted".ts'],
            diff,
        }),
    );

    expect(coverage).toEqual({
        candidates: [
            {
                id: "c1",
                locations: [
                    {
                        path: "old\tname.ts",
                        side: "old",
                        startLine: 4,
                        endLine: 4,
                    },
                    {
                        path: 'café "quoted".ts',
                        side: "new",
                        startLine: 4,
                        endLine: 4,
                    },
                ],
                content: "-old value\n+new value",
            },
        ],
        unsupported: false,
    });
});

test("one-sided quoted paths decode and retain both rename locations", () => {
    const diff = String.raw`diff --git a/old.ts "b/new\040name.ts"
--- a/old.ts
+++ "b/new\040name.ts"
@@ -1 +1 @@
-before
+after
`;
    const coverage = buildLocationCandidates(
        createInput({
            source: "diff",
            changedPaths: ["old.ts", "new name.ts"],
            diff,
        }),
    );

    expect(coverage).toEqual({
        candidates: [
            {
                id: "c1",
                locations: [
                    { path: "old.ts", side: "old", startLine: 1, endLine: 1 },
                    {
                        path: "new name.ts",
                        side: "new",
                        startLine: 1,
                        endLine: 1,
                    },
                ],
                content: "-before\n+after",
            },
        ],
        unsupported: false,
    });
});

test("raw-space rename headers use changed paths to resolve embedded separators", () => {
    const diff = [
        "diff --git a/src b/old name.ts b/src b/new name.ts",
        "similarity index 90%",
        "rename from src b/old name.ts",
        "rename to src b/new name.ts",
        "--- a/src b/old name.ts",
        "+++ b/src b/new name.ts",
        "@@ -3 +4 @@",
        "-old value",
        "+new value",
        "",
    ].join("\n");
    const coverage = buildLocationCandidates(
        createInput({
            source: "diff",
            changedPaths: ["src b/old name.ts", "src b/new name.ts"],
            diff,
        }),
    );

    expect(coverage).toEqual({
        candidates: [
            {
                id: "c1",
                locations: [
                    {
                        path: "src b/old name.ts",
                        side: "old",
                        startLine: 3,
                        endLine: 3,
                    },
                    {
                        path: "src b/new name.ts",
                        side: "new",
                        startLine: 4,
                        endLine: 4,
                    },
                ],
                content: "-old value\n+new value",
            },
        ],
        unsupported: false,
    });
});

test("ambiguous raw-space headers are rejected even when both splits match", () => {
    const diff = [
        "diff --git a/one b/two b/three",
        "--- a/one b/two b/three",
        "+++ b/one b/two b/three",
        "@@ -1 +1 @@",
        "-old",
        "+new",
        "",
    ].join("\n");
    const coverage = buildLocationCandidates(
        createInput({
            source: "diff",
            changedPaths: ["one", "two b/three", "one b/two", "three"],
            diff,
        }),
    );

    expect(coverage).toEqual({ candidates: [], unsupported: true });
});

test("malformed, binary, combined, external, and unlisted diff sections stay unsupported", () => {
    const diff = [
        "diff --git a/valid-before.ts b/valid-before.ts",
        "--- a/valid-before.ts",
        "+++ b/valid-before.ts",
        "@@ -1 +1 @@",
        "-before",
        "+after",
        "diff --git a/bad-count.ts b/bad-count.ts",
        "--- a/bad-count.ts",
        "+++ b/bad-count.ts",
        "@@ -1,2 +1 @@",
        "-only one old line",
        "+one new line",
        "diff --git a/bad-range.ts b/bad-range.ts",
        "--- a/bad-range.ts",
        "+++ b/bad-range.ts",
        "@@ -0,1 +1 @@",
        "-invalid old start",
        "+new line",
        "diff --git a/binary.dat b/binary.dat",
        "Binary files a/binary.dat and b/binary.dat differ",
        "diff --cc combined.ts",
        "index 1111111,2222222..3333333",
        "@@@ -1,1 -1,1 +1,1 @@@",
        "diff -ru old/external.ts new/external.ts",
        "--- old/external.ts",
        "+++ new/external.ts",
        "@@ -1 +1 @@",
        "-external old",
        "+external new",
        "diff --git a/not-listed.ts b/not-listed.ts",
        "--- a/not-listed.ts",
        "+++ b/not-listed.ts",
        "@@ -1 +1 @@",
        "-old",
        "+new",
        "diff --git a/valid-after.ts b/valid-after.ts",
        "--- a/valid-after.ts",
        "+++ b/valid-after.ts",
        "@@ -2 +2 @@",
        "-before",
        "+after",
        "",
    ].join("\n");
    const coverage = buildLocationCandidates(
        createInput({
            source: "diff",
            changedPaths: [
                "valid-before.ts",
                "bad-count.ts",
                "bad-range.ts",
                "binary.dat",
                "valid-after.ts",
            ],
            diff,
        }),
    );

    expect(coverage).toEqual({
        candidates: [
            {
                id: "c1",
                locations: [
                    {
                        path: "valid-before.ts",
                        side: "old",
                        startLine: 1,
                        endLine: 1,
                    },
                    {
                        path: "valid-before.ts",
                        side: "new",
                        startLine: 1,
                        endLine: 1,
                    },
                ],
                content: "-before\n+after",
            },
            {
                id: "c2",
                locations: [
                    {
                        path: "valid-after.ts",
                        side: "old",
                        startLine: 2,
                        endLine: 2,
                    },
                    {
                        path: "valid-after.ts",
                        side: "new",
                        startLine: 2,
                        endLine: 2,
                    },
                ],
                content: "-before\n+after",
            },
        ],
        unsupported: true,
    });
});

test("textconv-marked files are skipped while valid diff candidates remain", () => {
    const diff = [
        "diff --git a/converted.ts b/converted.ts",
        "--- a/converted.ts",
        "+++ b/converted.ts",
        "@@ -1 +1 @@",
        "-converted old",
        "+converted new",
        "diff --git a/plain.ts b/plain.ts",
        "--- a/plain.ts",
        "+++ b/plain.ts",
        "@@ -2 +2 @@",
        "-plain old",
        "+plain new",
        "",
    ].join("\n");
    const coverage = buildLocationCandidates(
        createInput({
            source: "working-tree",
            changedPaths: ["converted.ts", "plain.ts"],
            unanchoredDiffPaths: ["converted.ts"],
            diff,
        }),
    );

    expect(coverage).toEqual({
        candidates: [
            {
                id: "c1",
                locations: [
                    { path: "plain.ts", side: "old", startLine: 2, endLine: 2 },
                    { path: "plain.ts", side: "new", startLine: 2, endLine: 2 },
                ],
                content: "-plain old\n+plain new",
            },
        ],
        unsupported: true,
    });
});
