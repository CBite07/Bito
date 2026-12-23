import { REST, Routes } from "discord.js";
import { getLogger } from "../infra/logger";
import { loadCommandCatalog, registerCommandsIfChanged } from "./commandRegistry";
import { loadEnv } from "./env";

const logger = getLogger("deploy");

(async () => {
    try {
        const { TOKEN, CLIENT_ID, HOME_GUILD_ID } = loadEnv();
        const { commandBodies } = loadCommandCatalog();
        const rest = new REST({ version: "10" }).setToken(TOKEN);

        logger.info("홈 길드 명령어 동기화 시작", { commandCount: commandBodies.length });
        const result = await registerCommandsIfChanged({
            rest,
            applicationId: CLIENT_ID,
            guildId: HOME_GUILD_ID,
            desiredCommands: commandBodies,
            logger: (message) => logger.info(message),
        });

        if (result.updated) {
            logger.info("명령어 등록 완료", { commandCount: result.commandCount, hash: result.desiredHash.slice(0, 12) });
        } else {
            logger.info("명령어 변경 없음 — 등록 스킵", { hash: result.desiredHash.slice(0, 12) });
        }

        const globalRoute = Routes.applicationCommands(CLIENT_ID);
        const oldGlobalCommands = await rest.get(globalRoute) as { name: string }[];
        if (oldGlobalCommands.length > 0) {
            await rest.put(globalRoute, { body: [] });
            logger.info("과거 글로벌 명령어 제거 완료", { removedCount: oldGlobalCommands.length });
        }
    } catch (error) {
        logger.error("명령어 등록 실패", { error });
        process.exit(1);
    }
})();
