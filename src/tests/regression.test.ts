import assert from "node:assert/strict";
import test from "node:test";
import { Collection, PermissionFlagsBits, type Interaction } from "discord.js";
import { buildBusScheduleEmbed } from "../commands/bus";
import type { Command } from "../commands/type";
import { hexToColorInt, resolveBrandConfig } from "../config/brand";
import { resolveFeatureConfig } from "../config/features";
import { buildAssignmentReminderDm } from "../domains/assignments/service";
import { buildNotificationRolePanel } from "../features/notificationRolePanel";
import { buildServerDmFallbackNotice } from "../features/proactiveDm/engine";
import { buildTodayMealEmbed } from "../features/todayMeal";
import { handleInteractionPipeline } from "../pipeline/interactionPipeline";
import { runtimeStatus } from "../runtime/status";
import { loadCommandCatalog } from "../utils/commandRegistry";
import { parseEnv } from "../utils/env";
import { SlidingWindowRateLimiter } from "../utils/rateLimit";

test("command catalog registers 12 default commands (bus hidden when OFF) and toggles /통학버스 cleanly when features.bus is ON", () => {
    const busOff = resolveFeatureConfig({ env: {} });
    const catalogOff = loadCommandCatalog(busOff);
    const namesOff = catalogOff.commandBodies.map((cmd) => cmd.name);
    assert.deepEqual(
        namesOff,
        [
            "과제",
            "내정보",
            "데이터삭제",
            "상태",
            "알림역할",
            "역할선택창",
            "역할일괄부여",
            "오늘의메뉴",
            "잠금",
            "청소",
            "초대링크",
            "출석",
        ].sort((a, b) => a.localeCompare(b)),
    );
    assert.equal(catalogOff.commandMap.has("통학버스"), false);

    const byName = new Map(catalogOff.commandBodies.map((body) => [body.name, body]));
    assert.equal(byName.get("청소")?.default_member_permissions, PermissionFlagsBits.ManageMessages.toString());
    assert.equal(byName.get("잠금")?.default_member_permissions, PermissionFlagsBits.ManageChannels.toString());
    assert.equal(byName.get("역할일괄부여")?.default_member_permissions, PermissionFlagsBits.ManageRoles.toString());
    assert.equal(byName.get("역할선택창")?.default_member_permissions, PermissionFlagsBits.Administrator.toString());
    assert.equal(byName.get("알림역할")?.default_member_permissions, PermissionFlagsBits.Administrator.toString());
    assert.equal(byName.get("상태")?.default_member_permissions, PermissionFlagsBits.ManageGuild.toString());

    // Toggling features.bus ON adds /통학버스 cleanly without disturbing any other command
    const busOn = resolveFeatureConfig({ env: { FEATURE_BUS: "true" } });
    const catalogOn = loadCommandCatalog(busOn);
    assert.equal(catalogOn.commandBodies.length, catalogOff.commandBodies.length + 1);
    assert.equal(catalogOn.commandMap.has("통학버스"), true);

    // Kill switch overrides FEATURE_BUS=true and hides /통학버스 immediately
    const busKilled = resolveFeatureConfig({ env: { FEATURE_BUS: "true", KILL_SWITCH_BUS: "true" } });
    const catalogKilled = loadCommandCatalog(busKilled);
    assert.equal(catalogKilled.commandMap.has("통학버스"), false);
});

