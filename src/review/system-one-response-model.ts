import type { SystemOneResponseModelRule } from "@/src/type/review/system-one.ts";

/**
 * Whether a provider-reported model name satisfies a binding's response model rule.
 * @param rule The binding's accepted response model names.
 * @param reportedModel The model name the provider reported.
 */
export const acceptsReportedModel = (
    rule: SystemOneResponseModelRule,
    reportedModel: unknown,
): reportedModel is string => {
    if (typeof reportedModel !== "string" || reportedModel.trim().length === 0)
        return false;
    return rule.match === "exact"
        ? reportedModel === rule.model
        : reportedModel.startsWith(rule.prefix) &&
              reportedModel.length > rule.prefix.length &&
              reportedModel.trim() === reportedModel;
};
