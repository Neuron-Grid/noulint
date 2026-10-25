import {
    answerDiagnostics,
    isRecord,
    readBoundedJson,
} from "@/scripts/system-one-verification/diagnostics.ts";
import type { Fetch } from "@/src/adapters/providers/options.ts";
import {
    createSystemOneProvider,
    resolveSystemOneBinding,
    resolveSystemOneSelection,
} from "@/src/adapters/providers/registry.ts";
import {
    SystemOneInputLimitError,
    SystemOneProviderError,
} from "@/src/adapters/providers/system-one/core.ts";
import { assessSystemOneRequestBudget } from "@/src/audit/capabilities.ts";
import type {
    BuiltinSystemOneModelId,
    SystemOneEvaluationContext,
    SystemOneProviderModelBinding,
    SystemOneRequest,
    SystemOneResult,
} from "@/src/audit/system-one/model.ts";
import { summarizeSystemOneUsage } from "@/src/audit/system-one-usage.ts";
import { resolveApiConfig } from "@/src/config/environment.ts";
import type { ReviewConnectionOptions } from "@/src/config/model.ts";
import type { SystemOneProvider } from "@/src/engine/ports/system-one.ts";
import { settle } from "@/src/shared/async.ts";

const USAGE =
    "Usage: bun scripts/verify-system-one.ts --run --model jev|clef|clef-flash [--experimental-opt-in] [--diagnose] [--invalid-wire-request] [--invalid-auth]";

const isSystemOneModelId = (
    value: string | undefined,
): value is BuiltinSystemOneModelId =>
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

/** One check's JSON report, the channel it belongs on, and whether the check failed. */
type CheckReport = {
    channel: "log" | "error";
    report: Record<string, unknown>;
    failed: boolean;
};

type Output = { log: (line: string) => void; error: (line: string) => void };
type VerificationDependencies = Readonly<{
    environment: NodeJS.ProcessEnv;
    transport: Fetch;
    now: () => number;
    output: Output;
}>;

const errorName = (error: unknown) =>
    error instanceof Error ? error.name : "UnknownError";

const providerAttempts = (error: unknown) =>
    error instanceof SystemOneProviderError ? error.usage : undefined;

