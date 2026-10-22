import { availableParallelism } from "node:os";
import { resolveCertificatePath } from "@/src/adapters/certificate.ts";
import { createCertificatePublisher } from "@/src/adapters/certificate-publication.ts";
import { collectAuditSnapshot } from "@/src/adapters/source/audit-snapshot.ts";
import type { ReviewInputCollectionOptions } from "@/src/adapters/source/options.ts";
import { resolveGitRoot } from "@/src/adapters/source.ts";
import { validateDetailLimit } from "@/src/audit/details/limit.ts";
import type { ReviewInput } from "@/src/audit/input.ts";
import {
    requireProviderCredentials,
    resolveReviewProvider,
} from "@/src/config/api-config.ts";
import type { ReviewOutput } from "@/src/reporting/model.ts";
import type { ReviewOutcome } from "@/src/reporting/outcome.ts";
import { writeToConsole } from "@/src/reporting/output.ts";
import {
    emptyTargetNotice,
    sourceReportLines,
} from "@/src/reporting/source.ts";
import type { ReviewOptions } from "@/src/review/options.ts";
import { runReviewRequest } from "@/src/review/request.ts";

export {
    collectGitDiffReviewInput,
    collectProjectReviewInput,
    resolveGitRoot,
} from "@/src/adapters/source.ts";
export type { ReviewSourceName } from "@/src/audit/input.ts";
export type { ReviewOutcome } from "@/src/reporting/outcome.ts";
export type { ReviewOptions } from "@/src/review/options.ts";

const emptyTargetOutcome = (
    input: Awaited<ReturnType<typeof collectAuditSnapshot>>["input"],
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
    const snapshot = await collectAuditSnapshot(
        repositoryRoot,
        source,
        collectionOptions,
        sourceCpuBudget,
    );
    const { input, assertUnchanged, assertUnchangedSync } = snapshot;
    for (const line of sourceReportLines(input)) output(line);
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
            : createCertificatePublisher(
                  outputPath,
                  assertUnchangedSync,
                  (message) => output({ channel: "warn", message }),
              ),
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
