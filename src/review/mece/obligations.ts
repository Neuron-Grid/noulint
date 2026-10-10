import { compareStrings, hash, hashJson } from "@/src/review/audit-value.ts";
import type {
    AuditDependencyRelation,
    AuditRuleDefinition,
} from "@/src/review/rules.ts";
import type { ReviewInput } from "@/src/type/review/source.ts";
import { sortedUnique } from "./identifiers.ts";
import type { SourceManifest } from "./source-manifest.ts";

export const resolveRuleSources = (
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

export const createObligationSpecs = (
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
