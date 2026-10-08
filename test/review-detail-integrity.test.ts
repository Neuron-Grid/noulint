import { expect, test } from "bun:test";
import { createReviewRequest } from "@/src/review/client.ts";
import { evaluateReviewDetails, selectDetailTargets } from "@/src/review/details.ts";
import type { createAuditCertificate } from "@/src/review/audit.ts";
import type { Fetch } from "@/src/type/review/request.ts";
import type { ReviewDetailScope } from "@/src/type/review/details.ts";
import type { ReviewInput, ReviewFileContext } from "@/src/type/review/source.ts";
import type { ReviewResult } from "@/src/type/review/result.ts";
import { createClefTestTransport } from "./clef-test-helpers.ts";

type Certificate = ReturnType<typeof createAuditCertificate>;
type ResultMutation = (result: ReviewResult) => ReviewResult;

const createProjectInput = (
    fileCount = 1,
    truncated = false,
    pathPrefix = "file",
): ReviewInput => {
    const sourceContext: ReviewFileContext[] = Array.from(
        { length: fileCount },
        (_, index) => {
            const path = `src/${pathPrefix}-${String(index + 1).padStart(2, "0")}.ts`;
            return {
                path,
                content: `export const value${index + 1} = ${index + 1};\n`,
                truncated,
            };
        },
    );
    const paths = sourceContext.map(({ path }) => path);

    return {
        source: "project",
        labels: {
            change: "project source",
            noChanges: "No files.",
            noReviewableChanges: "No source.",
            noDiff: "No diff.",
        },
        changedPaths: paths,
        reviewablePaths: paths,
        diff: "",
        sourceContext,
        skippedSensitive: [],
        skippedGenerated: [],
        skippedUnsupported: [],
    };
};

const createScope = (
    input: ReviewInput,
    index = 1,
    answers: ReviewResult["answers"] = {
        F01_SHARED_MUTABLE_STATE: { noul: 0.95 },
    },
): ReviewDetailScope => ({
    index,
    input,
    result: {
        answers,
        model: "original-review-model",
        usage: { input_tokens: 3, output_tokens: 2 },
    },
    partitioned: false,
});

const createClefRequest = (fetch: Fetch) =>
    createReviewRequest({
        provider: {
            name: "cloudflare",
            accountId: "0123456789abcdef0123456789abcdef",
            apiToken: "test-only-token",
            model: "clef",
        },
        fetch,
    });

const createRequestWithResult = (mutate: ResultMutation) => {
    const transport = createClefTestTransport();
    const delegate = createClefRequest(transport.fetch);
    const request: ReturnType<typeof createReviewRequest> = async (
        input,
        scope,
        modifiers,
    ) => mutate(await delegate(input, scope, modifiers));
    return request;
};

const highProbabilityAnswers = Object.fromEntries(
    Array.from({ length: 16 }, (_, index) => [`q${index}`, 0.95]),
);

const invalidResultCases: Array<{
    name: string;
    mutate: ResultMutation;
}> = [
    {
        name: "missing evidence",
        mutate: ({ answers, model, usage }) => ({ answers, model, usage }),
    },
    {
        name: "missing answers",
        mutate: (result) => ({ ...result, answers: {} }),
    },
    {
        name: "unknown answers",
        mutate: (result) => ({
            ...result,
            answers: {
                ...result.answers,
                UNKNOWN_DETAIL_QUESTION: { noul: 0.95 },
            },
        }),
    },
    {
        name: "unknown question IDs",
        mutate: (result) => {
            const evidence = result.requestEvidence;
            const first = evidence?.[0];
            if (!evidence || !first) {
                throw new Error("Expected verified CLEF request evidence.");
            }
            return {
                ...result,
                requestEvidence: [
                    { ...first, questionIds: ["UNKNOWN_DETAIL_QUESTION"] },
                    ...evidence.slice(1),
                ],
            };
        },
    },
    {
        name: "duplicate question IDs",
        mutate: (result) => {
            const evidence = result.requestEvidence;
            const first = evidence?.[0];
            const questionId = first?.questionIds[0];
            if (!evidence || !first || !questionId) {
                throw new Error("Expected verified CLEF question evidence.");
            }
            return {
                ...result,
                requestEvidence: [
                    { ...first, questionIds: [questionId, questionId] },
                    ...evidence.slice(1),
                ],
            };
        },
    },
];

