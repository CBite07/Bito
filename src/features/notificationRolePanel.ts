import {
    ActionRowBuilder,
    ButtonBuilder,
    ButtonInteraction,
    ButtonStyle,
    EmbedBuilder,
} from "discord.js";
import { formatBrandFooter, hexToColorInt, type BrandConfig } from "../config/brand";
import { isFeatureActive, type FeatureConfig, type FeatureKey } from "../config/features";
import { getPhase2Store } from "../domains/phase2/postgresStore";
import type {
    GuildRolePanelItem,
    NotificationRoleKey,
    Phase2Store,
} from "../domains/phase2/store";
import { getLogger, type Logger } from "../infra/logger";
import { getBrandConfig, getFeatureConfig, loadConfig } from "../utils/config";
import { replyEphemeral } from "../utils/command";
import { isSafeAssignableRole, type RoleLike } from "../utils/roleSafety";

export const NOTIFICATION_ROLE_BUTTON_PREFIX = "notify_role_";

const ROLE_KEY_META: Record<
    NotificationRoleKey,
    { defaultLabel: string; defaultEmoji: string; defaultDescription: string; featureKey?: FeatureKey }
> = {
    meal: {
        defaultLabel: "오늘의 메뉴 알림",
        defaultEmoji: "🍱",
        defaultDescription: "매일 '오늘의 메뉴' 학식 소식을 받습니다.",
        featureKey: "meal",
    },
    assignments: {
        defaultLabel: "과제 알림",
        defaultEmoji: "📝",
        defaultDescription: "등록한 과제(교양 포함) 마감 리마인드를 받습니다.",
        featureKey: "assignments",
    },
    bus: {
        defaultLabel: "통학 버스 알림",
        defaultEmoji: "🚌",
        defaultDescription: "통학 버스 운행 소식을 받습니다.",
        featureKey: "bus",
    },
    announcements: {
        defaultLabel: "공지 알림",
        defaultEmoji: "📢",
        defaultDescription: "서버·커뮤니티 주요 공지 알림을 받습니다.",
    },
};

export function isRoleKeyVisible(roleKey: NotificationRoleKey, features: FeatureConfig): boolean {
    const featureKey = ROLE_KEY_META[roleKey].featureKey;
    if (!featureKey) return true;
    // 통학 버스(bus)는 기획 검토 중이므로 플래그 OFF 시 패널에서 깔끔하게 숨김
    if (roleKey === "bus" && !isFeatureActive(features, "bus")) return false;
    return isFeatureActive(features, featureKey);
}

export async function resolveGuildNotificationRoles(
    guildId: string,
    store: Phase2Store,
): Promise<GuildRolePanelItem[]> {
    const fromDb = await store.listNotificationRoles(guildId);
    const merged = new Map<NotificationRoleKey, GuildRolePanelItem>();

    // Optional fallback defaults from config.yaml (never hardcoded role IDs)
    try {
        const cfgRoles = loadConfig().notificationRoles;
        if (cfgRoles) {
            for (const key of Object.keys(ROLE_KEY_META) as NotificationRoleKey[]) {
                const entry = cfgRoles[key];
                if (!entry?.roleId) continue;
                const meta = ROLE_KEY_META[key];
                merged.set(key, {
                    guildId,
                    roleKey: key,
                    roleId: entry.roleId,
                    label: entry.label ?? meta.defaultLabel,
                    emoji: entry.emoji ?? meta.defaultEmoji,
                    description: entry.description ?? meta.defaultDescription,
                    enabled: true,
                });
            }
        }
    } catch {
        // config.yaml may be absent in unit tests
    }

    for (const item of fromDb) {
        merged.set(item.roleKey, item);
    }

    return [...merged.values()].filter((item) => item.enabled);
}

