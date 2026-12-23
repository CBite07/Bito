import { assertFeatureActive, type FeatureConfig } from "../../config/features";
import type { CacheFetchOutcome, SingleFlightCache } from "../../infra/cache";
import { getLogger, type Logger } from "../../infra/logger";
import type { StoragePort } from "../../infra/storage";
import type {
    BusProvider,
    BusStopSchedule,
    CachedReadResult,
    DailyMealMenu,
    MealProvider,
} from "./types";

type PersistedSnapshot<T> = {
    value: T;
    fetchedAt: number;
};

export type DaelimDataServiceOptions = {
    mealProvider: MealProvider;
    busProvider: BusProvider;
    mealCache: SingleFlightCache<DailyMealMenu>;
    busCache: SingleFlightCache<BusStopSchedule>;
    storage: StoragePort;
    getFeatures: () => FeatureConfig;
    storageSnapshotTtlMs?: number;
    logger?: Logger;
};

/**
 * P0 대림대학교 서버 보호 경계 서비스:
 * - 명령어·DM·알림은 반드시 get*FromCache()로 캐시/스토리지만 읽는다.
 * - 외부 어댑터 호출은 단일 스케줄러가 sync*()를 통해서만 수행한다.
 */
export class DaelimDataService {
    private readonly mealProvider: MealProvider;
    private readonly busProvider: BusProvider;
    private readonly mealCache: SingleFlightCache<DailyMealMenu>;
    private readonly busCache: SingleFlightCache<BusStopSchedule>;
    private readonly storage: StoragePort;
    private readonly getFeatures: () => FeatureConfig;
    private readonly storageSnapshotTtlMs: number;
    private readonly logger: Logger;

    constructor(options: DaelimDataServiceOptions) {
        this.mealProvider = options.mealProvider;
        this.busProvider = options.busProvider;
        this.mealCache = options.mealCache;
        this.busCache = options.busCache;
        this.storage = options.storage;
        this.getFeatures = options.getFeatures;
        this.storageSnapshotTtlMs = options.storageSnapshotTtlMs ?? 24 * 60 * 60 * 1000;
        this.logger = options.logger ?? getLogger("integrations:daelim");
    }

    async getMealFromCache(localDate: string): Promise<CachedReadResult<DailyMealMenu>> {
        const key = this.mealKey(localDate);
        const cached = this.mealCache.peek(key);
        if (cached) {
            return {
                value: cached.value,
                status: cached.status,
                fetchedAt: cached.fetchedAt,
                source: "cache",
            };
        }
        const persisted = await this.storage.kv.get<PersistedSnapshot<DailyMealMenu>>(key);
        if (persisted) {
            return {
                value: persisted.value,
                status: "stale",
                fetchedAt: persisted.fetchedAt,
                source: "storage",
            };
        }
        return { value: null, status: "empty", fetchedAt: null, source: "none" };
    }

    async getBusScheduleFromCache(stopId: string): Promise<CachedReadResult<BusStopSchedule>> {
        const key = this.busKey(stopId);
        const cached = this.busCache.peek(key);
        if (cached) {
            return {
                value: cached.value,
                status: cached.status,
                fetchedAt: cached.fetchedAt,
                source: "cache",
            };
        }
        const persisted = await this.storage.kv.get<PersistedSnapshot<BusStopSchedule>>(key);
        if (persisted) {
            return {
                value: persisted.value,
                status: "stale",
                fetchedAt: persisted.fetchedAt,
                source: "storage",
            };
        }
        return { value: null, status: "empty", fetchedAt: null, source: "none" };
    }

    /** 단일 스케줄러 전용 학식 동기화 (Kill Switch + Single-Flight + Stale 폴백) */
    async syncMeal(localDate: string): Promise<CacheFetchOutcome<DailyMealMenu>> {
        const key = this.mealKey(localDate);
        const outcome = await this.mealCache.getOrFetch(key, async (meta) => {
            assertFeatureActive(this.getFeatures(), "meal");
            return this.mealProvider.fetchDailyMeal(localDate, {
                etag: meta.etag,
                lastModified: meta.lastModified,
            });
        });

        if (outcome.status === "fresh" || outcome.status === "revalidated") {
            await this.storage.kv.set<PersistedSnapshot<DailyMealMenu>>(
                key,
                { value: outcome.value, fetchedAt: outcome.fetchedAt },
                this.storageSnapshotTtlMs,
            );
        } else {
            this.logger.warn("학식 동기화 실패로 직전 정상 캐시(Stale) 폴백 사용", {
                localDate,
                adapter: this.mealProvider.adapterName,
                error: outcome.error,
            });
        }

        return outcome;
    }

    /** 단일 스케줄러 전용 버스 정보 동기화 (Kill Switch + Single-Flight + Stale 폴백) */
    async syncBusSchedule(stopId: string): Promise<CacheFetchOutcome<BusStopSchedule>> {
        const key = this.busKey(stopId);
        const outcome = await this.busCache.getOrFetch(key, async (meta) => {
            assertFeatureActive(this.getFeatures(), "bus");
            return this.busProvider.fetchStopSchedule(stopId, {
                etag: meta.etag,
                lastModified: meta.lastModified,
            });
        });

        if (outcome.status === "fresh" || outcome.status === "revalidated") {
            await this.storage.kv.set<PersistedSnapshot<BusStopSchedule>>(
                key,
                { value: outcome.value, fetchedAt: outcome.fetchedAt },
                this.storageSnapshotTtlMs,
            );
        } else {
            this.logger.warn("버스 동기화 실패로 직전 정상 캐시(Stale) 폴백 사용", {
                stopId,
                adapter: this.busProvider.adapterName,
                error: outcome.error,
            });
        }

        return outcome;
    }

    private mealKey(localDate: string): string {
        return `daelim:meal:${localDate}`;
    }

    private busKey(stopId: string): string {
        return `daelim:bus:${stopId}`;
    }
}
