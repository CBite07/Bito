import { Client, TextChannel, EmbedBuilder } from "discord.js";
import cron from "node-cron";
import pool from "../utils/db";
import { loadConfig } from "../utils/config";

/**
 * 생일 스케줄러를 시작합니다.
 * 매일 자정(오전 12시)에 오늘 생일인 유저를 확인하고 축하 메시지를 보냅니다.
 */
export function startBirthdayScheduler(client: Client) {
    const config = loadConfig();
    const birthday = config.birthday;
    const channelId = birthday?.channelId;
    const cronSchedule = birthday?.cronSchedule;

    if (!channelId || !cronSchedule) {
        console.error("[Birthday] Missing birthday configuration in config.yaml");
        return;
    }

    // 중첩 실행 방지 락 (3단계)
    let isRunning = false;

    cron.schedule(cronSchedule, async () => {
        if (isRunning) {
            console.warn("[Birthday] 이전 실행이 아직 진행 중입니다. 이번 틱을 건너뜁니다.");
            return;
        }
        isRunning = true;
        console.log("[Birthday] Running scheduled birthday check...");
        try {
            await checkAndSendBirthday(client, channelId);
        } finally {
            isRunning = false;
        }
    }, {
        timezone: "Asia/Seoul"
    });

    console.log(`[SYSTEM] Scheduled birthday check at ${cronSchedule} (KST)`);
}

async function checkAndSendBirthday(client: Client, channelId: string) {
    try {
        const now = new Date();
        const month = now.getMonth() + 1;
        const day = now.getDate();

        // DB에서 오늘 생일인 유저들 조회 (새로운 Profile 테이블 사용)
        const result = await pool.query(
            `SELECT "userId", username FROM "Profile" WHERE month = $1 AND day = $2`,
            [month, day]
        );

        if (result.rows.length === 0) {
            console.log("[Birthday] No birthdays today.");
            return;
        }

        const channel = await client.channels.fetch(channelId) as TextChannel;
        if (!channel || !channel.isTextBased()) {
            console.error(`[Birthday] Channel not found: ${channelId}`);
            return;
        }

        const embed = new EmbedBuilder()
            .setColor(0xffc0cb)
            .setTitle("🥳 오늘의 생일!")
            .setDescription(result.rows.map((row) => `✨ **${row.username}** 친구, 생일 정말 축하해요! 🎉`).join("\n"))
            .setTimestamp();

        await channel.send({ content: "@everyone 🎂 오늘은 생일인 친구가 있어요!", embeds: [embed] });

        console.log(`[Birthday] Sent birthday message for ${result.rows.length} users.`);
    } catch (error) {
        console.error("[Birthday] Error checking/sending birthday:", error);
    }
}
