import { Client, GuildMember, VoiceState } from "discord.js";
import { loadConfig } from "../utils/config";
import {
    AttendanceActiveSessionRow,
    deleteAttendanceSession,
    formatAttendanceLocalDate,
    getAttendanceActiveSession,
    getAttendanceUser,
    listAttendanceActiveSessions,
    listAttendanceUsers,
    settleActiveAttendanceSession,
    startAttendanceSession,
    updateAttendanceSessionChannel,
    updateAttendanceTier,
} from "../domains/attendance/repository";
import { loadEnv } from "../utils/env";
import { getLogger } from "../infra/logger";
import type { AppScheduler } from "../infra/scheduler";
import { reportFatalDatabaseError } from "../runtime/fatal";

const logger = getLogger("attendance");

export type AttendanceTier = {
    key: string;
    label: string;
    requiredHours: number;
    requiredSeconds: number;
    roleId: string | null;
};

export type AttendanceSettings = {
    enabled: boolean;
    timeZone: string;
    dailyGoalSec: number;
    lifetimeCapSec: number;
    leaderboardLimit: number;
    tiers: AttendanceTier[];
};

const DEFAULT_TIERS: Array<Omit<AttendanceTier, "requiredSeconds" | "roleId"> & { roleId?: string }> = [
    { key: "iron", label: "아이언", requiredHours: 5 },
    { key: "bronze", label: "브론즈", requiredHours: 10 },
    { key: "silver", label: "실버", requiredHours: 30 },
    { key: "gold", label: "골드", requiredHours: 50 },
    { key: "platinum", label: "플래티넘", requiredHours: 100 },
    { key: "emerald", label: "에메랄드", requiredHours: 500 },
    { key: "diamond", label: "다이아몬드", requiredHours: 1000 },
];

let trackerStarted = false;
let tickTimer: NodeJS.Timeout | null = null;
let tierReconcileTimer: NodeJS.Timeout | null = null;
let tickRunning = false;
let voiceStateListener: ((oldState: VoiceState, newState: VoiceState) => void) | null = null;

function positiveIntOrDefault(value: unknown, defaultValue: number): number {
    if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
        return defaultValue;
    }
    return Math.floor(value);
}

export function readAttendanceSettings(): AttendanceSettings {
    const attendanceConfig = loadConfig().attendance;
    const rawTiers = Array.isArray(attendanceConfig?.tiers) && attendanceConfig.tiers.length > 0
        ? attendanceConfig.tiers
        : DEFAULT_TIERS;

    const tiers = rawTiers
        .filter((tier) => tier.key && tier.label && Number.isFinite(tier.requiredHours) && tier.requiredHours > 0)
        .map((tier) => ({
            key: tier.key,
            label: tier.label,
            requiredHours: tier.requiredHours,
            requiredSeconds: Math.floor(tier.requiredHours * 60 * 60),
            roleId: tier.roleId?.trim() || null,
        }))
        .sort((a, b) => a.requiredSeconds - b.requiredSeconds);

    return {
        enabled: attendanceConfig?.enabled !== false,
        timeZone: attendanceConfig?.timeZone || "Asia/Seoul",
        dailyGoalSec: positiveIntOrDefault(attendanceConfig?.dailyGoalSec, 60 * 60),
        lifetimeCapSec: positiveIntOrDefault(attendanceConfig?.lifetimeCapSec, 1000 * 60 * 60),
        leaderboardLimit: positiveIntOrDefault(attendanceConfig?.leaderboardLimit, 10),
        tiers,
    };
}

export function getAttendanceTier(totalSeconds: number, settings = readAttendanceSettings()): AttendanceTier | null {
    let current: AttendanceTier | null = null;
    for (const tier of settings.tiers) {
        if (totalSeconds >= tier.requiredSeconds) {
            current = tier;
        }
    }
    return current;
}

export function getNextAttendanceTier(totalSeconds: number, settings = readAttendanceSettings()): AttendanceTier | null {
    return settings.tiers.find((tier) => totalSeconds < tier.requiredSeconds) ?? null;
}

export function getTodayAttendanceDate(settings = readAttendanceSettings()): string {
    return formatAttendanceLocalDate(new Date(), settings.timeZone);
}

