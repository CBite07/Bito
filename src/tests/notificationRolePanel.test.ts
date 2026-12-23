import assert from "node:assert/strict";
import test from "node:test";
import { PermissionFlagsBits, PermissionsBitField } from "discord.js";
import { resolveBrandConfig } from "../config/brand";
import { resolveFeatureConfig } from "../config/features";
import { InMemoryPhase2Store } from "../domains/phase2/memoryStore";
import {
    buildNotificationRolePanel,
    filterNotificationRecipients,
    NotificationRolePanelService,
} from "../features/notificationRolePanel";

test("notification role panel hides bus role when features.bus is false and shows it when true", async () => {
    const store = new InMemoryPhase2Store();
    const guildId = "100000000000000001";
    await store.upsertNotificationRole({
        guildId,
        roleKey: "meal",
        roleId: "200000000000000001",
        label: "오늘의 메뉴 알림",
        emoji: "🍱",
        enabled: true,
    });
    await store.upsertNotificationRole({
        guildId,
        roleKey: "assignments",
        roleId: "200000000000000002",
        label: "과제 알림",
        emoji: "📝",
        enabled: true,
    });
    await store.upsertNotificationRole({
        guildId,
        roleKey: "bus",
        roleId: "200000000000000003",
        label: "통학 버스 알림",
        emoji: "🚌",
        enabled: true,
    });

    const items = await store.listNotificationRoles(guildId);
    const brand = resolveBrandConfig({ env: {} });

    const busOffFeatures = resolveFeatureConfig({
        configFeatures: { meal: { enabled: true }, assignments: { enabled: true }, bus: { enabled: false }, role_panel: { enabled: true } },
        env: {},
    });
    const payloadOff = buildNotificationRolePanel({ items, features: busOffFeatures, brand });
    const buttonIdsOff = payloadOff.components.flatMap((row) =>
        row.toJSON().components.map((c) => ("custom_id" in c ? c.custom_id : "")),
    );
    assert.equal(buttonIdsOff.includes("notify_role_meal"), true);
    assert.equal(buttonIdsOff.includes("notify_role_assignments"), true);
    assert.equal(buttonIdsOff.includes("notify_role_bus"), false);

    const busOnFeatures = resolveFeatureConfig({
        configFeatures: { meal: { enabled: true }, assignments: { enabled: true }, bus: { enabled: true }, role_panel: { enabled: true } },
        env: {},
    });
    const payloadOn = buildNotificationRolePanel({ items, features: busOnFeatures, brand });
    const buttonIdsOn = payloadOn.components.flatMap((row) =>
        row.toJSON().components.map((c) => ("custom_id" in c ? c.custom_id : "")),
    );
    assert.equal(buttonIdsOn.includes("notify_role_bus"), true);
});

test("NotificationRolePanelService handles idempotent toggles, hierarchy errors, and Discord 403 safely", async () => {
    const store = new InMemoryPhase2Store();
    const guildId = "100000000000000001";
    const safeRoleId = "200000000000000001";
    const highRoleId = "200000000000000002";

    await store.upsertNotificationRole({
        guildId,
        roleKey: "meal",
        roleId: safeRoleId,
        label: "오늘의 메뉴 알림",
        enabled: true,
    });
    await store.upsertNotificationRole({
        guildId,
        roleKey: "announcements",
        roleId: highRoleId,
        label: "공지 알림",
        enabled: true,
    });

    const service = new NotificationRolePanelService({
        store,
        getFeatures: () => resolveFeatureConfig({
            configFeatures: { meal: { enabled: true }, role_panel: { enabled: true } },
            env: {},
        }),
    });

    const heldRoles = new Set<string>();
    const makeContext = (roleId: string, position: number, throw403 = false) => ({
        guildId,
        userId: "300000000000000001",
        botHighestPosition: 10,
        role: {
            id: roleId,
            managed: false,
            position,
            permissions: new PermissionsBitField([PermissionFlagsBits.ViewChannel]),
        },
        hasRole: () => heldRoles.has(roleId),
        addRole: async () => {
            if (throw403) throw Object.assign(new Error("Missing Permissions"), { status: 403, code: 50013 });
            heldRoles.add(roleId);
        },
        removeRole: async () => {
            if (throw403) throw Object.assign(new Error("Missing Permissions"), { status: 403, code: 50013 });
            heldRoles.delete(roleId);
        },
    });

    // Add -> Remove idempotently
    const added = await service.toggleRole("meal", makeContext(safeRoleId, 5));
    assert.equal(added.outcome, "added");
    assert.equal(heldRoles.has(safeRoleId), true);

    const removed = await service.toggleRole("meal", makeContext(safeRoleId, 5));
    assert.equal(removed.outcome, "removed");
    assert.equal(heldRoles.has(safeRoleId), false);

    // Bot hierarchy too low -> rejected cleanly
    const hierarchyBlocked = await service.toggleRole("announcements", makeContext(highRoleId, 12));
    assert.equal(hierarchyBlocked.outcome, "error");
    assert.match(hierarchyBlocked.message, /계층|권한|안전/);

    // Discord 403 -> graceful user message, no uncaught throw
    const forbidden = await service.toggleRole("meal", makeContext(safeRoleId, 5, true));
    assert.equal(forbidden.outcome, "error");
    assert.match(forbidden.message, /권한/);
});

test("filterNotificationRecipients includes only role holders who have not opted out or been DM-blocked", async () => {
    const store = new InMemoryPhase2Store();
    const guildId = "100000000000000001";
    const roleId = "200000000000000001";

    await store.upsertPreference({
        guildId,
        userId: "u-opted-out",
        dmOptOut: true,
        dmFailureCount: 0,
        dmBlockedAt: null,
        quietHoursStart: null,
        quietHoursEnd: null,
        assignmentLeadMinutes: [1440, 60],
    });
    await store.upsertPreference({
        guildId,
        userId: "u-blocked",
        dmOptOut: false,
        dmFailureCount: 1,
        dmBlockedAt: new Date("2026-12-22T00:00:00Z"),
        quietHoursStart: null,
        quietHoursEnd: null,
        assignmentLeadMinutes: [1440, 60],
    });

    const eligible = await filterNotificationRecipients({
        guildId,
        roleId,
        store,
        members: [
            { userId: "u-ok", isBot: false, roleIds: [roleId] },
            { userId: "u-no-role", isBot: false, roleIds: [] },
            { userId: "u-bot", isBot: true, roleIds: [roleId] },
            { userId: "u-opted-out", isBot: false, roleIds: [roleId] },
            { userId: "u-blocked", isBot: false, roleIds: [roleId] },
        ],
    });

    assert.deepEqual(eligible, ["u-ok"]);
});
