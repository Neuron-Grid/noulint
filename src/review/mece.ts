import { classify } from "@/src/review/analysis.ts";
import { deepFreeze, hash, hashJson } from "@/src/review/audit.ts";
import {
    assessSystemOneRequestBudget,
    summarizeSystemOneUsage,
} from "@/src/review/capabilities.ts";
import {
    type ContextPlan,
    createContextPlan,
    filterSystemOneCapability,
} from "@/src/review/context-plan.ts";
import { hashSystemOneRequest } from "@/src/review/providers/system-one-core.ts";
import type {
    AuditDependencyRelation,
    AuditRuleDefinition,
} from "@/src/review/rules.ts";
import {
    DEFAULT_AUDIT_RULE_IDS,
    DEFAULT_AUDIT_RULES,
    questionsForSource,
} from "@/src/review/rules.ts";
import { assertReviewSnapshotUnchanged } from "@/src/review/source.ts";
import type { ReviewStatus } from "@/src/type/review/outcome.ts";
import type { NoulQuestion } from "@/src/type/review/request.ts";
import type {
    ReviewInput,
    ReviewSnapshotExclusion,
} from "@/src/type/review/source.ts";
import type {
    SystemOneAnswer,
    SystemOneEvaluationContext,
    SystemOneProviderModelBinding,
    SystemOneRequest,
    SystemOneResult,
    SystemOneUsageAttempt,
    SystemOneUsageUnit,
} from "@/src/type/review/system-one.ts";

type DeepReadonly<T> = T extends SystemOneRequest
    ? Readonly<SystemOneRequest>
    : T extends SystemOneProviderModelBinding
      ? Readonly<SystemOneProviderModelBinding>
      : T extends SystemOneUsageAttempt
        ? Readonly<SystemOneUsageAttempt>
        : T extends readonly (infer Item)[]
          ? readonly DeepReadonly<Item>[]
          : T extends object
            ? { readonly [Key in keyof T]: DeepReadonly<T[Key]> }
            : T;

const compareStrings = (left: string, right: string) =>
    left < right ? -1 : left > right ? 1 : 0;

const sortedUnique = (values: readonly string[]) =>
    [...new Set(values)].toSorted(compareStrings);

const sameStringSet = (left: readonly string[], right: readonly string[]) =>
    left.length === right.length &&
    new Set(left).size === left.length &&
    new Set(right).size === right.length &&
    right.every((value) => left.includes(value));

const exactSet = (
    expected: readonly string[],
    received: readonly string[],
    subject: string,
) => {
    if (!sameStringSet(expected, received)) {
        throw new Error(`MECE ${subject} do not match the plan.`);
    }
};

const isNoulQuestion = (value: unknown): value is NoulQuestion =>
    typeof value === "object" &&
    value !== null &&
    "type" in value &&
    value.type === "noul" &&
    "instructions" in value &&
    typeof value.instructions === "string" &&
    value.instructions.trim().length > 0 &&
    (!Object.hasOwn(value, "criteria") ||
        ("criteria" in value &&
            typeof value.criteria === "object" &&
            value.criteria !== null &&
            "true" in value.criteria &&
            typeof value.criteria.true === "string" &&
            "false" in value.criteria &&
            typeof value.criteria.false === "string"));

const cloneRule = (
    rule: AuditRuleDefinition,
    origin: "builtin" | "custom" | "derived",
) => ({
    ...rule,
    origin: rule.origin ?? origin,
    requiredSources: [...rule.requiredSources],
    dependencyRelations: rule.dependencyRelations.map((relation) => ({
        ...relation,
    })),
});

const derivedRulesFor = (
    questions: Record<string, NoulQuestion>,
    input: ReviewInput,
) => {
    const requiredSources = [
        ...input.reviewablePaths,
        ...(input.source === "project" ? [] : ["@diff"]),
    ].toSorted(compareStrings);
    return Object.keys(questions)
        .toSorted(compareStrings)
        .map((id) => {
            const separator = id.indexOf(":");
            const candidateParent = separator < 0 ? id : id.slice(0, separator);
            const parentRuleId = DEFAULT_AUDIT_RULE_IDS.includes(
                candidateParent,
            )
                ? candidateParent
                : id;
            return {
                id,
                version: 1,
                questionId: id,
                parentRuleId,
                scope: "global",
                requiredSources,
                dependencyRelations: [],
                enabled: true,
                origin: "derived",
            } as const satisfies AuditRuleDefinition;
        });
};

const validateRuleDefinitions = (rules: readonly AuditRuleDefinition[]) => {
    if (rules.length === 0) throw new Error("MECE rule set is empty.");
    const ids = new Set<string>();
    const questionIds = new Set<string>();
    for (const rule of rules) {
        if (
            rule.id.trim().length === 0 ||
            !Number.isSafeInteger(rule.version) ||
            rule.version < 1 ||
            rule.questionId.trim().length === 0 ||
            rule.parentRuleId.trim().length === 0 ||
            ids.has(rule.id) ||
            questionIds.has(rule.questionId) ||
            !Array.isArray(rule.requiredSources) ||
            !Array.isArray(rule.dependencyRelations)
        ) {
            throw new Error(
                "MECE rule definitions must have unique, complete identities.",
            );
        }
        if (
            !rule.enabled &&
            (!rule.exclusionReason || rule.exclusionReason.trim().length === 0)
        ) {
            throw new Error(
                `Disabled MECE rule ${rule.id} requires an exclusion reason.`,
            );
        }
        if (rule.enabled && rule.exclusionReason !== undefined) {
            throw new Error(
                `Enabled MECE rule ${rule.id} cannot have an exclusion reason.`,
            );
        }
        if (rule.scope === "global" && rule.requiredSources.length === 0) {
            throw new Error(
                `Global MECE rule ${rule.id} must declare required sources.`,
            );
        }
        if (
            rule.scope === "relation" &&
            (rule.requiredSources.length === 0 ||
                rule.dependencyRelations.length === 0)
        ) {
            throw new Error(
                `Relation MECE rule ${rule.id} requires sources and dependency relations.`,
            );
        }
        if (rule.scope !== "relation" && rule.dependencyRelations.length > 0) {
            throw new Error(
                `MECE rule ${rule.id} declares relations outside relation scope.`,
            );
        }
        if (
            new Set(rule.requiredSources).size !==
                rule.requiredSources.length ||
            rule.requiredSources.some((source) => source.trim().length === 0)
        ) {
            throw new Error(
                `MECE rule ${rule.id} has empty or duplicate required sources.`,
            );
        }
        const relationIds = new Set<string>();
        for (const relation of rule.dependencyRelations) {
            if (
                relation.id.trim().length === 0 ||
                relation.from.trim().length === 0 ||
                relation.to.trim().length === 0 ||
                relation.relation.trim().length === 0 ||
                relationIds.has(relation.id) ||
                !rule.requiredSources.includes(relation.from) ||
                !rule.requiredSources.includes(relation.to)
            ) {
                throw new Error(
                    `MECE relation rule ${rule.id} has an incomplete or undeclared dependency.`,
                );
            }
            relationIds.add(relation.id);
        }
        ids.add(rule.id);
        questionIds.add(rule.questionId);
    }
    return rules.toSorted((left, right) => compareStrings(left.id, right.id));
};

export type CreateMecePlanOptions = {
    questions?: Record<string, NoulQuestion>;
    rules?: readonly AuditRuleDefinition[];
    detailFocusPolicy?: string;
    experimentalOptIn?: boolean;
};

const questionsAndRules = (
    input: ReviewInput,
    options: CreateMecePlanOptions,
) => {
    const isDefaultUniverse =
        options.rules === undefined && options.questions === undefined;
    const declaresBuiltinUniverse =
        options.rules !== undefined &&
        options.rules.length > 0 &&
        options.rules.every(({ origin }) => origin === "builtin");
    const rules =
        options.rules === undefined
            ? options.questions === undefined
                ? DEFAULT_AUDIT_RULES.map((rule) => cloneRule(rule, "builtin"))
                : derivedRulesFor(options.questions, input)
            : options.rules.map((rule) => cloneRule(rule, "custom"));
    const sortedRules = validateRuleDefinitions(rules);
    const expectedRuleIds =
        isDefaultUniverse || declaresBuiltinUniverse
            ? DEFAULT_AUDIT_RULE_IDS
            : sortedRules.map(({ id }) => id);
    exactSet(
        expectedRuleIds,
        sortedRules.map(({ id }) => id),
        "expected rule IDs",
    );

    const canonicalQuestions: Record<string, NoulQuestion> = structuredClone(
        questionsForSource(input.source),
    );
    const questions =
        options.questions ??
        Object.fromEntries(
            sortedRules
                .filter(({ enabled }) => enabled)
                .map((rule) => {
                    const question = canonicalQuestions[rule.questionId];
                    if (question === undefined) {
                        throw new Error(
                            `MECE rule ${rule.id} references an unloaded question ${rule.questionId}.`,
                        );
                    }
                    return [rule.questionId, question];
                }),
        );
    const expectedQuestionIds = sortedRules
        .filter(({ enabled }) => enabled)
        .map(({ questionId }) => questionId);
    exactSet(
        expectedQuestionIds,
        Object.keys(questions),
        "loaded question IDs",
    );
    for (const [questionId, question] of Object.entries(questions)) {
        if (!isNoulQuestion(question)) {
            throw new Error(
                `MECE question ${questionId} is not a valid Noul question.`,
            );
        }
    }
    return {
        expectedRuleIds: [...expectedRuleIds],
        rules: sortedRules,
        questions,
    };
};

type SourceManifest = {
    source: ReviewInput["source"];
    snapshot: ReviewInput["snapshot"] | null;
    snapshotHash: string;
    changedPaths: readonly string[];
    expectedSources: readonly string[];
    actualSources: readonly {
        id: string;
        path: string;
        byteLength: number;
        contentHash: string;
        truncated: boolean;
    }[];
    exclusions: readonly {
        path: string;
        reason: ReviewSnapshotExclusion["reason"];
    }[];
    diff: { byteLength: number; contentHash: string } | null;
    hash: string;
};

