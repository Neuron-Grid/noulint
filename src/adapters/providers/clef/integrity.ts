import type {
    ClefInputPreparation,
    ClefPreparedInput,
} from "@/src/adapters/providers/clef/input.ts";
import { checkClefInput } from "@/src/adapters/providers/clef/input.ts";
import { restoreAnswers } from "@/src/adapters/providers/clef/response.ts";
import type {
    Calibration,
    MeasurementOutcome,
    UsageObservation,
} from "@/src/adapters/providers/clef/usage-calibration.ts";
import {
    calibrateUsagePlateau,
    MIN_PROBE_INCREMENT_TOKENS,
    observe,
    PROBE_INCREMENT_TOLERANCE,
    PROBE_SUFFIX,
    recheckCachedPlateau,
    stableUsage,
} from "@/src/adapters/providers/clef/usage-calibration.ts";
import type { ReviewResult } from "@/src/audit/evaluation-result.ts";
import {
    InputLimitError,
    ProviderUsageError,
    RequestBodyLimitError,
} from "@/src/audit/provider-errors.ts";
import type { DecisionInput } from "@/src/audit/questions.ts";
import type { ReviewUsageObservation } from "@/src/audit/usage-model.ts";
import type { ClefModel } from "@/src/config/model.ts";
import { settle } from "@/src/shared/async.ts";

export type {
    ClefInputPreparation,
    ClefPreparedInput,
} from "@/src/adapters/providers/clef/input.ts";
export {
    checkClefInput,
    prepareClefInput,
} from "@/src/adapters/providers/clef/input.ts";
export {
    checkClefResponse,
    parseClefResponse,
    restoreClefAnswers,
} from "@/src/adapters/providers/clef/response.ts";
export { MAX_CLEF_REQUEST_BODY_BYTES } from "@/src/adapters/providers/clef/usage-calibration.ts";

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
export type ClefUsageDiagnosticsOutcome =
    | ClefUsageDiagnosticsResult
    | {
          kind: "invalid-input";
          completeness: "not-proven";
          message: string;
      }
    | {
          kind: "inconclusive";
          completeness: "not-proven";
          message: string;
          usage: readonly ReviewUsageObservation[];
      };

type ClefRequest = (
    prepared: ClefPreparedInput,
    state: string,
) => Promise<ReviewResult>;

type SendDiagnostic = (stage: string, state: string) => Promise<ReviewResult>;

/** Usage samples a failed request reported, relabeled with the diagnostic stage. */
const failureObservations = (stage: string, error: unknown) =>
    error instanceof ProviderUsageError
        ? error.usage.map((sample) => ({ ...sample, stage }))
        : [];

/** Only the actual-input request may establish an input or body limit; a synthetic probe fails generically. */
const probeFailure = (stage: string, error: unknown) => {
    if (stage === "actual-1") return error;
    if (error instanceof InputLimitError)
        return new Error(
            "Cloudflare CLEF synthetic usage probe received HTTP 413; only an actual-input response can establish an input limit.",
        );
    if (error instanceof RequestBodyLimitError)
        return new Error(
            "Cloudflare CLEF synthetic usage probe exceeded the local request-body limit.",
        );
    return error;
};

/**
 * Creates one evaluation's sender. It enforces the per-evaluation request
 * budget and records every observed usage sample, including failed requests.
 */
const createDiagnosticSender = (
    prepared: ClefPreparedInput,
    request: ClefRequest,
) => {
    const observations: ReviewUsageObservation[] = [];
    let sentRequestCount = 0;
    const send: SendDiagnostic = async (stage, state) => {
        sentRequestCount += 1;
        if (sentRequestCount > MAX_EVALUATION_REQUESTS) {
            throw new Error(
                "Cloudflare CLEF usage diagnostic request budget was exhausted.",
            );
        }
        const sent = await settle(() => request(prepared, state));
        observations.push(
            ...(sent.ok
                ? [observe(stage, sent.value)]
                : failureObservations(stage, sent.error)),
        );
        if (!sent.ok) throw probeFailure(stage, sent.error);
        return sent.value;
    };
    return { send, observed: () => [...observations] };
};

/** Samples the empty state twice; both samples must report the same usage. */
const measureBaseline = async (
    send: SendDiagnostic,
): Promise<
    MeasurementOutcome<{
        samples: UsageObservation[];
        baseline: UsageObservation;
    }>
