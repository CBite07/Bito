import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { resolveFeatureConfig } from "../config/features";
import { SingleFlightCache } from "../infra/cache";
import { InMemoryStorage } from "../infra/storage/memory";
import {
    DaelimDataService,
    FixtureBusProvider,
    FixtureMealProvider,
    type BusStopSchedule,
    type DailyMealMenu,
} from "../integrations/daelim";

const FIXTURES_DIR = path.join(process.cwd(), "src", "tests", "fixtures", "daelim");

test("DaelimDataService serves commands strictly from cache/storage without triggering provider calls", async () => {
    let mealFetches = 0;
    let busFetches = 0;

    const mealProvider = FixtureMealProvider.fromJsonFile(path.join(FIXTURES_DIR, "meal.json"), {
        onFetch: () => { mealFetches += 1; },
    });
    const busProvider = FixtureBusProvider.fromJsonFile(path.join(FIXTURES_DIR, "bus.json"), {
        onFetch: () => { busFetches += 1; },
    });

    const storage = new InMemoryStorage();
    const features = resolveFeatureConfig({
        configFeatures: { meal: { enabled: true }, bus: { enabled: true } },
        env: {},
    });

    const service = new DaelimDataService({
        mealProvider,
        busProvider,
        mealCache: new SingleFlightCache<DailyMealMenu>({ ttlMs: 60_000, staleTtlMs: 300_000 }),
        busCache: new SingleFlightCache<BusStopSchedule>({ ttlMs: 30_000, staleTtlMs: 180_000 }),
        storage,
        getFeatures: () => features,
    });

    // Before scheduler sync: cache-only read returns empty without calling provider!
    const beforeMeal = await service.getMealFromCache("2026-12-23");
    assert.equal(beforeMeal.status, "empty");
    assert.equal(beforeMeal.value, null);
    assert.equal(mealFetches, 0);

    // Scheduler sync populates cache + storage
    const syncedMeal = await service.syncMeal("2026-12-23");
    assert.equal(syncedMeal.status, "fresh");
    assert.equal(syncedMeal.value.corners.length, 2);
    assert.equal(mealFetches, 1);

    // Command reads from cache (provider still called only once!)
    const cachedMeal = await service.getMealFromCache("2026-12-23");
    assert.equal(cachedMeal.status, "fresh");
    assert.equal(cachedMeal.source, "cache");
    assert.equal(cachedMeal.value?.corners[0]?.name, "한식 코너");
    assert.equal(mealFetches, 1);

    // Bus sync + cache-only read
    const syncedBus = await service.syncBusSchedule("anyang-station");
    assert.equal(syncedBus.value.arrivals[0]?.routeName, "대림대 셔틀");
    assert.equal(busFetches, 1);

    const cachedBus = await service.getBusScheduleFromCache("anyang-station");
    assert.equal(cachedBus.value?.arrivals.length, 2);
    assert.equal(busFetches, 1);
});

test("DaelimDataService falls back to stale cache when Kill Switch activates or provider fails", async () => {
    let now = 1_000;
    let killMeal = false;
    let failBus = false;

    const mealProvider = FixtureMealProvider.fromJsonFile(path.join(FIXTURES_DIR, "meal.json"));
    const busProvider = FixtureBusProvider.fromJsonFile(path.join(FIXTURES_DIR, "bus.json"), {
        shouldFail: () => failBus,
    });

    const service = new DaelimDataService({
        mealProvider,
        busProvider,
        mealCache: new SingleFlightCache<DailyMealMenu>({ ttlMs: 5_000, staleTtlMs: 60_000, nowFn: () => now }),
        busCache: new SingleFlightCache<BusStopSchedule>({ ttlMs: 5_000, staleTtlMs: 60_000, nowFn: () => now }),
        storage: new InMemoryStorage({ nowFn: () => now }),
        getFeatures: () => resolveFeatureConfig({
            configFeatures: { meal: { enabled: true }, bus: { enabled: true } },
            env: { KILL_SWITCH_MEAL: killMeal ? "true" : "false" },
        }),
    });

    await service.syncMeal("2026-12-23");
    await service.syncBusSchedule("anyang-station");

    // Advance past fresh TTL and activate Kill Switch + upstream failure
    now += 10_000;
    killMeal = true;
    failBus = true;

    // Meal falls back to stale cache safely even when Kill Switch blocks upstream
    const mealFallback = await service.syncMeal("2026-12-23");
    assert.equal(mealFallback.status, "stale");
    assert.equal(mealFallback.value.localDate, "2026-12-23");

    // Bus falls back to stale cache on provider failure
    const busFallback = await service.syncBusSchedule("anyang-station");
    assert.equal(busFallback.status, "stale");
    assert.equal(busFallback.value.stopId, "anyang-station");
});
