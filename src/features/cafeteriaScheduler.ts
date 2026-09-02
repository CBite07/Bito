import { Client, Embed, EmbedBuilder, type APIEmbed } from "discord.js";
import cron, { type ScheduledTask } from "node-cron";
import { loadConfig } from "../utils/config";
import { isSchoolOffDay } from "./academicCalendar";
import { postFormWithRetry } from "../utils/http";
import { addLocalDays, formatDateParts, formatLocalDate, getLocalDateParts, getLocalWeekday, type LocalDateParts } from "../utils/time";
import { claimNotification, releaseNotification } from "../domains/system/repository";
import { loadEnv } from "../utils/env";
import { runtimeStatus } from "../runtime/status";
import { reportFatalDatabaseError } from "../runtime/fatal";

// 코너 이름 매핑 (CNM11 ~ CNM19)
const CORNER_KEYS = [1, 2, 3, 4, 5, 6, 7, 8, 9];

type SendMenuOptions = {
    notify: boolean;
    skipIfUnchanged: boolean;
};

type ComparableEmbed = {
    title: string | null;
    description: string | null;
    color: number | null;
    url: string | null;
    fields: { name: string; value: string; inline: boolean }[];
};

function normalizeEmbedForComparison(embed: Embed | EmbedBuilder): ComparableEmbed {
    const data: APIEmbed = embed.toJSON();

    return {
        title: data.title ?? null,
        description: data.description ?? null,
        color: data.color ?? null,
        url: data.url ?? null,
        fields: (data.fields ?? []).map((field) => ({
            name: field.name,
            value: field.value,
            inline: field.inline ?? false,
        })),
    };
}

function isSameCafeteriaEmbed(existingEmbed: Embed, nextEmbed: EmbedBuilder): boolean {
    return JSON.stringify(normalizeEmbedForComparison(existingEmbed)) ===
        JSON.stringify(normalizeEmbedForComparison(nextEmbed));
}

function formatTargetDayName(parts: LocalDateParts): string {
    const value = new Date(Date.UTC(parts.year, parts.month - 1, parts.day, 12));
    return new Intl.DateTimeFormat("ko-KR", { timeZone: "UTC", weekday: "long", year: "numeric", month: "long", day: "numeric" }).format(value);
}

/**
 * 이번 주 월요일~금요일 날짜를 계산합니다.
 */
function getWeekRange(target: LocalDateParts): { startDay: string; endDay: string } {
    const day = getLocalWeekday(target);
    const diffToMonday = day === 0 ? -6 : 1 - day;
    const monday = addLocalDays(target, diffToMonday);
    return { startDay: formatDateParts(monday), endDay: formatDateParts(addLocalDays(monday, 4)) };
}

/**
 * 대림대 학식 API를 호출하여 해당 요일의 메뉴를 가져옵니다.
 */
