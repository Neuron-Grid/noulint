import { customBindingIssues } from "@/scripts/certificate-verification/binding-verification.ts";
import { verifyPartitionPlan } from "@/scripts/certificate-verification/partition-verification.ts";
import {
    verifyAggregation,
    verifyEvaluations,
} from "@/scripts/certificate-verification/request-verification.ts";
import {
    type ContextRecord,
    compare,
    digest,
    type Evaluation,
    type Rule,
    sameSet,
    sha256,
} from "@/scripts/certificate-verification/verification-shared.ts";
import type { SourceManifest } from "@/src/audit/mece/source-manifest.ts";
import type { MeceCertificate } from "@/src/audit/mece.ts";

type Obligation = MeceCertificate["obligations"][number];
type UsageAttempt = MeceCertificate["usage"]["attempts"][number];

/** A checkout read: the file's bytes, a missing file, or why the file could not be read. */
export type CheckoutRead =
    | { kind: "file"; bytes: Uint8Array }
    | { kind: "missing" }
    | { kind: "unreadable"; problem: string };
type SourceReader = (path: string) => CheckoutRead;

export type CertificateSummary = {
    planId: string;
    planHash: string;
    snapshotHash: string;
    certificateHash: string;
    sources: number;
    sourceBytes: number;
    obligations: number;
    partitionPlans: number;
    partitions: number;
    requests: number;
    evaluations: number;
    splitDependencies: number;
    dependencies: number;
    readiness: string;
};

export type BundleVerification =
    | { status: "verified"; certificates: readonly CertificateSummary[] }
    | { status: "failed"; issues: readonly string[] };

type SourceRead =
    | { kind: "issue"; issue: string }
    | { kind: "read"; id: string; bytes: Uint8Array };

type ActualSource =
    MeceCertificate["snapshotManifest"]["actualSources"][number];

/** One source's checkout read: its bytes when they match the certificate, otherwise an issue. */
const sourceRead = (source: ActualSource, read: CheckoutRead): SourceRead => {
    switch (read.kind) {
        case "unreadable":
            return {
                kind: "issue",
                issue: `source ${read.problem}: ${source.path}`,
            };
        case "missing":
            return {
                kind: "issue",
                issue: `source is missing: ${source.path}`,
            };
        case "file":
            return read.bytes.byteLength === source.byteLength &&
                sha256(read.bytes) === source.contentHash
                ? { kind: "read", id: source.id, bytes: read.bytes }
                : {
                      kind: "issue",
                      issue: `source differs from the certificate: ${source.path}`,
                  };
    }
};

/** An attached snapshot must bind the same classified sources and file hashes. */
const snapshotIssues = (manifest: SourceManifest) => {
    const snapshot = manifest.snapshot;
    if (snapshot === null) return [];
    if (snapshot === undefined) return ["source snapshot is missing"];
    const { hash, inputHash: _inputHash, ...metadata } = snapshot;
    const filesByPath = new Map(
        snapshot.files.map((file) => [file.path, file]),
    );
    return [
        ...(digest(metadata) === hash
            ? []
            : ["snapshot metadata hash differs"]),
        ...(snapshot.version === 1 &&
        snapshot.source === manifest.source &&
        hash === manifest.snapshotHash &&
        snapshot.diffHash === (manifest.diff?.contentHash ?? sha256(""))
            ? []
            : ["snapshot identity bindings differ"]),
        ...(sameSet(snapshot.expectedSources, manifest.expectedSources)
            ? []
            : ["snapshot expected sources differ from the manifest"]),
        ...(sameSet(
            snapshot.files.map(({ path }) => path),
            manifest.actualSources.map(({ path }) => path),
        )
            ? []
            : ["snapshot file paths differ from actual sources"]),
        ...(sameSet(
            snapshot.exclusions.map(({ path, reason }) =>
                JSON.stringify([path, reason]),
            ),
            manifest.exclusions.map(({ path, reason }) =>
                JSON.stringify([path, reason]),
            ),
        )
            ? []
            : ["snapshot exclusions differ from source classifications"]),
        ...(manifest.actualSources.every(
            ({ path, contentHash }) =>
                filesByPath.get(path)?.contentHash === contentHash,
        )
            ? []
            : ["snapshot file hashes differ from actual sources"]),
    ];
};

