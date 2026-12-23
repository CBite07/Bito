import {
    ActionRowBuilder,
    ButtonBuilder,
    ButtonInteraction,
    ButtonStyle,
    Client,
    EmbedBuilder,
    Message,
} from "discord.js";
import { formatBrandFooter, hexToColorInt, type BrandConfig } from "../../config/brand";
import { isFeatureActive } from "../../config/features";
import {
    AssignmentService,
    getAssignmentService,
    isDiscordCannotDmError,
    isWithinQuietHoursKst,
} from "../../domains/assignments/service";
import { getPhase2Store } from "../../domains/phase2/postgresStore";
import type {
    Phase2Store,
    ProactiveDmStateRecord,
    ProactiveDmTopic,
    UserNotificationPreference,
} from "../../domains/phase2/store";
import { resolveGuildNotificationRoles } from "../notificationRolePanel";
import { getLogger, type Logger } from "../../infra/logger";
import { getBrandConfig, getFeatureConfig } from "../../utils/config";
import { replyEphemeral } from "../../utils/command";
import { SlidingWindowRateLimiter } from "../../utils/rateLimit";
import { formatKstDateTime } from "../../utils/time";
import {
    assignmentDraftPayloadSchema,
    birthdayDraftSchema,
    parseAssignmentText,
    parseBirthdayText,
    type NaturalLanguageAssignmentParser,
} from "./parser";

export const PROACTIVE_DM_BUTTON_PREFIX = "proactive_";

export type ProactiveAction = "confirm" | "cancel" | "snooze" | "dismiss" | "optout";

export type DmMessagePayload = {
    content?: string;
    embeds?: EmbedBuilder[];
    components?: ActionRowBuilder<ButtonBuilder>[];
};

export type SendPromptResult = {
    status:
        | "sent"
        | "skipped_opt_out"
        | "skipped_dm_blocked"
        | "skipped_quiet_hours"
        | "skipped_dismissed"
        | "skipped_max_prompts"
        | "skipped_cooldown"
        | "skipped_snoozed"
        | "skipped_already_completed"
        | "blocked_50007"
        | "error";
    fallbackServerNotice?: boolean;
};

export type DmTextReplyResult = {
    handled: boolean;
    requiresConfirmation?: boolean;
    message: string;
    components?: ActionRowBuilder<ButtonBuilder>[];
};

export type ProactiveButtonResult = {
    ok: boolean;
    message: string;
};

const DEFAULT_COOLDOWN_MS = 48 * 60 * 60_000;
const DEFAULT_SNOOZE_MS = 24 * 60 * 60_000;
const DEFAULT_MAX_PROMPTS = 3;

export function buildProactiveButtonId(topic: ProactiveDmTopic, action: ProactiveAction): string {
    return `${PROACTIVE_DM_BUTTON_PREFIX}${topic}_${action}`;
}

export function parseProactiveButtonId(
    customId: string,
): { topic: ProactiveDmTopic; action: ProactiveAction } | null {
    if (!customId.startsWith(PROACTIVE_DM_BUTTON_PREFIX)) return null;
    const rest = customId.slice(PROACTIVE_DM_BUTTON_PREFIX.length);
    const topics: ProactiveDmTopic[] = ["birthday_onboarding", "assignment_checkin"];
    const actions = new Set<string>(["confirm", "cancel", "snooze", "dismiss", "optout"]);
    for (const topic of topics) {
        const prefix = `${topic}_`;
        if (rest.startsWith(prefix)) {
            const action = rest.slice(prefix.length);
            if (actions.has(action)) {
                return { topic, action: action as ProactiveAction };
            }
        }
    }
    return null;
}

export function buildServerDmFallbackNotice(brand: BrandConfig = getBrandConfig()): string {
    return (
        `⚠️ ${brand.name}가 DM을 보내지 못했습니다(디스코드 개인정보 설정에서 서버 멤버 DM이 차단되어 있습니다).\n` +
        `서버에서 \`/과제 등록\`, \`/내정보 생일수정\` 명령어를 직접 사용하거나, DM 허용 후 \`/과제 알림설정 dm수신:켜기\`로 재활성화할 수 있습니다.`
    );
}

