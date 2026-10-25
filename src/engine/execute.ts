import {
    createFailedMeceEvaluations,
    createMeceEvaluation,
    evaluateProviderResult,
    meceEvaluationContext,
} from "@/src/audit/mece/evaluation.ts";
import type {
    AuditEvaluation,
    MeceFailureCode,
} from "@/src/audit/mece/evaluation-evidence.ts";
import type { MecePlan, MecePlannedRequest } from "@/src/audit/mece/plan.ts";
import { SystemOneProviderError } from "@/src/audit/system-one/errors.ts";
import type { SystemOneUsageAttempt } from "@/src/audit/system-one/model.ts";
import { MeceFinalizationError } from "@/src/engine/errors.ts";
import { completeAuditResult } from "@/src/engine/finalize.ts";
import type { ReviewRequestModifiers } from "@/src/engine/ports/review-request.ts";
import type { SystemOneProvider } from "@/src/engine/ports/system-one.ts";
import { settle } from "@/src/shared/async.ts";

type PlannedRequestOutcome =
    | {
          failed: false;
          usage: readonly SystemOneUsageAttempt[];
          evaluations: readonly AuditEvaluation[];
      }
    | {
          failed: true;
          usage: readonly SystemOneUsageAttempt[];
          error: unknown;
          /** Set when the failure stage is known explicitly rather than inferred. */
          code?: MeceFailureCode;
      };

/** What happened to one planned request, in plan order. */
type PlannedRequestDisposition =
    | { kind: "inadmissible"; planned: MecePlannedRequest }
    | { kind: "not-sent"; planned: MecePlannedRequest }
    | {
          kind: "evaluated";
          planned: MecePlannedRequest;
          outcome: PlannedRequestOutcome;
      };

const usageOfFailure = (
    error: unknown,
    fallback: readonly SystemOneUsageAttempt[],
) => (error instanceof SystemOneProviderError ? error.usage : fallback);

/** Sends one admitted request; any provider or answer failure is returned with its usage. */
const evaluatePlannedRequest = async (
    plan: MecePlan,
    planned: MecePlannedRequest,
    provider: Pick<SystemOneProvider, "evaluate">,
    validation: {
        previous: readonly PlannedRequestDisposition[];
        validateResult: ReviewRequestModifiers["validateResult"];
    },
): Promise<PlannedRequestOutcome> => {
    const sent = await settle(() =>
        provider.evaluate(
            structuredClone(planned.request),
            meceEvaluationContext(plan, planned),
            (result) => {
                const evaluations = createMeceEvaluation(plan, planned, result);
                validateCompletedResponse(plan, validation, {
                    evaluations,
                    attempts: result.usage,
                });
            },
        ),
    );
    if (!sent.ok)
        return {
            failed: true,
            usage: usageOfFailure(sent.error, []),
            error: sent.error,
        };
    try {
        const evaluated = evaluateProviderResult(plan, planned, sent.value);
        return evaluated.status === "answered"
            ? {
                  failed: false,
                  usage: sent.value.usage,
                  evaluations: evaluated.evaluations,
              }
            : {
                  failed: true,
                  usage: sent.value.usage,
                  error: evaluated.issue,
                  code: "answer-malformed",
              };
    } catch (error) {
        return {
            failed: true,
            usage: usageOfFailure(error, sent.value.usage),
            error,
        };
    }
};

/**
 * Sends admitted requests in plan order. An inadmissible request means no
 * request is sent; after the first failure, the remaining requests are not sent.
 */
const sendPlannedRequests = (
    plan: MecePlan,
    provider: Pick<SystemOneProvider, "evaluate">,
    modifiers: ReviewRequestModifiers | undefined,
) => {
    const blocked = plan.requests.some(({ admitted }) => !admitted);
    const halted = (dispositions: readonly PlannedRequestDisposition[]) =>
        blocked ||
        modifiers?.notSent === true ||
        dispositions.some(
            (disposition) =>
                disposition.kind === "evaluated" && disposition.outcome.failed,
        );
    return plan.requests.reduce<Promise<readonly PlannedRequestDisposition[]>>(
        async (previous, planned) => {
            const dispositions = await previous;
            if (!planned.admitted)
                return [...dispositions, { kind: "inadmissible", planned }];
            if (halted(dispositions))
                return [...dispositions, { kind: "not-sent", planned }];
            const outcome = await evaluatePlannedRequest(
                plan,
                planned,
                provider,
                {
                    previous: dispositions,
                    validateResult: modifiers?.validateResult,
                },
            );
            return [...dispositions, { kind: "evaluated", planned, outcome }];
        },
        Promise.resolve([]),
    );
};

/** The evaluation records for one disposition; unsent and failed requests become ERROR records. */
const evaluationsFor = (
    plan: MecePlan,
    disposition: PlannedRequestDisposition,
): readonly AuditEvaluation[] => {
    const { planned } = disposition;
    switch (disposition.kind) {
        case "inadmissible":
            return createFailedMeceEvaluations(plan, planned, {
                reason: planned.reasons.join(", "),
            });
        case "not-sent":
            return createFailedMeceEvaluations(plan, planned, {
                reason: "not sent",
                code: "request-not-sent",
            });
        case "evaluated":
            return disposition.outcome.failed
                ? createFailedMeceEvaluations(plan, planned, {
                      reason: disposition.outcome.error,
                      usage: disposition.outcome.usage,
                      ...(disposition.outcome.code === undefined
                          ? {}
                          : { code: disposition.outcome.code }),
                  })
                : disposition.outcome.evaluations;
    }
};

/**
 * Executes the plan, then records every planned request's evaluations. Every
 * attempt is kept, including when evaluation records cannot be built.
 */
export const executePlan = async (
    plan: MecePlan,
    provider: Pick<SystemOneProvider, "evaluate"> & Partial<SystemOneProvider>,
    modifiers?: ReviewRequestModifiers,
) => {
    const dispositions = await sendPlannedRequests(plan, provider, modifiers);
    const attempts = dispositions.flatMap((disposition) =>
        disposition.kind === "evaluated" ? disposition.outcome.usage : [],
    );
    try {
        return {
            evaluations: dispositions.flatMap((disposition) =>
                evaluationsFor(plan, disposition),
            ),
            attempts,
        };
    } catch {
        throw new MeceFinalizationError(attempts);
    }
};

/** Detail checks need the completed response, assembled from the accepted prefix and this attempt. */
const validateCompletedResponse = (
    plan: MecePlan,
    validation: {
        previous: readonly PlannedRequestDisposition[];
        validateResult: ReviewRequestModifiers["validateResult"];
    },
    current: {
        evaluations: readonly AuditEvaluation[];
        attempts: readonly SystemOneUsageAttempt[];
    },
) => {
    if (validation.validateResult === undefined) return;
    const prefix = validation.previous.flatMap((disposition) =>
        disposition.kind === "evaluated" && !disposition.outcome.failed
            ? [disposition.outcome]
            : [],
    );
    if (prefix.length + 1 !== plan.requests.length) return;
    validation.validateResult(
        completeAuditResult(plan, {
            evaluations: [
                ...prefix.flatMap(({ evaluations }) => evaluations),
                ...current.evaluations,
            ],
            attempts: [
                ...prefix.flatMap(({ usage }) => usage),
                ...current.attempts,
            ],
        }),
    );
};
