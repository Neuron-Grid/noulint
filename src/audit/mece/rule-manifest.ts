import type {
    AuditContextAnchor,
    AuditRuleDefinition,
} from "@/src/audit/audit-rules.ts";
import {
    contextPolicyFor,
    DEFAULT_AUDIT_RULE_IDS,
    DEFAULT_AUDIT_RULES,
} from "@/src/audit/audit-rules.ts";
import { compareStrings } from "@/src/audit/coverage/value.ts";
import type { ReviewInput } from "@/src/audit/input.ts";
import { exactSet } from "@/src/audit/mece/identifiers.ts";
import type { NoulQuestion } from "@/src/audit/questions.ts";
import { questionsForSource } from "@/src/audit/rules.ts";

const isNoulQuestion = (value: unknown): value is NoulQuestion =>
    typeof value === "object" &&
    value !== null &&
    "type" in value &&
    value.type === "noul" &&
    "instructions" in value &&
    typeof value.instructions === "string" &&
    value.instructions.trim().length > 0 &&
    (!Object.hasOwn(value, "criteria") ||
        ("criteria" in value &&
            typeof value.criteria === "object" &&
            value.criteria !== null &&
            "true" in value.criteria &&
            typeof value.criteria.true === "string" &&
            "false" in value.criteria &&
            typeof value.criteria.false === "string"));

const cloneRule = (
    rule: AuditRuleDefinition,
    origin: "builtin" | "custom" | "derived",
) => ({
    ...rule,
    origin: rule.origin ?? origin,
    requiredSources: [...rule.requiredSources],
    dependencyRelations: rule.dependencyRelations.map((relation) => ({
        ...relation,
    })),
    ...(rule.contextAnchors === undefined
        ? {}
        : {
              contextAnchors: rule.contextAnchors.map((anchor) => ({
                  ...anchor,
              })),
          }),
});

const sortAnchors = (anchors: readonly AuditContextAnchor[]) =>
    anchors.toSorted(
        (left, right) =>
            compareStrings(left.path, right.path) ||
            left.startLine - right.startLine ||
            left.endLine - right.endLine,
    );

/**
 * Derives one global rule per supplied question. A question under a built-in
 * parent inherits that parent's context policy; supplied anchors locate it.
 */
const derivedRulesFor = (
    questions: Record<string, NoulQuestion>,
    input: ReviewInput,
    anchors: Record<string, readonly AuditContextAnchor[]> = {},
) => {
    const requiredSources = [
        ...input.reviewablePaths,
        ...(input.source === "project" ? [] : ["@diff"]),
    ].toSorted(compareStrings);
    return Object.keys(questions)
        .toSorted(compareStrings)
        .map((id) => {
            const separator = id.indexOf(":");
            const candidateParent = separator < 0 ? id : id.slice(0, separator);
            const parent = DEFAULT_AUDIT_RULES.find(
                (rule) => rule.id === candidateParent,
            );
            const contextAnchors = anchors[id];
            return {
                id,
                version: parent?.version ?? 1,
                questionId: id,
                parentRuleId: parent?.id ?? id,
                scope: "global",
                requiredSources,
                dependencyRelations: [],
                enabled: true,
                origin: "derived",
                ...(parent === undefined
                    ? {}
                    : { contextPolicy: contextPolicyFor(parent) }),
                ...(contextAnchors === undefined ||
                (parent !== undefined &&
                    contextPolicyFor(parent) !== "source-partitions")
                    ? {}
                    : { contextAnchors: sortAnchors(contextAnchors) }),
            } satisfies AuditRuleDefinition;
        });
};

/** IDs and versions must be present, and rule and question IDs unique across the set. */
const assertRuleIdentity = (
    rule: AuditRuleDefinition,
    seenRuleIds: ReadonlySet<string>,
    seenQuestionIds: ReadonlySet<string>,
) => {
    if (
        rule.id.trim().length === 0 ||
        !Number.isSafeInteger(rule.version) ||
        rule.version < 1 ||
        rule.questionId.trim().length === 0 ||
        rule.parentRuleId.trim().length === 0 ||
        seenRuleIds.has(rule.id) ||
        seenQuestionIds.has(rule.questionId) ||
        !Array.isArray(rule.requiredSources) ||
        !Array.isArray(rule.dependencyRelations)
    ) {
        throw new Error(
            "MECE rule definitions must have unique, complete identities.",
        );
    }
};

