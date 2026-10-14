import { deepFreeze } from "@/src/review/immutable.ts";
import type { ReviewUsageObservation } from "@/src/type/review/response.ts";

/** An operational failure retaining only sanitized usage, never request/response bodies. */
export class ProviderUsageError extends Error {
    readonly usage: readonly ReviewUsageObservation[];

    constructor(
        message: string,
        usage: readonly ReviewUsageObservation[] = [],
    ) {
        super(message);
        this.name = "ProviderUsageError";
        this.usage = deepFreeze(structuredClone(usage));
        Object.defineProperty(this, "usage", {
            writable: false,
            configurable: false,
        });
    }
}

/** A provider rejected the input as too large; workflows may split without truncating. */
export class InputLimitError extends ProviderUsageError {
    constructor(
        usage: readonly ReviewUsageObservation[] = [],
        message = "Review input exceeds the provider token limit.",
    ) {
        super(message, usage);
        this.name = "InputLimitError";
    }
}

/** A request body was rejected as too large; this does not imply a token limit. */
export class RequestBodyLimitError extends ProviderUsageError {
    constructor(
        message = "Review request body exceeds the provider size limit.",
        usage: readonly ReviewUsageObservation[] = [],
    ) {
        super(message, usage);
        this.name = "RequestBodyLimitError";
    }
}