/** Every expected source must be classified exactly once and bound by its manifest. */
const sourceManifestIssues = (manifest: SourceManifest) => {
    const { hash, ...body } = manifest;
    const { snapshot: _snapshot, snapshotHash, ...universe } = body;
    const classified = [
        ...manifest.actualSources.map(({ path }) => path),
        ...manifest.exclusions.map(({ path }) => path),
    ];
    return [
        ...(digest(body) === hash ? [] : ["source manifest hash differs"]),
        ...(sameSet(manifest.expectedSources, classified)
            ? []
            : ["source classifications differ from expected sources"]),
        ...(new Set(manifest.changedPaths).size ===
            manifest.changedPaths.length &&
        manifest.changedPaths.every(
            (path) =>
                path.trim().length > 0 &&
                manifest.expectedSources.includes(path),
        )
            ? []
            : ["changed source paths are invalid"]),
        ...(manifest.actualSources.every(
            ({ id, path }) => path.trim().length > 0 && id === `file:${path}`,
        )
            ? []
            : ["source IDs do not match their paths"]),
        ...(manifest.snapshot !== null || digest(universe) === snapshotHash
            ? []
            : ["source universe hash differs"]),
        ...snapshotIssues(manifest),
    ];
};

/** Reads each classified source; a missing or changed source has no verified bytes. */
const verifySources = (
    certificate: MeceCertificate,
    readSource: SourceReader,
) => {
    const read = certificate.snapshotManifest.actualSources.map((source) =>
        sourceRead(source, readSource(source.path)),
    );
    return {
        issues: [
            ...sourceManifestIssues(certificate.snapshotManifest),
            ...read.flatMap((item) =>
                item.kind === "issue" ? [item.issue] : [],
            ),
        ],
        bytesById: new Map(
            read.flatMap((item) =>
                item.kind === "read" ? [[item.id, item.bytes] as const] : [],
            ),
        ),
    };
};

const contextSourceIndex = (manifest: SourceManifest) => {
    const sources = new Map<
        string,
        Pick<ActualSource, "byteLength" | "contentHash" | "truncated"> & {
            path: string | null;
        }
    >(manifest.actualSources.map((source) => [source.id, source]));
    if (manifest.diff !== null)
        sources.set("diff", { ...manifest.diff, path: null, truncated: false });
    return {
        source: manifest.source,
        actualPaths: new Set(manifest.actualSources.map(({ path }) => path)),
        expectedPaths: new Set(manifest.expectedSources),
        sources,
    };
};

const expandContextSource = (
    source: string,
    obligation: Obligation,
    index: ReturnType<typeof contextSourceIndex>,
) => {
    if (source === "@target" || source === "@all")
        return [
            ...index.actualPaths,
            ...(index.source === "project" ? [] : ["@diff"]),
        ];
    if (source !== "@file") return [source];
    if (obligation.filePath === undefined)
        throw new Error("A context uses @file outside a file obligation.");
    return [obligation.filePath];
};

const resolveContextSources = (
    requiredSources: readonly string[],
    index: ReturnType<typeof contextSourceIndex>,
) => {
    if (
        !requiredSources.every((source) =>
            source === "@diff"
                ? index.source !== "project" && index.sources.has("diff")
                : index.expectedPaths.has(source),
        )
    )
        throw new Error(
            "A context requires an unknown or unsupported snapshot source.",
        );
    return {
        requiredSources,
        sourceIds: requiredSources.flatMap((source) =>
            source === "@diff"
                ? ["diff"]
                : index.actualPaths.has(source)
                  ? [`file:${source}`]
                  : [],
        ),
        missingSources: requiredSources.filter(
            (source) => source !== "@diff" && !index.actualPaths.has(source),
        ),
    };
};

