import {
    Client,
    GatewayIntentBits,
    Partials,
    Collection,
    REST,
    Options,
} from "discord.js";
import dotenv from "dotenv";
import { handleGuildCreate } from "./events/guildCreate";
import { hasAssignmentSchema, initDB, disconnectDB } from "./utils/db";
import { startCafeteriaScheduler, syncTodayCafeteriaMessage } from "./features/cafeteriaScheduler";
import { startBirthdayScheduler } from "./features/birthdayScheduler";
import { startAssignmentScheduler } from "./features/assignmentScheduler";
import {
    startAssignmentSheetSyncWorker,
    drainAssignmentSheetSyncWorker,
} from "./features/assignmentSheetSync";
import { startSheetsInputScheduler } from "./features/sheetsInputScheduler";
import { isGoogleSheetsSyncEnabled } from "./integrations/googleSheets/client";
import { updateFriendListMessage } from "./commands/friend";
import { syncAllAssignmentMessages } from "./commands/assignment";
import { Command } from "./commands/type";
import { loadConfig } from "./utils/config";
import { handleInteractionPipeline } from "./pipeline/interactionPipeline";
import {
    loadCommandCatalog,
    parseBooleanEnv,
    parseCommandScope,
    registerCommandsIfChanged,
} from "./utils/commandRegistry";

console.log("[SYSTEM] Loading environment variables...");
dotenv.config();

// ─────────────────────────────────────────────
// 전역 오류 핸들러 등록 (2단계)
// dotenv.config() 직후, 가장 먼저 등록해야 bootstrapping 단계 오류도 잡힘
// ─────────────────────────────────────────────

/** 슬라이딩 윈도우 기반 unhandledRejection 카운터 */
const rejectionWindow: number[] = [];
const REJECTION_WINDOW_MS = 5 * 60 * 1000; // 5분
const REJECTION_WARN_THRESHOLD = parseInt(process.env.UNHANDLED_REJECTION_WARN_THRESHOLD ?? "10", 10);

/** 재진입 방지 플래그 */
let isShuttingDown = false;
let isFatalShuttingDown = false;

function classifyError(reason: unknown): "discord-permanent" | "discord-transient" | "general" {
    if (!reason || typeof reason !== "object") return "general";
    const err = reason as { code?: number; status?: number; name?: string };

    // Discord API 영구 실패 코드 (Feedback 5)
    const permanentDiscordCodes = [10003, 10008, 10062, 50001, 50013];
    if (typeof err.code === "number" && permanentDiscordCodes.includes(err.code)) {
        return "discord-permanent";
    }

    // DiscordAPIError / HTTPError 계열
    if (err.name === "DiscordAPIError" || err.name === "HTTPError") {
        return "discord-transient";
    }

    return "general";
}

