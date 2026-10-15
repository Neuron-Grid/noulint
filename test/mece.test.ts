import { expect, test } from "bun:test";

import { hash } from "@/src/review/audit.ts";
import type { AuditRuleDefinition } from "@/src/review/audit-rules.ts";
import {
    DEFAULT_AUDIT_RULE_IDS,
    DEFAULT_AUDIT_RULES,
} from "@/src/review/audit-rules.ts";
import { createContextPlan } from "@/src/review/context-plan.ts";
import {
    createFailedMeceEvaluations,
    createMeceCertificate,
    createMeceEvaluation,
    createMecePlan,
    meceEvaluationContext,
} from "@/src/review/mece.ts";
import { QUESTIONS } from "@/src/review/rules.ts";
import { createReviewSourceSnapshot } from "@/src/review/snapshot.ts";
import {
    binding,
    createInput,
    createResult,
    customOptions,
    customRule,
    firstRequest,
    question,
} from "@/test/mece-test-helpers.ts";

const expectedRelationChunks = (input: ReturnType<typeof createInput>) => {
    const encoder = new TextEncoder();
    return [
        { sourceId: "diff", byteLength: encoder.encode(input.diff).byteLength },
        {
            sourceId: "file:src/callee.ts",
            byteLength: encoder.encode("export function call() {}\n")
                .byteLength,
        },
        {
            sourceId: "file:src/caller.ts",
            byteLength: encoder.encode("call();\n").byteLength,
        },
    ].map(({ sourceId, byteLength }) => ({
        sourceId,
        startByte: 0 as const,
        endByte: byteLength,
        byteLength,
    }));
};

test("built-in rules create one project-wide obligation each, not one per file", () => {
    const input = createInput([
        {
            path: "src/a.ts",
            content: "export const a = 1;\n",
            truncated: false,
        },
        {
            path: "src/b.ts",
            content: "export const b = 2;\n",
            truncated: false,
        },
    ]);
    input.changedPaths = ["src/a.ts"];
    const plan = createMecePlan(input, binding);
    const request = firstRequest(plan);
    const evaluations = createMeceEvaluation(
        plan,
        request,
        createResult(plan, request),
    );
    const certificate = createMeceCertificate(plan, evaluations);

    expect(plan.ruleManifest.expectedRuleIds).toEqual(DEFAULT_AUDIT_RULE_IDS);
    expect(plan.sourceManifest.changedPaths).toEqual(["src/a.ts"]);
    expect(plan.sourceManifest.expectedSources).toEqual([
        "src/a.ts",
        "src/b.ts",
    ]);
    expect(plan.obligations).toHaveLength(20);
    expect(new Set(plan.obligations.map(({ ruleId }) => ruleId)).size).toBe(20);
    expect(plan.requests).toHaveLength(1);
    expect(plan.requests[0]?.obligationIds).toHaveLength(20);
    expect(plan.contextPlans[0]?.sourceIds).toEqual([
        "diff",
        "file:src/a.ts",
        "file:src/b.ts",
    ]);
    expect(Object.isFrozen(plan)).toBe(true);
    expect(Object.isFrozen(plan.contextPlans[0]?.includedChunks)).toBe(true);
    expect(Object.isFrozen(QUESTIONS.F01_SHARED_MUTABLE_STATE)).toBe(true);
    expect(certificate.planned).toHaveLength(20);
    expect(certificate.aggregated).toEqual(certificate.planned);
    expect(certificate.usage.summary.evaluationAttempts).toBe(1);
    expect(certificate.readiness.status).toBe("ready");
});

test("plans freeze independent copies instead of caller-owned input or questions", () => {
    const input = createInput();
    const originalContent = input.sourceContext[0]?.content;
    if (originalContent === undefined)
        throw new Error("Expected source content.");
    const mutableQuestion = question();
    const rule = customRule();
    const plan = createMecePlan(input, binding, {
        rules: [rule],
        questions: { [rule.questionId]: mutableQuestion },
    });
    const plannedQuestion =
        plan.contextPlans[0]?.request.questions[rule.questionId];
    if (plannedQuestion === undefined)
        throw new Error("Expected a planned question.");

    const sourceFile = input.sourceContext[0];
    if (sourceFile === undefined)
        throw new Error("Expected an input source file.");
    sourceFile.content = "mutated after planning";
    mutableQuestion.instructions = "mutated after planning";

    expect(Object.isFrozen(mutableQuestion)).toBe(false);
    expect(plannedQuestion.instructions).toBe(
        "Does this code satisfy the test rule?",
    );
    expect(plan.sourceManifest.actualSources[0]?.contentHash).toBe(
        hash(originalContent),
    );
});