function buildPromptPayload(topic: ProactiveDmTopic, brand: BrandConfig): DmMessagePayload {
    const isBirthday = topic === "birthday_onboarding";
    const embed = new EmbedBuilder()
        .setColor(hexToColorInt(brand.colors.primary))
        .setTitle(isBirthday ? `🎂 ${brand.name}의 짧은 안내` : `📝 ${brand.name}의 오늘 과제 체크`)
        .setDescription(
            isBirthday
                ? "생일 등록 안 하셨어요! 날짜를 입력해주시면 바로 등록해드릴게요.\n예시: `5/12` 또는 `5월 12일`"
                : "오늘 과제는 뭔가요? 입력해주시면 마감 하루 전, 한 시간 전으로 알려드릴게요.\n예시: `교양 심리학개론 독후감 내일 23:59` 또는 `자료구조 | 스택 과제 | 오늘 23:59`",
        )
        .setTimestamp();

    const footer = formatBrandFooter(brand, "원치 않으시면 아래 버튼으로 바로 끌 수 있어요");
    if (footer) embed.setFooter({ text: footer });

    const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
        new ButtonBuilder()
            .setCustomId(buildProactiveButtonId(topic, "snooze"))
            .setLabel("나중에")
            .setEmoji("⏳")
            .setStyle(ButtonStyle.Secondary),
        new ButtonBuilder()
            .setCustomId(buildProactiveButtonId(topic, "dismiss"))
            .setLabel("이 질문 다시 안 보기")
            .setEmoji("🚫")
            .setStyle(ButtonStyle.Secondary),
        new ButtonBuilder()
            .setCustomId(buildProactiveButtonId(topic, "optout"))
            .setLabel("전체 DM 알림 끄기")
            .setEmoji("🔕")
            .setStyle(ButtonStyle.Danger),
    );

    return { embeds: [embed], components: [row] };
}

function buildConfirmationRow(topic: ProactiveDmTopic): ActionRowBuilder<ButtonBuilder> {
    return new ActionRowBuilder<ButtonBuilder>().addComponents(
        new ButtonBuilder()
            .setCustomId(buildProactiveButtonId(topic, "confirm"))
            .setLabel("등록 확인")
            .setEmoji("✅")
            .setStyle(ButtonStyle.Success),
        new ButtonBuilder()
            .setCustomId(buildProactiveButtonId(topic, "cancel"))
            .setLabel("취소")
            .setEmoji("❌")
            .setStyle(ButtonStyle.Secondary),
    );
}

export class ProactiveDmEngine {
    private readonly store: Phase2Store;
    private readonly assignmentService: AssignmentService;
    private readonly getBrand: () => BrandConfig;
    private readonly nlParser?: NaturalLanguageAssignmentParser;
    private readonly nlRateLimiter: SlidingWindowRateLimiter;
    private readonly cooldownMs: number;
    private readonly snoozeMs: number;
    private readonly maxPrompts: number;
    private readonly logger: Logger;

    constructor(options: {
        store: Phase2Store;
        assignmentService: AssignmentService;
        getBrand: () => BrandConfig;
        nlParser?: NaturalLanguageAssignmentParser;
        nlRateLimiter?: SlidingWindowRateLimiter;
        cooldownMs?: number;
        snoozeMs?: number;
        maxPrompts?: number;
        logger?: Logger;
    }) {
        this.store = options.store;
        this.assignmentService = options.assignmentService;
        this.getBrand = options.getBrand;
        this.nlParser = options.nlParser;
        // 선택적 NL/LLM 파서 호출 과금 폭주 방지: 사용자당 10분 최대 5회 제한
        this.nlRateLimiter = options.nlRateLimiter ?? new SlidingWindowRateLimiter({
            maxRequests: 5,
            windowMs: 10 * 60_000,
        });
        this.cooldownMs = options.cooldownMs ?? DEFAULT_COOLDOWN_MS;
        this.snoozeMs = options.snoozeMs ?? DEFAULT_SNOOZE_MS;
        this.maxPrompts = options.maxPrompts ?? DEFAULT_MAX_PROMPTS;
        this.logger = options.logger ?? getLogger("proactive-dm");
    }

