import { compareStrings, hashJson } from "@/src/review/audit/value.ts";
import { assessSystemOneRequestBudget } from "@/src/review/capabilities.ts";
import {
    type ContextPlan,
    filterSystemOneCapability,
} from "@/src/review/context-plan.ts";
import { hashSystemOneRequest } from "@/src/review/providers/system-one/foundation.ts";
import { exactSet, sortedUnique } from "./identifiers.ts";
import type { MecePlan, MecePlannedRequest } from "./plan.ts";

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

export const assertPlanIntegrity = (plan: MecePlan) => {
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
