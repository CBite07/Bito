import { Client, Embed, EmbedBuilder, type APIEmbed } from "discord.js";
import axios from "axios";
import cron from "node-cron";
import { loadConfig } from "../utils/config";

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

function formatTargetDayName(targetDate: Date): string {
    const kstOptions = { timeZone: "Asia/Seoul", weekday: "long" as const, year: "numeric" as const, month: "long" as const, day: "numeric" as const };
    return new Intl.DateTimeFormat("ko-KR", kstOptions).format(targetDate);
}

function buildWeekendCronSchedule(baseSchedule: string): string | null {
    const parts = baseSchedule.trim().split(/\s+/);
    if (parts.length !== 5) return null;

    const [minute, hour] = parts;
    return `${minute} ${hour} * * 0,6`;
}

/**
 * 이번 주 월요일~금요일 날짜를 계산합니다.
 */
function getWeekRange(offsetDays: number = 0): { startDay: string; endDay: string } {
    const now = new Date();
    now.setDate(now.getDate() + offsetDays);

    const day = now.getDay(); // 0=일, 1=월, ..., 6=토
    const diffToMonday = day === 0 ? -6 : 1 - day;

    const monday = new Date(now);
    monday.setDate(now.getDate() + diffToMonday);

    const friday = new Date(monday);
    friday.setDate(monday.getDate() + 4);

    const fmt = (d: Date) =>
        `${d.getFullYear()}.${String(d.getMonth() + 1).padStart(2, "0")}.${String(d.getDate()).padStart(2, "0")}`;

    return { startDay: fmt(monday), endDay: fmt(friday) };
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
        const targetDate = new Date();
        targetDate.setDate(targetDate.getDate() + offsetDays);

        const dayIndex = targetDate.getDay(); // 0=일, 1=월, ..., 6=토
        const targetDayName = formatTargetDayName(targetDate);

        if (dayIndex === 0 || dayIndex === 6) {
            return buildNoMenuEmbed(
                targetDayName,
                pageUrl,
                "주말에는 학식이 제공되지 않습니다."
            );
        }

        const { startDay, endDay } = getWeekRange(offsetDays);

        // API 호출 (config.yaml에서 설정값 사용)
        const response = await axios.post(apiUrl, new URLSearchParams({
            pageNo: "1",
            MENU_ID: menuId,
            SITE_NO: "",
            BISTRO_SEQ: bistroSeq,
            START_DAY: startDay,
            END_DAY: endDay,
        }).toString(), {
            headers: {
                "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8",
            },
        });

        const data = response.data?.data;
        if (!data) {
            console.error("[Cafeteria] No data returned from API");
            return buildNoMenuEmbed(targetDayName, pageUrl);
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
export function startCafeteriaScheduler(client: Client) {
    const config = loadConfig();
    const cafeteria = config.cafeteria;
    const channelId = cafeteria?.channelId;
    const apiUrl = cafeteria?.apiUrl;
    const cronSchedule = cafeteria?.cronSchedule;
    const weekendCronSchedule = cafeteria?.weekendCronSchedule;

    if (!channelId || !apiUrl || !cronSchedule) {
        console.error("[Cafeteria] Missing cafeteria configuration in config.yaml");
        return;
    }

    const schedules = new Set<string>([cronSchedule]);
    const weekendSchedule = weekendCronSchedule || buildWeekendCronSchedule(cronSchedule);
    if (weekendSchedule) {
        schedules.add(weekendSchedule);
    }

    // 중첩 실행 방지 락 (3단계)
    let isRunning = false;

    for (const schedule of schedules) {
        cron.schedule(schedule, async () => {
            if (isRunning) {
                console.warn("[Cafeteria] 이전 실행이 아직 진행 중입니다. 이번 틱을 건너뜁니다.");
                return;
            }
            isRunning = true;
            console.log(`[Cafeteria] Running scheduled menu fetch: ${schedule}`);
            try {
                await fetchAndSendMenu(client, channelId, { notify: true, skipIfUnchanged: true });
            } finally {
                isRunning = false;
            }
        }, {
            timezone: "Asia/Seoul"
        });
    }

    console.log(`[SYSTEM] Scheduled cafeteria menu fetching at ${Array.from(schedules).join(", ")} (KST)`);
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

async function fetchAndSendMenu(client: Client, channelId: string, options: SendMenuOptions) {
    try {
        const embed = await getCafeteriaMenu(0);

        if (!embed) {
            console.log("[Cafeteria] Menu embed was not created.");
            return;
        }

        const channel = await client.channels.fetch(channelId);
        if (!channel || !channel.isTextBased() || !("messages" in channel) || !("send" in channel)) {
            console.error(`[Cafeteria] Channel not found: ${channelId}`);
            return;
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

        if (
            options.skipIfUnchanged &&
            latestCafeteriaMessage?.embeds[0] &&
            isSameCafeteriaEmbed(latestCafeteriaMessage.embeds[0], embed)
        ) {
            console.log("[Cafeteria] 기존 학식 메시지와 내용이 같아 재전송을 건너뜁니다.");
            return;
        }

        for (const [, message] of cafeteriaMessages) {
            await message.delete().catch(() => {});
        }

        const hasMenu = embed.data.color === 0xFF7F50;
        const content = options.notify && hasMenu
            ? "@here 🍱 **오늘의 학식 식단표가 도착했습니다!**"
            : undefined;

        await channel.send({
            content,
            embeds: [embed],
            allowedMentions: options.notify ? { parse: ["everyone"] } : { parse: [] },
        });
        console.log(options.notify ? "[Cafeteria] Menu sent successfully." : "[Cafeteria] Menu synced without notification.");
    } catch (error) {
        console.error("[Cafeteria] Error sending menu:", error);
    }
}
