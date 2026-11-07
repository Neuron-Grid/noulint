import type { ReviewResult } from "@/src/audit/evaluation-result.ts";
import {
    createMeceCertificate,
    type MeceCertificate,
} from "@/src/audit/mece/certificate.ts";
import type { AuditEvaluation } from "@/src/audit/mece/evaluation-evidence.ts";
import { reportedModelOf } from "@/src/audit/mece/evaluation-evidence.ts";
import { createMeceFailureReport } from "@/src/audit/mece/failure-report.ts";
import type { MecePlan } from "@/src/audit/mece/plan.ts";
import type { SystemOneUsageAttempt } from "@/src/audit/system-one/model.ts";
import { reviewUsageForObservations } from "@/src/audit/usage.ts";
import { reportUsage } from "@/src/audit/usage-observations.ts";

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
export const certifyAuditResult = (
    plan: MecePlan,
    {
        evaluations,
        attempts,
    }: {
        evaluations: readonly AuditEvaluation[];
        attempts: readonly SystemOneUsageAttempt[];
    },
) => {
    if (evaluations.some((evaluation) => evaluation.status === "ERROR")) {
        return {
            status: "incomplete" as const,
            report: createMeceFailureReport(plan, evaluations),
            reasons: evaluations.flatMap((evaluation) =>
                evaluation.status === "ERROR" ? [evaluation.error.reason] : [],
            ),
        };
    }
    const certificate = createMeceCertificate(plan, evaluations);
    const usageBreakdown = reviewUsageForObservations(reportUsage(attempts));
    const result: ReviewResult = {
        answers: answersFor(plan, certificate),
        model: reportedModelOf(certificate.evaluations),
        usage: {
            input_tokens: usageBreakdown.evaluation.input_tokens,
            output_tokens: usageBreakdown.evaluation.output_tokens,
        },
        usageBreakdown,
        certificate,
    };
    return { status: "complete" as const, result };
};
