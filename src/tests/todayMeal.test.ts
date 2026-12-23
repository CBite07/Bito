import assert from "node:assert/strict";
import test from "node:test";
import { resolveBrandConfig } from "../config/brand";
import { resolveFeatureConfig } from "../config/features";
import { SingleFlightCache } from "../infra/cache";
import { SafeHttpClient, type FetchLike } from "../infra/http/safe-client";
import { AppScheduler } from "../infra/scheduler";
import { InMemoryStorage } from "../infra/storage/memory";
import {
    HtmlTodayMealParser,
    HttpMealProvider,
    MealStructureChangedError,
} from "../integrations/daelim/mealParser";
import type { DailyMealMenu } from "../integrations/daelim/types";
import { buildTodayMealEmbed, TodayMealService } from "../features/todayMeal";

const VALID_MEAL_HTML = `
<html>
  <body>
    <section data-meal-section="today-menu" data-meal-date="2026-12-23">
      <div class="today-menu-title">오늘의 메뉴</div>
      <ul class="today-menu-items">
        <li>뚝배기 돼지김치찌개</li>
        <li>계란말이</li>
        <li>시금치나물</li>
        <li>배추김치</li>
      </ul>
    </section>
  </body>
</html>
`;

const BROKEN_STRUCTURE_HTML = `
<html><body><div class="new-redesign-layout">공지사항만 있음</div></body></html>
`;

test("100 concurrent meal requests coalesce into a single upstream fetch via Single-Flight and command reads hit cache only", async () => {
    let upstreamCalls = 0;
    const fetchFn: FetchLike = async () => {
        upstreamCalls += 1;
        await new Promise((resolve) => setTimeout(resolve, 15));
        return new Response(VALID_MEAL_HTML, {
            status: 200,
            headers: { "content-type": "text/html; charset=utf-8", etag: '"meal-2026-12-23"' },
        });
    };

    const httpClient = new SafeHttpClient({
        userAgent: "BitoBot/2.0 (+https://github.com/CBite07/Bito)",
        minIntervalMs: 0,
        timeoutMs: 5_000,
        maxRetries: 1,
        fetchFn,
    });
    const provider = new HttpMealProvider({
        endpointUrl: "https://fixture.local/today-menu",
        httpClient,
        parser: new HtmlTodayMealParser(),
    });

    const service = new TodayMealService({
        provider,
        cache: new SingleFlightCache<DailyMealMenu>({ ttlMs: 6 * 60 * 60 * 1000, staleTtlMs: 24 * 60 * 60 * 1000 }),
        storage: new InMemoryStorage(),
        getFeatures: () => resolveFeatureConfig({ configFeatures: { meal: { enabled: true } }, env: {} }),
    });

    // 100 concurrent sync/cache calls coalesce into exactly 1 upstream fetch
    const syncResults = await Promise.all(
        Array.from({ length: 100 }, () => service.syncTodayMeal("2026-12-23")),
    );
    assert.equal(upstreamCalls, 1);
    assert.equal(syncResults.every((r) => r.status === "fresh" && r.value.corners[0]?.items[0] === "뚝배기 돼지김치찌개"), true);

    // 100 concurrent user command reads never hit upstream
    const userReads = await Promise.all(
        Array.from({ length: 100 }, () => service.getTodayMealForCommand("2026-12-23")),
    );
    assert.equal(upstreamCalls, 1);
    assert.equal(userReads.every((r) => r.status === "fresh" && r.value?.localDate === "2026-12-23"), true);
});

