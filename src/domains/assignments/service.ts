import { randomUUID } from "node:crypto";
import {
    ActionRowBuilder,
    ButtonBuilder,
    ButtonInteraction,
    ButtonStyle,
    Client,
    EmbedBuilder,
} from "discord.js";
import { formatBrandFooter, hexToColorInt, type BrandConfig } from "../../config/brand";
import { isFeatureActive } from "../../config/features";
import { resolveGuildNotificationRoles } from "../../features/notificationRolePanel";
import { getLogger, type Logger } from "../../infra/logger";
import { getBrandConfig, getFeatureConfig } from "../../utils/config";
import { replyEphemeral } from "../../utils/command";
import { addLocalDays, formatKstDateTime, getLocalDateParts, getLocalHour, isValidMonthDay } from "../../utils/time";
import { getPhase2Store } from "../phase2/postgresStore";
import type {
    AssignmentRecord,
    CourseKind,
    CourseRecord,
    Phase2Store,
    UserNotificationPreference,
} from "../phase2/store";

export const ASSIGNMENT_DONE_PREFIX = "assign_done_";
export const ASSIGNMENT_SNOOZE_PREFIX = "assign_snooze_";
export const DM_OPTOUT_ALL_BUTTON_ID = "dm_optout_all";
export const ASSIGNMENT_CREATE_MODAL_ID = "assignment_create_modal";

const KST_OFFSET_MS = 9 * 60 * 60 * 1000;
const DEFAULT_LEAD_MINUTES = [1440, 60];

export function isDiscordCannotDmError(error: unknown): boolean {
    if (!error || typeof error !== "object") return false;
    const candidate = error as { code?: unknown };
    return candidate.code === 50007;
}

export function isWithinQuietHoursKst(
    now: Date,
    quietHoursStart: number | null,
    quietHoursEnd: number | null,
): boolean {
    if (quietHoursStart === null || quietHoursEnd === null) return false;
    if (quietHoursStart === quietHoursEnd) return false;
    const hour = getLocalHour(now);
    if (quietHoursStart < quietHoursEnd) {
        return hour >= quietHoursStart && hour < quietHoursEnd;
    }
    // 자정을 넘어가는 방해 금지 시간대 (예: 23시 ~ 07시)
    return hour >= quietHoursStart || hour < quietHoursEnd;
}

function kstPartsToUtcDate(year: number, month: number, day: number, hour: number, minute: number): Date | null {
    if (!isValidMonthDay(month, day, year)) return null;
    if (hour < 0 || hour > 23 || minute < 0 || minute > 59) return null;
    const utcMs = Date.UTC(year, month - 1, day, hour, minute, 0, 0) - KST_OFFSET_MS;
    return new Date(utcMs);
}

function parseTimePart(rawTime: string | undefined): { hour: number; minute: number } | null {
    if (!rawTime || !rawTime.trim()) return { hour: 23, minute: 59 };
    const text = rawTime.trim();

    const ampmMatch = text.match(/^(오전|오후)\s*(\d{1,2})(?::(\d{2})|시(?:\s*(\d{1,2})분?)?)?$/);
    if (ampmMatch) {
        const meridiem = ampmMatch[1];
        let hour = Number(ampmMatch[2]);
        const minute = Number(ampmMatch[3] ?? ampmMatch[4] ?? 0);
        if (hour < 1 || hour > 12 || minute < 0 || minute > 59) return null;
        if (meridiem === "오전") {
            hour = hour === 12 ? 0 : hour;
        } else {
            hour = hour === 12 ? 12 : hour + 12;
        }
        return { hour, minute };
    }

    const hhmm = text.match(/^(\d{1,2}):(\d{2})$/);
    if (hhmm) {
        const hour = Number(hhmm[1]);
        const minute = Number(hhmm[2]);
        if (hour < 0 || hour > 23 || minute < 0 || minute > 59) return null;
        return { hour, minute };
    }

    const kor = text.match(/^(\d{1,2})시(?:\s*(\d{1,2})분?)?$/);
    if (kor) {
        const hour = Number(kor[1]);
        const minute = Number(kor[2] ?? 0);
        if (hour < 0 || hour > 23 || minute < 0 || minute > 59) return null;
        return { hour, minute };
    }

    return null;
}

