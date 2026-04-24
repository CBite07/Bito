import { and, asc, eq, gt, isNotNull, lte, ne, or } from "drizzle-orm";
import { db } from "../../db/client";
import { assignmentAlerts, assignmentMessages, assignments } from "../../db/schema";
import pool from "../../utils/db";

export type AssignmentNotifyType = "2days" | "1day" | "1hour";

type AssignmentSchedulerItem = {
    id: number;
    guildId: string;
    title: string;
    description: string | null;
    suppliesDesc: string | null;
    deadline: Date;
    notified1Hour: boolean | null;
    notified1Day: boolean | null;
    notified2Days: boolean | null;
};

type AssignmentListItem = {
    id: number;
    guildId: string;
    title: string;
    description: string | null;
    suppliesDesc: string | null;
    deadline: Date;
};

type AssignmentMessageItem = {
    messageId: string;
    position: number;
};

export async function listAssignmentsForScheduler(): Promise<AssignmentSchedulerItem[]> {
    const now = new Date();
    const oneHourLater = new Date(now.getTime() + 60 * 60 * 1000);
    const oneDayLater = new Date(now.getTime() + 24 * 60 * 60 * 1000);
    const twoDaysLater = new Date(now.getTime() + 48 * 60 * 60 * 1000);

    return db
        .select({
            id: assignments.id,
            guildId: assignments.guildId,
            title: assignments.title,
            description: assignments.description,
            suppliesDesc: assignments.suppliesDesc,
            deadline: assignments.deadline,
            notified1Hour: assignments.notified1Hour,
            notified1Day: assignments.notified1Day,
            notified2Days: assignments.notified2Days,
        })
        .from(assignments)
        .where(
            and(
                isNotNull(assignments.lastPublishedConfirmedAt),
                or(
                    lte(assignments.deadline, now),
                    and(eq(assignments.notified1Hour, false), lte(assignments.deadline, oneHourLater)),
                    and(eq(assignments.notified1Day, false), lte(assignments.deadline, oneDayLater)),
                    and(eq(assignments.notified2Days, false), lte(assignments.deadline, twoDaysLater)),
                ),
            ),
        )
        .orderBy(asc(assignments.deadline));
}

export async function deleteAssignmentBySystemId(assignmentId: number): Promise<void> {
    await db.delete(assignments).where(eq(assignments.id, assignmentId));
}

export async function markAssignmentNotified(assignmentId: number, notifyType: AssignmentNotifyType): Promise<void> {
    if (notifyType === "1hour") {
        await db
            .update(assignments)
            .set({ notified1Hour: true })
            .where(eq(assignments.id, assignmentId));
        return;
    }

    if (notifyType === "1day") {
        await db
            .update(assignments)
            .set({ notified1Day: true, notified2Days: true })
            .where(eq(assignments.id, assignmentId));
        return;
    }

    await db
        .update(assignments)
        .set({ notified2Days: true })
        .where(eq(assignments.id, assignmentId));
}

export async function existsAssignmentAlertRecord(assignmentId: number, notifyType: AssignmentNotifyType): Promise<boolean> {
    const [row] = await db
        .select({ id: assignmentAlerts.id })
        .from(assignmentAlerts)
        .where(and(eq(assignmentAlerts.assignmentId, assignmentId), eq(assignmentAlerts.notifyType, notifyType)))
        .limit(1);

    return !!row;
}

export async function upsertAssignmentAlertRecord(
    assignmentId: number,
    guildId: string,
    channelId: string,
    messageId: string,
    notifyType: AssignmentNotifyType,
): Promise<void> {
    await db
        .insert(assignmentAlerts)
        .values({
            assignmentId,
            guildId,
            channelId,
            messageId,
            notifyType,
        })
        .onConflictDoUpdate({
            target: [assignmentAlerts.assignmentId, assignmentAlerts.notifyType],
            set: {
                guildId,
                channelId,
                messageId,
            },
        });
}

export async function listAssignmentAlertsByAssignmentId(assignmentId: number) {
    return db
        .select({
            assignmentId: assignmentAlerts.assignmentId,
            guildId: assignmentAlerts.guildId,
            channelId: assignmentAlerts.channelId,
            messageId: assignmentAlerts.messageId,
            notifyType: assignmentAlerts.notifyType,
        })
        .from(assignmentAlerts)
        .where(eq(assignmentAlerts.assignmentId, assignmentId));
}

export async function deleteAssignmentAlertsByAssignmentId(assignmentId: number): Promise<void> {
    await db.delete(assignmentAlerts).where(eq(assignmentAlerts.assignmentId, assignmentId));
}

export async function deleteAssignmentMessagesOutsideChannel(guildId: string, channelId: string): Promise<void> {
    await db
        .delete(assignmentMessages)
    .where(and(eq(assignmentMessages.guildId, guildId), ne(assignmentMessages.channelId, channelId)));
}

export async function listAssignmentMessagesByGuildChannel(
    guildId: string,
    channelId: string,
): Promise<AssignmentMessageItem[]> {
    return db
        .select({
            messageId: assignmentMessages.messageId,
            position: assignmentMessages.position,
        })
        .from(assignmentMessages)
        .where(and(eq(assignmentMessages.guildId, guildId), eq(assignmentMessages.channelId, channelId)))
        .orderBy(asc(assignmentMessages.position));
}

