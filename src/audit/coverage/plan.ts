import { fail } from "@/src/audit/coverage/integrity.ts";
import {
    type CoreRange,
    validateCoreRanges,
} from "@/src/audit/coverage/ranges.ts";
import {
    canonicalJson,
    compareStrings,
    hash,
    hashJson,
} from "@/src/audit/coverage/value.ts";
import { deepFreeze } from "@/src/audit/immutable.ts";
import type { ReviewInput, ReviewSourceName } from "@/src/audit/input.ts";
import { isNoulQuestion, type NoulQuestion } from "@/src/audit/questions.ts";

export { validateCoreRanges };

type FileSnapshot = {
    scopeId: string;
    role: "core" | "context";
    path: string;
    byteLength: number;
    contentHash: string;
    ranges: readonly CoreRange[];
};

type DiffSnapshot = {
    kind: "diff";
    role: "core";
    scopeId: "diff";
    byteLength: number;
    contentHash: string;
    ranges: readonly CoreRange[];
};

type RuleManifestEntry = {
    id: string;
    version: 1;
    applicability: ReviewSourceName;
    type: NoulQuestion["type"];
    instructions: string;
    criteria?: { true: string; false: string };
    ruleHash: string;
};

export type AuditObligation = {
    id: string;
    scopeId: string;
    ruleId: string;
};

const sameStringSet = (left: readonly string[], right: readonly string[]) => {
    const leftSet = new Set(left);
    return (
        left.length === right.length &&
        leftSet.size === left.length &&
        new Set(right).size === right.length &&
        right.every((value) => leftSet.has(value))
    );
};

const normalizeRuleScopes = (
    source: ReviewSourceName,
    ruleIds: readonly string[],
    sourcePaths: readonly string[],
    requestedScopes?: Readonly<Record<string, readonly string[]>>,
) => {
    const defaultPaths = source === "project" ? sourcePaths : ["diff"];
    const scopesByRule =
        requestedScopes ??
        Object.fromEntries(ruleIds.map((ruleId) => [ruleId, defaultPaths]));
    if (!sameStringSet(ruleIds, Object.keys(scopesByRule))) {
        fail(
            "rule-manifest",
            "scope mapping must cover the exact question set.",
        );
    }

    const knownScopes = new Set(source === "project" ? sourcePaths : ["diff"]);
    return Object.fromEntries(
        ruleIds.toSorted(compareStrings).map((ruleId) => {
            const paths = scopesByRule[ruleId] ?? [];
            if (!Array.isArray(paths) || paths.length === 0) {
                fail(
                    "rule-manifest",
                    "each question must have at least one core scope.",
                );
            }

            const seenPaths = new Set<string>();
            for (const path of paths) {
                if (
                    typeof path !== "string" ||
                    path.length === 0 ||
                    seenPaths.has(path) ||
                    !knownScopes.has(path)
                ) {
                    fail(
                        "rule-manifest",
                        "scope mapping contains an empty, duplicate, or unknown core scope.",
                    );
                }
                seenPaths.add(path);
            }
            return [ruleId, [...paths].toSorted(compareStrings)];
        }),
    );
};

const cloneInput = (input: ReviewInput) => structuredClone(input);

const buildRuleManifest = (
    source: ReviewSourceName,
    questions: Record<string, NoulQuestion>,
) => {
    const entries = Object.entries(questions).sort(([left], [right]) =>
        compareStrings(left, right),
    );
    if (entries.length === 0) {
        fail("rule-manifest", "the rule set is empty.");
    }

    return entries.map(([id, question]) => {
        if (!isNoulQuestion(question)) {
            fail(
                "rule-manifest",
                "a rule question is not a valid Noul question.",
            );
        }
        if (id.length === 0 || question.instructions.trim().length === 0) {
            fail("rule-manifest", "a rule identifier or instruction is empty.");
        }

        const manifest = {
            id,
            version: 1 as const,
            applicability: source,
            type: question.type,
            instructions: question.instructions,
            ...(question.criteria === undefined
                ? {}
                : { criteria: { ...question.criteria } }),
        };
        return {
            ...manifest,
            ruleHash: hashJson(manifest),
        } satisfies RuleManifestEntry;
    });
};

const utf8Length = (value: string) =>
    new TextEncoder().encode(value).byteLength;

const fullRange = (byteLength: number): CoreRange[] => [
    { start: 0, end: byteLength },
];

