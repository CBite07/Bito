import {
    ActionRowBuilder,
    ButtonBuilder,
    ButtonInteraction,
    ButtonStyle,
    ChatInputCommandInteraction,
    EmbedBuilder,
    SlashCommandBuilder,
} from "discord.js";
import { formatBrandFooter, hexToColorInt } from "../config/brand";
import { getPhase2Store } from "../domains/phase2/postgresStore";
import { buildServerDmFallbackNotice } from "../features/proactiveDm/engine";
import { getBrandConfig } from "../utils/config";
import { replyEphemeral, requireGuildId } from "../utils/command";
import { formatKstDateTime, isValidMonthDay } from "../utils/time";
import { updateFriendListMessage } from "./friend";
import type { Command } from "./type";

export const MYDATA_DELETE_CONFIRM_PREFIX = "mydata_delete_confirm_";
export const MYDATA_DELETE_CANCEL_PREFIX = "mydata_delete_cancel_";

type DeleteScopeKey = "all" | "profile" | "courses" | "assignments" | "preferences" | "attendance";

const SCOPE_LABELS: Record<DeleteScopeKey, string> = {
    all: "전체 개인 데이터 (프로필·생일, 교양·구독 과목, 과제, 알림·DM 설정, 출석)",
    profile: "프로필·생일 정보",
    courses: "개인 교양 과목 및 공통과목 구독",
    assignments: "등록된 과제 및 알림 이력",
    preferences: "알림·방해금지·능동형 DM 설정",
    attendance: "음성 출석 기록",
};

export const myDataCommand: Command = {
    data: new SlashCommandBuilder()
        .setName("내정보")
        .setDescription("봇에 저장된 내 개인 데이터(생일, 교양, 과제, 알림 설정)를 조회·수정합니다.")
        .addSubcommand((sub) => sub.setName("조회").setDescription("저장된 내 데이터를 모두 확인합니다."))
        .addSubcommand((sub) =>
            sub
                .setName("생일수정")
                .setDescription("저장된 내 생일을 등록하거나 수정합니다.")
                .addIntegerOption((opt) => opt.setName("월").setDescription("생일 월 (1~12)").setRequired(true).setMinValue(1).setMaxValue(12))
                .addIntegerOption((opt) => opt.setName("일").setDescription("생일 일 (1~31)").setRequired(true).setMinValue(1).setMaxValue(31)),
        ),

    async execute(interaction: ChatInputCommandInteraction): Promise<void> {
        const guildId = await requireGuildId(interaction);
        if (!guildId) return;

        const store = getPhase2Store();
        const sub = interaction.options.getSubcommand();

        if (sub === "생일수정") {
            const month = interaction.options.getInteger("월", true);
            const day = interaction.options.getInteger("일", true);
            if (!isValidMonthDay(month, day)) {
                await replyEphemeral(interaction, `❌ ${month}월 ${day}일은 유효한 날짜가 아닙니다.`);
                return;
            }
            await store.upsertBirthday(guildId, interaction.user.id, interaction.user.username, month, day);
            await updateFriendListMessage(interaction.client, guildId).catch(() => undefined);
            await replyEphemeral(interaction, `✅ 생일을 **${month}월 ${day}일**로 저장했습니다.`);
            return;
        }

        const [profile, electives, subscribedIds, assignments, pref, proactiveStates] = await Promise.all([
            store.getProfile(guildId, interaction.user.id),
            store.listPersonalElectives(guildId, interaction.user.id),
            store.listSubscribedCourseIds(guildId, interaction.user.id),
            store.listUserAssignments(guildId, interaction.user.id, true),
            store.getPreference(guildId, interaction.user.id),
            store.listUserProactiveStates(guildId, interaction.user.id),
        ]);

        const brand = getBrandConfig();
        const birthdayText =
            profile && profile.month && profile.day ? `${profile.month}월 ${profile.day}일` : "미등록";
        const electivesText =
            electives.length > 0 ? electives.map((c) => c.name).join(", ") : "없음";
        const pendingCount = assignments.filter((a) => !a.completedAt).length;
        const quietText =
            pref.quietHoursStart !== null && pref.quietHoursEnd !== null
                ? `${pref.quietHoursStart}시 ~ ${pref.quietHoursEnd}시 (KST)`
                : "미설정";
        const dmStatus = pref.dmOptOut
            ? "🔕 전체 DM 수신 거부(opt-out)"
            : pref.dmBlockedAt
              ? `⚠️ DM 차단 감지(${formatKstDateTime(pref.dmBlockedAt)}, 실패 ${pref.dmFailureCount}회)`
              : "🔔 수신 허용";

        const embed = new EmbedBuilder()
            .setColor(hexToColorInt(brand.colors.primary))
            .setTitle(`👤 ${interaction.user.username}님의 저장된 개인 데이터`)
            .addFields(
                { name: "생일", value: birthdayText, inline: true },
                { name: "개인 교양 과목", value: electivesText, inline: true },
                { name: "구독 공통/전공 과목", value: `${subscribedIds.length}개`, inline: true },
                { name: "등록 과제", value: `진행 중 ${pendingCount}건 / 전체 ${assignments.length}건`, inline: true },
                { name: "DM 알림 상태", value: dmStatus, inline: true },
                { name: "과제 알림 시점(분)", value: pref.assignmentLeadMinutes.join(", "), inline: true },
                { name: "방해 금지 시간대", value: quietText, inline: true },
                {
                    name: "능동형 DM 상태",
                    value:
                        proactiveStates.length === 0
                            ? "이력 없음"
                            : proactiveStates
                                  .map((s) => `${s.topic}: ${s.dismissed ? "다시 안 보기" : `${s.promptCount}회 안내`}`)
                                  .join("\n"),
                    inline: false,
                },
            )
            .setTimestamp();

        const footer = formatBrandFooter(brand, "삭제를 원하면 /데이터삭제 를 사용하세요");
        if (footer) embed.setFooter({ text: footer });

        const content = pref.dmBlockedAt ? buildServerDmFallbackNotice(brand) : undefined;
        await replyEphemeral(interaction, { content, embeds: [embed] });
    },
};

