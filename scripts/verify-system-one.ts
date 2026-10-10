import { resolveApiConfig } from "../src/config/api-config.ts";
import { summarizeSystemOneUsage } from "../src/review/capabilities.ts";
import {
    createSystemOneProvider,
    resolveSystemOneSelection,
} from "../src/review/provider-registry.ts";
import {
    SystemOneInputLimitError,
    SystemOneProviderError,
} from "../src/review/providers/system-one/core.ts";
import type { Fetch } from "../src/type/review/request.ts";
import type {
    SystemOneEvaluationContext,
    SystemOneModelId,
    SystemOneQuestionType,
    SystemOneRequest,
} from "../src/type/review/system-one.ts";

const [runFlag, modelFlag, modelCandidate, ...flags] = process.argv.slice(2);
const isRecord = (value: unknown): value is Record<string, unknown> =>
    typeof value === "object" && value !== null && !Array.isArray(value);
const isSystemOneQuestionType = (
    value: unknown,
): value is SystemOneQuestionType =>
    value === "noul" || value === "choice" || value === "score";
const isFiniteNumber = (value: unknown): value is number =>
    typeof value === "number" && Number.isFinite(value);
const isSystemOneModelId = (
    value: string | undefined,
): value is SystemOneModelId =>
    value === "jev" || value === "clef" || value === "clef-flash";
const allowedFlags = new Set([
    "--experimental-opt-in",
    "--diagnose",
    "--invalid-wire-request",
    "--invalid-auth",
]);
if (
    runFlag !== "--run" ||
    modelFlag !== "--model" ||
    !isSystemOneModelId(modelCandidate) ||
    flags.some((flag) => !allowedFlags.has(flag)) ||
    new Set(flags).size !== flags.length
) {
    throw new Error(
        "Usage: bun scripts/verify-system-one.ts --run --model jev|clef|clef-flash [--experimental-opt-in] [--diagnose] [--invalid-wire-request] [--invalid-auth]",
    );
}
const modelId = modelCandidate;
const experimentalOptIn = flags.includes("--experimental-opt-in");
const diagnose = flags.includes("--diagnose");
const runInvalidWireRequest = flags.includes("--invalid-wire-request");
const runInvalidAuth = flags.includes("--invalid-auth");
const runNormalProbe = !runInvalidWireRequest && !runInvalidAuth;
if (modelId !== "jev" && !experimentalOptIn) {
    throw new Error("Cloudflare verification requires --experimental-opt-in.");
}

const readRequestQuestions = (init?: RequestInit) => {
    if (typeof init?.body !== "string") return undefined;
    try {
        const requestBody: unknown = JSON.parse(init.body);
        if (!isRecord(requestBody) || !isRecord(requestBody["questions"]))
            return undefined;
        const questionIds = Object.keys(requestBody["questions"]);
        const questionTypes: SystemOneQuestionType[] = [];
        for (const questionId of questionIds) {
            const question = requestBody["questions"][questionId];
            if (
                !isRecord(question) ||
                !isSystemOneQuestionType(question["type"])
            )
                return undefined;
            questionTypes.push(question["type"]);
        }
        return { questionIds, questionTypes };
    } catch {
        return undefined;
    }
};

