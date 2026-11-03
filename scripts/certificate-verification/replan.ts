import { resolveSystemOneBinding } from "@/src/adapters/providers/system-one/catalog.ts";
import { collectReviewInput } from "@/src/adapters/source.ts";
import { readUserConfiguration } from "@/src/adapters/user-config.ts";
import { DEFAULT_AUDIT_RULE_IDS } from "@/src/audit/audit-rules.ts";
import type { MeceCertificate } from "@/src/audit/mece.ts";
import { createMecePlan, verifyMeceCertificate } from "@/src/audit/mece.ts";
import { customSystemOneBindingFailure } from "@/src/audit/system-one/provider-definition.ts";

const isDefaultProjectAudit = (certificate: MeceCertificate) =>
    certificate.snapshotManifest.source === "project" &&
    certificate.ruleManifest.rules.every(
        ({ origin }) => origin === "builtin",
    ) &&
    certificate.ruleManifest.expectedRuleIds.join() ===
        DEFAULT_AUDIT_RULE_IDS.join();

/** Whether the current tree reproduces a certificate's plan; only default project audits are re-planned. */
export type ReplanOutcome = {
    planId: string;
    status: "skipped" | "reproduced" | "not-reproduced";
};

const bindingForReplan = (
    certificate: MeceCertificate,
    evidence: MeceCertificate["evaluations"][number]["evidence"],
) => {
    if (certificate.version === 3) {
        const binding = certificate.binding;
        return Object.hasOwn(certificate, "binding") &&
            customSystemOneBindingFailure(binding) === null &&
            evidence.providerId === binding.providerId &&
            evidence.modelId === binding.modelId
            ? binding
            : undefined;
    }
    const binding = resolveSystemOneBinding(evidence.modelId, {
        providerId: evidence.providerId,
    });
    return binding.providerId.startsWith("custom-provider:") ||
        binding.modelId.startsWith("custom-model:")
        ? undefined
        : binding;
};

/** Rebuilds a default project audit plan from the current tree and compares it with the certificate. */
export const replanCertificate = async (
    root: string,
    certificate: MeceCertificate,
    loadUserConfiguration: typeof readUserConfiguration = readUserConfiguration,
): Promise<ReplanOutcome> => {
    const planId = certificate.planId;
    const evidence = certificate.evaluations[0]?.evidence;
    if (!isDefaultProjectAudit(certificate) || evidence === undefined)
        return { planId, status: "skipped" };
    const savedExclusionConfig =
        certificate.snapshotManifest.snapshot?.exclusionConfig;
    if (savedExclusionConfig?.path === ".noulint.json")
        return { planId, status: "skipped" };
    if (savedExclusionConfig?.source === "explicit")
        return { planId, status: "skipped" };
    const binding = bindingForReplan(certificate, evidence);
    if (binding === undefined) return { planId, status: "not-reproduced" };
    const userConfiguration = await loadUserConfiguration();
    const plan = createMecePlan(
        collectReviewInput(root, "project", {
            completeContext: true,
            ...(userConfiguration?.exclude === undefined
                ? {}
                : {
                      exclusionOverride: userConfiguration.exclude,
                      exclusionOrigin: "user" as const,
                  }),
        }),
        binding,
        {
            experimentalOptIn:
                binding.capabilities.readiness.eligibility ===
                "experimental-opt-in",
        },
    );
    return {
        planId,
        status:
            plan.planHash === certificate.planHash &&
            verifyMeceCertificate(plan, certificate)
                ? "reproduced"
                : "not-reproduced",
    };
};

const SUMMARIES = {
    skipped: "skipped (not reproducible from current configuration)",
    reproduced: "planHash reproduced",
    "not-reproduced": "planHash not reproduced",
} as const satisfies Record<ReplanOutcome["status"], string>;

/** The report line for one re-plan outcome. */
export const replanSummary = ({ planId, status }: ReplanOutcome) =>
    `${planId}: ${SUMMARIES[status]}`;