function registerProcessErrorHandlers(): void {
    // ── unhandledRejection ───────────────────────────────
    process.on("unhandledRejection", (reason: unknown, _promise: Promise<unknown>) => {
        const now = Date.now();
        const errorType = classifyError(reason);
        const err = reason instanceof Error ? reason : new Error(String(reason));

        const logFields = {
            timestamp: new Date(now).toISOString(),
            type: "unhandledRejection",
            errorName: err.name,
            errorMessage: err.message,
            errorCode: (reason as { code?: number })?.code,
            errorType,
        };

        if (errorType === "discord-permanent") {
            console.warn("[ERROR] unhandledRejection (Discord 영구 실패 — 무시):", logFields);
        } else if (errorType === "discord-transient") {
            console.warn("[ERROR] unhandledRejection (Discord 일시 오류):", logFields);
        } else {
            console.error("[ERROR] unhandledRejection:", logFields, "\nStack:", err.stack);
        }

        // 슬라이딩 윈도우 카운터 (5분 내 누적 횟수 추적)
        rejectionWindow.push(now);
        const windowStart = now - REJECTION_WINDOW_MS;
        while (rejectionWindow.length > 0 && (rejectionWindow[0] ?? 0) < windowStart) {
            rejectionWindow.shift();
        }
        if (rejectionWindow.length >= REJECTION_WARN_THRESHOLD) {
            console.error(
                `[ALERT] unhandledRejection이 최근 5분 내 ${rejectionWindow.length}회 감지되었습니다.` +
                " 봇 재시작을 검토하세요.",
            );
        }
    });

    // ── uncaughtException ───────────────────────────────
    process.on("uncaughtException", (error: Error, origin: string) => {
        console.error("[FATAL] uncaughtException:", {
            timestamp: new Date().toISOString(),
            type: "uncaughtException",
            errorName: error.name,
            errorMessage: error.message,
            origin,
            stack: error.stack,
        });

        // 복구 불가 — graceful shutdown 후 PM2 재기동
        performFatalShutdown();
    });

    // ── warning ─────────────────────────────────────────
    process.on("warning", (warning: Error) => {
        const fields = {
            timestamp: new Date().toISOString(),
            type: "warning",
            warningName: warning.name,
            warningMessage: warning.message,
            warningCode: (warning as NodeJS.ErrnoException).code,
        };

        console.warn("[WARN] Node.js warning:", fields);

        if (warning.name === "MaxListenersExceededWarning") {
            console.error(
                "[ALERT] EventEmitter 리스너 누수 가능성 감지. 이벤트 중복 등록 여부를 확인하세요.",
                { warningMessage: warning.message },
            );
        }

        if (warning.name === "DeprecationWarning") {
            console.warn("[WARN] DeprecationWarning 스택 트레이스:", warning.stack);
        }
    });

    console.log("[SYSTEM] Process error handlers registered.");
}

// 프로세스 핸들러를 가장 먼저 등록
registerProcessErrorHandlers();

// ─────────────────────────────────────────────
// Discord 클라이언트 초기화
// ─────────────────────────────────────────────

function resolveEnv(primaryKey: string, aliases: string[] = []) {
    const primary = process.env[primaryKey]?.trim();
    if (primary) return primary;

    for (const alias of aliases) {
        const value = process.env[alias]?.trim();
        if (value) return value;
    }

    return null;
}

const botToken = resolveEnv("TOKEN", ["DISCORD_BOT_TOKEN"]);
const homeGuildId = resolveEnv("HOME_GUILD_ID", ["DISCORD_GUILD_ID"]);

class BitoClient extends Client {
    public commands: Collection<string, Command>;

    constructor() {
        super({
            intents: [
                GatewayIntentBits.Guilds,
                GatewayIntentBits.GuildMessages,
            ],
            partials: [Partials.Message, Partials.Channel, Partials.Reaction],
            makeCache: Options.cacheWithLimits({
                ...Options.DefaultMakeCacheSettings,
                MessageManager: 30,
                PresenceManager: 0,
                ThreadManager: 10,
                GuildInviteManager: 0,
                GuildBanManager: 0,
                GuildStickerManager: 0,
                VoiceStateManager: 0,
                ReactionManager: 0,
                ReactionUserManager: 0,
            }),
        });
        this.commands = new Collection();
    }
}

export const client = new BitoClient();

function logStartup(step: string, message: string) {
    console.log(`[Startup] [${step}] ${message}`);
}

function logStartupError(step: string, error: unknown) {
    console.error(`[Startup] [${step}] 실패:`, error);
}

async function runStartupSyncs(client: BitoClient, assignmentEnabled: boolean) {
    const fallbackGuildIds = homeGuildId ? [homeGuildId] : [];
    const startupJobs = [
        {
            name: "cafeteria",
            run: () => syncTodayCafeteriaMessage(client),
        },
        {
            name: "assignment",
            run: () =>
                assignmentEnabled
                    ? syncAllAssignmentMessages(client, fallbackGuildIds)
                    : Promise.resolve(),
        },
        {
            name: "friend",
            run: () =>
                homeGuildId
                    ? updateFriendListMessage(client, homeGuildId)
                    : Promise.resolve(),
        },
    ];

    logStartup("sync", `${startupJobs.length}개 초기 동기화를 병렬 실행합니다.`);

    const results = await Promise.allSettled(
        startupJobs.map(async (job) => {
            logStartup(job.name, "시작");
            await job.run();
            logStartup(job.name, "완료");
        }),
    );

    results.forEach((result, index) => {
        if (result.status === "rejected") {
            logStartupError(startupJobs[index]?.name ?? "unknown", result.reason);
        }
    });
}

