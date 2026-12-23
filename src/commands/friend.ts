import {
    ActionRowBuilder,
    ButtonBuilder,
    ButtonInteraction,
    ButtonStyle,
    Client,
    EmbedBuilder,
    escapeMarkdown,
    MessageFlags,
    ModalActionRowComponentBuilder,
    ModalBuilder,
    ModalSubmitInteraction,
    StringSelectMenuBuilder,
    StringSelectMenuInteraction,
    TextInputBuilder,
    TextInputStyle,
} from "discord.js";
import { formatBrandFooter, hexToColorInt } from "../config/brand";
import { getPool } from "../utils/db";
import { getBrandConfig, loadConfig } from "../utils/config";
import { replyEphemeral, requireGuildId } from "../utils/command";
import { formatLocalDate, isValidMonthDay } from "../utils/time";
import { deleteManagedMessage, getManagedMessage, saveManagedMessage } from "../domains/system/repository";

const REGISTER_MODAL_ID = "friend_register_modal";
const SEARCH_MODAL_ID = "friend_search_modal";
const SEARCH_INPUT_ID = "friend_search_name";
const updatingGuilds = new Set<string>();
const pendingUpdateGuilds = new Set<string>();

type ProfileRow = {
    guildId: string;
    userId: string;
    username: string;
    month: number | null;
    day: number | null;
    phone: string | null;
    instagram: string | null;
    everytime: string | null;
};

function normalize(value: string): string {
    return value.trim().replace(/\s+/g, "").toLocaleLowerCase("ko-KR");
}

function hasControlCharacters(value: string): boolean {
    return /[\u0000-\u001F\u007F]/.test(value);
}

function formatPhoneNumber(value: string): string {
    const digits = value.replace(/\D/g, "");
    if (digits.length === 11) return digits.replace(/(\d{3})(\d{4})(\d{4})/, "$1-$2-$3");
    if (digits.length === 10 && digits.startsWith("02")) return digits.replace(/(\d{2})(\d{4})(\d{4})/, "$1-$2-$3");
    if (digits.length === 10) return digits.replace(/(\d{3})(\d{3})(\d{4})/, "$1-$2-$3");
    return digits;
}

async function listProfiles(guildId: string): Promise<ProfileRow[]> {
    const result = await getPool().query<ProfileRow>(
        `SELECT "guildId", "userId", username, month, day, phone, instagram, everytime
         FROM "Profile" WHERE "guildId" = $1 ORDER BY username ASC, "userId" ASC`,
        [guildId],
    );
    return result.rows;
}

async function getProfile(guildId: string, userId: string): Promise<ProfileRow | null> {
    const result = await getPool().query<ProfileRow>(
        `SELECT "guildId", "userId", username, month, day, phone, instagram, everytime
         FROM "Profile" WHERE "guildId" = $1 AND "userId" = $2`,
        [guildId, userId],
    );
    return result.rows[0] ?? null;
}

function formatProfileDetails(profile: ProfileRow): string {
    const birthday = profile.month && profile.day ? `${profile.month}월 ${profile.day}일` : "미등록";
    const phone = profile.phone ? formatPhoneNumber(profile.phone) : "미등록";
    const instagram = profile.instagram ? `@${escapeMarkdown(profile.instagram)}` : "미등록";
    const everytime = profile.everytime ? escapeMarkdown(profile.everytime) : "미등록";
    return [
        `🎂 **생일**　${birthday}`,
        `📞 **전화번호**　${phone}`,
        `📸 **인스타그램**　${instagram}`,
        `🦉 **에브리타임**　${everytime}`,
    ].join("\n");
}

function profileEmbed(profile: ProfileRow): EmbedBuilder {
    const brand = getBrandConfig();
    const embed = new EmbedBuilder()
        .setColor(hexToColorInt(brand.colors.accent))
        .setTitle(`🧸 ${escapeMarkdown(profile.username)}님의 프로필`)
        .setDescription(formatProfileDetails(profile));
    const footer = formatBrandFooter(brand);
    if (footer) embed.setFooter({ text: footer });
    return embed;
}

