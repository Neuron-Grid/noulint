export type BackoffPolicy =
    | { kind: "constant"; delayMs: number }
    | { kind: "linear"; stepMs: number; maxMs: number }
    | { kind: "exponential"; baseMs: number; factor: number; maxMs: number };

export const delayFor = (policy: BackoffPolicy, attempt: number): number => {
    switch (policy.kind) {
        case "constant":
            return policy.delayMs;
        case "linear":
            return Math.min(policy.maxMs, policy.stepMs * attempt);
        case "exponential":
            return Math.min(
                policy.maxMs,
                policy.baseMs * policy.factor ** (attempt - 1),
            );
    }
};

export const schedule = (policy: BackoffPolicy, attempts: number): number[] =>
    Array.from({ length: attempts }, (_, index) => delayFor(policy, index + 1));

export const totalWaitMs = (policy: BackoffPolicy, attempts: number): number =>
    schedule(policy, attempts).reduce((sum, delay) => sum + delay, 0);
