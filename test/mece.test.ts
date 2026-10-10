import { expect, test } from "bun:test";

import { hash, hashJson } from "@/src/review/audit.ts";
import {
    createFailedMeceEvaluations,
    createMeceCertificate,
    createMeceEvaluation,
    createMeceFailureReport,
    createMecePlan,
    meceEvaluationContext,
    verifyMeceCertificate,
} from "@/src/review/mece.ts";
import { SYSTEM_ONE_PROVIDER_MODEL_BINDINGS } from "@/src/review/providers/system-one/catalog.ts";
import type { AuditRuleDefinition } from "@/src/review/rules.ts";
import {
    DEFAULT_AUDIT_RULE_IDS,
    DEFAULT_AUDIT_RULES,
    QUESTIONS,
} from "@/src/review/rules.ts";
import { createReviewSourceSnapshot } from "@/src/review/snapshot.ts";
import type { NoulQuestion } from "@/src/type/review/request.ts";
import type {
    ReviewFileContext,
    ReviewInput,
} from "@/src/type/review/source.ts";
import type { SystemOneResult } from "@/src/type/review/system-one.ts";

const binding = SYSTEM_ONE_PROVIDER_MODEL_BINDINGS[0];

const createInput = (
    sourceContext: ReviewFileContext[] = [
        {
            path: "src/a.ts",
            content: "export const value = 1;\n",
            truncated: false,
        },
    ],
): ReviewInput => ({
    source: "diff",
    labels: {
        change: "diff",
        noChanges: "no changes",
        noReviewableChanges: "no reviewable changes",
        noDiff: "no diff",
    },
    changedPaths: sourceContext.map(({ path }) => path),
    reviewablePaths: sourceContext.map(({ path }) => path),
    diff: "diff --git a/src/a.ts b/src/a.ts\n+export const value = 1;\n",
    sourceContext,
    skippedSensitive: [],
    skippedGenerated: [],
    skippedUnsupported: [],
});

const question = (
    instructions = "Does this code satisfy the test rule?",
): NoulQuestion => ({
    type: "noul",
    instructions,
    criteria: {
        true: "The exact violation is present.",
        false: "The exact violation is absent.",
    },
});

const customRule = (
    scope: AuditRuleDefinition["scope"] = "file",
    requiredSources: readonly string[] = ["@file"],
    dependencyRelations: AuditRuleDefinition["dependencyRelations"] = [],
): AuditRuleDefinition => ({
    id: "test-rule",
    version: 1,
    questionId: "test-rule",
    parentRuleId: "test-rule",
    scope,
    requiredSources,
    dependencyRelations,
    enabled: true,
    origin: "custom",
});

const customOptions = (rule: AuditRuleDefinition = customRule()) => ({
    rules: [rule],
    questions: { [rule.questionId]: question() },
});

const firstRequest = (plan: ReturnType<typeof createMecePlan>) => {
    const request = plan.requests[0];
    if (request === undefined) throw new Error("Expected a planned request.");
    return request;
};

const createResult = (
    plan: ReturnType<typeof createMecePlan>,
    plannedRequest: ReturnType<typeof createMecePlan>["requests"][number],
): SystemOneResult => ({
    providerId: plan.binding.providerId,
    modelId: plan.binding.modelId,
    requestedModel: plan.binding.requestModel,
    reportedModel: plan.binding.responseModel,
    capabilityVersion: plan.binding.capabilities.capabilityVersion,
    questionIds: Object.keys(plannedRequest.request.questions),
    answers: Object.fromEntries(
        Object.keys(plannedRequest.request.questions).map((id) => [
            id,
            { type: "noul" as const, noul: 0.1 },
        ]),
    ),
    usage: [
        {
            phase: "evaluation",
            attempt: 1,
            retry: false,
            outcome: "succeeded",
            httpStatus: 200,
            usage: { unit: "tokens", input: 20, output: 2 },
        },
    ],
    hashes: plannedRequest.hashes,
    context: meceEvaluationContext(plan, plannedRequest),
});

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
    expect(Object.isFrozen(QUESTIONS.F01_SHARED_MUTABLE_STATE)).toBe(false);
    expect(certificate.planned).toHaveLength(20);
    expect(certificate.aggregated).toEqual(certificate.planned);
    expect(certificate.usage.summary.evaluationAttempts).toBe(1);
    expect(certificate.readiness.status).toBe("pending-evidence");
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
    const encoder = new TextEncoder();
    const expectedChunks = [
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
    ).toEqual(expectedChunks);
    expect(contextPlan.byteCoverage).toEqual({
        complete: true,
        coveredBytes: contextPlan.byteCoverage.totalBytes,
        totalBytes: contextPlan.byteCoverage.totalBytes,
    });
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
        createFailedMeceEvaluations(plan, request, "not sent")[0]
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
        createFailedMeceEvaluations(
            plan,
            request,
            new Error("api key: do-not-persist"),
        )[0]?.error.reason,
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

