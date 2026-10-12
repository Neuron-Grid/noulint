import { compareStrings, hash } from "@/src/review/audit/value.ts";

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

export const chunkIdFor = (
    sourceId: string,
    startByte: number,
    endByte: number,
) => `${sourceId}:${startByte}-${endByte}`;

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

/** A chunk must lie inside its source, bind its ID to its range, and hash consistently. */
const assertChunk = (chunk: CoverageChunk, source: CoverageSource) => {
    if (
        !Number.isSafeInteger(chunk.startByte) ||
        !Number.isSafeInteger(chunk.endByte) ||
        chunk.startByte < 0 ||
        chunk.endByte > source.byteLength ||
        chunk.endByte < chunk.startByte ||
        (chunk.endByte === chunk.startByte && source.byteLength > 0) ||
        chunk.byteLength !== chunk.endByte - chunk.startByte ||
        chunk.id !== chunkIdFor(chunk.sourceId, chunk.startByte, chunk.endByte)
    ) {
        throw new Error(
            `Partition chunk ${chunk.id} has an invalid byte range.`,
        );
    }
    const whole = chunk.startByte === 0 && chunk.endByte === source.byteLength;
    if (
        !validHash(chunk.contentHash) ||
        (whole && chunk.contentHash !== source.contentHash) ||
        (chunk.byteLength === 0 && chunk.contentHash !== hash(""))
    ) {
        throw new Error(
            `Partition chunk ${chunk.id} content hash does not match its source.`,
        );
    }
};

/** Each partition is nonempty and holds at most one valid chunk per known source. */
const assertPartitionChunks = (
    sourceById: ReadonlyMap<string, CoverageSource>,
    chunks: readonly CoverageChunk[],
    index: number,
) => {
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
        assertChunk(chunk, source);
    }
};

const coverageRecord = (
    source: CoverageSource,
    chunks: readonly CoverageChunk[],
) => ({
    sourceId: source.id,
    mode: source.mode,
    byteLength: source.byteLength,
    contentHash: source.contentHash,
    chunkIds: chunks.map(({ id }) => id),
});

/** A pinned source appears whole in every partition. */
const pinnedCoverage = (
    source: CoverageSource,
    chunks: readonly CoverageChunk[],
    partitionCount: number,
) => {
    if (
        chunks.length !== partitionCount ||
        chunks.some(
            (chunk) =>
                chunk.startByte !== 0 || chunk.endByte !== source.byteLength,
        )
    ) {
        throw new Error(
            `Pinned source ${source.id} is not whole in every partition.`,
        );
    }
    return coverageRecord(source, chunks);
};

/** A partitioned source is covered by gap-free, overlap-free chunks in byte order. */
const partitionedCoverage = (
    source: CoverageSource,
    chunks: readonly CoverageChunk[],
) => {
    const ordered = chunks.toSorted(
        (left, right) =>
            left.startByte - right.startByte || left.endByte - right.endByte,
    );
    let cursor = 0;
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
    return coverageRecord(source, ordered);
};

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
    partitions.forEach((chunks, index) => {
        assertPartitionChunks(sourceById, chunks, index);
    });
    const chunksBySource = Map.groupBy(
        partitions.flat(),
        ({ sourceId }) => sourceId,
    );
    return sources
        .toSorted((left, right) => compareStrings(left.id, right.id))
        .map((source) => {
            const chunks = chunksBySource.get(source.id) ?? [];
            return source.mode === "pinned"
                ? pinnedCoverage(source, chunks, partitions.length)
                : partitionedCoverage(source, chunks);
        });
};
