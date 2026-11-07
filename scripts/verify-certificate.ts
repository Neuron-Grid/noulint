import { readFileSync, realpathSync } from "node:fs";
import { resolve } from "node:path";
import { sourceReaderFor } from "@/scripts/certificate-verification/checkout.ts";
import {
    type ReplanOutcome,
    replanCertificate,
    replanSummary,
} from "@/scripts/certificate-verification/replan.ts";
import { verifyCertificateBundle } from "@/scripts/certificate-verification/verify.ts";
import { resolveGitRoot } from "@/src/adapters/source.ts";
import type { MeceCertificate } from "@/src/audit/mece.ts";

const usage =
    "Usage: bun --no-env-file scripts/verify-certificate.ts <bundle.json> [--repo <path>] [--replan]";

type VerifyArguments = {
    bundlePath: string;
    repoArgument: string;
    replan: boolean;
};

type ParsedArguments = { ok: true; arguments: VerifyArguments } | { ok: false };

/** Parses `<bundle.json> [--repo <path>] [--replan]`; any other argument is a usage error. */
const parseArguments = (args: readonly string[]): ParsedArguments => {
    const [bundlePath, ...flags] = args;
    const repoFlag = flags.indexOf("--repo");
    const repoArgument = repoFlag >= 0 ? flags[repoFlag + 1] : ".";
    const knownFlags = flags.filter(
        (flag, index) =>
            flag === "--replan" ||
            flag === "--repo" ||
            (index > 0 && flags[index - 1] === "--repo"),
    );
    return bundlePath === undefined ||
        repoArgument === undefined ||
        knownFlags.length !== flags.length
        ? { ok: false }
        : {
              ok: true,
              arguments: {
                  bundlePath,
                  repoArgument,
                  replan: flags.includes("--replan"),
              },
          };
};

/** Re-plans certificates in order, stopping at the first one the tree does not reproduce. */
const replanAll = (
    replan: (certificate: MeceCertificate) => Promise<ReplanOutcome>,
    certificates: readonly MeceCertificate[],
    outcomes: readonly ReplanOutcome[] = [],
): Promise<readonly ReplanOutcome[]> => {
    const [certificate, ...rest] = certificates;
    if (certificate === undefined) return Promise.resolve(outcomes);
    return replan(certificate).then((outcome) =>
        outcome.status === "not-reproduced"
            ? [...outcomes, outcome]
            : replanAll(replan, rest, [...outcomes, outcome]),
    );
};

type Output = { log: (text: string) => void; error: (text: string) => void };

const json = (value: unknown) => JSON.stringify(value, null, 2);

/** Verifies one bundle against a checkout, optionally re-planning it, and returns the exit code. */
export const main = async (
    args: readonly string[],
    output: Output = console,
): Promise<number> => {
    const parsed = parseArguments(args);
    if (!parsed.ok) {
        output.error(usage);
        return 1;
    }
    const { bundlePath, repoArgument, replan } = parsed.arguments;
    const root = realpathSync(resolveGitRoot(resolve(repoArgument)));
    const bundle: unknown = JSON.parse(readFileSync(bundlePath, "utf8"));
    const result = verifyCertificateBundle(bundle, sourceReaderFor(root));
    const outcomes =
        result.status === "verified" && replan
            ? await replanAll(
                  (certificate) => replanCertificate(root, certificate),
                  (bundle as { certificates: MeceCertificate[] }).certificates,
              )
            : [];
    const failed = outcomes.find(({ status }) => status === "not-reproduced");
    if (failed !== undefined) {
        output.error(
            json({
                status: "failed",
                issues: [`re-planned tree does not reproduce ${failed.planId}`],
            }),
        );
        return 1;
    }
    output.log(
        json(
            replan
                ? { ...result, replanned: outcomes.map(replanSummary) }
                : result,
        ),
    );
    return result.status === "verified" ? 0 : 1;
};

if (import.meta.main) process.exitCode = await main(process.argv.slice(2));
