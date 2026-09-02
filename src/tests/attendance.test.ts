import assert from "node:assert/strict";
import test from "node:test";
import { formatAttendanceDuration, getAttendanceTier, getNextAttendanceTier, type AttendanceSettings } from "../features/attendance";

const settings: AttendanceSettings = {
    enabled: true,
    timeZone: "Asia/Seoul",
    dailyGoalSec: 3600,
    lifetimeCapSec: 3_600_000,
    leaderboardLimit: 10,
    tiers: [
        { key: "iron", label: "아이언", requiredHours: 5, requiredSeconds: 18_000, roleId: null },
        { key: "bronze", label: "브론즈", requiredHours: 10, requiredSeconds: 36_000, roleId: null },
    ],
};

test("출석 등급 경계를 정확히 계산한다", () => {
    assert.equal(getAttendanceTier(17_999, settings), null);
    assert.equal(getAttendanceTier(18_000, settings)?.key, "iron");
    assert.equal(getNextAttendanceTier(18_000, settings)?.key, "bronze");
    assert.equal(getNextAttendanceTier(36_000, settings), null);
});

test("출석 시간을 음수 없이 표시한다", () => {
    assert.equal(formatAttendanceDuration(-10), "0분");
    assert.equal(formatAttendanceDuration(3_900), "1시간 5분");
});
