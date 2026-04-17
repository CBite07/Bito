import { Collection, Interaction } from "discord.js";
import { handleAssignmentModalSubmit, handleAssignmentSync } from "../commands/assignment";
import { handleFriendBookPagination, handleFriendModalSubmit } from "../commands/friend";
import { Command } from "../commands/type";
import { handleInviteCopy, handleRoleAssignment } from "../features/roleAssignment";
import {
    executeAutocompleteSafely,
    executeCommandSafely,
    executeInteractionSafely,
} from "../utils/command";

type CommandClient = {
    commands: Collection<string, Command>;
};

function isAssignmentModal(customId: string) {
    return customId.startsWith("assignment_register_modal::") || customId.startsWith("assignment_edit_modal_");
}

function isFriendModal(customId: string) {
    return customId.startsWith("friend_register_modal");
}

async function handleChatInput(client: CommandClient, interaction: Interaction) {
    if (!interaction.isChatInputCommand()) return false;

    const command = client.commands.get(interaction.commandName);
    if (!command) {
        console.warn(`[Interaction] 알 수 없는 커맨드: /${interaction.commandName}`);
        return true;
    }

    await executeCommandSafely(interaction, interaction.commandName, command.execute);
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

    if (interaction.customId === "copy_invite") {
        await executeInteractionSafely(interaction, interaction.customId, async () => {
            await handleInviteCopy(interaction);
        });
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

    if (interaction.customId === "assignment_sync") {
        await executeInteractionSafely(interaction, "assignment_sync", async () => {
            await handleAssignmentSync(interaction);
        });
        return true;
    }

    return false;
}

async function handleModal(interaction: Interaction) {
    if (!interaction.isModalSubmit()) return false;

    if (isFriendModal(interaction.customId)) {
        await executeInteractionSafely(interaction, interaction.customId, async () => {
            await handleFriendModalSubmit(interaction);
        });
        return true;
    }

    if (isAssignmentModal(interaction.customId)) {
        await executeInteractionSafely(interaction, interaction.customId, async () => {
            await handleAssignmentModalSubmit(interaction);
        });
        return true;
    }

    return false;
}

export async function handleInteractionPipeline(client: CommandClient, interaction: Interaction) {
    if (await handleChatInput(client, interaction)) return;
    if (await handleAutocomplete(client, interaction)) return;
    if (await handleButton(interaction)) return;
    await handleModal(interaction);
}
