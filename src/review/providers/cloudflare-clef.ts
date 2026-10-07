import {
    requireProviderCredentials,
    resolveReviewProvider,
} from "@/src/config/api-config.ts";
import { validateDecisionResponse } from "@/src/review/decision.ts";
import type { CloudflareCredentials } from "@/src/type/api/config.ts";
import type { EvaluateDecision, Fetch } from "@/src/type/review/request.ts";

const REQUEST_TIMEOUT_MS = 10_000;
const MAX_PROBE_BODY_BYTES = 16 * 1024;

export const CLEF_COMPLETENESS_ERROR =
    "Clef review is unavailable: the provider may silently truncate state and input completeness cannot be verified. No review content was sent. Use TypeSafe or wait for a verified completeness contract.";

/** No review mode may turn an unverified, possibly truncated Clef result into a completed review. */
export const evaluateClefReview: EvaluateDecision = async () => {
    throw new Error(CLEF_COMPLETENESS_ERROR);
};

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
    if (status === 429 && codes.includes(3036)) {
        return new Error("Cloudflare daily free allocation exhausted (HTTP 429, code 3036). No retry was made.");
    }
    if (status === 429 && codes.includes(3040)) {
        return new Error("Cloudflare capacity temporarily unavailable (HTTP 429, code 3040). No retry was made.");
    }
    return new Error(`Cloudflare request failed (HTTP ${status}). Raw error details are omitted; no retry was made.`);
};

/**
 * Creates an internal REST contract probe, not a source-review evaluator.
 * Only use with approved, harmless test data after checking the account's billing plan.
 * Validates the wire response, but cannot establish that Cloudflare processed all state.
 * The body-size cap bounds diagnostic traffic; it is not a token/completeness guarantee.
 * @param options Explicit account, token, model and optional HTTP transport.
 */
export const createClefProbe = (options: CloudflareCredentials & { fetch?: Fetch }) => {
    const provider = requireProviderCredentials(resolveReviewProvider({
        provider: {
            name: "cloudflare",
            accountId: options.accountId,
            apiToken: options.apiToken,
            ...(options.model === undefined ? {} : { model: options.model }),
        },
    }));
    if (provider.name !== "cloudflare") {
        throw new Error("Invalid Cloudflare probe configuration.");
    }
    const url = `https://api.cloudflare.com/client/v4/accounts/${provider.accountId}/ai/run/@cf/cloudflare/${provider.model}`;
    const requestFetch: Fetch = options.fetch ?? ((input, init) => globalThis.fetch(input, init));

    const probe: EvaluateDecision = async (input) => {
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
            throw new Error("Invalid Clef probe input. No request was sent.");
        }
        if (new TextEncoder().encode(body).byteLength > MAX_PROBE_BODY_BYTES) {
            throw new Error("Clef diagnostic request exceeds the 16 KiB probe limit. No request was sent.");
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
    return probe;
};