export async function upsertAssignmentMessageRecord(
    guildId: string,
    channelId: string,
    messageId: string,
    position: number,
): Promise<void> {
    await db
        .insert(assignmentMessages)
        .values({
            guildId,
            channelId,
            messageId,
            position,
        })
        .onConflictDoUpdate({
            target: [assignmentMessages.guildId, assignmentMessages.channelId, assignmentMessages.position],
            set: { messageId },
        });
}

export async function deleteAssignmentMessageById(messageId: string): Promise<void> {
    await db.delete(assignmentMessages).where(eq(assignmentMessages.messageId, messageId));
}

export async function listActiveAssignmentsByGuild(guildId: string): Promise<AssignmentListItem[]> {
    const now = new Date();

    return db
        .select({
            id: assignments.id,
            guildId: assignments.guildId,
            title: assignments.title,
            description: assignments.description,
            suppliesDesc: assignments.suppliesDesc,
            deadline: assignments.deadline,
        })
        .from(assignments)
        .where(
            and(
                eq(assignments.guildId, guildId),
                gt(assignments.deadline, now),
                isNotNull(assignments.lastPublishedConfirmedAt),
            ),
        )
        .orderBy(asc(assignments.deadline));
}

export async function listAssignmentSyncGuildIds(fallbackGuildIds: string[] = []): Promise<string[]> {
    const [assignmentGuildRows, messageGuildRows] = await Promise.all([
        db.select({ guildId: assignments.guildId }).from(assignments).groupBy(assignments.guildId),
        db.select({ guildId: assignmentMessages.guildId }).from(assignmentMessages).groupBy(assignmentMessages.guildId),
    ]);

    const guildIds = new Set<string>([
        ...assignmentGuildRows.map((row) => row.guildId),
        ...messageGuildRows.map((row) => row.guildId),
        ...fallbackGuildIds.filter(Boolean),
    ]);

    return Array.from(guildIds);
}

export type NotionPublishedAssignmentInput = {
    guildId: string;
    notionPageId: string;
    title: string;
    description: string;
    suppliesDesc: string;
    deadline: Date;
    confirmedAt: Date;
    notionLastEditedAt: Date;
};

/**
 * confirmedAt 게이트를 통과한 Notion 과제를 캐시에 반영합니다.
 * - 기존에 발행된 confirmedAt보다 최신인 경우에만 본문/마감일을 갱신합니다.
 */
export async function upsertNotionPublishedAssignment(input: NotionPublishedAssignmentInput): Promise<boolean> {
    const result = await pool.query<{ id: number }>(
        `INSERT INTO "Assignment"
            ("guildId", "notionPageId", title, description, supplies_desc, deadline,
             "notionLastEditedAt", "lastPublishedConfirmedAt",
             "notified2Days", "notified1Day", "notified1Hour")
         VALUES
            ($1, $2, $3, $4, $5, $6, $7, $8, FALSE, FALSE, FALSE)
         ON CONFLICT ("guildId", "notionPageId") DO UPDATE
         SET
            title = EXCLUDED.title,
            description = EXCLUDED.description,
            supplies_desc = EXCLUDED.supplies_desc,
            deadline = EXCLUDED.deadline,
            "notionLastEditedAt" = EXCLUDED."notionLastEditedAt",
            "lastPublishedConfirmedAt" = EXCLUDED."lastPublishedConfirmedAt",
            "notified2Days" = FALSE,
            "notified1Day" = FALSE,
            "notified1Hour" = FALSE
         WHERE "Assignment"."lastPublishedConfirmedAt" IS NULL
            OR EXCLUDED."lastPublishedConfirmedAt" > "Assignment"."lastPublishedConfirmedAt"
         RETURNING id`,
        [
            input.guildId,
            input.notionPageId,
            input.title,
            input.description,
            input.suppliesDesc,
            input.deadline,
            input.notionLastEditedAt,
            input.confirmedAt,
        ],
    );

    return (result.rowCount ?? 0) > 0;
}

/**
 * 이번 동기화 결과에 없는 Notion 페이지를 공지 대상에서 내립니다.
 */
export async function unpublishMissingNotionAssignments(
    guildId: string,
    keepPageIds: string[],
): Promise<number> {
    if (keepPageIds.length === 0) {
        const result = await pool.query(
            `UPDATE "Assignment"
             SET "lastPublishedConfirmedAt" = NULL
             WHERE "guildId" = $1
               AND "notionPageId" IS NOT NULL
               AND "lastPublishedConfirmedAt" IS NOT NULL`,
            [guildId],
        );
        return result.rowCount ?? 0;
    }

    const result = await pool.query(
        `UPDATE "Assignment"
         SET "lastPublishedConfirmedAt" = NULL
         WHERE "guildId" = $1
           AND "notionPageId" IS NOT NULL
           AND "lastPublishedConfirmedAt" IS NOT NULL
           AND NOT ("notionPageId" = ANY($2::text[]))`,
        [guildId, keepPageIds],
    );

    return result.rowCount ?? 0;
}

export async function upsertNotionSyncState(input: {
    guildId: string;
    databaseId: string;
    dataSourceId: string;
    lastSyncedAt: Date;
}): Promise<void> {
    await pool.query(
        `INSERT INTO notion_sync_state
            (guild_id, database_id, data_source_id, last_synced_at, updated_at)
         VALUES ($1, $2, $3, $4, NOW())
         ON CONFLICT (guild_id, data_source_id)
         DO UPDATE SET
            database_id = EXCLUDED.database_id,
            last_synced_at = EXCLUDED.last_synced_at,
            updated_at = NOW()`,
        [input.guildId, input.databaseId, input.dataSourceId, input.lastSyncedAt],
    );
}
