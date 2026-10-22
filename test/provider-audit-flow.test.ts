import { expect, spyOn, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { collectReviewInput } from "@/src/adapters/source.ts";
import type { MeceCertificate } from "@/src/audit/mece.ts";
import type { ReviewOptions } from "@/src/index.ts";
import { createReviewRequest } from "@/src/review/client.ts";
import { runReviewRequest } from "@/src/review/request.ts";
import { runReview } from "@/src/review/review.ts";
import { runGit, withTemporaryRepository } from "@/test/git-test-helpers.ts";
import type { RecordedRequest } from "@/test/provider-test-helpers.ts";
import {
    ACCOUNT_ID,
    CLOUDFLARE_TOKEN,
    captureHttp,
    captureOutput,
    captureWarnings,
    expectCloudflareRequests,
    prepareReviewSource,
    requestBody,
    runReviewInTemporaryRepository,
    successfulResponse,
} from "@/test/provider-test-helpers.ts";

const cloudflareBodyLimitResponse = () => Response.json({}, { status: 413 });

const missingCloudflareAnswerResponse = (request: RecordedRequest) => {
    const body = requestBody(request);
    const questionIds = Object.keys(body.questions);
    return Response.json({
        success: true,
        errors: [],
        messages: [],
        result: {
            model: body.model,
            answers: Object.fromEntries(
                questionIds
                    .slice(0, -1)
                    .map((id) => [id, { type: "noul", noul: 0.1 }]),
            ),
            usage: { input_tokens: 1, output_tokens: 0 },
        },
    });
};

const expectCertificateRequestHashes = (certificate: MeceCertificate) => {
    for (const request of certificate.requests) {
        expect(request.requestHash).toMatch(/^[a-f0-9]{64}$/u);
        expect(request.plannedRequestHash).toMatch(/^[a-f0-9]{64}$/u);
        expect(request.stateHash).toMatch(/^[a-f0-9]{64}$/u);
        expect(request.questionSetHash).toMatch(/^[a-f0-9]{64}$/u);
        const evaluations = certificate.evaluations.filter(
            ({ requestId }) => requestId === request.id,
        );
        expect(evaluations).toHaveLength(request.obligationIds.length);
        expect(
            evaluations.every(
                ({ questionState, evidence }) =>
                    questionState === "answered" &&
                    evidence.hashes.request === request.requestHash,
            ),
        ).toBe(true);
    }
};

const expectCanonicalRequestContext = (context: {
    input: ReturnType<typeof collectTemporaryReviewInput>;
    question: { type: "noul"; instructions: string };
    recordedRequest: RecordedRequest;
}) => {
    const { input, question, recordedRequest } = context;
    expect(requestBody(recordedRequest).state).toMatchObject({
        review_source: "project",
        review_paths: [...PROJECT_FIXTURE_PATHS],
        project_source: input.sourceContext.map(
            ({ path, content, truncated }) => ({
                path,
                content,
                truncated,
            }),
        ),
    });
    expect(requestBody(recordedRequest).questions).toEqual({ q0: question });
};

const expectCanonicalCertificateEvidence = (certificate: MeceCertificate) => {
    expect(certificate.integrity.status).toBe("verified");
    expect(certificate.conformance).toEqual({
        provider: { mode: "diagnostic-only", inputCoverage: "not-proven" },
        localSourceByteCoverage: "complete",
        localPartitionCoverage: "verified",
        localRequestHashBinding: "verified",
    });
    expect(certificate.readiness).toMatchObject({
        eligibility: "experimental-opt-in",
        validation: "pending-evidence",
        status: "experimental-opt-in",
    });
    expect(certificate.usage.attempts).toEqual([
        {
            phase: "evaluation",
            attempt: 1,
            retry: false,
            outcome: "succeeded",
            httpStatus: 200,
            usage: { unit: "tokens", input: 7, output: 3 },
        },
    ]);
    expect(certificate.usage.summary).toMatchObject({
        evaluationAttempts: 1,
        conformanceAttempts: 0,
        retryAttempts: 0,
        failedAttempts: 0,
        totalsByUnit: { tokens: { input: 7, output: 3 } },
        totalsByPhase: {
            evaluation: { tokens: { input: 7, output: 3 } },
            conformance: {},
        },
        retryUsageByUnit: {},
        failedUsageByUnit: {},
    });
    expectCertificateRequestHashes(certificate);
};

const expect65QuestionAuditEvidence = (evidence: {
    result: Awaited<ReturnType<ReturnType<typeof createReviewRequest>>>;
    certificate: MeceCertificate;
    requests: readonly RecordedRequest[];
    model: "clef" | "clef-flash";
    questionIds: readonly string[];
}) => {
    const { result, certificate, requests, model, questionIds } = evidence;
    expect(result.answers).toEqual(
        Object.fromEntries(questionIds.map((id) => [id, { noul: 0.1 }])),
    );
    expect(certificate.planned).toHaveLength(65);
    expect(certificate.evaluated).toEqual([...certificate.planned]);
    expect(certificate.aggregated).toEqual([...certificate.planned]);
    expect(
        certificate.requests
            .map(({ obligationIds }) => obligationIds.length)
            .toSorted((left, right) => left - right),
    ).toEqual([1, 64]);
    expect(
        certificate.requests
            .flatMap(({ obligationIds }) => obligationIds)
            .toSorted(),
    ).toEqual([...certificate.planned]);
    expect(certificate.usage.summary).toMatchObject({
        evaluationAttempts: 2,
        conformanceAttempts: 0,
        totalsByUnit: { tokens: { input: 14, output: 6 } },
    });
    expectCloudflareRequests(requests, model, 2);
    expect(
        requests
            .map(
                (request) => Object.keys(requestBody(request).questions).length,
            )
            .toSorted((left, right) => left - right),
    ).toEqual([1, 64]);
    expectCertificateRequestHashes(certificate);
};

const cloudflareProviderFor = (model: "clef" | "clef-flash") =>
    ({
        name: "cloudflare",
        accountId: ACCOUNT_ID,
        apiToken: CLOUDFLARE_TOKEN,
        model,
    }) satisfies NonNullable<ReviewOptions["provider"]>;
const cloudflareProvider = cloudflareProviderFor("clef-flash");
const PROJECT_FIXTURE_PATHS = [
    "src/app/page.ts",
    "src/server/index.ts",
    "tools/check.ts",
    "tracked.ts",
] as const;

const collectTemporaryReviewInput = (source: ReviewOptions["source"]) =>
    withTemporaryRepository((cwd) => {
        prepareReviewSource(cwd, source);
        return collectReviewInput(cwd, source);
    });

const runWithCapturedCertificates = async (
    input: ReturnType<typeof collectTemporaryReviewInput>,
    responseFor: (index: number, request: RecordedRequest) => Response = (
        _index,
        request,
    ) => successfulResponse(request),
) => {
    const certificates: Array<readonly MeceCertificate[]> = [];
    const http = captureHttp(responseFor);
    const outcome = await runReviewRequest(
        {
            input,
            provider: cloudflareProvider,
            experimentalOptIn: true,
            fetch: http.fetch,
        },
        (bundle) => certificates.push(bundle),
        undefined,
        captureOutput().output,
    );
    return { outcome, certificates, requests: http.requests };
};

for (const optedIn of [false, true]) {
    test(`review request captures its experimental opt-in at construction (${optedIn})`, async () => {
        const input = collectTemporaryReviewInput("project");
        const http = captureHttp();
        const options = {
            provider: cloudflareProvider,
            experimentalOptIn: optedIn,
            fetch: http.fetch,
        };
        const request = createReviewRequest(options);
        options.experimentalOptIn = !optedIn;

        const result = request(input, { partitioned: false });
        if (optedIn) {
            await expect(result).resolves.toHaveProperty("certificate");
            expectCloudflareRequests(http.requests, "clef-flash", 1);
        } else {
            await expect(result).rejects.toThrow(
                "experimental-provider-requires-opt-in",
            );
            expect(http.requests).toHaveLength(0);
        }
        expect(Object.isFrozen(options)).toBe(false);
    });
}

test("an empty diff succeeds with Cloudflare selected and no credentials, warning, or HTTP", async () => {
    const http = captureHttp();
    const warnings = captureWarnings();

    const outcome = await withTemporaryRepository((cwd) =>
        runReview({
            cwd,
            source: "diff",
            provider: { name: "cloudflare" },
            fetch: http.fetch,
            output: warnings.output,
        }),
    );

    expect(outcome).toEqual({ status: "PASS", exitCode: 0 });
    expect(http.requests).toHaveLength(0);
    expect(warnings.messages).toEqual([]);
});

test("Cloudflare no-reviewable projects and ignored-only diffs pass without credentials, warnings, or HTTP", async () => {
    const http = captureHttp();
    const warnings = captureWarnings();

    const project = await withTemporaryRepository(async (cwd) => {
        runGit(cwd, ["rm", "tracked.ts"]);
        writeFileSync(join(cwd, "credentials.json"), '{"fixture":true}\n');
        const input = collectReviewInput(cwd, "project");
        return {
            changedPaths: input.changedPaths,
            reviewablePaths: input.reviewablePaths,
            outcome: await runReview({
                cwd,
                source: "project",
                provider: { name: "cloudflare" },
                fetch: http.fetch,
                output: warnings.output,
            }),
        };
    });
    const ignoredDiff = await withTemporaryRepository(async (cwd) => {
        writeFileSync(join(cwd, ".gitignore"), "tracked.ts\n");
        prepareReviewSource(cwd, "diff");
        const input = collectReviewInput(cwd, "diff");
        return {
            changedPaths: input.changedPaths,
            outcome: await runReview({
                cwd,
                source: "diff",
                provider: { name: "cloudflare" },
                fetch: http.fetch,
                output: warnings.output,
            }),
        };
    });

    expect(project.changedPaths).toEqual(["credentials.json"]);
    expect(project.reviewablePaths).toEqual([]);
    expect(await project.outcome).toEqual({ status: "PASS", exitCode: 0 });
    expect(ignoredDiff.changedPaths).toEqual([]);
    expect(await ignoredDiff.outcome).toEqual({
        status: "PASS",
        exitCode: 0,
    });
    expect(http.requests).toHaveLength(0);
    expect(warnings.messages).toEqual([
        "SKIP source context for sensitive path: credentials.json",
    ]);
});

test("runReview opts into Cloudflare explicitly and makes one canonical request", async () => {
    const events: string[] = [];
    const warnings = captureWarnings(events);
    const http = captureHttp(
        (_index, request) => successfulResponse(request),
        () => events.push("http"),
    );

    const outcome = await runReviewInTemporaryRepository("diff", {
        provider: cloudflareProviderFor("clef"),
        experimentalOptIn: true,
        fetch: http.fetch,
        output: warnings.output,
    });

    expect(outcome).toEqual({ status: "PASS", exitCode: 0 });
    expect(warnings.messages).toEqual([]);
    expect(events).toEqual(["http"]);
    expectCloudflareRequests(http.requests, "clef", 1);
});

for (const model of ["clef", "clef-flash"] as const) {
    test(`${model} fails closed on a partial Cloudflare answer set`, async () => {
        const http = captureHttp((_index, request) =>
            missingCloudflareAnswerResponse(request),
        );
        const warnings = captureWarnings();

        const outcome = await runReviewInTemporaryRepository("diff", {
            provider: cloudflareProviderFor(model),
            experimentalOptIn: true,
            fetch: http.fetch,
            output: warnings.output,
        });

        expect(outcome.status).toBe("ERROR");
        expect(outcome.exitCode).toBe(2);
        expect(JSON.stringify(outcome)).not.toContain(CLOUDFLARE_TOKEN);
        expectCloudflareRequests(http.requests, model, 4);
        expect(warnings.messages).toEqual([]);
    }, 15_000);
}

test("canonical Cloudflare certificate binds full context, hashes, usage, and readiness", async () => {
    const input = collectTemporaryReviewInput("project");
    const questionId = "F01_SHARED_MUTABLE_STATE:src/app/page.ts#L1";
    const question = {
        type: "noul",
        instructions: "Evaluate only the named detail candidate.",
    } as const;
    const http = captureHttp();
    const request = createReviewRequest({
        fetch: http.fetch,
        provider: cloudflareProvider,
        experimentalOptIn: true,
    });

    const result = await request(
        input,
        { partitioned: false },
        {
            questionOverride: { [questionId]: question },
            detailFocusPolicy: "Evaluate only the named detail candidate.",
        },
    );
    const certificate = result.certificate;
    const recordedRequest = http.requests[0];
    if (certificate === undefined || recordedRequest === undefined) {
        throw new Error("Expected a completed request and MECE certificate.");
    }

    expect(result.model).toBe("clef-flash");
    expect(result).not.toHaveProperty("requestEvidence");
    expectCloudflareRequests(http.requests, "clef-flash", 1);
    expectCanonicalRequestContext({
        input,
        question,
        recordedRequest,
    });
    expect(
        certificate.evaluations.map(
            ({ questionId: evaluatedId }) => evaluatedId,
        ),
    ).toEqual([questionId]);
    expect(certificate.requests).toHaveLength(1);
    expectCanonicalCertificateEvidence(certificate);

    await expect(request(input, { partitioned: true })).rejects.toThrow(
        "Audit scope cannot be narrowed by implicit project partitioning.",
    );
    expect(http.requests).toHaveLength(1);
});

test("nonempty Cloudflare sources use one canonical request with and without details", async () => {
    const http = captureHttp();
    const warnings = captureWarnings();

    for (const source of [
        "diff",
        "project",
        "staged",
        "working-tree",
    ] as const) {
        for (const details of [undefined, "all"] as const) {
            const outcome = await runReviewInTemporaryRepository(
                source,
                {
                    provider: cloudflareProvider,
                    experimentalOptIn: true,
                    fetch: http.fetch,
                    output: warnings.output,
                },
                details,
            );

            expect(outcome).toEqual({ status: "PASS", exitCode: 0 });
        }
    }

    expectCloudflareRequests(http.requests, "clef-flash", 8);
    expect(warnings.messages).toEqual([]);
}, 15_000);

test("Cloudflare fails closed without explicit experimental opt-in and sends no request", async () => {
    const http = captureHttp();

    const outcome = await runReviewInTemporaryRepository("diff", {
        provider: cloudflareProvider,
        fetch: http.fetch,
        output: captureOutput().output,
    });

    if (outcome.status !== "ERROR")
        throw new Error("Expected Cloudflare opt-in to be required.");
    expect(outcome.exitCode).toBe(2);
    expect(outcome.message).toContain("Audit incomplete");
    expect(http.requests).toHaveLength(0);
});

for (const model of ["clef", "clef-flash"] as const) {
    test(`${model} fails closed on HTTP 413 without partitioning the whole project`, async () => {
        const input = collectTemporaryReviewInput("project");
        const http = captureHttp(() => cloudflareBodyLimitResponse());
        const request = createReviewRequest({
            fetch: http.fetch,
            provider: cloudflareProviderFor(model),
            experimentalOptIn: true,
        });

        await expect(request(input, { partitioned: false })).rejects.toThrow(
            "Audit incomplete",
        );
        expectCloudflareRequests(http.requests, model, 4);
        const recordedRequest = http.requests[0];
        if (recordedRequest === undefined)
            throw new Error("Expected the initial project request.");
        expect(requestBody(recordedRequest).state).toMatchObject({
            review_source: "project",
            review_paths: [...PROJECT_FIXTURE_PATHS],
            project_source: input.sourceContext.map(
                ({ path, content, truncated }) => ({
                    path,
                    content,
                    truncated,
                }),
            ),
        });
    });
}

test("65 question obligations are completely covered by the canonical 64-question batches", async () => {
    const input = collectTemporaryReviewInput("project");
    const questionIds = Array.from(
        { length: 65 },
        (_, index) => `detail-question-${index}`,
    );
    const questionOverride = Object.fromEntries(
        questionIds.map((id, index) => [
            id,
            {
                type: "noul" as const,
                instructions: `Evaluate detail candidate ${index}.`,
            },
        ]),
    );

    for (const model of ["clef", "clef-flash"] as const) {
        const http = captureHttp();
        const request = createReviewRequest({
            fetch: http.fetch,
            provider: cloudflareProviderFor(model),
            experimentalOptIn: true,
        });

        const result = await request(
            input,
            { partitioned: false },
            {
                questionOverride,
                detailFocusPolicy:
                    "Evaluate only each selected detail candidate.",
            },
        );
        const certificate = result.certificate;
        if (certificate === undefined)
            throw new Error("Expected the completed MECE certificate.");

        expect65QuestionAuditEvidence({
            result,
            certificate,
            requests: http.requests,
            model,
            questionIds,
        });
    }
});

test("runReviewRequest calls the certificate callback once with an array on success", async () => {
    const input = collectTemporaryReviewInput("diff");
    const { outcome, certificates, requests } =
        await runWithCapturedCertificates(input);

    expect(outcome).toEqual({ status: "PASS", exitCode: 0 });
    expect(certificates).toHaveLength(1);
    const bundle = certificates[0];
    if (bundle === undefined)
        throw new Error("Expected the published certificate array.");
    expect(bundle).toHaveLength(1);
    const certificate = bundle[0];
    if (certificate === undefined)
        throw new Error("Expected one certificate in the callback array.");
    expect(certificate.integrity.status).toBe("verified");
    expectCertificateRequestHashes(certificate);
    expectCloudflareRequests(requests, "clef-flash", 1);
});

test("runReviewRequest does not call the certificate callback after evaluation failure", async () => {
    const input = collectTemporaryReviewInput("diff");
    const { outcome, certificates, requests } =
        await runWithCapturedCertificates(input, (_index, request) =>
            missingCloudflareAnswerResponse(request),
        );

    expect(outcome.status).toBe("ERROR");
    expect(outcome.exitCode).toBe(2);
    expect(certificates).toEqual([]);
    expectCloudflareRequests(requests, "clef-flash", 4);
});

test("Cloudflare detail request preserves its canonical question ID and full object context", async () => {
    const input = collectTemporaryReviewInput("project");
    const questionId = "F01_SHARED_MUTABLE_STATE:src/app/page.ts#L1";
    const question = {
        type: "noul",
        instructions: "Evaluate only the named detail candidate.",
    } as const;
    const http = captureHttp();
    const request = createReviewRequest({
        fetch: http.fetch,
        provider: cloudflareProvider,
        experimentalOptIn: true,
    });

    const result = await request(
        input,
        { partitioned: false },
        {
            questionOverride: { [questionId]: question },
            detailFocusPolicy: "Evaluate only the named detail candidate.",
        },
    );
    const certificate = result.certificate;
    const recordedRequest = http.requests[0];
    if (certificate === undefined || recordedRequest === undefined) {
        throw new Error("Expected a completed detail request and certificate.");
    }

    expect(result.answers).toEqual({ [questionId]: { noul: 0.1 } });
    expect(
        certificate.evaluations.map(
            ({ questionId: evaluatedId }) => evaluatedId,
        ),
    ).toEqual([questionId]);
    expect(requestBody(recordedRequest).questions).toEqual({
        q0: question,
    });
    expect(requestBody(recordedRequest).state).toMatchObject({
        review_source: "project",
        review_paths: [...PROJECT_FIXTURE_PATHS],
        project_source: input.sourceContext.map(
            ({ path, content, truncated }) => ({
                path,
                content,
                truncated,
            }),
        ),
    });
    expectCloudflareRequests(http.requests, "clef-flash", 1);
    expectCertificateRequestHashes(certificate);

    await expect(request(input, { partitioned: true })).rejects.toThrow(
        "Audit scope cannot be narrowed by implicit project partitioning.",
    );
    expect(http.requests).toHaveLength(1);
});

test("TypeSafe input-limit failures do not publish a partial audit or partition the project", async () => {
    const http = captureHttp(() =>
        Response.json(
            { detail: { error_type: "max_tokens_exceeded" } },
            { status: 400 },
        ),
    );
    const warnings = captureWarnings();

    const outcome = await runReviewInTemporaryRepository("project", {
        provider: {
            name: "typesafe",
            apiKey: "partition-typesafe-fixture-key",
        },
        fetch: http.fetch,
        output: warnings.output,
    });

    if (outcome.status !== "ERROR")
        throw new Error("Expected input-limit failure to be fail-closed.");
    expect(outcome.exitCode).toBe(2);
    expect(outcome.message).toContain("Audit incomplete");
    expect(http.requests).toHaveLength(4);
    const request = http.requests[0];
    if (request === undefined)
        throw new Error("Expected the whole-project TypeSafe request.");
    expect(request.url).toBe("https://api.typesafe.ai/v1/systemone");
    expect(requestBody(request).model).toBe("jev-latest");
    expect(requestBody(request).state.review_paths).toEqual([
        ...PROJECT_FIXTURE_PATHS,
    ]);
    expect(warnings.messages).toEqual([]);
});

test("a review with an injected transport never uses the ambient fetch", async () => {
    const http = captureHttp();
    const ambient = spyOn(globalThis, "fetch").mockImplementation(
        Object.assign(
            async () => {
                throw new Error("The ambient transport must not be used.");
            },
            { preconnect: globalThis.fetch.preconnect },
        ),
    );
    try {
        const outcome = await runReviewInTemporaryRepository(
            "project",
            {
                provider: cloudflareProvider,
                experimentalOptIn: true,
                fetch: http.fetch,
                output: captureOutput().output,
            },
            "all",
        );

        expect(outcome).toEqual({ status: "PASS", exitCode: 0 });
        expect(http.requests.length).toBeGreaterThan(0);
        expect(ambient).not.toHaveBeenCalled();
    } finally {
        ambient.mockRestore();
    }
});