client.once("clientReady", async () => {
    console.log(`[READY] Logged in as ${client.user?.tag}!`);
    let assignmentSchemaReady = false;
    let commandBodies: ReturnType<Command["data"]["toJSON"]>[] = [];

    try {
        const catalog = loadCommandCatalog();
        client.commands = catalog.commandMap;
        commandBodies = catalog.commandBodies;
        console.log(`[SYSTEM] Loaded ${commandBodies.length} slash commands.`);
    } catch (error) {
        console.error("[FATAL] 명령어 카탈로그 로드 실패:", error);
        process.exit(1);
        return;
    }

    // DB 초기화
    try {
        console.log("[SYSTEM] Initializing database...");
        await initDB();
        assignmentSchemaReady = await hasAssignmentSchema();
    } catch (err) {
        console.error("[DB] Failed to initialize database — bot will continue without DB:", err);
    }

    // 시작 메모리 로그
    const startMem = process.memoryUsage();
    console.log(
        `[Memory] 시작: RSS=${Math.round(startMem.rss / 1024 / 1024)}MB` +
        ` HeapUsed=${Math.round(startMem.heapUsed / 1024 / 1024)}MB` +
        ` HeapTotal=${Math.round(startMem.heapTotal / 1024 / 1024)}MB`,
    );

    // 1시간마다 메모리 현황 로그
    const memMonitorTimer = setInterval(() => {
        const mem = process.memoryUsage();
        console.log(
            `[Memory] 현황: RSS=${Math.round(mem.rss / 1024 / 1024)}MB` +
            ` HeapUsed=${Math.round(mem.heapUsed / 1024 / 1024)}MB` +
            ` HeapTotal=${Math.round(mem.heapTotal / 1024 / 1024)}MB`,
        );
    }, 60 * 60 * 1000);
    memMonitorTimer.unref();

    // 스케줄러 시작
    startCafeteriaScheduler(client);
    startBirthdayScheduler(client);
    if (assignmentSchemaReady) {
        startAssignmentScheduler(client);
        startAssignmentSheetSyncWorker();
        if (isGoogleSheetsSyncEnabled()) {
            startSheetsInputScheduler(client);
        }
    } else {
        console.warn("[Assignment] 스키마가 준비되지 않아 과제 스케줄러를 건너뜁니다.");
    }

    await runStartupSyncs(client, assignmentSchemaReady);

    // 런타임 명령어 등록 (선택적)
    const shouldRegisterCommandsOnBoot =
        parseBooleanEnv(process.env.REGISTER_COMMANDS_ON_BOOT ?? process.env.REGISTER_COMMANDS) === true;

    if (!shouldRegisterCommandsOnBoot) {
        console.log("[SYSTEM] 런타임 명령어 등록이 비활성화되어 있어 건너뜁니다. (REGISTER_COMMANDS_ON_BOOT=false)");
        return;
    }

    if (!botToken) {
        console.error("[FATAL] TOKEN 또는 DISCORD_BOT_TOKEN 환경변수가 필요합니다.");
        return;
    }

    const commandScope = parseCommandScope(process.env.DISCORD_COMMAND_SCOPE);
    if (!commandScope) {
        console.error("[FATAL] REGISTER_COMMANDS_ON_BOOT=true 인 경우 DISCORD_COMMAND_SCOPE=global|guild 설정이 필요합니다.");
        return;
    }

    const commandClientId = resolveEnv("DISCORD_CLIENT_ID", ["CLIENT_ID"]) ?? client.user?.id ?? null;
    if (!commandClientId) {
        console.error("[FATAL] 명령어 등록용 application id를 찾을 수 없습니다. DISCORD_CLIENT_ID를 설정해주세요.");
        return;
    }

    if (commandScope === "guild" && !homeGuildId) {
        console.error("[FATAL] DISCORD_COMMAND_SCOPE=guild 인 경우 DISCORD_GUILD_ID(또는 HOME_GUILD_ID)가 필요합니다.");
        return;
    }

    const rest = new REST({ version: "10" }).setToken(botToken);
    try {
        await registerCommandsIfChanged({
            rest,
            applicationId: commandClientId,
            scope: commandScope,
            guildId: homeGuildId ?? undefined,
            desiredCommands: commandBodies,
            logger: (message) => console.log(message),
        });
    } catch (error) {
        console.error("Failed to register application commands:", error);
    }
});

