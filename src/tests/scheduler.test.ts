import assert from "node:assert/strict";
import test from "node:test";
import { AppScheduler } from "../infra/scheduler";

test("AppScheduler defaults to Asia/Seoul and prevents overlapping executions of the same job", async () => {
    const scheduler = new AppScheduler();
    assert.equal(scheduler.timeZone, "Asia/Seoul");

    let releaseFirst!: () => void;
    const firstGate = new Promise<void>((resolve) => {
        releaseFirst = resolve;
    });
    let runs = 0;

    scheduler.registerInterval({
        name: "meal-sync",
        intervalMs: 60_000,
        run: async () => {
            runs += 1;
            await firstGate;
        },
    });

    const firstPromise = scheduler.triggerNow("meal-sync");
    const secondOutcome = await scheduler.triggerNow("meal-sync");
    assert.equal(secondOutcome.skipped, true);
    assert.equal(runs, 1);

    releaseFirst();
    const firstOutcome = await firstPromise;
    assert.equal(firstOutcome.skipped, false);
    assert.equal(firstOutcome.succeeded, true);

    const snapshot = scheduler.getJobSnapshot("meal-sync");
    assert.ok(snapshot);
    assert.equal(snapshot.running, false);
    assert.equal(snapshot.skipCount, 1);
    assert.ok(snapshot.lastSucceededAt instanceof Date);

    await scheduler.stopAll();
});

test("AppScheduler records errors without crashing and validates cron expressions", async () => {
    const scheduler = new AppScheduler();

    assert.throws(
        () => scheduler.registerCron({ name: "bad", schedule: "not a cron", run: async () => undefined }),
        /cron/i,
    );

    scheduler.registerCron({
        name: "failing-job",
        schedule: "0 8 * * *",
        run: async () => {
            throw new Error("transient failure");
        },
    });

    const outcome = await scheduler.triggerNow("failing-job");
    assert.equal(outcome.succeeded, false);
    const snapshot = scheduler.getJobSnapshot("failing-job");
    assert.equal(snapshot?.lastError, "transient failure");

    await scheduler.stopAll();
});
