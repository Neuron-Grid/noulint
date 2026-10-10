import type { ReviewResult } from "@/src/type/review/response.ts";

/** Maximum UTF-8 request body accepted locally for review traffic. */
export const MAX_CLEF_REQUEST_BODY_BYTES = 13 * 1024 * 1024;
const MAX_CALIBRATION_STAGES = 19;
const MAX_CALIBRATION_PADDING_BYTES = MAX_CLEF_REQUEST_BODY_BYTES - 1024 * 1024;
const PLATEAU_CONFIRMATIONS = 3;
const USAGE_REPETITIONS = 2;
const MIN_PROBE_INCREMENT_TOKENS = 32;
const PROBE_INCREMENT_TOLERANCE = 3;
// Digit/space padding probes a reported usage-counter plateau; it cannot establish a provider context limit.
// A previous alphabet pattern hit HTTP 413 before producing a useful counter plateau.
const CALIBRATION_UNIT = "0 ".repeat(32);
const PLATEAU_PADDING_STEP = 4096;
const PROBE_SUFFIX = `\n${"0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz!?\n".repeat(16)}`;

type UsageObservation = {
    stage: string;
    inputTokens: number;
    outputTokens: number;
};

type Calibration = {
    baselineTokens: number;
    observedInputTokenPlateau: number;
    plateauPaddingLength: number;
};

type CalibrationRun = {
    calibration: Calibration;
    usage: UsageObservation[];
};

const observe = (stage: string, result: ReviewResult) => ({
    stage,
    inputTokens: result.usage.input_tokens,
    outputTokens: result.usage.output_tokens,
});

const stableUsage = (stage: string, samples: readonly UsageObservation[]) => {
    const first = samples[0];
    if (first === undefined || samples.length < USAGE_REPETITIONS) {
        throw new Error(
            "Cloudflare CLEF usage verification produced an incomplete sample.",
        );
    }
    if (samples.some((sample) => sample.inputTokens !== first.inputTokens)) {
        throw new Error(
            `Cloudflare CLEF ${stage} usage was unstable; the diagnostic is inconclusive.`,
        );
    }
    return first;
};

// HF clef ed3eed331870db2eff4b0db01237128ede8a00ce and flash
// fde727a287004204b7518dcc983fe64379776712 count post-truncation IDs; Hosted REST offers no
// equivalent contract. This assumes usage.input_tokens tracks the effective system, schema,
// question, criteria and state tokens monotonically until truncation. It is an operational
// hypothesis, not a formal completeness guarantee; missing plateaus or unstable usage fail closed.
const calibrationPadding = (paddingLength: number) =>
    CALIBRATION_UNIT.repeat(paddingLength / CALIBRATION_UNIT.length);

const nextCalibrationPadding = (
    paddingLength: number,
    step = paddingLength,
) => {
    const nextLength = Math.min(
        paddingLength + step,
        MAX_CALIBRATION_PADDING_BYTES,
    );
    if (nextLength <= paddingLength) return undefined;
    return { length: nextLength, state: calibrationPadding(nextLength) };
};

const calibrateUsagePlateau = async (
    baselineTokens: number,
    send: (stage: string, state: string) => Promise<ReviewResult>,
) => {
    let paddingLength = CALIBRATION_UNIT.length;
    let previousTokens = baselineTokens;
    let previousPaddingLength = 0;
    let previousStep = 0;
    let previousGrowth = 0;
    let refineBoundary = false;
    let previousProbeTokens: number | undefined;
    let plateauRun = 0;
    let foundPlateau = false;
    const growthValues: number[] = [];
    const usage: UsageObservation[] = [];

    for (let index = 0; index < MAX_CALIBRATION_STAGES; index += 1) {
        const stage = `calibration-padding-${index + 1}`;
        const response = await send(stage, calibrationPadding(paddingLength));
        const sample = observe(stage, response);
        usage.push(sample);
        if (sample.inputTokens < previousTokens) {
            throw new Error(
                "Cloudflare CLEF usage decreased as deterministic padding grew; the diagnostic is inconclusive.",
            );
        }
        const step = paddingLength - previousPaddingLength;
        const growth = sample.inputTokens - previousTokens;
        // A clipped growth step is only a candidate plateau; confirm it with three distinct states.
        if (
            growth === 0 ||
            (previousStep > 0 &&
                growth <
                    (previousGrowth * step) / previousStep -
                        PROBE_INCREMENT_TOLERANCE)
        ) {
            refineBoundary = true;
        }
        if (growth > 0) growthValues.push(sample.inputTokens);
        if (sample.inputTokens === previousProbeTokens) plateauRun += 1;
        else plateauRun = 1;
        if (
            plateauRun >= PLATEAU_CONFIRMATIONS &&
            sample.inputTokens > baselineTokens
        ) {
            foundPlateau = true;
            const unsaturatedGrowthSteps = growthValues.filter(
                (tokens) => tokens < sample.inputTokens,
            ).length;
            if (unsaturatedGrowthSteps >= 2) {
                return {
                    calibration: {
                        baselineTokens,
                        observedInputTokenPlateau: sample.inputTokens,
                        plateauPaddingLength: paddingLength,
                    },
                    usage,
                } satisfies CalibrationRun;
            }
        }
        previousTokens = sample.inputTokens;
        previousProbeTokens = sample.inputTokens;
        previousPaddingLength = paddingLength;
        previousStep = step;
        previousGrowth = growth;

        const next = nextCalibrationPadding(
            paddingLength,
            refineBoundary
                ? Math.min(paddingLength, PLATEAU_PADDING_STEP)
                : paddingLength,
        );
        if (next === undefined) break;
        paddingLength = next.length;
    }
    if (foundPlateau) {
        throw new Error(
            "Cloudflare CLEF usage plateau had fewer than two distinct unsaturated growth steps; the diagnostic is inconclusive.",
        );
    }
    throw new Error(
        "Cloudflare CLEF usage plateau was not observed within the diagnostic request and body limits.",
    );
};

const recheckCachedPlateau = async (
    calibration: Calibration,
    send: (stage: string, state: string) => Promise<ReviewResult>,
) => {
    let paddingLength = calibration.plateauPaddingLength;
    const usage: UsageObservation[] = [];
    for (let index = 0; index < 2; index += 1) {
        const next = nextCalibrationPadding(
            paddingLength,
            Math.min(paddingLength, PLATEAU_PADDING_STEP),
        );
        if (next === undefined) {
            throw new Error(
                "Cached Cloudflare CLEF usage plateau cannot be rechecked within the body limit.",
            );
        }
        const stage = `plateau-recheck-${index + 1}`;
        const response = await send(stage, next.state);
        const sample = observe(stage, response);
        usage.push(sample);
        if (sample.inputTokens !== calibration.observedInputTokenPlateau) {
            throw new Error(
                "Cached Cloudflare CLEF usage plateau changed; the diagnostic is inconclusive.",
            );
        }
        paddingLength = next.length;
    }
    return usage;
};

export type { Calibration, CalibrationRun, UsageObservation };
export {
    calibrateUsagePlateau,
    MIN_PROBE_INCREMENT_TOKENS,
    observe,
    PROBE_INCREMENT_TOLERANCE,
    PROBE_SUFFIX,
    recheckCachedPlateau,
    stableUsage,
};
