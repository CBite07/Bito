/**
 * assignmentSheetSync.ts
 *
 * 4단계 전면 재설계:
 * - PostgreSQL LISTEN/NOTIFY 기반 즉시 처리 (폴링 폴백 포함)
 * - spreadsheets.values.batchUpdate / spreadsheets.batchUpdate 로 Rate Limit 대응
 * - Fail-fast Dead-letter: 영구 실패(403/404/400/401) 즉시 Dead-letter 처리
 * - drainAndStop: Graceful shutdown 시 in-flight batchFlush 완료 대기 (Feedback 4)
 * - WorkerState.activeFlushPromise: shutdown이 완료를 기다릴 수 있게 추적
 */

import { Client as PgClient } from "pg";
import {
    enqueueOutbox,
    notifySheetSync,
    fetchAndLockPendingBatch,
    markOutboxDone,
    markOutboxRetry,
    markOutboxDead,
    countDeadOutbox,
    type OutboxAction,
    type OutboxRecord,
} from "../domains/assignment/repository";
import { findAssignmentById } from "../domains/assignment/repository";
import { batchUpsertToSheet, batchDeleteFromSheet } from "../integrations/googleSheets/assignmentSheet";
import { isGoogleSheetsSyncEnabled } from "../integrations/googleSheets/client";
import { loadConfig } from "../utils/config";

// ─────────────────────────────────────────────
// 에러 분류 (Feedback 5: Fail-fast Dead-letter)
// ─────────────────────────────────────────────

/**
 * Sheets API 영구 실패 여부 판별
 * HTTP 400/401/403/404 → 재시도해도 성공 불가 → 즉시 Dead-letter
 */
function isPermanentSheetsFailure(error: unknown): boolean {
    if (!error || typeof error !== "object") return false;
    const err = error as { code?: number; status?: number; errors?: Array<{ domain?: string }> };
    const status = err.status ?? err.code;
    return status === 400 || status === 401 || status === 403 || status === 404;
}

/**
 * Discord API 영구 실패 여부 판별
 * 10003/10008/10062/50001/50013 → 재시도해도 성공 불가 → 즉시 Dead-letter
 */
function isPermanentDiscordFailure(error: unknown): boolean {
    if (!error || typeof error !== "object") return false;
    const err = error as { code?: number; name?: string };
    if (err.name !== "DiscordAPIError") return false;
    const permanentCodes = [10003, 10008, 10062, 50001, 50013];
    return typeof err.code === "number" && permanentCodes.includes(err.code);
}

function isPermanentFailure(error: unknown): boolean {
    return isPermanentSheetsFailure(error) || isPermanentDiscordFailure(error);
}

/** Rate Limit(429) 응답인지 판별 */
function isRateLimitError(error: unknown): boolean {
    if (!error || typeof error !== "object") return false;
    const err = error as { code?: number; status?: number };
    const status = err.status ?? err.code;
    return status === 429;
}

/** Rate Limit 응답의 Retry-After 값(ms) 파싱 */
function parseRetryAfterMs(error: unknown, fallbackMs: number): number {
    if (!error || typeof error !== "object") return fallbackMs;
    const err = error as { retryAfter?: number; headers?: Record<string, string> };

    // googleapis HttpError
    if (typeof err.retryAfter === "number") return err.retryAfter * 1000;

    // 헤더에서 파싱
    const retryAfterHeader = err.headers?.["retry-after"];
    if (retryAfterHeader) {
        const parsed = parseInt(retryAfterHeader, 10);
        if (!isNaN(parsed)) return parsed * 1000;
    }

    return fallbackMs;
}

// ─────────────────────────────────────────────
// 워커 설정
// ─────────────────────────────────────────────

type SyncOptions = {
    batchFlushIntervalMs: number;
    maxBatchSize: number;
    maxRetries: number;
    retryBaseDelayMs: number;
    rateLimitBackoffMs: number;
    useListenNotify: boolean;
    pollingFallbackIntervalMs: number;
};

