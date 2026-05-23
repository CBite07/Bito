import "dotenv/config";
import { Pool, PoolClient } from "pg";

const databaseUrl = process.env.DATABASE_URL;

function parseMsEnv(key: string, defaultValue: number): number {
    const raw = process.env[key]?.trim();
    if (!raw) return defaultValue;

    const parsed = Number(raw);
    if (!Number.isFinite(parsed) || parsed <= 0) {
        console.warn(`[DB] ${key} 값이 유효하지 않아 기본값(${defaultValue}ms)을 사용합니다.`);
        return defaultValue;
    }

    return Math.floor(parsed);
}

const DB_CONNECTION_TIMEOUT_MS = parseMsEnv("DB_CONNECTION_TIMEOUT_MS", 10_000);
const DB_QUERY_TIMEOUT_MS = parseMsEnv("DB_QUERY_TIMEOUT_MS", 10_000);
const DB_STATEMENT_TIMEOUT_MS = parseMsEnv("DB_STATEMENT_TIMEOUT_MS", 10_000);

if (!databaseUrl) {
    console.warn("[DB] DATABASE_URL 이 비어 있습니다. DB 기능이 정상 동작하지 않을 수 있습니다.");
}

const pool = new Pool({
    connectionString: databaseUrl,
    connectionTimeoutMillis: DB_CONNECTION_TIMEOUT_MS,
    query_timeout: DB_QUERY_TIMEOUT_MS,
    statement_timeout: DB_STATEMENT_TIMEOUT_MS,
});

pool.on("error", (err: Error) => {
    console.error("[DB] Unexpected pool error:", err);
});

export async function withTransaction<T>(runner: (client: PoolClient) => Promise<T>): Promise<T> {
    const client = await pool.connect();
    try {
        await client.query("BEGIN");
        const result = await runner(client);
        await client.query("COMMIT");
        return result;
    } catch (error) {
        await client.query("ROLLBACK").catch(() => {
            console.error("[DB] 트랜잭션 롤백에 실패했습니다.");
        });
        throw error;
    } finally {
        client.release();
    }
}

export async function initDB() {
    const client = await pool.connect();
    try {
        await client.query(`
            CREATE TABLE IF NOT EXISTS "PhoneNumber" (
                id SERIAL PRIMARY KEY,
                "guildId" TEXT NOT NULL,
                "userId" TEXT NOT NULL,
                username TEXT NOT NULL,
                number TEXT NOT NULL,
                "createdAt" TIMESTAMP DEFAULT NOW(),
                "updatedAt" TIMESTAMP DEFAULT NOW(),
                UNIQUE("guildId", "userId")
            );
        `);
        await client.query(`
            CREATE TABLE IF NOT EXISTS "InviteMessage" (
                id SERIAL PRIMARY KEY,
                "guildId" TEXT NOT NULL,
                "channelId" TEXT NOT NULL,
                "messageId" TEXT NOT NULL,
                "createdAt" TIMESTAMP DEFAULT NOW(),
                UNIQUE("guildId", "messageId")
            );
        `);
        await client.query(`
            CREATE TABLE IF NOT EXISTS "Birthday" (
                id SERIAL PRIMARY KEY,
                "guildId" TEXT NOT NULL,
                "userId" TEXT NOT NULL,
                username TEXT NOT NULL,
                month INT NOT NULL,
                day INT NOT NULL,
                "createdAt" TIMESTAMP DEFAULT NOW(),
                "updatedAt" TIMESTAMP DEFAULT NOW(),
                UNIQUE("guildId", "userId")
            );
        `);
        await client.query(`
            CREATE TABLE IF NOT EXISTS "Profile" (
                id SERIAL PRIMARY KEY,
                "guildId" TEXT NOT NULL,
                "userId" TEXT NOT NULL,
                username TEXT NOT NULL,
                month INT,
                day INT,
                phone TEXT,
                instagram TEXT,
                everytime TEXT,
                "createdAt" TIMESTAMP DEFAULT NOW(),
                "updatedAt" TIMESTAMP DEFAULT NOW(),
                UNIQUE("guildId", "userId")
            );
        `);
        await client.query(`
            CREATE TABLE IF NOT EXISTS "AttendanceUser" (
                id SERIAL PRIMARY KEY,
                "guildId" TEXT NOT NULL,
                "userId" TEXT NOT NULL,
                username TEXT NOT NULL,
                "totalSeconds" INT NOT NULL DEFAULT 0,
                "completedDays" INT NOT NULL DEFAULT 0,
                "tierKey" TEXT,
                "cappedAt" TIMESTAMP,
                "createdAt" TIMESTAMP DEFAULT NOW(),
                "updatedAt" TIMESTAMP DEFAULT NOW(),
                UNIQUE("guildId", "userId")
            );
        `);
        await client.query(`
            CREATE TABLE IF NOT EXISTS "AttendanceDaily" (
                id SERIAL PRIMARY KEY,
                "guildId" TEXT NOT NULL,
                "userId" TEXT NOT NULL,
                "localDate" DATE NOT NULL,
                "creditedSeconds" INT NOT NULL DEFAULT 0,
                "completedAt" TIMESTAMP,
                "createdAt" TIMESTAMP DEFAULT NOW(),
                "updatedAt" TIMESTAMP DEFAULT NOW(),
                UNIQUE("guildId", "userId", "localDate")
            );
        `);
        await client.query(`
            CREATE TABLE IF NOT EXISTS "AttendanceActiveSession" (
                id SERIAL PRIMARY KEY,
                "guildId" TEXT NOT NULL,
                "userId" TEXT NOT NULL,
                "channelId" TEXT NOT NULL,
                "startedAt" TIMESTAMP NOT NULL,
                "lastAccruedAt" TIMESTAMP NOT NULL,
                "createdAt" TIMESTAMP DEFAULT NOW(),
                "updatedAt" TIMESTAMP DEFAULT NOW(),
                UNIQUE("guildId", "userId")
            );
        `);
        await client.query(`
            CREATE INDEX IF NOT EXISTS "idx_attendance_user_guild_total"
            ON "AttendanceUser" ("guildId", "totalSeconds", "completedDays");
        `);
        await client.query(`
            CREATE INDEX IF NOT EXISTS "idx_attendance_daily_guild_date"
            ON "AttendanceDaily" ("guildId", "localDate");
        `);
        await client.query(`
            CREATE INDEX IF NOT EXISTS "idx_attendance_active_last_accrued"
            ON "AttendanceActiveSession" ("lastAccruedAt");
        `);

        // Migration: Remove hyphens from existing phone numbers in old table
        await client.query(`
            UPDATE "PhoneNumber"
            SET number = REPLACE(number, '-', '')
            WHERE number LIKE '%-%';
        `);

        // Migration: Move Birthday data to Profile
        await client.query(`
            INSERT INTO "Profile" ("guildId", "userId", username, month, day)
            SELECT "guildId", "userId", username, month, day FROM "Birthday"
            ON CONFLICT ("guildId", "userId") DO UPDATE 
            SET month = EXCLUDED.month, day = EXCLUDED.day;
        `);

        // Migration: Move PhoneNumber data to Profile
        await client.query(`
            INSERT INTO "Profile" ("guildId", "userId", username, phone)
            SELECT "guildId", "userId", username, number FROM "PhoneNumber"
            ON CONFLICT ("guildId", "userId") DO UPDATE 
            SET phone = EXCLUDED.phone;
        `);

        console.log("[DB] Tables initialized successfully.");
    } finally {
        client.release();
    }
}

export async function disconnectDB() {
    await pool.end();
    console.log("[DB] Pool disconnected.");
}

export default pool;
