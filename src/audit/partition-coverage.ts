import { compareStrings, hash } from "@/src/audit/coverage/value.ts";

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

/** One source's proven coverage record. */
export type SourceCoverage = {
    sourceId: string;
    mode: CoverageSource["mode"];
    byteLength: number;
    contentHash: string;
    chunkIds: readonly string[];
};

/** A coverage check's outcome: the checked value, or the first reason it fails. */
type Checked<T> = { ok: true; value: T } | { ok: false; reason: string };

const rejected = (reason: string) => ({ ok: false as const, reason });

/** The first failed check in order, or success when every check passes. */
const firstFailure = (
    checks: readonly (() => Checked<unknown>)[],
): Checked<undefined> => {
    for (const check of checks) {
        const result = check();
        if (!result.ok) return result;
    }
    return { ok: true, value: undefined };
};

const accepted = <T>(value: T): Checked<T> => ({ ok: true, value });

/** A chunk must lie inside its source, bind its ID to its range, and hash consistently. */
const checkChunk = (
    chunk: CoverageChunk,
    source: CoverageSource,
): Checked<undefined> => {
    if (
        !Number.isSafeInteger(chunk.startByte) ||
        !Number.isSafeInteger(chunk.endByte) ||
        chunk.startByte < 0 ||
        chunk.endByte > source.byteLength ||
        chunk.endByte < chunk.startByte ||
        (chunk.endByte === chunk.startByte && source.byteLength > 0) ||
        chunk.byteLength !== chunk.endByte - chunk.startByte ||
        chunk.id !== chunkIdFor(chunk.sourceId, chunk.startByte, chunk.endByte)
    )
        return rejected(
            `Partition chunk ${chunk.id} has an invalid byte range.`,
        );
    const whole = chunk.startByte === 0 && chunk.endByte === source.byteLength;
    if (
        !validHash(chunk.contentHash) ||
        (whole && chunk.contentHash !== source.contentHash) ||
        (chunk.byteLength === 0 && chunk.contentHash !== hash(""))
    )
        return rejected(
            `Partition chunk ${chunk.id} content hash does not match its source.`,
        );
    return accepted(undefined);
};

/** A chunk names a known source that no earlier chunk of its partition covers. */
const checkPartitionChunk = (
    sourceById: ReadonlyMap<string, CoverageSource>,
    chunks: readonly CoverageChunk[],
    position: number,
    index: number,
): Checked<undefined> => {
    const chunk = chunks[position];
    if (chunk === undefined) return accepted(undefined);
    const source = sourceById.get(chunk.sourceId);
    if (source === undefined)
        return rejected(
            `Partition ${index} references unknown source ${chunk.sourceId}.`,
        );
    if (
        chunks.findIndex(({ sourceId }) => sourceId === chunk.sourceId) !==
        position
    )
        return rejected(
            `Partition ${index} overlaps or fragments source ${chunk.sourceId}.`,
        );
    return checkChunk(chunk, source);
};

/** Each partition is nonempty and holds at most one valid chunk per known source. */
const checkPartitionChunks = (
    sourceById: ReadonlyMap<string, CoverageSource>,
    chunks: readonly CoverageChunk[],
    index: number,
): Checked<undefined> =>
    chunks.length === 0
        ? rejected(`Partition ${index} has no source chunks.`)
        : firstFailure(
              chunks.map(
                  (_, position) => () =>
                      checkPartitionChunk(sourceById, chunks, position, index),
              ),
          );

