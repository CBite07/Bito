import { PoolClient } from "pg";
import { getPool, withTransaction } from "../../utils/db";

export type AttendanceUserRow = {
    guildId: string;
    userId: string;
    username: string;
    totalSeconds: number;
    completedDays: number;
    tierKey: string | null;
    tierRoleId: string | null;
    cappedAt: Date | null;
    updatedAt: Date;
};

export type AttendanceDailyRow = {
    guildId: string;
    userId: string;
    localDate: string;
    creditedSeconds: number;
    completedAt: Date | null;
};

export type AttendanceActiveSessionRow = {
    guildId: string;
    userId: string;
    channelId: string;
    startedAt: Date;
    lastAccruedAt: Date;
};

export type AttendanceLeaderboardRow = AttendanceUserRow & {
    rank: number;
};

export type AttendanceSettlementResult = {
    creditedSeconds: number;
    completedDaysAdded: number;
    totalSeconds: number;
    completedDays: number;
    tierKey: string | null;
    tierRoleId: string | null;
    cappedAt: Date | null;
    alreadyCapped: boolean;
};

export type ActiveSessionSettlementResult = {
    session: AttendanceActiveSessionRow;
    settlement: AttendanceSettlementResult;
};

type DateParts = {
    year: number;
    month: number;
    day: number;
    hour: number;
    minute: number;
    second: number;
};

function getZonedParts(date: Date, timeZone: string): DateParts {
    const parts = new Intl.DateTimeFormat("en-US", {
        timeZone,
        hourCycle: "h23",
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
    }).formatToParts(date);

    const values = Object.fromEntries(
        parts
            .filter((part) => part.type !== "literal")
            .map((part) => [part.type, Number(part.value)]),
    );

    return {
        year: values.year,
        month: values.month,
        day: values.day,
        hour: values.hour,
        minute: values.minute,
        second: values.second,
    };
}

export function formatAttendanceLocalDate(date: Date, timeZone: string): string {
    const parts = getZonedParts(date, timeZone);
    return [
        String(parts.year).padStart(4, "0"),
        String(parts.month).padStart(2, "0"),
        String(parts.day).padStart(2, "0"),
    ].join("-");
}

function getTimeZoneOffsetMs(date: Date, timeZone: string): number {
    const parts = getZonedParts(date, timeZone);
    const localAsUtc = Date.UTC(
        parts.year,
        parts.month - 1,
        parts.day,
        parts.hour,
        parts.minute,
        parts.second,
    );
    return localAsUtc - date.getTime();
}

function getNextLocalMidnight(date: Date, timeZone: string): Date {
    const parts = getZonedParts(date, timeZone);
    const nextLocalMidnightAsUtc = Date.UTC(parts.year, parts.month - 1, parts.day + 1, 0, 0, 0);
    const firstGuess = new Date(nextLocalMidnightAsUtc - getTimeZoneOffsetMs(date, timeZone));
    const correctedOffset = getTimeZoneOffsetMs(firstGuess, timeZone);
    return new Date(nextLocalMidnightAsUtc - correctedOffset);
}

function toUserRow(row: Record<string, unknown>): AttendanceUserRow {
    return {
        guildId: row.guildId as string,
        userId: row.userId as string,
        username: row.username as string,
        totalSeconds: Number(row.totalSeconds ?? 0),
        completedDays: Number(row.completedDays ?? 0),
        tierKey: (row.tierKey as string | null) ?? null,
        tierRoleId: (row.tierRoleId as string | null) ?? null,
        cappedAt: (row.cappedAt as Date | null) ?? null,
        updatedAt: row.updatedAt as Date,
    };
}