async function buildFriendBookPayload(guildId: string) {
    const profiles = await listProfiles(guildId);
    const brand = getBrandConfig();
    const overview = new EmbedBuilder()
        .setColor(hexToColorInt(brand.colors.accent))
        .setTitle("📖 우리들의 친구수첩")
        .setDescription(
            "등록한 생일·전화번호·SNS는 이 서버의 구성원이 볼 수 있습니다.\n" +
            "검색 결과는 요청자에게만 표시되지만 서버 구성원 누구나 검색할 수 있습니다.\n" +
            "공개에 동의하는 정보만 입력하고, 언제든지 본인이 수정하거나 삭제해주세요.",
        )
        .addFields({
            name: profiles.length > 0 ? `등록된 친구 ${profiles.length}명` : "아직 등록된 친구가 없습니다",
            value: profiles.length > 0
                ? "아래 목록에서 선택하거나 `이름 직접 검색` 버튼으로 찾아보세요."
                : "`내 정보 등록·수정` 버튼으로 첫 번째 친구수첩을 등록해보세요.",
        });
    const footer = formatBrandFooter(brand, `마지막 확인 ${formatLocalDate()}`);
    if (footer) overview.setFooter({ text: footer });
    const embeds = [overview];
    const actions = new ActionRowBuilder<ButtonBuilder>().addComponents(
        new ButtonBuilder().setCustomId("friendbook_register").setLabel("내 정보 등록·수정").setStyle(ButtonStyle.Success),
        new ButtonBuilder().setCustomId("friendbook_delete").setLabel("내 정보 삭제").setStyle(ButtonStyle.Danger),
        new ButtonBuilder().setCustomId("friendbook_search").setLabel("이름 직접 검색").setStyle(ButtonStyle.Secondary).setDisabled(profiles.length === 0),
    );
    if (profiles.length === 0) return { embeds, components: [actions] };

    const visibleOptions = profiles.slice(0, 25);
    const friendSelect = new StringSelectMenuBuilder()
        .setCustomId("friendbook_select")
        .setPlaceholder(profiles.length > 25 ? "친구 선택 · 처음 25명" : `친구 선택 · ${profiles.length}명`)
        .addOptions(visibleOptions.map((profile) => ({
            label: profile.username.slice(0, 100),
            value: profile.userId,
            description: "프로필을 나에게만 표시합니다",
        })));
    const selectRow = new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(friendSelect);
    return { embeds, components: [selectRow, actions] };
}

export async function handleFriendBookSelect(interaction: StringSelectMenuInteraction): Promise<void> {
    if (interaction.customId !== "friendbook_select") return;
    const guildId = await requireGuildId(interaction);
    if (!guildId) return;
    const selectedUserId = interaction.values[0];
    const profile = selectedUserId ? await getProfile(guildId, selectedUserId) : null;
    if (!profile) {
        await replyEphemeral(interaction, "선택한 친구의 정보가 삭제되었거나 변경되었습니다. 패널을 다시 확인해주세요.");
        return;
    }
    await interaction.reply({ content: "🔎 선택한 친구", embeds: [profileEmbed(profile)], flags: 64 });
}

export async function updateFriendListMessage(client: Client, guildId: string): Promise<void> {
    if (updatingGuilds.has(guildId)) {
        pendingUpdateGuilds.add(guildId);
        return;
    }
    updatingGuilds.add(guildId);
    try {
        do {
            pendingUpdateGuilds.delete(guildId);
            const channelId = loadConfig().friend.channelId;
            const channel = await client.channels.fetch(channelId);
            if (!channel?.isTextBased() || !("send" in channel) || !("messages" in channel)) {
                throw new Error("친구수첩 채널에 메시지를 보낼 수 없습니다.");
            }
            const payload = await buildFriendBookPayload(guildId);
            const managed = await getManagedMessage(guildId, "friend-book");
            if (managed?.channelId === channelId) {
                const message = await channel.messages.fetch(managed.messageId).catch(() => null);
                if (message?.editable) {
                    await message.edit(payload);
                    continue;
                }
                await deleteManagedMessage(guildId, "friend-book");
            }
            const message = await channel.send({ ...payload, flags: MessageFlags.SuppressNotifications });
            await saveManagedMessage(guildId, "friend-book", channelId, message.id);
        } while (pendingUpdateGuilds.has(guildId));
    } finally {
        updatingGuilds.delete(guildId);
        pendingUpdateGuilds.delete(guildId);
    }
}

