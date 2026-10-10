import {
    InputLimitError,
    ProviderUsageError,
    RequestBodyLimitError,
} from "@/src/review/decision.ts";
import type { ClefModel } from "@/src/type/api/config.ts";
import type { DecisionInput } from "@/src/type/review/request.ts";
import type {
    ReviewResult,
    ReviewUsageObservation,
} from "@/src/type/review/response.ts";
import type { ClefPreparedInput } from "./clef-input.ts";
import { prepareClefInput } from "./clef-input.ts";
import { restoreAnswers } from "./clef-response.ts";
import type {
    Calibration,
    CalibrationRun,
    UsageObservation,
} from "./clef-usage-calibration.ts";
import {
    calibrateUsagePlateau,
    MIN_PROBE_INCREMENT_TOKENS,
    observe,
    PROBE_INCREMENT_TOLERANCE,
    PROBE_SUFFIX,
    recheckCachedPlateau,
    stableUsage,
} from "./clef-usage-calibration.ts";

export type { ClefPreparedInput } from "./clef-input.ts";
export { parseClefResponse, restoreClefAnswers } from "./clef-response.ts";
export { MAX_CLEF_REQUEST_BODY_BYTES } from "./clef-usage-calibration.ts";
export { prepareClefInput };

// 1 actual + 2 baseline + 19 calibration + 1 repeat + 2 probe-only + 2 suffix + 2 closing checks.
const MAX_EVALUATION_REQUESTS = 29;
/** A usage-only experiment result that cannot be used as review or audit evidence. */
export type ClefUsageDiagnosticsResult = {
    kind: "usage-diagnostic";
    completeness: "not-proven";
    observedResult: Readonly<Pick<ReviewResult, "answers" | "model">>;
    telemetry: {
        hashes: Pick<
            ClefPreparedInput,
            "requestHash" | "sourceHash" | "questionSetHash"
        >;
        observedCounterPlateau: {
            inputTokens: number;
            paddingLength: number;
        };
        usage: readonly ReviewUsageObservation[];
    };
};

type ClefRequest = (
    prepared: ClefPreparedInput,
    state: string,
) => Promise<ReviewResult>;

/**
 * Creates a run-local usage diagnostic; it never establishes audit completeness.
 * Answers come exclusively from the unpadded actual-state response and are nested in the diagnostic.
 * @param model Selected Cloudflare CLEF model.
 * @param request Sends one validated-shape request and returns its strictly validated response.
 */
