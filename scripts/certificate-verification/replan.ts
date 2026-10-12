import type { MeceCertificate } from "../../src/review/mece.ts";
import {
    createMecePlan,
    verifyMeceCertificate,
} from "../../src/review/mece.ts";
import { resolveSystemOneBinding } from "../../src/review/providers/system-one/catalog.ts";
import { DEFAULT_AUDIT_RULE_IDS } from "../../src/review/rules.ts";
import { collectReviewInput } from "../../src/review/source.ts";

const isDefaultProjectAudit = (certificate: MeceCertificate) =>
    certificate.snapshotManifest.source === "project" &&
    certificate.ruleManifest.rules.every(
        ({ origin }) => origin === "builtin",
    ) &&
    certificate.ruleManifest.expectedRuleIds.join() ===
        DEFAULT_AUDIT_RULE_IDS.join();

/**
 * Rebuilds a default project audit plan from the current tree. Returns a summary
 * line, or `null` when the tree does not reproduce the certificate's plan.
 */
export const replanCertificate = (
    root: string,
    certificate: MeceCertificate,
) => {
    const evidence = certificate.evaluations[0]?.evidence;
    if (!isDefaultProjectAudit(certificate) || evidence === undefined) {
        return `${certificate.planId}: skipped (not a default project audit)`;
    }
    const binding = resolveSystemOneBinding(evidence.modelId, {
        providerId: evidence.providerId,
    });
    const plan = createMecePlan(
        collectReviewInput(root, "project", { completeContext: true }),
        binding,
        {
            experimentalOptIn:
                binding.capabilities.readiness.eligibility ===
                "experimental-opt-in",
        },
    );
    return plan.planHash === certificate.planHash &&
        verifyMeceCertificate(plan, certificate)
        ? `${certificate.planId}: planHash reproduced`
        : null;
};
