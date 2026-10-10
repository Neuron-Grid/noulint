import { createHash } from "node:crypto";

import {
    decisionInputHash,
    InputLimitError,
    ProviderUsageError,
    RequestBodyLimitError,
    validateDecisionResponse,
} from "@/src/review/decision.ts";
import type { ClefModel } from "@/src/type/api/config.ts";
import type { DecisionInput, NoulQuestion } from "@/src/type/review/request.ts";
import type {
    ReviewResult,
    ReviewUsageObservation,
} from "@/src/type/review/response.ts";

import { parseStrictJson } from "./strict-json.ts";

/** Maximum UTF-8 request body accepted locally for review traffic. */
export const MAX_CLEF_REQUEST_BODY_BYTES = 13 * 1024 * 1024;
// 1 actual + 2 baseline + 19 calibration + 1 repeat + 2 probe-only + 2 suffix + 2 closing checks.
const MAX_EVALUATION_REQUESTS = 29;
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
export type ClefPreparedInput = {
    state: string;
    wireQuestions: Record<string, NoulQuestion>;
    ids: Array<{ internal: string; wire: string }>;
    requestHash: string;
    sourceHash: string;
    questionSetHash: string;
};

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

type ClefRequest = (
    prepared: ClefPreparedInput,
    state: string,
) => Promise<ReviewResult>;

const isRecord = (value: unknown): value is Record<string, unknown> =>
    typeof value === "object" && value !== null && !Array.isArray(value);

const isPlainRecord = (value: unknown): value is Record<string, unknown> =>
    isRecord(value) &&
    (Object.getPrototypeOf(value) === Object.prototype ||
        Object.getPrototypeOf(value) === null);

const hasExactKeys = (
    value: unknown,
    keys: readonly string[],
): value is Record<string, unknown> =>
    isRecord(value) &&
    Object.keys(value).length === keys.length &&
    keys.every((key) => Object.hasOwn(value, key));

const canonicalJson = (value: unknown) => {
    const active = new WeakSet<object>();
    const validate = (entry: unknown) => {
        if (
            entry === null ||
            typeof entry === "string" ||
            typeof entry === "boolean"
        )
            return;
        if (typeof entry === "number") {
            if (!Number.isFinite(entry))
                throw new Error("Invalid JSON number.");
            return;
        }
        if (typeof entry !== "object") throw new Error("Invalid JSON value.");
        if (active.has(entry)) throw new Error("Cyclic JSON value.");
        active.add(entry);
        try {
            if (Array.isArray(entry)) {
                if (
                    Object.getPrototypeOf(entry) !== Array.prototype ||
                    Reflect.ownKeys(entry).length !== entry.length + 1
                ) {
                    throw new Error("Invalid JSON array.");
                }
                for (let index = 0; index < entry.length; index += 1) {
                    const descriptor = Object.getOwnPropertyDescriptor(
                        entry,
                        String(index),
                    );
                    if (
                        descriptor === undefined ||
                        !("value" in descriptor) ||
                        !descriptor.enumerable
                    ) {
                        throw new Error("Invalid JSON array item.");
                    }
                    validate(descriptor.value);
                }
                return;
            }
            if (!isPlainRecord(entry)) throw new Error("Invalid JSON object.");
            const ownKeys = Reflect.ownKeys(entry);
            const keys = Object.keys(entry);
            if (ownKeys.length !== keys.length)
                throw new Error("Invalid JSON object key.");
            for (const key of keys) {
                const descriptor = Object.getOwnPropertyDescriptor(entry, key);
                if (
                    descriptor === undefined ||
                    !("value" in descriptor) ||
                    !descriptor.enumerable
                ) {
                    throw new Error("Invalid JSON object property.");
                }
                validate(descriptor.value);
            }
        } finally {
            active.delete(entry);
        }
    };
    validate(value);
    const serialized = JSON.stringify(value, (_key, entry: unknown) =>
        isPlainRecord(entry)
            ? Object.fromEntries(
                  Object.keys(entry)
                      .sort()
                      .map((key) => [key, Reflect.get(entry, key)]),
              )
            : entry,
    );
    if (typeof serialized !== "string") throw new Error("Invalid JSON value.");
    return serialized;
};

const validateQuestion = (value: unknown) => {
    if (
        !isPlainRecord(value) ||
        value["type"] !== "noul" ||
        typeof value["instructions"] !== "string" ||
        value["instructions"].trim().length === 0
    ) {
        throw new Error("Invalid Clef question. No request was sent.");
    }
    const hasCriteria = Object.hasOwn(value, "criteria");
    const expectedKeys = hasCriteria
        ? ["type", "instructions", "criteria"]
        : ["type", "instructions"];
    if (!hasExactKeys(value, expectedKeys))
        throw new Error("Invalid Clef question. No request was sent.");
    if (!hasCriteria)
        return {
            type: "noul",
            instructions: value["instructions"],
        } satisfies NoulQuestion;
    const criteria = value["criteria"];
    if (
        !isPlainRecord(criteria) ||
        !hasExactKeys(criteria, ["true", "false"]) ||
        typeof criteria["true"] !== "string" ||
        typeof criteria["false"] !== "string"
    ) {
        throw new Error("Invalid Clef question criteria. No request was sent.");
    }
    return {
        type: "noul",
        instructions: value["instructions"],
        criteria: { true: criteria["true"], false: criteria["false"] },
    } satisfies NoulQuestion;
};

