import { Client, GuildMember, VoiceState } from "discord.js";
import { loadConfig } from "../utils/config";
import {
    AttendanceActiveSessionRow,
    deleteAttendanceSession,
    formatAttendanceLocalDate,
    getAttendanceActiveSession,
    getAttendanceUser,
    listAttendanceActiveSessions,
    settleAttendanceInterval,
    startAttendanceSession,
    updateAttendanceSessionAccruedAt,
    updateAttendanceSessionChannel,
    updateAttendanceTier,
} from "../domains/attendance/repository";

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
let tickRunning = false;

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
    return !!state.guild && !!state.channelId && !state.member?.user.bot;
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
    settings: AttendanceSettings,
): Promise<void> {
    const configuredRoleIds = settings.tiers
        .map((entry) => entry.roleId)
        .filter((roleId): roleId is string => !!roleId);

    if (configuredRoleIds.length === 0) return;

    const guild = client.guilds.cache.get(guildId);
    if (!guild) return;

    let member: GuildMember;
    try {
        member = await guild.members.fetch(userId);
    } catch (error) {
        console.warn(`[Attendance] 등급 역할 동기화 대상 멤버를 찾을 수 없습니다. guild=${guildId} user=${userId}`, error);
        return;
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
            console.log(`[Attendance] ${tier.label} 등급 roleId가 비어 있어 역할 부여를 건너뜁니다. user=${userId}`);
        }
    } catch (error) {
        console.error(`[Attendance] 등급 역할 동기화 실패 guild=${guildId} user=${userId}:`, error);
    }
}

async function applyTierAfterSettlement(
    client: Client,
    guildId: string,
    userId: string,
    totalSeconds: number,
    previousTierKey: string | null,
    settings: AttendanceSettings,
): Promise<void> {
    const nextTier = getAttendanceTier(totalSeconds, settings);
    const nextTierKey = nextTier?.key ?? null;

    if (nextTierKey !== previousTierKey) {
        await updateAttendanceTier(guildId, userId, nextTierKey);
        await syncAttendanceTierRole(client, guildId, userId, nextTier, settings);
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

    const result = await settleAttendanceInterval({
        guildId: session.guildId,
        userId: session.userId,
        username,
        from: session.lastAccruedAt,
        to: now,
        timeZone: settings.timeZone,
        dailyGoalSec: settings.dailyGoalSec,
        lifetimeCapSec: settings.lifetimeCapSec,
    });

    await applyTierAfterSettlement(
        client,
        session.guildId,
        session.userId,
        result.totalSeconds,
        result.tierKey,
        settings,
    );

    if (removeAfterSettlement || result.totalSeconds >= settings.lifetimeCapSec) {
        await deleteAttendanceSession(session.guildId, session.userId);
        return;
    }

    await updateAttendanceSessionAccruedAt(session.guildId, session.userId, now);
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
        const sessions = await listAttendanceActiveSessions();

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
        console.error("[Attendance] 출석 정산 tick 실패:", error);
    } finally {
        tickRunning = false;
    }
}

async function recoverAttendanceSessions(client: Client): Promise<void> {
    const now = new Date();
    const activeSessions = await listAttendanceActiveSessions();
    const activeKeys = new Set(activeSessions.map((session) => `${session.guildId}:${session.userId}`));

    for (const session of activeSessions) {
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
        await updateAttendanceSessionChannel(session.guildId, session.userId, voiceState.channelId);
    }

    for (const guild of client.guilds.cache.values()) {
        for (const voiceState of guild.voiceStates.cache.values()) {
            if (!isTrackableVoiceState(voiceState)) continue;
            const key = `${voiceState.guild.id}:${voiceState.id}`;
            if (activeKeys.has(key)) continue;
            await beginAttendanceSession(voiceState, now);
        }
    }
}

export function startAttendanceTracker(client: Client): void {
    const settings = readAttendanceSettings();
    if (!settings.enabled) {
        console.log("[Attendance] attendance.enabled=false 이므로 출석 추적을 시작하지 않습니다.");
        return;
    }

    if (trackerStarted) return;
    trackerStarted = true;

    client.on("voiceStateUpdate", (oldState, newState) => {
        handleAttendanceVoiceStateUpdate(client, oldState, newState).catch((error) => {
            console.error("[Attendance] voiceStateUpdate 처리 실패:", error);
        });
    });

    tickTimer = setInterval(() => {
        void tickActiveAttendanceSessions(client);
    }, 60 * 1000);
    tickTimer.unref?.();

    recoverAttendanceSessions(client).catch((error) => {
        console.error("[Attendance] 출석 세션 복구 실패:", error);
    });

    console.log("[SYSTEM] Attendance tracker started.");
}
