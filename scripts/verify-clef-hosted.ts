import { InputLimitError } from "../src/review/provider-errors.ts";
import { checkClefResponse } from "../src/review/providers/clef/integrity.ts";
import { createClefUsageDiagnostics } from "../src/review/providers/cloudflare-clef.ts";
import type { ClefModel } from "../src/type/api/config.ts";
import type { Fetch } from "../src/type/review/request.ts";

// Historical, manually invoked, billable usage-counter diagnostic only. It does not prove coverage;
// use scripts/verify-system-one.ts for regular provider conformance checks.

type HostedCase = "--cache" | "--overflow";
type DiagnosticEvaluator = ReturnType<typeof createClefUsageDiagnostics>;

const isClefModel = (value: string | undefined): value is ClefModel =>
    value === "clef" || value === "clef-flash";

const isHostedCase = (value: string): value is HostedCase =>
    value === "--cache" || value === "--overflow";

const parseArguments = (args: readonly string[]) => {
    const [model, extra] = args;
    if (!isClefModel(model) || (extra !== undefined && !isHostedCase(extra))) {
        throw new Error(
            "Usage: bun scripts/verify-clef-hosted.ts clef|clef-flash [--cache|--overflow]",
        );
    }
    return { model, extra };
};

type HostedUsage = Extract<
    ReturnType<typeof checkClefResponse>,
    { ok: true }
>["result"]["usage"];

/** Reads usage counters from a successful response body; malformed bodies have none. */
const usageFromResponseBody = (
    ok: boolean,
    text: string,
    model: ClefModel,
): HostedUsage | undefined => {
    if (!ok) return undefined;
    // The production adapter rejects malformed responses itself.
    const parsed = checkClefResponse(text, model, ["q0"]);
    return parsed.ok ? parsed.result.usage : undefined;
};

type Emit = (line: string) => void;
type HostedDependencies = Readonly<{
    environment: NodeJS.ProcessEnv;
    transport: Fetch;
    now: () => number;
    output: { log: Emit; error: Emit };
}>;

type MeteredRequest = { request: number; usage: HostedUsage | undefined };

/** Totals over the metered requests; a request without parsed usage is counted as unknown. */
const meterSummary = (requests: readonly MeteredRequest[]) => {
    const known = requests.flatMap(({ usage }) =>
        usage === undefined ? [] : [usage],
    );
    return {
        requests: requests.length,
        knownUsageRequests: known.length,
        unknownUsageRequests: requests.length - known.length,
        inputTokens: known.reduce((sum, usage) => sum + usage.input_tokens, 0),
        outputTokens: known.reduce(
            (sum, usage) => sum + usage.output_tokens,
            0,
        ),
    };
};

/**
 * Wraps the transport so each request emits only whitelisted counters and is
 * recorded for the meter's totals. Never emits URL, headers or body.
 */
const createUsageMeter = (
    model: ClefModel,
    transport: Fetch,
    now: () => number,
    emit: Emit,
) => {
    const metered: MeteredRequest[] = [];
    const fetchWithMeter: Fetch = async (url, init) => {
        const request = metered.length + 1;
        const start = now();
        const response = await transport(url, init);
        const usage = usageFromResponseBody(
            response.ok,
            await response.clone().text(),
            model,
        );
        metered.push({ request, usage });
        emit(
            JSON.stringify({
                request,
                model,
                status: response.status,
                usage,
                elapsedMs: Math.round(now() - start),
            }),
        );
        return response;
    };
    return { fetch: fetchWithMeter, summary: () => meterSummary(metered) };
};

const QUESTIONS = {
    rule: {
        type: "noul" as const,
        instructions:
            "Does the state contain a TypeScript function that adds two numbers?",
    },
};
const SOURCE = "export const add = (a: number, b: number) => a + b;\n";

