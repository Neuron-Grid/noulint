import { expect, test } from "bun:test";
import { verifyCertificateBundle } from "@/scripts/certificate-verification/verify.ts";
import { assessSystemOneRequestBudget } from "@/src/audit/capabilities.ts";
import { hash, hashJson } from "@/src/audit/coverage.ts";
import type { MeceCertificate } from "@/src/audit/mece/certificate.ts";
import {
    assertPartitionContent,
    buildPartitionState,
} from "@/src/audit/mece/partition-plan.ts";
import { assertPartitionPlansIntegrity } from "@/src/audit/mece/partition-plan-integrity.ts";
import {
    createFailedMeceEvaluations,
    createMeceCertificate,
    createMeceFailureReport,
    createMecePlan,
    verifyMeceCertificate,
} from "@/src/audit/mece.ts";
import {
    chunkIdFor,
    sliceSourceBytes,
    verifyPartitionCoverage,
} from "@/src/audit/partition.ts";
import { buildReviewState } from "@/src/audit/state.ts";
import type {
    SystemOneJsonValue,
    SystemOneRequest,
} from "@/src/audit/system-one/model.ts";
import {
    binding,
    createInput,
    customRule,
    question,
} from "@/test/mece-test-helpers.ts";
import {
    bindingWithStateBudget,
    evaluateAll,
    multiFileProject,
    partitionedRules,
    partitionIndexOf,
    projectInput,
    sourceText,
} from "@/test/partition-test-helpers.ts";

type Plan = ReturnType<typeof createMecePlan>;
type ReviewState = ReturnType<typeof buildReviewState>;

const isJsonRecord = (
    value: SystemOneJsonValue | SystemOneRequest["state"],
): value is { [key: string]: SystemOneJsonValue } =>
    typeof value === "object" && value !== null && !Array.isArray(value);

const isStringArray = (
    value: SystemOneJsonValue | undefined,
): value is string[] =>
    Array.isArray(value) && value.every((item) => typeof item === "string");

const bodyCappedBinding = (
    original: NonNullable<
        ReturnType<typeof createMecePlan>["contextPlans"][number]
    >,
) => ({
    ...bindingWithUnboundedLocalRequestCaps,
    capabilities: {
        ...bindingWithUnboundedLocalRequestCaps.capabilities,
        maxBodyBytes: original.budget.requestBytes,
    },
});

const isReviewSourceFile = (value: SystemOneJsonValue): boolean => {
    if (!isJsonRecord(value)) return false;
    const segment = value["segment"];
    return (
        typeof value["path"] === "string" &&
        typeof value["content"] === "string" &&
        typeof value["truncated"] === "boolean" &&
        (segment === undefined ||
            (isJsonRecord(segment) &&
                Number.isSafeInteger(segment["start_line"]) &&
                Number.isSafeInteger(segment["end_line"]) &&
                Number.isSafeInteger(segment["total_lines"])))
    );
};

const isReviewState = (
    value: SystemOneRequest["state"],
): value is ReviewState => {
    if (
        !isJsonRecord(value) ||
        typeof value["task"] !== "string" ||
        !isStringArray(value["evaluation_policy"]) ||
        !isStringArray(value["review_paths"]) ||
        (value["review_scope"] !== undefined &&
            value["review_scope"] !== "partition")
    ) {
        return false;
    }
    return value["review_source"] === "project"
        ? Array.isArray(value["project_source"]) &&
              value["project_source"].every(isReviewSourceFile)
        : (value["review_source"] === "diff" ||
              value["review_source"] === "staged" ||
              value["review_source"] === "working-tree") &&
              typeof value["git_diff"] === "string" &&
              Array.isArray(value["source_context"]) &&
              value["source_context"].every(isReviewSourceFile);
};

const onlyPartitionPlan = (plan: Plan) => {
    expect(plan.partitionPlans).toHaveLength(1);
    const partitionPlan = plan.partitionPlans[0];
    if (partitionPlan === undefined) throw new Error("Expected a plan.");
    return partitionPlan;
};

const contextPlansByObligation = (plan: Plan) =>
    new Map(
        plan.contextPlans.map((context) => [context.obligationId, context]),
    );

const rehashPartitionPlan = (partitionPlan: Plan["partitionPlans"][number]) => {
    const { id: _id, ...body } = partitionPlan;
    return { ...body, id: `partition-plan:${hashJson(body)}` };
};

const expectLegacyBudgetPackedPlanToPass = (plan: Plan) => {
    const partitionPlan = onlyPartitionPlan(plan);
    const {
        id: _id,
        targetRequestBytes: _targetRequestBytes,
        ...legacyBody
    } = partitionPlan;
    const legacyPartitionPlan = {
        ...legacyBody,
        id: `partition-plan:${hashJson(legacyBody)}`,
    };
    expect(() =>
        assertPartitionPlansIntegrity(
            { ...plan, partitionPlans: [legacyPartitionPlan] },
            contextPlansByObligation(plan),
        ),
    ).not.toThrow();
};

const certificateBundle = (certificate: MeceCertificate) => {
    const body = {
        version: 1 as const,
        kind: "noulint-mece-certificates" as const,
        certificates: [certificate],
    };
    return { ...body, bundleHash: hashJson(body) };
};

const bindingWithUnboundedLocalRequestCaps = {
    ...binding,
    capabilities: {
        ...binding.capabilities,
        maxBodyBytes: null,
        maxInputBytes: null,
        contextWindowTokens: null,
        contextSafetyMarginTokens: 0,
        maxStatePlusLongestQuestionTokens: null,
        stateQuestionSafetyMarginTokens: 0,
    },
};