/** Required sources come from rule applicability, independently of recorded context evidence. */
const contextRequirementsFor = (
    rule: Rule,
    obligation: Obligation,
    index: ReturnType<typeof contextSourceIndex>,
) => {
    const relation =
        rule.scope === "relation"
            ? rule.dependencyRelations.find(
                  ({ id }) => id === obligation.relationId,
              )
            : undefined;
    if (
        (rule.scope === "relation" && relation === undefined) ||
        (rule.scope !== "relation" && rule.dependencyRelations.length > 0)
    )
        throw new Error(
            `Rule ${rule.id} has unsupported context dependencies.`,
        );
    const requested =
        relation === undefined
            ? rule.requiredSources.flatMap((source) =>
                  expandContextSource(source, obligation, index),
              )
            : [...rule.requiredSources, relation.from, relation.to];
    const requiredSources = [
        ...new Set([
            ...(obligation.filePath === undefined ? [] : [obligation.filePath]),
            ...requested,
            ...(index.source === "project" ? [] : ["@diff"]),
        ]),
    ].toSorted(compare);
    return {
        ...resolveContextSources(requiredSources, index),
        dependencyRelations: (relation === undefined
            ? rule.dependencyRelations
            : [relation]
        ).toSorted((left, right) => compare(left.id, right.id)),
    };
};

const contextIdentityIssues = (
    context: ContextRecord,
    obligation: Obligation,
) => {
    const {
        id,
        budget: _budget,
        capability: _capability,
        byteCoverage: _coverage,
        ...identity
    } = context;
    return id === `context:${digest(identity)}` &&
        context.ruleId === obligation.ruleId &&
        context.questionId === obligation.questionId &&
        context.scopeId === obligation.scopeId
        ? []
        : [`context identity differs: ${context.obligationId}`];
};

const contextSourceIssues = (
    context: ContextRecord,
    expected: ReturnType<typeof contextRequirementsFor>,
) => {
    const checks = [
        [
            sameSet(expected.requiredSources, context.requiredSources),
            "context required sources differ",
        ],
        [
            sameSet(expected.sourceIds, context.sourceIds),
            "context source IDs differ",
        ],
        [
            sameSet(expected.missingSources, context.missingSources),
            "context missing sources differ",
        ],
        [
            expected.missingSources.length === 0,
            "context requires missing sources",
        ],
        [
            digest(expected.dependencyRelations) ===
                digest(
                    context.dependencyRelations.toSorted((left, right) =>
                        compare(left.id, right.id),
                    ),
                ),
            "context dependency relations differ",
        ],
    ] as const;
    return checks.flatMap(([passes, issue]) =>
        passes ? [] : [`${issue}: ${context.obligationId}`],
    );
};

const contextCoverageIssues = (
    context: ContextRecord,
    expected: ReturnType<typeof contextRequirementsFor>,
    index: ReturnType<typeof contextSourceIndex>,
) => {
    const validChunks =
        sameSet(
            expected.sourceIds,
            context.includedChunks.map(({ sourceId }) => sourceId),
        ) &&
        context.includedChunks.every((chunk) => {
            const source = index.sources.get(chunk.sourceId);
            return (
                source !== undefined &&
                chunk.startByte === 0 &&
                chunk.endByte === source.byteLength &&
                chunk.byteLength === source.byteLength &&
                chunk.contentHash === source.contentHash &&
                chunk.path === source.path &&
                chunk.id === `${chunk.sourceId}:0-${source.byteLength}`
            );
        });
    const total = expected.sourceIds.reduce(
        (sum, id) => sum + (index.sources.get(id)?.byteLength ?? 0),
        0,
    );
    const complete =
        validChunks &&
        expected.missingSources.length === 0 &&
        expected.sourceIds.every(
            (id) => index.sources.get(id)?.truncated === false,
        );
    return [
        ...(validChunks
            ? []
            : [`context chunks differ: ${context.obligationId}`]),
        ...(complete &&
        context.byteCoverage.complete === complete &&
        context.byteCoverage.coveredBytes === total &&
        context.byteCoverage.totalBytes === total
            ? []
            : [`context byte coverage differs: ${context.obligationId}`]),
    ];
};