const answerDiagnostics = (responseBody: unknown, init?: RequestInit) => {
    const requestQuestions = readRequestQuestions(init);
    const envelope =
        isRecord(responseBody) && isRecord(responseBody["result"])
            ? responseBody["result"]
            : responseBody;
    if (
        requestQuestions === undefined ||
        !isRecord(envelope) ||
        !isRecord(envelope["answers"])
    ) {
        return [];
    }

    const questionIndexes = new Map(
        requestQuestions.questionIds.map((id, index) => [id, index]),
    );
    const diagnostics = [];
    for (const [answerId, value] of Object.entries(envelope["answers"])) {
        let questionIndex = questionIndexes.get(answerId);
        if (questionIndex === undefined) {
            const sequentialId = /^q(0|[1-9][0-9]*)$/u.exec(answerId)?.[1];
            const sequentialIndex =
                sequentialId === undefined ? undefined : Number(sequentialId);
            if (
                sequentialIndex === undefined ||
                !Number.isSafeInteger(sequentialIndex) ||
                sequentialIndex >= requestQuestions.questionIds.length
            )
                continue;
            questionIndex = sequentialIndex;
        }
        const declaredType = requestQuestions.questionTypes[questionIndex];
        if (
            !isSystemOneQuestionType(declaredType) ||
            !isRecord(value) ||
            value["type"] !== declaredType
        ) {
            continue;
        }

        const score =
            declaredType === "score" && isFiniteNumber(value["score"])
                ? value["score"]
                : undefined;
        const legendKeyCount =
            declaredType === "score" && isRecord(value["legend"])
                ? Object.keys(value["legend"]).length
                : 0;
        const probabilityValues =
            declaredType === "noul"
                ? isFiniteNumber(value["noul"])
                    ? [value["noul"]]
                    : []
                : isRecord(value["probabilities"])
                  ? Object.values(value["probabilities"]).filter(isFiniteNumber)
                  : [];
        const probabilitySumValue = probabilityValues.reduce(
            (sum, probability) => sum + probability,
            0,
        );
        const probabilitySum = Number.isFinite(probabilitySumValue)
            ? probabilitySumValue
            : null;
        const maximumProbability =
            probabilityValues.length === 0
                ? null
                : Math.max(...probabilityValues);
        let weightedScore: number | null = null;
        if (declaredType === "score" && isRecord(value["probabilities"])) {
            let weighted = 0;
            let validWeightedScore = true;
            for (const [key, probability] of Object.entries(
                value["probabilities"],
            )) {
                const scoreIndex = Number(key);
                if (
                    !isFiniteNumber(probability) ||
                    !Number.isSafeInteger(scoreIndex) ||
                    scoreIndex < 0 ||
                    String(scoreIndex) !== key
                )
                    continue;
                weighted += scoreIndex * probability;
                if (!Number.isFinite(weighted)) {
                    validWeightedScore = false;
                    break;
                }
            }
            if (validWeightedScore) weightedScore = weighted;
        }
        const difference =
            score !== undefined &&
            weightedScore !== null &&
            Number.isFinite(score - weightedScore)
                ? score - weightedScore
                : null;
        diagnostics.push({
            questionIndex,
            declaredType,
            ...(score === undefined ? {} : { score }),
            probabilityCount: probabilityValues.length,
            probabilitySum,
            maximumProbability,
            weightedScore,
            difference,
            legendKeyCount,
        });
    }
    return diagnostics.toSorted(
        (left, right) => left.questionIndex - right.questionIndex,
    );
};

const readBoundedJson = async (
    response: { body: ReadableStream<Uint8Array> | null },
    maxBytes: number,
) => {
    if (response.body === null) return undefined;
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    try {
        while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            size += value.byteLength;
            if (size > maxBytes) {
                await reader.cancel();
                return undefined;
            }
            chunks.push(value);
        }
    } catch {
        return undefined;
    } finally {
        reader.releaseLock();
    }
    const bytes = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) {
        bytes.set(chunk, offset);
        offset += chunk.byteLength;
    }
    try {
        return JSON.parse(new TextDecoder().decode(bytes)) as unknown;
    } catch {
        return undefined;
    }
};