const exclusionsFor = (input: ReviewInput) => {
    const snapshotReasons = new Map(
        input.snapshot?.exclusions.map(({ path, reason }) => [path, reason]) ??
            [],
    );
    const exclusions: Array<{
        path: string;
        reason: ReviewSnapshotExclusion["reason"];
    }> = [
        ...(input.snapshot?.exclusions.map(({ path, reason }) => ({
            path,
            reason,
        })) ?? []),
        ...input.skippedSensitive.map((path) => ({
            path,
            reason: "sensitive" as const,
        })),
        ...input.skippedGenerated.map((path) => ({
            path,
            reason:
                snapshotReasons.get(path) === "binary"
                    ? ("binary" as const)
                    : ("generated" as const),
        })),
        ...input.skippedUnsupported.map(({ path, reason }) => ({
            path,
            reason:
                reason === "read-error"
                    ? ("read-error" as const)
                    : ("unsupported" as const),
        })),
    ];
    const unique = new Map(
        exclusions.map((entry) => [`${entry.path}\0${entry.reason}`, entry]),
    );
    return [...unique.values()].toSorted(
        (left, right) =>
            compareStrings(left.path, right.path) ||
            compareStrings(left.reason, right.reason),
    );
};

const hasVerifiedDiffDeletion = (diff: string, path: string) => {
    const sections: string[][] = [];
    for (const line of diff.split("\n")) {
        const normalizedLine = line.endsWith("\r") ? line.slice(0, -1) : line;
        if (normalizedLine.startsWith("diff --git "))
            sections.push([normalizedLine]);
        else sections.at(-1)?.push(normalizedLine);
    }
    const expectedHeader = `diff --git a/${path} b/${path}`;
    return sections.some(
        (section) =>
            section[0] === expectedHeader &&
            section.some((line) => line.startsWith("deleted file mode ")) &&
            section.some(
                (line) =>
                    line === `--- a/${path}` ||
                    line.startsWith(`--- a/${path}\t`),
            ) &&
            section.some(
                (line) =>
                    line === "+++ /dev/null" ||
                    line.startsWith("+++ /dev/null\t"),
            ),
    );
};

const buildSourceManifest = (input: ReviewInput) => {
    const actualSources = input.sourceContext
        .map((file) => ({
            id: `file:${file.path}`,
            path: file.path,
            byteLength: new TextEncoder().encode(file.content).byteLength,
            contentHash: hash(file.content),
            truncated: file.truncated,
        }))
        .toSorted((left, right) => compareStrings(left.path, right.path));
    const actualPaths = actualSources.map(({ path }) => path);
    if (
        actualPaths.some((path) => path.trim().length === 0) ||
        new Set(actualPaths).size !== actualPaths.length ||
        !sameStringSet(actualPaths, input.reviewablePaths)
    ) {
        throw new Error(
            "MECE actual sources do not match the reviewable source paths.",
        );
    }

    if (input.source === "project") {
        if (actualSources.length === 0 || input.diff.length > 0) {
            throw new Error(
                "MECE project review requires source files and no diff target.",
            );
        }
    } else if (input.diff.length === 0) {
        throw new Error("MECE change review requires a non-empty diff target.");
    }

    const snapshot =
        input.snapshot === undefined ? null : structuredClone(input.snapshot);
    const exclusions = exclusionsFor(input);
    const changedPaths = sortedUnique(input.changedPaths);
    if (
        changedPaths.length !== input.changedPaths.length ||
        input.changedPaths.some((path) => path.trim().length === 0)
    ) {
        throw new Error("MECE changed source paths are empty or duplicated.");
    }
    const classifiedBeforeDeletion = new Set([
        ...actualPaths,
        ...exclusions.map(({ path }) => path),
    ]);
    if (snapshot === null) {
        for (const path of changedPaths) {
            if (classifiedBeforeDeletion.has(path)) continue;
            if (
                input.source !== "project" &&
                hasVerifiedDiffDeletion(input.diff, path)
            ) {
                exclusions.push({ path, reason: "diff-only" });
                classifiedBeforeDeletion.add(path);
                continue;
            }
            throw new Error(
                `MECE changed source ${path} is not collected or verifiably deleted.`,
            );
        }
    }
    exclusions.sort(
        (left, right) =>
            compareStrings(left.path, right.path) ||
            compareStrings(left.reason, right.reason),
    );
    const expectedSources =
        snapshot === null
            ? sortedUnique([
                  ...changedPaths,
                  ...actualPaths,
                  ...exclusions.map(({ path }) => path),
              ])
            : [...snapshot.expectedSources].toSorted(compareStrings);
    if (new Set(expectedSources).size !== expectedSources.length) {
        throw new Error("MECE expected source paths contain duplicates.");
    }
    if (snapshot !== null) {
        assertReviewSnapshotUnchanged(input, input);
        if (
            snapshot.source !== input.source ||
            snapshot.diffHash !== hash(input.diff)
        ) {
            throw new Error(
                "MECE source snapshot does not match the supplied input.",
            );
        }
        const snapshotFiles = snapshot.files.toSorted((left, right) =>
            compareStrings(left.path, right.path),
        );
        if (
            !sameStringSet(
                snapshotFiles.map(({ path }) => path),
                actualPaths,
            )
        ) {
            throw new Error(
                "MECE snapshot actual files do not match the supplied source context.",
            );
        }
        for (const file of actualSources) {
            const snapshotFile = snapshotFiles.find(
                ({ path }) => path === file.path,
            );
            if (
                snapshotFile === undefined ||
                snapshotFile.contentHash !== file.contentHash
            ) {
                throw new Error(
                    `MECE snapshot content hash does not match ${file.path}.`,
                );
            }
        }
        const classifications = [
            ...snapshot.files.map(({ path }) => path),
            ...snapshot.exclusions.map(({ path }) => path),
        ];
        if (
            !changedPaths.every((path) => expectedSources.includes(path)) ||
            !sameStringSet(expectedSources, classifications) ||
            classifications.length !== expectedSources.length
        ) {
            throw new Error(
                "MECE snapshot expected sources are not classified exactly once.",
            );
        }
    } else {
        const classifications = [
            ...actualPaths,
            ...exclusions.map(({ path }) => path),
        ];
        if (
            !changedPaths.every((path) => expectedSources.includes(path)) ||
            !sameStringSet(expectedSources, classifications) ||
            classifications.length !== expectedSources.length
        ) {
            throw new Error(
                "MECE expected sources are not classified exactly once.",
            );
        }
    }

    const diff =
        input.source === "project"
            ? null
            : {
                  byteLength: new TextEncoder().encode(input.diff).byteLength,
                  contentHash: hash(input.diff),
              };
    const manifestBody = {
        source: input.source,
        snapshot,
        changedPaths,
        snapshotHash:
            snapshot?.hash ??
            hashJson({
                source: input.source,
                changedPaths,
                expectedSources,
                actualSources,
                exclusions,
                diff,
            }),
        expectedSources,
        actualSources,
        exclusions,
        diff,
    };
    return {
        ...manifestBody,
        hash: hashJson(manifestBody),
    } satisfies SourceManifest;
};

const resolveRuleSources = (
    input: ReviewInput,
    sourceManifest: SourceManifest,
    rule: AuditRuleDefinition,
    perFilePath?: string,
    relation?: AuditDependencyRelation,
) => {
    const actualPaths = new Set(
        sourceManifest.actualSources.map(({ path }) => path),
    );
    const expectedPaths = new Set(sourceManifest.expectedSources);
    const requested = new Set<string>();
    if (perFilePath !== undefined) requested.add(perFilePath);
    if (rule.scope === "relation") {
        for (const path of rule.requiredSources) requested.add(path);
        if (relation !== undefined) {
            requested.add(relation.from);
            requested.add(relation.to);
        }
    } else {
        for (const source of rule.requiredSources) {
            if (source === "@target" || source === "@all") {
                // Inventory exclusions explain the audit boundary; only explicitly
                // named dependencies may require an excluded source.
                for (const path of actualPaths) requested.add(path);
                if (input.source !== "project") requested.add("@diff");
            } else if (source === "@file") {
                if (perFilePath === undefined) {
                    throw new Error(
                        `MECE rule ${rule.id} uses @file outside file scope.`,
                    );
                }
                requested.add(perFilePath);
            } else if (source === "@diff") {
                requested.add(source);
            } else {
                requested.add(source);
            }
        }
    }
    if (input.source !== "project") requested.add("@diff");

    const missingSources: string[] = [];
    const sourceIds: string[] = [];
    for (const source of requested) {
        if (source === "@diff") {
            if (input.source === "project") {
                throw new Error(
                    `MECE project rule ${rule.id} cannot require a diff source.`,
                );
            }
            sourceIds.push("diff");
            continue;
        }
        if (!expectedPaths.has(source)) {
            throw new Error(
                `MECE rule ${rule.id} requires an unknown snapshot source ${source}.`,
            );
        }
        if (actualPaths.has(source)) sourceIds.push(`file:${source}`);
        else missingSources.push(source);
    }
    const requiredSources = [...requested].toSorted(compareStrings);
    const dependencies =
        relation === undefined ? [...rule.dependencyRelations] : [relation];
    for (const dependency of dependencies) {
        if (
            !expectedPaths.has(dependency.from) ||
            !expectedPaths.has(dependency.to)
        ) {
            throw new Error(
                `MECE relation ${dependency.id} references a source outside the snapshot.`,
            );
        }
        if (
            !requiredSources.includes(dependency.from) ||
            !requiredSources.includes(dependency.to)
        ) {
            throw new Error(
                `MECE relation ${dependency.id} is not fully covered by requiredSources.`,
            );
        }
    }
    return {
        requiredSources,
        sourceIds: sortedUnique(sourceIds),
        missingSources: sortedUnique(missingSources),
        dependencyRelations: dependencies.toSorted((left, right) =>
            compareStrings(left.id, right.id),
        ),
    };
};

type ObligationSpec =
    | { kind: "global"; id: string; scopeId: string; rule: AuditRuleDefinition }
    | {
          kind: "file";
          id: string;
          scopeId: string;
          rule: AuditRuleDefinition;
          filePath: string;
      }
    | {
          kind: "relation";
          id: string;
          scopeId: string;
          rule: AuditRuleDefinition;
          relation: AuditDependencyRelation;
      };