const diagnosticReport = (
    model: ClefModel,
    caseName: string,
    diagnostic: Awaited<ReturnType<DiagnosticEvaluator>>,
) => {
    if (diagnostic.kind === "invalid-input")
        throw new Error(`Invalid CLEF diagnostic input: ${diagnostic.message}`);
    if (diagnostic.kind === "inconclusive")
        return JSON.stringify({
            model,
            case: caseName,
            outcome: "inconclusive-diagnostic",
            kind: diagnostic.kind,
            completeness: diagnostic.completeness,
            message: diagnostic.message,
            usage: diagnostic.usage,
        });
    return JSON.stringify({
        model,
        case: caseName,
        outcome: "not-proven-diagnostic",
        kind: diagnostic.kind,
        completeness: diagnostic.completeness,
        hashes: diagnostic.telemetry.hashes,
        observedCounterPlateau: diagnostic.telemetry.observedCounterPlateau,
        usage: diagnostic.telemetry.usage,
    });
};

/** Only checks whether this exact actual-input request receives HTTP 413. */
const runOverflowCase = async (
    evaluate: DiagnosticEvaluator,
    model: ClefModel,
) => {
    const outcome = await evaluate({
        state: "0 ".repeat(262144),
        questions: QUESTIONS,
    }).then(
        () => ({ rejected: false as const }),
        (error: unknown) => ({ rejected: true as const, error }),
    );
    if (!outcome.rejected)
        throw new Error(
            "The large diagnostic input did not receive HTTP 413; no context limit was established.",
        );
    if (!(outcome.error instanceof InputLimitError)) throw outcome.error;
    return JSON.stringify({
        model,
        case: "large-actual-input",
        outcome: "http-413-observed",
    });
};

const runDiagnostics = async (
    evaluate: DiagnosticEvaluator,
    model: ClefModel,
    extra: HostedCase | undefined,
    emit: Emit,
) => {
    emit(
        diagnosticReport(
            model,
            "normal",
            await evaluate({ state: SOURCE, questions: QUESTIONS }),
        ),
    );
    if (extra === "--cache") {
        emit(
            diagnosticReport(
                model,
                "cached-medium",
                await evaluate({
                    state: SOURCE.repeat(80),
                    questions: QUESTIONS,
                }),
            ),
        );
    }
    if (extra === "--overflow") emit(await runOverflowCase(evaluate, model));
};

/**
 * Entrypoint: reads arguments, credentials, transport, clock, and output only
 * from its parameters, and returns the process exit code.
 */
const main = async (
    args: readonly string[],
    dependencies: HostedDependencies,
) => {
    const { environment, transport, now, output } = dependencies;
    const { model, extra } = parseArguments(args);
    const accountId = environment["CLOUDFLARE_ACCOUNT_ID"];
    const apiToken = environment["CLOUDFLARE_API_TOKEN"];
    if (!accountId || !apiToken)
        throw new Error("Cloudflare credentials are required.");
    const meter = createUsageMeter(model, transport, now, output.log);
    const evaluate = createClefUsageDiagnostics({
        accountId,
        apiToken,
        model,
        fetch: meter.fetch,
    });
    try {
        await runDiagnostics(evaluate, model, extra, output.log);
        return 0;
    } catch (error) {
        output.error(
            JSON.stringify({
                model,
                outcome: "not-proven-diagnostic-failed",
                failure:
                    error instanceof InputLimitError
                        ? "actual-http-413"
                        : "diagnostic-failure",
            }),
        );
        return 2;
    } finally {
        output.log(JSON.stringify({ model, ...meter.summary() }));
    }
};

if (import.meta.main) {
    const exitCode = await main(process.argv.slice(2), {
        environment: process.env,
        transport: (url, init) => fetch(url, init),
        now: () => performance.now(),
        output: {
            log: (line) => console.log(line),
            error: (line) => console.error(line),
        },
    });
    if (exitCode !== 0) process.exitCode = exitCode;
}
