import { expect, test } from "bun:test";
import { hashJson } from "@/src/review/audit.ts";
import { createReviewRequest } from "@/src/review/client.ts";
import {
    evaluateReviewDetails,
    selectDetailTargets,
} from "@/src/review/details.ts";
import type { MeceCertificate } from "@/src/review/mece.ts";
import {
    createReviewSourceSnapshot,
    hashSnapshotValue,
} from "@/src/review/snapshot.ts";
import type { ReviewDetailScope } from "@/src/type/review/details.ts";
import type {
    ReviewDirectoryIdentity,
    ReviewFileIdentity,
} from "@/src/type/review/files.ts";
import type { Fetch } from "@/src/type/review/request.ts";
import type { ReviewResult } from "@/src/type/review/result.ts";
import type {
    ReviewFileContext,
    ReviewInput,
    ReviewSnapshotExclusion,
} from "@/src/type/review/source.ts";

type ResultMutation = (result: ReviewResult) => ReviewResult;

const rootDirectory: ReviewDirectoryIdentity = {
    path: ".",
    dev: "1",
    ino: "1",
    mode: "40755",
    mtimeNs: "1",
    ctimeNs: "1",
};

const createFileIdentity = (
    index: number,
    content: string,
): ReviewFileIdentity => ({
    kind: "filesystem",
    dev: "1",
    ino: String(index + 2),
    mode: "100644",
    size: String(new TextEncoder().encode(content).byteLength),
    mtimeNs: "1",
    ctimeNs: "1",
    fileType: "file",
    ancestors: [rootDirectory],
});

type ProjectInputOptions = Readonly<{
    truncated?: boolean;
    pathPrefix?: string;
    firstContent?: string;
    includeUnreadable?: boolean;
    safeExclusions?: readonly ReviewSnapshotExclusion[];
}>;

const createSourceContext = (
    fileCount: number,
    pathPrefix: string,
    truncated: boolean,
    firstContent: string | undefined,
): ReviewFileContext[] =>
    Array.from({ length: fileCount }, (_, index) => ({
        path: `src/${pathPrefix}-${String(index + 1).padStart(2, "0")}.ts`,
        content:
            index === 0 && firstContent !== undefined
                ? firstContent
                : `export const value${index + 1} = ${index + 1};\n`,
        truncated,
    }));

const createExclusions = (
    pathPrefix: string,
    includeUnreadable: boolean,
    safeExclusions: readonly ReviewSnapshotExclusion[],
): ReviewSnapshotExclusion[] => [
    ...safeExclusions,
    ...(includeUnreadable
        ? [
              {
                  path: `src/${pathPrefix}-unreadable.ts`,
                  reason: "read-error" as const,
                  detail: "synthetic test exclusion",
              },
          ]
        : []),
];

const attachSnapshot = (
    input: ReviewInput,
    paths: readonly string[],
    sourceContext: readonly ReviewFileContext[],
    exclusions: readonly ReviewSnapshotExclusion[],
): ReviewInput => ({
    ...input,
    snapshot: createReviewSourceSnapshot(input, {
        expectedSources: [...paths, ...exclusions.map(({ path }) => path)],
        files: sourceContext.map((file, index) => ({
            path: file.path,
            contentHash: hashSnapshotValue(file.content),
            identity: createFileIdentity(index, file.content),
        })),
        exclusions,
        directories: [rootDirectory],
    }),
});

