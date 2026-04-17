import { and, asc, eq, gt, ilike, lte, ne, or } from "drizzle-orm";
import { db } from "../../db/client";
import { assignmentAlerts, assignmentMessages, assignments } from "../../db/schema";
import pool from "../../utils/db";

export type AssignmentNotifyType = "2days" | "1day" | "1hour";

type AssignmentAutocompleteItem = {
    id: number;
    title: string;
    deadline: Date;
};

type AssignmentUpsertInput = {
    guildId: string;
    title: string;
    description: string;
    suppliesDesc: string;
    deadline: Date;
};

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

const AUTOCOMPLETE_MAX_ITEMS = 25;

function buildAutocompleteWhere(guildId: string, queryText: string) {
    const normalized = queryText.trim();
    if (!normalized) {
        return eq(assignments.guildId, guildId);
    }

    const numericValue = Number(normalized);
    const hasNumericQuery = Number.isInteger(numericValue) && numericValue > 0;

    return and(
        eq(assignments.guildId, guildId),
        or(
            ilike(assignments.title, `%${normalized}%`),
            hasNumericQuery ? eq(assignments.id, numericValue) : undefined,
        ),
    );
}

export async function searchAssignmentsForAutocomplete(
    guildId: string,
    queryText: string,
): Promise<AssignmentAutocompleteItem[]> {
    const rows = await db
        .select({
            id: assignments.id,
            title: assignments.title,
            deadline: assignments.deadline,
        })
        .from(assignments)
        .where(buildAutocompleteWhere(guildId, queryText))
        .orderBy(asc(assignments.deadline))
        .limit(AUTOCOMPLETE_MAX_ITEMS);

    return rows;
}

export async function createAssignment(input: AssignmentUpsertInput): Promise<number> {
    const [created] = await db.insert(assignments).values({
        guildId: input.guildId,
        title: input.title,
        description: input.description,
        suppliesDesc: input.suppliesDesc,
        deadline: input.deadline,
    }).returning({ id: assignments.id });

    if (!created) {
        throw new Error("[Assignment] 과제 생성 후 ID를 확인할 수 없습니다.");
    }

    return created.id;
}

export async function findAssignmentById(guildId: string, assignmentId: number) {
    const [row] = await db
        .select({
            id: assignments.id,
            title: assignments.title,
            description: assignments.description,
            suppliesDesc: assignments.suppliesDesc,
            deadline: assignments.deadline,
        })
        .from(assignments)
        .where(and(eq(assignments.id, assignmentId), eq(assignments.guildId, guildId)))
        .limit(1);

    return row ?? null;
}

