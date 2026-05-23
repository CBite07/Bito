import {
    Client,
    EmbedBuilder,
    ModalBuilder,
    TextInputBuilder,
    TextInputStyle,
    ActionRowBuilder,
    ModalActionRowComponentBuilder,
    ModalSubmitInteraction,
    ButtonBuilder,
    ButtonStyle,
    ButtonInteraction,
    MessageFlags,
} from "discord.js";
import pool from "../utils/db";
import { loadConfig } from "../utils/config";
import { replyEphemeral, requireGuildId } from "../utils/command";

function formatPhoneNumber(number: string): string {
    const cleaned = number.replace(/\D/g, "");
    if (cleaned.length === 11) {
        return cleaned.replace(/(\d{3})(\d{4})(\d{4})/, "$1-$2-$3");
    } else if (cleaned.length === 10) {
        if (cleaned.startsWith("02")) {
            return cleaned.replace(/(\d{2})(\d{4})(\d{4})/, "$1-$2-$3");
        }
        return cleaned.replace(/(\d{3})(\d{3})(\d{4})/, "$1-$2-$3");
    } else if (cleaned.length === 9) {
        if (cleaned.startsWith("02")) {
            return cleaned.replace(/(\d{2})(\d{3})(\d{4})/, "$1-$2-$3");
        }
    } else if (cleaned.length === 8) {
        return cleaned.replace(/(\d{4})(\d{4})/, "$1-$2");
    }
    return number;
}

const updatingFriendBookGuilds = new Set<string>();
const FRIEND_REGISTER_MODAL_PREFIX = "friend_register_modal_";
const FRIEND_SEARCH_MODAL_PREFIX = "friend_search_modal_";
const FRIEND_SEARCH_INPUT_ID = "friend_search_name";
const FRIEND_BOOK_ITEMS_PER_PAGE = 1;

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

type UpcomingBirthdayRow = ProfileRow & { sortNum: number };
type FriendSearchMatch = { profile: ProfileRow; index: number; rank: number; distance: number };

function normalizeFriendSearchValue(value: string): string {
    return value.trim().replace(/\s+/g, "").toLocaleLowerCase("ko-KR");
}

function getCharacterLength(value: string): number {
    return Array.from(value).length;
}

function getLevenshteinDistance(sourceValue: string, targetValue: string): number {
    const source = Array.from(sourceValue);
    const target = Array.from(targetValue);

    if (source.length === 0) return target.length;
    if (target.length === 0) return source.length;

    const previous = Array.from({ length: target.length + 1 }, (_, index) => index);
    const current = new Array<number>(target.length + 1);

    for (let sourceIndex = 1; sourceIndex <= source.length; sourceIndex += 1) {
        current[0] = sourceIndex;

        for (let targetIndex = 1; targetIndex <= target.length; targetIndex += 1) {
            const cost = source[sourceIndex - 1] === target[targetIndex - 1] ? 0 : 1;
            current[targetIndex] = Math.min(
                previous[targetIndex] + 1,
                current[targetIndex - 1] + 1,
                previous[targetIndex - 1] + cost,
            );
        }

        for (let index = 0; index <= target.length; index += 1) {
            previous[index] = current[index];
        }
    }

    return previous[target.length];
}

async function listFriendProfiles(guildId: string) {
    return pool.query<ProfileRow>(
        `SELECT * FROM "Profile" WHERE "guildId" = $1 ORDER BY username ASC`,
        [guildId],
    );
}

async function getFriendProfile(guildId: string, userId: string) {
    const result = await pool.query<ProfileRow>(
        `SELECT * FROM "Profile" WHERE "guildId" = $1 AND "userId" = $2`,
        [guildId, userId],
    );

    return result.rows[0] ?? null;
}

