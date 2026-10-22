import type { ClefPreparedInput } from "@/src/adapters/providers/clef/input.ts";
import { checkClefInput } from "@/src/adapters/providers/clef/input.ts";
import { createClefUsageDiagnosticsEvaluator } from "@/src/adapters/providers/clef/integrity.ts";
import {
    parseClefResponse,
    restoreClefAnswers,
} from "@/src/adapters/providers/clef/response.ts";
import { MAX_CLEF_REQUEST_BODY_BYTES } from "@/src/adapters/providers/clef/usage-calibration.ts";
import type { Fetch } from "@/src/adapters/providers/options.ts";
import {
    captureGlobalFetch,
    fetchSystemOneResponse,
    SystemOneHttpError,
} from "@/src/adapters/providers/system-one/http.ts";
import {
    InputLimitError,
    ProviderUsageError,
    RequestBodyLimitError,
} from "@/src/audit/provider-errors.ts";
import type { DecisionInput } from "@/src/audit/questions.ts";
import {
    requireProviderCredentials,
    resolveReviewProvider,
} from "@/src/config/api-config.ts";
import type { ClefModel, CloudflareCredentials } from "@/src/config/model.ts";
import { settle } from "@/src/shared/async.ts";

// Hosted dense calibration took 49 seconds in 2026-10-09 measurements.
// Keep a bounded deadline with headroom; no automatic POST retries.
export const CLEF_DIAGNOSTIC_DEADLINE_MS = 120_000;
const MAX_PROBE_BODY_BYTES = 16 * 1024;

type ClefClientOptions = CloudflareCredentials & {
    fetch?: Fetch;
    /** Request deadline in milliseconds; defaults to `CLEF_DIAGNOSTIC_DEADLINE_MS`. */
    deadlineMs?: number;
};

/** The numeric codes in a Cloudflare error envelope's `errors` array. */
const cloudflareErrorCodes = (envelope: unknown) => {
    const errors =
        typeof envelope === "object" &&
        envelope !== null &&
        "errors" in envelope
            ? envelope.errors
            : undefined;
    return Array.isArray(errors)
        ? errors.flatMap((error: unknown) =>
              typeof error === "object" &&
              error !== null &&
              "code" in error &&
              typeof error.code === "number"
                  ? [error.code]
                  : [],
          )
        : [];
};

