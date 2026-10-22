import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { sourceReaderFor } from "@/scripts/certificate-verification/checkout.ts";
import {
    type CheckoutRead,
    verifyCertificateBundle,
} from "@/scripts/certificate-verification/verify.ts";
import { collectReviewInput } from "@/src/adapters/source.ts";
import { compareStrings } from "@/src/audit/coverage/value.ts";
import { hashJson } from "@/src/audit/coverage.ts";
import {
    createMeceCertificate,
    createMecePlan,
    type MeceCertificate,
} from "@/src/audit/mece.ts";
import type { SystemOneUsageAttempt } from "@/src/audit/system-one/model.ts";
import { summarizeSystemOneUsage } from "@/src/audit/system-one-usage.ts";
import { withTemporaryRepository } from "@/test/git-test-helpers.ts";
import {
    binding,
    createInput,
    customOptions,
    customRule,
} from "@/test/mece-test-helpers.ts";
import {
    evaluateAll,
    multiFileProject,
    partitionedRules,
    projectInput,
} from "@/test/partition-test-helpers.ts";

const bundleOf = (certificates: readonly MeceCertificate[]) => {
    const body = {
        version: 1,
        kind: "noulint-mece-certificates",
        certificates,
    };
    return { ...body, bundleHash: hashJson(body) };
};

const rehash = (certificate: MeceCertificate): MeceCertificate => {
    const { certificateHash: _hash, ...body } = certificate;
    return { ...body, certificateHash: hashJson(body) };
};

const fixture = (
    usage?: readonly SystemOneUsageAttempt[],
    input = multiFileProject(),
    options?: Parameters<typeof createMecePlan>[2],
) => {
    const plan = createMecePlan(
        input,
        binding,
        options ?? {
            rules: partitionedRules,
        },
    );
    const evaluations = evaluateAll(plan, (questionId) =>
        questionId === "F01_SHARED_MUTABLE_STATE" ? 0.8 : 0.1,
    );
    const certificate = createMeceCertificate(
        plan,
        usage === undefined
            ? evaluations
            : evaluations.map((evaluation) => {
                  if (evaluation.questionState !== "answered")
                      throw new Error("Expected an answered evaluation.");
                  return {
                      ...evaluation,
                      evidence: { ...evaluation.evidence, usage },
                  };
              }),
    );
    const files = new Map(
        input.sourceContext.map(({ path, content }) => [
            path,
            Buffer.from(content, "utf8"),
        ]),
    );
    return { certificate, files, plan };
};

/** Rehashes the edited manifest and outer certificate without changing their evidence. */
const rehashManifest = (certificate: MeceCertificate) => {
    const { hash: _hash, ...body } = certificate.snapshotManifest;
    return rehash({
        ...certificate,
        snapshotManifest: { ...body, hash: hashJson(body) },
    });
};

/** Rebuilds only aggregation request references after request identities change. */
const aggregationWithRequests = (
    certificate: MeceCertificate,
    evaluations: MeceCertificate["evaluations"],
) => {
    const results = certificate.aggregation.results.map((result) => {
        const plan = certificate.partitionPlans.find(
            ({ id }) => id === result.partitionPlanId,
        );
        if (plan === undefined)
            throw new Error("Expected an aggregation partition plan.");
        const assigned =
            plan.assignments.find(
                ({ obligationId }) => obligationId === result.obligationId,
            )?.partitionIds ?? plan.partitions.map(({ id }) => id);
        const payload = plan.partitions
            .filter(({ id }) => assigned.includes(id))
            .flatMap((partition) => {
                const answer = evaluations.find(
                    (evaluation) =>
                        evaluation.obligationId === result.obligationId &&
                        evaluation.partitionId === partition.id,
                );
                return answer?.questionState === "answered"
                    ? [
                          {
                              partitionId: partition.id,
                              requestId: answer.requestId,
                              probability: answer.probability,
                              status: answer.status,
                          },
                      ]
                    : [];
            });
        return { ...result, partitionResultsHash: hashJson(payload) };
    });
    return { ...certificate.aggregation, results, hash: hashJson(results) };
};

/** Rebinds the deterministic request IDs and all evaluation/aggregation references. */
const rehashRequestRecords = (certificate: MeceCertificate) => {
    const changes = certificate.requests.map((request) => ({
        previous: request.id,
        request: {
            ...request,
            id: `request:${hashJson({
                planId: certificate.planId,
                partitionPlanId: request.partitionPlanId,
                partitionId: request.partitionId,
                obligationIds: request.obligationIds,
                contextPlanIds: request.contextPlanIds,
            })}`,
        },
    }));
    const ids = new Map(
        changes.map(({ previous, request }) => [previous, request.id]),
    );
    const evaluations = certificate.evaluations.map((evaluation) => ({
        ...evaluation,
        requestId: ids.get(evaluation.requestId) ?? evaluation.requestId,
    }));
    return rehash({
        ...certificate,
        requests: changes.map(({ request }) => request),
        evaluations,
        aggregation: aggregationWithRequests(certificate, evaluations),
    });
};

const rehashQuestionManifest = (
    certificate: MeceCertificate,
    questionDefinitions: MeceCertificate["questionDefinitions"],
) => {
    const questionManifestHash = hashJson(questionDefinitions);
    const hashes = new Map(
        questionDefinitions.map(({ id, hash }) => [id, hash]),
    );
    return rehashRequestRecords({
        ...certificate,
        questionDefinitions,
        questionManifestHash,
        integrity: { ...certificate.integrity, questionManifestHash },
        planId: `mece:${hashJson({
            snapshotHash: certificate.snapshotHash,
            ruleManifestHash: certificate.ruleManifestHash,
            questionManifestHash,
        })}`,
        evaluations: certificate.evaluations.map((evaluation) => {
            if (evaluation.questionState !== "answered")
                throw new Error("Expected an answered evaluation.");
            return {
                ...evaluation,
                evidence: {
                    ...evaluation.evidence,
                    questionHash:
                        hashes.get(evaluation.questionId) ??
                        evaluation.evidence.questionHash,
                },
            };
        }),
    });
};

/** Rebinds rule metadata so stale hashes cannot conceal a rule classification defect. */
const rehashRuleManifest = (
    certificate: MeceCertificate,
    manifest: MeceCertificate["ruleManifest"],
) => {
    const { hash: _hash, ...body } = manifest;
    const ruleManifestHash = hashJson(body);
    return rehashRequestRecords({
        ...certificate,
        ruleManifest: { ...body, hash: ruleManifestHash },
        ruleManifestHash,
        integrity: { ...certificate.integrity, ruleManifestHash },
        planId: `mece:${hashJson({
            snapshotHash: certificate.snapshotHash,
            ruleManifestHash,
            questionManifestHash: certificate.questionManifestHash,
        })}`,
    });
};

/** Rebinds edited delivery metadata so stale outer hashes cannot mask a coverage defect. */
const rehashPartitionPlan = (
    certificate: MeceCertificate,
    edited: MeceCertificate["partitionPlans"][number],
) => {
    const { id: previousId, ...body } = edited;
    const id = `partition-plan:${hashJson(body)}`;
    const results = certificate.aggregation.results.map((result) =>
        result.partitionPlanId === previousId
            ? { ...result, partitionPlanId: id }
            : result,
    );
    return rehashRequestRecords({
        ...certificate,
        partitionPlans: certificate.partitionPlans.map((plan) =>
            plan.id === previousId ? { ...body, id } : plan,
        ),
        requests: certificate.requests.map((request) =>
            request.partitionPlanId === previousId
                ? { ...request, partitionPlanId: id }
                : request,
        ),
        evaluations: certificate.evaluations.map((evaluation) =>
            evaluation.partitionPlanId === previousId
                ? { ...evaluation, partitionPlanId: id }
                : evaluation,
        ),
        aggregation: {
            ...certificate.aggregation,
            results,
            hash: hashJson(results),
        },
    });
};

/** Repairs context references and outer hashes while retaining the edited source evidence. */
const rehashContextPlans = (
    certificate: MeceCertificate,
    contexts: MeceCertificate["contextPlans"],
) => {
    const changes = contexts.map((context) => {
        const {
            id,
            budget: _budget,
            capability: _capability,
            byteCoverage: _coverage,
            ...identity
        } = context;
        return {
            previous: id,
            context: { ...context, id: `context:${hashJson(identity)}` },
        };
    });
    const ids = new Map(
        changes.map((change) => [change.previous, change.context.id]),
    );
    const rebound: MeceCertificate = {
        ...certificate,
        contextPlans: changes.map((change) => change.context),
        requests: certificate.requests.map((request) => ({
            ...request,
            contextPlanIds: request.contextPlanIds.map(
                (id) => ids.get(id) ?? id,
            ),
        })),
        evaluations: certificate.evaluations.map((evaluation) => ({
            ...evaluation,
            contextPlanId:
                ids.get(evaluation.contextPlanId) ?? evaluation.contextPlanId,
        })),
    };
    return rebound.partitionPlans.reduce(
        (current, plan) =>
            rehashPartitionPlan(current, {
                ...plan,
                contextPlanIds: plan.contextPlanIds.map(
                    (id) => ids.get(id) ?? id,
                ),
            }),
        rebound,
    );
};

