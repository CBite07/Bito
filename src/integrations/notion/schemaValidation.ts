import { Client } from "@notionhq/client";

type ExpectedProperty = {
    name: string;
    type: "title" | "rich_text" | "date" | "status" | "button";
};

const expectedProperties: ExpectedProperty[] = [
    { name: "과목", type: "title" },
    { name: "상세 설명", type: "rich_text" },
    { name: "준비물", type: "rich_text" },
    { name: "마감일", type: "date" },
    { name: "게시 상태", type: "status" },
    { name: "확정", type: "button" },
    { name: "확정 일시", type: "date" },
];

export async function validateNotionAssignmentSchema(notion: Client, dataSourceId: string): Promise<void> {
    const dataSource = await notion.dataSources.retrieve({
        data_source_id: dataSourceId,
    });

    const properties = (dataSource as { properties?: Record<string, { type?: string }> }).properties;
    if (!properties || typeof properties !== "object") {
        throw new Error("[Notion] data_source properties를 읽을 수 없습니다.");
    }

    const errors: string[] = [];
    for (const expected of expectedProperties) {
        const actual = properties[expected.name];
        if (!actual) {
            errors.push(`누락: ${expected.name}`);
            continue;
        }

        if (actual.type !== expected.type) {
            errors.push(`타입 불일치: ${expected.name} expected=${expected.type} actual=${actual.type ?? "unknown"}`);
        }
    }

    if (errors.length > 0) {
        throw new Error(`[Notion] 스키마 검증 실패\n- ${errors.join("\n- ")}`);
    }
}