export function formatAttendanceDuration(totalSeconds: number): string {
    const seconds = Math.max(0, Math.floor(totalSeconds));
    const hours = Math.floor(seconds / 3600);
    const minutes = Math.floor((seconds % 3600) / 60);

    if (hours <= 0) {
        return `${minutes}분`;
    }

    return `${hours}시간 ${minutes}분`;
}

function getVoiceUsername(state: VoiceState): string {
    return state.member?.displayName || state.member?.user.username || state.id;
}

function isTrackableVoiceState(state: VoiceState): boolean {
    return !!state.guild && state.guild.id === loadEnv().HOME_GUILD_ID && !!state.channelId && !state.member?.user.bot;
}

async function canCreateSession(guildId: string, userId: string, settings: AttendanceSettings): Promise<boolean> {
    const user = await getAttendanceUser(guildId, userId);
    return (user?.totalSeconds ?? 0) < settings.lifetimeCapSec;
}

async function syncAttendanceTierRole(
    client: Client,
    guildId: string,
    userId: string,
    tier: AttendanceTier | null,
    previousRoleId: string | null,
    settings: AttendanceSettings,
): Promise<boolean> {
    const configuredRoleIds = settings.tiers
        .map((entry) => entry.roleId)
        .filter((roleId): roleId is string => !!roleId);
    if (previousRoleId && !configuredRoleIds.includes(previousRoleId)) configuredRoleIds.push(previousRoleId);

    if (configuredRoleIds.length === 0) return true;

    const guild = client.guilds.cache.get(guildId);
    if (!guild) return false;

    let member: GuildMember;
    try {
        member = await guild.members.fetch(userId);
    } catch (error) {
        logger.warn("등급 역할 동기화 대상 멤버를 찾을 수 없음", { guildId, userId, error });
        return false;
    }

    const nextRoleId = tier?.roleId ?? null;
    const removeRoleIds = configuredRoleIds.filter((roleId) => roleId !== nextRoleId && member.roles.cache.has(roleId));

    try {
        for (const roleId of removeRoleIds) {
            await member.roles.remove(roleId);
        }

        if (nextRoleId && !member.roles.cache.has(nextRoleId)) {
            await member.roles.add(nextRoleId);
        }

        if (tier && !nextRoleId) {
            logger.info("등급 roleId가 비어 있어 역할 부여 건너뜀", { tierLabel: tier.label, userId });
        }
        return true;
    } catch (error) {
        logger.error("등급 역할 동기화 실패", { guildId, userId, error });
        return false;
    }
}

async function applyTierAfterSettlement(
    client: Client,
    guildId: string,
    userId: string,
    totalSeconds: number,
    previousTierKey: string | null,
    previousTierRoleId: string | null,
    settings: AttendanceSettings,
): Promise<void> {
    const nextTier = getAttendanceTier(totalSeconds, settings);
    const nextTierKey = nextTier?.key ?? null;

    const nextRoleId = nextTier?.roleId ?? null;
    if (nextTierKey !== previousTierKey || nextRoleId !== previousTierRoleId) {
        const synced = await syncAttendanceTierRole(client, guildId, userId, nextTier, previousTierRoleId, settings);
        if (synced) await updateAttendanceTier(guildId, userId, nextTierKey, nextRoleId);
    }
}

async function settleStoredSession(
    client: Client,
    session: AttendanceActiveSessionRow,
    username: string,
    now: Date,
    removeAfterSettlement: boolean,
): Promise<void> {
    const settings = readAttendanceSettings();
    if (!settings.enabled) return;

    const activeResult = await settleActiveAttendanceSession({
        guildId: session.guildId,
        userId: session.userId,
        username,
        to: now,
        timeZone: settings.timeZone,
        dailyGoalSec: settings.dailyGoalSec,
        lifetimeCapSec: settings.lifetimeCapSec,
        removeAfterSettlement,
    });
    if (!activeResult) return;
    const result = activeResult.settlement;

    await applyTierAfterSettlement(
        client,
        session.guildId,
        session.userId,
        result.totalSeconds,
        result.tierKey,
        result.tierRoleId,
        settings,
    );

}

