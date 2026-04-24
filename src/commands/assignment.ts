import {
    AutocompleteInteraction,
    ButtonBuilder,
    ButtonInteraction,
    ButtonStyle,
    Client,
    SlashCommandBuilder,
    ChatInputCommandInteraction,
    Message,
    MessageFlags,
    ActionRowBuilder,
    EmbedBuilder,
    TextChannel,
} from "discord.js";
import { Command } from "./type";
import { loadConfig } from "../utils/config";
import { replyEphemeral, requireGuildId } from "../utils/command";
import {
    AssignmentNotifyType,
    deleteAssignmentMessageById,
    deleteAssignmentMessagesOutsideChannel,
    deleteAssignmentAlertsByAssignmentId,
    existsAssignmentAlertRecord,
    listActiveAssignmentsByGuild,
    listAssignmentAlertsByAssignmentId,
    listAssignmentMessagesByGuildChannel,
    listAssignmentSyncGuildIds,
    upsertAssignmentMessageRecord,
    upsertAssignmentAlertRecord,
} from "../domains/assignment/repository";
import { triggerNotionAssignmentSyncNow } from "../features/assignmentNotionSync";

type AssignmentRow = {
    id: number;
    guildId: string;
    title: string;
    description: string | null;
    suppliesDesc: string | null;
    deadline: Date | string;
};

type AssignmentMessageRow = {
    messageId: string;
    position: number;
};

type AssignmentAlertRow = {
    assignmentId: number;
    guildId: string;
    channelId: string;
    messageId: string;
    notifyType: AssignmentNotifyType;
};

const updatingAssignmentGuilds = new Set<string>();

function buildSyncButtonRow() {
    return new ActionRowBuilder<ButtonBuilder>().addComponents(
        new ButtonBuilder()
            .setCustomId("assignment_sync")
            .setLabel("동기화")
            .setEmoji("🔄")
            .setStyle(ButtonStyle.Secondary)
    );
}

function buildEmptyAssignmentEmbed() {
    return new EmbedBuilder()
        .setColor(0x5865F2)
        .setTitle("📚 우리들의 알리미")
        .setDescription("현재 진행중인 학급 공지가 없습니다! 🎉\n자유 시간을 만끽하세요.")
        .setTimestamp();
}

function buildAssignmentEmbeds(rows: AssignmentRow[], client: Client) {
    if (rows.length === 0) {
        return [buildEmptyAssignmentEmbed()];
    }

    return rows.map((row, index) => {
        const unixTime = Math.floor(new Date(row.deadline).getTime() / 1000);
        const embed = new EmbedBuilder().setColor(0x5865F2);

        if (index === 0) {
            embed.setAuthor({ name: "📚 우리들의 알리미", iconURL: client.user?.displayAvatarURL() });
        }

        embed.setTitle(`📌 ${row.title} (고유 번호: ${row.id})`);
        embed.addFields(
            { name: "📖 과제 내용", value: row.description || "현재 등록된 과제가 없습니다! 🎉", inline: false },
            { name: "🎒 준비물 내용", value: row.suppliesDesc || "현재 챙길 준비물이 없습니다! 편안하게 등교하세요! ✅", inline: false },
            { name: "⏰ 마감/기한", value: `<t:${unixTime}:F>\n⏳ 남은 시간: <t:${unixTime}:R>`, inline: false }
        );

        return embed;
    });
}

function chunkEmbeds(embeds: EmbedBuilder[]) {
    const chunkedEmbeds: EmbedBuilder[][] = [];
    for (let i = 0; i < embeds.length; i += 10) {
        chunkedEmbeds.push(embeds.slice(i, i + 10));
    }
    return chunkedEmbeds;
}

async function clearLegacyAssignmentMessages(channel: TextChannel, client: Client) {
    const messages = await channel.messages.fetch({ limit: 50 }).catch(() => null);
    if (!messages) return;

    const legacyMessages = messages.filter((message) => {
        if (message.author.id !== client.user?.id) return false;
        if (!message.embeds || message.embeds.length === 0) return false;

        const firstEmbed = message.embeds[0];
        const title = firstEmbed.title || "";
        const authorName = firstEmbed.author?.name || "";

        return title.includes("알리미") || title.startsWith("📌") || authorName.includes("알리미");
    });

    for (const [, message] of legacyMessages) {
        await message.delete().catch(() => {});
    }
}

