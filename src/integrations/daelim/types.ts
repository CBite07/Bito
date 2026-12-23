export type ConditionalRequestMeta = {
    etag?: string;
    lastModified?: string;
};

export type ProviderFetchResult<T> =
    | { notModified: true; etag?: string; lastModified?: string }
    | { notModified?: false; value: T; etag?: string; lastModified?: string };

export type MealCorner = {
    name: string;
    items: string[];
};

export type DailyMealMenu = {
    localDate: string;
    operating: boolean;
    sourceLabel: string;
    notice?: string;
    corners: MealCorner[];
};

export type BusArrivalEntry = {
    routeName: string;
    etaMinutes: number | null;
    remainingStops?: number;
    status: "approaching" | "running" | "waiting" | "ended";
};

export type BusStopSchedule = {
    stopId: string;
    stopName: string;
    updatedAt: string;
    arrivals: BusArrivalEntry[];
};

export type NoticeSummary = {
    id: string;
    title: string;
    publishedAt: string;
    url?: string;
};

/**
 * Phase 2 대림대 학식 어댑터 인터페이스.
 * 구현체는 반드시 SafeHttpClient를 사용하고, 구현 전 robots.txt 및 이용약관을 사전 확인해야 한다.
 */
export interface MealProvider {
    readonly adapterName: string;
    fetchDailyMeal(
        localDate: string,
        conditional?: ConditionalRequestMeta,
    ): Promise<ProviderFetchResult<DailyMealMenu>>;
}

/**
 * Phase 2 통학/셔틀 버스 어댑터 인터페이스.
 */
export interface BusProvider {
    readonly adapterName: string;
    fetchStopSchedule(
        stopId: string,
        conditional?: ConditionalRequestMeta,
    ): Promise<ProviderFetchResult<BusStopSchedule>>;
}

/**
 * Phase 2 학교 공지 어댑터 확장 포인트.
 */
export interface NoticeProvider {
    readonly adapterName: string;
    fetchRecentNotices(
        limit: number,
        conditional?: ConditionalRequestMeta,
    ): Promise<ProviderFetchResult<NoticeSummary[]>>;
}

export type CachedReadResult<T> = {
    value: T | null;
    status: "fresh" | "revalidated" | "stale" | "empty";
    fetchedAt: number | null;
    source: "cache" | "storage" | "none";
};
