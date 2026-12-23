import { EmbedBuilder } from "discord.js";
import { formatBrandFooter, hexToColorInt, type BrandConfig } from "../config/brand";
import { assertFeatureActive, type FeatureConfig } from "../config/features";
import type { CacheFetchOutcome, SingleFlightCache } from "../infra/cache";
import { getLogger, type Logger } from "../infra/logger";
import type { AppScheduler } from "../infra/scheduler";
import type { StoragePort } from "../infra/storage";
import { MealStructureChangedError } from "../integrations/daelim/mealParser";
import type { CachedReadResult, DailyMealMenu, MealProvider } from "../integrations/daelim/types";
import { formatLocalDate } from "../utils/time";

type PersistedMealSnapshot = {
    value: DailyMealMenu;
    fetchedAt: number;
};

export type TodayMealServiceOptions = {
    provider: MealProvider;
    cache: SingleFlightCache<DailyMealMenu>;
    storage: StoragePort;
    getFeatures: () => FeatureConfig;
    onAdminAlert?: (title: string, detail: string) => Promise<void> | void;
    sleepFn?: (ms: number) => Promise<void>;
    randomFn?: () => number;
    logger?: Logger;
    storageSnapshotTtlMs?: number;
};

const DEFAULT_MEAL_SCHEDULES = ["0 7 * * *", "30 10 * * *"];

function defaultSleep(ms: number): Promise<void> {
    return new Promise((resolve) => {
        const timer = setTimeout(resolve, ms);
        timer.unref?.();
    });
}

function selectTodayMenuOnly(menu: DailyMealMenu): DailyMealMenu {
    const todayCorners = menu.corners.filter((corner) => /오늘의\s*메뉴/i.test(corner.name));
    if (todayCorners.length > 0) {
        return { ...menu, corners: todayCorners };
    }
    // 픽스처/단일 코너 응답은 첫 번째 코너만 '오늘의 메뉴'로 제한해 불필요한 부가 정보를 제외
    return {
        ...menu,
        corners: menu.corners.slice(0, 1).map((corner) => ({
            name: "오늘의 메뉴",
            items: corner.items,
        })),
    };
}

export class TodayMealService {
    private readonly provider: MealProvider;
    private readonly cache: SingleFlightCache<DailyMealMenu>;
    private readonly storage: StoragePort;
    private readonly getFeatures: () => FeatureConfig;
    private readonly onAdminAlert?: (title: string, detail: string) => Promise<void> | void;
    private readonly sleepFn: (ms: number) => Promise<void>;
    private readonly randomFn: () => number;
    private readonly logger: Logger;
    private readonly storageSnapshotTtlMs: number;

    constructor(options: TodayMealServiceOptions) {
        this.provider = options.provider;
        this.cache = options.cache;
        this.storage = options.storage;
        this.getFeatures = options.getFeatures;
        this.onAdminAlert = options.onAdminAlert;
        this.sleepFn = options.sleepFn ?? defaultSleep;
        this.randomFn = options.randomFn ?? (() => Math.random());
        this.logger = options.logger ?? getLogger("meal");
        this.storageSnapshotTtlMs = options.storageSnapshotTtlMs ?? 48 * 60 * 60 * 1000;
    }

    /**
     * P0: 사용자 명령어/버튼 조회 및 알림 발송은 캐시/DB 스냅샷만 읽는다.
     * 외부 학교 서버로 직접 HTTP 요청을 절대 보내지 않는다.
     */
    async getTodayMealForCommand(localDate = formatLocalDate()): Promise<CachedReadResult<DailyMealMenu>> {
        const key = this.cacheKey(localDate);
        const cached = this.cache.peek(key);
        if (cached) {
            return {
                value: selectTodayMenuOnly(cached.value),
                status: cached.status,
                fetchedAt: cached.fetchedAt,
                source: "cache",
            };
        }

        const persisted = await this.storage.kv.get<PersistedMealSnapshot>(key);
        if (persisted) {
            return {
                value: selectTodayMenuOnly(persisted.value),
                status: "stale",
                fetchedAt: persisted.fetchedAt,
                source: "storage",
            };
        }

        return { value: null, status: "empty", fetchedAt: null, source: "none" };
    }

    /**
     * 단일 스케줄러 전용 수집 경로:
     * - SingleFlightCache로 동시 요청 병합
     * - 파싱/구조 변경/서버 5xx/타임아웃 시 기존 정상 캐시를 덮어쓰지 않고 Stale 폴백 + 관리자 경보
     */
    async syncTodayMeal(localDate = formatLocalDate()): Promise<CacheFetchOutcome<DailyMealMenu>> {
        const key = this.cacheKey(localDate);
        try {
            const outcome = await this.cache.getOrFetch(key, async (meta) => {
                assertFeatureActive(this.getFeatures(), "meal");
                const fetched = await this.provider.fetchDailyMeal(localDate, {
                    etag: meta.etag,
                    lastModified: meta.lastModified,
                });
                if (fetched.notModified) return fetched;
                return {
                    ...fetched,
                    value: selectTodayMenuOnly(fetched.value),
                };
            });

            if (outcome.status === "fresh" || outcome.status === "revalidated") {
                await this.storage.kv.set<PersistedMealSnapshot>(
                    key,
                    { value: outcome.value, fetchedAt: outcome.fetchedAt },
                    this.storageSnapshotTtlMs,
                );
            } else if (outcome.error) {
                await this.notifyFailure(localDate, outcome.error, true);
            }

            return outcome;
        } catch (error) {
            await this.notifyFailure(localDate, error, false);
            throw error;
        }
    }

