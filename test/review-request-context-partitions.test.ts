import { expect, test } from "bun:test";
import { join } from "node:path";
import type { Fetch } from "@/src/adapters/providers/options.ts";
import { collectReviewInput, resolveGitRoot } from "@/src/adapters/source.ts";
import type { ReviewInput } from "@/src/audit/input.ts";
import { createMecePlan, type MeceCertificate } from "@/src/audit/mece.ts";
import { verifyPartitionCoverage } from "@/src/audit/partition.ts";
import {
    createReviewSourceSnapshot,
    hashSnapshotValue,
} from "@/src/audit/snapshot.ts";
import { runReviewRequest } from "@/src/review/request.ts";
import { binding } from "@/test/mece-test-helpers.ts";
import { multiFileProject } from "@/test/partition-test-helpers.ts";
import { recordReport } from "@/test/review-test-helpers.ts";

type RequestPayload = {
    model: string;
    state: {
        review_scope?: string;
        review_paths: string[];
        project_source?: { path: string }[];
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
            ...(details === undefined ? {} : { details }),
        },
        (bundle) => published.push(bundle),
        undefined,
        recorded.output,
    );
    return { outcome, requests, published, lines: recorded.report.all };
};

test("an oversized project is evaluated partition by partition and certified once", async () => {
    const result = await run(multiFileProject(), (body) =>
        respond(body, (id) =>
            id === "F01_SHARED_MUTABLE_STATE" &&
            body.state.review_paths.includes("src/c.ts")
                ? 0.95
                : 0.1,
        ),
    );

    expectPartitionedProjectRequests(result);
    expectPartitionedCertificate(result);
});

const expectPartitionedProjectRequests = (
    result: Awaited<ReturnType<typeof run>>,
) => {
    expect(result.outcome).toEqual({ status: "BLOCK", exitCode: 1 });
    expect(result.requests).toHaveLength(3);
    expect(
        result.requests
            .map(({ state }) => state.review_paths)
            .toSorted((left, right) =>
                left.join("\0").localeCompare(right.join("\0")),
            ),
    ).toEqual([
        ["src/a.ts", "src/b.ts"],
        ["src/c.ts", "src/d.ts"],
        ["src/e.ts"],
    ]);
    expect(
        result.requests.every(
            ({ state, questions }) =>
                state.review_scope === "partition" &&
                Object.keys(questions).length === 20,
        ),
    ).toBe(true);
};

const expectPartitionedCertificate = (
    result: Awaited<ReturnType<typeof run>>,
) => {
    expect(result.published).toHaveLength(1);
    const certificate = result.published[0]?.[0];
    if (certificate === undefined) throw new Error("Expected a certificate.");
    expect(certificate.requests).toHaveLength(3);
    expect(certificate.evaluations).toHaveLength(60);
    const blocked = certificate.aggregation.results.find(
        ({ obligationId }) =>
            obligationId === "project:F01_SHARED_MUTABLE_STATE",
    );
    const decisive = certificate.partitionPlans[0]?.partitions.find(
        ({ id }) => id === blocked?.decisivePartitionIds[0],
    );
    expect(blocked).toMatchObject({ status: "BLOCK", probability: 0.95 });
    expect(decisive?.chunks.map(({ path }) => path)).toEqual([
        "src/c.ts",
        "src/d.ts",
    ]);
    expect(
        result.lines.some((line) =>
            /^Audit integrity: verified; .*; obligations=20; partitions=3; requests=3; readiness=/.test(
                line,
            ),
        ),
    ).toBe(true);
    expect(
        result.lines.some((line) =>
            line.startsWith("Context partitioning: 3 partition(s)"),
        ),
    ).toBe(true);
    expect(result.lines).toContain("BLOCK     F01_SHARED_MUTABLE_STATE: 0.950");
};

