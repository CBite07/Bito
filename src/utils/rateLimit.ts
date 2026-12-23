export type RateLimitOptions = {
    maxRequests: number;
    windowMs: number;
    maxKeys?: number;
    nowFn?: () => number;
};

export type RateLimitDecision = {
    allowed: boolean;
    remaining: number;
    retryAfterMs: number;
};

export class SlidingWindowRateLimiter {
    private readonly maxRequests: number;
    private readonly windowMs: number;
    private readonly maxKeys: number;
    private readonly nowFn: () => number;
    private readonly buckets = new Map<string, number[]>();

    constructor(options: RateLimitOptions) {
        if (options.maxRequests < 1 || !Number.isFinite(options.maxRequests)) {
            throw new Error("maxRequests must be >= 1");
        }
        if (options.windowMs < 1 || !Number.isFinite(options.windowMs)) {
            throw new Error("windowMs must be >= 1");
        }
        this.maxRequests = Math.floor(options.maxRequests);
        this.windowMs = Math.floor(options.windowMs);
        this.maxKeys = options.maxKeys ?? 10_000;
        this.nowFn = options.nowFn ?? (() => Date.now());
    }

    consume(key: string): RateLimitDecision {
        const now = this.nowFn();
        const cutoff = now - this.windowMs;
        const timestamps = (this.buckets.get(key) ?? []).filter((ts) => ts > cutoff);

        if (timestamps.length >= this.maxRequests) {
            const oldest = timestamps[0];
            this.buckets.set(key, timestamps);
            return {
                allowed: false,
                remaining: 0,
                retryAfterMs: Math.max(1, oldest + this.windowMs - now),
            };
        }

        timestamps.push(now);
        this.buckets.set(key, timestamps);

        if (this.buckets.size > this.maxKeys) {
            this.sweep(now);
        }

        return {
            allowed: true,
            remaining: Math.max(0, this.maxRequests - timestamps.length),
            retryAfterMs: 0,
        };
    }

    sweep(now = this.nowFn()): void {
        const cutoff = now - this.windowMs;
        for (const [key, timestamps] of this.buckets.entries()) {
            const active = timestamps.filter((ts) => ts > cutoff);
            if (active.length === 0) {
                this.buckets.delete(key);
            } else {
                this.buckets.set(key, active);
            }
        }
    }

    size(): number {
        return this.buckets.size;
    }
}