    /** 하루 1~2회(Asia/Seoul) + 랜덤 지터로 단일 스케줄러에 수집 잡 등록 */
    registerScheduledSyncs(
        scheduler: AppScheduler,
        options: { schedules?: string[]; jitterMaxMs?: number } = {},
    ): void {
        const schedules = (options.schedules && options.schedules.length > 0
            ? options.schedules
            : DEFAULT_MEAL_SCHEDULES).slice(0, 2);
        const jitterMaxMs = Math.max(0, options.jitterMaxMs ?? 120_000);

        schedules.forEach((schedule, index) => {
            scheduler.registerCron({
                name: `meal-sync-${index + 1}`,
                schedule,
                run: async () => {
                    const features = this.getFeatures();
                    if (!features.meal.enabled || features.meal.killSwitch) {
                        this.logger.info("Kill Switch 또는 비활성 설정으로 학식 스케줄 수집 스킵", {
                            enabled: features.meal.enabled,
                            killSwitch: features.meal.killSwitch,
                        });
                        return;
                    }
                    if (jitterMaxMs > 0) {
                        const delayMs = Math.floor(this.randomFn() * jitterMaxMs);
                        if (delayMs > 0) {
                            await this.sleepFn(delayMs);
                        }
                    }
                    // 지터 대기 도중 Kill Switch가 발동되었을 수 있으므로 재확인
                    const rechecked = this.getFeatures();
                    if (!rechecked.meal.enabled || rechecked.meal.killSwitch) {
                        this.logger.info("지터 대기 후 Kill Switch 감지 — 학식 수집 중단");
                        return;
                    }
                    await this.syncTodayMeal(formatLocalDate());
                },
            });
        });
    }

    private cacheKey(localDate: string): string {
        return `daelim:today-meal:${localDate}`;
    }

    private async notifyFailure(localDate: string, error: unknown, hasStaleFallback: boolean): Promise<void> {
        const isStructureChange = error instanceof MealStructureChangedError;
        const title = isStructureChange
            ? "학식('오늘의 메뉴') HTML 구조 변경 감지"
            : "학식('오늘의 메뉴') 수집 실패";
        const detail = `${localDate} · 어댑터=${this.provider.adapterName} · 폴백=${hasStaleFallback ? "직전 정상 캐시 유지" : "캐시 없음"} · 사유=${error instanceof Error ? error.message : String(error)}`;
        this.logger.warn(title, { localDate, hasStaleFallback, error });
        try {
            await this.onAdminAlert?.(title, detail);
        } catch (alertErr) {
            this.logger.error("학식 관리자 경보 전송 실패", { error: alertErr });
        }
    }
}

function formatKstTimestamp(epochMs: number): string {
    return new Intl.DateTimeFormat("ko-KR", {
        timeZone: "Asia/Seoul",
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
        hour12: false,
    }).format(new Date(epochMs));
}

export function buildTodayMealEmbed(params: {
    localDate: string;
    readResult: CachedReadResult<DailyMealMenu>;
    brand: BrandConfig;
    infoPageUrl?: string;
}): EmbedBuilder {
    const { localDate, readResult, brand, infoPageUrl } = params;
    const footerBase = readResult.fetchedAt
        ? `기준일 ${localDate} · 마지막 갱신 ${formatKstTimestamp(readResult.fetchedAt)} KST`
        : `기준일 ${localDate}`;
    const footer = formatBrandFooter(brand, footerBase);

    if (readResult.status === "empty" || !readResult.value) {
        const embed = new EmbedBuilder()
            .setColor(hexToColorInt(brand.colors.neutral))
            .setTitle(`🍽️ 오늘의 메뉴 (${localDate})`)
            .setDescription(
                "아직 오늘의 메뉴 정보를 불러오지 못했습니다.\n" +
                "학교 식단 데이터 갱신 전이거나 일시적 오류가 발생했을 수 있습니다." +
                (infoPageUrl ? `\n\n🔗 [식당 이용안내 페이지 확인](${infoPageUrl})` : ""),
            )
            .setTimestamp();
        if (footer) embed.setFooter({ text: footer });
        return embed;
    }

    const menu = readResult.value;
    if (!menu.operating || menu.corners.length === 0) {
        const embed = new EmbedBuilder()
            .setColor(hexToColorInt(brand.colors.neutral))
            .setTitle(`🍽️ 오늘의 메뉴 (${localDate})`)
            .setDescription(
                `오늘은 **오늘의 메뉴** 코너가 운영되지 않습니다.\n${menu.notice ?? "주말·공휴일·방학 또는 식당 사정으로 휴무일 수 있습니다."}`,
            )
            .setTimestamp();
        if (footer) embed.setFooter({ text: footer });
        return embed;
    }

    const corner = menu.corners[0];
    const staleBanner =
        readResult.status === "stale" && readResult.fetchedAt
            ? `⚠️ 최신 갱신에 실패해 직전 정상 캐시를 표시합니다. (마지막 갱신: ${formatKstTimestamp(readResult.fetchedAt)} KST)\n\n`
            : "";

    const itemLines = corner.items.map((item) => `• ${item}`).join("\n");
    const embed = new EmbedBuilder()
        .setColor(
            hexToColorInt(
                readResult.status === "stale" ? brand.colors.warning : brand.colors.primary,
            ),
        )
        .setTitle(`🍽️ 오늘의 메뉴 (${localDate})`)
        .setDescription(`${staleBanner}**${corner.name}**\n${itemLines}`)
        .setTimestamp();
    if (infoPageUrl) embed.setURL(infoPageUrl);
    if (footer) embed.setFooter({ text: footer });
    return embed;
}