/**
 * Asia/Seoul 기준 마감 일시 결정적 파서.
 * 지원 형식:
 * - "YYYY-MM-DD HH:mm" / "YYYY.MM.DD HH:mm" / "YYYY/MM/DD"
 * - "MM/DD HH:mm" / "MM-DD HH:mm" / "M월 D일 HH:mm" / "M월 D일 오후 6시"
 * - "오늘 HH:mm" / "내일 HH:mm" / "모레 HH:mm" (시간 생략 시 23:59)
 */
export function parseKstDateTimeInput(raw: string, now = new Date()): Date | null {
    const text = raw.trim().replace(/\s+/g, " ");
    if (!text) return null;
    const todayKst = getLocalDateParts(now);

    const relativeMatch = text.match(/^(오늘|내일|모레)(?:\s+(.+))?$/);
    if (relativeMatch) {
        const offset = relativeMatch[1] === "오늘" ? 0 : relativeMatch[1] === "내일" ? 1 : 2;
        const target = addLocalDays(todayKst, offset);
        const time = parseTimePart(relativeMatch[2]);
        if (!time) return null;
        return kstPartsToUtcDate(target.year, target.month, target.day, time.hour, time.minute);
    }

    const fullDateMatch = text.match(/^(\d{4})[-./](\d{1,2})[-./](\d{1,2})(?:\s+(.+))?$/);
    if (fullDateMatch) {
        const year = Number(fullDateMatch[1]);
        const month = Number(fullDateMatch[2]);
        const day = Number(fullDateMatch[3]);
        const time = parseTimePart(fullDateMatch[4]);
        if (!time) return null;
        return kstPartsToUtcDate(year, month, day, time.hour, time.minute);
    }

    const shortDateMatch = text.match(/^(?:(\d{1,2})[-./](\d{1,2})|(\d{1,2})월\s*(\d{1,2})일)(?:\s+(.+))?$/);
    if (shortDateMatch) {
        const month = Number(shortDateMatch[1] ?? shortDateMatch[3]);
        const day = Number(shortDateMatch[2] ?? shortDateMatch[4]);
        const time = parseTimePart(shortDateMatch[5]);
        if (!time) return null;
        let candidate = kstPartsToUtcDate(todayKst.year, month, day, time.hour, time.minute);
        if (!candidate) return null;
        // 연도가 생략되었고 이미 지난 날짜라면 다음 해로 롤오버
        if (candidate.getTime() < now.getTime()) {
            const nextYearCandidate = kstPartsToUtcDate(todayKst.year + 1, month, day, time.hour, time.minute);
            if (nextYearCandidate) candidate = nextYearCandidate;
        }
        return candidate;
    }

    return null;
}

export function leadMinutesToStageKey(minutes: number): string {
    if (minutes === 1440) return "D-1";
    if (minutes === 60) return "H-1";
    return `M-${minutes}`;
}

export function formatStageLabel(stageKey: string): string {
    if (stageKey === "D-1") return "마감 하루 전 (D-1)";
    if (stageKey === "H-1") return "마감 1시간 전 (H-1)";
    if (stageKey.startsWith("SNOOZE-")) return "스누즈 재알림";
    if (stageKey.startsWith("M-")) {
        const mins = Number(stageKey.slice(2));
        if (Number.isFinite(mins) && mins >= 60 && mins % 60 === 0) {
            return `마감 ${mins / 60}시간 전`;
        }
        if (Number.isFinite(mins)) return `마감 ${mins}분 전`;
    }
    return stageKey;
}

export function normalizeLeadMinutes(input: readonly number[]): number[] {
    const valid = [...new Set(input.map((n) => Math.trunc(n)).filter((n) => n >= 5 && n <= 10080))];
    valid.sort((a, b) => b - a);
    return valid.length > 0 ? valid : [...DEFAULT_LEAD_MINUTES];
}

export type DueReminderCandidate = {
    userId: string;
    guildId: string;
    assignment: AssignmentRecord;
    stageKey: string;
    stageLabel: string;
};

