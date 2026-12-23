import assert from "node:assert/strict";
import test from "node:test";
import {
    deleteLegacyCafeteriaMessages,
    isLegacyCafeteriaMessage,
    isUnknownChannelError,
    type LegacyMessage,
} from "../features/cafeteriaRetirement";
import { finalizeCafeteriaRetirement } from "../domains/system/repository";

function message(
    id: string,
    options: { authorId?: string; title?: string | null; onDelete?: () => Promise<unknown> } = {},
): LegacyMessage {
    return {
        id,
        authorId: options.authorId ?? "bito",
        firstEmbedTitle: options.title === undefined ? "🍽️ 대림대학교 학식 안내 (테스트)" : options.title,
        delete: options.onDelete ?? (async () => undefined),
    };
}

test("Bito가 작성한 기존 학식 임베드만 식별한다", () => {
    assert.equal(isLegacyCafeteriaMessage(message("1"), "bito"), true);
    assert.equal(isLegacyCafeteriaMessage(message("2", { authorId: "other" }), "bito"), false);
    assert.equal(isLegacyCafeteriaMessage(message("3", { title: "다른 Bito 안내" }), "bito"), false);
    assert.equal(isLegacyCafeteriaMessage(message("4", { title: null }), "bito"), false);
});

test("채널 전체를 페이지 순회하면서 학식 메시지만 삭제한다", async () => {
    const deleted: string[] = [];
    const firstPage = Array.from({ length: 100 }, (_, index) => message(String(200 - index), {
        authorId: index === 10 ? "other" : "bito",
        title: index === 20 ? "친구수첩" : undefined,
        onDelete: async () => { deleted.push(String(200 - index)); },
    }));
    const secondPage = [
        message("100", { onDelete: async () => { deleted.push("100"); } }),
        message("99", { authorId: "other", onDelete: async () => { deleted.push("99"); } }),
    ];
    const cursors: Array<string | undefined> = [];

    const result = await deleteLegacyCafeteriaMessages(async (before) => {
        cursors.push(before);
        return before ? secondPage : firstPage;
    }, "bito");

    assert.deepEqual(cursors, [undefined, "101"]);
    assert.equal(result.scanned, 102);
    assert.equal(result.deleted, 99);
    assert.equal(deleted.includes("99"), false);
    assert.equal(deleted.length, 99);
});

test("이미 삭제된 메시지는 허용하고 다른 삭제 실패는 전달한다", async () => {
    const alreadyDeleted = message("1", {
        onDelete: async () => { throw Object.assign(new Error("unknown message"), { code: 10008 }); },
    });
    assert.deepEqual(
        await deleteLegacyCafeteriaMessages(async () => [alreadyDeleted], "bito"),
        { scanned: 1, deleted: 0 },
    );

    const failed = message("2", { onDelete: async () => { throw new Error("forbidden"); } });
    await assert.rejects(
        deleteLegacyCafeteriaMessages(async () => [failed], "bito"),
        /forbidden/,
    );
});

test("DB에서는 cafeteria 이력만 지우고 birthday 이력을 보존한다", async () => {
    const deliveries = ["cafeteria", "birthday", "cafeteria"];
    const completedKeys = new Set<string>();
    const queries: string[] = [];
    const database = {
        async query(sql: string, values?: unknown[]) {
            queries.push(sql);
            if (sql.startsWith("DELETE")) {
                const before = deliveries.length;
                for (let index = deliveries.length - 1; index >= 0; index -= 1) {
                    if (deliveries[index] === "cafeteria") deliveries.splice(index, 1);
                }
                return { rowCount: before - deliveries.length };
            }
            if (sql.includes("INSERT INTO \"MaintenanceTask\"")) {
                completedKeys.add(String(values?.[0]));
                return { rowCount: 1 };
            }
            throw new Error(`예상하지 못한 SQL: ${sql}`);
        },
    } as unknown as Parameters<typeof finalizeCafeteriaRetirement>[0];

    const deleted = await finalizeCafeteriaRetirement(database, "retire-cafeteria-v1", { deletedMessages: 3 });
    assert.equal(deleted, 2);
    assert.deepEqual(deliveries, ["birthday"]);
    assert.equal(completedKeys.has("retire-cafeteria-v1"), true);
    assert.match(queries[0] ?? "", /WHERE kind = 'cafeteria'/);
});

test("Discord 오류 중 Unknown Channel(10003)만 식별한다", () => {
    assert.equal(isUnknownChannelError({ code: 10003 }), true);
    assert.equal(isUnknownChannelError({ code: 10008 }), false);
    assert.equal(isUnknownChannelError(new Error("network error")), false);
    assert.equal(isUnknownChannelError(null), false);
});

