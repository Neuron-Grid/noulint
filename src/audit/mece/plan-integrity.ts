import { assessSystemOneRequestBudget } from "@/src/audit/capabilities.ts";
import { hashJson } from "@/src/audit/coverage/value.ts";
import { assertContextPlansIntegrity } from "@/src/audit/mece/context-plan-integrity.ts";
import { exactSet, sortedUnique } from "@/src/audit/mece/identifiers.ts";
import { assignedPartitionIds } from "@/src/audit/mece/partition-plan.ts";
import {
    assertPartitionPlansIntegrity,
    type LocatedPartition,
} from "@/src/audit/mece/partition-plan-integrity.ts";
import type { MecePlan, MecePlannedRequest } from "@/src/audit/mece/plan.ts";
import { hashSystemOneRequest } from "@/src/audit/system-one-request.ts";

type ContextPlan = MecePlan["contextPlans"][number];

const requestPayload = (plannedRequest: MecePlannedRequest) => {
    const { plannedRequestHash: _plannedRequestHash, ...payload } =
        plannedRequest;
    return payload;
};

export const assertPlannedRequest = (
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

const planBody = (plan: MecePlan) => {
    const { planHash: _planHash, ...body } = plan;
    return body;
};

const assertManifestHashes = (plan: MecePlan) => {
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
};

const assertRuleManifestIntegrity = (plan: MecePlan) => {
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
};

type SourceManifestSnapshot = NonNullable<
    MecePlan["sourceManifest"]["snapshot"]
>;

/** An attached snapshot must list the same sources and files and bind each file's content hash. */
const assertSnapshotRecordsManifest = (
    plan: MecePlan,
    snapshot: SourceManifestSnapshot,
    actualPaths: readonly string[],
) => {
    const { expectedSources, changedPaths, actualSources } =
        plan.sourceManifest;
    exactSet(expectedSources, snapshot.expectedSources, "snapshot sources");
    exactSet(
        actualPaths,
        snapshot.files.map(({ path }) => path),
        "snapshot actual files",
    );
    if (
        snapshot.hash !== plan.snapshotHash ||
        !changedPaths.every((path) => expectedSources.includes(path))
    ) {
        throw new Error(
            "MECE source snapshot hash or changed-path coverage does not match its manifest.",
        );
    }
    for (const source of actualSources) {
        const snapshotFile = snapshot.files.find(
            ({ path }) => path === source.path,
        );
        if (snapshotFile?.contentHash !== source.contentHash) {
            throw new Error(
                `MECE snapshot content hash does not match ${source.path}.`,
            );
        }
    }
};

/** Without a snapshot, changed, collected, and excluded paths form the expected universe. */
const assertIndependentSourceUniverse = (
    plan: MecePlan,
    classifiedPaths: readonly string[],
) => {
    const { changedPaths, expectedSources } = plan.sourceManifest;
    if (changedPaths.length !== new Set(changedPaths).size) {
        throw new Error("MECE source manifest duplicates changed paths.");
    }
    exactSet(
        sortedUnique([...changedPaths, ...classifiedPaths]),
        expectedSources,
        "independent expected source universe",
    );
};

const assertSourceManifestIntegrity = (plan: MecePlan) => {
    const { expectedSources, actualSources, exclusions, snapshot } =
        plan.sourceManifest;
    const actualPaths = actualSources.map(({ path }) => path);
    const classifiedPaths = [
        ...actualPaths,
        ...exclusions.map(({ path }) => path),
    ];
    exactSet(expectedSources, classifiedPaths, "source classifications");
    if (snapshot !== null)
        assertSnapshotRecordsManifest(plan, snapshot, actualPaths);
    else assertIndependentSourceUniverse(plan, classifiedPaths);
};

const assertObligationCoverage = (plan: MecePlan) => {
    const enabledRules = plan.ruleManifest.rules.filter(
        ({ enabled }) => enabled,
    );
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
        sortedUnique(plan.requests.flatMap(({ obligationIds: ids }) => ids)),
        "requests",
    );
};

