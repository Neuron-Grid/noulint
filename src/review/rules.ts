import { deepFreeze } from "@/src/review/immutable.ts";
import type { NoulQuestion } from "@/src/type/review/request.ts";
import type { ReviewSourceName } from "@/src/type/review/source.ts";

type ReviewTarget = "change" | "project";

type ReviewTargetPolicy = {
    violation: string;
    noViolation: string;
};

type RuleInstructions = Record<ReviewTarget, readonly string[]> & {
    criteria?: NonNullable<NoulQuestion["criteria"]>;
};

const REVIEW_TARGET_POLICIES = {
    change: {
        violation:
            "The supplied change introduces or materially worsens this specific violation, with concrete evidence in the supplied diff or context.",
        noViolation:
            "The supplied change does not introduce or materially worsen this specific violation, or the rule is not applicable to the change.",
    },
    project: {
        violation:
            "The supplied project source exhibits this specific violation, with concrete evidence in the supplied code.",
        noViolation:
            "The supplied project source does not exhibit this specific violation, or the rule is not applicable to the project.",
    },
} as const satisfies Record<ReviewTarget, ReviewTargetPolicy>;

/**
 * Each rule's question, written once per review target. The change text asks
 * about the supplied change, and the project text asks the same question about
 * the supplied project source. Target criteria include rule-specific boundaries.
 * Wording shared by both texts stays on identical lines so that a pair can be
 * compared line by line.
 */
