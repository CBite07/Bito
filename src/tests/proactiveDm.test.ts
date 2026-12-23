import assert from "node:assert/strict";
import test from "node:test";
import { resolveBrandConfig } from "../config/brand";
import { AssignmentService } from "../domains/assignments/service";
import { InMemoryPhase2Store } from "../domains/phase2/memoryStore";
import {
    parseAssignmentText,
    parseBirthdayText,
    type NaturalLanguageAssignmentParser,
} from "../features/proactiveDm/parser";
import { ProactiveDmEngine } from "../features/proactiveDm/engine";

const GUILD_ID = "100000000000000001";
const USER_ID = "300000000000000010";
const NOW = new Date("2026-10-15T05:00:00.000Z"); // 2026-10-15 14:00 KST

test("deterministic parser parses birthdays and Korean assignments, falling back to optional NL parser + zod validation", async () => {
    assert.deepEqual(parseBirthdayText("5/12"), { month: 5, day: 12 });
    assert.deepEqual(parseBirthdayText("05월 12일"), { month: 5, day: 12 });
    assert.equal(parseBirthdayText("2월 30일"), null);
    assert.equal(parseBirthdayText("이상한텍스트"), null);

    // Deterministic assignment parsing (elective + major)
    let nlCalled = 0;
    const nlParser: NaturalLanguageAssignmentParser = {
        async parse() {
            nlCalled += 1;
            return {
                courseName: "현대미술의이해",
                title: "전시 감상문",
                isElective: true,
                dueAtIso: "2026-10-17T14:59:00.000Z",
            };
        },
    };

    const det1 = await parseAssignmentText("교양 심리학개론 독후감 내일 23:59", { now: NOW, nlParser });
    assert.ok(det1);
    assert.equal(det1.source, "deterministic");
    assert.equal(det1.draft.isElective, true);
    assert.equal(det1.draft.courseName, "심리학개론");
    assert.equal(det1.draft.title, "독후감");
    assert.equal(det1.draft.dueAt.toISOString(), "2026-10-16T14:59:00.000Z");
    assert.equal(nlCalled, 0, "NL parser must NOT be called when deterministic parser succeeds");

    const det2 = await parseAssignmentText("자료구조 | 스택 과제 | 오늘 23:59", { now: NOW, nlParser });
    assert.ok(det2);
    assert.equal(det2.draft.isElective, false);
    assert.equal(det2.draft.courseName, "자료구조");
    assert.equal(det2.draft.title, "스택 과제");
    assert.equal(det2.draft.dueAt.toISOString(), "2026-10-15T14:59:00.000Z");

    // Unstructured text falls back to optional NL parser + zod schema validation
    const nlResult = await parseAssignmentText("미술 교양 감상문 모레 밤까지 내야해", { now: NOW, nlParser });
    assert.ok(nlResult);
    assert.equal(nlResult.source, "nl");
    assert.equal(nlCalled, 1);
    assert.equal(nlResult.draft.courseName, "현대미술의이해");
    assert.equal(nlResult.draft.isElective, true);

    // Malformed NL parser output is rejected by zod schema
    const badNlParser: NaturalLanguageAssignmentParser = {
        async parse() {
            return { courseName: "", title: 123, isElective: "nope", dueAtIso: "invalid-date" };
        },
    };
    const badResult = await parseAssignmentText("자유 문장 입력", { now: NOW, nlParser: badNlParser });
    assert.equal(badResult, null);
});