export async function getCafeteriaMenu(offsetDays: number = 0): Promise<EmbedBuilder | null> {
    const config = loadConfig();
    const cafeteria = config.cafeteria;
    if (!cafeteria) return null;

    const pageUrl = cafeteria.pageUrl || config.schoolHomepage;
    const apiUrl = cafeteria.apiUrl;
    const menuId = cafeteria.menuId;
    const bistroSeq = cafeteria.bistroSeq;
    if (!pageUrl || !apiUrl || !menuId || !bistroSeq) {
        console.error("[Cafeteria] Missing API configuration in config.yaml");
        return null;
    }

    try {
        const targetDate = addLocalDays(getLocalDateParts(), offsetDays);
        const dayIndex = getLocalWeekday(targetDate);
        const targetDayName = formatTargetDayName(targetDate);

        if (dayIndex === 0 || dayIndex === 6) {
            return buildNoMenuEmbed(
                targetDayName,
                pageUrl,
                "주말에는 학식이 제공되지 않습니다."
            );
        }

        const { startDay, endDay } = getWeekRange(targetDate);

        // API 호출 (config.yaml에서 설정값 사용)
        const response = await postFormWithRetry<{ data?: Record<string, string> }>(apiUrl, new URLSearchParams({
            pageNo: "1",
            MENU_ID: menuId,
            SITE_NO: "",
            BISTRO_SEQ: bistroSeq,
            START_DAY: startDay,
            END_DAY: endDay,
        }), { timeoutMs: 7_000, retries: 2 });

        const data = response.data;
        if (!data || Object.keys(data).length === 0) {
            throw new Error("학식 API가 빈 응답을 반환했습니다.");
        }

        // dayIndex: 1=월(Day1), 2=화(Day2), ..., 5=금(Day5)
        const dayNum = dayIndex;

        const menuItems: string[] = [];

        for (const cornerIdx of CORNER_KEYS) {
            const cornerNameKey = `CNM1${cornerIdx}`;
            const cornerName = data[cornerNameKey];

            if (!cornerName) continue;

            const menuKey = `CCT${dayNum}${cornerIdx}`;
            const menuText = data[menuKey];

            if (menuText && menuText.trim() && menuText.trim() !== "-") {
                const cleanMenu = menuText.replace(/\r\n/g, "\n").trim();
                menuItems.push(`**🍴 ${cornerName}**\n${cleanMenu}`);
            }
        }

        if (menuItems.length === 0) {
            return buildNoMenuEmbed(targetDayName, pageUrl);
        }

        const embed = new EmbedBuilder()
            .setTitle(`🍽️ 대림대학교 학식 안내 (${targetDayName})`)
            .setDescription(menuItems.join("\n\n"))
            .setColor(0xFF7F50)
            .setURL(pageUrl)
            .setFooter({ text: "자세한 사항은 링크를 클릭해주세요." })
            .setTimestamp();

        return embed;
    } catch (error) {
        console.error("[Cafeteria] Error fetching menu:", error);
        return null;
    }
}

function buildNoMenuEmbed(targetDayName: string, detailUrl: string, reason?: string): EmbedBuilder {
    const detail = reason ? `${reason}\n` : "";

    return new EmbedBuilder()
        .setTitle(`🍽️ 대림대학교 학식 안내 (${targetDayName})`)
        .setDescription(
            "❌ **오늘은 학식을 제공하지 않습니다.**\n\n" +
            detail +
            "휴일, 방학 또는 학교 사정에 따라 식당을 운영하지 않을 수 있습니다.\n" +
            "자세한 사항은 아래 홈페이지에서 확인해주세요."
        )
        .setColor(0x808080)
        .setURL(detailUrl)
        .addFields({ name: "🔗 확인하기", value: `[대림대학교 학식 페이지 바로가기](${detailUrl})` })
        .setFooter({ text: "상세 일정은 학교 홈페이지 공지사항을 참고해주세요." })
        .setTimestamp();
}

/**
 * 학식 스케줄러를 시작합니다.
 */
export function startCafeteriaScheduler(client: Client): ScheduledTask | null {
    const config = loadConfig();
    const cafeteria = config.cafeteria;
    const channelId = cafeteria?.channelId;
    const apiUrl = cafeteria?.apiUrl;
    const cronSchedule = cafeteria?.cronSchedule;

    if (!channelId || !apiUrl || !cronSchedule) {
        console.error("[Cafeteria] Missing cafeteria configuration in config.yaml");
        return null;
    }
    const task = cron.schedule(cronSchedule, () => {
        void fetchAndSendMenu(client, channelId, { notify: true, skipIfUnchanged: true }).catch((error) => {
            console.error("[Cafeteria] 예약 실행 실패:", error);
            reportFatalDatabaseError(error, "학식 알림 중 PostgreSQL 장애");
        });
    }, { timezone: "Asia/Seoul", noOverlap: true, name: "bito-cafeteria" });
    console.log(`[Scheduler] 학식 알림: ${cronSchedule} (Asia/Seoul)`);
    return task;
}

export async function syncTodayCafeteriaMessage(client: Client) {
    const config = loadConfig();
    const channelId = config.cafeteria?.channelId;

    if (!channelId) {
        console.error("[Cafeteria] Missing cafeteria channelId in config.yaml");
        return;
    }

    await fetchAndSendMenu(client, channelId, { notify: false, skipIfUnchanged: true });
}