const stateOf = (plan: Plan, partitionId: string) => {
    const request = plan.requests.find(
        (planned) => planned.partitionId === partitionId,
    );
    if (request === undefined) throw new Error("Expected a request.");
    if (!isReviewState(request.request.state))
        throw new Error("Expected a review state in the partition request.");
    return request.request.state;
};

const expectPartitionRequestsAdmitted = (
    plan: Plan,
    partitionPlan: Plan["partitionPlans"][number],
) => {
    for (const partition of partitionPlan.partitions) {
        const asked = plan.requests
            .filter(({ partitionId }) => partitionId === partition.id)
            .flatMap(({ obligationIds }) => obligationIds)
            .toSorted();
        expect(asked).toEqual(plan.obligations.map(({ id }) => id).toSorted());
        const state = stateOf(plan, partition.id);
        expect(state.review_scope).toBe("partition");
        expect(
            state.evaluation_policy.some((line) =>
                line.includes("one deterministic context partition"),
            ),
        ).toBe(true);
        const partitionPaths = partition.chunks.map(({ path }) => {
            if (path === null) throw new Error("Expected a source file.");
            return path;
        });
        expect(state.project_source?.map(({ path }) => path)).toEqual(
            partitionPaths,
        );
    }
    for (const request of plan.requests) {
        expect(
            assessSystemOneRequestBudget(request.request, binding).admitted,
        ).toBe(true);
    }
};

test("a context that fits keeps the original single whole-context request", () => {
    const input = projectInput([
        { path: "src/a.ts", content: sourceText("a", 2) },
        { path: "src/b.ts", content: sourceText("b", 2) },
    ]);
    const plan = createMecePlan(input, binding);
    const partitionPlan = onlyPartitionPlan(plan);
    const request = plan.requests[0];

    expect(partitionPlan.method).toBe("whole-context");
    expect(partitionPlan.evaluationScope).toBe("whole-context");
    expect(partitionPlan.partitions).toHaveLength(1);
    expect(plan.requests).toHaveLength(1);
    expect(request?.admitted).toBe(true);
    expect(Object.keys(request?.request.questions ?? {})).toHaveLength(20);
    expect(request?.request.state).toEqual(
        buildReviewState(input, { partitioned: false }),
    );
    expect(request?.request.state).not.toHaveProperty("review_scope");
    expect(partitionPlan.partitions[0]?.stateHash).toBe(
        plan.contextPlans[0]?.stateHash,
    );

    const certificate = createMeceCertificate(
        plan,
        evaluateAll(plan, (questionId) =>
            questionId === "F01_SHARED_MUTABLE_STATE" ? 0.8 : 0.1,
        ),
    );
    expect(certificate.version).toBe(2);
    expect(certificate.aggregation.method).toBe("max-over-partitions");
    expect(
        certificate.aggregation.results.find(
            ({ obligationId }) =>
                obligationId === "project:F01_SHARED_MUTABLE_STATE",
        ),
    ).toMatchObject({ probability: 0.8, status: "WARN", partitionCount: 1 });
});

test("an oversized partition-enabled context covers every byte once", () => {
    const input = multiFileProject();
    const plan = createMecePlan(input, binding, { rules: partitionedRules });
    const partitionPlan = onlyPartitionPlan(plan);

    expect(
        plan.contextPlans.every(({ capability }) => !capability.admitted),
    ).toBe(true);
    expect(plan.contextPlans[0]?.capability.reasons).toContain(
        "state-plus-longest-question-budget",
    );
    expect(partitionPlan.method).toBe("source-unit-packing");
    expect(partitionPlan.targetRequestBytes).toBe(24_000);
    expect(partitionPlan.evaluationScope).toBe("partition-local");
    expect(partitionPlan.admitted).toBe(true);
    expect(partitionPlan.partitions.length).toBeGreaterThan(1);
    expect(plan.requests.every(({ admitted }) => admitted)).toBe(true);
    expectLegacyBudgetPackedPlanToPass(plan);
    expectPartitionRequestsAdmitted(plan, partitionPlan);
    const reassembled = new Map<string, string>();
    for (const partition of partitionPlan.partitions) {
        for (const file of stateOf(plan, partition.id).project_source ?? []) {
            reassembled.set(
                file.path,
                `${reassembled.get(file.path) ?? ""}${file.content}`,
            );
        }
    }
    expect(Object.fromEntries(reassembled)).toEqual(
        Object.fromEntries(
            input.sourceContext.map(({ path, content }) => [path, content]),
        ),
    );
});

test("the soft target can partition an admitted context and is verified offline", () => {
    const input = multiFileProject();
    const plan = createMecePlan(input, bindingWithUnboundedLocalRequestCaps, {
        rules: partitionedRules,
    });
    const partitionPlan = onlyPartitionPlan(plan);

    expect(
        plan.contextPlans.every(({ capability }) => capability.admitted),
    ).toBe(true);
    expect(plan.contextPlans[0]?.budget.requestBytes).toBeGreaterThan(24_000);
    expect(partitionPlan.targetRequestBytes).toBe(24_000);
    expect(partitionPlan.method).toBe("source-unit-packing");
    expect(() =>
        assertPartitionPlansIntegrity(plan, contextPlansByObligation(plan)),
    ).not.toThrow();

    const certificate = createMeceCertificate(plan, evaluateAll(plan));
    const verified = verifyCertificateBundle(
        certificateBundle(certificate),
        (path) => {
            const source = input.sourceContext.find(
                (candidate) => candidate.path === path,
            );
            return source === undefined
                ? { kind: "missing" }
                : { kind: "file", bytes: Buffer.from(source.content, "utf8") };
        },
    );
    expect(verified.status).toBe("verified");
});

