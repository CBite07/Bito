import fs from "node:fs";
import path from "node:path";
import { loadCommandCatalog } from "../utils/commandRegistry";

const requiredFiles = [
    "ecosystem.config.cjs",
    "eslint.config.mjs",
    "config.example.yaml",
    ".env.example",
    "migrations/1756000000000_bito-v2-baseline.cjs",
    "migrations/1788278400000_add-maintenance-task.cjs",
    "scripts/db-backup.sh",
    "scripts/pg-env.cjs",
    "src/config/brand.ts",
    "src/config/features.ts",
    "src/infra/logger.ts",
    "src/infra/http/safe-client.ts",
    "src/infra/cache/index.ts",
    "src/infra/storage/index.ts",
    "src/infra/scheduler/index.ts",
    "src/integrations/daelim/index.ts",
    "src/domains/attendance/repository.ts",
    "src/pipeline/interactionPipeline.ts",
];
for (const relativePath of requiredFiles) {
    if (!fs.existsSync(path.join(process.cwd(), relativePath))) throw new Error(`필수 파일 누락: ${relativePath}`);
}
const catalog = loadCommandCatalog();
const names = catalog.commandBodies.map((command) => command.name);
const expected = ["상태", "역할선택창", "역할일괄부여", "잠금", "청소", "초대링크", "출석"].sort((a, b) => a.localeCompare(b));
if (names.length !== expected.length || names.some((name, idx) => name !== expected[idx])) {
    throw new Error(`명령 카탈로그가 예상과 다릅니다: ${names.join(", ")}`);
}
console.log(`[Preflight] ${names.length}개 명령과 Phase 2 기반 모듈 포함 핵심 파일 ${requiredFiles.length}개 확인 완료`);