/** Retains request evidence for edited answers so stale response hashes cannot mask a missing evaluation. */
const requestsForEvaluations = (
    certificate: MeceCertificate,
    evaluations: MeceCertificate["evaluations"],
) =>
    certificate.requests.map((request) => {
        const answers = evaluations.filter(
            ({ requestId }) => requestId === request.id,
        );
        return {
            ...request,
            obligationIds: request.obligationIds.filter((id) =>
                answers.some(({ obligationId }) => obligationId === id),
            ),
            contextPlanIds: request.contextPlanIds.filter((id) =>
                answers.some(({ contextPlanId }) => contextPlanId === id),
            ),
            responseHash: hashJson(
                answers
                    .flatMap((answer) =>
                        answer.questionState === "answered"
                            ? [
                                  {
                                      questionId: answer.questionId,
                                      probability: answer.probability,
                                  },
                              ]
                            : [],
                    )
                    .toSorted((left, right) =>
                        compareStrings(left.questionId, right.questionId),
                    ),
            ),
        };
    });

/** Produces a fully rebound certificate whose unanchored first obligation omits two partitions. */
const forgeFirstPartitionAssignment = (certificate: MeceCertificate) => {
    const plan = certificate.partitionPlans[0];
    const first = plan?.partitions[0];
    const obligationId = plan?.obligationIds[0];
    if (plan === undefined || first === undefined || obligationId === undefined)
        throw new Error("Expected a partitioned audit fixture.");
    const rebound = rehashPartitionPlan(certificate, {
        ...plan,
        assignments: [{ obligationId, partitionIds: [first.id] }],
    });
    const evaluations = rebound.evaluations.filter(
        (evaluation) =>
            evaluation.obligationId !== obligationId ||
            evaluation.partitionId === first.id,
    );
    const answer = evaluations.find(
        (evaluation) => evaluation.obligationId === obligationId,
    );
    if (answer?.questionState !== "answered")
        throw new Error("Expected a retained answer.");
    const partitionResults = [
        {
            partitionId: answer.partitionId,
            requestId: answer.requestId,
            probability: answer.probability,
            status: answer.status,
        },
    ];
    const results = rebound.aggregation.results.map((result) =>
        result.obligationId === obligationId
            ? {
                  ...result,
                  probability: answer.probability,
                  status: answer.status,
                  partitionCount: 1,
                  decisivePartitionIds: [first.id],
                  partitionResultsHash: hashJson(partitionResults),
              }
            : result,
    );
    return rehashRequestRecords({
        ...rebound,
        evaluations,
        requests: requestsForEvaluations(rebound, evaluations),
        aggregation: {
            ...rebound.aggregation,
            results,
            hash: hashJson(results),
        },
    });
};

/** Reads checkout files from an in-memory map; an absent path is a missing file. */
const readerFor =
    (files: ReadonlyMap<string, Uint8Array>) =>
    (path: string): CheckoutRead => {
        const bytes = files.get(path);
        return bytes === undefined
            ? { kind: "missing" }
            : { kind: "file", bytes };
    };

test("an untouched checkout verifies independently of the audit core", () => {
    const { certificate, files } = fixture();
    const result = verifyCertificateBundle(
        JSON.parse(JSON.stringify(bundleOf([certificate]))),
        readerFor(files),
    );

    expect(result).toEqual({
        status: "verified",
        certificates: [
            expect.objectContaining({
                planHash: certificate.planHash,
                snapshotHash: certificate.snapshotHash,
                sources: 5,
                obligations: 20,
                partitions: 3,
                requests: 3,
                evaluations: 60,
                readiness: "ready",
            }),
        ],
    });
});

test.each([{ version: 2 }, { kind: "other-format" }])(
    "unsupported bundle formats fail after rehashing: %j",
    (change) => {
        const { certificate, files } = fixture();
        const { bundleHash: _hash, ...body } = {
            ...bundleOf([certificate]),
            ...change,
        };
        expect(
            verifyCertificateBundle(
                { ...body, bundleHash: hashJson(body) },
                readerFor(files),
            ),
        ).toEqual({
            status: "failed",
            issues: ["bundle shape is invalid"],
        });
    },
);

test("rule manifest hashes are independently rederived and bound", () => {
    const { certificate, files } = fixture();
    const cases = [
        { ...certificate, ruleManifestHash: "0".repeat(64) },
        {
            ...certificate,
            ruleManifest: { ...certificate.ruleManifest, hash: "0".repeat(64) },
        },
        {
            ...certificate,
            integrity: {
                ...certificate.integrity,
                ruleManifestHash: "0".repeat(64),
            },
        },
    ];
    for (const forged of cases) {
        expect(
            verifyCertificateBundle(
                bundleOf([rehash(forged)]),
                readerFor(files),
            ),
        ).toMatchObject({
            status: "failed",
            issues: expect.arrayContaining(["rule manifest hash differs"]),
        });
    }
});

test("rehashed rule manifests retain exact classifications and definition hashes", () => {
    const { certificate, files } = fixture();
    const manifest = certificate.ruleManifest;
    const [first] = manifest.rules;
    if (first === undefined) throw new Error("Expected rules in the manifest.");
    const cases = [
        {
            manifest: {
                ...manifest,
                expectedRuleIds: [
                    ...manifest.expectedRuleIds,
                    "unplanned-rule",
                ],
            },
            issue: "rule IDs differ from expected rules",
        },
        {
            manifest: {
                ...manifest,
                expectedRuleIds: manifest.expectedRuleIds.map((id, index) =>
                    index === 1 ? first.id : id,
                ),
            },
            issue: "rule IDs differ from expected rules",
        },
        {
            manifest: {
                ...manifest,
                loadedRuleIds: manifest.loadedRuleIds.slice(1),
            },
            issue: "loaded rule IDs differ from enabled rules",
        },
        {
            manifest: {
                ...manifest,
                disabledRules: [
                    {
                        id: first.id,
                        version: first.version,
                        definitionHash: first.definitionHash,
                        exclusionReason: "Unexpected disabled rule.",
                    },
                ],
            },
            issue: "disabled rule records differ",
        },
        {
            manifest: {
                ...manifest,
                rules: manifest.rules.map((rule, index) =>
                    index === 0
                        ? { ...rule, definitionHash: "0".repeat(64) }
                        : rule,
                ),
            },
            issue: "rule definition hashes differ",
        },
    ];
    for (const entry of cases) {
        const forged = rehashRuleManifest(certificate, entry.manifest);
        expect(
            verifyCertificateBundle(bundleOf([forged]), readerFor(files)),
        ).toMatchObject({
            status: "failed",
            issues: expect.arrayContaining([entry.issue]),
        });
    }
});

test("an empty but internally consistent pipeline cannot omit enabled rules", () => {
    const { certificate, files } = fixture();
    const forged = rehash({
        ...certificate,
        obligations: [],
        contextPlans: [],
        partitionPlans: [],
        evaluations: [],
        requests: [],
        planned: [],
        evaluated: [],
        aggregated: [],
        statuses: [],
        usage: {
            ...certificate.usage,
            attempts: [],
            summary: summarizeSystemOneUsage([]),
        },
        aggregation: {
            ...certificate.aggregation,
            obligationIds: [],
            results: [],
            hash: hashJson([]),
        },
    });
    expect(
        verifyCertificateBundle(bundleOf([forged]), readerFor(files)),
    ).toMatchObject({
        status: "failed",
        issues: expect.arrayContaining([
            "obligations differ from enabled rule scopes",
        ]),
    });
});

test("obligation records retain the exact rule, question, scope, and applicable source", () => {
    const { certificate, files } = fixture();
    const cases = [
        certificate.obligations.slice(1),
        ...[
            { scopeId: "unknown-scope" },
            { ruleId: "unknown-rule" },
            { questionId: "unknown-question" },
            { filePath: "src/extra.ts" },
            { relationId: "extra-relation" },
        ].map((change) =>
            certificate.obligations.map((obligation, index) =>
                index === 0 ? { ...obligation, ...change } : obligation,
            ),
        ),
    ];
    for (const obligations of cases) {
        const forged = rehash({ ...certificate, obligations });
        expect(
            verifyCertificateBundle(bundleOf([forged]), readerFor(files)),
        ).toMatchObject({
            status: "failed",
            issues: expect.arrayContaining([
                "obligations differ from enabled rule scopes",
            ]),
        });
    }
});

test.each([
    customRule(),
    customRule(
        "relation",
        ["src/a.ts", "src/b.ts"],
        [
            { id: "a-b", from: "src/a.ts", to: "src/b.ts", relation: "calls" },
            { id: "b-a", from: "src/b.ts", to: "src/a.ts", relation: "calls" },
        ],
    ),
])("$scope obligations are derived from every applicable scope", (rule) => {
    const { certificate, files } = fixture(
        undefined,
        multiFileProject(2),
        customOptions(rule),
    );
    expect(certificate.obligations).toHaveLength(2);
    const forged = rehash({
        ...certificate,
        obligations: certificate.obligations.slice(1),
    });
    expect(
        verifyCertificateBundle(bundleOf([forged]), readerFor(files)),
    ).toMatchObject({
        status: "failed",
        issues: expect.arrayContaining([
            "obligations differ from enabled rule scopes",
        ]),
    });
});

test("file scope includes zero-byte sources and omits excluded paths", () => {
    const zero = projectInput([{ path: "src/empty.ts", content: "" }]);
    const included = createInput([
        {
            path: "src/included.ts",
            content: "export const x = 1;\n",
            truncated: false,
        },
    ]);
    const excluded = {
        ...included,
        changedPaths: ["src/included.ts", "src/generated.ts"],
        skippedGenerated: ["src/generated.ts"],
        diff: "diff --git a/src/included.ts b/src/included.ts\n+export const x = 1;\n",
    };
    for (const input of [zero, excluded]) {
        const { certificate, files } = fixture(
            undefined,
            input,
            customOptions(),
        );
        expect(certificate.obligations).toHaveLength(1);
        expect(
            verifyCertificateBundle(bundleOf([certificate]), readerFor(files)),
        ).toMatchObject({ status: "verified" });
    }
});

