import { getPool, withTransaction } from "../../utils/db";
import {
    defaultPreference,
    type AssignmentRecord,
    type CourseKind,
    type CourseRecord,
    type GuildRolePanelItem,
    type NotificationRoleKey,
    type PersonalDataDeletionResult,
    type Phase2Store,
    type ProactiveDmStateRecord,
    type ProactiveDmStep,
    type ProactiveDmTopic,
    type UserNotificationPreference,
    type UserProfileSnapshot,
} from "./store";

export class PostgresPhase2Store implements Phase2Store {
    async listNotificationRoles(guildId: string): Promise<GuildRolePanelItem[]> {
        const result = await getPool().query<Record<string, unknown>>(
            `SELECT "guildId", "roleKey", "roleId", label, description, emoji, enabled
             FROM "GuildRolePanelConfig"
             WHERE "guildId" = $1
             ORDER BY "roleKey" ASC`,
            [guildId],
        );
        return result.rows.map((row) => ({
            guildId: row.guildId as string,
            roleKey: row.roleKey as NotificationRoleKey,
            roleId: row.roleId as string,
            label: row.label as string,
            description: (row.description as string | null) ?? undefined,
            emoji: (row.emoji as string | null) ?? undefined,
            enabled: Boolean(row.enabled),
        }));
    }

    async upsertNotificationRole(item: GuildRolePanelItem): Promise<void> {
        await getPool().query(
            `INSERT INTO "GuildRolePanelConfig"
                ("guildId", "roleKey", "roleId", label, description, emoji, enabled, "updatedAt")
             VALUES ($1, $2, $3, $4, $5, $6, $7, NOW())
             ON CONFLICT ("guildId", "roleKey") DO UPDATE SET
                "roleId" = EXCLUDED."roleId",
                label = EXCLUDED.label,
                description = EXCLUDED.description,
                emoji = EXCLUDED.emoji,
                enabled = EXCLUDED.enabled,
                "updatedAt" = NOW()`,
            [item.guildId, item.roleKey, item.roleId, item.label, item.description ?? null, item.emoji ?? null, item.enabled],
        );
    }

    async deleteNotificationRole(guildId: string, roleKey: NotificationRoleKey): Promise<boolean> {
        const res = await getPool().query(
            `DELETE FROM "GuildRolePanelConfig" WHERE "guildId" = $1 AND "roleKey" = $2`,
            [guildId, roleKey],
        );
        return (res.rowCount ?? 0) > 0;
    }

    async getPreference(guildId: string, userId: string): Promise<UserNotificationPreference> {
        const res = await getPool().query<Record<string, unknown>>(
            `SELECT "guildId", "userId", "dmOptOut", "dmFailureCount", "dmBlockedAt",
                    "quietHoursStart", "quietHoursEnd", "assignmentLeadMinutes"
             FROM "UserNotificationPreference"
             WHERE "guildId" = $1 AND "userId" = $2`,
            [guildId, userId],
        );
        const row = res.rows[0];
        if (!row) return defaultPreference(guildId, userId);
        const leadRaw = Array.isArray(row.assignmentLeadMinutes) ? row.assignmentLeadMinutes : [1440, 60];
        return {
            guildId: row.guildId as string,
            userId: row.userId as string,
            dmOptOut: Boolean(row.dmOptOut),
            dmFailureCount: Number(row.dmFailureCount ?? 0),
            dmBlockedAt: (row.dmBlockedAt as Date | null) ?? null,
            quietHoursStart: row.quietHoursStart !== null ? Number(row.quietHoursStart) : null,
            quietHoursEnd: row.quietHoursEnd !== null ? Number(row.quietHoursEnd) : null,
            assignmentLeadMinutes: leadRaw.map((v) => Number(v)).filter((v) => Number.isFinite(v) && v > 0),
        };
    }

    async upsertPreference(pref: UserNotificationPreference): Promise<void> {
        await getPool().query(
            `INSERT INTO "UserNotificationPreference"
                ("guildId", "userId", "dmOptOut", "dmFailureCount", "dmBlockedAt",
                 "quietHoursStart", "quietHoursEnd", "assignmentLeadMinutes", "updatedAt")
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, NOW())
             ON CONFLICT ("guildId", "userId") DO UPDATE SET
                "dmOptOut" = EXCLUDED."dmOptOut",
                "dmFailureCount" = EXCLUDED."dmFailureCount",
                "dmBlockedAt" = EXCLUDED."dmBlockedAt",
                "quietHoursStart" = EXCLUDED."quietHoursStart",
                "quietHoursEnd" = EXCLUDED."quietHoursEnd",
                "assignmentLeadMinutes" = EXCLUDED."assignmentLeadMinutes",
                "updatedAt" = NOW()`,
            [
                pref.guildId,
                pref.userId,
                pref.dmOptOut,
                pref.dmFailureCount,
                pref.dmBlockedAt,
                pref.quietHoursStart,
                pref.quietHoursEnd,
                JSON.stringify(pref.assignmentLeadMinutes),
            ],
        );
    }

