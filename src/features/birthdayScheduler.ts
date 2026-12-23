import { EmbedBuilder, escapeMarkdown, type Client } from "discord.js";
import { formatBrandFooter, hexToColorInt } from "../config/brand";
import { getPool } from "../utils/db";
import { getBrandConfig, loadConfig } from "../utils/config";
import { loadEnv } from "../utils/env";
import { formatLocalDate, getLocalDateParts } from "../utils/time";
import { claimNotification, releaseNotification } from "../domains/system/repository";
import { getLogger } from "../infra/logger";
import type { AppScheduler } from "../infra/scheduler";
import { reportFatalDatabaseError } from "../runtime/fatal";

const logger = getLogger("birthday");

type BirthdayRow = { userId: string; username: string };

export async function runBirthdayNotification(client: Client, now = new Date()): Promise<void> {
    const config = loadConfig();
    if (!config.birthday.enabled) return;
    const brand = getBrandConfig();
    const { HOME_GUILD_ID } = loadEnv();
    const parts = getLocalDateParts(now);
    const localDate = formatLocalDate(now);

    const result = await getPool().query<BirthdayRow>(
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
        logger.info("오늘 생일자가 없습니다.", { localDate });
        return;
    }
    if (!(await claimNotification(HOME_GUILD_ID, "birthday", localDate))) {
        logger.info("이미 전송된 생일 알림 건너뜀", { localDate });
        return;
    }

    try {
        const channel = await client.channels.fetch(config.birthday.channelId);
        if (!channel?.isTextBased() || !("send" in channel)) throw new Error("생일 알림 채널에 메시지를 보낼 수 없습니다.");
        const mentions = birthdayMembers.map((row) => `<@${row.userId}>`).join(" ");
        const embed = new EmbedBuilder()
            .setColor(hexToColorInt(brand.colors.accent))
            .setTitle("🥳 오늘의 생일!")
            .setDescription(birthdayMembers.map((row) => `✨ **${escapeMarkdown(row.username)}** 친구, 생일 정말 축하해요! 🎉`).join("\n"))
            .setTimestamp();
        const footer = formatBrandFooter(brand);
        if (footer) embed.setFooter({ text: footer });

        await channel.send({
            content: config.birthday.mention === "user" ? `🎂 ${mentions} 생일을 축하해주세요!` : undefined,
            embeds: [embed],
            allowedMentions: { users: config.birthday.mention === "user" ? birthdayMembers.map((row) => row.userId) : [] },
        });
        logger.info("생일 알림 전송 완료", { localDate, count: birthdayMembers.length });
    } catch (error) {
        await releaseNotification(HOME_GUILD_ID, "birthday", localDate);
        throw error;
    }
}

export function registerBirthdayJob(scheduler: AppScheduler, client: Client): void {
    const config = loadConfig();
    if (!config.birthday.enabled) return;
    scheduler.registerCron({
        name: "birthday",
        schedule: config.birthday.cronSchedule,
        run: () => runBirthdayNotification(client),
        onError: (error) => {
            reportFatalDatabaseError(error, "생일 알림 중 PostgreSQL 장애");
        },
    });
}