function buildRegisterModal(profile: ProfileRow | null): ModalBuilder {
    const modal = new ModalBuilder().setCustomId(REGISTER_MODAL_ID).setTitle(profile ? "친구수첩 수정" : "친구수첩 등록");
    const fields = [
        new TextInputBuilder().setCustomId("bday").setLabel("생일 (예: 5/12)").setStyle(TextInputStyle.Short).setRequired(false).setMaxLength(10),
        new TextInputBuilder().setCustomId("phone").setLabel("공개할 전화번호").setStyle(TextInputStyle.Short).setRequired(false).setMaxLength(20),
        new TextInputBuilder().setCustomId("insta").setLabel("공개할 인스타그램 아이디").setStyle(TextInputStyle.Short).setRequired(false).setMaxLength(30),
        new TextInputBuilder().setCustomId("eta").setLabel("공개할 에브리타임 아이디").setStyle(TextInputStyle.Short).setRequired(false).setMaxLength(50),
    ];
    if (profile?.month && profile.day) fields[0].setValue(`${profile.month}/${profile.day}`);
    if (profile?.phone) fields[1].setValue(profile.phone);
    if (profile?.instagram) fields[2].setValue(profile.instagram);
    if (profile?.everytime) fields[3].setValue(profile.everytime);
    modal.addComponents(...fields.map((field) => new ActionRowBuilder<ModalActionRowComponentBuilder>().addComponents(field)));
    return modal;
}

export async function handleFriendBookPagination(interaction: ButtonInteraction): Promise<void> {
    const guildId = await requireGuildId(interaction);
    if (!guildId) return;
    const parts = interaction.customId.split("_");
    const action = parts[1];

    if (action === "register") {
        await interaction.showModal(buildRegisterModal(await getProfile(guildId, interaction.user.id)));
        return;
    }
    if (action === "search") {
        const input = new TextInputBuilder().setCustomId(SEARCH_INPUT_ID).setLabel("친구 이름").setStyle(TextInputStyle.Short).setRequired(true).setMaxLength(30);
        const modal = new ModalBuilder().setCustomId(SEARCH_MODAL_ID).setTitle("친구 검색")
            .addComponents(new ActionRowBuilder<ModalActionRowComponentBuilder>().addComponents(input));
        await interaction.showModal(modal);
        return;
    }
    if (action === "delete") {
        if (parts[2] === "cancel") {
            await interaction.update({ content: "삭제를 취소했습니다.", components: [] });
            return;
        }
        if (parts[2] !== "confirm") {
            const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
                new ButtonBuilder().setCustomId("friendbook_delete_confirm").setLabel("삭제하기").setStyle(ButtonStyle.Danger),
                new ButtonBuilder().setCustomId("friendbook_delete_cancel").setLabel("취소").setStyle(ButtonStyle.Secondary),
            );
            await interaction.reply({ content: "공개된 친구수첩 정보를 삭제할까요?", components: [row], flags: 64 });
            return;
        }
        const result = await getPool().query(`DELETE FROM "Profile" WHERE "guildId" = $1 AND "userId" = $2`, [guildId, interaction.user.id]);
        await interaction.update({ content: result.rowCount ? "내 친구수첩 정보를 삭제했습니다." : "삭제할 정보가 없습니다.", components: [] });
        await updateFriendListMessage(interaction.client, guildId);
    }
}

function parseBirthday(value: string): { month: number; day: number } | null {
    const match = value.match(/^(\d{1,2})\s*(?:[./-]|월)\s*(\d{1,2})\s*(?:일)?$/);
    if (!match) return null;
    const month = Number(match[1]);
    const day = Number(match[2]);
    return isValidMonthDay(month, day) ? { month, day } : null;
}