const contextIssues = (certificate: MeceCertificate) => {
    const index = contextSourceIndex(certificate.snapshotManifest);
    const obligations = new Map(
        certificate.obligations.map((obligation) => [
            obligation.id,
            obligation,
        ]),
    );
    const rules = new Map(
        certificate.ruleManifest.rules.map((rule) => [rule.id, rule]),
    );
    return certificate.contextPlans.flatMap((context) => {
        const obligation = obligations.get(context.obligationId);
        const rule =
            obligation === undefined ? undefined : rules.get(obligation.ruleId);
        if (obligation === undefined || rule === undefined || !rule.enabled)
            return [`context identity differs: ${context.obligationId}`];
        try {
            const expected = contextRequirementsFor(rule, obligation, index);
            return [
                ...contextIdentityIssues(context, obligation),
                ...contextSourceIssues(context, expected),
                ...contextCoverageIssues(context, expected, index),
            ];
        } catch (error) {
            return [
                `context requirements are invalid: ${context.obligationId}: ${error instanceof Error ? error.message : "unknown"}`,
            ];
        }
    });
};

const validRuleAnchors = (rule: Rule) =>
    rule.contextAnchors === undefined ||
    ((rule.contextPolicy ?? "whole-context") === "source-partitions" &&
        rule.scope !== "relation" &&
        rule.contextAnchors.length > 0 &&
        rule.contextAnchors.every(
            (anchor) =>
                typeof anchor.path === "string" &&
                anchor.path.trim().length > 0 &&
                Number.isSafeInteger(anchor.startLine) &&
                Number.isSafeInteger(anchor.endLine) &&
                anchor.startLine >= 1 &&
                anchor.endLine >= anchor.startLine,
        ));

/** Every expected rule is classified and its definition bound by the rule manifest. */
const ruleManifestIssues = (certificate: MeceCertificate) => {
    const { hash, ...body } = certificate.ruleManifest;
    const { rules, expectedRuleIds, loadedRuleIds, disabledRules } = body;
    const disabled = rules
        .filter(({ enabled }) => !enabled)
        .map((rule) => ({
            id: rule.id,
            version: rule.version,
            definitionHash: rule.definitionHash,
            exclusionReason: rule.exclusionReason,
        }));
    const checks = [
        [
            digest(body) === hash &&
                hash === certificate.ruleManifestHash &&
                hash === certificate.integrity.ruleManifestHash,
            "rule manifest hash differs",
        ],
        [
            sameSet(
                expectedRuleIds,
                rules.map(({ id }) => id),
            ),
            "rule IDs differ from expected rules",
        ],
        [
            sameSet(
                loadedRuleIds,
                rules.filter(({ enabled }) => enabled).map(({ id }) => id),
            ),
            "loaded rule IDs differ from enabled rules",
        ],
        [
            sameSet(
                disabledRules.map(({ id }) => id),
                disabled.map(({ id }) => id),
            ) && digest(disabledRules) === digest(disabled),
            "disabled rule records differ",
        ],
        [
            rules.every(
                ({ definitionHash, ...definition }) =>
                    digest(definition) === definitionHash,
            ),
            "rule definition hashes differ",
        ],
        [rules.every(validRuleAnchors), "rule context anchors are invalid"],
    ] as const;
    return checks.flatMap(([passes, issue]) => (passes ? [] : [issue]));
};

