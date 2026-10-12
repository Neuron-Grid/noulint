import { resolveApiConfig } from "../src/config/environment.ts";
import {
    createSystemOneProvider,
    resolveSystemOneBinding,
    resolveSystemOneSelection,
} from "../src/review/provider-registry.ts";
import {
    SystemOneInputLimitError,
    SystemOneProviderError,
} from "../src/review/providers/system-one/core.ts";
import { summarizeSystemOneUsage } from "../src/review/system-one-usage.ts";
import type { ReviewConnectionOptions } from "../src/type/api/config.ts";
import type { Fetch } from "../src/type/review/request.ts";
import type {
    SystemOneEvaluationContext,
    SystemOneModelId,
    SystemOneProvider,
    SystemOneRequest,
} from "../src/type/review/system-one.ts";
import {
    answerDiagnostics,
    isRecord,
    readBoundedJson,
} from "./system-one-verification/diagnostics.ts";

const USAGE =
    "Usage: bun scripts/verify-system-one.ts --run --model jev|clef|clef-flash [--experimental-opt-in] [--diagnose] [--invalid-wire-request] [--invalid-auth]";

const isSystemOneModelId = (
    value: string | undefined,
): value is SystemOneModelId =>
    value === "jev" || value === "clef" || value === "clef-flash";

const ALLOWED_FLAGS = new Set([
    "--experimental-opt-in",
    "--diagnose",
    "--invalid-wire-request",
    "--invalid-auth",
]);

/** Parses the verification command line; any unknown or repeated flag is a usage error. */
const parseArguments = (args: readonly string[]) => {
    const [runFlag, modelFlag, modelId, ...flags] = args;
    if (
        runFlag !== "--run" ||
        modelFlag !== "--model" ||
        !isSystemOneModelId(modelId) ||
        flags.some((flag) => !ALLOWED_FLAGS.has(flag)) ||
        new Set(flags).size !== flags.length
    ) {
        throw new Error(USAGE);
    }
    const experimentalOptIn = flags.includes("--experimental-opt-in");
    if (modelId !== "jev" && !experimentalOptIn) {
        throw new Error(
            "Cloudflare verification requires --experimental-opt-in.",
        );
    }
    const runInvalidWireRequest = flags.includes("--invalid-wire-request");
    const runInvalidAuth = flags.includes("--invalid-auth");
    return {
        modelId,
        experimentalOptIn,
        diagnose: flags.includes("--diagnose"),
        runInvalidWireRequest,
        runInvalidAuth,
        runNormalProbe: !runInvalidWireRequest && !runInvalidAuth,
    };
};

type VerificationRun = ReturnType<typeof parseArguments> & {
    /** The HTTP transport selected by this entrypoint for every check. */
    transport: Fetch;
    configuration: ReviewConnectionOptions;
    providerOptions: ReviewConnectionOptions & { fetch: Fetch };
    context: SystemOneEvaluationContext;
};

/** In diagnose mode, logs only HTTP status and answer diagnostics for each response. */
const diagnosticFetch =
    (transport: Fetch, maxResponseBytes: number): Fetch =>
    async (input, init) => {
        const response = await transport(input, init);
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
    };

