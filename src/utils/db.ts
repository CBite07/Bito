import "dotenv/config";
import { Pool, type PoolClient } from "pg";
import { reportFatalError } from "../runtime/fatal";
import { PermanentConfigError } from "./errors";

function parsePositiveInt(key: string, fallback: number): number {
    const parsed = Number(process.env[key]);
    return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : fallback;
}

const pool = new Pool({
    connectionString: process.env.DATABASE_URL,
    connectionTimeoutMillis: parsePositiveInt("DB_CONNECTION_TIMEOUT_MS", 10_000),
    query_timeout: parsePositiveInt("DB_QUERY_TIMEOUT_MS", 10_000),
    statement_timeout: parsePositiveInt("DB_STATEMENT_TIMEOUT_MS", 10_000),
    application_name: "bito",
    max: parsePositiveInt("DB_POOL_MAX", 10),
    options: "-c timezone=UTC",
});

pool.on("error", (error) => {
    reportFatalError(error, "PostgreSQL 유휴 연결 오류");
});

export async function withTransaction<T>(runner: (client: PoolClient) => Promise<T>): Promise<T> {
    const client = await pool.connect();
    try {
        await client.query("BEGIN");
        const result = await runner(client);
        await client.query("COMMIT");
        return result;
    } catch (error) {
        await client.query("ROLLBACK").catch((rollbackError) => console.error("[DB] 롤백 실패:", rollbackError));
        throw error;
    } finally {
        client.release();
    }
}

const REQUIRED_TABLES = [
    "Profile",
    "AttendanceUser",
    "AttendanceDaily",
    "AttendanceActiveSession",
    "ManagedMessage",
    "NotificationDelivery",
    "MaintenanceTask",
] as const;

const REQUIRED_COLUMNS: Record<(typeof REQUIRED_TABLES)[number], readonly string[]> = {
    Profile: ["guildId", "userId", "username", "month", "day", "phone", "instagram", "everytime"],
    AttendanceUser: ["guildId", "userId", "username", "totalSeconds", "completedDays", "tierKey", "tierRoleId", "cappedAt"],
    AttendanceDaily: ["guildId", "userId", "localDate", "creditedSeconds", "completedAt"],
    AttendanceActiveSession: ["guildId", "userId", "channelId", "startedAt", "lastAccruedAt"],
    ManagedMessage: ["guildId", "kind", "channelId", "messageId"],
    NotificationDelivery: ["guildId", "kind", "localDate"],
    MaintenanceTask: ["key", "completedAt", "details"],
};

export async function initDB(): Promise<void> {
    const client = await pool.connect();
    try {
        await client.query("SELECT 1");
        const result = await client.query<{ name: string; table_name: string | null }>(
            `SELECT name, to_regclass('public."' || name || '"')::text AS table_name
             FROM unnest($1::text[]) AS name`,
            [REQUIRED_TABLES],
        );
        const present = new Set(result.rows.filter((row) => row.table_name).map((row) => row.name));
        const missing = REQUIRED_TABLES.filter((table) => !present.has(table));
        if (missing.length > 0) {
            throw new PermanentConfigError(`DB 마이그레이션이 필요합니다. 누락 테이블: ${missing.join(", ")}`);
        }
        const columns = await client.query<{ table_name: string; column_name: string }>(
            `SELECT table_name, column_name
             FROM information_schema.columns
             WHERE table_schema = 'public' AND table_name = ANY($1::text[])`,
            [REQUIRED_TABLES],
        );
        const columnSet = new Set(columns.rows.map((row) => `${row.table_name}.${row.column_name}`));
        const missingColumns = Object.entries(REQUIRED_COLUMNS).flatMap(([table, required]) =>
            required.filter((column) => !columnSet.has(`${table}.${column}`)).map((column) => `${table}.${column}`),
        );
        if (missingColumns.length > 0) {
            throw new PermanentConfigError(`DB 마이그레이션이 필요합니다. 누락 열: ${missingColumns.join(", ")}`);
        }
        console.log("[DB] 연결 및 스키마 검증 완료");
    } finally {
        client.release();
    }
}

export async function pingDB(): Promise<number> {
    const startedAt = Date.now();
    await pool.query("SELECT 1");
    return Date.now() - startedAt;
}

export async function disconnectDB(): Promise<void> {
    await pool.end();
    console.log("[DB] 연결 풀 종료 완료");
}

export default pool;
