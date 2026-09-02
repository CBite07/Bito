import {
    AutocompleteInteraction,
    ChatInputCommandInteraction,
    InteractionReplyOptions,
    MessageFlags,
    RepliableInteraction,
} from "discord.js";
import { reportFatalDatabaseError } from "../runtime/fatal";

const DEFAULT_ERROR_MESSAGE = "❌ 명령어 처리 중 오류가 발생했습니다.";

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

import { Command } from "../commands/type";

export async function executeCommandSafely(
    interaction: ChatInputCommandInteraction,
    command: Command,
) {
    const startedAt = Date.now();
    const commandName = command.data.name;

    // 2차 권한 검증 (디스코드 UI 우회 방지)
    const defaultPermissions = command.data.toJSON().default_member_permissions;
    if (defaultPermissions && interaction.guildId) {
        const memberPermissions = interaction.memberPermissions;
        if (memberPermissions) {
            const required = BigInt(defaultPermissions);
            if (!memberPermissions.has(required)) {
                await replyEphemeral(interaction, "❌ 이 명령어를 실행할 권한이 없습니다.");
                return;
            }
        }
    }

    try {
        await command.execute(interaction);
    } catch (error) {
        console.error(`[Command] /${commandName} 실행 실패:`, error);
        reportFatalDatabaseError(error, `/${commandName} 처리 중 PostgreSQL 장애`);
        await replyEphemeral(interaction, DEFAULT_ERROR_MESSAGE).catch(() => {
            console.error(`[Command] /${commandName} 오류 응답 전송 실패`);
        });
        return;
    }

    const elapsed = Date.now() - startedAt;
    console.log(`[Command] /${commandName} 완료 (${elapsed}ms)`);
}

export async function executeAutocompleteSafely(
    interaction: AutocompleteInteraction,
    commandName: string,
    execute: AutocompleteExecutor,
) {
    try {
        await execute(interaction);
    } catch (error) {
        console.error(`[Autocomplete] /${commandName} 실행 실패:`, error);

        if (!interaction.responded) {
            await interaction.respond([]).catch(() => {
                console.error(`[Autocomplete] /${commandName} 빈 응답 전송 실패`);
            });
        }
    }
}

export async function executeInteractionSafely(
    interaction: RepliableInteraction,
    label: string,
    execute: InteractionExecutor,
    errorMessage = "❌ 요청 처리 중 오류가 발생했습니다.",
) {
    try {
        await execute();
    } catch (error) {
        console.error(`[Interaction] ${label} 실행 실패:`, error);
        reportFatalDatabaseError(error, `${label} 처리 중 PostgreSQL 장애`);
        await replyEphemeral(interaction, errorMessage).catch(() => {
            console.error(`[Interaction] ${label} 오류 응답 전송 실패`);
        });
    }
}
