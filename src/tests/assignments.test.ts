import assert from "node:assert/strict";
import test from "node:test";
import { InMemoryPhase2Store } from "../domains/phase2/memoryStore";
import {
    AssignmentService,
    isWithinQuietHoursKst,
    parseKstDateTimeInput,
} from "../domains/assignments/service";

const GUILD_ID = "100000000000000001";
const USER_A = "300000000000000001";
const USER_B = "300000000000000002";

test("separates common/major courses (dept/grade + subscription) from per-user personal electives (CRUD)", async () => {
    const store = new InMemoryPhase2Store();
    const service = new AssignmentService({ store });

    const commonCourse = await service.registerCommonCourse({
        guildId: GUILD_ID,
        name: "자료구조",
        kind: "major",
        department: "컴퓨터정보학부",
        grade: 2,
    });
    await service.registerCommonCourse({
        guildId: GUILD_ID,
        name: "기초회계",
        kind: "common",
        department: "경영학과",
        grade: 1,
    });

    const filtered = await service.listCommonCourses(GUILD_ID, { department: "컴퓨터정보학부", grade: 2 });
    assert.equal(filtered.length, 1);
    assert.equal(filtered[0].name, "자료구조");

    await service.subscribeCommonCourse(GUILD_ID, USER_A, commonCourse.id);
    assert.deepEqual(await service.listSubscribedCourseIds(GUILD_ID, USER_A), [commonCourse.id]);

    // Personal electives are strictly isolated per user
    await service.addPersonalElective(GUILD_ID, USER_A, "심리학개론");
    await service.addPersonalElective(GUILD_ID, USER_B, "영화의이해");

    assert.deepEqual(
        (await service.listPersonalElectives(GUILD_ID, USER_A)).map((c) => c.name),
        ["심리학개론"],
    );
    assert.deepEqual(
        (await service.listPersonalElectives(GUILD_ID, USER_B)).map((c) => c.name),
        ["영화의이해"],
    );

    // Update & delete personal elective
    assert.equal(await service.renamePersonalElective(GUILD_ID, USER_A, "심리학개론", "현대심리학"), true);
    assert.equal(await service.renamePersonalElective(GUILD_ID, USER_B, "현대심리학", "침범시도"), false);
    assert.deepEqual(
        (await service.listPersonalElectives(GUILD_ID, USER_A)).map((c) => c.name),
        ["현대심리학"],
    );
    assert.equal(await service.deletePersonalElective(GUILD_ID, USER_A, "현대심리학"), true);
    assert.equal((await service.listPersonalElectives(GUILD_ID, USER_A)).length, 0);
});

test("elective assignment reminders fire at D-1 and H-1 in Asia/Seoul and never duplicate across bot restarts", async () => {
    const store = new InMemoryPhase2Store();
    const service1 = new AssignmentService({ store });

    // Due: 2026-10-15 23:59 KST (= 2026-10-15T14:59:00Z)
    const dueAt = parseKstDateTimeInput("2026-10-15 23:59");
    assert.ok(dueAt);
    assert.equal(dueAt.toISOString(), "2026-10-15T14:59:00.000Z");

    const assignment = await service1.createAssignment({
        guildId: GUILD_ID,
        userId: USER_A,
        courseName: "심리학개론",
        isElective: true,
        title: "독후감 리포트",
        dueAt,
    });

    const sent: Array<{ userId: string; stageKey: string; assignmentId: string }> = [];
    const sendDm = async (payload: { userId: string; stageKey: string; assignment: { id: string } }) => {
        sent.push({ userId: payload.userId, stageKey: payload.stageKey, assignmentId: payload.assignment.id });
    };

    // 25 hours before due (2026-10-14 22:59 KST) -> too early
    const tooEarly = new Date("2026-10-14T13:59:00.000Z");
    await service1.dispatchDueReminders(GUILD_ID, { now: tooEarly, sendDm });
    assert.equal(sent.length, 0);

    // 23h 30m before due (2026-10-15 00:29 KST) -> D-1 triggers once
    const atD1 = new Date("2026-10-14T15:29:00.000Z");
    await service1.dispatchDueReminders(GUILD_ID, { now: atD1, sendDm });
    assert.equal(sent.length, 1);
    assert.equal(sent[0].stageKey, "D-1");
    assert.equal(sent[0].assignmentId, assignment.id);

    // Simulate bot restart with brand-new AssignmentService instance backed by same store
    const serviceAfterRestart = new AssignmentService({ store });
    await serviceAfterRestart.dispatchDueReminders(GUILD_ID, { now: new Date("2026-10-14T16:00:00.000Z"), sendDm });
    assert.equal(sent.length, 1, "D-1 must NOT duplicate after bot restart");

    // 50 minutes before due (2026-10-15 23:09 KST) -> H-1 triggers once
    const atH1 = new Date("2026-10-15T14:09:00.000Z");
    await serviceAfterRestart.dispatchDueReminders(GUILD_ID, { now: atH1, sendDm });
    assert.equal(sent.length, 2);
    assert.equal(sent[1].stageKey, "H-1");

    // Second restart during H-1 window -> still no duplicate
    const serviceThirdBoot = new AssignmentService({ store });
    await serviceThirdBoot.dispatchDueReminders(GUILD_ID, { now: new Date("2026-10-15T14:20:00.000Z"), sendDm });
    assert.equal(sent.length, 2, "H-1 must NOT duplicate after second restart");
});