test("verified adapters are not reported ready without self-audit evidence", () => {
    const verifiedAdapterBinding = {
        ...binding,
        capabilities: {
            ...binding.capabilities,
            readiness: {
                ...binding.capabilities.readiness,
                validation: "verified-adapter" as const,
            },
        },
    };
    const plan = createMecePlan(
        createInput(),
        verifiedAdapterBinding,
        customOptions(),
    );
    const request = firstRequest(plan);
    const certificate = createMeceCertificate(
        plan,
        createMeceEvaluation(plan, request, createResult(plan, request)),
    );

    expect(certificate.readiness.status).toBe("pending-evidence");
});

test("request planning splits question sets at the binding limit without losing obligations", () => {
    const rules = Array.from({ length: 65 }, (_, index) => {
        const id = `test-rule-${String(index + 1).padStart(2, "0")}`;
        return {
            ...customRule("global", ["@target"]),
            id,
            questionId: id,
            parentRuleId: id,
        };
    });
    const questions = Object.fromEntries(
        rules.map(({ questionId }) => [questionId, question()]),
    );
    const limitedBinding = {
        ...binding,
        capabilities: { ...binding.capabilities, maxQuestions: 64 },
    };
    const plan = createMecePlan(createInput(), limitedBinding, {
        rules,
        questions,
    });

    expect(
        plan.requests
            .map(({ request }) => Object.keys(request.questions).length)
            .toSorted(),
    ).toEqual([1, 64]);
    expect(plan.requests.every(({ admitted }) => admitted)).toBe(true);
    expect(plan.contextPlans).toHaveLength(65);
    expect(
        plan.requests.flatMap(({ obligationIds }) => obligationIds).toSorted(),
    ).toEqual(plan.obligations.map(({ id }) => id).toSorted());
    expect(new Set(plan.requests.map(({ hashes }) => hashes.state)).size).toBe(
        1,
    );
});

test("request batching greedily respects body budgets while retaining the full state", () => {
    const rules = ["batch-a", "batch-b", "batch-c"].map((id) => ({
        ...customRule("global", ["@target"]),
        id,
        questionId: id,
        parentRuleId: id,
    }));
    const questions = Object.fromEntries(
        rules.map(({ questionId }) => [questionId, question("x".repeat(600))]),
    );
    const baseline = createMecePlan(createInput(), binding, {
        rules,
        questions,
    });
    const singleQuestionBodyLimit = Math.max(
        ...baseline.contextPlans.map(({ budget }) => budget.requestBytes),
    );
    const limitedBinding = {
        ...binding,
        capabilities: {
            ...binding.capabilities,
            maxBodyBytes: singleQuestionBodyLimit,
        },
    };
    const plan = createMecePlan(createInput(), limitedBinding, {
        rules,
        questions,
    });

    expect(plan.requests.length).toBeGreaterThan(1);
    expect(
        plan.requests.every(
            ({ admitted, budget }) =>
                admitted && budget.requestBytes <= singleQuestionBodyLimit,
        ),
    ).toBe(true);
    expect(new Set(plan.requests.map(({ hashes }) => hashes.state)).size).toBe(
        1,
    );
    expect(
        plan.requests.flatMap(({ obligationIds }) => obligationIds).toSorted(),
    ).toEqual(plan.obligations.map(({ id }) => id).toSorted());
    const evaluations = plan.requests.flatMap((request) =>
        createMeceEvaluation(plan, request, createResult(plan, request)),
    );
    expect(createMeceCertificate(plan, evaluations).planned).toHaveLength(3);
});

