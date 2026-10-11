import type { NoulQuestion } from "@/src/type/review/request.ts";
import type { ReviewSourceName } from "@/src/type/review/source.ts";

type ReviewTarget = "change" | "project";

type ReviewTargetPolicy = {
    subject: string;
    violation: string;
    noViolation: string;
};

const REVIEW_TARGET_POLICIES = {
    change: {
        subject: "the supplied change",
        violation:
            "The supplied change introduces or materially worsens this specific violation, with concrete evidence in the supplied diff or context.",
        noViolation:
            "The supplied change does not introduce or materially worsen this specific violation, or the rule is not applicable to the change.",
    },
    project: {
        subject: "the supplied project source",
        violation:
            "The supplied project source exhibits this specific violation, with concrete evidence in the supplied code.",
        noViolation:
            "The supplied project source does not exhibit this specific violation, or the rule is not applicable to the project.",
    },
} as const satisfies Record<ReviewTarget, ReviewTargetPolicy>;

const buildQuestions = (target: ReviewTarget) => {
    const policy = REVIEW_TARGET_POLICIES[target];
    const violation = (instructions: string) =>
        ({
            type: "noul",
            instructions: instructions.replaceAll(
                "the staged change",
                policy.subject,
            ),
            criteria: {
                true: policy.violation,
                false: policy.noViolation,
            },
        }) satisfies NoulQuestion;

    return {
        // 関数型プログラミングの原則

        F01_SHARED_MUTABLE_STATE: violation(
            [
                "Does the staged change introduce mutable state that is shared",
                "across multiple functions, objects, components, threads, tasks,",
                "or execution contexts when that sharing is not reasonably necessary?",
            ].join(" "),
        ),

        F02_MUTATION_SCOPE: violation(
            [
                "Does the staged change allow mutable state to live, escape, or",
                "propagate beyond the narrowest scope reasonably required for",
                "the operation?",
            ].join(" "),
        ),

        F03_EFFECT_SEPARATION: violation(
            [
                "Does the staged change unnecessarily mix external side effects",
                "such as I/O, network access, persistence, filesystem operations,",
                "logging, process interaction, or external mutation with computation",
                "that could reasonably remain independent of those effects?",
            ].join(" "),
        ),

        F04_EFFECT_LOCALITY: violation(
            [
                "Does the staged change perform observable side effects in locations",
                "where those effects are hidden, surprising, difficult to identify,",
                "or difficult to control from the calling code?",
            ].join(" "),
        ),

        F05_HIDDEN_STATE_DEPENDENCY: violation(
            [
                "Does the staged change make logic depend on global state, singleton",
                "state, ambient context, implicit mutable state, or another hidden",
                "runtime dependency instead of making that dependency explicit?",
            ].join(" "),
        ),

        F06_NONDETERMINISTIC_INPUT: violation(
            [
                "Does the staged change make otherwise deterministic business or",
                "computational logic directly depend on time, randomness, environment",
                "state, process state, or another non-deterministic input that could",
                "reasonably be supplied explicitly? Do not count an executable",
                "entrypoint that reads those values and passes them explicitly into",
                "the operation that uses them.",
            ].join(" "),
        ),

        F07_EXPLICIT_DATA_FLOW: violation(
            [
                "Does the staged change make the flow of data between inputs,",
                "transformations, and outputs unnecessarily implicit, indirect,",
                "or difficult to trace?",
            ].join(" "),
        ),

        F08_VALUE_TRANSFORMATION: violation(
            [
                "Does the staged change coordinate computation through mutable",
                "intermediate state where direct transformations from input values",
                "to output values would reasonably provide clearer and simpler",
                "data flow?",
            ].join(" "),
        ),

        F09_FUNCTION_COMPOSITION: violation(
            [
                "Within a single coherent responsibility, does the staged change",
                "couple multiple meaningful data transformations into a monolithic",
                "procedure where composition of smaller operations would reasonably",
                "improve clarity, testability, or reuse without merely splitting code",
                "for stylistic reasons?",
            ].join(" "),
        ),

        F10_FAILURE_AS_DATA: violation(
            [
                "Does the staged change hide an expected and recoverable failure",
                "behind exceptions, sentinel values, null-like values, implicit state,",
                "or another indirect mechanism where the failure could reasonably",
                "be represented explicitly in the return value or type system? Do not",
                "count an infrastructure adapter that propagates an operational error",
                "to a workflow boundary which converts it to an explicit outcome.",
            ].join(" "),
        ),

        // SOLID原則

        // 単一責任の原則
        S01_TYPE_MODULE_RESPONSIBILITY: violation(
            [
                "Does the staged change cause a type, class, struct, object, or module",
                "to contain multiple distinct responsibilities that have different",
                "reasons to change independently of one another? Several closely",
                "related operations over the same concern, including source variants",
                "of one collection policy, remain one module responsibility.",
            ].join(" "),
        ),

        S02_FUNCTION_RESPONSIBILITY: violation(
            [
                "Irrespective of function size or coding style, does the staged change",
                "cause a function or method to own or coordinate multiple distinct",
                "responsibilities that have different reasons to change? Validation,",
                "setup, ordered steps, and cleanup serving one named operation count",
                "as that operation rather than separate responsibilities.",
            ].join(" "),
        ),

        // オープン・クローズドの原則
        S03_VARIANT_EXTENSION: violation(
            [
                "Does the staged change create or expand conditional branches,",
                "type checks, switch statements, or equivalent dispatch logic over an",
                "open-ended family that must repeatedly be modified whenever another",
                "variant of the same concept is introduced? Do not count a finite",
                "protocol, CLI grammar, status mapping, or input-state distinction.",
            ].join(" "),
        ),

        S04_BEHAVIOR_EXTENSION: violation(
            [
                "Does the staged change make adding another implementation of an",
                "established behavior require modification of stable consumers or",
                "core logic where an appropriate extension boundary could reasonably",
                "allow the new behavior to be added without those modifications?",
            ].join(" "),
        ),

        // リスコフの置換原則
        S05_LSP_PRECONDITIONS: violation(
            [
                "Does the staged change introduce an implementation or subtype that",
                "requires stronger preconditions than the abstraction or contract",
                "that it is expected to satisfy?",
            ].join(" "),
        ),

        S06_LSP_POSTCONDITIONS: violation(
            [
                "Does the staged change introduce an implementation or subtype that",
                "provides weaker postconditions, guarantees, or results than the",
                "abstraction or contract that it is expected to satisfy?",
            ].join(" "),
        ),

        S07_LSP_BEHAVIORAL_COMPATIBILITY: violation(
            [
                "Does the staged change introduce an implementation or subtype whose",
                "observable behavior violates invariants or reasonable behavioral",
                "expectations established by the abstraction it implements? A callback",
                "that returns one of the result variants allowed by its function type",
                "is compatible unless the caller contract promises otherwise.",
            ].join(" "),
        ),

        // インターフェース分離の原則
        S08_CONSUMER_INTERFACE: violation(
            [
                "Does the staged change make a consumer depend on interface methods,",
                "operations, data, or capabilities that the consumer does not need?",
            ].join(" "),
        ),

        S09_IMPLEMENTATION_INTERFACE: violation(
            [
                "Does the staged change make an implementation provide interface",
                "methods or capabilities that are irrelevant, unsupported,",
                "meaningless, or inappropriate for that implementation?",
            ].join(" "),
        ),

        // 依存性逆転の原則
        S10_DEPENDENCY_INVERSION: violation(
            [
                "Does the staged change make high-level policy depend directly on a",
                "concrete low-level implementation that can vary independently of",
                "that policy, where introducing or using an appropriate abstraction",
                "would reasonably reduce meaningful structural coupling? A parameter",
                "object of callback capabilities or a structural function type is an",
                "abstraction boundary; do not require a class or nominal interface.",
                "Do not count an executable composition root whose responsibility is",
                "to select and wire concrete implementations to those abstractions.",
            ].join(" "),
        ),
    } as const;
};

