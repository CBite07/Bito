import { Collection, Interaction } from "discord.js";
import { handleFriendBookPagination, handleFriendBookSelect, handleFriendModalSubmit } from "../commands/friend";
import { Command } from "../commands/type";
import { handleRoleAssignment } from "../features/roleAssignment";
import { handleMassRoleConfirmation } from "../commands/massRole";
import { loadEnv } from "../utils/env";
import { replyEphemeral } from "../utils/command";
import { runtimeStatus } from "../runtime/status";
import {
    executeAutocompleteSafely,
    executeCommandSafely,
    executeInteractionSafely,
} from "../utils/command";

type CommandClient = {
    commands: Collection<string, Command>;
};

function isFriendModal(customId: string) {
    return customId === "friend_register_modal" || customId.startsWith("friend_search_modal_");
}

async function handleChatInput(client: CommandClient, interaction: Interaction) {
    if (!interaction.isChatInputCommand()) return false;

    const command = client.commands.get(interaction.commandName);
    if (!command) {
        console.warn(`[Interaction] 알 수 없는 커맨드: /${interaction.commandName}`);
        return true;
    }

    await executeCommandSafely(interaction, command);
    return true;
}

async function handleAutocomplete(client: CommandClient, interaction: Interaction) {
    if (!interaction.isAutocomplete()) return false;

    const command = client.commands.get(interaction.commandName);
    if (!command?.autocomplete) {
        if (!interaction.responded) {
            await interaction.respond([]).catch(() => undefined);
        }
        return true;
    }

    await executeAutocompleteSafely(interaction, interaction.commandName, command.autocomplete);
    return true;
}

async function handleButton(interaction: Interaction) {
    if (!interaction.isButton()) return false;

    if (interaction.customId.startsWith("massrole_confirm_")) {
        await executeInteractionSafely(interaction, interaction.customId, () => handleMassRoleConfirmation(interaction));
        return true;
    }

    if (interaction.customId.startsWith("role_assign_")) {
        await executeInteractionSafely(interaction, interaction.customId, async () => {
            await handleRoleAssignment(interaction);
        });
        return true;
    }

    if (interaction.customId.startsWith("friendbook_")) {
        await executeInteractionSafely(interaction, interaction.customId, async () => {
            await handleFriendBookPagination(interaction);
        });
        return true;
    }

    return false;
}

async function handleSelectMenu(interaction: Interaction) {
    if (!interaction.isStringSelectMenu()) return false;
    if (interaction.customId !== "friendbook_select") return false;
    await executeInteractionSafely(interaction, interaction.customId, () => handleFriendBookSelect(interaction));
    return true;
}

async function handleModal(interaction: Interaction) {
    if (!interaction.isModalSubmit()) return false;

    if (isFriendModal(interaction.customId)) {
        await executeInteractionSafely(interaction, interaction.customId, async () => {
            await handleFriendModalSubmit(interaction);
        });
        return true;
    }

    return false;
}

export async function handleInteractionPipeline(client: CommandClient, interaction: Interaction) {
    if (!runtimeStatus.ready) {
        if (interaction.isRepliable()) await replyEphemeral(interaction, "Bito가 시작 또는 종료 절차를 진행 중입니다. 잠시 후 다시 시도해주세요.");
        return;
    }
    const { HOME_GUILD_ID } = loadEnv();
    if (interaction.guildId !== HOME_GUILD_ID) {
        if (interaction.isRepliable()) await replyEphemeral(interaction, "Bito는 지정된 학교 서버에서만 사용할 수 있습니다.");
        return;
    }
    if (await handleChatInput(client, interaction)) return;
    if (await handleAutocomplete(client, interaction)) return;
    if (await handleSelectMenu(interaction)) return;
    if (await handleButton(interaction)) return;
    await handleModal(interaction);
}