const MAX_RETRY_DELAY_MS = 5 * 60 * 1000;
const DEAD_LETTER_CHECK_INTERVAL_MS = 60 * 60 * 1000; // 1시간마다 dead-letter 체크
const DEAD_LETTER_ALERT_THRESHOLD = 10;
const LISTEN_RECONNECT_BASE_DELAY_MS = 2_000;
const LISTEN_MAX_RECONNECT_ATTEMPTS = 8;

function toPositiveInt(raw: unknown, fallback: number): number {
    if (typeof raw !== "number" || !Number.isFinite(raw) || raw <= 0) return fallback;
    return Math.floor(raw);
}

function getSyncOptions(): SyncOptions {
    const syncConfig = loadConfig().assignment?.sheets;
    return {
        batchFlushIntervalMs: toPositiveInt(syncConfig?.batchFlushIntervalMs, 3_000),
        maxBatchSize: toPositiveInt(syncConfig?.maxBatchSize, 50),
        maxRetries: toPositiveInt(syncConfig?.maxRetries, 5),
        retryBaseDelayMs: toPositiveInt(syncConfig?.retryBaseDelayMs, 10_000),
        rateLimitBackoffMs: toPositiveInt(syncConfig?.rateLimitBackoffMs, 60_000),
        useListenNotify: (syncConfig as { useListenNotify?: boolean } | undefined)?.useListenNotify !== false,
        pollingFallbackIntervalMs: toPositiveInt(syncConfig?.workerIntervalMs, 30_000),
    };
}

function computeRetryDelay(attempts: number, baseMs: number): number {
    return Math.min(baseMs * Math.pow(2, Math.max(0, attempts - 1)), MAX_RETRY_DELAY_MS);
}

// ─────────────────────────────────────────────
// 워커 상태 (싱글톤)
// ─────────────────────────────────────────────

interface WorkerState {
    // 폴링 타이머
    pollingTimer: NodeJS.Timeout | null;
    // dead-letter 모니터링 타이머
    deadLetterTimer: NodeJS.Timeout | null;
    // 현재 실행 중인 batchFlush Promise (drainAndStop에서 대기)
    activeFlushPromise: Promise<void> | null;
    // 워커 동작 중 여부 (false 시 새 batchFlush 시작 안 함)
    isRunning: boolean;
    // batchFlush 실행 중 NOTIFY 도착 시 완료 후 재실행 플래그
    pendingFlushRequested: boolean;
    // LISTEN 전용 pg.Client
    listenClient: PgClient | null;
    // LISTEN 모드 활성화 여부
    isListenMode: boolean;
    // 재연결 타이머
    reconnectTimer: NodeJS.Timeout | null;
    // 재연결 시도 횟수
    reconnectAttempts: number;
}

const workerState: WorkerState = {
    pollingTimer: null,
    deadLetterTimer: null,
    activeFlushPromise: null,
    isRunning: false,
    pendingFlushRequested: false,
    listenClient: null,
    isListenMode: false,
    reconnectTimer: null,
    reconnectAttempts: 0,
};

// ─────────────────────────────────────────────
// LISTEN/NOTIFY 관리
// ─────────────────────────────────────────────

