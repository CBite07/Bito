import assert from "node:assert/strict";
import test from "node:test";
import { createLogger, sanitizeObject, sanitizeText } from "../infra/logger";

test("sanitizeText masks secrets, DB URLs, bearer tokens, Discord tokens, and phone numbers", () => {
    const fakeSecret = "super-secret-bot-token-value-123456";
    const discordToken = ["MTIzNDU2Nzg5MDEyMzQ1Njc4", "GhIjKl", "abcdefghijklmnopqrstuvwxyz0123456789"].join(".");
    const input = [
        `token=${fakeSecret}`,
        `db=postgresql://bito:myP@ssw0rd@127.0.0.1:5432/bito?sslmode=require`,
        `auth=Bearer eyJhbGciOiJIUzI1NiJ9.payload.sig`,
        `discord=${discordToken}`,
        `phone=010-1234-5678 and 01098765432`,
    ].join(" | ");

    const sanitized = sanitizeText(input, [fakeSecret]);
    assert.equal(sanitized.includes(fakeSecret), false);
    assert.equal(sanitized.includes("myP@ssw0rd"), false);
    assert.equal(sanitized.includes("eyJhbGciOiJIUzI1NiJ9"), false);
    assert.equal(sanitized.includes(discordToken), false);
    assert.equal(sanitized.includes("010-1234-5678"), false);
    assert.equal(sanitized.includes("01098765432"), false);
    assert.match(sanitized, /\[REDACTED\]/);
});

test("sanitizeObject masks sensitive keys recursively and handles circular references safely", () => {
    const obj: Record<string, unknown> = {
        userId: "12345",
        phone: "010-2222-3333",
        instagram: "secret_insta",
        nested: {
            authorization: "Bearer abcdef123456",
            safeField: "ok",
        },
    };
    obj.self = obj;

    const clean = sanitizeObject(obj) as Record<string, unknown>;
    assert.equal(clean.userId, "12345");
    assert.equal(clean.phone, "[REDACTED]");
    assert.equal(clean.instagram, "[REDACTED]");
    assert.equal((clean.nested as Record<string, unknown>).authorization, "[REDACTED]");
    assert.equal((clean.nested as Record<string, unknown>).safeField, "ok");
    assert.equal(clean.self, "[Circular]");
});

test("createLogger outputs structured JSON, respects level threshold, and redacts Error secrets", () => {
    const lines: string[] = [];
    const logger = createLogger({
        scope: "test-scope",
        level: "info",
        format: "json",
        extraSecrets: ["my-live-token-xyz123456789"],
        write: (line) => lines.push(line),
    });

    logger.debug("should not emit");
    logger.info("hello", { password: "secret", ok: 1 });
    logger.error("boom", { error: new Error("failed with my-live-token-xyz123456789") });

    assert.equal(lines.length, 2);
    const first = JSON.parse(lines[0]) as Record<string, unknown>;
    assert.equal(first.level, "info");
    assert.equal(first.scope, "test-scope");
    assert.equal((first.meta as Record<string, unknown>).password, "[REDACTED]");
    assert.equal((first.meta as Record<string, unknown>).ok, 1);

    const second = JSON.parse(lines[1]) as Record<string, unknown>;
    assert.equal(second.level, "error");
    assert.equal(JSON.stringify(second).includes("my-live-token-xyz123456789"), false);
});
