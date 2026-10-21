import { execFileSync } from "node:child_process";
import {
    mkdirSync,
    mkdtempSync,
    readFileSync,
    rmSync,
    writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { runReview } from "../../src/index.ts";
import type { MeceCertificate } from "../../src/review/mece.ts";
import { parseStrictJson } from "../../src/review/providers/strict-json.ts";
import { checkSystemOneUsage } from "../../src/review/system-one-usage.ts";
import type { ReviewConnectionOptions } from "../../src/type/api/config.ts";
import type { ReviewStatus } from "../../src/type/review/outcome.ts";
import type { Fetch } from "../../src/type/review/request.ts";
import type { SystemOneUsageAttempt } from "../../src/type/review/system-one.ts";
import { sourceReaderFor } from "../certificate-verification/checkout.ts";
import { verifyCertificateBundle } from "../certificate-verification/verify.ts";
import type { LoadedSample, SampleFile } from "./dataset.ts";

type EvaluationSample = Pick<LoadedSample, "rule" | "contents">;

/**
 * Evaluates one dataset sample through the public `runReview` API: the sample
 * becomes a fresh Git project without commits, the default rule universe is
 * audited, and the published certificate is independently verified before the
 * target rule's probability is read from it. Nothing else is trusted.
 */

export type Prediction = "violation" | "clean" | "uncertain";

export type AttemptLedger = {
    /** Provider attempts, including retries and failures. */
    attempts: number;
    retries: number;
    failed: number;
    unknownUsage: number;
    httpStatuses: readonly number[];
    /** Known provider usage per unit; null when the attempts are not summable. */
    usage: Readonly<Record<string, { input: number; output: number }>> | null;
};

export type AttemptSummary = {
    /** UTF-8 byte length of every request body handed to the transport, one per HTTP attempt. */
    requestBodyBytes: readonly number[];
    /** The audit's attempt ledger; null when no trusted ledger is available. */
    ledger: AttemptLedger | null;
};

export type SampleEvaluation =
    | {
          status: "answered";
          probability: number;
          classification: ReviewStatus;
          prediction: Prediction;
          /** Every audited rule's aggregated probability; only the target rule is labeled. */
          probabilities: Readonly<Record<string, number>>;
          providerId: string;
          modelId: string;
          reportedModel: string;
          plannedRequests: number;
          attempts: AttemptSummary;
          certificateHash: string;
      }
    | { status: "error"; message: string; attempts: AttemptSummary };

export type SampleRunOptions = Readonly<{
    connection: ReviewConnectionOptions;
    transport: Fetch;
    experimentalOptIn: boolean;
    /** The rule universe every certificate must cover exactly. */
    ruleIds: readonly string[];
}>;

const PREDICTIONS: Readonly<Record<ReviewStatus, Prediction>> = {
    PASS: "clean",
    UNCERTAIN: "uncertain",
    WARN: "violation",
    BLOCK: "violation",
};

export const predictionFor = (status: ReviewStatus): Prediction =>
    PREDICTIONS[status];

type Extracted<T> = { ok: true; value: T } | { ok: false; message: string };

const failure = (message: string) => ({ ok: false, message }) as const;

/** Records each request body's size, never its content or headers. */
const measuringTransport =
    (transport: Fetch, sizes: number[]): Fetch =>
    (input, init) => {
        sizes.push(Buffer.byteLength(String(init?.body ?? ""), "utf8"));
        return transport(input, init);
    };

const ledgerOf = (
    attempts: readonly SystemOneUsageAttempt[],
): AttemptLedger => {
    const checked = checkSystemOneUsage(attempts);
    return {
        attempts: attempts.length,
        retries: attempts.filter(({ retry }) => retry).length,
        failed: attempts.filter(({ outcome }) => outcome === "failed").length,
        unknownUsage: attempts.filter(({ usage }) => !("input" in usage))
            .length,
        httpStatuses: attempts.map(({ httpStatus }) => httpStatus),
        usage: checked.kind === "valid" ? checked.value.totalsByUnit : null,
    };
};

const summarizeAttempts = (
    attempts: readonly SystemOneUsageAttempt[] | null,
    requestBodyBytes: readonly number[],
): AttemptSummary => ({
    requestBodyBytes: [...requestBodyBytes],
    ledger: attempts === null ? null : ledgerOf(attempts),
});

const writeSampleRepository = (
    repository: string,
    files: readonly SampleFile[],
) => {
    execFileSync("git", ["init", "--quiet"], {
        cwd: repository,
        stdio: "pipe",
    });
    for (const { name, text } of files) {
        if (name !== basename(name) || name.startsWith("."))
            throw new Error(
                `Sample file name ${name} is not a plain basename.`,
            );
        writeFileSync(join(repository, name), text, {
            flag: "wx",
            mode: 0o600,
        });
    }
};

const sameSet = (left: readonly string[], right: readonly string[]) =>
    left.length === right.length &&
    new Set(left).size === left.length &&
    right.every((item) => left.includes(item));

/** The snapshot must hold exactly the sample's files, with nothing excluded. */
const checkSources = (
    certificate: MeceCertificate,
    files: readonly SampleFile[],
): Extracted<true> =>
    sameSet(
        certificate.snapshotManifest.actualSources.map(({ path }) => path),
        files.map(({ name }) => name),
    ) && certificate.snapshotManifest.exclusions.length === 0
        ? { ok: true, value: true }
        : failure("certificate sources differ from the sample files");

/** Each rule's aggregated result; the obligations must cover the rule universe exactly once. */
const resultsByRule = (
    certificate: MeceCertificate,
    ruleIds: readonly string[],
): Extracted<ReadonlyMap<string, { probability: number; status: string }>> => {
    const obligationRules = certificate.obligations.map(({ ruleId }) => ruleId);
    if (!sameSet(obligationRules, ruleIds))
        return failure("certificate obligations differ from the rule universe");
    const ruleByObligation = new Map(
        certificate.obligations.map(({ id, ruleId }) => [id, ruleId]),
    );
    const results = new Map(
        certificate.aggregation.results.flatMap((result) => {
            const rule = ruleByObligation.get(result.obligationId);
            return rule === undefined ? [] : [[rule, result] as const];
        }),
    );
    return results.size === ruleIds.length &&
        certificate.aggregation.results.length === ruleIds.length
        ? { ok: true, value: results }
        : failure("certificate aggregation differs from its obligations");
};

const STATUSES: readonly ReviewStatus[] = [
    "PASS",
    "UNCERTAIN",
    "WARN",
    "BLOCK",
];

const isReviewStatus = (value: string): value is ReviewStatus =>
    STATUSES.some((status) => status === value);

/** The single provider, model, and reported model behind every evaluation. */
const modelIdentity = (certificate: MeceCertificate) => {
    const identities = new Set(
        certificate.evaluations.map((evaluation) =>
            evaluation.questionState === "answered"
                ? JSON.stringify([
                      evaluation.evidence.providerId,
                      evaluation.evidence.modelId,
                      evaluation.evidence.reportedModel,
                  ])
                : "unanswered",
        ),
    );
    const [identity] = [...identities];
    if (identities.size !== 1 || identity === undefined)
        return failure("certificate evaluations disagree on the model");
    const parsed: unknown = JSON.parse(identity);
    return Array.isArray(parsed) &&
        parsed.length === 3 &&
        parsed.every((item) => typeof item === "string")
        ? {
              ok: true as const,
              value: {
                  providerId: String(parsed[0]),
                  modelId: String(parsed[1]),
                  reportedModel: String(parsed[2]),
              },
          }
        : failure("certificate evaluations are not all answered");
};

/** Parses the bundle and verifies it against the sample checkout, independently of the audit core. */
const verifiedCertificate = (
    bundleText: string,
    repository: string,
): Extracted<MeceCertificate> => {
    const parsed = parseStrictJson(bundleText);
    if (!parsed.ok) return failure(`certificate bundle is ${parsed.reason}`);
    const verification = verifyCertificateBundle(
        parsed.value,
        sourceReaderFor(repository),
    );
    if (verification.status !== "verified")
        return failure(
            `certificate verification failed: ${verification.issues.join("; ")}`,
        );
    const [certificate, ...rest] = (
        parsed.value as { certificates: MeceCertificate[] }
    ).certificates;
    return certificate === undefined || rest.length > 0
        ? failure("certificate bundle must hold exactly one certificate")
        : { ok: true, value: certificate };
};

const answeredEvaluation = (
    certificate: MeceCertificate,
    sample: EvaluationSample,
    options: SampleRunOptions,
    requestBodyBytes: readonly number[],
): Extracted<SampleEvaluation> => {
    const sources = checkSources(certificate, sample.contents);
    if (!sources.ok) return sources;
    const results = resultsByRule(certificate, options.ruleIds);
    if (!results.ok) return results;
    const identity = modelIdentity(certificate);
    if (!identity.ok) return identity;
    const target = results.value.get(sample.rule);
    if (target === undefined || !isReviewStatus(target.status))
        return failure("certificate has no valid result for the target rule");
    return {
        ok: true,
        value: {
            status: "answered",
            probability: target.probability,
            classification: target.status,
            prediction: predictionFor(target.status),
            probabilities: Object.fromEntries(
                [...results.value].map(([rule, { probability }]) => [
                    rule,
                    probability,
                ]),
            ),
            ...identity.value,
            plannedRequests: certificate.requests.length,
            attempts: summarizeAttempts(
                certificate.usage.attempts,
                requestBodyBytes,
            ),
            certificateHash: certificate.certificateHash,
        },
    };
};

/** Reads the published certificate; any shape or verification problem becomes an error evaluation. */
const evaluationFromCertificate = (
    published: Readonly<{ certificatePath: string; repository: string }>,
    sample: EvaluationSample,
    options: SampleRunOptions,
    requestBodyBytes: readonly number[],
): SampleEvaluation => {
    const certificate = verifiedCertificate(
        readFileSync(published.certificatePath, "utf8"),
        published.repository,
    );
    const evaluation = certificate.ok
        ? answeredEvaluation(
              certificate.value,
              sample,
              options,
              requestBodyBytes,
          )
        : certificate;
    return evaluation.ok
        ? evaluation.value
        : {
              status: "error",
              message: evaluation.message,
              attempts: summarizeAttempts(null, requestBodyBytes),
          };
};

/**
 * Audits one sample in a private temporary repository that is always removed.
 * @param sample Target rule and source files, without expected-label metadata.
 * @param options Connection, transport, opt-in, and the expected rule universe.
 */
export const evaluateSample = async (
    sample: EvaluationSample,
    options: SampleRunOptions,
): Promise<SampleEvaluation> => {
    const workspace = mkdtempSync(join(tmpdir(), "noulint-prompt-quality-"));
    try {
        const repository = join(workspace, "repository");
        mkdirSync(repository, { mode: 0o700 });
        writeSampleRepository(repository, sample.contents);
        const certificatePath = join(workspace, "certificate.json");
        const requestBodyBytes: number[] = [];
        const outcome = await runReview({
            ...options.connection,
            cwd: repository,
            source: "project",
            certificatePath,
            output: () => undefined,
            fetch: measuringTransport(options.transport, requestBodyBytes),
            ...(options.experimentalOptIn ? { experimentalOptIn: true } : {}),
        });
        return outcome.status === "ERROR"
            ? {
                  status: "error",
                  message: outcome.message,
                  attempts: summarizeAttempts(
                      outcome.usageAttempts ?? [],
                      requestBodyBytes,
                  ),
              }
            : evaluationFromCertificate(
                  { certificatePath, repository },
                  sample,
                  options,
                  requestBodyBytes,
              );
    } finally {
        rmSync(workspace, { recursive: true, force: true });
    }
};
