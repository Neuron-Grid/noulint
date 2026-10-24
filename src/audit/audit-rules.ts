import { QUESTIONS } from "@/src/audit/rules.ts";

export type AuditDependencyRelation = {
    id: string;
    from: string;
    to: string;
    relation: string;
};

/**
 * `whole-context` requires one request to carry every required source byte.
 * `source-partitions` permits deterministic line-aligned context partitions when
 * that context exceeds the delivery target or binding's budget; each partition is evaluated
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
            version: 3,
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
