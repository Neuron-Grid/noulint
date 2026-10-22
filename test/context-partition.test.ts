import { expect, test } from "bun:test";

import { hash } from "@/src/audit/coverage.ts";
import {
    type CoverageChunk,
    type CoverageSource,
    checkPartitionCoverage,
    chunkIdFor,
    type PartitionSource,
    packSourcePartitions,
    type SourceSlice,
    sliceSourceBytes,
    verifyPartitionCoverage,
} from "@/src/audit/partition.ts";

const contentBytes = (slices: readonly SourceSlice[]) =>
    slices.reduce(
        (total, slice) => total + Buffer.byteLength(slice.content, "utf8"),
        0,
    );

const fitsBytes = (limit: number) => (slices: readonly SourceSlice[]) =>
    contentBytes(slices) <= limit;

const packed = (
    sources: readonly PartitionSource[],
    fits: (slices: readonly SourceSlice[]) => boolean,
) => {
    const result = packSourcePartitions(sources, fits);
    if (result.status !== "packed")
        throw new Error("Expected every source to be packed.");
    return result.partitions;
};

const file = (path: string, content: string): PartitionSource => ({
    id: `file:${path}`,
    path,
    content,
});

const block = (name: string, bodyLines: number) =>
    [
        `export const ${name} = () => {`,
        ...Array.from(
            { length: bodyLines },
            (_, index) => `    const value${index} = ${index};`,
        ),
        "};",
        "",
    ].join("\n");

const coverageSource = (
    source: PartitionSource,
    mode: CoverageSource["mode"] = "partitioned",
): CoverageSource => ({
    id: source.id,
    byteLength: Buffer.byteLength(source.content, "utf8"),
    contentHash: hash(source.content),
    mode,
});

const chunk = (
    source: PartitionSource,
    startByte: number,
    endByte: number,
): CoverageChunk => ({
    id: chunkIdFor(source.id, startByte, endByte),
    sourceId: source.id,
    startByte,
    endByte,
    byteLength: endByte - startByte,
    contentHash: hash(sliceSourceBytes(source.content, startByte, endByte)),
});

const chunksOf = (partitions: readonly (readonly SourceSlice[])[]) =>
    partitions.map((slices) =>
        slices.map((slice) => ({
            id: chunkIdFor(slice.sourceId, slice.startByte, slice.endByte),
            sourceId: slice.sourceId,
            startByte: slice.startByte,
            endByte: slice.endByte,
            byteLength: slice.endByte - slice.startByte,
            contentHash: hash(slice.content),
        })),
    );

test("whole files that fit stay intact and pack in deterministic path order", () => {
    const sources = [
        file("src/b.ts", "b".repeat(40)),
        file("src/a.ts", "a".repeat(40)),
        file("docs/c.md", "c".repeat(40)),
        file("src/d.ts", "d".repeat(40)),
    ];
    const partitions = packed(sources, fitsBytes(100));

    expect(partitions.map((slices) => slices.map(({ path }) => path))).toEqual([
        ["docs/c.md", "src/a.ts"],
        ["src/b.ts", "src/d.ts"],
    ]);
    expect(
        partitions
            .flat()
            .every(
                (slice) =>
                    slice.startByte === 0 &&
                    slice.endByte === slice.sourceByteLength,
            ),
    ).toBe(true);
    expect(packed(sources.toReversed(), fitsBytes(100))).toEqual(partitions);
});

test("an oversized file splits at top-level blocks and reassembles exactly", () => {
    const content = ["a", "b", "c", "d"]
        .map((name) => block(name, 4))
        .join("\n");
    const source = file("src/large.ts", content);
    const blockBytes = Buffer.byteLength(`${block("a", 4)}\n`, "utf8");
    const partitions = packed([source], fitsBytes(blockBytes * 2));

    expect(partitions.length).toBeGreaterThan(1);
    expect(
        partitions
            .flatMap((slices) => slices.map(({ content: text }) => text))
            .join(""),
    ).toBe(content);
    for (const [slice] of partitions) {
        if (slice === undefined) throw new Error("Expected a slice.");
        expect(slice.content.startsWith("export const ")).toBe(true);
        expect(sliceSourceBytes(content, slice.startByte, slice.endByte)).toBe(
            slice.content,
        );
    }
    const lines = content.split("\n");
    for (const slice of partitions.flat()) {
        expect(slice.content).toBe(
            `${lines.slice(slice.startLine - 1, slice.endLine).join("\n")}${slice.endLine < lines.length ? "\n" : ""}`,
        );
    }
    expect(() =>
        verifyPartitionCoverage([coverageSource(source)], chunksOf(partitions)),
    ).not.toThrow();
});

test("a block larger than a partition falls back to physical lines", () => {
    const content = block("only", 40);
    const source = file("src/one-block.ts", content);
    const partitions = packed([source], fitsBytes(200));

    expect(partitions.length).toBeGreaterThan(1);
    for (const slice of partitions.flat()) {
        expect(Buffer.byteLength(slice.content, "utf8")).toBeLessThanOrEqual(
            200,
        );
        expect(
            slice.content.endsWith("\n") ||
                slice.endByte === slice.sourceByteLength,
        ).toBe(true);
    }
    expect(
        partitions
            .flat()
            .map(({ content: text }) => text)
            .join(""),
    ).toBe(content);
});

test("a single line that cannot fit fails explicitly instead of being truncated", () => {
    const source = file("src/minified.js", `${"x".repeat(500)}\nshort\n`);
    const result = packSourcePartitions([source], fitsBytes(100));

    expect(result).toEqual({
        status: "unit-exceeds-budget",
        unit: {
            sourceId: "file:src/minified.js",
            path: "src/minified.js",
            startByte: 0,
            endByte: 501,
            startLine: 1,
            endLine: 1,
            totalLines: 2,
            sourceByteLength: 507,
        },
    });
});

