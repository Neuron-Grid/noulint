import { deepFreeze, hash, hashJson } from "@/src/review/audit.ts";
import { assessSystemOneRequestBudget } from "@/src/review/capabilities.ts";
import { hashSystemOneRequest } from "@/src/review/providers/system-one/core.ts";
import type { AuditDependencyRelation } from "@/src/review/rules.ts";
import { buildReviewState } from "@/src/review/state.ts";
import type {
    NoulQuestion,
    ReviewRequestScope,
} from "@/src/type/review/request.ts";
import type { ReviewInput } from "@/src/type/review/source.ts";
import type {
    SystemOneCapability,
    SystemOneProviderModelBinding,
    SystemOneRequest,
} from "@/src/type/review/system-one.ts";

const REQUIRED_CAPABILITIES = [
    "bounded-transport",
    "question-id-preservation",
    "strict-json-response",
    "typed-answers",
    "usage-accounting",
] satisfies readonly SystemOneCapability[];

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

type CapabilityCheckedPlan = Pick<
    ContextPlan,
    "request" | "missingSources" | "byteCoverage" | "binding"
>;

/** The plan must name the selected binding, whose capabilities must describe that same binding. */
const bindingReasons = (
    contextPlan: CapabilityCheckedPlan,
    binding: SystemOneProviderModelBinding,
    experimentalOptIn: boolean,
) => [
    ...(binding.capabilities.readiness.eligibility === "experimental-opt-in" &&
    !experimentalOptIn
        ? ["experimental-provider-requires-opt-in"]
        : []),
    ...(contextPlan.binding.providerId !== binding.providerId ||
    contextPlan.binding.modelId !== binding.modelId ||
    contextPlan.binding.capabilityVersion !==
        binding.capabilities.capabilityVersion
        ? ["binding-mismatch"]
        : []),
    ...(binding.capabilities.providerId !== binding.providerId ||
    binding.capabilities.modelId !== binding.modelId
        ? ["capability-binding-mismatch"]
        : []),
];

/** The binding must declare every required capability, JSON text input, and each question type. */
const featureReasons = (
    request: SystemOneRequest,
    binding: SystemOneProviderModelBinding,
) => [
    ...REQUIRED_CAPABILITIES.filter(
        (capability) =>
            !binding.capabilities.requiredCapabilities.includes(capability),
    ).map((capability) => `missing-capability:${capability}`),
    ...(binding.capabilities.inputFormats.includes("json")
        ? []
        : ["unsupported-input-format"]),
    ...(binding.capabilities.modalities.includes("text")
        ? []
        : ["unsupported-modality"]),
    ...(Object.values(request.questions).some(
        (question) =>
            !binding.capabilities.supportedQuestionTypes.includes(
                question.type,
            ),
    )
        ? ["unsupported-question-type"]
        : []),
];

/** Every required source must be available and covered byte for byte. */
const sourceReasons = (contextPlan: CapabilityCheckedPlan) => [
    ...(contextPlan.missingSources.length > 0
        ? ["required-source-unavailable"]
        : []),
    ...(contextPlan.byteCoverage.complete
        ? []
        : ["incomplete-source-byte-coverage"]),
];

/** Checks whether this exact context can be sent through the explicitly selected binding. */
export const filterSystemOneCapability = (
    contextPlan: CapabilityCheckedPlan,
    binding: SystemOneProviderModelBinding,
    options: { experimentalOptIn?: boolean } = {},
) => {
    const budget = assessSystemOneRequestBudget(contextPlan.request, binding);
    const reasons = new Set([
        ...bindingReasons(
            contextPlan,
            binding,
            options.experimentalOptIn === true,
        ),
        ...featureReasons(contextPlan.request, binding),
        ...sourceReasons(contextPlan),
        ...budget.reasons,
    ]);
    return {
        admitted: reasons.size === 0,
        reasons: [...reasons].toSorted(),
        budget,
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

const compareIds = (left: string, right: string) =>
    left < right ? -1 : left > right ? 1 : 0;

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
const contextRequestFor = (
    input: ReviewInput,
    selectedSources: readonly ContextPlanSource[],
    values: ContextPlanValues,
    relations: AuditDependencyRelation[],
    detailFocusPolicy: string | undefined,
): SystemOneRequest => {
    const selectedPaths = selectedSources.flatMap((source) =>
        source.path === null ? [] : [source.path],
    );
    const scope: ReviewRequestScope = { partitioned: values.partitioned };
    const state = buildReviewState(
        scopedInputFor(input, selectedPaths),
        scope,
        detailFocusPolicy,
    );
    return {
        state:
            relations.length === 0
                ? state
                : { ...state, dependency_relations: relations },
        questions: { [values.questionId]: values.question },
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
        .toSorted((left, right) => compareIds(left.sourceId, right.sourceId));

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

/** Builds one full-byte, provider-neutral context plan for a single obligation. */
export const createContextPlan = (
    input: ReviewInput,
    values: ContextPlanValues,
    binding: SystemOneProviderModelBinding,
    options: { detailFocusPolicy?: string; experimentalOptIn?: boolean } = {},
) => {
    const selectedSources = selectContextSources(input, values.sourceIds);
    const relations = [...values.dependencyRelations].toSorted((left, right) =>
        compareIds(left.id, right.id),
    );
    const request = contextRequestFor(
        input,
        selectedSources,
        values,
        relations,
        options.detailFocusPolicy,
    );
    const includedChunks = wholeSourceChunks(selectedSources);
    const byteCoverage = byteCoverageFor(
        selectedSources,
        includedChunks,
        values.missingSources,
    );
    const hashes = hashSystemOneRequest(request, binding.modelId);
    const planIdentity = {
        obligationId: values.obligationId,
        ruleId: values.ruleId,
        questionId: values.questionId,
        scopeId: values.scopeId,
        requiredSources: [...values.requiredSources].toSorted(),
        sourceIds: [...values.sourceIds].toSorted(),
        missingSources: [...values.missingSources].toSorted(),
        dependencyRelations: relations,
        includedChunks,
        stateHash: hashes.state,
        questionHash: hashes.questions,
        binding: {
            providerId: binding.providerId,
            modelId: binding.modelId,
            capabilityVersion: binding.capabilities.capabilityVersion,
        },
    };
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