export const QUESTIONS = buildQuestions("change");
export const PROJECT_QUESTIONS = buildQuestions("project");

/**
 * Returns the canonical question set for a review source mode.
 * @param source Project mode selects project questions; every change mode uses change questions.
 */
export const questionsForSource = (source: ReviewSourceName) =>
    source === "project" ? PROJECT_QUESTIONS : QUESTIONS;

/**
 * Looks up a rule's exact source-mode question, or returns undefined for unknown rules.
 * @param source The mode used to choose project or change wording.
 * @param rule The exact rule identifier to look up.
 */
export const questionForSource = (source: ReviewSourceName, rule: string) =>
    Object.entries(questionsForSource(source)).find(([id]) => id === rule)?.[1];

export type AuditDependencyRelation = {
    id: string;
    from: string;
    to: string;
    relation: string;
};

/**
 * `whole-context` requires one request to carry every required source byte.
 * `source-partitions` permits deterministic line-aligned context partitions when
 * that context exceeds the selected binding's budget; each partition is evaluated
 * locally and the obligation takes the maximum partition probability.
 */
export type AuditContextPolicy = "whole-context" | "source-partitions";

/**
 * A source location that a question is about. With `source-partitions`, an
 * anchored question is asked only in partitions holding the anchored lines.
 */
export type AuditContextAnchor = {
    path: string;
    startLine: number;
    endLine: number;
};

export type AuditRuleDefinition = {
    id: string;
    version: number;
    questionId: string;
    parentRuleId: string;
    scope: "global" | "file" | "relation";
    requiredSources: readonly string[];
    dependencyRelations: readonly AuditDependencyRelation[];
    enabled: boolean;
    exclusionReason?: string;
    origin?: "builtin" | "custom" | "derived";
    /** Absent means `whole-context`, preserving the original single-request contract. */
    contextPolicy?: AuditContextPolicy;
    /** Locations the question evaluates; other context is supporting evidence only. */
    contextAnchors?: readonly AuditContextAnchor[];
};

export const contextPolicyFor = (
    rule: Pick<AuditRuleDefinition, "contextPolicy">,
): AuditContextPolicy => rule.contextPolicy ?? "whole-context";

export const DEFAULT_AUDIT_RULE_IDS = Object.keys(QUESTIONS).toSorted();

export const DEFAULT_AUDIT_RULES = DEFAULT_AUDIT_RULE_IDS.map(
    (id) =>
        ({
            id,
            version: 1,
            questionId: id,
            parentRuleId: id,
            scope: "global",
            requiredSources: ["@target"],
            dependencyRelations: [],
            enabled: true,
            origin: "builtin",
            contextPolicy: "source-partitions",
        }) as const satisfies AuditRuleDefinition,
);
