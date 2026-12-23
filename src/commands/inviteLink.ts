import {
    ActionRowBuilder,
    ButtonBuilder,
    ButtonStyle,
    EmbedBuilder,
    SlashCommandBuilder,
    type ChatInputCommandInteraction,
    type ColorResolvable,
} from "discord.js";
import { formatBrandFooter } from "../config/brand";
import { getBrandConfig, loadConfig } from "../utils/config";
import type { Command } from "./type";

export const inviteLinkCommand: Command = {
    data: new SlashCommandBuilder()
        .setName("초대링크")
        .setDescription("서버 초대 링크를 확인하고 복사할 수 있습니다."),

    async execute(interaction: ChatInputCommandInteraction): Promise<void> {
        const config = loadConfig();
        const brand = getBrandConfig();
        const inviteConfig = config.embeds?.invite;
        const embed = new EmbedBuilder()
            .setTitle(`🔗 ${inviteConfig?.title ?? "서버 초대 링크"}`)
            .setDescription(`${inviteConfig?.description ?? "친구들을 서버로 초대해보세요!"}\n\n\`\`\`\n${config.inviteLink}\n\`\`\``)
            .setColor((inviteConfig?.color ?? brand.colors.success) as ColorResolvable)
            .setTimestamp();
        const footer = formatBrandFooter(brand);
        if (footer) embed.setFooter({ text: footer });
        if (config.bannerUrl) embed.setImage(config.bannerUrl);

        const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
            new ButtonBuilder().setLabel("서버 참가하기").setStyle(ButtonStyle.Link).setURL(config.inviteLink),
        );
        await interaction.reply({ embeds: [embed], components: [row], flags: 64 });
    },
};
