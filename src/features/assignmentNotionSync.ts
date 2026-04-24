import { Client } from "discord.js";
import {
    evaluatePublishEligibility,
    mapNotionPageToAssignment,
} from "../domains/assignment/notionMapper";
import {
    unpublishMissingNotionAssignments,
    upsertNotionPublishedAssignment,
    upsertNotionSyncState,
} from "../domains/assignment/repository";
import { updateAssignmentMessage } from "../commands/assignment";
import {
    getNotionClient,
    getNotionDatabaseId,
    getNotionPollIntervalSec,
} from "../integrations/notion/client";
import { discoverDataSourceId } from "../integrations/notion/discovery";
import { queryConfirmedAssignmentPages } from "../integrations/notion/repository";
import { validateNotionAssignmentSchema } from "../integrations/notion/schemaValidation";
import { loadConfig } from "../utils/config";

let isSyncRunning = false;
let timer: NodeJS.Timeout | null = null;
let cachedDataSourceId: string | null = null;
let hasValidatedSchema = false;

function getHomeGuildId(): string | null {
    const fromHome = process.env.HOME_GUILD_ID?.trim();
    if (fromHome) return fromHome;
    const fromDiscord = process.env.DISCORD_GUILD_ID?.trim();
    return fromDiscord && fromDiscord.length > 0 ? fromDiscord : null;
}

async function syncOnce(client: Client, reason: string): Promise<void> {
    if (isSyncRunning) {
        console.log(`[NotionSync] 이전 동기화가 실행 중이라 건너뜁니다. reason=${reason}`);
        return;
    }

    const notion = getNotionClient();
    const databaseId = getNotionDatabaseId();
    const guildId = getHomeGuildId();

    if (!notion || !databaseId || !guildId) {
        console.warn("[NotionSync] NOTION_API_KEY, NOTION_DATABASE_ID, HOME_GUILD_ID 설정이 필요합니다.");
        return;
    }

    isSyncRunning = true;
    const startedAt = Date.now();

    try {
        if (!cachedDataSourceId) {
            cachedDataSourceId = await discoverDataSourceId(notion, databaseId);
            console.log(`[NotionSync] data_source_id 발견: ${cachedDataSourceId}`);
        }

        if (!hasValidatedSchema) {
            await validateNotionAssignmentSchema(notion, cachedDataSourceId);
            hasValidatedSchema = true;
            console.log("[NotionSync] Notion 데이터소스 스키마 검증 완료");
        }

        const pages = await queryConfirmedAssignmentPages(notion, cachedDataSourceId);

        const keepPublishedPageIds: string[] = [];
        let upsertedCount = 0;
        let skippedCount = 0;

        for (const page of pages) {
            const mapped = mapNotionPageToAssignment(page);
            if (!mapped) {
                skippedCount += 1;
                continue;
            }

            const reasons = evaluatePublishEligibility(mapped);
            if (reasons.length > 0) {
                skippedCount += 1;
                console.warn(
                    `[skip] subject="${mapped.subject || "(empty)"}" reason=${reasons.join(",")} pageId=${mapped.pageId}`,
                );
                continue;
            }

            const changed = await upsertNotionPublishedAssignment({
                guildId,
                notionPageId: mapped.pageId,
                title: mapped.subject,
                description: mapped.description,
                suppliesDesc: mapped.supplies,
                deadline: mapped.deadlineAt as Date,
                confirmedAt: mapped.confirmedAt as Date,
                notionLastEditedAt: mapped.notionLastEditedTime,
            });
            if (changed) {
                upsertedCount += 1;
            }
            keepPublishedPageIds.push(mapped.pageId);
        }

        const unpublishedCount = await unpublishMissingNotionAssignments(guildId, keepPublishedPageIds);
        await upsertNotionSyncState({
            guildId,
            databaseId,
            dataSourceId: cachedDataSourceId,
            lastSyncedAt: new Date(),
        });

        await updateAssignmentMessage(client, guildId, upsertedCount > 0);

        const elapsed = Date.now() - startedAt;
        console.log(
            `[NotionSync] 완료: fetched=${pages.length} upserted=${upsertedCount} unpublished=${unpublishedCount} skipped=${skippedCount} (${elapsed}ms)`,
        );
    } catch (error) {
        console.error("[NotionSync] 동기화 실패:", error);
        // 스키마/디스커버리 실패 시 다음 tick에 재시도하도록 캐시 초기화
        cachedDataSourceId = null;
        hasValidatedSchema = false;
    } finally {
        isSyncRunning = false;
    }
}

export function startAssignmentNotionSyncScheduler(client: Client): void {
    if (timer) return;

    const notionConfig = loadConfig().assignment?.notion;
    const enabled = notionConfig?.enabled;
    if (enabled === false) {
        console.log("[NotionSync] assignment.notion.enabled=false 이므로 스케줄러를 시작하지 않습니다.");
        return;
    }

    const configuredInterval = notionConfig?.pollIntervalSec;
    const intervalSec =
        typeof configuredInterval === "number" && Number.isFinite(configuredInterval) && configuredInterval > 0
            ? Math.floor(configuredInterval)
            : getNotionPollIntervalSec();
    timer = setInterval(() => {
        void syncOnce(client, "interval");
    }, intervalSec * 1000);
    timer.unref?.();

    console.log(`[NotionSync] 스케줄러 시작 (interval=${intervalSec}s)`);
    void syncOnce(client, "startup");
}

export async function triggerNotionAssignmentSyncNow(client: Client): Promise<void> {
    await syncOnce(client, "manual");
}
