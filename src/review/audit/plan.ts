import { fail } from "@/src/review/audit/integrity.ts";
import {
    canonicalJson,
    compareStrings,
    deepFreeze,
    hash,
    hashJson,
} from "@/src/review/audit/value.ts";
import type { NoulQuestion } from "@/src/type/review/request.ts";
import type {
    ReviewInput,
    ReviewSourceName,
} from "@/src/type/review/source.ts";

type CoreRange = {
    start: number;
    end: number;
    contextStart?: number;
    contextEnd?: number;
};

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

const cloneInput = (input: ReviewInput) =>
    ({
        ...input,
        labels: { ...input.labels },
        changedPaths: [...input.changedPaths],
        reviewablePaths: [...input.reviewablePaths],
        ...(input.unanchoredDiffPaths === undefined
            ? {}
            : { unanchoredDiffPaths: [...input.unanchoredDiffPaths] }),
        sourceContext: input.sourceContext.map((file) => ({ ...file })),
        skippedSensitive: [...input.skippedSensitive],
        skippedGenerated: [...input.skippedGenerated],
        skippedUnsupported: input.skippedUnsupported.map((file) => ({
            ...file,
        })),
    }) satisfies ReviewInput;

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

/**
 * Validates that half-open core ranges cover every source byte exactly once.
 * Context ranges, when present, must contain their core and may overlap other contexts.
 * An empty source is represented by exactly one `[0, 0)` core range.
 */
