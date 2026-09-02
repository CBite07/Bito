import assert from "node:assert/strict";
import test from "node:test";
import { postFormWithRetry } from "../utils/http";

test("외부 API의 일시적 실패를 제한적으로 재시도한다", async () => {
    let requests = 0;
    const result = await postFormWithRetry<{ ok: boolean }>(
        "https://example.com/api",
        new URLSearchParams({ key: "value" }),
        {
            timeoutMs: 321,
            retries: 1,
            request: async (_url, body, config) => {
                requests += 1;
                assert.equal(config.timeout, 321);
                assert.equal(body, "key=value");
                if (requests === 1) throw new Error("temporary");
                return { ok: true };
            },
        },
    );
    assert.equal(result.ok, true);
    assert.equal(requests, 2);
});

test("재시도 한도 뒤에는 마지막 오류를 전달한다", async () => {
    let requests = 0;
    await assert.rejects(postFormWithRetry(
        "https://example.com/api",
        new URLSearchParams(),
        {
            timeoutMs: 20,
            retries: 0,
            request: async (_url, _body, config) => {
                requests += 1;
                assert.equal(config.timeout, 20);
                throw new Error("timeout");
            },
        },
    ), /timeout/);
    assert.equal(requests, 1);
});

test("재시도해도 해결되지 않는 4xx는 즉시 중단한다", async () => {
    let requests = 0;
    const clientError = Object.assign(new Error("bad request"), {
        isAxiosError: true,
        response: { status: 400 },
    });
    await assert.rejects(postFormWithRetry(
        "https://example.com/api",
        new URLSearchParams(),
        {
            retries: 3,
            request: async () => {
                requests += 1;
                throw clientError;
            },
        },
    ), /bad request/);
    assert.equal(requests, 1);
});