function getAssignmentManagerId() {
    return loadConfig().assignment?.managerId ?? null;
}

function getAssignmentChannelId() {
    return loadConfig().assignment?.channelId ?? null;
}

function getAssignmentAlertChannelId() {
    return loadConfig().assignment?.alertChannelId ?? null;
}

async function saveAssignmentMessageRecord(guildId: string, channelId: string, messageId: string, position: number) {
    await upsertAssignmentMessageRecord(guildId, channelId, messageId, position);
}

async function removeAssignmentMessageRecord(messageId: string) {
    await deleteAssignmentMessageById(messageId);
}

export async function hasAssignmentAlertRecord(assignmentId: number, notifyType: AssignmentNotifyType) {
    return existsAssignmentAlertRecord(assignmentId, notifyType);
}

export async function saveAssignmentAlertRecord(
    assignmentId: number,
    guildId: string,
    channelId: string,
    messageId: string,
    notifyType: AssignmentNotifyType,
) {
    await upsertAssignmentAlertRecord(assignmentId, guildId, channelId, messageId, notifyType);
}

export async function cleanupAssignmentAlerts(
    client: Client,
    assignmentId: number,
    fallbackTitle?: string,
) {
    const alertChannelId = getAssignmentAlertChannelId();
    const fetchedChannel = alertChannelId
        ? await client.channels.fetch(alertChannelId).catch(() => null)
        : null;
    const alertChannel = fetchedChannel && fetchedChannel.isTextBased() && fetchedChannel instanceof TextChannel
        ? fetchedChannel
        : null;

    if (!alertChannelId) {
        console.warn("[Assignment] assignment.alertChannelId 설정이 없어 기존 알림 메시지 정리를 건너뜁니다.");
    }

    const storedAlerts = await listAssignmentAlertsByAssignmentId(assignmentId) as AssignmentAlertRow[];

    for (const alert of storedAlerts) {
        if (!alertChannel || alert.channelId !== alertChannel.id) continue;
        const message = await alertChannel.messages.fetch(alert.messageId).catch(() => null);
        if (message) {
            await message.delete().catch(() => {});
        }
    }

    await deleteAssignmentAlertsByAssignmentId(assignmentId);

    if (!fallbackTitle || !alertChannel || storedAlerts.length > 0) {
        return;
    }

    const messages = await alertChannel.messages.fetch({ limit: 100 }).catch(() => null);
    if (!messages) return;

    const legacyMessages = messages.filter((message) =>
        message.author.id === client.user?.id &&
        message.embeds.length > 0 &&
        message.embeds[0].title?.includes(`알림: ${fallbackTitle}`)
    );

    for (const [, message] of legacyMessages) {
        await message.delete().catch(() => {});
    }
}

function isSamePayload(message: Message, content: string, embeds: EmbedBuilder[]) {
    const currentEmbeds = JSON.stringify(message.embeds.map((embed) => embed.toJSON()));
    const nextEmbeds = JSON.stringify(embeds.map((embed) => embed.toJSON()));
    return message.content === content && currentEmbeds === nextEmbeds;
}

