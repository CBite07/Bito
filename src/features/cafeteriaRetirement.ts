import { PermissionFlagsBits, type Client } from "discord.js";
import { completeCafeteriaRetirement, isMaintenanceTaskComplete } from "../domains/system/repository";
import { loadConfig } from "../utils/config";
import { loadEnv } from "../utils/env";
import { PermanentConfigError } from "../utils/errors";

export const CAFETERIA_RETIREMENT_KEY = "retire-cafeteria-v1";
const LEGACY_TITLE_PREFIX = "🍽️ 대림대학교 학식 안내";

export type LegacyMessage = {
    id: string;
    authorId: string;
    firstEmbedTitle: string | null;
    delete: () => Promise<unknown>;
};

export type LegacyMessagePageFetcher = (before?: string) => Promise<readonly LegacyMessage[]>;

export function isLegacyCafeteriaMessage(message: LegacyMessage, botUserId: string): boolean {
    return message.authorId === botUserId && message.firstEmbedTitle?.startsWith(LEGACY_TITLE_PREFIX) === true;
}

export function isUnknownMessageError(error: unknown): boolean {
    return typeof error === "object" && error !== null && "code" in error && (error as { code?: unknown }).code === 10008;
}

export function isUnknownChannelError(error: unknown): boolean {
    return typeof error === "object" && error !== null && "code" in error && (error as { code?: unknown }).code === 10003;
}

export async function deleteLegacyCafeteriaMessages(
    fetchPage: LegacyMessagePageFetcher,
    botUserId: string,
): Promise<{ scanned: number; deleted: number }> {
    let before: string | undefined;
    let scanned = 0;
    let deleted = 0;

    while (true) {
        const page = await fetchPage(before);
        if (page.length === 0) break;
        scanned += page.length;

        for (const message of page) {
            if (!isLegacyCafeteriaMessage(message, botUserId)) continue;
            try {
                await message.delete();
                deleted += 1;
            } catch (error) {
                if (!isUnknownMessageError(error)) throw error;
            }
        }

        if (page.length < 100) break;
        const nextBefore = page.at(-1)?.id;
        if (!nextBefore || nextBefore === before) throw new Error("학식 메시지 기록 탐색 커서가 진행되지 않았습니다.");
        before = nextBefore;
    }

    return { scanned, deleted };
}

export async function runCafeteriaRetirement(client: Client): Promise<void> {
    if (await isMaintenanceTaskComplete(CAFETERIA_RETIREMENT_KEY)) {
        console.log("[Maintenance] 학식 기능 정리가 이미 완료되어 건너뜁니다.");
        return;
    }

    const channelId = loadConfig().maintenance.retiredCafeteriaChannelId;
    if (!channelId) {
        throw new PermanentConfigError(
            "최초 학식 정리를 위해 maintenance.retiredCafeteriaChannelId 설정이 필요합니다.",
        );
    }
    if (!client.user) throw new Error("Discord 로그인 전에 학식 정리를 실행할 수 없습니다.");

    let channel: Awaited<ReturnType<typeof client.channels.fetch>> | null = null;
    try {
        channel = await client.channels.fetch(channelId);
    } catch (error) {
        if (isUnknownChannelError(error)) {
            console.warn(`[Maintenance] 기존 학식 채널(${channelId})이 이미 Discord에서 삭제되었습니다. 메시지 정리를 건너뜁니다.`);
        } else {
            throw error;
        }
    }

    let scanned = 0;
    let deleted = 0;

    if (channel) {
        if (!channel.isTextBased() || !("messages" in channel) || !("permissionsFor" in channel)) {
            throw new PermanentConfigError(`기존 학식 채널(${channelId})의 메시지 기록을 읽을 수 없습니다.`);
        }
        const permissions = channel.permissionsFor(client.user.id);
        if (!permissions?.has([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.ReadMessageHistory])) {
            throw new PermanentConfigError("기존 학식 채널을 정리하려면 ViewChannel과 ReadMessageHistory 권한이 필요합니다.");
        }

        const result = await deleteLegacyCafeteriaMessages(async (before) => {
            const messages = await channel.messages.fetch({ limit: 100, ...(before ? { before } : {}) });
            return messages.map((message) => ({
                id: message.id,
                authorId: message.author.id,
                firstEmbedTitle: message.embeds[0]?.title ?? null,
                delete: () => message.delete(),
            }));
        }, client.user.id);
        scanned = result.scanned;
        deleted = result.deleted;
    }

    const { HOME_GUILD_ID } = loadEnv();
    const removedDeliveries = await completeCafeteriaRetirement(CAFETERIA_RETIREMENT_KEY, {
        guildId: HOME_GUILD_ID,
        channelId,
        scannedMessages: scanned,
        deletedMessages: deleted,
    });
    console.log(
        `[Maintenance] 학식 기능 정리 완료: 메시지 ${deleted}/${scanned}개, DB 이력 ${removedDeliveries}개 삭제`,
    );
}
