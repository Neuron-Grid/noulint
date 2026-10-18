import { settle } from "@/src/review/async.ts";
import {
    type AuditEvaluation,
    createFailedMeceEvaluations,
    createMeceCertificate,
    createMeceEvaluation,
    createMeceFailureReport,
    createMecePlan,
    evaluateProviderResult,
    type MeceCertificate,
    type MeceFailureCode,
    type MecePlan,
    type MecePlannedRequest,
    meceEvaluationContext,
    reportedModelOf,
} from "@/src/review/mece.ts";
import { ProviderUsageError } from "@/src/review/provider-errors.ts";
import { resolveSystemOneSelection } from "@/src/review/provider-registry.ts";
import {
    cloneAndFreezeSystemOneValue,
    SystemOneProviderError,
} from "@/src/review/providers/system-one/core.ts";
import { reviewUsageForObservations } from "@/src/review/usage.ts";
import type {
    ReviewClientOptions,
    ReviewRequestModifiers,
    ReviewRequestScope,
} from "@/src/type/review/request.ts";
import type {
    ReviewResult,
    ReviewUsageObservation,
} from "@/src/type/review/response.ts";
import type { ReviewInput } from "@/src/type/review/source.ts";
import type {
    SystemOneProvider,
    SystemOneUsageAttempt,
} from "@/src/type/review/system-one.ts";

export type { ReviewClientOptions } from "@/src/type/review/request.ts";

// The old text report retains adopted token totals. The certificate ledger is
// authoritative for phase/unit/retry/failure accounting, including unknown usage.
const reportUsage = (attempts: readonly SystemOneUsageAttempt[]) =>
    attempts.map((attempt, index) => {
        const base = {
            stage: `attempt-${index + 1}`,
            kind:
                attempt.phase === "evaluation" &&
                attempt.outcome === "succeeded"
                    ? ("evaluation" as const)
                    : ("integrity" as const),
        };
        return "input" in attempt.usage && attempt.usage.unit === "tokens"
            ? {
                  ...base,
                  inputTokens: attempt.usage.input,
                  outputTokens: attempt.usage.output,
              }
            : { ...base, status: attempt.httpStatus };
    }) satisfies ReviewUsageObservation[];

/** A post-provider failure retains the attempt ledger even when totals cannot be represented. */
export class MeceFinalizationError extends ProviderUsageError {
    readonly attempts: readonly SystemOneUsageAttempt[];

    constructor(attempts: readonly SystemOneUsageAttempt[]) {
        super(
            "Audit finalization failed; no complete certificate was produced.",
            reportUsage(attempts),
        );
        this.name = "MeceFinalizationError";
        this.attempts = cloneAndFreezeSystemOneValue([...attempts]);
        Object.defineProperty(this, "attempts", {
            writable: false,
            configurable: false,
        });
    }
}

/** A failed audit carries terminal obligation states, never a successful certificate. */
export class MeceExecutionError extends ProviderUsageError {
    readonly report: ReturnType<typeof createMeceFailureReport>;
    readonly attempts: readonly SystemOneUsageAttempt[];