test("proactive DM requires confirmation button before DB save and persists state across steps", async () => {
    const store = new InMemoryPhase2Store();
    const assignmentService = new AssignmentService({ store });
    const brand = resolveBrandConfig({ env: {} });
    const sentMessages: string[] = [];

    const engine = new ProactiveDmEngine({
        store,
        assignmentService,
        getBrand: () => brand,
        cooldownMs: 24 * 60 * 60_000,
        maxPrompts: 3,
    });

    // 1. Trigger assignment check-in prompt
    const promptRes = await engine.sendPrompt({
        guildId: GUILD_ID,
        userId: USER_ID,
        topic: "assignment_checkin",
        now: NOW,
        sendDm: async (payload) => {
            sentMessages.push(payload.content ?? payload.embeds?.[0]?.data.description ?? "");
        },
    });
    assert.equal(promptRes.status, "sent");
    assert.equal(sentMessages.length, 1);

    // 2. User replies in DM -> transitions to awaiting_assignment_confirm WITHOUT saving to DB yet
    const replyRes = await engine.handleDmTextReply({
        userId: USER_ID,
        username: "학생A",
        content: "교양 심리학개론 독후감 오늘 23:59",
        now: new Date(NOW.getTime() + 60_000),
    });
    assert.equal(replyRes.handled, true);
    assert.equal(replyRes.requiresConfirmation, true);
    assert.match(replyRes.message, /심리학개론/);
    assert.equal((await store.listUserAssignments(GUILD_ID, USER_ID)).length, 0, "must NOT save before confirm button");

    // 3. User clicks confirm button -> saves assignment to DB and resets state to idle
    const confirmRes = await engine.handleActionButton({
        guildId: GUILD_ID,
        userId: USER_ID,
        username: "학생A",
        topic: "assignment_checkin",
        action: "confirm",
        now: new Date(NOW.getTime() + 120_000),
    });
    assert.equal(confirmRes.ok, true);
    const saved = await store.listUserAssignments(GUILD_ID, USER_ID);
    assert.equal(saved.length, 1);
    assert.equal(saved[0].courseName, "심리학개론");
    assert.equal(saved[0].isElective, true);
    assert.equal((await store.getProactiveState(GUILD_ID, USER_ID, "assignment_checkin"))?.step, "idle");
});

test("proactive DM enforces cooldown, max prompts, snooze, topic dismiss, global opt-out, and Discord 50007 block", async () => {
    const store = new InMemoryPhase2Store();
    const assignmentService = new AssignmentService({ store });
    const brand = resolveBrandConfig({ env: {} });
    const engine = new ProactiveDmEngine({
        store,
        assignmentService,
        getBrand: () => brand,
        cooldownMs: 12 * 60 * 60_000, // 12h
        maxPrompts: 2,
    });

    let dmCount = 0;
    const sendOk = async () => {
        dmCount += 1;
    };

    // Prompt #1 succeeds
    const r1 = await engine.sendPrompt({ guildId: GUILD_ID, userId: USER_ID, topic: "birthday_onboarding", now: NOW, sendDm: sendOk });
    assert.equal(r1.status, "sent");
    assert.equal(dmCount, 1);

    // Within cooldown -> skipped
    const rCooldown = await engine.sendPrompt({
        guildId: GUILD_ID,
        userId: USER_ID,
        topic: "birthday_onboarding",
        now: new Date(NOW.getTime() + 2 * 60 * 60_000),
        sendDm: sendOk,
    });
    assert.equal(rCooldown.status, "skipped_cooldown");
    assert.equal(dmCount, 1);

    // User clicks "나중에" (snooze 24h)
    await engine.handleActionButton({
        guildId: GUILD_ID,
        userId: USER_ID,
        username: "학생A",
        topic: "birthday_onboarding",
        action: "snooze",
        now: new Date(NOW.getTime() + 3 * 60 * 60_000),
    });
    // 13h after prompt (past 12h cooldown, still within 24h snooze) -> skipped_snoozed
    const rSnoozed = await engine.sendPrompt({
        guildId: GUILD_ID,
        userId: USER_ID,
        topic: "birthday_onboarding",
        now: new Date(NOW.getTime() + 13 * 60 * 60_000),
        sendDm: sendOk,
    });
    assert.equal(rSnoozed.status, "skipped_snoozed");

    // 30h later -> Prompt #2 succeeds
    const r2 = await engine.sendPrompt({
        guildId: GUILD_ID,
        userId: USER_ID,
        topic: "birthday_onboarding",
        now: new Date(NOW.getTime() + 30 * 60 * 60_000),
        sendDm: sendOk,
    });
    assert.equal(r2.status, "sent");
    assert.equal(dmCount, 2);

    // 50h later -> hits maxPrompts (2)
    const rMax = await engine.sendPrompt({
        guildId: GUILD_ID,
        userId: USER_ID,
        topic: "birthday_onboarding",
        now: new Date(NOW.getTime() + 50 * 60 * 60_000),
        sendDm: sendOk,
    });
    assert.equal(rMax.status, "skipped_max_prompts");

    // Dismiss on assignment_checkin blocks future prompts for that topic
    await engine.handleActionButton({
        guildId: GUILD_ID,
        userId: USER_ID,
        username: "학생A",
        topic: "assignment_checkin",
        action: "dismiss",
        now: NOW,
    });
    const rDismissed = await engine.sendPrompt({
        guildId: GUILD_ID,
        userId: USER_ID,
        topic: "assignment_checkin",
        now: new Date(NOW.getTime() + 60 * 60 * 60_000),
        sendDm: sendOk,
    });
    assert.equal(rDismissed.status, "skipped_dismissed");

    // Global opt-out blocks all topics for another user
    const USER_OPT_OUT = "300000000000000011";
    await engine.handleActionButton({
        guildId: GUILD_ID,
        userId: USER_OPT_OUT,
        username: "학생B",
        topic: "birthday_onboarding",
        action: "optout",
        now: NOW,
    });
    const rOptOut = await engine.sendPrompt({
        guildId: GUILD_ID,
        userId: USER_OPT_OUT,
        topic: "assignment_checkin",
        now: NOW,
        sendDm: sendOk,
    });
    assert.equal(rOptOut.status, "skipped_opt_out");

    // Discord 50007 records failure count, blocks retries, and signals server Ephemeral fallback
    const USER_50007 = "300000000000000012";
    let attempts50007 = 0;
    const send50007 = async () => {
        attempts50007 += 1;
        throw Object.assign(new Error("Cannot send messages to this user"), { code: 50007 });
    };
    const r50007 = await engine.sendPrompt({
        guildId: GUILD_ID,
        userId: USER_50007,
        topic: "birthday_onboarding",
        now: NOW,
        sendDm: send50007,
    });
    assert.equal(r50007.status, "blocked_50007");
    assert.equal(r50007.fallbackServerNotice, true);
    assert.equal(attempts50007, 1);

    const prefBlocked = await store.getPreference(GUILD_ID, USER_50007);
    assert.equal(prefBlocked.dmFailureCount, 1);
    assert.ok(prefBlocked.dmBlockedAt instanceof Date);

    // Retry attempt is immediately skipped without calling sendDm again
    const rRetry = await engine.sendPrompt({
        guildId: GUILD_ID,
        userId: USER_50007,
        topic: "birthday_onboarding",
        now: new Date(NOW.getTime() + 100 * 60 * 60_000),
        sendDm: send50007,
    });
    assert.equal(rRetry.status, "skipped_dm_blocked");
    assert.equal(attempts50007, 1);
});

