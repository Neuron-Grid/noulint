import { compareStrings, hash } from "@/src/review/audit/value.ts";
import { physicalLines } from "@/src/review/lines.ts";

/** One immutable source whose bytes must be covered by context partitions. */
export type PartitionSource = {
    id: string;
    path: string | null;
    content: string;
};

/** A contiguous line-aligned slice of one source; byte offsets are UTF-8 and end-exclusive. */
export type SourceSlice = {
    sourceId: string;
    path: string | null;
    startByte: number;
    endByte: number;
    /** 1-based first line, or 0 for an empty source. */
    startLine: number;
    /** 1-based inclusive last line, or 0 for an empty source. */
    endLine: number;
    totalLines: number;
    sourceByteLength: number;
    content: string;
};

/** Packing either covers every source byte or names the smallest unit that cannot fit. */
export type PartitionPacking =
    | { status: "packed"; partitions: readonly (readonly SourceSlice[])[] }
    | {
          status: "unit-exceeds-budget";
          unit: Omit<SourceSlice, "content">;
      };

/** Chunk identity used by coverage proofs and certificates. */
export type CoverageChunk = {
    id: string;
    sourceId: string;
    startByte: number;
    endByte: number;
    byteLength: number;
    contentHash: string;
};

/** A source in the audit universe; pinned sources must appear whole in every partition. */
export type CoverageSource = {
    id: string;
    byteLength: number;
    contentHash: string;
    mode: "partitioned" | "pinned";
};

type UnitLevel = "source" | "block" | "line";

type Unit = {
    sourceIndex: number;
    startLine: number;
    endLine: number;
    level: UnitLevel;
};

type IndexedSource = {
    source: PartitionSource;
    charOffsets: readonly number[];
    byteOffsets: readonly number[];
    blockStarts: readonly number[];
};

export const chunkIdFor = (
    sourceId: string,
    startByte: number,
    endByte: number,
) => `${sourceId}:${startByte}-${endByte}`;

const isBlank = (line: string) => line.trim().length === 0;
const startsTopLevel = (line: string) => /^\S/u.test(line);

const indexSource = (source: PartitionSource): IndexedSource => {
    const lines = physicalLines(source.content);
    const charOffsets = [0];
    const byteOffsets = [0];
    for (const line of lines) {
        charOffsets.push((charOffsets.at(-1) ?? 0) + line.length);
        byteOffsets.push(
            (byteOffsets.at(-1) ?? 0) + Buffer.byteLength(line, "utf8"),
        );
    }
    // A top-level block starts at an unindented line after a blank line, such
    // as a declaration, its leading documentation comment, or a Markdown section.
    const blockStarts = lines.flatMap((line, index) =>
        index === 0 || (startsTopLevel(line) && isBlank(lines[index - 1] ?? ""))
            ? [index]
            : [],
    );
    return { source, charOffsets, byteOffsets, blockStarts };
};

const lineCount = (indexed: IndexedSource) => indexed.charOffsets.length - 1;

const sliceFor = (
    indexed: IndexedSource,
    startLine: number,
    endLine: number,
): SourceSlice => {
    const totalLines = lineCount(indexed);
    const offset = (offsets: readonly number[], line: number) => {
        const value = offsets[line];
        if (value === undefined)
            throw new Error("Partition unit is outside its source lines.");
        return value;
    };
    return {
        sourceId: indexed.source.id,
        path: indexed.source.path,
        startByte: offset(indexed.byteOffsets, startLine),
        endByte: offset(indexed.byteOffsets, endLine),
        startLine: totalLines === 0 ? 0 : startLine + 1,
        endLine,
        totalLines,
        sourceByteLength: offset(indexed.byteOffsets, totalLines),
        content: indexed.source.content.slice(
            offset(indexed.charOffsets, startLine),
            offset(indexed.charOffsets, endLine),
        ),
    };
};

const refine = (indexed: IndexedSource, unit: Unit): Unit[] | null => {
    const lines = Array.from(
        { length: unit.endLine - unit.startLine },
        (_, offset) => ({
            sourceIndex: unit.sourceIndex,
            startLine: unit.startLine + offset,
            endLine: unit.startLine + offset + 1,
            level: "line" as const,
        }),
    );
    if (unit.level === "source") {
        const starts = indexed.blockStarts.filter(
            (line) => line >= unit.startLine && line < unit.endLine,
        );
        if (starts.length > 1) {
            return starts.map((startLine, index) => ({
                sourceIndex: unit.sourceIndex,
                startLine,
                endLine: starts[index + 1] ?? unit.endLine,
                level: "block" as const,
            }));
        }
    }
    return unit.level !== "line" && lines.length > 1 ? lines : null;
};

