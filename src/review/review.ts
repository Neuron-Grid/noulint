import { runReviewRequest } from "@/src/review/request.ts";
import { validateDetailLimit } from "@/src/review/details.ts";
import type { ReviewOutcome } from "@/src/type/review/outcome.ts";
import { collectReviewInput } from "@/src/review/source.ts";
import type { ReviewInput, ReviewOptions } from "@/src/type/review.ts";

export type { ReviewOutcome } from "@/src/type/review/outcome.ts";
export type { ReviewSourceName } from "@/src/type/review/source.ts";
export {
    collectGitDiffReviewInput,
    collectProjectReviewInput,
    resolveGitRoot,
} from "@/src/review/source.ts";
export type { ReviewOptions } from "@/src/type/review.ts";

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
    apiKeyEnvironmentVariable,
    apiUrl,
    source,
    details,
}: ReviewOptions): Promise<ReviewOutcome> => {
    if (details !== undefined) {
        try {
            validateDetailLimit(details);
        } catch (error) {
            return reviewError(errorMessage(error));
        }
    }

    let input: ReviewInput;
    const detailsEnabled = details !== undefined && details !== 0;

    try {
        input = detailsEnabled
            ? collectReviewInput(cwd, source, { details })
            : collectReviewInput(cwd, source);
    } catch (error) {
        return reviewError(
            `Unable to collect review input: ${errorMessage(error)}`,
        );
    }

    for (const path of input.skippedSensitive) {
        console.warn(`SKIP source context for sensitive path: ${path}`);
    }

    for (const path of input.skippedGenerated) {
        console.warn(
            `SKIP source context for generated/binary/dependency metadata: ${path}`,
        );
    }

    for (const file of input.skippedUnsupported) {
        const detail = file.reason === "read-error" ? `: ${file.message}` : "";
        console.warn(
            `SKIP unsupported source path (${file.reason}): ${file.path}${detail}`,
        );
    }

    if (input.changedPaths.length === 0) {
        console.log(input.labels.noChanges);
        return { status: "PASS", exitCode: 0 };
    }

    if (input.source === "project") {
        if (input.reviewablePaths.length === 0) {
            console.log(input.labels.noReviewableChanges);
            return { status: "PASS", exitCode: 0 };
        }
    } else if (input.diff.length === 0) {
        console.log(input.labels.noDiff);
        return { status: "PASS", exitCode: 0 };
    }

    const resolvedApiKey = apiKey?.trim();

    if (!resolvedApiKey) {
        const keyEnvironmentVariable =
            apiKeyEnvironmentVariable ??
            (apiUrl === undefined ? "TYPESAFE_API_KEY" : "NOULINT_API_KEY");
        return reviewError(
            `Missing ${keyEnvironmentVariable}. Set it in the environment before a review is required.`,
        );
    }

    const requestOptions = {
        input,
        apiKey: resolvedApiKey,
        ...(apiUrl === undefined ? {} : { apiUrl }),
    };

    return detailsEnabled
        ? runReviewRequest({ ...requestOptions, details })
        : runReviewRequest(requestOptions);
};
