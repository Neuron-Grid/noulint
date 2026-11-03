import { DEFAULT_AUDIT_RULES } from "@/src/audit/audit-rules.ts";
import { hash, hashJson } from "@/src/audit/coverage/value.ts";
import type {
    ReviewDetailScope,
    ReviewDetailTarget,
} from "@/src/audit/details/model.ts";
import type { ReviewResult } from "@/src/audit/evaluation-result.ts";
import {
    configuredExclusionIndex,
    isConfiguredExclusionPath,
} from "@/src/audit/exclusion-policy.ts";
import type { ReviewSourceSnapshot } from "@/src/audit/input.ts";
import type { MeceCertificate } from "@/src/audit/mece.ts";
import type { NoulQuestion } from "@/src/audit/questions.ts";
import { reviewSnapshotsMatch } from "@/src/audit/snapshot.ts";
import { classify } from "@/src/audit/verdict.ts";

type DetailCertificateQuestion = {
    id: string;
    question: NoulQuestion;
    work: {
        target: ReviewDetailTarget;
    };
};

type DetailInput = ReviewDetailScope["input"];
type DetailResponse = ReviewResult;

const hasExactUniqueStrings = (
    actual: readonly string[],
    expected: readonly string[],
) => {
    const expectedSet = new Set(expected);
    return (
        actual.length === expected.length &&
        new Set(actual).size === actual.length &&
        actual.every((value) => expectedSet.has(value))
    );
};

const byteLengthOf = (content: string) =>
    new TextEncoder().encode(content).byteLength;

const exclusionConfigLabel = (
    config: NonNullable<ReviewSourceSnapshot["exclusionConfig"]>,
) =>
    config.source === "repository"
        ? ".noulint/config.toml"
        : config.source === "user"
          ? "user config.toml"
          : config.source === "explicit"
            ? "explicit exclusion"
            : undefined;

const isValidExclusionConfig = (
    config: NonNullable<ReviewSourceSnapshot["exclusionConfig"]>,
) => {
    const legacy =
        !Object.hasOwn(config, "source") && config.path === ".noulint.json";
    const label = exclusionConfigLabel(config);
    return (
        (legacy || label !== undefined) &&
        (legacy ||
            (config.source === "repository"
                ? config.path === ".noulint/config.toml"
                : config.path === undefined)) &&
        /^[a-f0-9]{64}$/u.test(config.contentHash) &&
        config.exclude.every(isConfiguredExclusionPath)
    );
};

const configuredExclusionIsExplained = (
    snapshot: ReviewSourceSnapshot,
    exclusion: ReviewSourceSnapshot["exclusions"][number],
) => {
    const config = snapshot.exclusionConfig;
    if (config === undefined || !isValidExclusionConfig(config)) return false;
    const legacy = !Object.hasOwn(config, "source");
    const position = configuredExclusionIndex(exclusion.path, config.exclude);
    return (
        position >= 0 &&
        exclusion.detail ===
            `${legacy ? ".noulint.json" : exclusionConfigLabel(config)}#/exclude/${position}`
    );
};

const exclusionIsExplained = (
    input: DetailInput,
    snapshot: ReviewSourceSnapshot,
    exclusion: ReviewSourceSnapshot["exclusions"][number],
) => {
    switch (exclusion.reason) {
        case "configured":
            return configuredExclusionIsExplained(snapshot, exclusion);
        case "gitignore":
            return (
                exclusion.policy !== undefined &&
                exclusion.policy.source.trim().length > 0 &&
                Number.isSafeInteger(exclusion.policy.line) &&
                exclusion.policy.line > 0 &&
                exclusion.policy.pattern.trim().length > 0
            );
        case "sensitive":
            return input.skippedSensitive.includes(exclusion.path);
        case "generated":
        case "binary":
            return input.skippedGenerated.includes(exclusion.path);
        case "diff-only":
            return (
                input.source !== "project" &&
                input.changedPaths.includes(exclusion.path)
            );
        case "unsupported":
        case "read-error":
            return false;
        default:
            return false;
    }
};

/** Every exclusion must have a reason that the collected input explains. */
const exclusionsAreExplained = (
    input: DetailInput,
    snapshot: ReviewSourceSnapshot,
) =>
    snapshot.exclusions.every((exclusion) =>
        exclusionIsExplained(input, snapshot, exclusion),
    );