    async createCourse(course: CourseRecord): Promise<void> {
        await getPool().query(
            `INSERT INTO "Course" (id, "guildId", "ownerUserId", kind, department, grade, name, "createdAt")
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
            [course.id, course.guildId, course.ownerUserId, course.kind, course.department, course.grade, course.name, course.createdAt],
        );
    }

    async listCommonCourses(guildId: string, filter?: { department?: string; grade?: number }): Promise<CourseRecord[]> {
        const params: unknown[] = [guildId];
        const clauses = [`"guildId" = $1`, `"ownerUserId" IS NULL`];
        if (filter?.department) {
            params.push(filter.department);
            clauses.push(`department = $${params.length}`);
        }
        if (filter?.grade !== undefined) {
            params.push(filter.grade);
            clauses.push(`grade = $${params.length}`);
        }
        const res = await getPool().query<Record<string, unknown>>(
            `SELECT id, "guildId", "ownerUserId", kind, department, grade, name, "createdAt"
             FROM "Course" WHERE ${clauses.join(" AND ")} ORDER BY name ASC`,
            params,
        );
        return res.rows.map(toCourseRow);
    }

    async listPersonalElectives(guildId: string, userId: string): Promise<CourseRecord[]> {
        const res = await getPool().query<Record<string, unknown>>(
            `SELECT id, "guildId", "ownerUserId", kind, department, grade, name, "createdAt"
             FROM "Course"
             WHERE "guildId" = $1 AND "ownerUserId" = $2 AND kind = 'elective'
             ORDER BY name ASC`,
            [guildId, userId],
        );
        return res.rows.map(toCourseRow);
    }

    async updatePersonalElective(guildId: string, userId: string, courseIdOrName: string, newName: string): Promise<boolean> {
        const res = await getPool().query(
            `UPDATE "Course" SET name = $4
             WHERE "guildId" = $1 AND "ownerUserId" = $2 AND kind = 'elective' AND (id = $3 OR name = $3)`,
            [guildId, userId, courseIdOrName, newName],
        );
        return (res.rowCount ?? 0) > 0;
    }

    async deletePersonalElective(guildId: string, userId: string, courseIdOrName: string): Promise<boolean> {
        const res = await getPool().query(
            `DELETE FROM "Course"
             WHERE "guildId" = $1 AND "ownerUserId" = $2 AND kind = 'elective' AND (id = $3 OR name = $3)`,
            [guildId, userId, courseIdOrName],
        );
        return (res.rowCount ?? 0) > 0;
    }

    async subscribeCourse(guildId: string, userId: string, courseId: string): Promise<void> {
        await getPool().query(
            `INSERT INTO "UserCourseSubscription" ("guildId", "userId", "courseId")
             VALUES ($1, $2, $3)
             ON CONFLICT ("guildId", "userId", "courseId") DO NOTHING`,
            [guildId, userId, courseId],
        );
    }

    async unsubscribeCourse(guildId: string, userId: string, courseId: string): Promise<boolean> {
        const res = await getPool().query(
            `DELETE FROM "UserCourseSubscription"
             WHERE "guildId" = $1 AND "userId" = $2 AND "courseId" = $3`,
            [guildId, userId, courseId],
        );
        return (res.rowCount ?? 0) > 0;
    }

    async listSubscribedCourseIds(guildId: string, userId: string): Promise<string[]> {
        const res = await getPool().query<{ courseId: string }>(
            `SELECT "courseId" FROM "UserCourseSubscription" WHERE "guildId" = $1 AND "userId" = $2`,
            [guildId, userId],
        );
        return res.rows.map((r) => r.courseId);
    }

    async createAssignment(assignment: AssignmentRecord): Promise<void> {
        await getPool().query(
            `INSERT INTO "Assignment"
                (id, "guildId", "userId", "courseId", "courseName", "isElective", title, "dueAt", "completedAt", "snoozedUntil", "createdAt", "updatedAt")
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
            [
                assignment.id,
                assignment.guildId,
                assignment.userId,
                assignment.courseId,
                assignment.courseName,
                assignment.isElective,
                assignment.title,
                assignment.dueAt,
                assignment.completedAt,
                assignment.snoozedUntil,
                assignment.createdAt,
                assignment.updatedAt,
            ],
        );
    }