function buildFriendRegisterModal(targetUserId: string, targetUsername: string, profile: ProfileRow | null) {
    const modalTitle = profile ? "수첩 수정" : "수첩 등록";
    const modal = new ModalBuilder()
        .setCustomId(`${FRIEND_REGISTER_MODAL_PREFIX}${targetUserId}`)
        .setTitle(`${modalTitle} - ${targetUsername.substring(0, 25)}`);

    const bdayInput = new TextInputBuilder()
        .setCustomId("bday")
        .setLabel("생일 (예: 5/12 혹은 0512)")
        .setStyle(TextInputStyle.Short)
        .setRequired(false)
        .setPlaceholder("MM/DD");

    if (profile?.month && profile?.day) bdayInput.setValue(`${profile.month}/${profile.day}`);

    const phoneInput = new TextInputBuilder()
        .setCustomId("phone")
        .setLabel("전화번호")
        .setStyle(TextInputStyle.Short)
        .setRequired(false)
        .setPlaceholder("010-1234-5678");

    if (profile?.phone) phoneInput.setValue(profile.phone);

    const instaInput = new TextInputBuilder()
        .setCustomId("insta")
        .setLabel("인스타그램")
        .setStyle(TextInputStyle.Short)
        .setRequired(false)
        .setPlaceholder("아이디만 입력. ex: Bito_ig");

    if (profile?.instagram) instaInput.setValue(profile.instagram);

    const etaInput = new TextInputBuilder()
        .setCustomId("eta")
        .setLabel("에브리타임 아이디")
        .setStyle(TextInputStyle.Short)
        .setRequired(false)
        .setPlaceholder("에타 아이디 입력");

    if (profile?.everytime) etaInput.setValue(profile.everytime);

    modal.addComponents(
        new ActionRowBuilder<ModalActionRowComponentBuilder>().addComponents(bdayInput),
        new ActionRowBuilder<ModalActionRowComponentBuilder>().addComponents(phoneInput),
        new ActionRowBuilder<ModalActionRowComponentBuilder>().addComponents(instaInput),
        new ActionRowBuilder<ModalActionRowComponentBuilder>().addComponents(etaInput),
    );

    return modal;
}

function findClosestFriendProfile(profiles: ProfileRow[], normalizedQuery: string): FriendSearchMatch | null {
    let bestMatch: FriendSearchMatch | null = null;
    const queryLength = getCharacterLength(normalizedQuery);

    for (const [index, profile] of profiles.entries()) {
        const normalizedName = normalizeFriendSearchValue(profile.username);
        const nameLength = getCharacterLength(normalizedName);
        let rank = 2;
        let distance = getLevenshteinDistance(normalizedQuery, normalizedName);
        let isAllowedMatch = false;

        if (normalizedName === normalizedQuery) {
            rank = 0;
            distance = 0;
            isAllowedMatch = true;
        } else if (normalizedName.includes(normalizedQuery) || normalizedQuery.includes(normalizedName)) {
            rank = 1;
            isAllowedMatch = Math.abs(nameLength - queryLength) <= 1;
        } else {
            isAllowedMatch = queryLength >= 3 && queryLength <= 4 && distance <= 1;
        }

        if (!isAllowedMatch) {
            continue;
        }

        if (
            !bestMatch ||
            rank < bestMatch.rank ||
            (rank === bestMatch.rank && distance < bestMatch.distance) ||
            (rank === bestMatch.rank && distance === bestMatch.distance && index < bestMatch.index)
        ) {
            bestMatch = { profile, index, rank, distance };
        }
    }

    return bestMatch;
}

function resolvePageAfterProfileDeletion(profiles: ProfileRow[], deletedUserId: string, currentPage: number): number {
    const totalProfilesAfterDelete = Math.max(0, profiles.length - 1);
    if (totalProfilesAfterDelete === 0) return 1;

    const deletedIndex = profiles.findIndex((profile) => profile.userId === deletedUserId);
    const selectedIndex = Math.max(0, currentPage - 1);

    if (deletedIndex === -1) {
        return Math.min(currentPage, totalProfilesAfterDelete);
    }

    if (deletedIndex === selectedIndex) {
        return Math.min(currentPage, totalProfilesAfterDelete);
    }

    if (deletedIndex < selectedIndex) {
        return Math.max(1, Math.min(currentPage - 1, totalProfilesAfterDelete));
    }

    return Math.min(currentPage, totalProfilesAfterDelete);
}

