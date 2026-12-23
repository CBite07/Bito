import { getPool } from "../../utils/db";

export type ManagedMessageKind = "friend-book" | "role-assignment" | "notification-role-panel";

export async function getManagedMessage(guildId: string, kind: ManagedMessageKind): Promise<{ channelId: string; messageId: string } | null> {
    const result = await getPool().query<{ channelId: string; messageId: string }>(
        `SELECT "channelId", "messageId" FROM "ManagedMessage" WHERE "guildId" = $1 AND kind = $2`,
        [guildId, kind],
    );
    return result.rows[0] ?? null;
}

export async function saveManagedMessage(guildId: string, kind: ManagedMessageKind, channelId: string, messageId: string): Promise<void> {
    await getPool().query(
        `INSERT INTO "ManagedMessage" ("guildId", kind, "channelId", "messageId", "updatedAt")
         VALUES ($1, $2, $3, $4, NOW())
         ON CONFLICT ("guildId", kind) DO UPDATE
         SET "channelId" = EXCLUDED."channelId", "messageId" = EXCLUDED."messageId", "updatedAt" = NOW()`,
        [guildId, kind, channelId, messageId],
    );
}

export async function deleteManagedMessage(guildId: string, kind: ManagedMessageKind): Promise<void> {
    await getPool().query(`DELETE FROM "ManagedMessage" WHERE "guildId" = $1 AND kind = $2`, [guildId, kind]);
}

export async function claimNotification(guildId: string, kind: string, localDate: string): Promise<boolean> {
    const result = await getPool().query(
        `INSERT INTO "NotificationDelivery" ("guildId", kind, "localDate")
         VALUES ($1, $2, $3::date)
         ON CONFLICT ("guildId", kind, "localDate") DO NOTHING
         RETURNING id`,
        [guildId, kind, localDate],
    );
    return result.rowCount === 1;
}

export async function releaseNotification(guildId: string, kind: string, localDate: string): Promise<void> {
    await getPool().query(
        `DELETE FROM "NotificationDelivery" WHERE "guildId" = $1 AND kind = $2 AND "localDate" = $3::date`,
        [guildId, kind, localDate],
    );
}

export async function countActiveSessions(): Promise<number> {
    const result = await getPool().query<{ count: string }>(`SELECT COUNT(*)::text AS count FROM "AttendanceActiveSession"`);
    return Number(result.rows[0]?.count ?? 0);
}
