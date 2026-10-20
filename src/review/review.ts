import { availableParallelism } from "node:os";
import {
    requireProviderCredentials,
    resolveReviewProvider,
} from "@/src/config/api-config.ts";
import {
    publishCertificates,
    resolveCertificatePath,
} from "@/src/review/certificate.ts";
import { validateDetailLimit } from "@/src/review/details.ts";
import type { MeceCertificate } from "@/src/review/mece.ts";
import { runReviewRequest } from "@/src/review/request.ts";
import { writeToConsole } from "@/src/review/result.ts";
import { assertReviewSnapshotUnchanged } from "@/src/review/snapshot.ts";
import {
    collectReviewInput,
    collectReviewInputAsync,
    resolveGitRoot,
} from "@/src/review/source.ts";
import type { ReviewOutcome } from "@/src/type/review/outcome.ts";
import type {
    ReviewOutput,
    ReviewReportLine,
} from "@/src/type/review/report.ts";
import type {
    ReviewInput,
    ReviewInputCollectionOptions,
    ReviewSourceName,
} from "@/src/type/review/source.ts";
import type { ReviewOptions } from "@/src/type/review.ts";

export {
    collectGitDiffReviewInput,
    collectProjectReviewInput,
    resolveGitRoot,
} from "@/src/review/source.ts";
export type { ReviewOutcome } from "@/src/type/review/outcome.ts";
export type { ReviewSourceName } from "@/src/type/review/source.ts";
export type { ReviewOptions } from "@/src/type/review.ts";

/** Collects the audit snapshot; any skipped unsupported or unreadable file fails it. */
const collectAuditInput = async (
    repositoryRoot: string,
    source: ReviewSourceName,
    options: ReviewInputCollectionOptions,
    sourceCpuBudget: number,
) => {
    const input = await collectReviewInputAsync(
        repositoryRoot,
        source,
        options,
        sourceCpuBudget,
    );
    if (input.skippedUnsupported.length > 0) {
        throw new Error(
            "Audit snapshot failed: unsupported or unreadable source files were skipped.",
        );
    }
    return input;
};

/** Warnings for source context that policy excluded from the snapshot. */
const skippedSourceLines = (input: ReviewInput): ReviewReportLine[] => [
    ...(input.configuredExclusions ?? []).map(({ path, detail }) => ({
        channel: "log" as const,
        message: `SKIP configured source: ${JSON.stringify(path)} (${detail})`,
    })),
    ...input.skippedSensitive.map((path) => ({
        channel: "warn" as const,
        message: `SKIP source context for sensitive path: ${path}`,
    })),
    ...input.skippedGenerated.map((path) => ({
        channel: "warn" as const,
        message: `SKIP source context for generated/binary/dependency metadata: ${path}`,
    })),
];

/** The notice for a target with no changes or no reviewable files, or null when there is work. */
const emptyTargetNotice = (input: ReviewInput) => {
    if (input.changedPaths.length === 0) return input.labels.noChanges;
    return input.source === "project" && input.reviewablePaths.length === 0
        ? input.labels.noReviewableChanges
        : null;
};

const emptyTargetOutcome = (
    input: ReviewInput,
    outputPath: string | undefined,
    output: ReviewOutput,
) => {
    const notice = emptyTargetNotice(input);
    if (notice === null) return null;
    output({ channel: "log", message: notice });
    if (outputPath !== undefined)
        throw new Error("Empty audit target: no certificate was produced.");
    return { status: "PASS" as const, exitCode: 0 as const };
};

const requestForReview = (
    input: ReviewInput,
    provider: ReturnType<typeof resolveReviewProvider>,
    options: Readonly<{
        details: ReviewOptions["details"];
        experimentalOptIn: ReviewOptions["experimentalOptIn"];
        fetch: ReviewOptions["fetch"];
    }>,
) => ({
    input,
    provider: requireProviderCredentials(provider),
    ...(options.details === undefined ? {} : { details: options.details }),
    ...(options.experimentalOptIn === undefined
        ? {}
        : { experimentalOptIn: options.experimentalOptIn }),
    ...(options.fetch === undefined ? {} : { fetch: options.fetch }),
});

/** Publishes the certificate bundle after the final snapshot check, reporting a cleanup failure. */
const certificatePublisher =
    (path: string, assertUnchanged: () => void, output: ReviewOutput) =>
    (certificates: readonly MeceCertificate[]) => {
        const publication = publishCertificates(
            path,
            certificates,
            assertUnchanged,
        );
        if (publication === "published-with-cleanup-failure") {
            output({
                channel: "warn",
                message:
                    "Certificate was published, but temporary staging cleanup failed.",
            });
        }
    };

/**
 * Fixes the snapshot, handles empty targets, and runs the audit. Every
 * failure is thrown to `runReview`, which converts it to an ERROR outcome.
 */
const reviewSnapshot = async (
    {
        cwd,
        source,
        details,
        certificatePath,
        experimentalOptIn,
        output: _output,
        fetch,
        ...connectionOptions
    }: ReviewOptions,
    output: ReviewOutput,
    sourceCpuBudget: number,
): Promise<ReviewOutcome> => {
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
    const input = await collectAuditInput(
        repositoryRoot,
        source,
        collectionOptions,
        sourceCpuBudget,
    );
    for (const line of skippedSourceLines(input)) output(line);
    const assertUnchangedSync = () =>
        assertReviewSnapshotUnchanged(
            input,
            collectReviewInput(repositoryRoot, source, collectionOptions),
        );
    const assertUnchanged = async () =>
        assertReviewSnapshotUnchanged(
            input,
            await collectReviewInputAsync(
                repositoryRoot,
                source,
                collectionOptions,
                sourceCpuBudget,
            ),
        );
    await assertUnchanged();
    const emptyOutcome = emptyTargetOutcome(input, outputPath, output);
    if (emptyOutcome !== null) return emptyOutcome;
    if (input.source !== "project" && input.diff.length === 0) {
        throw new Error(
            "Audit snapshot failed: changed paths have no diff content.",
        );
    }
    return runReviewRequest(
        requestForReview(input, provider, {
            details,
            experimentalOptIn,
            fetch,
        }),
        outputPath === undefined
            ? undefined
            : certificatePublisher(outputPath, assertUnchangedSync, output),
        assertUnchanged,
        output,
    );
};

/**
 * Reviews an immutable Git/source snapshot using an explicitly selected provider.
 * Empty targets are no-ops; nonempty targets require the complete MECE chain.
 * Snapshot changes and incomplete audits return ERROR without a normal verdict.
 */
export const runReview = async (options: ReviewOptions) => {
    try {
        const sourceCpuBudget = availableParallelism();
        return await reviewSnapshot(
            options,
            options.output ?? writeToConsole,
            sourceCpuBudget,
        );
    } catch (error) {
        return {
            status: "ERROR",
            exitCode: 2,
            message: error instanceof Error ? error.message : "Audit failed.",
        } satisfies ReviewOutcome;
    }
};