test("certifies each candidate against only its core file after batch splitting", async () => {
    const input = createProjectInput(17, false, "large");
    const firstFile = input.sourceContext[0];
    if (!firstFile) {
        throw new Error("Expected the first source file.");
    }
    const privateSourceMarker = "PRIVATE_DETAIL_SOURCE_MARKER";
    firstFile.content = `${privateSourceMarker};\n`;
    const paths = input.sourceContext.map(({ path }) => path);
    const candidateScopes = [
        ["src/large-01.ts", "F01_SHARED_MUTABLE_STATE:c1"],
        ["src/large-02.ts", "F01_SHARED_MUTABLE_STATE:c2"],
        ["src/large-03.ts", "F01_SHARED_MUTABLE_STATE:c3"],
        ["src/large-04.ts", "F01_SHARED_MUTABLE_STATE:c4"],
        ["src/large-05.ts", "F01_SHARED_MUTABLE_STATE:c5"],
        ["src/large-06.ts", "F01_SHARED_MUTABLE_STATE:c6"],
        ["src/large-07.ts", "F01_SHARED_MUTABLE_STATE:c7"],
        ["src/large-08.ts", "F01_SHARED_MUTABLE_STATE:c8"],
        ["src/large-09.ts", "F01_SHARED_MUTABLE_STATE:c9"],
        ["src/large-10.ts", "F01_SHARED_MUTABLE_STATE:c10"],
        ["src/large-11.ts", "F01_SHARED_MUTABLE_STATE:c11"],
        ["src/large-12.ts", "F01_SHARED_MUTABLE_STATE:c12"],
        ["src/large-13.ts", "F01_SHARED_MUTABLE_STATE:c13"],
        ["src/large-14.ts", "F01_SHARED_MUTABLE_STATE:c14"],
        ["src/large-15.ts", "F01_SHARED_MUTABLE_STATE:c15"],
        ["src/large-16.ts", "F01_SHARED_MUTABLE_STATE:c16"],
        ["src/large-17.ts", "F01_SHARED_MUTABLE_STATE:c17"],
    ] as const;
    const scopes = [
        createScope(input),
        createScope(createProjectInput(1, false, "small"), 2),
    ];
    const selection = selectDetailTargets(scopes, "all");
    const transport = createClefTestTransport({ answerById: highProbabilityAnswers });
    const fetch: Fetch = async (_url, init) => {
        if (String(init?.body).includes('"q8":')) {
            return Response.json(
                { success: false, errors: [], messages: [] },
                { status: 413 },
            );
        }
        return transport.fetch(_url, init);
    };
    const certificates: Certificate[] = [];

    const results = await evaluateReviewDetails(
        selection.targets,
        createClefRequest(fetch),
        (certificate) => {
            certificates.push(certificate);
        },
    );

    expect(results.map(({ status, locations }) => [status, locations.length])).toEqual([
        ["located", 17],
        ["located", 1],
    ]);
    expect(certificates).toHaveLength(2);
    const certificate = certificates[0];
    if (!certificate) {
        throw new Error("Expected one complete detail audit certificate.");
    }
    expect(certificate.snapshot.files.map(({ path }) => path)).toEqual(paths);
    expect(certificate.snapshot.files).not.toContainEqual(
        expect.objectContaining({ content: expect.any(String) }),
    );
    expect(certificate.rules).toHaveLength(17);
    expect(new Set(certificate.rules.map(({ id }) => id))).toEqual(
        new Set(
            Array.from({ length: 17 }, (_, index) =>
                `F01_SHARED_MUTABLE_STATE:c${index + 1}`,
            ),
        ),
    );
    expect(certificate.ruleScopes).toEqual(
        Object.fromEntries(candidateScopes.map(([path, questionId]) => [questionId, [path]])),
    );
    const pathByScopeId = new Map(
        certificate.snapshot.files.map(({ path, scopeId }) => [scopeId, path]),
    );
    expect(certificate.obligations.map(({ scopeId, ruleId }) => [
        pathByScopeId.get(scopeId),
        ruleId,
    ])).toEqual(candidateScopes.map(([path, questionId]) => [path, questionId]));
    expect(certificate.obligations).toHaveLength(17);
    expect(certificate.evaluated).toHaveLength(17);
    expect(certificate.aggregated).toHaveLength(17);
    expect(certificate.aggregatedResults).toHaveLength(17);
    expect(certificate.requests.map(({ obligationIds }) => obligationIds.length)).toEqual([
        8,
        8,
        1,
    ]);
    expect(certificate.evaluationStatus).toBe("complete");
    expect(certificate.aggregationStatus).toBe("complete");
    expect(certificate.requests.every(({ integrityStatus }) => integrityStatus === "verified"))
        .toBe(true);
    expect(JSON.stringify(certificate)).not.toContain(privateSourceMarker);
    const secondCertificate = certificates[1];
    if (!secondCertificate) {
        throw new Error("Expected a certificate for the second detail scope.");
    }
    expect(secondCertificate.snapshot.files.map(({ path }) => path)).toEqual([
        "src/small-01.ts",
    ]);
    expect(secondCertificate.obligations).toHaveLength(1);
    expect(secondCertificate.requests.map(({ obligationIds }) => obligationIds.length))
        .toEqual([1]);
});

