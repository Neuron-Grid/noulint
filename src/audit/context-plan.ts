import type { AuditDependencyRelation } from "@/src/audit/audit-rules.ts";
import {
    type assessSystemOneRequestBudget,
    filterSystemOneCapability,
} from "@/src/audit/capabilities.ts";
import { compareStrings, hash, hashJson } from "@/src/audit/coverage/value.ts";
import { deepFreeze } from "@/src/audit/immutable.ts";
import type { ReviewInput } from "@/src/audit/input.ts";
import type { NoulQuestion } from "@/src/audit/questions.ts";
import type { ReviewRequestScope } from "@/src/audit/request-scope.ts";
import { buildReviewState } from "@/src/audit/state.ts";
import type {
    SystemOneProviderModelBinding,
    SystemOneRequest,
} from "@/src/audit/system-one/model.ts";
import { hashSystemOneRequest } from "@/src/audit/system-one-request.ts";

export { filterSystemOneCapability } from "@/src/audit/capabilities.ts";

type ContextPlanSource = {
    id: string;
    path: string | null;
    content: string;
    truncated: boolean;
};

export type ContextPlanChunk = {
    id: string;
    sourceId: string;
    path: string | null;
    startByte: 0;
    endByte: number;
    byteLength: number;
    contentHash: string;
};

export type ContextPlan = {
    id: string;
    obligationId: string;
    ruleId: string;
    questionId: string;
    scopeId: string;
    requiredSources: readonly string[];
    sourceIds: readonly string[];
    missingSources: readonly string[];
    dependencyRelations: readonly AuditDependencyRelation[];
    includedChunks: readonly ContextPlanChunk[];
    byteCoverage: {
        complete: boolean;
        coveredBytes: number;
        totalBytes: number;
    };
    stateHash: string;
    questionHash: string;
    request: SystemOneRequest;
    hashes: ReturnType<typeof hashSystemOneRequest>;
    budget: ReturnType<typeof assessSystemOneRequestBudget>;
    capability: {
        admitted: boolean;
        reasons: readonly string[];
    };
    binding: {
        providerId: SystemOneProviderModelBinding["providerId"];
        modelId: SystemOneProviderModelBinding["modelId"];
        capabilityVersion: string;
    };
};

type ContextPlanValues = {
    obligationId: string;
    ruleId: string;
    questionId: string;
    scopeId: string;
    requiredSources: readonly string[];
    sourceIds: readonly string[];
    missingSources: readonly string[];
    dependencyRelations: readonly AuditDependencyRelation[];
    question: NoulQuestion;
    partitioned: boolean;
};

/** Resolves source IDs against the input; the diff and each collected file are sources. */
const selectContextSources = (
    input: ReviewInput,
    sourceIds: readonly string[],
) => {
    const sourceById = new Map<string, ContextPlanSource>([
        ...(input.source === "project"
            ? []
            : [
                  [
                      "diff",
                      {
                          id: "diff",
                          path: null,
                          content: input.diff,
                          truncated: false,
                      },
                  ] as const,
              ]),
        ...input.sourceContext.map(
            (file) =>
                [
                    `file:${file.path}`,
                    {
                        id: `file:${file.path}`,
                        path: file.path,
                        content: file.content,
                        truncated: file.truncated,
                    },
                ] as const,
        ),
    ]);
    return sourceIds.map((sourceId) => {
        const source = sourceById.get(sourceId);
        if (source === undefined)
            throw new Error(
                `Context plan references unknown source ${sourceId}.`,
            );
        return source;
    });
};

/** Narrows review input to the selected file paths; the diff, if any, is retained. */
const scopedInputFor = (
    input: ReviewInput,
    selectedPaths: readonly string[],
): ReviewInput => ({
    ...input,
    changedPaths: input.changedPaths.filter((path) =>
        selectedPaths.includes(path),
    ),
    reviewablePaths: [...selectedPaths],
    sourceContext: input.sourceContext.filter((file) =>
        selectedPaths.includes(file.path),
    ),
    ...(input.unanchoredDiffPaths === undefined
        ? {}
        : {
              unanchoredDiffPaths: input.unanchoredDiffPaths.filter((path) =>
                  selectedPaths.includes(path),
              ),
          }),
});

