import fs from "node:fs";
import path from "node:path";

function assertFileExists(relativePath: string) {
    const fullPath = path.join(process.cwd(), relativePath);
    if (!fs.existsSync(fullPath)) {
        throw new Error(`필수 파일이 없습니다: ${relativePath}`);
    }
}

async function main() {
    // 현재 구조에서 반드시 유지되어야 하는 핵심 파일 스모크 체크
    assertFileExists("drizzle.config.ts");
    assertFileExists("src/db/schema.ts");
    assertFileExists("src/domains/attendance/repository.ts");
    assertFileExists("src/features/attendance.ts");
    assertFileExists("src/pipeline/interactionPipeline.ts");

    // 런타임 import가 깨지지 않는지 확인
    await import("../db/schema");
    await import("../db/client");
    await import("../domains/attendance/repository");
    await import("../features/attendance");
    await import("../pipeline/interactionPipeline");

    console.log("[Preflight] smoke checks passed");
}

void main().catch((error) => {
    console.error("[Preflight] failed:", error);
    process.exit(1);
});
