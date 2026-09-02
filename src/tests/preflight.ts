import fs from "node:fs";
import path from "node:path";
import { loadCommandCatalog } from "../utils/commandRegistry";

const requiredFiles = [
    "ecosystem.config.cjs",
    "migrations/1756000000000_bito-v2-baseline.cjs",
    "migrations/1788278400000_add-maintenance-task.cjs",
    "scripts/db-backup.sh",
    "src/domains/attendance/repository.ts",
    "src/pipeline/interactionPipeline.ts",
];
for (const relativePath of requiredFiles) {
    if (!fs.existsSync(path.join(process.cwd(), relativePath))) throw new Error(`필수 파일 누락: ${relativePath}`);
}
const catalog = loadCommandCatalog();
const names = catalog.commandBodies.map((command) => command.name);
if (names.length !== 7 || !names.includes("상태") || names.includes("학식")) {
    throw new Error(`명령 카탈로그가 예상과 다릅니다: ${names.join(", ")}`);
}
console.log(`[Preflight] ${names.length}개 명령과 핵심 파일 확인 완료`);
