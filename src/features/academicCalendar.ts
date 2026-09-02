import { postFormWithRetry } from "../utils/http";
import { getLocalDateParts, type LocalDateParts } from "../utils/time";

export interface AcademicEvent {
    START_Y: string;
    START_M: string;
    START_D: string;
    END_Y: string;
    END_M: string;
    END_D: string;
    SUBJECT: string;
    SCH_TYPE: string;
    DEPT_TYPE: string | null;
}

const API_URL = "https://www.daelim.ac.kr/ajaxf/FrScheduleSvc/ScheduleListData.do";
const CALENDAR_CACHE_TTL_MS = 6 * 60 * 60 * 1000;
const calendarCache = new Map<number, { loadedAt: number; events: AcademicEvent[] }>();

function eventDate(event: AcademicEvent, end = false): number {
    const year = Number(end ? event.END_Y : event.START_Y);
    const month = Number(end ? event.END_M : event.START_M);
    const day = Number(end ? event.END_D : event.START_D);
    return year * 10_000 + month * 100 + day;
}

function dateNumber(parts: LocalDateParts): number {
    return parts.year * 10_000 + parts.month * 100 + parts.day;
}

function findStart(events: AcademicEvent[], year: number, pattern: RegExp, fallback: number): number {
    const match = events.find((event) => Number(event.START_Y) === year && pattern.test(event.SUBJECT));
    return match ? eventDate(match) : year * 10_000 + fallback;
}

function formatNumber(value: number): string {
    return `${Math.floor(value / 10_000)}.${Math.floor((value % 10_000) / 100)}.${value % 100}`;
}

export async function fetchAcademicCalendar(year: number): Promise<AcademicEvent[]> {
    const cached = calendarCache.get(year);
    if (cached && Date.now() - cached.loadedAt < CALENDAR_CACHE_TTL_MS) return cached.events;

    const response = await postFormWithRetry<{ data?: AcademicEvent[] }>(
        API_URL,
        new URLSearchParams({ SCH_YEAR: String(year), SCH_DEPT_CD: "2" }),
        { timeoutMs: 5_000, retries: 2 },
    );
    if (!Array.isArray(response.data) || response.data.length === 0) {
        throw new Error(`학사일정 API가 ${year}년 데이터를 반환하지 않았습니다.`);
    }
    calendarCache.set(year, { loadedAt: Date.now(), events: response.data });
    return response.data;
}

export function evaluateSchoolOffDay(
    events: AcademicEvent[],
    parts: LocalDateParts,
): { off: boolean; reason?: string } {
    const current = dateNumber(parts);
    const year = parts.year;

    const summerStart = findStart(events, year, /하계.*방학.*개시|하계.*방학/, 620);
    const semester2Start = findStart(events, year, /2학기.*개강/, 901);
    if (current >= summerStart && current < semester2Start) {
        return { off: true, reason: `하계 방학 기간 (${formatNumber(summerStart)} ~ ${formatNumber(semester2Start)} 전날까지)` };
    }

    const previousWinterStart = findStart(events, year - 1, /동계.*방학.*개시|동계.*방학/, 1215);
    const semester1Start = findStart(events, year, /1학기.*개강/, 302);
    if (current >= previousWinterStart && current < semester1Start) {
        return { off: true, reason: `동계 방학 기간 (${formatNumber(previousWinterStart)} ~ ${formatNumber(semester1Start)} 전날까지)` };
    }

    const winterStart = findStart(events, year, /동계.*방학.*개시|동계.*방학/, 1215);
    const nextSemester1Start = findStart(events, year + 1, /1학기.*개강/, 302);
    if (current >= winterStart && current < nextSemester1Start) {
        return { off: true, reason: `동계 방학 기간 (${formatNumber(winterStart)} ~ ${formatNumber(nextSemester1Start)} 전날까지)` };
    }

    for (const event of events) {
        if (event.SCH_TYPE !== "R0205" && !/휴업|연휴|개교기념일/.test(event.SUBJECT)) continue;
        const start = eventDate(event);
        const parsedEnd = eventDate(event, true);
        const end = parsedEnd > 0 ? parsedEnd : start;
        if (current >= start && current <= end) return { off: true, reason: event.SUBJECT };
    }
    return { off: false };
}

export async function isSchoolOffDay(
    date: Date = new Date(),
    timeZone = "Asia/Seoul",
): Promise<{ off: boolean; reason?: string }> {
    const parts = getLocalDateParts(date, timeZone);
    const current = await fetchAcademicCalendar(parts.year);
    const adjacentYear = parts.month <= 3 ? parts.year - 1 : parts.month === 12 ? parts.year + 1 : null;
    const adjacent = adjacentYear === null
        ? []
        : await fetchAcademicCalendar(adjacentYear).catch((error) => {
            console.warn(`[AcademicCalendar] 인접 연도(${adjacentYear}) 일정 조회 실패, 기본 학기 경계를 사용합니다.`, error);
            return [];
        });
    return evaluateSchoolOffDay([...current, ...adjacent], parts);
}
