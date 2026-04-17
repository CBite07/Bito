import {
    SlashCommandBuilder,
    EmbedBuilder,
    ChatInputCommandInteraction,
    TextChannel,
    ColorResolvable,
} from "discord.js";
import { Command } from "./type";
import pool from "../utils/db";
import { loadConfig, saveConfig } from "../utils/config";

export const inviteLinkCommand: Command = {
    data: new SlashCommandBuilder()
        .setName("초대링크")
        .setDescription("서버 초대 링크와 배너를 확인하고 복사할 수 있습니다."),

    async execute(interaction: ChatInputCommandInteraction) {
        const subcommand = interaction.options.getSubcommand(false);
        const config = loadConfig();
        if (!config) {
            await interaction.reply({ content: "설정 파일을 읽을 수 없습니다.", flags: 64 });
            return;
        }

        const inviteLink = config.inviteLink || "https://discord.gg/N8KbJY9QKg";

        if (subcommand === "업데이트") {
            const newLink = interaction.options.getString("링크", true);

            try {
                // Read config and overwrite
                config.inviteLink = newLink;
                saveConfig(config);

                await interaction.deferReply({ flags: 64 });

                const result = await pool.query(
                    `SELECT "channelId", "messageId" FROM "InviteMessage" WHERE "guildId" = $1`,
                    [interaction.guildId!]
                );

                let updatedCount = 0;
                let failedCount = 0;

                for (const record of result.rows) {
                    try {
                        const channel = await interaction.client.channels.fetch(record.channelId) as TextChannel;
                        if (channel) {
                            const message = await channel.messages.fetch(record.messageId);
                            if (message && message.editable) {
                                // 임베드도 업데이트
                                const inviteCfg = config.embeds?.invite || {};
                                const embedColor = (inviteCfg.color || "#00ff00") as ColorResolvable;
                                const updatedEmbed = new EmbedBuilder()
                                    .setTitle(inviteCfg.title || "서버 초대 링크")
                                    .setDescription(
                                        `${inviteCfg.description || "친구들을 서버로 초대해보세요!"}\n\n` +
                                        `아래 링크를 복사해서 친구를 초대하세요!\n\`\`\`\n${newLink}\n\`\`\``
                                    )
                                    .setColor(embedColor)
                                    .setImage(config.bannerUrl || null)
                                    .addFields({ name: "🔗 클릭해서 입장", value: `[서버 참가하기](${newLink})` })
                                    .setTimestamp();
                                await message.edit({ embeds: [updatedEmbed] });
                                updatedCount++;
                            } else {
                                failedCount++;
                            }
                        }
                    } catch (e) {
                        failedCount++;
                        // Might be deleted or no access
                    }
                }

                await interaction.editReply({
                    content: `초대 링크가 **${newLink}** 로 업데이트 되었습니다.\n기존 공유된 메시지 동기화(성공: ${updatedCount}, 실패/삭제: ${failedCount})`,
                });
            } catch (error) {
                console.error("Link Update Error", error);
                if (interaction.deferred) {
                    await interaction.editReply({ content: "❌ 링크 업데이트 중 오류가 발생했습니다." });
                } else {
                    await interaction.reply({ content: "❌ 링크 업데이트 중 오류가 발생했습니다.", flags: 64 });
                }
            }
            return;
        }

        // Default "보기" action
        const inviteConfig = config.embeds?.invite || {
            title: "서버 초대 링크",
            description: "친구들을 서버로 초대해보세요!",
            color: "#00ff00",
        };
        const inviteColor = (inviteConfig.color || "#00ff00") as ColorResolvable;

        const embed = new EmbedBuilder()
            .setTitle(`🔗 ${inviteConfig.title}`)
            .setDescription(
                `${inviteConfig.description}\n\n` +
                `아래 링크를 복사해서 친구를 초대하세요!\n` +
                `\`\`\`\n${inviteLink}\n\`\`\``       // 코드블록 → 복사 버튼이 생깁니다
            )
            .setColor(inviteColor)
            .setImage(config.bannerUrl || null)
            .addFields({ name: "🚀 클릭해서 바로 입장", value: `[서버 참가하기](${inviteLink})` })
            .setTimestamp();

        const reply = await interaction.reply({
            embeds: [embed],
            fetchReply: true,
        });

        // Save to DB for tracking auto-updates
        try {
            await pool.query(
                `INSERT INTO "InviteMessage" ("guildId", "channelId", "messageId")
                 VALUES ($1, $2, $3)
                 ON CONFLICT ("guildId", "messageId") DO NOTHING`,
                [reply.guildId!, reply.channelId, reply.id]
            );
        } catch (error) {
            console.error("DB Create Error:", error);
        }
    },
};