const environment = {
    ...process.env,
    NOULINT_PROVIDER: modelId === "jev" ? "typesafe" : "cloudflare",
    ...(modelId === "jev" ? {} : { NOULINT_CLOUDFLARE_MODEL: modelId }),
};
const configuration = resolveApiConfig(environment);
let maxResponseBytes = 0;
const verificationFetch: Fetch = diagnose
    ? async (input, init) => {
          const response = await globalThis.fetch(input, init);
          if (response.ok) {
              const body = await readBoundedJson(
                  response.clone(),
                  maxResponseBytes,
              );
              console.log(
                  JSON.stringify({
                      httpStatus: response.status,
                      answers: answerDiagnostics(body, init),
                  }),
              );
          } else {
              console.log(JSON.stringify({ httpStatus: response.status }));
          }
          return response;
      }
    : globalThis.fetch;
const providerOptions =
    "provider" in configuration
        ? { provider: configuration.provider, fetch: verificationFetch }
        : {
              ...(configuration.apiKey === undefined
                  ? {}
                  : { apiKey: configuration.apiKey }),
              apiKeyEnvironmentVariable:
                  configuration.apiKeyEnvironmentVariable,
              apiUrl: configuration.apiUrl,
              fetch: verificationFetch,
          };
const request: SystemOneRequest = {
    state: "export const add = (a: number, b: number) => a + b;\n// Unicode sample: 雪だるま ☃️",
    questions: {
        "rule:add": {
            type: "noul",
            instructions:
                "Does this source export a function that adds two numbers?",
            criteria: { true: "Yes", false: "No" },
        },
        "choice:behavior": {
            type: "choice",
            instructions: "Choose the best description of the function.",
            criteria: {
                adds: "Adds its two inputs",
                subtracts: "Subtracts its inputs",
            },
        },
        "score:quality": {
            type: "score",
            instructions:
                "Score how directly the function implements addition.",
            criteria: ["Incorrect", "Partly correct", "Correct"],
        },
    },
};
const context: SystemOneEvaluationContext = {
    evaluationId: `system-one-verification-${Date.now()}`,
    modelId,
    usagePhase: "conformance",
    ...(experimentalOptIn ? { experimentalOptIn: true } : {}),
};
const selection = resolveSystemOneSelection(providerOptions);
maxResponseBytes = selection.capabilities.maxResponseBytes;

if (runNormalProbe) {
    let unexpectedLocalRequests = 0;
    const localOnlyFetch: Fetch = async () => {
        unexpectedLocalRequests += 1;
        throw new Error(
            "The local-invalid check must not make an HTTP request.",
        );
    };
    const localApiUrl =
        "provider" in configuration ? undefined : configuration.apiUrl;
    const localProviderOptions =
        modelId === "jev"
            ? {
                  apiKey: "local-only-system-one-check",
                  ...(localApiUrl === undefined ? {} : { apiUrl: localApiUrl }),
                  fetch: localOnlyFetch,
              }
            : {
                  provider: {
                      name: "cloudflare" as const,
                      accountId: "0123456789abcdef0123456789abcdef",
                      apiToken: "local-only-system-one-check",
                      model: modelId,
                  },
                  fetch: localOnlyFetch,
              };
    try {
        await createSystemOneProvider(localProviderOptions).evaluate(
            { ...request, state: "x".repeat(50_000) },
            context,
        );
        throw new Error(
            "The local-invalid request unexpectedly passed its byte budget.",
        );
    } catch (error) {
        if (
            !(error instanceof SystemOneInputLimitError) ||
            unexpectedLocalRequests !== 0
        )
            throw error;
        console.log(
            JSON.stringify({
                outcome: "local-invalid-rejected",
                httpRequests: unexpectedLocalRequests,
            }),
        );
    }

    try {
        const result = await selection.provider.evaluate(request, context);
        console.log(
            JSON.stringify(
                diagnose
                    ? {
                          outcome: "succeeded",
                          usage: summarizeSystemOneUsage(result.usage),
                      }
                    : {
                          outcome: "succeeded",
                          providerId: result.providerId,
                          modelId: result.modelId,
                          requestedModel: result.requestedModel,
                          reportedModel: result.reportedModel,
                          capabilityVersion: result.capabilityVersion,
                          questionIds: result.questionIds,
                          answers: result.answers,
                          usage: summarizeSystemOneUsage(result.usage),
                      },
            ),
        );
    } catch (error) {
        const usage =
            error instanceof SystemOneProviderError
                ? summarizeSystemOneUsage(error.usage)
                : undefined;
        console.error(
            JSON.stringify(
                diagnose
                    ? {
                          outcome: "failed",
                          ...(usage === undefined ? {} : { usage }),
                      }
                    : {
                          outcome: "failed",
                          modelId,
                          error:
                              error instanceof Error
                                  ? error.name
                                  : "UnknownError",
                          ...(usage === undefined ? {} : { usage }),
                      },
            ),
        );
        process.exitCode = 2;
    }
}

