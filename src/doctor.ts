import dotenv from "dotenv";
import process from "process";
import { Client as PgClient } from "pg";
import { loadConfig } from "./utils/config";

dotenv.config({ quiet: true });

type CheckStatus = "PASS" | "FAIL" | "WARN";

type CheckResult = {
    status: CheckStatus;
    title: string;
    message: string;
    detail?: string;
};

type DoctorSummary = {
    results: CheckResult[];
    hasFailure: boolean;
    failCount: number;
    warnCount: number;
};

type EnvResolution = {
    value: string | null;
    sourceKey: string | null;
    usedAlias: boolean;
};

const COLORS = {
    reset: "\x1b[0m",
    red: "\x1b[31m",
    green: "\x1b[32m",
    yellow: "\x1b[33m",
    cyan: "\x1b[36m",
    dim: "\x1b[2m",
} as const;

const DB_URL_PATTERN = /^postgres(?:ql)?:\/\/[^\s]+$/i;
const DISCORD_TOKEN_PATTERN = /^[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{20,}$/;

function colorize(text: string, color: keyof typeof COLORS): string {
    return `${COLORS[color]}${text}${COLORS.reset}`;
}

function getBadge(status: CheckStatus): string {
    if (status === "PASS") return colorize("[PASS]", "green");
    if (status === "FAIL") return colorize("[FAIL]", "red");
    return colorize("[WARN]", "yellow");
}

function printResult(result: CheckResult): void {
    console.log(`${getBadge(result.status)} ${result.title} - ${result.message}`);
    if (result.detail) {
        console.log(`${COLORS.dim}       ${result.detail}${COLORS.reset}`);
    }
}

function pushResult(results: CheckResult[], result: CheckResult): void {
    results.push(result);
    printResult(result);
}

function resolveEnv(primaryKey: string, aliases: string[] = []): EnvResolution {
    const primaryValue = process.env[primaryKey]?.trim() ?? "";
    if (primaryValue.length > 0) {
        return { value: primaryValue, sourceKey: primaryKey, usedAlias: false };
    }

    for (const alias of aliases) {
        const aliasValue = process.env[alias]?.trim() ?? "";
        if (aliasValue.length > 0) {
            return { value: aliasValue, sourceKey: alias, usedAlias: true };
        }
    }

    return { value: null, sourceKey: null, usedAlias: false };
}

function formatUnknownError(error: unknown): string {
    if (error instanceof Error) return error.message;
    return "알 수 없는 오류";
}

function validateDatabaseUrl(databaseUrl: string): { ok: boolean; reason?: string } {
    const trimmed = databaseUrl.trim();

    if (/^["'].*["']$/.test(trimmed)) {
        return {
            ok: false,
            reason: "DATABASE_URL 값 전체가 따옴표로 감싸져 있습니다. .env 값에서 따옴표를 제거하세요.",
        };
    }

    if (trimmed.includes("\"") || trimmed.includes("'")) {
        return {
            ok: false,
            reason: "DATABASE_URL 내부에 따옴표가 포함되어 있습니다. URL 인코딩(%22, %27) 여부를 확인하세요.",
        };
    }

    if (!DB_URL_PATTERN.test(trimmed)) {
        return {
            ok: false,
            reason: "DATABASE_URL 형식이 postgres:// 또는 postgresql:// 로 시작하지 않거나 공백이 포함되어 있습니다.",
        };
    }

    try {
        const parsed = new URL(trimmed);
        if (parsed.protocol !== "postgres:" && parsed.protocol !== "postgresql:") {
            return {
                ok: false,
                reason: `지원하지 않는 DB 프로토콜입니다: ${parsed.protocol}`,
            };
        }

        if (!parsed.hostname) {
            return {
                ok: false,
                reason: "DATABASE_URL에 호스트 정보가 없습니다.",
            };
        }

        if (!parsed.pathname || parsed.pathname === "/") {
            return {
                ok: false,
                reason: "DATABASE_URL에 데이터베이스 이름이 없습니다.",
            };
        }

        return { ok: true };
    } catch {
        return {
            ok: false,
            reason: "DATABASE_URL이 유효한 URL 형식이 아닙니다.",
        };
    }
}

async function fetchWithTimeout(
    url: string,
    timeoutMs: number,
    init?: RequestInit,
): Promise<Response> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    try {
        return await fetch(url, {
            ...init,
            signal: controller.signal,
        });
    } finally {
        clearTimeout(timer);
    }
}

function classifyPostgresError(error: unknown): string {
    const message = formatUnknownError(error);
    const err = error as NodeJS.ErrnoException & { code?: string };

    if (err?.code === "28P01" || /authentication failed/i.test(message)) {
        return "DB 인증 실패: 사용자명/비밀번호를 확인하세요.";
    }

    if (err?.code === "3D000") {
        return "DB 접속 실패: 대상 데이터베이스가 존재하지 않습니다.";
    }

    if (err?.code === "42501") {
        return "DB 권한 오류: 해당 사용자에 필요한 권한이 없습니다.";
    }

    if (err?.code === "ECONNREFUSED") {
        return "DB 서버 연결 거부: 호스트/포트 또는 방화벽 설정을 확인하세요.";
    }

    if (err?.code === "ENOTFOUND") {
        return "DB 호스트를 찾을 수 없습니다: DATABASE_URL의 호스트명을 확인하세요.";
    }

    if (err?.code === "ETIMEDOUT" || /timeout/i.test(message)) {
        return "DB 연결 타임아웃: 네트워크 또는 DB 서버 상태를 확인하세요.";
    }

    return `DB 연결 오류: ${message}`;
}

function validateNodeVersion(results: CheckResult[]): void {
    const version = process.versions.node;
    const major = Number(version.split(".")[0] ?? "0");

    if (major >= 18) {
        pushResult(results, {
            status: "PASS",
            title: "Node.js 버전",
            message: `현재 ${process.version} (권장: v18 이상)`,
        });
        return;
    }

    pushResult(results, {
        status: "FAIL",
        title: "Node.js 버전",
        message: `현재 ${process.version} - v18 이상이 필요합니다.`,
    });
}

function validateRequiredEnv(results: CheckResult[]): {
    token: string | null;
    clientId: string | null;
    homeGuildId: string | null;
    databaseUrl: string | null;
} {
    const requiredEnvDefs = [
        { key: "TOKEN", aliases: ["DISCORD_BOT_TOKEN"], title: "봇 토큰" },
        { key: "CLIENT_ID", aliases: ["DISCORD_CLIENT_ID"], title: "애플리케이션 클라이언트 ID" },
        { key: "HOME_GUILD_ID", aliases: ["DISCORD_GUILD_ID"], title: "홈 길드 ID" },
        { key: "DATABASE_URL", aliases: [], title: "데이터베이스 URL" },
    ] as const;

    const resolved: Record<string, string | null> = {
        TOKEN: null,
        CLIENT_ID: null,
        HOME_GUILD_ID: null,
        DATABASE_URL: null,
    };

    for (const def of requiredEnvDefs) {
        const envResult = resolveEnv(def.key, [...def.aliases]);

        if (!envResult.value) {
            pushResult(results, {
                status: "FAIL",
                title: `.env 필수값 - ${def.title}`,
                message: `${def.key} 환경 변수가 비어 있거나 누락되었습니다.`,
            });
            continue;
        }

        resolved[def.key] = envResult.value;
        pushResult(results, {
            status: "PASS",
            title: `.env 필수값 - ${def.title}`,
            message: `${envResult.sourceKey} 확인 완료`,
        });

        if (envResult.usedAlias && envResult.sourceKey) {
            pushResult(results, {
                status: "WARN",
                title: `.env 네이밍 - ${def.title}`,
                message: `현재 ${envResult.sourceKey}를 사용 중입니다. 장기적으로 ${def.key}로 통일을 권장합니다.`,
            });
        }
    }

    return {
        token: resolved.TOKEN,
        clientId: resolved.CLIENT_ID,
        homeGuildId: resolved.HOME_GUILD_ID,
        databaseUrl: resolved.DATABASE_URL,
    };
}

function validateTokenFormat(results: CheckResult[], token: string | null): boolean {
    if (!token) return false;

    if (!DISCORD_TOKEN_PATTERN.test(token)) {
        pushResult(results, {
            status: "FAIL",
            title: "Discord 토큰 형식",
            message: "TOKEN 형식이 올바르지 않습니다. (세그먼트 패턴 불일치)",
        });
        return false;
    }

    pushResult(results, {
        status: "PASS",
        title: "Discord 토큰 형식",
        message: "형식 검사 통과",
    });

    return true;
}

function validateClientAndGuildId(
    results: CheckResult[],
    clientId: string | null,
    homeGuildId: string | null,
): void {
    const snowflakePattern = /^\d{17,20}$/;

    if (clientId && snowflakePattern.test(clientId)) {
        pushResult(results, {
            status: "PASS",
            title: "CLIENT_ID 형식",
            message: "Discord Snowflake 형식 검사 통과",
        });
    } else if (clientId) {
        pushResult(results, {
            status: "FAIL",
            title: "CLIENT_ID 형식",
            message: "CLIENT_ID가 Discord Snowflake 형식(17~20자리 숫자)이 아닙니다.",
        });
    }

    if (homeGuildId && snowflakePattern.test(homeGuildId)) {
        pushResult(results, {
            status: "PASS",
            title: "HOME_GUILD_ID 형식",
            message: "Discord Snowflake 형식 검사 통과",
        });
    } else if (homeGuildId) {
        pushResult(results, {
            status: "FAIL",
            title: "HOME_GUILD_ID 형식",
            message: "HOME_GUILD_ID가 Discord Snowflake 형식(17~20자리 숫자)이 아닙니다.",
        });
    }
}

async function validateDiscordConnectivity(results: CheckResult[], token: string | null): Promise<void> {
    try {
        const gatewayRes = await fetchWithTimeout(
            "https://discord.com/api/v10/gateway",
            5000,
            { method: "GET" },
        );

        if (!gatewayRes.ok) {
            pushResult(results, {
                status: "FAIL",
                title: "Discord API 네트워크",
                message: `discord.com 도달 실패 (HTTP ${gatewayRes.status})`,
            });
            return;
        }

        pushResult(results, {
            status: "PASS",
            title: "Discord API 네트워크",
            message: `discord.com 접근 가능 (HTTP ${gatewayRes.status})`,
        });
    } catch (error) {
        const err = error as NodeJS.ErrnoException;
        const reason = err?.name === "AbortError"
            ? "요청 타임아웃"
            : formatUnknownError(error);

        pushResult(results, {
            status: "FAIL",
            title: "Discord API 네트워크",
            message: `discord.com 접속 실패 - ${reason}`,
        });
        return;
    }

    if (!token) return;

    try {
        const meRes = await fetchWithTimeout(
            "https://discord.com/api/v10/users/@me",
            5000,
            {
                method: "GET",
                headers: {
                    Authorization: `Bot ${token}`,
                },
            },
        );

        if (meRes.status === 401) {
            pushResult(results, {
                status: "FAIL",
                title: "Discord 토큰 인증",
                message: "토큰 인증 실패 (HTTP 401). TOKEN 값이 유효한지 확인하세요.",
            });
            return;
        }

        if (!meRes.ok) {
            pushResult(results, {
                status: "FAIL",
                title: "Discord 토큰 인증",
                message: `Discord 토큰 인증 실패 (HTTP ${meRes.status})`,
            });
            return;
        }

        pushResult(results, {
            status: "PASS",
            title: "Discord 토큰 인증",
            message: "Discord API 인증 확인 완료",
        });
    } catch (error) {
        const err = error as NodeJS.ErrnoException;
        const reason = err?.name === "AbortError"
            ? "요청 타임아웃"
            : formatUnknownError(error);

        pushResult(results, {
            status: "FAIL",
            title: "Discord 토큰 인증",
            message: `토큰 인증 요청 실패 - ${reason}`,
        });
    }
}

function validateNotionEnv(results: CheckResult[]): void {
    let notionEnabled = false;
    try {
        notionEnabled = loadConfig().assignment?.notion?.enabled === true;
    } catch {
        // config.yaml 읽기 실패 시 Notion 검증 스킵
        pushResult(results, {
            status: "WARN",
            title: "Notion 설정 확인",
            message: "config.yaml을 읽을 수 없어 Notion env 검증을 건너뜁니다.",
        });
        return;
    }

    if (!notionEnabled) {
        pushResult(results, {
            status: "PASS",
            title: "Notion 동기화",
            message: "assignment.notion.enabled=false — Notion env 검증 생략",
        });
        return;
    }

    // NOTION_API_KEY 우선, NOTION_TOKEN은 구버전 호환 alias
    const tokenResult = resolveEnv("NOTION_API_KEY", ["NOTION_TOKEN"]);
    if (!tokenResult.value) {
        pushResult(results, {
            status: "FAIL",
            title: ".env 필수값 - Notion API 키",
            message: "NOTION_API_KEY 환경 변수가 비어 있거나 누락되었습니다.",
        });
    } else {
        pushResult(results, {
            status: "PASS",
            title: ".env 필수값 - Notion API 키",
            message: `${tokenResult.sourceKey} 확인 완료`,
        });
        if (tokenResult.usedAlias) {
            pushResult(results, {
                status: "WARN",
                title: ".env 네이밍 - Notion API 키",
                message: "현재 NOTION_TOKEN을 사용 중입니다. 장기적으로 NOTION_API_KEY로 통일을 권장합니다.",
            });
        }
    }

    const dbIdResult = resolveEnv("NOTION_DATABASE_ID");
    if (!dbIdResult.value) {
        pushResult(results, {
            status: "FAIL",
            title: ".env 필수값 - Notion Database ID",
            message: "NOTION_DATABASE_ID 환경 변수가 비어 있거나 누락되었습니다.",
        });
    } else {
        pushResult(results, {
            status: "PASS",
            title: ".env 필수값 - Notion Database ID",
            message: "NOTION_DATABASE_ID 확인 완료",
        });
    }
}

async function validateDatabaseConnectivity(results: CheckResult[], databaseUrl: string | null): Promise<void> {
    if (!databaseUrl) return;

    const dbUrlValidation = validateDatabaseUrl(databaseUrl);
    if (!dbUrlValidation.ok) {
        pushResult(results, {
            status: "FAIL",
            title: "DATABASE_URL 형식",
            message: dbUrlValidation.reason ?? "DATABASE_URL 형식 오류",
        });
        return;
    }

    pushResult(results, {
        status: "PASS",
        title: "DATABASE_URL 형식",
        message: "형식 검사 통과",
    });

    const client = new PgClient({
        connectionString: databaseUrl,
        connectionTimeoutMillis: 5000,
        query_timeout: 5000,
    });

    try {
        await client.connect();
        const pingResult = await client.query("SELECT 1 AS health_check");

        if (pingResult.rowCount !== 1) {
            pushResult(results, {
                status: "WARN",
                title: "PostgreSQL 연결 진단",
                message: "DB 연결은 성공했지만 Ping 결과가 예상과 다릅니다.",
            });
            return;
        }

        pushResult(results, {
            status: "PASS",
            title: "PostgreSQL 연결 진단",
            message: "DB 연결 및 SELECT 1 Ping 테스트 성공",
        });
    } catch (error) {
        pushResult(results, {
            status: "FAIL",
            title: "PostgreSQL 연결 진단",
            message: classifyPostgresError(error),
        });
    } finally {
        await client.end().catch(() => undefined);
    }
}

export async function runDoctor(): Promise<DoctorSummary> {
    const results: CheckResult[] = [];

    console.log(colorize("\n=== Bito Environment Doctor ===", "cyan"));

    validateNodeVersion(results);

    const env = validateRequiredEnv(results);
    validateClientAndGuildId(results, env.clientId, env.homeGuildId);

    const tokenFormatIsValid = validateTokenFormat(results, env.token);
    await validateDiscordConnectivity(results, tokenFormatIsValid ? env.token : null);
    await validateDatabaseConnectivity(results, env.databaseUrl);
    validateNotionEnv(results);

    const failCount = results.filter((result) => result.status === "FAIL").length;
    const warnCount = results.filter((result) => result.status === "WARN").length;

    console.log(colorize("\n=== Doctor Summary ===", "cyan"));
    console.log(`PASS: ${results.filter((r) => r.status === "PASS").length}`);
    console.log(`WARN: ${warnCount}`);
    console.log(`FAIL: ${failCount}`);

    if (failCount > 0) {
        console.log(colorize("\n❌ 환경 설정에 문제가 있어 봇을 실행할 수 없습니다.", "red"));
    } else {
        console.log(colorize("\n✅ 봇을 실행할 준비가 완료되었습니다.", "green"));
    }

    return {
        results,
        hasFailure: failCount > 0,
        failCount,
        warnCount,
    };
}

async function main(): Promise<void> {
    const summary = await runDoctor();
    process.exit(summary.hasFailure ? 1 : 0);
}

if (require.main === module) {
    void main().catch((error) => {
        console.error(colorize(`\n[Doctor Fatal] ${formatUnknownError(error)}`, "red"));
        process.exit(1);
    });
}
