import {
    ActionRowBuilder,
    ChatInputCommandInteraction,
    EmbedBuilder,
    ModalBuilder,
    ModalSubmitInteraction,
    PermissionFlagsBits,
    SlashCommandBuilder,
    TextInputBuilder,
    TextInputStyle,
} from "discord.js";
import { formatBrandFooter, hexToColorInt } from "../config/brand";
import { isFeatureActive } from "../config/features";
import {
    ASSIGNMENT_CREATE_MODAL_ID,
    getAssignmentService,
    normalizeLeadMinutes,
    parseKstDateTimeInput,
} from "../domains/assignments/service";
import { getBrandConfig, getFeatureConfig } from "../utils/config";
import { replyEphemeral, requireGuildId } from "../utils/command";
import { formatKstDateTime } from "../utils/time";
import type { Command } from "./type";

export const assignmentCommand: Command = {
    data: new SlashCommandBuilder()
        .setName("과제")
        .setDescription("개인별 과제(교양·전공·공통)와 마감 알림을 관리합니다.")
        .addSubcommand((sub) =>
            sub
                .setName("등록")
                .setDescription("과제를 직접 등록합니다. (학사포털/LMS 로그인 없이 수동 입력)")
                .addStringOption((opt) =>
                    opt.setName("과목명").setDescription("과목 이름 (예: 심리학개론, 자료구조)").setRequired(true).setMaxLength(60),
                )
                .addStringOption((opt) =>
                    opt.setName("과제명").setDescription("과제 제목 (예: 독후감 리포트)").setRequired(true).setMaxLength(100),
                )
                .addStringOption((opt) =>
                    opt
                        .setName("마감일시")
                        .setDescription("Asia/Seoul 기준 (예: 2026-10-15 23:59, 10/15 18:00, 내일 23:59)")
                        .setRequired(true)
                        .setMaxLength(40),
                )
                .addBooleanOption((opt) =>
                    opt.setName("교양여부").setDescription("개인 교양 과목 여부 (기본값: 아니오)"),
                ),
        )
        .addSubcommand((sub) =>
            sub.setName("모달등록").setDescription("팝업 입력창(모달)으로 과제를 간편하게 등록합니다."),
        )
        .addSubcommand((sub) =>
            sub
                .setName("목록")
                .setDescription("등록된 내 과제 목록을 확인합니다.")
                .addBooleanOption((opt) =>
                    opt.setName("완료포함").setDescription("완료된 과제도 함께 표시할지 여부"),
                ),
        )
        .addSubcommand((sub) =>
            sub
                .setName("완료")
                .setDescription("과제를 완료 처리해 이후 알림을 중지합니다.")
                .addStringOption((opt) => opt.setName("과제id").setDescription("완료할 과제 ID").setRequired(true)),
        )
        .addSubcommand((sub) =>
            sub
                .setName("스누즈")
                .setDescription("특정 과제의 알림을 잠시 미룹니다.")
                .addStringOption((opt) => opt.setName("과제id").setDescription("과제 ID").setRequired(true))
                .addIntegerOption((opt) =>
                    opt.setName("분").setDescription("미룰 시간(분, 5~720)").setRequired(true).setMinValue(5).setMaxValue(720),
                ),
        )
        .addSubcommand((sub) =>
            sub
                .setName("삭제")
                .setDescription("등록된 과제를 삭제합니다.")
                .addStringOption((opt) => opt.setName("과제id").setDescription("삭제할 과제 ID").setRequired(true)),
        )
        .addSubcommand((sub) =>
            sub
                .setName("알림설정")
                .setDescription("개인 과제 알림 시점, 방해 금지 시간대(KST), DM 수신 여부를 설정합니다.")
                .addStringOption((opt) =>
                    opt
                        .setName("알림시점")
                        .setDescription("마감 전 알림 분 목록 (쉼표 구분, 기본: 1440,60 = D-1, H-1)")
                        .setMaxLength(40),
                )
                .addIntegerOption((opt) =>
                    opt.setName("방해금지시작").setDescription("방해 금지 시작 시각 (0~23 KST)").setMinValue(0).setMaxValue(23),
                )
                .addIntegerOption((opt) =>
                    opt.setName("방해금지종료").setDescription("방해 금지 종료 시각 (0~23 KST)").setMinValue(0).setMaxValue(23),
                )
                .addBooleanOption((opt) =>
                    opt.setName("방해금지해제").setDescription("방해 금지 시간대를 해제합니다."),
                )
                .addBooleanOption((opt) =>
                    opt.setName("dm수신").setDescription("DM 알림 수신 여부 (true=켜기, false=끄기)"),
                ),
        )
        .addSubcommandGroup((group) =>
            group
                .setName("교양")
                .setDescription("개인별 교양 과목을 자유롭게 등록·수정·삭제합니다.")
                .addSubcommand((sub) =>
                    sub
                        .setName("추가")
                        .setDescription("내 교양 과목을 추가합니다.")
                        .addStringOption((opt) =>
                            opt.setName("과목명").setDescription("교양 과목 이름").setRequired(true).setMaxLength(60),
                        ),
                )
                .addSubcommand((sub) => sub.setName("목록").setDescription("내 교양 과목 목록을 확인합니다."))
                .addSubcommand((sub) =>
                    sub
                        .setName("수정")
                        .setDescription("내 교양 과목 이름을 변경합니다.")
                        .addStringOption((opt) =>
                            opt.setName("기존과목").setDescription("기존 과목명 또는 ID").setRequired(true).setMaxLength(60),
                        )
                        .addStringOption((opt) =>
                            opt.setName("새과목명").setDescription("새 과목명").setRequired(true).setMaxLength(60),
                        ),
                )
                .addSubcommand((sub) =>
                    sub
                        .setName("삭제")
                        .setDescription("내 교양 과목을 삭제합니다.")
                        .addStringOption((opt) =>
                            opt.setName("과목").setDescription("삭제할 과목명 또는 ID").setRequired(true).setMaxLength(60),
                        ),
                ),
        )
        .addSubcommandGroup((group) =>
            group
                .setName("공통")
                .setDescription("공통/전공 과목 조회 및 선택 구독을 관리합니다.")
                .addSubcommand((sub) =>
                    sub
                        .setName("목록")
                        .setDescription("등록된 공통/전공 과목 목록을 확인합니다.")
                        .addStringOption((opt) => opt.setName("학과").setDescription("학과 필터").setMaxLength(40))
                        .addIntegerOption((opt) => opt.setName("학년").setDescription("학년 필터 (1~4)").setMinValue(1).setMaxValue(4)),
                )
                .addSubcommand((sub) =>
                    sub
                        .setName("구독")
                        .setDescription("공통/전공 과목을 구독합니다.")
                        .addStringOption((opt) => opt.setName("과목id").setDescription("과목 ID").setRequired(true)),
                )
                .addSubcommand((sub) =>
                    sub
                        .setName("구독해제")
                        .setDescription("공통/전공 과목 구독을 해제합니다.")
                        .addStringOption((opt) => opt.setName("과목id").setDescription("과목 ID").setRequired(true)),
                )
                .addSubcommand((sub) =>
                    sub
                        .setName("등록")
                        .setDescription("공통/전공 과목을 등록합니다. (관리자 전용)")
                        .addStringOption((opt) => opt.setName("과목명").setDescription("과목명").setRequired(true).setMaxLength(60))
                        .addStringOption((opt) =>
                            opt
                                .setName("구분")
                                .setDescription("과목 구분")
                                .setRequired(true)
                                .addChoices(
                                    { name: "전공", value: "major" },
                                    { name: "공통", value: "common" },
                                ),
                        )
                        .addStringOption((opt) => opt.setName("학과").setDescription("학과명 (선택)").setMaxLength(40))
                        .addIntegerOption((opt) => opt.setName("학년").setDescription("학년 (선택, 1~4)").setMinValue(1).setMaxValue(4)),
                ),
        ),

    async execute(interaction: ChatInputCommandInteraction): Promise<void> {
        const guildId = await requireGuildId(interaction);
        if (!guildId) return;

        if (!isFeatureActive(getFeatureConfig(), "assignments")) {
            await replyEphemeral(interaction, "⚠️ 과제 알림 기능이 현재 비활성화되어 있습니다.");
            return;
        }

        const service = getAssignmentService();
        const group = interaction.options.getSubcommandGroup(false);
        const sub = interaction.options.getSubcommand();

        if (group === "교양") {
            if (sub === "추가") {
                const name = interaction.options.getString("과목명", true);
                const course = await service.addPersonalElective(guildId, interaction.user.id, name);
                await replyEphemeral(interaction, `✅ 개인 교양 과목 **${course.name}**(\`${course.id}\`)을 등록했습니다.`);
                return;
            }
            if (sub === "목록") {
                const list = await service.listPersonalElectives(guildId, interaction.user.id);
                if (list.length === 0) {
                    await replyEphemeral(interaction, "ℹ️ 등록된 개인 교양 과목이 없습니다. `/과제 교양 추가`로 등록해보세요.");
                    return;
                }
                const lines = list.map((c) => `• **${c.name}** (\`${c.id}\`)`).join("\n");
                await replyEphemeral(interaction, `📚 **내 교양 과목 (${list.length}개)**\n${lines}`);
                return;
            }
            if (sub === "수정") {
                const target = interaction.options.getString("기존과목", true);
                const newName = interaction.options.getString("새과목명", true);
                const ok = await service.renamePersonalElective(guildId, interaction.user.id, target, newName);
                await replyEphemeral(
                    interaction,
                    ok ? `✅ 교양 과목명을 **${newName}**으로 수정했습니다.` : "❌ 해당 교양 과목을 찾을 수 없습니다.",
                );
                return;
            }
            if (sub === "삭제") {
                const target = interaction.options.getString("과목", true);
                const ok = await service.deletePersonalElective(guildId, interaction.user.id, target);
                await replyEphemeral(
                    interaction,
                    ok ? `🗑️ 교양 과목(**${target}**)을 삭제했습니다.` : "❌ 해당 교양 과목을 찾을 수 없습니다.",
                );
                return;
            }
        }

        if (group === "공통") {
            if (sub === "목록") {
                const department = interaction.options.getString("학과") ?? undefined;
                const grade = interaction.options.getInteger("학년") ?? undefined;
                const courses = await service.listCommonCourses(guildId, { department, grade });
                const subscribed = new Set(await service.listSubscribedCourseIds(guildId, interaction.user.id));
                if (courses.length === 0) {
                    await replyEphemeral(interaction, "ℹ️ 조건에 맞는 공통/전공 과목이 없습니다.");
                    return;
                }
                const lines = courses.map((c) => {
                    const meta = [c.kind === "major" ? "전공" : "공통", c.department, c.grade ? `${c.grade}학년` : null]
                        .filter(Boolean)
                        .join(" · ");
                    const mark = subscribed.has(c.id) ? "✅ 구독중" : "⬜ 미구독";
                    return `• \`${c.id}\` **${c.name}** (${meta}) — ${mark}`;
                });
                await replyEphemeral(interaction, `🏫 **공통/전공 과목 목록**\n${lines.join("\n")}`);
                return;
            }
            if (sub === "구독") {
                const courseId = interaction.options.getString("과목id", true).trim();
                const courses = await service.listCommonCourses(guildId);
                const exists = courses.find((c) => c.id === courseId);
                if (!exists) {
                    await replyEphemeral(interaction, "❌ 해당 공통/전공 과목 ID를 찾을 수 없습니다.");
                    return;
                }
                await service.subscribeCommonCourse(guildId, interaction.user.id, courseId);
                await replyEphemeral(interaction, `✅ **${exists.name}**(\`${courseId}\`) 과목을 구독했습니다.`);
                return;
            }
            if (sub === "구독해제") {
                const courseId = interaction.options.getString("과목id", true).trim();
                const ok = await service.unsubscribeCommonCourse(guildId, interaction.user.id, courseId);
                await replyEphemeral(interaction, ok ? `🔕 과목(\`${courseId}\`) 구독을 해제했습니다.` : "ℹ️ 구독 중인 과목이 아닙니다.");
                return;
            }
            if (sub === "등록") {
                if (!interaction.memberPermissions?.has(PermissionFlagsBits.Administrator)) {
                    await replyEphemeral(interaction, "❌ 공통/전공 과목 등록은 관리자만 실행할 수 있습니다.");
                    return;
                }
                const name = interaction.options.getString("과목명", true);
                const kind = interaction.options.getString("구분", true) as "major" | "common";
                const department = interaction.options.getString("학과");
                const grade = interaction.options.getInteger("학년");
                const created = await service.registerCommonCourse({ guildId, name, kind, department, grade });
                await replyEphemeral(interaction, `✅ 공통/전공 과목 **${created.name}**(\`${created.id}\`)을 등록했습니다.`);
                return;
            }
        }

        if (sub === "모달등록") {
            const modal = new ModalBuilder()
                .setCustomId(ASSIGNMENT_CREATE_MODAL_ID)
                .setTitle("새 과제 등록");
            modal.addComponents(
                new ActionRowBuilder<TextInputBuilder>().addComponents(
                    new TextInputBuilder()
                        .setCustomId("courseName")
                        .setLabel("과목명")
                        .setPlaceholder("예: 심리학개론 또는 자료구조")
                        .setStyle(TextInputStyle.Short)
                        .setMaxLength(60)
                        .setRequired(true),
                ),
                new ActionRowBuilder<TextInputBuilder>().addComponents(
                    new TextInputBuilder()
                        .setCustomId("isElective")
                        .setLabel("교양 여부 (교양 / 전공)")
                        .setPlaceholder("교양 또는 전공 입력 (기본: 전공)")
                        .setStyle(TextInputStyle.Short)
                        .setMaxLength(10)
                        .setRequired(false),
                ),
                new ActionRowBuilder<TextInputBuilder>().addComponents(
                    new TextInputBuilder()
                        .setCustomId("title")
                        .setLabel("과제명")
                        .setPlaceholder("예: 중간 리포트 제출")
                        .setStyle(TextInputStyle.Short)
                        .setMaxLength(100)
                        .setRequired(true),
                ),
                new ActionRowBuilder<TextInputBuilder>().addComponents(
                    new TextInputBuilder()
                        .setCustomId("dueAt")
                        .setLabel("마감 일시 (Asia/Seoul)")
                        .setPlaceholder("예: 내일 23:59 또는 10/15 18:00 또는 2026-10-15 23:59")
                        .setStyle(TextInputStyle.Short)
                        .setMaxLength(40)
                        .setRequired(true),
                ),
            );
            await interaction.showModal(modal);
            return;
        }

        if (sub === "등록") {
            const courseName = interaction.options.getString("과목명", true);
            const title = interaction.options.getString("과제명", true);
            const rawDue = interaction.options.getString("마감일시", true);
            const isElective = interaction.options.getBoolean("교양여부") ?? false;

            const dueAt = parseKstDateTimeInput(rawDue);
            if (!dueAt) {
                await replyEphemeral(
                    interaction,
                    "❌ 마감 일시를 해석할 수 없습니다. 예: `2026-10-15 23:59`, `10/15 18:00`, `내일 23:59`",
                );
                return;
            }
            if (dueAt.getTime() <= Date.now()) {
                await replyEphemeral(interaction, "❌ 이미 지난 시간은 마감 일시로 등록할 수 없습니다.");
                return;
            }

            const created = await service.createAssignment({
                guildId,
                userId: interaction.user.id,
                courseName,
                isElective,
                title,
                dueAt,
            });
            await replyEphemeral(
                interaction,
                `✅ 과제를 등록했습니다!\n• ID: \`${created.id}\`\n• 과목: [${created.isElective ? "교양" : "전공·공통"}] **${created.courseName}**\n• 과제: **${created.title}**\n• 마감: **${formatKstDateTime(created.dueAt)}**\n기본으로 마감 하루 전(D-1)과 1시간 전(H-1)에 DM으로 알려드릴게요.`,
            );
            return;
        }

        if (sub === "목록") {
            const includeCompleted = interaction.options.getBoolean("완료포함") ?? false;
            const list = await service.listUserAssignments(guildId, interaction.user.id, includeCompleted);
            const brand = getBrandConfig();
            const embed = new EmbedBuilder()
                .setColor(hexToColorInt(brand.colors.primary))
                .setTitle(`📝 내 과제 목록 (${list.length}건)`)
                .setDescription(
                    list.length === 0
                        ? "등록된 과제가 없습니다. `/과제 등록` 또는 `/과제 모달등록`으로 추가해보세요."
                        : list
                              .slice(0, 20)
                              .map((a) => {
                                  const badge = a.isElective ? "교양" : "전공·공통";
                                  const status = a.completedAt ? "✅ 완료" : "⏳ 진행중";
                                  return `• \`${a.id}\` [${badge}] **${a.courseName}** — ${a.title}\n  └ 마감: ${formatKstDateTime(a.dueAt)} (${status})`;
                              })
                              .join("\n"),
                )
                .setTimestamp();
            const footer = formatBrandFooter(brand);
            if (footer) embed.setFooter({ text: footer });
            await replyEphemeral(interaction, { embeds: [embed] });
            return;
        }

        if (sub === "완료") {
            const id = interaction.options.getString("과제id", true).trim();
            const ok = await service.completeAssignment(guildId, interaction.user.id, id);
            await replyEphemeral(
                interaction,
                ok ? `✅ 과제(\`${id}\`)를 완료 처리했습니다.` : "❌ 해당 ID의 과제를 찾을 수 없습니다.",
            );
            return;
        }

        if (sub === "스누즈") {
            const id = interaction.options.getString("과제id", true).trim();
            const mins = interaction.options.getInteger("분", true);
            const until = await service.snoozeAssignment(guildId, interaction.user.id, id, mins);
            await replyEphemeral(
                interaction,
                until ? `⏰ 과제(\`${id}\`) 알림을 **${formatKstDateTime(until)}**까지 미뤘습니다.` : "❌ 해당 ID의 과제를 찾을 수 없습니다.",
            );
            return;
        }

        if (sub === "삭제") {
            const id = interaction.options.getString("과제id", true).trim();
            const ok = await service.deleteAssignment(guildId, interaction.user.id, id);
            await replyEphemeral(
                interaction,
                ok ? `🗑️ 과제(\`${id}\`)를 삭제했습니다.` : "❌ 해당 ID의 과제를 찾을 수 없습니다.",
            );
            return;
        }

        if (sub === "알림설정") {
            const rawLeads = interaction.options.getString("알림시점");
            const quietStart = interaction.options.getInteger("방해금지시작");
            const quietEnd = interaction.options.getInteger("방해금지종료");
            const clearQuiet = interaction.options.getBoolean("방해금지해제") ?? false;
            const dmReceive = interaction.options.getBoolean("dm수신");

            let parsedLeads: number[] | undefined;
            if (rawLeads) {
                const nums = rawLeads
                    .split(",")
                    .map((v) => Number(v.trim()))
                    .filter((v) => Number.isFinite(v) && v >= 5 && v <= 10080);
                if (nums.length === 0) {
                    await replyEphemeral(interaction, "❌ 알림시점은 5~10080 사이의 분 단위 숫자를 쉼표로 구분해 입력해주세요. (예: `1440,60`)");
                    return;
                }
                parsedLeads = normalizeLeadMinutes(nums);
            }

            if ((quietStart !== null) !== (quietEnd !== null)) {
                await replyEphemeral(interaction, "❌ 방해 금지 시간대는 시작 시각과 종료 시각을 함께 지정해주세요.");
                return;
            }

            const updated = await service.updateReminderPreferences(guildId, interaction.user.id, {
                assignmentLeadMinutes: parsedLeads,
                quietHoursStart: clearQuiet ? null : quietStart !== null ? quietStart : undefined,
                quietHoursEnd: clearQuiet ? null : quietEnd !== null ? quietEnd : undefined,
                dmOptOut: dmReceive !== null ? !dmReceive : undefined,
                clearDmBlock: dmReceive === true,
            });

            const quietDesc =
                updated.quietHoursStart !== null && updated.quietHoursEnd !== null
                    ? `${updated.quietHoursStart}시 ~ ${updated.quietHoursEnd}시 (KST)`
                    : "미설정";
            await replyEphemeral(
                interaction,
                `✅ 과제 알림 설정을 저장했습니다.\n• DM 수신: **${updated.dmOptOut ? "꺼짐" : "켜짐"}**\n• 알림 시점(분): \`${updated.assignmentLeadMinutes.join(", ")}\`\n• 방해 금지 시간대: **${quietDesc}**`,
            );
        }
    },
};

