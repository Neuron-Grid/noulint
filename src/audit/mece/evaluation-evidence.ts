import { compareStrings, hash, hashJson } from "@/src/audit/coverage/value.ts";
import { exactSet, sortedUnique } from "@/src/audit/mece/identifiers.ts";
import { assignedPartitionIds } from "@/src/audit/mece/partition-plan.ts";
import type { MecePlan } from "@/src/audit/mece/plan.ts";
import type {
    SystemOneResult,
    SystemOneUsageAttempt,
    SystemOneUsageUnit,
} from "@/src/audit/system-one/model.ts";
import type { hashSystemOneRequest } from "@/src/audit/system-one-request.ts";
import { acceptsReportedModel } from "@/src/audit/system-one-response-model.ts";
import { checkSystemOneUsage } from "@/src/audit/system-one-usage.ts";
import type { ReviewStatus } from "@/src/audit/verdict.ts";
import { classify } from "@/src/audit/verdict.ts";

export type MeceFailureCode =
    | "request-not-admitted"
    | "request-not-sent"
    | "provider-evaluation-failed"
    | "answer-malformed";

export type AuditEvaluationEvidence = {
    providerId: SystemOneResult["providerId"];
    modelId: SystemOneResult["modelId"];
    requestedModel: string;
    capabilityVersion: string;
    hashes: ReturnType<typeof hashSystemOneRequest>;
    questionHash: string;
    usage: readonly SystemOneUsageAttempt[];
};

export type AuditEvaluation = {
    obligationId: string;
    questionId: string;
    contextPlanId: string;
    partitionPlanId: string;
    partitionId: string;
    requestId: string;
} & (
    | {
          questionState: "answered";
          status: ReviewStatus;
          probability: number;
          evidence: AuditEvaluationEvidence & { reportedModel: string };
      }
    | {
          questionState:
              | "generated-not-sent"
              | "sent-unanswered"
              | "answer-malformed";
          status: "ERROR";
          evidence: AuditEvaluationEvidence;
          error: {
              code: MeceFailureCode;
              reason: string;
              reasonCodes: readonly string[];
          };
      }
);

/** Validates entries separately so an overflowed total cannot erase the attempt ledger. */
const isValidAttempt = (attempt: SystemOneUsageAttempt) =>
    Number.isSafeInteger(attempt.httpStatus) &&
    (attempt.httpStatus === 0 ||
        (attempt.httpStatus >= 100 && attempt.httpStatus <= 599)) &&
    checkSystemOneUsage([attempt]).kind === "valid";

/** Whether every attempt is well-formed and each phase/attempt pair occurs once. */
export const isValidUsageEvidence = (
    attempts: readonly SystemOneUsageAttempt[],
) =>
    attempts.every(isValidAttempt) &&
    new Set(attempts.map(({ phase, attempt }) => `${phase}:${attempt}`))
        .size === attempts.length;

/** A successful request records every attempt in order and stops at its first success. */
export const isCompleteEvaluationUsage = (
    attempts: readonly SystemOneUsageAttempt[],
) =>
    attempts.length > 0 &&
    isValidUsageEvidence(attempts) &&
    attempts.every(
        ({ phase, attempt, outcome }, index) =>
            phase === "evaluation" &&
            attempt === index + 1 &&
            (outcome === "succeeded") === (index === attempts.length - 1),
    );

/** Copies valid usage evidence to its canonical fields; invalid evidence throws. */
export const sanitizeUsage = (attempts: readonly SystemOneUsageAttempt[]) => {
    if (!isValidUsageEvidence(attempts)) {
        throw new Error("MECE usage evidence is invalid.");
    }
    return attempts.map((attempt) => ({
        phase: attempt.phase,
        attempt: attempt.attempt,
        retry: attempt.retry,
        outcome: attempt.outcome,
        httpStatus: attempt.httpStatus,
        usage:
            "input" in attempt.usage
                ? {
                      unit: attempt.usage.unit,
                      input: attempt.usage.input,
                      output: attempt.usage.output,
                  }
                : { unit: "unknown" as const },
    }));
};

export const sanitizeFailureReportUsage = (
    attempts: readonly SystemOneUsageAttempt[],
) => {
    sanitizeUsage(attempts);
    const knownUnits = ["tokens", "neurons", "credits", "requests"];
    return attempts.map((attempt) => {
        const { usage } = attempt;
        if (!("input" in usage)) {
            return {
                ...attempt,
                usage: { unit: "unknown" },
            } satisfies SystemOneUsageAttempt;
        }
        const unit: SystemOneUsageUnit = knownUnits.includes(usage.unit)
            ? usage.unit
            : `provider-unit:${hash(usage.unit).slice(0, 16)}`;
        return {
            ...attempt,
            usage: { unit, input: usage.input, output: usage.output },
        } satisfies SystemOneUsageAttempt;
    });
};

