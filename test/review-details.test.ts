import { expect, test } from "bun:test";
import { validateDetailLimit } from "@/src/audit/details/limit.ts";
import type { ReviewDetailScope } from "@/src/audit/details/model.ts";
import type { ReviewResult } from "@/src/audit/evaluation-result.ts";
import { selectDetailTargets } from "@/src/reporting/detail-selection.ts";

const createScope = (
    index: number,
    answers: ReviewResult["answers"],
): ReviewDetailScope => ({
    index,
    partitioned: false,
    input: {
        source: "project",
        labels: {
            change: "project",
            noChanges: "No files.",
            noReviewableChanges: "No source.",
            noDiff: "No diff.",
        },
        changedPaths: ["file.ts"],
        reviewablePaths: ["file.ts"],
        diff: "",
        sourceContext: [
            {
                path: "file.ts",
                content: "const value = 1;\n",
                truncated: false,
            },
        ],
        skippedSensitive: [],
        skippedGenerated: [],
        skippedUnsupported: [],
    },
    result: {
        answers,
        model: "test-model",
        usage: { input_tokens: 1, output_tokens: 1 },
    },
});

const nonPassScope = createScope(1, {
    F01_SHARED_MUTABLE_STATE: { noul: 0.8 },
    F02_MUTATION_SCOPE: { noul: 0.95 },
    F03_EFFECT_SEPARATION: { noul: 0.7 },
    F04_EFFECT_LOCALITY: { noul: 0.3 },
});

const identities = (selection: ReturnType<typeof selectDetailTargets>) =>
    selection.targets.map(({ scope, row }) => [scope.index, row.rule]);

test("N and all count non-PASS judgments, not requests or locations", () => {
    for (const limit of [3, "all", 100] as const) {
        const selection = selectDetailTargets([nonPassScope], limit);
        expect(identities(selection)).toEqual([
            [1, "F02_MUTATION_SCOPE"],
            [1, "F01_SHARED_MUTABLE_STATE"],
            [1, "F03_EFFECT_SEPARATION"],
        ]);
        expect([selection.eligible, selection.omitted]).toEqual([3, 0]);
    }
    const one = selectDetailTargets([nonPassScope], 1);
    expect(identities(one)).toEqual([[1, "F02_MUTATION_SCOPE"]]);
    expect([one.eligible, one.omitted]).toEqual([3, 2]);
    const zero = selectDetailTargets([nonPassScope], 0);
    expect(identities(zero)).toEqual([]);
    expect([zero.eligible, zero.omitted]).toEqual([3, 3]);
});

test("selection includes UNCERTAIN and ranks raw probabilities across scopes", () => {
    const later = createScope(2, {
        F01_SHARED_MUTABLE_STATE: { noul: 0.9501 },
        F02_MUTATION_SCOPE: { noul: 0.5 },
    });
    const selected = selectDetailTargets([nonPassScope, later], 2);
    expect(identities(selected)).toEqual([
        [2, "F01_SHARED_MUTABLE_STATE"],
        [1, "F02_MUTATION_SCOPE"],
    ]);
    expect([selected.eligible, selected.omitted]).toEqual([5, 3]);
    expect(identities(selectDetailTargets([later], "all"))).toEqual([
        [2, "F01_SHARED_MUTABLE_STATE"],
        [2, "F02_MUTATION_SCOPE"],
    ]);
});

test("ties preserve scope order and defined rule order, including repeated rules", () => {
    const first = createScope(1, {
        F02_MUTATION_SCOPE: { noul: 0.8 },
        F01_SHARED_MUTABLE_STATE: { noul: 0.8 },
    });
    const second = createScope(2, { F01_SHARED_MUTABLE_STATE: { noul: 0.8 } });
    expect(identities(selectDetailTargets([second, first], "all"))).toEqual([
        [1, "F01_SHARED_MUTABLE_STATE"],
        [1, "F02_MUTATION_SCOPE"],
        [2, "F01_SHARED_MUTABLE_STATE"],
    ]);
});

test("all-PASS and empty reviews select no judgments", () => {
    expect(
        selectDetailTargets(
            [createScope(1, { F01_SHARED_MUTABLE_STATE: { noul: 0.1 } })],
            "all",
        ),
    ).toEqual({ targets: [], eligible: 0, omitted: 0 });
    expect(selectDetailTargets([], 1)).toEqual({
        targets: [],
        eligible: 0,
        omitted: 0,
    });
});

test("programmatic numeric limits must be non-negative safe integers", () => {
    for (const limit of [
        -1,
        0.5,
        Number.NaN,
        Number.POSITIVE_INFINITY,
        9007199254740992,
    ]) {
        expect(() => validateDetailLimit(limit)).toThrow(
            "non-negative safe integer or all",
        );
    }
    expect(() => validateDetailLimit(9007199254740991)).not.toThrow();
});