const createObligationSpecs = (
    input: ReviewInput,
    rules: readonly AuditRuleDefinition[],
) => {
    const specs: ObligationSpec[] = [];
    const enabledRules = rules.filter(({ enabled }) => enabled);
    for (const rule of enabledRules) {
        if (rule.scope === "global") {
            const scopeId = input.source === "project" ? "project" : "diff";
            specs.push({
                kind: "global",
                id: `${scopeId}:${rule.id}`,
                scopeId,
                rule,
            });
            continue;
        }
        if (rule.scope === "file") {
            if (input.sourceContext.length === 0) {
                throw new Error(
                    `File-scoped MECE rule ${rule.id} has no collected source files.`,
                );
            }
            for (const file of input.sourceContext) {
                const scopeId = `file:${hash(file.path)}`;
                specs.push({
                    kind: "file",
                    id: `${scopeId}:${rule.id}`,
                    scopeId,
                    rule,
                    filePath: file.path,
                });
            }
            continue;
        }
        for (const relation of rule.dependencyRelations) {
            const scopeId = `relation:${hashJson({ ruleId: rule.id, relationId: relation.id })}`;
            specs.push({
                kind: "relation",
                id: `${scopeId}:${rule.id}`,
                scopeId,
                rule,
                relation,
            });
        }
    }
    return specs.toSorted((left, right) => compareStrings(left.id, right.id));
};

const sanitizeUsage = (attempts: readonly SystemOneUsageAttempt[]) => {
    const seenAttempts = new Set<string>();
    return attempts.map((attempt) => {
        const validUsage =
            "input" in attempt.usage
                ? typeof attempt.usage.unit === "string" &&
                  attempt.usage.unit.length > 0 &&
                  Number.isSafeInteger(attempt.usage.input) &&
                  attempt.usage.input >= 0 &&
                  Number.isSafeInteger(attempt.usage.output) &&
                  attempt.usage.output >= 0
                : attempt.usage.unit === "unknown";
        if (
            (attempt.phase !== "evaluation" &&
                attempt.phase !== "conformance") ||
            !Number.isSafeInteger(attempt.attempt) ||
            attempt.attempt < 1 ||
            typeof attempt.retry !== "boolean" ||
            (attempt.outcome !== "succeeded" &&
                attempt.outcome !== "failed" &&
                attempt.outcome !== "unknown") ||
            !Number.isSafeInteger(attempt.httpStatus) ||
            (attempt.httpStatus !== 0 &&
                (attempt.httpStatus < 100 || attempt.httpStatus > 599)) ||
            !validUsage ||
            seenAttempts.has(`${attempt.phase}:${attempt.attempt}`)
        ) {
            throw new Error("MECE usage evidence is invalid.");
        }
        seenAttempts.add(`${attempt.phase}:${attempt.attempt}`);
        return {
            phase: attempt.phase,
            attempt: attempt.attempt,
            retry: attempt.retry,
            outcome: attempt.outcome,
            httpStatus: attempt.httpStatus,
            usage:
                "input" in attempt.usage
                    ? {
                          unit: attempt.usage.unit,
                          input: attempt.usage.input,
                          output: attempt.usage.output,
                      }
                    : { unit: "unknown" as const },
        };
    });
};

const sanitizeFailureReportUsage = (
    attempts: readonly SystemOneUsageAttempt[],
) => {
    sanitizeUsage(attempts);
    const knownUnits = ["tokens", "neurons", "credits", "requests"];
    return attempts.map((attempt) => {
        const { usage } = attempt;
        if (!("input" in usage)) {
            return {
                ...attempt,
                usage: { unit: "unknown" },
            } satisfies SystemOneUsageAttempt;
        }
        const unit: SystemOneUsageUnit = knownUnits.includes(usage.unit)
            ? usage.unit
            : `provider-unit:${hash(usage.unit).slice(0, 16)}`;
        return {
            ...attempt,
            usage: { unit, input: usage.input, output: usage.output },
        } satisfies SystemOneUsageAttempt;
    });
};

export type MeceFailureCode =
    | "request-not-admitted"
    | "request-not-sent"
    | "provider-evaluation-failed"
    | "answer-malformed";

const safeFailureReason = (
    code: MeceFailureCode,
    reasonCodes: readonly string[] = [],
) => {
    switch (code) {
        case "request-not-admitted":
            return reasonCodes.length === 0
                ? "Request failed local capability or budget admission."
                : `Request failed local capability or budget admission: ${reasonCodes.join(", ")}.`;
        case "request-not-sent":
            return "Request was not sent.";
        case "provider-evaluation-failed":
            return "Provider evaluation did not complete successfully.";
        case "answer-malformed":
            return "Provider result failed MECE response validation.";
    }
};

const questionStateForFailureCode = (code: MeceFailureCode) => {
    switch (code) {
        case "request-not-admitted":
        case "request-not-sent":
            return "generated-not-sent" as const;
        case "provider-evaluation-failed":
            return "sent-unanswered" as const;
        case "answer-malformed":
            return "answer-malformed" as const;
    }
};

class MeceProviderResultValidationError extends Error {
    readonly code = "answer-malformed";

    constructor() {
        super("Provider result failed MECE response validation.");
        this.name = "MeceProviderResultValidationError";
    }
}

const requestPayload = (plannedRequest: MecePlannedRequest) => {
    const { plannedRequestHash: _plannedRequestHash, ...payload } =
        plannedRequest;
    return payload;
};

const assertPlannedRequest = (
    plan: MecePlan,
    plannedRequest: MecePlannedRequest,
) => {
    const knownRequest = plan.requests.find(
        ({ id }) => id === plannedRequest.id,
    );
    if (
        knownRequest === undefined ||
        knownRequest.plannedRequestHash !== plannedRequest.plannedRequestHash ||
        hashJson(requestPayload(knownRequest)) !==
            knownRequest.plannedRequestHash ||
        hashJson(requestPayload(plannedRequest)) !==
            plannedRequest.plannedRequestHash
    ) {
        throw new Error("MECE request does not match its immutable plan.");
    }
};

/** Creates immutable, exact-coverage obligations and budgeted requests for one review input. */
const buildMecePlan = (
    input: ReviewInput,
    binding: SystemOneProviderModelBinding,
    options: CreateMecePlanOptions,
) => {
    const sourceManifest = buildSourceManifest(input);
    const loaded = questionsAndRules(input, options);
    const ruleManifestRules = loaded.rules.map((rule) => ({
        ...rule,
        definitionHash: hashJson(rule),
    }));
    const disabledRules = ruleManifestRules
        .filter(({ enabled }) => !enabled)
        .map((rule) => ({
            id: rule.id,
            version: rule.version,
            definitionHash: rule.definitionHash,
            exclusionReason: rule.exclusionReason,
        }));
    const loadedRuleIds = ruleManifestRules
        .filter(({ enabled }) => enabled)
        .map(({ id }) => id);
    const ruleManifestHash = hashJson({
        expectedRuleIds: loaded.expectedRuleIds,
        loadedRuleIds,
        disabledRules,
        rules: ruleManifestRules,
    });
    const questionDefinitions = loaded.rules
        .filter(({ enabled }) => enabled)
        .map((rule) => {
            const question = loaded.questions[rule.questionId];
            if (question === undefined)
                throw new Error(`MECE question ${rule.questionId} is missing.`);
            return {
                id: rule.questionId,
                version: 1,
                hash: hashJson({ id: rule.questionId, version: 1, question }),
                parentRule: { id: rule.parentRuleId, version: rule.version },
            };
        })
        .toSorted((left, right) => compareStrings(left.id, right.id));
    const questionManifestHash = hashJson(questionDefinitions);
    const planId = `mece:${hashJson({
        snapshotHash: sourceManifest.snapshotHash,
        ruleManifestHash,
        questionManifestHash,
    })}`;
    const obligationSpecs = createObligationSpecs(input, loaded.rules);
    const obligations = obligationSpecs
        .map((obligation) => ({
            id: obligation.id,
            scopeId: obligation.scopeId,
            ruleId: obligation.rule.id,
            questionId: obligation.rule.questionId,
            ...(obligation.kind === "file"
                ? { filePath: obligation.filePath }
                : {}),
            ...(obligation.kind === "relation"
                ? { relationId: obligation.relation.id }
                : {}),
        }))
        .toSorted((left, right) => compareStrings(left.id, right.id));
    const contextPlans = obligationSpecs
        .map((obligation) => {
            const relation =
                obligation.kind === "relation"
                    ? obligation.relation
                    : undefined;
            const filePath =
                obligation.kind === "file" ? obligation.filePath : undefined;
            const sources = resolveRuleSources(
                input,
                sourceManifest,
                obligation.rule,
                filePath,
                relation,
            );
            const question = loaded.questions[obligation.rule.questionId];
            if (question === undefined)
                throw new Error(
                    `MECE question ${obligation.rule.questionId} is missing.`,
                );
            return createContextPlan(
                input,
                {
                    obligationId: obligation.id,
                    ruleId: obligation.rule.id,
                    questionId: obligation.rule.questionId,
                    scopeId: obligation.scopeId,
                    ...sources,
                    question,
                    partitioned: obligation.kind !== "global",
                },
                binding,
                {
                    ...(options.detailFocusPolicy === undefined
                        ? {}
                        : { detailFocusPolicy: options.detailFocusPolicy }),
                    experimentalOptIn: options.experimentalOptIn === true,
                },
            );
        })
        .toSorted((left, right) =>
            compareStrings(left.obligationId, right.obligationId),
        );

    const contextsByRequestKey = new Map<string, ContextPlan[]>();
    for (const contextPlan of contextPlans) {
        const requestKey = hashJson({
            scopeId: contextPlan.scopeId,
            stateHash: contextPlan.stateHash,
            sourceIds: contextPlan.sourceIds,
            missingSources: contextPlan.missingSources,
            dependencyRelations: contextPlan.dependencyRelations,
            capability: contextPlan.capability,
        });
        const existing = contextsByRequestKey.get(requestKey) ?? [];
        existing.push(contextPlan);
        contextsByRequestKey.set(requestKey, existing);
    }
    const requestForContexts = (contexts: readonly ContextPlan[]) => {
        const first = contexts[0];
        if (first === undefined)
            throw new Error("MECE request group is empty.");
        const questionEntries = contexts.map((contextPlan) => {
            const question =
                contextPlan.request.questions[contextPlan.questionId];
            if (question === undefined) {
                throw new Error(
                    `MECE question ${contextPlan.questionId} is missing.`,
                );
            }
            return [contextPlan.questionId, question] as const;
        });
        if (
            new Set(questionEntries.map(([id]) => id)).size !== contexts.length
        ) {
            throw new Error("MECE request batch duplicates a question ID.");
        }
        const questions = Object.fromEntries(
            questionEntries.toSorted(([left], [right]) =>
                compareStrings(left, right),
            ),
        );
        return {
            state: first.request.state,
            questions,
        } satisfies SystemOneRequest;
    };
    const maxQuestions =
        binding.capabilities.maxQuestions ?? Number.MAX_SAFE_INTEGER;
    const batchSize =
        Number.isSafeInteger(maxQuestions) && maxQuestions > 0
            ? maxQuestions
            : 1;
    const requests = [...contextsByRequestKey.entries()]
        .flatMap(([requestKey, groupedContexts]) => {
            const grouped = groupedContexts.toSorted((left, right) =>
                compareStrings(left.obligationId, right.obligationId),
            );
            const first = grouped[0];
            if (first === undefined)
                throw new Error("MECE request group is empty.");
            if (
                grouped.some(
                    (contextPlan) =>
                        contextPlan.hashes.state !== first.stateHash,
                )
            ) {
                throw new Error(
                    "MECE request group has incompatible context states.",
                );
            }
            const batches: ContextPlan[][] = [];
            let batch: ContextPlan[] = [];
            for (const contextPlan of grouped) {
                const candidate = [...batch, contextPlan];
                const candidateFits =
                    candidate.length <= batchSize &&
                    assessSystemOneRequestBudget(
                        requestForContexts(candidate),
                        binding,
                    ).admitted;
                if (batch.length > 0 && !candidateFits) {
                    batches.push(batch);
                    batch = [contextPlan];
                } else {
                    batch = candidate;
                }
            }
            if (batch.length > 0) batches.push(batch);
            return batches.map((currentBatch) => {
                const request = requestForContexts(currentBatch);
                const budget = assessSystemOneRequestBudget(request, binding);
                const reasons = new Set<string>(budget.reasons);
                for (const contextPlan of currentBatch) {
                    for (const reason of contextPlan.capability.reasons)
                        reasons.add(reason);
                }
                const obligationIds = currentBatch
                    .map(({ obligationId }) => obligationId)
                    .toSorted(compareStrings);
                const contextPlanIds = currentBatch
                    .map(({ id }) => id)
                    .toSorted(compareStrings);
                const id = `request:${hashJson({ planId, requestKey, obligationIds, contextPlanIds })}`;
                const hashes = hashSystemOneRequest(request, binding.modelId);
                const base = {
                    id,
                    scopeId: first.scopeId,
                    request,
                    obligationIds,
                    contextPlanIds,
                    hashes,
                    budget,
                    admitted: reasons.size === 0,
                    reasons: [...reasons].toSorted(compareStrings),
                };
                return {
                    ...base,
                    plannedRequestHash: hashJson(base),
                };
            });
        })
        .toSorted((left, right) => compareStrings(left.id, right.id));

    if (obligations.length === 0)
        throw new Error("MECE plan has no enabled obligations.");
    const ruleManifest = {
        expectedRuleIds: loaded.expectedRuleIds,
        loadedRuleIds,
        disabledRules,
        rules: ruleManifestRules,
        hash: ruleManifestHash,
    };
    const planBody = {
        version: 1 as const,
        id: planId,
        binding: structuredClone(binding),
        experimentalOptIn: options.experimentalOptIn === true,
        sourceManifest,
        snapshotHash: sourceManifest.snapshotHash,
        ruleManifest,
        ruleManifestHash,
        questionDefinitions,
        questionManifestHash,
        obligations,
        contextPlans,
        requests,
    };
    return deepFreeze({
        ...planBody,
        planHash: hashJson(planBody),
    });
};