export const deleteMyDataCommand: Command = {
    data: new SlashCommandBuilder()
        .setName("데이터삭제")
        .setDescription("봇에 저장된 내 개인 데이터(생일, 교양, 과제, 설정 등)를 직접 삭제·초기화합니다.")
        .addStringOption((opt) =>
            opt
                .setName("범위")
                .setDescription("삭제할 데이터 범위")
                .setRequired(true)
                .addChoices(
                    { name: "전체 삭제 (탈퇴/초기화)", value: "all" },
                    { name: "프로필·생일만 삭제", value: "profile" },
                    { name: "교양·공통과목 구독만 삭제", value: "courses" },
                    { name: "과제 내역만 삭제", value: "assignments" },
                    { name: "알림·DM 설정 초기화", value: "preferences" },
                    { name: "음성 출석 기록만 삭제", value: "attendance" },
                ),
        ),

    async execute(interaction: ChatInputCommandInteraction): Promise<void> {
        const guildId = await requireGuildId(interaction);
        if (!guildId) return;

        const scope = interaction.options.getString("범위", true) as DeleteScopeKey;
        const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
            new ButtonBuilder()
                .setCustomId(`${MYDATA_DELETE_CONFIRM_PREFIX}${scope}_${interaction.user.id}`)
                .setLabel("영구 삭제 확인")
                .setEmoji("🗑️")
                .setStyle(ButtonStyle.Danger),
            new ButtonBuilder()
                .setCustomId(`${MYDATA_DELETE_CANCEL_PREFIX}${interaction.user.id}`)
                .setLabel("취소")
                .setStyle(ButtonStyle.Secondary),
        );

        await replyEphemeral(interaction, {
            content:
                `⚠️ 정말 아래 개인 데이터를 영구 삭제할까요?\n` +
                `• 대상: **${SCOPE_LABELS[scope]}**\n` +
                `삭제된 데이터는 복구할 수 없습니다.`,
            components: [row],
        });
    },
};

export async function handleMyDataDeleteButton(interaction: ButtonInteraction): Promise<boolean> {
    if (interaction.customId.startsWith(MYDATA_DELETE_CANCEL_PREFIX)) {
        const ownerId = interaction.customId.slice(MYDATA_DELETE_CANCEL_PREFIX.length);
        if (interaction.user.id !== ownerId) {
            await replyEphemeral(interaction, "❌ 본인만 취소할 수 있습니다.");
            return true;
        }
        await replyEphemeral(interaction, "ℹ️ 개인 데이터 삭제를 취소했습니다.");
        return true;
    }

    if (!interaction.customId.startsWith(MYDATA_DELETE_CONFIRM_PREFIX)) return false;

    const rest = interaction.customId.slice(MYDATA_DELETE_CONFIRM_PREFIX.length);
    const sep = rest.lastIndexOf("_");
    if (sep <= 0) return false;
    const scope = rest.slice(0, sep) as DeleteScopeKey;
    const ownerId = rest.slice(sep + 1);

    if (interaction.user.id !== ownerId) {
        await replyEphemeral(interaction, "❌ 본인의 개인 데이터만 삭제할 수 있습니다.");
        return true;
    }
    if (!interaction.guildId) {
        await replyEphemeral(interaction, getBrandConfig().messages.guildOnly);
        return true;
    }

    const res = await getPhase2Store().deleteUserPersonalData(interaction.guildId, interaction.user.id, {
        profile: scope === "all" || scope === "profile",
        courses: scope === "all" || scope === "courses",
        assignments: scope === "all" || scope === "assignments",
        preferences: scope === "all" || scope === "preferences",
        attendance: scope === "all" || scope === "attendance",
    });

    if (res.profileDeleted) {
        await updateFriendListMessage(interaction.client, interaction.guildId).catch(() => undefined);
    }

    await replyEphemeral(
        interaction,
        `✅ 요청하신 개인 데이터를 삭제했습니다.\n` +
            `• 프로필·생일: ${res.profileDeleted ? "삭제됨" : "해당 없음"}\n` +
            `• 교양/구독 과목: 교양 ${res.coursesDeleted}건, 구독 ${res.subscriptionsDeleted}건 삭제\n` +
            `• 과제: ${res.assignmentsDeleted}건 삭제\n` +
            `• 알림·DM 설정: ${res.preferencesDeleted ? "초기화됨" : "해당 없음"} (능동형 상태 ${res.proactiveStatesDeleted}건)\n` +
            `• 음성 출석 기록: ${res.attendanceDeleted ? "삭제됨" : "해당 없음"}`,
    );
    return true;
}
