import { expect, test } from "bun:test";
import { join } from "node:path";
import type { Fetch } from "@/src/adapters/providers/options.ts";
import { collectReviewInput, resolveGitRoot } from "@/src/adapters/source.ts";
import type { ReviewInput } from "@/src/audit/input.ts";
import { createMecePlan, type MeceCertificate } from "@/src/audit/mece.ts";
import {
    createReviewSourceSnapshot,
    hashSnapshotValue,
} from "@/src/audit/snapshot.ts";
import { runReviewRequest } from "@/src/review/request.ts";
import { binding } from "@/test/mece-test-helpers.ts";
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

test("an oversized default project fails closed before provider evaluation", async () => {
    const result = await run(multiFileProject(), (body) =>
        respond(body, (id) =>
            id === "F01_SHARED_MUTABLE_STATE" &&
            body.state.review_paths.includes("src/c.ts")
                ? 0.95
                : 0.1,
        ),
    );

    expect(result.outcome.status).toBe("ERROR");
    expect(result.outcome.exitCode).toBe(2);
    expect(result.requests).toEqual([]);
    expect(result.published).toEqual([]);
    expect(result.lines.join("\n")).not.toContain("Audit integrity: verified");
    if (result.outcome.status !== "ERROR")
        throw new Error("Expected an incomplete oversized audit.");
    const report = result.outcome.auditFailure;
    if (report === undefined) throw new Error("Expected a failure report.");
    expect(report.lifecycle).toHaveLength(20);
    expect(
        report.lifecycle.every(
            ({ questionState }) => questionState === "generated-not-sent",
        ),
    ).toBe(true);
    expect(report.errors.map(({ code }) => code)).toEqual(
        Array(20).fill("request-not-admitted"),
    );
    expect(report.aggregation).toBe("not-issued");
    expect(report.certificate).toBe("not-issued");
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
        `an admitted whole-context request with ${failureCase.name} fails closed`,
        async () => {
            const result = await run(smallProject(), (_body) =>
                failureCase.fail(),
            );

            expect(result.outcome.status).toBe("ERROR");
            expect(result.outcome.exitCode).toBe(2);
            expect(result.requests).toHaveLength(failureCase.attempts);
            expect(
                new Set(result.requests.map((body) => JSON.stringify(body)))
                    .size,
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
            // Real retry backoff needs headroom when the full suite runs concurrently.
        },
        failureCase.attempts > 1 ? 15_000 : 5_000,
    );
}

const smallProject = () =>
    projectInput(
        ["src/a.ts", "src/b.ts", "src/c.ts", "src/d.ts", "src/e.ts"].map(
            (path, index) => ({
                path,
                content: sourceText(`value${index}`, 1),
            }),
        ),
    );

test("details preserve candidate locations and reuse the complete parent context", async () => {
    const result = await run(
        withSnapshot(smallProject()),
        (body) => respond(body, (id) => partitionScore(body, id)),
        1,
    );
    const detailRequests = result.requests.filter((request) =>
        Object.keys(request.questions).some((id) => id.includes(":c")),
    );

    expect(result.outcome).toEqual({ status: "BLOCK", exitCode: 1 });
    expect(detailRequests.length).toBeGreaterThan(0);
    for (const request of detailRequests) {
        const supplied = (request.state.project_source ?? []).map(
            ({ path }) => path,
        );
        expect(supplied.toSorted()).toEqual(
            [
                "src/a.ts",
                "src/b.ts",
                "src/c.ts",
                "src/d.ts",
                "src/e.ts",
            ].toSorted(),
        );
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
    expect(
        detailCertificates.every((certificate) =>
            certificate.partitionPlans.every(
                ({ method }) => method === "whole-context",
            ),
        ),
    ).toBe(true);
    const partitionCounts = detailCertificates.flatMap(({ aggregation }) =>
        aggregation.results.map(({ partitionCount }) => partitionCount),
    );
    expect(partitionCounts.every((count) => count === 1)).toBe(true);
    expect(
        result.lines.some((line) =>
            line.startsWith('Related candidate: "src/c.ts"'),
        ),
    ).toBe(true);
});

// This integration case collects and validates the complete repository under parallel load.
test("noulint's own oversized default context is rejected at production scale", () => {
    const input = collectReviewInput(
        resolveGitRoot(join(import.meta.dir, "..")),
        "project",
        { completeContext: true },
    );
    const plan = createMecePlan(input, binding);
    expect(input.skippedUnsupported).toEqual([]);
    expect(plan.obligations).toHaveLength(20);
    expect(
        plan.partitionPlans.every(({ method }) => method === "whole-context"),
    ).toBe(true);
    expect(plan.requests.length).toBeGreaterThan(0);
    expect(plan.requests.every(({ admitted }) => !admitted)).toBe(true);
}, 15_000);