export async function buildFriendBookPayload(guildId: string, page: number = 1, client?: Client) {
    const allProfiles = await listFriendProfiles(guildId);

    const totalPages = Math.ceil(allProfiles.rows.length / FRIEND_BOOK_ITEMS_PER_PAGE) || 1;

    if (page < 1) page = 1;
    if (page > totalPages) page = totalPages;

    const start = (page - 1) * FRIEND_BOOK_ITEMS_PER_PAGE;
    const embeds: EmbedBuilder[] = [];

    const mainEmbed = new EmbedBuilder()
        .setColor(0xffc0cb)
        .setTitle("📖 우리들의 친구수첩")
        .setDescription(
            "모두와 더 가까워지는 시간 💖\n" +
            "아래 **등록** 버튼으로 내 정보를 작성하거나 수정할 수 있어요.\n" +
            "입력한 정보는 찬빈이의 개인 서버 DB에만 저장되며, 외부 공유 서버나 제3자에게 공개되지 않습니다.",
        );

    if (allProfiles.rows.length === 0) {
        mainEmbed.addFields({ name: "알림", value: "❌ 아직 수첩을 쓴 친구가 없어요! 첫 번째로 적어볼까요? ✨" });
        embeds.push(mainEmbed);
    } else {
        // Show birthdays only on the first page or always?
        // Let's show it always on the main embed to maintain consistency.
        const now = new Date();
        const currentMonth = now.getMonth() + 1;
        const currentDay = now.getDate();
        const todayNum = currentMonth * 100 + currentDay;

        const todayBirthdays: ProfileRow[] = [];
        const upcomingBirthdays: UpcomingBirthdayRow[] = [];

        allProfiles.rows.forEach(row => {
            if (row.month !== null && row.day !== null) {
                if (row.month === currentMonth && row.day === currentDay) {
                    todayBirthdays.push(row);
                } else {
                    const bNum = row.month * 100 + row.day;
                    if (bNum > todayNum) {
                        upcomingBirthdays.push({ ...row, sortNum: bNum });
                    }
                }
            }
        });

        if (todayBirthdays.length > 0) {
            mainEmbed.addFields({
                name: "🥳 오늘의 생일!",
                value: todayBirthdays.map((b) => `✨ **${b.username}** 친구의 생일을 축하해주세요! 🎉`).join("\n"),
            });
        }

        if (upcomingBirthdays.length > 0) {
            upcomingBirthdays.sort((a, b) => a.sortNum - b.sortNum);
            const medals = ["🥇", "🥈", "🥉"];
            mainEmbed.addFields({
                name: "📅 다가오는 생일",
                value: upcomingBirthdays.slice(0, 3)
                    .map((b, i) => `${medals[i] || "•"} **${b.username}** ${b.month}월 ${b.day}일`)
                    .join("\n"),
            });
        }

        embeds.push(mainEmbed);

        const row = allProfiles.rows[start];
        const bday = row.month !== null && row.day !== null ? `${row.month}월 ${row.day}일` : "비공개 🤫";
        const phone = row.phone ? formatPhoneNumber(row.phone) : "비공개 🤫";
        const insta = row.instagram ? `@${row.instagram}` : "비공개 🤫";
        const eta = row.everytime ? row.everytime : "비공개 🤫";

        let avatarUrl = null;
        if (client) {
            try {
                const discordUser = await client.users.fetch(row.userId).catch(() => null);
                if (discordUser) {
                    avatarUrl = discordUser.displayAvatarURL({ size: 256 });
                }
            } catch (err) {
                // 무시
            }
        }

        const profileEmbed = new EmbedBuilder()
            .setColor(0xffc0cb)
            .setTitle(`🧸 ${row.username}님의 프로필`)
            .addFields(
                { name: "🎂 생일", value: bday, inline: true },
                { name: "📞 전화번호", value: phone, inline: true },
                { name: "📸 인스타그램", value: insta, inline: true },
                { name: "🦉 에브리타임 아이디", value: eta, inline: true }
            )
            .setFooter({ text: `페이지 ${page} / ${totalPages} | 전체 ${allProfiles.rows.length}명` })
            .setTimestamp();
        
        if (avatarUrl) {
            profileEmbed.setThumbnail(avatarUrl);
        }
        
        embeds.push(profileEmbed);
    }

    const actionRow = new ActionRowBuilder<ButtonBuilder>().addComponents(
        new ButtonBuilder()
             .setCustomId("friendbook_register")
             .setLabel("등록")
             .setStyle(ButtonStyle.Success),
        new ButtonBuilder()
             .setCustomId(`friendbook_delete_${page}`)
             .setLabel("삭제")
             .setStyle(ButtonStyle.Danger),
    );

    const paginationRow = new ActionRowBuilder<ButtonBuilder>().addComponents(
        new ButtonBuilder()
             .setCustomId(`friendbook_prev_${page}`)
             .setLabel('◀ 이전')
             .setStyle(ButtonStyle.Primary)
             .setDisabled(page === 1),
        new ButtonBuilder()
             .setCustomId(`friendbook_search_${page}`)
             .setLabel('🔎 검색')
             .setStyle(ButtonStyle.Primary)
             .setDisabled(allProfiles.rows.length === 0),
        new ButtonBuilder()
             .setCustomId(`friendbook_next_${page}`)
             .setLabel('다음 ▶')
             .setStyle(ButtonStyle.Primary)
             .setDisabled(page === totalPages || allProfiles.rows.length === 0)
    );

    return { embeds, components: [actionRow, paginationRow] };
}

