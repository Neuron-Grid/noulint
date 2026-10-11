import { classify } from "@/src/review/analysis.ts";
import { compareStrings, hash, hashJson } from "@/src/review/audit/value.ts";
import type { hashSystemOneRequest } from "@/src/review/providers/system-one/foundation.ts";
import type { ReviewStatus } from "@/src/type/review/outcome.ts";
import type {
    SystemOneResult,
    SystemOneUsageAttempt,
    SystemOneUsageUnit,
} from "@/src/type/review/system-one.ts";
import { exactSet, sortedUnique } from "./identifiers.ts";
import { assignedPartitionIds } from "./partition-plan.ts";
import type { MecePlan } from "./plan.ts";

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

export const sanitizeUsage = (attempts: readonly SystemOneUsageAttempt[]) => {
    const seenAttempts = new Set<string>();
    return attempts.map((attempt) => {
        const validUsage =
            "input" in attempt.usage
                ? typeof attempt.usage.unit === "string" &&
                  attempt.usage.unit.length > 0 &&
                  Number.isSafeInteger(attempt.usage.input) &&
                  attempt.usage.input >= 0 &&
                  Number.isSafeInteger(attempt.usage.output) &&
                  attempt.usage.output >= 0
                : attempt.usage.unit === "unknown";
        if (
            (attempt.phase !== "evaluation" &&
                attempt.phase !== "conformance") ||
            !Number.isSafeInteger(attempt.attempt) ||
            attempt.attempt < 1 ||
            typeof attempt.retry !== "boolean" ||
            (attempt.outcome !== "succeeded" &&
                attempt.outcome !== "failed" &&
                attempt.outcome !== "unknown") ||
            !Number.isSafeInteger(attempt.httpStatus) ||
            (attempt.httpStatus !== 0 &&
                (attempt.httpStatus < 100 || attempt.httpStatus > 599)) ||
            !validUsage ||
            seenAttempts.has(`${attempt.phase}:${attempt.attempt}`)
        ) {
            throw new Error("MECE usage evidence is invalid.");
        }
        seenAttempts.add(`${attempt.phase}:${attempt.attempt}`);
        return {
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
        };
    });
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

export const validateEvaluationSet = (
    plan: MecePlan,
    evaluations: readonly AuditEvaluation[],
) => {
    const obligationIds = plan.obligations.map(({ id }) => id);
    exactSet(
        plannedEvaluationKeys(plan),
        evaluations.map(({ obligationId, partitionId }) =>
            evaluationKey(obligationId, partitionId),
        ),
        "evaluation obligation-partition pairs",
    );
    const requestById = new Map(
        plan.requests.map((request) => [request.id, request]),
    );
    const contextByObligation = new Map(
        plan.contextPlans.map((contextPlan) => [
            contextPlan.obligationId,
            contextPlan,
        ]),
    );
    const obligationById = new Map(
        plan.obligations.map((obligation) => [obligation.id, obligation]),
    );
    const questionHashById = new Map(
        plan.questionDefinitions.map(({ id, hash }) => [id, hash]),
    );
    const partitionIndex = new Map(
        plan.partitionPlans.flatMap(({ partitions }) =>
            partitions.map(({ id, index }) => [id, index] as const),
        ),
    );
    for (const evaluation of evaluations) {
        const contextPlan = contextByObligation.get(evaluation.obligationId);
        const obligation = obligationById.get(evaluation.obligationId);
        if (
            contextPlan === undefined ||
            obligation === undefined ||
            !requestById.has(evaluation.requestId) ||
            evaluation.contextPlanId !== contextPlan.id ||
            evaluation.questionId !== obligation.questionId ||
            evaluation.status === "ERROR" ||
            evaluation.questionState !== "answered" ||
            evaluation.probability === undefined ||
            !Number.isFinite(evaluation.probability) ||
            evaluation.probability < 0 ||
            evaluation.probability > 1 ||
            evaluation.status !== classify(evaluation.probability) ||
            evaluation.evidence.questionHash !==
                questionHashById.get(evaluation.questionId)
        ) {
            throw new Error(
                "MECE evaluation lifecycle or result evidence is incomplete.",
            );
        }
        const plannedRequest = requestById.get(evaluation.requestId);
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
            evaluation.evidence.reportedModel !== plan.binding.responseModel ||
            evaluation.evidence.capabilityVersion !==
                plan.binding.capabilities.capabilityVersion
        ) {
            throw new Error(
                "MECE evaluation is not bound to its planned request.",
            );
        }
        sanitizeUsage(evaluation.evidence.usage);
    }
    const evaluationsByRequest = new Map<string, AuditEvaluation[]>();
    for (const evaluation of evaluations) {
        evaluationsByRequest.set(evaluation.requestId, [
            ...(evaluationsByRequest.get(evaluation.requestId) ?? []),
            evaluation,
        ]);
    }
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
    return evaluations.toSorted(
        (left, right) =>
            compareStrings(left.obligationId, right.obligationId) ||
            (partitionIndex.get(left.partitionId) ?? 0) -
                (partitionIndex.get(right.partitionId) ?? 0),
    );
};
