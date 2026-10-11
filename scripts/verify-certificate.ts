import { lstatSync, readFileSync, realpathSync } from "node:fs";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { createMecePlan, verifyMeceCertificate } from "../src/review/mece.ts";
import { resolveSystemOneBinding } from "../src/review/providers/system-one/catalog.ts";
import { DEFAULT_AUDIT_RULE_IDS } from "../src/review/rules.ts";
import { collectReviewInput, resolveGitRoot } from "../src/review/source.ts";
import type { MeceCertificate } from "../src/review/mece.ts";
import { verifyCertificateBundle } from "./certificate-verification/verify.ts";

const usage =
    "Usage: bun --no-env-file scripts/verify-certificate.ts <bundle.json> [--repo <path>] [--replan]";

const [bundlePath, ...flags] = process.argv.slice(2);
const repoFlag = flags.indexOf("--repo");
const repoArgument = repoFlag >= 0 ? flags[repoFlag + 1] : ".";
const replan = flags.includes("--replan");
const knownFlags = flags.filter(
    (flag, index) =>
        flag === "--replan" ||
        flag === "--repo" ||
        (index > 0 && flags[index - 1] === "--repo"),
);
if (
    bundlePath === undefined ||
    repoArgument === undefined ||
    knownFlags.length !== flags.length
) {
    throw new Error(usage);
}

const root = realpathSync(resolveGitRoot(resolve(repoArgument)));

/** Reads one snapshot path inside the checkout without following symlinks. */
const readSource = (path: string) => {
    const target = resolve(root, path);
    const fromRoot = relative(root, target);
    if (
        isAbsolute(path) ||
        fromRoot === "" ||
        fromRoot === ".." ||
        fromRoot.startsWith(`..${sep}`) ||
        isAbsolute(fromRoot)
    ) {
        return undefined;
    }
    try {
        if (!lstatSync(target).isFile()) return undefined;
        return readFileSync(target);
    } catch {
        return undefined;
    }
};

const bundle: unknown = JSON.parse(readFileSync(bundlePath, "utf8"));
const result = verifyCertificateBundle(bundle, readSource);
const replanned: string[] = [];
if (result.status === "verified" && replan) {
    const certificates = (bundle as { certificates: MeceCertificate[] })
        .certificates;
    for (const certificate of certificates) {
        const builtin =
            certificate.snapshotManifest.source === "project" &&
            certificate.ruleManifest.rules.every(
                ({ origin }) => origin === "builtin",
            ) &&
            certificate.ruleManifest.expectedRuleIds.join() ===
                DEFAULT_AUDIT_RULE_IDS.join();
        const evidence = certificate.evaluations[0]?.evidence;
        if (!builtin || evidence === undefined) {
            replanned.push(
                `${certificate.planId}: skipped (not a default project audit)`,
            );
            continue;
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
        if (
            plan.planHash !== certificate.planHash ||
            !verifyMeceCertificate(plan, certificate)
        ) {
            console.error(
                JSON.stringify(
                    {
                        status: "failed",
                        issues: [
                            `re-planned tree does not reproduce ${certificate.planId}`,
                        ],
                    },
                    null,
                    2,
                ),
            );
            process.exit(1);
        }
        replanned.push(`${certificate.planId}: planHash reproduced`);
    }
}
console.log(
    JSON.stringify(replan ? { ...result, replanned } : result, null, 2),
);
if (result.status !== "verified") process.exit(1);
