import {
    checkDetailCertificate,
    hasCompleteReviewSnapshot,
} from "@/src/audit/details/integrity.ts";
import type {
    ReviewDetailResult,
    ReviewDetailScope,
    ReviewDetailTarget,
    ReviewLocalResult,
} from "@/src/audit/details/model.ts";
import {
    batchesOf,
    buildDetailWork,
    DETAIL_FOCUS_POLICY,
    type DetailQuestion,
    type DetailWork,
    duplicateQuestionIds,
    plannedQuestions,
    questionAnchorsFor,
    questionOverrideFor,
} from "@/src/audit/details/questions.ts";
import type { ReviewResult } from "@/src/audit/evaluation-result.ts";
import type { MeceCertificate } from "@/src/audit/mece.ts";
import { classify } from "@/src/audit/verdict.ts";
import type { ReviewRequest } from "@/src/engine/ports/review-request.ts";
import { settle } from "@/src/shared/async.ts";

type LocatedCandidate<Target extends ReviewDetailTarget = ReviewDetailTarget> =
    {
        work: DetailWork<Target>;
        location: ReviewLocalResult;
    };

/** One evaluated batch: the candidates located before any failure, and its verified certificate. */
type BatchOutcome<Target extends ReviewDetailTarget = ReviewDetailTarget> = {
    failed: boolean;
    certificate: MeceCertificate | undefined;
    located: readonly LocatedCandidate<Target>[];
};

const failedBatch = <Target extends ReviewDetailTarget>(
    located: readonly LocatedCandidate<Target>[],
): BatchOutcome<Target> => ({
    failed: true,
    certificate: undefined,
    located,
});

/** Locates the batch's leading answered candidates, stopping at the first missing answer. */
const locatedPrefix = <Target extends ReviewDetailTarget>(
    batch: readonly DetailQuestion<Target>[],
    answers: Readonly<Record<string, { noul?: number } | undefined>>,
) => {
    const firstMissing = batch.findIndex(
        ({ id }) => typeof answers[id]?.noul !== "number",
    );
    const answered = firstMissing === -1 ? batch : batch.slice(0, firstMissing);
    return answered.flatMap((question): LocatedCandidate<Target>[] => {
        const probability = answers[question.id]?.noul;
        return typeof probability === "number"
            ? [
                  {
                      work: question.work,
                      location: {
                          candidate: question.candidate,
                          probability,
                          status: classify(probability),
                      },
                  },
              ]
            : [];
    });
};

/**
 * Evaluates one batch. A request, certificate, or answer failure fails the
 * whole batch; locations read before a missing answer are still returned.
 */
const evaluateBatch = async <Target extends ReviewDetailTarget>(
    scope: ReviewDetailScope,
    batch: readonly DetailQuestion<Target>[],
    request: ReviewRequest,
    options: { strictCoverage: boolean; notSent: boolean },
): Promise<BatchOutcome<Target>> => {
    const { strictCoverage, notSent } = options;
    const response = await settle(() =>
        request(
            scope.input,
            { partitioned: scope.partitioned },
            {
                questionOverride: questionOverrideFor(batch),
                questionAnchors: questionAnchorsFor(batch),
                detailFocusPolicy: DETAIL_FOCUS_POLICY,
                notSent,
                validateResult: (result) =>
                    validateBatchResponse(result, scope, batch, strictCoverage),
            },
        ),
    );
    if (!response.ok) return failedBatch([]);
    const checked = strictCoverage
        ? checkDetailCertificate(response.value, scope, batch)
        : { certificate: undefined };
    if ("failure" in checked) return failedBatch([]);
    const located = locatedPrefix(batch, response.value.answers);
    return located.length === batch.length
        ? { failed: false, certificate: checked.certificate, located }
        : failedBatch(located);
};

/** Uses the same detail checks before accepting an attempt and after the request completes. */
const validateBatchResponse = <Target extends ReviewDetailTarget>(
    result: ReviewResult,
    scope: ReviewDetailScope,
    batch: readonly DetailQuestion<Target>[],
    strictCoverage: boolean,
) => {
    const checked = strictCoverage
        ? checkDetailCertificate(result, scope, batch)
        : { certificate: undefined };
    if (
        "failure" in checked ||
        locatedPrefix(batch, result.answers).length !== batch.length
    )
        throw new Error("Detail response failed validation.");
};

type ScopeDetails<Target extends ReviewDetailTarget = ReviewDetailTarget> = {
    work: DetailWork<Target>[];
    questions: DetailQuestion<Target>[];
};

/** Groups work and its planned candidate questions by scope, in first-seen order. */
const detailsByScope = <Target extends ReviewDetailTarget>(
    work: readonly DetailWork<Target>[],
): ReadonlyMap<ReviewDetailScope, ScopeDetails<Target>> =>
    new Map(
        [...Map.groupBy(work, (item) => item.target.scope)].map(
            ([scope, items]) => [
                scope,
                { work: items, questions: items.flatMap(plannedQuestions) },
            ],
        ),
    );

/**
 * A strict detail audit requires every scope to be one complete, unpartitioned
 * snapshot whose work is supported and whose candidate questions are present
 * and unique, both within and across scopes.
 */
const strictPreflightPasses = (
    groups: ReadonlyMap<ReviewDetailScope, ScopeDetails>,
) =>
    [...groups].every(
        ([scope, group]) =>
            !scope.partitioned &&
            !group.work.some(
                ({ unsupported, failed }) => unsupported || failed,
            ) &&
            !scope.input.sourceContext.some(({ truncated }) => truncated) &&
            hasCompleteReviewSnapshot(scope.input) &&
            group.questions.length > 0 &&
            duplicateQuestionIds(group.questions).size === 0,
    ) &&
    duplicateQuestionIds(
        [...groups.values()].flatMap(({ questions }) => questions),
    ).size === 0;

