import { compareStrings, hashJson } from "@/src/review/audit/value.ts";
import {
    type ContextPlan,
    filterSystemOneCapability,
} from "@/src/review/context-plan.ts";
import { hashSystemOneRequest } from "@/src/review/providers/system-one/foundation.ts";
import { exactSet } from "./identifiers.ts";
import type { MecePlan } from "./plan.ts";

export const assertContextPlansIntegrity = (
    plan: MecePlan,
    expectedPaths: readonly string[],
    actualPaths: readonly string[],
) => {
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
    return contextByObligation;
};