test("multi-byte UTF-8 offsets are exact and never split a character", () => {
    const content = 'const 名前 = "監査";\n\nconst 次 = "完全";\n';
    const source = file("src/utf8.ts", content);
    const partitions = packed([source], fitsBytes(28));
    const bytes = Buffer.from(content, "utf8");

    for (const slice of partitions.flat()) {
        expect(
            bytes.subarray(slice.startByte, slice.endByte).toString("utf8"),
        ).toBe(slice.content);
    }
    expect(() => sliceSourceBytes(content, 0, 7)).toThrow();
});

const expectInvalidCoverageRejected = (
    sources: readonly CoverageSource[],
    source: PartitionSource,
    other: PartitionSource,
) => {
    expect(() =>
        verifyPartitionCoverage(sources, [
            [chunk(source, 0, 9), chunk(other, 0, 6)],
            [chunk(source, 18, 29)],
        ]),
    ).toThrow(/coverage gap at bytes 9-18/);
    expect(() =>
        verifyPartitionCoverage(sources, [
            [chunk(source, 0, 18), chunk(other, 0, 6)],
            [chunk(source, 9, 29)],
        ]),
    ).toThrow(/overlapping coverage at byte 9/);
    expect(() =>
        verifyPartitionCoverage(sources, [
            [chunk(source, 0, 29), chunk(other, 0, 6)],
            [chunk(source, 0, 29)],
        ]),
    ).toThrow(/overlapping coverage/);
    expect(() =>
        verifyPartitionCoverage(sources, [[chunk(source, 0, 29)]]),
    ).toThrow(/file:src\/b.ts has a coverage gap at bytes 0-6/);
    expect(() =>
        verifyPartitionCoverage(sources, [
            [chunk(source, 0, 29), chunk(other, 0, 6)],
            [chunk(file("src/unknown.ts", "x\n"), 0, 2)],
        ]),
    ).toThrow(/unknown source file:src\/unknown.ts/);
    expect(() =>
        verifyPartitionCoverage(sources, [
            [
                { ...chunk(source, 0, 29), contentHash: hash("forged") },
                chunk(other, 0, 6),
            ],
        ]),
    ).toThrow(/content hash does not match/);
    expect(() =>
        verifyPartitionCoverage(sources, [
            [chunk(source, 0, 29), chunk(other, 0, 6)],
            [],
        ]),
    ).toThrow(/has no source chunks/);
};

test("coverage proof detects gaps, overlaps, duplicates, unknown sources, and hash mismatches", () => {
    const source = file("src/a.ts", "line one\nline two\nline three\n");
    const other = file("src/b.ts", "other\n");
    const sources = [coverageSource(source), coverageSource(other)];
    const exact = [
        [chunk(source, 0, 9), chunk(other, 0, 6)],
        [chunk(source, 9, 29)],
    ];
    expect(verifyPartitionCoverage(sources, exact)).toEqual([
        {
            sourceId: "file:src/a.ts",
            mode: "partitioned",
            byteLength: 29,
            contentHash: hash(source.content),
            chunkIds: ["file:src/a.ts:0-9", "file:src/a.ts:9-29"],
        },
        {
            sourceId: "file:src/b.ts",
            mode: "partitioned",
            byteLength: 6,
            contentHash: hash(other.content),
            chunkIds: ["file:src/b.ts:0-6"],
        },
    ]);
    expectInvalidCoverageRejected(sources, source, other);
});

test("coverage check returns its first failure as data and verification throws the same reason", () => {
    const source = file("src/a.ts", "line one\nline two\nline three\n");
    const sources = [coverageSource(source)];
    const gapped = [[chunk(source, 0, 9)], [chunk(source, 18, 29)]];

    expect(checkPartitionCoverage(sources, gapped)).toEqual({
        ok: false,
        reason: "Source file:src/a.ts has a coverage gap at bytes 9-18.",
    });
    expect(() => verifyPartitionCoverage(sources, gapped)).toThrow(
        "Source file:src/a.ts has a coverage gap at bytes 9-18.",
    );
    // A partition-level failure is reported before any source-level one.
    expect(
        checkPartitionCoverage(sources, [[chunk(source, 0, 9)], []]),
    ).toEqual({ ok: false, reason: "Partition 1 has no source chunks." });
    expect(
        checkPartitionCoverage(sources, [
            [chunk(source, 0, 9)],
            [chunk(source, 9, 29)],
        ]),
    ).toEqual({
        ok: true,
        value: verifyPartitionCoverage(sources, [
            [chunk(source, 0, 9)],
            [chunk(source, 9, 29)],
        ]),
    });
});

test("pinned sources must appear whole in every partition", () => {
    const diff: PartitionSource = { id: "diff", path: null, content: "diff\n" };
    const source = file("src/a.ts", "one\ntwo\n");
    const sources = [coverageSource(diff, "pinned"), coverageSource(source)];

    expect(
        verifyPartitionCoverage(sources, [
            [chunk(diff, 0, 5), chunk(source, 0, 4)],
            [chunk(diff, 0, 5), chunk(source, 4, 8)],
        ])[0],
    ).toMatchObject({ sourceId: "diff", mode: "pinned" });
    expect(() =>
        verifyPartitionCoverage(sources, [
            [chunk(diff, 0, 5), chunk(source, 0, 4)],
            [chunk(source, 4, 8)],
        ]),
    ).toThrow(/Pinned source diff is not whole in every partition/);
});