test("canonical questions reject mutation and stay stable in later plans", () => {
    const questionId = "F01_SHARED_MUTABLE_STATE";
    const input = createInput();
    const firstPlan = createMecePlan(input, binding);
    const canonicalQuestion = QUESTIONS[questionId];
    const criteria = canonicalQuestion.criteria;
    if (criteria === undefined) throw new Error("Expected question criteria.");

    expect(Object.isFrozen(QUESTIONS)).toBe(true);
    expect(Object.isFrozen(canonicalQuestion)).toBe(true);
    expect(Object.isFrozen(criteria)).toBe(true);
    expect(
        Reflect.set(canonicalQuestion, "instructions", "caller mutation"),
    ).toBe(false);
    expect(Reflect.set(criteria, "true", "caller mutation")).toBe(false);

    const laterPlan = createMecePlan(createInput(), binding);
    expect(laterPlan.planHash).toBe(firstPlan.planHash);
    expect(
        laterPlan.contextPlans[0]?.request.questions[questionId]?.instructions,
    ).toBe(canonicalQuestion.instructions);
});

test("disabled rules are explicit while enabled questions load exactly", () => {
    const enabled = customRule();
    const disabled: AuditRuleDefinition = {
        ...customRule(),
        id: "disabled-rule",
        questionId: "disabled-rule",
        parentRuleId: "disabled-rule",
        enabled: false,
        exclusionReason: "Not applicable to this review.",
    };
    const plan = createMecePlan(createInput(), binding, {
        rules: [enabled, disabled],
        questions: { [enabled.questionId]: question() },
    });
    const disabledManifestRule = plan.ruleManifest.rules.find(
        ({ id }) => id === "disabled-rule",
    );
    if (disabledManifestRule === undefined)
        throw new Error("Expected the disabled rule manifest entry.");

    expect(plan.ruleManifest.expectedRuleIds).toEqual([
        "disabled-rule",
        "test-rule",
    ]);
    expect(plan.ruleManifest.loadedRuleIds).toEqual(["test-rule"]);
    expect(plan.ruleManifest.disabledRules).toEqual([
        {
            id: "disabled-rule",
            version: 1,
            definitionHash: disabledManifestRule.definitionHash,
            exclusionReason: "Not applicable to this review.",
        },
    ]);
    expect(plan.obligations.map(({ ruleId }) => ruleId)).toEqual(["test-rule"]);
});

test("relation obligations retain their declared sources, edges, and exact byte chunks", () => {
    const input = createInput([
        { path: "src/caller.ts", content: "call();\n", truncated: false },
        {
            path: "src/callee.ts",
            content: "export function call() {}\n",
            truncated: false,
        },
    ]);
    const relation = {
        id: "caller-callee",
        from: "src/caller.ts",
        to: "src/callee.ts",
        relation: "calls",
    };
    const rule = customRule(
        "relation",
        ["src/caller.ts", "src/callee.ts"],
        [relation],
    );
    const plan = createMecePlan(input, binding, customOptions(rule));
    const contextPlan = plan.contextPlans[0];
    if (contextPlan === undefined) throw new Error("Expected a context plan.");

    expect(plan.obligations).toHaveLength(1);
    expect(contextPlan.requiredSources).toEqual([
        "@diff",
        "src/callee.ts",
        "src/caller.ts",
    ]);
    expect(contextPlan.dependencyRelations).toEqual([relation]);
    expect(contextPlan.sourceIds).toEqual([
        "diff",
        "file:src/callee.ts",
        "file:src/caller.ts",
    ]);
    expect(
        contextPlan.includedChunks.map(
            ({ sourceId, startByte, endByte, byteLength }) => ({
                sourceId,
                startByte,
                endByte,
                byteLength,
            }),
        ),
    ).toEqual(expectedRelationChunks(input));
    expect(contextPlan.byteCoverage).toEqual({
        complete: true,
        coveredBytes: contextPlan.byteCoverage.totalBytes,
        totalBytes: contextPlan.byteCoverage.totalBytes,
    });
});