export const safeFailureReason = (
    code: MeceFailureCode,
    reasonCodes: readonly string[] = [],
) => {
    switch (code) {
        case "request-not-admitted":
            return reasonCodes.length === 0
                ? "Request failed local capability or budget admission."
                : `Request failed local capability or budget admission: ${reasonCodes.join(", ")}.`;
        case "request-not-sent":
            return "Request was not sent.";
        case "provider-evaluation-failed":
            return "Provider evaluation did not complete successfully.";
        case "answer-malformed":
            return "Provider result failed MECE response validation.";
    }
};

export const questionStateForFailureCode = (code: MeceFailureCode) => {
    switch (code) {
        case "request-not-admitted":
        case "request-not-sent":
            return "generated-not-sent" as const;
        case "provider-evaluation-failed":
            return "sent-unanswered" as const;
        case "answer-malformed":
            return "answer-malformed" as const;
    }
};

export const evaluationPayload = (evaluation: AuditEvaluation) => {
    if (evaluation.status === "ERROR") {
        return {
            obligationId: evaluation.obligationId,
            questionId: evaluation.questionId,
            contextPlanId: evaluation.contextPlanId,
            partitionPlanId: evaluation.partitionPlanId,
            partitionId: evaluation.partitionId,
            requestId: evaluation.requestId,
            questionState: evaluation.questionState,
            status: evaluation.status,
            evidence: evaluation.evidence,
            error: evaluation.error,
        };
    }
    return {
        obligationId: evaluation.obligationId,
        questionId: evaluation.questionId,
        contextPlanId: evaluation.contextPlanId,
        partitionPlanId: evaluation.partitionPlanId,
        partitionId: evaluation.partitionId,
        requestId: evaluation.requestId,
        questionState: evaluation.questionState,
        status: evaluation.status,
        probability: evaluation.probability,
        evidence: evaluation.evidence,
    };
};

/** Identifies one planned evaluation: an obligation asked in one partition. */
export const evaluationKey = (obligationId: string, partitionId: string) =>
    `${obligationId}\u0000${partitionId}`;

/** Lists every planned (obligation, partition) pair; each must be evaluated exactly once. */
export const plannedEvaluationKeys = (plan: MecePlan) =>
    plan.partitionPlans.flatMap((partitionPlan) =>
        partitionPlan.obligationIds.flatMap((obligationId) =>
            assignedPartitionIds(partitionPlan, obligationId).map(
                (partitionId) => evaluationKey(obligationId, partitionId),
            ),
        ),
    );

type AnsweredEvaluation = Extract<
    AuditEvaluation,
    { questionState: "answered" }
>;
type PlannedRequest = MecePlan["requests"][number];

/** Plan lookups shared by the per-evaluation checks. */
const planIndex = (plan: MecePlan) => ({
    requestById: new Map(plan.requests.map((request) => [request.id, request])),
    contextByObligation: new Map(
        plan.contextPlans.map((contextPlan) => [
            contextPlan.obligationId,
            contextPlan,
        ]),
    ),
    obligationById: new Map(
        plan.obligations.map((obligation) => [obligation.id, obligation]),
    ),
    questionHashById: new Map(
        plan.questionDefinitions.map(({ id, hash }) => [id, hash]),
    ),
});

/** An evaluation must be an answered, in-range, correctly classified result of its own question. */
const assertAnsweredResult = (
    index: ReturnType<typeof planIndex>,
    evaluation: AuditEvaluation,
): AnsweredEvaluation => {
    const contextPlan = index.contextByObligation.get(evaluation.obligationId);
    const obligation = index.obligationById.get(evaluation.obligationId);
    if (
        contextPlan === undefined ||
        obligation === undefined ||
        !index.requestById.has(evaluation.requestId) ||
        evaluation.contextPlanId !== contextPlan.id ||
        evaluation.questionId !== obligation.questionId ||
        evaluation.status === "ERROR" ||
        evaluation.questionState !== "answered" ||
        !Number.isFinite(evaluation.probability) ||
        evaluation.probability < 0 ||
        evaluation.probability > 1 ||
        evaluation.status !== classify(evaluation.probability) ||
        evaluation.evidence.questionHash !==
            index.questionHashById.get(evaluation.questionId)
    ) {
        throw new Error(
            "MECE evaluation lifecycle or result evidence is incomplete.",
        );
    }
    return evaluation;
};