for (const failureCase of [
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
    test(
        `a partition request with ${failureCase.name} fails closed and stops later partitions`,
        async () => {
            const result = await run(multiFileProject(), (body, index) =>
                index >= 1 ? failureCase.fail() : respond(body, () => 0.1),
            );

            expect(result.outcome.status).toBe("ERROR");
            expect(result.outcome.exitCode).toBe(2);
            expect(result.requests).toHaveLength(failureCase.attempts + 1);
            expect(
                new Set(
                    result.requests
                        .slice(1)
                        .map((body) => JSON.stringify(body)),
                ).size,
            ).toBe(1);
            expect(result.published).toEqual([]);
            expect(result.lines.join("\n")).not.toContain(
                "Audit integrity: verified",
            );
            expect(result.lines.join("\n")).not.toContain(API_KEY);
            if (result.outcome.status !== "ERROR")
                throw new Error("Expected an incomplete audit.");
            const report = result.outcome.auditFailure;
            if (report === undefined)
                throw new Error("Expected a failure report.");
            const states = report.lifecycle.map(
                ({ questionState }) => questionState,
            );
            expect(states.filter((state) => state === "answered")).toHaveLength(
                20,
            );
            expect(
                states.filter((state) => state === "sent-unanswered"),
            ).toHaveLength(20);
            expect(
                states.filter((state) => state === "generated-not-sent"),
            ).toHaveLength(20);
            expect(
                report.errors.filter(({ code }) => code === "request-not-sent"),
            ).toHaveLength(20);
            expect(report.aggregation).toBe("not-issued");
            expect(report.certificate).toBe("not-issued");
            expect(report.failureCount).toBe(20);
            expect(report.partitionPlans[0]?.partitionIds).toHaveLength(3);
            // Real retry backoff needs headroom when the full suite runs concurrently.
        },
        failureCase.attempts > 1 ? 15_000 : 5_000,
    );
}

test("details on a partitioned project evaluate each candidate in a partition holding it", async () => {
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
        expect(request.state.review_scope).toBe("partition");
        const supplied = (request.state.project_source ?? []).map(
            ({ path }) => path,
        );
        for (const question of Object.values(request.questions)) {
            const path = candidatePath(question.instructions);
            expect(path === undefined ? false : supplied.includes(path)).toBe(
                true,
            );
        }
    }
    const certificates = result.published[0] ?? [];
    expect(certificates.length).toBeGreaterThan(1);
    const detailCertificates = certificates.slice(1);
    expect(
        detailCertificates.every((certificate) =>
            certificate.partitionPlans.every(
                ({ method, assignments }) =>
                    method === "source-unit-packing" && assignments.length > 0,
            ),
        ),
    ).toBe(true);
    const partitionCounts = detailCertificates.flatMap(({ aggregation }) =>
        aggregation.results.map(({ partitionCount }) => partitionCount),
    );
    expect(partitionCounts.every((count) => count >= 1 && count < 3)).toBe(
        true,
    );
    expect(
        result.lines.some((line) =>
            line.startsWith('Related candidate: "src/c.ts"'),
        ),
    ).toBe(true);
});

// This integration case collects and validates the complete repository under parallel load.
test("noulint's own project plans complete, admitted partitions at production scale", () => {
    const input = collectReviewInput(
        resolveGitRoot(join(import.meta.dir, "..")),
        "project",
        { completeContext: true },
    );
    const plan = createMecePlan(input, binding);
    const partitionPlans = plan.partitionPlans.filter(
        ({ method }) => method === "source-unit-packing",
    );

    expect(input.skippedUnsupported).toEqual([]);
    expect(plan.obligations).toHaveLength(20);
    expect(
        plan.contextPlans.every(({ capability }) => !capability.admitted),
    ).toBe(true);
    expect(partitionPlans).toHaveLength(1);
    expect(plan.requests.length).toBeGreaterThan(1);
    expect(plan.requests.every(({ admitted }) => admitted)).toBe(true);
    for (const partitionPlan of partitionPlans) {
        const coverage = verifyPartitionCoverage(
            plan.sourceManifest.actualSources.map(
                ({ id, byteLength, contentHash }) => ({
                    id,
                    byteLength,
                    contentHash,
                    mode: "partitioned" as const,
                }),
            ),
            partitionPlan.partitions.map(({ chunks }) => chunks),
        );
        expect(coverage).toHaveLength(plan.sourceManifest.actualSources.length);
        expect(partitionPlan.obligationIds).toHaveLength(20);
    }
}, 15_000);
