import { once } from "node:events";
import {
    Client,
    Collection,
    ButtonBuilder,
    ButtonStyle,
    DiscordjsErrorCodes,
    GatewayIntentBits,
    Options,
    PermissionFlagsBits,
    type PermissionResolvable,
} from "discord.js";
import type { ScheduledTask } from "node-cron";
import type { Command } from "./commands/type";
import { updateFriendListMessage } from "./commands/friend";
import { initDB, disconnectDB } from "./utils/db";
import { loadConfig } from "./utils/config";
import { loadEnv } from "./utils/env";
import { PermanentConfigError, formatError } from "./utils/errors";
import { loadCommandCatalog } from "./utils/commandRegistry";
import { handleInteractionPipeline } from "./pipeline/interactionPipeline";
import { startAttendanceTracker, stopAttendanceTracker } from "./features/attendance";
import { startBirthdayScheduler } from "./features/birthdayScheduler";
import { startCafeteriaScheduler, syncTodayCafeteriaMessage } from "./features/cafeteriaScheduler";
import { runtimeStatus } from "./runtime/status";
import { registerFatalReporter, reportFatalDatabaseError, reportFatalError } from "./runtime/fatal";

class BitoClient extends Client {
    public commands = new Collection<string, Command>();

    constructor() {
        super({
            intents: [
                GatewayIntentBits.Guilds,
                GatewayIntentBits.GuildMembers,
                GatewayIntentBits.GuildVoiceStates,
            ],
            makeCache: Options.cacheWithLimits({
                ...Options.DefaultMakeCacheSettings,
                MessageManager: 20,
                PresenceManager: 0,
                ThreadManager: 0,
                GuildInviteManager: 0,
                GuildBanManager: 0,
                GuildStickerManager: 0,
                VoiceStateManager: 1000,
            }),
        });
    }
}

export const client = new BitoClient();
let shuttingDown = false;
let fatal = false;
const schedulerTasks: ScheduledTask[] = [];
let memoryTimer: NodeJS.Timeout | null = null;

async function sendAdminAlert(title: string, message: string): Promise<void> {
    try {
        const channelId = loadConfig().admin.alertChannelId;
        if (!channelId || !client.isReady()) return;
        const channel = await client.channels.fetch(channelId).catch(() => null);
        if (!channel?.isTextBased() || !("send" in channel)) return;
        const secrets = [process.env.TOKEN, process.env.DISCORD_BOT_TOKEN, process.env.DATABASE_URL]
            .filter((value): value is string => !!value && value.length >= 6);
        const sanitized = secrets.reduce((value, secret) => value.replaceAll(secret, "[비밀값 제거됨]"), message)
            .replace(/postgres(?:ql)?:\/\/[^\s]+/gi, "[DATABASE_URL 제거됨]");
        await channel.send({
            content: `🚨 **${title}**\n${sanitized.slice(0, 1500)}`,
            allowedMentions: { parse: [] },
        }).catch(() => undefined);
    } catch {
        // 경보 전송 자체의 실패가 치명적 오류 처리를 방해하면 안 된다.
    }
}

async function shutdown(exitCode: number): Promise<void> {
    if (shuttingDown) return;
    shuttingDown = true;
    runtimeStatus.setReady(false);
    console.log(`[Shutdown] 종료 시작 (exit=${exitCode})`);
    const forceTimer = setTimeout(() => process.exit(exitCode), 15_000);
    forceTimer.unref();
    try {
        if (memoryTimer) clearInterval(memoryTimer);
        await Promise.allSettled(schedulerTasks.map((task) => Promise.resolve(task.stop())));
        await stopAttendanceTracker(client);
        client.removeAllListeners("interactionCreate");
        client.destroy();
        await disconnectDB();
    } catch (error) {
        console.error("[Shutdown] 정리 실패:", error);
    } finally {
        clearTimeout(forceTimer);
        process.exit(exitCode);
    }
}

function installProcessHandlers(): void {
    registerFatalReporter((error, context) => {
        if (fatal) return;
        fatal = true;
        console.error(`[Fatal] ${context}:`, error);
        const alertTimeout = new Promise<void>((resolve) => {
            const timer = setTimeout(resolve, 2_000);
            timer.unref();
        });
        void Promise.race([sendAdminAlert(context, formatError(error)), alertTimeout])
            .finally(() => void shutdown(1));
    });
    process.on("SIGINT", () => void shutdown(0));
    process.on("SIGTERM", () => void shutdown(0));
    process.on("uncaughtException", (error) => {
        reportFatalError(error, "치명적 프로세스 오류");
    });
    process.on("unhandledRejection", (reason) => {
        reportFatalError(reason, "처리되지 않은 비동기 오류");
    });
}

async function assertTextChannel(
    channelId: string,
    label: string,
    extraPermissions: PermissionResolvable[] = [],
): Promise<void> {
    const channel = await client.channels.fetch(channelId).catch(() => null);
    if (!channel?.isTextBased() || !("send" in channel) || !("permissionsFor" in channel)) {
        throw new PermanentConfigError(`${label} 채널(${channelId})을 찾거나 메시지를 보낼 수 없습니다.`);
    }
    const permissions = channel.permissionsFor(client.user?.id ?? "");
    const requiredPermissions = [
        PermissionFlagsBits.ViewChannel,
        PermissionFlagsBits.SendMessages,
        PermissionFlagsBits.EmbedLinks,
        ...extraPermissions,
    ];
    if (!permissions?.has(requiredPermissions)) {
        throw new PermanentConfigError(`${label} 채널에 필요한 Discord 권한이 부족합니다.`);
    }
}

