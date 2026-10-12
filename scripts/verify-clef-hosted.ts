import { InputLimitError } from "../src/review/provider-errors.ts";
import { parseClefResponse } from "../src/review/providers/clef/integrity.ts";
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

type HostedUsage = ReturnType<typeof parseClefResponse>["usage"];

/** Reads usage counters from a successful response body; malformed bodies have none. */
const usageFromResponseBody = (
    ok: boolean,
    text: string,
    model: ClefModel,
): HostedUsage | undefined => {
    if (!ok) return undefined;
    try {
        return parseClefResponse(text, model, ["q0"]).usage;
    } catch {
        // The production adapter rejects malformed responses itself.
        return undefined;
    }
};

/**
 * Wraps fetch so each request logs only whitelisted counters and adds its usage
 * to this meter's totals. Never prints URL, headers or body.
 */
const createUsageMeter = (model: ClefModel) => {
    const totals = {
        requests: 0,
        knownUsageRequests: 0,
        inputTokens: 0,
        outputTokens: 0,
    };
    const fetchWithMeter: Fetch = async (url, init) => {
        totals.requests += 1;
        const request = totals.requests;
        const start = performance.now();
        const response = await fetch(url, init);
        const usage = usageFromResponseBody(
            response.ok,
            await response.clone().text(),
            model,
        );
        if (usage !== undefined) {
            totals.knownUsageRequests += 1;
            totals.inputTokens += usage.input_tokens;
            totals.outputTokens += usage.output_tokens;
        }
        console.log(
            JSON.stringify({
                request,
                model,
                status: response.status,
                usage,
                elapsedMs: Math.round(performance.now() - start),
            }),
        );
        return response;
    };
    return {
        fetch: fetchWithMeter,
        summary: () => ({
            requests: totals.requests,
            knownUsageRequests: totals.knownUsageRequests,
            unknownUsageRequests: totals.requests - totals.knownUsageRequests,
            inputTokens: totals.inputTokens,
            outputTokens: totals.outputTokens,
        }),
    };
};

const QUESTIONS = {
    rule: {
        type: "noul" as const,
        instructions:
            "Does the state contain a TypeScript function that adds two numbers?",
    },
};
const SOURCE = "export const add = (a: number, b: number) => a + b;\n";

const printDiagnostic = (
    model: ClefModel,
    caseName: string,
    diagnostic: Awaited<ReturnType<DiagnosticEvaluator>>,
) => {
    console.log(
        JSON.stringify({
            model,
            case: caseName,
            outcome: "not-proven-diagnostic",
            kind: diagnostic.kind,
            completeness: diagnostic.completeness,
            hashes: diagnostic.telemetry.hashes,
            observedCounterPlateau: diagnostic.telemetry.observedCounterPlateau,
            usage: diagnostic.telemetry.usage,
        }),
    );
};

/** Only checks whether this exact actual-input request receives HTTP 413. */
const runOverflowCase = async (
    evaluate: DiagnosticEvaluator,
    model: ClefModel,
) => {
    try {
        await evaluate({ state: "0 ".repeat(262144), questions: QUESTIONS });
    } catch (error) {
        if (!(error instanceof InputLimitError)) throw error;
        console.log(
            JSON.stringify({
                model,
                case: "large-actual-input",
                outcome: "http-413-observed",
            }),
        );
        return;
    }
    throw new Error(
        "The large diagnostic input did not receive HTTP 413; no context limit was established.",
    );
};

const runDiagnostics = async (
    evaluate: DiagnosticEvaluator,
    model: ClefModel,
    extra: HostedCase | undefined,
) => {
    printDiagnostic(
        model,
        "normal",
        await evaluate({ state: SOURCE, questions: QUESTIONS }),
    );
    if (extra === "--cache") {
        printDiagnostic(
            model,
            "cached-medium",
            await evaluate({ state: SOURCE.repeat(80), questions: QUESTIONS }),
        );
    }
    if (extra === "--overflow") await runOverflowCase(evaluate, model);
};

const { model, extra } = parseArguments(process.argv.slice(2));
const accountId = process.env["CLOUDFLARE_ACCOUNT_ID"];
const apiToken = process.env["CLOUDFLARE_API_TOKEN"];
if (!accountId || !apiToken)
    throw new Error("Cloudflare credentials are required.");

const meter = createUsageMeter(model);
const evaluate = createClefUsageDiagnostics({
    accountId,
    apiToken,
    model,
    fetch: meter.fetch,
});
try {
    await runDiagnostics(evaluate, model, extra);
} catch (error) {
    console.error(
        JSON.stringify({
            model,
            outcome: "not-proven-diagnostic-failed",
            failure:
                error instanceof InputLimitError
                    ? "actual-http-413"
                    : "diagnostic-failure",
        }),
    );
    process.exitCode = 2;
} finally {
    console.log(JSON.stringify({ model, ...meter.summary() }));
}