async function connectListenClient(): Promise<void> {
    if (!process.env.DATABASE_URL) {
        console.warn("[AssignmentSheetSync] DATABASE_URL이 없어 LISTEN 모드를 건너뜁니다.");
        return;
    }

    const client = new PgClient({ connectionString: process.env.DATABASE_URL });

    client.on("error", (err) => {
        console.error("[AssignmentSheetSync] LISTEN 클라이언트 오류:", err.message);
        workerState.isListenMode = false;
        workerState.listenClient = null;
        scheduleListenReconnect();
    });

    client.on("end", () => {
        if (!workerState.isRunning) return; // 정상 종료
        console.warn("[AssignmentSheetSync] LISTEN 연결이 끊어졌습니다. 재연결을 시도합니다.");
        workerState.isListenMode = false;
        workerState.listenClient = null;
        scheduleListenReconnect();
    });

    try {
        await client.connect();
        await client.query("LISTEN assignment_sheet_sync");

        client.on("notification", () => {
            if (!workerState.isRunning) return;
            triggerBatchFlush();
        });

        workerState.listenClient = client;
        workerState.isListenMode = true;
        workerState.reconnectAttempts = 0;
        console.log("[AssignmentSheetSync] LISTEN 모드 활성화 — pg_notify로 즉시 반응합니다.");
    } catch (err) {
        console.error("[AssignmentSheetSync] LISTEN 연결 실패:", (err as Error).message);
        await client.end().catch(() => undefined);
        scheduleListenReconnect();
    }
}

function scheduleListenReconnect(): void {
    if (!workerState.isRunning) return;
    if (workerState.reconnectTimer) return;

    if (workerState.reconnectAttempts >= LISTEN_MAX_RECONNECT_ATTEMPTS) {
        console.error(
            `[AssignmentSheetSync] LISTEN 재연결 ${LISTEN_MAX_RECONNECT_ATTEMPTS}회 실패.` +
            " 폴링 모드로 계속 운영합니다.",
        );
        startPollingFallback();
        return;
    }

    const delay =
        LISTEN_RECONNECT_BASE_DELAY_MS * Math.pow(2, workerState.reconnectAttempts);
    workerState.reconnectAttempts++;

    workerState.reconnectTimer = setTimeout(() => {
        workerState.reconnectTimer = null;
        if (!workerState.isRunning) return;
        void connectListenClient();
    }, delay);
    workerState.reconnectTimer.unref?.();

    console.warn(
        `[AssignmentSheetSync] LISTEN 재연결 시도 #${workerState.reconnectAttempts} (${delay}ms 후)`,
    );
}

async function destroyListenClient(): Promise<void> {
    if (workerState.reconnectTimer) {
        clearTimeout(workerState.reconnectTimer);
        workerState.reconnectTimer = null;
    }
    if (workerState.listenClient) {
        const c = workerState.listenClient;
        workerState.listenClient = null;
        workerState.isListenMode = false;
        await c.end().catch(() => undefined);
    }
}

// ─────────────────────────────────────────────
// 폴링 폴백 (LISTEN 실패 시)
// ─────────────────────────────────────────────

function startPollingFallback(): void {
    if (workerState.pollingTimer) return; // 이미 실행 중

    const options = getSyncOptions();
    workerState.pollingTimer = setInterval(() => {
        if (!workerState.isRunning) return;
        triggerBatchFlush();
    }, options.pollingFallbackIntervalMs);
    workerState.pollingTimer.unref?.();

    console.log(
        `[AssignmentSheetSync] 폴링 폴백 모드 시작 (interval=${options.pollingFallbackIntervalMs}ms)`,
    );
}

// ─────────────────────────────────────────────
// batchFlush 핵심 로직
// ─────────────────────────────────────────────

function triggerBatchFlush(): void {
    if (!workerState.isRunning) return;

    if (workerState.activeFlushPromise !== null) {
        // 이미 실행 중 — 완료 후 재실행 플래그 설정
        workerState.pendingFlushRequested = true;
        return;
    }

    const flushPromise = batchFlush()
        .catch((err: unknown) => {
            console.error("[AssignmentSheetSync] batchFlush 치명적 오류:", err);
        })
        .finally(() => {
            workerState.activeFlushPromise = null;
            // 실행 중 NOTIFY가 도착했으면 즉시 재실행
            if (workerState.pendingFlushRequested && workerState.isRunning) {
                workerState.pendingFlushRequested = false;
                triggerBatchFlush();
            }
        });

    workerState.activeFlushPromise = flushPromise;
}