export const createMecePlan = (
    input: ReviewInput,
    binding: SystemOneProviderModelBinding,
    options: CreateMecePlanOptions = {},
): DeepReadonly<ReturnType<typeof buildMecePlan>> => {
    const stableInput = structuredClone(input);
    const stableBinding = structuredClone(binding);
    const stableOptions = structuredClone(options);
    const plan = buildMecePlan(stableInput, stableBinding, stableOptions);
    assertPlanIntegrity(plan);
    return plan;
};

export type MecePlan = ReturnType<typeof createMecePlan>;
export type MecePlannedRequest = MecePlan["requests"][number];

export type AuditEvaluationEvidence = {
    providerId: SystemOneResult["providerId"];
    modelId: SystemOneResult["modelId"];
    requestedModel: string;
    capabilityVersion: string;
    hashes: ReturnType<typeof hashSystemOneRequest>;
    questionHash: string;
    usage: readonly SystemOneUsageAttempt[];
};

export type AuditEvaluation = {
    obligationId: string;
    questionId: string;
    contextPlanId: string;
    requestId: string;
} & (
    | {
          questionState: "answered";
          status: ReviewStatus;
          probability: number;
          evidence: AuditEvaluationEvidence & { reportedModel: string };
      }
    | {
          questionState:
              | "generated-not-sent"
              | "sent-unanswered"
              | "answer-malformed";
          status: "ERROR";
          evidence: AuditEvaluationEvidence;
          error: {
              code: MeceFailureCode;
              reason: string;
              reasonCodes: readonly string[];
          };
      }
);

const plannedQuestionPlans = (
    plan: MecePlan,
    plannedRequest: MecePlannedRequest,
) =>
    plannedRequest.obligationIds.map((obligationId) => {
        const contextPlan = plan.contextPlans.find(
            ({ obligationId: id }) => id === obligationId,
        );
        const obligation = plan.obligations.find(
            ({ id }) => id === obligationId,
        );
        if (contextPlan === undefined || obligation === undefined) {
            throw new Error(
                "MECE request references an unknown obligation or context plan.",
            );
        }
        if (!plannedRequest.contextPlanIds.includes(contextPlan.id)) {
            throw new Error(
                "MECE request context-plan assignment does not match its obligation.",
            );
        }
        const questionDefinition = plan.questionDefinitions.find(
            ({ id }) => id === contextPlan.questionId,
        );
        const ruleDefinition = plan.ruleManifest.rules.find(
            ({ id }) => id === obligation.ruleId,
        );
        const question =
            plannedRequest.request.questions[obligation.questionId];
        const contextQuestion =
            contextPlan.request.questions[obligation.questionId];
        const contextHashes = hashSystemOneRequest(
            contextPlan.request,
            plan.binding.modelId,
        );
        if (
            questionDefinition === undefined ||
            ruleDefinition === undefined ||
            contextPlan.ruleId !== obligation.ruleId ||
            contextPlan.questionId !== obligation.questionId ||
            contextPlan.scopeId !== obligation.scopeId ||
            question === undefined ||
            contextQuestion === undefined ||
            Object.keys(contextPlan.request.questions).length !== 1 ||
            hashJson(question) !== hashJson(contextQuestion) ||
            questionDefinition.hash !==
                hashJson({
                    id: questionDefinition.id,
                    version: questionDefinition.version,
                    question,
                }) ||
            contextPlan.stateHash !== contextHashes.state ||
            contextPlan.questionHash !== contextHashes.questions ||
            contextPlan.stateHash !== plannedRequest.hashes.state ||
            questionDefinition.parentRule.id !== ruleDefinition.parentRuleId ||
            questionDefinition.parentRule.version !== ruleDefinition.version
        ) {
            throw new Error(
                "MECE question, context, or parent identity does not match its obligation.",
            );
        }
        return { obligation, contextPlan, questionDefinition };
    });

const auditIdentityFor = (
    plan: MecePlan,
    plannedRequest: MecePlannedRequest,
) => ({
    planId: plan.id,
    snapshotHash: plan.snapshotHash,
    ruleManifestHash: plan.ruleManifestHash,
    scopeId: plannedRequest.scopeId,
    contextPlanIds: plannedRequest.contextPlanIds,
    obligationIds: plannedRequest.obligationIds,
});

/** Creates the canonical provider context bound to an admitted planned request. */
export const meceEvaluationContext = (
    plan: MecePlan,
    plannedRequest: MecePlannedRequest,
) => {
    assertPlannedRequest(plan, plannedRequest);
    if (!plannedRequest.admitted) {
        throw new Error(
            "MECE cannot create a provider context for a request that failed admission.",
        );
    }
    return deepFreeze({
        evaluationId: plannedRequest.id,
        modelId: plan.binding.modelId,
        experimentalOptIn: plan.experimentalOptIn,
        usagePhase: "evaluation" as const,
        audit: auditIdentityFor(plan, plannedRequest),
    } satisfies SystemOneEvaluationContext);
};

const validateResult = (
    plan: MecePlan,
    plannedRequest: MecePlannedRequest,
    result: SystemOneResult,
) => {
    assertPlannedRequest(plan, plannedRequest);
    if (!plannedRequest.admitted)
        throw new Error(
            "MECE cannot evaluate a request that failed admission.",
        );
    const hashes = hashSystemOneRequest(
        plannedRequest.request,
        plan.binding.modelId,
    );
    if (hashJson(hashes) !== hashJson(plannedRequest.hashes)) {
        throw new Error("MECE planned request hashes are inconsistent.");
    }
    const questionIds = Object.keys(plannedRequest.request.questions);
    const answerIds = Object.keys(result.answers);
    if (
        !sameStringSet(questionIds, result.questionIds) ||
        !sameStringSet(questionIds, answerIds)
    ) {
        throw new Error(
            "MECE result question and answer IDs do not match the planned request.",
        );
    }
    if (
        result.providerId !== plan.binding.providerId ||
        result.modelId !== plan.binding.modelId ||
        result.requestedModel !== plan.binding.requestModel ||
        result.reportedModel !== plan.binding.responseModel ||
        result.capabilityVersion !==
            plan.binding.capabilities.capabilityVersion ||
        result.context.evaluationId !== plannedRequest.id ||
        result.context.modelId !== plan.binding.modelId ||
        result.context.experimentalOptIn !== plan.experimentalOptIn ||
        result.context.usagePhase !== "evaluation" ||
        hashJson(result.context.audit) !==
            hashJson(auditIdentityFor(plan, plannedRequest)) ||
        hashJson(result.hashes) !== hashJson(hashes)
    ) {
        throw new Error(
            "MECE result provider, model, capability, request, or context identity does not match.",
        );
    }
    const usages = sanitizeUsage(result.usage);
    if (usages.some(({ phase }) => phase !== "evaluation")) {
        throw new Error(
            "MECE evaluation result contains non-evaluation usage evidence.",
        );
    }
    if (
        usages.length === 0 ||
        !usages.some(({ outcome }) => outcome === "succeeded")
    ) {
        throw new Error(
            "MECE successful evaluation has no successful usage attempt.",
        );
    }
    for (const answer of Object.values(result.answers)) {
        if (
            answer.type !== "noul" ||
            !Number.isFinite(answer.noul) ||
            answer.noul < 0 ||
            answer.noul > 1
        ) {
            throw new Error("MECE result contains an invalid Noul answer.");
        }
    }
    return { hashes, usages };
};

