import { compareStrings, hash, hashJson } from "@/src/audit/coverage/value.ts";
import { extractSourceDependencies } from "@/src/audit/dependencies.ts";
import type { ReviewInput } from "@/src/audit/input.ts";
import { physicalLines } from "@/src/audit/lines.ts";
import { dependenciesWithin } from "@/src/audit/mece/partition-dependencies.ts";
import type {
    ContextPartitionChunk,
    ContextPartitionPlan,
} from "@/src/audit/mece/partition-model.ts";
import {
    chunkIdFor,
    type SourceSlice,
    sliceSourceBytes,
} from "@/src/audit/partition.ts";
import { buildReviewState } from "@/src/audit/state.ts";
import type {
    SystemOneProviderModelBinding,
    SystemOneRequest,
} from "@/src/audit/system-one/model.ts";
import { hashSystemOneRequest } from "@/src/audit/system-one-request.ts";

type IndexedContent = {
    content: string;
    charOffsets: readonly number[];
    lineByteOffsets: readonly number[];
};

export const sourceContents = (input: ReviewInput) => {
    const contents = new Map<string, string>();
    if (input.source !== "project") contents.set("diff", input.diff);
    for (const file of input.sourceContext)
        contents.set(`file:${file.path}`, file.content);
    return contents;
};

export const contentOf = (
    contents: ReadonlyMap<string, string>,
    sourceId: string,
) => {
    const content = contents.get(sourceId);
    if (content === undefined)
        throw new Error(`Context partition source ${sourceId} is unavailable.`);
    return content;
};

export const pathOf = (sourceId: string) =>
    sourceId.startsWith("file:") ? sourceId.slice("file:".length) : null;

const indexContent = (content: string): IndexedContent => {
    const normalizedContent = content.toWellFormed();
    const lines = physicalLines(normalizedContent);
    let charOffset = 0;
    let byteOffset = 0;
    const charOffsets = [0];
    const lineByteOffsets = [0];
    for (const line of lines) {
        charOffset += line.length;
        byteOffset += Buffer.byteLength(line, "utf8");
        charOffsets.push(charOffset);
        lineByteOffsets.push(byteOffset);
    }
    return {
        content: normalizedContent,
        charOffsets,
        lineByteOffsets,
    };
};

const byteOffsetLine = (offsets: readonly number[], byteOffset: number) => {
    let low = 0;
    let high = offsets.length - 1;
    while (low <= high) {
        const middle = Math.floor((low + high) / 2);
        const value = offsets[middle];
        if (value === byteOffset) return middle;
        if (value === undefined || value > byteOffset) high = middle - 1;
        else low = middle + 1;
    }
    return undefined;
};

const indexedSlice = (
    indexed: IndexedContent,
    startByte: number,
    endByte: number,
) => {
    const start = byteOffsetLine(indexed.lineByteOffsets, startByte);
    const end = byteOffsetLine(indexed.lineByteOffsets, endByte);
    if (start !== undefined && end !== undefined) {
        if (endByte < startByte)
            throw new Error("Source byte range is outside its content.");
        const charStart = indexed.charOffsets[start];
        const charEnd = indexed.charOffsets[end];
        if (charStart === undefined || charEnd === undefined)
            throw new Error("Context partition line index is inconsistent.");
        return indexed.content.slice(charStart, charEnd);
    }
    return sliceSourceBytes(indexed.content, startByte, endByte);
};

const indexedLineSpan = (
    indexed: IndexedContent,
    startByte: number,
    endByte: number,
) => {
    const start = byteOffsetLine(indexed.lineByteOffsets, startByte);
    const end = byteOffsetLine(indexed.lineByteOffsets, endByte);
    if (start !== undefined && end !== undefined) {
        return {
            startLine: start === end ? 0 : start + 1,
            endLine: start === end ? 0 : end,
        };
    }
    return lineSpan(indexed.content, startByte, endByte);
};

