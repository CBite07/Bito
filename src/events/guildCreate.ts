import { ChannelType, Client, Guild, PermissionFlagsBits, TextChannel } from "discord.js";
import { loadConfig } from "../utils/config";

export async function handleGuildCreate(client: Client, guild: Guild) {
    const config = loadConfig();

    if (!config.introduction || !config.introduction.content) return;

    // Find a suitable channel to send the introduction
    let targetChannel: TextChannel | undefined;

    // First try the system channel
    if (guild.systemChannel && guild.systemChannel.permissionsFor(client.user!)?.has(PermissionFlagsBits.SendMessages)) {
        targetChannel = guild.systemChannel as TextChannel;
    } else {
        // Find the first text channel where the bot can send messages
        const textChannels = guild.channels.cache.filter((channel) => channel.type === ChannelType.GuildText);
        for (const [, channel] of textChannels) {
            if (channel.permissionsFor(client.user!)?.has(PermissionFlagsBits.SendMessages)) {
                targetChannel = channel as TextChannel;
                break;
            }
        }
    }

    if (targetChannel) {
        try {
            await targetChannel.send(config.introduction.content);
        } catch (error) {
            console.error("Failed to send introduction message:", error);
        }
    }
}