const VERIFICATION_REQUEST: SystemOneRequest = {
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
/** An oversized request must be rejected locally before any HTTP request. */
const runLocalInvalidCheck = async (run: VerificationRun) => {
    let unexpectedLocalRequests = 0;
    const localOnlyFetch: Fetch = async () => {
        unexpectedLocalRequests += 1;
        throw new Error(
            "The local-invalid check must not make an HTTP request.",
        );
    };
    const localApiUrl = run.configuration.apiUrl;
    const localProviderOptions =
        run.modelId === "jev"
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
                      model: run.modelId,
                  },
                  fetch: localOnlyFetch,
              };
    try {
        await createSystemOneProvider(localProviderOptions).evaluate(
            { ...VERIFICATION_REQUEST, state: "x".repeat(50_000) },
            run.context,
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
};

/** Sends the conformance request once; returns whether the probe failed. */
const runNormalProbe = async (
    run: VerificationRun,
    provider: SystemOneProvider,
) => {
    try {
        const result = await provider.evaluate(
            VERIFICATION_REQUEST,
            run.context,
        );
        console.log(
            JSON.stringify(
                run.diagnose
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
        return false;
    } catch (error) {
        const usage =
            error instanceof SystemOneProviderError
                ? summarizeSystemOneUsage(error.usage)
                : undefined;
        console.error(
            JSON.stringify(
                run.diagnose
                    ? {
                          outcome: "failed",
                          ...(usage === undefined ? {} : { usage }),
                      }
                    : {
                          outcome: "failed",
                          modelId: run.modelId,
                          error:
                              error instanceof Error
                                  ? error.name
                                  : "UnknownError",
                          ...(usage === undefined ? {} : { usage }),
                      },
            ),
        );
        return true;
    }
};

/** A request with an invalid wire body must be sent once and rejected with HTTP 422. */
const runInvalidWireCheck = async (run: VerificationRun) => {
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
        return run.transport(input, { ...init, body: malformedBody });
    };
    try {
        const invalidWireProvider = createSystemOneProvider({
            ...run.providerOptions,
            fetch: invalidWireFetch,
        });
        const result = await invalidWireProvider.evaluate(
            VERIFICATION_REQUEST,
            run.context,
        );
        console.error(
            JSON.stringify({
                outcome: "invalid-wire-unexpectedly-succeeded",
                modelId: run.modelId,
                httpRequests: invalidWireHttpRequests,
                httpStatus: null,
                usage: summarizeSystemOneUsage(result.usage),
            }),
        );
        return true;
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
                modelId: run.modelId,
                httpRequests: invalidWireHttpRequests,
                httpStatus,
                usage: summarizeSystemOneUsage(attempts),
            }),
        );
        return !rejectedWith422;
    }
};

/** A request with invalid credentials must be rejected; returns whether it was accepted. */
const runInvalidAuthCheck = async (run: VerificationRun) => {
    const { configuration } = run;
    const invalidProviderOptions =
        configuration.provider?.name === "cloudflare"
            ? {
                  provider: {
                      ...configuration.provider,
                      apiToken: "invalid-system-one-verification-token",
                  },
                  fetch: run.transport,
              }
            : {
                  apiKey: "invalid-system-one-verification-key",
                  ...(configuration.apiUrl === undefined
                      ? {}
                      : { apiUrl: configuration.apiUrl }),
                  fetch: run.transport,
              };
    try {
        const invalidProvider = createSystemOneProvider(invalidProviderOptions);
        const invalidResult = await invalidProvider.evaluate(
            VERIFICATION_REQUEST,
            run.context,
        );
        console.error(
            JSON.stringify({
                outcome: "invalid-auth-unexpectedly-succeeded",
                modelId: invalidResult.modelId,
            }),
        );
        return true;
    } catch (error) {
        console.log(
            JSON.stringify({
                outcome: "invalid-auth-rejected",
                modelId: run.modelId,
                ...(run.diagnose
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
        return false;
    }
};

/**
 * Runs the selected checks in order. The normal probe runs only without the
 * invalid-request flags, and invalid authentication runs only if nothing failed.
 */
const runVerification = async (run: VerificationRun) => {
    // Resolving the selection first requires the selected provider's credentials.
    const selection = resolveSystemOneSelection(run.providerOptions);
    let failed = false;
    if (run.runNormalProbe) {
        await runLocalInvalidCheck(run);
        failed = (await runNormalProbe(run, selection.provider)) || failed;
    }
    if (run.runInvalidWireRequest) {
        failed = (await runInvalidWireCheck(run)) || failed;
    }
    if (run.runInvalidAuth && !failed) {
        failed = await runInvalidAuthCheck(run);
    }
    return failed;
};

const parsed = parseArguments(process.argv.slice(2));
const providerId = parsed.modelId === "jev" ? "typesafe" : "cloudflare";
const configuration = resolveApiConfig({
    ...process.env,
    NOULINT_PROVIDER: providerId,
    ...(parsed.modelId === "jev"
        ? {}
        : { NOULINT_CLOUDFLARE_MODEL: parsed.modelId }),
});
const maxResponseBytes = resolveSystemOneBinding(parsed.modelId, {
    providerId,
}).capabilities.maxResponseBytes;
const transport: Fetch = globalThis.fetch;
const run: VerificationRun = {
    ...parsed,
    transport,
    configuration,
    providerOptions: {
        ...configuration,
        fetch: parsed.diagnose
            ? diagnosticFetch(transport, maxResponseBytes)
            : transport,
    },
    context: {
        evaluationId: `system-one-verification-${Date.now()}`,
        modelId: parsed.modelId,
        usagePhase: "conformance",
        ...(parsed.experimentalOptIn ? { experimentalOptIn: true } : {}),
    },
};
if (await runVerification(run)) process.exitCode = 2;