/** Reconstructs a rule's applicable scopes without trusting recorded obligations. */
const expectedObligationsFor = (
    rule: Rule,
    manifest: SourceManifest,
): readonly Obligation[] => {
    const common = { ruleId: rule.id, questionId: rule.questionId };
    if (rule.scope === "global") {
        const scopeId = manifest.source === "project" ? "project" : "diff";
        return [{ ...common, id: `${scopeId}:${rule.id}`, scopeId }];
    }
    if (rule.scope === "file") {
        if (manifest.actualSources.length === 0)
            throw new Error(
                `File-scoped rule ${rule.id} has no actual sources.`,
            );
        return manifest.actualSources.map(({ path }) => {
            const scopeId = `file:${sha256(path)}`;
            return {
                ...common,
                id: `${scopeId}:${rule.id}`,
                scopeId,
                filePath: path,
            };
        });
    }
    if (rule.scope !== "relation" || rule.dependencyRelations.length === 0)
        throw new Error(
            `Rule ${rule.id} has an unsupported or empty obligation scope.`,
        );
    return rule.dependencyRelations.map(({ id: relationId }) => {
        const scopeId = `relation:${digest({ ruleId: rule.id, relationId })}`;
        return { ...common, id: `${scopeId}:${rule.id}`, scopeId, relationId };
    });
};

/** Stage agreement alone cannot establish that every enabled rule was planned. */
const obligationIssues = (certificate: MeceCertificate) => {
    const expected = certificate.ruleManifest.rules
        .filter(({ enabled }) => enabled)
        .flatMap((rule) =>
            expectedObligationsFor(rule, certificate.snapshotManifest),
        )
        .toSorted((left, right) => compare(left.id, right.id));
    const actual = certificate.obligations.toSorted((left, right) =>
        compare(left.id, right.id),
    );
    return expected.length > 0 &&
        sameSet(
            expected.map(({ id }) => id),
            actual.map(({ id }) => id),
        ) &&
        digest(expected) === digest(actual)
        ? []
        : ["obligations differ from enabled rule scopes"];
};

/** Question definitions must bind their manifest hash and exactly the enabled rule questions. */
const questionManifestIssues = (certificate: MeceCertificate) => [
    ...(digest(certificate.questionDefinitions) ===
        certificate.questionManifestHash &&
    certificate.integrity.questionManifestHash ===
        certificate.questionManifestHash
        ? []
        : ["question manifest hash differs"]),
    ...(sameSet(
        certificate.ruleManifest.rules
            .filter(({ enabled }) => enabled)
            .map(({ questionId }) => questionId),
        certificate.questionDefinitions.map(({ id }) => id),
    )
        ? []
        : ["question definition IDs differ from enabled rule questions"]),
    ...certificate.questionDefinitions.flatMap((question) => {
        const rule = certificate.ruleManifest.rules.find(
            ({ enabled, questionId }) => enabled && questionId === question.id,
        );
        return rule !== undefined &&
            question.parentRule.id === rule.parentRuleId &&
            question.parentRule.version === rule.version
            ? []
            : [`question ${question.id} parent rule binding differs`];
    }),
    ...certificate.questionDefinitions.flatMap((question) =>
        question.version === 1
            ? []
            : [`question ${question.id} version is unsupported`],
    ),
];

const certificateVersionIssues = (certificate: MeceCertificate) => [
    ...(certificate.version === 2 && "binding" in certificate
        ? ["built-in certificate contains custom binding evidence"]
        : []),
    ...(certificate.version === 2 &&
    certificate.contextPlans.some(
        ({ binding }) =>
            binding.providerId.startsWith("custom-provider:") ||
            binding.modelId.startsWith("custom-model:"),
    )
        ? ["custom provider certificate evidence is missing"]
        : []),
    ...(certificate.version === 3
        ? customBindingIssues(certificate.binding)
        : []),
];

const recordValue = (value: unknown): Record<string, unknown> | undefined =>
    typeof value === "object" && value !== null && !Array.isArray(value)
        ? (value as Record<string, unknown>)
        : undefined;

