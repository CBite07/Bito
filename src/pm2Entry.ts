import { runDoctor } from "./doctor";
import { spawnSync } from "node:child_process";

function runGuardCommand(command: string, args: string[]) {
    const result = spawnSync(command, args, {
        cwd: process.cwd(),
        env: process.env,
        encoding: "utf8",
    });

    return {
        success: (result.status ?? 1) === 0,
        status: result.status,
        stdout: result.stdout?.trim() ?? "",
        stderr: result.stderr?.trim() ?? "",
        error: result.error,
    };
}

async function bootstrap(): Promise<void> {
    // RUN_TESTS_ON_BOOT=true 일 때만 테스트 실행 (기본 비활성화)
    // tsc --noEmit은 300~500MB 메모리를 소비해 512MB 힙 환경에서 OOM 유발
    if (process.env.RUN_TESTS_ON_BOOT === "true") {
        const testResult = runGuardCommand("pnpm", ["run", "test"]);
        if (!testResult.success) {
            console.error("[PM2 Guard] 테스트 실패로 봇 실행을 차단합니다.");
            console.error(`[PM2 Guard] Command: pnpm run test (exit=${testResult.status ?? "unknown"})`);
            if (testResult.error) {
                console.error("[PM2 Guard] 테스트 실행 오류:", testResult.error);
            }
            if (testResult.stdout) {
                console.error("[PM2 Guard] test stdout:\n" + testResult.stdout);
            }
            if (testResult.stderr) {
                console.error("[PM2 Guard] test stderr:\n" + testResult.stderr);
            }
            process.exit(78);
            return;
        }
    } else {
        console.log("[PM2 Guard] 부팅 테스트 건너뜀 (RUN_TESTS_ON_BOOT=true 로 활성화 가능)");
    }

    const summary = await runDoctor();

    if (summary.hasFailure) {
        console.error("[PM2 Guard] Doctor 진단 실패로 봇 실행을 차단합니다.");
        process.exit(78);
        return;
    }

    await import("./index");
}

void bootstrap().catch((error) => {
    console.error("[PM2 Guard] Bootstrap 실패:", error);
    process.exit(1);
});
