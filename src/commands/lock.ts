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

        if (!channel || channel.isDMBased() || !guild || !("permissionOverwrites" in channel)) {
            await replyEphemeral(interaction, "❌ 이 명령어는 서버 텍스트 채널에서만 사용할 수 있습니다.");
            return;
        }

        try {
            await interaction.deferReply();

            const everyoneRole = guild.roles.everyone;
            const directOverwrite = channel.permissionOverwrites.cache.get(everyoneRole.id);
            const isLocked = directOverwrite?.deny.has(PermissionFlagsBits.SendMessages) ?? false;

            if (!isLocked) {
                // Lock the channel
                await channel.permissionOverwrites.edit(everyoneRole, {
                    SendMessages: false,
                }, { reason: `Bito 채널 잠금 요청자: ${interaction.user.tag}` });

                const refreshed = await channel.fetch();
                const verified = refreshed.permissionOverwrites.cache.get(everyoneRole.id)?.deny.has(PermissionFlagsBits.SendMessages);
                if (!verified) throw new Error("잠금 권한 검증에 실패했습니다.");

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
                }, { reason: `Bito 채널 잠금 해제 요청자: ${interaction.user.tag}` });

                const refreshed = await channel.fetch();
                const stillDenied = refreshed.permissionOverwrites.cache.get(everyoneRole.id)?.deny.has(PermissionFlagsBits.SendMessages);
                if (stillDenied) throw new Error("잠금 해제 권한 검증에 실패했습니다.");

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