test("personal data deletion removes birthday, electives, assignments, and proactive DM state for requesting user only", async () => {
    const store = new InMemoryPhase2Store();
    const assignmentService = new AssignmentService({ store });

    await store.upsertBirthday(GUILD_ID, USER_ID, "학생A", 5, 12);
    await assignmentService.addPersonalElective(GUILD_ID, USER_ID, "심리학개론");
    await assignmentService.createAssignment({
        guildId: GUILD_ID,
        userId: USER_ID,
        courseName: "심리학개론",
        isElective: true,
        title: "리포트",
        dueAt: new Date(NOW.getTime() + 86_400_000),
    });
    await assignmentService.updateReminderPreferences(GUILD_ID, USER_ID, { dmOptOut: true });

    // Other user's data must remain intact
    const OTHER_USER = "300000000000000099";
    await store.upsertBirthday(GUILD_ID, OTHER_USER, "학생Z", 9, 1);

    const deleted = await store.deleteUserPersonalData(GUILD_ID, USER_ID, {
        profile: true,
        courses: true,
        assignments: true,
        preferences: true,
    });
    assert.equal(deleted.profileDeleted, true);
    assert.equal(deleted.coursesDeleted, 1);
    assert.equal(deleted.assignmentsDeleted, 1);
    assert.equal(deleted.preferencesDeleted, true);

    assert.equal(await store.getProfile(GUILD_ID, USER_ID), null);
    assert.equal((await store.listPersonalElectives(GUILD_ID, USER_ID)).length, 0);
    assert.equal((await store.listUserAssignments(GUILD_ID, USER_ID, true)).length, 0);
    assert.ok(await store.getProfile(GUILD_ID, OTHER_USER), "other user's profile must remain untouched");
});
