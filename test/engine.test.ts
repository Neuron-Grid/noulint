import { expect, test } from "bun:test";
import { SYSTEM_ONE_PROVIDER_MODEL_BINDINGS } from "@/src/adapters/providers/system-one/catalog.ts";
import { createMecePlan } from "@/src/audit/mece.ts";
import { SystemOneProviderError } from "@/src/audit/system-one/errors.ts";
import type {
    SystemOneProviderModelBinding,
    SystemOneResult,
    SystemOneUsageAttempt,
} from "@/src/audit/system-one/model.ts";
import { hashSystemOneRequest } from "@/src/audit/system-one-request.ts";
import { MeceExecutionError } from "@/src/engine/errors.ts";
import { executePlan } from "@/src/engine/execute.ts";
import type { SystemOneProvider } from "@/src/engine/ports/system-one.ts";
import { createAuditRequest } from "@/src/engine/request.ts";
import {
    createInput,
    binding as fixtureBinding,
} from "@/test/mece-test-helpers.ts";
import {
    bindingWithStateBudget,
    multiFileProject,
} from "@/test/partition-test-helpers.ts";

const reportedModelFor = (binding: SystemOneProviderModelBinding) =>
    binding.responseModel.match === "exact"
        ? binding.responseModel.model
        : `${binding.responseModel.prefix}1.0.0`;

const successfulAttempt: SystemOneUsageAttempt = {
    phase: "evaluation",
    attempt: 1,
    retry: false,
    outcome: "succeeded",
    httpStatus: 200,
    usage: { unit: "tokens", input: 20, output: 2 },
};

const providerFor = (
    binding: SystemOneProviderModelBinding,
    evaluate: SystemOneProvider["evaluate"] = async (request, context) => {
        const hashes = hashSystemOneRequest(request, context.modelId);
        return {
            providerId: binding.providerId,
            modelId: context.modelId,
            requestedModel: binding.requestModel,
            reportedModel: reportedModelFor(binding),
            capabilityVersion: binding.capabilities.capabilityVersion,
            questionIds: Object.keys(request.questions),
            answers: Object.fromEntries(
                Object.keys(request.questions).map((id) => [
                    id,
                    { type: "noul" as const, noul: 0.1 },
                ]),
            ),
            usage: [successfulAttempt],
            hashes,
            context,
        } satisfies SystemOneResult;
    },
): SystemOneProvider => ({
    providerId: binding.providerId,
    getCapabilities: async () => binding.capabilities,
    evaluate,
});

test("engine completes and certifies an audit with only the canonical provider port", async () => {
    const binding: SystemOneProviderModelBinding =
        structuredClone(fixtureBinding);
    const provider = providerFor(binding);
    const auditRequest = createAuditRequest({
        binding,
        provider: {
            providerId: provider.providerId,
            getCapabilities: provider.getCapabilities,
            evaluate: provider.evaluate,
        },
    });

    binding.capabilities.maxQuestions = 0;
    const result = await auditRequest(createInput(), { partitioned: false });

    expect(result.certificate?.integrity.status).toBe("verified");
    expect(
        result.certificate?.evaluations.every(
            ({ status }) => status !== "ERROR",
        ),
    ).toBe(true);
    expect(Object.values(result.answers)).not.toHaveLength(0);
    expect(
        Object.values(result.answers).every(({ noul }) => noul === 0.1),
    ).toBe(true);
    expect(result.usage).toEqual({ input_tokens: 20, output_tokens: 2 });
});

test("engine accepts evaluation-only providers and complete provider literals", async () => {
    const { evaluate, providerId, getCapabilities } =
        providerFor(fixtureBinding);
    const request = createAuditRequest({
        binding: fixtureBinding,
        provider: { evaluate },
    });
    const result = await request(createInput(), { partitioned: false });
    expect(result.certificate?.integrity.status).toBe("verified");

    const execution = await executePlan(
        createMecePlan(createInput(), fixtureBinding),
        { providerId, getCapabilities, evaluate },
    );
    expect(execution.evaluations).toHaveLength(20);
    expect(
        execution.evaluations.every(
            ({ questionState }) => questionState === "answered",
        ),
    ).toBe(true);
});

test("an oversized finite-budget audit fails closed without sending partial context", async () => {
    const binding: SystemOneProviderModelBinding =
        bindingWithStateBudget(1_000);
    let calls = 0;
    const provider = providerFor(binding, async () => {
        calls += 1;
        throw new Error("Provider must not receive incomplete context.");
    });
    const auditRequest = createAuditRequest({
        binding,
        provider: { evaluate: provider.evaluate },
    });
    const failure = await auditRequest(multiFileProject(), {
        partitioned: false,
    }).then(
        () => undefined,
        (error: unknown) => error,
    );

    expect(failure).toBeInstanceOf(MeceExecutionError);
    if (!(failure instanceof MeceExecutionError))
        throw new Error("Expected an incomplete audit error.");
    expect(calls).toBe(0);
    expect(failure.report.failureCount).toBe(20);
    expect(
        failure.report.lifecycle.every(({ status }) => status === "ERROR"),
    ).toBe(true);
    expect(
        failure.report.lifecycle.every(
            ({ questionState }) => questionState === "generated-not-sent",
        ),
    ).toBe(true);
    expect(failure.report.aggregation).toBe("not-issued");
    expect(failure.report.certificate).toBe("not-issued");
});

test("engine stops after a provider failure and reports later requests as unsent", async () => {
    const registered = SYSTEM_ONE_PROVIDER_MODEL_BINDINGS[0];
    if (registered === undefined)
        throw new Error("Missing provider binding fixture.");
    const binding: SystemOneProviderModelBinding = {
        ...structuredClone(registered),
        capabilities: {
            ...structuredClone(registered.capabilities),
            maxQuestions: 1,
        },
    };
    const failedAttempt: SystemOneUsageAttempt = {
        phase: "evaluation",
        attempt: 1,
        retry: false,
        outcome: "failed",
        httpStatus: 503,
        usage: { unit: "tokens", input: 7, output: 0 },
    };
    let calls = 0;
    const provider = providerFor(binding, async () => {
        calls += 1;
        throw new SystemOneProviderError("provider failure", [failedAttempt]);
    });
    const auditRequest = createAuditRequest({ binding, provider });

    const failure = await auditRequest(createInput(), {
        partitioned: false,
    }).then(
        () => undefined,
        (error: unknown) => error,
    );

    expect(failure).toBeInstanceOf(MeceExecutionError);
    if (!(failure instanceof MeceExecutionError))
        throw new Error("Expected an incomplete audit error.");
    expect(calls).toBe(1);
    expect(failure.attempts).toEqual([failedAttempt]);
    expect(failure.report.failureCount).toBeGreaterThan(1);
    expect(
        failure.report.lifecycle.some(
            ({ questionState }) => questionState === "generated-not-sent",
        ),
    ).toBe(true);
    expect(failure.message).toContain("Audit incomplete:");
    expect(failure.usage).toContainEqual({
        stage: "attempt-1",
        kind: "integrity",
        inputTokens: 7,
        outputTokens: 0,
    });
});