/** In diagnose mode, emits only the HTTP status and answer diagnostics for each response. */
const diagnosticFetch =
    (
        transport: Fetch,
        maxResponseBytes: number,
        emit: (line: string) => void,
    ): Fetch =>
    async (input, init) => {
        const response = await transport(input, init);
        const diagnostic = response.ok
            ? {
                  httpStatus: response.status,
                  answers: answerDiagnostics(
                      await readBoundedJson(response.clone(), maxResponseBytes),
                      init,
                  ),
              }
            : { httpStatus: response.status };
        emit(JSON.stringify(diagnostic));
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

/** Provider options for a local-only check: placeholder credentials and the given transport. */
const localProviderOptions = (run: VerificationRun, fetch: Fetch) => {
    const apiUrl = run.configuration.apiUrl;
    return run.modelId === "jev"
        ? {
              apiKey: "local-only-system-one-check",
              ...(apiUrl === undefined ? {} : { apiUrl }),
              fetch,
          }
        : {
              provider: {
                  name: "cloudflare" as const,
                  accountId: "0123456789abcdef0123456789abcdef",
                  apiToken: "local-only-system-one-check",
                  model: run.modelId,
              },
              fetch,
          };
};

/**
 * Tests configured local byte limits without interpreting an absent limit as
 * provider capacity. A configured limit must reject before any HTTP request.
 */
const runLocalInvalidCheck = async (
    run: VerificationRun,
    binding: SystemOneProviderModelBinding,
): Promise<CheckReport> => {
    const budget = assessSystemOneRequestBudget(VERIFICATION_REQUEST, binding);
    const { capabilities } = binding;
    const byteLimits = [
        budget.maxInputBytes,
        budget.maxBodyBytes,
        capabilities.maxStatePlusLongestQuestionTokens == null
            ? null
            : capabilities.maxStatePlusLongestQuestionTokens -
              (capabilities.stateQuestionSafetyMarginTokens ?? 0),
    ].filter((limit): limit is number => limit !== null);
    if (byteLimits.length === 0)
        return {
            channel: "log",
            report: {
                outcome: "local-byte-budget-not-configured",
                httpRequests: 0,
            },
            failed: false,
        };
    const attempted: string[] = [];
    const localOnlyFetch: Fetch = async (input) => {
        attempted.push(input);
        throw new Error(
            "The local-invalid check must not make an HTTP request.",
        );
    };
    const outcome = await settle(() =>
        createSystemOneProvider(
            localProviderOptions(run, localOnlyFetch),
        ).evaluate(
            {
                ...VERIFICATION_REQUEST,
                state: "x".repeat(Math.min(...byteLimits) + 1),
            },
            run.context,
        ),
    );
    if (outcome.ok)
        throw new Error(
            "The local-invalid request unexpectedly passed its byte budget.",
        );
    if (
        !(outcome.error instanceof SystemOneInputLimitError) ||
        attempted.length !== 0
    )
        throw outcome.error;
    return {
        channel: "log",
        report: {
            outcome: "local-invalid-rejected",
            httpRequests: attempted.length,
        },
        failed: false,
    };
};

const probeSuccessReport = (
    run: VerificationRun,
    result: SystemOneResult,
): CheckReport => {
    const usage = summarizeSystemOneUsage(result.usage);
    return {
        channel: "log",
        report: run.diagnose
            ? { outcome: "succeeded", usage }
            : {
                  outcome: "succeeded",
                  providerId: result.providerId,
                  modelId: result.modelId,
                  requestedModel: result.requestedModel,
                  reportedModel: result.reportedModel,
                  capabilityVersion: result.capabilityVersion,
                  questionIds: result.questionIds,
                  answers: result.answers,
                  usage,
              },
        failed: false,
    };
};

const probeFailureReport = (
    run: VerificationRun,
    error: unknown,
): CheckReport => {
    const attempts = providerAttempts(error);
    const usage =
        attempts === undefined
            ? {}
            : { usage: summarizeSystemOneUsage(attempts) };
    return {
        channel: "error",
        report: run.diagnose
            ? { outcome: "failed", ...usage }
            : {
                  outcome: "failed",
                  modelId: run.modelId,
                  error: errorName(error),
                  ...usage,
              },
        failed: true,
    };
};

/** Sends the conformance request once and reports its outcome. */
const runNormalProbe = async (
    run: VerificationRun,
    provider: Pick<SystemOneProvider, "evaluate">,
): Promise<CheckReport> => {
    const outcome = await settle(() =>
        provider.evaluate(VERIFICATION_REQUEST, run.context),
    );
    return outcome.ok
        ? probeSuccessReport(run, outcome.value)
        : probeFailureReport(run, outcome.error);
};

const malformedWireBody = (body: string) => {
    const parsed: unknown = JSON.parse(body);
    if (!isRecord(parsed))
        throw new Error("Invalid-wire conformance body was not an object.");
    return JSON.stringify({ ...parsed, questions: [] });
};

/** A request with an invalid wire body must be sent once and rejected with HTTP 422. */
const runInvalidWireCheck = async (
    run: VerificationRun,
): Promise<CheckReport> => {
    const forwarded: string[] = [];
    const invalidWireFetch: Fetch = async (input, init) => {
        if (forwarded.length !== 0 || typeof init?.body !== "string") {
            throw new Error(
                "Invalid-wire conformance transport did not receive one JSON request.",
            );
        }
        const body = malformedWireBody(init.body);
        forwarded.push(body);
        return run.transport(input, { ...init, body });
    };
    const outcome = await settle(() =>
        createSystemOneProvider({
            ...run.providerOptions,
            fetch: invalidWireFetch,
        }).evaluate(VERIFICATION_REQUEST, run.context),
    );
    if (outcome.ok)
        return {
            channel: "error",
            report: {
                outcome: "invalid-wire-unexpectedly-succeeded",
                modelId: run.modelId,
                httpRequests: forwarded.length,
                httpStatus: null,
                usage: summarizeSystemOneUsage(outcome.value.usage),
            },
            failed: true,
        };
    const attempts = providerAttempts(outcome.error) ?? [];
    const httpStatus = attempts.at(-1)?.httpStatus ?? null;
    const rejectedWith422 = forwarded.length === 1 && httpStatus === 422;
    return {
        channel: "log",
        report: {
            outcome: rejectedWith422
                ? "invalid-wire-rejected"
                : "invalid-wire-unexpected-status",
            modelId: run.modelId,
            httpRequests: forwarded.length,
            httpStatus,
            usage: summarizeSystemOneUsage(attempts),
        },
        failed: !rejectedWith422,
    };
};

/** The selected provider's options with deliberately invalid credentials. */
const invalidCredentialOptions = ({
    configuration,
    transport,
}: VerificationRun) =>
    configuration.provider?.name === "cloudflare"
        ? {
              provider: {
                  ...configuration.provider,
                  apiToken: "invalid-system-one-verification-token",
              },
              fetch: transport,
          }
        : {
              apiKey: "invalid-system-one-verification-key",
              ...(configuration.apiUrl === undefined
                  ? {}
                  : { apiUrl: configuration.apiUrl }),
              fetch: transport,
          };

/** A request with invalid credentials must be rejected. */
const runInvalidAuthCheck = async (
    run: VerificationRun,
): Promise<CheckReport> => {
    const outcome = await settle(() =>
        createSystemOneProvider(invalidCredentialOptions(run)).evaluate(
            VERIFICATION_REQUEST,
            run.context,
        ),
    );
    if (outcome.ok)
        return {
            channel: "error",
            report: {
                outcome: "invalid-auth-unexpectedly-succeeded",
                modelId: outcome.value.modelId,
            },
            failed: true,
        };
    const attempts = providerAttempts(outcome.error);
    return {
        channel: "log",
        report: {
            outcome: "invalid-auth-rejected",
            modelId: run.modelId,
            ...(run.diagnose ? {} : { error: errorName(outcome.error) }),
            ...(attempts === undefined
                ? {}
                : {
                      httpStatuses: attempts.map(
                          (attempt) => attempt.httpStatus,
                      ),
                      usage: summarizeSystemOneUsage(attempts),
                  }),
        },
        failed: false,
    };
};

/**
 * Runs the selected checks in order and publishes each report as soon as its
 * check completes. The normal probe runs only without the invalid-request
 * flags, and invalid authentication runs only if nothing failed. Returns
 * whether any check failed.
 */
const runVerification = async (
    run: VerificationRun,
    publish: (report: CheckReport) => void,
) => {
    // Resolving the selection first requires the selected provider's credentials.
    const selection = resolveSystemOneSelection(run.providerOptions);
    const execute = async (check: () => Promise<CheckReport>) => {
        const report = await check();
        publish(report);
        return report.failed;
    };
    const probeFailed =
        run.runNormalProbe &&
        [
            await execute(() => runLocalInvalidCheck(run, selection.binding)),
            await execute(() => runNormalProbe(run, selection.provider)),
        ].some(Boolean);
    const wireFailed =
        run.runInvalidWireRequest &&
        (await execute(() => runInvalidWireCheck(run)));
    const authFailed =
        run.runInvalidAuth &&
        !probeFailed &&
        !wireFailed &&
        (await execute(() => runInvalidAuthCheck(run)));
    return probeFailed || wireFailed || authFailed;
};

/**
 * Entrypoint: reads arguments, environment, transport, clock, and output only
 * from its parameters, and returns the process exit code.
 */
export const main = async (
    args: readonly string[],
    dependencies: VerificationDependencies,
) => {
    const { environment, transport, now, output } = dependencies;
    const parsed = parseArguments(args);
    const providerId = parsed.modelId === "jev" ? "typesafe" : "cloudflare";
    const configuration = resolveApiConfig({
        ...environment,
        NOULINT_PROVIDER: providerId,
        ...(parsed.modelId === "jev"
            ? {}
            : { NOULINT_CLOUDFLARE_MODEL: parsed.modelId }),
    });
    const maxResponseBytes = resolveSystemOneBinding(parsed.modelId, {
        providerId,
    }).capabilities.maxResponseBytes;
    const run: VerificationRun = {
        ...parsed,
        transport,
        configuration,
        providerOptions: {
            ...configuration,
            fetch: parsed.diagnose
                ? diagnosticFetch(transport, maxResponseBytes, output.log)
                : transport,
        },
        context: {
            evaluationId: `system-one-verification-${now()}`,
            modelId: parsed.modelId,
            usagePhase: "conformance",
            ...(parsed.experimentalOptIn ? { experimentalOptIn: true } : {}),
        },
    };
    const failed = await runVerification(run, ({ channel, report }) =>
        output[channel](JSON.stringify(report)),
    );
    return failed ? 2 : 0;
};

if (import.meta.main) {
    const exitCode = await main(process.argv.slice(2), {
        environment: process.env,
        transport: globalThis.fetch,
        now: Date.now,
        output: {
            log: (line) => console.log(line),
            error: (line) => console.error(line),
        },
    });
    if (exitCode !== 0) process.exitCode = exitCode;
}