/** Validates one complete provider result and emits a sanitized evaluation per obligation. */
export const createMeceEvaluation = (
    plan: MecePlan,
    plannedRequest: MecePlannedRequest,
    result: SystemOneResult,
) => {
    assertPlannedRequest(plan, plannedRequest);
    if (!plannedRequest.admitted) {
        throw new Error(
            "MECE cannot evaluate a request that failed admission.",
        );
    }
    let validated: ReturnType<typeof validateResult>;
    try {
        validated = validateResult(plan, plannedRequest, result);
    } catch {
        throw new MeceProviderResultValidationError();
    }
    const questions = plannedQuestionPlans(plan, plannedRequest);
    return deepFreeze(
        questions.map(({ obligation, contextPlan, questionDefinition }) => {
            const answer: SystemOneAnswer | undefined =
                result.answers[obligation.questionId];
            if (answer === undefined || answer.type !== "noul") {
                throw new Error(
                    `MECE result is missing Noul answer ${obligation.questionId}.`,
                );
            }
            return {
                obligationId: obligation.id,
                questionId: obligation.questionId,
                contextPlanId: contextPlan.id,
                requestId: plannedRequest.id,
                questionState: "answered" as const,
                probability: answer.noul,
                status: classify(answer.noul),
                evidence: {
                    providerId: result.providerId,
                    modelId: result.modelId,
                    requestedModel: result.requestedModel,
                    reportedModel: result.reportedModel,
                    capabilityVersion: result.capabilityVersion,
                    hashes: validated.hashes,
                    questionHash: questionDefinition.hash,
                    usage: validated.usages,
                },
            } satisfies AuditEvaluation;
        }),
    );
};

/** Records a failed request without inventing provider answers or losing usage attempts. */
export const createFailedMeceEvaluations = (
    plan: MecePlan,
    plannedRequest: MecePlannedRequest,
    reason: unknown,
    usage: readonly SystemOneUsageAttempt[] = [],
    options: { code?: MeceFailureCode } = {},
) => {
    assertPlannedRequest(plan, plannedRequest);
    const questionPlans = plannedQuestionPlans(plan, plannedRequest);
    const usages = sanitizeUsage(usage);
    if (
        (!plannedRequest.admitted &&
            (usages.length > 0 ||
                (options.code !== undefined &&
                    options.code !== "request-not-admitted"))) ||
        (plannedRequest.admitted && options.code === "request-not-admitted")
    ) {
        throw new Error(
            "MECE failure stage conflicts with request admission or usage evidence.",
        );
    }
    if (usages.some(({ phase }) => phase !== "evaluation")) {
        throw new Error(
            "MECE failed evaluation contains non-evaluation usage evidence.",
        );
    }
    const code =
        options.code ??
        (!plannedRequest.admitted
            ? "request-not-admitted"
            : reason instanceof MeceProviderResultValidationError
              ? "answer-malformed"
              : "provider-evaluation-failed");
    const questionState = questionStateForFailureCode(code);
    const reasonCodes = plannedRequest.admitted
        ? [code]
        : plannedRequest.reasons;
    const failureReason = safeFailureReason(code, reasonCodes);
    return deepFreeze(
        questionPlans.map(
            ({ obligation, contextPlan, questionDefinition }) =>
                ({
                    obligationId: obligation.id,
                    questionId: obligation.questionId,
                    contextPlanId: contextPlan.id,
                    requestId: plannedRequest.id,
                    questionState,
                    status: "ERROR" as const,
                    evidence: {
                        providerId: plan.binding.providerId,
                        modelId: plan.binding.modelId,
                        requestedModel: plan.binding.requestModel,
                        capabilityVersion:
                            plan.binding.capabilities.capabilityVersion,
                        hashes: plannedRequest.hashes,
                        questionHash: questionDefinition.hash,
                        usage: usages,
                    },
                    error: { code, reason: failureReason, reasonCodes },
                }) satisfies AuditEvaluation,
        ),
    );
};

const evaluationPayload = (evaluation: AuditEvaluation) => {
    if (evaluation.status === "ERROR") {
        return {
            obligationId: evaluation.obligationId,
            questionId: evaluation.questionId,
            contextPlanId: evaluation.contextPlanId,
            requestId: evaluation.requestId,
            questionState: evaluation.questionState,
            status: evaluation.status,
            evidence: evaluation.evidence,
            error: evaluation.error,
        };
    }
    return {
        obligationId: evaluation.obligationId,
        questionId: evaluation.questionId,
        contextPlanId: evaluation.contextPlanId,
        requestId: evaluation.requestId,
        questionState: evaluation.questionState,
        status: evaluation.status,
        probability: evaluation.probability,
        evidence: evaluation.evidence,
    };
};

const contextPlanCertificateRecord = (
    contextPlan: MecePlan["contextPlans"][number],
) => ({
    id: contextPlan.id,
    obligationId: contextPlan.obligationId,
    ruleId: contextPlan.ruleId,
    questionId: contextPlan.questionId,
    scopeId: contextPlan.scopeId,
    requiredSources: contextPlan.requiredSources,
    sourceIds: contextPlan.sourceIds,
    missingSources: contextPlan.missingSources,
    dependencyRelations: contextPlan.dependencyRelations,
    includedChunks: contextPlan.includedChunks,
    byteCoverage: contextPlan.byteCoverage,
    stateHash: contextPlan.stateHash,
    questionHash: contextPlan.questionHash,
    budget: contextPlan.budget,
    capability: contextPlan.capability,
    binding: contextPlan.binding,
});

export type MeceCertificateRequest = {
    id: string;
    plannedRequestHash: string;
    requestHash: string;
    stateHash: string;
    questionSetHash: string;
    scopeId: string;
    obligationIds: readonly string[];
    contextPlanIds: readonly string[];
    usage: readonly SystemOneUsageAttempt[];
};

export type MeceCertificate = {
    version: 1;
    planId: string;
    planHash: string;
    snapshotHash: string;
    ruleManifestHash: string;
    questionManifestHash: string;
    snapshotManifest: SourceManifest;
    ruleManifest: MecePlan["ruleManifest"];
    questionDefinitions: MecePlan["questionDefinitions"];
    obligations: MecePlan["obligations"];
    planned: readonly string[];
    contextPlans: readonly ReturnType<typeof contextPlanCertificateRecord>[];
    evaluated: readonly string[];
    evaluations: readonly AuditEvaluation[];
    aggregated: readonly string[];
    aggregation: {
        method: "one-answer-per-obligation";
        obligationIds: readonly string[];
        results: readonly {
            obligationId: string;
            probability: number;
            status: ReviewStatus;
        }[];
        hash: string;
    };
    statuses: readonly {
        obligationId: string;
        evaluation: "complete";
        aggregation: "complete";
        certificate: "complete";
    }[];
    requests: readonly MeceCertificateRequest[];
    usage: {
        attempts: readonly SystemOneUsageAttempt[];
        summary: ReturnType<typeof summarizeSystemOneUsage>;
    };
    integrity: {
        status: "verified";
        planHash: string;
        snapshotHash: string;
        ruleManifestHash: string;
        questionManifestHash: string;
    };
    conformance: {
        provider: SystemOneProviderModelBinding["capabilities"]["conformance"];
        localSourceByteCoverage: "complete";
        localRequestHashBinding: "verified";
    };
    readiness: SystemOneProviderModelBinding["capabilities"]["readiness"] & {
        status: "ready" | "pending-evidence" | "experimental-opt-in";
    };
    certificateHash: string;
};

const validateEvaluationSet = (
    plan: MecePlan,
    evaluations: readonly AuditEvaluation[],
) => {
    const obligationIds = plan.obligations.map(({ id }) => id);
    exactSet(
        obligationIds,
        evaluations.map(({ obligationId }) => obligationId),
        "evaluation obligation IDs",
    );
    const requestIds = new Set(plan.requests.map(({ id }) => id));
    const contextByObligation = new Map(
        plan.contextPlans.map((contextPlan) => [
            contextPlan.obligationId,
            contextPlan,
        ]),
    );
    const obligationById = new Map(
        plan.obligations.map((obligation) => [obligation.id, obligation]),
    );
    for (const evaluation of evaluations) {
        const contextPlan = contextByObligation.get(evaluation.obligationId);
        const obligation = obligationById.get(evaluation.obligationId);
        if (
            contextPlan === undefined ||
            obligation === undefined ||
            !requestIds.has(evaluation.requestId) ||
            evaluation.contextPlanId !== contextPlan.id ||
            evaluation.questionId !== obligation.questionId ||
            evaluation.status === "ERROR" ||
            evaluation.questionState !== "answered" ||
            evaluation.probability === undefined ||
            !Number.isFinite(evaluation.probability) ||
            evaluation.probability < 0 ||
            evaluation.probability > 1 ||
            evaluation.status !== classify(evaluation.probability) ||
            evaluation.evidence.questionHash !==
                plan.questionDefinitions.find(
                    ({ id }) => id === evaluation.questionId,
                )?.hash
        ) {
            throw new Error(
                "MECE evaluation lifecycle or result evidence is incomplete.",
            );
        }
        const plannedRequest = plan.requests.find(
            ({ id }) => id === evaluation.requestId,
        );
        if (
            plannedRequest === undefined ||
            !plannedRequest.obligationIds.includes(evaluation.obligationId) ||
            !plannedRequest.contextPlanIds.includes(evaluation.contextPlanId) ||
            hashJson(evaluation.evidence.hashes) !==
                hashJson(plannedRequest.hashes) ||
            evaluation.evidence.providerId !== plan.binding.providerId ||
            evaluation.evidence.modelId !== plan.binding.modelId ||
            evaluation.evidence.requestedModel !== plan.binding.requestModel ||
            evaluation.evidence.reportedModel !== plan.binding.responseModel ||
            evaluation.evidence.capabilityVersion !==
                plan.binding.capabilities.capabilityVersion
        ) {
            throw new Error(
                "MECE evaluation is not bound to its planned request.",
            );
        }
        sanitizeUsage(evaluation.evidence.usage);
    }
    for (const plannedRequest of plan.requests) {
        const perRequest = evaluations.filter(
            ({ requestId }) => requestId === plannedRequest.id,
        );
        exactSet(
            plannedRequest.obligationIds,
            perRequest.map(({ obligationId }) => obligationId),
            "request evaluation IDs",
        );
        const usageHashes = sortedUnique(
            perRequest.map(({ evidence }) => hashJson(evidence.usage)),
        );
        if (usageHashes.length !== 1) {
            throw new Error(
                "MECE request usage evidence is inconsistent across its evaluations.",
            );
        }
    }
    exactSet(
        obligationIds,
        plan.contextPlans.map(({ obligationId }) => obligationId),
        "context-plan obligation IDs",
    );
    exactSet(
        obligationIds,
        plan.requests.flatMap(({ obligationIds: ids }) => ids),
        "planned request obligation IDs",
    );
    return evaluations.toSorted((left, right) =>
        compareStrings(left.obligationId, right.obligationId),
    );
};