test.each([
    {
        scope: "unknown",
        emptySources: false,
        issue: "unsupported or empty obligation scope",
    },
    {
        scope: "relation",
        emptySources: false,
        issue: "unsupported or empty obligation scope",
    },
    { scope: "file", emptySources: true, issue: "has no actual sources" },
])(
    "invalid obligation scope is rejected: $scope",
    ({ scope, emptySources, issue }) => {
        const { certificate, files } = fixture();
        const forged = {
            ...certificate,
            ruleManifest: {
                ...certificate.ruleManifest,
                rules: certificate.ruleManifest.rules.map((rule) => ({
                    ...rule,
                    scope,
                })),
            },
            snapshotManifest: emptySources
                ? { ...certificate.snapshotManifest, actualSources: [] }
                : certificate.snapshotManifest,
        };
        const body = {
            version: 1,
            kind: "noulint-mece-certificates",
            certificates: [forged],
        };
        const result = verifyCertificateBundle(
            { ...body, bundleHash: hashJson(body) },
            readerFor(files),
        );
        expect(result).toMatchObject({
            status: "failed",
            issues: [expect.stringContaining(issue)],
        });
    },
);

test("no enabled rule scopes cannot establish a complete empty audit", () => {
    const { certificate, files } = fixture();
    const forged = rehash({
        ...certificate,
        obligations: [],
        ruleManifest: {
            ...certificate.ruleManifest,
            rules: certificate.ruleManifest.rules.map((rule) => ({
                ...rule,
                enabled: false,
            })),
        },
    });
    expect(
        verifyCertificateBundle(bundleOf([forged]), readerFor(files)),
    ).toMatchObject({
        status: "failed",
        issues: expect.arrayContaining([
            "obligations differ from enabled rule scopes",
        ]),
    });
});

test("ContextPlan requirements remain bound after rehashing", () => {
    const { certificate, files } = fixture();
    const contexts = certificate.contextPlans;
    const cases = [
        {
            contexts: contexts.map((context) => ({
                ...context,
                requiredSources: context.requiredSources.slice(1),
            })),
            issue: "context required sources differ",
        },
        {
            contexts: contexts.map((context) => ({
                ...context,
                sourceIds: context.sourceIds.slice(1),
            })),
            issue: "context source IDs differ",
        },
        {
            contexts: contexts.map((context) => ({
                ...context,
                missingSources: ["src/a.ts"],
            })),
            issue: "context missing sources differ",
        },
        {
            contexts: contexts.map((context) => ({
                ...context,
                ruleId: "unknown-rule",
            })),
            issue: "context identity differs",
        },
        {
            contexts: contexts.map((context) => ({
                ...context,
                dependencyRelations: [
                    {
                        id: "extra",
                        from: "src/a.ts",
                        to: "src/b.ts",
                        relation: "calls",
                    },
                ],
            })),
            issue: "context dependency relations differ",
        },
    ];
    for (const entry of cases) {
        const forged = rehashContextPlans(certificate, entry.contexts);
        expect(
            verifyCertificateBundle(bundleOf([forged]), readerFor(files)),
        ).toMatchObject({
            status: "failed",
            issues: expect.arrayContaining([
                expect.stringContaining(entry.issue),
            ]),
        });
    }
});

test("ContextPlan source evidence remains bound after rehashing", () => {
    const { certificate, files } = fixture();
    const contexts = certificate.contextPlans;
    const cases = [
        {
            contexts: contexts.map((context) => ({
                ...context,
                includedChunks: [],
            })),
            issue: "context chunks differ",
        },
        {
            contexts: contexts.map((context) => ({
                ...context,
                includedChunks: context.includedChunks.map((chunk, index) =>
                    index === 0
                        ? { ...chunk, contentHash: "0".repeat(64) }
                        : chunk,
                ),
            })),
            issue: "context chunks differ",
        },
        {
            contexts: contexts.map((context) => ({
                ...context,
                byteCoverage: {
                    ...context.byteCoverage,
                    coveredBytes: context.byteCoverage.coveredBytes + 1,
                },
            })),
            issue: "context byte coverage differs",
        },
        {
            contexts: contexts.map((context) => ({
                ...context,
                byteCoverage: { ...context.byteCoverage, complete: false },
            })),
            issue: "context byte coverage differs",
        },
    ];
    for (const entry of cases) {
        const forged = rehashContextPlans(certificate, entry.contexts);
        expect(
            verifyCertificateBundle(bundleOf([forged]), readerFor(files)),
        ).toMatchObject({
            status: "failed",
            issues: expect.arrayContaining([
                expect.stringContaining(entry.issue),
            ]),
        });
    }
});

test.each(["@target", "@all", "src/a.ts"])(
    "global source requirement %s expands within the snapshot",
    (source) => {
        const { certificate, files } = fixture(
            undefined,
            multiFileProject(2),
            customOptions(customRule("global", [source])),
        );
        expect(
            verifyCertificateBundle(bundleOf([certificate]), readerFor(files)),
        ).toMatchObject({ status: "verified" });
    },
);

test.each(["@file", "@diff", "src/unknown.ts"])(
    "invalid global project source requirement %s fails closed",
    (source) => {
        const { certificate, files } = fixture(
            undefined,
            multiFileProject(2),
            customOptions(customRule("global", ["@target"])),
        );
        const rules = certificate.ruleManifest.rules.map(
            ({ definitionHash: _hash, ...rule }) => {
                const definition = { ...rule, requiredSources: [source] };
                return { ...definition, definitionHash: hashJson(definition) };
            },
        );
        const forged = rehashRuleManifest(certificate, {
            ...certificate.ruleManifest,
            rules,
        });
        expect(
            verifyCertificateBundle(bundleOf([forged]), readerFor(files)),
        ).toMatchObject({
            status: "failed",
            issues: expect.arrayContaining([
                expect.stringContaining("context requirements are invalid"),
            ]),
        });
    },
);

test("a diff-only deletion is excluded from wildcard ContextPlan requirements", () => {
    const input = createInput();
    input.changedPaths = ["src/a.ts", "src/gone.ts"];
    input.diff += [
        "diff --git a/src/gone.ts b/src/gone.ts",
        "deleted file mode 100644",
        "index 1234567..0000000",
        "--- a/src/gone.ts",
        "+++ /dev/null",
        "",
    ].join("\n");
    const { certificate, files } = fixture(undefined, input);
    expect(certificate.contextPlans[0]?.missingSources).toEqual([]);
    expect(
        verifyCertificateBundle(bundleOf([certificate]), readerFor(files)),
    ).toMatchObject({ status: "verified" });
});

test("a rule requiring an excluded source cannot establish complete context", () => {
    const input = createInput();
    input.changedPaths.push("src/generated.ts");
    input.skippedGenerated.push("src/generated.ts");
    const { certificate, files } = fixture(
        undefined,
        input,
        customOptions(customRule("global", ["@target"])),
    );
    const rules = certificate.ruleManifest.rules.map(
        ({ definitionHash: _hash, ...rule }) => {
            const definition = {
                ...rule,
                requiredSources: ["src/generated.ts"],
            };
            return { ...definition, definitionHash: hashJson(definition) };
        },
    );
    const forged = rehashRuleManifest(certificate, {
        ...certificate.ruleManifest,
        rules,
    });
    expect(
        verifyCertificateBundle(bundleOf([forged]), readerFor(files)),
    ).toMatchObject({
        status: "failed",
        issues: expect.arrayContaining([
            expect.stringContaining("context requires missing sources"),
        ]),
    });
});

test("question manifest hashes are independently rederived and bound", () => {
    const { certificate, files } = fixture();
    const cases = [
        {
            ...certificate,
            questionDefinitions: certificate.questionDefinitions.map(
                (definition, index) =>
                    index === 0
                        ? { ...definition, hash: "0".repeat(64) }
                        : definition,
            ),
        },
        {
            ...certificate,
            integrity: {
                ...certificate.integrity,
                questionManifestHash: "0".repeat(64),
            },
        },
    ];
    for (const forged of cases) {
        expect(
            verifyCertificateBundle(
                bundleOf([rehash(forged)]),
                readerFor(files),
            ),
        ).toMatchObject({
            status: "failed",
            issues: expect.arrayContaining(["question manifest hash differs"]),
        });
    }
});

test("question definitions match enabled rule IDs after their manifest is rehashed", () => {
    const { certificate, files } = fixture();
    const definitions = certificate.questionDefinitions;
    const [first] = definitions;
    if (first === undefined) throw new Error("Expected question definitions.");
    const cases = [
        definitions.map((definition, index) =>
            index === 0
                ? { ...definition, id: "detached-question" }
                : definition,
        ),
        definitions.map((definition, index) =>
            index === 1 ? first : definition,
        ),
        definitions.slice(1),
    ];
    for (const questionDefinitions of cases) {
        const questionManifestHash = hashJson(questionDefinitions);
        const forged = rehash({
            ...certificate,
            questionDefinitions,
            questionManifestHash,
            integrity: { ...certificate.integrity, questionManifestHash },
        });
        expect(
            verifyCertificateBundle(bundleOf([forged]), readerFor(files)),
        ).toMatchObject({
            status: "failed",
            issues: expect.arrayContaining([
                "question definition IDs differ from enabled rule questions",
            ]),
        });
    }
});

