import { sheets_v4 } from "googleapis";
import { getGoogleSheetsContext } from "./client";

const FIRST_DATA_ROW_NUMBER = 2;

type AssignmentSheetPayload = {
    assignmentId: number;
    title: string;
    description: string | null;
    suppliesDesc: string | null;
    deadline: Date | string;
};

type AssignmentRowLookup = {
    rowNumber: number;
    dataRowCount: number;
};

type SheetMetadata = {
    sheetId: number;
};

const sheetMetadataCache = new Map<string, SheetMetadata>();

function makeMetadataCacheKey(spreadsheetId: string, sheetName: string): string {
    return `${spreadsheetId}::${sheetName}`;
}

function toKstDisplay(deadline: Date | string): string {
    const date = new Date(deadline);
    if (Number.isNaN(date.getTime())) {
        return "";
    }

    const parts = new Intl.DateTimeFormat("ko-KR", {
        timeZone: "Asia/Seoul",
        year: "numeric",
        month: "numeric",
        day: "numeric",
        hour: "2-digit",
        minute: "2-digit",
        hour12: false,
    }).formatToParts(date);

    const map = new Map(parts.map((part) => [part.type, part.value]));
    const year = map.get("year") ?? "";
    const month = map.get("month") ?? "";
    const day = map.get("day") ?? "";
    const hour = map.get("hour") ?? "00";
    const minute = map.get("minute") ?? "00";

    return `${year}. ${month}. ${day} ${hour}:${minute}`;
}

function buildRowValues(payload: AssignmentSheetPayload): string[] {
    return [
        payload.title,
        payload.description ?? "",
        payload.suppliesDesc ?? "",
        toKstDisplay(payload.deadline),
        String(payload.assignmentId),
    ];
}

function normalizeCell(value: unknown): string {
    return typeof value === "string" ? value.trim() : "";
}

function countDataRows(rows: string[][]): number {
    return rows.filter((row) => row.some((cell) => normalizeCell(cell) !== "")).length;
}

async function getSheetMetadata(context: {
    sheets: sheets_v4.Sheets;
    spreadsheetId: string;
    sheetName: string;
}): Promise<SheetMetadata> {
    const cacheKey = makeMetadataCacheKey(context.spreadsheetId, context.sheetName);
    const cached = sheetMetadataCache.get(cacheKey);
    if (cached) {
        return cached;
    }

    const response = await context.sheets.spreadsheets.get({
        spreadsheetId: context.spreadsheetId,
        includeGridData: false,
        fields: "sheets(properties(sheetId,title))",
    });

    const targetSheet = response.data.sheets?.find(
        (sheet) => sheet.properties?.title === context.sheetName,
    );

    const sheetId = targetSheet?.properties?.sheetId;
    if (typeof sheetId !== "number") {
        throw new Error(`[Sheets] 워크시트 '${context.sheetName}'를 찾을 수 없습니다.`);
    }

    const metadata = { sheetId };
    sheetMetadataCache.set(cacheKey, metadata);
    return metadata;
}

async function readAssignmentRows(context: {
    sheets: sheets_v4.Sheets;
    spreadsheetId: string;
    sheetName: string;
}): Promise<string[][]> {
    const response = await context.sheets.spreadsheets.values.get({
        spreadsheetId: context.spreadsheetId,
        range: `${context.sheetName}!A${FIRST_DATA_ROW_NUMBER}:E`,
        majorDimension: "ROWS",
    });

    return (response.data.values ?? []).map((row) => row.map((cell) => String(cell)));
}

async function findAssignmentRow(assignmentId: number): Promise<AssignmentRowLookup | null> {
    const context = getGoogleSheetsContext();
    if (!context) {
        return null;
    }

    const rows = await readAssignmentRows(context);
    const assignmentIdText = String(assignmentId);
    const dataRowCount = countDataRows(rows);

    for (let index = 0; index < rows.length; index += 1) {
        const current = rows[index] ?? [];
        const currentAssignmentId = normalizeCell(current[4]);
        if (currentAssignmentId !== assignmentIdText) {
            continue;
        }

        return {
            rowNumber: FIRST_DATA_ROW_NUMBER + index,
            dataRowCount,
        };
    }

    return null;
}

