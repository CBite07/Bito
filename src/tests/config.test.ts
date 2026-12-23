import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import yaml from "yaml";
import { appConfigSchema } from "../utils/config";

function validConfig(): Record<string, unknown> {
    return {
        inviteLink: "https://discord.gg/example",
        roleButtons: [],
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
    (invalid.birthday as Record<string, unknown>).cronSchedule = "not-a-cron";
    (invalid.attendance as Record<string, unknown>).timeZone = "UTC";
    assert.equal(appConfigSchema.safeParse(invalid).success, false);
});

test("폐기된 cafeteria·maintenance 설정을 거부한다", () => {
    const retiredCafeteria = validConfig();
    retiredCafeteria.cafeteria = { channelId: "12345678901234567" };
    assert.equal(appConfigSchema.safeParse(retiredCafeteria).success, false);

    const retiredMaintenance = validConfig();
    retiredMaintenance.maintenance = { retiredCafeteriaChannelId: "12345678901234567" };
    assert.equal(appConfigSchema.safeParse(retiredMaintenance).success, false);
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

test("config.example.yaml이 appConfigSchema를 통과한다", () => {
    const raw = yaml.parse(fs.readFileSync(path.join(process.cwd(), "config.example.yaml"), "utf8"));
    const parsed = appConfigSchema.safeParse(raw);
    assert.equal(parsed.success, true);
});