export const createClefUsageDiagnosticsEvaluator = (
    model: ClefModel,
    request: ClefRequest,
) => {
    const calibrations = new Map<string, Promise<Calibration>>();
    let disabled = false;

    const evaluate = async (input: DecisionInput) => {
        const prepared = prepareClefInput(input, model);
        if (disabled)
            throw new Error(
                "Cloudflare CLEF usage diagnostics are disabled after an inconclusive measurement.",
            );
        let requestCount = 0;
        const observations: ReviewUsageObservation[] = [];
        const send = async (stage: string, state: string) => {
            requestCount += 1;
            if (requestCount > MAX_EVALUATION_REQUESTS) {
                throw new Error(
                    "Cloudflare CLEF usage diagnostic request budget was exhausted.",
                );
            }
            try {
                const response = await request(prepared, state);
                observations.push(observe(stage, response));
                return response;
            } catch (error) {
                if (error instanceof ProviderUsageError) {
                    observations.push(
                        ...error.usage.map((sample) => ({ ...sample, stage })),
                    );
                }
                if (stage !== "actual-1" && error instanceof InputLimitError) {
                    throw new Error(
                        "Cloudflare CLEF synthetic usage probe received HTTP 413; only an actual-input response can establish an input limit.",
                    );
                }
                if (
                    stage !== "actual-1" &&
                    error instanceof RequestBodyLimitError
                ) {
                    throw new Error(
                        "Cloudflare CLEF synthetic usage probe exceeded the local request-body limit.",
                    );
                }
                throw error;
            }
        };

        try {
            const actual = await send("actual-1", prepared.state);
            const actualFirstSample = observe("actual-1", actual);
            const usage: UsageObservation[] = [actualFirstSample];
            const baselineFirst = await send("baseline-1", "");
            const baselineSecond = await send("baseline-2", "");
            const baselineSamples = [baselineFirst, baselineSecond].map(
                (response, index) => observe(`baseline-${index + 1}`, response),
            );
            const baseline = stableUsage("baseline", baselineSamples);
            usage.push(...baselineSamples);

            const cachedCalibration = calibrations.get(
                prepared.questionSetHash,
            );
            let calibration: Calibration;
            let actualCalibrationRun: CalibrationRun | undefined;
            if (cachedCalibration === undefined) {
                const pendingCalibration = calibrateUsagePlateau(
                    baseline.inputTokens,
                    send,
                ).then((run) => {
                    actualCalibrationRun = run;
                    return run.calibration;
                });
                calibrations.set(prepared.questionSetHash, pendingCalibration);
                calibration = await pendingCalibration;
                if (actualCalibrationRun === undefined) {
                    throw new Error(
                        "Cloudflare CLEF calibration did not retain its current-run observations.",
                    );
                }
                usage.push(...actualCalibrationRun.usage);
            } else {
                calibration = await cachedCalibration;
                if (baseline.inputTokens !== calibration.baselineTokens) {
                    throw new Error(
                        "Cloudflare CLEF baseline changed since calibration; the usage diagnostic is inconclusive.",
                    );
                }
                usage.push(...(await recheckCachedPlateau(calibration, send)));
            }

            const actualRepeat = await send("actual-2", prepared.state);
            const actualRepeatSample = observe("actual-2", actualRepeat);
            const actualSamples = [actualFirstSample, actualRepeatSample];
            usage.push(actualRepeatSample);
            const actualUsage = stableUsage("actual", actualSamples);
            if (baseline.inputTokens >= actualUsage.inputTokens) {
                throw new Error(
                    "Cloudflare CLEF usage did not grow from the empty-state baseline; the usage diagnostic is inconclusive.",
                );
            }
            if (
                actualUsage.inputTokens > calibration.observedInputTokenPlateau
            ) {
                throw new Error(
                    "Cloudflare CLEF actual usage exceeded its previously observed counter plateau; the usage diagnostic is inconclusive.",
                );
            }
            if (
                actualUsage.inputTokens ===
                calibration.observedInputTokenPlateau
            ) {
                throw new Error(
                    "Cloudflare CLEF usage diagnostic saturated at the observed counter plateau; input coverage remains unproven.",
                );
            }

            const probeOnlyFirst = await send("probe-only-1", PROBE_SUFFIX);
            const probeOnlySecond = await send("probe-only-2", PROBE_SUFFIX);
            const probeOnlySamples = [probeOnlyFirst, probeOnlySecond].map(
                (response, index) =>
                    observe(`probe-only-${index + 1}`, response),
            );
            usage.push(...probeOnlySamples);
            const probeOnlyUsage = stableUsage("probe-only", probeOnlySamples);

            const extendedState = prepared.state + PROBE_SUFFIX;
            const extendedFirst = await send(
                "actual-plus-probe-1",
                extendedState,
            );
            const extendedSecond = await send(
                "actual-plus-probe-2",
                extendedState,
            );
            const extendedSamples = [extendedFirst, extendedSecond].map(
                (response, index) =>
                    observe(`actual-plus-probe-${index + 1}`, response),
            );
            usage.push(...extendedSamples);
            const extendedUsage = stableUsage(
                "actual-plus-probe",
                extendedSamples,
            );
            if (
                extendedUsage.inputTokens >
                calibration.observedInputTokenPlateau
            ) {
                throw new Error(
                    "Cloudflare CLEF padded usage exceeded its previously observed counter plateau; the usage diagnostic is inconclusive.",
                );
            }
            if (
                extendedUsage.inputTokens ===
                calibration.observedInputTokenPlateau
            ) {
                throw new Error(
                    "Cloudflare CLEF usage diagnostic saturated at the observed counter plateau; input coverage remains unproven.",
                );
            }
            if (
                probeOnlyUsage.inputTokens >=
                calibration.observedInputTokenPlateau
            ) {
                throw new Error(
                    "Cloudflare CLEF probe-only usage saturated before comparison; the diagnostic is inconclusive.",
                );
            }

            const actualIncrement =
                extendedUsage.inputTokens - actualUsage.inputTokens;
            const probeIncrement =
                probeOnlyUsage.inputTokens - baseline.inputTokens;
            if (
                actualIncrement < MIN_PROBE_INCREMENT_TOKENS ||
                probeIncrement < MIN_PROBE_INCREMENT_TOKENS ||
                Math.abs(actualIncrement - probeIncrement) >
                    PROBE_INCREMENT_TOLERANCE
            ) {
                throw new Error(
                    "Cloudflare CLEF padding increments do not match the usage diagnostic boundary; behavior is inconclusive.",
                );
            }

            const baselineFinalResponse = await send("baseline-final", "");
            const baselineFinalSample = observe(
                "baseline-final",
                baselineFinalResponse,
            );
            usage.push(baselineFinalSample);
            const actualFinalResponse = await send(
                "actual-final",
                prepared.state,
            );
            const actualFinalSample = observe(
                "actual-final",
                actualFinalResponse,
            );
            usage.push(actualFinalSample);
            stableUsage("baseline across evaluation", [
                ...baselineSamples,
                baselineFinalSample,
            ]);
            stableUsage("actual across evaluation", [
                ...actualSamples,
                actualFinalSample,
            ]);

            return {
                kind: "usage-diagnostic",
                completeness: "not-proven",
                observedResult: {
                    model: actual.model,
                    answers: restoreAnswers(actual, prepared),
                },
                telemetry: {
                    hashes: {
                        requestHash: prepared.requestHash,
                        sourceHash: prepared.sourceHash,
                        questionSetHash: prepared.questionSetHash,
                    },
                    observedCounterPlateau: {
                        inputTokens: calibration.observedInputTokenPlateau,
                        paddingLength: calibration.plateauPaddingLength,
                    },
                    usage,
                },
            } satisfies ClefUsageDiagnosticsResult;
        } catch (error) {
            if (
                !(error instanceof InputLimitError) &&
                !(error instanceof RequestBodyLimitError)
            ) {
                disabled = true;
            }
            if (error instanceof InputLimitError)
                throw new InputLimitError(observations, error.message);
            if (error instanceof RequestBodyLimitError)
                throw new RequestBodyLimitError(error.message, observations);
            throw new ProviderUsageError(
                error instanceof Error
                    ? error.message
                    : "Cloudflare CLEF usage diagnostic failed.",
                observations,
            );
        }
    };
    return evaluate;
};
