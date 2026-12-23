import fs from "node:fs";
import path from "node:path";
import cron from "node-cron";
import yaml from "yaml";
import { z } from "zod";
import { brandConfigInputSchema, resolveBrandConfig, type BrandConfig } from "../config/brand";
import { featuresConfigInputSchema, resolveFeatureConfig, type FeatureConfig } from "../config/features";
import { PermanentConfigError } from "./errors";

const snowflake = z.string().regex(/^\d{17,20}$/, "17~20자리 Discord Snowflake여야 합니다.");
const optionalSnowflake = z.string().trim().optional().refine(
    (value) => !value || /^\d{17,20}$/.test(value),
    "17~20자리 Discord Snowflake여야 합니다.",
);
const cronExpression = z.string().refine((value) => cron.validate(value), "올바른 cron 표현식이 아닙니다.");
const httpUrl = z.string().url().refine((value) => /^https?:/i.test(value), "HTTP(S) URL이어야 합니다.");
const discordInviteUrl = httpUrl.refine((value) => {
    const url = new URL(value);
    return url.protocol === "https:" && (
        (url.hostname === "discord.gg" && url.pathname.length > 1) ||
        (url.hostname === "discord.com" && /^\/invite\/[^/]+\/?$/.test(url.pathname))
    );
}, "https://discord.gg/... 또는 https://discord.com/invite/... 형식이어야 합니다.");

const roleButtonSchema = z.object({
    roleId: snowflake,
    emoji: z.string().max(100).optional(),
    label: z.string().trim().min(1).max(80).optional(),
    style: z.enum(["PRIMARY", "SECONDARY", "SUCCESS", "DANGER"]).optional(),
}).strict();

const attendanceTierSchema = z.object({
    key: z.string().trim().min(1).max(40),
    label: z.string().trim().min(1).max(40),
    requiredHours: z.number().positive(),
    roleId: optionalSnowflake,
}).strict();

const notificationRoleEntrySchema = z.object({
    roleId: snowflake,
    label: z.string().trim().min(1).max(80).optional(),
    emoji: z.string().max(100).optional(),
    description: z.string().trim().max(120).optional(),
}).strict();

export const appConfigSchema = z.object({
    inviteLink: discordInviteUrl,
    bannerUrl: httpUrl.optional(),
    brand: brandConfigInputSchema.optional(),
    features: featuresConfigInputSchema.optional(),
    notificationRoles: z.object({
        meal: notificationRoleEntrySchema.optional(),
        assignments: notificationRoleEntrySchema.optional(),
        bus: notificationRoleEntrySchema.optional(),
        announcements: notificationRoleEntrySchema.optional(),
    }).strict().optional(),
    meal: z.object({
        schedules: z.array(cronExpression).min(1).max(2).default(["0 7 * * *", "30 10 * * *"]),
        jitterMaxMs: z.number().int().min(0).max(600_000).default(120_000),
        announceChannelId: optionalSnowflake,
        pageUrl: httpUrl.optional(),
        endpointUrl: httpUrl.optional(),
        fixturePath: z.string().trim().min(1).optional(),
    }).strict().optional(),
    bus: z.object({
        timetableUrl: httpUrl.optional(),
    }).strict().optional(),
    roleButtons: z.array(roleButtonSchema).max(25).default([]),
    embeds: z.object({
        roleAssignment: z.object({
            title: z.string().max(256).optional(),
            description: z.string().max(4000).optional(),
            color: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional(),
        }).strict().optional(),
        invite: z.object({
            title: z.string().max(256).optional(),
            description: z.string().max(4000).optional(),
            color: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional(),
        }).strict().optional(),
    }).strict().optional(),
    birthday: z.object({
        enabled: z.boolean().default(true),
        channelId: snowflake,
        cronSchedule: cronExpression,
        mention: z.enum(["user", "none"]).default("user"),
    }).strict(),
    attendance: z.object({
        enabled: z.boolean().default(true),
        timeZone: z.literal("Asia/Seoul").default("Asia/Seoul"),
        dailyGoalSec: z.number().int().positive().default(3600),
        lifetimeCapSec: z.number().int().positive().default(3_600_000),
        leaderboardLimit: z.number().int().min(1).max(25).default(10),
        tiers: z.array(attendanceTierSchema).default([]),
    }).strict(),
    friend: z.object({ channelId: snowflake }).strict(),
    admin: z.object({ alertChannelId: optionalSnowflake }).strict().default({}),
}).strict().superRefine((config, context) => {
    const tierKeys = new Set<string>();
    const tierHours = new Set<number>();
    for (const [index, tier] of config.attendance.tiers.entries()) {
        if (tierKeys.has(tier.key)) context.addIssue({ code: "custom", path: ["attendance", "tiers", index, "key"], message: "등급 key가 중복됩니다." });
        if (tierHours.has(tier.requiredHours)) context.addIssue({ code: "custom", path: ["attendance", "tiers", index, "requiredHours"], message: "등급 시간이 중복됩니다." });
        tierKeys.add(tier.key);
        tierHours.add(tier.requiredHours);
    }
    const roleIds = new Set<string>();
    for (const [index, button] of config.roleButtons.entries()) {
        if (roleIds.has(button.roleId)) context.addIssue({ code: "custom", path: ["roleButtons", index, "roleId"], message: "역할 버튼 roleId가 중복됩니다." });
        roleIds.add(button.roleId);
    }
    for (const [index, tier] of config.attendance.tiers.entries()) {
        if (tier.roleId && roleIds.has(tier.roleId)) {
            context.addIssue({
                code: "custom",
                path: ["attendance", "tiers", index, "roleId"],
                message: "출석 등급 역할은 사용자가 토글하는 roleButtons 역할과 같을 수 없습니다.",
            });
        }
    }
});

export type AppConfig = z.infer<typeof appConfigSchema>;
let cachedConfig: AppConfig | null = null;

export function loadConfig(): AppConfig {
    if (cachedConfig) return cachedConfig;
    const configPath = path.join(process.cwd(), "config.yaml");
    let raw: unknown;
    try {
        raw = yaml.parse(fs.readFileSync(configPath, "utf8"));
    } catch (error) {
        throw new PermanentConfigError(`config.yaml을 읽을 수 없습니다: ${error instanceof Error ? error.message : String(error)}`);
    }
    const parsed = appConfigSchema.safeParse(raw);
    if (!parsed.success) {
        const details = parsed.error.issues.map((issue) => `${issue.path.join(".") || "config"}: ${issue.message}`).join("\n");
        throw new PermanentConfigError(`config.yaml 검증에 실패했습니다:\n${details}`);
    }
    try {
        new Intl.DateTimeFormat("ko-KR", { timeZone: parsed.data.attendance.timeZone }).format();
    } catch {
        throw new PermanentConfigError(`지원하지 않는 attendance.timeZone입니다: ${parsed.data.attendance.timeZone}`);
    }
    cachedConfig = parsed.data;
    return cachedConfig;
}

export function getBrandConfig(): BrandConfig {
    let configBrand: AppConfig["brand"];
    try {
        configBrand = loadConfig().brand;
    } catch {
        configBrand = undefined;
    }
    return resolveBrandConfig({ configBrand, env: process.env });
}

export function getFeatureConfig(): FeatureConfig {
    let configFeatures: AppConfig["features"];
    try {
        configFeatures = loadConfig().features;
    } catch {
        configFeatures = undefined;
    }
    return resolveFeatureConfig({ configFeatures, env: process.env });
}
