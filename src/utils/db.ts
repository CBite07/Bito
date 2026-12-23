import { Pool, type PoolClient } from "pg";
import { getLogger } from "../infra/logger";
import { reportFatalError } from "../runtime/fatal";
import { loadEnv } from "./env";
import { PermanentConfigError } from "./errors";

const logger = getLogger("db");

let poolInstance: Pool | null = null;

export function getPool(): Pool {
    if (poolInstance) return poolInstance;
    const env = loadEnv();
    poolInstance = new Pool({
        connectionString: env.DATABASE_URL,
        connectionTimeoutMillis: env.DB_CONNECTION_TIMEOUT_MS,
        query_timeout: env.DB_QUERY_TIMEOUT_MS,
        statement_timeout: env.DB_STATEMENT_TIMEOUT_MS,
        application_name: "bito",
        max: env.DB_POOL_MAX,
        options: "-c timezone=UTC",
    });
    poolInstance.on("error", (error) => {
        reportFatalError(error, "PostgreSQL 유휴 연결 오류");
    });
    return poolInstance;
}

export async function withTransaction<T>(runner: (client: PoolClient) => Promise<T>): Promise<T> {
    const client = await getPool().connect();
    try {
        await client.query("BEGIN");
        const result = await runner(client);
        await client.query("COMMIT");
        return result;
    } catch (error) {
        await client.query("ROLLBACK").catch((rollbackError) => logger.error("트랜잭션 롤백 실패", { error: rollbackError }));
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
    "GuildRolePanelConfig",
    "UserNotificationPreference",
    "Course",
    "UserCourseSubscription",
    "Assignment",
    "AssignmentReminderDelivery",
    "ProactiveDmState",
    "CacheSnapshot",
] as const;

const REQUIRED_COLUMNS: Record<(typeof REQUIRED_TABLES)[number], readonly string[]> = {
    Profile: ["guildId", "userId", "username", "month", "day", "phone", "instagram", "everytime"],
    AttendanceUser: ["guildId", "userId", "username", "totalSeconds", "completedDays", "tierKey", "tierRoleId", "cappedAt"],
    AttendanceDaily: ["guildId", "userId", "localDate", "creditedSeconds", "completedAt"],
    AttendanceActiveSession: ["guildId", "userId", "channelId", "startedAt", "lastAccruedAt"],
    ManagedMessage: ["guildId", "kind", "channelId", "messageId"],
    NotificationDelivery: ["guildId", "kind", "localDate"],
    MaintenanceTask: ["key", "completedAt", "details"],
    GuildRolePanelConfig: ["guildId", "roleKey", "roleId", "label", "enabled"],
    UserNotificationPreference: ["guildId", "userId", "dmOptOut", "dmFailureCount", "assignmentLeadMinutes"],
    Course: ["id", "guildId", "ownerUserId", "kind", "name"],
    UserCourseSubscription: ["guildId", "userId", "courseId"],
    Assignment: ["id", "guildId", "userId", "courseName", "isElective", "title", "dueAt"],
    AssignmentReminderDelivery: ["assignmentId", "stageKey", "userId"],
    ProactiveDmState: ["guildId", "userId", "topic", "step", "promptCount", "dismissed"],
    CacheSnapshot: ["cacheKey", "payload", "fetchedAt"],
};

export async function initDB(): Promise<void> {
    const client = await getPool().connect();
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
        logger.info("연결 및 스키마 검증 완료");
    } finally {
        client.release();
    }
}

export async function pingDB(): Promise<number> {
    const startedAt = Date.now();
    await getPool().query("SELECT 1");
    return Date.now() - startedAt;
}

export async function disconnectDB(): Promise<void> {
    if (!poolInstance) return;
    const current = poolInstance;
    poolInstance = null;
    await current.end();
    logger.info("연결 풀 종료 완료");
}
