import path from "node:path";
import { ChatInputCommandInteraction, SlashCommandBuilder } from "discord.js";
import { buildSafeUserAgent } from "../config/brand";
import { isFeatureActive, isFeatureKilled } from "../config/features";
import { SingleFlightCache } from "../infra/cache";
import { SafeHttpClient } from "../infra/http/safe-client";
import { PostgresStorage } from "../infra/storage/postgres";
import { FixtureMealProvider } from "../integrations/daelim/mockProviders";
import { HtmlTodayMealParser, HttpMealProvider } from "../integrations/daelim/mealParser";
import type { DailyMealMenu } from "../integrations/daelim/types";
import { buildTodayMealEmbed, TodayMealService } from "../features/todayMeal";
import { getBrandConfig, getFeatureConfig, loadConfig } from "../utils/config";
import { replyEphemeral } from "../utils/command";
import { formatLocalDate } from "../utils/time";
import type { Command } from "./type";

let sharedMealService: TodayMealService | null = null;

export function getTodayMealService(onAdminAlert?: (title: string, detail: string) => Promise<void> | void): TodayMealService {
    if (sharedMealService) return sharedMealService;

    const brand = getBrandConfig();
    let mealCfg: ReturnType<typeof loadConfig>["meal"];
    try {
        mealCfg = loadConfig().meal;
    } catch {
        mealCfg = undefined;
    }

    const provider = mealCfg?.endpointUrl
        ? new HttpMealProvider({
            endpointUrl: mealCfg.endpointUrl,
            httpClient: new SafeHttpClient({
                userAgent: buildSafeUserAgent(brand),
                minIntervalMs: 1_500,
                timeoutMs: 6_000,
                maxRetries: 2,
                killSwitch: () => !isFeatureActive(getFeatureConfig(), "meal"),
            }),
            parser: new HtmlTodayMealParser(),
        })
        : mealCfg?.fixturePath
            ? FixtureMealProvider.fromJsonFile(path.resolve(process.cwd(), mealCfg.fixturePath))
            : new FixtureMealProvider({});

    sharedMealService = new TodayMealService({
        provider,
        cache: new SingleFlightCache<DailyMealMenu>({
            ttlMs: 6 * 60 * 60 * 1000,
            staleTtlMs: 36 * 60 * 60 * 1000,
        }),
        storage: new PostgresStorage(),
        getFeatures: getFeatureConfig,
        onAdminAlert,
    });
    return sharedMealService;
}

export const todayMealCommand: Command = {
    data: new SlashCommandBuilder()
        .setName("오늘의메뉴")
        .setDescription("오늘의 학생식당 '오늘의 메뉴'를 확인합니다."),

    async execute(interaction: ChatInputCommandInteraction): Promise<void> {
        const features = getFeatureConfig();
        if (isFeatureKilled(features, "meal")) {
            await replyEphemeral(
                interaction,
                "⚠️ 오늘의 메뉴 기능이 긴급 점검(Kill Switch)으로 일시 중단되어 있습니다. 잠시 후 다시 확인해주세요.",
            );
            return;
        }
        if (!isFeatureActive(features, "meal")) {
            await replyEphemeral(interaction, "⚠️ 오늘의 메뉴 기능이 현재 비활성화되어 있습니다.");
            return;
        }

        await interaction.deferReply({ flags: 64 });
        const today = formatLocalDate();
        const readResult = await getTodayMealService().getTodayMealForCommand(today);
        let infoPageUrl: string | undefined;
        try {
            infoPageUrl = loadConfig().meal?.pageUrl;
        } catch {
            infoPageUrl = undefined;
        }

        const embed = buildTodayMealEmbed({
            localDate: today,
            readResult,
            brand: getBrandConfig(),
            infoPageUrl,
        });
        await interaction.editReply({ embeds: [embed] });
    },
};
