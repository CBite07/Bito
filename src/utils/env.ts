import dotenv from "dotenv";
import { z } from "zod";
import { PermanentConfigError } from "./errors";

dotenv.config({ quiet: true });

const aliases = [
    { canonical: "TOKEN", legacy: "DISCORD_BOT_TOKEN" },
    { canonical: "CLIENT_ID", legacy: "DISCORD_CLIENT_ID" },
    { canonical: "HOME_GUILD_ID", legacy: "DISCORD_GUILD_ID" },
] as const;

function applyLegacyAliases(): void {
    for (const { canonical, legacy } of aliases) {
        if (process.env[canonical]?.trim() || !process.env[legacy]?.trim()) continue;
        process.env[canonical] = process.env[legacy];
        console.warn(`[Config] ${legacy}는 더 이상 권장되지 않습니다. ${canonical}로 변경해주세요.`);
    }
}

const envSchema = z.object({
    TOKEN: z.string().trim().min(20),
    CLIENT_ID: z.string().regex(/^\d{17,20}$/),
    HOME_GUILD_ID: z.string().regex(/^\d{17,20}$/),
    DATABASE_URL: z.string().url().refine((value) => /^postgres(?:ql)?:/i.test(value)),
});

export type RuntimeEnv = z.infer<typeof envSchema>;
let cachedEnv: RuntimeEnv | null = null;

export function loadEnv(): RuntimeEnv {
    if (cachedEnv) return cachedEnv;
    applyLegacyAliases();
    const parsed = envSchema.safeParse(process.env);
    if (!parsed.success) {
        const details = parsed.error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`).join("\n");
        throw new PermanentConfigError(`환경 변수 검증에 실패했습니다:\n${details}`);
    }
    cachedEnv = parsed.data;
    return cachedEnv;
}
