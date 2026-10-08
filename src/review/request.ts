import { createReviewRequest } from "@/src/review/client.ts";
import { InputLimitError, RequestBodyLimitError } from "@/src/review/decision.ts";
import {
    createAuditPlan,
    createAuditCertificate,
    obligationsForInput,
    type AuditRequestEvidence,
    type AuditAggregatedResult,
} from "@/src/review/audit.ts";
import { questionsForSource } from "@/src/review/rules.ts";
import { classify } from "@/src/review/analysis.ts";
import type { ReviewReportLine } from "@/src/type/review/report.ts";
import { splitProjectInput } from "@/src/review/partition.ts";
import {
    evaluateReviewDetails,
    selectDetailTargets,
    validateDetailLimit,
} from "@/src/review/details.ts";
import {
    printPartitionScope,
    printPartitionSummary,
    printReviewDetails,
    printReviewResult,
} from "@/src/review/result.ts";
import type { ReviewDetailScope } from "@/src/type/review/details.ts";
import type { ReviewOutcome } from "@/src/type/review/outcome.ts";
import type { ReviewRequestOptions } from "@/src/type/review/request.ts";

const errorMessage = (error: unknown) =>
    error instanceof Error ? error.message : String(error);

const redactSecret = (message: string, secret: string) =>
    secret.length > 0 ? message.replaceAll(secret, "[REDACTED]") : message;

const requestError = (error: unknown, apiKey: string, context = "") =>
    ({
        status: "ERROR",
        exitCode: 2,
        message: redactSecret(
            `Review request failed: ${errorMessage(error)}${context}`,
            apiKey,
        ),
    }) satisfies ReviewOutcome;


/**
 * Sends the whole review first. Project inputs are partitioned only after the
 * provider rejects their token count or request body size; each leaf keeps its own report.
 * Any incomplete partition yields ERROR, even when another partition blocks.
 */