test("question batching preserves whole files that fit a single-question request", () => {
    const input = multiFileProject();
    const plan = createMecePlan(input, binding, { rules: partitionedRules });
    const partitionPlan = onlyPartitionPlan(plan);
    const chunks = partitionPlan.partitions.flatMap(({ chunks }) => chunks);

    expect(
        chunks.map(({ path, startByte, endByte }) => ({
            path,
            startByte,
            endByte,
        })),
    ).toEqual(
        input.sourceContext.map(({ path, content }) => ({
            path,
            startByte: 0,
            endByte: Buffer.byteLength(content, "utf8"),
        })),
    );
    expect(plan.requests.length).toBeGreaterThan(
        partitionPlan.partitions.length,
    );
    expect(
        plan.requests.every(({ budget }) => budget.requestBytes <= 24_000),
    ).toBe(true);
    expectPartitionRequestsAdmitted(plan, partitionPlan);

    const certificate = createMeceCertificate(
        plan,
        evaluateAll(plan, (id) =>
            id === "F01_SHARED_MUTABLE_STATE" ? 0.8 : 0.1,
        ),
    );
    expect(
        certificate.aggregation.results.find(
            ({ obligationId }) =>
                obligationId === "project:F01_SHARED_MUTABLE_STATE",
        ),
    ).toMatchObject({ status: "WARN", probability: 0.8 });
    expect(verifyMeceCertificate(plan, certificate)).toBe(true);
    expect(
        createMecePlan(input, binding, { rules: partitionedRules }).planHash,
    ).toBe(plan.planHash);
});

test("a soft-target base that exceeds the hard cap falls back to the admitted whole context", () => {
    const input = createInput([
        { path: "src/a.ts", content: "x\n", truncated: false },
    ]);
    const rule = {
        ...customRule("file", ["@file"]),
        contextPolicy: "source-partitions" as const,
    };
    const options = {
        rules: [rule],
        questions: { [rule.questionId]: question("Q".repeat(25_000)) },
    };
    const uncapped = createMecePlan(
        input,
        bindingWithUnboundedLocalRequestCaps,
        options,
    );
    const original = uncapped.contextPlans[0];
    if (original === undefined) throw new Error("Expected a context plan.");
    const limitedBinding = bodyCappedBinding(original);
    expect(
        assessSystemOneRequestBudget(
            {
                state: buildPartitionState(input, []),
                questions: original.request.questions,
            },
            limitedBinding,
        ).admitted,
    ).toBe(false);
    const plan = createMecePlan(input, limitedBinding, options);
    const partitionPlan = onlyPartitionPlan(plan);

    expect(plan.contextPlans[0]?.capability.admitted).toBe(true);
    expect(partitionPlan.method).toBe("whole-context");
    expect(partitionPlan.admitted).toBe(true);
    expect(partitionPlan.reasons).toEqual([]);
    expect(plan.requests[0]?.admitted).toBe(true);
});

test("a partition line that exceeds a hard cap falls back without rejecting an admitted whole context", () => {
    const input = createInput([
        { path: "src/a.ts", content: `${"x".repeat(500)}\n`, truncated: false },
    ]);
    const rule = {
        ...customRule("file", ["@file"]),
        contextPolicy: "source-partitions" as const,
    };
    const options = {
        rules: [rule],
        questions: { [rule.questionId]: question("Q".repeat(25_000)) },
    };
    const uncapped = createMecePlan(
        input,
        bindingWithUnboundedLocalRequestCaps,
        options,
    );
    const original = uncapped.contextPlans[0];
    if (original === undefined) throw new Error("Expected a context plan.");
    const limitedBinding = bodyCappedBinding(original);
    const source = input.sourceContext[0];
    if (source === undefined) throw new Error("Expected a source file.");
    const sourceBytes = Buffer.byteLength(source.content, "utf8");
    const line = {
        sourceId: `file:${source.path}`,
        path: source.path,
        startByte: 0,
        endByte: sourceBytes,
        startLine: 1,
        endLine: 1,
        totalLines: 1,
        sourceByteLength: sourceBytes,
        content: source.content,
    };
    expect(
        assessSystemOneRequestBudget(
            {
                state: buildPartitionState(input, []),
                questions: original.request.questions,
            },
            limitedBinding,
        ).admitted,
    ).toBe(true);
    expect(
        assessSystemOneRequestBudget(
            {
                state: buildPartitionState(input, [line]),
                questions: original.request.questions,
            },
            limitedBinding,
        ).admitted,
    ).toBe(false);
    const plan = createMecePlan(input, limitedBinding, options);
    const partitionPlan = onlyPartitionPlan(plan);

    expect(plan.contextPlans[0]?.capability.admitted).toBe(true);
    expect(partitionPlan.method).toBe("whole-context");
    expect(partitionPlan.admitted).toBe(true);
    expect(partitionPlan.reasons).toEqual([]);
    expect(plan.requests[0]?.admitted).toBe(true);
});