test("rebranding via config/brand switches name, colors, and unofficial disclaimer across all Phase 2 surfaces without leaking 바이토", () => {
    const daewoongBrand = resolveBrandConfig({
        configBrand: {
            name: "대웅이",
            unofficialDisclaimer: "대림대 비공식 커뮤니티 봇입니다.",
            colors: {
                primary: "#005BAC",
                warning: "#FF8800",
            },
        },
        env: {},
    });
    const featuresAll = resolveFeatureConfig({
        env: { FEATURE_MEAL: "true", FEATURE_ASSIGNMENTS: "true", FEATURE_BUS: "true", FEATURE_ROLE_PANEL: "true" },
    });

    const rolePanel = buildNotificationRolePanel({
        items: [
            { guildId: "1", roleKey: "meal", roleId: "100", label: "오늘의 메뉴", enabled: true },
            { guildId: "1", roleKey: "bus", roleId: "200", label: "통학 버스", enabled: true },
        ],
        features: featuresAll,
        brand: daewoongBrand,
    });
    const roleEmbedJson = rolePanel.embeds[0].toJSON();
    assert.match(roleEmbedJson.title ?? "", /대웅이/);
    assert.doesNotMatch(roleEmbedJson.title ?? "", /바이토/);
    assert.equal(roleEmbedJson.color, hexToColorInt("#005BAC"));
    assert.match(roleEmbedJson.footer?.text ?? "", /대림대 비공식 커뮤니티 봇입니다/);

    const mealEmbedJson = buildTodayMealEmbed({
        localDate: "2026-10-15",
        readResult: {
            status: "fresh",
            source: "cache",
            fetchedAt: Date.parse("2026-10-15T01:30:00Z"),
            value: {
                localDate: "2026-10-15",
                operating: true,
                sourceLabel: "fixture-meal",
                corners: [{ name: "오늘의 메뉴", items: ["돈까스"] }],
            },
        },
        brand: daewoongBrand,
    }).toJSON();
    assert.equal(mealEmbedJson.color, hexToColorInt("#005BAC"));
    assert.match(mealEmbedJson.footer?.text ?? "", /대림대 비공식 커뮤니티 봇입니다/);
    assert.doesNotMatch(JSON.stringify(mealEmbedJson), /바이토/);

    const assignDmJson = buildAssignmentReminderDm(
        {
            userId: "1",
            guildId: "1",
            stageKey: "D-1",
            stageLabel: "마감 하루 전 (D-1)",
            assignment: {
                id: "a1",
                guildId: "1",
                userId: "1",
                courseId: null,
                courseName: "심리학개론",
                isElective: true,
                title: "리포트",
                dueAt: new Date("2026-10-16T14:59:00Z"),
                completedAt: null,
                snoozedUntil: null,
                createdAt: new Date("2026-10-15T00:00:00Z"),
                updatedAt: new Date("2026-10-15T00:00:00Z"),
            },
        },
        daewoongBrand,
    ).embeds[0].toJSON();
    assert.equal(assignDmJson.color, hexToColorInt("#FF8800"));
    assert.doesNotMatch(JSON.stringify(assignDmJson), /바이토/);

    const busEmbedJson = buildBusScheduleEmbed({
        schedule: {
            stopId: "anyang",
            stopName: "안양역 노선",
            updatedAt: "2026-08-19",
            arrivals: [{ routeName: "08:10 출발", etaMinutes: null, status: "running" }],
        },
        brand: daewoongBrand,
        timetableUrl: "https://www.daelim.ac.kr/cms/FrCon/index.do?MENU_ID=460",
    }).toJSON();
    assert.equal(busEmbedJson.color, hexToColorInt("#005BAC"));
    assert.doesNotMatch(JSON.stringify(busEmbedJson), /바이토/);

    const fallbackNotice = buildServerDmFallbackNotice(daewoongBrand);
    assert.match(fallbackNotice, /대웅이/);
    assert.doesNotMatch(fallbackNotice, /바이토/);
});