> => {
    const samples = [
        observe("baseline-1", await send("baseline-1", "")),
        observe("baseline-2", await send("baseline-2", "")),
    ];
    const baseline = stableUsage("baseline", samples);
    return baseline.kind === "measured"
        ? { kind: "measured", value: { samples, baseline: baseline.value } }
        : baseline;
};

/**
 * Calibrates the counter plateau once per question set in this run, caching the
 * pending calibration; a later evaluation instead rechecks the cached plateau,
 * which requires an unchanged baseline.
 */
type CalibrationLookup = (
    questionSetHash: string,
    baselineTokens: number,
    send: SendDiagnostic,
) => Promise<
    MeasurementOutcome<{ calibration: Calibration; usage: UsageObservation[] }>
>;

/** Owns the run-local cache; callers can request a calibration but cannot mutate cache state. */
const createCalibrationLookup = () => {
    const calibrations = new Map<
        string,
        Promise<MeasurementOutcome<Calibration>>
    >();
    const getCalibration: CalibrationLookup = async (
        questionSetHash,
        baselineTokens,
        send,
    ) => {
        const cached = calibrations.get(questionSetHash);
        if (cached === undefined) {
            const run = calibrateUsagePlateau(baselineTokens, send);
            const pending = run.then((outcome) =>
                outcome.kind === "measured"
                    ? {
                          kind: "measured" as const,
                          value: outcome.value.calibration,
                      }
                    : outcome,
            );
            calibrations.set(questionSetHash, pending);
            const [outcome] = await Promise.all([run, pending]);
            return outcome;
        }
        const calibrationOutcome = await cached;
        if (calibrationOutcome.kind === "inconclusive")
            return calibrationOutcome;
        const calibration = calibrationOutcome.value;
        if (baselineTokens !== calibration.baselineTokens) {
            return {
                kind: "inconclusive",
                message:
                    "Cloudflare CLEF baseline changed since calibration; the usage diagnostic is inconclusive.",
            };
        }
        const recheck = await recheckCachedPlateau(calibration, send);
        return recheck.kind === "measured"
            ? {
                  kind: "measured",
                  value: { calibration, usage: recheck.value },
              }
            : recheck;
    };
    return getCalibration;
};

/** Actual usage must grow from the baseline and stay strictly below the observed plateau. */
const checkBelowPlateau = (
    baselineTokens: number,
    actualTokens: number,
    calibration: Calibration,
): MeasurementOutcome<void> => {
    if (baselineTokens >= actualTokens) {
        return {
            kind: "inconclusive",
            message:
                "Cloudflare CLEF usage did not grow from the empty-state baseline; the usage diagnostic is inconclusive.",
        };
    }
    if (actualTokens > calibration.observedInputTokenPlateau) {
        return {
            kind: "inconclusive",
            message:
                "Cloudflare CLEF actual usage exceeded its previously observed counter plateau; the usage diagnostic is inconclusive.",
        };
    }
    if (actualTokens === calibration.observedInputTokenPlateau) {
        return {
            kind: "inconclusive",
            message:
                "Cloudflare CLEF usage diagnostic saturated at the observed counter plateau; input coverage remains unproven.",
        };
    }
    return { kind: "measured", value: undefined };
};

const repeatedActualUsage = async (
    send: SendDiagnostic,
    check: Readonly<{
        state: string;
        first: UsageObservation;
        baselineTokens: number;
        calibration: Calibration;
    }>,
) => {
    const repeat = observe("actual-2", await send("actual-2", check.state));
    const samples = [check.first, repeat];
    const usage = stableUsage("actual", samples);
    if (usage.kind === "inconclusive") return usage;
    const plateauCheck = checkBelowPlateau(
        check.baselineTokens,
        usage.value.inputTokens,
        check.calibration,
    );
    return plateauCheck.kind === "inconclusive"
        ? plateauCheck
        : {
              kind: "measured" as const,
              value: { samples, repeat, usage: usage.value },
          };
};

/** Sends the two empty-state probes before testing their usage stability. */
const probeOnlySamples = async (send: SendDiagnostic) => [
    observe("probe-only-1", await send("probe-only-1", PROBE_SUFFIX)),
    observe("probe-only-2", await send("probe-only-2", PROBE_SUFFIX)),
];

