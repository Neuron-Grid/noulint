import { expect, test } from "bun:test";

import { hash, hashJson } from "@/src/audit/coverage.ts";
import {
    createFailedMeceEvaluations,
    createMeceCertificate,
    createMeceEvaluation,
    createMeceFailureReport,
    createMecePlan,
    evaluateProviderResult,
    verifyMeceCertificate,
} from "@/src/audit/mece.ts";
import type {
    SystemOneResult,
    SystemOneUsageAttempt,
} from "@/src/audit/system-one/model.ts";
import {
    binding,
    createInput,
    createResult,
    customOptions,
    customRule,
    firstRequest,
} from "@/test/mece-test-helpers.ts";

const expectEvaluationSetFailures = (
    plan: ReturnType<typeof createMecePlan>,
    evaluations: ReturnType<typeof createMeceEvaluation>,
    notSent: ReturnType<typeof createFailedMeceEvaluations>,
    sentWithoutAnswer: ReturnType<typeof createFailedMeceEvaluations>,
) => {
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
};

type MeceCertificateBody = Omit<
    Extract<ReturnType<typeof createMeceCertificate>, { version: 2 }>,
    "certificateHash"
>;

const expectAggregationAndPlanTamperingRejected = (
    plan: ReturnType<typeof createMecePlan>,
    body: MeceCertificateBody,
) => {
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
    expect(
        verifyMeceCertificate(plan, {
            ...tamperedBody,
            certificateHash: hashJson(tamperedBody),
        }),
    ).toBe(false);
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
};

const expectSourceAndChunkTamperingRejected = (
    plan: ReturnType<typeof createMecePlan>,
    body: MeceCertificateBody,
) => {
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
};

const expectReadinessTamperingRejected = (
    plan: ReturnType<typeof createMecePlan>,
    body: MeceCertificateBody,
) => {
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
        readiness: {
            ...body.readiness,
            status:
                body.readiness.status === "ready"
                    ? ("pending-evidence" as const)
                    : ("ready" as const),
        },
    };
    expect(
        verifyMeceCertificate(plan, {
            ...tamperedReadinessBody,
            certificateHash: hashJson(tamperedReadinessBody),
        }),
    ).toBe(false);
};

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
    const failed = createFailedMeceEvaluations(plan, request, {
        reason: validationFailure,
        usage: providerUsage,
    });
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

test("a malformed provider result is returned as data with its first failed check", () => {
    const plan = createMecePlan(createInput(), binding, customOptions());
    const request = firstRequest(plan);
    const result = createResult(plan, request);

    const answered = evaluateProviderResult(plan, request, result);
    expect(answered.status).toBe("answered");
    expect(answered.status === "answered" ? answered.evaluations : []).toEqual(
        createMeceEvaluation(plan, request, result),
    );

    expect(
        evaluateProviderResult(plan, request, {
            ...result,
            answers: { "test-rule": { type: "noul", noul: Number.NaN } },
        }),
    ).toEqual({
        status: "answer-malformed",
        issue: "MECE result contains an invalid Noul answer.",
    });
    expect(
        evaluateProviderResult(plan, request, {
            ...result,
            reportedModel: "other-model",
            answers: { other: { type: "noul", noul: 0.1 } },
        }),
    ).toEqual({
        status: "answer-malformed",
        issue: "MECE result question and answer IDs do not match the planned request.",
    });
});