/** Snapshot classifications, skip lists, and full untruncated context must agree exactly. */
const snapshotClassifiesInput = (
    input: DetailInput,
    snapshot: ReviewSourceSnapshot,
) => {
    const contextPaths = input.sourceContext.map(({ path }) => path);
    const snapshotFilePaths = snapshot.files.map(({ path }) => path);
    const exclusionPaths = (reasons: readonly string[]) =>
        snapshot.exclusions
            .filter(({ reason }) => reasons.includes(reason))
            .map(({ path }) => path);
    return (
        snapshot.source === input.source &&
        snapshot.diffHash === hash(input.diff) &&
        exclusionsAreExplained(input, snapshot) &&
        input.skippedUnsupported.length === 0 &&
        hasExactUniqueStrings(
            input.skippedSensitive,
            exclusionPaths(["sensitive"]),
        ) &&
        hasExactUniqueStrings(
            input.skippedGenerated,
            exclusionPaths(["generated", "binary"]),
        ) &&
        !input.sourceContext.some(({ truncated }) => truncated) &&
        hasExactUniqueStrings(input.reviewablePaths, contextPaths) &&
        hasExactUniqueStrings(snapshotFilePaths, contextPaths) &&
        hasExactUniqueStrings(
            [
                ...snapshotFilePaths,
                ...snapshot.exclusions.map(({ path }) => path),
            ],
            snapshot.expectedSources,
        ) &&
        input.changedPaths.every((path) =>
            snapshot.expectedSources.includes(path),
        ) &&
        new Set(input.changedPaths).size === input.changedPaths.length
    );
};

/** Each context file's content must hash to its snapshot record. */
const contextMatchesSnapshotHashes = (
    input: DetailInput,
    snapshot: ReviewSourceSnapshot,
) => {
    const snapshotFileByPath = new Map(
        snapshot.files.map((file) => [file.path, file]),
    );
    return input.sourceContext.every(
        (file) =>
            snapshotFileByPath.get(file.path)?.contentHash ===
            hash(file.content),
    );
};

/** Whether the input carries an unaltered snapshot that classifies all of its sources exactly. */
export const hasCompleteReviewSnapshot = (input: DetailInput) => {
    const snapshot = input.snapshot;
    return (
        snapshot !== undefined &&
        reviewSnapshotsMatch(input, input) &&
        snapshotClassifiesInput(input, snapshot) &&
        contextMatchesSnapshotHashes(input, snapshot)
    );
};

/** The manifest's actual sources must be exactly the input's context files. */
const actualSourcesMatchInput = (
    certificate: MeceCertificate,
    input: DetailInput,
) => {
    const actualSources = certificate.snapshotManifest.actualSources;
    const actualByPath = new Map(
        actualSources.map((source) => [source.path, source]),
    );
    return (
        hasExactUniqueStrings(
            actualSources.map(({ path }) => path),
            input.sourceContext.map(({ path }) => path),
        ) &&
        input.sourceContext.every((file) => {
            const actual = actualByPath.get(file.path);
            return (
                actual?.id === `file:${file.path}` &&
                actual.byteLength === byteLengthOf(file.content) &&
                actual.contentHash === hash(file.content) &&
                actual.truncated === file.truncated
            );
        })
    );
};

/** The manifest's paths, exclusions, snapshot, diff, and own hash must match the input. */
const manifestRecordsInput = (
    certificate: MeceCertificate,
    input: DetailInput,
    snapshot: ReviewSourceSnapshot,
) => {
    const sourceManifest = certificate.snapshotManifest;
    const expectedDiff =
        input.source === "project"
            ? null
            : {
                  byteLength: byteLengthOf(input.diff),
                  contentHash: hash(input.diff),
              };
    const { hash: sourceManifestHash, ...sourceManifestBody } = sourceManifest;
    return (
        hasExactUniqueStrings(
            sourceManifest.expectedSources,
            snapshot.expectedSources,
        ) &&
        hasExactUniqueStrings(
            sourceManifest.changedPaths,
            input.changedPaths,
        ) &&
        hashJson(sourceManifest.exclusions) ===
            hashJson(
                snapshot.exclusions.map(({ path, reason }) => ({
                    path,
                    reason,
                })),
            ) &&
        sourceManifest.source === input.source &&
        sourceManifest.snapshotHash === snapshot.hash &&
        certificate.snapshotHash === snapshot.hash &&
        hashJson(sourceManifest.snapshot) === hashJson(snapshot) &&
        hashJson(sourceManifest.diff) === hashJson(expectedDiff) &&
        sourceManifestHash === hashJson(sourceManifestBody)
    );
};

