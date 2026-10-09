import { InputLimitError } from "../src/review/decision.ts";
import { createClefEvaluator } from "../src/review/providers/cloudflare-clef.ts";
import { parseClefResponse } from "../src/review/providers/clef-integrity.ts";
import type { Fetch } from "../src/type/review/request.ts";

// Manual, billable conformance test. Never loaded by the offline test suite.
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
const evaluate = createClefEvaluator({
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
try {
    const result = await evaluate({ state: source, questions });
    console.log(
        JSON.stringify({
            model,
            case: "normal",
            outcome: "accepted",
            evidence: result.evidence,
        }),
    );
    if (extra === "--cache") {
        const cached = await evaluate({ state: source.repeat(80), questions });
        console.log(
            JSON.stringify({
                model,
                case: "cached-medium",
                outcome: "accepted",
                evidence: cached.evidence,
            }),
        );
    }
    if (extra === "--overflow") {
        // Synthetic only. This deliberately reaches an observed Hosted admission limit.
        let rejected = false;
        try {
            await evaluate({ state: "0 ".repeat(262144), questions });
        } catch (error) {
            if (!(error instanceof InputLimitError)) throw error;
            rejected = true;
            console.log(
                JSON.stringify({
                    model,
                    case: "overflow",
                    outcome: "rejected-as-required",
                }),
            );
        }
        if (!rejected)
            throw new Error(
                "Overflow was unexpectedly accepted; investigate before using this provider.",
            );
    }
} catch (error) {
    console.error(
        JSON.stringify({
            model,
            outcome: "rejected",
            reason:
                error instanceof Error ? error.message : "Conformance failed.",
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
