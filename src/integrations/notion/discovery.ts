import { Client } from "@notionhq/client";

function readDataSourceIdFromEnv(): string | null {
    const dataSourceId = process.env.NOTION_DATA_SOURCE_ID?.trim();
    return dataSourceId && dataSourceId.length > 0 ? dataSourceId : null;
}

export async function discoverDataSourceId(notion: Client, databaseId: string): Promise<string> {
    const explicitId = readDataSourceIdFromEnv();
    if (explicitId) {
        return explicitId;
    }

    const database = await notion.databases.retrieve({
        database_id: databaseId,
    });

    const dataSources = (database as { data_sources?: Array<{ id?: string }> }).data_sources;
    if (!Array.isArray(dataSources) || dataSources.length === 0) {
        throw new Error("[Notion] 데이터베이스에 data_source가 없습니다.");
    }

    const selected = dataSources[0]?.id;
    if (!selected || typeof selected !== "string") {
        throw new Error("[Notion] data_source_id를 찾을 수 없습니다.");
    }

    return selected;
}
