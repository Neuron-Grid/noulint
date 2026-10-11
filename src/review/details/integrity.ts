import { classify } from "@/src/review/analysis.ts";
import { hash, hashJson } from "@/src/review/audit/value.ts";
import type { createReviewRequest } from "@/src/review/client.ts";
import type { MeceCertificate } from "@/src/review/mece.ts";
import { assertReviewSnapshotUnchanged } from "@/src/review/snapshot.ts";
import type {
    ReviewDetailScope,
    ReviewDetailTarget,
} from "@/src/type/review/details.ts";
import type { NoulQuestion } from "@/src/type/review/request.ts";

type DetailCertificateQuestion = {
    id: string;
    question: NoulQuestion;
    work: {
        target: ReviewDetailTarget;
    };
};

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

export const hasCompleteReviewSnapshot = (
    input: ReviewDetailScope["input"],
) => {
    try {
        const snapshot = input.snapshot;
        if (snapshot === undefined) return false;
        assertReviewSnapshotUnchanged(input, input);

        const contextPaths = input.sourceContext.map(({ path }) => path);
        const snapshotFilePaths = snapshot.files.map(({ path }) => path);
        const classifiedSnapshotPaths = [
            ...snapshotFilePaths,
            ...snapshot.exclusions.map(({ path }) => path),
        ];
        const sensitivePaths = snapshot.exclusions
            .filter(({ reason }) => reason === "sensitive")
            .map(({ path }) => path);
        const generatedPaths = snapshot.exclusions
            .filter(
                ({ reason }) => reason === "generated" || reason === "binary",
            )
            .map(({ path }) => path);
        const exclusionsAreExplained = snapshot.exclusions.every(
            (exclusion) => {
                switch (exclusion.reason) {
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
            },
        );
        if (
            snapshot.source !== input.source ||
            snapshot.diffHash !== hash(input.diff) ||
            !exclusionsAreExplained ||
            input.skippedUnsupported.length > 0 ||
            !hasExactUniqueStrings(input.skippedSensitive, sensitivePaths) ||
            !hasExactUniqueStrings(input.skippedGenerated, generatedPaths) ||
            input.sourceContext.some(({ truncated }) => truncated) ||
            !hasExactUniqueStrings(input.reviewablePaths, contextPaths) ||
            !hasExactUniqueStrings(snapshotFilePaths, contextPaths) ||
            !hasExactUniqueStrings(
                classifiedSnapshotPaths,
                snapshot.expectedSources,
            ) ||
            input.changedPaths.some(
                (path) => !snapshot.expectedSources.includes(path),
            ) ||
            new Set(input.changedPaths).size !== input.changedPaths.length
        ) {
            return false;
        }

        const snapshotFileByPath = new Map(
            snapshot.files.map((file) => [file.path, file]),
        );
        for (const file of input.sourceContext) {
            if (
                snapshotFileByPath.get(file.path)?.contentHash !==
                hash(file.content)
            ) {
                return false;
            }
        }
        return true;
    } catch {
        return false;
    }
};

const sourceManifestMatchesInput = (
    certificate: MeceCertificate,
    input: ReviewDetailScope["input"],
) => {
    try {
        const snapshot = input.snapshot;
        if (snapshot === undefined || !hasCompleteReviewSnapshot(input))
            return false;

        const changedPaths = input.changedPaths;
        const expectedSources = snapshot.expectedSources;

        const expectedActualSources = input.sourceContext.map((file) => ({
            id: `file:${file.path}`,
            path: file.path,
            byteLength: new TextEncoder().encode(file.content).byteLength,
            contentHash: hash(file.content),
            truncated: file.truncated,
        }));
        const sourceManifest = certificate.snapshotManifest;
        const actualSources = sourceManifest.actualSources;
        if (
            !hasExactUniqueStrings(
                actualSources.map(({ path }) => path),
                expectedActualSources.map(({ path }) => path),
            )
        ) {
            return false;
        }
        const actualByPath = new Map(
            actualSources.map((source) => [source.path, source]),
        );
        for (const expected of expectedActualSources) {
            const actual = actualByPath.get(expected.path);
            if (
                actual?.id !== expected.id ||
                actual.byteLength !== expected.byteLength ||
                actual.contentHash !== expected.contentHash ||
                actual.truncated !== expected.truncated
            ) {
                return false;
            }
        }

        const expectedDiff =
            input.source === "project"
                ? null
                : {
                      byteLength: new TextEncoder().encode(input.diff)
                          .byteLength,
                      contentHash: hash(input.diff),
                  };
        const { hash: sourceManifestHash, ...sourceManifestBody } =
            sourceManifest;
        const expectedExclusions = snapshot.exclusions.map(
            ({ path, reason }) => ({
                path,
                reason,
            }),
        );
        if (
            !hasExactUniqueStrings(
                sourceManifest.expectedSources,
                expectedSources,
            ) ||
            !hasExactUniqueStrings(sourceManifest.changedPaths, changedPaths) ||
            hashJson(sourceManifest.exclusions) !==
                hashJson(expectedExclusions) ||
            sourceManifest.source !== input.source ||
            sourceManifest.snapshotHash !== snapshot.hash ||
            certificate.snapshotHash !== snapshot.hash ||
            hashJson(sourceManifest.snapshot) !== hashJson(snapshot) ||
            hashJson(sourceManifest.diff) !== hashJson(expectedDiff) ||
            sourceManifestHash !== hashJson(sourceManifestBody)
        ) {
            return false;
        }

        const sourceById = new Map<
            string,
            { path: string | null; content: string }
        >();
        if (input.source !== "project") {
            sourceById.set("diff", { path: null, content: input.diff });
        }
        for (const file of input.sourceContext) {
            sourceById.set(`file:${file.path}`, {
                path: file.path,
                content: file.content,
            });
        }
        const expectedSourceIds = [...sourceById.keys()];
        const expectedRequiredSources = [
            ...input.sourceContext.map(({ path }) => path),
            ...(input.source === "project" ? [] : ["@diff"]),
        ];
        const plans = certificate.contextPlans;
        if (
            !hasExactUniqueStrings(
                plans.map(({ questionId }) => questionId),
                certificate.questionDefinitions.map(({ id }) => id),
            )
        ) {
            return false;
        }
        for (const plan of plans) {
            if (
                plan.missingSources.length > 0 ||
                !plan.byteCoverage.complete ||
                !hasExactUniqueStrings(
                    plan.requiredSources,
                    expectedRequiredSources,
                ) ||
                !hasExactUniqueStrings(plan.sourceIds, expectedSourceIds) ||
                !hasExactUniqueStrings(
                    plan.includedChunks.map(({ sourceId }) => sourceId),
                    expectedSourceIds,
                )
            ) {
                return false;
            }
            let coveredBytes = 0;
            for (const chunk of plan.includedChunks) {
                const source = sourceById.get(chunk.sourceId);
                if (source === undefined) return false;
                const byteLength = new TextEncoder().encode(
                    source.content,
                ).byteLength;
                if (
                    chunk.path !== source.path ||
                    chunk.startByte !== 0 ||
                    chunk.endByte !== byteLength ||
                    chunk.byteLength !== byteLength ||
                    chunk.contentHash !== hash(source.content)
                ) {
                    return false;
                }
                coveredBytes += byteLength;
            }
            if (
                plan.byteCoverage.coveredBytes !== coveredBytes ||
                plan.byteCoverage.totalBytes !== coveredBytes
            ) {
                return false;
            }
        }
        return true;
    } catch {
        return false;
    }
};

export const validateDetailCertificate = (
    response: Awaited<ReturnType<ReturnType<typeof createReviewRequest>>>,
    scope: ReviewDetailScope,
    batch: readonly DetailCertificateQuestion[],
) => {
    const certificate = response.certificate;
    if (certificate === undefined) {
        throw new Error("Detail evaluation has no canonical certificate.");
    }
    const expectedQuestionIds = batch.map(({ id }) => id);
    const definitionIds = certificate.questionDefinitions.map(({ id }) => id);
    const questionIdByObligation = new Map(
        certificate.obligations.map(({ id, questionId }) => [id, questionId]),
    );
    const aggregatedByQuestionId = new Map(
        certificate.aggregation.results.map((result) => [
            questionIdByObligation.get(result.obligationId) ?? "",
            result,
        ]),
    );
    const evaluationQuestionIds = [
        ...new Set(certificate.evaluations.map(({ questionId }) => questionId)),
    ];
    // An anchored question can be evaluated in more than one partition, but
    // each (obligation, partition) pair must occur exactly once.
    const evaluationPairs = certificate.evaluations.map(
        ({ obligationId, partitionId }) =>
            `${obligationId}\u0000${partitionId}`,
    );
    const answerIds = Object.keys(response.answers);
    if (
        new Set(evaluationPairs).size !== evaluationPairs.length ||
        !hasExactUniqueStrings(definitionIds, expectedQuestionIds) ||
        !hasExactUniqueStrings(evaluationQuestionIds, expectedQuestionIds) ||
        !hasExactUniqueStrings(
            [...aggregatedByQuestionId.keys()],
            expectedQuestionIds,
        ) ||
        !hasExactUniqueStrings(answerIds, expectedQuestionIds) ||
        !hasExactUniqueStrings(
            certificate.contextPlans.map(({ questionId }) => questionId),
            expectedQuestionIds,
        )
    ) {
        throw new Error(
            "Detail certificate does not exactly cover its requested questions.",
        );
    }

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
        !sourceManifestMatchesInput(certificate, scope.input)
    ) {
        throw new Error(
            "Detail certificate integrity or source identity is invalid.",
        );
    }

    const definitionsById = new Map(
        certificate.questionDefinitions.map((definition) => [
            definition.id,
            definition,
        ]),
    );
    for (const question of batch) {
        const definition = definitionsById.get(question.id);
        const aggregated = aggregatedByQuestionId.get(question.id);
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
            definition.parentRule.version !== 1 ||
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
            throw new Error(
                "Detail answer does not match its canonical question evaluation.",
            );
        }
    }
    return certificate;
};
