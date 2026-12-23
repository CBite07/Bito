import dotenv from "dotenv";
import { z } from "zod";
import { PermanentConfigError } from "./errors";

dotenv.config({ quiet: true });

const positiveIntEnv = (fallback: number) =>
    z.preprocess((value) => {
        if (value === undefined || value === null || String(value).trim() === "") {
            return fallback;
        }
        return Number(value);
    }, z.number().int().positive());

export const envSchema = z.object({
    TOKEN: z.string().trim().min(20),
    CLIENT_ID: z.string().trim().regex(/^\d{17,20}$/),
    HOME_GUILD_ID: z.string().trim().regex(/^\d{17,20}$/),
    DATABASE_URL: z.string().trim().url().refine((value) => /^postgres(?:ql)?:/i.test(value), {
        message: "PostgreSQL URL이어야 합니다.",
    }),
    DB_CONNECTION_TIMEOUT_MS: positiveIntEnv(10_000),
    DB_QUERY_TIMEOUT_MS: positiveIntEnv(10_000),
    DB_STATEMENT_TIMEOUT_MS: positiveIntEnv(10_000),
    DB_POOL_MAX: positiveIntEnv(10),
    LOG_LEVEL: z.enum(["debug", "info", "warn", "error"]).default("info"),
    LOG_FORMAT: z.enum(["json", "pretty"]).default("json"),
});

export type RuntimeEnv = z.infer<typeof envSchema>;
let cachedEnv: RuntimeEnv | null = null;

export function parseEnv(rawEnv: NodeJS.ProcessEnv): RuntimeEnv {
    const parsed = envSchema.safeParse(rawEnv);
    if (!parsed.success) {
        const details = parsed.error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`).join("\n");
        throw new PermanentConfigError(`환경 변수 검증에 실패했습니다:\n${details}`);
    }
    return parsed.data;
}

export function loadEnv(): RuntimeEnv {
    if (cachedEnv) return cachedEnv;
    cachedEnv = parseEnv(process.env);
    return cachedEnv;
}