const detailResultFor = <Target extends ReviewDetailTarget>(
    item: DetailWork<Target>,
    locations: readonly ReviewLocalResult[],
    failed: boolean,
): ReviewDetailResult<Target> => ({
    target: item.target,
    question: item.question,
    locations: [...locations],
    status: failed
        ? "error"
        : locations.some((location) => location.status !== "PASS")
          ? "located"
          : item.unsupported
            ? "unsupported"
            : "unlocated",
    unsupported: item.unsupported,
});

type PlannedBatch<Target extends ReviewDetailTarget = ReviewDetailTarget> = {
    scope: ReviewDetailScope;
    batch: DetailQuestion<Target>[];
};

/**
 * Splits each scope's unique candidate questions into request batches; work
 * whose question ID is duplicated within its scope is returned as failed.
 */
const planBatches = <Target extends ReviewDetailTarget>(
    groups: ReadonlyMap<ReviewDetailScope, ScopeDetails<Target>>,
) =>
    [...groups].reduce<{
        batches: readonly PlannedBatch<Target>[];
        duplicated: readonly DetailWork<Target>[];
    }>(
        (plan, [scope, group]) => {
            const duplicates = duplicateQuestionIds(group.questions);
            const unique = group.questions.filter(
                ({ id }) => !duplicates.has(id),
            );
            return {
                batches: [
                    ...plan.batches,
                    ...batchesOf(unique).map((batch) => ({ scope, batch })),
                ],
                duplicated: [
                    ...plan.duplicated,
                    ...group.questions
                        .filter(({ id }) => duplicates.has(id))
                        .map(({ work }) => work),
                ],
            };
        },
        { batches: [], duplicated: [] },
    );

type EvaluatedBatch<Target extends ReviewDetailTarget = ReviewDetailTarget> =
    BatchOutcome<Target> & { batch: readonly DetailQuestion<Target>[] };

/** A certificate bundle exists only when every planned batch succeeded with its certificate. */
type DetailBundle =
    | { complete: true; certificates: readonly MeceCertificate[] }
    | { complete: false };

/**
 * Derives each detail's result from the batch outcomes, and the certificate
 * bundle when no work failed and every batch returned a certificate.
 */
const settleDetails = <Target extends ReviewDetailTarget>(
    work: readonly DetailWork<Target>[],
    plan: {
        batches: readonly PlannedBatch<Target>[];
        duplicated: readonly DetailWork<Target>[];
    },
    outcomes: readonly EvaluatedBatch<Target>[],
) => {
    const failed = new Set([
        ...work.filter((item) => item.failed),
        ...plan.duplicated,
        ...outcomes.flatMap(({ failed, batch }) =>
            failed ? batch.map(({ work }) => work) : [],
        ),
    ]);
    const located = outcomes.flatMap(({ located }) => located);
    const certificates = outcomes.flatMap(({ certificate }) =>
        certificate === undefined ? [] : [certificate],
    );
    const bundle: DetailBundle =
        certificates.length === plan.batches.length &&
        plan.batches.length > 0 &&
        failed.size === 0
            ? { complete: true, certificates }
            : { complete: false };
    return {
        bundle,
        results: work.map((item) =>
            detailResultFor(
                item,
                located
                    .filter((candidate) => candidate.work === item)
                    .map(({ location }) => location),
                failed.has(item),
            ),
        ),
    };
};

/**
 * Evaluates the selected rules against snapshot-bound location candidates.
 * Reuses the workflow's request function, preserves the original scope as context,
 * and records API or invalid-response failures without exposing their raw details.
 * Duplicate candidate questions fail their details; with strict coverage, any
 * incomplete scope fails every detail before a request is sent.
 * @param targets Selected scope/rule judgments to locate.
 * @param request The reusable request function created by `createReviewRequest`.
 * @param onCertificate Optional callback invoked once with all verified request certificates.
 * @param requireCompleteCoverage Requires verified certificates without a callback when true.
 * @example
 * const details = await evaluateReviewDetails(selection.targets, request, onCertificate);
 */
export const evaluateReviewDetails = async <Target extends ReviewDetailTarget>(
    targets: readonly Target[],
    request: ReviewRequest,
    onCertificate?: (certificates: readonly MeceCertificate[]) => void,
    requireCompleteCoverage = false,
) => {
    const strictCoverage =
        onCertificate !== undefined || requireCompleteCoverage;
    const work: DetailWork<Target>[] = targets.map((target) =>
        buildDetailWork(target),
    );
    const groups = detailsByScope(work);
    if (strictCoverage && !strictPreflightPasses(groups)) {
        return work.map((item) => detailResultFor(item, [], true));
    }

    const plan = planBatches(groups);
    const outcomes = await plan.batches.reduce<
        Promise<readonly EvaluatedBatch<Target>[]>
    >(async (previous, { scope, batch }) => {
        const outcomes = await previous;
        const outcome = await evaluateBatch(scope, batch, request, {
            strictCoverage,
            notSent: outcomes.some(({ failed }) => failed),
        });
        return [...outcomes, { ...outcome, batch }];
    }, Promise.resolve([]));
    const settled = settleDetails(work, plan, outcomes);
    if (onCertificate !== undefined && settled.bundle.complete)
        onCertificate(Object.freeze(settled.bundle.certificates));
    return settled.results;
};