    async sendPrompt(params: {
        guildId: string;
        userId: string;
        topic: ProactiveDmTopic;
        now?: Date;
        sendDm: (payload: DmMessagePayload) => Promise<void>;
    }): Promise<SendPromptResult> {
        const now = params.now ?? new Date();
        const pref = await this.store.getPreference(params.guildId, params.userId);
        if (pref.dmOptOut) return { status: "skipped_opt_out" };
        if (pref.dmBlockedAt !== null) return { status: "skipped_dm_blocked" };
        if (isWithinQuietHoursKst(now, pref.quietHoursStart, pref.quietHoursEnd)) {
            return { status: "skipped_quiet_hours" };
        }

        if (params.topic === "birthday_onboarding") {
            const profile = await this.store.getProfile(params.guildId, params.userId);
            if (profile && profile.month !== null && profile.day !== null) {
                return { status: "skipped_already_completed" };
            }
        }

        const existing = await this.store.getProactiveState(params.guildId, params.userId, params.topic);
        if (existing) {
            if (existing.dismissed) return { status: "skipped_dismissed" };
            if (existing.promptCount >= this.maxPrompts) return { status: "skipped_max_prompts" };
            if (existing.snoozedUntil && now.getTime() < existing.snoozedUntil.getTime()) {
                return { status: "skipped_snoozed" };
            }
            if (existing.lastPromptedAt && now.getTime() - existing.lastPromptedAt.getTime() < this.cooldownMs) {
                return { status: "skipped_cooldown" };
            }
        }

        const payload = buildPromptPayload(params.topic, this.getBrand());
        try {
            await params.sendDm(payload);
        } catch (error) {
            if (isDiscordCannotDmError(error)) {
                const updatedPref: UserNotificationPreference = {
                    ...pref,
                    dmFailureCount: pref.dmFailureCount + 1,
                    dmBlockedAt: now,
                };
                await this.store.upsertPreference(updatedPref);
                this.logger.warn("능동형 DM 차단(50007) — 재시도 중단 및 서버 안내 전환", {
                    guildId: params.guildId,
                    userId: params.userId,
                    topic: params.topic,
                    failureCount: updatedPref.dmFailureCount,
                });
                return { status: "blocked_50007", fallbackServerNotice: true };
            }
            this.logger.error("능동형 DM 발송 실패", {
                guildId: params.guildId,
                userId: params.userId,
                topic: params.topic,
                error,
            });
            return { status: "error" };
        }

        const nextState: ProactiveDmStateRecord = {
            guildId: params.guildId,
            userId: params.userId,
            topic: params.topic,
            step: params.topic === "birthday_onboarding" ? "awaiting_birthday" : "awaiting_assignment_input",
            pendingPayload: null,
            promptCount: (existing?.promptCount ?? 0) + 1,
            lastPromptedAt: now,
            snoozedUntil: null,
            dismissed: false,
            updatedAt: now,
        };
        await this.store.upsertProactiveState(nextState);
        return { status: "sent" };
    }

    async handleDmTextReply(params: {
        userId: string;
        username: string;
        content: string;
        now?: Date;
    }): Promise<DmTextReplyResult> {
        const now = params.now ?? new Date();
        const active = await this.store.findActiveProactiveStateByUser(params.userId);
        if (!active) {
            return { handled: false, message: "" };
        }

        const trimmed = params.content.trim();
        if (!trimmed) {
            return { handled: false, message: "" };
        }

        if (active.step === "awaiting_birthday") {
            const parsed = parseBirthdayText(trimmed);
            if (!parsed) {
                return {
                    handled: true,
                    requiresConfirmation: false,
                    message: "❓ 날짜 형식을 이해하지 못했어요. 예: `5/12` 또는 `5월 12일`처럼 입력해주세요.",
                };
            }

            await this.store.upsertProactiveState({
                ...active,
                step: "awaiting_birthday_confirm",
                pendingPayload: { month: parsed.month, day: parsed.day },
                updatedAt: now,
            });

            return {
                handled: true,
                requiresConfirmation: true,
                message: `🎂 생일을 **${parsed.month}월 ${parsed.day}일**로 등록할까요? 아래 확인 버튼을 눌러주세요.`,
                components: [buildConfirmationRow("birthday_onboarding")],
            };
        }

        if (active.step === "awaiting_assignment_input") {
            let nlRateLimited = false;
            const parsed = await parseAssignmentText(trimmed, {
                now,
                nlParser: this.nlParser,
                allowNlCall: () => {
                    const check = this.nlRateLimiter.consume(`nl:${params.userId}`);
                    if (!check.allowed) {
                        nlRateLimited = true;
                        return false;
                    }
                    return true;
                },
            });
            if (!parsed) {
                return {
                    handled: true,
                    requiresConfirmation: false,
                    message: nlRateLimited
                        ? "⏳ 자연어 해석 요청이 너무 많습니다. 잠시 후 다시 시도하거나 아래 형식으로 입력해주세요.\n예시: `교양 심리학개론 독후감 내일 23:59` 또는 `자료구조 | 스택 과제 | 오늘 23:59`"
                        : "❓ 과제 내용을 이해하지 못했어요.\n예시: `교양 심리학개론 독후감 내일 23:59` 또는 `자료구조 | 스택 과제 | 오늘 23:59`",
                };
            }
            if (parsed.draft.dueAt.getTime() <= now.getTime()) {
                return {
                    handled: true,
                    requiresConfirmation: false,
                    message: "⚠️ 이미 지난 시간은 마감으로 등록할 수 없어요. 앞으로 다가올 마감 일시를 입력해주세요.",
                };
            }

            const payload = {
                courseName: parsed.draft.courseName,
                title: parsed.draft.title,
                isElective: parsed.draft.isElective,
                dueAtIso: parsed.draft.dueAt.toISOString(),
            };
            await this.store.upsertProactiveState({
                ...active,
                step: "awaiting_assignment_confirm",
                pendingPayload: payload,
                updatedAt: now,
            });

            const badge = parsed.draft.isElective ? "교양" : "전공·공통";
            return {
                handled: true,
                requiresConfirmation: true,
                message: `📝 ${badge} **[${parsed.draft.courseName}]** · **${parsed.draft.title}** · **${formatKstDateTime(parsed.draft.dueAt)}** 마감으로 등록할까요?`,
                components: [buildConfirmationRow("assignment_checkin")],
            };
        }

        return {
            handled: true,
            requiresConfirmation: false,
            message: "ℹ️ 위에 보내드린 확인/취소 버튼을 먼저 선택해주세요.",
        };
    }

