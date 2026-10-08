import {
    requireProviderCredentials,
    resolveReviewProvider,
} from "@/src/config/api-config.ts";
import { RequestBodyLimitError, validateDecisionResponse } from "@/src/review/decision.ts";
import type { CloudflareCredentials } from "@/src/type/api/config.ts";
import type { EvaluateDecision, Fetch } from "@/src/type/review/request.ts";

const REQUEST_TIMEOUT_MS = 10_000;
const MAX_REVIEW_BODY_BYTES = 13 * 1024 * 1024;
const MAX_PROBE_BODY_BYTES = 16 * 1024;

type ClefClientOptions = CloudflareCredentials & { fetch?: Fetch };

export const CLEF_COMPLETENESS_WARNING =
    "Cloudflare Clef may silently truncate input. Input completeness is not verified; PASS does not guarantee that all supplied source was evaluated.";

const httpError = (status: number, envelope: unknown) => {
    const errors = typeof envelope === "object" && envelope !== null && "errors" in envelope
        ? envelope.errors
        : undefined;
    const codes = Array.isArray(errors)
        ? errors.flatMap((error: unknown) =>
            typeof error === "object" && error !== null && "code" in error && typeof error.code === "number"
                ? [error.code]
                : [])
        : [];
    if (status === 413) {
        return new RequestBodyLimitError("Cloudflare request body was rejected as too large (HTTP 413). Raw error details are omitted; no retry was made.");
    }
    if (status === 429 && codes.includes(3036)) {
        return new Error("Cloudflare daily free allocation exhausted (HTTP 429, code 3036). No retry was made.");
    }
    if (status === 429 && codes.includes(3040)) {
        return new Error("Cloudflare capacity temporarily unavailable (HTTP 429, code 3040). No retry was made.");
    }
    return new Error(`Cloudflare request failed (HTTP ${status}). Raw error details are omitted; no retry was made.`);
};

const createClefRequest = (
    options: ClefClientOptions,
    bodyLimit: { bytes: number; message: string },
) => {
    const provider = requireProviderCredentials(resolveReviewProvider({
        provider: {
            name: "cloudflare",
            accountId: options.accountId,
            apiToken: options.apiToken,
            ...(options.model === undefined ? {} : { model: options.model }),
        },
    }));
    if (provider.name !== "cloudflare") {
        throw new Error("Invalid Cloudflare configuration.");
    }
    const url = `https://api.cloudflare.com/client/v4/accounts/${provider.accountId}/ai/run/@cf/cloudflare/${provider.model}`;
    const requestFetch: Fetch = options.fetch ?? ((input, init) => globalThis.fetch(input, init));

    const evaluate: EvaluateDecision = async (input) => {
        const questions = Object.entries(input.questions);
        if (questions.length < 1 || questions.length > 64) {
            throw new Error("Clef requires between 1 and 64 questions. No request was sent.");
        }
        const ids = questions.map(([id], index) => ({ internal: id, wire: `q${index}` }));
        const wireQuestions = Object.fromEntries(questions.map(([, question], index) => [`q${index}`, question]));
        let body: string;
        try {
            body = JSON.stringify({ model: provider.model, state: input.state, questions: wireQuestions });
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
                reject(new Error("Cloudflare request timed out. Raw error details are omitted; no retry was made."));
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
                return { ok: response.ok, status: response.status, text: await response.text() };
            } catch {
                throw new Error("Cloudflare transport failed. Raw error details are omitted; no retry was made.");
            }
        };

        try {
            const response = await Promise.race([receive(), deadline]);
            let envelope: unknown;
            try {
                envelope = JSON.parse(response.text);
            } catch {
                if (!response.ok) throw httpError(response.status, undefined);
                throw new Error("Cloudflare returned invalid JSON. Raw response details are omitted.");
            }
            if (!response.ok) throw httpError(response.status, envelope);
            if (
                typeof envelope !== "object" || envelope === null ||
                !("success" in envelope) || envelope.success !== true ||
                !("errors" in envelope) || !Array.isArray(envelope.errors) || envelope.errors.length !== 0 ||
                !("messages" in envelope) || !Array.isArray(envelope.messages) ||
                !("result" in envelope)
            ) {
                throw new Error("Cloudflare returned an invalid success envelope. Raw response details are omitted.");
            }
            const result = validateDecisionResponse(envelope.result, ids.map(({ wire }) => wire));
            const answers = Object.fromEntries(ids.map(({ internal, wire }) => {
                const answer = result.answers[wire];
                if (!answer) throw new Error("Validated Clef answer was not associated.");
                return [internal, answer];
            }));
            return { ...result, answers };
        } finally {
            clearTimeout(timer);
        }
    };
    return evaluate;
};

/**
 * Creates a REST evaluator returning validated answers without an input-completeness guarantee.
 * Sends the supplied state unchanged; Hosted REST may truncate it without notification.
 * The 13 MiB local body cap is not an acceptance, token-budget or completeness guarantee.
 * Throws RequestBodyLimitError for local body overflow or HTTP 413; the service may reject smaller bodies.
 * @param options Explicit account, token, model and optional HTTP transport.
 */
export const createClefEvaluator = (options: ClefClientOptions) =>
    createClefRequest(options, {
        bytes: MAX_REVIEW_BODY_BYTES,
        message: "Clef request exceeds the 13 MiB body limit. No request was sent.",
    });

/**
 * Creates an internal probe for approved, harmless data, with a smaller traffic cap.
 * The 16 KiB cap does not guarantee token count, input completeness or no charges.
 * @param options Explicit account, token, model and optional HTTP transport.
 */
export const createClefProbe = (options: ClefClientOptions) =>
    createClefRequest(options, {
        bytes: MAX_PROBE_BODY_BYTES,
        message: "Clef diagnostic request exceeds the 16 KiB probe limit. No request was sent.",
    });