const certificateReadinessIssues = (certificate: MeceCertificate) => {
    if (certificate.version !== 3) return [];
    const untrustedCertificate: unknown = certificate;
    const certificateRecord = recordValue(untrustedCertificate);
    const bindingRecord = recordValue(certificateRecord?.["binding"]);
    const capabilitiesRecord = recordValue(bindingRecord?.["capabilities"]);
    const readiness = recordValue(capabilitiesRecord?.["readiness"]);
    const outerReadiness = recordValue(certificateRecord?.["readiness"]);
    if (readiness === undefined || outerReadiness === undefined) {
        return ["custom provider readiness is invalid"];
    }
    const expectedReadiness = {
        ...readiness,
        status:
            readiness["eligibility"] === "experimental-opt-in"
                ? "experimental-opt-in"
                : "pending-evidence",
    };
    return digest(expectedReadiness) === digest(outerReadiness)
        ? []
        : ["custom provider readiness is invalid"];
};

const certificatePlanIdentityIssues = (certificate: MeceCertificate) =>
    certificate.planId !==
        `mece:${digest({
            snapshotHash: certificate.snapshotHash,
            ruleManifestHash: certificate.ruleManifestHash,
            questionManifestHash: certificate.questionManifestHash,
        })}` ||
    certificate.integrity.status !== "verified" ||
    certificate.integrity.planHash !== certificate.planHash ||
    certificate.integrity.snapshotHash !== certificate.snapshotHash ||
    certificate.snapshotHash !== certificate.snapshotManifest.snapshotHash
        ? ["certificate identity bindings differ"]
        : [];

const certificateIdentityIssues = (certificate: MeceCertificate) => [
    ...(certificate.version !== 2 && certificate.version !== 3
        ? ["certificate version is unsupported"]
        : []),
    ...certificateVersionIssues(certificate),
    ...certificateReadinessIssues(certificate),
    ...certificatePlanIdentityIssues(certificate),
];

/** Each lifecycle stage must list exactly the certificate's obligation set. */
const certificateStageIssues = (certificate: MeceCertificate) => {
    const obligations = certificate.obligations.map(({ id }) => id);
    const stages = [
        ["planned", certificate.planned],
        ["evaluated", certificate.evaluated],
        ["aggregated", certificate.aggregated],
        ["aggregation", certificate.aggregation.obligationIds],
        [
            "context plans",
            certificate.contextPlans.map((plan) => plan.obligationId),
        ],
        [
            "partition plans",
            certificate.partitionPlans.flatMap((plan) => plan.obligationIds),
        ],
        ["results", certificate.aggregation.results.map((r) => r.obligationId)],
    ] as const;
    return stages.flatMap(([name, ids]) =>
        sameSet(obligations, ids)
            ? []
            : [`${name} obligations differ from the planned set`],
    );
};

/** The certificate must bind its own hash, identity, and one obligation set at every stage. */
const identityIssues = (certificate: MeceCertificate) => {
    const { certificateHash, ...body } = certificate;
    return [
        ...(digest(body) === certificateHash
            ? []
            : ["certificate hash differs"]),
        ...ruleManifestIssues(certificate),
        ...questionManifestIssues(certificate),
        ...obligationIssues(certificate),
        ...certificateIdentityIssues(certificate),
        ...certificateStageIssues(certificate),
    ];
};

const safeUsageQuantity = (value: unknown): value is number =>
    typeof value === "number" &&
    Number.isFinite(value) &&
    value >= 0 &&
    value <= Number.MAX_SAFE_INTEGER;