export async function updateFriendListMessage(client: Client, guildId: string, page: number = 1) {
    if (updatingFriendBookGuilds.has(guildId)) return;
    updatingFriendBookGuilds.add(guildId);
    try {
        const config = loadConfig();
        const channelId = config.friend?.channelId ?? config.friendNotebookChannelId;
        if (!channelId) {
            console.warn("[Friend] friend.channelId 또는 friendNotebookChannelId 설정이 없어 동기화를 건너뜁니다.");
            return;
        }

        const fetchedChannel = await client.channels.fetch(channelId);
        if (!fetchedChannel || !fetchedChannel.isTextBased() || !("send" in fetchedChannel)) return;
        const channel = fetchedChannel;

        const payload = await buildFriendBookPayload(guildId, page, client);

        const messages = await channel.messages.fetch({ limit: 10 });
        const botMessage = messages.find((message) =>
            message.author.id === client.user?.id &&
            message.embeds.length > 0 &&
            message.embeds[0].title === "📖 우리들의 친구수첩"
        );

        if (botMessage) {
            await botMessage.edit(payload);
        } else {
            await channel.send({ ...payload, flags: MessageFlags.SuppressNotifications });
        }
    } catch (error) {
        console.error("[Friend] 수첩 목록 업데이트 실패:", error);
    } finally {
        updatingFriendBookGuilds.delete(guildId);
    }
}