export async function fetchAndSendMenu(client: Client, channelId: string, options: SendMenuOptions): Promise<void> {
    runtimeStatus.startJob("cafeteria");
    try {
        const config = loadConfig();
        if (config.cafeteria?.enabled === false) {
            console.log("[Cafeteria] 학식 알리미가 설정(enabled: false)에 의해 비활성화되어 있습니다.");
            runtimeStatus.succeedJob("cafeteria");
            return;
        }

        const check = await isSchoolOffDay();
        if (check.off) {
            console.log(`[Cafeteria] 학사일정 미운영일 감지: ${check.reason}`);
            // 정상적으로 확인된 미운영일에만 과거 학식 공지를 정리한다.
            try {
                const channel = await client.channels.fetch(channelId);
                if (channel && channel.isTextBased() && "messages" in channel) {
                    const fetched = await channel.messages.fetch({ limit: 50 });
                    const cafeteriaMessages = fetched.filter((msg) => {
                        if (msg.author.id !== client.user?.id) return false;
                        if (!msg.embeds.length) return false;
                        return msg.embeds[0].title?.startsWith("🍽️ 대림대학교 학식 안내") ?? false;
                    });
                    for (const [, message] of cafeteriaMessages) {
                        await message.delete().catch(() => {});
                    }
                }
            } catch (cleanErr) {
                console.error("[Cafeteria] 기존 메시지 청소 실패:", cleanErr);
            }
            runtimeStatus.succeedJob("cafeteria");
            return;
        }

        const embed = await getCafeteriaMenu(0);

        if (!embed) {
            console.log("[Cafeteria] Menu embed was not created.");
            throw new Error("학식 API가 메뉴 임베드를 반환하지 않았습니다.");
        }

        const channel = await client.channels.fetch(channelId);
        if (!channel || !channel.isTextBased() || !("messages" in channel) || !("send" in channel)) {
            console.error(`[Cafeteria] Channel not found: ${channelId}`);
            throw new Error(`학식 채널을 찾거나 메시지를 보낼 수 없습니다: ${channelId}`);
        }

        const fetched = await channel.messages.fetch({ limit: 50 });
        const cafeteriaMessages = fetched.filter((message) => {
            if (message.author.id !== client.user?.id) return false;
            if (!message.embeds.length) return false;
            const title = message.embeds[0].title || "";
            return title.startsWith("🍽️ 대림대학교 학식 안내");
        });
        const latestCafeteriaMessage = cafeteriaMessages
            .sort((a, b) => b.createdTimestamp - a.createdTimestamp)
            .first();

        const localDate = formatLocalDate();
        const { HOME_GUILD_ID } = loadEnv();
        let notificationClaimed = false;
        if (options.notify) {
            notificationClaimed = await claimNotification(HOME_GUILD_ID, "cafeteria", localDate);
            if (!notificationClaimed) {
                console.log(`[Cafeteria] ${localDate} 알림은 이미 전송되었습니다.`);
                runtimeStatus.succeedJob("cafeteria");
                return;
            }
        }

        if (
            !options.notify &&
            options.skipIfUnchanged &&
            latestCafeteriaMessage?.embeds[0] &&
            isSameCafeteriaEmbed(latestCafeteriaMessage.embeds[0], embed)
        ) {
            console.log("[Cafeteria] 기존 학식 메시지와 내용이 같아 재전송을 건너뜁니다.");
            runtimeStatus.succeedJob("cafeteria");
            return;
        }

        const hasMenu = embed.data.color === 0xFF7F50;
        const content = options.notify && hasMenu && config.cafeteria.mention === "here"
            ? "@here 🍱 **오늘의 학식 식단표가 도착했습니다!**"
            : undefined;

        try {
            await channel.send({
                content,
                embeds: [embed],
                allowedMentions: options.notify && config.cafeteria.mention === "here" ? { parse: ["everyone"] } : { parse: [] },
            });
        } catch (error) {
            if (notificationClaimed) await releaseNotification(HOME_GUILD_ID, "cafeteria", localDate);
            throw error;
        }
        for (const [, message] of cafeteriaMessages) {
            await message.delete().catch(() => {});
        }
        console.log(options.notify ? "[Cafeteria] Menu sent successfully." : "[Cafeteria] Menu synced without notification.");
        runtimeStatus.succeedJob("cafeteria");
    } catch (error) {
        runtimeStatus.failJob("cafeteria", error);
        console.error("[Cafeteria] Error sending menu:", error);
        throw error;
    }
}
