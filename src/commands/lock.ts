import {
    SlashCommandBuilder,
    ChatInputCommandInteraction,
    TextChannel,
    PermissionFlagsBits,
    EmbedBuilder,
} from "discord.js";
import { Command } from "./type";
import { replyEphemeral } from "../utils/command";

export const lockCommand: Command = {
    data: new SlashCommandBuilder()
        .setName("잠금")
        .setDescription("현재 채널의 채팅을 잠급니다. (관리자 전용)")
        .setDefaultMemberPermissions(PermissionFlagsBits.ManageChannels),

    async execute(interaction: ChatInputCommandInteraction) {
        const channel = interaction.channel as TextChannel;
        const guild = interaction.guild;

        if (!channel || channel.isDMBased() || !guild) {
            await replyEphemeral(interaction, "❌ 이 명령어는 서버 텍스트 채널에서만 사용할 수 있습니다.");
            return;
        }

        try {
            await interaction.deferReply();

            const everyoneRole = guild.roles.everyone;
            const currentPerms = channel.permissionsFor(everyoneRole);

            // If SendMessages is currently allowed or not explicitly denied, we deny it (lock)
            const isLocked = !currentPerms?.has(PermissionFlagsBits.SendMessages);

            if (!isLocked) {
                // Lock the channel
                await channel.permissionOverwrites.edit(everyoneRole, {
                    SendMessages: false,
                });

                const lockEmbed = new EmbedBuilder()
                    .setColor(0xe74c3c)
                    .setTitle("🔒 채널 잠금")
                    .setDescription(
                        "이 채널의 채팅이 잠겼습니다.\n관리자에 의해 채팅 입력이 제한됩니다."
                    )
                    .setTimestamp();

                await interaction.editReply({ embeds: [lockEmbed] });
            } else {
                // Unlock the channel
                await channel.permissionOverwrites.edit(everyoneRole, {
                    SendMessages: null, // Reset to default
                });

                const unlockEmbed = new EmbedBuilder()
                    .setColor(0x2ecc71)
                    .setTitle("🔓 채널 잠금 해제")
                    .setDescription(
                        "이 채널의 잠금이 해제되었습니다.\n채팅 입력이 다시 가능합니다."
                    )
                    .setTimestamp();

                await interaction.editReply({ embeds: [unlockEmbed] });
            }
        } catch (error) {
            console.error("Channel Lock Error:", error);

            const errorEmbed = new EmbedBuilder()
                .setColor(0x95a5a6)
                .setTitle("❌ 오류 발생")
                .setDescription("채널 권한 변경 중 오류가 발생했습니다.")
                .setTimestamp();

            await interaction.editReply({ embeds: [errorEmbed] });
        }
    },
};