export const validateCoreRanges = (
    byteLength: number,
    ranges: readonly CoreRange[],
) => {
    if (!Number.isSafeInteger(byteLength) || byteLength < 0) {
        fail("ranges", "the source byte length is invalid.");
    }
    if (ranges.length === 0) {
        fail("ranges", "core ranges do not cover the source.");
    }

    for (const range of ranges) {
        const hasContextStart = range.contextStart !== undefined;
        const hasContextEnd = range.contextEnd !== undefined;
        if (
            !Number.isSafeInteger(range.start) ||
            !Number.isSafeInteger(range.end) ||
            range.start < 0 ||
            range.end < range.start ||
            range.end > byteLength
        ) {
            fail("ranges", "a core range is invalid.");
        }
        if (hasContextStart !== hasContextEnd) {
            fail("ranges", "a context range must include both bounds.");
        }
        if (
            range.contextStart !== undefined &&
            range.contextEnd !== undefined
        ) {
            const contextStart = range.contextStart;
            const contextEnd = range.contextEnd;
            if (
                !Number.isSafeInteger(contextStart) ||
                !Number.isSafeInteger(contextEnd) ||
                contextStart < 0 ||
                contextEnd > byteLength ||
                contextStart > range.start ||
                contextEnd < range.end ||
                contextEnd < contextStart
            ) {
                fail("ranges", "a context range is invalid.");
            }
        }
    }

    if (byteLength === 0) {
        if (
            ranges.length !== 1 ||
            ranges[0]?.start !== 0 ||
            ranges[0]?.end !== 0
        ) {
            fail("ranges", "an empty source requires one `[0, 0)` core range.");
        }
        return;
    }

    const orderedRanges = [...ranges].sort(
        (left, right) => left.start - right.start || left.end - right.end,
    );
    let coveredThrough = 0;
    for (const range of orderedRanges) {
        if (range.start < coveredThrough) {
            fail("ranges", "core ranges overlap or are duplicated.");
        }
        if (range.start > coveredThrough) {
            fail("ranges", "core ranges leave source bytes uncovered.");
        }
        if (range.start === range.end) {
            fail(
                "ranges",
                "a non-empty source cannot contain an empty core range.",
            );
        }
        coveredThrough = range.end;
    }
    if (coveredThrough !== byteLength) {
        fail("ranges", "core ranges do not cover the source end.");
    }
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
    if (snapshotInput.skippedUnsupported.length > 0) {
        fail(
            "snapshot",
            "unsupported or unreadable source files were skipped.",
        );
    }
    if (snapshotInput.sourceContext.some((file) => file.truncated)) {
        fail(
            "snapshot",
            "truncated source cannot produce a complete audit plan.",
        );
    }

    const seenPaths = new Set<string>();
    for (const file of snapshotInput.sourceContext) {
        if (file.path.length === 0 || seenPaths.has(file.path)) {
            fail("snapshot", "source paths must be non-empty and unique.");
        }
        seenPaths.add(file.path);
    }

    const sourcePaths = snapshotInput.sourceContext.map((file) => file.path);
    if (!sameStringSet(snapshotInput.reviewablePaths, sourcePaths)) {
        fail(
            "snapshot",
            "reviewable paths do not match the supplied source files.",
        );
    }
    if (snapshotInput.source === "project") {
        if (
            snapshotInput.sourceContext.length === 0 ||
            snapshotInput.diff.length > 0
        ) {
            fail(
                "snapshot",
                "project mode requires source files and no diff target.",
            );
        }
    } else if (snapshotInput.diff.length === 0) {
        fail("snapshot", "change mode requires a non-empty diff target.");
    }

    const rules = buildRuleManifest(snapshotInput.source, questions);
    const ruleScopesByQuestion = normalizeRuleScopes(
        snapshotInput.source,
        rules.map(({ id }) => id),
        sourcePaths,
        ruleScopes,
    );
    const files = snapshotInput.sourceContext.map((file) => {
        const byteLength = utf8Length(file.content);
        const ranges = fullRange(byteLength);
        const role = snapshotInput.source === "project" ? "core" : "context";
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
    const diff =
        snapshotInput.source === "project"
            ? undefined
            : ({
                  kind: "diff" as const,
                  role: "core" as const,
                  scopeId: "diff" as const,
                  byteLength: utf8Length(snapshotInput.diff),
                  contentHash: hash(snapshotInput.diff),
                  ranges: fullRange(utf8Length(snapshotInput.diff)),
              } satisfies DiffSnapshot);
    if (diff) {
        validateCoreRanges(diff.byteLength, diff.ranges);
    }

    const snapshot = {
        source: snapshotInput.source,
        files,
        ...(diff === undefined ? {} : { diff }),
    };
    const snapshotHash = hashJson(snapshotInput);
    const ruleManifestHash = hashJson(rules);
    const obligationScopes =
        snapshotInput.source === "project"
            ? files.map(({ scopeId, path }) => ({ scopeId, key: path }))
            : diff === undefined
              ? []
              : [{ scopeId: diff.scopeId, key: "diff" }];
    const obligations = obligationScopes.flatMap(({ scopeId, key }) =>
        rules
            .filter(({ id }) => ruleScopesByQuestion[id]?.includes(key))
            .map(
                ({ id: ruleId }) =>
                    ({
                        id: `${scopeId}:${ruleId}`,
                        scopeId,
                        ruleId,
                    }) satisfies AuditObligation,
            ),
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

/**
 * Returns every fixed obligation for a request's exact project-file subset or full diff scope.
 * Source, context, and question changes are rejected instead of silently changing the plan.
 */
export const obligationsForInput = (
    plan: AuditPlan,
    current: ReviewInput,
    questions: Record<string, NoulQuestion>,
) => {
    if (
        current.source !== plan.input.source ||
        canonicalJson(current.labels) !== canonicalJson(plan.input.labels) ||
        current.diff !== plan.input.diff ||
        canonicalJson(current.skippedSensitive) !==
            canonicalJson(plan.input.skippedSensitive) ||
        canonicalJson(current.skippedGenerated) !==
            canonicalJson(plan.input.skippedGenerated) ||
        canonicalJson(current.skippedUnsupported) !==
            canonicalJson(plan.input.skippedUnsupported) ||
        !sameOptionalPaths(
            current.unanchoredDiffPaths,
            plan.input.unanchoredDiffPaths,
        )
    ) {
        fail(
            "request-scope",
            "request metadata differs from the immutable snapshot.",
        );
    }

    const requestedRules = buildRuleManifest(current.source, questions);
    if (
        hashJson(requestedRules) !== plan.ruleManifestHash ||
        canonicalJson(requestedRules) !== canonicalJson(plan.rules)
    ) {
        fail(
            "rule-manifest",
            "the request question set differs from the fixed manifest.",
        );
    }

    const expectedFiles = new Map(
        plan.input.sourceContext.map((file) => [file.path, file]),
    );
    const seenPaths = new Set<string>();
    for (const file of current.sourceContext) {
        const expected = expectedFiles.get(file.path);
        if (
            expected === undefined ||
            seenPaths.has(file.path) ||
            !sameSourceFile(expected, file)
        ) {
            fail(
                "request-scope",
                "request source is not an exact snapshot subset.",
            );
        }
        seenPaths.add(file.path);
    }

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
    } else {
        const originalPaths = plan.input.sourceContext.map((file) => file.path);
        if (
            current.sourceContext.length !== plan.input.sourceContext.length ||
            canonicalJson(currentPaths) !== canonicalJson(originalPaths) ||
            canonicalJson(current.changedPaths) !==
                canonicalJson(plan.input.changedPaths)
        ) {
            fail(
                "request-scope",
                "change requests must retain the full immutable context.",
            );
        }
    }

    const scopeIds =
        current.source === "project"
            ? new Set(currentPaths.map((path) => `file:${hash(path)}`))
            : new Set(["diff"]);
    return plan.obligations
        .filter((obligation) => scopeIds.has(obligation.scopeId))
        .map(({ id }) => id);
};
