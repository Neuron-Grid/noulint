import { expect, test } from "bun:test";
import { assessSystemOneRequestBudget } from "@/src/audit/capabilities.ts";
import { hash, hashJson } from "@/src/audit/coverage.ts";
import { assertPartitionContent } from "@/src/audit/mece/partition-plan.ts";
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

const onlyPartitionPlan = (plan: Plan) => {
    expect(plan.partitionPlans).toHaveLength(1);
    const partitionPlan = plan.partitionPlans[0];
    if (partitionPlan === undefined) throw new Error("Expected a plan.");
    return partitionPlan;
};

const stateOf = (plan: Plan, partitionId: string) => {
    const request = plan.requests.find(
        (planned) => planned.partitionId === partitionId,
    );
    if (request === undefined) throw new Error("Expected a request.");
    return request.request.state as {
        review_scope?: string;
        review_paths: string[];
        evaluation_policy: string[];
        project_source?: {
            path: string;
            content: string;
            truncated: boolean;
            segment?: {
                start_line: number;
                end_line: number;
                total_lines: number;
            };
        }[];
        source_context?: { path: string; content: string }[];
        git_diff?: string;
    };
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
    expect(partitionPlan.evaluationScope).toBe("partition-local");
    expect(partitionPlan.admitted).toBe(true);
    expect(partitionPlan.partitions.length).toBeGreaterThan(1);
    expect(plan.requests.every(({ admitted }) => admitted)).toBe(true);
    expect(plan.requests).toHaveLength(partitionPlan.partitions.length);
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
        expect(
            state.project_source?.map(({ path }) => path as string | null),
        ).toEqual(partition.chunks.map(({ path }) => path));
    }
    for (const request of plan.requests) {
        expect(
            assessSystemOneRequestBudget(request.request, binding).admitted,
        ).toBe(true);
    }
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
    expect(
        onlyPartitionPlan(first).partitions.map(({ chunks }) =>
            chunks.map(({ path }) => path),
        ),
    ).toEqual([
        ["src/a.ts", "src/b.ts"],
        ["src/c.ts", "src/d.ts"],
        ["src/e.ts"],
    ]);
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
    const failedPartition = [
        ...answered.filter(({ requestId }) => requestId !== secondRequest.id),
        ...createFailedMeceEvaluations(plan, secondRequest, {
            reason: new Error("timeout"),
        }),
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
