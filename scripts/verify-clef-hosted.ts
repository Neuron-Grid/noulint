import { InputLimitError } from "../src/review/decision.ts";
import { parseClefResponse } from "../src/review/providers/clef/integrity.ts";
import { createClefUsageDiagnostics } from "../src/review/providers/cloudflare-clef.ts";
import type { Fetch } from "../src/type/review/request.ts";

// Historical, manually invoked, billable usage-counter diagnostic only. It does not prove coverage;
// use scripts/verify-system-one.ts for regular provider conformance checks.
const [model, extra] = process.argv.slice(2);
if (
    (model !== "clef" && model !== "clef-flash") ||
    (extra !== undefined && extra !== "--cache" && extra !== "--overflow")
) {
    throw new Error(
        "Usage: bun scripts/verify-clef-hosted.ts clef|clef-flash [--cache|--overflow]",
    );
}
const accountId = process.env["CLOUDFLARE_ACCOUNT_ID"];
const apiToken = process.env["CLOUDFLARE_API_TOKEN"];
if (!accountId || !apiToken)
    throw new Error("Cloudflare credentials are required.");

let requests = 0;
let knownUsageRequests = 0;
let inputTokens = 0;
let outputTokens = 0;
const measuredFetch: Fetch = async (url, init) => {
    const request = ++requests;
    const start = performance.now();
    const response = await fetch(url, init);
    const text = await response.clone().text();
    // Only whitelisted counters are emitted. Never print URL, headers or body.
    let usage: ReturnType<typeof parseClefResponse>["usage"] | undefined;
    if (response.ok) {
        try {
            const result = parseClefResponse(text, model, ["q0"]);
            usage = result.usage;
            knownUsageRequests += 1;
            inputTokens += result.usage.input_tokens;
            outputTokens += result.usage.output_tokens;
        } catch {
            // The production adapter below rejects malformed responses itself.
        }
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
const evaluate = createClefUsageDiagnostics({
    accountId,
    apiToken,
    model,
    fetch: measuredFetch,
});
const questions = {
    rule: {
        type: "noul" as const,
        instructions:
            "Does the state contain a TypeScript function that adds two numbers?",
    },
};
const source = "export const add = (a: number, b: number) => a + b;\n";
const printDiagnostic = (
    caseName: string,
    diagnostic: Awaited<ReturnType<typeof evaluate>>,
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
try {
    const result = await evaluate({ state: source, questions });
    printDiagnostic("normal", result);
    if (extra === "--cache") {
        const cached = await evaluate({ state: source.repeat(80), questions });
        printDiagnostic("cached-medium", cached);
    }
    if (extra === "--overflow") {
        // This only checks whether this exact actual-input request receives HTTP 413.
        let rejectedByHttp413 = false;
        try {
            await evaluate({ state: "0 ".repeat(262144), questions });
        } catch (error) {
            if (!(error instanceof InputLimitError)) throw error;
            rejectedByHttp413 = true;
            console.log(
                JSON.stringify({
                    model,
                    case: "large-actual-input",
                    outcome: "http-413-observed",
                }),
            );
        }
        if (!rejectedByHttp413)
            throw new Error(
                "The large diagnostic input did not receive HTTP 413; no context limit was established.",
            );
    }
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
    console.log(
        JSON.stringify({
            model,
            requests,
            knownUsageRequests,
            unknownUsageRequests: requests - knownUsageRequests,
            inputTokens,
            outputTokens,
        }),
    );
}
