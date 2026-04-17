import { google, sheets_v4 } from "googleapis";
import { loadConfig } from "../../utils/config";

const SHEETS_SCOPE = "https://www.googleapis.com/auth/spreadsheets";

export type GoogleSheetsContext = {
    sheets: sheets_v4.Sheets;
    spreadsheetId: string;
    sheetName: string;
};

type ResolvedGoogleSheetsConfig = {
    spreadsheetId: string;
    sheetName: string;
    serviceAccountEmail: string;
    serviceAccountPrivateKey: string;
};

let cachedClient: sheets_v4.Sheets | null = null;
let cachedFingerprint = "";

function parseOptionalBoolean(raw: string | undefined): boolean | null {
    if (!raw) return null;

    const normalized = raw.trim().toLowerCase();
    if (["1", "true", "yes", "on"].includes(normalized)) return true;
    if (["0", "false", "no", "off"].includes(normalized)) return false;
    return null;
}

function normalizePrivateKey(raw: string): string {
    return raw.replace(/\\n/g, "\n").trim();
}

function resolveSheetNameFromConfig(): string | null {
    const config = loadConfig();
    const fromConfig = config.assignment?.sheets?.worksheetName?.trim();
    if (fromConfig) return fromConfig;

    const fromEnv = process.env.GOOGLE_SHEETS_SHEET_NAME?.trim();
    if (fromEnv) return fromEnv;

    return null;
}

function resolveGoogleSheetsConfig(): ResolvedGoogleSheetsConfig | null {
    const spreadsheetId = process.env.GOOGLE_SHEETS_SPREADSHEET_ID?.trim() ?? "";
    const serviceAccountEmail = process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL?.trim() ?? "";
    const privateKeyRaw = process.env.GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY?.trim() ?? "";
    const sheetName = resolveSheetNameFromConfig() ?? "";

    if (!spreadsheetId || !serviceAccountEmail || !privateKeyRaw || !sheetName) {
        return null;
    }

    return {
        spreadsheetId,
        sheetName,
        serviceAccountEmail,
        serviceAccountPrivateKey: normalizePrivateKey(privateKeyRaw),
    };
}

function buildFingerprint(config: ResolvedGoogleSheetsConfig): string {
    return [
        config.spreadsheetId,
        config.sheetName,
        config.serviceAccountEmail,
        config.serviceAccountPrivateKey.length,
    ].join("::");
}

export function isGoogleSheetsSyncEnabled(): boolean {
    const envOverride = parseOptionalBoolean(process.env.GOOGLE_SHEETS_ENABLED);
    if (envOverride !== null) {
        return envOverride;
    }

    return loadConfig().assignment?.sheets?.enabled === true;
}

export function getGoogleSheetsContext(): GoogleSheetsContext | null {
    if (!isGoogleSheetsSyncEnabled()) {
        return null;
    }

    const resolved = resolveGoogleSheetsConfig();
    if (!resolved) {
        console.warn(
            "[Sheets] GOOGLE_SHEETS_SPREADSHEET_ID / GOOGLE_SERVICE_ACCOUNT_EMAIL / GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY / GOOGLE_SHEETS_SHEET_NAME(또는 config.assignment.sheets.worksheetName) 설정이 필요합니다.",
        );
        return null;
    }

    const fingerprint = buildFingerprint(resolved);
    if (!cachedClient || cachedFingerprint !== fingerprint) {
        const auth = new google.auth.JWT({
            email: resolved.serviceAccountEmail,
            key: resolved.serviceAccountPrivateKey,
            scopes: [SHEETS_SCOPE],
        });

        cachedClient = google.sheets({
            version: "v4",
            auth,
        });
        cachedFingerprint = fingerprint;
    }

    return {
        sheets: cachedClient,
        spreadsheetId: resolved.spreadsheetId,
        sheetName: resolved.sheetName,
    };
}