/** Builds the single-question request whose state carries exactly the selected sources. */
const contextRequestFor = (context: {
    input: ReviewInput;
    selectedSources: readonly ContextPlanSource[];
    values: ContextPlanValues;
    relations: AuditDependencyRelation[];
    detailFocusPolicy: string | undefined;
}): SystemOneRequest => {
    const selectedPaths = context.selectedSources.flatMap((source) =>
        source.path === null ? [] : [source.path],
    );
    const scope: ReviewRequestScope = {
        partitioned: context.values.partitioned,
    };
    const state = buildReviewState(
        scopedInputFor(context.input, selectedPaths),
        scope,
        context.detailFocusPolicy,
    );
    return {
        state:
            context.relations.length === 0
                ? state
                : { ...state, dependency_relations: context.relations },
        questions: {
            [context.values.questionId]: structuredClone(
                context.values.question,
            ),
        },
    };
};

/** Each selected source is included as one whole chunk. */
const wholeSourceChunks = (sources: readonly ContextPlanSource[]) =>
    sources
        .map((source) => {
            const byteLength = new TextEncoder().encode(
                source.content,
            ).byteLength;
            return {
                id: `${source.id}:0-${byteLength}`,
                sourceId: source.id,
                path: source.path,
                startByte: 0 as const,
                endByte: byteLength,
                byteLength,
                contentHash: hash(source.content),
            } satisfies ContextPlanChunk;
        })
        .toSorted((left, right) =>
            compareStrings(left.sourceId, right.sourceId),
        );

/** Coverage is complete only when no source is missing or truncated and every chunk is whole. */
const byteCoverageFor = (
    sources: readonly ContextPlanSource[],
    chunks: readonly ContextPlanChunk[],
    missingSources: readonly string[],
) => {
    const coveredBytes = chunks.reduce(
        (total, chunk) => total + chunk.byteLength,
        0,
    );
    return {
        complete:
            missingSources.length === 0 &&
            sources.every((source) => !source.truncated) &&
            chunks.every(
                (chunk) =>
                    chunk.startByte === 0 && chunk.endByte === chunk.byteLength,
            ),
        coveredBytes,
        totalBytes: coveredBytes,
    };
};

const contextPlanIdentity = (
    values: ContextPlanValues,
    context: {
        relations: readonly AuditDependencyRelation[];
        includedChunks: readonly ContextPlanChunk[];
        hashes: ReturnType<typeof hashSystemOneRequest>;
        binding: SystemOneProviderModelBinding;
    },
) => ({
    obligationId: values.obligationId,
    ruleId: values.ruleId,
    questionId: values.questionId,
    scopeId: values.scopeId,
    requiredSources: [...values.requiredSources].toSorted(),
    sourceIds: [...values.sourceIds].toSorted(),
    missingSources: [...values.missingSources].toSorted(),
    dependencyRelations: context.relations,
    includedChunks: context.includedChunks,
    stateHash: context.hashes.state,
    questionHash: context.hashes.questions,
    binding: {
        providerId: context.binding.providerId,
        modelId: context.binding.modelId,
        capabilityVersion: context.binding.capabilities.capabilityVersion,
    },
});

/** Builds one full-byte, provider-neutral context plan for a single obligation. */
export const createContextPlan = (
    input: ReviewInput,
    values: ContextPlanValues,
    binding: SystemOneProviderModelBinding,
    options: { detailFocusPolicy?: string; experimentalOptIn?: boolean } = {},
) => {
    const selectedSources = selectContextSources(input, values.sourceIds);
    const relations = values.dependencyRelations
        .map((relation) => ({ ...relation }))
        .toSorted((left, right) => compareStrings(left.id, right.id));
    const request = contextRequestFor({
        input,
        selectedSources,
        values,
        relations,
        detailFocusPolicy: options.detailFocusPolicy,
    });
    const includedChunks = wholeSourceChunks(selectedSources);
    const byteCoverage = byteCoverageFor(
        selectedSources,
        includedChunks,
        values.missingSources,
    );
    const hashes = hashSystemOneRequest(request, binding.modelId);
    const planIdentity = contextPlanIdentity(values, {
        relations,
        includedChunks,
        hashes,
        binding,
    });
    const capability = filterSystemOneCapability(
        {
            request,
            missingSources: values.missingSources,
            byteCoverage,
            binding: planIdentity.binding,
        },
        binding,
        options.experimentalOptIn === undefined
            ? {}
            : { experimentalOptIn: options.experimentalOptIn },
    );
    return deepFreeze({
        id: `context:${hashJson(planIdentity)}`,
        ...planIdentity,
        byteCoverage,
        request,
        hashes,
        budget: capability.budget,
        capability: {
            admitted: capability.admitted,
            reasons: capability.reasons,
        },
    } satisfies ContextPlan);
};