export async function handleFriendModalSubmit(interaction: ModalSubmitInteraction): Promise<void> {
    const guildId = await requireGuildId(interaction);
    if (!guildId) return;

    if (interaction.customId === SEARCH_MODAL_ID || interaction.customId.startsWith(`${SEARCH_MODAL_ID}_`)) {
        const query = normalize(interaction.fields.getTextInputValue(SEARCH_INPUT_ID));
        if (!query) {
            await replyEphemeral(interaction, "검색할 이름을 입력해주세요.");
            return;
        }
        const profiles = await listProfiles(guildId);
        const exact = profiles.find((profile) => normalize(profile.username) === query);
        const partial = profiles.find((profile) => normalize(profile.username).includes(query));
        const match = exact ?? partial;
        if (!match) {
            await replyEphemeral(interaction, "등록된 친구를 찾지 못했습니다.");
            return;
        }
        await interaction.reply({ content: "🔎 검색 결과", embeds: [profileEmbed(match)], flags: 64 });
        return;
    }

    if (interaction.customId !== REGISTER_MODAL_ID) return;
    const birthdayText = interaction.fields.getTextInputValue("bday").trim();
    const phoneText = interaction.fields.getTextInputValue("phone").trim();
    const instagram = interaction.fields.getTextInputValue("insta").trim();
    const everytime = interaction.fields.getTextInputValue("eta").trim();
    if ([birthdayText, phoneText, instagram, everytime].every((value) => !value)) {
        await replyEphemeral(interaction, "적어도 하나의 정보를 입력해주세요.");
        return;
    }
    if ([phoneText, instagram, everytime].some(hasControlCharacters)) {
        await replyEphemeral(interaction, "입력값에 사용할 수 없는 제어 문자가 포함되어 있습니다.");
        return;
    }
    const birthday = birthdayText ? parseBirthday(birthdayText) : null;
    if (birthdayText && !birthday) {
        await replyEphemeral(interaction, "실제로 존재하는 생일을 입력해주세요. 예: 5/12");
        return;
    }
    const phone = phoneText ? phoneText.replace(/\D/g, "") : null;
    if (phoneText && !/^[0-9+().\-\s]+$/.test(phoneText)) {
        await replyEphemeral(interaction, "전화번호에는 숫자와 일반적인 구분 기호만 사용할 수 있습니다.");
        return;
    }
    if (phone && (phone.length < 7 || phone.length > 15)) {
        await replyEphemeral(interaction, "전화번호는 7~15자리 숫자여야 합니다.");
        return;
    }
    if (instagram && !/^[a-zA-Z0-9._]{1,30}$/.test(instagram)) {
        await replyEphemeral(interaction, "인스타그램 아이디 형식이 올바르지 않습니다.");
        return;
    }
    if (everytime && !/^[a-zA-Z0-9_.-]{1,50}$/.test(everytime)) {
        await replyEphemeral(interaction, "에브리타임 아이디 형식이 올바르지 않습니다.");
        return;
    }
    const member = await interaction.guild?.members.fetch(interaction.user.id).catch(() => null);
    const username = (member?.displayName || interaction.user.username).slice(0, 100);
    await getPool().query(
        `INSERT INTO "Profile" ("guildId", "userId", username, month, day, phone, instagram, everytime, "updatedAt")
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, NOW())
         ON CONFLICT ("guildId", "userId") DO UPDATE SET
           username = EXCLUDED.username, month = EXCLUDED.month, day = EXCLUDED.day,
           phone = EXCLUDED.phone, instagram = EXCLUDED.instagram, everytime = EXCLUDED.everytime, "updatedAt" = NOW()`,
        [guildId, interaction.user.id, username, birthday?.month ?? null, birthday?.day ?? null, phone, instagram || null, everytime || null],
    );
    await replyEphemeral(interaction, { content: "공개 친구수첩 정보를 저장했습니다.", embeds: [profileEmbed({ guildId, userId: interaction.user.id, username, month: birthday?.month ?? null, day: birthday?.day ?? null, phone, instagram: instagram || null, everytime: everytime || null })] });
    await updateFriendListMessage(interaction.client, guildId);
}
