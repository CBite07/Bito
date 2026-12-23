export type LogLevel = "debug" | "info" | "warn" | "error";
export type LogFormat = "json" | "pretty";

const LEVEL_WEIGHT: Record<LogLevel, number> = {
    debug: 10,
    info: 20,
    warn: 30,
    error: 40,
};

const REDACTED = "[REDACTED]";

const SENSITIVE_KEY_PATTERN = /(token|secret|password|passwd|authorization|cookie|apikey|api_key|database_?url|phone|instagram|everytime|birthday|pendingpayload|credential|private_?key)/i;
const ENV_SECRET_NAME_PATTERN = /(?:^|_)(TOKEN|SECRET|PASSWORD|PASSWD|KEY|DATABASE_URL)$/i;
const DISCORD_TOKEN_PATTERN = /\b[MN][A-Za-z0-9_-]{20,28}\.[A-Za-z0-9_-]{4,10}\.[A-Za-z0-9_-]{20,}\b/g;
const POSTGRES_URL_PATTERN = /postgres(?:ql)?:\/\/[^\s"'<>]+/gi;
const URL_CREDENTIAL_PATTERN = /(https?:\/\/)([^/\s:@]+):([^/\s@]+)@/gi;
const BEARER_PATTERN = /\bBearer\s+[A-Za-z0-9._~+/-]+=*/gi;
const KR_PHONE_PATTERN = /\b01[016789]-?\d{3,4}-?\d{4}\b/g;

function collectEnvSecrets(env: NodeJS.ProcessEnv = process.env): string[] {
    const secrets: string[] = [];
    for (const [key, value] of Object.entries(env)) {
        if (!value || value.length < 6) continue;
        if (ENV_SECRET_NAME_PATTERN.test(key)) {
            secrets.push(value);
        }
    }
    return secrets;
}

export function sanitizeText(input: string, extraSecrets: readonly string[] = []): string {
    let output = input;
    const allSecrets = [...collectEnvSecrets(), ...extraSecrets]
        .filter((secret) => secret.length >= 6)
        .sort((a, b) => b.length - a.length);

    for (const secret of allSecrets) {
        if (output.includes(secret)) {
            output = output.replaceAll(secret, REDACTED);
        }
    }

    output = output
        .replace(POSTGRES_URL_PATTERN, REDACTED)
        .replace(URL_CREDENTIAL_PATTERN, `$1${REDACTED}@`)
        .replace(BEARER_PATTERN, `Bearer ${REDACTED}`)
        .replace(DISCORD_TOKEN_PATTERN, REDACTED)
        .replace(KR_PHONE_PATTERN, REDACTED);

    return output;
}

export function sanitizeObject(
    value: unknown,
    extraSecrets: readonly string[] = [],
    seen = new WeakSet<object>(),
    depth = 0,
): unknown {
    if (depth > 8) return "[MaxDepth]";
    if (value === null || value === undefined) return value;
    if (typeof value === "string") return sanitizeText(value, extraSecrets);
    if (typeof value === "number" || typeof value === "boolean") return value;
    if (typeof value === "bigint") return value.toString();
    if (value instanceof Date) return value.toISOString();

    if (value instanceof Error) {
        const errorRecord: Record<string, unknown> = {
            name: value.name,
            message: sanitizeText(value.message, extraSecrets),
        };
        const withCode = value as Error & { code?: unknown; cause?: unknown };
        if (withCode.code !== undefined) errorRecord.code = withCode.code;
        if (value.stack) {
            errorRecord.stack = sanitizeText(value.stack, extraSecrets);
        }
        if (withCode.cause !== undefined && !seen.has(value)) {
            seen.add(value);
            errorRecord.cause = sanitizeObject(withCode.cause, extraSecrets, seen, depth + 1);
        }
        return errorRecord;
    }

    if (typeof value === "object") {
        if (seen.has(value)) return "[Circular]";
        seen.add(value);

        if (Array.isArray(value)) {
            return value.map((item) => sanitizeObject(item, extraSecrets, seen, depth + 1));
        }

        const out: Record<string, unknown> = {};
        for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
            if (SENSITIVE_KEY_PATTERN.test(key)) {
                out[key] = REDACTED;
            } else {
                out[key] = sanitizeObject(entry, extraSecrets, seen, depth + 1);
            }
        }
        return out;
    }

    return sanitizeText(String(value), extraSecrets);
}

export type LoggerOptions = {
    scope: string;
    level?: LogLevel;
    format?: LogFormat;
    extraSecrets?: readonly string[];
    write?: (line: string, level: LogLevel) => void;
    nowFn?: () => Date;
};

export type Logger = {
    debug: (message: string, meta?: Record<string, unknown>) => void;
    info: (message: string, meta?: Record<string, unknown>) => void;
    warn: (message: string, meta?: Record<string, unknown>) => void;
    error: (message: string, meta?: Record<string, unknown>) => void;
    child: (subScope: string) => Logger;
};

function resolveDefaultLevel(): LogLevel {
    const raw = process.env.LOG_LEVEL?.trim().toLowerCase();
    if (raw === "debug" || raw === "info" || raw === "warn" || raw === "error") return raw;
    return "info";
}

function resolveDefaultFormat(): LogFormat {
    const raw = process.env.LOG_FORMAT?.trim().toLowerCase();
    if (raw === "pretty" || raw === "json") return raw;
    return "json";
}

function defaultWriter(line: string, level: LogLevel): void {
    if (level === "error") {
        process.stderr.write(`${line}\n`);
    } else {
        process.stdout.write(`${line}\n`);
    }
}

export function createLogger(options: LoggerOptions): Logger {
    const level = options.level ?? resolveDefaultLevel();
    const format = options.format ?? resolveDefaultFormat();
    const extraSecrets = options.extraSecrets ?? [];
    const write = options.write ?? defaultWriter;
    const nowFn = options.nowFn ?? (() => new Date());

    const emit = (entryLevel: LogLevel, message: string, meta?: Record<string, unknown>): void => {
        if (LEVEL_WEIGHT[entryLevel] < LEVEL_WEIGHT[level]) return;
        const timestamp = nowFn().toISOString();
        const safeMessage = sanitizeText(message, extraSecrets);
        const safeMeta = meta ? (sanitizeObject(meta, extraSecrets) as Record<string, unknown>) : undefined;

        if (format === "pretty") {
            const metaText = safeMeta ? ` ${JSON.stringify(safeMeta)}` : "";
            write(`${timestamp} [${entryLevel.toUpperCase()}] [${options.scope}] ${safeMessage}${metaText}`, entryLevel);
            return;
        }

        const payload: Record<string, unknown> = {
            timestamp,
            level: entryLevel,
            scope: options.scope,
            message: safeMessage,
        };
        if (safeMeta && Object.keys(safeMeta).length > 0) {
            payload.meta = safeMeta;
        }
        write(JSON.stringify(payload), entryLevel);
    };

    return {
        debug: (message, meta) => emit("debug", message, meta),
        info: (message, meta) => emit("info", message, meta),
        warn: (message, meta) => emit("warn", message, meta),
        error: (message, meta) => emit("error", message, meta),
        child: (subScope) => createLogger({
            ...options,
            scope: `${options.scope}:${subScope}`,
        }),
    };
}

export function getLogger(scope: string): Logger {
    return createLogger({ scope });
}
