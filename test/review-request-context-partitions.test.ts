import { expect, test } from "bun:test";
import { join } from "node:path";
import type { Fetch } from "@/src/adapters/providers/options.ts";
import { resolveSystemOneBinding } from "@/src/adapters/providers/system-one/catalog.ts";
import { collectReviewInput, resolveGitRoot } from "@/src/adapters/source.ts";
import type { ReviewInput } from "@/src/audit/input.ts";
import { createMecePlan, type MeceCertificate } from "@/src/audit/mece.ts";
import {
    createReviewSourceSnapshot,
    hashSnapshotValue,
} from "@/src/audit/snapshot.ts";
import { runReviewRequest } from "@/src/review/request.ts";
import {
    multiFileProject,
    projectInput,
    sourceText,
} from "@/test/partition-test-helpers.ts";
import { recordReport } from "@/test/review-test-helpers.ts";

type RequestPayload = {
    model: string;
    state: {
        review_scope?: string;
        review_paths: string[];
        project_source?: { path: string; content: string }[];
        git_diff?: string;
    };
    questions: Record<string, { instructions: string }>;
};

const API_KEY = "context-partition-test-api-key";

const respond = (body: RequestPayload, probability: (id: string) => number) =>
    Response.json({
        answers: Object.fromEntries(
            Object.keys(body.questions).map((id) => [
                id,
                { type: "noul", noul: probability(id) },
            ]),
        ),
        model: body.model,
        usage: { input_tokens: 11, output_tokens: 2 },
    });

const withSnapshot = (input: ReviewInput): ReviewInput => ({
    ...input,
    snapshot: createReviewSourceSnapshot(input, {
        expectedSources: input.reviewablePaths,
        files: input.sourceContext.map(({ path, content }) => ({
            path,
            contentHash: hashSnapshotValue(content),
            identity: {
                kind: "git",
                mode: "100644",
                objectId: "a".repeat(40),
                stage: 0,
            },
        })),
        exclusions: [],
        directories: [],
    }),
});

const candidatePath = (instructions: string) => {
    for (const match of instructions.matchAll(
        /"([^"]+)" \(project, lines \d+-\d+\)/gu,
    )) {
        return match[1];
    }
    return undefined;
};

const partitionScore = (body: RequestPayload, id: string) => {
    const question = body.questions[id];
    const path =
        question === undefined
            ? undefined
            : candidatePath(question.instructions);
    if (id.includes(":c")) return path === "src/c.ts" ? 0.95 : 0.1;
    return id === "F01_SHARED_MUTABLE_STATE" &&
        body.state.review_paths.includes("src/c.ts")
        ? 0.95
        : 0.1;
};

const run = async (
    input: ReviewInput,
    respondTo: (body: RequestPayload, index: number) => Response,
    details?: number,
) => {
    const requests: RequestPayload[] = [];
    const retryDelays: number[] = [];
    const published: Array<readonly MeceCertificate[]> = [];
    const recorded = recordReport();
    const fetch: Fetch = async (_url, init) => {
        const body: RequestPayload = JSON.parse(String(init?.body));
        requests.push(body);
        return respondTo(body, requests.length - 1);
    };
    const outcome = await runReviewRequest(
        {
            input,
            apiKey: API_KEY,
            apiUrl: "https://api.typesafe.ai",
            fetch,
            waitForTypeSafeRetry: async (delayMs) => {
                retryDelays.push(delayMs);
            },
            ...(details === undefined ? {} : { details }),
        },
        (bundle) => published.push(bundle),
        undefined,
        recorded.output,
    );
    return {
        outcome,
        requests,
        retryDelays,
        published,
        lines: recorded.report.all,
    };
};