const assertRequestBinding = (
    plan: MecePlan,
    request: MecePlannedRequest,
    contextByObligation: ReadonlyMap<string, ContextPlan>,
    partitions: ReadonlyMap<string, LocatedPartition>,
) => {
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
        (contextPlan): contextPlan is ContextPlan => contextPlan !== undefined,
    );
    exactSet(
        includedContexts.map(({ id }) => id),
        request.contextPlanIds,
        "request context plan IDs",
    );
    const located = partitions.get(request.partitionId);
    if (
        located === undefined ||
        located.partitionPlan.id !== request.partitionPlanId ||
        request.scopeId !== located.partitionPlan.scopeId ||
        !request.obligationIds.every((id) =>
            located.partitionPlan.obligationIds.includes(id),
        ) ||
        request.id !==
            `request:${hashJson({
                planId: plan.id,
                partitionPlanId: request.partitionPlanId,
                partitionId: request.partitionId,
                obligationIds: request.obligationIds,
                contextPlanIds: request.contextPlanIds,
            })}`
    ) {
        throw new Error(
            "MECE request ID does not bind its partition and context plans.",
        );
    }
    return { includedContexts, located };
};

const assertRequestQuestions = (
    request: MecePlannedRequest,
    includedContexts: readonly ContextPlan[],
    located: LocatedPartition,
) => {
    const questionIds = includedContexts.map(({ questionId }) => questionId);
    exactSet(
        questionIds,
        Object.keys(request.request.questions),
        "request question IDs",
    );
    for (const contextPlan of includedContexts) {
        if (
            contextPlan.scopeId !== request.scopeId ||
            located.partition.stateHash !== request.hashes.state ||
            hashJson(contextPlan.request.questions[contextPlan.questionId]) !==
                hashJson(request.request.questions[contextPlan.questionId])
        ) {
            throw new Error(
                "MECE request does not preserve its context-plan state and question.",
            );
        }
    }
};

const assertRequestAdmission = (
    request: MecePlannedRequest,
    binding: MecePlan["binding"],
    located: LocatedPartition,
) => {
    const budget = assessSystemOneRequestBudget(request.request, binding);
    const expectedReasons = sortedUnique([
        ...budget.reasons,
        ...located.partitionPlan.reasons,
    ]);
    if (
        hashJson(request.budget) !== hashJson(budget) ||
        hashJson(request.reasons) !== hashJson(expectedReasons) ||
        request.admitted !== (expectedReasons.length === 0)
    ) {
        throw new Error(
            "MECE request admission does not match its context and budget.",
        );
    }
};

const assertRequestCoverage = (
    plan: MecePlan,
    contextByObligation: ReadonlyMap<string, ContextPlan>,
    partitions: ReadonlyMap<string, LocatedPartition>,
) => {
    const askedByPartition = new Map<string, string[]>();
    for (const request of plan.requests) {
        const { includedContexts, located } = assertRequestBinding(
            plan,
            request,
            contextByObligation,
            partitions,
        );
        askedByPartition.set(request.partitionId, [
            ...(askedByPartition.get(request.partitionId) ?? []),
            ...request.obligationIds,
        ]);
        assertRequestQuestions(request, includedContexts, located);
        assertRequestAdmission(request, plan.binding, located);
    }
    for (const [partitionId, { partitionPlan }] of partitions) {
        const asked = askedByPartition.get(partitionId) ?? [];
        if (asked.length !== new Set(asked).size) {
            throw new Error(
                "MECE partition asks an obligation more than once.",
            );
        }
        exactSet(
            partitionPlan.obligationIds.filter((obligationId) =>
                assignedPartitionIds(partitionPlan, obligationId).includes(
                    partitionId,
                ),
            ),
            asked,
            "partition request obligation IDs",
        );
    }
};

/** Verifies manifest, context, partition, and request invariants before evaluation or certification. */
export const assertPlanIntegrity = (plan: MecePlan) => {
    assertManifestHashes(plan);
    assertRuleManifestIntegrity(plan);
    assertSourceManifestIntegrity(plan);
    assertObligationCoverage(plan);
    const contextByObligation = assertContextPlansIntegrity(
        plan,
        plan.sourceManifest.expectedSources,
        plan.sourceManifest.actualSources.map(({ path }) => path),
    );
    const partitions = assertPartitionPlansIntegrity(plan, contextByObligation);
    assertRequestCoverage(plan, contextByObligation, partitions);
};