async function ensureAttendanceUser(
    client: PoolClient,
    guildId: string,
    userId: string,
    username: string,
): Promise<AttendanceUserRow> {
    await client.query(
        `INSERT INTO "AttendanceUser"
            ("guildId", "userId", username, "totalSeconds", "completedDays", "updatedAt")
         VALUES ($1, $2, $3, 0, 0, NOW())
         ON CONFLICT ("guildId", "userId")
         DO UPDATE SET username = EXCLUDED.username, "updatedAt" = NOW()`,
        [guildId, userId, username],
    );

    const result = await client.query<Record<string, unknown>>(
        `SELECT "guildId", "userId", username, "totalSeconds", "completedDays", "tierKey", "tierRoleId", "cappedAt", "updatedAt"
         FROM "AttendanceUser"
         WHERE "guildId" = $1 AND "userId" = $2
         FOR UPDATE`,
        [guildId, userId],
    );

    return toUserRow(result.rows[0]);
}

async function ensureDailyRow(
    client: PoolClient,
    guildId: string,
    userId: string,
    localDate: string,
): Promise<AttendanceDailyRow> {
    await client.query(
        `INSERT INTO "AttendanceDaily" ("guildId", "userId", "localDate", "creditedSeconds", "updatedAt")
         VALUES ($1, $2, $3::date, 0, NOW())
         ON CONFLICT ("guildId", "userId", "localDate") DO NOTHING`,
        [guildId, userId, localDate],
    );

    const result = await client.query<Record<string, unknown>>(
        `SELECT "guildId", "userId", "localDate"::text AS "localDate", "creditedSeconds", "completedAt"
         FROM "AttendanceDaily"
         WHERE "guildId" = $1 AND "userId" = $2 AND "localDate" = $3::date
         FOR UPDATE`,
        [guildId, userId, localDate],
    );

    const row = result.rows[0];
    return {
        guildId: row.guildId as string,
        userId: row.userId as string,
        localDate: row.localDate as string,
        creditedSeconds: Number(row.creditedSeconds ?? 0),
        completedAt: (row.completedAt as Date | null) ?? null,
    };
}

export async function getAttendanceUser(guildId: string, userId: string): Promise<AttendanceUserRow | null> {
    const result = await getPool().query<Record<string, unknown>>(
        `SELECT "guildId", "userId", username, "totalSeconds", "completedDays", "tierKey", "tierRoleId", "cappedAt", "updatedAt"
         FROM "AttendanceUser"
         WHERE "guildId" = $1 AND "userId" = $2`,
        [guildId, userId],
    );

    return result.rows[0] ? toUserRow(result.rows[0]) : null;
}

export async function getAttendanceDaily(
    guildId: string,
    userId: string,
    localDate: string,
): Promise<AttendanceDailyRow | null> {
    const result = await getPool().query<Record<string, unknown>>(
        `SELECT "guildId", "userId", "localDate"::text AS "localDate", "creditedSeconds", "completedAt"
         FROM "AttendanceDaily"
         WHERE "guildId" = $1 AND "userId" = $2 AND "localDate" = $3::date`,
        [guildId, userId, localDate],
    );

    const row = result.rows[0];
    if (!row) return null;

    return {
        guildId: row.guildId as string,
        userId: row.userId as string,
        localDate: row.localDate as string,
        creditedSeconds: Number(row.creditedSeconds ?? 0),
        completedAt: (row.completedAt as Date | null) ?? null,
    };
}

export async function getAttendanceRank(guildId: string, userId: string): Promise<number | null> {
    const result = await getPool().query<{ rank: string }>(
        `SELECT ranked.rank
         FROM (
            SELECT "userId",
                   ROW_NUMBER() OVER (
                       ORDER BY "totalSeconds" DESC, "completedDays" DESC, "updatedAt" ASC, "userId" ASC
                   ) AS rank
            FROM "AttendanceUser"
            WHERE "guildId" = $1
         ) ranked
         WHERE ranked."userId" = $2`,
        [guildId, userId],
    );

    return result.rows[0] ? Number(result.rows[0].rank) : null;
}