const mixedFallbackPlan = () => {
    const input = createInput([
        { path: "src/a.ts", content: `${"x".repeat(500)}\n`, truncated: false },
    ]);
    const admittedRule = {
        ...customRule("global", ["@target"]),
        id: "admitted-rule",
        questionId: "admitted-rule",
        parentRuleId: "admitted-rule",
        contextPolicy: "source-partitions" as const,
    };
    const hardFailureRule = {
        ...customRule("global", ["@target"]),
        id: "hard-failure-rule",
        questionId: "hard-failure-rule",
        parentRuleId: "hard-failure-rule",
        contextPolicy: "source-partitions" as const,
    };
    const options = {
        rules: [admittedRule, hardFailureRule],
        questions: {
            [admittedRule.questionId]: question("Q".repeat(25_000)),
            [hardFailureRule.questionId]: question("Q".repeat(26_000)),
        },
    };
    const uncapped = createMecePlan(
        input,
        bindingWithUnboundedLocalRequestCaps,
        options,
    );
    const admittedContext = uncapped.contextPlans.find(
        ({ ruleId }) => ruleId === admittedRule.id,
    );
    if (admittedContext === undefined)
        throw new Error("Expected the admitted context plan.");
    const limitedBinding = bodyCappedBinding(admittedContext);
    const plan = createMecePlan(input, limitedBinding, options);
    return { plan, admittedRule, hardFailureRule };
};

test("mixed admitted and hard-budget contexts keep separate whole-context fallbacks", () => {
    const { plan, admittedRule, hardFailureRule } = mixedFallbackPlan();
    const partitionFor = (ruleId: string) => {
        const context = plan.contextPlans.find(
            ({ ruleId: id }) => id === ruleId,
        );
        if (context === undefined)
            throw new Error(`Expected a context plan for ${ruleId}.`);
        const partition = plan.partitionPlans.find(({ obligationIds }) =>
            obligationIds.includes(context.obligationId),
        );
        if (partition === undefined)
            throw new Error(`Expected a partition plan for ${ruleId}.`);
        return partition;
    };
    const admittedPartition = partitionFor(admittedRule.id);
    const hardFailurePartition = partitionFor(hardFailureRule.id);

    expect(
        plan.contextPlans.find(({ ruleId }) => ruleId === admittedRule.id)
            ?.capability.admitted,
    ).toBe(true);
    expect(
        plan.contextPlans.find(({ ruleId }) => ruleId === hardFailureRule.id)
            ?.capability.admitted,
    ).toBe(false);
    expect(admittedPartition.method).toBe("whole-context");
    expect(admittedPartition.admitted).toBe(true);
    expect(admittedPartition.reasons).toEqual([]);
    expect(hardFailurePartition.method).toBe("whole-context");
    expect(hardFailurePartition.admitted).toBe(false);
    expect(hardFailurePartition.reasons).toContain("body-limit");
});

test("partition integrity rejects forged soft targets and non-budget failures", () => {
    const input = multiFileProject();
    const plan = createMecePlan(input, bindingWithUnboundedLocalRequestCaps, {
        rules: partitionedRules,
    });
    const partitionPlan = onlyPartitionPlan(plan);
    const contextPlans = contextPlansByObligation(plan);
    const forgedTarget = rehashPartitionPlan({
        ...partitionPlan,
        targetRequestBytes: Number.MAX_SAFE_INTEGER,
    });

    expect(() =>
        assertPartitionPlansIntegrity(
            { ...plan, partitionPlans: [forgedTarget] },
            contextPlans,
        ),
    ).toThrow(/invalid soft request target/);

    const invalidTargets = [
        0,
        -1,
        1,
        1.5,
        23_999,
        24_001,
        Number.MAX_SAFE_INTEGER + 1,
    ];
    for (const targetRequestBytes of invalidTargets) {
        const invalid = rehashPartitionPlan({
            ...partitionPlan,
            targetRequestBytes,
        });
        expect(() =>
            assertPartitionPlansIntegrity(
                { ...plan, partitionPlans: [invalid] },
                contextPlans,
            ),
        ).toThrow(/invalid soft request target/);
    }

    const withUnrepresentedRelation = plan.contextPlans.map((context) => ({
        ...context,
        dependencyRelations: [
            {
                id: "unrepresented",
                from: "src/a.ts",
                to: "src/b.ts",
                relation: "calls",
            },
        ],
    }));
    const invalidContexts = new Map(
        withUnrepresentedRelation.map((context) => [
            context.obligationId,
            context,
        ]),
    );
    expect(() => assertPartitionPlansIntegrity(plan, invalidContexts)).toThrow(
        /not justified by its ContextPlans/,
    );
});

test("a whole-context rule cannot be reinterpreted as source packing", () => {
    const input = multiFileProject();
    const wholeRule = customRule("global", ["@target"]);
    const partitionRule = {
        ...wholeRule,
        contextPolicy: "source-partitions" as const,
    };
    const wholePlan = createMecePlan(
        input,
        bindingWithUnboundedLocalRequestCaps,
        {
            rules: [wholeRule],
            questions: { [wholeRule.questionId]: question() },
        },
    );
    const partitionedPlan = createMecePlan(
        input,
        bindingWithUnboundedLocalRequestCaps,
        {
            rules: [partitionRule],
            questions: { [partitionRule.questionId]: question() },
        },
    );
    const packed = partitionedPlan.partitionPlans[0];
    if (packed === undefined)
        throw new Error("Expected a source partition plan fixture.");
    const { targetRequestBytes: _targetRequestBytes, ...legacyBody } = packed;
    const forged = rehashPartitionPlan({
        ...legacyBody,
        contextPolicy: "whole-context",
    });

    expect(onlyPartitionPlan(wholePlan).method).toBe("whole-context");
    expect(() =>
        assertPartitionPlansIntegrity(
            { ...wholePlan, partitionPlans: [forged] },
            contextPlansByObligation(wholePlan),
        ),
    ).toThrow(/not justified by its ContextPlans/);
});