const extendedProbeSamples = async (send: SendDiagnostic, state: string) => {
    const extendedState = state + PROBE_SUFFIX;
    return [
        observe(
            "actual-plus-probe-1",
            await send("actual-plus-probe-1", extendedState),
        ),
        observe(
            "actual-plus-probe-2",
            await send("actual-plus-probe-2", extendedState),
        ),
    ];
};

type ProbeComparison = Readonly<{
    state: string;
    baselineTokens: number;
    actualTokens: number;
    calibration: Calibration;
}>;

/** Both probe increments must match above the minimum and below the plateau. */
const measureProbeIncrements = async (
    send: SendDiagnostic,
    comparison: ProbeComparison,
): Promise<MeasurementOutcome<UsageObservation[]>> => {
    const { state, baselineTokens, actualTokens, calibration } = comparison;
    const probeSamples = await probeOnlySamples(send);
    const probeOnlyUsage = stableUsage("probe-only", probeSamples);
    if (probeOnlyUsage.kind === "inconclusive") return probeOnlyUsage;
    const extendedSamples = await extendedProbeSamples(send, state);
    const extendedUsage = stableUsage("actual-plus-probe", extendedSamples);
    if (extendedUsage.kind === "inconclusive") return extendedUsage;
    if (
        extendedUsage.value.inputTokens > calibration.observedInputTokenPlateau
    ) {
        return {
            kind: "inconclusive",
            message:
                "Cloudflare CLEF padded usage exceeded its previously observed counter plateau; the usage diagnostic is inconclusive.",
        };
    }
    if (
        extendedUsage.value.inputTokens ===
        calibration.observedInputTokenPlateau
    ) {
        return {
            kind: "inconclusive",
            message:
                "Cloudflare CLEF usage diagnostic saturated at the observed counter plateau; input coverage remains unproven.",
        };
    }
    if (
        probeOnlyUsage.value.inputTokens >=
        calibration.observedInputTokenPlateau
    ) {
        return {
            kind: "inconclusive",
            message:
                "Cloudflare CLEF probe-only usage saturated before comparison; the diagnostic is inconclusive.",
        };
    }
    const actualIncrement = extendedUsage.value.inputTokens - actualTokens;
    const probeIncrement = probeOnlyUsage.value.inputTokens - baselineTokens;
    if (
        actualIncrement < MIN_PROBE_INCREMENT_TOKENS ||
        probeIncrement < MIN_PROBE_INCREMENT_TOKENS ||
        Math.abs(actualIncrement - probeIncrement) > PROBE_INCREMENT_TOLERANCE
    ) {
        return {
            kind: "inconclusive",
            message:
                "Cloudflare CLEF padding increments do not match the usage diagnostic boundary; behavior is inconclusive.",
        };
    }
    return {
        kind: "measured",
        value: [...probeSamples, ...extendedSamples],
    };
};

/** Final baseline and actual samples must still match their earlier samples. */
const confirmStableUsage = async (
    send: SendDiagnostic,
    state: string,
    baselineSamples: readonly UsageObservation[],
    actualSamples: readonly UsageObservation[],
): Promise<MeasurementOutcome<UsageObservation[]>> => {
    const baselineFinal = observe(
        "baseline-final",
        await send("baseline-final", ""),
    );
    const actualFinal = observe(
        "actual-final",
        await send("actual-final", state),
    );
    const baselineStability = stableUsage("baseline across evaluation", [
        ...baselineSamples,
        baselineFinal,
    ]);
    if (baselineStability.kind === "inconclusive") return baselineStability;
    const actualStability = stableUsage("actual across evaluation", [
        ...actualSamples,
        actualFinal,
    ]);
    if (actualStability.kind === "inconclusive") return actualStability;
    return { kind: "measured", value: [baselineFinal, actualFinal] };
};

type DiagnosticRunOutcome =
    | { kind: "completed"; result: ClefUsageDiagnosticsResult }
    | { kind: "inconclusive"; message: string };

const completedDiagnostic = (
    prepared: ClefPreparedInput,
    actual: ReviewResult,
    calibration: Calibration,
    usage: readonly UsageObservation[],
) => ({
    kind: "completed" as const,
    result: {
        kind: "usage-diagnostic" as const,
        completeness: "not-proven" as const,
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
    },
});

