import assert from "node:assert/strict";
import test from "node:test";
import { appConfigSchema } from "../utils/config";

function validConfig(): Record<string, unknown> {
    return {
        inviteLink: "https://discord.gg/example",
        roleButtons: [],
        cafeteria: {
            enabled: true,
            channelId: "12345678901234567",
            pageUrl: "https://example.com/menu",
            apiUrl: "https://example.com/api",
            menuId: "menu",
            bistroSeq: "1",
            cronSchedule: "0 8 * * 1-5",
            mention: "here",
        },
        birthday: {
            enabled: true,
            channelId: "12345678901234568",
            cronSchedule: "0 8 * * *",
            mention: "user",
        },
        attendance: {
            enabled: true,
            timeZone: "Asia/Seoul",
            dailyGoalSec: 3600,
            lifetimeCapSec: 3_600_000,
            leaderboardLimit: 10,
            tiers: [],
        },
        friend: { channelId: "12345678901234569" },
        admin: {},
    };
}

test("런타임 설정의 URL·cron·KST를 검증한다", () => {
    assert.equal(appConfigSchema.safeParse(validConfig()).success, true);
    const invalid = validConfig();
    invalid.inviteLink = "https://example.com/invite";
    (invalid.cafeteria as Record<string, unknown>).cronSchedule = "not-a-cron";
    (invalid.attendance as Record<string, unknown>).timeZone = "UTC";
    assert.equal(appConfigSchema.safeParse(invalid).success, false);
});

test("중복 출석 등급과 토글 역할 충돌을 거부한다", () => {
    const invalid = validConfig();
    invalid.roleButtons = [{ roleId: "12345678901234570", label: "게임" }];
    (invalid.attendance as Record<string, unknown>).tiers = [
        { key: "same", label: "A", requiredHours: 5, roleId: "12345678901234570" },
        { key: "same", label: "B", requiredHours: 5, roleId: "12345678901234571" },
    ];
    const result = appConfigSchema.safeParse(invalid);
    assert.equal(result.success, false);
    if (!result.success) assert.ok(result.error.issues.length >= 3);
});