async function batchFlush(): Promise<void> {
    if (!isGoogleSheetsSyncEnabled()) return;

    const options = getSyncOptions();

    // PENDING 레코드를 원자적으로 가져와 PROCESSING으로 잠금
    const records = await fetchAndLockPendingBatch(options.maxBatchSize);
    if (records.length === 0) return;

    console.log(`[AssignmentSheetSync] batchFlush 시작: ${records.length}건 처리`);

    // DELETE 먼저, UPSERT 나중 (행 번호 shift 방지)
    const deleteRecords = records.filter((r) => r.action === "DELETE");
    const upsertRecords = records.filter((r) => r.action === "UPSERT");

    // DELETE 배치 처리
    if (deleteRecords.length > 0) {
        await processDeleteBatch(deleteRecords, options);
    }

    // UPSERT 배치 처리
    if (upsertRecords.length > 0) {
        await processUpsertBatch(upsertRecords, options);
    }
}

async function processDeleteBatch(
    records: OutboxRecord[],
    options: SyncOptions,
): Promise<void> {
    try {
        const assignmentIds = records.map((r) => r.assignment_id);
        await batchDeleteFromSheet(assignmentIds);

        // 성공 — DONE 처리
        await markOutboxDone(records.map((r) => r.id));
        console.log(`[AssignmentSheetSync] DELETE 배치 완료: ${records.length}건`);
    } catch (err) {
        await handleBatchError(records, err, options);
    }
}

async function processUpsertBatch(
    records: OutboxRecord[],
    options: SyncOptions,
): Promise<void> {
    // UPSERT는 DB에서 최신 데이터를 조회해야 함
    const payloads = [];
    const notFoundIds: number[] = [];

    for (const record of records) {
        const assignment = await findAssignmentById(record.guild_id, record.assignment_id);
        if (!assignment) {
            // 이미 삭제된 과제 → 시트에서도 삭제
            notFoundIds.push(record.assignment_id);
            continue;
        }
        payloads.push({
            assignmentId: assignment.id,
            title: assignment.title,
            description: assignment.description,
            suppliesDesc: assignment.suppliesDesc,
            deadline: assignment.deadline,
        });
    }

    // 삭제된 과제의 시트 행 정리
    if (notFoundIds.length > 0) {
        try {
            await batchDeleteFromSheet(notFoundIds);
        } catch (err) {
            console.warn("[AssignmentSheetSync] 삭제된 과제 시트 정리 중 오류:", err);
        }
    }

    if (payloads.length === 0) {
        await markOutboxDone(records.map((r) => r.id));
        return;
    }

    try {
        await batchUpsertToSheet(payloads);
        await markOutboxDone(records.map((r) => r.id));
        console.log(`[AssignmentSheetSync] UPSERT 배치 완료: ${payloads.length}건`);
    } catch (err) {
        await handleBatchError(records, err, options);
    }
}

async function handleBatchError(
    records: OutboxRecord[],
    error: unknown,
    options: SyncOptions,
): Promise<void> {
    const errorMessage =
        error instanceof Error ? error.message : String(error);

    // Rate Limit 처리 (배치 전체를 지연 재시도)
    if (isRateLimitError(error)) {
        const backoffMs = parseRetryAfterMs(error, options.rateLimitBackoffMs);
        const nextRunAt = new Date(Date.now() + backoffMs);
        console.warn(
            `[AssignmentSheetSync] Rate Limit(429) — ${backoffMs}ms 후 배치 재시도합니다.`,
        );
        for (const record of records) {
            await markOutboxRetry(
                record.id,
                record.attempts + 1,
                nextRunAt,
                `Rate Limit: ${errorMessage}`,
            );
        }
        return;
    }

    // 영구 실패 (Fail-fast Dead-letter) — Feedback 5
    if (isPermanentFailure(error)) {
        console.error(
            `[DeadLetter] 영구 실패로 즉시 Dead-letter 처리:`,
            { count: records.length, error: errorMessage },
        );
        for (const record of records) {
            await markOutboxDead(record.id, `영구 실패: ${errorMessage}`);
        }
        return;
    }

    // 일시 실패 — 지수 백오프 재시도
    for (const record of records) {
        const nextAttempts = record.attempts + 1;
        if (nextAttempts >= options.maxRetries) {
            console.error(
                `[DeadLetter] 재시도 한계 초과 — Dead-letter 처리:`,
                { assignmentId: record.assignment_id, attempts: nextAttempts },
            );
            await markOutboxDead(
                record.id,
                `재시도 한계 초과 (maxRetries=${options.maxRetries}): ${errorMessage}`,
            );
        } else {
            const retryDelay = computeRetryDelay(nextAttempts, options.retryBaseDelayMs);
            const nextRunAt = new Date(Date.now() + retryDelay);
            console.warn(
                `[AssignmentSheetSync] 일시 실패 재시도 예약: assignmentId=${record.assignment_id},` +
                ` attempt=${nextAttempts}, nextRunAt=${nextRunAt.toISOString()}`,
            );
            await markOutboxRetry(record.id, nextAttempts, nextRunAt, errorMessage);
        }
    }
}