/** Runs one usage diagnostic; answers come only from the unpadded actual-state response. */
const runUsageDiagnostic = async (
    prepared: ClefPreparedInput,
    send: SendDiagnostic,
    getCalibration: CalibrationLookup,
): Promise<DiagnosticRunOutcome> => {
    const actual = await send("actual-1", prepared.state);
    const actualFirst = observe("actual-1", actual);
    const baselineMeasurement = await measureBaseline(send);
    if (baselineMeasurement.kind === "inconclusive") return baselineMeasurement;
    const { samples: baselineSamples, baseline } = baselineMeasurement.value;
    const calibration = await getCalibration(
        prepared.questionSetHash,
        baseline.inputTokens,
        send,
    );
    if (calibration.kind === "inconclusive") return calibration;
    const calibrated = calibration.value;
    const actualMeasurement = await repeatedActualUsage(send, {
        state: prepared.state,
        first: actualFirst,
        baselineTokens: baseline.inputTokens,
        calibration: calibrated.calibration,
    });
    if (actualMeasurement.kind === "inconclusive") return actualMeasurement;
    const {
        samples: actualSamples,
        repeat: actualRepeat,
        usage: actualUsage,
    } = actualMeasurement.value;
    const probeMeasurement = await measureProbeIncrements(send, {
        state: prepared.state,
        baselineTokens: baseline.inputTokens,
        actualTokens: actualUsage.inputTokens,
        calibration: calibrated.calibration,
    });
    if (probeMeasurement.kind === "inconclusive") return probeMeasurement;
    const finalMeasurement = await confirmStableUsage(
        send,
        prepared.state,
        baselineSamples,
        actualSamples,
    );
    if (finalMeasurement.kind === "inconclusive") return finalMeasurement;
    return completedDiagnostic(prepared, actual, calibrated.calibration, [
        actualFirst,
        ...baselineSamples,
        ...calibrated.usage,
        actualRepeat,
        ...probeMeasurement.value,
        ...finalMeasurement.value,
    ]);
};

/** Re-raises a diagnostic failure with every observation, keeping limit failures distinguishable. */
const diagnosticFailure = (
    error: unknown,
    observations: readonly ReviewUsageObservation[],
) => {
    if (error instanceof InputLimitError)
        return new InputLimitError(observations, error.message);
    if (error instanceof RequestBodyLimitError)
        return new RequestBodyLimitError(error.message, observations);
    return new ProviderUsageError(
        error instanceof Error
            ? error.message
            : "Cloudflare CLEF usage diagnostic failed.",
        observations,
    );
};

/**
 * Creates a run-local usage diagnostic; it never establishes audit completeness.
 * Answers come exclusively from the unpadded actual-state response and are nested in the diagnostic.
 * Calibrations are cached per question set for this run, and any inconclusive
 * measurement disables later diagnostics; an input or body limit does not.
 * @param model Selected Cloudflare CLEF model.
 * @param request Sends one validated-shape request and returns its strictly validated response.
 */
export const createClefUsageDiagnosticsEvaluator = (
    model: ClefModel,
    request: ClefRequest,
) => {
    const getCalibration = createCalibrationLookup();
    let disabled = false;

    const evaluatePrepared = async (prepared: ClefPreparedInput) => {
        if (disabled) {
            return {
                kind: "inconclusive" as const,
                completeness: "not-proven" as const,
                message:
                    "Cloudflare CLEF usage diagnostics are disabled after an inconclusive measurement.",
                usage: [],
            };
        }
        const { send, observed } = createDiagnosticSender(prepared, request);
        try {
            const outcome = await runUsageDiagnostic(
                prepared,
                send,
                getCalibration,
            );
            if (outcome.kind === "inconclusive") {
                disabled = true;
                return {
                    kind: "inconclusive" as const,
                    completeness: "not-proven" as const,
                    message: outcome.message,
                    usage: observed(),
                };
            }
            return outcome.result;
        } catch (error) {
            if (
                !(error instanceof InputLimitError) &&
                !(error instanceof RequestBodyLimitError)
            ) {
                disabled = true;
            }
            throw diagnosticFailure(error, observed());
        }
    };

    const evaluate = async (input: DecisionInput) => {
        const preparation: ClefInputPreparation = checkClefInput(input, model);
        return preparation.ok
            ? evaluatePrepared(preparation.value)
            : {
                  kind: "invalid-input" as const,
                  completeness: "not-proven" as const,
                  message: preparation.message,
              };
    };
    return evaluate;
};