export async function listAttendanceLeaderboard(
    guildId: string,
    limit: number,
): Promise<AttendanceLeaderboardRow[]> {
    const result = await getPool().query<Record<string, unknown>>(
        `SELECT "guildId", "userId", username, "totalSeconds", "completedDays", "tierKey", "tierRoleId", "cappedAt", "updatedAt",
                ROW_NUMBER() OVER (
                    ORDER BY "totalSeconds" DESC, "completedDays" DESC, "updatedAt" ASC, "userId" ASC
                ) AS rank
         FROM "AttendanceUser"
         WHERE "guildId" = $1 AND "totalSeconds" > 0
         ORDER BY "totalSeconds" DESC, "completedDays" DESC, "updatedAt" ASC, "userId" ASC
         LIMIT $2`,
        [guildId, limit],
    );

    return result.rows.map((row) => ({
        ...toUserRow(row),
        rank: Number(row.rank),
    }));
}

export async function listAttendanceUsers(): Promise<AttendanceUserRow[]> {
    const result = await getPool().query<Record<string, unknown>>(
        `SELECT "guildId", "userId", username, "totalSeconds", "completedDays", "tierKey", "tierRoleId", "cappedAt", "updatedAt"
         FROM "AttendanceUser" ORDER BY "guildId", "userId"`,
    );
    return result.rows.map(toUserRow);
}

export async function startAttendanceSession(input: {
    guildId: string;
    userId: string;
    username: string;
    channelId: string;
    startedAt: Date;
}): Promise<void> {
    await getPool().query(
        `INSERT INTO "AttendanceUser"
            ("guildId", "userId", username, "totalSeconds", "completedDays", "updatedAt")
         VALUES ($1, $2, $3, 0, 0, NOW())
         ON CONFLICT ("guildId", "userId")
         DO UPDATE SET username = EXCLUDED.username, "updatedAt" = NOW()`,
        [input.guildId, input.userId, input.username],
    );

    await getPool().query(
        `INSERT INTO "AttendanceActiveSession"
            ("guildId", "userId", "channelId", "startedAt", "lastAccruedAt", "updatedAt")
         VALUES ($1, $2, $3, $4, $4, NOW())
         ON CONFLICT ("guildId", "userId")
         DO UPDATE SET "channelId" = EXCLUDED."channelId",
                       "startedAt" = EXCLUDED."startedAt",
                       "lastAccruedAt" = EXCLUDED."lastAccruedAt",
                       "updatedAt" = NOW()`,
        [input.guildId, input.userId, input.channelId, input.startedAt],
    );
}

export async function getAttendanceActiveSession(
    guildId: string,
    userId: string,
): Promise<AttendanceActiveSessionRow | null> {
    const result = await getPool().query<Record<string, unknown>>(
        `SELECT "guildId", "userId", "channelId", "startedAt", "lastAccruedAt"
         FROM "AttendanceActiveSession"
         WHERE "guildId" = $1 AND "userId" = $2`,
        [guildId, userId],
    );

    const row = result.rows[0];
    if (!row) return null;

    return {
        guildId: row.guildId as string,
        userId: row.userId as string,
        channelId: row.channelId as string,
        startedAt: row.startedAt as Date,
        lastAccruedAt: row.lastAccruedAt as Date,
    };
}

export async function updateAttendanceSessionChannel(
    guildId: string,
    userId: string,
    channelId: string,
): Promise<void> {
    await getPool().query(
        `UPDATE "AttendanceActiveSession"
         SET "channelId" = $3, "updatedAt" = NOW()
         WHERE "guildId" = $1 AND "userId" = $2`,
        [guildId, userId, channelId],
    );
}

export async function deleteAttendanceSession(guildId: string, userId: string): Promise<void> {
    await getPool().query(
        `DELETE FROM "AttendanceActiveSession" WHERE "guildId" = $1 AND "userId" = $2`,
        [guildId, userId],
    );
}

