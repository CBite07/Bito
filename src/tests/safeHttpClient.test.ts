import assert from "node:assert/strict";
import test from "node:test";
import {
    AdapterKilledError,
    CircuitBreakerOpenError,
    SafeHttpClient,
    type FetchLike,
} from "../infra/http/safe-client";

function makeResponse(status: number, body = "", headers: Record<string, string> = {}): Response {
    return new Response(body, { status, headers });
}

test("SafeHttpClient validates User-Agent with contact and enforces timeout upper bound", () => {
    assert.throws(
        () => new SafeHttpClient({ userAgent: "Mozilla/5.0" }),
        /연락처|contact|User-Agent/i,
    );
    assert.throws(
        () => new SafeHttpClient({ userAgent: "BitoBot/2.0 (+https://github.com/CBite07/Bito)", timeoutMs: 30_000 }),
        /timeout/i,
    );
});

test("SafeHttpClient enforces concurrency=1, minIntervalMs, and identifying User-Agent", async () => {
    let active = 0;
    let maxActive = 0;
    let now = 10_000;
    const sleeps: number[] = [];
    const seenHeaders: string[] = [];

    const fetchFn: FetchLike = async (_url, init) => {
        active += 1;
        maxActive = Math.max(maxActive, active);
        const headers = new Headers(init?.headers);
        seenHeaders.push(headers.get("user-agent") ?? "");
        // Simulate brief async work
        await Promise.resolve();
        now += 100;
        active -= 1;
        return makeResponse(200, JSON.stringify({ ok: true }), { "content-type": "application/json" });
    };

    const client = new SafeHttpClient({
        userAgent: "BitoBot/2.0 (+https://github.com/CBite07/Bito; contact: admin@example.com)",
        minIntervalMs: 500,
        timeoutMs: 5_000,
        maxRetries: 1,
        fetchFn,
        nowFn: () => now,
        sleepFn: async (ms) => {
            sleeps.push(ms);
            now += ms;
        },
    });

    const [a, b] = await Promise.all([
        client.getText("https://fixture.local/one"),
        client.getText("https://fixture.local/two"),
    ]);

    assert.equal(a.status, 200);
    assert.equal(b.status, 200);
    assert.equal(maxActive, 1, "concurrency must stay strictly 1");
    assert.equal(sleeps.length, 1);
    assert.ok(sleeps[0] >= 400, "second request must wait for minIntervalMs");
    assert.equal(seenHeaders[0], "BitoBot/2.0 (+https://github.com/CBite07/Bito; contact: admin@example.com)");
});

test("SafeHttpClient supports ETag / If-Modified-Since conditional requests and 304 responses", async () => {
    let capturedHeaders: Headers | null = null;
    const client = new SafeHttpClient({
        userAgent: "BitoBot/2.0 (+https://github.com/CBite07/Bito)",
        minIntervalMs: 0,
        fetchFn: async (_url, init) => {
            capturedHeaders = new Headers(init?.headers);
            return new Response(null, {
                status: 304,
                headers: { etag: '"v2"', "last-modified": "Wed, 23 Dec 2026 00:00:00 GMT" },
            });
        },
    });

    const result = await client.getText("https://fixture.local/menu", {
        etag: '"v1"',
        lastModified: "Tue, 22 Dec 2026 00:00:00 GMT",
    });

    assert.equal(result.notModified, true);
    assert.equal(result.status, 304);
    assert.equal(result.etag, '"v2"');
    assert.equal(capturedHeaders!.get("if-none-match"), '"v1"');
    assert.equal(capturedHeaders!.get("if-modified-since"), "Tue, 22 Dec 2026 00:00:00 GMT");
});

test("SafeHttpClient retries transient failures with exponential backoff + jitter and does not retry 404", async () => {
    let calls = 0;
    const sleeps: number[] = [];

    const client = new SafeHttpClient({
        userAgent: "BitoBot/2.0 (+https://github.com/CBite07/Bito)",
        minIntervalMs: 0,
        maxRetries: 2,
        baseBackoffMs: 200,
        jitterRatio: 0.5,
        randomFn: () => 0.5,
        sleepFn: async (ms) => {
            sleeps.push(ms);
        },
        fetchFn: async () => {
            calls += 1;
            if (calls <= 2) return makeResponse(503, "unavailable");
            return makeResponse(200, "ok");
        },
    });

    const ok = await client.getText("https://fixture.local/flaky");
    assert.equal(ok.body, "ok");
    assert.equal(calls, 3);
    assert.equal(sleeps.length, 2);
    // attempt 0: 200 * 1 + 0.5 * 100 = 250; attempt 1: 200 * 2 + 0.5 * 200 = 500
    assert.equal(sleeps[0], 250);
    assert.equal(sleeps[1], 500);

    // 404 must not retry
    let notFoundCalls = 0;
    const client404 = new SafeHttpClient({
        userAgent: "BitoBot/2.0 (+https://github.com/CBite07/Bito)",
        minIntervalMs: 0,
        maxRetries: 2,
        fetchFn: async () => {
            notFoundCalls += 1;
            return makeResponse(404, "missing");
        },
    });
    await assert.rejects(() => client404.getText("https://fixture.local/404"), /404/);
    assert.equal(notFoundCalls, 1);
});

test("SafeHttpClient circuit breaker opens on consecutive failures and recovers after cooldown", async () => {
    let now = 1_000;
    let shouldFail = true;
    let calls = 0;

    const client = new SafeHttpClient({
        userAgent: "BitoBot/2.0 (+https://github.com/CBite07/Bito)",
        minIntervalMs: 0,
        maxRetries: 0,
        failureThreshold: 2,
        circuitCooldownMs: 30_000,
        nowFn: () => now,
        sleepFn: async () => undefined,
        fetchFn: async () => {
            calls += 1;
            if (shouldFail) return makeResponse(500, "err");
            return makeResponse(200, "recovered");
        },
    });

    await assert.rejects(() => client.getText("https://fixture.local/cb"));
    await assert.rejects(() => client.getText("https://fixture.local/cb"));
    assert.equal(client.getCircuitState(), "OPEN");
    assert.equal(calls, 2);

    // Blocked without hitting fetchFn
    await assert.rejects(
        () => client.getText("https://fixture.local/cb"),
        (err) => err instanceof CircuitBreakerOpenError,
    );
    assert.equal(calls, 2);

    // Advance past cooldown -> half-open probe succeeds -> closes circuit
    now += 31_000;
    shouldFail = false;
    const recovered = await client.getText("https://fixture.local/cb");
    assert.equal(recovered.body, "recovered");
    assert.equal(client.getCircuitState(), "CLOSED");
    assert.equal(calls, 3);
});

test("SafeHttpClient blocks all requests immediately when kill switch is enabled", async () => {
    let calls = 0;
    let killed = true;
    const client = new SafeHttpClient({
        userAgent: "BitoBot/2.0 (+https://github.com/CBite07/Bito)",
        minIntervalMs: 0,
        killSwitch: () => killed,
        fetchFn: async () => {
            calls += 1;
            return makeResponse(200, "live");
        },
    });

    await assert.rejects(
        () => client.getText("https://fixture.local/killed"),
        (err) => err instanceof AdapterKilledError,
    );
    assert.equal(calls, 0);

    killed = false;
    const res = await client.getText("https://fixture.local/killed");
    assert.equal(res.body, "live");
    assert.equal(calls, 1);
});