const appendSlice = (
    current: readonly SourceSlice[],
    next: SourceSlice,
): readonly SourceSlice[] => {
    const last = current.at(-1);
    if (
        last === undefined ||
        last.sourceId !== next.sourceId ||
        last.endByte !== next.startByte
    ) {
        return [...current, next];
    }
    return [
        ...current.slice(0, -1),
        {
            ...last,
            endByte: next.endByte,
            endLine: next.endLine,
            content: last.content + next.content,
        },
    ];
};

/**
 * Deterministically packs sources into partitions accepted by `fits`.
 * A source that fits one partition is never split; it starts a new partition
 * when the current one is full. A larger source is split at top-level blocks,
 * then physical lines, using the same rule. Bytes are never split inside a line,
 * and an unfittable single line is returned as an explicit failure.
 * @param sources Sources to cover; their identifiers must be unique.
 * @param fits Capacity predicate for one candidate partition's ordered slices.
 */
export const packSourcePartitions = (
    sources: readonly PartitionSource[],
    fits: (slices: readonly SourceSlice[]) => boolean,
): PartitionPacking => {
    const ordered = [...sources].toSorted((left, right) =>
        compareStrings(left.id, right.id),
    );
    if (new Set(ordered.map(({ id }) => id)).size !== ordered.length)
        throw new Error("Partition sources must have unique identifiers.");
    const indexed = ordered.map(indexSource);
    const queue: Unit[] = indexed.map((source, sourceIndex) => ({
        sourceIndex,
        startLine: 0,
        endLine: lineCount(source),
        level: "source",
    }));
    const partitions: (readonly SourceSlice[])[] = [];
    let current: readonly SourceSlice[] = [];
    while (queue.length > 0) {
        const unit = queue[0];
        const source =
            unit === undefined ? undefined : indexed[unit.sourceIndex];
        if (unit === undefined || source === undefined)
            throw new Error("Partition unit references an unknown source.");
        const slice = sliceFor(source, unit.startLine, unit.endLine);
        const candidate = appendSlice(current, slice);
        if (fits(candidate)) {
            current = candidate;
            queue.shift();
            continue;
        }
        // Keep a unit intact when it fits a fresh partition; split it only when
        // no partition could hold it, filling the current partition first.
        if (current.length > 0 && fits([slice])) {
            partitions.push(current);
            current = [];
            continue;
        }
        const smaller = refine(source, unit);
        if (smaller === null) {
            const { content: _content, ...location } = slice;
            return { status: "unit-exceeds-budget", unit: location };
        }
        queue.splice(0, 1, ...smaller);
    }
    if (current.length > 0) partitions.push(current);
    return { status: "packed", partitions };
};

/**
 * Returns the exact UTF-8 bytes of a range as text, rejecting ranges that split a character.
 * @param content Complete source text.
 * @param startByte Inclusive UTF-8 start offset.
 * @param endByte Exclusive UTF-8 end offset.
 */
export const sliceSourceBytes = (
    content: string,
    startByte: number,
    endByte: number,
) => {
    const bytes = Buffer.from(content, "utf8");
    if (
        !Number.isSafeInteger(startByte) ||
        !Number.isSafeInteger(endByte) ||
        startByte < 0 ||
        endByte < startByte ||
        endByte > bytes.byteLength
    ) {
        throw new Error("Source byte range is outside its content.");
    }
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(
        bytes.subarray(startByte, endByte),
    );
};

const validHash = (value: string) => /^[0-9a-f]{64}$/u.test(value);

/**
 * Proves exact coverage: each partitioned source is covered by gap-free,
 * overlap-free chunks across all partitions, and each pinned source appears
 * whole in every partition. Every failure throws instead of being repaired.
 * @param sources Expected sources and their snapshot hashes.
 * @param partitions Ordered partitions of chunk identities.
 */
