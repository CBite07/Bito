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
    ModalBuilder,
    TextInputBuilder,
    TextInputStyle,
    ActionRowBuilder,
    ModalActionRowComponentBuilder,
    ModalSubmitInteraction,
    EmbedBuilder
} from "discord.js";
import { Command } from "./type";
import { syncAssignmentSequence } from "../utils/db";
import { loadConfig } from "../utils/config";
import { TextChannel } from "discord.js";
import { replyEphemeral, requireGuildId } from "../utils/command";
import {
    AssignmentNotifyType,
    createAssignment,
    deleteAssignmentById,
    deleteAssignmentMessageById,
    deleteAssignmentMessagesOutsideChannel,
    deleteAssignmentAlertsByAssignmentId,
    existsAssignmentAlertRecord,
    findAssignmentById,
    listActiveAssignmentsByGuild,
    listAssignmentAlertsByAssignmentId,
    listAssignmentMessagesByGuildChannel,
    listAssignmentSyncGuildIds,
    searchAssignmentsForAutocomplete,
    upsertAssignmentMessageRecord,
    updateAssignmentById,
    upsertAssignmentAlertRecord,
} from "../domains/assignment/repository";
import { enqueueAssignmentSheetSync } from "../features/assignmentSheetSync";

export function parseKoreanDate(input: string): Date | null {
    // 1. 숫자만 추출
    const nums = input.match(/\d+/g);
    if (!nums || nums.length < 2) return null;

    let year = new Date().getFullYear();
    let month, day, hour = 23, minute = 59; // 기본값: 23시 59분 (시간 생략 시)

    if (nums[0].length >= 4 || (nums.length >= 4 && nums[0].length >= 2 && parseInt(nums[0]) > 20)) {
         // 연도가 포함된 경우 (예: 2026 03 15 23 59)
         year = parseInt(nums[0]);
         if (year < 100) year += 2000;
         month = parseInt(nums[1]);
         day = parseInt(nums[2]);
         if (nums.length >= 5) {
             hour = parseInt(nums[3]);
             minute = parseInt(nums[4]);
         } else if (nums.length === 4) {
             hour = parseInt(nums[3]);
             minute = 0;
         }
    } else {
         // 연도가 없는 경우 (예: 03 15 23 59)
         month = parseInt(nums[0]);
         day = parseInt(nums[1]);
         if (nums.length >= 4) {
             hour = parseInt(nums[2]);
             minute = parseInt(nums[3]);
         } else if (nums.length === 3) {
             hour = parseInt(nums[2]);
             minute = 0;
         }
    }

    // 오후/오전 처리
    if ((input.includes("오후") || input.toLowerCase().includes("pm")) && hour < 12) {
         hour += 12;
    }
    if ((input.includes("오전") || input.toLowerCase().includes("am")) && hour === 12) {
         hour = 0;
    }

    const date = new Date(year, month - 1, day, hour, minute);
    return isNaN(date.getTime()) ? null : date;
}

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

type AssignmentSubjectChoice = {
    name: string;
    value: string;
};

function getAssignmentSubjectChoices(): AssignmentSubjectChoice[] {
    const rawOptions = loadConfig().assignment?.subjectOptions;
    if (!Array.isArray(rawOptions)) {
        return [];
    }

    const seenValues = new Set<string>();
    const choices: AssignmentSubjectChoice[] = [];

    for (const raw of rawOptions) {
        let name = "";
        let value = "";

        if (typeof raw === "string") {
            name = raw.trim();
            value = raw.trim();
        } else if (raw && typeof raw === "object") {
            const label = typeof raw.label === "string" ? raw.label.trim() : "";
            const explicitValue = typeof raw.value === "string" ? raw.value.trim() : "";
            name = label;
            value = explicitValue || label;
        }

        if (!name || !value || value.length > 100 || seenValues.has(value)) {
            continue;
        }

        choices.push({ name, value });
        seenValues.add(value);
    }

    return choices;
}

