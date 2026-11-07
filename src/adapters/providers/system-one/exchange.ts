import type { Fetch } from "@/src/adapters/providers/options.ts";
import {
    fetchSystemOneResponse,
    SystemOneHttpError,
} from "@/src/adapters/providers/system-one/http.ts";
import { systemOneRetryDelayMs } from "@/src/adapters/providers/system-one/retry.ts";
import {
    parseStrictJson,
    type StrictJsonParse,
} from "@/src/audit/strict-json.ts";
import {
    SystemOneInputLimitError,
    SystemOneProviderError,
} from "@/src/audit/system-one/errors.ts";
import type {
    ModelCapabilities,
    SystemOneUsageAttempt,
} from "@/src/audit/system-one/model.ts";

type AttemptUsage = SystemOneUsageAttempt["usage"];

/**
 * One provider's POST exchange. The adapter supplies its endpoint, credential,
 * wire body, and how to read usage and accept a successful payload; attempt
 * accounting, bounded retries, and failure classification are shared.
 */
export type SystemOneExchange<Accepted> = {
    /** Provider name used in failure messages. */
    providerName: string;
    url: string;
    bearerToken?: string;
    headers?: Readonly<Record<string, string>>;
    body: string;
    usagePhase: SystemOneUsageAttempt["phase"];
    capabilities: Pick<
        ModelCapabilities,
        "retry" | "timeoutMs" | "maxResponseBytes"
    >;
    fetch: Fetch;
    /** Waits between attempts; supplied by the adapter that owns the timer. */
    wait: (delayMs: number) => Promise<void>;
    /** Provider-reported usage, if the payload carries any. */
    usageFrom: (payload: unknown) => AttemptUsage | undefined;
    /** A message when a final non-OK response rejects the input as too large. */
    inputLimitMessage: (httpStatus: number, payload: unknown) => string | null;
    /** Validates and normalizes a successful payload; throwing marks the response invalid. */
    accept: (payload: unknown) => { usage: AttemptUsage; value: Accepted };
    /** Core response checks share the transport attempt budget and usage ledger. */
    validate?: (
        value: Accepted,
        usage: readonly SystemOneUsageAttempt[],
    ) => void;
};

type Received = Awaited<ReturnType<typeof fetchSystemOneResponse>>;

/**
 * One classified attempt. `rejected` is a non-OK HTTP response; `invalid` is a
 * transport failure, timeout, undecodable body, or unacceptable OK payload.
 */
type AttemptOutcome<Accepted> =
    | {
          kind: "accepted";
          record: SystemOneUsageAttempt;
          value: Accepted;
          headers: Headers;
      }
    | {
          kind: "rejected";
          record: SystemOneUsageAttempt;
          headers: Headers;
          payload: unknown;
      }
    | {
          kind: "invalid";
          record: SystemOneUsageAttempt;
          headers: Headers;
          connectionFailure?: boolean;
      };

type FailedAttempt<Accepted> = Exclude<
    AttemptOutcome<Accepted>,
    { kind: "accepted" }
>;

type Acceptance<Accepted> =
    | { status: "accepted"; usage: AttemptUsage; value: Accepted }
    | { status: "rejected" };

const recordFor =
    (phase: SystemOneUsageAttempt["phase"], attempt: number) =>
    (
        outcome: SystemOneUsageAttempt["outcome"],
        httpStatus: number,
        usage: AttemptUsage | undefined,
    ): SystemOneUsageAttempt => ({
        phase,
        attempt,
        retry: attempt > 1,
        outcome,
        httpStatus,
        usage: usage ?? { unit: "unknown" },
    });

type RecordAttempt = ReturnType<typeof recordFor>;

const invalidAttempt = (
    record: RecordAttempt,
    httpStatus: number,
    headers: Headers,
    usage?: AttemptUsage,
) => ({
    kind: "invalid" as const,
    record: record(httpStatus === 0 ? "unknown" : "failed", httpStatus, usage),
    headers,
});

const utf8 = new TextDecoder("utf-8", { fatal: true });

type Utf8Text = { ok: true; text: string } | { ok: false };

/** Strict UTF-8 text, or a failure when the bytes are not valid UTF-8. */
const decodeUtf8 = (bytes: Uint8Array): Utf8Text => {
    try {
        return { ok: true, text: utf8.decode(bytes) };
    } catch {
        return { ok: false };
    }
};

/** Decodes strict UTF-8 JSON; any decoding or parsing failure is reported as data. */
const decodeStrictJson = (bytes: Uint8Array): StrictJsonParse => {
    const decoded = decodeUtf8(bytes);
    return decoded.ok
        ? parseStrictJson(decoded.text)
        : { ok: false, reason: "invalid-json" };
};

/** An OK response must decode; an error response's undecodable body has no payload. */
const decodePayload = (response: Received, providerName: string): unknown => {
    const decoded = decodeStrictJson(response.bytes);
    if (decoded.ok) return decoded.value;
    if (response.ok)
        throw new Error(`${providerName} returned invalid UTF-8 or JSON.`);
    return undefined;
};

const statusOf = (error: unknown, fallback: number) =>
    error instanceof Error &&
    "status" in error &&
    typeof error.status === "number"
        ? error.status
        : fallback;