export const verifyPartitionCoverage = (
    sources: readonly CoverageSource[],
    partitions: readonly (readonly CoverageChunk[])[],
) => {
    const sourceById = new Map(sources.map((source) => [source.id, source]));
    if (sourceById.size !== sources.length)
        throw new Error("Partition coverage lists a source more than once.");
    if (partitions.length === 0)
        throw new Error("Partition coverage has no partitions.");
    // A context with no available source (for example, only excluded relation
    // endpoints) is one empty delivery; admission still fails on missing sources.
    if (sources.length === 0) {
        if (partitions.length !== 1 || partitions[0]?.length !== 0)
            throw new Error("Partition coverage has chunks without sources.");
        return [];
    }
    const chunksBySource = new Map<string, CoverageChunk[]>();
    partitions.forEach((chunks, index) => {
        if (chunks.length === 0)
            throw new Error(`Partition ${index} has no source chunks.`);
        const sourcesInPartition = new Set<string>();
        for (const chunk of chunks) {
            const source = sourceById.get(chunk.sourceId);
            if (source === undefined)
                throw new Error(
                    `Partition ${index} references unknown source ${chunk.sourceId}.`,
                );
            if (sourcesInPartition.has(chunk.sourceId))
                throw new Error(
                    `Partition ${index} overlaps or fragments source ${chunk.sourceId}.`,
                );
            sourcesInPartition.add(chunk.sourceId);
            if (
                !Number.isSafeInteger(chunk.startByte) ||
                !Number.isSafeInteger(chunk.endByte) ||
                chunk.startByte < 0 ||
                chunk.endByte > source.byteLength ||
                chunk.endByte < chunk.startByte ||
                (chunk.endByte === chunk.startByte && source.byteLength > 0) ||
                chunk.byteLength !== chunk.endByte - chunk.startByte ||
                chunk.id !==
                    chunkIdFor(chunk.sourceId, chunk.startByte, chunk.endByte)
            ) {
                throw new Error(
                    `Partition chunk ${chunk.id} has an invalid byte range.`,
                );
            }
            const whole =
                chunk.startByte === 0 && chunk.endByte === source.byteLength;
            if (
                !validHash(chunk.contentHash) ||
                (whole && chunk.contentHash !== source.contentHash) ||
                (chunk.byteLength === 0 && chunk.contentHash !== hash(""))
            ) {
                throw new Error(
                    `Partition chunk ${chunk.id} content hash does not match its source.`,
                );
            }
            const existing = chunksBySource.get(chunk.sourceId) ?? [];
            existing.push(chunk);
            chunksBySource.set(chunk.sourceId, existing);
        }
    });
    return sources
        .toSorted((left, right) => compareStrings(left.id, right.id))
        .map((source) => {
            const chunks = chunksBySource.get(source.id) ?? [];
            if (source.mode === "pinned") {
                if (
                    chunks.length !== partitions.length ||
                    chunks.some(
                        (chunk) =>
                            chunk.startByte !== 0 ||
                            chunk.endByte !== source.byteLength,
                    )
                ) {
                    throw new Error(
                        `Pinned source ${source.id} is not whole in every partition.`,
                    );
                }
                return {
                    sourceId: source.id,
                    mode: source.mode,
                    byteLength: source.byteLength,
                    contentHash: source.contentHash,
                    chunkIds: chunks.map(({ id }) => id),
                };
            }
            let cursor = 0;
            const ordered = chunks.toSorted(
                (left, right) =>
                    left.startByte - right.startByte ||
                    left.endByte - right.endByte,
            );
            for (const chunk of ordered) {
                if (chunk.startByte > cursor)
                    throw new Error(
                        `Source ${source.id} has a coverage gap at bytes ${cursor}-${chunk.startByte}.`,
                    );
                if (chunk.startByte < cursor)
                    throw new Error(
                        `Source ${source.id} has overlapping coverage at byte ${chunk.startByte}.`,
                    );
                cursor = chunk.endByte;
            }
            if (ordered.length === 0 || cursor !== source.byteLength) {
                throw new Error(
                    `Source ${source.id} has a coverage gap at bytes ${cursor}-${source.byteLength}.`,
                );
            }
            if (source.byteLength === 0 && ordered.length !== 1)
                throw new Error(
                    `Source ${source.id} has overlapping coverage at byte 0.`,
                );
            return {
                sourceId: source.id,
                mode: source.mode,
                byteLength: source.byteLength,
                contentHash: source.contentHash,
                chunkIds: ordered.map(({ id }) => id),
            };
        });
};