test("context plans freeze copies without freezing caller questions or relations", () => {
    const input = createInput();
    const mutableQuestion = question();
    const relation = {
        id: "a-depends-on-b",
        from: "src/a.ts",
        to: "src/b.ts",
        relation: "depends-on",
    };
    const plan = createContextPlan(
        input,
        {
            obligationId: "obligation-1",
            ruleId: "rule-1",
            questionId: "question-1",
            scopeId: "scope-1",
            requiredSources: ["src/a.ts"],
            sourceIds: ["diff", "file:src/a.ts"],
            missingSources: [],
            dependencyRelations: [relation],
            question: mutableQuestion,
            partitioned: false,
        },
        binding,
    );
    const plannedQuestion = plan.request.questions["question-1"];
    if (plannedQuestion === undefined)
        throw new Error("Expected the planned question.");
    const criteria = mutableQuestion.criteria;
    if (criteria === undefined) throw new Error("Expected question criteria.");
    const identityBeforeMutation = {
        id: plan.id,
        questionHash: plan.questionHash,
        requestQuestion: structuredClone(plannedQuestion),
        relations: structuredClone(plan.dependencyRelations),
    };

    expect(
        Reflect.set(mutableQuestion, "instructions", "changed by caller"),
    ).toBe(true);
    expect(Reflect.set(criteria, "true", "changed criterion")).toBe(true);
    expect(Reflect.set(relation, "from", "src/changed.ts")).toBe(true);

    expect(Object.isFrozen(mutableQuestion)).toBe(false);
    expect(Object.isFrozen(criteria)).toBe(false);
    expect(Object.isFrozen(relation)).toBe(false);
    expect(plan.id).toBe(identityBeforeMutation.id);
    expect(plan.questionHash).toBe(identityBeforeMutation.questionHash);
    expect(plan.request.questions["question-1"]).toEqual(
        identityBeforeMutation.requestQuestion,
    );
    expect(plan.dependencyRelations).toEqual(identityBeforeMutation.relations);
    expect(Object.isFrozen(plannedQuestion)).toBe(true);
    expect(Object.isFrozen(plan.dependencyRelations[0])).toBe(true);
});

test("known but excluded relation sources remain planned and fail closed", () => {
    const input = createInput();
    input.snapshot = createReviewSourceSnapshot(input, {
        expectedSources: ["src/a.ts", "src/secret.ts"],
        files: [
            {
                path: "src/a.ts",
                contentHash: hash("export const value = 1;\n"),
                identity: {
                    kind: "git",
                    mode: "100644",
                    objectId: "a".repeat(40),
                    stage: 0,
                },
            },
        ],
        exclusions: [{ path: "src/secret.ts", reason: "sensitive" }],
        directories: [],
    });
    const relation = {
        id: "visible-secret",
        from: "src/a.ts",
        to: "src/secret.ts",
        relation: "depends-on",
    };
    const rule = customRule(
        "relation",
        ["src/a.ts", "src/secret.ts"],
        [relation],
    );
    const plan = createMecePlan(input, binding, customOptions(rule));
    const contextPlan = plan.contextPlans[0];
    const request = plan.requests[0];
    if (contextPlan === undefined || request === undefined) {
        throw new Error("Expected a context plan and request.");
    }

    expect(contextPlan.missingSources).toEqual(["src/secret.ts"]);
    expect(contextPlan.capability.admitted).toBe(false);
    expect(request.admitted).toBe(false);
    expect(
        createFailedMeceEvaluations(plan, request, { reason: "not sent" })[0]
            ?.questionState,
    ).toBe("generated-not-sent");
    expect(() => createMeceCertificate(plan, [])).toThrow();
});

test("un-snapshotted exclusions remain in the expected source set and redact failures", () => {
    const input = createInput();
    input.skippedSensitive = ["src/secret.ts"];
    const relation = {
        id: "visible-secret",
        from: "src/a.ts",
        to: "src/secret.ts",
        relation: "depends-on",
    };
    const rule = customRule(
        "relation",
        ["src/a.ts", "src/secret.ts"],
        [relation],
    );
    const plan = createMecePlan(input, binding, customOptions(rule));
    const request = firstRequest(plan);

    expect(plan.sourceManifest.expectedSources).toEqual([
        "src/a.ts",
        "src/secret.ts",
    ]);
    expect(plan.sourceManifest.exclusions).toEqual([
        { path: "src/secret.ts", reason: "sensitive" },
    ]);
    expect(plan.contextPlans[0]?.missingSources).toEqual(["src/secret.ts"]);
    expect(
        createFailedMeceEvaluations(plan, request, {
            reason: new Error("api key: do-not-persist"),
        })[0]?.error.reason,
    ).not.toContain("do-not-persist");
});