/** A fixed-message failure for a non-OK response, classified by status and error codes. */
const httpError = (status: number, envelope: unknown) => {
    const codes = cloudflareErrorCodes(envelope);
    if (status === 413) {
        return codes.includes(5021)
            ? new InputLimitError(
                  [],
                  "Cloudflare context estimate exceeded the model limit (HTTP 413, code 5021). No retry was made.",
              )
            : new RequestBodyLimitError(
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

const TRANSPORT_FAILURES = {
    timeout:
        "Cloudflare request timed out. Raw error details are omitted; no retry was made.",
    transport:
        "Cloudflare transport failed. Raw error details are omitted; no retry was made.",
    "response-too-large":
        "Cloudflare response exceeded the size limit. Raw response details are omitted; no retry was made.",
} as const satisfies Record<SystemOneHttpError["kind"], string>;

/** Posts one diagnostic body under the request deadline; failures carry only fixed messages. */
const postDiagnostic = (
    connection: ReturnType<typeof clefConnectionFor>,
    body: string,
) =>
    fetchSystemOneResponse(
        connection.fetch,
        connection.url,
        {
            method: "POST",
            headers: {
                Authorization: `Bearer ${connection.apiToken}`,
                "Content-Type": "application/json",
                Accept: "application/json",
            },
            body,
        },
        // Diagnostics read the complete response, as they always have.
        {
            timeoutMs: connection.deadlineMs,
            maxResponseBytes: Number.POSITIVE_INFINITY,
        },
    ).catch((error: unknown) => {
        throw new Error(
            error instanceof SystemOneHttpError
                ? TRANSPORT_FAILURES[error.kind]
                : TRANSPORT_FAILURES.transport,
        );
    });

const decodeDiagnosticText = (bytes: Uint8Array) => {
    try {
        return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    } catch {
        throw new Error(
            "Cloudflare response was not valid UTF-8. Raw response details are omitted; no retry was made.",
        );
    }
};

/** An error body's JSON envelope, or undefined when the body is not JSON. */
const errorEnvelopeOf = (text: string): unknown => {
    try {
        return JSON.parse(text);
    } catch {
        return undefined;
    }
};

/** Decodes a diagnostic response; a non-OK status is classified from its error envelope. */
const diagnosticResponseText = (response: {
    ok: boolean;
    status: number;
    bytes: Uint8Array;
}) => {
    const text = decodeDiagnosticText(response.bytes);
    if (response.ok) return text;
    throw httpError(response.status, errorEnvelopeOf(text));
};

/** Re-raises a request failure with its HTTP status, keeping limit failures distinguishable. */
const requestFailure = (error: unknown, status: number) => {
    const usage = [{ stage: "request", status }];
    if (error instanceof InputLimitError)
        return new InputLimitError(usage, error.message);
    if (error instanceof RequestBodyLimitError)
        return new RequestBodyLimitError(error.message, usage);
    return new ProviderUsageError(
        error instanceof Error
            ? error.message
            : "Cloudflare request failed. Raw details are omitted.",
        usage,
    );
};

const encodeDiagnosticBody = (
    model: ClefModel,
    state: string,
    prepared: ClefPreparedInput,
) => {
    try {
        return JSON.stringify({
            model,
            state,
            questions: prepared.wireQuestions,
        });
    } catch {
        throw new Error("Invalid Clef input. No request was sent.");
    }
};

/** Resolves credentials, the model's REST endpoint, and the transport for diagnostics. */
const clefConnectionFor = (options: ClefClientOptions) => {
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
    const deadlineMs = options.deadlineMs ?? CLEF_DIAGNOSTIC_DEADLINE_MS;
    if (!Number.isSafeInteger(deadlineMs) || deadlineMs < 1) {
        throw new Error("Invalid Clef diagnostic deadline.");
    }
    return {
        model: provider.model,
        apiToken: provider.apiToken,
        url: `https://api.cloudflare.com/client/v4/accounts/${provider.accountId}/ai/run/@cf/cloudflare/${provider.model}`,
        fetch: options.fetch ?? captureGlobalFetch(),
        deadlineMs,
    };
};

/**
 * Creates one diagnostic request function under a local body limit. A failure
 * before a response has status 0; a response failure keeps its HTTP status.
 */
const createClefRequest = (
    options: ClefClientOptions,
    bodyLimit: { bytes: number; message: string },
) => {
    const connection = clefConnectionFor(options);
    const request = async (prepared: ClefPreparedInput, state: string) => {
        const body = encodeDiagnosticBody(connection.model, state, prepared);
        if (new TextEncoder().encode(body).byteLength > bodyLimit.bytes) {
            throw new RequestBodyLimitError(bodyLimit.message);
        }
        const posted = await settle(() => postDiagnostic(connection, body));
        if (!posted.ok) throw requestFailure(posted.error, 0);
        const parsed = await settle(() =>
            parseClefResponse(
                diagnosticResponseText(posted.value),
                connection.model,
                prepared.ids.map(({ wire }) => wire),
            ),
        );
        if (!parsed.ok) throw requestFailure(parsed.error, posted.value.status);
        return parsed.value;
    };
    return { model: connection.model, request };
};

/**
 * Creates a historical, usage-only CLEF diagnostic; it never verifies completeness or accepts a review.
 * It returns the actual unpadded answer only inside a `usage-diagnostic` result with completeness `not-proven`.
 * Invalid runtime input returns `invalid-input`; expected measurement failures return `inconclusive`
 * with every observed usage attempt. Provider and transport failures reject.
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
 * token count, completeness or no charges. Invalid runtime inputs reject before sending a
 * request; transport and provider failures also reject.
 * @param options Explicit account, token, model and optional HTTP transport.
 */
export const createClefProbe = (options: ClefClientOptions) => {
    const { model, request } = createClefRequest(options, {
        bytes: MAX_PROBE_BODY_BYTES,
        message:
            "Clef diagnostic request exceeds the 16 KiB probe limit. No request was sent.",
    });
    return async (input: DecisionInput) => {
        const preparation = checkClefInput(input, model);
        if (!preparation.ok) throw new Error(preparation.message);
        const prepared = preparation.value;
        const result = await request(prepared, prepared.state);
        return restoreClefAnswers(result, prepared);
    };
};