const validateFailureEvaluationSet = (
    plan: MecePlan,
    evaluations: readonly AuditEvaluation[],
) => {
    const obligationIds = plan.obligations.map(({ id }) => id);
    exactSet(
        obligationIds,
        evaluations.map(({ obligationId }) => obligationId),
        "failure-report evaluation IDs",
    );
    const contexts = new Map(
        plan.contextPlans.map((contextPlan) => [
            contextPlan.obligationId,
            contextPlan,
        ]),
    );
    const obligations = new Map(
        plan.obligations.map((obligation) => [obligation.id, obligation]),
    );
    for (const evaluation of evaluations) {
        const contextPlan = contexts.get(evaluation.obligationId);
        const obligation = obligations.get(evaluation.obligationId);
        const request = plan.requests.find(
            ({ id }) => id === evaluation.requestId,
        );
        const questionDefinition = plan.questionDefinitions.find(
            ({ id }) => id === evaluation.questionId,
        );
        if (
            contextPlan === undefined ||
            obligation === undefined ||
            request === undefined ||
            questionDefinition === undefined ||
            contextPlan.id !== evaluation.contextPlanId ||
            obligation.questionId !== evaluation.questionId ||
            !request.obligationIds.includes(evaluation.obligationId) ||
            !request.contextPlanIds.includes(evaluation.contextPlanId) ||
            questionDefinition.hash !== evaluation.evidence.questionHash ||
            hashJson(evaluation.evidence.hashes) !== hashJson(request.hashes) ||
            evaluation.evidence.providerId !== plan.binding.providerId ||
            evaluation.evidence.modelId !== plan.binding.modelId ||
            evaluation.evidence.requestedModel !== plan.binding.requestModel ||
            evaluation.evidence.capabilityVersion !==
                plan.binding.capabilities.capabilityVersion
        ) {
            throw new Error(
                "MECE failure report contains an evaluation outside its planned binding.",
            );
        }
        const usage = sanitizeUsage(evaluation.evidence.usage);
        if (evaluation.status === "ERROR") {
            const expectedReasonCodes = request.admitted
                ? [evaluation.error.code]
                : request.reasons;
            const codeMatchesAdmission = request.admitted
                ? evaluation.error.code !== "request-not-admitted"
                : evaluation.error.code === "request-not-admitted";
            const expectedQuestionState = questionStateForFailureCode(
                evaluation.error.code,
            );
            if (
                evaluation.error.reason !==
                    safeFailureReason(
                        evaluation.error.code,
                        evaluation.error.reasonCodes,
                    ) ||
                hashJson(evaluation.error.reasonCodes) !==
                    hashJson(expectedReasonCodes) ||
                !codeMatchesAdmission ||
                evaluation.questionState !== expectedQuestionState
            ) {
                throw new Error(
                    "MECE failure report contains an invalid failed-question lifecycle.",
                );
            }
        } else if (
            evaluation.questionState !== "answered" ||
            !Number.isFinite(evaluation.probability) ||
            evaluation.probability < 0 ||
            evaluation.probability > 1 ||
            evaluation.status !== classify(evaluation.probability) ||
            evaluation.evidence.reportedModel !== plan.binding.responseModel ||
            usage.length === 0 ||
            !usage.some(({ outcome }) => outcome === "succeeded")
        ) {
            throw new Error(
                "MECE failure report contains an invalid answered-question lifecycle.",
            );
        }
    }
    for (const request of plan.requests) {
        const requestEvaluations = evaluations.filter(
            ({ requestId }) => requestId === request.id,
        );
        exactSet(
            request.obligationIds,
            requestEvaluations.map(({ obligationId }) => obligationId),
            "failure-report request IDs",
        );
        if (
            sortedUnique(
                requestEvaluations.map(({ questionState }) => questionState),
            ).length !== 1 ||
            sortedUnique(
                requestEvaluations.map(({ evidence }) =>
                    hashJson(evidence.usage),
                ),
            ).length !== 1
        ) {
            throw new Error(
                "MECE request has inconsistent terminal states or usage in the failure report.",
            );
        }
    }
    return evaluations.toSorted((left, right) =>
        compareStrings(left.obligationId, right.obligationId),
    );
};

/** Produces a sanitized terminal-state report when no complete certificate can be issued. */
export const createMeceFailureReport = (
    plan: MecePlan,
    evaluations: readonly AuditEvaluation[],
) => {
    assertPlanIntegrity(plan);
    const verified = validateFailureEvaluationSet(plan, evaluations);
    const failures = verified.filter(
        (
            evaluation,
        ): evaluation is Extract<AuditEvaluation, { status: "ERROR" }> =>
            evaluation.status === "ERROR",
    );
    if (failures.length === 0)
        throw new Error(
            "MECE failure report requires at least one failed obligation.",
        );
    const obligationIds = plan.obligations
        .map(({ id }) => id)
        .toSorted(compareStrings);
    const body = {
        version: 1 as const,
        planId: plan.id,
        planHash: plan.planHash,
        snapshotHash: plan.snapshotHash,
        ruleManifestHash: plan.ruleManifestHash,
        questionManifestHash: plan.questionManifestHash,
        planned: obligationIds,
        contextPlanned: plan.contextPlans
            .map(({ obligationId, id }) => ({ obligationId, id }))
            .toSorted((left, right) =>
                compareStrings(left.obligationId, right.obligationId),
            ),
        evaluated: obligationIds,
        lifecycle: verified.map(
            ({
                obligationId,
                questionId,
                contextPlanId,
                requestId,
                questionState,
                status,
            }) => ({
                obligationId,
                questionId,
                contextPlanId,
                requestId,
                questionState,
                status,
            }),
        ),
        errors: failures.map(({ obligationId, requestId, error }) => ({
            obligationId,
            requestId,
            code: error.code,
            reason: error.reason,
            reasonCodes: error.reasonCodes,
        })),
        requests: plan.requests.map((request) => {
            const requestEvaluation = verified.find(
                ({ requestId }) => requestId === request.id,
            );
            const usage = sanitizeFailureReportUsage(
                requestEvaluation?.evidence.usage ?? [],
            );
            return {
                id: request.id,
                plannedRequestHash: request.plannedRequestHash,
                requestHash: request.hashes.request,
                stateHash: request.hashes.state,
                questionSetHash: request.hashes.questions,
                obligationIds: request.obligationIds,
                contextPlanIds: request.contextPlanIds,
                usage,
                usageSummary: summarizeSystemOneUsage(usage),
            };
        }),
        aggregated: [],
        aggregation: "not-issued" as const,
        certificate: "not-issued" as const,
        failureCount: failures.length,
    };
    return deepFreeze({ ...body, hash: hashJson(body) });
};

const planBody = (plan: MecePlan) => {
    const { planHash: _planHash, ...body } = plan;
    return body;
};

const readinessFor = (binding: SystemOneProviderModelBinding) => ({
    ...structuredClone(binding.capabilities.readiness),
    status:
        binding.capabilities.readiness.eligibility === "experimental-opt-in"
            ? ("experimental-opt-in" as const)
            : binding.capabilities.readiness.validation === "self-audited"
              ? ("ready" as const)
              : ("pending-evidence" as const),
});

