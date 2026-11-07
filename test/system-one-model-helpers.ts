import type { SystemOneResponseModelRule } from "@/src/audit/system-one/model.ts";

/** A provider-reported model name that the rule accepts, as a live response would report it. */
export const reportedModelFor = (rule: SystemOneResponseModelRule) =>
    rule.match === "exact" ? rule.model : `${rule.prefix}1.13.0`;
