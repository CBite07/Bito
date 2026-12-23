import {
    SlashCommandBuilder,
    EmbedBuilder,
    ActionRowBuilder,
    ButtonBuilder,
    ButtonStyle,
    ChatInputCommandInteraction,
    PermissionFlagsBits,
    ColorResolvable,
} from "discord.js";
import { Command } from "./type";
import { formatBrandFooter } from "../config/brand";
import { isFeatureActive } from "../config/features";
import { getBrandConfig, getFeatureConfig, loadConfig } from "../utils/config";
import { deleteManagedMessage, getManagedMessage, saveManagedMessage } from "../domains/system/repository";
import { replyEphemeral, requireGuildId } from "../utils/command";
import { isSafeAssignableRole } from "../utils/roleSafety";

export const roleAssignCommand: Command = {
    data: new SlashCommandBuilder()
        .setName("역할선택창")
        .setDescription("역할 선택창 메시지를 생성합니다. (관리자 전용)")
        .setDefaultMemberPermissions(PermissionFlagsBits.Administrator),

    async execute(interaction: ChatInputCommandInteraction) {
        const guildId = await requireGuildId(interaction);
        if (!guildId || !interaction.guild || !interaction.channel || !("send" in interaction.channel) || !("messages" in interaction.channel)) return;
        if (!isFeatureActive(getFeatureConfig(), "role_panel")) {
            await replyEphemeral(interaction, "⚠️ 역할 선택창 기능이 현재 비활성화되어 있습니다.");
            return;
        }
        const config = loadConfig();
        const brand = getBrandConfig();
        const { roleButtons, embeds } = config;
        if (!roleButtons || !Array.isArray(roleButtons) || roleButtons.length === 0) {
            await interaction.reply({ content: "부여할 역할이 config.yaml에 설정되어 있지 않습니다.", flags: 64 });
            return;
        }

        const roleEmbedCfg = embeds?.roleAssignment || {
            title: "역할을 선택해주세요!",
            description: "아래 버튼을 클릭하여 본인에게 맞는 역할을 부여받거나 해제할 수 있습니다.",
            color: brand.colors.primary,
        };
        const roleEmbedTitle = roleEmbedCfg.title || "역할을 선택해주세요!";
        const roleEmbedDescription = roleEmbedCfg.description || "아래 버튼을 클릭하여 본인에게 맞는 역할을 부여받거나 해제할 수 있습니다.";
        const roleEmbedColor = (roleEmbedCfg.color || brand.colors.primary) as ColorResolvable;

        const embed = new EmbedBuilder()
            .setTitle(roleEmbedTitle)
            .setDescription(roleEmbedDescription)
            .setColor(roleEmbedColor);
        const footer = formatBrandFooter(brand);
        if (footer) embed.setFooter({ text: footer });

        // Filter valid styles and group buttons into rows (max 5 per row)
        const components: ActionRowBuilder<ButtonBuilder>[] = [];
        let currentRow = new ActionRowBuilder<ButtonBuilder>();

        const botMember = interaction.guild.members.me ?? await interaction.guild.members.fetchMe();
        const safeButtons = roleButtons.filter((button) => {
            const role = interaction.guild?.roles.cache.get(button.roleId);
            return !!role && isSafeAssignableRole(role, {
                guildId,
                botHighestPosition: botMember.roles.highest.position,
            });
        });
        if (safeButtons.length === 0) {
            await replyEphemeral(interaction, "부여 가능한 안전한 역할 버튼이 없습니다. 역할 계층과 설정을 확인해주세요.");
            return;
        }
        await interaction.deferReply({ flags: 64 });

        safeButtons.forEach((btnGroup, index: number) => {
            if (index > 0 && index % 5 === 0) {
                components.push(currentRow);
                currentRow = new ActionRowBuilder<ButtonBuilder>();
            }

            let btnStyle = ButtonStyle.Primary;
            if (btnGroup.style) {
                switch (btnGroup.style.toUpperCase()) {
                    case "SECONDARY": btnStyle = ButtonStyle.Secondary; break;
                    case "SUCCESS": btnStyle = ButtonStyle.Success; break;
                    case "DANGER": btnStyle = ButtonStyle.Danger; break;
                    default: btnStyle = ButtonStyle.Primary; break;
                }
            }

            const button = new ButtonBuilder()
                .setCustomId(`role_assign_${btnGroup.roleId}`)
                .setLabel(btnGroup.label || "역할")
                .setStyle(btnStyle);

            if (btnGroup.emoji) button.setEmoji(btnGroup.emoji);

            currentRow.addComponents(button);
        });

        if (currentRow.components.length > 0) {
            components.push(currentRow);
        }

        const payload = { embeds: [embed], components };
        const managed = await getManagedMessage(guildId, "role-assignment");
        if (managed) {
            const oldChannel = await interaction.client.channels.fetch(managed.channelId).catch(() => null);
            if (oldChannel?.isTextBased() && "messages" in oldChannel) {
                const oldMessage = await oldChannel.messages.fetch(managed.messageId).catch(() => null);
                if (oldMessage?.editable) {
                    await oldMessage.edit(payload);
                    await replyEphemeral(interaction, "기존 역할 선택창을 최신 설정으로 갱신했습니다.");
                    return;
                }
            }
            await deleteManagedMessage(guildId, "role-assignment");
        }
        const message = await interaction.channel.send(payload);
        await saveManagedMessage(guildId, "role-assignment", interaction.channel.id, message.id);
        await replyEphemeral(interaction, "역할 선택창을 생성했습니다.");
    },
};