export type DispatchRemindersResult = {
    sent: number;
    skippedQuietHours: number;
    skippedOptOutOrBlocked: number;
    skippedRoleFilter: number;
    skippedDuplicate: number;
    blocked50007: number;
    errors: number;
};

export class AssignmentService {
    private readonly store: Phase2Store;
    private readonly logger: Logger;

    constructor(options: { store: Phase2Store; logger?: Logger }) {
        this.store = options.store;
        this.logger = options.logger ?? getLogger("assignments");
    }

    async registerCommonCourse(params: {
        guildId: string;
        name: string;
        kind: Exclude<CourseKind, "elective">;
        department?: string | null;
        grade?: number | null;
    }): Promise<CourseRecord> {
        const course: CourseRecord = {
            id: randomUUID().slice(0, 8),
            guildId: params.guildId,
            ownerUserId: null,
            kind: params.kind,
            department: params.department?.trim() || null,
            grade: params.grade ?? null,
            name: params.name.trim(),
            createdAt: new Date(),
        };
        await this.store.createCourse(course);
        return course;
    }

    async listCommonCourses(
        guildId: string,
        filter?: { department?: string; grade?: number },
    ): Promise<CourseRecord[]> {
        return this.store.listCommonCourses(guildId, filter);
    }

    async subscribeCommonCourse(guildId: string, userId: string, courseId: string): Promise<void> {
        await this.store.subscribeCourse(guildId, userId, courseId);
    }

    async unsubscribeCommonCourse(guildId: string, userId: string, courseId: string): Promise<boolean> {
        return this.store.unsubscribeCourse(guildId, userId, courseId);
    }

    async listSubscribedCourseIds(guildId: string, userId: string): Promise<string[]> {
        return this.store.listSubscribedCourseIds(guildId, userId);
    }

    async addPersonalElective(guildId: string, userId: string, name: string): Promise<CourseRecord> {
        const trimmed = name.trim();
        const existing = (await this.store.listPersonalElectives(guildId, userId)).find(
            (course) => course.name === trimmed,
        );
        if (existing) return existing;

        const course: CourseRecord = {
            id: randomUUID().slice(0, 8),
            guildId,
            ownerUserId: userId,
            kind: "elective",
            department: null,
            grade: null,
            name: trimmed,
            createdAt: new Date(),
        };
        await this.store.createCourse(course);
        return course;
    }

    async listPersonalElectives(guildId: string, userId: string): Promise<CourseRecord[]> {
        return this.store.listPersonalElectives(guildId, userId);
    }

    async renamePersonalElective(
        guildId: string,
        userId: string,
        courseIdOrName: string,
        newName: string,
    ): Promise<boolean> {
        return this.store.updatePersonalElective(guildId, userId, courseIdOrName.trim(), newName.trim());
    }

    async deletePersonalElective(guildId: string, userId: string, courseIdOrName: string): Promise<boolean> {
        return this.store.deletePersonalElective(guildId, userId, courseIdOrName.trim());
    }

    async createAssignment(params: {
        guildId: string;
        userId: string;
        courseName: string;
        isElective: boolean;
        title: string;
        dueAt: Date;
        courseId?: string | null;
        now?: Date;
    }): Promise<AssignmentRecord> {
        const now = params.now ?? new Date();
        let courseId = params.courseId ?? null;
        const cleanCourseName = params.courseName.trim();

        // 교양 과제 등록 시 개인 교양 목록에도 자동 연결/등록
        if (params.isElective && !courseId) {
            const elective = await this.addPersonalElective(params.guildId, params.userId, cleanCourseName);
            courseId = elective.id;
        }

        const record: AssignmentRecord = {
            id: randomUUID().slice(0, 8),
            guildId: params.guildId,
            userId: params.userId,
            courseId,
            courseName: cleanCourseName,
            isElective: params.isElective,
            title: params.title.trim(),
            dueAt: params.dueAt,
            completedAt: null,
            snoozedUntil: null,
            createdAt: now,
            updatedAt: now,
        };
        await this.store.createAssignment(record);
        return record;
    }

