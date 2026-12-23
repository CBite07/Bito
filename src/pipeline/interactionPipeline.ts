import { Collection, Interaction } from "discord.js";
import { handleFriendBookPagination, handleFriendBookSelect, handleFriendModalSubmit } from "../commands/friend";
import { Command } from "../commands/type";
import { isFeatureActive } from "../config/features";
import { handleRoleAssignment } from "../features/roleAssignment";
import { handleMassRoleConfirmation } from "../commands/massRole";
import { getLogger } from "../infra/logger";
import { getBrandConfig, getFeatureConfig } from "../utils/config";
import { loadEnv } from "../utils/env";
import { replyEphemeral } from "../utils/command";
import { runtimeStatus } from "../runtime/status";
import { SlidingWindowRateLimiter } from "../utils/rateLimit";
import {
    executeAutocompleteSafely,
    executeCommandSafely,
    executeInteractionSafely,
} from "../utils/command";

const logger = getLogger("interaction");

const defaultRateLimiter = new SlidingWindowRateLimiter({
    maxRequests: 8,
    windowMs: 10_000,
});

type CommandClient = {
    commands: Collection<string, Command>;
};

export type InteractionPipelineOptions = {
    homeGuildId?: string;
    rateLimiter?: SlidingWindowRateLimiter;
};

function isFriendModal(customId: string) {
    return (
        customId === "friend_register_modal" ||
        customId === "friend_search_modal" ||
        customId.startsWith("friend_search_modal_")
    );
}

async function handleChatInput(client: CommandClient, interaction: Interaction) {
    if (!interaction.isChatInputCommand()) return false;

    const command = client.commands.get(interaction.commandName);
    if (!command) {
        logger.warn("알 수 없는 커맨드 수신", { commandName: interaction.commandName });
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
        if (!isFeatureActive(getFeatureConfig(), "role_panel")) {
            await replyEphemeral(interaction, "⚠️ 역할 선택 기능이 현재 비활성화되어 있습니다.");
            return true;
        }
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

export async function handleInteractionPipeline(
    client: CommandClient,
    interaction: Interaction,
    options: InteractionPipelineOptions = {},
) {
    const brand = getBrandConfig();
    if (!runtimeStatus.ready) {
        if (interaction.isRepliable()) await replyEphemeral(interaction, brand.messages.startingOrStopping);
        return;
    }
    const homeGuildId = options.homeGuildId ?? loadEnv().HOME_GUILD_ID;
    if (interaction.guildId !== homeGuildId) {
        if (interaction.isRepliable()) await replyEphemeral(interaction, brand.messages.guildOnly);
        return;
    }
    if (!interaction.isAutocomplete()) {
        const limiter = options.rateLimiter ?? defaultRateLimiter;
        const rateLimit = limiter.consume(`${interaction.guildId}:${interaction.user.id}`);
        if (!rateLimit.allowed) {
            if (interaction.isRepliable()) {
                const seconds = Math.ceil(rateLimit.retryAfterMs / 1000);
                await replyEphemeral(interaction, brand.messages.rateLimited(seconds));
            }
            return;
        }
    }
    if (await handleChatInput(client, interaction)) return;
    if (await handleAutocomplete(client, interaction)) return;
    if (await handleSelectMenu(interaction)) return;
    if (await handleButton(interaction)) return;
    await handleModal(interaction);
}