    async getAssignment(guildId: string, userId: string, assignmentId: string): Promise<AssignmentRecord | null> {
        const res = await getPool().query<Record<string, unknown>>(
            `SELECT id, "guildId", "userId", "courseId", "courseName", "isElective", title, "dueAt",
                    "completedAt", "snoozedUntil", "createdAt", "updatedAt"
             FROM "Assignment" WHERE id = $1 AND "guildId" = $2 AND "userId" = $3`,
            [assignmentId, guildId, userId],
        );
        return res.rows[0] ? toAssignmentRow(res.rows[0]) : null;
    }

    async listUserAssignments(guildId: string, userId: string, includeCompleted = false): Promise<AssignmentRecord[]> {
        const res = await getPool().query<Record<string, unknown>>(
            `SELECT id, "guildId", "userId", "courseId", "courseName", "isElective", title, "dueAt",
                    "completedAt", "snoozedUntil", "createdAt", "updatedAt"
             FROM "Assignment"
             WHERE "guildId" = $1 AND "userId" = $2 ${includeCompleted ? "" : `AND "completedAt" IS NULL`}
             ORDER BY "dueAt" ASC`,
            [guildId, userId],
        );
        return res.rows.map(toAssignmentRow);
    }

    async listPendingAssignments(guildId: string): Promise<AssignmentRecord[]> {
        const res = await getPool().query<Record<string, unknown>>(
            `SELECT id, "guildId", "userId", "courseId", "courseName", "isElective", title, "dueAt",
                    "completedAt", "snoozedUntil", "createdAt", "updatedAt"
             FROM "Assignment"
             WHERE "guildId" = $1 AND "completedAt" IS NULL
             ORDER BY "dueAt" ASC`,
            [guildId],
        );
        return res.rows.map(toAssignmentRow);
    }

    async markAssignmentCompleted(guildId: string, userId: string, assignmentId: string, completedAt: Date): Promise<boolean> {
        const res = await getPool().query(
            `UPDATE "Assignment" SET "completedAt" = $4, "updatedAt" = $4
             WHERE id = $1 AND "guildId" = $2 AND "userId" = $3`,
            [assignmentId, guildId, userId, completedAt],
        );
        return (res.rowCount ?? 0) > 0;
    }

    async snoozeAssignment(guildId: string, userId: string, assignmentId: string, snoozedUntil: Date): Promise<boolean> {
        const res = await getPool().query(
            `UPDATE "Assignment" SET "snoozedUntil" = $4, "updatedAt" = NOW()
             WHERE id = $1 AND "guildId" = $2 AND "userId" = $3`,
            [assignmentId, guildId, userId, snoozedUntil],
        );
        return (res.rowCount ?? 0) > 0;
    }

    async deleteAssignment(guildId: string, userId: string, assignmentId: string): Promise<boolean> {
        const res = await getPool().query(
            `DELETE FROM "Assignment" WHERE id = $1 AND "guildId" = $2 AND "userId" = $3`,
            [assignmentId, guildId, userId],
        );
        return (res.rowCount ?? 0) > 0;
    }

    async claimAssignmentReminder(assignmentId: string, stageKey: string, userId: string): Promise<boolean> {
        const res = await getPool().query(
            `INSERT INTO "AssignmentReminderDelivery" ("assignmentId", "stageKey", "userId")
             VALUES ($1, $2, $3)
             ON CONFLICT ("assignmentId", "stageKey", "userId") DO NOTHING
             RETURNING "assignmentId"`,
            [assignmentId, stageKey, userId],
        );
        return res.rowCount === 1;
    }

    async releaseAssignmentReminder(assignmentId: string, stageKey: string, userId: string): Promise<void> {
        await getPool().query(
            `DELETE FROM "AssignmentReminderDelivery"
             WHERE "assignmentId" = $1 AND "stageKey" = $2 AND "userId" = $3`,
            [assignmentId, stageKey, userId],
        );
    }

    async getProactiveState(guildId: string, userId: string, topic: ProactiveDmTopic): Promise<ProactiveDmStateRecord | null> {
        const res = await getPool().query<Record<string, unknown>>(
            `SELECT "guildId", "userId", topic, step, "pendingPayload", "promptCount",
                    "lastPromptedAt", "snoozedUntil", dismissed, "updatedAt"
             FROM "ProactiveDmState"
             WHERE "guildId" = $1 AND "userId" = $2 AND topic = $3`,
            [guildId, userId, topic],
        );
        return res.rows[0] ? toProactiveStateRow(res.rows[0]) : null;
    }

