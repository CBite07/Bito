import { ChatInputCommandInteraction, EmbedBuilder, SlashCommandBuilder } from "discord.js";
import { Command } from "./type";
import { replyEphemeral, requireGuildId } from "../utils/command";
import {
    formatAttendanceDuration,
    getAttendanceTier,
    getNextAttendanceTier,
    getTodayAttendanceDate,
    readAttendanceSettings,
} from "../features/attendance";
import {
    getAttendanceDaily,
    getAttendanceRank,
    getAttendanceUser,
    listAttendanceLeaderboard,
} from "../domains/attendance/repository";

import { formatBrandFooter, hexToColorInt } from "../config/brand";
import { getBrandConfig } from "../utils/config";

function formatTierLabel(totalSeconds: number): string {
    const tier = getAttendanceTier(totalSeconds);
    return tier?.label ?? "언랭크";
}

function formatNextTier(totalSeconds: number): string {
    const nextTier = getNextAttendanceTier(totalSeconds);
    if (!nextTier) {
        return "최고 등급 달성";
    }

    const remaining = Math.max(0, nextTier.requiredSeconds - totalSeconds);
    return `${nextTier.label}까지 ${formatAttendanceDuration(remaining)}`;
}

function formatLeaderboardRankIcon(rank: number): string {
    const rankIcons: Record<number, string> = {
        1: "🥇",
        2: "🥈",
        3: "🥉",
        4: "4️⃣",
        5: "5️⃣",
        6: "6️⃣",
        7: "7️⃣",
        8: "8️⃣",
        9: "9️⃣",
        10: "🔟",
    };

    return rankIcons[rank] ?? `${rank}.`;
}

function formatLeaderboardDuration(totalSeconds: number): string {
    const seconds = Math.max(0, Math.floor(totalSeconds));
    const hours = Math.floor(seconds / 3600);
    const minutes = Math.floor((seconds % 3600) / 60);

    if (hours <= 0) {
        return `${minutes}분`;
    }

    if (minutes <= 0) {
        return `${hours}시간`;
    }

    return `${hours}시간 ${minutes}분`;
}

function formatDailyGoalFooter(dailyGoalSec: number): string {
    return `하루 최대 ${formatLeaderboardDuration(dailyGoalSec)}까지만 인정됩니다.`;
}

export const attendanceCommand: Command = {
    data: new SlashCommandBuilder()
        .setName("출석")
        .setDescription("음성방 출석 시간과 순위를 확인합니다.")
        .addSubcommand((subcommand) =>
            subcommand
                .setName("내정보")
                .setDescription("내 출석 현황과 등급을 확인합니다.")
        )
        .addSubcommand((subcommand) =>
            subcommand
                .setName("순위")
                .setDescription("출석 누적 시간 순위를 확인합니다.")
        ),

    async execute(interaction: ChatInputCommandInteraction) {
        const guildId = await requireGuildId(interaction);
        if (!guildId) return;

        const settings = readAttendanceSettings();
        if (!settings.enabled) {
            await replyEphemeral(interaction, "❌ 출석 기능이 비활성화되어 있습니다.");
            return;
        }

        const brand = getBrandConfig();
        const subcommand = interaction.options.getSubcommand();

        if (subcommand === "내정보") {
            await interaction.deferReply({ flags: 64 });

            const today = getTodayAttendanceDate(settings);
            const [user, daily] = await Promise.all([
                getAttendanceUser(guildId, interaction.user.id),
                getAttendanceDaily(guildId, interaction.user.id, today),
            ]);
            const rank = user ? await getAttendanceRank(guildId, interaction.user.id) : null;

            const totalSeconds = user?.totalSeconds ?? 0;
            const todaySeconds = daily?.creditedSeconds ?? 0;
            const todayDone = todaySeconds >= settings.dailyGoalSec;

            const embed = new EmbedBuilder()
                .setColor(hexToColorInt(brand.colors.primary))
                .setTitle("출석 내정보")
                .setDescription(`${interaction.user}님의 출석 현황입니다.`)
                .addFields(
                    {
                        name: "오늘 출석",
                        value: `${formatAttendanceDuration(todaySeconds)} / ${formatAttendanceDuration(settings.dailyGoalSec)}${todayDone ? "\n✅ 오늘 출석 완료" : ""}`,
                        inline: false,
                    },
                    {
                        name: "누적 출석",
                        value: `${formatAttendanceDuration(totalSeconds)} / ${formatAttendanceDuration(settings.lifetimeCapSec)}`,
                        inline: false,
                    },
                    {
                        name: "등급",
                        value: `${formatTierLabel(totalSeconds)}\n${formatNextTier(totalSeconds)}`,
                        inline: true,
                    },
                    {
                        name: "순위",
                        value: rank ? `${rank}위` : "아직 순위 없음",
                        inline: true,
                    },
                )
                .setTimestamp();
            const footer = formatBrandFooter(brand);
            if (footer) embed.setFooter({ text: footer });

            await interaction.editReply({ embeds: [embed] });
            return;
        }

        if (subcommand === "순위") {
            await interaction.deferReply();

            const rows = await listAttendanceLeaderboard(guildId, settings.leaderboardLimit);
            const description = rows.length > 0
                ? rows
                    .map((row) => {
                        const rankIcon = formatLeaderboardRankIcon(row.rank);
                        const duration = formatLeaderboardDuration(row.totalSeconds);
                        const tier = formatTierLabel(row.totalSeconds);

                        return `${rankIcon} <@${row.userId}>\n　└ ${duration} · ${tier}`;
                    })
                    .join("\n\n")
                : "아직 출석 기록이 없습니다.";

            const embed = new EmbedBuilder()
                .setColor(hexToColorInt(brand.colors.primary))
                .setTitle("출석 순위")
                .setDescription(description)
                .setTimestamp();
            const footer = formatBrandFooter(brand, formatDailyGoalFooter(settings.dailyGoalSec));
            if (footer) embed.setFooter({ text: footer });

            await interaction.editReply({ embeds: [embed] });
        }
    },
};
