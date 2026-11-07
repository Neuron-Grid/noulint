import { expect, test } from "bun:test";
import type {
    AuditAggregatedResult,
    AuditRequestEvidence,
} from "@/src/audit/coverage.ts";
import {
    AuditIntegrityError,
    canonicalJson,
    checkCoreRanges,
    createAuditCertificate,
    createAuditPlan,
    deepFreeze,
    hashJson,
    obligationsForInput,
    validateCoreRanges,
} from "@/src/audit/coverage.ts";
import type { ReviewFileContext, ReviewInput } from "@/src/audit/input.ts";
import type { NoulQuestion } from "@/src/audit/questions.ts";
import { createReviewSourceSnapshot } from "@/src/audit/snapshot.ts";

test("canonical JSON preserves sparse array length in its hash identity", () => {
    const sparseArray = Array(1);

    expect(canonicalJson(sparseArray)).toBe("[null]");
    expect(hashJson(sparseArray)).not.toBe(hashJson([]));
});

const createQuestions = (): Record<string, NoulQuestion> => ({
    F01: {
        type: "noul",
        instructions: "Check the first rule.",
    },
    F02: {
        type: "noul",
        instructions: "Check the second rule.",
        criteria: {
            true: "A concrete violation is present.",
            false: "No concrete violation is present.",
        },
    },
});

const sourceFile = (
    path: string,
    content: string,
    truncated = false,
): ReviewFileContext => ({ path, content, truncated });