test("failure reports replace provider error text with safe diagnostics", () => {
    const plan = createMecePlan(createInput(), binding, customOptions());
    const request = firstRequest(plan);
    const failed = createFailedMeceEvaluations(plan, request, {
        reason: new Error("PRIVATE_SOURCE_MARKER from provider response"),
        usage: [
            {
                phase: "evaluation",
                attempt: 1,
                retry: false,
                outcome: "unknown",
                httpStatus: 0,
                usage: { unit: "unknown" },
            },
        ],
    });
    const report = createMeceFailureReport(plan, failed);

    expect(failed[0]?.questionState).toBe("sent-unanswered");
    expect(report.errors[0]?.reason).toBe(
        "Provider evaluation did not complete successfully.",
    );
    expect(report.requests[0]?.usageSummary.unknownUsageAttempts).toBe(1);
    expect(JSON.stringify(report)).not.toContain("PRIVATE_SOURCE_MARKER");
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

test.each([
    ["empty", []],
    ["missing first attempt", [{ attempt: 2, outcome: "succeeded" }]],
    [
        "gap",
        [
            { attempt: 1, outcome: "failed" },
            { attempt: 3, outcome: "succeeded" },
        ],
    ],
    [
        "reversed order",
        [
            { attempt: 2, outcome: "failed" },
            { attempt: 1, outcome: "succeeded" },
        ],
    ],
    [
        "success before failure",
        [
            { attempt: 1, outcome: "succeeded" },
            { attempt: 2, outcome: "failed" },
        ],
    ],
    [
        "multiple successes",
        [
            { attempt: 1, outcome: "succeeded" },
            { attempt: 2, outcome: "succeeded" },
        ],
    ],
    ["no success", [{ attempt: 1, outcome: "failed" }]],
] as const)("incomplete successful usage is rejected: %s", (_name, records) => {
    const plan = createMecePlan(createInput(), binding, customOptions());
    const request = firstRequest(plan);
    const result = createResult(plan, request);
    const usage = records.map((record) => ({
        ...record,
        phase: "evaluation" as const,
        retry: record.attempt > 1,
        httpStatus: record.outcome === "succeeded" ? 200 : 500,
        usage: { unit: "tokens", input: 1, output: 1 },
    }));

    expect(
        evaluateProviderResult(plan, request, { ...result, usage }),
    ).toMatchObject({
        status: "answer-malformed",
    });
    expect(() =>
        createMeceEvaluation(plan, request, { ...result, usage }),
    ).toThrow();
    const evaluations = createMeceEvaluation(plan, request, result).map(
        (evaluation) => {
            if (evaluation.questionState !== "answered")
                throw new Error("Expected an answered evaluation.");
            return {
                ...evaluation,
                evidence: { ...evaluation.evidence, usage },
            };
        },
    );
    expect(() => createMeceCertificate(plan, evaluations)).toThrow();
    const failed = createFailedMeceEvaluations(plan, request, {
        reason: "Incomplete retry ledger",
        code: "answer-malformed",
        usage,
    });
    const report = createMeceFailureReport(plan, failed);
    expect(failed[0]?.questionState).toBe("answer-malformed");
    expect(report.requests[0]?.usage).toEqual(usage);
});

test("unknown attempts before a final successful retry remain complete", () => {
    const plan = createMecePlan(createInput(), binding, customOptions());
    const request = firstRequest(plan);
    const result = createResult(plan, request);
    const usage = [
        {
            phase: "evaluation",
            attempt: 1,
            retry: false,
            outcome: "unknown",
            httpStatus: 0,
            usage: { unit: "unknown" },
        },
        ...result.usage.map((attempt) => ({
            ...attempt,
            attempt: 2,
            retry: true,
        })),
    ] satisfies SystemOneUsageAttempt[];
    const evaluations = createMeceEvaluation(plan, request, {
        ...result,
        usage,
    });
    const certificate = createMeceCertificate(plan, evaluations);

    expect(certificate.usage.attempts).toEqual(usage);
    expect(certificate.usage.summary.unknownAttempts).toBe(1);
    expect(verifyMeceCertificate(plan, certificate)).toBe(true);
});

test("fractional usage survives evaluation and certificate verification", () => {
    const creditBinding = {
        ...binding,
        capabilities: {
            ...binding.capabilities,
            usage: { ...binding.capabilities.usage, unit: "credits" },
        },
    };
    const plan = createMecePlan(createInput(), creditBinding, customOptions());
    const request = firstRequest(plan);
    const usage = [
        {
            phase: "evaluation",
            attempt: 1,
            retry: false,
            outcome: "failed",
            httpStatus: 429,
            usage: { unit: "credits", input: 0.25, output: 0.125 },
        },
        {
            phase: "evaluation",
            attempt: 2,
            retry: true,
            outcome: "succeeded",
            httpStatus: 200,
            usage: { unit: "credits", input: 1.25, output: 0.5 },
        },
    ] satisfies SystemOneUsageAttempt[];
    const evaluations = createMeceEvaluation(plan, request, {
        ...createResult(plan, request),
        usage,
    });
    const certificate = createMeceCertificate(plan, evaluations);

    expect(certificate.usage.attempts).toEqual(usage);
    expect(certificate.usage.summary).toMatchObject({
        evaluationAttempts: 2,
        retryAttempts: 1,
        failedAttempts: 1,
        totalsByUnit: { credits: { input: 1.5, output: 0.625 } },
        retryUsageByUnit: { credits: { input: 1.25, output: 0.5 } },
        failedUsageByUnit: { credits: { input: 0.25, output: 0.125 } },
    });
    expect(verifyMeceCertificate(plan, certificate)).toBe(true);
});

test("unsafe usage totals reject certification while preserving individual attempts", () => {
    const plan = createMecePlan(createInput(), binding, customOptions());
    const request = firstRequest(plan);
    const result = createResult(plan, request);
    const usage = [
        {
            phase: "evaluation",
            attempt: 1,
            retry: false,
            outcome: "failed",
            httpStatus: 429,
            usage: {
                unit: "tokens",
                input: Number.MAX_SAFE_INTEGER,
                output: 0,
            },
        },
        {
            phase: "evaluation",
            attempt: 2,
            retry: true,
            outcome: "succeeded",
            httpStatus: 200,
            usage: { unit: "tokens", input: 1, output: 0 },
        },
    ] satisfies SystemOneUsageAttempt[];
    const evaluations = createMeceEvaluation(plan, request, {
        ...result,
        usage,
    });
    expect(evaluations[0]?.evidence.usage).toEqual(usage);
    expect(() => createMeceCertificate(plan, evaluations)).toThrow(
        "overflowed its safe numeric range",
    );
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
    const notSent = createFailedMeceEvaluations(plan, request, {
        reason: "preflight failure",
        usage: [],
        code: "request-not-sent",
    });
    const sentWithoutAnswer = createFailedMeceEvaluations(plan, request, {
        reason: "connection lost",
        usage: [
            {
                phase: "evaluation",
                attempt: 1,
                retry: false,
                outcome: "unknown",
                httpStatus: 0,
                usage: { unit: "unknown" },
            },
        ],
    });

    expectEvaluationSetFailures(plan, evaluations, notSent, sentWithoutAnswer);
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
    if (certificate.version !== 2)
        throw new Error("Expected a built-in version 2 certificate.");

    expect(verifyMeceCertificate(plan, certificate)).toBe(true);
    const { certificateHash: _certificateHash, ...body } = certificate;
    expectAggregationAndPlanTamperingRejected(plan, body);
    expect(
        verifyMeceCertificate(plan, {
            ...certificate,
            certificateHash: "0".repeat(64),
        }),
    ).toBe(false);
    expectSourceAndChunkTamperingRejected(plan, body);
    expectReadinessTamperingRejected(plan, body);
    expect(JSON.stringify(certificate)).not.toContain("export const value = 1");
    expect(JSON.stringify(certificate)).not.toContain(
        "Does this code satisfy the test rule?",
    );
    expect(certificate.aggregation.hash).toBe(
        hashJson(certificate.aggregation.results),
    );
});