test("in-memory source manifests classify changed files and verify deleted diff paths", () => {
    const input = createInput();
    input.changedPaths = ["src/a.ts", "src/gone.ts"];
    input.diff += [
        "diff --git a/src/gone.ts b/src/gone.ts",
        "deleted file mode 100644",
        "index 1234567..0000000",
        "--- a/src/gone.ts",
        "+++ /dev/null",
        "",
    ].join("\n");
    const plan = createMecePlan(input, binding);

    expect(plan.sourceManifest.expectedSources).toEqual([
        "src/a.ts",
        "src/gone.ts",
    ]);
    expect(plan.sourceManifest.exclusions).toEqual([
        { path: "src/gone.ts", reason: "diff-only" },
    ]);
    expect(plan.contextPlans[0]?.missingSources).toEqual([]);
    expect(plan.contextPlans[0]?.sourceIds).toEqual(["diff", "file:src/a.ts"]);
    expect(plan.requests.every(({ admitted }) => admitted)).toBe(true);

    expect(() =>
        createMecePlan(
            {
                ...input,
                changedPaths: ["src/a.ts", "src/not-deleted.ts"],
            },
            binding,
        ),
    ).toThrow(/not collected or verifiably deleted/);
});

test("unsupported and unreadable exclusions cannot produce a success certificate", () => {
    const input = createInput();
    input.changedPaths = ["src/a.ts", "src/unreadable.ts"];
    input.skippedUnsupported = [
        {
            path: "src/unreadable.ts",
            reason: "read-error",
            message: "private read failure detail",
        },
    ];
    const plan = createMecePlan(input, binding);

    expect(plan.sourceManifest.exclusions).toEqual([
        {
            path: "src/unreadable.ts",
            reason: "read-error",
        },
    ]);
    expect(() => createMeceCertificate(plan, [])).toThrow(
        /unsupported or unreadable/,
    );
});

test("experimental bindings require opt-in and evaluation contexts preserve that policy", () => {
    const experimentalBinding = {
        ...binding,
        capabilities: {
            ...binding.capabilities,
            readiness: {
                ...binding.capabilities.readiness,
                eligibility: "experimental-opt-in" as const,
            },
        },
    };
    const rejected = createMecePlan(
        createInput(),
        experimentalBinding,
        customOptions(),
    );
    const accepted = createMecePlan(createInput(), experimentalBinding, {
        ...customOptions(),
        experimentalOptIn: true,
    });
    const request = firstRequest(accepted);

    expect(rejected.requests[0]?.reasons).toContain(
        "experimental-provider-requires-opt-in",
    );
    expect(rejected.requests[0]?.admitted).toBe(false);
    expect(accepted.requests[0]?.admitted).toBe(true);
    expect(meceEvaluationContext(accepted, request).experimentalOptIn).toBe(
        true,
    );
});

test("enabled rules cannot lose their question declaration or duplicate identities", () => {
    const rule = customRule();
    expect(() =>
        createMecePlan(createInput(), binding, {
            rules: [rule],
            questions: {},
        }),
    ).toThrow(/loaded question IDs/);
    expect(() =>
        createMecePlan(createInput(), binding, {
            rules: [rule, { ...rule, questionId: "second-question" }],
            questions: {
                [rule.questionId]: question(),
                "second-question": question(),
            },
        }),
    ).toThrow(/unique, complete identities/);
});

test("built-in rule and question omissions remain distinct manifest failures", () => {
    const missingRuleId = "F01_SHARED_MUTABLE_STATE";
    const incompleteBuiltins = DEFAULT_AUDIT_RULES.filter(
        ({ id }) => id !== missingRuleId,
    );
    const incompleteQuestions = Object.fromEntries(
        Object.entries(QUESTIONS).filter(([id]) => id !== missingRuleId),
    );

    expect(() =>
        createMecePlan(createInput(), binding, {
            rules: incompleteBuiltins,
            questions: incompleteQuestions,
        }),
    ).toThrow(/expected rule IDs/);
    expect(() =>
        createMecePlan(createInput(), binding, {
            rules: DEFAULT_AUDIT_RULES,
            questions: incompleteQuestions,
        }),
    ).toThrow(/loaded question IDs/);
});