const projectInput = (
    sourceContext: ReviewFileContext[] = [
        sourceFile("src/a.ts", "export const a = 1;\n"),
    ],
): ReviewInput => {
    const paths = sourceContext.map((file) => file.path);
    return {
        source: "project",
        labels: {
            change: "Project source",
            noChanges: "No changes.",
            noReviewableChanges: "No reviewable source.",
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

const diffInput = (
    sourceContext: ReviewFileContext[] = [
        sourceFile("src/a.ts", "export const a = 1;\n"),
    ],
): ReviewInput => {
    const paths = sourceContext.map((file) => file.path);
    return {
        source: "diff",
        labels: {
            change: "working-tree change",
            noChanges: "No changes.",
            noReviewableChanges: "No reviewable changes.",
            noDiff: "No diff.",
        },
        changedPaths: paths.length === 0 ? ["src/deleted.ts"] : paths,
        reviewablePaths: paths,
        diff: "diff --git a/src/a.ts b/src/a.ts\n+export const a = 1;\n",
        sourceContext,
        skippedSensitive: [],
        skippedGenerated: [],
        skippedUnsupported: [],
    };
};

const only = <T>(values: readonly T[]) => {
    const value = values[0];
    if (value === undefined) {
        throw new Error("Expected one fixture value.");
    }
    return value;
};

const questionFor = (questions: Record<string, NoulQuestion>, id: string) => {
    const question = questions[id];
    if (question === undefined) throw new Error(`Missing question ${id}.`);
    return question;
};

const completeIds = (plan: ReturnType<typeof createAuditPlan>) =>
    plan.obligations.map(({ id }) => id);

const evidenceFor = (
    obligationIds: readonly string[],
    usage: AuditRequestEvidence["usage"] = [
        { stage: "actual", inputTokens: 12, outputTokens: 4 },
    ],
): AuditRequestEvidence => ({
    requestHash: "d".repeat(64),
    sourceHash: "a".repeat(64),
    questionSetHash: "b".repeat(64),
    integrityStatus: "verified",
    method: "typesafe-evaluate",
    usage,
    obligationIds,
});

const aggregatedResultsFor = (ids: readonly string[]) =>
    ids.map((obligationId) => ({
        obligationId,
        probability: 0.2,
        status: "PASS" as const,
    })) satisfies AuditAggregatedResult[];

test.each([undefined, null])(
    "audit plans reject a malformed criterion before hashing: %j",
    (criterion) => {
        const questions = createQuestions();
        const criteria = questionFor(questions, "F02").criteria;
        if (criteria === undefined)
            throw new Error("Expected question criteria.");
        Reflect.set(criteria, "true", criterion);

        expect(() => createAuditPlan(projectInput(), questions)).toThrow(
            "Audit rule-manifest failed: a rule question is not a valid Noul question.",
        );
    },
);

test("deepFreeze reaches descendants of frozen parents and stops on cycles", () => {
    const child = { value: 1 };
    const frozenParent = Object.freeze({ child });
    deepFreeze(frozenParent);

    const cyclic: { child: { value: number }; self?: unknown } = {
        child: { value: 2 },
    };
    cyclic.self = cyclic;
    deepFreeze(cyclic);

    expect(Object.isFrozen(frozenParent.child)).toBe(true);
    expect(Reflect.set(frozenParent.child, "value", 3)).toBe(false);
    expect(Object.isFrozen(cyclic)).toBe(true);
    expect(Object.isFrozen(cyclic.child)).toBe(true);
});

test("deepFreeze skips accessor getters while freezing data properties", () => {
    let getterCalls = 0;
    const child = { value: 1 };
    const value = Object.defineProperty({ child }, "accessor", {
        enumerable: true,
        get: () => {
            getterCalls += 1;
            return child;
        },
    });

    deepFreeze(value);

    expect(getterCalls).toBe(0);
    expect(Object.isFrozen(child)).toBe(true);
    expect(Object.isFrozen(value)).toBe(true);
});

test("audit plans clone and deeply freeze a shallow-frozen source snapshot", () => {
    const input = diffInput();
    const builtSnapshot = createReviewSourceSnapshot(input, {
        expectedSources: ["src/a.ts"],
        files: [
            {
                path: "src/a.ts",
                contentHash: "a".repeat(64),
                identity: {
                    kind: "git",
                    mode: "100644",
                    objectId: "b".repeat(40),
                    stage: 0,
                },
            },
        ],
        exclusions: [],
        directories: [],
    });
    const callerExpectedSources = [...builtSnapshot.expectedSources];
    const callerSnapshot = Object.freeze({
        ...structuredClone(builtSnapshot),
        expectedSources: callerExpectedSources,
    });
    input.snapshot = callerSnapshot;

    const plan = createAuditPlan(input, createQuestions());
    const plannedSnapshot = plan.input.snapshot;
    if (plannedSnapshot === undefined)
        throw new Error("Expected the source snapshot to be retained.");

    expect(plannedSnapshot).not.toBe(callerSnapshot);
    expect(Object.isFrozen(plannedSnapshot)).toBe(true);
    expect(Object.isFrozen(plannedSnapshot.expectedSources)).toBe(true);
    expect(Reflect.set(plannedSnapshot.expectedSources, "0", "changed")).toBe(
        false,
    );

    callerExpectedSources[0] = "changed";
    callerExpectedSources.push("later");
    expect(callerExpectedSources).toEqual(["changed", "later"]);
    expect(plannedSnapshot.expectedSources).toEqual(["src/a.ts"]);
});

test("audit plans snapshot UTF-8 bytes and deep-freeze an independent input clone", () => {
    const file = sourceFile("src/unicode.ts", "é猫");
    const callerSegment = { startLine: 1, endLine: 1, totalLines: 1 };
    file.segment = callerSegment;
    const input = projectInput([file]);
    const questions = createQuestions();
    const plan = createAuditPlan(input, questions);
    const plannedSegment = only(plan.input.sourceContext).segment;
    if (plannedSegment === undefined)
        throw new Error("Expected the planned file segment to be retained.");

    expect(plan.snapshot.files).toEqual([
        {
            scopeId: expect.stringMatching(/^file:[0-9a-f]{64}$/),
            role: "core",
            path: "src/unicode.ts",
            byteLength: 5,
            contentHash:
                "e8dc2a340f12458667ac180ee0171fcd4545c708e884d95069a2fc72e2221ce8",
            ranges: [{ start: 0, end: 5 }],
        },
    ]);
    expect(plan.snapshotHash).toMatch(/^[0-9a-f]{64}$/);
    expect(plan.ruleManifestHash).toMatch(/^[0-9a-f]{64}$/);
    expect(plan.auditPlanHash).toMatch(/^[0-9a-f]{64}$/);
    const changedContentPlan = createAuditPlan(
        projectInput([sourceFile("src/unicode.ts", "é犬")]),
        questions,
    );
    expect(changedContentPlan.snapshot.files[0]?.contentHash).not.toBe(
        plan.snapshot.files[0]?.contentHash,
    );
    expect(changedContentPlan.snapshotHash).not.toBe(plan.snapshotHash);

    only(input.sourceContext).content = "changed after planning";
    callerSegment.startLine = 2;
    questionFor(questions, "F01").instructions = "changed after planning";
    expect(only(plan.input.sourceContext).content).toBe("é猫");
    expect(plannedSegment).not.toBe(callerSegment);
    expect(Object.isFrozen(plannedSegment)).toBe(true);
    expect(plannedSegment.startLine).toBe(1);
    expect(plan.rules[0]?.instructions).toBe("Check the first rule.");
    expect(Object.isFrozen(plan.input)).toBe(true);
    expect(Object.isFrozen(plan.input.labels)).toBe(true);
    expect(Object.isFrozen(plan.input.sourceContext)).toBe(true);
    expect(() => {
        only(plan.input.sourceContext).content = "runtime mutation";
    }).toThrow();
});

test("rule manifests hash independently of question object insertion order", () => {
    const input = projectInput();
    const questions = createQuestions();
    const reversedQuestions = Object.fromEntries(
        Object.entries(questions).reverse(),
    );

    const plan = createAuditPlan(input, questions);
    const reorderedPlan = createAuditPlan(input, reversedQuestions);

    expect(reorderedPlan.ruleManifestHash).toBe(plan.ruleManifestHash);
    expect(reorderedPlan.auditPlanHash).toBe(plan.auditPlanHash);
});

test("rule manifest hashes include source applicability and question criteria", () => {
    const questions = createQuestions();
    const projectPlan = createAuditPlan(projectInput(), questions);
    const diffPlan = createAuditPlan(diffInput(), questions);
    const changedQuestions = createQuestions();
    questionFor(changedQuestions, "F02").criteria = {
        true: "Different violation criterion.",
        false: "Different non-violation criterion.",
    };
    const changedRulePlan = createAuditPlan(projectInput(), changedQuestions);

    expect(diffPlan.ruleManifestHash).not.toBe(projectPlan.ruleManifestHash);
    expect(changedRulePlan.ruleManifestHash).not.toBe(
        projectPlan.ruleManifestHash,
    );
    expect(projectPlan.rules.map(({ version }) => version)).toEqual([1, 1]);
    expect(projectPlan.rules[1]?.ruleHash).toMatch(/^[0-9a-f]{64}$/);
    expect(changedRulePlan.rules[1]?.ruleHash).not.toBe(
        projectPlan.rules[1]?.ruleHash,
    );
});

test("project plans fix every file-rule obligation and requests discharge only exact subsets", () => {
    const files = [
        sourceFile("src/a.ts", "export const a = 1;\n"),
        sourceFile("src/b.ts", "export const b = 2;\n"),
    ];
    const input = projectInput(files);
    input.changedPaths = ["image.png", ".env", "src/a.ts", "src/b.ts"];
    input.reviewablePaths = ["src/b.ts", "src/a.ts"];
    input.skippedGenerated.push("image.png");
    input.skippedSensitive.push(".env");
    const questions = createQuestions();
    const plan = createAuditPlan(input, questions);
    const firstFile = only(plan.snapshot.files);
    const secondFile = plan.snapshot.files.find(
        (file) => file.path === "src/b.ts",
    );
    if (secondFile === undefined) {
        throw new Error("Missing expected snapshot file.");
    }
    const subset: ReviewInput = {
        ...input,
        sourceContext: [only(files.filter(({ path }) => path === "src/b.ts"))],
        changedPaths: ["src/b.ts"],
        reviewablePaths: ["src/b.ts"],
    };

    expect(plan.snapshot.files.map(({ role }) => role)).toEqual([
        "core",
        "core",
    ]);
    expect(plan.obligations).toHaveLength(4);
    expect(
        plan.obligations.map(({ scopeId, ruleId }) => [scopeId, ruleId]),
    ).toEqual([
        [firstFile.scopeId, "F01"],
        [firstFile.scopeId, "F02"],
        [secondFile.scopeId, "F01"],
        [secondFile.scopeId, "F02"],
    ]);
    expect(obligationsForInput(plan, subset, questions)).toEqual(
        plan.obligations
            .filter(({ scopeId }) => scopeId === secondFile.scopeId)
            .map(({ id }) => id),
    );
    expect(obligationsForInput(plan, input, questions)).toHaveLength(4);
});

test("explicit question scopes create only their file obligations and enter the plan hash", () => {
    const input = projectInput([
        sourceFile("src/a.ts", "export const a = 1;\n"),
        sourceFile("src/b.ts", "export const b = 2;\n"),
    ]);
    const questions = createQuestions();
    const ruleScopes = { F01: ["src/a.ts"], F02: ["src/b.ts"] };
    const plan = createAuditPlan(input, questions, ruleScopes);
    const reversedPlan = createAuditPlan(input, questions, {
        F01: ["src/b.ts"],
        F02: ["src/a.ts"],
    });
    const certificate = createAuditCertificate(plan, {
        evaluated: completeIds(plan),
        aggregated: completeIds(plan),
        requests: [evidenceFor(completeIds(plan))],
        aggregatedResults: aggregatedResultsFor(completeIds(plan)),
    });
    const pathByScopeId = new Map(
        plan.snapshot.files.map(({ path, scopeId }) => [scopeId, path]),
    );

    expect(plan.ruleScopes).toEqual(ruleScopes);
    expect(
        plan.obligations.map(({ scopeId, ruleId }) => [
            pathByScopeId.get(scopeId),
            ruleId,
        ]),
    ).toEqual([
        ["src/a.ts", "F01"],
        ["src/b.ts", "F02"],
    ]);
    expect(obligationsForInput(plan, input, questions)).toEqual(
        completeIds(plan),
    );
    expect(reversedPlan.auditPlanHash).not.toBe(plan.auditPlanHash);
    expect(certificate.ruleScopes).toEqual(ruleScopes);
});

test("explicit question scopes reject incomplete or invalid mappings", () => {
    const input = projectInput([
        sourceFile("src/a.ts", "export const a = 1;\n"),
        sourceFile("src/b.ts", "export const b = 2;\n"),
    ]);
    const questions = createQuestions();
    const invalidScopes = [
        { F01: ["src/a.ts"] },
        { F01: ["src/a.ts"], F02: ["src/b.ts"], F03: ["src/a.ts"] },
        { F01: [], F02: ["src/b.ts"] },
        { F01: [""], F02: ["src/b.ts"] },
        { F01: ["src/a.ts", "src/a.ts"], F02: ["src/b.ts"] },
        { F01: ["src/missing.ts"], F02: ["src/b.ts"] },
    ];

    for (const ruleScopes of invalidScopes) {
        expect(() => createAuditPlan(input, questions, ruleScopes)).toThrow(
            /Audit rule-manifest failed/,
        );
    }
});

test("explicit diff question scopes identify the diff core", () => {
    const input = diffInput();
    const questions = createQuestions();
    const ruleScopes = { F01: ["diff"], F02: ["diff"] };
    const plan = createAuditPlan(input, questions, ruleScopes);

    expect(plan.ruleScopes).toEqual(ruleScopes);
    expect(
        plan.obligations.map(({ scopeId, ruleId }) => [scopeId, ruleId]),
    ).toEqual([
        ["diff", "F01"],
        ["diff", "F02"],
    ]);
    expect(() =>
        createAuditPlan(input, questions, {
            F01: ["src/a.ts"],
            F02: ["diff"],
        }),
    ).toThrow(/Audit rule-manifest failed/);
});

test("request scopes reject changed content, foreign paths, and duplicate paths", () => {
    const input = projectInput([
        sourceFile("src/a.ts", "export const a = 1;\n"),
        sourceFile("src/b.ts", "export const b = 2;\n"),
    ]);
    const questions = createQuestions();
    const plan = createAuditPlan(input, questions);
    const changedContent: ReviewInput = {
        ...input,
        sourceContext: [sourceFile("src/a.ts", "tampered source")],
        changedPaths: ["src/a.ts"],
        reviewablePaths: ["src/a.ts"],
    };
    const foreignPath: ReviewInput = {
        ...input,
        sourceContext: [sourceFile("src/foreign.ts", "foreign source")],
        changedPaths: ["src/foreign.ts"],
        reviewablePaths: ["src/foreign.ts"],
    };
    const duplicatePath: ReviewInput = {
        ...input,
        sourceContext: [only(input.sourceContext), only(input.sourceContext)],
        changedPaths: ["src/a.ts", "src/a.ts"],
        reviewablePaths: ["src/a.ts", "src/a.ts"],
    };

    for (const current of [changedContent, foreignPath, duplicatePath]) {
        expect(() => obligationsForInput(plan, current, questions)).toThrow(
            /Audit request-scope failed/,
        );
    }
});

test("diff plans track context files but create obligations for the diff scope", () => {
    const input = diffInput([
        sourceFile("src/context.ts", "export const context = true;\n"),
    ]);
    const questions = createQuestions();
    const plan = createAuditPlan(input, questions);
    const obligations = obligationsForInput(plan, input, questions);

    expect(plan.snapshot.files.map(({ path, role }) => [path, role])).toEqual([
        ["src/context.ts", "context"],
    ]);
    expect(plan.snapshot.diff).toMatchObject({
        kind: "diff",
        role: "core",
        scopeId: "diff",
    });
    expect(
        plan.obligations.map(({ scopeId, ruleId }) => [scopeId, ruleId]),
    ).toEqual([
        ["diff", "F01"],
        ["diff", "F02"],
    ]);
    expect(obligations).toEqual(completeIds(plan));
});

test("diff plans require complete context while allowing an empty context", () => {
    const input = diffInput([
        sourceFile("src/context.ts", "export const context = true;\n"),
    ]);
    const questions = createQuestions();
    const plan = createAuditPlan(input, questions);
    const missingContext = { ...input, reviewablePaths: [] };

    expect(() => createAuditPlan(missingContext, questions)).toThrow(
        /Audit snapshot failed/,
    );
    expect(plan.snapshot.files[0]?.role).toBe("context");

    const emptyContext = diffInput([]);
    const emptyPlan = createAuditPlan(emptyContext, questions);
    expect(emptyPlan.snapshot.files).toEqual([]);
    expect(emptyPlan.snapshot.diff?.ranges).toEqual([
        { start: 0, end: emptyContext.diff.length },
    ]);
    expect(emptyPlan.obligations).toHaveLength(2);
});

test("range validation covers UTF-8 byte ranges, allows overlapping context, and defines empty files", () => {
    validateCoreRanges(5, [
        { start: 0, end: 2, contextStart: 0, contextEnd: 3 },
        { start: 2, end: 5, contextStart: 1, contextEnd: 5 },
    ]);
    validateCoreRanges(0, [{ start: 0, end: 0 }]);

    expect(() =>
        validateCoreRanges(5, [
            { start: 0, end: 2 },
            { start: 3, end: 5 },
        ]),
    ).toThrow(/Audit ranges failed/);
    expect(() =>
        validateCoreRanges(5, [
            { start: 0, end: 3 },
            { start: 0, end: 3 },
            { start: 3, end: 5 },
        ]),
    ).toThrow(/Audit ranges failed/);
    expect(() =>
        validateCoreRanges(0, [
            { start: 0, end: 0 },
            { start: 0, end: 0 },
        ]),
    ).toThrow(/Audit ranges failed/);
});

test("range checks return the first failure as data with its phase", () => {
    const passed = checkCoreRanges(5, [{ start: 0, end: 5 }]);
    expect(passed).toEqual({ ok: true });
    expect(Reflect.set(passed, "ok", false)).toBe(false);
    expect(checkCoreRanges(5, [{ start: 0, end: 5 }])).toEqual({ ok: true });
    expect(
        checkCoreRanges(5, [
            { start: 0, end: 2 },
            { start: 3, end: 5 },
        ]),
    ).toEqual({
        ok: false,
        phase: "ranges",
        reason: "core ranges leave source bytes uncovered.",
    });
    // Bounds are checked for every range before coverage.
    expect(
        checkCoreRanges(5, [
            { start: 0, end: 2 },
            { start: 2, end: 9 },
        ]),
    ).toEqual({
        ok: false,
        phase: "ranges",
        reason: "a core range is invalid.",
    });
});

test("plans reject truncated, unsupported, and empty audit sources without echoing source text", () => {
    const privateMarker = "PRIVATE_SOURCE_MARKER";
    const truncated = projectInput([
        sourceFile("secret.ts", privateMarker, true),
    ]);
    const unsupported = projectInput();
    unsupported.skippedUnsupported.push({
        path: "secret-link.ts",
        reason: "symbolic-link",
    });

    for (const input of [truncated, unsupported]) {
        try {
            createAuditPlan(input, createQuestions());
            throw new Error("Expected the incomplete source to be rejected.");
        } catch (error) {
            expect(error).toBeInstanceOf(Error);
            expect(String(error)).toMatch(/Audit snapshot failed/);
            expect(String(error)).not.toContain(privateMarker);
        }
    }

    expect(() => createAuditPlan(projectInput([]), createQuestions())).toThrow(
        /Audit snapshot failed/,
    );
    expect(() =>
        createAuditPlan({ ...diffInput(), diff: "" }, createQuestions()),
    ).toThrow(/Audit snapshot failed/);
});

test("a missing question batch cannot silently reduce request obligations", () => {
    const input = projectInput();
    const questions = createQuestions();
    const plan = createAuditPlan(input, questions);

    expect(() =>
        obligationsForInput(plan, input, {
            F01: questionFor(questions, "F01"),
        }),
    ).toThrow(/Audit rule-manifest failed/);
});

const expectCompleteCertificateRecord = (context: {
    plan: ReturnType<typeof createAuditPlan>;
    ids: string[];
    requests: ReturnType<typeof evidenceFor>[];
    resultRecords: ReturnType<typeof aggregatedResultsFor>;
    certificate: ReturnType<typeof createAuditCertificate>;
}) => {
    const { plan, ids, requests, resultRecords, certificate } = context;
    expect(certificate).toMatchObject({
        snapshotHash: plan.snapshotHash,
        ruleManifestHash: plan.ruleManifestHash,
        auditPlanHash: plan.auditPlanHash,
        snapshot: plan.snapshot,
        obligations: plan.obligations,
        aggregatedResults: resultRecords,
        evaluationStatus: "complete",
        aggregationStatus: "complete",
        usageBreakdown: {
            evaluation: { requests: 2, input_tokens: 24, output_tokens: 8 },
            integrity: {
                requests: 2,
                input_tokens: 15,
                output_tokens: 4,
                unknownUsageRequests: 1,
            },
        },
        statuses: ids.map((id) => ({
            id,
            evaluation: "complete",
            aggregation: "complete",
        })),
        requests,
    });
    expect(certificate.rules).toEqual(
        plan.rules.map(({ id, version, applicability, ruleHash }) => ({
            id,
            version,
            applicability,
            ruleHash,
        })),
    );
    expect(certificate.evaluated).toEqual([...ids].sort());
    expect(certificate.aggregated).toEqual([...ids].sort());
    expect(certificate.aggregatedResults).toEqual(resultRecords);
    expect(certificate.aggregationHash).toMatch(/^[0-9a-f]{64}$/);
    expectCertificateEvidence({
        plan,
        ids,
        requests,
        resultRecords,
        certificate,
    });
};

const expectCertificateEvidence = (context: {
    plan: ReturnType<typeof createAuditPlan>;
    ids: string[];
    requests: ReturnType<typeof evidenceFor>[];
    resultRecords: ReturnType<typeof aggregatedResultsFor>;
    certificate: ReturnType<typeof createAuditCertificate>;
}) => {
    const { plan, ids, requests, resultRecords, certificate } = context;
    expect(() =>
        createAuditCertificate(plan, {
            evaluated: ids,
            aggregated: ids,
            requests: [
                {
                    ...evidenceFor(ids, [
                        {
                            stage: "actual",
                            kind: "evaluation",
                            inputTokens: 12,
                            outputTokens: 4,
                        },
                        { stage: "actual-1", status: 413 },
                    ]),
                    method: "cloudflare-clef-usage-plateau-v1",
                },
            ],
            aggregatedResults: resultRecords,
        }),
    ).toThrow(/Audit request-evidence failed/);
    const reorderedCertificate = createAuditCertificate(plan, {
        evaluated: ids,
        aggregated: ids,
        requests: requests,
        aggregatedResults: resultRecords,
    });
    expect(reorderedCertificate.aggregationHash).toBe(
        certificate.aggregationHash,
    );
    const changedResultRecords = resultRecords.map((record, index) =>
        index === 0 ? { ...record, probability: 0.25 } : record,
    );
    const changedResultCertificate = createAuditCertificate(plan, {
        evaluated: ids,
        aggregated: ids,
        requests: requests,
        aggregatedResults: changedResultRecords,
    });
    expect(changedResultCertificate.aggregationHash).not.toBe(
        certificate.aggregationHash,
    );
    expect(JSON.stringify(certificate)).not.toContain("PRIVATE_SOURCE_MARKER");
    expect(JSON.stringify(certificate)).toContain("private/path.ts");
    expect(certificate.requests).not.toBe(requests);
    expect(Object.isFrozen(certificate.requests[0]?.usage)).toBe(true);
    expect(Object.isFrozen(certificate.requests[0]?.obligationIds)).toBe(true);
    expect(certificate.requests[0]?.requestHash).toBe("d".repeat(64));
    expect(certificate.requests[0]?.questionSetHash).toBe("b".repeat(64));
    expect(certificate.requests[0]?.questionSetHash).not.toBe(
        plan.ruleManifestHash,
    );
    expect(certificate.requests[1]?.questionSetHash).toBe("c".repeat(64));
};

test("a complete certificate records both exact sets and verified request evidence without source data", () => {
    const input = projectInput([
        sourceFile("private/path.ts", "PRIVATE_SOURCE_MARKER"),
    ]);
    const questions = createQuestions();
    questionFor(questions, "F01").instructions =
        "Check the first rule. PRIVATE_SOURCE_MARKER";
    const plan = createAuditPlan(input, questions);
    const ids = completeIds(plan);
    const requests = [
        evidenceFor(ids.slice(0, 1), [
            { stage: "actual-1", inputTokens: 12, outputTokens: 4 },
            { stage: "probe-only-1", inputTokens: 3, outputTokens: 0 },
        ]),
        {
            ...evidenceFor(ids.slice(1), [
                {
                    stage: "actual",
                    kind: "evaluation",
                    inputTokens: 12,
                    outputTokens: 4,
                },
                {
                    stage: "actual-final",
                    kind: "integrity",
                    inputTokens: 12,
                    outputTokens: 4,
                },
                { stage: "actual-1", kind: "integrity", status: 413 },
            ]),
            method: "cloudflare-clef-usage-plateau-v1",
            questionSetHash: "c".repeat(64),
        },
    ];
    const resultRecords = aggregatedResultsFor(ids);
    const certificate = createAuditCertificate(plan, {
        evaluated: [...ids].reverse(),
        aggregated: ids,
        requests: requests,
        aggregatedResults: [...resultRecords].reverse(),
    });

    expectCompleteCertificateRecord({
        plan,
        ids,
        requests,
        resultRecords,
        certificate,
    });
});

test("evaluation rejects a missing rule obligation, duplicate IDs, and unknown IDs", () => {
    const plan = createAuditPlan(projectInput(), createQuestions());
    const ids = completeIds(plan);
    const request = [evidenceFor(ids)];
    const invalidSets = [
        ids.slice(1),
        [...ids, only(ids)],
        [...ids, "unknown-obligation"],
    ];

    for (const evaluated of invalidSets) {
        expect(() =>
            createAuditCertificate(plan, {
                evaluated: evaluated,
                aggregated: ids,
                requests: request,
                aggregatedResults: aggregatedResultsFor(ids),
            }),
        ).toThrow(/Audit evaluation failed/);
    }

    let failure: unknown;
    try {
        createAuditCertificate(plan, {
            evaluated: ids.slice(1),
            aggregated: ids,
            requests: request,
            aggregatedResults: aggregatedResultsFor(ids),
        });
    } catch (error) {
        failure = error;
    }
    expect(failure).toBeInstanceOf(AuditIntegrityError);
    if (failure instanceof AuditIntegrityError) {
        expect(failure.phase).toBe("evaluation");
        expect(failure.message).toBe(
            "Audit evaluation failed: one or more planned obligations are missing.",
        );
    }
});

test("aggregation rejects missing, duplicate, and unknown obligation IDs", () => {
    const plan = createAuditPlan(projectInput(), createQuestions());
    const ids = completeIds(plan);
    const request = [evidenceFor(ids)];
    const invalidSets = [
        ids.slice(1),
        [...ids, only(ids)],
        [...ids, "unknown-obligation"],
    ];

    for (const aggregated of invalidSets) {
        expect(() =>
            createAuditCertificate(plan, {
                evaluated: ids,
                aggregated: aggregated,
                requests: request,
                aggregatedResults: aggregatedResultsFor(ids),
            }),
        ).toThrow(/Audit aggregation failed/);
    }
});

test("aggregated result records require exact IDs, valid probabilities, and matching statuses", () => {
    const plan = createAuditPlan(projectInput(), createQuestions());
    const ids = completeIds(plan);
    const results = aggregatedResultsFor(ids);
    const invalidResults = [
        results.slice(1),
        [...results, only(results)],
        [
            { ...only(results), obligationId: "unknown-obligation" },
            ...results.slice(1),
        ],
        results.map((result, index) =>
            index === 0 ? { ...result, probability: -0.01 } : result,
        ),
        results.map((result, index) =>
            index === 0 ? { ...result, probability: 1.01 } : result,
        ),
        results.map((result, index) =>
            index === 0 ? { ...result, probability: Number.NaN } : result,
        ),
        results.map((result, index) =>
            index === 0
                ? { ...result, probability: 0.95, status: "WARN" as const }
                : result,
        ),
    ];
    const requests = [evidenceFor(ids)];

    for (const aggregatedResults of invalidResults) {
        expect(() =>
            createAuditCertificate(plan, {
                evaluated: ids,
                aggregated: ids,
                requests: requests,
                aggregatedResults: aggregatedResults,
            }),
        ).toThrow(/Audit aggregation failed/);
    }
});

test("request evidence must have hash-shaped hashes and verified request records", () => {
    const plan = createAuditPlan(projectInput(), createQuestions());
    const ids = completeIds(plan);

    expect(() =>
        createAuditCertificate(plan, {
            evaluated: ids,
            aggregated: ids,
            requests: [],
            aggregatedResults: aggregatedResultsFor(ids),
        }),
    ).toThrow(/Audit request-evidence failed/);
    expect(() =>
        createAuditCertificate(plan, {
            evaluated: ids,
            aggregated: ids,
            requests: [{ ...evidenceFor(ids), requestHash: "not-a-hash" }],
            aggregatedResults: aggregatedResultsFor(ids),
        }),
    ).toThrow(/Audit request-evidence failed/);
    expect(() =>
        createAuditCertificate(plan, {
            evaluated: ids,
            aggregated: ids,
            requests: [{ ...evidenceFor(ids), questionSetHash: "not-a-hash" }],
            aggregatedResults: aggregatedResultsFor(ids),
        }),
    ).toThrow(/Audit request-evidence failed/);
    expect(
        createAuditCertificate(plan, {
            evaluated: ids,
            aggregated: ids,
            requests: [evidenceFor(ids)],
            aggregatedResults: aggregatedResultsFor(ids),
        }).requests[0]?.questionSetHash,
    ).toBe("b".repeat(64));
    expect(() =>
        createAuditCertificate(plan, {
            evaluated: ids,
            aggregated: ids,
            requests: [
                {
                    ...evidenceFor(ids, [
                        { stage: "calibration-overflow", status: 600 },
                    ]),
                    method: "cloudflare-clef-usage-plateau-v1",
                },
            ],
            aggregatedResults: aggregatedResultsFor(ids),
        }),
    ).toThrow(/Audit request-evidence failed/);
});

test("request evidence rejects missing, duplicate, and unknown obligation IDs", () => {
    const plan = createAuditPlan(projectInput(), createQuestions());
    const ids = completeIds(plan);
    const invalidRequests = [
        [evidenceFor(ids.slice(0, 1))],
        [evidenceFor([only(ids)]), evidenceFor(ids)],
        [evidenceFor([...ids, "unknown-obligation"])],
    ];

    for (const requests of invalidRequests) {
        expect(() =>
            createAuditCertificate(plan, {
                evaluated: ids,
                aggregated: ids,
                requests: requests,
                aggregatedResults: aggregatedResultsFor(ids),
            }),
        ).toThrow(/Audit request-evidence failed/);
    }
});

test("request evidence rejects usage totals outside the safe integer range", () => {
    const plan = createAuditPlan(projectInput(), createQuestions());
    const ids = completeIds(plan);
    const request = evidenceFor(ids, [
        {
            stage: "actual-1",
            inputTokens: Number.MAX_SAFE_INTEGER,
            outputTokens: 0,
        },
        { stage: "probe-only-1", inputTokens: 1, outputTokens: 0 },
    ]);

    expect(() =>
        createAuditCertificate(plan, {
            evaluated: ids,
            aggregated: ids,
            requests: [request],
            aggregatedResults: aggregatedResultsFor(ids),
        }),
    ).toThrow(/Audit request-evidence failed/);
});