const assertPlanIntegrity = (plan: MecePlan) => {
    if (hashJson(planBody(plan)) !== plan.planHash) {
        throw new Error("MECE plan hash does not match its contents.");
    }
    if (
        plan.sourceManifest.hash !==
            hashJson(
                (({ hash: _hash, ...body }) => body)(plan.sourceManifest),
            ) ||
        plan.snapshotHash !== plan.sourceManifest.snapshotHash ||
        plan.id !==
            `mece:${hashJson({
                snapshotHash: plan.snapshotHash,
                ruleManifestHash: plan.ruleManifestHash,
                questionManifestHash: plan.questionManifestHash,
            })}` ||
        plan.ruleManifest.hash !== plan.ruleManifestHash ||
        plan.ruleManifest.hash !==
            hashJson({
                expectedRuleIds: plan.ruleManifest.expectedRuleIds,
                loadedRuleIds: plan.ruleManifest.loadedRuleIds,
                disabledRules: plan.ruleManifest.disabledRules,
                rules: plan.ruleManifest.rules,
            }) ||
        plan.questionManifestHash !== hashJson(plan.questionDefinitions)
    ) {
        throw new Error("MECE plan manifests do not match their hashes.");
    }

    const rules = plan.ruleManifest.rules;
    const enabledRules = rules.filter(({ enabled }) => enabled);
    const disabledRules = rules
        .filter(({ enabled }) => !enabled)
        .map((rule) => ({
            id: rule.id,
            version: rule.version,
            definitionHash: rule.definitionHash,
            exclusionReason: rule.exclusionReason,
        }));
    exactSet(
        plan.ruleManifest.expectedRuleIds,
        rules.map(({ id }) => id),
        "rule manifest IDs",
    );
    exactSet(
        plan.ruleManifest.loadedRuleIds,
        enabledRules.map(({ id }) => id),
        "loaded rule IDs",
    );
    exactSet(
        disabledRules.map(({ id }) => id),
        plan.ruleManifest.disabledRules.map(({ id }) => id),
        "disabled rule IDs",
    );
    if (hashJson(disabledRules) !== hashJson(plan.ruleManifest.disabledRules)) {
        throw new Error(
            "MECE disabled-rule exclusions do not match the rule manifest.",
        );
    }
    for (const rule of rules) {
        const { definitionHash, ...definition } = rule;
        if (hashJson(definition) !== definitionHash) {
            throw new Error(
                `MECE rule definition hash does not match ${rule.id}.`,
            );
        }
    }

    const expectedPaths = plan.sourceManifest.expectedSources;
    const actualPaths = plan.sourceManifest.actualSources.map(
        ({ path }) => path,
    );
    const exclusionPaths = plan.sourceManifest.exclusions.map(
        ({ path }) => path,
    );
    const classifiedPaths = [...actualPaths, ...exclusionPaths];
    exactSet(expectedPaths, classifiedPaths, "source classifications");
    if (plan.sourceManifest.snapshot !== null) {
        exactSet(
            expectedPaths,
            plan.sourceManifest.snapshot.expectedSources,
            "snapshot sources",
        );
        exactSet(
            actualPaths,
            plan.sourceManifest.snapshot.files.map(({ path }) => path),
            "snapshot actual files",
        );
        if (
            plan.sourceManifest.snapshot.hash !== plan.snapshotHash ||
            !plan.sourceManifest.changedPaths.every((path) =>
                expectedPaths.includes(path),
            )
        ) {
            throw new Error(
                "MECE source snapshot hash or changed-path coverage does not match its manifest.",
            );
        }
        for (const source of plan.sourceManifest.actualSources) {
            const snapshotFile = plan.sourceManifest.snapshot.files.find(
                ({ path }) => path === source.path,
            );
            if (snapshotFile?.contentHash !== source.contentHash) {
                throw new Error(
                    `MECE snapshot content hash does not match ${source.path}.`,
                );
            }
        }
    } else {
        const changedPaths = plan.sourceManifest.changedPaths;
        if (changedPaths.length !== new Set(changedPaths).size) {
            throw new Error("MECE source manifest duplicates changed paths.");
        }
        exactSet(
            sortedUnique([...changedPaths, ...actualPaths, ...exclusionPaths]),
            expectedPaths,
            "independent expected source universe",
        );
    }

    exactSet(
        enabledRules.map(({ questionId }) => questionId),
        plan.questionDefinitions.map(({ id }) => id),
        "question manifest IDs",
    );
    const obligationIds = plan.obligations.map(({ id }) => id);
    exactSet(
        obligationIds,
        plan.contextPlans.map(({ obligationId }) => obligationId),
        "context plans",
    );
    exactSet(
        obligationIds,
        plan.requests.flatMap(({ obligationIds: ids }) => ids),
        "requests",
    );

    const contextByObligation = new Map(
        plan.contextPlans.map((contextPlan) => [
            contextPlan.obligationId,
            contextPlan,
        ]),
    );
    const obligationById = new Map(
        plan.obligations.map((obligation) => [obligation.id, obligation]),
    );
    const actualPathSet = new Set(actualPaths);
    for (const contextPlan of plan.contextPlans) {
        const obligation = obligationById.get(contextPlan.obligationId);
        const questionDefinition = plan.questionDefinitions.find(
            ({ id }) => id === contextPlan.questionId,
        );
        if (
            obligation === undefined ||
            questionDefinition === undefined ||
            contextPlan.ruleId !== obligation.ruleId ||
            contextPlan.questionId !== obligation.questionId ||
            contextPlan.scopeId !== obligation.scopeId
        ) {
            throw new Error(
                "MECE context plan identity does not match its obligation.",
            );
        }
        const contextHashes = hashSystemOneRequest(
            contextPlan.request,
            plan.binding.modelId,
        );
        const question = contextPlan.request.questions[contextPlan.questionId];
        if (
            Object.keys(contextPlan.request.questions).length !== 1 ||
            question === undefined ||
            contextPlan.stateHash !== contextHashes.state ||
            contextPlan.questionHash !== contextHashes.questions ||
            questionDefinition.hash !==
                hashJson({
                    id: questionDefinition.id,
                    version: questionDefinition.version,
                    question,
                })
        ) {
            throw new Error(
                "MECE context request does not match its question definition.",
            );
        }
        const contextIdentity = {
            obligationId: contextPlan.obligationId,
            ruleId: contextPlan.ruleId,
            questionId: contextPlan.questionId,
            scopeId: contextPlan.scopeId,
            requiredSources: contextPlan.requiredSources,
            sourceIds: contextPlan.sourceIds,
            missingSources: contextPlan.missingSources,
            dependencyRelations: contextPlan.dependencyRelations,
            includedChunks: contextPlan.includedChunks,
            stateHash: contextPlan.stateHash,
            questionHash: contextPlan.questionHash,
            binding: contextPlan.binding,
        };
        if (contextPlan.id !== `context:${hashJson(contextIdentity)}`) {
            throw new Error("MECE context plan ID does not bind its contents.");
        }

        const expectedMissing = contextPlan.requiredSources
            .filter(
                (source) => source !== "@diff" && !actualPathSet.has(source),
            )
            .toSorted(compareStrings);
        const expectedSourceIds = contextPlan.requiredSources
            .flatMap((source) =>
                source === "@diff"
                    ? plan.sourceManifest.diff === null
                        ? []
                        : ["diff"]
                    : actualPathSet.has(source)
                      ? [`file:${source}`]
                      : [],
            )
            .toSorted(compareStrings);
        exactSet(
            expectedMissing,
            contextPlan.missingSources,
            "context missing sources",
        );
        exactSet(
            expectedSourceIds,
            contextPlan.sourceIds,
            "context source IDs",
        );
        for (const relation of contextPlan.dependencyRelations) {
            if (
                !contextPlan.requiredSources.includes(relation.from) ||
                !contextPlan.requiredSources.includes(relation.to) ||
                !expectedPaths.includes(relation.from) ||
                !expectedPaths.includes(relation.to)
            ) {
                throw new Error(
                    `MECE relation ${relation.id} is not fully represented by its context plan.`,
                );
            }
        }

        const chunksBySource = new Map<
            string,
            ContextPlan["includedChunks"][number]
        >();
        for (const chunk of contextPlan.includedChunks) {
            if (chunksBySource.has(chunk.sourceId)) {
                throw new Error(
                    `MECE context plan duplicates source chunks for ${chunk.sourceId}.`,
                );
            }
            chunksBySource.set(chunk.sourceId, chunk);
            const source =
                chunk.sourceId === "diff"
                    ? plan.sourceManifest.diff
                    : plan.sourceManifest.actualSources.find(
                          ({ id }) => id === chunk.sourceId,
                      );
            if (
                source === null ||
                source === undefined ||
                chunk.startByte !== 0 ||
                chunk.endByte !== source.byteLength ||
                chunk.byteLength !== source.byteLength ||
                chunk.contentHash !== source.contentHash ||
                chunk.id !== `${chunk.sourceId}:0-${source.byteLength}`
            ) {
                throw new Error(
                    `MECE context chunk does not cover its source exactly: ${chunk.sourceId}.`,
                );
            }
        }
        exactSet(
            contextPlan.sourceIds,
            [...chunksBySource.keys()],
            "context chunk sources",
        );
        const totalBytes = contextPlan.includedChunks.reduce(
            (sum, chunk) => sum + chunk.byteLength,
            0,
        );
        const completeCoverage =
            expectedMissing.length === 0 &&
            contextPlan.includedChunks.every(
                (chunk) =>
                    chunk.sourceId === "diff" ||
                    plan.sourceManifest.actualSources.find(
                        ({ id }) => id === chunk.sourceId,
                    )?.truncated === false,
            );
        if (
            contextPlan.byteCoverage.coveredBytes !== totalBytes ||
            contextPlan.byteCoverage.totalBytes !== totalBytes ||
            contextPlan.byteCoverage.complete !== completeCoverage
        ) {
            throw new Error(
                "MECE context byte coverage does not match its included chunks.",
            );
        }
        const capability = filterSystemOneCapability(
            {
                request: contextPlan.request,
                missingSources: contextPlan.missingSources,
                byteCoverage: contextPlan.byteCoverage,
                binding: contextPlan.binding,
            },
            plan.binding,
            { experimentalOptIn: plan.experimentalOptIn },
        );
        if (
            hashJson(contextPlan.budget) !== hashJson(capability.budget) ||
            contextPlan.capability.admitted !== capability.admitted ||
            hashJson(contextPlan.capability.reasons) !==
                hashJson(capability.reasons)
        ) {
            throw new Error(
                "MECE context capability assessment does not match its binding.",
            );
        }
    }

    for (const request of plan.requests) {
        assertPlannedRequest(plan, request);
        const recomputed = hashSystemOneRequest(
            request.request,
            plan.binding.modelId,
        );
        if (hashJson(recomputed) !== hashJson(request.hashes)) {
            throw new Error(
                "MECE request content does not match its recorded hashes.",
            );
        }
        const contexts = request.obligationIds.map((id) =>
            contextByObligation.get(id),
        );
        if (contexts.some((contextPlan) => contextPlan === undefined)) {
            throw new Error("MECE request contains an unknown context plan.");
        }
        const includedContexts = contexts.filter(
            (contextPlan): contextPlan is ContextPlan =>
                contextPlan !== undefined,
        );
        exactSet(
            includedContexts.map(({ id }) => id),
            request.contextPlanIds,
            "request context plan IDs",
        );
        const requestKeys = sortedUnique(
            includedContexts.map((contextPlan) =>
                hashJson({
                    scopeId: contextPlan.scopeId,
                    stateHash: contextPlan.stateHash,
                    sourceIds: contextPlan.sourceIds,
                    missingSources: contextPlan.missingSources,
                    dependencyRelations: contextPlan.dependencyRelations,
                    capability: contextPlan.capability,
                }),
            ),
        );
        if (
            requestKeys.length !== 1 ||
            request.id !==
                `request:${hashJson({
                    planId: plan.id,
                    requestKey: requestKeys[0],
                    obligationIds: request.obligationIds,
                    contextPlanIds: request.contextPlanIds,
                })}`
        ) {
            throw new Error(
                "MECE request ID does not bind its grouped context plans.",
            );
        }
        const questionIds = includedContexts.map(
            ({ questionId }) => questionId,
        );
        exactSet(
            questionIds,
            Object.keys(request.request.questions),
            "request question IDs",
        );
        for (const contextPlan of includedContexts) {
            if (
                contextPlan.scopeId !== request.scopeId ||
                contextPlan.stateHash !== request.hashes.state ||
                hashJson(
                    contextPlan.request.questions[contextPlan.questionId],
                ) !==
                    hashJson(request.request.questions[contextPlan.questionId])
            ) {
                throw new Error(
                    "MECE request does not preserve its context-plan state and question.",
                );
            }
        }
        const budget = assessSystemOneRequestBudget(
            request.request,
            plan.binding,
        );
        const reasons = new Set<string>(budget.reasons);
        for (const contextPlan of includedContexts) {
            for (const reason of contextPlan.capability.reasons)
                reasons.add(reason);
        }
        const expectedReasons = [...reasons].toSorted(compareStrings);
        if (
            hashJson(request.budget) !== hashJson(budget) ||
            hashJson(request.reasons) !== hashJson(expectedReasons) ||
            request.admitted !== (expectedReasons.length === 0)
        ) {
            throw new Error(
                "MECE request admission does not match its context and budget.",
            );
        }
    }
};