test("the independent certificate verifier rejects rehashed targets below or above the fixed target", () => {
    const input = multiFileProject();
    const plan = createMecePlan(input, bindingWithUnboundedLocalRequestCaps, {
        rules: partitionedRules,
    });
    const certificate = createMeceCertificate(plan, evaluateAll(plan));
    if (certificate.version !== 2)
        throw new Error("Expected a built-in certificate fixture.");
    const { certificateHash: _certificateHash, ...certificateBody } =
        certificate;
    const readSource = (path: string) => {
        const source = input.sourceContext.find(
            (candidate) => candidate.path === path,
        );
        return source === undefined
            ? { kind: "missing" as const }
            : {
                  kind: "file" as const,
                  bytes: Buffer.from(source.content, "utf8"),
              };
    };
    for (const targetRequestBytes of [
        1,
        23_999,
        24_001,
        Number.MAX_SAFE_INTEGER,
    ]) {
        const partitionPlans = certificateBody.partitionPlans.map(
            (partitionPlan, index) =>
                index !== 0
                    ? partitionPlan
                    : rehashPartitionPlan({
                          ...partitionPlan,
                          targetRequestBytes,
                      }),
        );
        const forgedBody = { ...certificateBody, partitionPlans };
        const forgedCertificate = {
            ...forgedBody,
            certificateHash: hashJson(forgedBody),
        };
        const verified = verifyCertificateBundle(
            certificateBundle(forgedCertificate),
            readSource,
        );

        expect(verified.status).toBe("failed");
        expect(verified.status === "failed" && verified.issues).toContain(
            `partition delivery differs: ${partitionPlans[0]?.id}`,
        );
    }
});

test("a file larger than one partition is segmented with explicit line ranges", () => {
    const content = sourceText("large", 120);
    const input = projectInput([{ path: "src/large.ts", content }]);
    const plan = createMecePlan(input, binding, { rules: partitionedRules });
    const partitionPlan = onlyPartitionPlan(plan);
    const lines = content.split("\n");

    expect(partitionPlan.partitions.length).toBeGreaterThan(1);
    expect(partitionPlan.coverage).toEqual([
        {
            sourceId: "file:src/large.ts",
            mode: "partitioned",
            byteLength: Buffer.byteLength(content, "utf8"),
            contentHash: hash(content),
            chunkIds: partitionPlan.partitions.flatMap(({ chunks }) =>
                chunks.map(({ id }) => id),
            ),
        },
    ]);
    for (const partition of partitionPlan.partitions) {
        const [chunk] = partition.chunks;
        const [file] = stateOf(plan, partition.id).project_source ?? [];
        if (chunk === undefined || file === undefined)
            throw new Error("Expected one segment.");
        expect(file.content).toBe(
            sliceSourceBytes(content, chunk.startByte, chunk.endByte),
        );
        expect(file.segment).toEqual({
            start_line: chunk.startLine,
            end_line: chunk.endLine,
            total_lines: lines.length - 1,
        });
        // Segments begin at a top-level declaration, never mid-block.
        expect(lines[chunk.startLine - 1]).toMatch(/^export const large\d+ =/);
    }
});

test("partitioning starts exactly at the selected binding's state-plus-question boundary", () => {
    const input = multiFileProject(2);
    const unpartitioned = createMecePlan(
        input,
        bindingWithStateBudget(10_000_000),
        { rules: partitionedRules },
    );
    const exact = Math.max(
        ...unpartitioned.contextPlans.map(
            ({ budget }) => budget.statePlusLongestQuestionBytes,
        ),
    );
    const longest = unpartitioned.contextPlans
        .filter(({ budget }) => budget.statePlusLongestQuestionBytes === exact)
        .map(({ obligationId }) => obligationId);
    const atLimit = createMecePlan(input, bindingWithStateBudget(exact), {
        rules: partitionedRules,
    });
    const belowLimit = createMecePlan(
        input,
        bindingWithStateBudget(exact - 1),
        {
            rules: partitionedRules,
        },
    );

    expect(onlyPartitionPlan(atLimit).method).toBe("whole-context");
    expect(atLimit.requests.every(({ admitted }) => admitted)).toBe(true);
    // Only obligations whose own question crosses the limit are partitioned.
    expect(
        belowLimit.partitionPlans
            .filter(({ method }) => method === "source-unit-packing")
            .flatMap(({ obligationIds }) => obligationIds),
    ).toEqual(longest);
    expect(
        belowLimit.partitionPlans.find(
            ({ method }) => method === "whole-context",
        )?.obligationIds,
    ).toHaveLength(20 - longest.length);
    expect(belowLimit.requests.every(({ admitted }) => admitted)).toBe(true);
    expect(
        Math.max(
            ...belowLimit.requests.map(
                ({ budget }) => budget.statePlusLongestQuestionBytes,
            ),
        ),
    ).toBeLessThanOrEqual(exact - 1);
});

