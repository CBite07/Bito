import {
    SlashCommandBuilder,
    ChatInputCommandInteraction,
    PermissionFlagsBits,
} from "discord.js";
import { Command } from "./type";
import { replyEphemeral } from "../utils/command";

export const massRoleCommand: Command = {
    data: new SlashCommandBuilder()
        .setName("역할일괄부여")
        .setDescription("서버의 모든 멤버에게 동일한 역할을 한 번에 부여합니다. (관리자 전용)")
        .addRoleOption((opt) =>
            opt.setName("역할").setDescription("부여할 일괄 역할을 선택하세요.").setRequired(true)
        )
        .setDefaultMemberPermissions(PermissionFlagsBits.ManageRoles),

    async execute(interaction: ChatInputCommandInteraction) {
        const guild = interaction.guild;
        if (!guild) {
            await replyEphemeral(interaction, "서버 내에서만 가능합니다.");
            return;
        }

        const role = interaction.options.getRole("역할", true);

        // 제재 기능: 관리자 권한이 있는 역할을 일괄 부여하지 못하도록 차단
        const hasAdministratorPermission =
            typeof role.permissions === "string"
                ? (BigInt(role.permissions) & PermissionFlagsBits.Administrator) === PermissionFlagsBits.Administrator
                : role.permissions.has(PermissionFlagsBits.Administrator);

        if (hasAdministratorPermission) {
            await replyEphemeral(interaction, `❌ 보안상의 이유로 **관리자 권한**이 포함된 역할(\`${role.name}\`)은 일괄 부여할 수 없습니다.`);
            return;
        }

        const botMember = await guild.members.fetch(interaction.client.user!.id);

        // Check hierarchical role permission
        if (botMember.roles.highest.position <= role.position) {
            await replyEphemeral(interaction, `❌ 봇의 가장 높은 역할보다 **${role.name}** 역할의 순위가 같거나 높습니다. 역할 부여 권한이 부족합니다.`);
            return;
        }

        try {
            await interaction.deferReply({ flags: 64 });

            await guild.members.fetch(); // Ensure all members are cached
            let assignedCount = 0;
            let skipCount = 0;

            const members = Array.from(guild.members.cache.values());
            for (const member of members) {
                if (member.user.bot) continue; // Skip bots usually

                if (!member.roles.cache.has(role.id)) {
                    await member.roles.add(role.id).catch(() => { });
                    assignedCount++;
                } else {
                    skipCount++;
                }
            }

            await interaction.editReply({
                content: `✅ 총 **${assignedCount}명**에게 \`${role.name}\` 역할을 새롭게 부여했습니다.\n(이미 가지고 있던 유저 : ${skipCount}명 제외)`,
            });
        } catch (error) {
            console.error(error);
            await replyEphemeral(interaction, "❌ 역할 일괄 부여 중 오류가 발생했습니다.");
        }
    },
};