const expectCompletePartitionCoverage = (
    partitionPlan: MeceCertificate["partitionPlans"][number],
    sourceIds: readonly string[],
) => {
    expect(partitionPlan.coverage.map(({ sourceId }) => sourceId)).toEqual([
        ...sourceIds,
    ]);
    for (const source of partitionPlan.coverage) {
        const chunks = partitionPlan.partitions
            .flatMap(({ chunks: partitionChunks }) =>
                partitionChunks.filter(
                    ({ sourceId }) => sourceId === source.sourceId,
                ),
            )
            .toSorted((left, right) => left.startByte - right.startByte);
        let endByte = 0;
        for (const chunk of chunks) {
            expect(chunk.startByte).toBe(endByte);
            endByte = chunk.endByte;
        }
        expect(endByte).toBe(source.byteLength);
    }
};

const expectPartitionedCertificate = (
    certificate: MeceCertificate,
    requestCount: number,
    sourcePaths: readonly string[],
) => {
    expect(certificate.integrity.status).toBe("verified");
    expect(certificate.requests).toHaveLength(requestCount);
    const partitionCount = certificate.partitionPlans.reduce(
        (total, { partitions }) => total + partitions.length,
        0,
    );
    expect(certificate.evaluations).toHaveLength(
        certificate.obligations.length * partitionCount,
    );
    const sourceIds = sourcePaths.map((path) => `file:${path}`);
    for (const partitionPlan of certificate.partitionPlans) {
        expect(partitionPlan).toMatchObject({
            method: "source-unit-packing",
            evaluationScope: "partition-local",
            targetRequestBytes: 24_000,
            admitted: true,
        });
        expectCompletePartitionCoverage(partitionPlan, sourceIds);
    }
    expect(
        certificate.aggregation.results.every(
            ({ partitionCount: resultPartitionCount }) =>
                resultPartitionCount === partitionCount,
        ),
    ).toBe(true);
};

const expectPartitionedDetailCertificates = (
    certificates: readonly MeceCertificate[],
    sourcePaths: readonly string[],
) => {
    expect(certificates.length).toBeGreaterThan(0);
    for (const certificate of certificates) {
        expect(certificate.integrity.status).toBe("verified");
        for (const partitionPlan of certificate.partitionPlans) {
            expect(partitionPlan).toMatchObject({
                method: "source-unit-packing",
                evaluationScope: "partition-local",
                targetRequestBytes: 24_000,
                admitted: true,
            });
            expectCompletePartitionCoverage(partitionPlan, sourcePaths);
        }
    }
};

test("a large default project is partitioned and its whole source coverage is certified", async () => {
    const result = await run(multiFileProject(), (body) =>
        respond(body, (id) =>
            id === "F01_SHARED_MUTABLE_STATE" &&
            body.state.review_paths.includes("src/c.ts")
                ? 0.95
                : 0.1,
        ),
    );

    expect(result.outcome.status).toBe("BLOCK");
    expect(result.requests.length).toBeGreaterThan(1);
    const allPaths = [
        "src/a.ts",
        "src/b.ts",
        "src/c.ts",
        "src/d.ts",
        "src/e.ts",
    ];
    expect(
        result.requests.some(
            ({ state }) => state.review_paths.length < allPaths.length,
        ),
    ).toBe(true);
    expect(result.published).toHaveLength(1);
    const certificate = result.published[0]?.[0];
    if (certificate === undefined) throw new Error("Expected a certificate.");
    expectPartitionedCertificate(certificate, result.requests.length, allPaths);
    expect(
        certificate.aggregation.results.find(
            ({ obligationId }) =>
                obligationId === "project:F01_SHARED_MUTABLE_STATE",
        ),
    ).toMatchObject({ probability: 0.95, status: "BLOCK" });
    expect(certificate.integrity.status).toBe("verified");
    expect(
        result.lines.some((line) =>
            line.startsWith("Audit integrity: verified;"),
        ),
    ).toBe(true);
    expect(result.lines).toContain(
        "Evaluation scope: partition-local. Results aggregate the supplied parts; cross-partition semantic completeness is not proven, including relationships outside the detected module dependencies.",
    );
    expect(
        result.lines.some(
            (line) =>
                line.startsWith("Context partitioning: ") &&
                line.includes("cover all 5 source(s) byte-for-byte"),
        ),
    ).toBe(true);
});

