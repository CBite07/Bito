import { once } from "node:events";
import {
    Client,
    Collection,
    ButtonBuilder,
    ButtonStyle,
    DiscordjsErrorCodes,
    GatewayIntentBits,
    Options,
    Partials,
    PermissionFlagsBits,
    type PermissionResolvable,
} from "discord.js";
import type { Command } from "./commands/type";
import { updateFriendListMessage } from "./commands/friend";
import { getTodayMealService } from "./commands/todayMeal";
import { isFeatureActive } from "./config/features";
import { dispatchGuildAssignmentReminders } from "./domains/assignments/service";
import { initDB, disconnectDB } from "./utils/db";
import { getBrandConfig, getFeatureConfig, loadConfig } from "./utils/config";
import { loadEnv } from "./utils/env";
import { PermanentConfigError, formatError } from "./utils/errors";
import { loadCommandCatalog } from "./utils/commandRegistry";
import { handleInteractionPipeline } from "./pipeline/interactionPipeline";
import { startAttendanceTracker, stopAttendanceTracker } from "./features/attendance";
import { registerBirthdayJob } from "./features/birthdayScheduler";
import { handleProactiveDmMessage, runScheduledProactiveCheckin } from "./features/proactiveDm/engine";
import { getLogger, sanitizeText } from "./infra/logger";
import { AppScheduler } from "./infra/scheduler";
import { runtimeStatus } from "./runtime/status";
import { registerFatalReporter, reportFatalDatabaseError, reportFatalError } from "./runtime/fatal";
import { isSafeAssignableRole } from "./utils/roleSafety";

const logger = getLogger("bot");

class BitoClient extends Client {
    public commands = new Collection<string, Command>();