    async listUserAssignments(
        guildId: string,
        userId: string,
        includeCompleted = false,
    ): Promise<AssignmentRecord[]> {
        return this.store.listUserAssignments(guildId, userId, includeCompleted);
    }

    async completeAssignment(
        guildId: string,
        userId: string,
        assignmentId: string,
        completedAt = new Date(),
    ): Promise<boolean> {
        return this.store.markAssignmentCompleted(guildId, userId, assignmentId, completedAt);
    }

    async snoozeAssignment(
        guildId: string,
        userId: string,
        assignmentId: string,
        minutes: number,
        now = new Date(),
    ): Promise<Date | null> {
        const clamped = Math.max(5, Math.min(720, Math.trunc(minutes)));
        const snoozedUntil = new Date(now.getTime() + clamped * 60_000);
        const ok = await this.store.snoozeAssignment(guildId, userId, assignmentId, snoozedUntil);
        return ok ? snoozedUntil : null;
    }

    async deleteAssignment(guildId: string, userId: string, assignmentId: string): Promise<boolean> {
        return this.store.deleteAssignment(guildId, userId, assignmentId);
    }

    async updateReminderPreferences(
        guildId: string,
        userId: string,
        patch: {
            dmOptOut?: boolean;
            quietHoursStart?: number | null;
            quietHoursEnd?: number | null;
            assignmentLeadMinutes?: number[];
            clearDmBlock?: boolean;
        },
    ): Promise<UserNotificationPreference> {
        const current = await this.store.getPreference(guildId, userId);
        const next: UserNotificationPreference = {
            ...current,
            dmOptOut: patch.dmOptOut ?? current.dmOptOut,
            dmBlockedAt: patch.clearDmBlock ? null : current.dmBlockedAt,
            dmFailureCount: patch.clearDmBlock ? 0 : current.dmFailureCount,
            quietHoursStart: patch.quietHoursStart !== undefined ? patch.quietHoursStart : current.quietHoursStart,
            quietHoursEnd: patch.quietHoursEnd !== undefined ? patch.quietHoursEnd : current.quietHoursEnd,
            assignmentLeadMinutes: patch.assignmentLeadMinutes
                ? normalizeLeadMinutes(patch.assignmentLeadMinutes)
                : current.assignmentLeadMinutes,
        };
        await this.store.upsertPreference(next);
        return next;
    }

    computeStageKey(
        assignment: AssignmentRecord,
        leadMinutes: readonly number[],
        now: Date,
    ): string | null {
        if (assignment.completedAt !== null) return null;
        const remainingMs = assignment.dueAt.getTime() - now.getTime();
        if (remainingMs <= 0) return null;

        // 스누즈 활성 중이면 보류; 스누즈 만료 직후에는 일회성 스누즈 재알림 키를 반환
        if (assignment.snoozedUntil) {
            if (now.getTime() < assignment.snoozedUntil.getTime()) {
                return null;
            }
            return `SNOOZE-${assignment.snoozedUntil.toISOString()}`;
        }

        const remainingMinutes = remainingMs / 60_000;
        const sortedLeads = normalizeLeadMinutes(leadMinutes);

        for (let i = 0; i < sortedLeads.length; i += 1) {
            const lead = sortedLeads[i];
            const nextSmallerLead = sortedLeads[i + 1] ?? 0;
            if (remainingMinutes <= lead && remainingMinutes > nextSmallerLead) {
                return leadMinutesToStageKey(lead);
            }
        }
        return null;
    }