test("partition plans are deterministic and independent of input file order", () => {
    const input = multiFileProject();
    const reordered = projectInput(
        input.sourceContext.toReversed().map(({ path, content }) => ({
            path,
            content,
        })),
    );
    const first = createMecePlan(input, binding, { rules: partitionedRules });
    const second = createMecePlan(input, binding, { rules: partitionedRules });
    const shuffled = createMecePlan(reordered, binding, {
        rules: partitionedRules,
    });

    expect(second.planHash).toBe(first.planHash);
    expect(hashJson(second.partitionPlans)).toBe(
        hashJson(first.partitionPlans),
    );
    // The original ContextPlan keeps collector order, so only its ID binding
    // differs; partitions, coverage, sizing, and request states do not.
    const partitionsOf = (plan: Plan) =>
        plan.partitionPlans.map(
            ({ partitions, coverage, sizingQuestionIds, method }) => ({
                partitions,
                coverage,
                sizingQuestionIds,
                method,
            }),
        );
    expect(hashJson(partitionsOf(shuffled))).toBe(
        hashJson(partitionsOf(first)),
    );
    expect(
        shuffled.requests.map(({ hashes }) => hashes.request).toSorted(),
    ).toEqual(first.requests.map(({ hashes }) => hashes.request).toSorted());
});

test("whole-context rules and relation rules never partition", () => {
    const input = multiFileProject();
    const rule = customRule("global", ["@target"]);
    const plan = createMecePlan(input, binding, {
        rules: [rule],
        questions: { [rule.questionId]: question() },
    });
    const partitionPlan = onlyPartitionPlan(plan);

    expect(partitionPlan.method).toBe("whole-context");
    expect(partitionPlan.admitted).toBe(false);
    expect(plan.requests).toHaveLength(1);
    expect(plan.requests[0]?.reasons).toContain(
        "state-plus-longest-question-budget",
    );
    expect(() =>
        createMecePlan(input, binding, {
            rules: [
                {
                    ...customRule(
                        "relation",
                        ["src/a.ts", "src/b.ts"],
                        [
                            {
                                id: "a-b",
                                from: "src/a.ts",
                                to: "src/b.ts",
                                relation: "calls",
                            },
                        ],
                    ),
                    contextPolicy: "source-partitions",
                },
            ],
            questions: { "test-rule": question() },
        }),
    ).toThrow(/cannot partition its dependency context/);
});

test("an unsplittable line fails closed before HTTP with an explicit reason", () => {
    const input = projectInput([
        { path: "src/a.ts", content: sourceText("a", 10) },
        { path: "src/minified.js", content: `${"x".repeat(30_000)}\n` },
    ]);
    const plan = createMecePlan(input, binding, { rules: partitionedRules });
    const partitionPlan = onlyPartitionPlan(plan);

    expect(partitionPlan.method).toBe("whole-context");
    expect(partitionPlan.admitted).toBe(false);
    expect(partitionPlan.reasons).toContain(
        "context-partition-unit-exceeds-budget",
    );
    expect(plan.requests.every(({ admitted }) => !admitted)).toBe(true);
    const failed = plan.requests.flatMap((request) =>
        createFailedMeceEvaluations(plan, request, { reason: "not admitted" }),
    );
    expect(
        failed.every(
            ({ questionState }) => questionState === "generated-not-sent",
        ),
    ).toBe(true);
    expect(() => createMeceCertificate(plan, failed)).toThrow();
    expect(createMeceFailureReport(plan, failed).certificate).toBe(
        "not-issued",
    );
});

test("a question too large for an empty partition fails alone", () => {
    const input = multiFileProject();
    const [small, huge] = ["small-rule", "huge-rule"].map((id) => ({
        ...customRule("global", ["@target"]),
        id,
        questionId: id,
        parentRuleId: id,
        contextPolicy: "source-partitions" as const,
    }));
    if (small === undefined || huge === undefined)
        throw new Error("Expected two rules.");
    const plan = createMecePlan(input, binding, {
        rules: [small, huge],
        questions: {
            [small.questionId]: question(),
            [huge.questionId]: question("x".repeat(30_000)),
        },
    });
    const byObligation = new Map(
        plan.partitionPlans.flatMap((partitionPlan) =>
            partitionPlan.obligationIds.map((id) => [id, partitionPlan]),
        ),
    );

    expect(byObligation.get(`project:${small.id}`)?.method).toBe(
        "source-unit-packing",
    );
    expect(byObligation.get(`project:${small.id}`)?.admitted).toBe(true);
    expect(byObligation.get(`project:${huge.id}`)?.method).toBe(
        "whole-context",
    );
    expect(byObligation.get(`project:${huge.id}`)?.reasons).toContain(
        "context-partition-base-exceeds-budget",
    );
});

test("change reviews pin the complete diff in every partition", () => {
    const input = createInput(
        ["src/a.ts", "src/b.ts", "src/c.ts", "src/d.ts"].map((path, index) => ({
            path,
            content: sourceText(`change${index}`, 22),
            truncated: false,
        })),
    );
    const plan = createMecePlan(input, binding, { rules: partitionedRules });
    const partitionPlan = onlyPartitionPlan(plan);

    expect(partitionPlan.method).toBe("source-unit-packing");
    expect(
        partitionPlan.coverage.find(({ sourceId }) => sourceId === "diff")
            ?.mode,
    ).toBe("pinned");
    for (const partition of partitionPlan.partitions) {
        expect(partition.chunks[0]?.sourceId).toBe("diff");
        const state = stateOf(plan, partition.id);
        expect(state.git_diff).toBe(input.diff);
        expect(
            state.evaluation_policy.some((line) =>
                line.includes("complete supplied CHANGE"),
            ),
        ).toBe(true);
    }
});