test("a rehashed question manifest remains bound to the plan identity", () => {
    const { certificate, files } = fixture();
    const questionDefinitions = certificate.questionDefinitions.map(
        (definition, index) =>
            index === 0 ? { ...definition, hash: "0".repeat(64) } : definition,
    );
    const questionManifestHash = hashJson(questionDefinitions);
    const forged = rehash({
        ...certificate,
        questionDefinitions,
        questionManifestHash,
        integrity: { ...certificate.integrity, questionManifestHash },
    });
    expect(
        verifyCertificateBundle(bundleOf([forged]), readerFor(files)),
    ).toMatchObject({
        status: "failed",
        issues: expect.arrayContaining([
            "certificate identity bindings differ",
        ]),
    });
});

test.each([
    { id: "unknown-parent-rule", version: 1 },
    { id: "test-rule", version: 2 },
])("rehashed question lineage %j must match its enabled rule", (parentRule) => {
    const { certificate, files } = fixture(
        undefined,
        multiFileProject(),
        customOptions(),
    );
    const questionDefinitions = certificate.questionDefinitions.map(
        (definition) => ({
            ...definition,
            parentRule,
        }),
    );
    const forged = rehashQuestionManifest(certificate, questionDefinitions);
    expect(
        verifyCertificateBundle(bundleOf([forged]), readerFor(files)),
    ).toEqual({
        status: "failed",
        issues: ["question test-rule parent rule binding differs"],
    });
});

test("unsupported question versions fail after question evidence is rehashed", () => {
    const options = customOptions();
    const { certificate, files } = fixture(
        undefined,
        multiFileProject(),
        options,
    );
    const questionDefinitions = certificate.questionDefinitions.map(
        (definition) => ({
            ...definition,
            version: 7,
            hash: hashJson({
                id: definition.id,
                version: 7,
                question: options.questions[definition.id],
            }),
        }),
    );
    const forged = rehashQuestionManifest(certificate, questionDefinitions);
    expect(
        verifyCertificateBundle(bundleOf([forged]), readerFor(files)),
    ).toEqual({
        status: "failed",
        issues: ["question test-rule version is unsupported"],
    });
});

test("derived questions bind the parent rule version without requiring a parent manifest entry", () => {
    const rule = { ...customRule(), parentRuleId: "parent-rule", version: 7 };
    const { certificate, files } = fixture(
        undefined,
        multiFileProject(),
        customOptions(rule),
    );
    expect(certificate.questionDefinitions).toMatchObject([
        {
            id: "test-rule",
            version: 1,
            parentRule: { id: "parent-rule", version: 7 },
        },
    ]);
    expect(
        verifyCertificateBundle(bundleOf([certificate]), readerFor(files)),
    ).toMatchObject({ status: "verified" });
});

test("disabled rules need no question definition in a custom file-scope audit", () => {
    const options = customOptions();
    const { certificate, files } = fixture(undefined, multiFileProject(), {
        ...options,
        rules: [
            ...options.rules,
            {
                ...customRule(),
                id: "disabled-rule",
                questionId: "disabled-question",
                parentRuleId: "disabled-rule",
                enabled: false,
                exclusionReason: "Not applicable to this review.",
            },
        ],
    });
    expect(certificate.ruleManifest.rules).toHaveLength(2);
    expect(certificate.questionDefinitions).toHaveLength(1);
    expect(
        verifyCertificateBundle(bundleOf([certificate]), readerFor(files)),
    ).toMatchObject({ status: "verified" });
});

test("removing a source cannot conceal changed checkout bytes after rehashing", () => {
    const { certificate, files } = fixture();
    const changed = new Map(files);
    changed.set("src/a.ts", Buffer.from("changed after audit\n"));
    const forged = rehashManifest({
        ...certificate,
        snapshotManifest: {
            ...certificate.snapshotManifest,
            actualSources: certificate.snapshotManifest.actualSources.filter(
                ({ path }) => path !== "src/a.ts",
            ),
        },
    });

    expect(
        verifyCertificateBundle(bundleOf([forged]), readerFor(changed)),
    ).toMatchObject({
        status: "failed",
        issues: expect.arrayContaining([
            "source classifications differ from expected sources",
            expect.stringContaining("has no verified source bytes"),
        ]),
    });
});

test("source identities and classifications stay bound after manifest rehashing", () => {
    const { certificate, files } = fixture();
    const manifest = certificate.snapshotManifest;
    const cases = [
        {
            manifest: {
                ...manifest,
                actualSources: [
                    ...manifest.actualSources,
                    ...manifest.actualSources,
                ],
            },
            issue: "source classifications differ from expected sources",
        },
        {
            manifest: {
                ...manifest,
                exclusions: [
                    { path: "src/a.ts", reason: "generated" as const },
                ],
            },
            issue: "source classifications differ from expected sources",
        },
        {
            manifest: { ...manifest, changedPaths: ["not-planned.ts"] },
            issue: "changed source paths are invalid",
        },
        {
            manifest: {
                ...manifest,
                actualSources: manifest.actualSources.map((source) => ({
                    ...source,
                    id: `other:${source.path}`,
                })),
            },
            issue: "source IDs do not match their paths",
        },
    ];
    for (const entry of cases) {
        const forged = rehashManifest({
            ...certificate,
            snapshotManifest: entry.manifest,
        });
        expect(
            verifyCertificateBundle(bundleOf([forged]), readerFor(files)),
        ).toMatchObject({
            status: "failed",
            issues: expect.arrayContaining([entry.issue]),
        });
    }
});

test("attached snapshots bind source files, exclusions, and metadata hashes", () =>
    withTemporaryRepository((cwd) => {
        writeFileSync(join(cwd, ".gitignore"), "ignored.ts\n");
        writeFileSync(join(cwd, "ignored.ts"), "export const ignored = 1;\n");
        const { certificate, files } = fixture(
            undefined,
            collectReviewInput(cwd, "project", { completeContext: true }),
        );
        const manifest = certificate.snapshotManifest;
        const snapshot = manifest.snapshot;
        if (snapshot === null || snapshot === undefined)
            throw new Error("Expected an attached snapshot.");
        expect(
            verifyCertificateBundle(bundleOf([certificate]), readerFor(files)),
        ).toMatchObject({ status: "verified" });
        const cases = [
            {
                snapshot: { ...snapshot, files: snapshot.files.slice(1) },
                issue: "snapshot file paths differ from actual sources",
            },
            {
                snapshot: { ...snapshot, exclusions: [] },
                issue: "snapshot exclusions differ from source classifications",
            },
            {
                snapshot: {
                    ...snapshot,
                    files: snapshot.files.map((file) => ({
                        ...file,
                        contentHash: "0".repeat(64),
                    })),
                },
                issue: "snapshot file hashes differ from actual sources",
            },
            {
                snapshot: { ...snapshot, directories: [] },
                issue: "snapshot metadata hash differs",
            },
        ];
        for (const entry of cases) {
            const forged = rehashManifest({
                ...certificate,
                snapshotManifest: { ...manifest, snapshot: entry.snapshot },
            });
            expect(
                verifyCertificateBundle(bundleOf([forged]), readerFor(files)),
            ).toMatchObject({
                status: "failed",
                issues: expect.arrayContaining([entry.issue]),
            });
        }
    }));

test("source manifest and independent universe hashes are re-derived", () => {
    const { certificate, files } = fixture();
    expect(
        verifyCertificateBundle(
            bundleOf([
                rehash({
                    ...certificate,
                    snapshotManifest: {
                        ...certificate.snapshotManifest,
                        hash: "0".repeat(64),
                    },
                }),
            ]),
            readerFor(files),
        ),
    ).toMatchObject({
        status: "failed",
        issues: expect.arrayContaining(["source manifest hash differs"]),
    });
    const snapshotHash = "0".repeat(64);
    const forged = rehashManifest({
        ...certificate,
        snapshotHash,
        integrity: { ...certificate.integrity, snapshotHash },
        snapshotManifest: { ...certificate.snapshotManifest, snapshotHash },
    });
    expect(
        verifyCertificateBundle(bundleOf([forged]), readerFor(files)),
    ).toMatchObject({
        status: "failed",
        issues: expect.arrayContaining(["source universe hash differs"]),
    });
});

test.each([1, 5])(
    "change audits with %i files verify whole diff chunks without checkout diff bytes",
    (count) => {
        const { certificate, files } = fixture(
            undefined,
            createInput(multiFileProject(count).sourceContext),
        );
        expect(
            verifyCertificateBundle(bundleOf([certificate]), readerFor(files)),
        ).toMatchObject({ status: "verified" });
        const diff = certificate.snapshotManifest.diff;
        if (diff === null) throw new Error("Expected a diff target.");
        const forged = rehashManifest({
            ...certificate,
            snapshotManifest: {
                ...certificate.snapshotManifest,
                diff: { ...diff, byteLength: diff.byteLength + 1 },
            },
        });
        expect(
            verifyCertificateBundle(bundleOf([forged]), readerFor(files)),
        ).toMatchObject({
            status: "failed",
            issues: expect.arrayContaining([
                expect.stringContaining("diff chunk is not the whole diff"),
            ]),
        });
    },
);

test("partition identity remains bound after every reference is renamed", () => {
    const { certificate, files } = fixture(
        undefined,
        multiFileProject(1),
        customOptions(),
    );
    const [plan] = certificate.partitionPlans;
    if (plan === undefined) throw new Error("Expected a partition plan.");
    expect(plan.partitions).toHaveLength(1);
    const renamed = `partition:${"0".repeat(64)}`;
    const requests = certificate.requests.map((request) => ({
        ...request,
        partitionId: renamed,
    }));
    const evaluations = certificate.evaluations.map((evaluation) => ({
        ...evaluation,
        partitionId: renamed,
    }));
    const results = certificate.aggregation.results.map((result) => ({
        ...result,
        decisivePartitionIds: [renamed],
    }));
    const rebound = {
        ...certificate,
        requests,
        evaluations,
        aggregation: { ...certificate.aggregation, results },
    };
    const forged = rehashPartitionPlan(rebound, {
        ...plan,
        partitions: plan.partitions.map((partition) => ({
            ...partition,
            id: renamed,
        })),
        assignments: plan.assignments.map((assignment) => ({
            ...assignment,
            partitionIds: [renamed],
        })),
    });
    expect(
        verifyCertificateBundle(bundleOf([forged]), readerFor(files)),
    ).toEqual({
        status: "failed",
        issues: [
            `partition plan ${forged.partitionPlans[0]?.id} partition 0 ID does not bind its contents`,
        ],
    });
});

