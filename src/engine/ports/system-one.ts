import type {
    ModelCapabilities,
    SystemOneEvaluationContext,
    SystemOneModelId,
    SystemOneProviderId,
    SystemOneRequest,
    SystemOneResult,
} from "@/src/audit/system-one/model.ts";

export type SystemOneProvider = {
    readonly providerId: SystemOneProviderId;
    getCapabilities(modelId: SystemOneModelId): Promise<ModelCapabilities>;
    evaluate(
        request: SystemOneRequest,
        context: SystemOneEvaluationContext,
        validateResult?: (result: SystemOneResult) => void,
    ): Promise<SystemOneResult>;
};
