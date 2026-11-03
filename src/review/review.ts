import { availableParallelism } from "node:os";
import {
    createCertificatePublisher,
    resolveCertificateOutput,
} from "@/src/adapters/certificate-publication.ts";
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

type ReviewSession = Readonly<{
    provider: ReturnType<typeof resolveReviewProvider>;
    repositoryRoot: string;
    outputPath: string | undefined;
    collectionOptions: ReviewInputCollectionOptions;
    details: ReviewOptions["details"];
    experimentalOptIn: ReviewOptions["experimentalOptIn"];
    fetch: ReviewOptions["fetch"];
}>;

type ReviewSnapshot = Awaited<ReturnType<typeof collectAuditSnapshot>>;

/** Resolves the provider, repository root, certificate destination, and collection scope. */
const prepareReview = ({
    cwd,
    details,
    exclusionOverride,
    exclusionOrigin,
    assertExclusionOverrideUnchanged,
    certificatePath,
    experimentalOptIn,
    fetch,
    source: _source,
    output: _output,
    ...connectionOptions
}: ReviewOptions): ReviewSession => {
    if (details !== undefined) validateDetailLimit(details);
    const provider = resolveReviewProvider(connectionOptions);
    const repositoryRoot = resolveGitRoot(cwd);
    return {
        provider,
        repositoryRoot,
        outputPath: resolveCertificateOutput(repositoryRoot, certificatePath),
        collectionOptions: {
            completeContext: true,
            ...(exclusionOverride === undefined ? {} : { exclusionOverride }),
            ...(exclusionOrigin === undefined ? {} : { exclusionOrigin }),
            ...(assertExclusionOverrideUnchanged === undefined
                ? {}
                : { assertExclusionOverrideUnchanged }),
            ...(details === undefined || details === 0 ? {} : { details }),
        },
        details,
        experimentalOptIn,
        fetch,
    };
};

const collectReviewSnapshot = (
    session: ReviewSession,
    source: ReviewOptions["source"],
    sourceCpuBudget: number,
) =>
    collectAuditSnapshot(
        session.repositoryRoot,
        source,
        session.collectionOptions,
        sourceCpuBudget,
    );

const emptyTargetOutcome = (
    input: ReviewInput,
    outputPath: string | undefined,
    output: ReviewOutput,
): ReviewOutcome | null => {
    const notice = emptyTargetNotice(input);
    if (notice === null) return null;
    output({ channel: "log", message: notice });
    if (outputPath !== undefined)
        throw new Error("Empty audit target: no certificate was produced.");
    return { status: "PASS", exitCode: 0 };
};

/** Rejects a diff target whose changed paths produced no diff content. */
const requireDiffContent = (input: ReviewInput) => {
    if (input.source !== "project" && input.diff.length === 0) {
        throw new Error(
            "Audit snapshot failed: changed paths have no diff content.",
        );
    }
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

/** Runs the prepared audit request and publishes its certificate when one was requested. */
const runSnapshotReview = (
    session: ReviewSession,
    snapshot: ReviewSnapshot,
    output: ReviewOutput,
) =>
    runReviewRequest(
        requestForReview(snapshot.input, session.provider, {
            details: session.details,
            experimentalOptIn: session.experimentalOptIn,
            fetch: session.fetch,
        }),
        session.outputPath === undefined
            ? undefined
            : createCertificatePublisher(
                  session.outputPath,
                  snapshot.assertUnchangedSync,
                  (message) => output({ channel: "warn", message }),
              ),
        snapshot.assertUnchanged,
        output,
    );

/**
 * Fixes the snapshot, handles empty targets, and runs the audit. Every
 * failure is thrown to `runReview`, which converts it to an ERROR outcome.
 */
const reviewSnapshot = async (
    options: ReviewOptions,
    output: ReviewOutput,
    sourceCpuBudget: number,
): Promise<ReviewOutcome> => {
    const session = prepareReview(options);
    const snapshot = await collectReviewSnapshot(
        session,
        options.source,
        sourceCpuBudget,
    );
    for (const line of sourceReportLines(snapshot.input)) output(line);
    await snapshot.assertUnchanged();
    const emptyOutcome = emptyTargetOutcome(
        snapshot.input,
        session.outputPath,
        output,
    );
    if (emptyOutcome !== null) return emptyOutcome;
    requireDiffContent(snapshot.input);
    return runSnapshotReview(session, snapshot, output);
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
