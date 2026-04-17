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

type Queryable = Pick<Pool, "query"> | Pick<PoolClient, "query">;

pool.on("error", (err: Error) => {
    console.error("[DB] Unexpected pool error:", err);
});

export async function syncAssignmentSequence(db: Queryable = pool) {
    await db.query(`
        SELECT setval(
            pg_get_serial_sequence('"Assignment"', 'id'),
            COALESCE((SELECT MAX(id) FROM "Assignment"), 1),
            EXISTS (SELECT 1 FROM "Assignment")
        );
    `);
}

export async function hasAssignmentSchema(db: Queryable = pool): Promise<boolean> {
    const result = await db.query<{ exists: boolean }>(`
        SELECT to_regclass('"Assignment"') IS NOT NULL AS exists;
    `);

    return !!result.rows[0]?.exists;
}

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

        // Assignment 계열 스키마는 Drizzle schema/migration을 단일 소스로 관리합니다.
        const assignmentSchemaReady = await hasAssignmentSchema(client);
        if (assignmentSchemaReady) {
            await syncAssignmentSequence(client);
        } else {
            console.warn("[DB] Assignment 스키마가 없습니다. `pnpm db:push` 또는 `pnpm db:migrate`를 먼저 실행해주세요.");
        }

        // Sheets 동기화 아웃박스 테이블 (4단계 — 재시작 시 자동 생성)
        await client.query(`
            CREATE TABLE IF NOT EXISTS "assignment_sheet_outbox" (
                id              SERIAL PRIMARY KEY,
                assignment_id   INTEGER NOT NULL,
                guild_id        TEXT NOT NULL,
                action          TEXT NOT NULL CHECK (action IN ('UPSERT', 'DELETE')),
                status          TEXT NOT NULL DEFAULT 'PENDING'
                                CHECK (status IN ('PENDING', 'PROCESSING', 'DONE', 'DEAD')),
                attempts        INTEGER NOT NULL DEFAULT 0,
                error_message   TEXT,
                created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
                next_run_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
                idempotency_key TEXT NOT NULL UNIQUE
            );
        `);
        await client.query(`
            CREATE INDEX IF NOT EXISTS idx_outbox_status_next_run
                ON "assignment_sheet_outbox" (status, next_run_at)
                WHERE status IN ('PENDING', 'PROCESSING');
        `);

        // 재시작 시 PROCESSING 상태로 stuck된 레코드를 PENDING으로 복구 (4단계)
        const recovered = await client.query(`
            UPDATE "assignment_sheet_outbox"
            SET status = 'PENDING', next_run_at = NOW()
            WHERE status = 'PROCESSING'
              AND created_at < NOW() - INTERVAL '10 minutes'
            RETURNING id;
        `);
        if (recovered.rowCount && recovered.rowCount > 0) {
            console.log(`[DB] Sheets 아웃박스: PROCESSING stuck 레코드 ${recovered.rowCount}건을 PENDING으로 복구했습니다.`);
        }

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
