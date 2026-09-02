import assert from "node:assert/strict";
import test from "node:test";
import { addLocalDays, formatLocalDate, getLocalDateParts, getLocalWeekday, isValidMonthDay } from "../utils/time";

test("UTC 서버에서도 KST 날짜를 사용한다", () => {
    const instant = new Date("2026-08-24T15:00:00.000Z");
    assert.equal(formatLocalDate(instant, "Asia/Seoul"), "2026-08-25");
    assert.deepEqual(getLocalDateParts(instant, "Asia/Seoul"), { year: 2026, month: 8, day: 25 });
});

test("월말과 연말 날짜 이동이 정확하다", () => {
    assert.deepEqual(addLocalDays({ year: 2026, month: 8, day: 31 }, 1), { year: 2026, month: 9, day: 1 });
    assert.deepEqual(addLocalDays({ year: 2026, month: 12, day: 31 }, 1), { year: 2027, month: 1, day: 1 });
    assert.equal(getLocalWeekday({ year: 2026, month: 8, day: 24 }), 1);
});

test("실제 존재하는 생일만 허용한다", () => {
    assert.equal(isValidMonthDay(2, 29), true);
    assert.equal(isValidMonthDay(2, 30), false);
    assert.equal(isValidMonthDay(4, 31), false);
    assert.equal(isValidMonthDay(12, 31), true);
});