const postInit = ({
    bearerToken,
    body,
    headers,
}: Pick<SystemOneExchange<unknown>, "bearerToken" | "body" | "headers">) => {
    const requestHeaders = new Headers(headers);
    if (bearerToken !== undefined)
        requestHeaders.set("Authorization", `Bearer ${bearerToken}`);
    requestHeaders.set("Content-Type", "application/json");
    requestHeaders.set("Accept", "application/json");
    return {
        method: "POST",
        headers: requestHeaders,
        body,
    };
};

const acceptPayload = <Accepted>(
    exchange: SystemOneExchange<Accepted>,
    payload: unknown,
): Acceptance<Accepted> => {
    try {
        return { status: "accepted", ...exchange.accept(payload) };
    } catch {
        return { status: "rejected" };
    }
};

/** Classifies a received response; a decode or usage failure throws and the caller marks it invalid. */
const classifyResponse = <Accepted>(
    exchange: SystemOneExchange<Accepted>,
    response: Received,
    record: RecordAttempt,
): AttemptOutcome<Accepted> => {
    const payload = decodePayload(response, exchange.providerName);
    const reportedUsage = exchange.usageFrom(payload);
    if (response.status !== 200)
        return {
            kind: "rejected",
            record: record("failed", response.status, reportedUsage),
            headers: response.headers,
            payload,
        };
    const accepted = acceptPayload(exchange, payload);
    return accepted.status === "accepted"
        ? {
              kind: "accepted",
              record: record("succeeded", response.status, accepted.usage),
              value: accepted.value,
              headers: response.headers,
          }
        : invalidAttempt(
              record,
              response.status,
              response.headers,
              reportedUsage,
          );
};

/** Sends one attempt and returns its classified outcome; it never throws for provider behavior. */
const sendAttempt = async <Accepted>(
    exchange: SystemOneExchange<Accepted>,
    attempt: number,
): Promise<AttemptOutcome<Accepted>> => {
    const record = recordFor(exchange.usagePhase, attempt);
    const received = await fetchSystemOneResponse(
        exchange.fetch,
        exchange.url,
        postInit(exchange),
        exchange.capabilities,
    ).then(
        (response) => ({ received: true as const, response }),
        (error: unknown) => ({
            received: false as const,
            status: statusOf(error, 0),
            connectionFailure:
                error instanceof SystemOneHttpError && error.connectionFailure,
        }),
    );
    if (!received.received)
        return {
            ...invalidAttempt(record, received.status, new Headers()),
            connectionFailure: received.connectionFailure,
        };
    try {
        return classifyResponse(exchange, received.response, record);
    } catch {
        return invalidAttempt(
            record,
            received.response.status,
            received.response.headers,
        );
    }
};

/** The terminal error for a failed attempt, carrying the complete attempt ledger. */
const failureFor = <Accepted>(
    exchange: SystemOneExchange<Accepted>,
    outcome: FailedAttempt<Accepted>,
    usage: readonly SystemOneUsageAttempt[],
) => {
    const { providerName } = exchange;
    const status = outcome.record.httpStatus;
    if (outcome.kind === "rejected") {
        const inputLimit = exchange.inputLimitMessage(status, outcome.payload);
        return inputLimit === null
            ? new SystemOneProviderError(
                  `${providerName} request failed (HTTP ${status}).`,
                  usage,
              )
            : new SystemOneInputLimitError(inputLimit, usage);
    }
    return new SystemOneProviderError(
        status === 0
            ? `${providerName} request failed or timed out.`
            : `${providerName} response was invalid (HTTP ${status}).`,
        usage,
    );
};

/**
 * Sends one request with bounded retries. Every attempt, including failed and
 * unknown ones, is recorded with its usage; a final failure throws a provider
 * error that carries the complete attempt ledger. Conformance is never retried.
 */
export const exchangeSystemOneRequest = async <Accepted>(
    exchange: SystemOneExchange<Accepted>,
): Promise<{ value: Accepted; usage: SystemOneUsageAttempt[] }> => {
    const { capabilities, usagePhase } = exchange;
    const maxAttempts =
        usagePhase === "conformance" ? 1 : capabilities.retry.maxAttempts;
    const run = async (
        attempt: number,
        ledger: readonly SystemOneUsageAttempt[],
    ): Promise<{ value: Accepted; usage: SystemOneUsageAttempt[] }> => {
        const outcome = validateAttempt(
            exchange,
            await sendAttempt(exchange, attempt),
            ledger,
        );
        const usage = [...ledger, outcome.record];
        if (outcome.kind === "accepted") return { value: outcome.value, usage };
        if (
            attempt >= maxAttempts ||
            (outcome.kind === "invalid" && outcome.connectionFailure)
        )
            throw failureFor(exchange, outcome, usage);
        await exchange.wait(
            systemOneRetryDelayMs(outcome.headers, attempt, capabilities.retry),
        );
        return run(attempt + 1, usage);
    };
    if (maxAttempts < 1)
        throw new SystemOneProviderError(
            `${exchange.providerName} retry budget was exhausted.`,
            [],
        );
    return run(1, []);
};

/** Invalid content discards this attempt's answers, while retaining its reported usage. */
const validateAttempt = <Accepted>(
    exchange: SystemOneExchange<Accepted>,
    outcome: AttemptOutcome<Accepted>,
    ledger: readonly SystemOneUsageAttempt[],
): AttemptOutcome<Accepted> => {
    if (outcome.kind !== "accepted") return outcome;
    try {
        exchange.validate?.(outcome.value, [...ledger, outcome.record]);
        return outcome;
    } catch {
        return {
            kind: "invalid",
            record: { ...outcome.record, outcome: "failed" },
            headers: outcome.headers,
        };
    }
};