/** A complete audit input has unique, untruncated, supported sources and a target for its mode. */
const assertCompleteAuditInput = (input: ReviewInput) => {
    if (input.skippedUnsupported.length > 0) {
        fail(
            "snapshot",
            "unsupported or unreadable source files were skipped.",
        );
    }
    if (input.sourceContext.some((file) => file.truncated)) {
        fail(
            "snapshot",
            "truncated source cannot produce a complete audit plan.",
        );
    }
    const sourcePaths = input.sourceContext.map((file) => file.path);
    if (
        sourcePaths.some((path) => path.length === 0) ||
        new Set(sourcePaths).size !== sourcePaths.length
    ) {
        fail("snapshot", "source paths must be non-empty and unique.");
    }
    if (!sameStringSet(input.reviewablePaths, sourcePaths)) {
        fail(
            "snapshot",
            "reviewable paths do not match the supplied source files.",
        );
    }
    if (input.source === "project") {
        if (input.sourceContext.length === 0 || input.diff.length > 0) {
            fail(
                "snapshot",
                "project mode requires source files and no diff target.",
            );
        }
    } else if (input.diff.length === 0) {
        fail("snapshot", "change mode requires a non-empty diff target.");
    }
    return sourcePaths;
};

const fileSnapshotsFor = (input: ReviewInput) =>
    input.sourceContext.map((file) => {
        const byteLength = utf8Length(file.content);
        const ranges = fullRange(byteLength);
        const role = input.source === "project" ? "core" : "context";
        validateCoreRanges(byteLength, ranges);
        return {
            scopeId: `file:${hash(file.path)}`,
            role,
            path: file.path,
            byteLength,
            contentHash: hash(file.content),
            ranges,
        } satisfies FileSnapshot;
    });

const diffSnapshotFor = (input: ReviewInput) => {
    if (input.source === "project") return undefined;
    const diff = {
        kind: "diff" as const,
        role: "core" as const,
        scopeId: "diff" as const,
        byteLength: utf8Length(input.diff),
        contentHash: hash(input.diff),
        ranges: fullRange(utf8Length(input.diff)),
    } satisfies DiffSnapshot;
    validateCoreRanges(diff.byteLength, diff.ranges);
    return diff;
};

/** Each core scope (a project file, or the diff) times each rule scoped to it. */
const obligationsFor = (
    source: ReviewInput["source"],
    scopes: { files: readonly FileSnapshot[]; diff: DiffSnapshot | undefined },
    rules: {
        manifest: readonly { id: string }[];
        byRule: Readonly<Record<string, readonly string[]>>;
    },
) => {
    const obligationScopes =
        source === "project"
            ? scopes.files.map(({ scopeId, path }) => ({ scopeId, key: path }))
            : scopes.diff === undefined
              ? []
              : [{ scopeId: scopes.diff.scopeId, key: "diff" }];
    return obligationScopes.flatMap(({ scopeId, key }) =>
        rules.manifest
            .filter(({ id }) => rules.byRule[id]?.includes(key))
            .map(
                ({ id: ruleId }) =>
                    ({
                        id: `${scopeId}:${ruleId}`,
                        scopeId,
                        ruleId,
                    }) satisfies AuditObligation,
            ),
    );
};

/**
 * Creates a frozen snapshot, deterministic rule manifest, and fixed obligations.
 * The input clone retains the `ReviewInput` type for callers, but is deeply frozen at runtime.
 * Project `ruleScopes` values are source paths; change inputs use the single `"diff"` scope.
 * Incomplete plans throw `AuditIntegrityError` without including source text.
 */
export const createAuditPlan = (
    input: ReviewInput,
    questions: Record<string, NoulQuestion>,
    ruleScopes?: Readonly<Record<string, readonly string[]>>,
) => {
    const snapshotInput = cloneInput(input);
    const sourcePaths = assertCompleteAuditInput(snapshotInput);
    const rules = buildRuleManifest(snapshotInput.source, questions);
    const ruleScopesByQuestion = normalizeRuleScopes(
        snapshotInput.source,
        rules.map(({ id }) => id),
        sourcePaths,
        ruleScopes,
    );
    const files = fileSnapshotsFor(snapshotInput);
    const diff = diffSnapshotFor(snapshotInput);
    const snapshot = {
        source: snapshotInput.source,
        files,
        ...(diff === undefined ? {} : { diff }),
    };
    const snapshotHash = hashJson(snapshotInput);
    const ruleManifestHash = hashJson(rules);
    const obligations = obligationsFor(
        snapshotInput.source,
        { files, diff },
        { manifest: rules, byRule: ruleScopesByQuestion },
    );
    const auditPlanHash = hashJson({
        snapshotHash,
        ruleManifestHash,
        snapshot,
        ruleScopes: ruleScopesByQuestion,
        obligations,
    });

    return deepFreeze({
        input: snapshotInput,
        snapshotHash,
        ruleManifestHash,
        auditPlanHash,
        snapshot,
        rules,
        ruleScopes: ruleScopesByQuestion,
        obligations,
    });
};

