import { getPool, pingDB, withTransaction } from "../../utils/db";
import type {
    KeyValueStore,
    ProfileStore,
    StoragePort,
    StoredProfile,
    UserDataDeletionSummary,
} from "./index";

/**
 * 기존 PostgreSQL 스키마를 파괴적으로 변경하지 않고 동작하는 StoragePort 구현.
 * - profiles / deleteUserData는 기존 PostgreSQL 테이블에 직접 연결된다.
 * - kv는 CacheSnapshot 테이블을 사용해 재시작 이후에도 직전 정상 캐시를 복원한다.
 */
export class PostgresStorage implements StoragePort {
    public readonly kv: KeyValueStore = {
        get: async <T>(key: string): Promise<T | null> => {
            const res = await getPool().query<{ payload: { value: T; expiresAt: number | null } }>(
                `SELECT payload FROM "CacheSnapshot" WHERE "cacheKey" = $1`,
                [key],
            );
            const record = res.rows[0]?.payload;
            if (!record) return null;
            if (record.expiresAt !== null && Date.now() > record.expiresAt) {
                await getPool().query(`DELETE FROM "CacheSnapshot" WHERE "cacheKey" = $1`, [key]).catch(() => undefined);
                return null;
            }
            return record.value;
        },
        set: async <T>(key: string, value: T, ttlMs?: number): Promise<void> => {
            const expiresAt = ttlMs !== undefined ? Date.now() + ttlMs : null;
            await getPool().query(
                `INSERT INTO "CacheSnapshot" ("cacheKey", payload, "fetchedAt", "updatedAt")
                 VALUES ($1, $2::jsonb, NOW(), NOW())
                 ON CONFLICT ("cacheKey") DO UPDATE SET
                   payload = EXCLUDED.payload,
                   "fetchedAt" = NOW(),
                   "updatedAt" = NOW()`,
                [key, JSON.stringify({ value, expiresAt })],
            );
        },
        delete: async (key: string): Promise<boolean> => {
            const res = await getPool().query(`DELETE FROM "CacheSnapshot" WHERE "cacheKey" = $1`, [key]);
            return (res.rowCount ?? 0) > 0;
        },
    };

    public readonly profiles: ProfileStore = {
        get: async (guildId: string, userId: string): Promise<StoredProfile | null> => {
            const result = await getPool().query<StoredProfile>(
                `SELECT "guildId", "userId", username, month, day, phone, instagram, everytime
                 FROM "Profile" WHERE "guildId" = $1 AND "userId" = $2`,
                [guildId, userId],
            );
            return result.rows[0] ?? null;
        },
        list: async (guildId: string): Promise<StoredProfile[]> => {
            const result = await getPool().query<StoredProfile>(
                `SELECT "guildId", "userId", username, month, day, phone, instagram, everytime
                 FROM "Profile" WHERE "guildId" = $1 ORDER BY username ASC, "userId" ASC`,
                [guildId],
            );
            return result.rows;
        },
        upsert: async (profile: StoredProfile): Promise<void> => {
            await getPool().query(
                `INSERT INTO "Profile" ("guildId", "userId", username, month, day, phone, instagram, everytime, "updatedAt")
                 VALUES ($1, $2, $3, $4, $5, $6, $7, $8, NOW())
                 ON CONFLICT ("guildId", "userId") DO UPDATE SET
                   username = EXCLUDED.username, month = EXCLUDED.month, day = EXCLUDED.day,
                   phone = EXCLUDED.phone, instagram = EXCLUDED.instagram, everytime = EXCLUDED.everytime, "updatedAt" = NOW()`,
                [
                    profile.guildId,
                    profile.userId,
                    profile.username,
                    profile.month,
                    profile.day,
                    profile.phone,
                    profile.instagram,
                    profile.everytime,
                ],
            );
        },
        delete: async (guildId: string, userId: string): Promise<boolean> => {
            const result = await getPool().query(
                `DELETE FROM "Profile" WHERE "guildId" = $1 AND "userId" = $2`,
                [guildId, userId],
            );
            return (result.rowCount ?? 0) > 0;
        },
    };

    async deleteUserData(guildId: string, userId: string): Promise<UserDataDeletionSummary> {
        return withTransaction(async (client) => {
            const profileRes = await client.query(
                `DELETE FROM "Profile" WHERE "guildId" = $1 AND "userId" = $2`,
                [guildId, userId],
            );
            const activeRes = await client.query(
                `DELETE FROM "AttendanceActiveSession" WHERE "guildId" = $1 AND "userId" = $2`,
                [guildId, userId],
            );
            const dailyRes = await client.query(
                `DELETE FROM "AttendanceDaily" WHERE "guildId" = $1 AND "userId" = $2`,
                [guildId, userId],
            );
            const userRes = await client.query(
                `DELETE FROM "AttendanceUser" WHERE "guildId" = $1 AND "userId" = $2`,
                [guildId, userId],
            );
            return {
                profileDeleted: (profileRes.rowCount ?? 0) > 0,
                attendanceDeleted:
                    (activeRes.rowCount ?? 0) + (dailyRes.rowCount ?? 0) + (userRes.rowCount ?? 0) > 0,
            };
        });
    }

    async healthCheck(): Promise<{ ok: boolean; latencyMs: number }> {
        const latencyMs = await pingDB();
        return { ok: true, latencyMs };
    }
}