const createProjectInput = (
    fileCount = 1,
    options: ProjectInputOptions = {},
): ReviewInput => {
    const {
        truncated = false,
        pathPrefix = "file",
        firstContent,
        includeUnreadable = false,
        safeExclusions = [],
    } = options;
    const sourceContext = createSourceContext(
        fileCount,
        pathPrefix,
        truncated,
        firstContent,
    );
    const paths = sourceContext.map(({ path }) => path);
    const unreadablePath = `src/${pathPrefix}-unreadable.ts`;
    const exclusions = createExclusions(
        pathPrefix,
        includeUnreadable,
        safeExclusions,
    );
    const input: ReviewInput = {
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
        skippedSensitive: exclusions
            .filter(({ reason }) => reason === "sensitive")
            .map(({ path }) => path),
        skippedGenerated: exclusions
            .filter(
                ({ reason }) => reason === "generated" || reason === "binary",
            )
            .map(({ path }) => path),
        skippedUnsupported: includeUnreadable
            ? [
                  {
                      path: unreadablePath,
                      reason: "read-error",
                      message: "synthetic read failure",
                  },
              ]
            : [],
    };
    return attachSnapshot(input, paths, sourceContext, exclusions);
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

const isRecord = (value: unknown): value is Record<string, unknown> =>
    typeof value === "object" && value !== null && !Array.isArray(value);

const createDetailHttpTransport = () => {
    const requests: Array<{ model: "clef"; questionIds: string[] }> = [];
    const fetch: Fetch = async (_url, init) => {
        const body: unknown = JSON.parse(String(init?.body));
        if (
            !isRecord(body) ||
            body["model"] !== "clef" ||
            !isRecord(body["questions"])
        ) {
            throw new Error("Unexpected CLEF test request shape.");
        }
        const questionIds = Object.keys(body["questions"]);
        requests.push({ model: "clef", questionIds });
        return Response.json({
            success: true,
            errors: [],
            messages: [],
            result: {
                model: "clef",
                answers: Object.fromEntries(
                    questionIds.map((id) => [id, { type: "noul", noul: 0.25 }]),
                ),
                usage: { input_tokens: 7, output_tokens: 3 },
            },
        });
    };
    return { fetch, requests };
};

const createClefRequest = (fetch: Fetch) =>
    createReviewRequest({
        provider: {
            name: "cloudflare",
            accountId: "0123456789abcdef0123456789abcdef",
            apiToken: "test-only-token",
            model: "clef",
        },
        experimentalOptIn: true,
        fetch,
    });

const createRequestWithResult = (
    mutate: ResultMutation,
    transport = createDetailHttpTransport(),
) => {
    const delegate = createClefRequest(transport.fetch);
    const request: ReturnType<typeof createReviewRequest> = async (
        input,
        scope,
        modifiers,
    ) => mutate(await delegate(input, scope, modifiers));
    return { request, transport };
};

const sealCertificate = (certificate: MeceCertificate) => {
    const { certificateHash: _certificateHash, ...body } = certificate;
    return { ...body, certificateHash: hashJson(body) };
};

const updateCertificate = (
    result: ReviewResult,
    update: (certificate: MeceCertificate) => MeceCertificate,
) => {
    if (result.certificate === undefined) {
        throw new Error(
            "Expected the request to return a canonical certificate.",
        );
    }
    return {
        ...result,
        certificate: sealCertificate(update(result.certificate)),
    };
};

const withoutCertificate = ({
    certificate: _certificate,
    ...result
}: ReviewResult): ReviewResult => result;

const evaluateWithCertificates = async (
    targets: Parameters<typeof evaluateReviewDetails>[0],
    request: ReturnType<typeof createReviewRequest>,
) => {
    const bundles: Array<readonly MeceCertificate[]> = [];
    const results = await evaluateReviewDetails(
        targets,
        request,
        (certificates) => {
            bundles.push(certificates);
        },
    );
    return { results, bundles };
};

const invalidCertificateCases: Array<{ name: string; mutate: ResultMutation }> =
    [
        {
            name: "missing certificate",
            mutate: withoutCertificate,
        },
        {
            name: "missing answer",
            mutate: (result) => ({ ...result, answers: {} }),
        },
        {
            name: "unknown answer",
            mutate: (result) => ({
                ...result,
                answers: {
                    ...result.answers,
                    UNKNOWN_DETAIL_QUESTION: { noul: 0.25 },
                },
            }),
        },
        {
            name: "missing question definition ID",
            mutate: (result) =>
                updateCertificate(result, (certificate) => ({
                    ...certificate,
                    questionDefinitions: [],
                })),
        },
        {
            name: "unknown question definition ID",
            mutate: (result) =>
                updateCertificate(result, (certificate) => {
                    const definition = certificate.questionDefinitions[0];
                    if (definition === undefined)
                        throw new Error("Expected a question definition.");
                    return {
                        ...certificate,
                        questionDefinitions: [
                            { ...definition, id: "UNKNOWN_DETAIL_QUESTION" },
                        ],
                    };
                }),
        },
        {
            name: "duplicate question definition ID",
            mutate: (result) =>
                updateCertificate(result, (certificate) => {
                    const definition = certificate.questionDefinitions[0];
                    if (definition === undefined)
                        throw new Error("Expected a question definition.");
                    return {
                        ...certificate,
                        questionDefinitions: [definition, definition],
                    };
                }),
        },
        {
            name: "missing evaluation question ID",
            mutate: (result) =>
                updateCertificate(result, (certificate) => ({
                    ...certificate,
                    evaluations: [],
                })),
        },
        {
            name: "unknown evaluation question ID",
            mutate: (result) =>
                updateCertificate(result, (certificate) => ({
                    ...certificate,
                    evaluations: certificate.evaluations.map((evaluation) => ({
                        ...evaluation,
                        questionId: "UNKNOWN_DETAIL_QUESTION",
                    })),
                })),
        },
        {
            name: "duplicate evaluation question ID",
            mutate: (result) =>
                updateCertificate(result, (certificate) => ({
                    ...certificate,
                    evaluations: [
                        ...certificate.evaluations,
                        ...certificate.evaluations,
                    ],
                })),
        },
        {
            name: "tampered certificate hash",
            mutate: (result) => {
                if (result.certificate === undefined) {
                    throw new Error(
                        "Expected the request to return a canonical certificate.",
                    );
                }
                return {
                    ...result,
                    certificate: {
                        ...result.certificate,
                        certificateHash: "tampered",
                    },
                };
            },
        },
        {
            name: "question definition not bound to requested content",
            mutate: (result) =>
                updateCertificate(result, (certificate) => {
                    const definition = certificate.questionDefinitions[0];
                    if (definition === undefined)
                        throw new Error("Expected a question definition.");
                    return {
                        ...certificate,
                        questionDefinitions: [
                            { ...definition, hash: "0".repeat(64) },
                        ],
                    };
                }),
        },
        {
            name: "source manifest content does not match the input",
            mutate: (result) =>
                updateCertificate(result, (certificate) => {
                    const manifest = certificate.snapshotManifest;
                    const { hash: _manifestHash, ...body } = manifest;
                    const updatedBody = {
                        ...body,
                        actualSources: manifest.actualSources.map((source) => ({
                            ...source,
                            contentHash: "0".repeat(64),
                        })),
                    };
                    return {
                        ...certificate,
                        snapshotManifest: {
                            ...updatedBody,
                            hash: hashJson(updatedBody),
                        },
                    };
                }),
        },
        {
            name: "context required sources do not match the input",
            mutate: (result) =>
                updateCertificate(result, (certificate) => ({
                    ...certificate,
                    contextPlans: certificate.contextPlans.map((plan) => ({
                        ...plan,
                        requiredSources: [],
                    })),
                })),
        },
        {
            name: "context chunk does not match the input source",
            mutate: (result) =>
                updateCertificate(result, (certificate) => ({
                    ...certificate,
                    contextPlans: certificate.contextPlans.map((plan) => ({
                        ...plan,
                        includedChunks: plan.includedChunks.map((chunk) => ({
                            ...chunk,
                            contentHash: "0".repeat(64),
                        })),
                    })),
                })),
        },
        {
            name: "answer probability is not finite",
            mutate: (result) =>
                updateCertificate(
                    {
                        ...result,
                        answers: Object.fromEntries(
                            Object.keys(result.answers).map((id) => [
                                id,
                                { noul: Number.NaN },
                            ]),
                        ),
                    },
                    (certificate) => ({
                        ...certificate,
                        evaluations: certificate.evaluations.map(
                            (evaluation) => ({
                                ...evaluation,
                                probability: Number.NaN,
                            }),
                        ),
                    }),
                ),
        },
        {
            name: "answer status does not match its probability",
            mutate: (result) =>
                updateCertificate(result, (certificate) => ({
                    ...certificate,
                    evaluations: certificate.evaluations.map((evaluation) =>
                        evaluation.questionState === "answered"
                            ? { ...evaluation, status: "WARN" }
                            : evaluation,
                    ),
                })),
        },
    ];

test("classified gitignore and content exclusions do not block a complete detail audit", async () => {
    const exclusions: ReviewSnapshotExclusion[] = [
        { path: "assets/logo.bin", reason: "binary" },
        { path: "dist/generated.ts", reason: "generated" },
        {
            path: "src/ignored.ts",
            reason: "gitignore",
            policy: {
                source: ".gitignore",
                line: 1,
                pattern: "src/ignored.ts",
            },
        },
        { path: "src/private.secret", reason: "sensitive" },
    ];
    const input = createProjectInput(1, {
        pathPrefix: "eligible",
        safeExclusions: exclusions,
    });
    const selection = selectDetailTargets([createScope(input)], "all");
    const transport = createDetailHttpTransport();
    const { results, bundles } = await evaluateWithCertificates(
        selection.targets,
        createClefRequest(transport.fetch),
    );

    expect(results.map(({ status }) => status)).toEqual(["unlocated"]);
    expect(transport.requests).toHaveLength(1);
    expect(bundles).toHaveLength(1);
    const certificate = bundles[0]?.[0];
    if (certificate === undefined)
        throw new Error("Expected one complete detail certificate.");
    expect(certificate.snapshotManifest.expectedSources).toEqual([
        "assets/logo.bin",
        "dist/generated.ts",
        "src/eligible-01.ts",
        "src/ignored.ts",
        "src/private.secret",
    ]);
    expect(certificate.snapshotManifest.exclusions).toEqual([
        { path: "assets/logo.bin", reason: "binary" },
        { path: "dist/generated.ts", reason: "generated" },
        { path: "src/ignored.ts", reason: "gitignore" },
        { path: "src/private.secret", reason: "sensitive" },
    ]);
    expect(certificate.contextPlans[0]?.requiredSources).toEqual([
        "src/eligible-01.ts",
    ]);
});

const expectFullContextCertificateBundle = (
    certificates: readonly MeceCertificate[],
    sourceContext: readonly ReviewFileContext[],
    privateSourceMarker: string,
) => {
    expect(
        certificates.map(
            ({ questionDefinitions }) => questionDefinitions.length,
        ),
    ).toEqual([16, 1, 1]);
    const questionIds = certificates
        .flatMap(({ questionDefinitions }) =>
            questionDefinitions.map(({ id }) => id),
        )
        .toSorted();
    expect(questionIds).toEqual(
        [
            ...Array.from(
                { length: 17 },
                (_, index) => `F01_SHARED_MUTABLE_STATE:c${index + 1}`,
            ),
            "F02_MUTATION_SCOPE:c1",
        ].toSorted(),
    );
    expect(
        certificates
            .slice(0, 2)
            .map(({ snapshotManifest }) =>
                snapshotManifest.actualSources.map(({ path }) => path),
            ),
    ).toEqual([
        sourceContext.map(({ path }) => path),
        sourceContext.map(({ path }) => path),
    ]);
    expect(certificates[0]?.contextPlans[0]?.sourceIds).toEqual(
        sourceContext.map(({ path }) => `file:${path}`),
    );
    expect(JSON.stringify(certificates)).not.toContain(privateSourceMarker);
    expect(JSON.stringify(certificates)).not.toContain("export const value1");
};

test("emits one canonical certificate bundle for complete full-context detail batches", async () => {
    const privateSourceMarker = "PRIVATE_DETAIL_SOURCE_MARKER";
    const largeInput = createProjectInput(17, {
        pathPrefix: "large",
        firstContent: `${privateSourceMarker};\n`,
    });
    const smallInput = createProjectInput(1, { pathPrefix: "small" });
    const scopes = [
        createScope(largeInput),
        createScope(smallInput, 2, { F02_MUTATION_SCOPE: { noul: 0.95 } }),
    ];
    const selection = selectDetailTargets(scopes, "all");
    const transport = createDetailHttpTransport();
    const { results, bundles } = await evaluateWithCertificates(
        selection.targets,
        createClefRequest(transport.fetch),
    );
    expect(
        results.map(({ status, locations }) => [status, locations.length]),
    ).toEqual([
        ["unlocated", 17],
        ["unlocated", 1],
    ]);
    expect(bundles).toHaveLength(1);
    const certificates = bundles[0];
    if (certificates === undefined)
        throw new Error("Expected the complete certificate bundle.");
    expect(transport.requests).toHaveLength(3);
    expectFullContextCertificateBundle(
        certificates,
        largeInput.sourceContext,
        privateSourceMarker,
    );
});

for (const scenario of invalidCertificateCases) {
    test(`rejects detail coverage with ${scenario.name}`, async () => {
        const input = createProjectInput();
        const selection = selectDetailTargets([createScope(input)], "all");
        const { request, transport } = createRequestWithResult(scenario.mutate);
        const { results, bundles } = await evaluateWithCertificates(
            selection.targets,
            request,
        );

        expect(results.map(({ status }) => status)).toEqual(["error"]);
        expect(transport.requests).toHaveLength(1);
        expect(bundles).toEqual([]);
    });
}

test("a failed later question batch retains local results but emits no certificate bundle", async () => {
    const scope = createScope(createProjectInput(17));
    const selection = selectDetailTargets([scope], "all");
    let requestCount = 0;
    const { request, transport } = createRequestWithResult((result) => {
        requestCount += 1;
        return requestCount === 2 ? withoutCertificate(result) : result;
    });
    const { results, bundles } = await evaluateWithCertificates(
        selection.targets,
        request,
    );

    expect(requestCount).toBe(2);
    expect(transport.requests).toHaveLength(2);
    expect(
        results.map(({ status, locations }) => [status, locations.length]),
    ).toEqual([["error", 16]]);
    expect(bundles).toEqual([]);
});

test("does not split a failed question batch into smaller requests", async () => {
    const scope = createScope(createProjectInput(17));
    const selection = selectDetailTargets([scope], "all");
    const transport = createDetailHttpTransport();
    let attempts = 0;
    const fetch: Fetch = async (url, init) => {
        attempts += 1;
        if (attempts === 1) {
            return Response.json(
                { success: false, errors: [], messages: [] },
                { status: 413 },
            );
        }
        return transport.fetch(url, init);
    };
    const { results, bundles } = await evaluateWithCertificates(
        selection.targets,
        createClefRequest(fetch),
    );

    expect(attempts).toBe(2);
    expect(transport.requests).toHaveLength(1);
    expect(
        results.map(({ status, locations }) => [status, locations.length]),
    ).toEqual([["error", 1]]);
    expect(bundles).toEqual([]);
});

test("preflights every selected scope before making any request", async () => {
    const scopes = [
        createScope(createProjectInput(1), 1),
        createScope(createProjectInput(0, { pathPrefix: "empty" }), 2, {
            F02_MUTATION_SCOPE: { noul: 0.95 },
        }),
    ];
    const selection = selectDetailTargets(scopes, "all");
    const transport = createDetailHttpTransport();
    const { results, bundles } = await evaluateWithCertificates(
        selection.targets,
        createClefRequest(transport.fetch),
    );

    expect(results.map(({ status }) => status)).toEqual(["error", "error"]);
    expect(transport.requests).toEqual([]);
    expect(bundles).toEqual([]);
});

test("complete-coverage mode requires each request to return its canonical certificate", async () => {
    const scope = createScope(createProjectInput());
    const selection = selectDetailTargets([scope], "all");
    const { request, transport } = createRequestWithResult(withoutCertificate);
    const results = await evaluateReviewDetails(
        selection.targets,
        request,
        undefined,
        true,
    );

    expect(results.map(({ status }) => status)).toEqual(["error"]);
    expect(transport.requests).toHaveLength(1);
});

test("duplicate question IDs across selected scopes fail before any request", async () => {
    const input = createProjectInput();
    const selection = selectDetailTargets(
        [createScope(input, 1), createScope(input, 2)],
        "all",
    );
    const transport = createDetailHttpTransport();
    const { results, bundles } = await evaluateWithCertificates(
        selection.targets,
        createClefRequest(transport.fetch),
    );

    expect(results.map(({ status }) => status)).toEqual(["error", "error"]);
    expect(transport.requests).toEqual([]);
    expect(bundles).toEqual([]);
});

test("truncated, unreadable, and questionless detail inputs fail before requests", async () => {
    const inputs = [
        createProjectInput(1, { truncated: true }),
        createProjectInput(1, {
            pathPrefix: "unreadable",
            includeUnreadable: true,
        }),
        createProjectInput(0, { pathPrefix: "empty" }),
    ];
    const transport = createDetailHttpTransport();
    const results = await Promise.all(
        inputs.map(async (input) => {
            const selection = selectDetailTargets([createScope(input)], "all");
            return evaluateReviewDetails(
                selection.targets,
                createClefRequest(transport.fetch),
                undefined,
                true,
            );
        }),
    );

    expect(results.map((items) => items.map(({ status }) => status))).toEqual([
        ["error"],
        ["error"],
        ["error"],
    ]);
    expect(transport.requests).toEqual([]);
});

test("an empty detail selection does not invoke the certificate callback", async () => {
    const transport = createDetailHttpTransport();
    const { results, bundles } = await evaluateWithCertificates(
        [],
        createClefRequest(transport.fetch),
    );

    expect(results).toEqual([]);
    expect(transport.requests).toEqual([]);
    expect(bundles).toEqual([]);
});

test("a missing detail question is an error without making a request", async () => {
    const scope = createScope(createProjectInput(), 1, {
        UNKNOWN_DETAIL_RULE: { noul: 0.95 },
    });
    const selection = selectDetailTargets([scope], "all");
    const transport = createDetailHttpTransport();
    const { results, bundles } = await evaluateWithCertificates(
        selection.targets,
        createClefRequest(transport.fetch),
    );

    expect(results.map(({ status }) => status)).toEqual(["error"]);
    expect(transport.requests).toEqual([]);
    expect(bundles).toEqual([]);
});

test("duplicate detail question IDs are errors and do not make a request", async () => {
    const scope = createScope(createProjectInput());
    const selection = selectDetailTargets([scope], "all");
    const target = selection.targets[0];
    if (target === undefined)
        throw new Error("Expected a selected detail target.");
    const transport = createDetailHttpTransport();
    const { results, bundles } = await evaluateWithCertificates(
        [target, target],
        createClefRequest(transport.fetch),
    );

    expect(results.map(({ status }) => status)).toEqual(["error", "error"]);
    expect(transport.requests).toEqual([]);
    expect(bundles).toEqual([]);
});
