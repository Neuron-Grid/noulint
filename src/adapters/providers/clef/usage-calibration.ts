import type { ReviewResult } from "@/src/audit/evaluation-result.ts";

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

type MeasurementOutcome<Value> =
    | { kind: "measured"; value: Value }
    | { kind: "inconclusive"; message: string };

const observe = (stage: string, result: ReviewResult) => ({
    stage,
    inputTokens: result.usage.input_tokens,
    outputTokens: result.usage.output_tokens,
});

const stableUsage = (stage: string, samples: readonly UsageObservation[]) => {
    const first = samples[0];
    if (first === undefined || samples.length < USAGE_REPETITIONS) {
        return {
            kind: "inconclusive" as const,
            message:
                "Cloudflare CLEF usage verification produced an incomplete sample.",
        };
    }
    if (samples.some((sample) => sample.inputTokens !== first.inputTokens)) {
        return {
            kind: "inconclusive" as const,
            message: `Cloudflare CLEF ${stage} usage was unstable; the diagnostic is inconclusive.`,
        };
    }
    return { kind: "measured" as const, value: first };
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

/** The previous observation that the next sample's growth is compared against. */
type PreviousProbe = {
    tokens: number;
    paddingLength: number;
    step: number;
    growth: number;
    probeTokens: number | undefined;
};

/** The state of a plateau search before its next padded request. */
type PlateauSearch = {
    paddingLength: number;
    previous: PreviousProbe;
    /** Once growth is clipped, padding grows in small steps to locate the boundary. */
    refineBoundary: boolean;
    plateauRun: number;
    foundPlateau: boolean;
    growthTokens: readonly number[];
    usage: readonly UsageObservation[];
};

type SearchOutcome =
    | { kind: "searching"; search: PlateauSearch }
    | { kind: "calibrated"; run: CalibrationRun }
    | { kind: "stopped"; message: string };

const initialPlateauSearch = (baselineTokens: number): PlateauSearch => ({
    paddingLength: CALIBRATION_UNIT.length,
    previous: {
        tokens: baselineTokens,
        paddingLength: 0,
        step: 0,
        growth: 0,
        probeTokens: undefined,
    },
    refineBoundary: false,
    plateauRun: 0,
    foundPlateau: false,
    growthTokens: [],
    usage: [],
});

/** A clipped growth step is only a candidate plateau; it must be confirmed by distinct states. */
const isClippedGrowth = (
    previous: PreviousProbe,
    step: number,
    growth: number,
) =>
    growth === 0 ||
    (previous.step > 0 &&
        growth <
            (previous.growth * step) / previous.step -
                PROBE_INCREMENT_TOLERANCE);

const calibratedSearch = (
    baselineTokens: number,
    sample: UsageObservation,
    paddingLength: number,
    usage: readonly UsageObservation[],
): SearchOutcome => ({
    kind: "calibrated",
    run: {
        calibration: {
            baselineTokens,
            observedInputTokenPlateau: sample.inputTokens,
            plateauPaddingLength: paddingLength,
        },
        usage: [...usage],
    },
});

type PlateauProgress = Readonly<{
    search: PlateauSearch;
    sample: UsageObservation;
    step: number;
    growth: number;
    refineBoundary: boolean;
    plateauRun: number;
    foundPlateau: boolean;
    growthTokens: readonly number[];
    usage: readonly UsageObservation[];
}>;

const continuePlateauSearch = (progress: PlateauProgress): SearchOutcome => {
    const { search, sample, step, growth, refineBoundary } = progress;
    const foundPlateau = progress.foundPlateau;
    const next = nextCalibrationPadding(
        search.paddingLength,
        refineBoundary
            ? Math.min(search.paddingLength, PLATEAU_PADDING_STEP)
            : search.paddingLength,
    );
    if (next === undefined) {
        return {
            kind: "stopped",
            message: foundPlateau
                ? "Cloudflare CLEF usage plateau had fewer than two distinct unsaturated growth steps; the diagnostic is inconclusive."
                : "Cloudflare CLEF usage plateau was not observed within the diagnostic request and body limits.",
        };
    }
    return {
        kind: "searching",
        search: {
            paddingLength: next.length,
            previous: {
                tokens: sample.inputTokens,
                paddingLength: search.paddingLength,
                step,
                growth,
                probeTokens: sample.inputTokens,
            },
            refineBoundary,
            plateauRun: progress.plateauRun,
            foundPlateau,
            growthTokens: progress.growthTokens,
            usage: progress.usage,
        },
    };
};

/**
 * Advances the search by one observed sample: a confirmed plateau with two
 * unsaturated growth steps is calibrated; otherwise the next padding is chosen.
 */
const advancePlateauSearch = (
    search: PlateauSearch,
    sample: UsageObservation,
    baselineTokens: number,
): SearchOutcome => {
    const { previous, paddingLength } = search;
    if (sample.inputTokens < previous.tokens) {
        return {
            kind: "stopped",
            message:
                "Cloudflare CLEF usage decreased as deterministic padding grew; the diagnostic is inconclusive.",
        };
    }
    const step = paddingLength - previous.paddingLength;
    const growth = sample.inputTokens - previous.tokens;
    const refineBoundary =
        search.refineBoundary || isClippedGrowth(previous, step, growth);
    const growthTokens =
        growth > 0
            ? [...search.growthTokens, sample.inputTokens]
            : search.growthTokens;
    const plateauRun =
        sample.inputTokens === previous.probeTokens ? search.plateauRun + 1 : 1;
    const usage = [...search.usage, sample];
    const plateauReached =
        plateauRun >= PLATEAU_CONFIRMATIONS &&
        sample.inputTokens > baselineTokens;
    const unsaturatedGrowthSteps = growthTokens.filter(
        (tokens) => tokens < sample.inputTokens,
    ).length;
    if (plateauReached && unsaturatedGrowthSteps >= 2) {
        return calibratedSearch(baselineTokens, sample, paddingLength, usage);
    }
    return continuePlateauSearch({
        search,
        sample,
        step,
        growth,
        refineBoundary,
        plateauRun,
        foundPlateau: search.foundPlateau || plateauReached,
        growthTokens,
        usage,
    });
};

const calibrateUsagePlateau = async (
    baselineTokens: number,
    send: (stage: string, state: string) => Promise<ReviewResult>,
): Promise<MeasurementOutcome<CalibrationRun>> => {
    const runSearch = async (
        index: number,
        search: PlateauSearch,
    ): Promise<Exclude<SearchOutcome, { kind: "searching" }>> => {
        if (index >= MAX_CALIBRATION_STAGES)
            return {
                kind: "stopped",
                message: search.foundPlateau
                    ? "Cloudflare CLEF usage plateau had fewer than two distinct unsaturated growth steps; the diagnostic is inconclusive."
                    : "Cloudflare CLEF usage plateau was not observed within the diagnostic request and body limits.",
            };
        const stage = `calibration-padding-${index + 1}`;
        const sample = observe(
            stage,
            await send(stage, calibrationPadding(search.paddingLength)),
        );
        const outcome = advancePlateauSearch(search, sample, baselineTokens);
        return outcome.kind === "searching"
            ? runSearch(index + 1, outcome.search)
            : outcome;
    };
    const outcome = await runSearch(0, initialPlateauSearch(baselineTokens));
    return outcome.kind === "calibrated"
        ? { kind: "measured", value: outcome.run }
        : { kind: "inconclusive", message: outcome.message };
};

const PLATEAU_RECHECKS = 2;

/** Sends two slightly larger states; the cached plateau must report the same input tokens. */
const recheckCachedPlateau = async (
    calibration: Calibration,
    send: (stage: string, state: string) => Promise<ReviewResult>,
): Promise<MeasurementOutcome<UsageObservation[]>> => {
    const recheck = async (
        index: number,
        paddingLength: number,
        usage: UsageObservation[],
    ): Promise<MeasurementOutcome<UsageObservation[]>> => {
        if (index >= PLATEAU_RECHECKS)
            return { kind: "measured", value: usage };
        const next = nextCalibrationPadding(
            paddingLength,
            Math.min(paddingLength, PLATEAU_PADDING_STEP),
        );
        if (next === undefined) {
            return {
                kind: "inconclusive",
                message:
                    "Cached Cloudflare CLEF usage plateau cannot be rechecked within the body limit.",
            };
        }
        const stage = `plateau-recheck-${index + 1}`;
        const sample = observe(stage, await send(stage, next.state));
        if (sample.inputTokens !== calibration.observedInputTokenPlateau) {
            return {
                kind: "inconclusive",
                message:
                    "Cached Cloudflare CLEF usage plateau changed; the diagnostic is inconclusive.",
            };
        }
        return recheck(index + 1, next.length, [...usage, sample]);
    };
    return recheck(0, calibration.plateauPaddingLength, []);
};

export type {
    Calibration,
    CalibrationRun,
    MeasurementOutcome,
    UsageObservation,
};
export {
    calibrateUsagePlateau,
    MIN_PROBE_INCREMENT_TOKENS,
    observe,
    PROBE_INCREMENT_TOLERANCE,
    PROBE_SUFFIX,
    recheckCachedPlateau,
    stableUsage,
};
