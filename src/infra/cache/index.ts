export type CacheStatus = "fresh" | "revalidated" | "stale";

export type CacheLoadMeta = {
    etag?: string;
    lastModified?: string;
    hasStaleValue: boolean;
};

export type CacheLoadResult<T> =
    | { notModified: true; etag?: string; lastModified?: string }
    | { notModified?: false; value: T; etag?: string; lastModified?: string };

export type CacheFetchOutcome<T> = {
    value: T;
    status: CacheStatus;
    fetchedAt: number;
    expiresAt: number;
    etag?: string;
    lastModified?: string;
    error?: Error;
};

type StoredEntry<T> = {
    value: T;
    fetchedAt: number;
    expiresAt: number;
    staleUntil: number;
    etag?: string;
    lastModified?: string;
};

export type SingleFlightCacheOptions = {
    /** 정상(Fresh) 캐시 유효 시간 (ms) */
    ttlMs: number;
    /** 장애 시 폴백 가능한 직전 정상 캐시(Stale) 보관 시간 (ms) */
    staleTtlMs: number;
    /** 메모리 상한 (엔트리 수). 기본 500 */
    maxEntries?: number;
    nowFn?: () => number;
};

export class SingleFlightCache<T> {
    private readonly ttlMs: number;
    private readonly staleTtlMs: number;
    private readonly maxEntries: number;
    private readonly nowFn: () => number;
    private readonly entries = new Map<string, StoredEntry<T>>();
    private readonly inflight = new Map<string, Promise<CacheFetchOutcome<T>>>();

    constructor(options: SingleFlightCacheOptions) {
        if (options.ttlMs < 0 || !Number.isFinite(options.ttlMs)) {
            throw new Error("ttlMs must be >= 0");
        }
        if (options.staleTtlMs < options.ttlMs || !Number.isFinite(options.staleTtlMs)) {
            throw new Error("staleTtlMs must be >= ttlMs");
        }
        this.ttlMs = options.ttlMs;
        this.staleTtlMs = options.staleTtlMs;
        this.maxEntries = Math.max(1, options.maxEntries ?? 500);
        this.nowFn = options.nowFn ?? (() => Date.now());
    }

    /** 명령어·DM·알림이 외부 호출 없이 캐시만 조회할 때 사용 */
    peek(key: string): CacheFetchOutcome<T> | null {
        const now = this.nowFn();
        const existing = this.entries.get(key);
        if (!existing) return null;
        if (now <= existing.expiresAt) {
            return {
                value: existing.value,
                status: "fresh",
                fetchedAt: existing.fetchedAt,
                expiresAt: existing.expiresAt,
                etag: existing.etag,
                lastModified: existing.lastModified,
            };
        }
        if (now <= existing.staleUntil) {
            return {
                value: existing.value,
                status: "stale",
                fetchedAt: existing.fetchedAt,
                expiresAt: existing.expiresAt,
                etag: existing.etag,
                lastModified: existing.lastModified,
            };
        }
        this.entries.delete(key);
        return null;
    }

    set(key: string, value: T, meta: { etag?: string; lastModified?: string } = {}): CacheFetchOutcome<T> {
        const now = this.nowFn();
        const entry: StoredEntry<T> = {
            value,
            fetchedAt: now,
            expiresAt: now + this.ttlMs,
            staleUntil: now + this.staleTtlMs,
            etag: meta.etag,
            lastModified: meta.lastModified,
        };
        this.putEntry(key, entry);
        return {
            value: entry.value,
            status: "fresh",
            fetchedAt: entry.fetchedAt,
            expiresAt: entry.expiresAt,
            etag: entry.etag,
            lastModified: entry.lastModified,
        };
    }

    /** 단일 스케줄러/갱신 계층에서 Single-Flight + Stale 폴백으로 조회 */
    async getOrFetch(
        key: string,
        loader: (meta: CacheLoadMeta) => Promise<CacheLoadResult<T>>,
    ): Promise<CacheFetchOutcome<T>> {
        const now = this.nowFn();
        const existing = this.entries.get(key);
        if (existing && now <= existing.expiresAt) {
            return {
                value: existing.value,
                status: "fresh",
                fetchedAt: existing.fetchedAt,
                expiresAt: existing.expiresAt,
                etag: existing.etag,
                lastModified: existing.lastModified,
            };
        }

        const pending = this.inflight.get(key);
        if (pending) {
            return pending;
        }

        const hasValidStale = !!existing && now <= existing.staleUntil;
        const promise = this.runLoad(key, existing && hasValidStale ? existing : undefined, loader);
        this.inflight.set(key, promise);
        try {
            return await promise;
        } finally {
            this.inflight.delete(key);
        }
    }

    invalidate(key: string): void {
        this.entries.delete(key);
    }

    clear(): void {
        this.entries.clear();
    }

    size(): number {
        return this.entries.size;
    }

    private async runLoad(
        key: string,
        staleEntry: StoredEntry<T> | undefined,
        loader: (meta: CacheLoadMeta) => Promise<CacheLoadResult<T>>,
    ): Promise<CacheFetchOutcome<T>> {
        try {
            const loaded = await loader({
                etag: staleEntry?.etag,
                lastModified: staleEntry?.lastModified,
                hasStaleValue: !!staleEntry,
            });
            const now = this.nowFn();

            if (loaded.notModified) {
                if (!staleEntry) {
                    throw new Error(`304 Not Modified 응답을 받았지만 캐시 키(${key})에 기존 값이 없습니다.`);
                }
                const refreshed: StoredEntry<T> = {
                    value: staleEntry.value,
                    fetchedAt: now,
                    expiresAt: now + this.ttlMs,
                    staleUntil: now + this.staleTtlMs,
                    etag: loaded.etag ?? staleEntry.etag,
                    lastModified: loaded.lastModified ?? staleEntry.lastModified,
                };
                this.putEntry(key, refreshed);
                return {
                    value: refreshed.value,
                    status: "revalidated",
                    fetchedAt: refreshed.fetchedAt,
                    expiresAt: refreshed.expiresAt,
                    etag: refreshed.etag,
                    lastModified: refreshed.lastModified,
                };
            }

            const fresh: StoredEntry<T> = {
                value: loaded.value,
                fetchedAt: now,
                expiresAt: now + this.ttlMs,
                staleUntil: now + this.staleTtlMs,
                etag: loaded.etag,
                lastModified: loaded.lastModified,
            };
            this.putEntry(key, fresh);
            return {
                value: fresh.value,
                status: "fresh",
                fetchedAt: fresh.fetchedAt,
                expiresAt: fresh.expiresAt,
                etag: fresh.etag,
                lastModified: fresh.lastModified,
            };
        } catch (error) {
            const now = this.nowFn();
            if (staleEntry && now <= staleEntry.staleUntil) {
                return {
                    value: staleEntry.value,
                    status: "stale",
                    fetchedAt: staleEntry.fetchedAt,
                    expiresAt: staleEntry.expiresAt,
                    etag: staleEntry.etag,
                    lastModified: staleEntry.lastModified,
                    error: error instanceof Error ? error : new Error(String(error)),
                };
            }
            throw error;
        }
    }

    private putEntry(key: string, entry: StoredEntry<T>): void {
        if (this.entries.has(key)) {
            this.entries.delete(key);
        } else if (this.entries.size >= this.maxEntries) {
            const oldestKey = this.entries.keys().next().value;
            if (oldestKey !== undefined) {
                this.entries.delete(oldestKey);
            }
        }
        this.entries.set(key, entry);
    }
}