test.each([
    { method: "whole-context", evaluationScope: "whole-context" },
    { evaluationScope: "whole-context" },
    { contextPolicy: "whole-context" },
    { scopeId: "unknown-scope" },
    { admitted: false },
    { reasons: ["unresolved-admission"] },
    { sizingQuestionIds: [] },
    { sizingQuestionIds: ["unknown-question"] },
] satisfies readonly Partial<MeceCertificate["partitionPlans"][number]>[])(
    "partition delivery rejects inconsistent metadata after rehashing: %j",
    (change) => {
        const { certificate, files } = fixture();
        const [plan] = certificate.partitionPlans;
        if (plan === undefined) throw new Error("Expected a partition plan.");
        expect(plan.partitions.length).toBeGreaterThan(1);
        const forged = rehashPartitionPlan(certificate, { ...plan, ...change });
        expect(
            verifyCertificateBundle(bundleOf([forged]), readerFor(files)),
        ).toMatchObject({
            status: "failed",
            issues: expect.arrayContaining([
                expect.stringContaining("partition delivery differs"),
            ]),
        });
    },
);

test.each([
    { admitted: true, reasons: ["input-byte-budget"] },
    { admitted: false, reasons: [] },
    { admitted: false, reasons: ["unsupported-question-type"] },
])(
    "packed delivery requires budget-only context failures: %j",
    (capability) => {
        const { certificate, files } = fixture();
        const forged = rehash({
            ...certificate,
            contextPlans: certificate.contextPlans.map((context) => ({
                ...context,
                capability: { ...context.capability, ...capability },
            })),
        });
        expect(
            verifyCertificateBundle(bundleOf([forged]), readerFor(files)),
        ).toMatchObject({
            status: "failed",
            issues: expect.arrayContaining([
                expect.stringContaining("partition delivery differs"),
            ]),
        });
    },
);

test.each(["whole-context", "source-partitions"] as const)(
    "an admitted whole context preserves the rule's %s policy",
    (contextPolicy) => {
        const { certificate, files } = fixture(
            undefined,
            multiFileProject(1),
            customOptions({
                ...customRule("global", ["@target"]),
                contextPolicy,
            }),
        );
        expect(certificate.partitionPlans[0]).toMatchObject({
            method: "whole-context",
            evaluationScope: "whole-context",
            contextPolicy,
            admitted: true,
            reasons: [],
        });
        expect(
            verifyCertificateBundle(bundleOf([certificate]), readerFor(files)),
        ).toMatchObject({ status: "verified" });
    },
);

test.each(["state", "sizing", "scope"] as const)(
    "whole delivery preserves its context contract: %s",
    (field) => {
        const { certificate, files } = fixture(undefined, multiFileProject(1));
        const [plan] = certificate.partitionPlans;
        if (plan === undefined) throw new Error("Expected a partition plan.");
        expect(plan.method).toBe("whole-context");
        const forged = rehashPartitionPlan(certificate, {
            ...plan,
            evaluationScope:
                field === "scope" ? "partition-local" : plan.evaluationScope,
            sizingQuestionIds:
                field === "sizing" ? ["F01_SHARED_MUTABLE_STATE"] : [],
            partitions: plan.partitions.map((partition) => ({
                ...partition,
                stateHash:
                    field === "state" ? "0".repeat(64) : partition.stateHash,
            })),
        });
        expect(
            verifyCertificateBundle(bundleOf([forged]), readerFor(files)),
        ).toMatchObject({
            status: "failed",
            issues: expect.arrayContaining([
                expect.stringContaining("partition delivery differs"),
            ]),
        });
    },
);

test.each(["whole-context", "source-unit-packing"] as const)(
    "delivery binds the original contexts' shared state: %s",
    (method) => {
        const { certificate, files } = fixture(
            undefined,
            multiFileProject(method === "whole-context" ? 1 : 5),
        );
        const contexts = certificate.contextPlans.map((context, index) =>
            index === 0 ? { ...context, stateHash: "0".repeat(64) } : context,
        );
        const forged = rehashContextPlans(certificate, contexts);
        expect(
            verifyCertificateBundle(bundleOf([forged]), readerFor(files)),
        ).toMatchObject({
            status: "failed",
            issues: expect.arrayContaining([
                expect.stringContaining("partition delivery differs"),
            ]),
        });
    },
);

test("whole delivery cannot certify a rejected context", () => {
    const { certificate, files } = fixture(undefined, multiFileProject(1));
    const forged = rehash({
        ...certificate,
        contextPlans: certificate.contextPlans.map((context) => ({
            ...context,
            capability: {
                ...context.capability,
                admitted: false,
                reasons: ["input-byte-budget"],
            },
        })),
    });
    expect(
        verifyCertificateBundle(bundleOf([forged]), readerFor(files)),
    ).toMatchObject({
        status: "failed",
        issues: expect.arrayContaining([
            expect.stringContaining("partition delivery differs"),
        ]),
    });
});

test.each(["whole", "packed", "reasons"] as const)(
    "delivery admission agrees with its recorded budget: %s",
    (mode) => {
        const { certificate, files } = fixture(
            undefined,
            multiFileProject(mode === "whole" ? 1 : 5),
        );
        const forged = rehash({
            ...certificate,
            contextPlans: certificate.contextPlans.map((context) => ({
                ...context,
                budget: {
                    ...context.budget,
                    admitted:
                        mode === "reasons"
                            ? context.budget.admitted
                            : !context.budget.admitted,
                    reasons:
                        mode === "reasons" || context.budget.admitted
                            ? ["body-limit"]
                            : [],
                },
            })),
        });
        expect(
            verifyCertificateBundle(bundleOf([forged]), readerFor(files)),
        ).toMatchObject({
            status: "failed",
            issues: expect.arrayContaining([
                expect.stringContaining("partition delivery differs"),
            ]),
        });
    },
);

test("unanchored assignments cannot omit blocking evaluations after all evidence is rebound", () => {
    const { plan, files } = fixture();
    const first = plan.partitionPlans[0]?.partitions[0];
    if (first === undefined) throw new Error("Expected a partition.");
    const certificate = createMeceCertificate(
        plan,
        evaluateAll(plan, (id, request) =>
            id === "F01_SHARED_MUTABLE_STATE" &&
            request.partitionId !== first.id
                ? 0.95
                : 0.1,
        ),
    );
    expect(certificate.partitionPlans[0]?.assignments).toEqual([]);
    expect(certificate.aggregation.results[0]?.status).toBe("BLOCK");
    expect(
        verifyCertificateBundle(bundleOf([certificate]), readerFor(files)),
    ).toMatchObject({ status: "verified" });
    const forged = forgeFirstPartitionAssignment(certificate);
    expect(forged.evaluations).toHaveLength(certificate.evaluations.length - 2);
    expect(forged.aggregation.results[0]?.status).toBe("PASS");
    expect(
        verifyCertificateBundle(bundleOf([forged]), readerFor(files)),
    ).toMatchObject({
        status: "failed",
        issues: [expect.stringContaining("partition assignments differ")],
    });
});

test.each([
    { anchors: [{ path: "src/a.ts", startLine: 1, endLine: 1 }], count: 1 },
    {
        anchors: [
            { path: "src/a.ts", startLine: 1, endLine: 1 },
            { path: "src/e.ts", startLine: 1, endLine: 2 },
        ],
        count: 2,
    },
    {
        anchors: [{ path: "src/deleted.ts", startLine: 1, endLine: 3 }],
        count: 3,
    },
])(
    "anchor assignments preserve inclusive overlap and missing-path fallback: %j",
    ({ anchors, count }) => {
        const { certificate, files } = fixture(
            undefined,
            multiFileProject(),
            customOptions({
                ...customRule("global", ["@target"]),
                contextPolicy: "source-partitions",
                contextAnchors: anchors,
            }),
        );
        expect(
            certificate.partitionPlans[0]?.assignments[0]?.partitionIds,
        ).toHaveLength(count);
        expect(
            verifyCertificateBundle(bundleOf([certificate]), readerFor(files)),
        ).toMatchObject({ status: "verified" });
    },
);

test.each([
    { contextAnchors: [] },
    { contextAnchors: [{ path: " ", startLine: 1, endLine: 1 }] },
    { contextAnchors: [{ path: "src/a.ts", startLine: 0, endLine: 1 }] },
    { contextAnchors: [{ path: "src/a.ts", startLine: 1.5, endLine: 2 }] },
    { contextAnchors: [{ path: "src/a.ts", startLine: 2, endLine: 1 }] },
    { contextPolicy: "whole-context" },
] satisfies readonly Partial<
    MeceCertificate["ruleManifest"]["rules"][number]
>[])(
    "invalid anchor definitions cannot redefine assignments after rehashing: %j",
    (change) => {
        const { certificate, files } = fixture(
            undefined,
            multiFileProject(),
            customOptions({
                ...customRule("global", ["@target"]),
                contextPolicy: "source-partitions",
                contextAnchors: [
                    { path: "src/a.ts", startLine: 1, endLine: 1 },
                ],
            }),
        );
        const rules = certificate.ruleManifest.rules.map(
            ({ definitionHash: _hash, ...rule }) => {
                const definition = { ...rule, ...change };
                return { ...definition, definitionHash: hashJson(definition) };
            },
        );
        const forged = rehashRuleManifest(certificate, {
            ...certificate.ruleManifest,
            rules,
        });
        expect(
            verifyCertificateBundle(bundleOf([forged]), readerFor(files)),
        ).toMatchObject({
            status: "failed",
            issues: expect.arrayContaining([
                "rule context anchors are invalid",
            ]),
        });
    },
);

