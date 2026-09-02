import assert from "node:assert/strict";
import test from "node:test";
import { evaluateSchoolOffDay, type AcademicEvent } from "../features/academicCalendar";

function event(subject: string, start: string, end = start, type = "R0201"): AcademicEvent {
    const [startYear, startMonth, startDay] = start.split("-");
    const [endYear, endMonth, endDay] = end.split("-");
    return {
        START_Y: startYear,
        START_M: startMonth,
        START_D: startDay,
        END_Y: endYear,
        END_M: endMonth,
        END_D: endDay,
        SUBJECT: subject,
        SCH_TYPE: type,
        DEPT_TYPE: null,
    };
}

const calendar = [
    event("동계 방학 개시", "2025-12-20"),
    event("1학기 개강", "2026-03-03"),
    event("하계 방학 개시", "2026-06-22"),
    event("2학기 개강", "2026-08-31"),
    event("추석 연휴", "2026-09-24", "2026-09-26", "R0205"),
];

test("학사일정의 여름·겨울방학과 휴일 경계를 판별한다", () => {
    assert.equal(evaluateSchoolOffDay(calendar, { year: 2026, month: 2, day: 28 }).off, true);
    assert.equal(evaluateSchoolOffDay(calendar, { year: 2026, month: 3, day: 3 }).off, false);
    assert.equal(evaluateSchoolOffDay(calendar, { year: 2026, month: 7, day: 1 }).off, true);
    assert.equal(evaluateSchoolOffDay(calendar, { year: 2026, month: 8, day: 31 }).off, false);
    assert.equal(evaluateSchoolOffDay(calendar, { year: 2026, month: 9, day: 25 }).off, true);
});