/** An answer must come from its planned request, partition, hashes, and pinned binding. */
const assertRequestBinding = (
    plan: MecePlan,
    evaluation: AnsweredEvaluation,
    plannedRequest: PlannedRequest | undefined,
) => {
    if (
        plannedRequest === undefined ||
        plannedRequest.partitionPlanId !== evaluation.partitionPlanId ||
        plannedRequest.partitionId !== evaluation.partitionId ||
        !plannedRequest.obligationIds.includes(evaluation.obligationId) ||
        !plannedRequest.contextPlanIds.includes(evaluation.contextPlanId) ||
        hashJson(evaluation.evidence.hashes) !==
            hashJson(plannedRequest.hashes) ||
        evaluation.evidence.providerId !== plan.binding.providerId ||
        evaluation.evidence.modelId !== plan.binding.modelId ||
        evaluation.evidence.requestedModel !== plan.binding.requestModel ||
        !acceptsReportedModel(
            plan.binding.responseModel,
            evaluation.evidence.reportedModel,
        ) ||
        evaluation.evidence.capabilityVersion !==
            plan.binding.capabilities.capabilityVersion
    ) {
        throw new Error("MECE evaluation is not bound to its planned request.");
    }
};

/** Each planned request has exactly its obligations' answers, all sharing one usage record. */
const assertRequestCompleteness = (
    plan: MecePlan,
    evaluations: readonly AuditEvaluation[],
) => {
    const evaluationsByRequest = Map.groupBy(
        evaluations,
        ({ requestId }) => requestId,
    );
    for (const plannedRequest of plan.requests) {
        const perRequest = evaluationsByRequest.get(plannedRequest.id) ?? [];
        exactSet(
            plannedRequest.obligationIds,
            perRequest.map(({ obligationId }) => obligationId),
            "request evaluation IDs",
        );
        const usageHashes = sortedUnique(
            perRequest.map(({ evidence }) => hashJson(evidence.usage)),
        );
        if (usageHashes.length !== 1) {
            throw new Error(
                "MECE request usage evidence is inconsistent across its evaluations.",
            );
        }
    }
};

/** Every obligation has one context plan and appears in at least one planned request. */
const assertObligationCoverage = (plan: MecePlan) => {
    const obligationIds = plan.obligations.map(({ id }) => id);
    exactSet(
        obligationIds,
        plan.contextPlans.map(({ obligationId }) => obligationId),
        "context-plan obligation IDs",
    );
    exactSet(
        obligationIds,
        sortedUnique(plan.requests.flatMap(({ obligationIds: ids }) => ids)),
        "planned request obligation IDs",
    );
};

const byObligationAndPartition = (plan: MecePlan) => {
    const partitionIndex = new Map(
        plan.partitionPlans.flatMap(({ partitions }) =>
            partitions.map(({ id, index }) => [id, index] as const),
        ),
    );
    return (left: AuditEvaluation, right: AuditEvaluation) =>
        compareStrings(left.obligationId, right.obligationId) ||
        (partitionIndex.get(left.partitionId) ?? 0) -
            (partitionIndex.get(right.partitionId) ?? 0);
};

/**
 * The one model name every answered evaluation reported. A binding may accept
 * several names (a moving alias), but one audit must not mix models.
 */
export const reportedModelOf = (evaluations: readonly AuditEvaluation[]) => {
    const models = sortedUnique(
        evaluations.flatMap((evaluation) =>
            evaluation.questionState === "answered"
                ? [evaluation.evidence.reportedModel]
                : [],
        ),
    );
    const [model] = models;
    if (models.length !== 1 || model === undefined)
        throw new Error("MECE evaluations must report exactly one model.");
    return model;
};

/**
 * Validates a complete evaluation set against its plan and returns it in
 * obligation/partition order. Each check is independent and fails closed:
 * the exact planned pairs, each answer's result and request binding, its usage
 * evidence, one reported model, each request's completeness, and obligation coverage.
 */
export const validateEvaluationSet = (
    plan: MecePlan,
    evaluations: readonly AuditEvaluation[],
) => {
    exactSet(
        plannedEvaluationKeys(plan),
        evaluations.map(({ obligationId, partitionId }) =>
            evaluationKey(obligationId, partitionId),
        ),
        "evaluation obligation-partition pairs",
    );
    const index = planIndex(plan);
    for (const evaluation of evaluations) {
        const answered = assertAnsweredResult(index, evaluation);
        assertRequestBinding(
            plan,
            answered,
            index.requestById.get(answered.requestId),
        );
        if (!isCompleteEvaluationUsage(answered.evidence.usage))
            throw new Error("MECE successful evaluation usage is incomplete.");
    }
    if (evaluations.length > 0) reportedModelOf(evaluations);
    assertRequestCompleteness(plan, evaluations);
    assertObligationCoverage(plan);
    return evaluations.toSorted(byObligationAndPartition(plan));
};