export function buildNotificationRolePanel(params: {
    items: GuildRolePanelItem[];
    features: FeatureConfig;
    brand: BrandConfig;
}): { embeds: EmbedBuilder[]; components: ActionRowBuilder<ButtonBuilder>[] } {
    const visible = params.items.filter((item) => item.enabled && isRoleKeyVisible(item.roleKey, params.features));
    const lines = visible.map((item) => {
        const meta = ROLE_KEY_META[item.roleKey];
        const emoji = item.emoji ?? meta.defaultEmoji;
        const desc = item.description ?? meta.defaultDescription;
        return `${emoji} **${item.label}** — ${desc}`;
    });

    const embed = new EmbedBuilder()
        .setColor(hexToColorInt(params.brand.colors.primary))
        .setTitle(`🔔 ${params.brand.name} 알림 수신 역할 선택`)
        .setDescription(
            lines.length > 0
                ? `${lines.join("\n")}\n\n아래 버튼을 눌러 알림 역할을 직접 켜거나 끌 수 있습니다. DM 알림은 역할을 보유하고 수신 거부(opt-out)하지 않은 경우에만 발송됩니다.`
                : "현재 활성화된 알림 역할이 없습니다. 관리자가 `/알림역할 설정`으로 역할을 연결해주세요.",
        )
        .setTimestamp();
    const footer = formatBrandFooter(params.brand);
    if (footer) embed.setFooter({ text: footer });

    const components: ActionRowBuilder<ButtonBuilder>[] = [];
    let row = new ActionRowBuilder<ButtonBuilder>();
    visible.forEach((item, index) => {
        if (index > 0 && index % 5 === 0) {
            components.push(row);
            row = new ActionRowBuilder<ButtonBuilder>();
        }
        const meta = ROLE_KEY_META[item.roleKey];
        const button = new ButtonBuilder()
            .setCustomId(`${NOTIFICATION_ROLE_BUTTON_PREFIX}${item.roleKey}`)
            .setLabel(item.label)
            .setStyle(ButtonStyle.Secondary);
        const emoji = item.emoji ?? meta.defaultEmoji;
        if (emoji) button.setEmoji(emoji);
        row.addComponents(button);
    });
    if (row.components.length > 0) components.push(row);

    return { embeds: [embed], components };
}

export type RoleToggleContext = {
    guildId: string;
    userId: string;
    botHighestPosition: number;
    role: RoleLike | null;
    hasRole: () => boolean;
    addRole: () => Promise<void>;
    removeRole: () => Promise<void>;
};

export type RoleToggleResult = {
    outcome: "added" | "removed" | "noop" | "disabled" | "error";
    message: string;
};

function isDiscordForbiddenError(error: unknown): boolean {
    if (!error || typeof error !== "object") return false;
    const candidate = error as { status?: unknown; code?: unknown };
    return candidate.status === 403 || candidate.code === 50013;
}

export class NotificationRolePanelService {
    private readonly store: Phase2Store;
    private readonly getFeatures: () => FeatureConfig;
    private readonly logger: Logger;
    private readonly inFlight = new Set<string>();

    constructor(options: {
        store: Phase2Store;
        getFeatures: () => FeatureConfig;
        logger?: Logger;
    }) {
        this.store = options.store;
        this.getFeatures = options.getFeatures;
        this.logger = options.logger ?? getLogger("role-panel");
    }

    async toggleRole(roleKey: NotificationRoleKey, context: RoleToggleContext): Promise<RoleToggleResult> {
        const features = this.getFeatures();
        if (!isFeatureActive(features, "role_panel")) {
            return { outcome: "disabled", message: "⚠️ 알림 역할 패널 기능이 현재 비활성화되어 있습니다." };
        }
        if (roleKey === "bus" && !isFeatureActive(features, "bus")) {
            return { outcome: "disabled", message: "🚧 통학 버스 알림 기능은 현재 준비 중입니다." };
        }
        if (!isRoleKeyVisible(roleKey, features)) {
            return { outcome: "disabled", message: "⚠️ 해당 알림 기능은 현재 비활성화되어 있습니다." };
        }

        const lockKey = `${context.guildId}:${context.userId}:${roleKey}`;
        if (this.inFlight.has(lockKey)) {
            return { outcome: "noop", message: "⏳ 이전 역할 변경 요청을 처리 중입니다. 잠시 후 다시 확인해주세요." };
        }
        this.inFlight.add(lockKey);

        try {
            const configured = (await resolveGuildNotificationRoles(context.guildId, this.store))
                .find((item) => item.roleKey === roleKey);
            if (!configured) {
                return { outcome: "error", message: "❌ 이 서버에 등록되지 않은 알림 역할입니다. 관리자에게 문의해주세요." };
            }

            if (
                !context.role ||
                context.role.id !== configured.roleId ||
                !isSafeAssignableRole(context.role, {
                    guildId: context.guildId,
                    botHighestPosition: context.botHighestPosition,
                })
            ) {
                this.logger.warn("안전하지 않거나 계층이 높은 알림 역할 부여 차단", {
                    guildId: context.guildId,
                    roleKey,
                    roleId: configured.roleId,
                });
                return {
                    outcome: "error",
                    message: "❌ 봇 역할 계층이 낮거나 안전하게 부여할 수 없는 역할입니다. 관리자가 역할 순서를 확인해주세요.",
                };
            }

            const alreadyHas = context.hasRole();
            if (alreadyHas) {
                await context.removeRole();
                return { outcome: "removed", message: `🔕 **${configured.label}** 역할을 해제했습니다.` };
            }

            await context.addRole();
            return { outcome: "added", message: `🔔 **${configured.label}** 역할을 부여했습니다.` };
        } catch (error) {
            if (isDiscordForbiddenError(error)) {
                this.logger.warn("알림 역할 변경 권한 부족(403)", {
                    guildId: context.guildId,
                    userId: context.userId,
                    roleKey,
                });
                return {
                    outcome: "error",
                    message: "❌ 봇에 역할 관리 권한이 부족합니다(403). 서버 관리자에게 권한과 역할 순서를 확인 요청해주세요.",
                };
            }
            this.logger.error("알림 역할 변경 실패", { guildId: context.guildId, userId: context.userId, roleKey, error });
            return { outcome: "error", message: "❌ 역할을 변경하는 중 오류가 발생했습니다. 잠시 후 다시 시도해주세요." };
        } finally {
            this.inFlight.delete(lockKey);
        }
    }
}