/** Only a disabled rule carries an exclusion reason, and it must carry one. */
const assertExclusionReason = (rule: AuditRuleDefinition) => {
    if (
        !rule.enabled &&
        (!rule.exclusionReason || rule.exclusionReason.trim().length === 0)
    ) {
        throw new Error(
            `Disabled MECE rule ${rule.id} requires an exclusion reason.`,
        );
    }
    if (rule.enabled && rule.exclusionReason !== undefined) {
        throw new Error(
            `Enabled MECE rule ${rule.id} cannot have an exclusion reason.`,
        );
    }
};

/** Global rules need sources; relation rules need sources and dependency relations. */
const assertScopeSources = (rule: AuditRuleDefinition) => {
    if (rule.scope === "global" && rule.requiredSources.length === 0) {
        throw new Error(
            `Global MECE rule ${rule.id} must declare required sources.`,
        );
    }
    if (
        rule.scope === "relation" &&
        (rule.requiredSources.length === 0 ||
            rule.dependencyRelations.length === 0)
    ) {
        throw new Error(
            `Relation MECE rule ${rule.id} requires sources and dependency relations.`,
        );
    }
};

const isValidAnchor = (anchor: AuditContextAnchor) =>
    anchor.path.trim().length > 0 &&
    Number.isSafeInteger(anchor.startLine) &&
    Number.isSafeInteger(anchor.endLine) &&
    anchor.startLine >= 1 &&
    anchor.endLine >= anchor.startLine;

/** A known context policy; relation context is never partitioned; anchors need partitions. */
const assertContextPolicy = (rule: AuditRuleDefinition) => {
    if (
        rule.contextPolicy !== undefined &&
        rule.contextPolicy !== "whole-context" &&
        rule.contextPolicy !== "source-partitions"
    ) {
        throw new Error(
            `MECE rule ${rule.id} declares an unknown context policy.`,
        );
    }
    if (
        rule.scope === "relation" &&
        rule.contextPolicy === "source-partitions"
    ) {
        throw new Error(
            `Relation MECE rule ${rule.id} cannot partition its dependency context.`,
        );
    }
    if (
        rule.contextAnchors !== undefined &&
        (contextPolicyFor(rule) !== "source-partitions" ||
            rule.scope === "relation" ||
            rule.contextAnchors.length === 0 ||
            !rule.contextAnchors.every(isValidAnchor))
    ) {
        throw new Error(
            `MECE rule ${rule.id} declares invalid context anchors.`,
        );
    }
};

/** Required sources are nonblank and unique; every relation joins two of them, once. */
const assertSourcesAndRelations = (rule: AuditRuleDefinition) => {
    if (rule.scope !== "relation" && rule.dependencyRelations.length > 0) {
        throw new Error(
            `MECE rule ${rule.id} declares relations outside relation scope.`,
        );
    }
    if (
        new Set(rule.requiredSources).size !== rule.requiredSources.length ||
        rule.requiredSources.some((source) => source.trim().length === 0)
    ) {
        throw new Error(
            `MECE rule ${rule.id} has empty or duplicate required sources.`,
        );
    }
    const relationIds = rule.dependencyRelations.map(({ id }) => id);
    if (
        new Set(relationIds).size !== relationIds.length ||
        rule.dependencyRelations.some(
            (relation) =>
                relation.id.trim().length === 0 ||
                relation.from.trim().length === 0 ||
                relation.to.trim().length === 0 ||
                relation.relation.trim().length === 0 ||
                !rule.requiredSources.includes(relation.from) ||
                !rule.requiredSources.includes(relation.to),
        )
    ) {
        throw new Error(
            `MECE relation rule ${rule.id} has an incomplete or undeclared dependency.`,
        );
    }
};

/** Validates every rule in order and returns the set sorted by rule ID. */
const validateRuleDefinitions = (rules: readonly AuditRuleDefinition[]) => {
    if (rules.length === 0) throw new Error("MECE rule set is empty.");
    const ruleIds = new Set<string>();
    const questionIds = new Set<string>();
    for (const rule of rules) {
        assertRuleIdentity(rule, ruleIds, questionIds);
        assertExclusionReason(rule);
        assertScopeSources(rule);
        assertContextPolicy(rule);
        assertSourcesAndRelations(rule);
        ruleIds.add(rule.id);
        questionIds.add(rule.questionId);
    }
    return rules.toSorted((left, right) => compareStrings(left.id, right.id));
};