    async listUserProactiveStates(guildId: string, userId: string): Promise<ProactiveDmStateRecord[]> {
        const res = await getPool().query<Record<string, unknown>>(
            `SELECT "guildId", "userId", topic, step, "pendingPayload", "promptCount",
                    "lastPromptedAt", "snoozedUntil", dismissed, "updatedAt"
             FROM "ProactiveDmState"
             WHERE "guildId" = $1 AND "userId" = $2`,
            [guildId, userId],
        );
        return res.rows.map(toProactiveStateRow);
    }

    async findActiveProactiveStateByUser(userId: string): Promise<ProactiveDmStateRecord | null> {
        const res = await getPool().query<Record<string, unknown>>(
            `SELECT "guildId", "userId", topic, step, "pendingPayload", "promptCount",
                    "lastPromptedAt", "snoozedUntil", dismissed, "updatedAt"
             FROM "ProactiveDmState"
             WHERE "userId" = $1 AND step <> 'idle' AND dismissed = FALSE
             ORDER BY "updatedAt" DESC
             LIMIT 1`,
            [userId],
        );
        return res.rows[0] ? toProactiveStateRow(res.rows[0]) : null;
    }

    async upsertProactiveState(state: ProactiveDmStateRecord): Promise<void> {
        await getPool().query(
            `INSERT INTO "ProactiveDmState"
                ("guildId", "userId", topic, step, "pendingPayload", "promptCount",
                 "lastPromptedAt", "snoozedUntil", dismissed, "updatedAt")
             VALUES ($1, $2, $3, $4, $5::jsonb, $6, $7, $8, $9, $10)
             ON CONFLICT ("guildId", "userId", topic) DO UPDATE SET
                step = EXCLUDED.step,
                "pendingPayload" = EXCLUDED."pendingPayload",
                "promptCount" = EXCLUDED."promptCount",
                "lastPromptedAt" = EXCLUDED."lastPromptedAt",
                "snoozedUntil" = EXCLUDED."snoozedUntil",
                dismissed = EXCLUDED.dismissed,
                "updatedAt" = EXCLUDED."updatedAt"`,
            [
                state.guildId,
                state.userId,
                state.topic,
                state.step,
                state.pendingPayload ? JSON.stringify(state.pendingPayload) : null,
                state.promptCount,
                state.lastPromptedAt,
                state.snoozedUntil,
                state.dismissed,
                state.updatedAt,
            ],
        );
    }

    async getProfile(guildId: string, userId: string): Promise<UserProfileSnapshot | null> {
        const res = await getPool().query<UserProfileSnapshot>(
            `SELECT "guildId", "userId", username, month, day, phone, instagram, everytime
             FROM "Profile" WHERE "guildId" = $1 AND "userId" = $2`,
            [guildId, userId],
        );
        return res.rows[0] ?? null;
    }

    async upsertBirthday(guildId: string, userId: string, username: string, month: number, day: number): Promise<void> {
        await getPool().query(
            `INSERT INTO "Profile" ("guildId", "userId", username, month, day, "updatedAt")
             VALUES ($1, $2, $3, $4, $5, NOW())
             ON CONFLICT ("guildId", "userId") DO UPDATE SET
                username = EXCLUDED.username, month = EXCLUDED.month, day = EXCLUDED.day, "updatedAt" = NOW()`,
            [guildId, userId, username, month, day],
        );
    }

