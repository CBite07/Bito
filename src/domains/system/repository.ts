import type { PoolClient } from "pg";
import pool, { withTransaction } from "../../utils/db";

export type ManagedMessageKind = "friend-book" | "role-assignment";

export async function getManagedMessage(guildId: string, kind: ManagedMessageKind): Promise<{ channelId: string; messageId: string } | null> {
    const result = await pool.query<{ channelId: string; messageId: string }>(
        `SELECT "channelId", "messageId" FROM "ManagedMessage" WHERE "guildId" = $1 AND kind = $2`,
        [guildId, kind],
    );
    return result.rows[0] ?? null;
}

export async function saveManagedMessage(guildId: string, kind: ManagedMessageKind, channelId: string, messageId: string): Promise<void> {
    await pool.query(
        `INSERT INTO "ManagedMessage" ("guildId", kind, "channelId", "messageId", "updatedAt")
         VALUES ($1, $2, $3, $4, NOW())
         ON CONFLICT ("guildId", kind) DO UPDATE
         SET "channelId" = EXCLUDED."channelId", "messageId" = EXCLUDED."messageId", "updatedAt" = NOW()`,
        [guildId, kind, channelId, messageId],
    );
}

export async function deleteManagedMessage(guildId: string, kind: ManagedMessageKind): Promise<void> {
    await pool.query(`DELETE FROM "ManagedMessage" WHERE "guildId" = $1 AND kind = $2`, [guildId, kind]);
}

export async function claimNotification(guildId: string, kind: string, localDate: string): Promise<boolean> {
    const result = await pool.query(
        `INSERT INTO "NotificationDelivery" ("guildId", kind, "localDate")
         VALUES ($1, $2, $3::date)
         ON CONFLICT ("guildId", kind, "localDate") DO NOTHING
         RETURNING id`,
        [guildId, kind, localDate],
    );
    return result.rowCount === 1;
}

export async function releaseNotification(guildId: string, kind: string, localDate: string): Promise<void> {
    await pool.query(
        `DELETE FROM "NotificationDelivery" WHERE "guildId" = $1 AND kind = $2 AND "localDate" = $3::date`,
        [guildId, kind, localDate],
    );
}

export async function countActiveSessions(): Promise<number> {
    const result = await pool.query<{ count: string }>(`SELECT COUNT(*)::text AS count FROM "AttendanceActiveSession"`);
    return Number(result.rows[0]?.count ?? 0);
}

export async function isMaintenanceTaskComplete(key: string): Promise<boolean> {
    const result = await pool.query(`SELECT 1 FROM "MaintenanceTask" WHERE key = $1`, [key]);
    return result.rowCount === 1;
}

export async function completeCafeteriaRetirement(
    key: string,
    details: Record<string, unknown>,
): Promise<number> {
    return withTransaction((client) => finalizeCafeteriaRetirement(client, key, details));
}

export async function finalizeCafeteriaRetirement(
    client: Pick<PoolClient, "query">,
    key: string,
    details: Record<string, unknown>,
): Promise<number> {
    const deleted = await client.query(`DELETE FROM "NotificationDelivery" WHERE kind = 'cafeteria'`);
    await client.query(
        `INSERT INTO "MaintenanceTask" (key, "completedAt", details)
         VALUES ($1, NOW(), $2::jsonb)
         ON CONFLICT (key) DO NOTHING`,
        [key, JSON.stringify(details)],
    );
    return deleted.rowCount ?? 0;
}