async function insertFormattedEmptyRowBeforeDelete(context: {
    sheets: sheets_v4.Sheets;
    spreadsheetId: string;
    sheetName: string;
}, targetRowNumber: number): Promise<void> {
    const metadata = await getSheetMetadata(context);

    // targetRowNumber 아래에 빈 행을 먼저 추가해 기존 서식을 보존합니다.
    await context.sheets.spreadsheets.batchUpdate({
        spreadsheetId: context.spreadsheetId,
        requestBody: {
            requests: [
                {
                    insertDimension: {
                        range: {
                            sheetId: metadata.sheetId,
                            dimension: "ROWS",
                            startIndex: targetRowNumber,
                            endIndex: targetRowNumber + 1,
                        },
                        inheritFromBefore: true,
                    },
                },
            ],
        },
    });
}

async function deleteRowByNumber(context: {
    sheets: sheets_v4.Sheets;
    spreadsheetId: string;
    sheetName: string;
}, rowNumber: number): Promise<void> {
    const metadata = await getSheetMetadata(context);

    await context.sheets.spreadsheets.batchUpdate({
        spreadsheetId: context.spreadsheetId,
        requestBody: {
            requests: [
                {
                    deleteDimension: {
                        range: {
                            sheetId: metadata.sheetId,
                            dimension: "ROWS",
                            startIndex: rowNumber - 1,
                            endIndex: rowNumber,
                        },
                    },
                },
            ],
        },
    });
}

async function safeDeleteRow(assignmentId: number, rowNumber: number, dataRowCount: number): Promise<void> {
    const context = getGoogleSheetsContext();
    if (!context) {
        return;
    }

    if (dataRowCount <= 1) {
        await insertFormattedEmptyRowBeforeDelete(context, rowNumber);
    }

    await deleteRowByNumber(context, rowNumber);
    console.log(`[AssignmentSheet] assignmentId=${assignmentId} 행 삭제 완료 (row=${rowNumber})`);
}

export async function upsertAssignmentToSheet(payload: AssignmentSheetPayload): Promise<void> {
    const context = getGoogleSheetsContext();
    if (!context) {
        return;
    }

    const values = [buildRowValues(payload)];
    const lookup = await findAssignmentRow(payload.assignmentId);

    if (lookup) {
        await context.sheets.spreadsheets.values.update({
            spreadsheetId: context.spreadsheetId,
            range: `${context.sheetName}!A${lookup.rowNumber}:E${lookup.rowNumber}`,
            valueInputOption: "USER_ENTERED",
            requestBody: { values },
        });
        return;
    }

    await context.sheets.spreadsheets.values.append({
        spreadsheetId: context.spreadsheetId,
        range: `${context.sheetName}!A:E`,
        valueInputOption: "USER_ENTERED",
        insertDataOption: "INSERT_ROWS",
        requestBody: { values },
    });
}

export async function deleteAssignmentFromSheet(assignmentId: number): Promise<void> {
    const context = getGoogleSheetsContext();
    if (!context) {
        return;
    }

    const lookup = await findAssignmentRow(assignmentId);
    if (!lookup) {
        return;
    }

    await safeDeleteRow(assignmentId, lookup.rowNumber, lookup.dataRowCount);
}

// ─────────────────────────────────────────────────────────────────────────────
// Sheets 입력 폴링 — 확정 체크박스 행 읽기/마킹
// ─────────────────────────────────────────────────────────────────────────────

export type SheetInputRow = {
    rowNumber: number;
    subject: string;
    description: string;
    supplies: string;
    deadline: string;
};

/**
 * E열(확정)=TRUE이고 F열(봇 ID)이 비어있는 행을 전부 반환합니다.
 * FORMATTED_VALUE를 사용해 체크박스가 "TRUE"/"FALSE" 문자열로 반환됩니다.
 */
