import { readFileSync, realpathSync } from "node:fs";
import { resolve } from "node:path";
import type { MeceCertificate } from "../src/review/mece.ts";
import { resolveGitRoot } from "../src/review/source.ts";
import { sourceReaderFor } from "./certificate-verification/checkout.ts";
import { replanCertificate } from "./certificate-verification/replan.ts";
import { verifyCertificateBundle } from "./certificate-verification/verify.ts";

const usage =
    "Usage: bun --no-env-file scripts/verify-certificate.ts <bundle.json> [--repo <path>] [--replan]";

/** Parses `<bundle.json> [--repo <path>] [--replan]`; any other argument is a usage error. */
const parseArguments = (args: readonly string[]) => {
    const [bundlePath, ...flags] = args;
    const repoFlag = flags.indexOf("--repo");
    const repoArgument = repoFlag >= 0 ? flags[repoFlag + 1] : ".";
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
    return { bundlePath, repoArgument, replan: flags.includes("--replan") };
};

const { bundlePath, repoArgument, replan } = parseArguments(
    process.argv.slice(2),
);
const root = realpathSync(resolveGitRoot(resolve(repoArgument)));
const bundle: unknown = JSON.parse(readFileSync(bundlePath, "utf8"));
const result = verifyCertificateBundle(bundle, sourceReaderFor(root));
const replanned: string[] = [];
if (result.status === "verified" && replan) {
    const certificates = (bundle as { certificates: MeceCertificate[] })
        .certificates;
    for (const certificate of certificates) {
        const line = replanCertificate(root, certificate);
        if (line === null) {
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
        replanned.push(line);
    }
}
console.log(
    JSON.stringify(replan ? { ...result, replanned } : result, null, 2),
);
if (result.status !== "verified") process.exit(1);
