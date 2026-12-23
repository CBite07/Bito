import { ChatInputCommandInteraction, EmbedBuilder, SlashCommandBuilder } from "discord.js";
import { formatBrandFooter, hexToColorInt, type BrandConfig } from "../config/brand";
import { isFeatureActive } from "../config/features";
import { FixtureBusProvider } from "../integrations/daelim/mockProviders";
import type { BusStopSchedule } from "../integrations/daelim/types";
import { getBrandConfig, getFeatureConfig, loadConfig } from "../utils/config";
import { replyEphemeral } from "../utils/command";
import type { Command } from "./type";

const DEFAULT_BUS_TIMETABLE_URL = "https://www.daelim.ac.kr/cms/FrCon/index.do?MENU_ID=460";

const fixtureBusProvider = new FixtureBusProvider({
    anyang: {
        stopId: "anyang",
        stopName: "안양역 ↔ 대림대학교 (정적 시간표 참고용)",
        updatedAt: "2026-08-19 (공식 정적 시간표 기준)",
        arrivals: [
            { routeName: "08:10~11:00 수시 순환", etaMinutes: null, status: "running" },
            { routeName: "13:00~14:00 순환", etaMinutes: null, status: "running" },
            { routeName: "15:30~19:00 순환", etaMinutes: null, status: "running" },
            { routeName: "19:00~22:30 30분 간격", etaMinutes: null, status: "waiting" },
        ],
    },
    beomgye: {
        stopId: "beomgye",
        stopName: "범계역 ↔ 대림대학교 (정적 시간표 참고용)",
        updatedAt: "2026-08-19 (공식 정적 시간표 기준)",
        arrivals: [
            { routeName: "08:15~10:30 지정 출발", etaMinutes: null, status: "running" },
            { routeName: "15:30~18:15 지정 출발", etaMinutes: null, status: "waiting" },
        ],
    },
});

export function buildBusScheduleEmbed(params: {
    schedule: BusStopSchedule;
    brand: BrandConfig;
    timetableUrl: string;
}): EmbedBuilder {
    const { schedule, brand, timetableUrl } = params;
    const departures =
        schedule.arrivals.length > 0
            ? schedule.arrivals
                  .map((entry) => {
                      const eta = entry.etaMinutes !== null ? ` (약 ${entry.etaMinutes}분)` : "";
                      return `• ${entry.routeName}${eta}`;
                  })
                  .join("\n")
            : "운행 정보 없음";
    const embed = new EmbedBuilder()
        .setColor(hexToColorInt(brand.colors.primary))
        .setTitle(`🚌 ${schedule.stopName}`)
        .setURL(timetableUrl)
        .setDescription(
            `${departures}\n\n` +
            `ℹ️ 평일(월~금) 학기 중 운행 · 실시간 위치는 스마트캠퍼스 앱을 확인해주세요.\n` +
            `🔗 [대림대학교 통학버스 공식 안내](${timetableUrl})`,
        )
        .setTimestamp();
    const footer = formatBrandFooter(brand, `기준: ${schedule.updatedAt} · 정적/픽스처 안내`);
    if (footer) embed.setFooter({ text: footer });
    return embed;
}

export const busCommand: Command = {
    data: new SlashCommandBuilder()
        .setName("통학버스")
        .setDescription("대림대학교 통학 버스 시간표 안내를 확인합니다. (기획 검토 중 / 조건부 활성)")
        .addStringOption((opt) =>
            opt
                .setName("노선")
                .setDescription("확인할 통학 버스 노선")
                .setRequired(false)
                .addChoices(
                    { name: "안양역 노선", value: "anyang" },
                    { name: "범계역 노선", value: "beomgye" },
                ),
        ),

    async execute(interaction: ChatInputCommandInteraction): Promise<void> {
        let timetableUrl = DEFAULT_BUS_TIMETABLE_URL;
        try {
            timetableUrl = loadConfig().bus?.timetableUrl ?? DEFAULT_BUS_TIMETABLE_URL;
        } catch {
            // config.yaml이 없는 테스트 환경에서는 기본 공식 안내 URL 사용
        }

        if (!isFeatureActive(getFeatureConfig(), "bus")) {
            await replyEphemeral(
                interaction,
                `🚧 통학 버스 알림 기능은 현재 기획 검토 중으로 준비 중입니다.\n공식 시간표는 [대림대학교 통학버스 안내](${timetableUrl})에서 확인해주세요.`,
            );
            return;
        }

        const stopId = interaction.options.getString("노선") ?? "anyang";
        const fetched = await fixtureBusProvider.fetchStopSchedule(stopId);
        if (fetched.notModified) {
            await replyEphemeral(interaction, "ℹ️ 현재 표시할 버스 시간표가 없습니다.");
            return;
        }

        const embed = buildBusScheduleEmbed({
            schedule: fetched.value,
            brand: getBrandConfig(),
            timetableUrl,
        });
        await replyEphemeral(interaction, { embeds: [embed] });
    },
};
