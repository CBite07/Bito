import { EmbedBuilder, escapeMarkdown, type Client } from "discord.js";
import cron, { type ScheduledTask } from "node-cron";
import pool from "../utils/db";
import { loadConfig } from "../utils/config";
import { loadEnv } from "../utils/env";
import { formatLocalDate, getLocalDateParts } from "../utils/time";
import { claimNotification, releaseNotification } from "../domains/system/repository";
import { runtimeStatus } from "../runtime/status";
import { reportFatalDatabaseError } from "../runtime/fatal";

type BirthdayRow = { userId: string; username: string };

export async function runBirthdayNotification(client: Client, now = new Date()): Promise<void> {
    const config = loadConfig();
    if (!config.birthday.enabled) return;
    const { HOME_GUILD_ID } = loadEnv();
    const parts = getLocalDateParts(now);
    const localDate = formatLocalDate(now);
    runtimeStatus.startJob("birthday");

    try {
        const result = await pool.query<BirthdayRow>(
            `SELECT "userId", username FROM "Profile"
             WHERE "guildId" = $1 AND month = $2 AND day = $3
             ORDER BY username ASC`,
            [HOME_GUILD_ID, parts.month, parts.day],
        );
        const guild = client.guilds.cache.get(HOME_GUILD_ID);
        if (!guild) throw new Error("홈 길드를 찾을 수 없습니다.");
        const birthdayMembers = (await Promise.all(result.rows.map(async (row) => {
            const member = await guild.members.fetch(row.userId).catch(() => null);
            return member ? { ...row, username: member.displayName } : null;
        }))).filter((row): row is BirthdayRow => row !== null);
        if (birthdayMembers.length === 0) {
            runtimeStatus.succeedJob("birthday");
            console.log("[Birthday] 오늘 생일자가 없습니다.");
            return;
        }
        if (!(await claimNotification(HOME_GUILD_ID, "birthday", localDate))) {
            console.log(`[Birthday] ${localDate} 알림은 이미 전송되었습니다.`);
            runtimeStatus.succeedJob("birthday");
            return;
        }

        try {
            const channel = await client.channels.fetch(config.birthday.channelId);
            if (!channel?.isTextBased() || !("send" in channel)) throw new Error("생일 알림 채널에 메시지를 보낼 수 없습니다.");
            const mentions = birthdayMembers.map((row) => `<@${row.userId}>`).join(" ");
            const embed = new EmbedBuilder()
                .setColor(0xffc0cb)
                .setTitle("🥳 오늘의 생일!")
                .setDescription(birthdayMembers.map((row) => `✨ **${escapeMarkdown(row.username)}** 친구, 생일 정말 축하해요! 🎉`).join("\n"))
                .setTimestamp();
            await channel.send({
                content: config.birthday.mention === "user" ? `🎂 ${mentions} 생일을 축하해주세요!` : undefined,
                embeds: [embed],
                allowedMentions: { users: config.birthday.mention === "user" ? birthdayMembers.map((row) => row.userId) : [] },
            });
            runtimeStatus.succeedJob("birthday");
        } catch (error) {
            await releaseNotification(HOME_GUILD_ID, "birthday", localDate);
            throw error;
        }
    } catch (error) {
        runtimeStatus.failJob("birthday", error);
        throw error;
    }
}

export function startBirthdayScheduler(client: Client): ScheduledTask | null {
    const config = loadConfig();
    if (!config.birthday.enabled) return null;
    const task = cron.schedule(config.birthday.cronSchedule, () => {
        void runBirthdayNotification(client).catch((error) => {
            console.error("[Birthday] 예약 실행 실패:", error);
            reportFatalDatabaseError(error, "생일 알림 중 PostgreSQL 장애");
        });
    }, { timezone: "Asia/Seoul", noOverlap: true, name: "bito-birthday" });
    console.log(`[Scheduler] 생일 알림: ${config.birthday.cronSchedule} (Asia/Seoul)`);
    return task;
}
