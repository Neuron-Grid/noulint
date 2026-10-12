import type { SystemOneUsageAttempt } from "@/src/type/review/system-one.ts";

export class SystemOneProviderError extends Error {
    readonly usage: readonly SystemOneUsageAttempt[];

    constructor(message: string, usage: readonly SystemOneUsageAttempt[]) {
        super(message);
        this.name = "SystemOneProviderError";
        this.usage = usage;
    }
}

export class SystemOneInputLimitError extends SystemOneProviderError {
    constructor(message: string, usage: readonly SystemOneUsageAttempt[]) {
        super(message, usage);
        this.name = "SystemOneInputLimitError";
    }
}

export class SystemOneReadinessError extends Error {
    constructor(message: string) {
        super(message);
        this.name = "SystemOneReadinessError";
    }
}