export async function listAttendanceActiveSessions(): Promise<AttendanceActiveSessionRow[]> {
    const result = await getPool().query<Record<string, unknown>>(
        `SELECT "guildId", "userId", "channelId", "startedAt", "lastAccruedAt"
         FROM "AttendanceActiveSession"
         ORDER BY "lastAccruedAt" ASC`,
    );

    return result.rows.map((row) => ({
        guildId: row.guildId as string,
        userId: row.userId as string,
        channelId: row.channelId as string,
        startedAt: row.startedAt as Date,
        lastAccruedAt: row.lastAccruedAt as Date,
    }));
}

export type SettleAttendanceIntervalInput = {
    guildId: string;
    userId: string;
    username: string;
    from: Date;
    to: Date;
    timeZone: string;
    dailyGoalSec: number;
    lifetimeCapSec: number;
};

async function settleAttendanceIntervalWithClient(
    client: PoolClient,
    input: SettleAttendanceIntervalInput,
): Promise<AttendanceSettlementResult> {
    if (input.to.getTime() <= input.from.getTime()) {
        const existingResult = await client.query<Record<string, unknown>>(
            `SELECT "guildId", "userId", username, "totalSeconds", "completedDays", "tierKey", "tierRoleId", "cappedAt", "updatedAt"
             FROM "AttendanceUser" WHERE "guildId" = $1 AND "userId" = $2`,
            [input.guildId, input.userId],
        );
        const existing = existingResult.rows[0] ? toUserRow(existingResult.rows[0]) : null;
        return {
            creditedSeconds: 0,
            completedDaysAdded: 0,
            totalSeconds: existing?.totalSeconds ?? 0,
            completedDays: existing?.completedDays ?? 0,
            tierKey: existing?.tierKey ?? null,
            tierRoleId: existing?.tierRoleId ?? null,
            cappedAt: existing?.cappedAt ?? null,
            alreadyCapped: (existing?.totalSeconds ?? 0) >= input.lifetimeCapSec,
        };
    }

    const user = await ensureAttendanceUser(client, input.guildId, input.userId, input.username);
        if (user.totalSeconds >= input.lifetimeCapSec) {
            return {
                creditedSeconds: 0,
                completedDaysAdded: 0,
                totalSeconds: user.totalSeconds,
                completedDays: user.completedDays,
                tierKey: user.tierKey,
                tierRoleId: user.tierRoleId,
                cappedAt: user.cappedAt,
                alreadyCapped: true,
            };
        }

        let cursor = new Date(input.from);
        let totalAdded = 0;
        let completedDaysAdded = 0;
        let remainingLifetime = input.lifetimeCapSec - user.totalSeconds;

        while (cursor.getTime() < input.to.getTime() && remainingLifetime > 0) {
            const localDate = formatAttendanceLocalDate(cursor, input.timeZone);
            const nextMidnight = getNextLocalMidnight(cursor, input.timeZone);
            const segmentEnd = new Date(Math.min(input.to.getTime(), nextMidnight.getTime()));
            const segmentSeconds = Math.floor((segmentEnd.getTime() - cursor.getTime()) / 1000);

            if (segmentSeconds <= 0) {
                cursor = new Date(cursor.getTime() + 1000);
                continue;
            }

            const daily = await ensureDailyRow(client, input.guildId, input.userId, localDate);
            const dailyRemaining = Math.max(0, input.dailyGoalSec - daily.creditedSeconds);
            const credit = Math.min(segmentSeconds, dailyRemaining, remainingLifetime);

            if (credit > 0) {
                const nextDailySeconds = daily.creditedSeconds + credit;
                const completedAt =
                    !daily.completedAt && daily.creditedSeconds < input.dailyGoalSec && nextDailySeconds >= input.dailyGoalSec
                        ? new Date(cursor.getTime() + credit * 1000)
                        : daily.completedAt;

                await client.query(
                    `UPDATE "AttendanceDaily"
                     SET "creditedSeconds" = $4,
                         "completedAt" = COALESCE("completedAt", $5),
                         "updatedAt" = NOW()
                     WHERE "guildId" = $1 AND "userId" = $2 AND "localDate" = $3::date`,
                    [input.guildId, input.userId, localDate, nextDailySeconds, completedAt],
                );

                if (!daily.completedAt && daily.creditedSeconds < input.dailyGoalSec && nextDailySeconds >= input.dailyGoalSec) {
                    completedDaysAdded += 1;
                }

                totalAdded += credit;
                remainingLifetime -= credit;
            }

            cursor = segmentEnd;
        }

        const totalSeconds = Math.min(input.lifetimeCapSec, user.totalSeconds + totalAdded);
        const completedDays = user.completedDays + completedDaysAdded;
        const cappedAt = totalSeconds >= input.lifetimeCapSec
            ? user.cappedAt ?? new Date()
            : user.cappedAt;

        if (totalAdded > 0 || completedDaysAdded > 0 || cappedAt !== user.cappedAt) {
            await client.query(
                `UPDATE "AttendanceUser"
                 SET username = $3,
                     "totalSeconds" = $4,
                     "completedDays" = $5,
                     "cappedAt" = $6,
                     "updatedAt" = NOW()
                 WHERE "guildId" = $1 AND "userId" = $2`,
                [input.guildId, input.userId, input.username, totalSeconds, completedDays, cappedAt],
            );
        }

    return {
            creditedSeconds: totalAdded,
            completedDaysAdded,
            totalSeconds,
            completedDays,
            tierKey: user.tierKey,
            tierRoleId: user.tierRoleId,
            cappedAt,
            alreadyCapped: false,
        };
}