export async function updateAssignmentMessage(client: Client, guildId: string, announce: boolean = false) {
    if (updatingAssignmentGuilds.has(guildId)) return;
    updatingAssignmentGuilds.add(guildId);
    try {
        const channelId = getAssignmentChannelId();
        if (!channelId) {
            console.warn("[Assignment] assignment.channelId 설정이 없어 과제 공지 동기화를 건너뜁니다.");
            return;
        }

        const fetchedChannel = await client.channels.fetch(channelId).catch(() => null);
        if (!fetchedChannel || !fetchedChannel.isTextBased() || !(fetchedChannel instanceof TextChannel)) return;
        const channel = fetchedChannel;

        await deleteAssignmentMessagesOutsideChannel(guildId, channelId);

        // DB에서 현재 시간 이후의 과제들을 마감일 임박순으로 조회
        const rows = await listActiveAssignmentsByGuild(guildId) as AssignmentRow[];

        const storedMessages = await listAssignmentMessagesByGuildChannel(guildId, channelId) as AssignmentMessageRow[];
        if (storedMessages.length === 0) {
            await clearLegacyAssignmentMessages(channel, client);
        }

        const chunkedEmbeds = chunkEmbeds(buildAssignmentEmbeds(rows, client));
        const syncButtonRow = buildSyncButtonRow();

        for (let i = 0; i < chunkedEmbeds.length; i++) {
            const content = announce && i === 0 ? "@everyone 새로운 학급 공지가 등록되었습니다! 🚨" : "";
            const components = i === 0 ? [syncButtonRow] : [];
            const existing = storedMessages[i];

            if (existing) {
                const existingMessage = await channel.messages.fetch(existing.messageId).catch(() => null);
                if (existingMessage) {
                    const missingButton = i === 0 && existingMessage.components.length === 0;
                    if (!isSamePayload(existingMessage, content, chunkedEmbeds[i]) || missingButton) {
                        await existingMessage.edit({ content, embeds: chunkedEmbeds[i], components });
                    }
                    await saveAssignmentMessageRecord(guildId, channelId, existingMessage.id, i);
                    continue;
                }
            }

            const createdMessage = await channel.send({ content, embeds: chunkedEmbeds[i], components });
            await saveAssignmentMessageRecord(guildId, channelId, createdMessage.id, i);
        }

        for (let i = chunkedEmbeds.length; i < storedMessages.length; i++) {
            const extra = storedMessages[i];
            const extraMessage = await channel.messages.fetch(extra.messageId).catch(() => null);
            if (extraMessage) {
                await extraMessage.delete().catch(() => {});
            }
            await removeAssignmentMessageRecord(extra.messageId);
        }

    } catch (error) {
        console.error("[Assignment] 과제 목록 메시지 업데이트 실패:", error);
    } finally {
        updatingAssignmentGuilds.delete(guildId);
    }
}

export async function syncAllAssignmentMessages(client: Client, fallbackGuildIds: string[] = []) {
    const guildIds = new Set<string>(await listAssignmentSyncGuildIds(fallbackGuildIds));

    if (guildIds.size === 0) {
        console.log("[Assignment] 시작 동기화 대상 길드가 없습니다.");
        return;
    }

    const results = await Promise.allSettled(
        Array.from(guildIds).map((guildId) => updateAssignmentMessage(client, guildId, false))
    );

    const failedCount = results.filter((result) => result.status === "rejected").length;
    if (failedCount > 0) {
        console.error(`[Assignment] 시작 동기화 중 ${failedCount}개 길드 처리에 실패했습니다.`);
    } else {
        console.log(`[Assignment] 시작 동기화 완료: ${guildIds.size}개 길드`);
    }
}

export async function handleAssignmentSync(interaction: ButtonInteraction): Promise<void> {
    await interaction.deferUpdate();
    const guildId = interaction.guildId;
    if (!guildId) return;

    await triggerNotionAssignmentSyncNow(interaction.client);
}

export const assignmentCommand: Command = {
    data: new SlashCommandBuilder()
        .setName("과제알리미")
        .setDescription("Notion 과제 공지를 동기화합니다.")
        .addStringOption(opt =>
            opt.setName("작업")
                .setDescription("원하는 작업을 선택하세요.")
                .setRequired(true)
                .addChoices(
                    { name: "동기화 🔄", value: "동기화" }
                )
        ),

    async autocomplete(interaction: AutocompleteInteraction) {
        await interaction.respond([]);
    },

    async execute(interaction: ChatInputCommandInteraction) {
        const allowedManagerId = getAssignmentManagerId();
        const guildId = await requireGuildId(interaction);
        if (!guildId) return;

        if (!allowedManagerId) {
            await replyEphemeral(interaction, "❌ config.yaml의 assignment.managerId 설정이 필요합니다.");
            return;
        }

        if (interaction.user.id !== allowedManagerId) {
            await replyEphemeral(interaction, "❌ 과제 작업(등록/제거/수정)은 지정된 친구만 사용할 수 있습니다!");
            return;
        }

        const action = interaction.options.getString("작업", true);
        if (action !== "동기화") {
            await replyEphemeral(interaction, "❌ 현재는 `동기화` 작업만 지원합니다.");
            return;
        }

        await interaction.deferReply({ flags: MessageFlags.Ephemeral });
        try {
            await triggerNotionAssignmentSyncNow(interaction.client);
            await replyEphemeral(interaction, "✅ Notion 과제 공지를 동기화했습니다.");
        } catch (error) {
            console.error("[Assignment] 수동 Notion 동기화 실패:", error);
            await replyEphemeral(interaction, "❌ Notion 동기화 중 오류가 발생했습니다.");
        }
    },
};