test("an indivisible source above the soft target is sent and certified", async () => {
    const content = "x".repeat(30_000);
    const result = await run(
        projectInput([{ path: "src/giant.ts", content }]),
        (body) => respond(body, () => 0.1),
    );

    expect(result.outcome).toEqual({ status: "PASS", exitCode: 0 });
    expect(result.requests.length).toBeGreaterThan(0);
    expect(
        result.requests.every(
            ({ state }) =>
                state.review_paths.length === 1 &&
                state.review_paths[0] === "src/giant.ts" &&
                state.project_source?.some(
                    ({ path, content: sentContent }) =>
                        path === "src/giant.ts" && sentContent === content,
                ),
        ),
    ).toBe(true);
    expect(result.published).toHaveLength(1);
    const certificate = result.published[0]?.[0];
    if (certificate === undefined) throw new Error("Expected a certificate.");
    expectPartitionedCertificate(certificate, result.requests.length, [
        "src/giant.ts",
    ]);
    expect(certificate.partitionPlans).toHaveLength(1);
    expect(certificate.partitionPlans[0]?.partitions).toHaveLength(1);
    expect(certificate.partitionPlans[0]?.coverage).toContainEqual(
        expect.objectContaining({
            sourceId: "file:src/giant.ts",
            byteLength: 30_000,
        }),
    );
});

test("a large diff-only context remains whole and is sent beyond the soft target", async () => {
    const diff = `diff --git a/src/large.ts b/src/large.ts\n@@ -0,0 +1 @@\n+${"x".repeat(30_000)}\n`;
    const baseInput = projectInput([]);
    const input: ReviewInput = {
        ...baseInput,
        source: "diff",
        labels: { ...baseInput.labels, change: "diff" },
        diff,
    };
    const result = await run(input, (body) => respond(body, () => 0.1));

    expect(result.outcome).toEqual({ status: "PASS", exitCode: 0 });
    expect(result.requests.length).toBeGreaterThan(0);
    expect(
        result.requests.every(
            ({ state }) =>
                state.review_scope === undefined && state.git_diff === diff,
        ),
    ).toBe(true);
    const certificate = result.published[0]?.[0];
    if (certificate === undefined) throw new Error("Expected a certificate.");
    expect(certificate.integrity.status).toBe("verified");
    expect(certificate.evaluations).toHaveLength(20);
    expect(certificate.partitionPlans).toHaveLength(1);
    expect(certificate.partitionPlans[0]).toMatchObject({
        method: "whole-context",
        evaluationScope: "whole-context",
        targetRequestBytes: 24_000,
        admitted: true,
    });
    expect(certificate.partitionPlans[0]?.partitions).toHaveLength(1);
    expect(certificate.partitionPlans[0]?.coverage).toContainEqual(
        expect.objectContaining({
            sourceId: "diff",
            byteLength: Buffer.byteLength(diff, "utf8"),
        }),
    );
});

