import { z } from "zod";

export type PublishState = "작성중" | "확정됨";

export type MappedNotionAssignment = {
    pageId: string;
    subject: string;
    description: string;
    supplies: string;
    deadlineAt: Date | null;
    publishState: PublishState | null;
    confirmedAt: Date | null;
    notionLastEditedTime: Date;
};

const pageSchema = z.object({
    object: z.literal("page"),
    id: z.string().min(1),
    last_edited_time: z.string().min(1),
    properties: z.record(z.string(), z.unknown()),
});

function asRecord(value: unknown): Record<string, unknown> | null {
    if (!value || typeof value !== "object" || Array.isArray(value)) {
        return null;
    }
    return value as Record<string, unknown>;
}

function getProperty(properties: Record<string, unknown>, key: string): Record<string, unknown> | null {
    const value = properties[key];
    return asRecord(value);
}

function readPlainTexts(items: unknown): string {
    if (!Array.isArray(items)) return "";

    return items
        .map((item) => {
            const obj = asRecord(item);
            if (!obj) return "";
            const plainText = obj.plain_text;
            return typeof plainText === "string" ? plainText : "";
        })
        .join("")
        .trim();
}

function parseNotionDate(raw: string): Date | null {
    const trimmed = raw.trim();
    if (!trimmed) return null;

    // Notion date-only 값은 KST 자정으로 간주합니다.
    if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
        const date = new Date(`${trimmed}T00:00:00+09:00`);
        return Number.isNaN(date.getTime()) ? null : date;
    }

    const date = new Date(trimmed);
    return Number.isNaN(date.getTime()) ? null : date;
}

function readDatePropertyStart(property: Record<string, unknown> | null): string | null {
    if (!property || property.type !== "date") return null;
    const dateObj = asRecord(property.date);
    if (!dateObj) return null;
    const start = dateObj.start;
    return typeof start === "string" ? start : null;
}

function readStatusName(property: Record<string, unknown> | null): PublishState | null {
    if (!property || property.type !== "status") return null;
    const statusObj = asRecord(property.status);
    const name = statusObj?.name;
    if (name === "작성중" || name === "확정됨") {
        return name;
    }
    return null;
}

export function mapNotionPageToAssignment(page: unknown): MappedNotionAssignment | null {
    const parsed = pageSchema.safeParse(page);
    if (!parsed.success) {
        return null;
    }

    const pageObj = parsed.data;
    const properties = pageObj.properties;

    const subject = readPlainTexts(getProperty(properties, "과목")?.title);
    const description = readPlainTexts(getProperty(properties, "상세 설명")?.rich_text);
    const supplies = readPlainTexts(getProperty(properties, "준비물")?.rich_text);
    const deadlineAt = parseNotionDate(readDatePropertyStart(getProperty(properties, "마감일")) ?? "");
    const confirmedAt = parseNotionDate(readDatePropertyStart(getProperty(properties, "확정 일시")) ?? "");
    const publishState = readStatusName(getProperty(properties, "게시 상태"));

    const notionLastEditedTime = new Date(pageObj.last_edited_time);
    if (Number.isNaN(notionLastEditedTime.getTime())) {
        return null;
    }

    return {
        pageId: pageObj.id,
        subject,
        description,
        supplies,
        deadlineAt,
        publishState,
        confirmedAt,
        notionLastEditedTime,
    };
}

export function evaluatePublishEligibility(row: MappedNotionAssignment): string[] {
    const reasons: string[] = [];
    const now = Date.now();

    if (row.publishState !== "확정됨") {
        reasons.push("publish_state_not_confirmed");
    }
    if (!row.confirmedAt) {
        reasons.push("missing_confirmed_at");
    }
    if (row.subject.trim().length === 0) {
        reasons.push("empty_subject");
    }
    if (row.description.trim().length === 0) {
        reasons.push("empty_description");
    }
    if (!row.deadlineAt) {
        reasons.push("missing_deadline");
    } else if (row.deadlineAt.getTime() <= now) {
        reasons.push("expired_deadline");
    }

    return reasons;
}