const validUsageAttempt = (attempt: UsageAttempt) => {
    const usage = attempt.usage;
    const known = "input" in usage || "output" in usage;
    const validUsage =
        typeof usage.unit === "string" &&
        usage.unit.trim().length > 0 &&
        (known
            ? sameSet(Object.keys(usage), ["unit", "input", "output"]) &&
              "input" in usage &&
              "output" in usage &&
              safeUsageQuantity(usage.input) &&
              safeUsageQuantity(usage.output)
            : sameSet(Object.keys(usage), ["unit"]) &&
              usage.unit === "unknown");
    return (
        sameSet(Object.keys(attempt), [
            "phase",
            "attempt",
            "retry",
            "outcome",
            "httpStatus",
            "usage",
        ]) &&
        (attempt.phase === "evaluation" || attempt.phase === "conformance") &&
        Number.isSafeInteger(attempt.attempt) &&
        attempt.attempt >= 1 &&
        attempt.retry === attempt.attempt > 1 &&
        (attempt.phase !== "conformance" || attempt.attempt === 1) &&
        ["succeeded", "failed", "unknown"].includes(attempt.outcome) &&
        Number.isSafeInteger(attempt.httpStatus) &&
        (attempt.httpStatus === 0 ||
            (attempt.httpStatus >= 100 && attempt.httpStatus <= 599)) &&
        validUsage
    );
};

/** Groups first, then sums each unit independently of the core's running ledger. */
const usageTotalsFor = (attempts: readonly UsageAttempt[]) => {
    const known = attempts.flatMap(({ usage }) =>
        "input" in usage ? [usage] : [],
    );
    const grouped = Map.groupBy(known, ({ unit }) => unit);
    return Object.fromEntries(
        Array.from(grouped, ([unit, entries]) => {
            const input = entries.reduce((sum, usage) => sum + usage.input, 0);
            const output = entries.reduce(
                (sum, usage) => sum + usage.output,
                0,
            );
            if (!safeUsageQuantity(input) || !safeUsageQuantity(output))
                throw new Error("Usage total exceeds the safe numeric range.");
            return [unit, { input, output }] as const;
        }),
    );
};

const usageSummaryFor = (attempts: readonly UsageAttempt[]) => {
    const evaluation = attempts.filter(({ phase }) => phase === "evaluation");
    const conformance = attempts.filter(({ phase }) => phase === "conformance");
    const retries = attempts.filter(({ retry }) => retry);
    const failed = attempts.filter(({ outcome }) => outcome === "failed");
    return {
        evaluationAttempts: evaluation.length,
        conformanceAttempts: conformance.length,
        retryAttempts: retries.length,
        failedAttempts: failed.length,
        unknownAttempts: attempts.filter(({ outcome }) => outcome === "unknown")
            .length,
        unknownUsageAttempts: attempts.filter(
            ({ usage }) => !("input" in usage),
        ).length,
        totalsByUnit: usageTotalsFor(attempts),
        totalsByPhase: {
            evaluation: usageTotalsFor(evaluation),
            conformance: usageTotalsFor(conformance),
        },
        retryUsageByUnit: usageTotalsFor(retries),
        failedUsageByUnit: usageTotalsFor(failed),
    };
};

const completeUsageSequence = (attempts: readonly UsageAttempt[]) =>
    attempts.length > 0 &&
    attempts.every(
        ({ attempt, outcome }, index) =>
            attempt === index + 1 &&
            (outcome === "succeeded") === (index === attempts.length - 1),
    );

const requestUsageIssues = (
    requests: MeceCertificate["requests"],
    evaluations: readonly Evaluation[],
) => {
    const evaluationsByRequest = Map.groupBy(
        evaluations,
        ({ requestId }) => requestId,
    );
    for (const request of requests) {
        const identities = request.usage.map(
            ({ phase, attempt }) => `${phase}:${attempt}`,
        );
        if (new Set(identities).size !== identities.length)
            return ["request usage attempt identities are duplicated"];
        if (request.usage.some(({ phase }) => phase !== "evaluation"))
            return ["request usage contains non-evaluation attempts"];
        const boundEvaluations = evaluationsByRequest.get(request.id) ?? [];
        if (
            boundEvaluations.some(
                ({ evidence }) =>
                    digest(evidence.usage) !== digest(request.usage),
            )
        )
            return ["request usage differs from evaluation usage"];
        if (!completeUsageSequence(request.usage))
            return ["request usage sequence is incomplete"];
    }
    return [];
};