test("upstream 5xx, timeout, and HTML structure changes trip circuit breaker, alert admin, and preserve previous valid cache", async () => {
    let now = 10_000;
    let mode: "ok" | "broken_html" | "500" = "ok";
    const adminAlerts: string[] = [];

    const httpClient = new SafeHttpClient({
        userAgent: "BitoBot/2.0 (+https://github.com/CBite07/Bito)",
        minIntervalMs: 0,
        timeoutMs: 2_000,
        maxRetries: 0,
        failureThreshold: 2,
        circuitCooldownMs: 60_000,
        nowFn: () => now,
        sleepFn: async () => undefined,
        fetchFn: async () => {
            if (mode === "ok") {
                return new Response(VALID_MEAL_HTML, { status: 200 });
            }
            if (mode === "broken_html") {
                return new Response(BROKEN_STRUCTURE_HTML, { status: 200 });
            }
            return new Response("Internal Server Error", { status: 500 });
        },
    });

    const parser = new HtmlTodayMealParser();
    assert.throws(() => parser.parse(BROKEN_STRUCTURE_HTML, "2026-12-23"), MealStructureChangedError);

    const provider = new HttpMealProvider({
        endpointUrl: "https://fixture.local/today-menu",
        httpClient,
        parser,
    });
    const service = new TodayMealService({
        provider,
        cache: new SingleFlightCache<DailyMealMenu>({ ttlMs: 5_000, staleTtlMs: 300_000, nowFn: () => now }),
        storage: new InMemoryStorage({ nowFn: () => now }),
        getFeatures: () => resolveFeatureConfig({ configFeatures: { meal: { enabled: true } }, env: {} }),
        onAdminAlert: async (title, detail) => {
            adminAlerts.push(`${title}: ${detail}`);
        },
    });

    // Initial valid fetch populates cache
    const initial = await service.syncTodayMeal("2026-12-23");
    assert.equal(initial.status, "fresh");
    assert.equal(initial.value.corners[0]?.items.includes("뚝배기 돼지김치찌개"), true);

    // Advance past fresh TTL, HTML structure changes -> MUST NOT overwrite cache!
    now += 10_000;
    mode = "broken_html";
    const afterBrokenHtml = await service.syncTodayMeal("2026-12-23");
    assert.equal(afterBrokenHtml.status, "stale");
    assert.equal(afterBrokenHtml.value.corners[0]?.items.includes("뚝배기 돼지김치찌개"), true);
    assert.equal(adminAlerts.length, 1);
    assert.match(adminAlerts[0], /구조|파싱|학식/);

    // Advance past fresh TTL, upstream 500 twice -> circuit breaker opens, valid cache still preserved
    mode = "500";
    now += 10_000;
    const afterFirst500 = await service.syncTodayMeal("2026-12-23");
    assert.equal(afterFirst500.status, "stale");
    now += 10_000;
    const afterSecond500 = await service.syncTodayMeal("2026-12-23");
    assert.equal(afterSecond500.status, "stale");
    assert.equal(httpClient.getCircuitState(), "OPEN");
    assert.equal(afterSecond500.value.corners[0]?.items.includes("뚝배기 돼지김치찌개"), true);

    // Embed clearly marks stale update time and uses brand identity
    const brand = resolveBrandConfig({ configBrand: { name: "대웅이" }, env: {} });
    const staleEmbed = buildTodayMealEmbed({
        localDate: "2026-12-23",
        readResult: {
            value: afterSecond500.value,
            status: "stale",
            fetchedAt: afterSecond500.fetchedAt,
            source: "cache",
        },
        brand,
    }).toJSON();
    assert.match(staleEmbed.title ?? "", /오늘의 메뉴/);
    assert.match(staleEmbed.description ?? "", /직전 정상|갱신/);
    assert.match(staleEmbed.footer?.text ?? "", /비공식/);
});

test("TodayMealService registers 1-2 daily Asia/Seoul scheduler jobs with random jitter", async () => {
    const scheduler = new AppScheduler();
    const sleeps: number[] = [];
    const httpClient = new SafeHttpClient({
        userAgent: "BitoBot/2.0 (+https://github.com/CBite07/Bito)",
        minIntervalMs: 0,
        fetchFn: async () => new Response(VALID_MEAL_HTML, { status: 200 }),
    });
    const service = new TodayMealService({
        provider: new HttpMealProvider({
            endpointUrl: "https://fixture.local/today-menu",
            httpClient,
            parser: new HtmlTodayMealParser(),
        }),
        cache: new SingleFlightCache<DailyMealMenu>({ ttlMs: 60_000, staleTtlMs: 300_000 }),
        storage: new InMemoryStorage(),
        getFeatures: () => resolveFeatureConfig({ configFeatures: { meal: { enabled: true } }, env: {} }),
        sleepFn: async (ms) => { sleeps.push(ms); },
        randomFn: () => 0.5,
    });

    service.registerScheduledSyncs(scheduler, {
        schedules: ["0 7 * * *", "30 10 * * *"],
        jitterMaxMs: 10_000,
    });

    const jobs = scheduler.listJobSnapshots();
    assert.equal(jobs.length, 2);

    const outcome = await scheduler.triggerNow("meal-sync-1");
    assert.equal(outcome.succeeded, true);
    assert.deepEqual(sleeps, [5_000]);

    await scheduler.stopAll();
});
