import { DEFAULT_AUDIT_RULES } from "@/src/audit/audit-rules.ts";
import type { ReviewFileContext, ReviewInput } from "@/src/audit/input.ts";
import {
    createMeceEvaluation,
    type createMecePlan,
    meceEvaluationContext,
} from "@/src/audit/mece.ts";
import type {
    SystemOneProviderModelBinding,
    SystemOneResult,
} from "@/src/audit/system-one/model.ts";
import { binding as jevBinding } from "@/test/mece-test-helpers.ts";
import { reportedModelFor } from "@/test/system-one-model-helpers.ts";

type Plan = ReturnType<typeof createMecePlan>;
type PlannedRequest = Plan["requests"][number];

/** Explicit local-evaluation rules for tests of partition mechanics. */
export const partitionedRules = DEFAULT_AUDIT_RULES.map((rule) => ({
    ...rule,
    origin: "custom" as const,
    contextPolicy: "source-partitions" as const,
}));

/** Deterministic TypeScript-like source with blank-line separated top-level blocks. */
export const sourceText = (name: string, blocks: number, bodyLines = 6) => {
    const declarations = Array.from({ length: blocks }, (_, blockIndex) =>
        [
            `export const ${name}${blockIndex} = (input: number) => {`,
            ...Array.from(
                { length: bodyLines },
                (_, line) =>
                    `    const step${line} = input + ${blockIndex * 100 + line};`,
            ),
            `    return step${bodyLines - 1};`,
            "};",
        ].join("\n"),
    );
    return `${declarations.join("\n\n")}\n`;
};

export const projectInput = (
    files: readonly { path: string; content: string }[],
): ReviewInput => {
    const sourceContext: ReviewFileContext[] = files.map(
        ({ path, content }) => ({ path, content, truncated: false }),
    );
    const paths = sourceContext.map(({ path }) => path);
    return {
        source: "project",
        labels: {
            change: "project",
            noChanges: "No changes.",
            noReviewableChanges: "No reviewable source.",
            noDiff: "No diff.",
        },
        changedPaths: [...paths],
        reviewablePaths: [...paths],
        diff: "",
        sourceContext,
        skippedSensitive: [],
        skippedGenerated: [],
        skippedUnsupported: [],
    };
};

/** About 8 KB per file: two fit one Jev partition, three do not. */
export const MULTI_FILE_BLOCKS = 32;

/** Five files that need three Jev partitions: [a, b], [c, d], [e]. */
export const multiFileProject = (count = 5) =>
    projectInput(
        ["src/a.ts", "src/b.ts", "src/c.ts", "src/d.ts", "src/e.ts"]
            .slice(0, count)
            .map((path, index) => ({
                path,
                content: sourceText(`value${index}`, MULTI_FILE_BLOCKS),
            })),
    );

/** Narrows only the state-plus-question budget; all other limits stay as registered. */
export const bindingWithStateBudget = (
    bytes: number,
): SystemOneProviderModelBinding => ({
    ...jevBinding,
    capabilities: {
        ...jevBinding.capabilities,
        maxStatePlusLongestQuestionTokens: bytes,
        stateQuestionSafetyMarginTokens: 0,
    },
});

/** A successful canonical result whose answers depend on the request and question. */
export const resultFor = (
    plan: Plan,
    request: PlannedRequest,
    probability: (questionId: string, request: PlannedRequest) => number = () =>
        0.1,
): SystemOneResult => ({
    providerId: plan.binding.providerId,
    modelId: plan.binding.modelId,
    requestedModel: plan.binding.requestModel,
    reportedModel: reportedModelFor(plan.binding.responseModel),
    capabilityVersion: plan.binding.capabilities.capabilityVersion,
    questionIds: Object.keys(request.request.questions),
    answers: Object.fromEntries(
        Object.keys(request.request.questions).map((id) => [
            id,
            { type: "noul" as const, noul: probability(id, request) },
        ]),
    ),
    usage: [
        {
            phase: "evaluation",
            attempt: 1,
            retry: false,
            outcome: "succeeded",
            httpStatus: 200,
            usage: { unit: "tokens", input: 20, output: 2 },
        },
    ],
    hashes: request.hashes,
    context: meceEvaluationContext(plan, request),
});

export const evaluateAll = (
    plan: Plan,
    probability?: (questionId: string, request: PlannedRequest) => number,
) =>
    plan.requests.flatMap((request) =>
        createMeceEvaluation(
            plan,
            request,
            resultFor(plan, request, probability),
        ),
    );

export const partitionIndexOf = (plan: Plan, request: PlannedRequest) => {
    const index = plan.partitionPlans
        .flatMap(({ partitions }) => partitions)
        .find(({ id }) => id === request.partitionId)?.index;
    if (index === undefined)
        throw new Error("Request has no planned partition.");
    return index;
};
