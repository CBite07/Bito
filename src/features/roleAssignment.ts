import { ButtonInteraction, GuildMember, EmbedBuilder } from "discord.js";
import { loadConfig } from "../utils/config";

export async function handleRoleAssignment(interaction: ButtonInteraction) {
    if (!interaction.customId.startsWith("role_assign_")) return;

    const roleId = interaction.customId.replace("role_assign_", "");
    const member = interaction.member as GuildMember;

    if (!member) {
        await interaction.reply({ content: "유저 정보를 찾을 수 없습니다.", flags: 64 });
        return;
    }

    const config = loadConfig();

    const roleConfig = config.roleButtons?.find((r) => r.roleId === roleId);
    const roleName = roleConfig?.label || "역할";

    const role = interaction.guild?.roles.cache.get(roleId);
    if (!role) {
        await interaction.reply({ content: "해당 역할을 서버에서 찾을 수 없습니다. 설정이나 서버 역할을 확인해주세요.", flags: 64 });
        return;
    }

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

export async function handleInviteCopy(interaction: ButtonInteraction) {
    if (interaction.customId !== "copy_invite") return;

    try {
        let inviteUrl = "";

        if (interaction.guild?.vanityURLCode) {
            inviteUrl = `https://discord.gg/${interaction.guild.vanityURLCode}`;
        } else {
            const invites = await interaction.guild?.invites.fetch();
            const validInvite = invites?.find((i) => i.maxAge === 0 && i.maxUses === 0);

            if (validInvite) {
                inviteUrl = validInvite.url;
            } else {
                const config = loadConfig();
                inviteUrl = config.embeds?.invite?.url || "";
            }
        }

        if (!inviteUrl) {
            await interaction.reply({ content: "❌ 초대 링크를 찾을 수 없습니다. 관리자에게 문의해주세요.", flags: 64 });
            return;
        }

        const embed = new EmbedBuilder()
            .setColor(0x5865f2)
            .setTitle("🔗 서버 초대 링크")
            .setDescription(
                `아래 링크를 복사해서 친구를 초대하세요!\n\n**[👉 클릭해서 입장하기](${inviteUrl})**\n\n\`\`\`${inviteUrl}\`\`\``
            )
            .setFooter({ text: "링크를 길게 눌러 복사하거나, 위 텍스트를 드래그해서 복사하세요." });

        await interaction.reply({ embeds: [embed], flags: 64 });
    } catch (err) {
        console.error(err);
        await interaction.reply({ content: "❌ 초대 링크를 불러오는데 실패했습니다.", flags: 64 });
    }
}
