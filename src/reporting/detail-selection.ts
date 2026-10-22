import { validateDetailLimit } from "@/src/audit/details/limit.ts";
import type { ReviewDetailScope } from "@/src/audit/details/model.ts";
import type { ReviewDetailLimit } from "@/src/audit/input.ts";
import { questionsForSource } from "@/src/audit/rules.ts";
import { analyzeReviewResult } from "@/src/reporting/analysis.ts";
import type { ReviewDetailSelection } from "@/src/reporting/detail-model.ts";

/** Selects scope/rule judgments globally, using the original probabilities. */
export const selectDetailTargets = (
    scopes: readonly ReviewDetailScope[],
    limit: ReviewDetailLimit,
) => {
    validateDetailLimit(limit);
    const ruleOrder = new Map(
        Object.keys(questionsForSource("diff")).map((rule, index) => [
            rule,
            index,
        ]),
    );
    const targets = scopes
        .toSorted((left, right) => left.index - right.index)
        .flatMap((scope) =>
            analyzeReviewResult(scope.result)
                .rows.filter((row) => row.status !== "PASS")
                .map((row) => ({ scope, row })),
        )
        .sort(
            (left, right) =>
                right.row.probability - left.row.probability ||
                left.scope.index - right.scope.index ||
                (ruleOrder.get(left.row.rule) ?? ruleOrder.size) -
                    (ruleOrder.get(right.row.rule) ?? ruleOrder.size),
        );
    const selected = limit === "all" ? targets : targets.slice(0, limit);
    return {
        targets: selected,
        eligible: targets.length,
        omitted: targets.length - selected.length,
    } satisfies ReviewDetailSelection;
};
