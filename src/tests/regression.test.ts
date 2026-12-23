import assert from "node:assert/strict";
import test from "node:test";
import { Collection, PermissionFlagsBits, type Interaction } from "discord.js";
import type { Command } from "../commands/type";
import { handleInteractionPipeline } from "../pipeline/interactionPipeline";
import { runtimeStatus } from "../runtime/status";
import { loadCommandCatalog } from "../utils/commandRegistry";
import { parseEnv } from "../utils/env";
import { SlidingWindowRateLimiter } from "../utils/rateLimit";

test("command catalog registers exact 7 commands with admin permission gates intact", () => {
    const catalog = loadCommandCatalog();
    const names = catalog.commandBodies.map((cmd) => cmd.name);
    assert.deepEqual(
        names,
        ["상태", "역할선택창", "역할일괄부여", "잠금", "청소", "초대링크", "출석"].sort((a, b) => a.localeCompare(b)),
    );

    const byName = new Map(catalog.commandBodies.map((body) => [body.name, body]));
    assert.equal(byName.get("청소")?.default_member_permissions, PermissionFlagsBits.ManageMessages.toString());
    assert.equal(byName.get("잠금")?.default_member_permissions, PermissionFlagsBits.ManageChannels.toString());
    assert.equal(byName.get("역할일괄부여")?.default_member_permissions, PermissionFlagsBits.ManageRoles.toString());
    assert.equal(byName.get("역할선택창")?.default_member_permissions, PermissionFlagsBits.Administrator.toString());
    assert.equal(byName.get("상태")?.default_member_permissions, PermissionFlagsBits.ManageGuild.toString());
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

test("handleInteractionPipeline enforces readiness, home guild isolation, rate limit, and role_panel kill switch", async () => {
    const homeGuildId = "999999999999999999";
    const client = { commands: new Collection<string, Command>() };

    const makeButtonInteraction = (overrides: { guildId?: string; userId?: string; customId?: string } = {}) => {
        const replies: string[] = [];
        const interaction = {
            guildId: overrides.guildId ?? homeGuildId,
            user: { id: overrides.userId ?? "111111111111111111" },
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

        // 2. Foreign guild
        runtimeStatus.setReady(true);
        const foreign = makeButtonInteraction({ guildId: "888888888888888888" });
        await handleInteractionPipeline(client, foreign.interaction, { homeGuildId });
        assert.match(foreign.replies[0] ?? "", /지정된/);

        // 3. role_panel kill switch blocks role_assign buttons
        process.env.KILL_SWITCH_ROLE_PANEL = "true";
        const limiter = new SlidingWindowRateLimiter({ maxRequests: 1, windowMs: 10_000 });
        const killed = makeButtonInteraction({ userId: "222222222222222222" });
        await handleInteractionPipeline(client, killed.interaction, { homeGuildId, rateLimiter: limiter });
        assert.match(killed.replies[0] ?? "", /비활성화/);

        // 4. Rate limit blocks rapid repeat from same user
        const rateLimited = makeButtonInteraction({ userId: "222222222222222222" });
        await handleInteractionPipeline(client, rateLimited.interaction, { homeGuildId, rateLimiter: limiter });
        assert.match(rateLimited.replies[0] ?? "", /너무 빠릅니다/);
    } finally {
        runtimeStatus.setReady(prevReady);
        if (prevKillSwitch === undefined) delete process.env.KILL_SWITCH_ROLE_PANEL;
        else process.env.KILL_SWITCH_ROLE_PANEL = prevKillSwitch;
    }
});