    constructor(
        report: ReturnType<typeof createMeceFailureReport>,
        usage: readonly SystemOneUsageAttempt[],
        reasons: readonly string[],
    ) {
        super(
            `Audit incomplete: ${report.failureCount} obligation(s) in ERROR. ${[...new Set(reasons)].join("; ")}`,
            reportUsage(usage),
        );
        this.name = "MeceExecutionError";
        this.report = report;
        this.attempts = cloneAndFreezeSystemOneValue([...usage]);
        Object.defineProperties(this, {
            report: { writable: false, configurable: false },
            attempts: { writable: false, configurable: false },
        });
    }
}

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
    provider: SystemOneProvider,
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
    provider: SystemOneProvider,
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
const executePlan = async (
    plan: MecePlan,
    provider: SystemOneProvider,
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
        certifiedResult(plan, {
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

/** Collapses aggregated obligation results to the review API's per-question answers. */
const answersFor = (plan: MecePlan, certificate: MeceCertificate) => {
    const questionIdByObligation = new Map(
        plan.obligations.map(({ id, questionId }) => [id, questionId]),
    );
    const answers = Object.fromEntries(
        certificate.aggregation.results.map((result) => {
            const questionId = questionIdByObligation.get(result.obligationId);
            if (questionId === undefined)
                throw new Error("Audit has an unresolved obligation.");
            return [questionId, { noul: result.probability }];
        }),
    );
    // The review API currently exposes global/derived questions; multi-scope
    // extension users consume the obligation records, not a lossy ID map.
    if (Object.keys(answers).length !== plan.obligations.length) {
        throw new Error(
            "Review summary cannot collapse multiple scoped answers to one question.",
        );
    }
    return answers;
};

/** Certifies a fully answered execution; any ERROR evaluation fails the audit instead. */
const certifiedResult = (
    plan: MecePlan,
    { evaluations, attempts }: Awaited<ReturnType<typeof executePlan>>,
): ReviewResult => {
    if (evaluations.some((evaluation) => evaluation.status === "ERROR")) {
        throw new MeceExecutionError(
            createMeceFailureReport(plan, evaluations),
            attempts,
            evaluations.flatMap((evaluation) =>
                evaluation.status === "ERROR" ? [evaluation.error.reason] : [],
            ),
        );
    }
    const certificate = createMeceCertificate(plan, evaluations);
    const usageBreakdown = reviewUsageForObservations(reportUsage(attempts));
    return {
        answers: answersFor(plan, certificate),
        model: reportedModelOf(certificate.evaluations),
        usage: {
            input_tokens: usageBreakdown.evaluation.input_tokens,
            output_tokens: usageBreakdown.evaluation.output_tokens,
        },
        usageBreakdown,
        certificate,
    };
};

const planOptionsFor = (
    experimentalOptIn: ReviewClientOptions["experimentalOptIn"],
    modifiers: ReviewRequestModifiers | undefined,
) => ({
    ...(modifiers?.questionOverride === undefined
        ? {}
        : { questions: modifiers.questionOverride }),
    ...(modifiers?.questionAnchors === undefined
        ? {}
        : { questionAnchors: modifiers.questionAnchors }),
    ...(modifiers?.detailFocusPolicy === undefined
        ? {}
        : { detailFocusPolicy: modifiers.detailFocusPolicy }),
    ...(experimentalOptIn === undefined ? {} : { experimentalOptIn }),
});

/**
 * Executes a fixed MECE plan through the canonical provider contract.
 * Every request, including each planned context partition, is built from the
 * immutable snapshot before HTTP. Contexts that cannot be planned within budget
 * become ERROR; provider errors never trigger re-partitioning or retries here.
 * Provider selection and experimental opt-in are fixed when this request is created.
 */
export const createReviewRequest = (options: ReviewClientOptions) => {
    const selection = resolveSystemOneSelection(options);
    const { experimentalOptIn } = options;
    const request: (
        input: ReviewInput,
        scope: ReviewRequestScope,
        modifiers?: ReviewRequestModifiers,
    ) => Promise<ReviewResult> = async (input, scope, modifiers) => {
        if (scope.partitioned) {
            throw new Error(
                "Audit scope cannot be narrowed by implicit project partitioning.",
            );
        }
        const plan = createMecePlan(
            input,
            selection.binding,
            planOptionsFor(experimentalOptIn, modifiers),
        );
        const execution = await executePlan(
            plan,
            selection.provider,
            modifiers,
        );
        try {
            return certifiedResult(plan, execution);
        } catch (error) {
            if (error instanceof MeceExecutionError) throw error;
            throw new MeceFinalizationError(execution.attempts);
        }
    };
    return request;
};
