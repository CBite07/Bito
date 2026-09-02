import fs from "node:fs";
import path from "node:path";
import { initDB, disconnectDB } from "./utils/db";
import { loadConfig } from "./utils/config";
import { loadEnv } from "./utils/env";
import { formatError } from "./utils/errors";

type CheckStatus = "PASS" | "FAIL" | "WARN";
type CheckResult = { status: CheckStatus; title: string; message: string };
export type DoctorSummary = { results: CheckResult[]; hasFailure: boolean; failCount: number; warnCount: number };

async function checkUrl(title: string, url: string): Promise<CheckResult> {
    try {
        const response = await fetch(url, { method: "HEAD", signal: AbortSignal.timeout(5_000) });
        return response.ok || response.status === 405
            ? { status: "PASS", title, message: `HTTP ${response.status}` }
            : { status: "WARN", title, message: `HTTP ${response.status}` };
    } catch (error) {
        return { status: "WARN", title, message: formatError(error) };
    }
}

export async function runDoctor(): Promise<DoctorSummary> {
    const results: CheckResult[] = [];
    const run = async (title: string, action: () => void | Promise<void>): Promise<void> => {
        try {
            await action();
            results.push({ status: "PASS", title, message: "정상" });
        } catch (error) {
            results.push({ status: "FAIL", title, message: formatError(error) });
        }
    };

    await run("Node.js 24 LTS", () => {
        if (Number(process.versions.node.split(".")[0]) !== 24) throw new Error(`현재 ${process.version}; Node 24.x가 필요합니다.`);
    });
    await run("환경 변수", () => { loadEnv(); });
    await run("config.yaml", () => { loadConfig(); });
    await run("빌드 산출물", () => {
        if (!fs.existsSync(path.join(process.cwd(), "dist", "index.js"))) throw new Error("pnpm build를 먼저 실행해주세요.");
    });
    await run("PostgreSQL 스키마", () => initDB());

    const config = loadConfig();
    results.push(await checkUrl("대림대 학식 페이지", config.cafeteria.pageUrl));
    results.push(await checkUrl("Discord API", "https://discord.com/api/v10/gateway"));

    for (const result of results) console.log(`[${result.status}] ${result.title} - ${result.message}`);
    const failCount = results.filter((result) => result.status === "FAIL").length;
    const warnCount = results.filter((result) => result.status === "WARN").length;
    console.log(`Doctor: PASS ${results.length - failCount - warnCount} / WARN ${warnCount} / FAIL ${failCount}`);
    return { results, hasFailure: failCount > 0, failCount, warnCount };
}

async function main(): Promise<void> {
    try {
        const summary = await runDoctor();
        await disconnectDB();
        process.exitCode = summary.hasFailure ? 1 : 0;
    } catch (error) {
        console.error(`[Doctor] 실행 실패: ${formatError(error)}`);
        await disconnectDB().catch(() => undefined);
        process.exitCode = 1;
    }
}

if (require.main === module) void main();
