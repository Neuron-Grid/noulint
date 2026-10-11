import { ProviderUsageError } from "@/src/review/decision.ts";
import {
    type AuditEvaluation,
    createFailedMeceEvaluations,
    createMeceCertificate,
    createMeceEvaluation,
    createMeceFailureReport,
    createMecePlan,
    meceEvaluationContext,
} from "@/src/review/mece.ts";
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
import type { SystemOneUsageAttempt } from "@/src/type/review/system-one.ts";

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
    }
}

/**
 * Executes a fixed MECE plan through the canonical provider contract.
 * Every request, including each planned context partition, is built from the
 * immutable snapshot before HTTP. Contexts that cannot be planned within budget
 * become ERROR; provider errors never trigger re-partitioning or retries here.
 */
export const createReviewRequest = (options: ReviewClientOptions) => {
    const selection = resolveSystemOneSelection(options);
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
        const plan = createMecePlan(input, selection.binding, {
            ...(modifiers?.questionOverride === undefined
                ? {}
                : { questions: modifiers.questionOverride }),
            ...(modifiers?.questionAnchors === undefined
                ? {}
                : { questionAnchors: modifiers.questionAnchors }),
            ...(modifiers?.detailFocusPolicy === undefined
                ? {}
                : { detailFocusPolicy: modifiers.detailFocusPolicy }),
            ...(options.experimentalOptIn === undefined
                ? {}
                : { experimentalOptIn: options.experimentalOptIn }),
        });
        const evaluations: AuditEvaluation[] = [];
        const attempts: SystemOneUsageAttempt[] = [];
        // Once any request is inadmissible or fails, no certificate can be issued;
        // later admitted requests are recorded as generated-not-sent, not sent.
        let auditCannotComplete = plan.requests.some(
            ({ admitted }) => !admitted,
        );
        try {
            for (const planned of plan.requests) {
                if (!planned.admitted) {
                    evaluations.push(
                        ...createFailedMeceEvaluations(
                            plan,
                            planned,
                            planned.reasons.join(", "),
                        ),
                    );
                    continue;
                }
                if (auditCannotComplete) {
                    evaluations.push(
                        ...createFailedMeceEvaluations(
                            plan,
                            planned,
                            "not sent",
                            [],
                            { code: "request-not-sent" },
                        ),
                    );
                    continue;
                }
                let observedUsage: readonly SystemOneUsageAttempt[] = [];
                try {
                    const result = await selection.provider.evaluate(
                        structuredClone(planned.request),
                        meceEvaluationContext(plan, planned),
                    );
                    observedUsage = result.usage;
                    evaluations.push(
                        ...createMeceEvaluation(plan, planned, result),
                    );
                    attempts.push(...result.usage);
                } catch (error) {
                    auditCannotComplete = true;
                    const usage =
                        error instanceof SystemOneProviderError
                            ? error.usage
                            : observedUsage;
                    attempts.push(...usage);
                    evaluations.push(
                        ...createFailedMeceEvaluations(
                            plan,
                            planned,
                            error,
                            usage,
                        ),
                    );
                }
            }
            if (
                evaluations.some((evaluation) => evaluation.status === "ERROR")
            ) {
                throw new MeceExecutionError(
                    createMeceFailureReport(plan, evaluations),
                    attempts,
                    evaluations.flatMap((evaluation) =>
                        evaluation.status === "ERROR"
                            ? [evaluation.error.reason]
                            : [],
                    ),
                );
            }
            const certificate = createMeceCertificate(plan, evaluations);
            const questionIdByObligation = new Map(
                plan.obligations.map(({ id, questionId }) => [id, questionId]),
            );
            const answers = Object.fromEntries(
                certificate.aggregation.results.map((result) => {
                    const questionId = questionIdByObligation.get(
                        result.obligationId,
                    );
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
            const usageBreakdown = reviewUsageForObservations(
                reportUsage(attempts),
            );
            return {
                answers,
                model: selection.binding.responseModel,
                usage: {
                    input_tokens: usageBreakdown.evaluation.input_tokens,
                    output_tokens: usageBreakdown.evaluation.output_tokens,
                },
                usageBreakdown,
                certificate,
            } satisfies ReviewResult;
        } catch (error) {
            if (error instanceof MeceExecutionError) throw error;
            throw new MeceFinalizationError(attempts);
        }
    };
    return request;
};
