import fs from "node:fs";
import path from "node:path";
import { resolveFeatureConfig } from "../config/features";
import { loadCommandCatalog } from "../utils/commandRegistry";

const requiredFiles = [
    "ecosystem.config.cjs",
    "eslint.config.mjs",
    "config.example.yaml",
    ".env.example",
    "docs/rebranding.md",
    "docs/bus-options.md",
    "docs/RUNBOOK.md",
    "docs/RELEASE_CHECKLIST.md",
    "docs/CHANGELOG.md",
    "migrations/1756000000000_bito-v2-baseline.cjs",
    "migrations/1788278400000_add-maintenance-task.cjs",
    "migrations/1798000000000_phase2-features.cjs",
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
    "src/domains/assignments/service.ts",
    "src/features/notificationRolePanel.ts",
    "src/features/todayMeal.ts",
    "src/features/proactiveDm/engine.ts",
    "src/pipeline/interactionPipeline.ts",
];
for (const relativePath of requiredFiles) {
    if (!fs.existsSync(path.join(process.cwd(), relativePath))) throw new Error(`필수 파일 누락: ${relativePath}`);
}
const defaultFeatures = resolveFeatureConfig({ env: {} });
const catalog = loadCommandCatalog(defaultFeatures);
const names = catalog.commandBodies.map((command) => command.name);
const expected = [
    "과제",
    "내정보",
    "데이터삭제",
    "상태",
    "알림역할",
    "역할선택창",
    "역할일괄부여",
    "오늘의메뉴",
    "잠금",
    "청소",
    "초대링크",
    "출석",
].sort((a, b) => a.localeCompare(b));
if (names.length !== expected.length || names.some((name, idx) => name !== expected[idx])) {
    throw new Error(`명령 카탈로그가 예상과 다릅니다: ${names.join(", ")}`);
}
console.log(`[Preflight] ${names.length}개 명령과 Phase 2 모듈·문서 포함 핵심 파일 ${requiredFiles.length}개 확인 완료`);
