import { SlashCommandBuilder, ChatInputCommandInteraction, EmbedBuilder } from "discord.js";
import { Command } from "./type";
import { getCafeteriaMenu } from "../features/cafeteriaScheduler";
import { loadConfig } from "../utils/config";
import { replyEphemeral } from "../utils/command";

export const cafeteriaCommand: Command = {
    data: new SlashCommandBuilder()
        .setName("학식")
        .setDescription("대림대학교 학생식당 메뉴를 확인합니다.")
        .addStringOption(option =>
            option.setName("옵션")
                .setDescription("확인할 메뉴를 선택하세요.")
                .setRequired(true)
                .addChoices(
                    { name: '오늘의 급식', value: 'today' },
                    { name: '내일의 급식', value: 'tomorrow' },
                    { name: '바로가기 링크 받기', value: 'link' }
                )
        ),

    async execute(interaction: ChatInputCommandInteraction) {
        await interaction.deferReply({ flags: 64 });

        const option = interaction.options.getString("옵션", true);

        try {
            const config = loadConfig();
            const cafeteria = config.cafeteria;

            if (!cafeteria?.pageUrl) {
                await interaction.editReply({ content: "❌ 설정 파일에 학식 URL이 구성되어 있지 않습니다." });
                return;
            }

            if (option === "link") {
                const embed = new EmbedBuilder()
                    .setTitle("🍽️ 대림대학교 학식 바로가기")
                    .setDescription(`[👉 여기를 클릭하여 학식 페이지로 이동하세요](${cafeteria.pageUrl})`)
                    .setColor(0x237EFF)
                    .setFooter({ text: "대림대학교 학생식당" })
                    .setTimestamp();

                await interaction.editReply({ embeds: [embed] });
                return;
            }

            const offsetDays = option === "tomorrow" ? 1 : 0;
            const embed = await getCafeteriaMenu(offsetDays);

            if (!embed) {
                const dateStr = option === "tomorrow" ? "내일은" : "오늘은";
                await interaction.editReply({ content: `❌ ${dateStr} 주말이라 학식을 운영하지 않습니다.` });
                return;
            }

            await interaction.editReply({ embeds: [embed] });
        } catch (error) {
            console.error("[Menu Command] Error:", error);
            await replyEphemeral(interaction, "❌ 학식 정보를 불러오는 중 오류가 발생했습니다.");
        }
    },
};
