import {
    createReviewRequest,
    isTokenLimitError,
    type ReviewClientOptions,
} from "@/src/review/review-client.ts";
import { splitProjectInput } from "@/src/review/review-partition.ts";
import {
    printPartitionScope,
    printPartitionSummary,
    printReviewResult,
} from "@/src/review/review-result.ts";
import type { ReviewInput, ReviewOutcome } from "@/src/type/review.ts";

type ReviewRequestOptions = ReviewClientOptions & { input: ReviewInput };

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
 * API rejects them with max_tokens_exceeded; each leaf keeps its own report.
 * Any incomplete partition yields ERROR, even when another partition blocks.
 */
export const runReviewRequest = async ({
    input,
    apiKey,
    apiUrl,
    fetch,
}: ReviewRequestOptions) => {
    const resolvedApiKey = apiKey.trim();

    try {
        const request = createReviewRequest({
            apiKey: resolvedApiKey,
            apiUrl,
            fetch,
        });
        const pending = [input];
        let partitioned = false;
        let completed = 0;
        let incomplete = 0;
        let blocked = 0;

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
                    return outcome;
                }
                completed += 1;
                if (outcome.status === "BLOCK") {
                    blocked += 1;
                }
                console.log(`Partition result: ${outcome.status}`);
            } catch (error) {
                const limitExceeded =
                    current.source === "project" && isTokenLimitError(error);
                const partitions = limitExceeded ? splitProjectInput(current) : [];
                if (partitions.length > 0) {
                    console.warn(
                        partitioned
                            ? "Partition exceeded the token limit; splitting it further."
                            : "Project token limit exceeded; switching to partitioned review. This is not equivalent to a whole-project review: cross-partition relationships are not evaluated together.",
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
                incomplete += 1;
                console.error(`Partition result: ERROR. ${outcome.message}`);
            }
        }

        return printPartitionSummary({ completed, incomplete, blocked });
    } catch (error) {
        return requestError(error, resolvedApiKey);
    }
};