async function beginAttendanceSession(state: VoiceState, now: Date): Promise<void> {
    if (!isTrackableVoiceState(state)) return;

    const settings = readAttendanceSettings();
    if (!settings.enabled) return;

    if (!(await canCreateSession(state.guild.id, state.id, settings))) {
        await deleteAttendanceSession(state.guild.id, state.id);
        return;
    }

    await startAttendanceSession({
        guildId: state.guild.id,
        userId: state.id,
        username: getVoiceUsername(state),
        channelId: state.channelId as string,
        startedAt: now,
    });
}

async function settleStateSession(
    client: Client,
    state: VoiceState,
    now: Date,
    removeAfterSettlement: boolean,
): Promise<void> {
    const session = await getAttendanceActiveSession(state.guild.id, state.id);
    if (!session) return;

    await settleStoredSession(client, session, getVoiceUsername(state), now, removeAfterSettlement);
}

export async function handleAttendanceVoiceStateUpdate(
    client: Client,
    oldState: VoiceState,
    newState: VoiceState,
): Promise<void> {
    if (oldState.channelId === newState.channelId) return;
    if (oldState.member?.user.bot || newState.member?.user.bot) return;

    const now = new Date();

    if (!oldState.channelId && newState.channelId) {
        await beginAttendanceSession(newState, now);
        return;
    }

    if (oldState.channelId && !newState.channelId) {
        await settleStateSession(client, oldState, now, true);
        return;
    }

    if (oldState.channelId && newState.channelId) {
        await settleStateSession(client, oldState, now, false);
        const active = await getAttendanceActiveSession(newState.guild.id, newState.id);
        if (active) {
            await updateAttendanceSessionChannel(newState.guild.id, newState.id, newState.channelId);
        } else {
            await beginAttendanceSession(newState, now);
        }
    }
}

async function tickActiveAttendanceSessions(client: Client): Promise<void> {
    if (tickRunning) return;
    tickRunning = true;

    try {
        const now = new Date();
        const homeGuildId = loadEnv().HOME_GUILD_ID;
        const sessions = (await listAttendanceActiveSessions()).filter((session) => session.guildId === homeGuildId);

        for (const session of sessions) {
            const guild = client.guilds.cache.get(session.guildId);
            const voiceState = guild?.voiceStates.cache.get(session.userId);

            if (!guild || !voiceState?.channelId) {
                await deleteAttendanceSession(session.guildId, session.userId);
                continue;
            }

            await settleStoredSession(
                client,
                session,
                voiceState.member?.displayName || voiceState.member?.user.username || session.userId,
                now,
                false,
            );

            const active = await getAttendanceActiveSession(session.guildId, session.userId);
            if (active && active.channelId !== voiceState.channelId) {
                await updateAttendanceSessionChannel(session.guildId, session.userId, voiceState.channelId);
            }
        }
    } catch (error) {
        logger.error("출석 정산 tick 실패", { error });
        reportFatalDatabaseError(error, "출석 정산 중 PostgreSQL 장애");
    } finally {
        tickRunning = false;
    }
}

async function recoverAttendanceSessions(client: Client): Promise<void> {
    const now = new Date();
    const homeGuildId = loadEnv().HOME_GUILD_ID;
    const activeSessions = (await listAttendanceActiveSessions()).filter((session) => session.guildId === homeGuildId);
    // 봇이 꺼져 있던 시간은 출석으로 추정하지 않는다. 모든 오래된 세션을 폐기하고
    // Discord가 현재 보고하는 음성 상태에서 새 세션을 시작한다.
    for (const session of activeSessions) {
        await deleteAttendanceSession(session.guildId, session.userId);
    }

    const guild = client.guilds.cache.get(homeGuildId);
    for (const voiceState of guild?.voiceStates.cache.values() ?? []) {
        if (!isTrackableVoiceState(voiceState)) continue;
        await beginAttendanceSession(voiceState, now);
    }
}