test("a single oversized question fails alone while smaller questions remain admitted", () => {
    const rules = ["small-a", "small-b", "too-large"].map((id) => ({
        ...customRule("global", ["@target"]),
        id,
        questionId: id,
        parentRuleId: id,
    }));
    const questions = Object.fromEntries(
        rules.map(({ questionId }) => [
            questionId,
            question(
                questionId === "too-large"
                    ? "x".repeat(15_000)
                    : "x".repeat(30),
            ),
        ]),
    );
    const limitedBinding = {
        ...binding,
        capabilities: {
            ...binding.capabilities,
            maxInputBytes: 10_000,
            maxBodyBytes: 20_000,
        },
    };
    const plan = createMecePlan(createInput(), limitedBinding, {
        rules,
        questions,
    });
    const requests = plan.requests.map((request) => ({
        questionIds: Object.keys(request.request.questions),
        admitted: request.admitted,
        reasons: request.reasons,
    }));

    expect(requests.filter(({ admitted }) => admitted)).toEqual([
        {
            questionIds: ["small-a", "small-b"],
            admitted: true,
            reasons: [],
        },
    ]);
    expect(requests.filter(({ admitted }) => !admitted)).toEqual([
        {
            questionIds: ["too-large"],
            admitted: false,
            reasons: ["input-byte-budget"],
        },
    ]);
    const oversizedRequest = plan.requests.find(({ admitted }) => !admitted);
    if (oversizedRequest === undefined)
        throw new Error("Expected an inadmissible request.");
    expect(
        createFailedMeceEvaluations(plan, oversizedRequest, "preflight").map(
            ({ obligationId }) => obligationId,
        ),
    ).toEqual([...oversizedRequest.obligationIds]);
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

test("malformed-answer failures retain sanitized error codes and per-request usage", () => {
    const plan = createMecePlan(createInput(), binding, customOptions());
    const request = firstRequest(plan);
    const result = createResult(plan, request);
    const malformedResult: SystemOneResult = {
        ...result,
        answers: { "test-rule": { type: "noul", noul: Number.NaN } },
    };
    let validationFailure: unknown;
    try {
        createMeceEvaluation(plan, request, malformedResult);
    } catch (error) {
        validationFailure = error;
    }
    const providerUsage = result.usage.map((attempt) => ({
        ...attempt,
        usage: { unit: "PRIVATE_SOURCE_MARKER", input: 20, output: 2 },
    }));
    const failed = createFailedMeceEvaluations(
        plan,
        request,
        validationFailure,
        providerUsage,
    );
    const report = createMeceFailureReport(plan, failed);

    expect(failed[0]?.questionState).toBe("answer-malformed");
    expect(failed[0]?.error).toEqual({
        code: "answer-malformed",
        reason: "Provider result failed MECE response validation.",
        reasonCodes: ["answer-malformed"],
    });
    expect(report.errors[0]?.code).toBe("answer-malformed");
    expect(report.lifecycle[0]?.questionState).toBe("answer-malformed");
    expect(report.requests[0]?.usageSummary.evaluationAttempts).toBe(1);
    expect(report.certificate).toBe("not-issued");
    expect(JSON.stringify(report)).not.toContain("Does this code satisfy");
    expect(JSON.stringify(report)).not.toContain("export const value = 1");
    expect(JSON.stringify(report)).not.toContain("PRIVATE_SOURCE_MARKER");
});

test("failure reports replace provider error text with safe diagnostics", () => {
    const plan = createMecePlan(createInput(), binding, customOptions());
    const request = firstRequest(plan);
    const failed = createFailedMeceEvaluations(
        plan,
        request,
        new Error("PRIVATE_SOURCE_MARKER from provider response"),
        [
            {
                phase: "evaluation",
                attempt: 1,
                retry: false,
                outcome: "unknown",
                httpStatus: 0,
                usage: { unit: "unknown" },
            },
        ],
    );
    const report = createMeceFailureReport(plan, failed);

    expect(failed[0]?.questionState).toBe("sent-unanswered");
    expect(report.errors[0]?.reason).toBe(
        "Provider evaluation did not complete successfully.",
    );
    expect(report.requests[0]?.usageSummary.unknownUsageAttempts).toBe(1);
    expect(JSON.stringify(report)).not.toContain("PRIVATE_SOURCE_MARKER");
});

test("oversized requests stay planned but are not admitted or certified", () => {
    const tinyBinding = {
        ...binding,
        capabilities: { ...binding.capabilities, maxInputBytes: 1 },
    };
    const plan = createMecePlan(createInput(), tinyBinding, customOptions());
    const request = firstRequest(plan);

    expect(plan.requests).toHaveLength(1);
    expect(request.admitted).toBe(false);
    expect(request.reasons).toContain("input-byte-budget");
    const failed = createFailedMeceEvaluations(
        plan,
        request,
        "budget exceeded",
    );
    expect(failed).toHaveLength(1);
    expect(failed[0]?.questionState).toBe("generated-not-sent");
    expect(failed[0]?.status).toBe("ERROR");
    expect(() => createMeceCertificate(plan, failed)).toThrow();
});

test("evaluation validates exact request, provider, context, answer, and question identities", () => {
    const plan = createMecePlan(createInput(), binding, customOptions());
    const request = firstRequest(plan);
    const result = createResult(plan, request);

    expect(createMeceEvaluation(plan, request, result)).toHaveLength(1);
    expect(() =>
        createMeceEvaluation(plan, { ...request, scopeId: "other" }, result),
    ).toThrow();
    expect(() =>
        createMeceEvaluation(plan, request, {
            ...result,
            providerId: "cloudflare",
        }),
    ).toThrow();
    expect(() =>
        createMeceEvaluation(plan, request, {
            ...result,
            context: { ...result.context, evaluationId: "other" },
        }),
    ).toThrow();
    expect(() =>
        createMeceEvaluation(plan, request, {
            ...result,
            questionIds: ["unknown-question"],
        }),
    ).toThrow();
    expect(() =>
        createMeceEvaluation(plan, request, {
            ...result,
            answers: {
                ...result.answers,
                unknown: { type: "noul", noul: 0.2 },
            },
        }),
    ).toThrow();
    expect(() =>
        createMeceEvaluation(plan, request, {
            ...result,
            answers: {
                [Object.keys(request.request.questions)[0] ?? "missing"]: {
                    type: "noul",
                    noul: Number.NaN,
                },
            },
        }),
    ).toThrow();
});

test("evaluation sets reject missing, duplicate, and unknown obligations", () => {
    const plan = createMecePlan(
        createInput(),
        binding,
        customOptions(customRule("global", ["@target"])),
    );
    const request = firstRequest(plan);
    const evaluations = createMeceEvaluation(
        plan,
        request,
        createResult(plan, request),
    );
    const notSent = createFailedMeceEvaluations(
        plan,
        request,
        "preflight failure",
        [],
        {
            code: "request-not-sent",
        },
    );
    const sentWithoutAnswer = createFailedMeceEvaluations(
        plan,
        request,
        "connection lost",
        [
            {
                phase: "evaluation",
                attempt: 1,
                retry: false,
                outcome: "unknown",
                httpStatus: 0,
                usage: { unit: "unknown" },
            },
        ],
    );

    const firstEvaluation = evaluations[0];
    if (firstEvaluation === undefined)
        throw new Error("Expected an evaluation.");

    expect(notSent[0]?.questionState).toBe("generated-not-sent");
    expect(sentWithoutAnswer[0]?.questionState).toBe("sent-unanswered");
    expect(() => createMeceCertificate(plan, [])).toThrow();
    expect(() => createMeceCertificate(plan, notSent)).toThrow();
    expect(() => createMeceCertificate(plan, sentWithoutAnswer)).toThrow();
    expect(() =>
        createMeceCertificate(plan, [...evaluations, firstEvaluation]),
    ).toThrow();
    expect(() =>
        createMeceCertificate(
            plan,
            evaluations.map((evaluation) => ({
                ...evaluation,
                obligationId: "unknown-obligation",
            })),
        ),
    ).toThrow();
    expect(() =>
        createMeceCertificate(
            plan,
            evaluations.map((evaluation) => ({
                ...evaluation,
                contextPlanId: "unknown-context-plan",
            })),
        ),
    ).toThrow();
    expect(() =>
        createMeceCertificate(
            plan,
            evaluations.map((evaluation) => ({
                ...evaluation,
                requestId: "unknown-request",
            })),
        ),
    ).toThrow();
});

test("certificate binds its aggregation and verifies tampering beyond the certificate hash", () => {
    const plan = createMecePlan(createInput(), binding, customOptions());
    const request = firstRequest(plan);
    const evaluations = createMeceEvaluation(
        plan,
        request,
        createResult(plan, request),
    );
    const certificate = createMeceCertificate(plan, evaluations);

    expect(verifyMeceCertificate(plan, certificate)).toBe(true);
    const { certificateHash: _certificateHash, ...body } = certificate;
    const tamperedBody = {
        ...body,
        aggregation: {
            ...body.aggregation,
            results: body.aggregation.results.map((result) => ({
                ...result,
                probability: 0.9,
            })),
        },
    };
    const tampered = {
        ...tamperedBody,
        certificateHash: hashJson(tamperedBody),
    };

    expect(verifyMeceCertificate(plan, tampered)).toBe(false);
    const tamperedSetBody = {
        ...body,
        planned: [...body.planned, "unknown-obligation"],
    };
    expect(
        verifyMeceCertificate(plan, {
            ...tamperedSetBody,
            certificateHash: hashJson(tamperedSetBody),
        }),
    ).toBe(false);
    expect(
        verifyMeceCertificate(plan, {
            ...certificate,
            certificateHash: "0".repeat(64),
        }),
    ).toBe(false);
    const tamperedSourceBody = {
        ...body,
        snapshotManifest: {
            ...body.snapshotManifest,
            actualSources: body.snapshotManifest.actualSources.map(
                (source) => ({
                    ...source,
                    contentHash:
                        source.path === "src/a.ts"
                            ? hash("forged source")
                            : source.contentHash,
                }),
            ),
        },
    };
    expect(
        verifyMeceCertificate(plan, {
            ...tamperedSourceBody,
            certificateHash: hashJson(tamperedSourceBody),
        }),
    ).toBe(false);
    const tamperedChunksBody = {
        ...body,
        contextPlans: body.contextPlans.map((contextPlan) => ({
            ...contextPlan,
            includedChunks: contextPlan.includedChunks.map((chunk, index) => ({
                ...chunk,
                contentHash:
                    index === 0 ? hash("forged chunk") : chunk.contentHash,
            })),
        })),
    };
    expect(
        verifyMeceCertificate(plan, {
            ...tamperedChunksBody,
            certificateHash: hashJson(tamperedChunksBody),
        }),
    ).toBe(false);
    const tamperedConformanceBody = {
        ...body,
        conformance: {
            ...body.conformance,
            provider: {
                ...body.conformance.provider,
                mode: "diagnostic-only" as const,
            },
        },
    };
    expect(
        verifyMeceCertificate(plan, {
            ...tamperedConformanceBody,
            certificateHash: hashJson(tamperedConformanceBody),
        }),
    ).toBe(false);
    const tamperedReadinessBody = {
        ...body,
        readiness: { ...body.readiness, status: "ready" as const },
    };
    expect(
        verifyMeceCertificate(plan, {
            ...tamperedReadinessBody,
            certificateHash: hashJson(tamperedReadinessBody),
        }),
    ).toBe(false);
    expect(JSON.stringify(certificate)).not.toContain("export const value = 1");
    expect(JSON.stringify(certificate)).not.toContain(
        "Does this code satisfy the test rule?",
    );
    expect(certificate.aggregation.hash).toBe(
        hashJson(certificate.aggregation.results),
    );
});
