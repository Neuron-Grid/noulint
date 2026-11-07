import { compareStrings } from "@/src/audit/coverage/value.ts";
import { physicalLines } from "@/src/audit/lines.ts";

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

type RangeUnit = {
    level: "source" | "block" | "line";
    sourceIndex: number;
    startLine: number;
    endLine: number;
};

/** Related whole sources kept in one partition when they fit together. */
type GroupUnit = { level: "group"; sourceIndexes: readonly number[] };

type Unit = RangeUnit | GroupUnit;

type IndexedSource = {
    source: PartitionSource;
    charOffsets: readonly number[];
    byteOffsets: readonly number[];
    blockStarts: readonly number[];
};

const isBlank = (line: string) => line.trim().length === 0;
const startsTopLevel = (line: string) => /^\S/u.test(line);

/** Running totals of `sizes`, starting at 0: the offset of each line start and of the end. */
const offsetsOf = (sizes: readonly number[]): readonly number[] => {
    let total = 0;
    return [
        0,
        ...sizes.map((size) => {
            total += size;
            return total;
        }),
    ];
};

const indexSource = (source: PartitionSource): IndexedSource => {
    const lines = physicalLines(source.content);
    const charOffsets = offsetsOf(lines.map((line) => line.length));
    const byteOffsets = offsetsOf(
        lines.map((line) => Buffer.byteLength(line, "utf8")),
    );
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

const wholeUnit = (
    indexed: readonly IndexedSource[],
    sourceIndex: number,
): RangeUnit => {
    const source = indexed[sourceIndex];
    if (source === undefined)
        throw new Error("Partition unit references an unknown source.");
    return {
        level: "source",
        sourceIndex,
        startLine: 0,
        endLine: lineCount(source),
    };
};

const slicesFor = (indexed: readonly IndexedSource[], unit: Unit) =>
    (unit.level === "group"
        ? unit.sourceIndexes.map((index) => wholeUnit(indexed, index))
        : [unit]
    ).map((range) => {
        const source = indexed[range.sourceIndex];
        if (source === undefined)
            throw new Error("Partition unit references an unknown source.");
        return sliceFor(source, range.startLine, range.endLine);
    });

/** A unit split into smaller units, or a single line that cannot be split further. */
type Refinement =
    | { kind: "split"; units: readonly Unit[] }
    | { kind: "indivisible" };

const INDIVISIBLE: Refinement = { kind: "indivisible" };

/** A source splits into its top-level blocks when it has several, else into lines; a block splits into lines. */
const refineRange = (indexed: IndexedSource, unit: RangeUnit): Refinement => {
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
            return {
                kind: "split",
                units: starts.map((startLine, index) => ({
                    sourceIndex: unit.sourceIndex,
                    startLine,
                    endLine: starts[index + 1] ?? unit.endLine,
                    level: "block" as const,
                })),
            };
        }
    }
    return unit.level !== "line" && lines.length > 1
        ? { kind: "split", units: lines }
        : INDIVISIBLE;
};

/** A group splits into its whole sources; a range unit refines by `refineRange`. */
const refine = (indexed: readonly IndexedSource[], unit: Unit): Refinement => {
    if (unit.level === "group")
        return {
            kind: "split",
            units: unit.sourceIndexes.map((index) => wholeUnit(indexed, index)),
        };
    const source = indexed[unit.sourceIndex];
    if (source === undefined)
        throw new Error("Partition unit references an unknown source.");
    return refineRange(source, unit);
};

/** Distinct related pairs of different sources that each fit a partition alone, as ordered indexes. */
const relatedPairs = (
    indexed: readonly IndexedSource[],
    affinity: readonly (readonly [string, string])[],
    fitsAlone: readonly boolean[],
) => {
    const indexById = new Map(
        indexed.map((source, index) => [source.source.id, index]),
    );
    return [
        ...new Map(
            affinity.flatMap(([left, right]) => {
                const a = indexById.get(left);
                const b = indexById.get(right);
                if (
                    a === undefined ||
                    b === undefined ||
                    a === b ||
                    fitsAlone[a] !== true ||
                    fitsAlone[b] !== true
                )
                    return [];
                const pair = [Math.min(a, b), Math.max(a, b)] as const;
                return [[`${pair[0]}:${pair[1]}`, pair] as const];
            }),
        ).values(),
    ];
};

type SourcePair = ReturnType<typeof relatedPairs>[number];

/**
 * Orders pairs for merging. Rare relations first: a hub imported everywhere
 * cannot join every importer, so pairs of sparsely connected sources are kept
 * together first; ties go to the smaller combined size, then to source order.
 */