test("an anchor on a zero-byte source falls back to every partition", () => {
    const input = projectInput([
        ...multiFileProject().sourceContext,
        { path: "src/empty.ts", content: "" },
    ]);
    const { certificate, files } = fixture(
        undefined,
        input,
        customOptions({
            ...customRule("global", ["@target"]),
            contextPolicy: "source-partitions",
            contextAnchors: [
                { path: "src/empty.ts", startLine: 1, endLine: 1 },
            ],
        }),
    );
    const plan = certificate.partitionPlans[0];
    expect(plan?.assignments[0]?.partitionIds).toEqual(
        plan?.partitions.map(({ id }) => id),
    );
    expect(
        verifyCertificateBundle(bundleOf([certificate]), readerFor(files)),
    ).toMatchObject({ status: "verified" });
});

test.each([
    { text: "", lines: 0 },
    { text: "one", lines: 1 },
    { text: "one\n", lines: 1 },
    { text: "one\r\n", lines: 1 },
    { text: "one\r", lines: 1 },
    { text: "一\r\n二\r三\n四", lines: 4 },
])(
    "source line spans preserve empty, unterminated, UTF-8 and newline cases: %j",
    ({ text, lines }) => {
        const { certificate, files } = fixture(
            undefined,
            projectInput([{ path: "src/a.ts", content: text }]),
            customOptions(),
        );
        expect(
            certificate.partitionPlans[0]?.partitions[0]?.chunks[0],
        ).toMatchObject({
            startLine: lines === 0 ? 0 : 1,
            endLine: lines,
        });
        expect(
            verifyCertificateBundle(bundleOf([certificate]), readerFor(files)),
        ).toMatchObject({ status: "verified" });
    },
);

test.each(["path", "endLine"] as const)(
    "chunk %s cannot redefine an anchor location after rehashing",
    (field) => {
        const { certificate, files } = fixture();
        const [plan] = certificate.partitionPlans;
        if (plan === undefined) throw new Error("Expected a partition plan.");
        const forged = rehashPartitionPlan(certificate, {
            ...plan,
            partitions: plan.partitions.map((partition) => ({
                ...partition,
                chunks: partition.chunks.map((chunk) => ({
                    ...chunk,
                    path: field === "path" ? "src/other.ts" : chunk.path,
                    endLine:
                        field === "endLine" ? chunk.endLine + 1 : chunk.endLine,
                })),
            })),
        });
        expect(
            verifyCertificateBundle(bundleOf([forged]), readerFor(files)),
        ).toMatchObject({
            status: "failed",
            issues: expect.arrayContaining([
                expect.stringContaining(
                    `${field === "path" ? "path" : "line"} differs`,
                ),
            ]),
        });
    },
);

test("partition coverage binds source metadata, chunk IDs, and context identities", () => {
    const { certificate, files } = fixture();
    const [plan] = certificate.partitionPlans;
    if (plan === undefined) throw new Error("Expected a partition plan.");
    const cases = [
        {
            plan: {
                ...plan,
                coverage: plan.coverage.map((covered) => ({
                    ...covered,
                    contentHash: "0".repeat(64),
                })),
            },
            issue: "coverage source metadata differs",
        },
        {
            plan: {
                ...plan,
                coverage: plan.coverage.map((covered) => ({
                    ...covered,
                    byteLength: Math.floor(covered.byteLength / 2),
                })),
            },
            issue: "coverage source metadata differs",
        },
        {
            plan: {
                ...plan,
                coverage: plan.coverage.map((covered) => ({
                    ...covered,
                    chunkIds: [],
                })),
            },
            issue: "coverage chunk IDs differ",
        },
        {
            plan: {
                ...plan,
                coverage: plan.coverage.map((covered) => ({
                    ...covered,
                    mode: "pinned" as const,
                })),
            },
            issue: "coverage mode differs",
        },
        {
            plan: { ...plan, contextPlanIds: plan.contextPlanIds.slice(1) },
            issue: "partition context IDs differ from its obligations",
        },
    ];
    for (const entry of cases) {
        const forged = rehashPartitionPlan(certificate, entry.plan);
        expect(
            verifyCertificateBundle(bundleOf([forged]), readerFor(files)),
        ).toMatchObject({
            status: "failed",
            issues: expect.arrayContaining([
                expect.stringContaining(entry.issue),
            ]),
        });
    }
});

test("partition source sets must agree with every linked context plan", () => {
    const { certificate, files } = fixture();
    for (const changeAll of [false, true]) {
        const forged = rehash({
            ...certificate,
            contextPlans: certificate.contextPlans.map((context, index) =>
                changeAll || index === 0
                    ? { ...context, sourceIds: context.sourceIds.slice(1) }
                    : context,
            ),
        });
        expect(
            verifyCertificateBundle(bundleOf([forged]), readerFor(files)),
        ).toMatchObject({
            status: "failed",
            issues: expect.arrayContaining([
                expect.stringContaining(
                    changeAll
                        ? "coverage sources differ from its contexts"
                        : "partition contexts require different source sets",
                ),
            ]),
        });
    }
});

test("a duplicate context cannot replace a missing planned context", () => {
    const { certificate, files } = fixture();
    const [first] = certificate.contextPlans;
    if (first === undefined) throw new Error("Expected a context plan.");
    const forged = rehash({
        ...certificate,
        contextPlans: certificate.contextPlans.map((context, index) =>
            index === 1 ? first : context,
        ),
    });
    expect(
        verifyCertificateBundle(bundleOf([forged]), readerFor(files)),
    ).toMatchObject({
        status: "failed",
        issues: expect.arrayContaining([
            "context plans obligations differ from the planned set",
        ]),
    });
});

test("source classification rejects a duplicate replacing a missing source", () => {
    const { certificate, files } = fixture();
    const sources = certificate.snapshotManifest.actualSources;
    const [first] = sources;
    if (first === undefined) throw new Error("Expected an actual source.");
    const forged = rehashManifest({
        ...certificate,
        snapshotManifest: {
            ...certificate.snapshotManifest,
            actualSources: sources.map((source, index) =>
                index === 1 ? first : source,
            ),
        },
    });
    expect(
        verifyCertificateBundle(bundleOf([forged]), readerFor(files)),
    ).toMatchObject({
        status: "failed",
        issues: expect.arrayContaining([
            "source classifications differ from expected sources",
        ]),
    });
});

test("file-scope coverage may use a strict subset of the source manifest", () => {
    const { certificate, files } = fixture(
        undefined,
        multiFileProject(),
        customOptions(),
    );
    expect(certificate.partitionPlans).toHaveLength(5);
    expect(
        certificate.partitionPlans.every(
            ({ coverage }) => coverage.length === 1,
        ),
    ).toBe(true);
    expect(
        verifyCertificateBundle(bundleOf([certificate]), readerFor(files)),
    ).toMatchObject({ status: "verified" });
});

test("requests bind exactly their obligations' context plans", () => {
    const { certificate, files } = fixture();
    const [request] = certificate.requests;
    const firstId = request?.contextPlanIds[0];
    if (request === undefined || firstId === undefined)
        throw new Error("Expected a request with context plans.");
    const cases = [
        ["unknown-forged-reference"],
        request.contextPlanIds.slice(1),
        [firstId, firstId, ...request.contextPlanIds.slice(2)],
    ];
    for (const contextPlanIds of cases) {
        const forged = rehash({
            ...certificate,
            requests: certificate.requests.map((entry, index) =>
                index === 0 ? { ...entry, contextPlanIds } : entry,
            ),
        });
        expect(
            verifyCertificateBundle(bundleOf([forged]), readerFor(files)),
        ).toMatchObject({
            status: "failed",
            issues: expect.arrayContaining([
                `request ${request.id} context plans differ from its obligations`,
            ]),
        });
    }
});

test("evaluations bind their partition plan and own obligation's context plan", () => {
    const { certificate, files } = fixture();
    const [first] = certificate.evaluations;
    const other = certificate.evaluations.find(
        (entry) => entry.obligationId !== first?.obligationId,
    );
    if (first === undefined || other === undefined)
        throw new Error("Expected evaluations for different obligations.");
    const cases = [
        { ...first, partitionPlanId: "unknown-forged-reference" },
        { ...first, contextPlanId: "unknown-forged-reference" },
        { ...first, contextPlanId: other.contextPlanId },
    ];
    for (const evaluation of cases) {
        const forged = rehash({
            ...certificate,
            evaluations: certificate.evaluations.map((entry, index) =>
                index === 0 ? evaluation : entry,
            ),
        });
        expect(
            verifyCertificateBundle(bundleOf([forged]), readerFor(files)),
        ).toMatchObject({
            status: "failed",
            issues: expect.arrayContaining([
                `evaluation ${first.obligationId} in ${first.partitionId} is invalid or unbound`,
            ]),
        });
    }
});