    async handleActionButton(params: {
        guildId: string;
        userId: string;
        username: string;
        topic: ProactiveDmTopic;
        action: ProactiveAction;
        now?: Date;
    }): Promise<ProactiveButtonResult> {
        const now = params.now ?? new Date();
        const existing = await this.store.getProactiveState(params.guildId, params.userId, params.topic);
        const baseState: ProactiveDmStateRecord = existing ?? {
            guildId: params.guildId,
            userId: params.userId,
            topic: params.topic,
            step: "idle",
            pendingPayload: null,
            promptCount: 0,
            lastPromptedAt: null,
            snoozedUntil: null,
            dismissed: false,
            updatedAt: now,
        };

        if (params.action === "optout") {
            const pref = await this.store.getPreference(params.guildId, params.userId);
            await this.store.upsertPreference({ ...pref, dmOptOut: true });
            await this.store.upsertProactiveState({
                ...baseState,
                step: "idle",
                pendingPayload: null,
                updatedAt: now,
            });
            return {
                ok: true,
                message: "🔕 전체 DM 알림을 껐습니다. 다시 켜려면 서버에서 `/과제 알림설정 dm수신:켜기`를 실행해주세요.",
            };
        }

        if (params.action === "dismiss") {
            await this.store.upsertProactiveState({
                ...baseState,
                step: "idle",
                pendingPayload: null,
                dismissed: true,
                updatedAt: now,
            });
            return { ok: true, message: "🚫 알겠어요! 이 질문은 다시 보내지 않을게요." };
        }

        if (params.action === "snooze") {
            const snoozedUntil = new Date(now.getTime() + this.snoozeMs);
            await this.store.upsertProactiveState({
                ...baseState,
                step: "idle",
                pendingPayload: null,
                snoozedUntil,
                updatedAt: now,
            });
            return {
                ok: true,
                message: `⏳ 좋아요! **${formatKstDateTime(snoozedUntil)}** 이후에 다시 여쭤볼게요.`,
            };
        }

        if (params.action === "cancel") {
            await this.store.upsertProactiveState({
                ...baseState,
                step: "idle",
                pendingPayload: null,
                updatedAt: now,
            });
            return { ok: true, message: "❌ 등록을 취소했습니다." };
        }

        // action === "confirm" — 저장 전 반드시 zod 스키마 재검증
        if (params.topic === "birthday_onboarding" && baseState.step === "awaiting_birthday_confirm") {
            const parsed = birthdayDraftSchema.safeParse(baseState.pendingPayload);
            if (!parsed.success) {
                await this.store.upsertProactiveState({ ...baseState, step: "idle", pendingPayload: null, updatedAt: now });
                return { ok: false, message: "❌ 저장할 생일 정보가 유효하지 않습니다. 다시 시도해주세요." };
            }
            await this.store.upsertBirthday(
                params.guildId,
                params.userId,
                params.username,
                parsed.data.month,
                parsed.data.day,
            );
            await this.store.upsertProactiveState({
                ...baseState,
                step: "idle",
                pendingPayload: null,
                updatedAt: now,
            });
            return {
                ok: true,
                message: `✅ 생일(**${parsed.data.month}월 ${parsed.data.day}일**)을 등록했어요! \`/내정보\`에서 언제든 수정·삭제할 수 있습니다.`,
            };
        }

        if (params.topic === "assignment_checkin" && baseState.step === "awaiting_assignment_confirm") {
            const parsed = assignmentDraftPayloadSchema.safeParse(baseState.pendingPayload);
            if (!parsed.success) {
                await this.store.upsertProactiveState({ ...baseState, step: "idle", pendingPayload: null, updatedAt: now });
                return { ok: false, message: "❌ 저장할 과제 정보가 유효하지 않습니다. 다시 시도해주세요." };
            }
            const created = await this.assignmentService.createAssignment({
                guildId: params.guildId,
                userId: params.userId,
                courseName: parsed.data.courseName,
                isElective: parsed.data.isElective,
                title: parsed.data.title,
                dueAt: new Date(parsed.data.dueAtIso),
                now,
            });
            await this.store.upsertProactiveState({
                ...baseState,
                step: "idle",
                pendingPayload: null,
                updatedAt: now,
            });
            return {
                ok: true,
                message:
                    `✅ 과제를 등록했어요! (\`${created.id}\`)\n` +
                    `• [${created.isElective ? "교양" : "전공·공통"}] **${created.courseName}** — **${created.title}**\n` +
                    `• 마감: **${formatKstDateTime(created.dueAt)}**\n` +
                    `마감 하루 전과 1시간 전에 알려드릴게요.`,
            };
        }

        return { ok: false, message: "ℹ️ 확인 대기 중인 항목이 없습니다." };
    }
}