test("partition content is re-derived from the snapshot and rejects mutated sources", () => {
    const input = multiFileProject();
    const plan = createMecePlan(input, binding, { rules: partitionedRules });
    const mutated = projectInput(
        input.sourceContext.map(({ path, content }) => ({
            path,
            content:
                path === "src/c.ts"
                    ? content.replace("input", "INPUT")
                    : content,
        })),
    );
    const forged = structuredClone(plan.partitionPlans).map(
        (partitionPlan) => ({
            ...partitionPlan,
            partitions: partitionPlan.partitions.map((partition, index) => ({
                ...partition,
                chunks: partition.chunks.map((chunk) => ({
                    ...chunk,
                    contentHash:
                        index === 0 ? hash("forged") : chunk.contentHash,
                })),
            })),
        }),
    );

    expect(() =>
        assertPartitionContent(plan.partitionPlans, input, binding),
    ).not.toThrow();
    expect(() =>
        assertPartitionContent(plan.partitionPlans, mutated, binding),
    ).toThrow(/does not match the snapshot content/);
    expect(() => assertPartitionContent(forged, input, binding)).toThrow(
        /does not match the snapshot content/,
    );
});

test("partition content keeps line spans for non-line-aligned byte ranges", () => {
    const content = "alpha\nbeta\nomega\n";
    const input = projectInput([{ path: "src/a.ts", content }]);
    const plan = createMecePlan(input, binding);
    const endByte = Buffer.byteLength(content, "utf8");
    const partitionPlans = plan.partitionPlans.map((partitionPlan) => ({
        ...partitionPlan,
        partitions: partitionPlan.partitions.map((partition) => ({
            ...partition,
            chunks: partition.chunks.map((chunk) => {
                const startByte = 1;
                const slice = content.slice(startByte);
                return {
                    ...chunk,
                    id: chunkIdFor(chunk.sourceId, startByte, endByte),
                    startByte,
                    endByte,
                    byteLength: endByte - startByte,
                    startLine: 2,
                    endLine: 4,
                    contentHash: hash(slice),
                };
            }),
        })),
    }));

    expect(() =>
        assertPartitionContent(partitionPlans, input, binding),
    ).not.toThrow();
});

test("partition content rejects byte ranges that split UTF-8 characters", () => {
    const content = "aé\n";
    const input = projectInput([{ path: "src/a.ts", content }]);
    const plan = createMecePlan(input, binding);
    const endByte = Buffer.byteLength(content, "utf8");
    const partitionPlans = plan.partitionPlans.map((partitionPlan) => ({
        ...partitionPlan,
        partitions: partitionPlan.partitions.map((partition) => ({
            ...partition,
            chunks: partition.chunks.map((chunk) => ({
                ...chunk,
                id: chunkIdFor(chunk.sourceId, 2, endByte),
                startByte: 2,
                endByte,
                byteLength: endByte - 2,
            })),
        })),
    }));

    expect(() =>
        assertPartitionContent(partitionPlans, input, binding),
    ).toThrow();
});

test("partition content preserves UTF-8 replacement for lone surrogates", () => {
    const content = "\uD800\n";
    const input = projectInput([{ path: "src/a.ts", content }]);
    const plan = createMecePlan(input, binding);

    expect(plan.partitionPlans[0]?.partitions[0]?.chunks[0]?.contentHash).toBe(
        hash("�\n"),
    );
    expect(() =>
        assertPartitionContent(plan.partitionPlans, input, binding),
    ).not.toThrow();
});

test("partition content rejects non-integer and out-of-bounds byte ranges", () => {
    const content = "alpha\nbeta\n";
    const input = projectInput([{ path: "src/a.ts", content }]);
    const plan = createMecePlan(input, binding);
    const byteLength = Buffer.byteLength(content, "utf8");

    const invalidRanges: readonly [number, number][] = [
        [-1, byteLength],
        [0.5, byteLength],
        [0, byteLength + 1],
        [byteLength, 0],
    ];
    for (const [startByte, endByte] of invalidRanges) {
        const partitionPlans = plan.partitionPlans.map((partitionPlan) => ({
            ...partitionPlan,
            partitions: partitionPlan.partitions.map((partition) => ({
                ...partition,
                chunks: partition.chunks.map((chunk) => ({
                    ...chunk,
                    startByte,
                    endByte,
                })),
            })),
        }));
        expect(() =>
            assertPartitionContent(partitionPlans, input, binding),
        ).toThrow("Source byte range is outside its content.");
    }
});

test("aggregation takes the maximum partition answer without promoting uncertainty", () => {
    const input = multiFileProject();
    const plan = createMecePlan(input, binding, { rules: partitionedRules });
    const evaluations = evaluateAll(plan, (questionId, request) => {
        const index = partitionIndexOf(plan, request);
        if (questionId === "F01_SHARED_MUTABLE_STATE")
            return index === 1 ? 0.95 : 0.1;
        if (questionId === "F02_MUTATION_SCOPE") return index === 2 ? 0.5 : 0.2;
        return 0.1;
    });
    const certificate = createMeceCertificate(plan, evaluations);
    const result = (rule: string) =>
        certificate.aggregation.results.find(
            ({ obligationId }) => obligationId === `project:${rule}`,
        );
    const partitions = onlyPartitionPlan(plan).partitions;

    expect(result("F01_SHARED_MUTABLE_STATE")).toMatchObject({
        probability: 0.95,
        status: "BLOCK",
        partitionCount: partitions.length,
        decisivePartitionIds: [partitions[1]?.id],
    });
    expect(result("F02_MUTATION_SCOPE")).toMatchObject({
        probability: 0.5,
        status: "UNCERTAIN",
        decisivePartitionIds: [partitions[2]?.id],
    });
    expect(result("F03_EFFECT_SEPARATION")?.status).toBe("PASS");
    expect(certificate.evaluations).toHaveLength(20 * partitions.length);
    expect(verifyMeceCertificate(plan, certificate)).toBe(true);
});

