import { Client, isNotionClientError } from "@notionhq/client";

export type NotionPageLike = {
    object: string;
    id: string;
};

export async function queryConfirmedAssignmentPages(
    notion: Client,
    dataSourceId: string,
): Promise<NotionPageLike[]> {
    const pages: NotionPageLike[] = [];
    let cursor: string | undefined;

    while (true) {
        try {
            const response = await notion.dataSources.query({
                data_source_id: dataSourceId,
                filter: {
                    property: "게시 상태",
                    status: { equals: "확정됨" },
                },
                sorts: [
                    { property: "마감일", direction: "ascending" },
                ],
                start_cursor: cursor,
                page_size: 100,
            });

            for (const result of response.results) {
                if ((result as { object?: string }).object === "page") {
                    pages.push(result as unknown as NotionPageLike);
                }
            }

            if (!response.has_more || !response.next_cursor) {
                break;
            }
            cursor = response.next_cursor;
        } catch (error: unknown) {
            if (isNotionClientError(error)) {
                throw new Error(`[Notion] dataSources.query 실패: code=${error.code} message=${error.message}`);
            }
            throw error;
        }
    }

    return pages;
}
