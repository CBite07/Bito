import fs from "node:fs";
import path from "node:path";
import { EmbedBuilder, PermissionFlagsBits, SlashCommandBuilder, type ChatInputCommandInteraction } from "discord.js";
import { formatBrandFooter, hexToColorInt } from "../config/brand";
import { FEATURE_KEYS, isFeatureActive, isFeatureKilled } from "../config/features";
import { countActiveSessions } from "../domains/system/repository";
import { sanitizeText } from "../infra/logger";
import { runtimeStatus } from "../runtime/status";
import { getBrandConfig, getFeatureConfig } from "../utils/config";
import { pingDB } from "../utils/db";
import type { Command } from "./type";

function formatDate(value: Date | null): string {
    return value ? `<t:${Math.floor(value.getTime() / 1000)}:R>` : "기록 없음";
}

function formatJob(job: ReturnType<typeof runtimeStatus.getJob>): string {
    const error = job.lastError ? `\n오류: ${sanitizeText(job.lastError).slice(0, 180)}` : "";
    return `최근 실행 ${formatDate(job.lastStartedAt)}\n최근 성공 ${formatDate(job.lastSucceededAt)}${error}`;
}

function latestBackup(): string {
    const directory = path.join(process.cwd(), "backups", "postgres");
    try {
        const entries = fs.readdirSync(directory)
            .filter((entry) => entry.endsWith(".dump"))
            .map((entry) => ({ entry, mtime: fs.statSync(path.join(directory, entry)).mtimeMs }))
            .sort((a, b) => b.mtime - a.mtime);
        return entries[0]?.entry ?? "백업 없음";
    } catch {
        return "백업 폴더 없음";
    }
}

export const statusCommand: Command = {
    data: new SlashCommandBuilder()
        .setName("상태")
        .setDescription("봇의 운영 상태를 확인합니다. (관리자 전용)")
        .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild),

    async execute(interaction: ChatInputCommandInteraction): Promise<void> {
        await interaction.deferReply({ flags: 64 });
        const brand = getBrandConfig();
        const features = getFeatureConfig();
        const [dbResult, sessionResult] = await Promise.allSettled([pingDB(), countActiveSessions()]);
        const memory = process.memoryUsage();
        const birthday = runtimeStatus.getJob("birthday");
        const featureSummary = FEATURE_KEYS.map((key) => {
            if (isFeatureKilled(features, key)) return `${key}: 🛑`;
            return `${key}: ${isFeatureActive(features, key) ? "✅" : "⏸️"}`;
        }).join(" · ");

        const embed = new EmbedBuilder()
            .setColor(
                runtimeStatus.ready && dbResult.status === "fulfilled"
                    ? hexToColorInt(brand.colors.success)
                    : hexToColorInt(brand.colors.warning),
            )
            .setTitle(brand.messages.statusTitle)
            .addFields(
                { name: "Discord", value: `준비: ${runtimeStatus.ready ? "✅" : "⏳"}\nGateway: ${Math.round(interaction.client.ws.ping)}ms`, inline: true },
                { name: "PostgreSQL", value: dbResult.status === "fulfilled" ? `✅ ${dbResult.value}ms` : "❌ 연결 실패", inline: true },
                { name: "출석", value: sessionResult.status === "fulfilled" ? `활성 세션 ${sessionResult.value}개` : "조회 실패", inline: true },
                { name: "프로세스", value: `가동 ${Math.floor(process.uptime() / 60)}분\nRSS ${Math.round(memory.rss / 1024 / 1024)}MB`, inline: true },
                { name: "생일 작업", value: formatJob(birthday), inline: true },
                { name: "기능 플래그", value: featureSummary, inline: false },
                { name: "최근 DB 백업", value: latestBackup(), inline: false },
            )
            .setTimestamp();
        const footer = formatBrandFooter(brand);
        if (footer) embed.setFooter({ text: footer });

        await interaction.editReply({ embeds: [embed] });
    },
};