export async function settleActiveAttendanceSession(input: Omit<SettleAttendanceIntervalInput, "from"> & {
    removeAfterSettlement: boolean;
}): Promise<ActiveSessionSettlementResult | null> {
    return withTransaction(async (client) => {
        const sessionResult = await client.query<Record<string, unknown>>(
            `SELECT "guildId", "userId", "channelId", "startedAt", "lastAccruedAt"
             FROM "AttendanceActiveSession"
             WHERE "guildId" = $1 AND "userId" = $2
             FOR UPDATE`,
            [input.guildId, input.userId],
        );
        const row = sessionResult.rows[0];
        if (!row) return null;
        const session: AttendanceActiveSessionRow = {
            guildId: row.guildId as string,
            userId: row.userId as string,
            channelId: row.channelId as string,
            startedAt: row.startedAt as Date,
            lastAccruedAt: row.lastAccruedAt as Date,
        };
        // tick과 음성 이벤트가 같은 세션에서 엇갈려도 정산 기준 시각은 뒤로 가지 않는다.
        const effectiveTo = input.to.getTime() > session.lastAccruedAt.getTime()
            ? input.to
            : session.lastAccruedAt;
        const settlement = await settleAttendanceIntervalWithClient(client, {
            ...input,
            from: session.lastAccruedAt,
            to: effectiveTo,
        });

        if (input.removeAfterSettlement || settlement.totalSeconds >= input.lifetimeCapSec) {
            await client.query(
                `DELETE FROM "AttendanceActiveSession" WHERE "guildId" = $1 AND "userId" = $2`,
                [input.guildId, input.userId],
            );
        } else {
            await client.query(
                `UPDATE "AttendanceActiveSession" SET "lastAccruedAt" = $3, "updatedAt" = NOW()
                 WHERE "guildId" = $1 AND "userId" = $2`,
                [input.guildId, input.userId, effectiveTo],
            );
        }
        return { session, settlement };
    });
}

export async function updateAttendanceTier(
    guildId: string,
    userId: string,
    tierKey: string | null,
    tierRoleId: string | null,
): Promise<void> {
    await getPool().query(
        `UPDATE "AttendanceUser"
         SET "tierKey" = $3, "tierRoleId" = $4, "updatedAt" = NOW()
         WHERE "guildId" = $1 AND "userId" = $2`,
        [guildId, userId, tierKey, tierRoleId],
    );
}