export async function readConfirmedPendingRows(): Promise<SheetInputRow[]> {
    const context = getGoogleSheetsContext();
    if (!context) return [];

    const response = await context.sheets.spreadsheets.values.get({
        spreadsheetId: context.spreadsheetId,
        range: `${context.sheetName}!A${FIRST_DATA_ROW_NUMBER}:F`,
        majorDimension: "ROWS",
        valueRenderOption: "FORMATTED_VALUE",
    });

    const rows = (response.data.values ?? []).map((row) => row.map((cell) => String(cell)));
    const result: SheetInputRow[] = [];

    for (let i = 0; i < rows.length; i++) {
        const row = rows[i] ?? [];
        const confirmed = normalizeCell(row[4]).toUpperCase();
        const botId = normalizeCell(row[5]);

        if (confirmed !== "TRUE") continue;
        if (botId !== "") continue;

        result.push({
            rowNumber: FIRST_DATA_ROW_NUMBER + i,
            subject: normalizeCell(row[0]),
            description: normalizeCell(row[1]),
            supplies: normalizeCell(row[2]),
            deadline: normalizeCell(row[3]),
        });
    }

    return result;
}

/**
 * 처리 완료 후 F열에 assignmentId를 기록합니다.
 */
export async function markRowProcessed(rowNumber: number, assignmentId: number): Promise<void> {
    const context = getGoogleSheetsContext();
    if (!context) return;

    await context.sheets.spreadsheets.values.update({
        spreadsheetId: context.spreadsheetId,
        range: `${context.sheetName}!F${rowNumber}`,
        valueInputOption: "RAW",
        requestBody: { values: [[String(assignmentId)]] },
    });
}

/**
 * 처리 실패 시 F열에 오류 메시지를 기록합니다.
 */
export async function markRowError(rowNumber: number, errorMessage: string): Promise<void> {
    const context = getGoogleSheetsContext();
    if (!context) return;

    await context.sheets.spreadsheets.values.update({
        spreadsheetId: context.spreadsheetId,
        range: `${context.sheetName}!F${rowNumber}`,
        valueInputOption: "RAW",
        requestBody: { values: [[`오류: ${errorMessage}`]] },
    });
}

// ─────────────────────────────────────────────────────────────────────────────
// Batch API 함수 (4단계 — Feedback 1: Rate Limit 대응)
// ─────────────────────────────────────────────────────────────────────────────

/**
 * 여러 과제를 단 1~2회 API 호출로 일괄 UPSERT 처리합니다.
 *
 * 처리 방식:
 * - 시트 전체를 1회 읽어 assignmentId → rowNumber 맵 구성
 * - 기존 행: spreadsheets.values.batchUpdate (1회 호출로 N건 처리)
 * - 신규 행: spreadsheets.values.append (있을 경우만 1회 호출)
 *
 * 기존 단건 방식 대비: N건×2 API 호출 → 최대 3회 API 호출
 */
export async function batchUpsertToSheet(payloads: AssignmentSheetPayload[]): Promise<void> {
    if (payloads.length === 0) return;

    const context = getGoogleSheetsContext();
    if (!context) return;

    // 시트 전체를 1회 읽어 공유
    const rows = await readAssignmentRows(context);
    const idToRowNumber = new Map<string, number>();
    for (let i = 0; i < rows.length; i++) {
        const cellId = normalizeCell(rows[i]?.[4]);
        if (cellId) {
            idToRowNumber.set(cellId, FIRST_DATA_ROW_NUMBER + i);
        }
    }

    const updates: sheets_v4.Schema$ValueRange[] = [];
    const appends: string[][] = [];

    for (const payload of payloads) {
        const values = buildRowValues(payload);
        const rowNum = idToRowNumber.get(String(payload.assignmentId));

        if (rowNum !== undefined) {
            // 기존 행 업데이트 대상
            updates.push({
                range: `${context.sheetName}!A${rowNum}:E${rowNum}`,
                values: [values],
            });
        } else {
            // 신규 추가 대상
            appends.push(values);
        }
    }

    // 기존 행 일괄 업데이트 (1 API 호출)
    if (updates.length > 0) {
        await context.sheets.spreadsheets.values.batchUpdate({
            spreadsheetId: context.spreadsheetId,
            requestBody: {
                valueInputOption: "USER_ENTERED",
                data: updates,
            },
        });
    }

    // 신규 행 일괄 추가 (1 API 호출)
    if (appends.length > 0) {
        await context.sheets.spreadsheets.values.append({
            spreadsheetId: context.spreadsheetId,
            range: `${context.sheetName}!A:E`,
            valueInputOption: "USER_ENTERED",
            insertDataOption: "INSERT_ROWS",
            requestBody: { values: appends },
        });
    }

    console.log(
        `[AssignmentSheet] batchUpsert 완료: 업데이트 ${updates.length}건, 신규 추가 ${appends.length}건`,
    );
}

