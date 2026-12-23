import {
    ChatInputCommandInteraction,
    PermissionFlagsBits,
    SlashCommandBuilder,
} from "discord.js";
import { isFeatureActive } from "../config/features";
import { getPhase2Store } from "../domains/phase2/postgresStore";
import type { NotificationRoleKey } from "../domains/phase2/store";
import { deleteManagedMessage, getManagedMessage, saveManagedMessage } from "../domains/system/repository";
import {
    buildNotificationRolePanel,
    resolveGuildNotificationRoles,
} from "../features/notificationRolePanel";
import { getBrandConfig, getFeatureConfig } from "../utils/config";
import { replyEphemeral, requireGuildId } from "../utils/command";
import { isSafeAssignableRole } from "../utils/roleSafety";
import type { Command } from "./type";

const DEFAULT_LABELS: Record<NotificationRoleKey, { label: string; emoji: string }> = {
    meal: { label: "오늘의 메뉴 알림", emoji: "🍱" },
    assignments: { label: "과제 알림", emoji: "📝" },
    bus: { label: "통학 버스 알림", emoji: "🚌" },
    announcements: { label: "공지 알림", emoji: "📢" },
};

export const alertPanelCommand: Command = {
    data: new SlashCommandBuilder()
        .setName("알림역할")
        .setDescription("알림 수신 역할 매핑을 관리하고 선택 패널을 생성합니다. (관리자 전용)")
        .setDefaultMemberPermissions(PermissionFlagsBits.Administrator)
        .addSubcommand((sub) =>
            sub
                .setName("설정")
                .setDescription("알림 항목에 디스코드 역할을 연결합니다.")
                .addStringOption((opt) =>
                    opt
                        .setName("항목")
                        .setDescription("알림 항목")
                        .setRequired(true)
                        .addChoices(
                            { name: "오늘의 메뉴 (학식)", value: "meal" },
                            { name: "과제 알림", value: "assignments" },
                            { name: "통학 버스 알림", value: "bus" },
                            { name: "공지 알림", value: "announcements" },
                        ),
                )
                .addRoleOption((opt) =>
                    opt.setName("역할").setDescription("연결할 디스코드 역할").setRequired(true),
                )
                .addStringOption((opt) =>
                    opt.setName("버튼이름").setDescription("패널 버튼 표시 이름 (선택)").setMaxLength(80),
                ),
        )
        .addSubcommand((sub) =>
            sub
                .setName("해제")
                .setDescription("연결된 알림 항목의 역할 매핑을 제거합니다.")
                .addStringOption((opt) =>
                    opt
                        .setName("항목")
                        .setDescription("제거할 알림 항목")
                        .setRequired(true)
                        .addChoices(
                            { name: "오늘의 메뉴 (학식)", value: "meal" },
                            { name: "과제 알림", value: "assignments" },
                            { name: "통학 버스 알림", value: "bus" },
                            { name: "공지 알림", value: "announcements" },
                        ),
                ),
        )
        .addSubcommand((sub) =>
            sub.setName("패널생성").setDescription("현재 채널에 알림 수신 역할 선택 패널을 게시/갱신합니다."),
        ),

    async execute(interaction: ChatInputCommandInteraction): Promise<void> {
        const guildId = await requireGuildId(interaction);
        if (!guildId || !interaction.guild) return;

        const features = getFeatureConfig();
        if (!isFeatureActive(features, "role_panel")) {
            await replyEphemeral(interaction, "⚠️ 알림 역할 패널 기능이 비활성화되어 있습니다.");
            return;
        }

        const store = getPhase2Store();
        const sub = interaction.options.getSubcommand();

        if (sub === "설정") {
            const roleKey = interaction.options.getString("항목", true) as NotificationRoleKey;
            const role = interaction.options.getRole("역할", true);
            const customLabel = interaction.options.getString("버튼이름")?.trim();
            const botMember = interaction.guild.members.me ?? await interaction.guild.members.fetchMe();

            if (!isSafeAssignableRole(role, { guildId, botHighestPosition: botMember.roles.highest.position })) {
                await replyEphemeral(
                    interaction,
                    "❌ 관리자·고위험 권한·연동 역할 또는 봇보다 높은 역할은 알림 역할로 등록할 수 없습니다.",
                );
                return;
            }

            const defaults = DEFAULT_LABELS[roleKey];
            await store.upsertNotificationRole({
                guildId,
                roleKey,
                roleId: role.id,
                label: customLabel || defaults.label,
                emoji: defaults.emoji,
                enabled: true,
            });
            await replyEphemeral(
                interaction,
                `✅ **${customLabel || defaults.label}** 항목에 <@&${role.id}> 역할을 연결했습니다. \`/알림역할 패널생성\`으로 패널을 갱신해주세요.`,
            );
            return;
        }

        if (sub === "해제") {
            const roleKey = interaction.options.getString("항목", true) as NotificationRoleKey;
            const removed = await store.deleteNotificationRole(guildId, roleKey);
            await replyEphemeral(
                interaction,
                removed ? `✅ **${roleKey}** 알림 역할 매핑을 제거했습니다.` : "ℹ️ 등록된 매핑이 없습니다.",
            );
            return;
        }

        if (sub === "패널생성") {
            if (!interaction.channel || !("send" in interaction.channel) || !("messages" in interaction.channel)) {
                await replyEphemeral(interaction, "❌ 텍스트 채널에서만 패널을 생성할 수 있습니다.");
                return;
            }
            await interaction.deferReply({ flags: 64 });
            const items = await resolveGuildNotificationRoles(guildId, store);
            const payload = buildNotificationRolePanel({
                items,
                features,
                brand: getBrandConfig(),
            });

            const managed = await getManagedMessage(guildId, "notification-role-panel");
            if (managed) {
                const oldChannel = await interaction.client.channels.fetch(managed.channelId).catch(() => null);
                if (oldChannel?.isTextBased() && "messages" in oldChannel) {
                    const oldMsg = await oldChannel.messages.fetch(managed.messageId).catch(() => null);
                    if (oldMsg?.editable) {
                        await oldMsg.edit(payload);
                        await replyEphemeral(interaction, "✅ 기존 알림 역할 선택 패널을 최신 설정으로 갱신했습니다.");
                        return;
                    }
                }
                await deleteManagedMessage(guildId, "notification-role-panel");
            }

            const msg = await interaction.channel.send(payload);
            await saveManagedMessage(guildId, "notification-role-panel", interaction.channel.id, msg.id);
            await replyEphemeral(interaction, "✅ 알림 역할 선택 패널을 생성했습니다.");
        }
    },
};