    constructor() {
        super({
            intents: [
                GatewayIntentBits.Guilds,
                GatewayIntentBits.GuildMembers,
                GatewayIntentBits.GuildVoiceStates,
                GatewayIntentBits.DirectMessages,
            ],
            partials: [Partials.Channel],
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

const client = new BitoClient();
const scheduler = new AppScheduler({ logger: getLogger("scheduler") });
let shuttingDown = false;
let fatal = false;

async function sendAdminAlert(title: string, message: string): Promise<void> {
    try {
        const channelId = loadConfig().admin.alertChannelId;
        if (!channelId || !client.isReady()) return;
        const channel = await client.channels.fetch(channelId).catch(() => null);
        if (!channel?.isTextBased() || !("send" in channel)) return;
        const sanitized = sanitizeText(message);
        await channel.send({
            content: `🚨 **${sanitizeText(title)}**\n${sanitized.slice(0, 1500)}`,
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
    logger.info("종료 시작", { exitCode });
    const forceTimer = setTimeout(() => process.exit(exitCode), 15_000);
    forceTimer.unref();
    try {
        await scheduler.stopAll();
        await stopAttendanceTracker(client);
        client.removeAllListeners("interactionCreate");
        client.removeAllListeners("messageCreate");
        client.destroy();
        await disconnectDB();
    } catch (error) {
        logger.error("종료 정리 실패", { error });
    } finally {
        clearTimeout(forceTimer);
        process.exit(exitCode);
    }
}

function installProcessHandlers(): void {
    registerFatalReporter((error, context) => {
        if (fatal) return;
        fatal = true;
        logger.error(`치명적 오류: ${context}`, { error });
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
    const brand = getBrandConfig();
    const guild = client.guilds.cache.get(env.HOME_GUILD_ID);
    if (!guild) throw new PermanentConfigError(`HOME_GUILD_ID 서버(${env.HOME_GUILD_ID})에 ${brand.name}가 참여하고 있지 않습니다.`);
    await Promise.all([
        assertTextChannel(config.birthday.channelId, "birthday.channelId"),
        assertTextChannel(config.friend.channelId, "friend.channelId"),
        ...(config.admin.alertChannelId ? [assertTextChannel(config.admin.alertChannelId, "admin.alertChannelId")] : []),
    ]);
    const botMember = guild.members.me ?? await guild.members.fetchMe();
    if (!botMember.permissions.has(PermissionFlagsBits.ManageRoles)) {
        throw new PermanentConfigError(`역할 기능과 출석 등급 조정을 위해 ${brand.name}에 ManageRoles 권한이 필요합니다.`);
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
        if (!isSafeAssignableRole(role, { guildId: guild.id, botHighestPosition: botMember.roles.highest.position })) {
            throw new PermanentConfigError(`안전하게 부여할 수 없는 역할입니다: ${role.name} (${role.id})`);
        }
    }
    for (const tier of config.attendance.tiers) {
        if (!tier.roleId) continue;
        const role = guild.roles.cache.get(tier.roleId);
        if (!role) throw new PermanentConfigError(`출석 등급 roleId를 찾을 수 없습니다: ${tier.roleId}`);
        if (!isSafeAssignableRole(role, { guildId: guild.id, botHighestPosition: botMember.roles.highest.position })) {
            throw new PermanentConfigError(`안전하게 부여할 수 없는 출석 등급 역할입니다: ${role.name} (${role.id})`);
        }
    }
}

async function bootstrap(): Promise<void> {
    installProcessHandlers();
    const env = loadEnv();
    const config = loadConfig();
    const brand = getBrandConfig();
    const features = getFeatureConfig();
    const catalog = loadCommandCatalog(features);
    client.commands = catalog.commandMap;
    logger.info("명령어 로드 완료", { botName: brand.name, commandCount: catalog.commandBodies.length });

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
    logger.info("Discord 로그인 완료", { tag: client.user?.tag });
    await validateDiscordResources();

    client.on("interactionCreate", (interaction) => {
        void handleInteractionPipeline(client, interaction).catch((error) => {
            logger.error("interaction pipeline 실패", { error });
        });
    });

    client.on("messageCreate", (message) => {
        void handleProactiveDmMessage(message).catch((error) => {
            logger.error("능동형 DM 메시지 처리 실패", { error });
        });
    });

    registerBirthdayJob(scheduler, client);
    await startAttendanceTracker(client, scheduler);

    if (isFeatureActive(features, "meal")) {
        const mealService = getTodayMealService(sendAdminAlert);
        mealService.registerScheduledSyncs(scheduler, {
            schedules: config.meal?.schedules,
            jitterMaxMs: config.meal?.jitterMaxMs,
        });
    }

    if (isFeatureActive(features, "assignments")) {
        scheduler.registerInterval({
            name: "assignment-reminders",
            intervalMs: 60_000,
            run: async () => {
                await dispatchGuildAssignmentReminders(client, env.HOME_GUILD_ID);
            },
        });
    }

    if (isFeatureActive(features, "proactive_dm") && isFeatureActive(features, "assignments")) {
        scheduler.registerCron({
            name: "proactive-assignment-checkin",
            schedule: "0 19 * * 1-5",
            run: async () => {
                await runScheduledProactiveCheckin(client, env.HOME_GUILD_ID);
            },
        });
    }

    scheduler.registerInterval({
        name: "memory-monitor",
        intervalMs: 60 * 60 * 1000,
        run: async () => {
            const memory = process.memoryUsage();
            logger.info("메모리 사용량", {
                rssMb: Math.round(memory.rss / 1024 / 1024),
                heapMb: Math.round(memory.heapUsed / 1024 / 1024),
            });
        },
    });

    const startupResults = await Promise.allSettled([
        updateFriendListMessage(client, env.HOME_GUILD_ID),
    ]);
    startupResults.forEach((result, index) => {
        if (result.status === "rejected") {
            logger.error("초기 패널 동기화 실패", { index: index + 1, error: result.reason });
            reportFatalDatabaseError(result.reason, "초기 패널 동기화 중 PostgreSQL 장애");
        }
    });
    runtimeStatus.setReady(true);
    if (isFeatureActive(features, "assignments")) {
        void scheduler.triggerNow("assignment-reminders").catch((error) => {
            logger.error("초기 과제 리마인드 복구 실행 실패", { error });
        });
    }
    logger.info(`${brand.name} 준비 완료`, { botName: brand.name, unofficial: brand.isUnofficial });
}

void bootstrap().catch((error) => {
    const exitCode = error instanceof PermanentConfigError ? error.exitCode : 1;
    logger.error("부팅 실패", { exitCode, error });
    void shutdown(exitCode);
});