async function reconcileAttendanceRoles(client: Client): Promise<void> {
    const settings = readAttendanceSettings();
    const homeGuildId = loadEnv().HOME_GUILD_ID;
    const users = (await listAttendanceUsers()).filter((user) => user.guildId === homeGuildId);
    for (let index = 0; index < users.length; index += 1) {
        const user = users[index];
        const tier = getAttendanceTier(user.totalSeconds, settings);
        const nextKey = tier?.key ?? null;
        const nextRoleId = tier?.roleId ?? null;
        const synced = await syncAttendanceTierRole(client, user.guildId, user.userId, tier, user.tierRoleId, settings);
        if (synced && (nextKey !== user.tierKey || nextRoleId !== user.tierRoleId)) {
            await updateAttendanceTier(user.guildId, user.userId, nextKey, nextRoleId);
        }
        if (index + 1 < users.length) {
            await new Promise<void>((resolve) => {
                const timer = setTimeout(resolve, 150);
                timer.unref?.();
            });
        }
    }
}

export async function startAttendanceTracker(client: Client, scheduler?: AppScheduler): Promise<void> {
    const settings = readAttendanceSettings();
    if (!settings.enabled) {
        logger.info("attendance.enabled=false 이므로 출석 추적을 시작하지 않습니다.");
        return;
    }

    if (trackerStarted) return;
    trackerStarted = true;

    voiceStateListener = (oldState, newState) => {
        handleAttendanceVoiceStateUpdate(client, oldState, newState).catch((error) => {
            logger.error("voiceStateUpdate 처리 실패", { error });
            reportFatalDatabaseError(error, "음성 출석 처리 중 PostgreSQL 장애");
        });
    };
    client.on("voiceStateUpdate", voiceStateListener);

    try {
        await recoverAttendanceSessions(client);
        await reconcileAttendanceRoles(client);
    } catch (error) {
        client.off("voiceStateUpdate", voiceStateListener);
        voiceStateListener = null;
        trackerStarted = false;
        throw error;
    }

    if (scheduler) {
        scheduler.registerInterval({
            name: "attendance-tick",
            intervalMs: 60 * 1000,
            run: () => tickActiveAttendanceSessions(client),
            onError: (error) => {
                reportFatalDatabaseError(error, "출석 정산 중 PostgreSQL 장애");
            },
        });
        scheduler.registerInterval({
            name: "attendance-role-reconcile",
            intervalMs: 6 * 60 * 60 * 1000,
            run: () => reconcileAttendanceRoles(client),
            onError: (error) => {
                reportFatalDatabaseError(error, "출석 등급 조정 중 PostgreSQL 장애");
            },
        });
    } else {
        tickTimer = setInterval(() => {
            void tickActiveAttendanceSessions(client);
        }, 60 * 1000);
        tickTimer.unref?.();

        tierReconcileTimer = setInterval(() => {
            void reconcileAttendanceRoles(client).catch((error) => {
                logger.error("등급 역할 주기 조정 실패", { error });
                reportFatalDatabaseError(error, "출석 등급 조정 중 PostgreSQL 장애");
            });
        }, 6 * 60 * 60 * 1000);
        tierReconcileTimer.unref();
    }

    logger.info("출석 추적 시작 완료");
}

export async function stopAttendanceTracker(client: Client): Promise<void> {
    if (!trackerStarted) return;
    trackerStarted = false;
    if (tickTimer) {
        clearInterval(tickTimer);
        tickTimer = null;
    }
    if (tierReconcileTimer) {
        clearInterval(tierReconcileTimer);
        tierReconcileTimer = null;
    }
    if (voiceStateListener) {
        client.off("voiceStateUpdate", voiceStateListener);
        voiceStateListener = null;
    }

    const now = new Date();
    const homeGuildId = loadEnv().HOME_GUILD_ID;
    const sessions = (await listAttendanceActiveSessions()).filter((session) => session.guildId === homeGuildId);
    for (const session of sessions) {
        const guild = client.guilds.cache.get(session.guildId);
        const voiceState = guild?.voiceStates.cache.get(session.userId);
        const username = voiceState?.member?.displayName || voiceState?.member?.user.username || session.userId;
        await settleStoredSession(client, session, username, now, true).catch((error) => {
            logger.error("종료 정산 실패", { guildId: session.guildId, userId: session.userId, error });
        });
    }
    logger.info("출석 추적 종료 완료");
}