const lineSpan = (content: string, startByte: number, endByte: number) => {
    const linesBefore = physicalLines(
        sliceSourceBytes(content, 0, startByte),
    ).length;
    const lines = physicalLines(
        sliceSourceBytes(content, startByte, endByte),
    ).length;
    return {
        startLine: lines === 0 ? 0 : linesBefore + 1,
        endLine: lines === 0 ? 0 : linesBefore + lines,
    };
};

export const wholeChunk = (
    contents: ReadonlyMap<string, string>,
    sourceId: string,
): ContextPartitionChunk => {
    const content = contentOf(contents, sourceId);
    const byteLength = Buffer.byteLength(content, "utf8");
    return {
        id: chunkIdFor(sourceId, 0, byteLength),
        sourceId,
        path: pathOf(sourceId),
        startByte: 0,
        endByte: byteLength,
        byteLength,
        ...lineSpan(content, 0, byteLength),
        contentHash: hash(content),
    };
};

export const chunkFromSlice = (slice: SourceSlice): ContextPartitionChunk => ({
    id: chunkIdFor(slice.sourceId, slice.startByte, slice.endByte),
    sourceId: slice.sourceId,
    path: slice.path,
    startByte: slice.startByte,
    endByte: slice.endByte,
    byteLength: slice.endByte - slice.startByte,
    startLine: slice.startLine,
    endLine: slice.endLine,
    contentHash: hash(slice.content),
});

export const sortSlices = (slices: readonly SourceSlice[]) =>
    slices.toSorted(
        (left, right) =>
            compareStrings(left.sourceId, right.sourceId) ||
            left.startByte - right.startByte,
    );

export const sortChunks = (chunks: readonly ContextPartitionChunk[]) =>
    chunks.toSorted(
        (left, right) =>
            compareStrings(left.sourceId, right.sourceId) ||
            left.startByte - right.startByte,
    );

/**
 * Builds the evaluation state for one partition from file slices only. A change
 * diff is pinned: the state builder always supplies the complete diff.
 * @param input Immutable review input whose sources the slices reference.
 * @param slices Ordered file slices, at most one per file.
 * @param detailFocusPolicy Optional detail policy carried by the plan options.
 */
export const buildPartitionState = (
    input: ReviewInput,
    slices: readonly SourceSlice[],
    detailFocusPolicy?: string,
) => {
    const sourceContext = slices.map((slice) => {
        if (slice.path === null)
            throw new Error("Only file sources can be partitioned.");
        const whole =
            slice.startByte === 0 && slice.endByte === slice.sourceByteLength;
        return {
            path: slice.path,
            content: slice.content,
            truncated: false,
            ...(whole
                ? {}
                : {
                      segment: {
                          startLine: slice.startLine,
                          endLine: slice.endLine,
                          totalLines: slice.totalLines,
                      },
                  }),
        };
    });
    const paths = sourceContext.map(({ path }) => path);
    if (new Set(paths).size !== paths.length)
        throw new Error("A context partition repeats a source file.");
    const scopedInput: ReviewInput = {
        ...input,
        changedPaths: input.changedPaths.filter((path) => paths.includes(path)),
        reviewablePaths: paths,
        sourceContext,
        ...(input.unanchoredDiffPaths === undefined
            ? {}
            : {
                  unanchoredDiffPaths: input.unanchoredDiffPaths.filter(
                      (path) => paths.includes(path),
                  ),
              }),
    };
    return buildReviewState(
        scopedInput,
        { partitioned: true, contextPartition: true },
        detailFocusPolicy,
    );
};

/** Reconstructs a slice from recorded byte offsets so content checks do not trust the packer. */
const sliceFromChunk = (
    indexed: IndexedContent,
    chunk: ContextPartitionChunk,
): SourceSlice => {
    return {
        sourceId: chunk.sourceId,
        path: chunk.path,
        startByte: chunk.startByte,
        endByte: chunk.endByte,
        startLine: chunk.startLine,
        endLine: chunk.endLine,
        totalLines: indexed.lineByteOffsets.length - 1,
        sourceByteLength: indexed.lineByteOffsets.at(-1) ?? 0,
        content: indexedSlice(indexed, chunk.startByte, chunk.endByte),
    };
};

