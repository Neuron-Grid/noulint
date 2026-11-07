import type {
    AuditDependencyRelation,
    AuditRuleDefinition,
} from "@/src/audit/audit-rules.ts";
import { compareStrings, hash, hashJson } from "@/src/audit/coverage/value.ts";
import type { ReviewInput } from "@/src/audit/input.ts";
import { sortedUnique } from "@/src/audit/mece/identifiers.ts";
import type { SourceManifest } from "@/src/audit/mece/source-manifest.ts";

/** Expands one non-relation required source: a target wildcard, the obligation's file, or a path. */
const expandRequiredSource = (
    source: string,
    context: {
        readonly rule: AuditRuleDefinition;
        readonly input: ReviewInput;
        readonly actualPaths: ReadonlySet<string>;
        readonly perFilePath: string | undefined;
    },
): string[] => {
    const { rule, input, actualPaths, perFilePath } = context;
    if (source === "@target" || source === "@all")
        // Inventory exclusions explain the audit boundary; only explicitly
        // named dependencies may require an excluded source.
        return [
            ...actualPaths,
            ...(input.source === "project" ? [] : ["@diff"]),
        ];
    if (source === "@file") {
        if (perFilePath === undefined) {
            throw new Error(
                `MECE rule ${rule.id} uses @file outside file scope.`,
            );
        }
        return [perFilePath];
    }
    return [source];
};

/** Every source the obligation requests, deduplicated in first-requested order. */
const requestedSourcesFor = (context: {
    readonly input: ReviewInput;
    readonly actualPaths: ReadonlySet<string>;
    readonly rule: AuditRuleDefinition;
    readonly perFilePath: string | undefined;
    readonly relation: AuditDependencyRelation | undefined;
}) => {
    const { input, actualPaths, rule, perFilePath, relation } = context;
    const ruleSources =
        rule.scope === "relation"
            ? [
                  ...rule.requiredSources,
                  ...(relation === undefined
                      ? []
                      : [relation.from, relation.to]),
              ]
            : rule.requiredSources.flatMap((source) =>
                  expandRequiredSource(source, {
                      rule,
                      input,
                      actualPaths,
                      perFilePath,
                  }),
              );
    return [
        ...new Set([
            ...(perFilePath === undefined ? [] : [perFilePath]),
            ...ruleSources,
            ...(input.source === "project" ? [] : ["@diff"]),
        ]),
    ];
};

type ResolvedSource =
    | { kind: "id"; id: string }
    | { kind: "missing"; path: string };

/** Binds a requested source to a snapshot source ID, or records it as an excluded expected source. */
const resolveSource = (
    source: string,
    context: {
        readonly input: ReviewInput;
        readonly rule: AuditRuleDefinition;
        readonly expectedPaths: ReadonlySet<string>;
        readonly actualPaths: ReadonlySet<string>;
    },
): ResolvedSource => {
    const { input, rule, expectedPaths, actualPaths } = context;
    if (source === "@diff") {
        if (input.source === "project") {
            throw new Error(
                `MECE project rule ${rule.id} cannot require a diff source.`,
            );
        }
        return { kind: "id", id: "diff" };
    }
    if (!expectedPaths.has(source)) {
        throw new Error(
            `MECE rule ${rule.id} requires an unknown snapshot source ${source}.`,
        );
    }
    return actualPaths.has(source)
        ? { kind: "id", id: `file:${source}` }
        : { kind: "missing", path: source };
};

/** Every dependency relation must stay inside the snapshot and the required sources. */
const assertDependenciesCovered = (
    dependencies: readonly AuditDependencyRelation[],
    expectedPaths: ReadonlySet<string>,
    requiredSources: readonly string[],
) => {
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
};

export const resolveRuleSources = (
    input: ReviewInput,
    sourceManifest: SourceManifest,
    rule: AuditRuleDefinition,
    options: {
        readonly perFilePath?: string;
        readonly relation?: AuditDependencyRelation;
    } = {},
) => {
    const { perFilePath, relation } = options;
    const actualPaths = new Set(
        sourceManifest.actualSources.map(({ path }) => path),
    );
    const expectedPaths = new Set(sourceManifest.expectedSources);
    const requested = requestedSourcesFor({
        input,
        actualPaths,
        rule,
        perFilePath,
        relation,
    });
    const resolved = requested.map((source) =>
        resolveSource(source, { input, rule, expectedPaths, actualPaths }),
    );
    const requiredSources = requested.toSorted(compareStrings);
    const dependencies =
        relation === undefined ? [...rule.dependencyRelations] : [relation];
    assertDependenciesCovered(dependencies, expectedPaths, requiredSources);
    return {
        requiredSources,
        sourceIds: sortedUnique(
            resolved.flatMap((source) =>
                source.kind === "id" ? [source.id] : [],
            ),
        ),
        missingSources: sortedUnique(
            resolved.flatMap((source) =>
                source.kind === "missing" ? [source.path] : [],
            ),
        ),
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

/** The obligations one enabled rule creates: once globally, per collected file, or per relation. */
const obligationSpecsFor = (
    input: ReviewInput,
    rule: AuditRuleDefinition,
): ObligationSpec[] => {
    if (rule.scope === "global") {
        const scopeId = input.source === "project" ? "project" : "diff";
        return [{ kind: "global", id: `${scopeId}:${rule.id}`, scopeId, rule }];
    }
    if (rule.scope === "file") {
        if (input.sourceContext.length === 0) {
            throw new Error(
                `File-scoped MECE rule ${rule.id} has no collected source files.`,
            );
        }
        return input.sourceContext.map((file) => {
            const scopeId = `file:${hash(file.path)}`;
            return {
                kind: "file",
                id: `${scopeId}:${rule.id}`,
                scopeId,
                rule,
                filePath: file.path,
            };
        });
    }
    return rule.dependencyRelations.map((relation) => {
        const scopeId = `relation:${hashJson({ ruleId: rule.id, relationId: relation.id })}`;
        return {
            kind: "relation",
            id: `${scopeId}:${rule.id}`,
            scopeId,
            rule,
            relation,
        };
    });
};

export const createObligationSpecs = (
    input: ReviewInput,
    rules: readonly AuditRuleDefinition[],
) =>
    rules
        .filter(({ enabled }) => enabled)
        .flatMap((rule) => obligationSpecsFor(input, rule))
        .toSorted((left, right) => compareStrings(left.id, right.id));