    async dispatchDueReminders(
        guildId: string,
        options: {
            now?: Date;
            allowedRoleUserIds?: ReadonlySet<string>;
            sendDm: (candidate: DueReminderCandidate) => Promise<void>;
        },
    ): Promise<DispatchRemindersResult> {
        const now = options.now ?? new Date();
        const result: DispatchRemindersResult = {
            sent: 0,
            skippedQuietHours: 0,
            skippedOptOutOrBlocked: 0,
            skippedRoleFilter: 0,
            skippedDuplicate: 0,
            blocked50007: 0,
            errors: 0,
        };

        const assignments = await this.store.listPendingAssignments(guildId);
        const prefCache = new Map<string, UserNotificationPreference>();

        for (const assignment of assignments) {
            if (options.allowedRoleUserIds && !options.allowedRoleUserIds.has(assignment.userId)) {
                result.skippedRoleFilter += 1;
                continue;
            }

            let pref = prefCache.get(assignment.userId);
            if (!pref) {
                pref = await this.store.getPreference(guildId, assignment.userId);
                prefCache.set(assignment.userId, pref);
            }

            if (pref.dmOptOut || pref.dmBlockedAt !== null) {
                result.skippedOptOutOrBlocked += 1;
                continue;
            }

            if (isWithinQuietHoursKst(now, pref.quietHoursStart, pref.quietHoursEnd)) {
                result.skippedQuietHours += 1;
                continue;
            }

            const stageKey = this.computeStageKey(assignment, pref.assignmentLeadMinutes, now);
            if (!stageKey) continue;

            const claimed = await this.store.claimAssignmentReminder(assignment.id, stageKey, assignment.userId);
            if (!claimed) {
                result.skippedDuplicate += 1;
                continue;
            }

            try {
                await options.sendDm({
                    userId: assignment.userId,
                    guildId,
                    assignment,
                    stageKey,
                    stageLabel: formatStageLabel(stageKey),
                });
                result.sent += 1;
            } catch (error) {
                if (isDiscordCannotDmError(error)) {
                    const updatedPref: UserNotificationPreference = {
                        ...pref,
                        dmFailureCount: pref.dmFailureCount + 1,
                        dmBlockedAt: now,
                    };
                    await this.store.upsertPreference(updatedPref);
                    prefCache.set(assignment.userId, updatedPref);
                    result.blocked50007 += 1;
                    this.logger.warn("과제 DM 차단(50007) 감지 — 재시도 중단", {
                        guildId,
                        userId: assignment.userId,
                        assignmentId: assignment.id,
                    });
                } else {
                    await this.store.releaseAssignmentReminder(assignment.id, stageKey, assignment.userId);
                    result.errors += 1;
                    this.logger.error("과제 리마인드 DM 발송 실패", {
                        guildId,
                        userId: assignment.userId,
                        assignmentId: assignment.id,
                        stageKey,
                        error,
                    });
                }
            }
        }

        return result;
    }
}

export function buildAssignmentReminderDm(
    candidate: DueReminderCandidate,
    brand: BrandConfig = getBrandConfig(),
): { embeds: EmbedBuilder[]; components: ActionRowBuilder<ButtonBuilder>[] } {
    const typeBadge = candidate.assignment.isElective ? "교양" : "전공·공통";
    const embed = new EmbedBuilder()
        .setColor(hexToColorInt(brand.colors.warning))
        .setTitle(`📝 ${candidate.stageLabel} 과제 알림`)
        .setDescription(
            `[${typeBadge}] **${candidate.assignment.courseName}** — **${candidate.assignment.title}**\n` +
            `마감 일시: **${formatKstDateTime(candidate.assignment.dueAt)}**`,
        )
        .addFields({ name: "과제 ID", value: `\`${candidate.assignment.id}\``, inline: true })
        .setTimestamp();

    const footer = formatBrandFooter(brand, "완료·스누즈 버튼으로 바로 관리하세요");
    if (footer) embed.setFooter({ text: footer });

    const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
        new ButtonBuilder()
            .setCustomId(`${ASSIGNMENT_DONE_PREFIX}${candidate.assignment.id}`)
            .setLabel("완료 처리")
            .setEmoji("✅")
            .setStyle(ButtonStyle.Success),
        new ButtonBuilder()
            .setCustomId(`${ASSIGNMENT_SNOOZE_PREFIX}${candidate.assignment.id}_30`)
            .setLabel("30분 뒤 다시 알림")
            .setEmoji("⏰")
            .setStyle(ButtonStyle.Secondary),
        new ButtonBuilder()
            .setCustomId(`${ASSIGNMENT_SNOOZE_PREFIX}${candidate.assignment.id}_60`)
            .setLabel("1시간 뒤 다시 알림")
            .setEmoji("⏰")
            .setStyle(ButtonStyle.Secondary),
        new ButtonBuilder()
            .setCustomId(DM_OPTOUT_ALL_BUTTON_ID)
            .setLabel("전체 DM 끄기")
            .setEmoji("🔕")
            .setStyle(ButtonStyle.Danger),
    );

    return { embeds: [embed], components: [row] };
}

