import fs from "fs";
import path from "path";
import yaml from "yaml";

export type AppConfig = {
    inviteLink?: string;
    bannerUrl?: string;
    schoolHomepage?: string;
    roleButtons?: Array<{
        roleId: string;
        emoji?: string;
        label?: string;
        style?: string;
    }>;
    embeds?: {
        roleAssignment?: {
            title?: string;
            description?: string;
            color?: string;
        };
        invite?: {
            title?: string;
            description?: string;
            color?: string;
            url?: string;
        };
    };
    introduction?: {
        content?: string;
    };
    cafeteria?: {
        channelId?: string;
        pageUrl?: string;
        apiUrl?: string;
        menuId?: string;
        bistroSeq?: string;
        cronSchedule?: string;
        weekendCronSchedule?: string;
    };
    birthday?: {
        channelId?: string;
        cronSchedule?: string;
    };
    assignment?: {
        managerId?: string;
        channelId?: string;
        listChannelId?: string;
        alertChannelId?: string;
        sheets?: {
            enabled?: boolean;
            worksheetName?: string;
            workerIntervalMs?: number;
            maxRetries?: number;
            retryBaseDelayMs?: number;
            // 4단계 추가 항목
            batchFlushIntervalMs?: number;
            maxBatchSize?: number;
            rateLimitBackoffMs?: number;
            useListenNotify?: boolean;
        };
        subjectOptions?: Array<
            | string
            | {
                label: string;
                value?: string;
            }
        >;
    };
    friend?: {
        channelId?: string;
    };
    friendNotebookChannelId?: string;
    [key: string]: unknown;
};

let cachedConfig: AppConfig | null = null;
let lastReadTime = 0;
const CACHE_TTL = 10000; // 10초 캐시

/**
 * config.yaml을 읽어옵니다. 10초간 캐시됩니다.
 */
export function loadConfig(): AppConfig {
    const now = Date.now();
    if (cachedConfig && now - lastReadTime < CACHE_TTL) {
        return cachedConfig;
    }

    const configPath = path.join(process.cwd(), "config.yaml");
    try {
        const parsed = yaml.parse(fs.readFileSync(configPath, "utf-8"));
        cachedConfig = parsed && typeof parsed === "object" ? (parsed as AppConfig) : {};
        lastReadTime = now;
        return cachedConfig;
    } catch (e) {
        console.error("[Config] Failed to read config.yaml", e);
        return {};
    }
}

/**
 * config.yaml을 업데이트합니다.
 */
export function saveConfig(config: AppConfig): void {
    const configPath = path.join(process.cwd(), "config.yaml");
    fs.writeFileSync(configPath, yaml.stringify(config));
    cachedConfig = config;
    lastReadTime = Date.now();
}
