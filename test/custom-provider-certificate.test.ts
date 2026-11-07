import { expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { replanCertificate } from "@/scripts/certificate-verification/replan.ts";
import { verifyCertificateBundle } from "@/scripts/certificate-verification/verify.ts";
import { createCustomSystemOneBinding } from "@/src/adapters/providers/custom/manifest.ts";
import { resolveSystemOneBinding } from "@/src/adapters/providers/system-one/catalog.ts";
import { collectReviewInput } from "@/src/adapters/source.ts";
import { hashJson } from "@/src/audit/coverage.ts";
import {
    createFailedMeceEvaluations,
    createMeceCertificate,
    createMeceFailureReport,
    createMecePlan,
} from "@/src/audit/mece.ts";
import type { SystemOneProviderModelBinding } from "@/src/audit/system-one/model.ts";
import { hashCustomSystemOneDefinition } from "@/src/audit/system-one/provider-definition.ts";
import { withTemporaryRepository } from "@/test/git-test-helpers.ts";
import {
    createInput,
    customOptions,
    customRule,
} from "@/test/mece-test-helpers.ts";
import { evaluateAll } from "@/test/partition-test-helpers.ts";

const customBinding = (
    baseUrl = "https://review.example.test",
): SystemOneProviderModelBinding =>
    createCustomSystemOneBinding({
        id: "team-api",
        model: "review-model",
        definition: {
            base_url: baseUrl,
            model: "vendor-model-v1",
            response_model: { match: "prefix", prefix: "vendor-model-" },
            env_key: "TEAM_API_KEY",
            http_headers: { "x-static": "secret-header-value" },
            env_http_headers: { "x-team": "TEAM_HEADER_SECRET" },
            readiness: { eligibility: "baseline" },
            context_window_tokens: 64_000,
            context_safety_margin_tokens: 16_000,
            max_input_bytes: 48_000,
            max_state_plus_longest_question_tokens: 32_000,
            state_question_safety_margin_tokens: 8_000,
            max_body_bytes: 1_048_576,
            max_response_bytes: 1_048_576,
            max_questions: null,
            timeout_ms: 30_000,
        },
    });

const fixture = (binding = customBinding()) => {
    const input = createInput();
    const plan = createMecePlan(input, binding, {
        ...customOptions(customRule()),
        experimentalOptIn: true,
    });
    return {
        plan,
        certificate: createMeceCertificate(plan, evaluateAll(plan)),
        input,
    };
};

const bundleOf = (certificate: unknown) => {
    const body = {
        version: 1,
        kind: "noulint-mece-certificates",
        certificates: [certificate],
    };
    return { ...body, bundleHash: hashJson(body) };
};

test("custom certificate v3 embeds a sanitized binding and verifies offline", () => {
    const { certificate, input } = fixture();
    const serialized = JSON.stringify(certificate);
    expect(certificate.version).toBe(3);
    expect("binding" in certificate && certificate.binding).toBeDefined();
    expect(certificate.readiness.validation).toBe("pending-evidence");
    expect(serialized).not.toContain("secret-api-key");
    expect(serialized).not.toContain("secret-header-value");

    const files = new Map(
        input.sourceContext.map(({ path, content }) => [
            path,
            Buffer.from(content, "utf8"),
        ]),
    );
    const result = verifyCertificateBundle(bundleOf(certificate), (path) => {
        const bytes = files.get(path);
        return bytes === undefined
            ? { kind: "missing" }
            : { kind: "file", bytes };
    });
    expect(result.status).toBe("verified");
});

test("custom definition hash is stable without credential values and changes with public definition", () => {
    const first = customBinding();
    const second = customBinding();
    const changed = customBinding("https://other.example.test");
    expect(first.definition?.definitionHash).toBe(
        second.definition?.definitionHash,
    );
    expect(first.definition?.definitionHash).not.toBe(
        changed.definition?.definitionHash,
    );
});

test("custom failure evidence carries public binding provenance only", () => {
    const { plan } = fixture();
    const report = createMeceFailureReport(
        plan,
        plan.requests.flatMap((request) =>
            createFailedMeceEvaluations(plan, request, {
                reason: new Error("private provider detail"),
            }),
        ),
    );
    const serialized = JSON.stringify(report);
    expect("binding" in report && report.binding).toBeDefined();
    expect(serialized).toContain("https://review.example.test");
    expect(serialized).toContain("x-static");
    expect(serialized).not.toContain("private provider detail");
    expect(serialized).not.toContain("secret-api-key");
    expect(serialized).not.toContain("secret-header-value");
});

test("independent verifier rejects custom certificates without v3 evidence", () => {
    const { certificate, input } = fixture();
    if (certificate.version !== 3)
        throw new Error("Expected custom v3 certificate.");
    const { binding: _binding, certificateHash: _hash, ...body } = certificate;
    const edited = {
        ...body,
        version: 2,
        certificateHash: hashJson({ ...body, version: 2 }),
    };
    const files = new Map(
        input.sourceContext.map(({ path, content }) => [
            path,
            Buffer.from(content, "utf8"),
        ]),
    );
    const result = verifyCertificateBundle(bundleOf(edited), (path) => {
        const bytes = files.get(path);
        return bytes === undefined
            ? { kind: "missing" }
            : { kind: "file", bytes };
    });
    expect(result.status).toBe("failed");
    expect(result.status === "failed" && result.issues).toContain(
        "custom provider certificate evidence is missing",
    );

    const missingBindingBody = { ...body, version: 3 };
    const missingBinding = {
        ...missingBindingBody,
        certificateHash: hashJson(missingBindingBody),
    };
    const missingBindingResult = verifyCertificateBundle(
        bundleOf(missingBinding),
        (path) => {
            const bytes = files.get(path);
            return bytes === undefined
                ? { kind: "missing" }
                : { kind: "file", bytes };
        },
    );
    expect(missingBindingResult.status).toBe("failed");
});

test("independent verifier rejects a changed embedded custom binding", () => {
    const { certificate, input } = fixture();
    if (
        certificate.version !== 3 ||
        certificate.binding.definition === undefined
    )
        throw new Error("Expected custom v3 binding evidence.");
    const changedBinding = {
        ...certificate.binding,
        definition: {
            ...certificate.binding.definition,
            baseUrl: "https://tampered.example.test",
        },
    };
    const { certificateHash: _hash, ...body } = certificate;
    const editedBody = { ...body, binding: changedBinding };
    const edited = {
        ...editedBody,
        certificateHash: hashJson(editedBody),
    };
    const files = new Map(
        input.sourceContext.map(({ path, content }) => [
            path,
            Buffer.from(content, "utf8"),
        ]),
    );
    const result = verifyCertificateBundle(bundleOf(edited), (path) => {
        const bytes = files.get(path);
        return bytes === undefined
            ? { kind: "missing" }
            : { kind: "file", bytes };
    });
    expect(result.status).toBe("failed");
    expect(result.status === "failed" && result.issues).toContain(
        "custom provider definition hash differs",
    );
});

test("independent verifier binds outer readiness to embedded custom capabilities", () => {
    const { certificate, input } = fixture();
    if (certificate.version !== 3)
        throw new Error("Expected custom v3 certificate.");
    const { certificateHash: _hash, ...body } = certificate;
    const editedBody = {
        ...body,
        readiness: {
            ...body.readiness,
            eligibility: "experimental-opt-in" as const,
            status: "experimental-opt-in" as const,
        },
    };
    const edited = {
        ...editedBody,
        certificateHash: hashJson(editedBody),
    };
    const files = new Map(
        input.sourceContext.map(({ path, content }) => [
            path,
            Buffer.from(content, "utf8"),
        ]),
    );
    const result = verifyCertificateBundle(bundleOf(edited), (path) => {
        const bytes = files.get(path);
        return bytes === undefined
            ? { kind: "missing" }
            : { kind: "file", bytes };
    });
    expect(result.status).toBe("failed");
    expect(result.status === "failed" && result.issues).toContain(
        "custom provider readiness is invalid",
    );
});

test("fixed custom retry limits cannot be raised by rehashing the certificate", () => {
    const { certificate, input } = fixture();
    if (
        certificate.version !== 3 ||
        certificate.binding.definition === undefined
    )
        throw new Error("Expected custom v3 certificate.");
    const { definition, ...baseBinding } = certificate.binding;
    const bindingWithoutDefinition = {
        ...baseBinding,
        capabilities: {
            ...baseBinding.capabilities,
            retry: {
                ...baseBinding.capabilities.retry,
                maxAttempts: 5,
            },
        },
    };
    const changedBinding = {
        ...bindingWithoutDefinition,
        definition: {
            ...definition,
            definitionHash: hashCustomSystemOneDefinition(
                bindingWithoutDefinition,
                {
                    origin: definition.origin,
                    baseUrl: definition.baseUrl,
                    headerNames: definition.headerNames,
                    ...(definition.envKey === undefined
                        ? {}
                        : { envKey: definition.envKey }),
                },
            ),
        },
    };
    const { certificateHash: _hash, ...body } = certificate;
    const editedBody = { ...body, binding: changedBinding };
    const edited = {
        ...editedBody,
        certificateHash: hashJson(editedBody),
    };
    const files = new Map(
        input.sourceContext.map(({ path, content }) => [
            path,
            Buffer.from(content, "utf8"),
        ]),
    );
    const result = verifyCertificateBundle(bundleOf(edited), (path) => {
        const bytes = files.get(path);
        return bytes === undefined
            ? { kind: "missing" }
            : { kind: "file", bytes };
    });
    expect(result.status).toBe("failed");
    expect(result.status === "failed" && result.issues).toContain(
        "custom provider capabilities are invalid",
    );
});

test("built-in certificates with unbounded local request budgets retain version 2 and verify independently", () => {
    const input = createInput();
    const plan = createMecePlan(input, resolveSystemOneBinding("jev"), {
        ...customOptions(customRule()),
    });
    const certificate = createMeceCertificate(plan, evaluateAll(plan));
    expect(certificate.version).toBe(2);
    expect("binding" in certificate).toBe(false);
    expect(certificate.contextPlans[0]?.budget.maxInputBytes).toBeNull();
    expect(certificate.contextPlans[0]?.budget.maxBodyBytes).toBeNull();
    const verified = verifyCertificateBundle(bundleOf(certificate), (path) => {
        const source = input.sourceContext.find(
            (source) => source.path === path,
        );
        return source === undefined
            ? { kind: "missing" }
            : { kind: "file", bytes: Buffer.from(source.content, "utf8") };
    });
    expect(verified.status).toBe("verified");
});

test("custom re-plan uses the embedded binding and detects edited evidence", async () => {
    await withTemporaryRepository(async (root) => {
        writeFileSync(join(root, "tracked.ts"), "export const tracked = 1;\n");
        const input = collectReviewInput(root, "project", {
            completeContext: true,
        });
        const plan = createMecePlan(input, customBinding());
        const certificate = createMeceCertificate(plan, evaluateAll(plan));
        expect(
            (await replanCertificate(root, certificate, async () => undefined))
                .status,
        ).toBe("reproduced");

        if (
            certificate.version !== 3 ||
            certificate.binding.definition === undefined
        )
            throw new Error("Expected custom v3 binding evidence.");
        const changedBinding = {
            ...certificate.binding,
            definition: {
                ...certificate.binding.definition,
                baseUrl: "https://tampered.example.test",
            },
        };
        expect(
            await replanCertificate(root, {
                ...certificate,
                binding: changedBinding,
            }),
        ).toEqual({ planId: certificate.planId, status: "not-reproduced" });
    });
});

test("re-plan uses the current user exclusion override", async () => {
    await withTemporaryRepository(async (root) => {
        writeFileSync(
            join(root, "repository-only.ts"),
            "export const a = 1;\n",
        );
        writeFileSync(join(root, "user-only.ts"), "export const b = 2;\n");
        const userConfiguration = {
            version: 1 as const,
            model_provider: "unused",
            model: "unused",
            model_providers: {},
            exclude: ["user-only.ts"],
        };
        const input = collectReviewInput(root, "project", {
            completeContext: true,
            exclusionOverride: userConfiguration.exclude,
            exclusionOrigin: "user",
        });
        const plan = createMecePlan(input, customBinding());
        const certificate = createMeceCertificate(plan, evaluateAll(plan));
        expect(
            await replanCertificate(
                root,
                certificate,
                async () => userConfiguration,
            ),
        ).toMatchObject({ planId: certificate.planId, status: "reproduced" });
        expect(
            await replanCertificate(root, certificate, async () => ({
                ...userConfiguration,
                exclude: ["repository-only.ts"],
            })),
        ).toMatchObject({
            planId: certificate.planId,
            status: "not-reproduced",
        });
    });
});

test("re-plan skips legacy JSON and explicit library exclusion policies", async () => {
    await withTemporaryRepository(async (root) => {
        writeFileSync(join(root, "tracked.ts"), "export const tracked = 1;\n");
        const input = collectReviewInput(root, "project", {
            completeContext: true,
        });
        const plan = createMecePlan(input, customBinding());
        const certificate = createMeceCertificate(plan, evaluateAll(plan));
        const legacyCertificate = {
            ...certificate,
            snapshotManifest: {
                ...certificate.snapshotManifest,
                snapshot: {
                    ...certificate.snapshotManifest.snapshot,
                    exclusionConfig: {
                        source: undefined,
                        path: ".noulint.json",
                        exclude: ["ignored.ts"],
                        contentHash: "0".repeat(64),
                        identity: {},
                    },
                },
            },
        } as unknown as typeof certificate;
        expect(
            await replanCertificate(
                root,
                legacyCertificate,
                async () => undefined,
            ),
        ).toMatchObject({ planId: certificate.planId, status: "skipped" });

        const explicitInput = collectReviewInput(root, "project", {
            completeContext: true,
            exclusionOverride: [],
            exclusionOrigin: "explicit",
        });
        const explicitPlan = createMecePlan(explicitInput, customBinding());
        const explicitCertificate = createMeceCertificate(
            explicitPlan,
            evaluateAll(explicitPlan),
        );
        expect(
            await replanCertificate(
                root,
                explicitCertificate,
                async () => undefined,
            ),
        ).toMatchObject({
            planId: explicitCertificate.planId,
            status: "skipped",
        });
    });
});
