import { expect, test } from "bun:test";

import {
    createMeceCertificate,
    createMeceEvaluation,
    createMecePlan,
    evaluateProviderResult,
} from "@/src/review/mece.ts";
import { acceptsReportedModel } from "@/src/review/system-one-response-model.ts";
import {
    binding,
    createInput,
    createResult,
    customOptions,
    firstRequest,
} from "@/test/mece-test-helpers.ts";

test("exact response model rules accept only the named model", () => {
    const rule = { match: "exact", model: "clef" } as const;
    expect(acceptsReportedModel(rule, "clef")).toBe(true);
    expect(acceptsReportedModel(rule, "clef-flash")).toBe(false);
    expect(acceptsReportedModel(rule, " clef")).toBe(false);
    expect(acceptsReportedModel(rule, undefined)).toBe(false);
});

test("prefix response model rules accept versions behind a moving alias", () => {
    const rule = { match: "prefix", prefix: "jev-" } as const;
    expect(acceptsReportedModel(rule, "jev-1.13.0")).toBe(true);
    expect(acceptsReportedModel(rule, "jev-1.14.0")).toBe(true);
    expect(acceptsReportedModel(rule, "jev-")).toBe(false);
    expect(acceptsReportedModel(rule, "jev-1.14.0 ")).toBe(false);
    expect(acceptsReportedModel(rule, "clef")).toBe(false);
    expect(acceptsReportedModel(rule, "")).toBe(false);
    expect(acceptsReportedModel(rule, 1)).toBe(false);
});

test("the Jev binding requests jev-latest and records the reported version", () => {
    expect(binding.requestModel).toBe("jev-latest");
    const plan = createMecePlan(createInput(), binding, customOptions());
    const request = firstRequest(plan);
    const result = {
        ...createResult(plan, request),
        reportedModel: "jev-1.14.0",
    };

    const evaluations = createMeceEvaluation(plan, request, result);
    const certificate = createMeceCertificate(plan, evaluations);

    expect(
        certificate.evaluations.map((evaluation) =>
            evaluation.questionState === "answered"
                ? evaluation.evidence.reportedModel
                : undefined,
        ),
    ).toEqual(evaluations.map(() => "jev-1.14.0"));
    expect(
        evaluateProviderResult(plan, request, {
            ...result,
            reportedModel: "clef",
        }).status,
    ).not.toBe("answered");
});

test("one audit rejects evaluations that report different models", () => {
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
    const plan = createMecePlan(input, binding, customOptions());
    expect(plan.requests.length).toBeGreaterThan(1);
    const evaluations = plan.requests.flatMap((request, index) =>
        createMeceEvaluation(plan, request, {
            ...createResult(plan, request),
            reportedModel: index === 0 ? "jev-1.13.0" : "jev-1.14.0",
        }),
    );

    expect(() => createMeceCertificate(plan, evaluations)).toThrow(
        "MECE evaluations must report exactly one model.",
    );
});
