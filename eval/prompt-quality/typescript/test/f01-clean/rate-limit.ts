export class TokenBucket {
    private tokens: number;
    private updatedAtMs: number;

    constructor(
        private readonly capacity: number,
        private readonly refillPerSecond: number,
        nowMs: number,
    ) {
        this.tokens = capacity;
        this.updatedAtMs = nowMs;
    }

    tryTake(nowMs: number): boolean {
        const elapsedSeconds = (nowMs - this.updatedAtMs) / 1000;
        this.tokens = Math.min(
            this.capacity,
            this.tokens + elapsedSeconds * this.refillPerSecond,
        );
        this.updatedAtMs = nowMs;
        if (this.tokens < 1) return false;
        this.tokens -= 1;
        return true;
    }
}

export type Request = { clientId: string; path: string };

export const handleRequest = (
    limiter: TokenBucket,
    request: Request,
    nowMs: number,
): { status: number; body: string } =>
    limiter.tryTake(nowMs)
        ? { status: 200, body: `served ${request.path}` }
        : { status: 429, body: "slow down" };