async function validateDiscordResources(): Promise<void> {
    const env = loadEnv();
    const config = loadConfig();
    const guild = client.guilds.cache.get(env.HOME_GUILD_ID);
    if (!guild) throw new PermanentConfigError(`HOME_GUILD_ID 서버(${env.HOME_GUILD_ID})에 Bito가 참여하고 있지 않습니다.`);
    await Promise.all([
        assertTextChannel(
            config.cafeteria.channelId,
            "cafeteria.channelId",
            config.cafeteria.mention === "here" ? [PermissionFlagsBits.MentionEveryone] : [],
        ),
        assertTextChannel(config.birthday.channelId, "birthday.channelId"),
        assertTextChannel(config.friend.channelId, "friend.channelId"),
        ...(config.admin.alertChannelId ? [assertTextChannel(config.admin.alertChannelId, "admin.alertChannelId")] : []),
    ]);
    const botMember = guild.members.me ?? await guild.members.fetchMe();
    if (!botMember.permissions.has(PermissionFlagsBits.ManageRoles)) {
        throw new PermanentConfigError("역할 기능과 출석 등급 조정을 위해 Bito에 ManageRoles 권한이 필요합니다.");
    }
    for (const button of config.roleButtons) {
        if (button.emoji) {
            try {
                new ButtonBuilder().setCustomId("validate").setLabel("validate").setStyle(ButtonStyle.Secondary).setEmoji(button.emoji).toJSON();
            } catch {
                throw new PermanentConfigError(`유효하지 않은 역할 버튼 emoji입니다: ${button.emoji}`);
            }
        }
        const role = guild.roles.cache.get(button.roleId);
        if (!role) throw new PermanentConfigError(`역할 버튼 roleId를 찾을 수 없습니다: ${button.roleId}`);
        if (role.managed || role.permissions.has("Administrator") || botMember.roles.highest.position <= role.position) {
            throw new PermanentConfigError(`Bito가 안전하게 부여할 수 없는 역할입니다: ${role.name} (${role.id})`);
        }
    }
    for (const tier of config.attendance.tiers) {
        if (!tier.roleId) continue;
        const role = guild.roles.cache.get(tier.roleId);
        if (!role) throw new PermanentConfigError(`출석 등급 roleId를 찾을 수 없습니다: ${tier.roleId}`);
        if (role.managed || role.permissions.has(PermissionFlagsBits.Administrator) || botMember.roles.highest.position <= role.position) {
            throw new PermanentConfigError(`Bito가 안전하게 부여할 수 없는 출석 등급 역할입니다: ${role.name} (${role.id})`);
        }
    }
}

function startMemoryMonitor(): void {
    memoryTimer = setInterval(() => {
        const memory = process.memoryUsage();
        console.log(`[Memory] RSS=${Math.round(memory.rss / 1024 / 1024)}MB Heap=${Math.round(memory.heapUsed / 1024 / 1024)}MB`);
    }, 60 * 60 * 1000);
    memoryTimer.unref();
}

async function bootstrap(): Promise<void> {
    installProcessHandlers();
    const env = loadEnv();
    loadConfig();
    const catalog = loadCommandCatalog();
    client.commands = catalog.commandMap;
    console.log(`[Startup] 명령어 ${catalog.commandBodies.length}개 로드`);

    await initDB();
    const readyPromise = once(client, "clientReady");
    try {
        await client.login(env.TOKEN);
    } catch (error) {
        if ((error as { code?: string }).code === DiscordjsErrorCodes.TokenInvalid) {
            throw new PermanentConfigError("Discord TOKEN이 올바르지 않습니다.");
        }
        throw error;
    }
    await readyPromise;
    console.log(`[Startup] Discord 로그인 완료: ${client.user?.tag}`);
    await validateDiscordResources();

    client.on("interactionCreate", (interaction) => {
        void handleInteractionPipeline(client, interaction).catch((error) => {
            console.error("[Interaction] pipeline 실패:", error);
        });
    });

    const cafeteriaTask = startCafeteriaScheduler(client);
    const birthdayTask = startBirthdayScheduler(client);
    if (cafeteriaTask) schedulerTasks.push(cafeteriaTask);
    if (birthdayTask) schedulerTasks.push(birthdayTask);
    await startAttendanceTracker(client);
    startMemoryMonitor();

    const startupResults = await Promise.allSettled([
        syncTodayCafeteriaMessage(client),
        updateFriendListMessage(client, env.HOME_GUILD_ID),
    ]);
    startupResults.forEach((result, index) => {
        if (result.status === "rejected") {
            console.error(`[Startup] 초기 동기화 ${index + 1} 실패:`, result.reason);
            reportFatalDatabaseError(result.reason, "초기 패널 동기화 중 PostgreSQL 장애");
        }
    });
    runtimeStatus.setReady(true);
    console.log("[Startup] Bito 준비 완료");
}

void bootstrap().catch((error) => {
    const exitCode = error instanceof PermanentConfigError ? error.exitCode : 1;
    console.error(`[Startup] 부팅 실패 (exit=${exitCode}):`, error);
    void shutdown(exitCode);
});