// ─────────────────────────────────────────────
// Dead-letter 모니터링
// ─────────────────────────────────────────────

async function checkDeadLetterQueue(): Promise<void> {
    try {
        const count = await countDeadOutbox();
        if (count === 0) return;

        if (count >= DEAD_LETTER_ALERT_THRESHOLD) {
            console.error(
                `[ALERT] Sheets 동기화 dead-letter 큐에 ${count}건이 쌓였습니다.` +
                " assignment_sheet_outbox 테이블을 확인하세요.",
            );
        } else {
            console.warn(`[AssignmentSheetSync] dead-letter 현황: ${count}건`);
        }
    } catch (err) {
        console.error("[AssignmentSheetSync] dead-letter 체크 오류:", err);
    }
}

// ─────────────────────────────────────────────
// 공개 API
// ─────────────────────────────────────────────

/**
 * 과제 Sheets 동기화 작업을 아웃박스에 enqueue합니다.
 * 기존 callers와의 호환성을 위해 void를 반환합니다 (내부에서 비동기 처리).
 */
export function enqueueAssignmentSheetSync(input: {
    guildId: string;
    assignmentId: number;
    action: OutboxAction;
}): void {
    if (!isGoogleSheetsSyncEnabled()) return;
    if (!Number.isFinite(input.assignmentId) || input.assignmentId <= 0) return;

    // 아웃박스 INSERT + pg_notify (fire-and-forget, 오류 로깅)
    enqueueOutbox({
        assignmentId: input.assignmentId,
        guildId: input.guildId,
        action: input.action,
    })
        .then(() =>
            notifySheetSync(String(input.assignmentId)).catch((err) => {
                console.warn("[AssignmentSheetSync] pg_notify 실패 (무시):", err);
            }),
        )
        .catch((err) => {
            console.error("[AssignmentSheetSync] outbox enqueue 실패:", err);
        });
}

/**
 * 동기화 워커를 시작합니다.
 * Google Sheets 동기화가 활성화된 경우에만 동작합니다.
 */
