import { Client } from "discord.js";
import cron from "node-cron";
import { parseKoreanDate, updateAssignmentMessage } from "../commands/assignment";
import { createAssignment } from "../domains/assignment/repository";
import { enqueueAssignmentSheetSync } from "./assignmentSheetSync";
import { isGoogleSheetsSyncEnabled } from "../integrations/googleSheets/client";
import {
    readConfirmedPendingRows,
    markRowProcessed,
    markRowError,
} from "../integrations/googleSheets/assignmentSheet";
import { loadConfig } from "../utils/config";

let isRunning = false;

function getHomeGuildId(): string | null {
    return process.env.HOME_GUILD_ID?.trim() || process.env.DISCORD_GUILD_ID?.trim() || null;
}

async function pollSheetsInput(client: Client): Promise<void> {
    if (isRunning) {
        console.log("[SheetsInput] 이전 폴링이 아직 실행 중입니다. 건너뜁니다.");
        return;
    }

    isRunning = true;
    let processedCount = 0;

    try {
        const guildId = getHomeGuildId();
        if (!guildId) {
            console.warn("[SheetsInput] HOME_GUILD_ID 또는 DISCORD_GUILD_ID가 설정되지 않았습니다.");
            return;
        }

        const rows = await readConfirmedPendingRows();
        if (rows.length === 0) return;

        console.log(`[SheetsInput] 처리 대상 확정 행: ${rows.length}건`);

        for (const row of rows) {
            // 1) 과목 검증
            if (!row.subject) {
                console.warn(`[SheetsInput] row ${row.rowNumber}: 과목 없음 — 스킵`);
                await markRowError(row.rowNumber, "과목 없음").catch(() => {});
                continue;
            }

            // 2) 마감일 파싱
            const deadline = parseKoreanDate(row.deadline);
            if (!deadline) {
                console.warn(`[SheetsInput] row ${row.rowNumber}: 날짜 파싱 실패 (${row.deadline}) — 스킵`);
                await markRowError(row.rowNumber, "날짜 형식 확인").catch(() => {});
                continue;
            }

            // 3) 지난 날짜 확인
            if (deadline.getTime() <= Date.now()) {
                console.warn(`[SheetsInput] row ${row.rowNumber}: 이미 지난 날짜 (${deadline.toISOString()}) — 스킵`);
                await markRowError(row.rowNumber, "이미 지난 날짜").catch(() => {});
                continue;
            }

            // 4) DB에 과제 생성
            try {
                const assignmentId = await createAssignment({
                    guildId,
                    title: row.subject,
                    description: row.description,
                    suppliesDesc: row.supplies,
                    deadline,
                });

                // 5) 처리 완료 마킹
                await markRowProcessed(row.rowNumber, assignmentId).catch((err) => {
                    console.error(`[SheetsInput] row ${row.rowNumber}: F열 마킹 실패:`, err);
                });

                // 6) Sheets 아웃박스에 동기화 enqueue
                enqueueAssignmentSheetSync({ guildId, assignmentId, action: "UPSERT" });

                processedCount++;
                console.log(`[SheetsInput] row ${row.rowNumber}: 과제 등록 완료 (id=${assignmentId}, title=${row.subject})`);
            } catch (err) {
                console.error(`[SheetsInput] row ${row.rowNumber}: 과제 생성 실패:`, err);
                await markRowError(row.rowNumber, "서버 오류").catch(() => {});
            }
        }

        // 7) 하나라도 처리됐으면 Discord 메시지 갱신 (announce=true)
        if (processedCount > 0) {
            await updateAssignmentMessage(client, guildId, true).catch((err) => {
                console.error("[SheetsInput] Discord 메시지 갱신 실패:", err);
            });
            console.log(`[SheetsInput] 폴링 완료: ${processedCount}건 등록, Discord 메시지 갱신됨`);
        }
    } catch (err) {
        console.error("[SheetsInput] 폴링 중 예상치 못한 오류:", err);
    } finally {
        isRunning = false;
    }
}

export function startSheetsInputScheduler(client: Client): void {
    if (!isGoogleSheetsSyncEnabled()) {
        console.log("[SheetsInput] Google Sheets 동기화 비활성화 상태입니다. 스케줄러를 건너뜁니다.");
        return;
    }

    const worksheetName = loadConfig().assignment?.sheets?.worksheetName;
    if (!worksheetName) {
        console.warn("[SheetsInput] assignment.sheets.worksheetName 설정이 없어 스케줄러를 건너뜁니다.");
        return;
    }

    // 매 5분마다 실행
    cron.schedule("*/5 * * * *", () => {
        void pollSheetsInput(client);
    });

    console.log("[SheetsInput] 확정 체크박스 폴링 스케줄러 시작 (매 5분)");

    // 시작 즉시 1회 실행
    void pollSheetsInput(client);
}