client.on("guildCreate", async (guild) => {
    await handleGuildCreate(client, guild);
});

client.on("messageDelete", async (message) => {
    const config = loadConfig();
    const friendBookChannelId = config.friend?.channelId ?? config.friendNotebookChannelId;
    if (!friendBookChannelId || message.channelId !== friendBookChannelId) return;
    if (!message.guildId) return;

    updateFriendListMessage(client, message.guildId).catch((error) => {
        console.error("[Friend] 메시지 삭제 후 목록 동기화 실패:", error);
    });
});

client.on("interactionCreate", async (interaction) => {
    await handleInteractionPipeline(client, interaction);
});

// ─────────────────────────────────────────────
// Graceful Shutdown (2단계 강화)
// ─────────────────────────────────────────────

const GRACEFUL_SHUTDOWN_TIMEOUT_MS = 10_000;
const FATAL_SHUTDOWN_TIMEOUT_MS = 5_000;

async function performGracefulShutdown(exitCode: number): Promise<void> {
    if (isShuttingDown) return;
    isShuttingDown = true;

    console.log(`[SYSTEM] Shutting down... (exitCode=${exitCode})`);

    // 강제 종료 백업 타이머
    const forceExitTimer = setTimeout(() => {
        console.error("[SYSTEM] Graceful shutdown 타임아웃 — 강제 종료합니다.");
        process.exit(exitCode);
    }, GRACEFUL_SHUTDOWN_TIMEOUT_MS);
    forceExitTimer.unref();

    try {
        // in-flight batchFlush 완료 대기 후 종료 (Feedback 4)
        await drainAssignmentSheetSyncWorker(8_000);
        await disconnectDB();
    } catch (err) {
        console.error("[SYSTEM] Shutdown 중 정리 오류:", err);
    }

    clearTimeout(forceExitTimer);
    process.exit(exitCode);
}

function performFatalShutdown(): void {
    if (isFatalShuttingDown) return;
    isFatalShuttingDown = true;

    // 강제 종료 백업 (uncaughtException 핸들러 내에서는 async/await 직접 사용 불가)
    const forceExitTimer = setTimeout(() => {
        console.error("[FATAL] Fatal shutdown 타임아웃 — 강제 종료합니다.");
        process.exit(1);
    }, FATAL_SHUTDOWN_TIMEOUT_MS);
    forceExitTimer.unref();

    // Promise.race로 비동기 정리 (타임아웃 초과 시 백업 타이머가 종료)
    Promise.resolve()
        .then(() => drainAssignmentSheetSyncWorker(3_000))
        .then(() => disconnectDB())
        .catch((err) => {
            console.error("[FATAL] Fatal shutdown 정리 오류:", err);
        })
        .finally(() => {
            clearTimeout(forceExitTimer);
            process.exit(1);
        });
}

process.on("SIGINT", () => void performGracefulShutdown(0));
process.on("SIGTERM", () => void performGracefulShutdown(0));

console.log("[SYSTEM] Attempting to log into Discord...");
if (!botToken) {
    console.error("[FATAL] TOKEN 또는 DISCORD_BOT_TOKEN 환경변수가 필요합니다.");
    process.exit(1);
}

client.login(botToken).catch((error) => {
    console.error("[FATAL] Required bot token is missing or login failed:", error);
});