const indexedContentOf = (
    contents: ReadonlyMap<string, string>,
    indexedContents: Map<string, IndexedContent>,
    sourceId: string,
) => {
    const cached = indexedContents.get(sourceId);
    if (cached !== undefined) return cached;
    const indexed = indexContent(contentOf(contents, sourceId));
    indexedContents.set(sourceId, indexed);
    return indexed;
};

const assertDependenciesMatch = (
    partitionPlan: ContextPartitionPlan,
    dependencies: ReturnType<typeof extractSourceDependencies>,
) => {
    const expectedDependencies = dependenciesWithin(
        dependencies,
        partitionPlan.coverage.map(({ sourceId }) => sourceId),
    );
    if (
        hashJson(
            partitionPlan.dependencies.edges.map(({ from, to }) => ({
                from,
                to,
            })),
        ) !== hashJson(expectedDependencies)
    ) {
        throw new Error(
            `MECE partition plan ${partitionPlan.id} does not record the snapshot's dependencies.`,
        );
    }
};

const assertPartitionChunks = (context: {
    readonly plan: ContextPartitionPlan;
    readonly input: ReviewInput;
    readonly binding: SystemOneProviderModelBinding;
    readonly contents: ReadonlyMap<string, string>;
    readonly indexedContents: Map<string, IndexedContent>;
    readonly detailFocusPolicy: string | undefined;
}) => {
    const {
        plan,
        input,
        binding,
        contents,
        indexedContents,
        detailFocusPolicy,
    } = context;
    for (const partition of plan.partitions) {
        const slices = partition.chunks.map((chunk) => {
            const indexed = indexedContentOf(
                contents,
                indexedContents,
                chunk.sourceId,
            );
            const slice = sliceFromChunk(indexed, chunk);
            const span = indexedLineSpan(
                indexed,
                chunk.startByte,
                chunk.endByte,
            );
            if (
                hash(slice.content) !== chunk.contentHash ||
                span.startLine !== chunk.startLine ||
                span.endLine !== chunk.endLine
            ) {
                throw new Error(
                    `MECE partition chunk ${chunk.id} does not match the snapshot content.`,
                );
            }
            return slice;
        });
        if (plan.method !== "source-unit-packing") continue;
        const state = buildPartitionState(
            input,
            slices.filter(({ sourceId }) => sourceId !== "diff"),
            detailFocusPolicy,
        );
        if (stateHashFor(state, binding) !== partition.stateHash) {
            throw new Error(
                `MECE partition ${partition.id} state does not match its chunks.`,
            );
        }
    }
};

export const stateHashFor = (
    state: SystemOneRequest["state"],
    binding: SystemOneProviderModelBinding,
) => hashSystemOneRequest({ state, questions: {} }, binding.modelId).state;

/**
 * Re-derives every partition chunk and partitioned state from the immutable
 * input using only recorded byte offsets. Any mismatch fails plan creation.
 * @param partitionPlans Planned partition records.
 * @param input Immutable review input used to build the plan.
 * @param binding Binding whose model identity scopes request hashes.
 * @param detailFocusPolicy Detail policy carried by the plan options.
 */
export const assertPartitionContent = (
    partitionPlans: readonly ContextPartitionPlan[],
    input: ReviewInput,
    binding: SystemOneProviderModelBinding,
    detailFocusPolicy?: string,
) => {
    const contents = sourceContents(input);
    const indexedContents = new Map<string, IndexedContent>();
    const dependencies = extractSourceDependencies(input.sourceContext);
    for (const partitionPlan of partitionPlans) {
        assertDependenciesMatch(partitionPlan, dependencies);
        assertPartitionChunks({
            plan: partitionPlan,
            input,
            binding,
            contents,
            indexedContents,
            detailFocusPolicy,
        });
    }
};
