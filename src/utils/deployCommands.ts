import { REST, Routes } from "discord.js";
import dotenv from "dotenv";
import {
    loadCommandCatalog,
    parseCommandScope,
    registerCommandsIfChanged,
    type CommandRegistrationScope,
} from "./commandRegistry";

dotenv.config();

function resolveEnv(primaryKey: string, aliases: string[] = []) {
    const primary = process.env[primaryKey]?.trim();
    if (primary) return primary;

    for (const alias of aliases) {
        const value = process.env[alias]?.trim();
        if (value) return value;
    }

    return null;
}

/**
 * 지정되지 않은 스코프의 기존 명령어를 빈 배열로 PUT하여 초기화합니다.
 * DISCORD_CLEAR_STALE_SCOPE=true 일 때만 실행됩니다.
 */
async function clearStaleScope(
    rest: REST,
    applicationId: string,
    currentScope: CommandRegistrationScope,
    guildId: string | null,
): Promise<void> {
    const staleScope: CommandRegistrationScope = currentScope === "global" ? "guild" : "global";

    if (staleScope === "guild" && !guildId) {
        console.log("[Deploy] DISCORD_CLEAR_STALE_SCOPE: guild 스코프 초기화를 건너뜁니다 (DISCORD_GUILD_ID 없음).");
        return;
    }

    const route =
        staleScope === "guild" && guildId
            ? Routes.applicationGuildCommands(applicationId, guildId)
            : Routes.applicationCommands(applicationId);

    // 삭제 전 현재 등록된 명령어 목록 확인
    try {
        const existing = (await rest.get(route)) as { name: string }[];
        if (!Array.isArray(existing) || existing.length === 0) {
            console.log(`[Deploy] DISCORD_CLEAR_STALE_SCOPE: ${staleScope} 스코프에 잔여 명령어가 없습니다.`);
            return;
        }

        console.log(
            `[Deploy] DISCORD_CLEAR_STALE_SCOPE: ${staleScope} 스코프의 기존 명령어 ${existing.length}개를 초기화합니다:`,
            existing.map((c) => c.name).join(", "),
        );

        await rest.put(route, { body: [] });
        console.log(`[Deploy] DISCORD_CLEAR_STALE_SCOPE: ${staleScope} 스코프 명령어 초기화 완료.`);
    } catch (err) {
        console.error(`[Deploy] DISCORD_CLEAR_STALE_SCOPE: ${staleScope} 스코프 초기화 실패:`, err);
    }
}

(async () => {
    try {
        const token = resolveEnv("DISCORD_BOT_TOKEN", ["TOKEN"]);
        const clientId = resolveEnv("DISCORD_CLIENT_ID", ["CLIENT_ID"]);
        const guildId = resolveEnv("DISCORD_GUILD_ID", ["HOME_GUILD_ID"]);
        const scope = parseCommandScope(process.env.DISCORD_COMMAND_SCOPE);
        const shouldClearStaleScope =
            process.env.DISCORD_CLEAR_STALE_SCOPE?.trim().toLowerCase() === "true";

        if (!token || !clientId) {
            console.error("Missing DISCORD_BOT_TOKEN(TOKEN) or DISCORD_CLIENT_ID(CLIENT_ID) in environment.");
            process.exit(1);
            return;
        }

        if (!scope) {
            console.error("DISCORD_COMMAND_SCOPE=global|guild 값을 명시해주세요.");
            process.exit(1);
            return;
        }

        if (scope === "guild" && !guildId) {
            console.error("DISCORD_COMMAND_SCOPE=guild 인 경우 DISCORD_GUILD_ID(HOME_GUILD_ID)가 필요합니다.");
            process.exit(1);
            return;
        }

        const { commandBodies } = loadCommandCatalog();
        const rest = new REST({ version: "10" }).setToken(token);

        console.log(`[Deploy] 명령어 ${commandBodies.length}개를 검사합니다. scope=${scope}`);
        const result = await registerCommandsIfChanged({
            rest,
            applicationId: clientId,
            scope,
            guildId: guildId ?? undefined,
            desiredCommands: commandBodies,
            logger: (message) => console.log(`[Deploy] ${message}`),
        });

        if (result.updated) {
            console.log(`[Deploy] 명령어 등록 완료 (${result.commandCount}개, hash=${result.desiredHash.slice(0, 12)})`);
        } else {
            console.log(`[Deploy] 명령어 변경 없음 — 등록 스킵 (hash=${result.desiredHash.slice(0, 12)})`);
        }

        // 스코프 전환 시 잔여 명령어 초기화 (1회성, 명시적 활성화 필요)
        if (shouldClearStaleScope) {
            await clearStaleScope(rest, clientId, scope, guildId);
        }
    } catch (error) {
        console.error("[Deploy] 명령어 등록 실패:", error);
        process.exit(1);
    }
})();
