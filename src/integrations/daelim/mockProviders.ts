import fs from "node:fs";
import type {
    BusProvider,
    BusStopSchedule,
    ConditionalRequestMeta,
    DailyMealMenu,
    MealProvider,
    ProviderFetchResult,
} from "./types";

export type FixtureProviderHooks = {
    onFetch?: (key: string, conditional?: ConditionalRequestMeta) => void;
    shouldFail?: (key: string) => boolean;
    etag?: string;
};

export class FixtureMealProvider implements MealProvider {
    public readonly adapterName = "fixture-meal";
    private readonly fixtures: Record<string, DailyMealMenu>;
    private readonly hooks: FixtureProviderHooks;

    constructor(fixtures: Record<string, DailyMealMenu>, hooks: FixtureProviderHooks = {}) {
        this.fixtures = fixtures;
        this.hooks = hooks;
    }

    static fromJsonFile(filePath: string, hooks: FixtureProviderHooks = {}): FixtureMealProvider {
        const parsed = JSON.parse(fs.readFileSync(filePath, "utf8")) as Record<string, DailyMealMenu>;
        return new FixtureMealProvider(parsed, hooks);
    }

    async fetchDailyMeal(
        localDate: string,
        conditional?: ConditionalRequestMeta,
    ): Promise<ProviderFetchResult<DailyMealMenu>> {
        this.hooks.onFetch?.(localDate, conditional);
        if (this.hooks.shouldFail?.(localDate)) {
            throw new Error(`FixtureMealProvider simulated error (${localDate})`);
        }
        const etag = this.hooks.etag ?? `"fixture-meal-${localDate}"`;
        if (conditional?.etag && conditional.etag === etag) {
            return { notModified: true, etag };
        }
        const entry = this.fixtures[localDate];
        if (!entry) {
            return {
                value: {
                    localDate,
                    operating: false,
                    sourceLabel: this.adapterName,
                    notice: "등록된 식단 픽스처가 없습니다.",
                    corners: [],
                },
                etag,
            };
        }
        return { value: structuredClone(entry), etag };
    }
}

export class FixtureBusProvider implements BusProvider {
    public readonly adapterName = "fixture-bus";
    private readonly fixtures: Record<string, BusStopSchedule>;
    private readonly hooks: FixtureProviderHooks;

    constructor(fixtures: Record<string, BusStopSchedule>, hooks: FixtureProviderHooks = {}) {
        this.fixtures = fixtures;
        this.hooks = hooks;
    }

    static fromJsonFile(filePath: string, hooks: FixtureProviderHooks = {}): FixtureBusProvider {
        const parsed = JSON.parse(fs.readFileSync(filePath, "utf8")) as Record<string, BusStopSchedule>;
        return new FixtureBusProvider(parsed, hooks);
    }

    async fetchStopSchedule(
        stopId: string,
        conditional?: ConditionalRequestMeta,
    ): Promise<ProviderFetchResult<BusStopSchedule>> {
        this.hooks.onFetch?.(stopId, conditional);
        if (this.hooks.shouldFail?.(stopId)) {
            throw new Error(`FixtureBusProvider simulated error (${stopId})`);
        }
        const etag = this.hooks.etag ?? `"fixture-bus-${stopId}"`;
        if (conditional?.etag && conditional.etag === etag) {
            return { notModified: true, etag };
        }
        const entry = this.fixtures[stopId];
        if (!entry) {
            throw new Error(`픽스처에 정류장(${stopId}) 정보가 없습니다.`);
        }
        return { value: structuredClone(entry), etag };
    }
}