/** Binds every usage copy and independently re-derives counts and per-unit totals. */
const usageIssues = (certificate: MeceCertificate) => {
    const bindingIssues = requestUsageIssues(
        certificate.requests,
        certificate.evaluations,
    );
    if (bindingIssues.length > 0) return bindingIssues;
    const attempts = certificate.requests.flatMap(({ usage }) => usage);
    if (digest(attempts) !== digest(certificate.usage.attempts))
        return ["certificate usage attempts differ from request usage"];
    if (!attempts.every(validUsageAttempt)) return ["usage attempt is invalid"];
    try {
        return digest(usageSummaryFor(attempts)) ===
            digest(certificate.usage.summary)
            ? []
            : ["usage summary differs from its attempt ledger"];
    } catch {
        return ["usage totals are invalid"];
    }
};

const summaryOf = (certificate: MeceCertificate): CertificateSummary => {
    const edges = certificate.partitionPlans.flatMap(
        ({ dependencies }) => dependencies.edges,
    );
    return {
        planId: certificate.planId,
        planHash: certificate.planHash,
        snapshotHash: certificate.snapshotHash,
        certificateHash: certificate.certificateHash,
        sources: certificate.snapshotManifest.actualSources.length,
        sourceBytes: certificate.snapshotManifest.actualSources.reduce(
            (total, { byteLength }) => total + byteLength,
            0,
        ),
        obligations: certificate.obligations.length,
        partitionPlans: certificate.partitionPlans.length,
        partitions: certificate.partitionPlans.reduce(
            (total, { partitions }) => total + partitions.length,
            0,
        ),
        requests: certificate.requests.length,
        evaluations: certificate.evaluations.length,
        splitDependencies: edges.filter(({ colocated }) => !colocated).length,
        dependencies: edges.length,
        readiness: certificate.readiness.status,
    };
};

const verifyCertificate = (
    certificate: MeceCertificate,
    readSource: SourceReader,
) => {
    const sources = verifySources(certificate, readSource);
    return {
        issues: [
            ...identityIssues(certificate),
            ...sources.issues,
            ...contextIssues(certificate),
            ...certificate.partitionPlans.flatMap((plan) =>
                verifyPartitionPlan(certificate, plan, sources.bytesById),
            ),
            ...verifyEvaluations(certificate),
            ...usageIssues(certificate),
            ...verifyAggregation(certificate),
        ],
        summary: summaryOf(certificate),
    };
};

/**
 * Verifies a parsed certificate bundle against source bytes from a checkout.
 * @param bundle Parsed bundle JSON; its shape is validated before use.
 * @param readSource Returns a snapshot file's current bytes, absence, or read failure.
 */
export const verifyCertificateBundle = (
    bundle: unknown,
    readSource: SourceReader,
): BundleVerification => {
    if (
        typeof bundle !== "object" ||
        bundle === null ||
        !("version" in bundle) ||
        bundle.version !== 1 ||
        !("kind" in bundle) ||
        bundle.kind !== "noulint-mece-certificates" ||
        !("certificates" in bundle) ||
        !("bundleHash" in bundle) ||
        !Array.isArray(bundle.certificates) ||
        bundle.certificates.length === 0
    )
        return { status: "failed", issues: ["bundle shape is invalid"] };
    const { bundleHash, ...body } = bundle;
    const verified = (bundle.certificates as MeceCertificate[]).map(
        (certificate) => {
            try {
                return verifyCertificate(certificate, readSource);
            } catch (error) {
                return {
                    issues: [
                        `certificate structure is invalid: ${error instanceof Error ? error.message : "unknown"}`,
                    ],
                };
            }
        },
    );
    const issues = [
        ...(digest(body) === bundleHash ? [] : ["bundle hash differs"]),
        ...verified.flatMap((result) => result.issues),
    ];
    return issues.length === 0
        ? {
              status: "verified",
              certificates: verified.flatMap((result) =>
                  "summary" in result ? [result.summary] : [],
              ),
          }
        : { status: "failed", issues };
};