test("a failed, missing, or duplicate partition evaluation blocks aggregation", () => {
    const plan = createMecePlan(multiFileProject(), binding, {
        rules: partitionedRules,
    });
    const [firstRequest, secondRequest] = plan.requests;
    if (firstRequest === undefined || secondRequest === undefined)
        throw new Error("Expected partition requests.");
    const answered = evaluateAll(plan);
    const failedRequests = plan.requests.filter(
        ({ partitionId }) => partitionId === secondRequest.partitionId,
    );
    const failedRequestIds = new Set(failedRequests.map(({ id }) => id));
    const failedPartition = [
        ...answered.filter(({ requestId }) => !failedRequestIds.has(requestId)),
        ...failedRequests.flatMap((request) =>
            createFailedMeceEvaluations(plan, request, {
                reason: new Error("timeout"),
            }),
        ),
    ];

    expect(() => createMeceCertificate(plan, failedPartition)).toThrow();
    const report = createMeceFailureReport(plan, failedPartition);
    expect(report.failureCount).toBe(20);
    expect(report.failedEvaluationCount).toBe(20);
    expect(
        report.errors.every(
            ({ partitionId }) => partitionId === secondRequest.partitionId,
        ),
    ).toBe(true);
    expect(
        report.lifecycle.filter(
            ({ questionState }) => questionState === "answered",
        ),
    ).toHaveLength(answered.length - 20);
    expect(() =>
        createMeceCertificate(
            plan,
            answered.filter(({ requestId }) => requestId !== firstRequest.id),
        ),
    ).toThrow();
    expect(() =>
        createMeceCertificate(plan, [...answered, ...answered.slice(0, 1)]),
    ).toThrow();
});

const expectPartitionCoverage = (
    certificate: ReturnType<typeof createMeceCertificate>,
    contents: ReadonlyMap<string, string>,
) => {
    const manifest = certificate.snapshotManifest;
    for (const partitionPlan of certificate.partitionPlans) {
        const coverage = verifyPartitionCoverage(
            manifest.actualSources.map(({ id, byteLength, contentHash }) => ({
                id,
                byteLength,
                contentHash,
                mode: "partitioned" as const,
            })),
            partitionPlan.partitions.map(({ chunks }) => chunks),
        );
        expect(coverage.map(({ sourceId }) => sourceId)).toEqual(
            manifest.actualSources.map(({ id }) => id),
        );
        for (const partition of partitionPlan.partitions) {
            for (const chunk of partition.chunks) {
                expect(
                    hash(
                        sliceSourceBytes(
                            contents.get(chunk.sourceId) ?? "",
                            chunk.startByte,
                            chunk.endByte,
                        ),
                    ),
                ).toBe(chunk.contentHash);
            }
            const requests = certificate.requests.filter(
                ({ partitionId }) => partitionId === partition.id,
            );
            expect(
                requests.every(
                    ({ stateHash }) => stateHash === partition.stateHash,
                ),
            ).toBe(true);
            expect(
                requests
                    .flatMap(({ obligationIds }) => obligationIds)
                    .toSorted(),
            ).toEqual([...partitionPlan.obligationIds].toSorted());
        }
    }
};

const expectCertificateBindingsAndTamperingRejected = (
    plan: Plan,
    certificate: ReturnType<typeof createMeceCertificate>,
) => {
    expect(
        certificate.partitionPlans
            .flatMap(({ contextPlanIds }) => contextPlanIds)
            .toSorted(),
    ).toEqual(certificate.contextPlans.map(({ id }) => id).toSorted());
    expect(certificate.planHash).toBe(plan.planHash);
    expect(certificate.snapshotHash).toBe(plan.snapshotHash);
    expect(JSON.stringify(certificate)).not.toContain("export const value0");

    const { certificateHash: _hash, ...body } = certificate;
    const forgedBody = {
        ...body,
        partitionPlans: body.partitionPlans.map((partitionPlan) => ({
            ...partitionPlan,
            partitions: partitionPlan.partitions.slice(1),
        })),
    };
    expect(
        verifyMeceCertificate(plan, {
            ...forgedBody,
            certificateHash: hashJson(forgedBody),
        }),
    ).toBe(false);
    const forgedAggregationBody = {
        ...body,
        aggregation: {
            ...body.aggregation,
            results: body.aggregation.results.map((result) => ({
                ...result,
                decisivePartitionIds: result.decisivePartitionIds.slice(1),
            })),
        },
    };
    expect(
        verifyMeceCertificate(plan, {
            ...forgedAggregationBody,
            certificateHash: hashJson(forgedAggregationBody),
        }),
    ).toBe(false);
};

test("the certificate alone proves full source coverage for each partition plan", () => {
    const input = multiFileProject();
    const plan = createMecePlan(input, binding, { rules: partitionedRules });
    const certificate = createMeceCertificate(plan, evaluateAll(plan));
    const contents = new Map(
        input.sourceContext.map(({ path, content }) => [
            `file:${path}`,
            content,
        ]),
    );
    expectPartitionCoverage(certificate, contents);
    expectCertificateBindingsAndTamperingRejected(plan, certificate);
});