test.each(["request", "state", "questions"] as const)(
    "evaluation %s hash retains its request correlation after rehashing",
    (field) => {
        const { certificate, files } = fixture();
        const first = certificate.evaluations[0];
        const other = certificate.partitionPlans[0]?.partitions.find(
            ({ id }) => id !== first?.partitionId,
        );
        if (first === undefined || other === undefined)
            throw new Error("Expected distinct partition states.");
        const value = field === "state" ? other.stateHash : "0".repeat(64);
        expect(value).not.toBe(first.evidence.hashes[field]);
        const forged = rehash({
            ...certificate,
            evaluations: certificate.evaluations.map((evaluation, index) =>
                index === 0 && evaluation.questionState === "answered"
                    ? {
                          ...evaluation,
                          evidence: {
                              ...evaluation.evidence,
                              hashes: {
                                  ...evaluation.evidence.hashes,
                                  [field]: value,
                              },
                          },
                      }
                    : evaluation,
            ),
        });
        expect(
            verifyCertificateBundle(bundleOf([forged]), readerFor(files)),
        ).toMatchObject({
            status: "failed",
            issues: expect.arrayContaining([
                expect.stringContaining("is invalid or unbound"),
            ]),
        });
    },
);

test.each(["", "invalid-hash", null, 42] as const)(
    "matching request hash copies still require a canonical SHA-256 value: %j",
    (value) => {
        const { certificate, files } = fixture();
        const { certificateHash: _hash, ...original } = certificate;
        const request = certificate.requests[0];
        if (request === undefined) throw new Error("Expected a request.");
        const edited = {
            ...original,
            requests: certificate.requests.map((entry) =>
                entry.id === request.id
                    ? { ...entry, requestHash: value }
                    : entry,
            ),
            evaluations: certificate.evaluations.map((evaluation) =>
                evaluation.requestId === request.id &&
                evaluation.questionState === "answered"
                    ? {
                          ...evaluation,
                          evidence: {
                              ...evaluation.evidence,
                              hashes: {
                                  ...evaluation.evidence.hashes,
                                  request: value,
                              },
                          },
                      }
                    : evaluation,
            ),
        };
        const body = {
            version: 1,
            kind: "noulint-mece-certificates",
            certificates: [{ ...edited, certificateHash: hashJson(edited) }],
        };
        expect(
            verifyCertificateBundle(
                { ...body, bundleHash: hashJson(body) },
                readerFor(files),
            ),
        ).toMatchObject({
            status: "failed",
            issues: expect.arrayContaining([
                expect.stringContaining("is invalid or unbound"),
            ]),
        });
    },
);

test.each(["scope", "questions"] as const)(
    "request %s remains bound after rehashing",
    (field) => {
        const { certificate, files } = fixture();
        const forged = rehash({
            ...certificate,
            requests: certificate.requests.map((request, index) =>
                index === 0
                    ? {
                          ...request,
                          scopeId:
                              field === "scope"
                                  ? "unknown-scope"
                                  : request.scopeId,
                          questionSetHash:
                              field === "questions"
                                  ? "0".repeat(64)
                                  : request.questionSetHash,
                      }
                    : request,
            ),
        });
        expect(
            verifyCertificateBundle(bundleOf([forged]), readerFor(files)),
        ).toMatchObject({
            status: "failed",
            issues: expect.arrayContaining([
                expect.stringContaining(
                    field === "scope"
                        ? "is not bound to its partition"
                        : "is invalid or unbound",
                ),
            ]),
        });
    },
);

test("request IDs bind their reference preimage even when all dependent references are repaired", () => {
    const { certificate, files } = fixture();
    const first = certificate.requests[0];
    if (first === undefined) throw new Error("Expected a request.");
    const id = `request:${"0".repeat(64)}`;
    const evaluations = certificate.evaluations.map((evaluation) =>
        evaluation.requestId === first.id
            ? { ...evaluation, requestId: id }
            : evaluation,
    );
    const forged = rehash({
        ...certificate,
        evaluations,
        requests: certificate.requests.map((request) =>
            request.id === first.id ? { ...request, id } : request,
        ),
        aggregation: aggregationWithRequests(certificate, evaluations),
    });
    expect(
        verifyCertificateBundle(bundleOf([forged]), readerFor(files)),
    ).toMatchObject({
        status: "failed",
        issues: [expect.stringContaining("request ID differs")],
    });
});

test.each([
    { providerId: "cloudflare" },
    { modelId: "clef" },
    { capabilityVersion: "forged-capabilities" },
] satisfies readonly Partial<
    MeceCertificate["evaluations"][number]["evidence"]
>[])(
    "evaluations retain their own context provider binding after rehashing: %j",
    (change) => {
        const { certificate, files } = fixture();
        const forged = rehash({
            ...certificate,
            evaluations: certificate.evaluations.map((evaluation, index) =>
                index === 0 && evaluation.questionState === "answered"
                    ? {
                          ...evaluation,
                          evidence: { ...evaluation.evidence, ...change },
                      }
                    : evaluation,
            ),
        });
        expect(
            verifyCertificateBundle(bundleOf([forged]), readerFor(files)),
        ).toMatchObject({
            status: "failed",
            issues: expect.arrayContaining([
                expect.stringContaining("is invalid or unbound"),
            ]),
        });
    },
);

test.each([{ version: " ", expected: "failed" }] as const)(
    "binding uses a nonblank recorded capability version: %j",
    ({ version, expected }) => {
        const { certificate, files } = fixture();
        const contexts = certificate.contextPlans.map((context) => ({
            ...context,
            binding: { ...context.binding, capabilityVersion: version },
        }));
        const rebound = rehashContextPlans(certificate, contexts);
        const forged = rehash({
            ...rebound,
            evaluations: rebound.evaluations.map((evaluation) =>
                evaluation.questionState === "answered"
                    ? {
                          ...evaluation,
                          evidence: {
                              ...evaluation.evidence,
                              capabilityVersion: version,
                          },
                      }
                    : evaluation,
            ),
        });
        expect(
            verifyCertificateBundle(bundleOf([forged]), readerFor(files)),
        ).toMatchObject({ status: expected });
    },
);

test("a certificate generated with a historical capability version verifies without the live registry", () => {
    const input = multiFileProject();
    const plan = createMecePlan(
        input,
        {
            ...binding,
            capabilities: {
                ...binding.capabilities,
                capabilityVersion: "historical-capabilities-v0",
            },
        },
        { rules: partitionedRules },
    );
    const certificate = createMeceCertificate(plan, evaluateAll(plan));
    const files = new Map(
        input.sourceContext.map(({ path, content }) => [
            path,
            Buffer.from(content, "utf8"),
        ]),
    );
    expect(
        verifyCertificateBundle(bundleOf([certificate]), readerFor(files)),
    ).toMatchObject({ status: "verified" });
});

test.each([
    ["requestedModel", ""],
    ["requestedModel", " "],
    ["requestedModel", null],
    ["requestedModel", 42],
    ["reportedModel", ""],
    ["reportedModel", " "],
    ["reportedModel", null],
    ["reportedModel", 42],
] as const)(
    "evaluation model name %s has a valid nonblank string shape: %j",
    (field, value) => {
        const { certificate, files } = fixture();
        const { certificateHash: _hash, ...original } = certificate;
        const edited = {
            ...original,
            evaluations: certificate.evaluations.map((evaluation, index) =>
                index === 0 && evaluation.questionState === "answered"
                    ? {
                          ...evaluation,
                          evidence: { ...evaluation.evidence, [field]: value },
                      }
                    : evaluation,
            ),
        };
        const body = {
            version: 1,
            kind: "noulint-mece-certificates",
            certificates: [{ ...edited, certificateHash: hashJson(edited) }],
        };
        expect(
            verifyCertificateBundle(
                { ...body, bundleHash: hashJson(body) },
                readerFor(files),
            ),
        ).toMatchObject({
            status: "failed",
            issues: expect.arrayContaining([
                expect.stringContaining("is invalid or unbound"),
            ]),
        });
    },
);

test.each(["unknown", "another", "hash"] as const)(
    "evaluations retain their obligation's question and definition hash: %s",
    (kind) => {
        const { certificate, files } = fixture();
        const evaluations = structuredClone(certificate.evaluations);
        const [first] = evaluations;
        const other = certificate.questionDefinitions.find(
            ({ id }) => id !== first?.questionId,
        );
        if (first === undefined || other === undefined)
            throw new Error("Expected evaluations for multiple questions.");
        switch (kind) {
            case "unknown":
                first.questionId = "UNKNOWN_QUESTION";
                break;
            case "another":
                first.questionId = other.id;
                first.evidence.questionHash = other.hash;
                break;
            case "hash":
                first.evidence.questionHash = "0".repeat(64);
        }
        const answers = evaluations
            .filter(({ requestId }) => requestId === first.requestId)
            .flatMap((entry) =>
                entry.questionState === "answered"
                    ? [
                          {
                              questionId: entry.questionId,
                              probability: entry.probability,
                          },
                      ]
                    : [],
            )
            .toSorted((left, right) =>
                compareStrings(left.questionId, right.questionId),
            );
        const forged = rehash({
            ...certificate,
            evaluations,
            requests: certificate.requests.map((request) =>
                request.id === first.requestId
                    ? { ...request, responseHash: hashJson(answers) }
                    : request,
            ),
        });
        expect(
            verifyCertificateBundle(bundleOf([forged]), readerFor(files)),
        ).toMatchObject({
            status: "failed",
            issues: expect.arrayContaining([
                `evaluation ${first.obligationId} in ${first.partitionId} is invalid or unbound`,
            ]),
        });
    },
);

