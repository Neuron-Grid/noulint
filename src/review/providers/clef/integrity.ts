import { settle } from "@/src/review/async.ts";
import {
    InputLimitError,
    ProviderUsageError,
    RequestBodyLimitError,
} from "@/src/review/provider-errors.ts";
import type { ClefModel } from "@/src/type/api/config.ts";
import type { DecisionInput } from "@/src/type/review/request.ts";
import type {
    ReviewResult,
    ReviewUsageObservation,
} from "@/src/type/review/response.ts";
import type { ClefPreparedInput } from "./input.ts";
import { prepareClefInput } from "./input.ts";
import { restoreAnswers } from "./response.ts";
import type { Calibration, UsageObservation } from "./usage-calibration.ts";
import {
    calibrateUsagePlateau,
    MIN_PROBE_INCREMENT_TOKENS,
    observe,
    PROBE_INCREMENT_TOLERANCE,
    PROBE_SUFFIX,
    recheckCachedPlateau,
    stableUsage,
} from "./usage-calibration.ts";

export type { ClefPreparedInput } from "./input.ts";
export {
    checkClefResponse,
    parseClefResponse,
    restoreClefAnswers,
} from "./response.ts";
export { MAX_CLEF_REQUEST_BODY_BYTES } from "./usage-calibration.ts";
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
    const sentStages: string[] = [];
    const send: SendDiagnostic = async (stage, state) => {
        sentStages.push(stage);
        if (sentStages.length > MAX_EVALUATION_REQUESTS) {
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
const measureBaseline = async (send: SendDiagnostic) => {
    const samples = [
        observe("baseline-1", await send("baseline-1", "")),
        observe("baseline-2", await send("baseline-2", "")),
    ];
    return { samples, baseline: stableUsage("baseline", samples) };
};

/**
 * Calibrates the counter plateau once per question set in this run, caching the
 * pending calibration; a later evaluation instead rechecks the cached plateau,
 * which requires an unchanged baseline.
 */
const calibrationFor = async (
    calibrations: Map<string, Promise<Calibration>>,
    questionSetHash: string,
    baselineTokens: number,
    send: SendDiagnostic,
) => {
    const cached = calibrations.get(questionSetHash);
    if (cached === undefined) {
        const run = calibrateUsagePlateau(baselineTokens, send);
        const pending = run.then(({ calibration }) => calibration);
        calibrations.set(questionSetHash, pending);
        const [{ usage }, calibration] = await Promise.all([run, pending]);
        return { calibration, usage };
    }
    const calibration = await cached;
    if (baselineTokens !== calibration.baselineTokens) {
        throw new Error(
            "Cloudflare CLEF baseline changed since calibration; the usage diagnostic is inconclusive.",
        );
    }
    return {
        calibration,
        usage: await recheckCachedPlateau(calibration, send),
    };
};

/** Actual usage must grow from the baseline and stay strictly below the observed plateau. */
const assertBelowPlateau = (
    baselineTokens: number,
    actualTokens: number,
    calibration: Calibration,
) => {
    if (baselineTokens >= actualTokens) {
        throw new Error(
            "Cloudflare CLEF usage did not grow from the empty-state baseline; the usage diagnostic is inconclusive.",
        );
    }
    if (actualTokens > calibration.observedInputTokenPlateau) {
        throw new Error(
            "Cloudflare CLEF actual usage exceeded its previously observed counter plateau; the usage diagnostic is inconclusive.",
        );
    }
    if (actualTokens === calibration.observedInputTokenPlateau) {
        throw new Error(
            "Cloudflare CLEF usage diagnostic saturated at the observed counter plateau; input coverage remains unproven.",
        );
    }
};

/**
 * Appends the probe suffix to the actual state and to an empty state. Both
 * increments must exceed the minimum and match within tolerance, below the plateau.
 */
const measureProbeIncrements = async (
    send: SendDiagnostic,
    state: string,
    baselineTokens: number,
    actualTokens: number,
    calibration: Calibration,
) => {
    const probeOnlySamples = [
        observe("probe-only-1", await send("probe-only-1", PROBE_SUFFIX)),
        observe("probe-only-2", await send("probe-only-2", PROBE_SUFFIX)),
    ];
    const probeOnlyUsage = stableUsage("probe-only", probeOnlySamples);
    const extendedState = state + PROBE_SUFFIX;
    const extendedSamples = [
        observe(
            "actual-plus-probe-1",
            await send("actual-plus-probe-1", extendedState),
        ),
        observe(
            "actual-plus-probe-2",
            await send("actual-plus-probe-2", extendedState),
        ),
    ];
    const extendedUsage = stableUsage("actual-plus-probe", extendedSamples);
    if (extendedUsage.inputTokens > calibration.observedInputTokenPlateau) {
        throw new Error(
            "Cloudflare CLEF padded usage exceeded its previously observed counter plateau; the usage diagnostic is inconclusive.",
        );
    }
    if (extendedUsage.inputTokens === calibration.observedInputTokenPlateau) {
        throw new Error(
            "Cloudflare CLEF usage diagnostic saturated at the observed counter plateau; input coverage remains unproven.",
        );
    }
    if (probeOnlyUsage.inputTokens >= calibration.observedInputTokenPlateau) {
        throw new Error(
            "Cloudflare CLEF probe-only usage saturated before comparison; the diagnostic is inconclusive.",
        );
    }
    const actualIncrement = extendedUsage.inputTokens - actualTokens;
    const probeIncrement = probeOnlyUsage.inputTokens - baselineTokens;
    if (
        actualIncrement < MIN_PROBE_INCREMENT_TOKENS ||
        probeIncrement < MIN_PROBE_INCREMENT_TOKENS ||
        Math.abs(actualIncrement - probeIncrement) > PROBE_INCREMENT_TOLERANCE
    ) {
        throw new Error(
            "Cloudflare CLEF padding increments do not match the usage diagnostic boundary; behavior is inconclusive.",
        );
    }
    return [...probeOnlySamples, ...extendedSamples];
};

/** Final baseline and actual samples must still match their earlier samples. */
const confirmStableUsage = async (
    send: SendDiagnostic,
    state: string,
    baselineSamples: readonly UsageObservation[],
    actualSamples: readonly UsageObservation[],
) => {
    const baselineFinal = observe(
        "baseline-final",
        await send("baseline-final", ""),
    );
    const actualFinal = observe(
        "actual-final",
        await send("actual-final", state),
    );
    stableUsage("baseline across evaluation", [
        ...baselineSamples,
        baselineFinal,
    ]);
    stableUsage("actual across evaluation", [...actualSamples, actualFinal]);
    return [baselineFinal, actualFinal];
};

/** Runs one usage diagnostic; answers come only from the unpadded actual-state response. */
const runUsageDiagnostic = async (
    prepared: ClefPreparedInput,
    send: SendDiagnostic,
    calibrations: Map<string, Promise<Calibration>>,
): Promise<ClefUsageDiagnosticsResult> => {
    const actual = await send("actual-1", prepared.state);
    const actualFirst = observe("actual-1", actual);
    const { samples: baselineSamples, baseline } = await measureBaseline(send);
    const calibrated = await calibrationFor(
        calibrations,
        prepared.questionSetHash,
        baseline.inputTokens,
        send,
    );
    const actualRepeat = observe(
        "actual-2",
        await send("actual-2", prepared.state),
    );
    const actualSamples = [actualFirst, actualRepeat];
    const actualUsage = stableUsage("actual", actualSamples);
    assertBelowPlateau(
        baseline.inputTokens,
        actualUsage.inputTokens,
        calibrated.calibration,
    );
    const probeSamples = await measureProbeIncrements(
        send,
        prepared.state,
        baseline.inputTokens,
        actualUsage.inputTokens,
        calibrated.calibration,
    );
    const finalSamples = await confirmStableUsage(
        send,
        prepared.state,
        baselineSamples,
        actualSamples,
    );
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
                inputTokens: calibrated.calibration.observedInputTokenPlateau,
                paddingLength: calibrated.calibration.plateauPaddingLength,
            },
            usage: [
                actualFirst,
                ...baselineSamples,
                ...calibrated.usage,
                actualRepeat,
                ...probeSamples,
                ...finalSamples,
            ],
        },
    };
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
    const calibrations = new Map<string, Promise<Calibration>>();
    let disabled = false;

    const evaluate = async (input: DecisionInput) => {
        const prepared = prepareClefInput(input, model);
        if (disabled)
            throw new Error(
                "Cloudflare CLEF usage diagnostics are disabled after an inconclusive measurement.",
            );
        const { send, observed } = createDiagnosticSender(prepared, request);
        try {
            return await runUsageDiagnostic(prepared, send, calibrations);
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
    return evaluate;
};
