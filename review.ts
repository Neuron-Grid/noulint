import {
    collectReviewInput,
    resolveGitRoot,
    type ReviewSourceName,
} from "./review-source.ts";
import { runReviewRequest } from "./review-request.ts";
import type { ReviewOutcome } from "./review-result.ts";

export { resolveGitRoot } from "./review-source.ts";
export type { ReviewSourceName } from "./review-source.ts";
export type { ReviewOutcome } from "./review-result.ts";

export type ReviewOptions = {
    cwd: string;
    apiKey?: string;
    source: ReviewSourceName;
};

const errorMessage = (error: unknown): string =>
    error instanceof Error ? error.message : String(error);

const reviewError = (message: string): ReviewOutcome => ({
    status: "ERROR",
    exitCode: 2,
    message,
});

export const runReview = async ({
    cwd,
    apiKey,
    source,
}: ReviewOptions): Promise<ReviewOutcome> => {
    let input;

    try {
        input = collectReviewInput(cwd, source);
    } catch (error) {
        return reviewError(`Unable to collect review input: ${errorMessage(error)}`);
    }

    for (const path of input.skippedSensitive) {
        console.warn(`SKIP sensitive path: ${path}`);
    }

    for (const path of input.skippedGenerated) {
        console.warn(`SKIP generated/binary/dependency metadata: ${path}`);
    }

    if (input.changedPaths.length === 0) {
        console.log(input.labels.noChanges);
        return { status: "PASS", exitCode: 0 };
    }

    if (input.reviewablePaths.length === 0) {
        console.log(input.labels.noReviewableChanges);
        return { status: "PASS", exitCode: 0 };
    }

    if (input.diff.trim().length === 0) {
        console.log(input.labels.noDiff);
        return { status: "PASS", exitCode: 0 };
    }

    const resolvedApiKey = apiKey?.trim();

    if (!resolvedApiKey) {
        return reviewError(
            "Missing TYPESAFE_API_KEY. Put it in Plumbline's .env file or set it in the environment.",
        );
    }

    return runReviewRequest({
        input,
        apiKey: resolvedApiKey,
    });
};