const sha256 = (value: string) =>
    createHash("sha256").update(value, "utf8").digest("hex");

/**
 * Validates runtime CLEF input and creates stable wire state and question fingerprints.
 * @param input Review state and questions supplied to the provider.
 * @param model Selected Cloudflare CLEF model.
 */
export const prepareClefInput = (input: DecisionInput, model: ClefModel) => {
    const requestHash = decisionInputHash(input);
    const value: unknown = input;
    if (!isPlainRecord(value))
        throw new Error("Invalid Clef input. No request was sent.");
    const stateValue = value["state"];
    const questionsValue = value["questions"];
    if (!isPlainRecord(questionsValue))
        throw new Error("Invalid Clef input. No request was sent.");

    let state: string;
    try {
        if (typeof stateValue === "string") state = stateValue;
        else if (isPlainRecord(stateValue)) state = canonicalJson(stateValue);
        else throw new Error("Invalid state.");
    } catch {
        throw new Error("Invalid Clef input. No request was sent.");
    }

    const entries = Object.entries(questionsValue);
    if (entries.length < 1 || entries.length > 64) {
        throw new Error(
            "Clef requires between 1 and 64 questions. No request was sent.",
        );
    }
    const ids = entries.map(([internal, question], index) => {
        if (internal.length === 0)
            throw new Error("Invalid Clef question ID. No request was sent.");
        return {
            internal,
            wire: `q${index}`,
            question: validateQuestion(question),
        };
    });
    const wireQuestions = Object.fromEntries(
        ids.map(({ wire, question }) => [wire, question]),
    );
    const questionSet = ids.map(({ internal, question }) => [
        internal,
        question,
    ]);
    return {
        requestHash,
        state,
        wireQuestions,
        ids: ids.map(({ internal, wire }) => ({ internal, wire })),
        sourceHash: sha256(state),
        questionSetHash: sha256(
            canonicalJson({ model, questions: questionSet }),
        ),
    };
};

/**
 * Parses and validates an untrusted CLEF success response against the requested wire contract.
 * @param text Raw HTTP response body.
 * @param model Selected model whose exact name must be returned.
 * @param expectedIds Exact question IDs sent on the wire.
 */
export const parseClefResponse = (
    text: string,
    model: ClefModel,
    expectedIds: readonly string[],
) => {
    let envelope: unknown;
    try {
        envelope = parseStrictJson(text);
    } catch (error) {
        if (
            error instanceof Error &&
            error.message === "Duplicate JSON object key."
        ) {
            throw new Error(
                "Cloudflare returned duplicate JSON object keys. Raw response details are omitted.",
            );
        }
        throw new Error(
            "Cloudflare returned invalid JSON. Raw response details are omitted.",
        );
    }
    if (
        !hasExactKeys(envelope, ["success", "errors", "messages", "result"]) ||
        envelope["success"] !== true ||
        !Array.isArray(envelope["errors"]) ||
        envelope["errors"].length !== 0 ||
        !Array.isArray(envelope["messages"])
    ) {
        throw new Error(
            "Cloudflare returned an invalid success envelope. Raw response details are omitted.",
        );
    }

    const result = envelope["result"];
    if (!hasExactKeys(result, ["model", "answers", "usage"])) {
        throw new Error(
            "Cloudflare returned an invalid result schema. Raw response details are omitted.",
        );
    }
    if (result["model"] !== model) {
        throw new Error(
            "Cloudflare returned an invalid model. Raw response details are omitted.",
        );
    }
    if (!hasExactKeys(result["usage"], ["input_tokens", "output_tokens"])) {
        throw new Error(
            "Cloudflare returned invalid token usage. Raw response details are omitted.",
        );
    }
    const validated = validateDecisionResponse(result, expectedIds);
    const answers = result["answers"];
    if (!isRecord(answers))
        throw new Error(
            "Cloudflare returned an invalid answer schema. Raw response details are omitted.",
        );
    for (const id of expectedIds) {
        if (!hasExactKeys(answers[id], ["type", "noul"])) {
            throw new Error(
                "Cloudflare returned an invalid answer schema. Raw response details are omitted.",
            );
        }
    }
    if (validated.usage.input_tokens < 1) {
        throw new Error(
            "Cloudflare returned invalid token usage. Raw response details are omitted.",
        );
    }
    return validated;
};

const restoreAnswers = (result: ReviewResult, prepared: ClefPreparedInput) =>
    Object.fromEntries(
        prepared.ids.map(({ internal, wire }) => {
            const answer = result.answers[wire];
            if (answer === undefined)
                throw new Error(
                    "Validated CLEF answer was not associated with its question.",
                );
            return [internal, answer];
        }),
    );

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

/**
 * Restores caller question IDs after validating a raw CLEF response.
 * @param result Strictly validated response using qN wire IDs.
 * @param prepared Prepared input containing the original IDs.
 */
export const restoreClefAnswers = (
    result: ReviewResult,
    prepared: ClefPreparedInput,
) => ({
    ...result,
    answers: restoreAnswers(result, prepared),
});