type InputSource = { path: string | null; content: string };
type CertificateContextPlan = MeceCertificate["contextPlans"][number];
type IncludedChunk = CertificateContextPlan["includedChunks"][number];

/** The input's sources by ID: the diff for change reviews, then each context file. */
const inputSourcesById = (input: DetailInput) =>
    new Map<string, InputSource>([
        ...(input.source === "project"
            ? []
            : [["diff", { path: null, content: input.diff }] as const]),
        ...input.sourceContext.map(
            (file) =>
                [
                    `file:${file.path}`,
                    { path: file.path, content: file.content },
                ] as const,
        ),
    ]);

const isWholeSourceChunk = (chunk: IncludedChunk, source: InputSource) => {
    const byteLength = byteLengthOf(source.content);
    return (
        chunk.path === source.path &&
        chunk.startByte === 0 &&
        chunk.endByte === byteLength &&
        chunk.byteLength === byteLength &&
        chunk.contentHash === hash(source.content)
    );
};

/** One plan includes every input source as a whole chunk and records complete byte coverage. */
const planCoversSources = (
    plan: CertificateContextPlan,
    sourceById: ReadonlyMap<string, InputSource>,
    expectedRequiredSources: readonly string[],
) => {
    const expectedSourceIds = [...sourceById.keys()];
    const wholeChunks = plan.includedChunks.every((chunk) => {
        const source = sourceById.get(chunk.sourceId);
        return source !== undefined && isWholeSourceChunk(chunk, source);
    });
    if (!wholeChunks) return false;
    const coveredBytes = plan.includedChunks.reduce(
        (total, chunk) => total + chunk.byteLength,
        0,
    );
    return (
        plan.missingSources.length === 0 &&
        plan.byteCoverage.complete &&
        hasExactUniqueStrings(plan.requiredSources, expectedRequiredSources) &&
        hasExactUniqueStrings(plan.sourceIds, expectedSourceIds) &&
        hasExactUniqueStrings(
            plan.includedChunks.map(({ sourceId }) => sourceId),
            expectedSourceIds,
        ) &&
        plan.byteCoverage.coveredBytes === coveredBytes &&
        plan.byteCoverage.totalBytes === coveredBytes
    );
};

/** Every context plan must require and include each input source as one whole, hashed chunk. */
const contextPlansCoverInput = (
    certificate: MeceCertificate,
    input: DetailInput,
) => {
    const sourceById = inputSourcesById(input);
    const expectedRequiredSources = [
        ...input.sourceContext.map(({ path }) => path),
        ...(input.source === "project" ? [] : ["@diff"]),
    ];
    const plans = certificate.contextPlans;
    return (
        hasExactUniqueStrings(
            plans.map(({ questionId }) => questionId),
            certificate.questionDefinitions.map(({ id }) => id),
        ) &&
        plans.every((plan) =>
            planCoversSources(plan, sourceById, expectedRequiredSources),
        )
    );
};

const sourceManifestMatchesInput = (
    certificate: MeceCertificate,
    input: DetailInput,
) => {
    const snapshot = input.snapshot;
    return (
        snapshot !== undefined &&
        hasCompleteReviewSnapshot(input) &&
        actualSourcesMatchInput(certificate, input) &&
        manifestRecordsInput(certificate, input, snapshot) &&
        contextPlansCoverInput(certificate, input)
    );
};

/** A detail certificate must answer exactly the requested questions, once per partition pair. */
const detailCoverageMismatch = (
    certificate: MeceCertificate,
    response: DetailResponse,
    expectedQuestionIds: readonly string[],
) => {
    const questionIdByObligation = new Map(
        certificate.obligations.map(({ id, questionId }) => [id, questionId]),
    );
    // An anchored question can be evaluated in more than one partition, but
    // each (obligation, partition) pair must occur exactly once.
    const evaluationPairs = certificate.evaluations.map(
        ({ obligationId, partitionId }) =>
            `${obligationId}\u0000${partitionId}`,
    );
    if (
        new Set(evaluationPairs).size !== evaluationPairs.length ||
        !hasExactUniqueStrings(
            certificate.questionDefinitions.map(({ id }) => id),
            expectedQuestionIds,
        ) ||
        !hasExactUniqueStrings(
            [
                ...new Set(
                    certificate.evaluations.map(({ questionId }) => questionId),
                ),
            ],
            expectedQuestionIds,
        ) ||
        !hasExactUniqueStrings(
            [
                ...new Set(
                    certificate.aggregation.results.map(
                        (result) =>
                            questionIdByObligation.get(result.obligationId) ??
                            "",
                    ),
                ),
            ],
            expectedQuestionIds,
        ) ||
        !hasExactUniqueStrings(
            Object.keys(response.answers),
            expectedQuestionIds,
        ) ||
        !hasExactUniqueStrings(
            certificate.contextPlans.map(({ questionId }) => questionId),
            expectedQuestionIds,
        )
    ) {
        return "Detail certificate does not exactly cover its requested questions.";
    }
    return null;
};