export async function handleFriendBookPagination(interaction: ButtonInteraction) {
    const guildId = await requireGuildId(interaction);
    if (!guildId) return;

    const [, action, firstArg, secondArg] = interaction.customId.split("_");
    const pageToken = secondArg ?? firstArg;
    let targetPage = parseInt(pageToken ?? "", 10);
    if (!Number.isFinite(targetPage)) targetPage = 1;

    if (action === "register") {
        const targetMember = await interaction.guild?.members.fetch(interaction.user.id).catch(() => null);
        const targetUsername = targetMember?.displayName || interaction.user.username;
        const profile = await getFriendProfile(guildId, interaction.user.id);
        const modal = buildFriendRegisterModal(interaction.user.id, targetUsername, profile);
        await interaction.showModal(modal);
        return;
    }

    if (action === "delete") {
        if (firstArg === "cancel") {
            await interaction.update({ content: "삭제를 취소했어요.", components: [] });
            return;
        }

        if (firstArg !== "confirm") {
            const confirmRow = new ActionRowBuilder<ButtonBuilder>().addComponents(
                new ButtonBuilder()
                    .setCustomId(`friendbook_delete_confirm_${targetPage}`)
                    .setLabel("삭제하기")
                    .setStyle(ButtonStyle.Danger),
                new ButtonBuilder()
                    .setCustomId(`friendbook_delete_cancel_${targetPage}`)
                    .setLabel("취소")
                    .setStyle(ButtonStyle.Secondary),
            );

            await interaction.reply({
                content: "정말 친구수첩 기록을 삭제하시겠어요? 삭제한 내용은 되돌릴 수 없어요.",
                components: [confirmRow],
                flags: MessageFlags.Ephemeral,
            });
            return;
        }

        await interaction.deferUpdate();

        const profile = await getFriendProfile(guildId, interaction.user.id);
        if (!profile) {
            await interaction.editReply({ content: "❌ 삭제할 수첩 기록이 없어요.", components: [] });
            return;
        }

        const profilesBeforeDelete = await listFriendProfiles(guildId);
        const nextPage = resolvePageAfterProfileDeletion(profilesBeforeDelete.rows, interaction.user.id, targetPage);

        await pool.query(
            `DELETE FROM "Profile" WHERE "guildId" = $1 AND "userId" = $2`,
            [guildId, interaction.user.id],
        );

        await interaction.editReply({
            content: `🗑️ **${profile.username}** 친구의 기록을 수첩에서 지웠어요.`,
            components: [],
        });
        await updateFriendListMessage(interaction.client, guildId, nextPage);
        return;
    }

    if (action === "search") {
        const modal = new ModalBuilder()
            .setCustomId(`${FRIEND_SEARCH_MODAL_PREFIX}${targetPage}`)
            .setTitle("친구 이름 검색");

        const searchInput = new TextInputBuilder()
            .setCustomId(FRIEND_SEARCH_INPUT_ID)
            .setLabel("친구 이름 (4글자 이하)")
            .setStyle(TextInputStyle.Short)
            .setRequired(true)
            .setPlaceholder("예: 박찬빈");

        modal.addComponents(
            new ActionRowBuilder<ModalActionRowComponentBuilder>().addComponents(searchInput),
        );

        await interaction.showModal(modal);
        return;
    }

    try {
        // 빠른 응답(디스코드 3초 타임아웃 방지)을 위해 먼저 deferUpdate 처리
        await interaction.deferUpdate();
    } catch (err) {
        console.error("[Friend] deferUpdate 실패:", err);
        return;
    }

    if (action === "prev") targetPage -= 1;
    if (action === "next") targetPage += 1;

    try {
        const payload = await buildFriendBookPayload(guildId, targetPage, interaction.client);
        await interaction.editReply(payload);
    } catch (error) {
        console.error("[Friend] 페이지네이션 업데이트 실패:", error);
    }
}