test("parseEnv accepts standard variables, applies defaults, and rejects legacy-only aliases", () => {
    const valid = parseEnv({
        TOKEN: "123456789012345678901234567890",
        CLIENT_ID: "123456789012345678",
        HOME_GUILD_ID: "223456789012345678",
        DATABASE_URL: "postgresql://bito:pw@127.0.0.1:5432/bito",
    });
    assert.equal(valid.DB_POOL_MAX, 10);
    assert.equal(valid.DB_CONNECTION_TIMEOUT_MS, 10_000);
    assert.equal(valid.LOG_LEVEL, "info");
    assert.equal(valid.LOG_FORMAT, "json");

    assert.throws(
        () =>
            parseEnv({
                DISCORD_BOT_TOKEN: "123456789012345678901234567890",
                DISCORD_CLIENT_ID: "123456789012345678",
                DISCORD_GUILD_ID: "223456789012345678",
                DATABASE_URL: "postgresql://bito:pw@127.0.0.1:5432/bito",
            }),
        /환경 변수 검증에 실패/,
    );
});

test("handleInteractionPipeline enforces readiness, home guild isolation, DM allowlist, rate limit, and role_panel kill switch", async () => {
    const homeGuildId = "999999999999999999";
    const client = { commands: new Collection<string, Command>() };

    const makeButtonInteraction = (overrides: { guildId?: string | null; userId?: string; customId?: string } = {}) => {
        const replies: string[] = [];
        const interaction = {
            guildId: overrides.guildId === undefined ? homeGuildId : overrides.guildId,
            user: { id: overrides.userId ?? "111111111111111111", username: "tester" },
            customId: overrides.customId ?? "role_assign_123456789012345678",
            deferred: false,
            replied: false,
            isRepliable: () => true,
            isChatInputCommand: () => false,
            isAutocomplete: () => false,
            isStringSelectMenu: () => false,
            isButton: () => true,
            isModalSubmit: () => false,
            reply: async (payload: { content?: string }) => {
                replies.push(payload.content ?? "");
            },
        } as unknown as Interaction;
        return { interaction, replies };
    };

    const prevReady = runtimeStatus.ready;
    const prevKillSwitch = process.env.KILL_SWITCH_ROLE_PANEL;
    try {
        // 1. Not ready
        runtimeStatus.setReady(false);
        const notReady = makeButtonInteraction();
        await handleInteractionPipeline(client, notReady.interaction, { homeGuildId });
        assert.match(notReady.replies[0] ?? "", /시작 또는 종료/);

        // 2. Foreign guild blocked
        runtimeStatus.setReady(true);
        const foreign = makeButtonInteraction({ guildId: "888888888888888888" });
        await handleInteractionPipeline(client, foreign.interaction, { homeGuildId });
        assert.match(foreign.replies[0] ?? "", /지정된/);

        // 3. Unapproved DM button (e.g. guild role button sent in DM) is blocked
        const unapprovedDm = makeButtonInteraction({ guildId: null, customId: "role_assign_123456789012345678" });
        await handleInteractionPipeline(client, unapprovedDm.interaction, { homeGuildId });
        assert.match(unapprovedDm.replies[0] ?? "", /지정된/);

        // 4. role_panel kill switch blocks role_assign buttons
        process.env.KILL_SWITCH_ROLE_PANEL = "true";
        const limiter = new SlidingWindowRateLimiter({ maxRequests: 1, windowMs: 10_000 });
        const killed = makeButtonInteraction({ userId: "222222222222222222" });
        await handleInteractionPipeline(client, killed.interaction, { homeGuildId, rateLimiter: limiter });
        assert.match(killed.replies[0] ?? "", /비활성화/);

        // 5. Rate limit blocks rapid repeat from same user
        const rateLimited = makeButtonInteraction({ userId: "222222222222222222" });
        await handleInteractionPipeline(client, rateLimited.interaction, { homeGuildId, rateLimiter: limiter });
        assert.match(rateLimited.replies[0] ?? "", /너무 빠릅니다/);
    } finally {
        runtimeStatus.setReady(prevReady);
        if (prevKillSwitch === undefined) delete process.env.KILL_SWITCH_ROLE_PANEL;
        else process.env.KILL_SWITCH_ROLE_PANEL = prevKillSwitch;
    }
});
