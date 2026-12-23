import {
    SlashCommandBuilder,
    ChatInputCommandInteraction,
    TextChannel,
    PermissionFlagsBits,
} from "discord.js";
import { Command } from "./type";
import { getLogger } from "../infra/logger";
import { replyEphemeral } from "../utils/command";

const logger = getLogger("command:clear");

export const clearCommand: Command = {
    data: new SlashCommandBuilder()
        .setName("청소")
        .setDescription("채팅창의 메시지를 삭제합니다. (관리자 전용)")
        .addIntegerOption((opt) =>
            opt
                .setName("개수")
                .setDescription("지울 메시지 개수 (1~99)")
                .setRequired(true)
                .setMinValue(1)
                .setMaxValue(99)
        )
        .setDefaultMemberPermissions(PermissionFlagsBits.ManageMessages),

    async execute(interaction: ChatInputCommandInteraction) {
        const amount = interaction.options.getInteger("개수", true);
        const channel = interaction.channel as TextChannel;

        if (!channel || channel.isDMBased() || !("bulkDelete" in channel) || !("permissionsFor" in channel)) {
            await replyEphemeral(interaction, "❌ 이 명령어는 서버 텍스트 채널에서만 사용할 수 있습니다.");
            return;
        }

        const actorChannelPermissions = channel.permissionsFor(interaction.user.id);
        if (!actorChannelPermissions?.has(PermissionFlagsBits.ManageMessages)) {
            await replyEphemeral(interaction, "❌ 이 채널에서 메시지를 관리할 권한이 없습니다.");
            return;
        }
        const botId = interaction.client.user?.id;
        const botChannelPermissions = botId ? channel.permissionsFor(botId) : null;
        if (!botChannelPermissions?.has([PermissionFlagsBits.ManageMessages, PermissionFlagsBits.ReadMessageHistory])) {
            await replyEphemeral(interaction, "❌ 봇에 이 채널의 메시지 관리 및 기록 보기 권한이 부족합니다.");
            return;
        }

        try {
            await interaction.deferReply({ flags: 64 });

            // Fetch and delete messages
            const deleted = await channel.bulkDelete(amount, true);
            const skipped = amount - deleted.size;

            await interaction.editReply({
                content: `🧹 **${deleted.size}개** 삭제 완료${skipped > 0 ? ` · 14일 제한 등으로 **${skipped}개** 건너뜀` : ""}`,
            });
        } catch (error) {
            logger.error("메시지 일괄 삭제 실패", { channelId: channel.id, error });
            await replyEphemeral(interaction, "❌ 메시지 삭제 중 오류가 발생했습니다. 권한이 부족하거나 디스코드 서버 오류일 수 있습니다.");
        }
    },
};