let defaultEngine: ProactiveDmEngine | null = null;

export function getProactiveDmEngine(): ProactiveDmEngine {
    if (!defaultEngine) {
        defaultEngine = new ProactiveDmEngine({
            store: getPhase2Store(),
            assignmentService: getAssignmentService(),
            getBrand: getBrandConfig,
        });
    }
    return defaultEngine;
}

export async function handleProactiveDmButton(interaction: ButtonInteraction, homeGuildId: string): Promise<boolean> {
    const parsed = parseProactiveButtonId(interaction.customId);
    if (!parsed) return false;
    if (!isFeatureActive(getFeatureConfig(), "proactive_dm")) {
        await replyEphemeral(interaction, "⚠️ 능동형 DM 안내 기능이 현재 비활성화되어 있습니다.");
        return true;
    }

    const guildId = interaction.guildId ?? homeGuildId;
    const res = await getProactiveDmEngine().handleActionButton({
        guildId,
        userId: interaction.user.id,
        username: interaction.user.username,
        topic: parsed.topic,
        action: parsed.action,
    });
    await replyEphemeral(interaction, res.message);
    return true;
}

export async function handleProactiveDmMessage(message: Message): Promise<void> {
    if (message.author.bot || message.guildId !== null) return;
    if (!isFeatureActive(getFeatureConfig(), "proactive_dm")) return;

    const result = await getProactiveDmEngine().handleDmTextReply({
        userId: message.author.id,
        username: message.author.username,
        content: message.content,
    });
    if (!result.handled || !result.message) return;

    await message.reply({
        content: result.message,
        components: result.components,
        allowedMentions: { repliedUser: false },
    }).catch(() => undefined);
}

/**
 * 과제 알림 역할을 보유하고 opt-out하지 않은 사용자에게만 부드러운 과제 체크인 DM을 보낸다.
 */
export async function runScheduledProactiveCheckin(client: Client, guildId: string): Promise<void> {
    if (!isFeatureActive(getFeatureConfig(), "proactive_dm")) return;
    if (!isFeatureActive(getFeatureConfig(), "assignments")) return;
    if (!client.isReady()) return;

    const store = getPhase2Store();
    const roleConfigs = await resolveGuildNotificationRoles(guildId, store);
    const assignmentRole = roleConfigs.find((item) => item.roleKey === "assignments");
    if (!assignmentRole) return;

    const guild = await client.guilds.fetch(guildId).catch(() => null);
    if (!guild) return;
    const members = await guild.members.fetch().catch(() => null);
    if (!members) return;

    const engine = getProactiveDmEngine();
    for (const member of members.values()) {
        if (member.user.bot) continue;
        if (!member.roles.cache.has(assignmentRole.roleId)) continue;

        await engine.sendPrompt({
            guildId,
            userId: member.id,
            topic: "assignment_checkin",
            sendDm: async (payload) => {
                await member.user.send(payload);
            },
        });
    }
}