let defaultAssignmentService: AssignmentService | null = null;

export function getAssignmentService(): AssignmentService {
    if (!defaultAssignmentService) {
        defaultAssignmentService = new AssignmentService({ store: getPhase2Store() });
    }
    return defaultAssignmentService;
}

export async function dispatchGuildAssignmentReminders(client: Client, guildId: string): Promise<DispatchRemindersResult | null> {
    if (!isFeatureActive(getFeatureConfig(), "assignments")) return null;
    if (!client.isReady()) return null;

    const store = getPhase2Store();
    const service = getAssignmentService();
    const guild = await client.guilds.fetch(guildId).catch(() => null);
    if (!guild) return null;

    // 길드에 'assignments' 알림 역할이 설정된 경우 해당 역할 보유자에게만 발송
    let allowedRoleUserIds: Set<string> | undefined;
    const roleConfigs = await resolveGuildNotificationRoles(guildId, store);
    const assignmentRole = roleConfigs.find((item) => item.roleKey === "assignments");
    if (assignmentRole) {
        const pending = await store.listPendingAssignments(guildId);
        const uniqueUserIds = [...new Set(pending.map((item) => item.userId))];
        allowedRoleUserIds = new Set<string>();
        for (const userId of uniqueUserIds) {
            const member = await guild.members.fetch(userId).catch(() => null);
            if (member && !member.user.bot && member.roles.cache.has(assignmentRole.roleId)) {
                allowedRoleUserIds.add(userId);
            }
        }
    }

    return service.dispatchDueReminders(guildId, {
        allowedRoleUserIds,
        sendDm: async (candidate) => {
            const user = await client.users.fetch(candidate.userId);
            await user.send(buildAssignmentReminderDm(candidate, getBrandConfig()));
        },
    });
}

export async function handleAssignmentDmButton(interaction: ButtonInteraction, homeGuildId: string): Promise<boolean> {
    const guildId = interaction.guildId ?? homeGuildId;
    const service = getAssignmentService();

    if (interaction.customId === DM_OPTOUT_ALL_BUTTON_ID) {
        await service.updateReminderPreferences(guildId, interaction.user.id, { dmOptOut: true });
        await replyEphemeral(
            interaction,
            "🔕 전체 DM 알림을 껐습니다. 다시 켜려면 서버에서 `/과제 알림설정 수신여부:켜기`를 실행해주세요.",
        );
        return true;
    }

    if (interaction.customId.startsWith(ASSIGNMENT_DONE_PREFIX)) {
        const assignmentId = interaction.customId.slice(ASSIGNMENT_DONE_PREFIX.length);
        const ok = await service.completeAssignment(guildId, interaction.user.id, assignmentId);
        await replyEphemeral(
            interaction,
            ok ? `✅ 과제(\`${assignmentId}\`)를 완료 처리했습니다. 수고하셨어요!` : "ℹ️ 해당 과제를 찾을 수 없거나 이미 완료되었습니다.",
        );
        return true;
    }

    if (interaction.customId.startsWith(ASSIGNMENT_SNOOZE_PREFIX)) {
        const rest = interaction.customId.slice(ASSIGNMENT_SNOOZE_PREFIX.length);
        const sepIdx = rest.lastIndexOf("_");
        if (sepIdx <= 0) return false;
        const assignmentId = rest.slice(0, sepIdx);
        const minutes = Number(rest.slice(sepIdx + 1));
        if (!Number.isFinite(minutes)) return false;

        const snoozedUntil = await service.snoozeAssignment(guildId, interaction.user.id, assignmentId, minutes);
        await replyEphemeral(
            interaction,
            snoozedUntil
                ? `⏰ 과제(\`${assignmentId}\`) 알림을 **${formatKstDateTime(snoozedUntil)}**까지 미뤘습니다.`
                : "ℹ️ 해당 과제를 찾을 수 없습니다.",
        );
        return true;
    }

    return false;
}