export async function filterNotificationRecipients(params: {
    guildId: string;
    roleId: string;
    store: Phase2Store;
    members: ReadonlyArray<{ userId: string; isBot: boolean; roleIds: readonly string[] }>;
}): Promise<string[]> {
    const eligible: string[] = [];
    for (const member of params.members) {
        if (member.isBot) continue;
        if (!member.roleIds.includes(params.roleId)) continue;
        const pref = await params.store.getPreference(params.guildId, member.userId);
        if (pref.dmOptOut || pref.dmBlockedAt !== null) continue;
        eligible.push(member.userId);
    }
    return eligible;
}

const VALID_ROLE_KEYS = new Set<string>(Object.keys(ROLE_KEY_META));

export function parseNotificationRoleKey(customId: string): NotificationRoleKey | null {
    if (!customId.startsWith(NOTIFICATION_ROLE_BUTTON_PREFIX)) return null;
    const raw = customId.slice(NOTIFICATION_ROLE_BUTTON_PREFIX.length);
    return VALID_ROLE_KEYS.has(raw) ? (raw as NotificationRoleKey) : null;
}

let defaultService: NotificationRolePanelService | null = null;

export function getNotificationRolePanelService(): NotificationRolePanelService {
    if (!defaultService) {
        defaultService = new NotificationRolePanelService({
            store: getPhase2Store(),
            getFeatures: getFeatureConfig,
        });
    }
    return defaultService;
}

export async function handleNotificationRoleButton(interaction: ButtonInteraction): Promise<void> {
    const roleKey = parseNotificationRoleKey(interaction.customId);
    if (!roleKey) return;
    if (!interaction.guild) {
        await replyEphemeral(interaction, getBrandConfig().messages.guildOnly);
        return;
    }

    const store = getPhase2Store();
    const configured = (await resolveGuildNotificationRoles(interaction.guild.id, store))
        .find((item) => item.roleKey === roleKey);

    const botMember = interaction.guild.members.me ?? await interaction.guild.members.fetchMe();
    const role = configured ? (interaction.guild.roles.cache.get(configured.roleId) ?? null) : null;
    const member = await interaction.guild.members.fetch(interaction.user.id);

    const result = await getNotificationRolePanelService().toggleRole(roleKey, {
        guildId: interaction.guild.id,
        userId: interaction.user.id,
        botHighestPosition: botMember.roles.highest.position,
        role,
        hasRole: () => (configured ? member.roles.cache.has(configured.roleId) : false),
        addRole: async () => {
            if (!configured) return;
            await member.roles.add(configured.roleId, `${getBrandConfig().name} 알림 역할 자체 신청`);
        },
        removeRole: async () => {
            if (!configured) return;
            await member.roles.remove(configured.roleId, `${getBrandConfig().name} 알림 역할 자체 해제`);
        },
    });

    await replyEphemeral(interaction, result.message);
}