test("an admitted default project is evaluated and certified with its whole context", async () => {
    const result = await run(smallProject(), (body) =>
        respond(body, (id) =>
            id === "F01_SHARED_MUTABLE_STATE" &&
            body.state.review_paths.includes("src/c.ts")
                ? 0.95
                : 0.1,
        ),
    );

    expect(result.outcome).toEqual({ status: "BLOCK", exitCode: 1 });
    expect(result.requests).toHaveLength(1);
    expect(result.retryDelays).toEqual([]);
    expect(result.requests[0]?.state.review_paths.toSorted()).toEqual(
        ["src/a.ts", "src/b.ts", "src/c.ts", "src/d.ts", "src/e.ts"].toSorted(),
    );
    expect(result.requests[0]?.state.review_scope).not.toBe("partition");
    expect(result.published).toHaveLength(1);
    const certificate = result.published[0]?.[0];
    if (certificate === undefined) throw new Error("Expected a certificate.");
    expect(certificate.requests).toHaveLength(1);
    expect(certificate.evaluations).toHaveLength(20);
    expect(
        certificate.partitionPlans.every(
            ({ method, evaluationScope }) =>
                method === "whole-context" &&
                evaluationScope === "whole-context",
        ),
    ).toBe(true);
    expect(certificate.aggregation.results).toContainEqual(
        expect.objectContaining({
            obligationId: "project:F01_SHARED_MUTABLE_STATE",
            status: "BLOCK",
            probability: 0.95,
        }),
    );
    expect(certificate.usage.summary).toMatchObject({
        totalsByUnit: { tokens: { input: 11, output: 2 } },
    });
    expect(
        result.lines.some((line) =>
            /^Audit integrity: verified; .*; obligations=20; readiness=/.test(
                line,
            ),
        ),
    ).toBe(true);
    expect(result.lines).toContain("BLOCK     F01_SHARED_MUTABLE_STATE: 0.950");
});

for (const failureCase of [
    {
        name: "HTTP 400 max_tokens_exceeded",
        attempts: 4,
        fail: () =>
            Response.json(
                { detail: { error_type: "max_tokens_exceeded" } },
                { status: 400 },
            ),
    },
    {
        name: "exhausted HTTP 500",
        attempts: 4,
        fail: () =>
            Response.json({ detail: "upstream failure" }, { status: 500 }),
    },
    ...["ENOTFOUND", "ENETUNREACH", "ECONNREFUSED"].map((code) => ({
        name: code,
        attempts: 1,
        fail: () => {
            throw Object.assign(new TypeError("connection failed"), { code });
        },
    })),
]) {
    test(`an admitted whole-context request with ${failureCase.name} fails closed`, async () => {
        const result = await run(smallProject(), (_body) => failureCase.fail());

        expect(result.outcome.status).toBe("ERROR");
        expect(result.outcome.exitCode).toBe(2);
        expect(result.requests).toHaveLength(failureCase.attempts);
        expect(result.retryDelays).toEqual(
            failureCase.attempts > 1 ? [100, 200, 400] : [],
        );
        expect(
            new Set(result.requests.map((body) => JSON.stringify(body))).size,
        ).toBe(1);
        expect(result.published).toEqual([]);
        expect(result.lines.join("\n")).not.toContain(
            "Audit integrity: verified",
        );
        expect(result.lines.join("\n")).not.toContain(API_KEY);
        if (result.outcome.status !== "ERROR")
            throw new Error("Expected an incomplete audit.");
        const report = result.outcome.auditFailure;
        if (report === undefined) throw new Error("Expected a failure report.");
        const states = report.lifecycle.map(
            ({ questionState }) => questionState,
        );
        expect(
            states.filter((state) => state === "sent-unanswered"),
        ).toHaveLength(20);
        expect(
            report.errors.filter(({ code }) => code === "request-not-sent"),
        ).toHaveLength(0);
        expect(report.aggregation).toBe("not-issued");
        expect(report.certificate).toBe("not-issued");
        expect(report.failureCount).toBe(20);
        expect(
            report.partitionPlans.every(
                ({ partitionIds }) => partitionIds.length === 1,
            ),
        ).toBe(true);
    });
}

