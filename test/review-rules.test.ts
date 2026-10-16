import { expect, test } from "bun:test";
import { DETAIL_FOCUS_POLICY } from "@/src/review/details/questions.ts";
import {
    PROJECT_QUESTIONS,
    QUESTIONS,
    questionForSource,
} from "@/src/review/rules.ts";
import { buildReviewState } from "@/src/review/state.ts";
import type { NoulQuestion } from "@/src/type/review/request.ts";
import type { ReviewInput } from "@/src/type/review/source.ts";

const RULE_IDS = [
    "F01_SHARED_MUTABLE_STATE",
    "F02_MUTATION_SCOPE",
    "F03_EFFECT_SEPARATION",
    "F04_EFFECT_LOCALITY",
    "F05_HIDDEN_STATE_DEPENDENCY",
    "F06_NONDETERMINISTIC_INPUT",
    "F07_EXPLICIT_DATA_FLOW",
    "F08_VALUE_TRANSFORMATION",
    "F09_FUNCTION_COMPOSITION",
    "F10_FAILURE_AS_DATA",
    "S01_TYPE_MODULE_RESPONSIBILITY",
    "S02_FUNCTION_RESPONSIBILITY",
    "S03_VARIANT_EXTENSION",
    "S04_BEHAVIOR_EXTENSION",
    "S05_LSP_PRECONDITIONS",
    "S06_LSP_POSTCONDITIONS",
    "S07_LSP_BEHAVIORAL_COMPATIBILITY",
    "S08_CONSUMER_INTERFACE",
    "S09_IMPLEMENTATION_INTERFACE",
    "S10_DEPENDENCY_INVERSION",
];

/**
 * Wording that refers to a change or diff, so it cannot describe project
 * source. Project questions deliberately keep the change questions' verbs,
 * such as introduce (see docs/decision-provider-research.md).
 */
const CHANGE_WORDING = [
    /\bstaged\b/i,
    /\bworsen/i,
    /\bthe (?:supplied )?change\b/i,
    /\bdiff\b/i,
    /\bchanged\b/i,
    /\bnewly\b/i,
];

/** Syntax or type-system vocabulary of particular languages. */
const LANGUAGE_SPECIFIC_WORDING = [
    /discriminated union/i,
    /structural function type/i,
    /\bfunction type\b/i,
    /nominal interface/i,
    /parameter object/i,
    /switch statement/i,
];

const input = (source: "diff" | "project"): ReviewInput => ({
    source,
    labels: {
        change: source === "diff" ? "git diff" : "project",
        noChanges: "No changes.",
        noReviewableChanges: "No reviewable source.",
        noDiff: "No diff.",
    },
    changedPaths: [],
    reviewablePaths: [],
    diff: "",
    sourceContext: [],
    skippedSensitive: [],
    skippedGenerated: [],
    skippedUnsupported: [],
});

const questionTexts = (questions: Readonly<Record<string, NoulQuestion>>) =>
    Object.entries(questions).map(
        ([id, { instructions, criteria }]) =>
            [
                id,
                [instructions, criteria?.true ?? "", criteria?.false ?? ""],
            ] as const,
    );

/** `id: matched text` for every pattern found in the texts. */
const matchesIn = (
    texts: readonly (readonly [string, readonly string[]])[],
    patterns: readonly RegExp[],
) =>
    texts.flatMap(([id, values]) =>
        values.flatMap((value) =>
            patterns.flatMap((pattern) => {
                const match = value.match(pattern);
                return match ? [`${id}: ${match[0]}`] : [];
            }),
        ),
    );

test("every rule has separately written change and project questions", () => {
    expect(Object.keys(QUESTIONS)).toEqual(RULE_IDS);
    expect(Object.keys(PROJECT_QUESTIONS)).toEqual(RULE_IDS);
    for (const id of RULE_IDS) {
        const change = questionForSource("diff", id);
        const project = questionForSource("project", id);
        expect(change?.instructions).toMatch(/\bdoes the supplied change\b/i);
        expect(project?.instructions).toMatch(
            /\bdoes the supplied project source\b/i,
        );
        expect(project?.instructions).not.toBe(change?.instructions);
        expect(change?.criteria?.true).toStartWith(
            "The supplied change introduces or materially worsens",
        );
        expect(project?.criteria?.true).toStartWith(
            "The supplied project source exhibits",
        );
    }
});

test("project questions and criteria do not refer to a change or diff", () => {
    expect(matchesIn(questionTexts(PROJECT_QUESTIONS), CHANGE_WORDING)).toEqual(
        [],
    );
});

test("questions and evaluation policy avoid language-specific vocabulary", () => {
    const states = [
        buildReviewState(input("project"), { partitioned: false }),
        buildReviewState(
            input("project"),
            { partitioned: true, contextPartition: true },
            DETAIL_FOCUS_POLICY,
        ),
        buildReviewState(input("diff"), {
            partitioned: false,
            contextPartition: true,
        }),
    ];
    const texts = [
        ...questionTexts(QUESTIONS),
        ...questionTexts(PROJECT_QUESTIONS),
        ...states.map(
            ({ review_source, task, evaluation_policy }) =>
                [review_source, [task, ...evaluation_policy]] as const,
        ),
    ];
    expect(matchesIn(texts, LANGUAGE_SPECIFIC_WORDING)).toEqual([]);
});
