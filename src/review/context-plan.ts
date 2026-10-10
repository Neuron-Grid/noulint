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

/** Checks whether this exact context can be sent through the explicitly selected binding. */
export const filterSystemOneCapability = (
    contextPlan: Pick<
        ContextPlan,
        "request" | "missingSources" | "byteCoverage" | "binding"
    >,
    binding: SystemOneProviderModelBinding,
    options: { experimentalOptIn?: boolean } = {},
) => {
    const reasons = new Set<string>();
    if (
        binding.capabilities.readiness.eligibility === "experimental-opt-in" &&
        options.experimentalOptIn !== true
    ) {
        reasons.add("experimental-provider-requires-opt-in");
    }
    if (
        contextPlan.binding.providerId !== binding.providerId ||
        contextPlan.binding.modelId !== binding.modelId ||
        contextPlan.binding.capabilityVersion !==
            binding.capabilities.capabilityVersion
    ) {
        reasons.add("binding-mismatch");
    }
    if (
        binding.capabilities.providerId !== binding.providerId ||
        binding.capabilities.modelId !== binding.modelId
    ) {
        reasons.add("capability-binding-mismatch");
    }
    for (const capability of REQUIRED_CAPABILITIES) {
        if (!binding.capabilities.requiredCapabilities.includes(capability)) {
            reasons.add(`missing-capability:${capability}`);
        }
    }
    if (!binding.capabilities.inputFormats.includes("json")) {
        reasons.add("unsupported-input-format");
    }
    if (!binding.capabilities.modalities.includes("text")) {
        reasons.add("unsupported-modality");
    }
    if (
        Object.values(contextPlan.request.questions).some(
            (question) =>
                !binding.capabilities.supportedQuestionTypes.includes(
                    question.type,
                ),
        )
    ) {
        reasons.add("unsupported-question-type");
    }
    if (contextPlan.missingSources.length > 0) {
        reasons.add("required-source-unavailable");
    }
    if (!contextPlan.byteCoverage.complete) {
        reasons.add("incomplete-source-byte-coverage");
    }
    const budget = assessSystemOneRequestBudget(contextPlan.request, binding);
    for (const reason of budget.reasons) reasons.add(reason);
    return {
        admitted: reasons.size === 0,
        reasons: [...reasons].toSorted(),
        budget,
    };
};

/** Builds one full-byte, provider-neutral context plan for a single obligation. */
export const createContextPlan = (
    input: ReviewInput,
    values: {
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
    },
    binding: SystemOneProviderModelBinding,
    options: { detailFocusPolicy?: string; experimentalOptIn?: boolean } = {},
) => {
    const sourceById = new Map<string, ContextPlanSource>();
    if (input.source !== "project") {
        sourceById.set("diff", {
            id: "diff",
            path: null,
            content: input.diff,
            truncated: false,
        });
    }
    for (const file of input.sourceContext) {
        sourceById.set(`file:${file.path}`, {
            id: `file:${file.path}`,
            path: file.path,
            content: file.content,
            truncated: file.truncated,
        });
    }

    const selectedSources = values.sourceIds.map((sourceId) => {
        const source = sourceById.get(sourceId);
        if (source === undefined)
            throw new Error(
                `Context plan references unknown source ${sourceId}.`,
            );
        return source;
    });
    const selectedPaths = selectedSources.flatMap((source) =>
        source.path === null ? [] : [source.path],
    );
    const scopedInput: ReviewInput = {
        ...input,
        changedPaths: input.changedPaths.filter((path) =>
            selectedPaths.includes(path),
        ),
        reviewablePaths: selectedPaths,
        sourceContext: input.sourceContext.filter((file) =>
            selectedPaths.includes(file.path),
        ),
        ...(input.unanchoredDiffPaths === undefined
            ? {}
            : {
                  unanchoredDiffPaths: input.unanchoredDiffPaths.filter(
                      (path) => selectedPaths.includes(path),
                  ),
              }),
    };
    const scope: ReviewRequestScope = { partitioned: values.partitioned };
    const state = buildReviewState(
        scopedInput,
        scope,
        options.detailFocusPolicy,
    );
    const relations = [...values.dependencyRelations].toSorted((left, right) =>
        left.id < right.id ? -1 : left.id > right.id ? 1 : 0,
    );
    const requestState =
        relations.length === 0
            ? state
            : { ...state, dependency_relations: relations };
    const request: SystemOneRequest = {
        state: requestState,
        questions: { [values.questionId]: values.question },
    };
    const includedChunks = selectedSources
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
            left.sourceId < right.sourceId
                ? -1
                : left.sourceId > right.sourceId
                  ? 1
                  : 0,
        );
    const coveredBytes = includedChunks.reduce(
        (total, chunk) => total + chunk.byteLength,
        0,
    );
    const totalBytes = coveredBytes;
    const byteCoverage = {
        complete:
            values.missingSources.length === 0 &&
            selectedSources.every((source) => !source.truncated) &&
            includedChunks.every(
                (chunk) =>
                    chunk.startByte === 0 && chunk.endByte === chunk.byteLength,
            ),
        coveredBytes,
        totalBytes,
    };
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
