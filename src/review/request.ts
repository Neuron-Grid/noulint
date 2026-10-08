import { createReviewRequest } from "@/src/review/client.ts";
import { InputLimitError, RequestBodyLimitError } from "@/src/review/decision.ts";
import { CLEF_COMPLETENESS_WARNING } from "@/src/review/providers/cloudflare-clef.ts";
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
}: ReviewRequestOptions) => {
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
        if (selected?.name === "cloudflare") {
            console.warn(CLEF_COMPLETENESS_WARNING);
        }
        const pending = [input];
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
                printPartitionScope(paths);
            }

            try {
                const result = await request(current, { partitioned });
                const outcome = printReviewResult(result);
                if (!partitioned) {
                    if (!detailsEnabled) {
                        return outcome;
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
                console.log(`Partition result: ${outcome.status}`);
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
            return printPartitionSummary({ completed, incomplete, blocked });
        }

        const baselineOutcome = partitioned
            ? printPartitionSummary({ completed, incomplete, blocked })
            : unpartitionedOutcome;
        if (!baselineOutcome) {
            return requestError(
                new Error("Review request produced no result."),
                resolvedApiKey,
            );
        }

        const selection = selectDetailTargets(detailScopes, details);
        const detailResults = await evaluateReviewDetails(selection.targets, request);
        printReviewDetails(detailResults, selection);

        return detailResults.some((result) => result.status === "error")
            ? baselineOutcome.status === "ERROR"
                ? baselineOutcome
                : requestError(
                      new Error("Detail review request failed."),
                      resolvedApiKey,
                  )
            : baselineOutcome;
    } catch (error) {
        return requestError(error, resolvedApiKey);
    }
};