export type CreateMecePlanOptions = {
    questions?: Record<string, NoulQuestion>;
    /** Locations for derived questions; every key must name a supplied question. */
    questionAnchors?: Record<string, readonly AuditContextAnchor[]>;
    rules?: readonly AuditRuleDefinition[];
    detailFocusPolicy?: string;
    experimentalOptIn?: boolean;
};

/** The default built-in rules, rules derived from supplied questions, or supplied custom rules. */
const rulesFor = (input: ReviewInput, options: CreateMecePlanOptions) => {
    if (options.rules !== undefined)
        return options.rules.map((rule) => cloneRule(rule, "custom"));
    if (options.questions === undefined)
        return DEFAULT_AUDIT_RULES.map((rule) => cloneRule(rule, "builtin"));
    return derivedRulesFor(options.questions, input, options.questionAnchors);
};

/** Anchors locate derived questions only, so each must name a supplied question. */
const assertAnchorsNameSuppliedQuestions = (options: CreateMecePlanOptions) => {
    const anchoredIds = Object.keys(options.questionAnchors ?? {});
    if (
        anchoredIds.length > 0 &&
        (options.rules !== undefined ||
            options.questions === undefined ||
            anchoredIds.some(
                (id) => !Object.hasOwn(options.questions ?? {}, id),
            ))
    ) {
        throw new Error(
            "MECE question anchors must name supplied derived questions.",
        );
    }
    if (
        Object.values(options.questionAnchors ?? {}).some(
            (anchors) => anchors.length === 0 || !anchors.every(isValidAnchor),
        )
    ) {
        throw new Error(
            "MECE derived questions declare invalid context anchors.",
        );
    }
};

/** The default or a declared built-in universe must load exactly the built-in rule IDs. */
const expectedRuleIdsFor = (
    options: CreateMecePlanOptions,
    sortedRules: readonly AuditRuleDefinition[],
) => {
    const isDefaultUniverse =
        options.rules === undefined && options.questions === undefined;
    const declaresBuiltinUniverse =
        options.rules !== undefined &&
        options.rules.length > 0 &&
        options.rules.every(({ origin }) => origin === "builtin");
    const expectedRuleIds =
        isDefaultUniverse || declaresBuiltinUniverse
            ? DEFAULT_AUDIT_RULE_IDS
            : sortedRules.map(({ id }) => id);
    exactSet(
        expectedRuleIds,
        sortedRules.map(({ id }) => id),
        "expected rule IDs",
    );
    return expectedRuleIds;
};

/**
 * Loads exactly one valid Noul question per enabled rule: the supplied questions,
 * or the canonical questions for the input's source mode.
 */
const questionsFor = (
    input: ReviewInput,
    options: CreateMecePlanOptions,
    sortedRules: readonly AuditRuleDefinition[],
) => {
    const enabledRules = sortedRules.filter(({ enabled }) => enabled);
    const canonicalQuestions: Record<string, NoulQuestion> = structuredClone(
        questionsForSource(input.source),
    );
    const questions =
        options.questions ??
        Object.fromEntries(
            enabledRules.map((rule) => {
                const question = canonicalQuestions[rule.questionId];
                if (question === undefined) {
                    throw new Error(
                        `MECE rule ${rule.id} references an unloaded question ${rule.questionId}.`,
                    );
                }
                return [rule.questionId, question];
            }),
        );
    exactSet(
        enabledRules.map(({ questionId }) => questionId),
        Object.keys(questions),
        "loaded question IDs",
    );
    for (const [questionId, question] of Object.entries(questions)) {
        if (!isNoulQuestion(question)) {
            throw new Error(
                `MECE question ${questionId} is not a valid Noul question.`,
            );
        }
    }
    return questions;
};

/** Selects, validates, and loads the rule and question universe for one plan. */
export const questionsAndRules = (
    input: ReviewInput,
    options: CreateMecePlanOptions,
) => {
    const rules = rulesFor(input, options);
    assertAnchorsNameSuppliedQuestions(options);
    const sortedRules = validateRuleDefinitions(rules);
    const expectedRuleIds = expectedRuleIdsFor(options, sortedRules);
    return {
        expectedRuleIds: [...expectedRuleIds],
        rules: sortedRules,
        questions: questionsFor(input, options, sortedRules),
    };
};
