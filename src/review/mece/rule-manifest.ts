import { compareStrings } from "@/src/review/audit/value.ts";
import type {
    AuditContextAnchor,
    AuditRuleDefinition,
} from "@/src/review/rules.ts";
import {
    contextPolicyFor,
    DEFAULT_AUDIT_RULE_IDS,
    DEFAULT_AUDIT_RULES,
    questionsForSource,
} from "@/src/review/rules.ts";
import type { NoulQuestion } from "@/src/type/review/request.ts";
import type { ReviewInput } from "@/src/type/review/source.ts";
import { exactSet } from "./identifiers.ts";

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
                version: 1,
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
                ...(contextAnchors === undefined
                    ? {}
                    : { contextAnchors: sortAnchors(contextAnchors) }),
            } satisfies AuditRuleDefinition;
        });
};

const validateRuleDefinitions = (rules: readonly AuditRuleDefinition[]) => {
    if (rules.length === 0) throw new Error("MECE rule set is empty.");
    const ids = new Set<string>();
    const questionIds = new Set<string>();
    for (const rule of rules) {
        if (
            rule.id.trim().length === 0 ||
            !Number.isSafeInteger(rule.version) ||
            rule.version < 1 ||
            rule.questionId.trim().length === 0 ||
            rule.parentRuleId.trim().length === 0 ||
            ids.has(rule.id) ||
            questionIds.has(rule.questionId) ||
            !Array.isArray(rule.requiredSources) ||
            !Array.isArray(rule.dependencyRelations)
        ) {
            throw new Error(
                "MECE rule definitions must have unique, complete identities.",
            );
        }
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
                rule.contextAnchors.some(
                    (anchor) =>
                        anchor.path.trim().length === 0 ||
                        !Number.isSafeInteger(anchor.startLine) ||
                        !Number.isSafeInteger(anchor.endLine) ||
                        anchor.startLine < 1 ||
                        anchor.endLine < anchor.startLine,
                ))
        ) {
            throw new Error(
                `MECE rule ${rule.id} declares invalid context anchors.`,
            );
        }
        if (rule.scope !== "relation" && rule.dependencyRelations.length > 0) {
            throw new Error(
                `MECE rule ${rule.id} declares relations outside relation scope.`,
            );
        }
        if (
            new Set(rule.requiredSources).size !==
                rule.requiredSources.length ||
            rule.requiredSources.some((source) => source.trim().length === 0)
        ) {
            throw new Error(
                `MECE rule ${rule.id} has empty or duplicate required sources.`,
            );
        }
        const relationIds = new Set<string>();
        for (const relation of rule.dependencyRelations) {
            if (
                relation.id.trim().length === 0 ||
                relation.from.trim().length === 0 ||
                relation.to.trim().length === 0 ||
                relation.relation.trim().length === 0 ||
                relationIds.has(relation.id) ||
                !rule.requiredSources.includes(relation.from) ||
                !rule.requiredSources.includes(relation.to)
            ) {
                throw new Error(
                    `MECE relation rule ${rule.id} has an incomplete or undeclared dependency.`,
                );
            }
            relationIds.add(relation.id);
        }
        ids.add(rule.id);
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

export const questionsAndRules = (
    input: ReviewInput,
    options: CreateMecePlanOptions,
) => {
    const isDefaultUniverse =
        options.rules === undefined && options.questions === undefined;
    const declaresBuiltinUniverse =
        options.rules !== undefined &&
        options.rules.length > 0 &&
        options.rules.every(({ origin }) => origin === "builtin");
    const rules =
        options.rules === undefined
            ? options.questions === undefined
                ? DEFAULT_AUDIT_RULES.map((rule) => cloneRule(rule, "builtin"))
                : derivedRulesFor(
                      options.questions,
                      input,
                      options.questionAnchors,
                  )
            : options.rules.map((rule) => cloneRule(rule, "custom"));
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
    const sortedRules = validateRuleDefinitions(rules);
    const expectedRuleIds =
        isDefaultUniverse || declaresBuiltinUniverse
            ? DEFAULT_AUDIT_RULE_IDS
            : sortedRules.map(({ id }) => id);
    exactSet(
        expectedRuleIds,
        sortedRules.map(({ id }) => id),
        "expected rule IDs",
    );

    const canonicalQuestions: Record<string, NoulQuestion> = structuredClone(
        questionsForSource(input.source),
    );
    const questions =
        options.questions ??
        Object.fromEntries(
            sortedRules
                .filter(({ enabled }) => enabled)
                .map((rule) => {
                    const question = canonicalQuestions[rule.questionId];
                    if (question === undefined) {
                        throw new Error(
                            `MECE rule ${rule.id} references an unloaded question ${rule.questionId}.`,
                        );
                    }
                    return [rule.questionId, question];
                }),
        );
    const expectedQuestionIds = sortedRules
        .filter(({ enabled }) => enabled)
        .map(({ questionId }) => questionId);
    exactSet(
        expectedQuestionIds,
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
    return {
        expectedRuleIds: [...expectedRuleIds],
        rules: sortedRules,
        questions,
    };
};
