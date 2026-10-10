import {
    requireProviderCredentials,
    resolveReviewProvider,
} from "@/src/config/api-config.ts";
import {
    publishCertificates,
    resolveCertificatePath,
} from "@/src/review/certificate.ts";
import { validateDetailLimit } from "@/src/review/details.ts";
import { runReviewRequest } from "@/src/review/request.ts";
import { assertReviewSnapshotUnchanged } from "@/src/review/snapshot.ts";
import { collectReviewInput, resolveGitRoot } from "@/src/review/source.ts";
import type { ReviewOutcome } from "@/src/type/review/outcome.ts";
import type { ReviewInputCollectionOptions } from "@/src/type/review/source.ts";
import type { ReviewOptions } from "@/src/type/review.ts";

export {
    collectGitDiffReviewInput,
    collectProjectReviewInput,
    resolveGitRoot,
} from "@/src/review/source.ts";
export type { ReviewOutcome } from "@/src/type/review/outcome.ts";
export type { ReviewSourceName } from "@/src/type/review/source.ts";
export type { ReviewOptions } from "@/src/type/review.ts";

/**
 * Reviews an immutable Git/source snapshot using an explicitly selected provider.
 * Empty targets are no-ops; nonempty targets require the complete MECE chain.
 * Snapshot changes and incomplete audits return ERROR without a normal verdict.
 */
export const runReview = async ({
    cwd,
    source,
    details,
    certificatePath,
    experimentalOptIn,
    ...connectionOptions
}: ReviewOptions) => {
    try {
        if (details !== undefined) validateDetailLimit(details);
        const provider = resolveReviewProvider(connectionOptions);
        const repositoryRoot = resolveGitRoot(cwd);
        const outputPath =
            certificatePath === undefined
                ? undefined
                : resolveCertificatePath(repositoryRoot, certificatePath);
        const collectionOptions: ReviewInputCollectionOptions = {
            completeContext: true,
            ...(details === undefined || details === 0 ? {} : { details }),
        };
        const input = collectReviewInput(
            repositoryRoot,
            source,
            collectionOptions,
        );
        if (input.skippedUnsupported.length > 0) {
            throw new Error(
                "Audit snapshot failed: unsupported or unreadable source files were skipped.",
            );
        }
        for (const path of input.skippedSensitive)
            console.warn(`SKIP source context for sensitive path: ${path}`);
        for (const path of input.skippedGenerated)
            console.warn(
                `SKIP source context for generated/binary/dependency metadata: ${path}`,
            );
        const assertUnchanged = () =>
            assertReviewSnapshotUnchanged(
                input,
                collectReviewInput(repositoryRoot, source, collectionOptions),
            );
        assertUnchanged();
        const emptyTarget =
            input.changedPaths.length === 0 ||
            (input.source === "project" && input.reviewablePaths.length === 0);
        if (emptyTarget) {
            console.log(
                input.changedPaths.length === 0
                    ? input.labels.noChanges
                    : input.labels.noReviewableChanges,
            );
            if (outputPath !== undefined)
                throw new Error(
                    "Empty audit target: no certificate was produced.",
                );
            return { status: "PASS", exitCode: 0 } satisfies ReviewOutcome;
        }
        if (input.source !== "project" && input.diff.length === 0) {
            throw new Error(
                "Audit snapshot failed: changed paths have no diff content.",
            );
        }
        return await runReviewRequest(
            {
                input,
                provider: requireProviderCredentials(provider),
                ...(details === undefined ? {} : { details }),
                ...(experimentalOptIn === undefined
                    ? {}
                    : { experimentalOptIn }),
            },
            outputPath === undefined
                ? undefined
                : (certificates) => {
                      const publication = publishCertificates(
                          outputPath,
                          certificates,
                          assertUnchanged,
                      );
                      if (publication === "published-with-cleanup-failure") {
                          console.warn(
                              "Certificate was published, but temporary staging cleanup failed.",
                          );
                      }
                  },
            assertUnchanged,
        );
    } catch (error) {
        return {
            status: "ERROR",
            exitCode: 2,
            message: error instanceof Error ? error.message : "Audit failed.",
        } satisfies ReviewOutcome;
    }
};
