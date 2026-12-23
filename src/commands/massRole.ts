import { randomUUID } from "node:crypto";
import {
    ActionRowBuilder,
    ButtonBuilder,
    ButtonInteraction,
    ButtonStyle,
    PermissionFlagsBits,
    SlashCommandBuilder,
    type ChatInputCommandInteraction,
} from "discord.js";
import type { Command } from "./type";
import { getBrandConfig } from "../utils/config";
import { replyEphemeral } from "../utils/command";
import { canActorAssignRole, isSafeAssignableRole } from "../utils/roleSafety";

type PendingMassRole = {
    guildId: string;
    actorId: string;
    roleId: string;
    memberIds: string[];
    expiresAt: number;
};

const pending = new Map<string, PendingMassRole>();
const activeMassRoleGuilds = new Set<string>();
const CONFIRM_TTL_MS = 2 * 60 * 1000;
const BATCH_SIZE = 3;
const BATCH_DELAY_MS = 350;

function sweepExpiredPending(now = Date.now()): void {
    for (const [key, item] of pending.entries()) {
        if (item.expiresAt <= now) {
            pending.delete(key);
        }
    }
}

export const massRoleCommand: Command = {
    data: new SlashCommandBuilder()
        .setName("역할일괄부여")
        .setDescription("서버 멤버에게 동일한 역할을 안전하게 일괄 부여합니다. (관리자 전용)")
        .addRoleOption((option) => option.setName("역할").setDescription("부여할 역할").setRequired(true))
        .setDefaultMemberPermissions(PermissionFlagsBits.ManageRoles),

    async execute(interaction: ChatInputCommandInteraction): Promise<void> {
        const guild = interaction.guild;
        if (!guild) {
            await replyEphemeral(interaction, "서버 안에서만 사용할 수 있습니다.");
            return;
        }
        if (activeMassRoleGuilds.has(guild.id)) {
            await replyEphemeral(interaction, "이미 역할 일괄 부여 작업이 진행 중입니다. 완료 후 다시 시도해주세요.");
            return;
        }
        const role = interaction.options.getRole("역할", true);
        const botMember = guild.members.me ?? await guild.members.fetchMe();
        const actor = await guild.members.fetch(interaction.user.id);
        const safeRole = isSafeAssignableRole(role, {
            guildId: guild.id,
            botHighestPosition: botMember.roles.highest.position,
        });
        const actorAllowed = canActorAssignRole({
            actorIsAdmin: actor.permissions.has(PermissionFlagsBits.Administrator),
            actorHighestPosition: actor.roles.highest.position,
            targetRolePosition: role.position,
        });
        if (!safeRole || !actorAllowed) {
            await replyEphemeral(interaction, "관리자·고위험 권한·연동 역할 또는 봇/실행자보다 높은 역할은 일괄 부여할 수 없습니다.");
            return;
        }

        await interaction.deferReply({ flags: 64 });
        const members = await guild.members.fetch();
        const memberIds = members
            .filter((member) => !member.user.bot && !member.roles.cache.has(role.id))
            .map((member) => member.id);
        if (memberIds.length === 0) {
            await interaction.editReply("새로 역할을 받을 멤버가 없습니다.");
            return;
        }

        sweepExpiredPending();
        const token = randomUUID().replaceAll("-", "").slice(0, 16);
        pending.set(token, { guildId: guild.id, actorId: interaction.user.id, roleId: role.id, memberIds, expiresAt: Date.now() + CONFIRM_TTL_MS });
        const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
            new ButtonBuilder().setCustomId(`massrole_confirm_${token}_apply`).setLabel(`${memberIds.length}명에게 부여`).setStyle(ButtonStyle.Danger),
            new ButtonBuilder().setCustomId(`massrole_confirm_${token}_cancel`).setLabel("취소").setStyle(ButtonStyle.Secondary),
        );
        await interaction.editReply({ content: `**${role.name}** 역할을 ${memberIds.length}명에게 부여할 예정입니다. 2분 안에 확인해주세요.`, components: [row] });
    },
};

export async function handleMassRoleConfirmation(interaction: ButtonInteraction): Promise<void> {
    sweepExpiredPending();
    const [, , token, action] = interaction.customId.split("_");
    const item = pending.get(token);
    if (!item || item.expiresAt < Date.now()) {
        pending.delete(token);
        await interaction.update({ content: "확인 요청이 만료되었습니다. 명령을 다시 실행해주세요.", components: [] });
        return;
    }
    if (interaction.user.id !== item.actorId || interaction.guildId !== item.guildId) {
        await replyEphemeral(interaction, "이 작업을 요청한 관리자만 확인할 수 있습니다.");
        return;
    }
    pending.delete(token);
    if (action !== "apply") {
        await interaction.update({ content: "역할 일괄 부여를 취소했습니다.", components: [] });
        return;
    }

    const guild = interaction.guild;
    if (!guild || activeMassRoleGuilds.has(guild.id)) {
        await interaction.update({ content: "이미 진행 중인 역할 일괄 부여 작업이 있거나 서버를 찾을 수 없습니다.", components: [] });
        return;
    }

    await interaction.update({ content: "역할을 부여하고 있습니다…", components: [] });
    const role = guild.roles.cache.get(item.roleId);
    if (!role) {
        await interaction.editReply("역할을 찾을 수 없습니다.");
        return;
    }
    const botMember = guild.members.me ?? await guild.members.fetchMe();
    const actor = await guild.members.fetch(interaction.user.id).catch(() => null);
    const safeRole = isSafeAssignableRole(role, {
        guildId: guild.id,
        botHighestPosition: botMember.roles.highest.position,
    });
    const actorAllowed = !!actor &&
        actor.permissions.has(PermissionFlagsBits.ManageRoles) &&
        canActorAssignRole({
            actorIsAdmin: actor.permissions.has(PermissionFlagsBits.Administrator),
            actorHighestPosition: actor.roles.highest.position,
            targetRolePosition: role.position,
        });
    if (!safeRole || !actorAllowed) {
        await interaction.editReply("권한 또는 역할 계층이 변경되어 작업을 중단했습니다.");
        return;
    }

    activeMassRoleGuilds.add(guild.id);
    let succeeded = 0;
    let failed = 0;
    let skipped = 0;
    try {
        for (let index = 0; index < item.memberIds.length; index += BATCH_SIZE) {
            const batch = item.memberIds.slice(index, index + BATCH_SIZE);
            await Promise.all(batch.map(async (memberId) => {
                try {
                    const member = await guild.members.fetch(memberId);
                    if (member.user.bot || member.roles.cache.has(role.id)) {
                        skipped += 1;
                        return;
                    }
                    await member.roles.add(role.id, `${getBrandConfig().name} 일괄 역할 부여 요청자: ${interaction.user.tag}`);
                    succeeded += 1;
                } catch {
                    failed += 1;
                }
            }));
            if (index + BATCH_SIZE < item.memberIds.length) {
                await new Promise<void>((resolve) => setTimeout(resolve, BATCH_DELAY_MS));
            }
        }
    } finally {
        activeMassRoleGuilds.delete(guild.id);
    }
    await interaction.editReply(`역할 부여 완료: 성공 ${succeeded}명 · 실패 ${failed}명 · 건너뜀 ${skipped}명`);
}