function parseSelectedSubjectFromCustomId(customId: string): string | null {
    if (!customId.startsWith("assignment_register_modal::")) {
        return null;
    }

    const encoded = customId.slice("assignment_register_modal::".length);
    if (!encoded) {
        return null;
    }

    try {
        const decoded = decodeURIComponent(encoded).trim();
        return decoded || null;
    } catch {
        return null;
    }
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

export const handleAssignmentModalSubmit = async (interaction: ModalSubmitInteraction) => {
    const isRegisterModal = interaction.customId.startsWith("assignment_register_modal::");
    const isEditModal = interaction.customId.startsWith("assignment_edit_modal_");
    if (!isRegisterModal && !isEditModal) {
        await interaction.deferUpdate().catch(() => undefined);
        return;
    }

    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    try {
        const guildId = await requireGuildId(interaction);
        if (!guildId) return;

        const titleInput = isRegisterModal
            ? parseSelectedSubjectFromCustomId(interaction.customId)
            : interaction.fields.getTextInputValue("title").trim();
        const assignmentDesc = interaction.fields.getTextInputValue("assignment_desc").trim();
        const suppliesDesc = interaction.fields.getTextInputValue("supplies_desc").trim();
        const deadlineInput = interaction.fields.getTextInputValue("deadline").trim();

        if (!titleInput) {
            await replyEphemeral(interaction, "❌ 과목 정보를 확인할 수 없습니다. 다시 시도해주세요.");
            return;
        }

        if (!assignmentDesc && !suppliesDesc) {
            await replyEphemeral(interaction, "❌ 과제 내용 혹은 준비물 내용 중 하나는 반드시 입력해야 합니다.");
            return;
        }

        // 입력된 날짜를 유연하게 파싱 (예: "3월 15일 23:59", "03-15", "03/15 23 59" 등)
        const deadline = parseKoreanDate(deadlineInput);
        if (!deadline) {
            await replyEphemeral(interaction, "❌ 형식에 맞게 날짜를 인식할 수 없습니다. (예: 5/12 23:59 혹은 5월 12일 23시 59분 등으로 입력해주세요)");
            return;
        }
        if (deadline.getTime() <= Date.now()) {
            await replyEphemeral(interaction, "❌ 이미 지난 날짜는 과제 마감일로 설정할 수 없습니다.");
            return;
        }

        if (isRegisterModal) {
            const createdAssignmentId = await createAssignment({
                guildId,
                title: titleInput,
                description: assignmentDesc,
                suppliesDesc,
                deadline,
            });

            enqueueAssignmentSheetSync({
                guildId,
                assignmentId: createdAssignmentId,
                action: "UPSERT",
            });

            await replyEphemeral(interaction, "✅ 성공적으로 등록되었습니다!");
        } else if (interaction.customId.startsWith("assignment_edit_modal_")) {
            const editId = interaction.customId.split("_").pop();
            const assignmentId = Number(editId);
            if (!Number.isFinite(assignmentId)) {
                await replyEphemeral(interaction, "❌ 수정할 항목 ID를 찾을 수 없습니다.");
                return;
            }

            const updatedTitle = await updateAssignmentById(guildId, assignmentId, {
                guildId,
                title: titleInput,
                description: assignmentDesc,
                suppliesDesc,
                deadline,
            });
            if (!updatedTitle) {
                await replyEphemeral(interaction, "❌ 해당 ID의 항목을 찾을 수 없거나 권한이 없습니다.");
                return;
            }

            await cleanupAssignmentAlerts(interaction.client as Client, assignmentId, updatedTitle);

            enqueueAssignmentSheetSync({
                guildId,
                assignmentId,
                action: "UPSERT",
            });

            await replyEphemeral(interaction, "✅ 항목이 성공적으로 수정되었습니다!");
        }

        // 업데이트된 항목을 에브리원 핑과 함께 공지 (수정/등록 공용)
        await updateAssignmentMessage(interaction.client, guildId, true);

    } catch (error) {
        console.error("[Assignment] 과제 등록/수정 에러:", error);
        await replyEphemeral(interaction, "❌ 과제 처리 중 오류가 발생했습니다.");
    }
};

export async function handleAssignmentSync(interaction: ButtonInteraction): Promise<void> {
    await interaction.deferUpdate();
    const guildId = interaction.guildId;
    if (!guildId) return;

    await updateAssignmentMessage(interaction.client, guildId, false);

    const assignments = await listActiveAssignmentsByGuild(guildId);
    for (const assignment of assignments) {
        enqueueAssignmentSheetSync({
            guildId,
            assignmentId: assignment.id,
            action: "UPSERT",
        });
    }
}

export const assignmentCommand: Command = {
    data: new SlashCommandBuilder()
        .setName("과제알리미")
        .setDescription("우리들의 학급 공지를 관리하고 잊지 않게 알림을 보내줍니다.")
        .addStringOption(opt =>
            opt.setName("작업")
                .setDescription("원하는 작업을 선택하세요.")
                .setRequired(true)
                .addChoices(
                    { name: "등록 📝", value: "등록" },
                    { name: "제거 🗑️", value: "제거" },
                    { name: "수정 ✏️", value: "수정" }
                )
        )
        .addStringOption(opt =>
            opt.setName("과목")
                .setDescription("등록할 과목을 선택하세요.")
                .setRequired(false)
                .setAutocomplete(true)
        )
        .addIntegerOption(opt =>
            opt.setName("id")
                .setDescription("제거 또는 수정할 항목의 ID 번호 (등록일 경우 비워두세요).")
                .setAutocomplete(true)
                .setRequired(false)
        ),

    async autocomplete(interaction: AutocompleteInteraction) {
        const focused = interaction.options.getFocused(true);
        if (focused.name === "과목") {
            const action = interaction.options.getString("작업");
            if (action !== "등록") {
                await interaction.respond([]);
                return;
            }

            const managerId = getAssignmentManagerId();
            if (managerId && interaction.user.id !== managerId) {
                await interaction.respond([]);
                return;
            }

            const queryText = String(focused.value ?? "").trim().toLowerCase();
            const choices = getAssignmentSubjectChoices()
                .filter((choice) =>
                    !queryText || choice.name.toLowerCase().includes(queryText) || choice.value.toLowerCase().includes(queryText)
                )
                .slice(0, 25)
                .map((choice) => ({ name: choice.name, value: choice.value }));

            await interaction.respond(choices);
            return;
        }

        if (focused.name !== "id") {
            await interaction.respond([]);
            return;
        }

        if (!interaction.guildId) {
            await interaction.respond([]);
            return;
        }

        const action = interaction.options.getString("작업");
        if (action === "등록") {
            await interaction.respond([]);
            return;
        }

        const managerId = getAssignmentManagerId();
        if (managerId && interaction.user.id !== managerId) {
            await interaction.respond([]);
            return;
        }

        const queryText = String(focused.value ?? "").trim();
        const rows = await searchAssignmentsForAutocomplete(interaction.guildId, queryText);

        const choices = rows.map((row) => {
            const deadline = new Date(row.deadline);
            const dateLabel = `${deadline.getMonth() + 1}/${deadline.getDate()}`;
            const label = `#${row.id} | ${row.title} | ${dateLabel}`;
            return {
                name: label.length > 100 ? `${label.slice(0, 97)}...` : label,
                value: row.id,
            };
        });

        await interaction.respond(choices);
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
        const subject = interaction.options.getString("과목");
        const id = interaction.options.getInteger("id");

        try {
            if (action === "등록") {
                if (!subject) {
                    await replyEphemeral(interaction, "❌ 등록 시 `과목` 옵션을 선택해야 합니다.");
                    return;
                }

                const validSubjects = getAssignmentSubjectChoices().map((choice) => choice.value);
                if (validSubjects.length === 0) {
                    await replyEphemeral(interaction, "❌ config.yaml의 assignment.subjectOptions 설정이 필요합니다.");
                    return;
                }

                if (!validSubjects.includes(subject)) {
                    await replyEphemeral(interaction, "❌ 허용되지 않은 과목입니다. 자동완성 목록에서 선택해주세요.");
                    return;
                }

                const modal = new ModalBuilder()
                    .setCustomId(`assignment_register_modal::${encodeURIComponent(subject)}`)
                    .setTitle(`📝 ${subject} 공지 등록`);

                const assignDescInput = new TextInputBuilder()
                    .setCustomId("assignment_desc")
                    .setLabel(`과제 내용`)
                    .setStyle(TextInputStyle.Paragraph)
                    .setRequired(false)
                    .setPlaceholder("어도비 .AI 파일 및 영상 원본 파일을\n빅 포레스트에 업로드 해주세요.");

                const supplyDescInput = new TextInputBuilder()
                    .setCustomId("supplies_desc")
                    .setLabel(`준비물 내용`)
                    .setStyle(TextInputStyle.Paragraph)
                    .setRequired(false)
                    .setPlaceholder("수요일 3교시 외장하드 지참. 잊지 않기!\n과제 혹은 준비물이 없을 시\n위 항목을 비워두시면 알아서 반영합니다");

                const deadlineInput = new TextInputBuilder()
                    .setCustomId("deadline")
                    .setLabel(`마감시간/기한`)
                    .setStyle(TextInputStyle.Short)
                    .setRequired(true)
                    .setPlaceholder("3월 20일 23시 59분 (혹은 3/20 23:59)"); 

                modal.addComponents(
                    new ActionRowBuilder<ModalActionRowComponentBuilder>().addComponents(assignDescInput),
                    new ActionRowBuilder<ModalActionRowComponentBuilder>().addComponents(supplyDescInput),
                    new ActionRowBuilder<ModalActionRowComponentBuilder>().addComponents(deadlineInput),
                );

                await interaction.showModal(modal);

            } else if (action === "수정") {
                if (!id) {
                    await replyEphemeral(interaction, "❌ 수정할 항목의 `id` 옵션을 입력해야 합니다.");
                    return;
                }

                const target = await findAssignmentById(guildId, id);
                if (!target) {
                    await replyEphemeral(interaction, "❌ 해당 ID의 항목을 찾을 수 없습니다.");
                    return;
                }

                const modal = new ModalBuilder()
                    .setCustomId(`assignment_edit_modal_${id}`)
                    .setTitle(`✏️ 공지 수정 (ID: ${id})`);

                const titleInput = new TextInputBuilder()
                    .setCustomId("title")
                    .setLabel(`제목`)
                    .setStyle(TextInputStyle.Short)
                    .setRequired(true)
                    .setValue(target.title);

                const assignDescInput = new TextInputBuilder()
                    .setCustomId("assignment_desc")
                    .setLabel(`과제 내용`)
                    .setStyle(TextInputStyle.Paragraph)
                    .setRequired(false)
                    .setValue(target.description ?? "");

                const supplyDescInput = new TextInputBuilder()
                    .setCustomId("supplies_desc")
                    .setLabel(`준비물 내용`)
                    .setStyle(TextInputStyle.Paragraph)
                    .setRequired(false)
                    .setValue(target.suppliesDesc ?? "");

                // 현재 마감시간을 기본 형식 문자로
                const d = new Date(target.deadline);
                const timeStr = `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;

                const deadlineInput = new TextInputBuilder()
                    .setCustomId("deadline")
                    .setLabel(`마감시간/기한`)
                    .setStyle(TextInputStyle.Short)
                    .setRequired(true)
                    .setValue(timeStr); 

                modal.addComponents(
                    new ActionRowBuilder<ModalActionRowComponentBuilder>().addComponents(titleInput),
                    new ActionRowBuilder<ModalActionRowComponentBuilder>().addComponents(assignDescInput),
                    new ActionRowBuilder<ModalActionRowComponentBuilder>().addComponents(supplyDescInput),
                    new ActionRowBuilder<ModalActionRowComponentBuilder>().addComponents(deadlineInput),
                );

                await interaction.showModal(modal);

            } else if (action === "제거") {
                if (!id) {
                    await replyEphemeral(interaction, "❌ 삭제할 항목의 `id` 옵션을 입력해야 합니다.");
                    return;
                }

                await interaction.deferReply({ flags: MessageFlags.Ephemeral });
                const deletedTitle = await deleteAssignmentById(guildId, id);

                if (!deletedTitle) {
                    await replyEphemeral(interaction, "❌ 해당 ID의 항목을 찾을 수 없습니다.");
                    return;
                }

                await syncAssignmentSequence();
                await cleanupAssignmentAlerts(interaction.client as Client, id, deletedTitle);

                enqueueAssignmentSheetSync({
                    guildId,
                    assignmentId: id,
                    action: "DELETE",
                });

                await replyEphemeral(interaction, `✅ 항목 **${deletedTitle}** 가 성공적으로 삭제되었습니다!`);
                await updateAssignmentMessage(interaction.client, guildId, false);
            }
        } catch (error) {
            console.error(error);
            await replyEphemeral(interaction, "❌ 오류가 발생했습니다.");
        }
    },
};
