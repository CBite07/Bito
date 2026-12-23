import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import path from "node:path";
import test from "node:test";
import { PermissionFlagsBits, PermissionsBitField, SlashCommandBuilder, type ChatInputCommandInteraction } from "discord.js";
import { canActorAssignRole, isSafeAssignableRole } from "../utils/roleSafety";
import { SlidingWindowRateLimiter } from "../utils/rateLimit";
import { executeCommandSafely } from "../utils/command";
import { isFatalDatabaseError } from "../runtime/fatal";
import type { Command } from "../commands/type";

test("isSafeAssignableRole blocks @everyone, managed, high-position, and privileged roles", () => {
    const guildId = "100000000000000001";
    const safeRole = {
        id: "200000000000000001",
        managed: false,
        position: 5,
        permissions: new PermissionsBitField([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages]),
    };

    assert.equal(isSafeAssignableRole(safeRole, { guildId, botHighestPosition: 10 }), true);

    assert.equal(
        isSafeAssignableRole({ ...safeRole, id: guildId }, { guildId, botHighestPosition: 10 }),
        false,
        "@everyone must be rejected",
    );
    assert.equal(
        isSafeAssignableRole({ ...safeRole, managed: true }, { guildId, botHighestPosition: 10 }),
        false,
        "managed role must be rejected",
    );
    assert.equal(
        isSafeAssignableRole({ ...safeRole, position: 10 }, { guildId, botHighestPosition: 10 }),
        false,
        "role at bot highest position must be rejected",
    );

    const dangerousFlags = [
        PermissionFlagsBits.Administrator,
        PermissionFlagsBits.ManageRoles,
        PermissionFlagsBits.ManageGuild,
        PermissionFlagsBits.ManageChannels,
        PermissionFlagsBits.BanMembers,
        PermissionFlagsBits.KickMembers,
        PermissionFlagsBits.ModerateMembers,
        PermissionFlagsBits.MentionEveryone,
        PermissionFlagsBits.ManageWebhooks,
    ];
    for (const flag of dangerousFlags) {
        assert.equal(
            isSafeAssignableRole(
                { ...safeRole, permissions: new PermissionsBitField([flag]) },
                { guildId, botHighestPosition: 10 },
            ),
            false,
            `dangerous permission ${flag.toString()} must be rejected`,
        );
    }
});

test("canActorAssignRole enforces actor role hierarchy unless actor is Administrator", () => {
    assert.equal(
        canActorAssignRole({ actorIsAdmin: false, actorHighestPosition: 5, targetRolePosition: 5 }),
        false,
    );
    assert.equal(
        canActorAssignRole({ actorIsAdmin: false, actorHighestPosition: 6, targetRolePosition: 5 }),
        true,
    );
    assert.equal(
        canActorAssignRole({ actorIsAdmin: true, actorHighestPosition: 1, targetRolePosition: 5 }),
        true,
    );
});

test("executeCommandSafely fails closed when memberPermissions is null on restricted command", async () => {
    let executed = false;
    const replies: string[] = [];

    const restrictedCommand: Command = {
        data: new SlashCommandBuilder()
            .setName("잠금테스트")
            .setDescription("관리자 전용 테스트")
            .setDefaultMemberPermissions(PermissionFlagsBits.ManageChannels),
        async execute() {
            executed = true;
        },
    };

    const fakeInteraction = {
        guildId: "100000000000000001",
        memberPermissions: null,
        deferred: false,
        replied: false,
        user: { id: "300000000000000001" },
        async reply(payload: { content?: string }) {
            replies.push(payload.content ?? "");
        },
    } as unknown as ChatInputCommandInteraction;

    await executeCommandSafely(fakeInteraction, restrictedCommand);

    assert.equal(executed, false);
    assert.equal(replies.length, 1);
    assert.match(replies[0] ?? "", /권한/);
});

test("SlidingWindowRateLimiter enforces per-key quota, resets after window, and sweeps expired keys", () => {
    let now = 1_000;
    const limiter = new SlidingWindowRateLimiter({
        maxRequests: 2,
        windowMs: 5_000,
        nowFn: () => now,
    });

    assert.equal(limiter.consume("user-1").allowed, true);
    assert.equal(limiter.consume("user-1").allowed, true);
    const blocked = limiter.consume("user-1");
    assert.equal(blocked.allowed, false);
    assert.equal(blocked.retryAfterMs, 5_000);

    // Other user unaffected
    assert.equal(limiter.consume("user-2").allowed, true);

    now += 5_001;
    assert.equal(limiter.consume("user-1").allowed, true);
    limiter.sweep();
    assert.equal(limiter.size(), 1);
});

test("isFatalDatabaseError distinguishes connection/system failures from query constraint errors", () => {
    assert.equal(isFatalDatabaseError({ code: "08006" }), true);
    assert.equal(isFatalDatabaseError({ code: "57P01" }), true);
    assert.equal(isFatalDatabaseError({ code: "53300" }), true);
    assert.equal(isFatalDatabaseError({ code: "ECONNREFUSED" }), true);

    // Non-fatal query/data errors must NOT kill the bot process
    assert.equal(isFatalDatabaseError({ code: "23505" }), false);
    assert.equal(isFatalDatabaseError({ code: "22P02" }), false);
    assert.equal(isFatalDatabaseError({ code: "23503" }), false);
    assert.equal(isFatalDatabaseError(new Error("generic app error")), false);
});

test("scripts/db-backup.sh rejects invalid backup kind to prevent path traversal or wildcard deletion", () => {
    const scriptPath = path.join(process.cwd(), "scripts", "db-backup.sh");
    for (const badKind of ["../escape", "*", "daily;rm", "unknown"]) {
        assert.throws(
            () => {
                execFileSync("sh", [scriptPath, badKind], {
                    stdio: "pipe",
                    env: { ...process.env, DATABASE_URL: "postgresql://u:p@127.0.0.1:5432/db" },
                });
            },
            (err: unknown) => {
                const execErr = err as { status?: number; stderr?: Buffer };
                return execErr.status === 64 && /daily|deploy/.test(execErr.stderr?.toString("utf8") ?? "");
            },
            `expected db-backup.sh to reject kind=${badKind} with exit code 64`,
        );
    }
});
