import assert from "node:assert/strict";
import test from "node:test";
import { SingleFlightCache } from "../infra/cache";
import { InMemoryStorage } from "../infra/storage/memory";

test("SingleFlightCache coalesces concurrent requests into a single loader execution", async () => {
    let loads = 0;
    const cache = new SingleFlightCache<string>({ ttlMs: 60_000, staleTtlMs: 300_000 });

    const results = await Promise.all(
        Array.from({ length: 5 }, () =>
            cache.getOrFetch("meal:2026-12-23", async () => {
                loads += 1;
                await new Promise((resolve) => setTimeout(resolve, 15));
                return { value: "김치찌개", etag: '"e1"' };
            }),
        ),
    );

    assert.equal(loads, 1);
    for (const entry of results) {
        assert.equal(entry.value, "김치찌개");
        assert.equal(entry.status, "fresh");
    }
});

test("SingleFlightCache revalidates with ETag (304) and falls back to stale cache on error", async () => {
    let now = 1_000;
    const seenEtags: Array<string | undefined> = [];
    const cache = new SingleFlightCache<{ items: string[] }>({
        ttlMs: 10_000,
        staleTtlMs: 60_000,
        nowFn: () => now,
    });

    const first = await cache.getOrFetch("bus:main", async (meta) => {
        seenEtags.push(meta.etag);
        return { value: { items: ["7분 후 도착"] }, etag: '"v1"' };
    });
    assert.equal(first.status, "fresh");

    // Advance past fresh TTL, return 304 notModified
    now += 15_000;
    const revalidated = await cache.getOrFetch("bus:main", async (meta) => {
        seenEtags.push(meta.etag);
        return { notModified: true, etag: '"v1"' };
    });
    assert.equal(revalidated.status, "revalidated");
    assert.deepEqual(revalidated.value, { items: ["7분 후 도착"] });
    assert.deepEqual(seenEtags, [undefined, '"v1"']);

    // Advance past fresh TTL again, upstream fails -> stale cache fallback
    now += 15_000;
    const stale = await cache.getOrFetch("bus:main", async () => {
        throw new Error("upstream down");
    });
    assert.equal(stale.status, "stale");
    assert.deepEqual(stale.value, { items: ["7분 후 도착"] });
    assert.match(stale.error?.message ?? "", /upstream down/);

    // Advance past staleTtlMs -> failure surfaces
    now += 70_000;
    await assert.rejects(
        () => cache.getOrFetch("bus:main", async () => { throw new Error("still down"); }),
        /still down/,
    );
});

test("InMemoryStorage supports snapshot persistence with TTL and full user data deletion", async () => {
    let now = 5_000;
    const storage = new InMemoryStorage({ nowFn: () => now });

    await storage.kv.set("daelim:meal:2026-12-23", { menu: ["돈까스"] }, 10_000);
    assert.deepEqual(await storage.kv.get("daelim:meal:2026-12-23"), { menu: ["돈까스"] });

    now += 11_000;
    assert.equal(await storage.kv.get("daelim:meal:2026-12-23"), null);

    await storage.profiles.upsert({
        guildId: "g1",
        userId: "u1",
        username: "홍길동",
        month: 5,
        day: 12,
        phone: "01012345678",
        instagram: "hong",
        everytime: "hong_et",
    });
    assert.equal((await storage.profiles.get("g1", "u1"))?.username, "홍길동");

    const deleted = await storage.deleteUserData("g1", "u1");
    assert.equal(deleted.profileDeleted, true);
    assert.equal(await storage.profiles.get("g1", "u1"), null);
});