export type AuditPlan = ReturnType<typeof createAuditPlan>;

const sameSourceFile = (
    expected: ReviewInput["sourceContext"][number],
    current: ReviewInput["sourceContext"][number],
) =>
    expected.path === current.path &&
    expected.content === current.content &&
    expected.truncated === current.truncated;

const sameOptionalPaths = (
    left: string[] | undefined,
    right: string[] | undefined,
) => canonicalJson(left) === canonicalJson(right);

const assertPlanMetadata = (plan: AuditPlan, current: ReviewInput) => {
    const metadataMatches =
        current.source === plan.input.source &&
        canonicalJson(current.labels) === canonicalJson(plan.input.labels) &&
        current.diff === plan.input.diff &&
        canonicalJson(current.skippedSensitive) ===
            canonicalJson(plan.input.skippedSensitive) &&
        canonicalJson(current.skippedGenerated) ===
            canonicalJson(plan.input.skippedGenerated) &&
        canonicalJson(current.skippedUnsupported) ===
            canonicalJson(plan.input.skippedUnsupported) &&
        sameOptionalPaths(
            current.unanchoredDiffPaths,
            plan.input.unanchoredDiffPaths,
        );
    if (!metadataMatches) {
        fail(
            "request-scope",
            "request metadata differs from the immutable snapshot.",
        );
    }
};

const assertQuestionCompatibility = (
    plan: AuditPlan,
    current: ReviewInput,
    questions: Record<string, NoulQuestion>,
) => {
    const requestedRules = buildRuleManifest(current.source, questions);
    const questionsMatch =
        hashJson(requestedRules) === plan.ruleManifestHash &&
        canonicalJson(requestedRules) === canonicalJson(plan.rules);
    if (!questionsMatch) {
        fail(
            "rule-manifest",
            "the request question set differs from the fixed manifest.",
        );
    }
};

const assertSourceSubset = (plan: AuditPlan, current: ReviewInput) => {
    const expectedFiles = new Map(
        plan.input.sourceContext.map((file) => [file.path, file]),
    );
    const seenPaths = new Set<string>();
    for (const file of current.sourceContext) {
        const expected = expectedFiles.get(file.path);
        const isUnexpected =
            expected === undefined ||
            seenPaths.has(file.path) ||
            !sameSourceFile(expected, file);
        if (isUnexpected) {
            fail(
                "request-scope",
                "request source is not an exact snapshot subset.",
            );
        }
        seenPaths.add(file.path);
    }
};

const assertScopeCompatibility = (plan: AuditPlan, current: ReviewInput) => {
    const currentPaths = current.sourceContext.map((file) => file.path);
    if (!sameStringSet(current.reviewablePaths, currentPaths)) {
        fail(
            "request-scope",
            "reviewable paths do not match the supplied source context.",
        );
    }
    if (current.source === "project") {
        if (current.sourceContext.length === 0) {
            fail(
                "request-scope",
                "project requests require at least one source file.",
            );
        }
        return;
    }
    const originalPaths = plan.input.sourceContext.map((file) => file.path);
    const fullContextMatches =
        current.sourceContext.length === plan.input.sourceContext.length &&
        canonicalJson(currentPaths) === canonicalJson(originalPaths) &&
        canonicalJson(current.changedPaths) ===
            canonicalJson(plan.input.changedPaths);
    if (!fullContextMatches) {
        fail(
            "request-scope",
            "change requests must retain the full immutable context.",
        );
    }
};

const obligationIdsForCurrentScope = (
    plan: AuditPlan,
    current: ReviewInput,
) => {
    const paths = current.sourceContext.map((file) => file.path);
    const scopeIds =
        current.source === "project"
            ? new Set(paths.map((path) => `file:${hash(path)}`))
            : new Set(["diff"]);
    return plan.obligations
        .filter((obligation) => scopeIds.has(obligation.scopeId))
        .map(({ id }) => id);
};

/**
 * Returns every fixed obligation for a request's exact project-file subset or full diff scope.
 * Source, context, and question changes are rejected instead of silently changing the plan.
 */
export const obligationsForInput = (
    plan: AuditPlan,
    current: ReviewInput,
    questions: Record<string, NoulQuestion>,
) => {
    assertPlanMetadata(plan, current);
    assertQuestionCompatibility(plan, current, questions);
    assertSourceSubset(plan, current);
    assertScopeCompatibility(plan, current);
    return obligationIdsForCurrentScope(plan, current);
};
