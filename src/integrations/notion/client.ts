import { Client } from "@notionhq/client";

let cachedClient: Client | null = null;
let cachedKey = "";

function resolveNotionToken(): string | null {
    // NOTION_API_KEY 우선, NOTION_TOKEN은 구버전 호환 alias
    const token = (process.env.NOTION_API_KEY?.trim() || process.env.NOTION_TOKEN?.trim()) ?? "";
    return token.length > 0 ? token : null;
}

function resolveNotionVersion(): "2025-09-03" | "2026-03-11" {
    const raw = process.env.NOTION_API_VERSION?.trim();
    if (raw === "2026-03-11") {
        return "2026-03-11";
    }
    return "2025-09-03";
}

export function getNotionClient(): Client | null {
    const token = resolveNotionToken();
    if (!token) return null;

    const version = resolveNotionVersion();
    const key = `${token.length}:${version}`;

    if (!cachedClient || cachedKey !== key) {
        cachedClient = new Client({
            auth: token,
            notionVersion: version,
            retry: {
                maxRetries: Number(process.env.NOTION_MAX_RETRIES ?? 4),
                initialRetryDelayMs: Number(process.env.NOTION_INITIAL_RETRY_DELAY_MS ?? 500),
                maxRetryDelayMs: Number(process.env.NOTION_MAX_RETRY_DELAY_MS ?? 60_000),
            },
        });
        cachedKey = key;
    }

    return cachedClient;
}

export function getNotionDatabaseId(): string | null {
    const id = process.env.NOTION_DATABASE_ID?.trim();
    return id && id.length > 0 ? id : null;
}

export function getNotionPollIntervalSec(): number {
    const raw = Number(process.env.NOTION_POLL_INTERVAL_SEC ?? 60);
    if (!Number.isFinite(raw) || raw <= 0) {
        return 60;
    }
    return Math.floor(raw);
}