const RULE_INSTRUCTIONS = {
    // 関数型プログラミングの原則

    F01_SHARED_MUTABLE_STATE: {
        change: [
            "Does the supplied change introduce mutable state that is shared",
            "across multiple functions, objects, components, threads, tasks,",
            "or execution contexts when that sharing is not reasonably necessary?",
        ],
        project: [
            "Does the supplied project source introduce mutable state that is shared",
            "across multiple functions, objects, components, threads, tasks,",
            "or execution contexts when that sharing is not reasonably necessary?",
        ],
    },

    F02_MUTATION_SCOPE: {
        change: [
            "Does the supplied change allow mutable state to live, escape, or propagate",
            "beyond the narrowest scope reasonably required for the operation?",
        ],
        project: [
            "Does the supplied project source allow mutable state to live, escape, or propagate",
            "beyond the narrowest scope reasonably required for the operation?",
        ],
    },

    F03_EFFECT_SEPARATION: {
        change: [
            "Does the supplied change unnecessarily mix",
            "external side effects such as I/O, network access, persistence,",
            "filesystem operations, logging, process interaction, or external",
            "mutation with computation that could reasonably remain independent",
            "of those effects?",
        ],
        project: [
            "Does the supplied project source unnecessarily mix",
            "external side effects such as I/O, network access, persistence,",
            "filesystem operations, logging, process interaction, or external",
            "mutation with computation that could reasonably remain independent",
            "of those effects?",
        ],
    },

    F04_EFFECT_LOCALITY: {
        change: [
            "Does the supplied change perform observable side effects",
            "in locations where those effects are hidden, surprising, difficult to identify,",
            "or difficult to control from the calling code?",
        ],
        project: [
            "Does the supplied project source perform observable side effects",
            "in locations where those effects are hidden, surprising, difficult to identify,",
            "or difficult to control from the calling code?",
        ],
    },

    F05_HIDDEN_STATE_DEPENDENCY: {
        change: [
            "Does the supplied change make logic depend on",
            "global state, singleton state, ambient context, implicit mutable state, or",
            "another hidden runtime dependency instead of making that dependency explicit?",
        ],
        project: [
            "Does the supplied project source make logic depend on",
            "global state, singleton state, ambient context, implicit mutable state, or",
            "another hidden runtime dependency instead of making that dependency explicit?",
        ],
    },

    F06_NONDETERMINISTIC_INPUT: {
        change: [
            "Does the supplied change make otherwise deterministic",
            "business or computational logic directly depend on",
            "time, randomness, environment state, process state, or another",
            "non-deterministic input that it reads itself instead of receiving it",
            "as a parameter or injected dependency?",
            "Do not count an executable entrypoint that reads those values and",
            "passes them explicitly into the operation that uses them.",
        ],
        project: [
            "Does the supplied project source make otherwise deterministic",
            "business or computational logic directly depend on",
            "time, randomness, environment state, process state, or another",
            "non-deterministic input that it reads itself instead of receiving it",
            "as a parameter or injected dependency?",
            "Do not count an executable entrypoint that reads those values and",
            "passes them explicitly into the operation that uses them.",
        ],
        criteria: {
            true: "Otherwise deterministic business or computational logic reads time, randomness, environment state, process state, or another non-deterministic input itself, so its result is not determined by its parameters and injected dependencies.",
            false: "The otherwise deterministic logic receives each such value as a parameter or injected dependency, or an infrastructure adapter whose own responsibility is to interact with the process, environment, clock, or another external system reads the input and the otherwise deterministic logic receives that value as a parameter or injected dependency; such an adapter is not otherwise deterministic logic even though its result varies with the state it reads.",
        },
    },

    F07_EXPLICIT_DATA_FLOW: {
        change: [
            "Does the supplied change",
            "route values through implicit or indirect channels between transformations?",
        ],
        project: [
            "Does the supplied project source",
            "route values through implicit or indirect channels between transformations?",
        ],
        criteria: {
            true: "Tracing a value from input to output requires following hidden state changes, call-order-dependent communication, or another indirect channel rather than explicit data dependencies.",
            false: "Inputs, transformations, and outputs expose their data dependencies directly. A local implementation detail with explicit data flow is not a hidden channel.",
        },
    },

    F08_VALUE_TRANSFORMATION: {
        change: [
            "Does the supplied change coordinate computation",
            "through mutable intermediate state where direct transformations from",
            "input values to output values would reasonably provide clearer and",
            "simpler data flow?",
        ],
        project: [
            "Does the supplied project source coordinate computation",
            "through mutable intermediate state where direct transformations from",
            "input values to output values would reasonably provide clearer and",
            "simpler data flow?",
        ],
    },

    F09_FUNCTION_COMPOSITION: {
        change: [
            "Within a single coherent responsibility, does the supplied change",
            "couple multiple meaningful data transformations into",
            "a monolithic procedure where composition of smaller operations would",
            "reasonably improve clarity, testability, or reuse without merely",
            "splitting code for stylistic reasons?",
        ],
        project: [
            "Within a single coherent responsibility, does the supplied project source",
            "couple multiple meaningful data transformations into",
            "a monolithic procedure where composition of smaller operations would",
            "reasonably improve clarity, testability, or reuse without merely",
            "splitting code for stylistic reasons?",
        ],
    },

    F10_FAILURE_AS_DATA: {
        change: [
            "Does the supplied change hide an expected and recoverable failure",
            "behind exceptions, panics, sentinel values, null-like values,",
            "implicit state, or another indirect mechanism where the failure could",
            "reasonably be represented explicitly in the return value or its",
            "declared type? Do not count an infrastructure adapter that propagates",
            "an operational error to a workflow boundary which converts it to an",
            "explicit outcome.",
        ],
        project: [
            "Does the supplied project source hide an expected and recoverable failure",
            "behind exceptions, panics, sentinel values, null-like values,",
            "implicit state, or another indirect mechanism where the failure could",
            "reasonably be represented explicitly in the return value or its",
            "declared type? Do not count an infrastructure adapter that propagates",
            "an operational error to a workflow boundary which converts it to an",
            "explicit outcome.",
        ],
    },

    // SOLID原則

    // 単一責任の原則
    S01_TYPE_MODULE_RESPONSIBILITY: {
        change: [
            "Does the supplied change cause",
            "a type, class, struct, object, or module to contain",
            "multiple distinct responsibilities that have different reasons to change",
            "independently of one another? Several closely related operations over",
            "the same concern remain one module responsibility.",
        ],
        project: [
            "Does the supplied project source cause",
            "a type, class, struct, object, or module to contain",
            "multiple distinct responsibilities that have different reasons to change",
            "independently of one another? Several closely related operations over",
            "the same concern remain one module responsibility.",
        ],
    },

    S02_FUNCTION_RESPONSIBILITY: {
        change: [
            "Irrespective of function size or coding style, does the supplied change",
            "cause a function or method to own or coordinate",
            "multiple distinct responsibilities that have different reasons to change?",
            "Validation, setup, ordered steps, and cleanup serving one named",
            "operation count as that operation rather than separate responsibilities.",
        ],
        project: [
            "Irrespective of function size or coding style, does the supplied project source",
            "cause a function or method to own or coordinate",
            "multiple distinct responsibilities that have different reasons to change?",
            "Validation, setup, ordered steps, and cleanup serving one named",
            "operation count as that operation rather than separate responsibilities.",
        ],
    },

    // オープン・クローズドの原則
    S03_VARIANT_EXTENSION: {
        change: [
            "Does the supplied change",
            "encode variant-specific behavior in existing conditional dispatch?",
        ],
        project: [
            "Does the supplied project source",
            "encode variant-specific behavior in existing conditional dispatch?",
        ],
        criteria: {
            true: "The code enumerates concrete variants of an open-ended family in conditionals, type checks, or equivalent dispatch, so supporting another variant requires editing that existing dispatch logic.",
            false: "Supporting another variant requires no edits to existing dispatch logic, or the dispatch is an exhaustive mapping over a finite set such as a protocol, CLI grammar, status set, release targets, or input-state distinction; such a mapping is not an open-ended family even when adding a member updates it.",
        },
    },

    S04_BEHAVIOR_EXTENSION: {
        change: [
            "Does the supplied change make adding another implementation of",
            "an established behavior require modification of stable consumers or",
            "core logic where an appropriate extension boundary could reasonably",
            "allow the new behavior to be added without those modifications?",
        ],
        project: [
            "Does the supplied project source make adding another implementation of",
            "an established behavior require modification of stable consumers or",
            "core logic where an appropriate extension boundary could reasonably",
            "allow the new behavior to be added without those modifications?",
        ],
        criteria: {
            true: "The behavior has an open-ended set of implementations, and adding another implementation requires editing stable consumers or core logic that hard-code the existing implementations.",
            false: "Adding another implementation requires no edits to stable consumers or core logic, or the code is an exhaustive mapping over a finite set such as a protocol, CLI grammar, status set, release targets, or input-state distinction; such a mapping is not an open-ended set of implementations even when adding a member updates it.",
        },
    },

    // リスコフの置換原則
    S05_LSP_PRECONDITIONS: {
        change: [
            "Does the supplied change introduce",
            "an implementation or subtype that requires stronger preconditions than",
            "the abstraction or contract that it is expected to satisfy?",
        ],
        project: [
            "Does the supplied project source introduce",
            "an implementation or subtype that requires stronger preconditions than",
            "the abstraction or contract that it is expected to satisfy?",
        ],
    },

    S06_LSP_POSTCONDITIONS: {
        change: [
            "Does the supplied change introduce",
            "an implementation or subtype that provides weaker postconditions,",
            "guarantees, or results than the abstraction or contract that it is",
            "expected to satisfy?",
        ],
        project: [
            "Does the supplied project source introduce",
            "an implementation or subtype that provides weaker postconditions,",
            "guarantees, or results than the abstraction or contract that it is",
            "expected to satisfy?",
        ],
    },

    S07_LSP_BEHAVIORAL_COMPATIBILITY: {
        change: [
            "Does the supplied change introduce",
            "an implementation or subtype whose observable behavior violates",
            "invariants or reasonable behavioral expectations established by the",
            "abstraction it implements? A callback, closure, or other function value",
            "that returns one of the outcomes allowed by its declared signature is",
            "compatible unless the caller contract promises otherwise.",
        ],
        project: [
            "Does the supplied project source introduce",
            "an implementation or subtype whose observable behavior violates",
            "invariants or reasonable behavioral expectations established by the",
            "abstraction it implements? A callback, closure, or other function value",
            "that returns one of the outcomes allowed by its declared signature is",
            "compatible unless the caller contract promises otherwise.",
        ],
    },

    // インターフェース分離の原則
    S08_CONSUMER_INTERFACE: {
        change: [
            "Does the supplied change",
            "make a consumer require operations, data, or capabilities it does not use?",
        ],
        project: [
            "Does the supplied project source",
            "make a consumer require operations, data, or capabilities it does not use?",
        ],
        criteria: {
            true: "The consumer's required dependency includes operations, data, or capabilities outside what it uses, so satisfying that dependency requires supplying unused members.",
            false: "The consumer's required dependencies are limited to what it uses. A data record whose fields are consumed, or an injected capability used by the operation, is not an unused dependency.",
        },
    },

    S09_IMPLEMENTATION_INTERFACE: {
        change: [
            "Does the supplied change make an implementation provide",
            "methods of an interface, trait, protocol, or similar abstraction, or",
            "other capabilities, that are irrelevant, unsupported, meaningless, or",
            "inappropriate for that implementation?",
        ],
        project: [
            "Does the supplied project source make an implementation provide",
            "methods of an interface, trait, protocol, or similar abstraction, or",
            "other capabilities, that are irrelevant, unsupported, meaningless, or",
            "inappropriate for that implementation?",
        ],
    },

    // 依存性逆転の原則
    S10_DEPENDENCY_INVERSION: {
        change: [
            "Does the supplied change make high-level policy depend directly on",
            "a concrete low-level implementation that can vary independently of",
            "that policy, where introducing or using an appropriate abstraction",
            "would reasonably reduce meaningful structural coupling?",
            "A parameter that supplies behavior as function values, such as a",
            "callback, a closure, or a record of functions, is an abstraction",
            "boundary; do not require a class or a named interface, trait, or",
            "protocol. Do not count an executable composition root whose",
            "responsibility is to select and wire concrete implementations to",
            "those abstractions.",
        ],
        project: [
            "Does the supplied project source make high-level policy depend directly on",
            "a concrete low-level implementation that can vary independently of",
            "that policy, where introducing or using an appropriate abstraction",
            "would reasonably reduce meaningful structural coupling?",
            "A parameter that supplies behavior as function values, such as a",
            "callback, a closure, or a record of functions, is an abstraction",
            "boundary; do not require a class or a named interface, trait, or",
            "protocol. Do not count an executable composition root whose",
            "responsibility is to select and wire concrete implementations to",
            "those abstractions.",
        ],
    },
} as const satisfies Record<string, RuleInstructions>;

type RuleQuestionId = keyof typeof RULE_INSTRUCTIONS;

const questionFor = (
    policy: ReviewTargetPolicy,
    definition: RuleInstructions,
    target: ReviewTarget,
): NoulQuestion => ({
    type: "noul",
    instructions: definition[target].join(" "),
    criteria: {
        true: definition.criteria
            ? `${policy.violation} ${definition.criteria.true}`
            : policy.violation,
        false: definition.criteria
            ? `${policy.noViolation} ${definition.criteria.false}`
            : policy.noViolation,
    },
});

/** Every rule's question for one review target. */
const buildQuestions = (target: ReviewTarget) => {
    const policy = REVIEW_TARGET_POLICIES[target];
    return deepFreeze(
        Object.fromEntries(
            Object.entries(RULE_INSTRUCTIONS).map(([id, texts]) => [
                id,
                questionFor(policy, texts, target),
            ]),
        ),
    ) as Readonly<Record<RuleQuestionId, NoulQuestion>>;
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