/**
 * 여러 과제를 단 2회 API 호출로 일괄 DELETE 처리합니다.
 *
 * 처리 방식:
 * - 시트 전체를 1회 읽어 삭제 대상 rowNumber 수집
 * - 마지막 행 보호: 전체 삭제 시 insertDimension + deleteDimension을
 *   단일 batchUpdate의 requests 배열에 묶어 원자적으로 처리
 * - 행 번호 내림차순 정렬로 index shift 방지
 *
 * 기존 단건 방식 대비: M건×3 API 호출 → 최대 2회 API 호출
 */
export async function batchDeleteFromSheet(assignmentIds: number[]): Promise<void> {
    if (assignmentIds.length === 0) return;

    const context = getGoogleSheetsContext();
    if (!context) return;

    // 시트 전체를 1회 읽어 공유
    const rows = await readAssignmentRows(context);
    const dataRowCount = countDataRows(rows);

    // 삭제 대상 행 번호 수집 (E열 기준)
    const targetRows: number[] = [];
    for (const assignmentId of assignmentIds) {
        const idText = String(assignmentId);
        for (let i = 0; i < rows.length; i++) {
            if (normalizeCell(rows[i]?.[4]) === idText) {
                targetRows.push(FIRST_DATA_ROW_NUMBER + i);
                break;
            }
        }
    }

    if (targetRows.length === 0) return;

    const metadata = await getSheetMetadata(context);
    const requests: sheets_v4.Schema$Request[] = [];

    // 마지막 1행 보호: 전체 데이터를 삭제할 경우 빈 행을 먼저 삽입
    // insertDimension + deleteDimension을 단일 batchUpdate로 원자적 처리 (Feedback 1)
    if (dataRowCount <= targetRows.length) {
        const minRow = Math.min(...targetRows);
        requests.push({
            insertDimension: {
                range: {
                    sheetId: metadata.sheetId,
                    dimension: "ROWS",
                    startIndex: minRow - 1, // 0-indexed
                    endIndex: minRow,
                },
                inheritFromBefore: true,
            },
        });
        // 빈 행 삽입으로 인해 기존 대상 행 번호가 +1 shift됨
        for (let i = 0; i < targetRows.length; i++) {
            if ((targetRows[i] ?? 0) >= minRow) {
                targetRows[i] = (targetRows[i] ?? 0) + 1;
            }
        }
    }

    // 내림차순 정렬: 위에서부터 삭제하면 이후 행 인덱스가 shift되므로 큰 번호부터 처리
    targetRows.sort((a, b) => b - a);

    for (const rowNum of targetRows) {
        requests.push({
            deleteDimension: {
                range: {
                    sheetId: metadata.sheetId,
                    dimension: "ROWS",
                    startIndex: rowNum - 1, // 0-indexed
                    endIndex: rowNum,
                },
            },
        });
    }

    // 단일 batchUpdate 호출로 모든 삭제 처리 (Feedback 1)
    await context.sheets.spreadsheets.batchUpdate({
        spreadsheetId: context.spreadsheetId,
        requestBody: { requests },
    });

    console.log(`[AssignmentSheet] batchDelete 완료: ${targetRows.length}행 삭제`);
}