test.each([2, 4])(
    "whole-context recovery on attempt %i publishes one verified certificate",
    async (successAttempt) => {
        const result = await run(smallProject(), (body, index) =>
            index + 1 === successAttempt
                ? respond(body, () => 0.1)
                : Response.json(
                      { detail: "temporarily unavailable" },
                      { status: 503, headers: { "retry-after-ms": "250" } },
                  ),
        );
        expect(result.outcome).toEqual({ status: "PASS", exitCode: 0 });
        expect(result.requests).toHaveLength(successAttempt);
        expect(
            new Set(result.requests.map((body) => JSON.stringify(body))).size,
        ).toBe(1);
        expect(result.retryDelays).toEqual(
            [250, 250, 400].slice(0, successAttempt - 1),
        );
        expect(result.published).toHaveLength(1);
        expect(result.published[0]).toHaveLength(1);
        const certificate = result.published[0]?.[0];
        if (certificate === undefined)
            throw new Error("Expected a certificate.");
        expect(certificate.integrity.status).toBe("verified");
        expect(
            certificate.usage.attempts.map(({ attempt, httpStatus }) => [
                attempt,
                httpStatus,
            ]),
        ).toEqual(
            Array.from({ length: successAttempt }, (_, index) => [
                index + 1,
                index + 1 === successAttempt ? 200 : 503,
            ]),
        );
    },
);

const smallProject = () =>
    projectInput(
        ["src/a.ts", "src/b.ts", "src/c.ts", "src/d.ts", "src/e.ts"].map(
            (path, index) => ({
                path,
                content: sourceText(`value${index}`, 1),
            }),
        ),
    );

test("details preserve candidate locations and certify their partition-local context", async () => {
    const result = await run(
        withSnapshot(multiFileProject()),
        (body) => respond(body, (id) => partitionScore(body, id)),
        1,
    );
    const detailRequests = result.requests.filter((request) =>
        Object.keys(request.questions).some((id) => id.includes(":c")),
    );

    expect(result.outcome).toEqual({ status: "BLOCK", exitCode: 1 });
    expect(detailRequests.length).toBeGreaterThan(0);
    for (const request of detailRequests) {
        const supplied = request.state.review_paths;
        expect(supplied.length).toBeGreaterThan(0);
        expect(supplied.length).toBeLessThan(5);
        for (const question of Object.values(request.questions)) {
            const path = candidatePath(question.instructions);
            expect(path).toBeDefined();
            if (path === undefined)
                throw new Error(
                    "Expected the detail question's candidate path.",
                );
            expect(supplied).toContain(path);
        }
    }
    const certificates = result.published[0] ?? [];
    expect(certificates.length).toBeGreaterThan(1);
    const detailCertificates = certificates.slice(1);
    const sourceIds = [
        "file:src/a.ts",
        "file:src/b.ts",
        "file:src/c.ts",
        "file:src/d.ts",
        "file:src/e.ts",
    ];
    expectPartitionedDetailCertificates(detailCertificates, sourceIds);
    const partitionCounts = detailCertificates.flatMap(({ aggregation }) =>
        aggregation.results.map(({ partitionCount }) => partitionCount),
    );
    expect(partitionCounts.every((count) => count > 0)).toBe(true);
    expect(
        result.lines.some((line) =>
            line.startsWith('Related candidate: "src/c.ts"'),
        ),
    ).toBe(true);
});

// This integration case collects and plans the complete repository under parallel load.
test("noulint's own context is partitioned within the soft target at production scale", () => {
    const input = collectReviewInput(
        resolveGitRoot(join(import.meta.dir, "..")),
        "project",
        { completeContext: true },
    );
    const plan = createMecePlan(input, resolveSystemOneBinding("jev"));
    expect(input.skippedUnsupported).toEqual([]);
    expect(plan.obligations).toHaveLength(20);
    expect(plan.partitionPlans).toHaveLength(1);
    expect(plan.partitionPlans[0]).toMatchObject({
        method: "source-unit-packing",
        evaluationScope: "partition-local",
        contextPolicy: "source-partitions",
        targetRequestBytes: 24_000,
        admitted: true,
    });
    expect(plan.partitionPlans[0]?.coverage.length).toBeGreaterThan(0);
    expect(plan.partitionPlans[0]?.partitions.length).toBeGreaterThan(1);
    expect(plan.requests.length).toBeGreaterThan(0);
    expect(plan.requests.every(({ admitted }) => admitted)).toBe(true);
}, 15_000);