export const runReviewRequest = async ({
    input,
    details,
    ...clientOptions
}: ReviewRequestOptions, onCertificate?: (certificate: ReturnType<typeof createAuditCertificate>) => void) => {
    const selected = clientOptions.provider;
    const secret = selected?.name === "cloudflare"
        ? selected.apiToken
        : selected?.apiKey ?? clientOptions.apiKey;
    const resolvedApiKey = secret?.trim() ?? "";
    const detailsEnabled = details !== undefined && details !== 0;

    if (details !== undefined) {
        try {
            validateDetailLimit(details);
        } catch (error) {
            return requestError(error, resolvedApiKey);
        }
    }

    try {
        const request = createReviewRequest(clientOptions);
        const questions = questionsForSource(input.source);
        const plan = selected?.name === "cloudflare"
            ? createAuditPlan(input, questions)
            : undefined;
        const evaluated: string[] = [];
        const aggregated: string[] = [];
        const evidence: AuditRequestEvidence[] = [];
        const aggregatedResults: AuditAggregatedResult[] = [];
        const detailCertificates: ReturnType<typeof createAuditCertificate>[] = [];
        const buffered: ReviewReportLine[] = [];
        const write = (line: ReviewReportLine) => {
            if (plan) buffered.push(line);
            else console[line.channel](line.message);
        };
        const complete = (outcome: ReviewOutcome) => {
            if (plan) {
                const certificate = createAuditCertificate(plan, evaluated, aggregated, evidence, aggregatedResults);
                // Internal consumers may retain hash/usage evidence without source
                // bodies. No certificate or normal verdict is emitted on failure.
                const certificates = [certificate, ...detailCertificates];
                for (const item of certificates) {
                    onCertificate?.(item);
                    console.log(`Audit integrity: verified; plan=${item.auditPlanHash}; aggregation=${item.aggregationHash}; obligations=${item.obligations.length}`);
                }
                for (const line of buffered) console[line.channel](line.message);
            }
            return outcome;
        };
        const pending = [plan?.input ?? input];
        let partitioned = false;
        let completed = 0;
        let incomplete = 0;
        let blocked = 0;
        let scopeIndex = 0;
        let unpartitionedOutcome: ReviewOutcome | undefined;
        const detailScopes: ReviewDetailScope[] = [];

        while (pending.length > 0) {
            const current = pending.pop();
            if (!current) {
                break;
            }
            if (partitioned) {
                const paths = current.sourceContext.map((file) => file.path);
                printPartitionScope(paths, write);
            }

            try {
                const obligationIds = plan ? obligationsForInput(plan, current, questions) : [];
                const result = await request(current, { partitioned });
                if (plan) {
                    if (!result.requestEvidence?.length) {
                        throw new Error("Audit evaluation has no verified request evidence.");
                    }
                    const ids = new Set(obligationIds);
                    for (const entry of result.requestEvidence) {
                        const questionIds = new Set(entry.questionIds);
                        evidence.push({
                            ...entry.evidence,
                            obligationIds: plan.obligations.filter((obligation) =>
                                ids.has(obligation.id) && questionIds.has(obligation.ruleId),
                            ).map(({ id }) => id),
                        });
                    }
                    evaluated.push(...obligationIds);
                }
                const outcome = printReviewResult(result, write);
                if (plan) {
                    const currentIds = new Set(obligationIds);
                    for (const obligation of plan.obligations) {
                        if (!currentIds.has(obligation.id)) continue;
                        const answer = result.answers[obligation.ruleId];
                        if (!answer) throw new Error("Audit aggregation has a missing rule result.");
                        aggregatedResults.push({
                            obligationId: obligation.id,
                            probability: answer.noul,
                            status: classify(answer.noul),
                        });
                        aggregated.push(obligation.id);
                    }
                }
                if (!partitioned) {
                    if (!detailsEnabled) {
                        return complete(outcome);
                    }
                    unpartitionedOutcome = outcome;
                }
                if (detailsEnabled) {
                    scopeIndex += 1;
                    detailScopes.push({
                        index: scopeIndex,
                        input: current,
                        result,
                        partitioned,
                    });
                }
                if (!partitioned) {
                    continue;
                }
                completed += 1;
                if (outcome.status === "BLOCK") {
                    blocked += 1;
                }
                write({ channel: "log", message: `Partition result: ${outcome.status}` });
            } catch (error) {
                const bodyLimitExceeded = error instanceof RequestBodyLimitError;
                const limitExceeded = current.source === "project" &&
                    (error instanceof InputLimitError || bodyLimitExceeded);
                const limit = bodyLimitExceeded ? "request body size" : "token";
                const partitions = limitExceeded ? splitProjectInput(current) : [];
                if (partitions.length > 0) {
                    console.warn(
                        partitioned
                            ? `Partition exceeded the ${limit} limit; splitting it further.`
                            : `Project ${limit} limit exceeded; switching to partitioned review. This is not equivalent to a whole-project review: cross-partition relationships are not evaluated together.`,
                    );
                    partitioned = true;
                    pending.push(...partitions.toReversed());
                    continue;
                }

                const context = limitExceeded
                    ? ` Project review incomplete: ${JSON.stringify(current.reviewablePaths)} cannot be split further without truncating a file.`
                    : "";
                const outcome = requestError(error, resolvedApiKey, context);
                if (!partitioned) {
                    return outcome;
                }
                if (detailsEnabled) {
                    scopeIndex += 1;
                }
                incomplete += 1;
                console.error(`Partition result: ERROR. ${outcome.message}`);
            }
        }

        if (!detailsEnabled) {
            if (incomplete > 0 && plan) {
                return requestError(new Error(`Audit evaluation incomplete: ${incomplete} partition(s) failed.`), resolvedApiKey);
            }
            return complete(printPartitionSummary({ completed, incomplete, blocked }, write));
        }

        const baselineOutcome = partitioned
            ? printPartitionSummary({ completed, incomplete, blocked }, write)
            : unpartitionedOutcome;
        if (!baselineOutcome) {
            return requestError(
                new Error("Review request produced no result."),
                resolvedApiKey,
            );
        }

        if (incomplete > 0 && plan) {
            return requestError(new Error(`Audit evaluation incomplete: ${incomplete} partition(s) failed.`), resolvedApiKey);
        }
        const selection = selectDetailTargets(detailScopes, details);
        const detailResults = await evaluateReviewDetails(
            selection.targets,
            request,
            plan ? (certificate) => { detailCertificates.push(certificate); } : undefined,
        );
        printReviewDetails(detailResults, selection, write);

        return detailResults.some((result) => result.status === "error")
            ? baselineOutcome.status === "ERROR"
                ? baselineOutcome
                : requestError(
                      new Error("Detail review request failed."),
                      resolvedApiKey,
                  )
            : complete(baselineOutcome);
    } catch (error) {
        return requestError(error, resolvedApiKey);
    }
};
