import { runReviewRequest } from "@/src/review/request.ts";
import { requireProviderCredentials, resolveReviewProvider } from "@/src/config/api-config.ts";
import type { ResolvedReviewProvider } from "@/src/type/api/config.ts";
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

/**
 * Reviews a Git source snapshot using explicit connection options.
 * Legacy apiKey/apiUrl select TypeSafe; provider selects an explicit service.
 * Empty targets do not require credentials or HTTP. Operational failures return ERROR.
 * @param options Repository, source, optional details and one connection configuration.
 */
export const runReview = async ({
    cwd,
    source,
    details,
    ...connectionOptions
}: ReviewOptions) => {
    if (details !== undefined) {
        try {
            validateDetailLimit(details);
        } catch (error) {
            return reviewError(errorMessage(error));
        }
    }

    let provider: ResolvedReviewProvider;
    try {
        provider = resolveReviewProvider(connectionOptions);
    } catch (error) {
        return reviewError(errorMessage(error));
    }

    let input: ReviewInput;
    const detailsEnabled = details !== undefined && details !== 0;

    try {
        input = collectReviewInput(cwd, source, {
            ...(detailsEnabled ? { details } : {}),
            ...(provider.name === "cloudflare" ? { completeContext: true } : {}),
        });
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

    if (provider.name === "cloudflare" && input.skippedUnsupported.length > 0) {
        return reviewError("Audit snapshot failed: unsupported or unreadable source files were skipped.");
    }

    if (input.changedPaths.length === 0) {
        console.log(input.labels.noChanges);
        return { status: "PASS", exitCode: 0 } satisfies ReviewOutcome;
    }

    if (input.source === "project") {
        if (input.reviewablePaths.length === 0) {
            console.log(input.labels.noReviewableChanges);
            return { status: "PASS", exitCode: 0 } satisfies ReviewOutcome;
        }
    } else if (input.diff.length === 0) {
        if (provider.name === "cloudflare") {
            return reviewError("Audit snapshot failed: changed paths have no diff content.");
        }
        console.log(input.labels.noDiff);
        return { status: "PASS", exitCode: 0 } satisfies ReviewOutcome;
    }

    try {
        const requestOptions = { input, provider: requireProviderCredentials(provider) };
        return detailsEnabled
            ? runReviewRequest({ ...requestOptions, details })
            : runReviewRequest(requestOptions);
    } catch (error) {
        return reviewError(errorMessage(error));
    }
};