if (runInvalidWireRequest) {
    let invalidWireHttpRequests = 0;
    const invalidWireFetch: Fetch = async (input, init) => {
        if (invalidWireHttpRequests !== 0 || typeof init?.body !== "string") {
            throw new Error(
                "Invalid-wire conformance transport did not receive one JSON request.",
            );
        }
        const body: unknown = JSON.parse(init.body);
        if (!isRecord(body))
            throw new Error("Invalid-wire conformance body was not an object.");
        const malformedBody = JSON.stringify({ ...body, questions: [] });
        invalidWireHttpRequests += 1;
        return globalThis.fetch(input, { ...init, body: malformedBody });
    };
    try {
        const invalidWireProvider = createSystemOneProvider({
            ...providerOptions,
            fetch: invalidWireFetch,
        });
        const result = await invalidWireProvider.evaluate(request, context);
        console.error(
            JSON.stringify({
                outcome: "invalid-wire-unexpectedly-succeeded",
                modelId,
                httpRequests: invalidWireHttpRequests,
                httpStatus: null,
                usage: summarizeSystemOneUsage(result.usage),
            }),
        );
        process.exitCode = 2;
    } catch (error) {
        const attempts =
            error instanceof SystemOneProviderError ? error.usage : [];
        const httpStatus = attempts.at(-1)?.httpStatus ?? null;
        const rejectedWith422 =
            invalidWireHttpRequests === 1 && httpStatus === 422;
        console.log(
            JSON.stringify({
                outcome: rejectedWith422
                    ? "invalid-wire-rejected"
                    : "invalid-wire-unexpected-status",
                modelId,
                httpRequests: invalidWireHttpRequests,
                httpStatus,
                usage: summarizeSystemOneUsage(attempts),
            }),
        );
        if (!rejectedWith422) process.exitCode = 2;
    }
}

if (runInvalidAuth && process.exitCode !== 2) {
    const invalidProviderOptions =
        "provider" in configuration
            ? {
                  provider: {
                      ...configuration.provider,
                      apiToken: "invalid-system-one-verification-token",
                  },
                  fetch: globalThis.fetch,
              }
            : {
                  apiKey: "invalid-system-one-verification-key",
                  apiUrl: configuration.apiUrl,
                  fetch: globalThis.fetch,
              };
    try {
        const invalidProvider = createSystemOneProvider(invalidProviderOptions);
        const invalidResult = await invalidProvider.evaluate(request, context);
        console.error(
            JSON.stringify({
                outcome: "invalid-auth-unexpectedly-succeeded",
                modelId: invalidResult.modelId,
            }),
        );
        process.exitCode = 2;
    } catch (error) {
        console.log(
            JSON.stringify({
                outcome: "invalid-auth-rejected",
                modelId,
                ...(diagnose
                    ? {}
                    : {
                          error:
                              error instanceof Error
                                  ? error.name
                                  : "UnknownError",
                      }),
                ...(error instanceof SystemOneProviderError
                    ? {
                          httpStatuses: error.usage.map(
                              (attempt) => attempt.httpStatus,
                          ),
                          usage: summarizeSystemOneUsage(error.usage),
                      }
                    : {}),
            }),
        );
    }
}