for (const scenario of invalidResultCases) {
    test(`does not certify detail evaluation with ${scenario.name}`, async () => {
        const scope = createScope(createProjectInput());
        const selection = selectDetailTargets([scope], "all");
        const certificates: Certificate[] = [];
        const results = await evaluateReviewDetails(
            selection.targets,
            createRequestWithResult(scenario.mutate),
            (certificate) => {
                certificates.push(certificate);
            },
        );

        expect(results.map(({ status }) => status)).toEqual(["error"]);
        expect(certificates).toEqual([]);
    });
}

test("a failed later detail batch leaves partial results but emits no certificate", async () => {
    const scope = createScope(createProjectInput(17));
    const selection = selectDetailTargets([scope], "all");
    const transport = createClefTestTransport({ answerById: highProbabilityAnswers });
    const fetch: Fetch = async (_url, init) => {
        if (
            String(init?.body).includes(
                "Evaluate only candidate c17 as a possible location",
            )
        ) {
            return Response.json(
                { success: false, errors: [], messages: [] },
                { status: 500 },
            );
        }
        return transport.fetch(_url, init);
    };
    const certificates: Certificate[] = [];

    const results = await evaluateReviewDetails(
        selection.targets,
        createClefRequest(fetch),
        (certificate) => {
            certificates.push(certificate);
        },
    );

    expect(results.map(({ status, locations }) => [status, locations.length])).toEqual([
        ["error", 16],
    ]);
    expect(certificates).toEqual([]);
});

test("an empty detail selection does not invoke the certificate callback", async () => {
    const transport = createClefTestTransport();
    const certificates: Certificate[] = [];

    const results = await evaluateReviewDetails(
        [],
        createClefRequest(transport.fetch),
        (certificate) => {
            certificates.push(certificate);
        },
    );

    expect(results).toEqual([]);
    expect(transport.requests).toEqual([]);
    expect(certificates).toEqual([]);
});

test("a missing detail question is an error without a certificate", async () => {
    const scope = createScope(createProjectInput(), 1, {
        UNKNOWN_DETAIL_RULE: { noul: 0.95 },
    });
    const selection = selectDetailTargets([scope], "all");
    const transport = createClefTestTransport();
    const certificates: Certificate[] = [];

    const results = await evaluateReviewDetails(
        selection.targets,
        createClefRequest(transport.fetch),
        (certificate) => {
            certificates.push(certificate);
        },
    );

    expect(results.map(({ status }) => status)).toEqual(["error"]);
    expect(transport.requests).toEqual([]);
    expect(certificates).toEqual([]);
});

test("duplicate detail question IDs are errors and do not produce a certificate", async () => {
    const scope = createScope(createProjectInput());
    const selection = selectDetailTargets([scope], "all");
    const target = selection.targets[0];
    if (!target) {
        throw new Error("Expected a selected detail target.");
    }
    const transport = createClefTestTransport();
    const certificates: Certificate[] = [];

    const results = await evaluateReviewDetails(
        [target, target],
        createClefRequest(transport.fetch),
        (certificate) => {
            certificates.push(certificate);
        },
    );

    expect(results.map(({ status }) => status)).toEqual(["error", "error"]);
    expect(transport.requests).toEqual([]);
    expect(certificates).toEqual([]);
});

test("truncated Clef detail coverage is an error without making a request", async () => {
    const scope = createScope(createProjectInput(1, true));
    const selection = selectDetailTargets([scope], "all");
    const transport = createClefTestTransport();
    const certificates: Certificate[] = [];

    const results = await evaluateReviewDetails(
        selection.targets,
        createClefRequest(transport.fetch),
        (certificate) => {
            certificates.push(certificate);
        },
    );

    expect(results.map(({ status }) => status)).toEqual(["error"]);
    expect(transport.requests).toEqual([]);
    expect(certificates).toEqual([]);
});