export const handleFriendModalSubmit = async (interaction: ModalSubmitInteraction) => {
    if (interaction.customId.startsWith(FRIEND_SEARCH_MODAL_PREFIX)) {
        try {
            const guildId = await requireGuildId(interaction);
            if (!guildId) return;

            const rawSearchName = interaction.fields.getTextInputValue(FRIEND_SEARCH_INPUT_ID);
            const normalizedSearchName = normalizeFriendSearchValue(rawSearchName);

            if (!normalizedSearchName) {
                await replyEphemeral(interaction, "❌ 이름을 입력해주세요.");
                return;
            }

            if (getCharacterLength(normalizedSearchName) >= 5) {
                await replyEphemeral(interaction, "❌ 친구 이름은 4글자 이하로 입력해주세요.");
                return;
            }

            if (!interaction.message) {
                await replyEphemeral(interaction, "❌ 검색할 친구수첩 메시지를 찾을 수 없어요. 검색 버튼에서 다시 시도해주세요.");
                return;
            }

            await interaction.deferReply({ flags: MessageFlags.Ephemeral });

            const allProfiles = await listFriendProfiles(guildId);
            if (allProfiles.rows.length === 0) {
                await interaction.editReply({ content: "❌ 아직 수첩을 쓴 친구가 없어요." });
                return;
            }

            const match = findClosestFriendProfile(allProfiles.rows, normalizedSearchName);
            if (!match) {
                await interaction.editReply({ content: "❌ 등록된 친구를 찾지 못했어요. 이름을 다시 확인해주세요." });
                return;
            }

            const targetPage = Math.floor(match.index / FRIEND_BOOK_ITEMS_PER_PAGE) + 1;
            const payload = await buildFriendBookPayload(guildId, targetPage, interaction.client);
            await interaction.message.edit(payload);
            await interaction.editReply({ content: `🔎 가장 가까운 결과: **${match.profile.username}**` });
        } catch (error) {
            console.error(error);
            await replyEphemeral(interaction, "❌ 검색 중 오류가 발생했습니다.");
        }
        return;
    }

    if (!interaction.customId.startsWith(FRIEND_REGISTER_MODAL_PREFIX)) return;

    try {
        const guildId = await requireGuildId(interaction);
        if (!guildId) return;

        const targetUserId = interaction.customId.replace(FRIEND_REGISTER_MODAL_PREFIX, "");
        const targetMember = await interaction.guild?.members.fetch(targetUserId).catch(() => null);
        const targetUsername = targetMember?.displayName || interaction.user.username; // fallback since we don't know the exact username if fetch fails
        const existingProfile = await getFriendProfile(guildId, targetUserId);

        const bdayInput = interaction.fields.getTextInputValue("bday").trim();
        const phoneInput = interaction.fields.getTextInputValue("phone").trim();
        const instaInput = interaction.fields.getTextInputValue("insta").trim();
        const etaInput = interaction.fields.getTextInputValue("eta").trim();

        let month = null;
        let day = null;
        if (bdayInput) {
            // "0512", "5/12", "5월 12일" 형식 파싱 시도
            const match = bdayInput.match(/(\d{1,2})[^\d]*(\d{1,2})/);
            if (match) {
                month = parseInt(match[1]);
                day = parseInt(match[2]);
                if (month < 1 || month > 12 || day < 1 || day > 31) {
                    await replyEphemeral(interaction, "❌ 생일은 올바른 날짜여야 합니다. (예: 5/12 혹은 0512)");
                    return;
                }
            } else {
                await replyEphemeral(interaction, "❌ 생일 형식을 인식할 수 없습니다. (예: 5/12 혹은 0512)");
                return;
            }
        }

        if (!bdayInput && !phoneInput && !instaInput && !etaInput) {
            await replyEphemeral(interaction, "❌ 적어도 하나의 정보는 입력해야 합니다!");
            return;
        }

        const cleanedPhone = phoneInput ? phoneInput.replace(/\D/g, "") : null;
        const finalInsta = instaInput || null;
        const finalEta = etaInput || null;

        await pool.query(
            `INSERT INTO "Profile" ("guildId", "userId", username, month, day, phone, instagram, everytime, "updatedAt")
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, NOW())
             ON CONFLICT ("guildId", "userId")
             DO UPDATE SET 
                username = $3, month = $4, day = $5, phone = $6, instagram = $7, everytime = $8, "updatedAt" = NOW()`,
            [guildId, targetUserId, targetUsername, month, day, cleanedPhone, finalInsta, finalEta]
        );

        const embed = new EmbedBuilder()
            .setColor(0xffa500)
            .setTitle(existingProfile ? "💖 수첩 내용을 수정했어요!" : "💖 수첩에 예쁘게 적었어요!")
            .setDescription(`**${targetUsername}** 친구의 수첩 내용이에요 ✨`)
            .addFields(
                { name: "🎂 생일", value: month && day ? `${month}월 ${day}일` : "비공개 🤫", inline: true },
                { name: "📞 전화번호", value: cleanedPhone ? formatPhoneNumber(cleanedPhone) : "비공개 🤫", inline: true },
                { name: "📸 인스타", value: finalInsta ? `@${finalInsta}` : "비공개 🤫", inline: true },
                { name: "🦉 에브리타임 아이디", value: finalEta || "비공개 🤫", inline: true }
            )
            .setTimestamp();

        await replyEphemeral(interaction, { embeds: [embed] });
        await updateFriendListMessage(interaction.client, guildId);

    } catch (error) {
        console.error(error);
        await replyEphemeral(interaction, "❌ 오류가 발생했습니다.");
    }
};