const coverageRecord = (
    source: CoverageSource,
    chunks: readonly CoverageChunk[],
): SourceCoverage => ({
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
): Checked<SourceCoverage> =>
    chunks.length !== partitionCount ||
    chunks.some(
        (chunk) => chunk.startByte !== 0 || chunk.endByte !== source.byteLength,
    )
        ? rejected(
              `Pinned source ${source.id} is not whole in every partition.`,
          )
        : accepted(coverageRecord(source, chunks));

/** Where byte-ordered chunks from `position` end, if each starts exactly where the previous ended. */
const contiguousEnd = (
    source: CoverageSource,
    ordered: readonly CoverageChunk[],
    position: number,
    cursor: number,
): Checked<number> => {
    const chunk = ordered[position];
    if (chunk === undefined) return accepted(cursor);
    if (chunk.startByte > cursor)
        return rejected(
            `Source ${source.id} has a coverage gap at bytes ${cursor}-${chunk.startByte}.`,
        );
    if (chunk.startByte < cursor)
        return rejected(
            `Source ${source.id} has overlapping coverage at byte ${chunk.startByte}.`,
        );
    return contiguousEnd(source, ordered, position + 1, chunk.endByte);
};

/** A partitioned source is covered by gap-free, overlap-free chunks in byte order. */
const partitionedCoverage = (
    source: CoverageSource,
    chunks: readonly CoverageChunk[],
): Checked<SourceCoverage> => {
    const ordered = chunks.toSorted(
        (left, right) =>
            left.startByte - right.startByte || left.endByte - right.endByte,
    );
    const end = contiguousEnd(source, ordered, 0, 0);
    if (!end.ok) return end;
    if (ordered.length === 0 || end.value !== source.byteLength)
        return rejected(
            `Source ${source.id} has a coverage gap at bytes ${end.value}-${source.byteLength}.`,
        );
    if (source.byteLength === 0 && ordered.length !== 1)
        return rejected(
            `Source ${source.id} has overlapping coverage at byte 0.`,
        );
    return accepted(coverageRecord(source, ordered));
};

/** The coverage records of all sources in identifier order, or the first source that fails. */
const sourceCoverages = (
    sources: readonly CoverageSource[],
    partitions: readonly (readonly CoverageChunk[])[],
): Checked<readonly SourceCoverage[]> => {
    const chunksBySource = Map.groupBy(
        partitions.flat(),
        ({ sourceId }) => sourceId,
    );
    const records = sources
        .toSorted((left, right) => compareStrings(left.id, right.id))
        .map((source) => {
            const chunks = chunksBySource.get(source.id) ?? [];
            return source.mode === "pinned"
                ? pinnedCoverage(source, chunks, partitions.length)
                : partitionedCoverage(source, chunks);
        });
    const failed = records.find((record) => !record.ok);
    return failed !== undefined && !failed.ok
        ? failed
        : accepted(
              records.flatMap((record) => (record.ok ? [record.value] : [])),
          );
};

/**
 * Checks exact coverage: each partitioned source is covered by gap-free,
 * overlap-free chunks across all partitions, and each pinned source appears
 * whole in every partition. A failure is returned with its reason, never repaired.
 * @param sources Expected sources and their snapshot hashes.
 * @param partitions Ordered partitions of chunk identities.
 */
export const checkPartitionCoverage = (
    sources: readonly CoverageSource[],
    partitions: readonly (readonly CoverageChunk[])[],
): Checked<readonly SourceCoverage[]> => {
    const sourceById = new Map(sources.map((source) => [source.id, source]));
    if (sourceById.size !== sources.length)
        return rejected("Partition coverage lists a source more than once.");
    if (partitions.length === 0)
        return rejected("Partition coverage has no partitions.");
    // A context with no available source (for example, only excluded relation
    // endpoints) is one empty delivery; admission still fails on missing sources.
    if (sources.length === 0)
        return partitions.length === 1 && partitions[0]?.length === 0
            ? accepted([])
            : rejected("Partition coverage has chunks without sources.");
    const chunks = firstFailure(
        partitions.map(
            (partition, index) => () =>
                checkPartitionChunks(sourceById, partition, index),
        ),
    );
    return chunks.ok ? sourceCoverages(sources, partitions) : chunks;
};

/**
 * Proves exact coverage as `checkPartitionCoverage` does, for planners and
 * integrity checks whose own records must already be consistent: a failure
 * throws instead of being repaired.
 */
export const verifyPartitionCoverage = (
    sources: readonly CoverageSource[],
    partitions: readonly (readonly CoverageChunk[])[],
): readonly SourceCoverage[] => {
    const coverage = checkPartitionCoverage(sources, partitions);
    if (!coverage.ok) throw new Error(coverage.reason);
    return coverage.value;
};