    async deleteUserPersonalData(
        guildId: string,
        userId: string,
        scope: { profile?: boolean; courses?: boolean; assignments?: boolean; preferences?: boolean; attendance?: boolean },
    ): Promise<PersonalDataDeletionResult> {
        return withTransaction(async (client) => {
            let profileDeleted = false;
            let coursesDeleted = 0;
            let subscriptionsDeleted = 0;
            let assignmentsDeleted = 0;
            let proactiveStatesDeleted = 0;
            let preferencesDeleted = false;
            let attendanceDeleted = false;

            if (scope.profile) {
                const res = await client.query(`DELETE FROM "Profile" WHERE "guildId" = $1 AND "userId" = $2`, [guildId, userId]);
                profileDeleted = (res.rowCount ?? 0) > 0;
                const bdayState = await client.query(
                    `DELETE FROM "ProactiveDmState" WHERE "guildId" = $1 AND "userId" = $2 AND topic = 'birthday_onboarding'`,
                    [guildId, userId],
                );
                proactiveStatesDeleted += bdayState.rowCount ?? 0;
            }
            if (scope.courses) {
                const subRes = await client.query(`DELETE FROM "UserCourseSubscription" WHERE "guildId" = $1 AND "userId" = $2`, [guildId, userId]);
                subscriptionsDeleted = subRes.rowCount ?? 0;
                const courseRes = await client.query(`DELETE FROM "Course" WHERE "guildId" = $1 AND "ownerUserId" = $2`, [guildId, userId]);
                coursesDeleted = courseRes.rowCount ?? 0;
            }
            if (scope.assignments) {
                const assignRes = await client.query(`DELETE FROM "Assignment" WHERE "guildId" = $1 AND "userId" = $2`, [guildId, userId]);
                assignmentsDeleted = assignRes.rowCount ?? 0;
                const assignState = await client.query(
                    `DELETE FROM "ProactiveDmState" WHERE "guildId" = $1 AND "userId" = $2 AND topic = 'assignment_checkin'`,
                    [guildId, userId],
                );
                proactiveStatesDeleted += assignState.rowCount ?? 0;
            }
            if (scope.preferences) {
                const stateRes = await client.query(`DELETE FROM "ProactiveDmState" WHERE "guildId" = $1 AND "userId" = $2`, [guildId, userId]);
                proactiveStatesDeleted += stateRes.rowCount ?? 0;
                const prefRes = await client.query(`DELETE FROM "UserNotificationPreference" WHERE "guildId" = $1 AND "userId" = $2`, [guildId, userId]);
                preferencesDeleted = (prefRes.rowCount ?? 0) > 0;
            }
            if (scope.attendance) {
                const a1 = await client.query(`DELETE FROM "AttendanceActiveSession" WHERE "guildId" = $1 AND "userId" = $2`, [guildId, userId]);
                const a2 = await client.query(`DELETE FROM "AttendanceDaily" WHERE "guildId" = $1 AND "userId" = $2`, [guildId, userId]);
                const a3 = await client.query(`DELETE FROM "AttendanceUser" WHERE "guildId" = $1 AND "userId" = $2`, [guildId, userId]);
                attendanceDeleted = (a1.rowCount ?? 0) + (a2.rowCount ?? 0) + (a3.rowCount ?? 0) > 0;
            }

            return {
                profileDeleted,
                coursesDeleted,
                subscriptionsDeleted,
                assignmentsDeleted,
                proactiveStatesDeleted,
                preferencesDeleted,
                attendanceDeleted,
            };
        });
    }
}

function toCourseRow(row: Record<string, unknown>): CourseRecord {
    return {
        id: row.id as string,
        guildId: row.guildId as string,
        ownerUserId: (row.ownerUserId as string | null) ?? null,
        kind: row.kind as CourseKind,
        department: (row.department as string | null) ?? null,
        grade: row.grade !== null ? Number(row.grade) : null,
        name: row.name as string,
        createdAt: row.createdAt as Date,
    };
}

function toAssignmentRow(row: Record<string, unknown>): AssignmentRecord {
    return {
        id: row.id as string,
        guildId: row.guildId as string,
        userId: row.userId as string,
        courseId: (row.courseId as string | null) ?? null,
        courseName: row.courseName as string,
        isElective: Boolean(row.isElective),
        title: row.title as string,
        dueAt: row.dueAt as Date,
        completedAt: (row.completedAt as Date | null) ?? null,
        snoozedUntil: (row.snoozedUntil as Date | null) ?? null,
        createdAt: row.createdAt as Date,
        updatedAt: row.updatedAt as Date,
    };
}

function toProactiveStateRow(row: Record<string, unknown>): ProactiveDmStateRecord {
    return {
        guildId: row.guildId as string,
        userId: row.userId as string,
        topic: row.topic as ProactiveDmTopic,
        step: row.step as ProactiveDmStep,
        pendingPayload: (row.pendingPayload as Record<string, unknown> | null) ?? null,
        promptCount: Number(row.promptCount ?? 0),
        lastPromptedAt: (row.lastPromptedAt as Date | null) ?? null,
        snoozedUntil: (row.snoozedUntil as Date | null) ?? null,
        dismissed: Boolean(row.dismissed),
        updatedAt: row.updatedAt as Date,
    };
}

let sharedStore: Phase2Store | null = null;

export function getPhase2Store(): Phase2Store {
    if (!sharedStore) {
        sharedStore = new PostgresPhase2Store();
    }
    return sharedStore;
}

export function setPhase2Store(store: Phase2Store): void {
    sharedStore = store;
}
