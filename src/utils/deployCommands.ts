import { REST, Routes } from "discord.js";
import { loadCommandCatalog, registerCommandsIfChanged } from "./commandRegistry";
import { loadEnv } from "./env";

(async () => {
    try {
        const { TOKEN, CLIENT_ID, HOME_GUILD_ID } = loadEnv();
        const { commandBodies } = loadCommandCatalog();
        const rest = new REST({ version: "10" }).setToken(TOKEN);

        console.log(`[Deploy] 명령어 ${commandBodies.length}개를 홈 길드에 동기화합니다.`);
        const result = await registerCommandsIfChanged({
            rest,
            applicationId: CLIENT_ID,
            guildId: HOME_GUILD_ID,
            desiredCommands: commandBodies,
            logger: (message) => console.log(`[Deploy] ${message}`),
        });

        if (result.updated) {
            console.log(`[Deploy] 명령어 등록 완료 (${result.commandCount}개, hash=${result.desiredHash.slice(0, 12)})`);
        } else {
            console.log(`[Deploy] 명령어 변경 없음 — 등록 스킵 (hash=${result.desiredHash.slice(0, 12)})`);
        }

        const globalRoute = Routes.applicationCommands(CLIENT_ID);
        const oldGlobalCommands = await rest.get(globalRoute) as { name: string }[];
        if (oldGlobalCommands.length > 0) {
            await rest.put(globalRoute, { body: [] });
            console.log(`[Deploy] 단일 길드 전환을 위해 과거 글로벌 명령어 ${oldGlobalCommands.length}개를 제거했습니다.`);
        }

    } catch (error) {
        console.error("[Deploy] 명령어 등록 실패:", error);
        process.exit(1);
    }
})();