export function startAssignmentSheetSyncWorker(): void {
    if (workerState.isRunning) return;

    if (!isGoogleSheetsSyncEnabled()) {
        console.log("[AssignmentSheetSync] Google Sheets 동기화 비활성화 상태입니다.");
        console.log("[AssignmentSheetSync] 활성화하려면 환경변수 GOOGLE_SHEETS_ENABLED=true 또는 config.yaml의 assignment.sheets.enabled: true 설정이 필요합니다.");
        return;
    }

    // 누락된 환경변수 항목별 진단
    const missing: string[] = [];
    if (!process.env.GOOGLE_SHEETS_SPREADSHEET_ID?.trim()) missing.push("GOOGLE_SHEETS_SPREADSHEET_ID");
    if (!process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL?.trim()) missing.push("GOOGLE_SERVICE_ACCOUNT_EMAIL");
    if (!process.env.GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY?.trim()) missing.push("GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY");

    const worksheetName =
        loadConfig().assignment?.sheets?.worksheetName?.trim() ||
        process.env.GOOGLE_SHEETS_SHEET_NAME?.trim();
    if (!worksheetName) missing.push("GOOGLE_SHEETS_SHEET_NAME (또는 config.yaml assignment.sheets.worksheetName)");

    if (missing.length > 0) {
        console.warn("[AssignmentSheetSync] Google Sheets 동기화가 활성화되어 있으나 다음 설정이 누락되어 컨텍스트를 초기화할 수 없습니다:");
        for (const item of missing) {
            console.warn(`  ✗ ${item}`);
        }
        console.warn("[AssignmentSheetSync] 위 항목을 .env 또는 config.yaml에 추가해주세요.");
    }

    workerState.isRunning = true;

    const options = getSyncOptions();

    // LISTEN/NOTIFY 모드 시도
    if (options.useListenNotify) {
        void connectListenClient();
    } else {
        // LISTEN 비활성화 — 폴링 전용 모드
        startPollingFallback();
    }

    // Dead-letter 모니터링 (1시간 주기)
    workerState.deadLetterTimer = setInterval(() => {
        void checkDeadLetterQueue();
    }, DEAD_LETTER_CHECK_INTERVAL_MS);
    workerState.deadLetterTimer.unref?.();

    // 시작 시 즉시 pending 레코드 처리
    triggerBatchFlush();

    console.log(
        `[AssignmentSheetSync] 워커 시작 (mode=${options.useListenNotify ? "LISTEN/NOTIFY" : "polling"})`,
    );
}

/**
 * 워커를 중지합니다.
 * in-flight batchFlush가 완료될 때까지 최대 timeoutMs 대기합니다. (Feedback 4)
 */
export async function drainAssignmentSheetSyncWorker(timeoutMs: number): Promise<void> {
    if (!workerState.isRunning) return;

    workerState.isRunning = false;

    // 폴링 타이머 해제
    if (workerState.pollingTimer) {
        clearInterval(workerState.pollingTimer);
        workerState.pollingTimer = null;
    }

    // dead-letter 타이머 해제
    if (workerState.deadLetterTimer) {
        clearInterval(workerState.deadLetterTimer);
        workerState.deadLetterTimer = null;
    }

    // in-flight batchFlush 완료 대기 (Feedback 4)
    if (workerState.activeFlushPromise !== null) {
        const timeoutPromise = new Promise<void>((resolve) => {
            const t = setTimeout(resolve, timeoutMs);
            if (typeof t === "object" && t !== null && "unref" in t) t.unref();
        });

        await Promise.race([workerState.activeFlushPromise, timeoutPromise]);

        if (workerState.activeFlushPromise !== null) {
            console.warn(
                `[AssignmentSheetSync] drainAndStop: in-flight task가 ${timeoutMs}ms 내 완료되지 않아 강제 종료합니다.`,
            );
        }
    }

    // LISTEN 클라이언트 종료
    await destroyListenClient();

    console.log("[AssignmentSheetSync] 워커 종료 완료");
}

/**
 * 하위 호환성을 위한 동기 종료 함수 (즉시 중지, drain 없음).
 * 가능하면 drainAssignmentSheetSyncWorker를 사용하세요.
 */
export function stopAssignmentSheetSyncWorker(): void {
    workerState.isRunning = false;

    if (workerState.pollingTimer) {
        clearInterval(workerState.pollingTimer);
        workerState.pollingTimer = null;
    }
    if (workerState.deadLetterTimer) {
        clearInterval(workerState.deadLetterTimer);
        workerState.deadLetterTimer = null;
    }

    void destroyListenClient();
    console.log("[AssignmentSheetSync] 워커 즉시 종료 (drain 없음)");
}
