import {
    AutocompleteInteraction,
    ChatInputCommandInteraction,
    InteractionReplyOptions,
    MessageFlags,
    RepliableInteraction,
} from "discord.js";
import { getLogger } from "../infra/logger";
import { reportFatalDatabaseError } from "../runtime/fatal";
import { getBrandConfig } from "./config";
import type { Command } from "../commands/type";

const logger = getLogger("command");

type GuildScopedInteraction = RepliableInteraction & { guildId: string | null };

type EphemeralReplyPayload = string | Omit<InteractionReplyOptions, "flags">;

type AutocompleteExecutor = (interaction: AutocompleteInteraction) => Promise<void>;

type InteractionExecutor = () => Promise<void>;

export async function replyEphemeral(interaction: RepliableInteraction, payload: EphemeralReplyPayload) {
    const normalizedPayload: InteractionReplyOptions =
        typeof payload === "string"
            ? { content: payload, flags: MessageFlags.Ephemeral }
            : { ...payload, flags: MessageFlags.Ephemeral };

    const editPayload = typeof payload === "string"
        ? { content: payload }
        : payload;

    if (interaction.deferred) {
        await interaction.editReply(editPayload);
        return;
    }

    if (interaction.replied) {
        await interaction.followUp(normalizedPayload);
        return;
    }

    await interaction.reply(normalizedPayload);
}

export async function requireGuildId(
    interaction: GuildScopedInteraction,
    emptyGuildMessage = "❌ 이 명령어는 서버에서만 사용할 수 있습니다.",
) {
    if (interaction.guildId) {
        return interaction.guildId;
    }

    await replyEphemeral(interaction, emptyGuildMessage);
    return null;
}

export async function executeCommandSafely(
    interaction: ChatInputCommandInteraction,
    command: Command,
) {
    const startedAt = Date.now();
    const commandName = command.data.name;

    // 2차 권한 검증 (디스코드 UI 우회 방지, fail-closed)
    const defaultPermissions = command.data.toJSON().default_member_permissions;
    if (defaultPermissions && interaction.guildId) {
        const memberPermissions = interaction.memberPermissions;
        const required = BigInt(defaultPermissions);
        if (!memberPermissions || !memberPermissions.has(required)) {
            await replyEphemeral(interaction, "❌ 이 명령어를 실행할 권한이 없습니다.");
            return;
        }
    }

    try {
        await command.execute(interaction);
    } catch (error) {
        logger.error(`/${commandName} 실행 실패`, { commandName, error });
        reportFatalDatabaseError(error, `/${commandName} 처리 중 PostgreSQL 장애`);
        await replyEphemeral(interaction, getBrandConfig().messages.defaultError).catch(() => {
            logger.error(`/${commandName} 오류 응답 전송 실패`, { commandName });
        });
        return;
    }

    const elapsed = Date.now() - startedAt;
    logger.info(`/${commandName} 완료`, { commandName, elapsedMs: elapsed });
}

export async function executeAutocompleteSafely(
    interaction: AutocompleteInteraction,
    commandName: string,
    execute: AutocompleteExecutor,
) {
    try {
        await execute(interaction);
    } catch (error) {
        logger.error(`/${commandName} 자동완성 실행 실패`, { commandName, error });

        if (!interaction.responded) {
            await interaction.respond([]).catch(() => {
                logger.error(`/${commandName} 빈 자동완성 응답 전송 실패`, { commandName });
            });
        }
    }
}

export async function executeInteractionSafely(
    interaction: RepliableInteraction,
    label: string,
    execute: InteractionExecutor,
    errorMessage = getBrandConfig().messages.interactionError,
) {
    try {
        await execute();
    } catch (error) {
        logger.error(`인터랙션 실행 실패`, { label, error });
        reportFatalDatabaseError(error, `${label} 처리 중 PostgreSQL 장애`);
        await replyEphemeral(interaction, errorMessage).catch(() => {
            logger.error("인터랙션 오류 응답 전송 실패", { label });
        });
    }
}