/** Certifies exact plan, context, evaluation, aggregation, and request coverage. */
export const createMeceCertificate = (
    plan: MecePlan,
    evaluations: readonly AuditEvaluation[],
): MeceCertificate => {
    assertPlanIntegrity(plan);
    if (
        plan.sourceManifest.exclusions.some(
            ({ reason }) => reason === "unsupported" || reason === "read-error",
        )
    ) {
        throw new Error(
            "MECE cannot certify unsupported or unreadable source exclusions.",
        );
    }
    const verifiedEvaluations = validateEvaluationSet(plan, evaluations);
    if (
        verifiedEvaluations.some(
            (evaluation) => evaluation.questionState !== "answered",
        )
    ) {
        throw new Error(
            "MECE cannot certify failed or unanswered evaluations.",
        );
    }
    if (
        plan.requests.some((request) => !request.admitted) ||
        plan.contextPlans.some(
            (contextPlan) => !contextPlan.capability.admitted,
        )
    ) {
        throw new Error(
            "MECE cannot certify a plan containing an inadmissible request.",
        );
    }
    const answeredEvaluations = verifiedEvaluations.filter(
        (
            evaluation,
        ): evaluation is Extract<
            AuditEvaluation,
            { questionState: "answered" }
        > => evaluation.questionState === "answered",
    );
    const obligationIds = plan.obligations
        .map(({ id }) => id)
        .toSorted(compareStrings);
    const aggregatedResults = answeredEvaluations
        .map((evaluation) => ({
            obligationId: evaluation.obligationId,
            probability: evaluation.probability,
            status: evaluation.status,
        }))
        .toSorted((left, right) =>
            compareStrings(left.obligationId, right.obligationId),
        );
    exactSet(
        obligationIds,
        aggregatedResults.map(({ obligationId }) => obligationId),
        "aggregated obligation IDs",
    );
    const requestEvidence = plan.requests
        .map((request) => {
            const requestEvaluations = verifiedEvaluations.filter(
                ({ requestId }) => requestId === request.id,
            );
            const attempts = requestEvaluations[0]?.evidence.usage;
            if (attempts === undefined)
                throw new Error(
                    `MECE request ${request.id} has no usage evidence.`,
                );
            return {
                id: request.id,
                plannedRequestHash: request.plannedRequestHash,
                requestHash: request.hashes.request,
                stateHash: request.hashes.state,
                questionSetHash: request.hashes.questions,
                scopeId: request.scopeId,
                obligationIds: request.obligationIds,
                contextPlanIds: request.contextPlanIds,
                usage: attempts,
            };
        })
        .toSorted((left, right) => compareStrings(left.id, right.id));
    const usageAttempts = requestEvidence.flatMap(({ usage }) => usage);
    const usageSummary = summarizeSystemOneUsage(usageAttempts);
    for (const totals of Object.values(usageSummary.totalsByUnit)) {
        if (
            !Number.isSafeInteger(totals.input) ||
            !Number.isSafeInteger(totals.output)
        ) {
            throw new Error("MECE usage totals exceed the safe integer range.");
        }
    }
    const statuses = obligationIds.map((id) => ({
        obligationId: id,
        evaluation: "complete" as const,
        aggregation: "complete" as const,
        certificate: "complete" as const,
    }));
    const aggregation = {
        method: "one-answer-per-obligation" as const,
        obligationIds,
        results: aggregatedResults,
        hash: hashJson(aggregatedResults),
    };
    const conformance = {
        provider: structuredClone(plan.binding.capabilities.conformance),
        localSourceByteCoverage: "complete" as const,
        localRequestHashBinding: "verified" as const,
    };
    const readiness = readinessFor(plan.binding);
    const body = {
        version: 1 as const,
        planId: plan.id,
        planHash: plan.planHash,
        snapshotHash: plan.snapshotHash,
        ruleManifestHash: plan.ruleManifestHash,
        questionManifestHash: plan.questionManifestHash,
        snapshotManifest: plan.sourceManifest,
        ruleManifest: plan.ruleManifest,
        questionDefinitions: plan.questionDefinitions,
        obligations: plan.obligations,
        planned: obligationIds,
        contextPlans: plan.contextPlans.map(contextPlanCertificateRecord),
        evaluated: obligationIds,
        evaluations: verifiedEvaluations.map(evaluationPayload),
        aggregated: obligationIds,
        aggregation,
        statuses,
        requests: requestEvidence,
        usage: {
            attempts: usageAttempts,
            summary: usageSummary,
        },
        integrity: {
            status: "verified" as const,
            planHash: plan.planHash,
            snapshotHash: plan.snapshotHash,
            ruleManifestHash: plan.ruleManifestHash,
            questionManifestHash: plan.questionManifestHash,
        },
        conformance,
        readiness,
    };
    const certificate = deepFreeze({
        ...body,
        certificateHash: hashJson(body),
    });
    if (!verifyMeceCertificate(plan, certificate)) {
        throw new Error("MECE certificate failed internal verification.");
    }
    return certificate;
};

/** Verifies a certificate against its immutable plan and all recorded internal bindings. */
export const verifyMeceCertificate = (
    plan: MecePlan,
    certificate: MeceCertificate,
): boolean => {
    try {
        assertPlanIntegrity(plan);
        const { certificateHash, ...body } = certificate;
        if (
            hashJson(body) !== certificateHash ||
            certificate.planId !== plan.id ||
            certificate.planHash !== plan.planHash ||
            certificate.snapshotHash !== plan.snapshotHash ||
            certificate.ruleManifestHash !== plan.ruleManifestHash ||
            certificate.questionManifestHash !== plan.questionManifestHash ||
            hashJson(certificate.snapshotManifest) !==
                hashJson(plan.sourceManifest) ||
            hashJson(certificate.ruleManifest) !==
                hashJson(plan.ruleManifest) ||
            hashJson(certificate.questionDefinitions) !==
                hashJson(plan.questionDefinitions) ||
            hashJson(certificate.obligations) !== hashJson(plan.obligations) ||
            certificate.integrity.status !== "verified" ||
            certificate.integrity.planHash !== plan.planHash ||
            certificate.integrity.snapshotHash !== plan.snapshotHash ||
            certificate.integrity.ruleManifestHash !== plan.ruleManifestHash ||
            certificate.integrity.questionManifestHash !==
                plan.questionManifestHash ||
            certificate.evaluations.some(({ status }) => status === "ERROR")
        ) {
            return false;
        }
        const verifiedEvaluations = validateEvaluationSet(
            plan,
            certificate.evaluations,
        );
        if (
            verifiedEvaluations.some(
                (evaluation) => evaluation.questionState !== "answered",
            )
        ) {
            return false;
        }
        const evaluations = verifiedEvaluations.filter(
            (
                evaluation,
            ): evaluation is Extract<
                AuditEvaluation,
                { questionState: "answered" }
            > => evaluation.questionState === "answered",
        );
        const obligationIds = plan.obligations
            .map(({ id }) => id)
            .toSorted(compareStrings);
        exactSet(obligationIds, certificate.planned, "certificate planned IDs");
        exactSet(
            obligationIds,
            certificate.evaluated,
            "certificate evaluated IDs",
        );
        exactSet(
            obligationIds,
            certificate.aggregated,
            "certificate aggregated IDs",
        );
        exactSet(
            obligationIds,
            certificate.aggregation.obligationIds,
            "certificate aggregation IDs",
        );
        exactSet(
            obligationIds,
            certificate.statuses.map(({ obligationId }) => obligationId),
            "certificate lifecycle IDs",
        );
        const expectedAggregation = evaluations
            .map((evaluation) => ({
                obligationId: evaluation.obligationId,
                probability: evaluation.probability,
                status: evaluation.status,
            }))
            .toSorted((left, right) =>
                compareStrings(left.obligationId, right.obligationId),
            );
        if (
            certificate.aggregation.method !== "one-answer-per-obligation" ||
            hashJson(certificate.aggregation.results) !==
                hashJson(expectedAggregation) ||
            certificate.aggregation.hash !== hashJson(expectedAggregation) ||
            hashJson(certificate.contextPlans) !==
                hashJson(plan.contextPlans.map(contextPlanCertificateRecord))
        ) {
            return false;
        }
        const expectedRequests = plan.requests
            .map((request) => {
                const requestEvaluations = evaluations.filter(
                    ({ requestId }) => requestId === request.id,
                );
                const usage = requestEvaluations[0]?.evidence.usage;
                if (usage === undefined)
                    throw new Error(
                        "MECE certificate request has no evaluations.",
                    );
                return {
                    id: request.id,
                    plannedRequestHash: request.plannedRequestHash,
                    requestHash: request.hashes.request,
                    stateHash: request.hashes.state,
                    questionSetHash: request.hashes.questions,
                    scopeId: request.scopeId,
                    obligationIds: request.obligationIds,
                    contextPlanIds: request.contextPlanIds,
                    usage,
                };
            })
            .toSorted((left, right) => compareStrings(left.id, right.id));
        if (hashJson(certificate.requests) !== hashJson(expectedRequests))
            return false;
        const attempts = expectedRequests.flatMap(({ usage }) => usage);
        if (
            hashJson(certificate.usage.attempts) !== hashJson(attempts) ||
            hashJson(certificate.usage.summary) !==
                hashJson(summarizeSystemOneUsage(attempts))
        ) {
            return false;
        }
        return (
            certificate.statuses.every(
                (status) =>
                    status.evaluation === "complete" &&
                    status.aggregation === "complete" &&
                    status.certificate === "complete",
            ) &&
            hashJson(certificate.conformance.provider) ===
                hashJson(plan.binding.capabilities.conformance) &&
            certificate.conformance.localSourceByteCoverage === "complete" &&
            certificate.conformance.localRequestHashBinding === "verified" &&
            hashJson(certificate.readiness) ===
                hashJson(readinessFor(plan.binding))
        );
    } catch {
        return false;
    }
};