const mergeOrder = (
    pairs: readonly SourcePair[],
    bytes: (index: number) => number,
) => {
    const degree = Map.groupBy(pairs.flat(), (index) => index);
    const weight = ([a, b]: SourcePair) =>
        (degree.get(a)?.length ?? 0) + (degree.get(b)?.length ?? 0);
    return pairs.toSorted(
        (left, right) =>
            weight(left) - weight(right) ||
            bytes(left[0]) +
                bytes(left[1]) -
                (bytes(right[0]) + bytes(right[1])) ||
            left[0] - right[0] ||
            left[1] - right[1],
    );
};

/** Union-find over source indexes; each group lists its members in source order. */
type Grouping = {
    groupOf: readonly number[];
    members: ReadonlyMap<number, readonly number[]>;
};

/** Merges the groups of one pair when the combined group still fits one partition. */
const mergePair = (
    grouping: Grouping,
    [a, b]: SourcePair,
    fitsGroup: (indexes: readonly number[]) => boolean,
): Grouping => {
    const left = grouping.groupOf[a];
    const right = grouping.groupOf[b];
    if (left === undefined || right === undefined || left === right)
        return grouping;
    const merged = [
        ...(grouping.members.get(left) ?? []),
        ...(grouping.members.get(right) ?? []),
    ].toSorted((x, y) => x - y);
    if (!fitsGroup(merged)) return grouping;
    const root = Math.min(left, right);
    const members = new Map(grouping.members);
    members.set(root, merged);
    members.delete(Math.max(left, right));
    return {
        groupOf: grouping.groupOf.map((group, index) =>
            merged.includes(index) ? root : group,
        ),
        members,
    };
};

/**
 * Greedily merges related sources into groups that still fit one partition.
 * Pairs are visited by connection count, then combined size, then identifier,
 * so grouping is deterministic. A source that cannot fit a partition alone stays
 * ungrouped.
 */
