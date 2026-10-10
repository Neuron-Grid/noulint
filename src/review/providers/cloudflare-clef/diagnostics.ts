import {
    requireProviderCredentials,
    resolveReviewProvider,
} from "@/src/config/api-config.ts";
import {
    InputLimitError,
    ProviderUsageError,
    RequestBodyLimitError,
} from "@/src/review/decision.ts";
import type { CloudflareCredentials } from "@/src/type/api/config.ts";
import type { DecisionInput, Fetch } from "@/src/type/review/request.ts";
import type { ClefPreparedInput } from "../clef/input.ts";
import { prepareClefInput } from "../clef/input.ts";
import { createClefUsageDiagnosticsEvaluator } from "../clef/integrity.ts";
import { parseClefResponse, restoreClefAnswers } from "../clef/response.ts";
import { MAX_CLEF_REQUEST_BODY_BYTES } from "../clef/usage-calibration.ts";

// Hosted dense calibration took 49 seconds in 2026-10-09 measurements.
// Keep a bounded deadline with headroom; no automatic POST retries.
const REQUEST_TIMEOUT_MS = 120_000;
const MAX_PROBE_BODY_BYTES = 16 * 1024;

type ClefClientOptions = CloudflareCredentials & { fetch?: Fetch };

const httpError = (status: number, envelope: unknown) => {
    const errors =
        typeof envelope === "object" &&
        envelope !== null &&
        "errors" in envelope
            ? envelope.errors
            : undefined;
    const codes = Array.isArray(errors)
        ? errors.flatMap((error: unknown) =>
              typeof error === "object" &&
              error !== null &&
              "code" in error &&
              typeof error.code === "number"
                  ? [error.code]
                  : [],
          )
        : [];
    if (status === 413 && codes.includes(5021)) {
        return new InputLimitError(
            [],
            "Cloudflare context estimate exceeded the model limit (HTTP 413, code 5021). No retry was made.",
        );
    }
    if (status === 413) {
        return new RequestBodyLimitError(
            "Cloudflare request body was rejected as too large (HTTP 413). Raw error details are omitted; no retry was made.",
        );
    }
    if (status === 429 && (codes.includes(3036) || codes.includes(4006))) {
        return new Error(
            "Cloudflare daily free allocation exhausted (HTTP 429). No retry was made.",
        );
    }
    if (status === 429 && codes.includes(3040)) {
        return new Error(
            "Cloudflare capacity temporarily unavailable (HTTP 429, code 3040). No retry was made.",
        );
    }
    return new Error(
        `Cloudflare request failed (HTTP ${status}). Raw error details are omitted; no retry was made.`,
    );
};

const createClefRequest = (
    options: ClefClientOptions,
    bodyLimit: { bytes: number; message: string },
) => {
    const provider = requireProviderCredentials(
        resolveReviewProvider({
            provider: {
                name: "cloudflare",
                accountId: options.accountId,
                apiToken: options.apiToken,
                ...(options.model === undefined
                    ? {}
                    : { model: options.model }),
            },
        }),
    );
    if (provider.name !== "cloudflare") {
        throw new Error("Invalid Cloudflare configuration.");
    }
    const url = `https://api.cloudflare.com/client/v4/accounts/${provider.accountId}/ai/run/@cf/cloudflare/${provider.model}`;
    const requestFetch: Fetch =
        options.fetch ?? ((input, init) => globalThis.fetch(input, init));

    const request = async (prepared: ClefPreparedInput, state: string) => {
        let body: string;
        try {
            body = JSON.stringify({
                model: provider.model,
                state,
                questions: prepared.wireQuestions,
            });
        } catch {
            throw new Error("Invalid Clef input. No request was sent.");
        }
        if (new TextEncoder().encode(body).byteLength > bodyLimit.bytes) {
            throw new RequestBodyLimitError(bodyLimit.message);
        }

        const controller = new AbortController();
        let timer: ReturnType<typeof setTimeout> | undefined;
        const deadline = new Promise<never>((_resolve, reject) => {
            timer = setTimeout(() => {
                controller.abort();
                reject(
                    new Error(
                        "Cloudflare request timed out. Raw error details are omitted; no retry was made.",
                    ),
                );
            }, REQUEST_TIMEOUT_MS);
        });
        const receive = async () => {
            try {
                const response = await requestFetch(url, {
                    method: "POST",
                    headers: {
                        Authorization: `Bearer ${provider.apiToken}`,
                        "Content-Type": "application/json",
                        Accept: "application/json",
                    },
                    body,
                    redirect: "error",
                    signal: controller.signal,
                });
                return {
                    ok: response.ok,
                    status: response.status,
                    bytes: await response.arrayBuffer(),
                };
            } catch {
                throw new Error(
                    "Cloudflare transport failed. Raw error details are omitted; no retry was made.",
                );
            }
        };

        let responseStatus = 0;
        try {
            const response = await Promise.race([receive(), deadline]);
            responseStatus = response.status;
            let text: string;
            try {
                text = new TextDecoder("utf-8", { fatal: true }).decode(
                    response.bytes,
                );
            } catch {
                throw new Error(
                    "Cloudflare response was not valid UTF-8. Raw response details are omitted; no retry was made.",
                );
            }
            if (!response.ok) {
                let envelope: unknown;
                try {
                    envelope = JSON.parse(text);
                } catch {
                    throw httpError(response.status, undefined);
                }
                throw httpError(response.status, envelope);
            }
            return parseClefResponse(
                text,
                provider.model,
                prepared.ids.map(({ wire }) => wire),
            );
        } catch (error) {
            const usage = [{ stage: "request", status: responseStatus }];
            if (error instanceof InputLimitError)
                throw new InputLimitError(usage, error.message);
            if (error instanceof RequestBodyLimitError)
                throw new RequestBodyLimitError(error.message, usage);
            throw new ProviderUsageError(
                error instanceof Error
                    ? error.message
                    : "Cloudflare request failed. Raw details are omitted.",
                usage,
            );
        } finally {
            clearTimeout(timer);
        }
    };
    return { model: provider.model, request };
};

/**
 * Creates a historical, usage-only CLEF diagnostic; it never verifies completeness or accepts a review.
 * It returns the actual unpadded answer only inside a `usage-diagnostic` result with completeness `not-proven`.
 * Reported-token plateaus are observations, not provider context limits. Only actual HTTP 413 responses
 * are classified as input limits; synthetic-probe saturation is a generic diagnostic failure.
 * @param options Explicit account, token, model and optional HTTP transport.
 */
export const createClefUsageDiagnostics = (options: ClefClientOptions) => {
    const { model, request } = createClefRequest(options, {
        bytes: MAX_CLEF_REQUEST_BODY_BYTES,
        message:
            "Clef request exceeds the 13 MiB body limit. No request was sent.",
    });
    return createClefUsageDiagnosticsEvaluator(model, request);
};

/**
 * Creates a one-request diagnostic evaluator for approved, harmless data and raw response testing.
 * It does not perform or claim input-integrity verification. The 16 KiB cap does not guarantee
 * token count, completeness or no charges.
 * @param options Explicit account, token, model and optional HTTP transport.
 */
export const createClefProbe = (options: ClefClientOptions) => {
    const { model, request } = createClefRequest(options, {
        bytes: MAX_PROBE_BODY_BYTES,
        message:
            "Clef diagnostic request exceeds the 16 KiB probe limit. No request was sent.",
    });
    return async (input: DecisionInput) => {
        const prepared = prepareClefInput(input, model);
        const result = await request(prepared, prepared.state);
        return restoreClefAnswers(result, prepared);
    };
};
