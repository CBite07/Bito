import { ButtonInteraction, PermissionFlagsBits } from "discord.js";
import { loadConfig } from "../utils/config";

export async function handleRoleAssignment(interaction: ButtonInteraction) {
    if (!interaction.customId.startsWith("role_assign_")) return;

    const roleId = interaction.customId.replace("role_assign_", "");
    if (!interaction.guild) {
        await interaction.reply({ content: "서버 안에서만 사용할 수 있습니다.", flags: 64 });
        return;
    }
    const config = loadConfig();
    const roleConfig = config.roleButtons?.find((r) => r.roleId === roleId);
    if (!roleConfig) {
        await interaction.reply({ content: "설정에 등록되지 않은 역할 버튼입니다.", flags: 64 });
        return;
    }
    const roleName = roleConfig?.label || "역할";
    const role = interaction.guild.roles.cache.get(roleId);
    const botMember = interaction.guild.members.me ?? await interaction.guild.members.fetchMe();
    if (!role || role.managed || role.permissions.has(PermissionFlagsBits.Administrator) || botMember.roles.highest.position <= role.position) {
        await interaction.reply({ content: "해당 역할을 서버에서 찾을 수 없습니다. 설정이나 서버 역할을 확인해주세요.", flags: 64 });
        return;
    }
    const member = await interaction.guild.members.fetch(interaction.user.id);

    try {
        if (member.roles.cache.has(roleId)) {
            await member.roles.remove(roleId);
            await interaction.reply({ content: `✅ **${roleName}** 역할이 해제되었습니다.`, flags: 64 });
        } else {
            await member.roles.add(roleId);
            await interaction.reply({ content: `✅ **${roleName}** 역할이 부여되었습니다.`, flags: 64 });
        }
    } catch (error) {
        console.error(error);
        await interaction.reply({ content: "역할을 변경하는 도중 오류가 발생했습니다. 봇 권한을 확인해주세요.", flags: 64 });
    }
}