export async function updateAssignmentById(
    guildId: string,
    assignmentId: number,
    input: AssignmentUpsertInput,
): Promise<string | null> {
    const [updated] = await db
        .update(assignments)
        .set({
            title: input.title,
            description: input.description,
            suppliesDesc: input.suppliesDesc,
            deadline: input.deadline,
            notified2Days: false,
            notified1Day: false,
            notified1Hour: false,
        })
        .where(and(eq(assignments.id, assignmentId), eq(assignments.guildId, guildId)))
        .returning({ title: assignments.title });

    return updated?.title ?? null;
}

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
            or(
                lte(assignments.deadline, now),
                and(eq(assignments.notified1Hour, false), lte(assignments.deadline, oneHourLater)),
                and(eq(assignments.notified1Day, false), lte(assignments.deadline, oneDayLater)),
                and(eq(assignments.notified2Days, false), lte(assignments.deadline, twoDaysLater)),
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
        .where(and(eq(assignments.guildId, guildId), gt(assignments.deadline, now)))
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

export async function deleteAssignmentById(guildId: string, assignmentId: number): Promise<string | null> {
    return db.transaction(async (tx) => {
        const [target] = await tx
            .select({ title: assignments.title })
            .from(assignments)
            .where(and(eq(assignments.id, assignmentId), eq(assignments.guildId, guildId)))
            .limit(1);

        if (!target) {
            return null;
        }

        await tx
            .delete(assignments)
            .where(and(eq(assignments.id, assignmentId), eq(assignments.guildId, guildId)));

        return target.title;
    });
}

// ─────────────────────────────────────────────────────────────────────────────
// Sheets 동기화 아웃박스 함수 (4단계)
// FOR UPDATE SKIP LOCKED 등 Drizzle 미지원 구문은 raw SQL(pool.query) 사용
// ─────────────────────────────────────────────────────────────────────────────

export type OutboxAction = "UPSERT" | "DELETE";
export type OutboxStatus = "PENDING" | "PROCESSING" | "DONE" | "DEAD";

export type OutboxRecord = {
    id: number;
    assignment_id: number;
    guild_id: string;
    action: OutboxAction;
    attempts: number;
};

/**
 * 아웃박스에 동기화 작업을 enqueue합니다.
 * idempotency_key 기준으로 ON CONFLICT DO UPDATE — 동일 key가 있으면
 * action/status/next_run_at을 갱신하여 중복 처리를 방지합니다.
 */
export async function enqueueOutbox(input: {
    assignmentId: number;
    guildId: string;
    action: OutboxAction;
}): Promise<void> {
    const key = `${input.guildId}:${input.assignmentId}:${input.action}`;
    await pool.query(
        `INSERT INTO "assignment_sheet_outbox"
             (assignment_id, guild_id, action, status, attempts, next_run_at, idempotency_key)
         VALUES ($1, $2, $3, 'PENDING', 0, NOW(), $4)
         ON CONFLICT (idempotency_key) DO UPDATE
             SET status = 'PENDING',
                 attempts = 0,
                 error_message = NULL,
                 next_run_at = NOW()`,
        [input.assignmentId, input.guildId, input.action, key],
    );
}

/**
 * PostgreSQL NOTIFY를 발행하여 워커를 즉시 깨웁니다.
 * enqueueOutbox 후에 호출합니다.
 */
export async function notifySheetSync(payload: string): Promise<void> {
    await pool.query("SELECT pg_notify($1, $2)", ["assignment_sheet_sync", payload]);
}

/**
 * PENDING 레코드를 최대 limit건 가져오면서 동시에 PROCESSING으로 잠급니다.
 * FOR UPDATE SKIP LOCKED — 동시 워커가 있어도 중복 처리되지 않습니다.
 */
export async function fetchAndLockPendingBatch(limit: number): Promise<OutboxRecord[]> {
    const result = await pool.query<OutboxRecord>(
        `UPDATE "assignment_sheet_outbox"
         SET status = 'PROCESSING'
         WHERE id IN (
             SELECT id FROM "assignment_sheet_outbox"
             WHERE status = 'PENDING'
               AND next_run_at <= NOW()
             ORDER BY created_at ASC
             LIMIT $1
             FOR UPDATE SKIP LOCKED
         )
         RETURNING id, assignment_id, guild_id, action, attempts`,
        [limit],
    );
    return result.rows;
}

/** 처리 성공 시 status를 DONE으로 업데이트합니다. */
export async function markOutboxDone(ids: number[]): Promise<void> {
    if (ids.length === 0) return;
    await pool.query(
        `UPDATE "assignment_sheet_outbox" SET status = 'DONE' WHERE id = ANY($1)`,
        [ids],
    );
}

/** 일시 실패 시 재시도 예약 — next_run_at과 attempts를 갱신합니다. */
export async function markOutboxRetry(
    id: number,
    attempts: number,
    nextRunAt: Date,
    errorMessage: string,
): Promise<void> {
    await pool.query(
        `UPDATE "assignment_sheet_outbox"
         SET status = 'PENDING',
             attempts = $2,
             next_run_at = $3,
             error_message = $4
         WHERE id = $1`,
        [id, attempts, nextRunAt, errorMessage],
    );
}

/** 영구 실패(Fail-fast) 또는 재시도 한계 초과 시 Dead-letter로 이동합니다. */
export async function markOutboxDead(id: number, errorMessage: string): Promise<void> {
    await pool.query(
        `UPDATE "assignment_sheet_outbox"
         SET status = 'DEAD', error_message = $2
         WHERE id = $1`,
        [id, errorMessage],
    );
}

/** Dead-letter 레코드 수를 조회합니다 (모니터링용). */
export async function countDeadOutbox(): Promise<number> {
    const result = await pool.query<{ count: string }>(
        `SELECT COUNT(*) AS count FROM "assignment_sheet_outbox" WHERE status = 'DEAD'`,
    );
    return parseInt(result.rows[0]?.count ?? "0", 10);
}
