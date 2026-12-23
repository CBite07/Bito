import { z } from "zod";
import { parseKstDateTimeInput } from "../../domains/assignments/service";
import { isValidMonthDay } from "../../utils/time";

export const birthdayDraftSchema = z
    .object({
        month: z.number().int().min(1).max(12),
        day: z.number().int().min(1).max(31),
    })
    .refine((value) => isValidMonthDay(value.month, value.day), {
        message: "유효하지 않은 월/일입니다.",
    });

export type BirthdayDraft = z.infer<typeof birthdayDraftSchema>;

export const assignmentDraftPayloadSchema = z
    .object({
        courseName: z.string().trim().min(1).max(60),
        title: z.string().trim().min(1).max(100),
        isElective: z.boolean(),
        dueAtIso: z.string().datetime({ offset: true }),
    })
    .strict();

export type AssignmentDraftPayload = z.infer<typeof assignmentDraftPayloadSchema>;

export type AssignmentDraft = {
    courseName: string;
    title: string;
    isElective: boolean;
    dueAt: Date;
};

export const MAX_NL_INPUT_LENGTH = 200;
export const DEFAULT_NL_MAX_OUTPUT_TOKENS = 120;

const PROMPT_INJECTION_PATTERNS: RegExp[] = [
    /ignore\s+(?:all\s+)?(?:previous|prior|above)\s+instructions?/i,
    /system\s*prompt/i,
    /\bjailbreak\b/i,
    /<\|[^|]{1,32}\|>/,
    /(?:^|\n)\s*(?:###\s*)?(?:system|assistant|developer)\s*:/i,
    /```/,
];

/**
 * 선택적 자연어(LLM 등) 파서 인터페이스.
 * - 결정적 파서가 해석하지 못했을 때만 호출한다.
 * - 입력 길이 제한, 프롬프트 인젝션 패턴 차단, 사용자별 레이트 리밋, maxOutputTokens 상한을 적용한다.
 * - 반환값은 항상 zod 스키마 검증과 사용자 확인 버튼을 거친다.
 */
export interface NaturalLanguageAssignmentParser {
    parse(text: string, now: Date, options?: { maxOutputTokens: number }): Promise<unknown>;
}

export function sanitizeAndGuardNlInput(raw: string): string | null {
    // 제어 문자 제거 (개행 제외 후 공백 정규화)
    const stripped = raw.replace(/[\u0000-\u0008\u000B-\u001F\u007F]/g, "").trim();
    if (!stripped || stripped.length > MAX_NL_INPUT_LENGTH) {
        return null;
    }
    if (PROMPT_INJECTION_PATTERNS.some((pattern) => pattern.test(stripped))) {
        return null;
    }
    return stripped.replace(/\s+/g, " ");
}

export function parseBirthdayText(raw: string): BirthdayDraft | null {
    const text = raw.trim();
    if (!text) return null;

    const match = text.match(/^(?:(\d{1,2})\s*[-./]\s*(\d{1,2})|(\d{1,2})\s*월\s*(\d{1,2})\s*일?)$/);
    if (!match) return null;

    const month = Number(match[1] ?? match[3]);
    const day = Number(match[2] ?? match[4]);
    const validated = birthdayDraftSchema.safeParse({ month, day });
    return validated.success ? validated.data : null;
}

const TRAILING_DUE_PATTERNS: RegExp[] = [
    /\s+((?:오늘|내일|모레)(?:\s+(?:(?:오전|오후)\s*\d{1,2}(?::\d{2}|시(?:\s*\d{1,2}분?)?)?|\d{1,2}:\d{2}|\d{1,2}시(?:\s*\d{1,2}분?)?))?)$/,
    /\s+(\d{4}[-./]\d{1,2}[-./]\d{1,2}(?:\s+(?:(?:오전|오후)\s*\d{1,2}(?::\d{2}|시(?:\s*\d{1,2}분?)?)?|\d{1,2}:\d{2}|\d{1,2}시(?:\s*\d{1,2}분?)?))?)$/,
    /\s+(\d{1,2}[-./]\d{1,2}(?:\s+(?:(?:오전|오후)\s*\d{1,2}(?::\d{2}|시(?:\s*\d{1,2}분?)?)?|\d{1,2}:\d{2}|\d{1,2}시(?:\s*\d{1,2}분?)?))?)$/,
    /\s+(\d{1,2}월\s*\d{1,2}일(?:\s+(?:(?:오전|오후)\s*\d{1,2}(?::\d{2}|시(?:\s*\d{1,2}분?)?)?|\d{1,2}:\d{2}|\d{1,2}시(?:\s*\d{1,2}분?)?))?)$/,
];

function validateAssignmentDraft(candidate: {
    courseName: string;
    title: string;
    isElective: boolean;
    dueAt: Date;
}): AssignmentDraft | null {
    const parsed = assignmentDraftPayloadSchema.safeParse({
        courseName: candidate.courseName,
        title: candidate.title,
        isElective: candidate.isElective,
        dueAtIso: candidate.dueAt.toISOString(),
    });
    if (!parsed.success) return null;
    return {
        courseName: parsed.data.courseName,
        title: parsed.data.title,
        isElective: parsed.data.isElective,
        dueAt: new Date(parsed.data.dueAtIso),
    };
}

/**
 * 결정적 한국어 과제 파서.
 * 지원 형식:
 * - "교양 심리학개론 독후감 내일 23:59"
 * - "자료구조 | 스택 과제 | 오늘 23:59"
 * - "교양 | 영화의이해 | 감상문 | 10/20 18:00"
 * - "운영체제 과제2 10/25 23:59"
 */
export function parseAssignmentTextDeterministic(raw: string, now = new Date()): AssignmentDraft | null {
    const normalized = raw.trim().replace(/\s+/g, " ");
    if (!normalized) return null;

    // 1. 파이프(|) 또는 슬래시 구분 형식 우선 지원
    if (normalized.includes("|")) {
        const parts = normalized.split("|").map((p) => p.trim()).filter(Boolean);
        let isElective = false;
        let idx = 0;
        if (parts[0] === "교양" || parts[0] === "전공" || parts[0] === "공통") {
            isElective = parts[0] === "교양";
            idx = 1;
        }
        const remaining = parts.slice(idx);
        if (remaining.length === 3) {
            let courseName = remaining[0];
            const title = remaining[1];
            const rawDue = remaining[2];
            if (courseName.startsWith("교양 ")) {
                isElective = true;
                courseName = courseName.slice(3).trim();
            }
            const dueAt = parseKstDateTimeInput(rawDue, now);
            if (!dueAt) return null;
            return validateAssignmentDraft({ courseName, title, isElective, dueAt });
        }
        return null;
    }

    // 2. 공백 구분 + 끝부분 마감 일시 추출
    let text = normalized;
    let isElective = false;
    if (/^\[?교양\]?\s+/.test(text)) {
        isElective = true;
        text = text.replace(/^\[?교양\]?\s+/, "");
    } else if (/^\[?(?:전공|공통)\]?\s+/.test(text)) {
        text = text.replace(/^\[?(?:전공|공통)\]?\s+/, "");
    }

    let rawDue: string | null = null;
    let head = "";
    for (const pattern of TRAILING_DUE_PATTERNS) {
        const match = text.match(pattern);
        if (match) {
            rawDue = match[1].trim();
            head = text.slice(0, match.index).trim();
            break;
        }
    }
    if (!rawDue || !head) return null;

    const dueAt = parseKstDateTimeInput(rawDue, now);
    if (!dueAt) return null;

    const firstSpace = head.indexOf(" ");
    if (firstSpace <= 0) return null;
    const courseName = head.slice(0, firstSpace).trim();
    const title = head.slice(firstSpace + 1).trim();
    if (!courseName || !title) return null;

    return validateAssignmentDraft({ courseName, title, isElective, dueAt });
}

export async function parseAssignmentText(
    raw: string,
    options: {
        now?: Date;
        nlParser?: NaturalLanguageAssignmentParser;
        maxOutputTokens?: number;
        allowNlCall?: () => boolean;
    } = {},
): Promise<{ source: "deterministic" | "nl"; draft: AssignmentDraft } | null> {
    const now = options.now ?? new Date();
    const deterministic = parseAssignmentTextDeterministic(raw, now);
    if (deterministic) {
        return { source: "deterministic", draft: deterministic };
    }

    if (!options.nlParser) return null;
    const guarded = sanitizeAndGuardNlInput(raw);
    if (!guarded) return null;
    if (options.allowNlCall && !options.allowNlCall()) return null;

    try {
        const maxOutputTokens = Math.min(256, Math.max(32, options.maxOutputTokens ?? DEFAULT_NL_MAX_OUTPUT_TOKENS));
        const nlRaw = await options.nlParser.parse(guarded, now, { maxOutputTokens });
        const validated = assignmentDraftPayloadSchema.safeParse(nlRaw);
        if (!validated.success) return null;
        return {
            source: "nl",
            draft: {
                courseName: validated.data.courseName,
                title: validated.data.title,
                isElective: validated.data.isElective,
                dueAt: new Date(validated.data.dueAtIso),
            },
        };
    } catch {
        return null;
    }
}