export async function handleAssignmentCreateModal(
    interaction: ModalSubmitInteraction,
    homeGuildId: string,
): Promise<void> {
    if (!isFeatureActive(getFeatureConfig(), "assignments")) {
        await replyEphemeral(interaction, "⚠️ 과제 알림 기능이 현재 비활성화되어 있습니다.");
        return;
    }

    const guildId = interaction.guildId ?? homeGuildId;
    const courseName = interaction.fields.getTextInputValue("courseName").trim();
    const rawElective = interaction.fields.getTextInputValue("isElective").trim();
    const title = interaction.fields.getTextInputValue("title").trim();
    const rawDue = interaction.fields.getTextInputValue("dueAt").trim();

    const isElective = /교양|yes|true|y/i.test(rawElective);
    const dueAt = parseKstDateTimeInput(rawDue);
    if (!dueAt || dueAt.getTime() <= Date.now()) {
        await replyEphemeral(
            interaction,
            "❌ 마감 일시가 올바르지 않거나 이미 지난 시간입니다. (예: `내일 23:59`, `10/15 18:00`, `2026-10-15 23:59`)",
        );
        return;
    }

    const created = await getAssignmentService().createAssignment({
        guildId,
        userId: interaction.user.id,
        courseName,
        isElective,
        title,
        dueAt,
    });
    await replyEphemeral(
        interaction,
        `✅ 과제를 등록했습니다! (\`${created.id}\`)\n• [${created.isElective ? "교양" : "전공·공통"}] **${created.courseName}** — **${created.title}**\n• 마감: **${formatKstDateTime(created.dueAt)}**`,
    );
}