/** The certificate must be verified, self-consistent, and bound to the detail input's sources. */
const detailIntegrityMismatch = (
    certificate: MeceCertificate,
    input: DetailInput,
) => {
    const { certificateHash, ...certificateBody } = certificate;
    if (
        certificateHash !== hashJson(certificateBody) ||
        certificate.integrity.status !== "verified" ||
        certificate.integrity.planHash !== certificate.planHash ||
        certificate.integrity.snapshotHash !== certificate.snapshotHash ||
        certificate.integrity.ruleManifestHash !==
            certificate.ruleManifestHash ||
        certificate.integrity.questionManifestHash !==
            certificate.questionManifestHash ||
        !sourceManifestMatchesInput(certificate, input)
    ) {
        return "Detail certificate integrity or source identity is invalid.";
    }
    return null;
};

/** Each answer must be the classified maximum of its question's answered partition evaluations. */
const detailAnswerMismatch = (
    certificate: MeceCertificate,
    response: DetailResponse,
    question: DetailCertificateQuestion,
) => {
    const parentRuleVersion = DEFAULT_AUDIT_RULES.find(
        ({ id }) => id === question.work.target.row.rule,
    )?.version;
    const definition = certificate.questionDefinitions.find(
        ({ id }) => id === question.id,
    );
    const obligationIds = new Set(
        certificate.obligations
            .filter(({ questionId }) => questionId === question.id)
            .map(({ id }) => id),
    );
    const aggregated = certificate.aggregation.results.findLast(
        ({ obligationId }) => obligationIds.has(obligationId),
    );
    const probability = response.answers[question.id]?.noul;
    const evaluations = certificate.evaluations.filter(
        (evaluation) => evaluation.questionId === question.id,
    );
    const evaluatedProbabilities = evaluations.flatMap((evaluation) =>
        evaluation.questionState === "answered" &&
        evaluation.status === classify(evaluation.probability)
            ? [evaluation.probability]
            : [],
    );
    if (
        definition === undefined ||
        definition.version !== 1 ||
        definition.hash !==
            hashJson({
                id: question.id,
                version: 1,
                question: question.question,
            }) ||
        definition.parentRule.id !== question.work.target.row.rule ||
        definition.parentRule.version !== parentRuleVersion ||
        aggregated === undefined ||
        evaluations.length === 0 ||
        evaluatedProbabilities.length !== evaluations.length ||
        aggregated.partitionCount !== evaluations.length ||
        aggregated.probability !== Math.max(...evaluatedProbabilities) ||
        typeof probability !== "number" ||
        !Number.isFinite(probability) ||
        probability < 0 ||
        probability > 1 ||
        aggregated.probability !== probability ||
        aggregated.status !== classify(probability)
    ) {
        return "Detail answer does not match its canonical question evaluation.";
    }
    return null;
};

/**
 * Checks a detail response's certificate against its scope and requested
 * question batch. Returns the certificate, or why it cannot be accepted; a
 * structurally malformed certificate is a failure, not an exception.
 */
export const checkDetailCertificate = (
    response: DetailResponse,
    scope: ReviewDetailScope,
    batch: readonly DetailCertificateQuestion[],
): { certificate: MeceCertificate } | { failure: string } => {
    const certificate = response.certificate;
    if (certificate === undefined) {
        return { failure: "Detail evaluation has no canonical certificate." };
    }
    try {
        const failure =
            detailCoverageMismatch(
                certificate,
                response,
                batch.map(({ id }) => id),
            ) ??
            detailIntegrityMismatch(certificate, scope.input) ??
            batch
                .map((question) =>
                    detailAnswerMismatch(certificate, response, question),
                )
                .find((mismatch) => mismatch !== null) ??
            null;
        return failure === null ? { certificate } : { failure };
    } catch {
        return { failure: "Detail certificate is malformed." };
    }
};