test.each([
    { probability: 1.2, status: "BLOCK" },
    { probability: -0.1, status: "PASS" },
    { probability: Number.NaN, status: "UNCERTAIN" },
    { probability: Number.POSITIVE_INFINITY, status: "BLOCK" },
    { probability: Number.NEGATIVE_INFINITY, status: "PASS" },
    { probability: null, status: "PASS" },
    { probability: "0.5", status: "UNCERTAIN" },
] as const)(
    "invalid evaluation probability is rejected: $probability",
    ({ probability, status }) => {
        const { certificate, files } = fixture();
        const [first] = certificate.evaluations;
        if (first === undefined) throw new Error("Expected an evaluation.");
        const evaluations = certificate.evaluations.map((entry, index) =>
            index === 0 ? { ...entry, probability, status } : entry,
        );
        const answers = evaluations
            .filter(({ requestId }) => requestId === first.requestId)
            .flatMap((entry) =>
                entry.questionState === "answered"
                    ? [
                          {
                              questionId: entry.questionId,
                              probability: entry.probability,
                          },
                      ]
                    : [],
            )
            .toSorted((left, right) =>
                compareStrings(left.questionId, right.questionId),
            );
        const { certificateHash: _hash, ...originalBody } = certificate;
        const body = {
            ...originalBody,
            evaluations,
            requests: certificate.requests.map((request) =>
                request.id === first.requestId
                    ? { ...request, responseHash: hashJson(answers) }
                    : request,
            ),
        };
        const bundle = {
            version: 1,
            kind: "noulint-mece-certificates",
            certificates: [{ ...body, certificateHash: hashJson(body) }],
        };
        expect(
            verifyCertificateBundle(
                { ...bundle, bundleHash: hashJson(bundle) },
                readerFor(files),
            ),
        ).toMatchObject({
            status: "failed",
            issues: expect.arrayContaining([
                `evaluation ${first.obligationId} in ${first.partitionId} is invalid or unbound`,
            ]),
        });
    },
);

test.each([0, 1])(
    "evaluation probability boundary %i remains valid",
    (probability) => {
        const { files, plan } = fixture();
        const certificate = createMeceCertificate(
            plan,
            evaluateAll(plan, () => probability),
        );
        expect(
            verifyCertificateBundle(bundleOf([certificate]), readerFor(files)),
        ).toMatchObject({ status: "verified" });
    },
);

test("a custom relation audit shares its rule's question definition", () => {
    const rule = customRule(
        "relation",
        ["src/a.ts", "src/b.ts"],
        [
            {
                id: "a-b",
                from: "src/a.ts",
                to: "src/b.ts",
                relation: "imports",
            },
        ],
    );
    const { certificate, files } = fixture(
        undefined,
        multiFileProject(2),
        customOptions(rule),
    );
    expect(
        verifyCertificateBundle(bundleOf([certificate]), readerFor(files)),
    ).toMatchObject({ status: "verified" });
});

test("changed sources and forged evidence fail verification with specific issues", () => {
    const { certificate, files } = fixture();
    const changed = new Map(files);
    changed.set("src/c.ts", Buffer.from("changed after audit\n"));
    const issuesFor = (forged: MeceCertificate, read = files) => {
        const result = verifyCertificateBundle(
            bundleOf([forged]),
            readerFor(read),
        );
        return result.status === "failed" ? result.issues : [];
    };
    const [firstPlan] = certificate.partitionPlans;
    if (firstPlan === undefined) throw new Error("Expected a partition plan.");

    expect(issuesFor(certificate, changed)).toContain(
        "source differs from the certificate: src/c.ts",
    );
    expect(
        issuesFor(
            rehash({
                ...certificate,
                aggregation: {
                    ...certificate.aggregation,
                    results: certificate.aggregation.results.map((result) => ({
                        ...result,
                        probability: 0.1,
                        status: "PASS",
                    })),
                },
            }),
        ),
    ).toContain("aggregation project:F01_SHARED_MUTABLE_STATE differs");
    const gapPlan = {
        ...firstPlan,
        partitions: firstPlan.partitions.map((partition, index) => ({
            ...partition,
            chunks: index === 0 ? partition.chunks.slice(1) : partition.chunks,
        })),
    };
    expect(
        issuesFor(rehash({ ...certificate, partitionPlans: [gapPlan] })).some(
            (issue) =>
                /gap in file:src\/a\.ts|does not cover file:src\/a\.ts/.test(
                    issue,
                ),
        ),
    ).toBe(true);
    const bundle = bundleOf([certificate]);
    expect(
        verifyCertificateBundle(
            { ...bundle, bundleHash: "0".repeat(64) },
            readerFor(files),
        ),
    ).toEqual({ status: "failed", issues: ["bundle hash differs"] });
});

test("usage records and summaries are independently bound after rehashing", () => {
    const { certificate, files } = fixture();
    const cases = [
        {
            forged: rehash({
                ...certificate,
                usage: {
                    ...certificate.usage,
                    summary: {
                        ...certificate.usage.summary,
                        totalsByUnit: { tokens: { input: 999, output: 6 } },
                    },
                },
            }),
            issue: "usage summary differs from its attempt ledger",
        },
        {
            forged: rehash({
                ...certificate,
                usage: { ...certificate.usage, attempts: [] },
            }),
            issue: "certificate usage attempts differ from request usage",
        },
        {
            forged: rehash({
                ...certificate,
                requests: certificate.requests.map((request, index) =>
                    index === 0 ? { ...request, usage: [] } : request,
                ),
            }),
            issue: "request usage differs from evaluation usage",
        },
        {
            forged: rehash({
                ...certificate,
                requests: certificate.requests.map((request, index) =>
                    index === 0
                        ? {
                              ...request,
                              usage: [...request.usage, ...request.usage],
                          }
                        : request,
                ),
            }),
            issue: "request usage attempt identities are duplicated",
        },
    ];
    for (const { forged, issue } of cases) {
        expect(
            verifyCertificateBundle(bundleOf([forged]), readerFor(files)),
        ).toMatchObject({
            status: "failed",
            issues: expect.arrayContaining([issue]),
        });
    }
});

test("missing initial attempts fail even when every usage copy and total agrees", () => {
    const { certificate, files } = fixture();
    const forged = structuredClone(certificate);
    const attempts = [
        ...forged.usage.attempts,
        ...forged.requests.flatMap(({ usage }) => usage),
        ...forged.evaluations.flatMap(({ evidence }) => evidence.usage),
    ];
    for (const attempt of attempts) {
        attempt.attempt = 2;
        attempt.retry = true;
    }
    forged.usage.summary = summarizeSystemOneUsage(forged.usage.attempts);

    expect(
        verifyCertificateBundle(bundleOf([rehash(forged)]), readerFor(files)),
    ).toMatchObject({
        status: "failed",
        issues: ["request usage sequence is incomplete"],
    });
});

test("fractional and unknown usage independently re-derive across retries", () => {
    const usage = [
        {
            phase: "evaluation",
            attempt: 1,
            retry: false,
            outcome: "failed",
            httpStatus: 500,
            usage: { unit: "unknown" },
        },
        {
            phase: "evaluation",
            attempt: 2,
            retry: true,
            outcome: "succeeded",
            httpStatus: 200,
            usage: { unit: "credits", input: 1.25, output: 0.5 },
        },
    ] satisfies SystemOneUsageAttempt[];
    const { certificate, files } = fixture(usage);
    expect(certificate.usage.summary).toMatchObject({
        evaluationAttempts: 6,
        retryAttempts: 3,
        failedAttempts: 3,
        unknownUsageAttempts: 3,
        totalsByUnit: { credits: { input: 3.75, output: 1.5 } },
        failedUsageByUnit: {},
        retryUsageByUnit: { credits: { input: 3.75, output: 1.5 } },
    });
    expect(
        verifyCertificateBundle(bundleOf([certificate]), readerFor(files)),
    ).toMatchObject({
        status: "verified",
    });
});

test.each([
    [-1, "usage attempt is invalid"],
    [Number.NaN, "usage attempt is invalid"],
    [Number.POSITIVE_INFINITY, "usage attempt is invalid"],
    [Number.MAX_SAFE_INTEGER + 1, "usage attempt is invalid"],
    [Number.MAX_SAFE_INTEGER, "usage totals are invalid"],
] as const)(
    "invalid usage quantity %s fails independent verification",
    (input, issue) => {
        const { certificate, files } = fixture();
        const forged = structuredClone(certificate);
        const attempts = [
            ...forged.usage.attempts,
            ...forged.requests.flatMap(({ usage }) => usage),
            ...forged.evaluations.flatMap(({ evidence }) => evidence.usage),
        ];
        for (const attempt of attempts) {
            if ("input" in attempt.usage) attempt.usage.input = input;
        }
        expect(
            verifyCertificateBundle(
                bundleOf([rehash(forged)]),
                readerFor(files),
            ),
        ).toMatchObject({
            status: "failed",
            issues: expect.arrayContaining([issue]),
        });
    },
);

test("checkout reads distinguish files, missing paths, and unreadable paths", () => {
    const root = mkdtempSync(join(tmpdir(), "noulint-checkout-read-"));
    try {
        writeFileSync(join(root, "a.ts"), "export {};\n");
        mkdirSync(join(root, "directory"));
        const read = sourceReaderFor(root);

        expect(read("a.ts")).toEqual({
            kind: "file",
            bytes: Buffer.from("export {};\n"),
        });
        expect(read("absent.ts")).toEqual({ kind: "missing" });
        expect(read("directory")).toEqual({
            kind: "unreadable",
            problem: "is not a regular file",
        });
        expect(read("../outside.ts")).toEqual({
            kind: "unreadable",
            problem: "is outside the checkout",
        });
    } finally {
        rmSync(root, { recursive: true, force: true });
    }
});