test("supports custom lead times, quiet hours (wrap-around KST), snooze, completion, opt-out, role filter, and Discord 50007", async () => {
    const store = new InMemoryPhase2Store();
    const service = new AssignmentService({ store });

    // Quiet hours check (23:00..07:00 KST)
    assert.equal(isWithinQuietHoursKst(new Date("2026-10-15T14:30:00.000Z"), 23, 7), true);  // 23:30 KST
    assert.equal(isWithinQuietHoursKst(new Date("2026-10-15T21:30:00.000Z"), 23, 7), true);  // 06:30 KST
    assert.equal(isWithinQuietHoursKst(new Date("2026-10-15T22:00:00.000Z"), 23, 7), false); // 07:00 KST
    assert.equal(isWithinQuietHoursKst(new Date("2026-10-15T05:00:00.000Z"), 23, 7), false); // 14:00 KST

    // Configure USER_A with quiet hours 23..7 KST and custom lead [180, 60]
    await service.updateReminderPreferences(GUILD_ID, USER_A, {
        quietHoursStart: 23,
        quietHoursEnd: 7,
        assignmentLeadMinutes: [180, 60],
    });

    // Due: 2026-10-16 09:00 KST (= 2026-10-16T00:00:00Z)
    const dueAt = new Date("2026-10-16T00:00:00.000Z");
    const assignmentA = await service.createAssignment({
        guildId: GUILD_ID,
        userId: USER_A,
        courseName: "자료구조",
        isElective: false,
        title: "스택 구현",
        dueAt,
    });

    const sent: Array<{ userId: string; stageKey: string }> = [];
    const sendDm = async (payload: { userId: string; stageKey: string }) => {
        sent.push({ userId: payload.userId, stageKey: payload.stageKey });
    };

    // 06:30 KST (150m left, inside M-180 window) -> suppressed by quiet hours
    await service.dispatchDueReminders(GUILD_ID, {
        now: new Date("2026-10-15T21:30:00.000Z"),
        sendDm,
    });
    assert.equal(sent.length, 0);

    // 07:05 KST (115m left, quiet hours ended) -> M-180 now delivers!
    await service.dispatchDueReminders(GUILD_ID, {
        now: new Date("2026-10-15T22:05:00.000Z"),
        sendDm,
    });
    assert.deepEqual(sent, [{ userId: USER_A, stageKey: "M-180" }]);

    // User snoozes for 30 minutes at 07:10 KST (snoozedUntil = 07:40 KST)
    await service.snoozeAssignment(GUILD_ID, USER_A, assignmentA.id, 30, new Date("2026-10-15T22:10:00.000Z"));

    // At 07:25 KST -> still snoozed
    await service.dispatchDueReminders(GUILD_ID, {
        now: new Date("2026-10-15T22:25:00.000Z"),
        sendDm,
    });
    assert.equal(sent.length, 1);

    // At 07:45 KST -> snooze expired, fires one-shot SNOOZE reminder
    await service.dispatchDueReminders(GUILD_ID, {
        now: new Date("2026-10-15T22:45:00.000Z"),
        sendDm,
    });
    assert.equal(sent.length, 2);
    assert.ok(sent[1].stageKey.startsWith("SNOOZE-"));

    // Mark completed -> H-1 at 08:15 KST must NOT fire
    await service.completeAssignment(GUILD_ID, USER_A, assignmentA.id, new Date("2026-10-15T23:00:00.000Z"));
    await service.dispatchDueReminders(GUILD_ID, {
        now: new Date("2026-10-15T23:15:00.000Z"),
        sendDm,
    });
    assert.equal(sent.length, 2);

    // USER_B hits Discord 50007 (Cannot send messages to this user) -> blocked, no retries
    await service.createAssignment({
        guildId: GUILD_ID,
        userId: USER_B,
        courseName: "영어회화",
        isElective: true,
        title: "발표 대본",
        dueAt: new Date("2026-10-16T05:00:00.000Z"), // 14:00 KST
    });

    let dmAttemptsForB = 0;
    const sendWith50007 = async () => {
        dmAttemptsForB += 1;
        const err = Object.assign(new Error("Cannot send messages to this user"), { code: 50007 });
        throw err;
    };

    // Allowed role filter excludes USER_B when not in set
    await service.dispatchDueReminders(GUILD_ID, {
        now: new Date("2026-10-16T04:15:00.000Z"), // 13:15 KST (H-1)
        allowedRoleUserIds: new Set([USER_A]),
        sendDm: sendWith50007,
    });
    assert.equal(dmAttemptsForB, 0);

    // Now USER_B has role -> attempts once, hits 50007, marks dmBlockedAt
    await service.dispatchDueReminders(GUILD_ID, {
        now: new Date("2026-10-16T04:15:00.000Z"),
        allowedRoleUserIds: new Set([USER_B]),
        sendDm: sendWith50007,
    });
    assert.equal(dmAttemptsForB, 1);

    const prefB = await store.getPreference(GUILD_ID, USER_B);
    assert.equal(prefB.dmFailureCount, 1);
    assert.ok(prefB.dmBlockedAt instanceof Date);

    // Next tick does NOT retry USER_B
    await service.dispatchDueReminders(GUILD_ID, {
        now: new Date("2026-10-16T04:20:00.000Z"),
        allowedRoleUserIds: new Set([USER_B]),
        sendDm: sendWith50007,
    });
    assert.equal(dmAttemptsForB, 1);
});
