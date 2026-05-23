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
                .setColor(0x237EFF)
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

            await interaction.editReply({ embeds: [embed] });
            return;
        }

        if (subcommand === "순위") {
            await interaction.deferReply();

            const rows = await listAttendanceLeaderboard(guildId, settings.leaderboardLimit);
            const description = rows.length > 0
                ? rows
                    .map((row) =>
                        `**${row.rank}.** <@${row.userId}> · ${formatAttendanceDuration(row.totalSeconds)} · ${formatTierLabel(row.totalSeconds)}`
                    )
                    .join("\n")
                : "아직 출석 기록이 없습니다.";

            const embed = new EmbedBuilder()
                .setColor(0x237EFF)
                .setTitle("출석 순위")
                .setDescription(description)
                .setFooter({ text: `하루 최대 ${formatAttendanceDuration(settings.dailyGoalSec)}까지만 인정됩니다.` })
                .setTimestamp();

            await interaction.editReply({ embeds: [embed] });
        }
    },
};