const groupRelatedSources = (
    indexed: readonly IndexedSource[],
    affinity: readonly (readonly [string, string])[],
    fits: (slices: readonly SourceSlice[]) => boolean,
) => {
    const fitsGroup = (indexes: readonly number[]) =>
        fits(slicesFor(indexed, { level: "group", sourceIndexes: indexes }));
    const fitsAlone = indexed.map((_, index) => fitsGroup([index]));
    const bytes = (index: number) =>
        indexed[index]?.byteOffsets.at(-1) ?? Number.MAX_SAFE_INTEGER;
    const initial: Grouping = {
        groupOf: indexed.map((_, index) => index),
        members: new Map(indexed.map((_, index) => [index, [index]])),
    };
    const grouping = mergeOrder(
        relatedPairs(indexed, affinity, fitsAlone),
        bytes,
    ).reduce((current, pair) => mergePair(current, pair, fitsGroup), initial);
    return [...grouping.members.values()].toSorted(
        (left, right) => (left[0] ?? 0) - (right[0] ?? 0),
    );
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

/** Packing progress: the units still to place, the open partition, and the closed ones. */
type PackingState =
    | {
          kind: "packing";
          queue: readonly Unit[];
          current: readonly SourceSlice[];
          partitions: readonly (readonly SourceSlice[])[];
      }
    | { kind: "done"; packing: PartitionPacking };

/**
 * Places the next unit: append it if the open partition still fits; otherwise
 * close the partition if the unit fits a fresh one; otherwise split the unit.
 */
const packStep = (
    indexed: readonly IndexedSource[],
    fits: (slices: readonly SourceSlice[]) => boolean,
    state: Extract<PackingState, { kind: "packing" }>,
): PackingState => {
    const [unit, ...rest] = state.queue;
    if (unit === undefined)
        return {
            kind: "done",
            packing: {
                status: "packed",
                partitions:
                    state.current.length > 0
                        ? [...state.partitions, state.current]
                        : state.partitions,
            },
        };
    const slices = slicesFor(indexed, unit);
    const candidate = slices.reduce(appendSlice, state.current);
    if (fits(candidate)) return { ...state, queue: rest, current: candidate };
    // Keep a unit intact when it fits a fresh partition; split it only when
    // no partition could hold it, filling the current partition first.
    if (state.current.length > 0 && fits(slices))
        return {
            ...state,
            current: [],
            partitions: [...state.partitions, state.current],
        };
    const refinement = refine(indexed, unit);
    if (refinement.kind === "split")
        return { ...state, queue: [...refinement.units, ...rest] };
    const [slice] = slices;
    if (slice === undefined)
        throw new Error("Partition unit has no source slice.");
    const { content: _content, ...location } = slice;
    return {
        kind: "done",
        packing: { status: "unit-exceeds-budget", unit: location },
    };
};

type AffinityNeighbor = { whole: boolean; partitions: readonly number[] };

const moveWholeSource = (
    partitions: readonly (readonly SourceSlice[])[],
    slice: SourceSlice,
    neighbors: readonly AffinityNeighbor[],
    fits: (slices: readonly SourceSlice[]) => boolean,
) => {
    const from = partitions.findIndex((part) => part.includes(slice));
    const donor = partitions[from];
    if (donor === undefined || donor.length <= 1) return partitions;
    for (const [to, target] of partitions.entries()) {
        const gain = (wholeOnly: boolean) =>
            neighbors.reduce(
                (total, neighbor) =>
                    wholeOnly && !neighbor.whole
                        ? total
                        : total +
                          Number(neighbor.partitions.includes(to)) -
                          Number(neighbor.partitions.includes(from)),
                0,
            );
        if (gain(false) <= 0 || gain(true) <= 0) continue;
        const nextDonor = donor.filter((item) => item !== slice);
        const nextTarget = [...target, slice];
        if (!fits(nextDonor) || !fits(nextTarget)) continue;
        return partitions.map((part, index) =>
            index === from ? nextDonor : index === to ? nextTarget : part,
        );
    }
    return partitions;
};

/** Moves whole sources only when more related whole sources can share context. */
const improveAffinity = (
    indexed: readonly IndexedSource[],
    affinity: readonly (readonly [string, string])[],
    fits: (slices: readonly SourceSlice[]) => boolean,
    partitions: readonly (readonly SourceSlice[])[],
) => {
    const slices = partitions.flat();
    const wholeSources = new Map(
        indexed.flatMap(({ source }, index) => {
            const found = slices.filter(
                (slice) => slice.sourceId === source.id,
            );
            const [slice] = found;
            return found.length === 1 &&
                slice !== undefined &&
                slice.startByte === 0 &&
                slice.endByte === slice.sourceByteLength
                ? [[index, slice] as const]
                : [];
        }),
    );
    const pairs = relatedPairs(
        indexed,
        affinity,
        indexed.map(() => true),
    );
    let current = partitions;
    for (const [sourceIndex, slice] of wholeSources) {
        const neighbors = pairs
            .flatMap(([a, b]) =>
                a === sourceIndex ? [b] : b === sourceIndex ? [a] : [],
            )
            .map((index) => ({
                whole: wholeSources.has(index),
                partitions: current.flatMap((part, position) =>
                    part.some(
                        (item) => item.sourceId === indexed[index]?.source.id,
                    )
                        ? [position]
                        : [],
                ),
            }));
        current = moveWholeSource(current, slice, neighbors, fits);
    }
    return current;
};

/**
 * Deterministically packs sources into partitions accepted by `fits`.
 * Related sources (`affinity`) are first grouped while the group still fits one
 * partition; groups and remaining sources are packed in order of their first
 * source identifier. A unit that fits one partition is never split; it starts a
 * new partition when the current one is full. A larger unit is split into
 * sources, top-level blocks, then physical lines, using the same rule. Bytes are
 * never split inside a line, and an unfittable single line is an explicit failure.
 * A final pass moves whole sources between nonempty partitions only when both
 * still fit and the number of co-located source pairs and whole-source pairs increases.
 * @param sources Sources to cover; their identifiers must be unique.
 * @param fits Capacity predicate for one candidate partition's slices.
 * @param affinity Source-identifier pairs that should share a partition.
 */
export const packSourcePartitions = (
    sources: readonly PartitionSource[],
    fits: (slices: readonly SourceSlice[]) => boolean,
    affinity: readonly (readonly [string, string])[] = [],
): PartitionPacking => {
    const ordered = [...sources].toSorted((left, right) =>
        compareStrings(left.id, right.id),
    );
    if (new Set(ordered.map(({ id }) => id)).size !== ordered.length)
        throw new Error("Partition sources must have unique identifiers.");
    const indexed = ordered.map(indexSource);
    const queue = groupRelatedSources(indexed, affinity, fits).map(
        (group): Unit =>
            group.length === 1
                ? wholeUnit(indexed, group[0] ?? 0)
                : { level: "group", sourceIndexes: group },
    );
    // Each step is a pure transition; iterating instead of recursing keeps the
    // stack flat when a large source is refined into thousands of line units.
    let state: PackingState = {
        kind: "packing",
        queue,
        current: [],
        partitions: [],
    };
    while (state.kind === "packing") state = packStep(indexed, fits, state);
    return state.packing.status !== "packed" || affinity.length === 0
        ? state.packing
        : {
              status: "packed" as const,
              partitions: improveAffinity(
                  indexed,
                  affinity,
                  fits,
                  state.packing.partitions,
              ),
          };
};

export {
    type CoverageChunk,
    type CoverageSource,
    checkPartitionCoverage,
    chunkIdFor,
    sliceSourceBytes,
    verifyPartitionCoverage,
} from "@/src/audit/partition-coverage.ts";
