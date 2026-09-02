const fs = require("node:fs");
const path = require("node:path");

const projectDirectory = path.resolve(__dirname, "..");
const outputDirectory = path.resolve(projectDirectory, "dist");

if (path.dirname(outputDirectory) !== projectDirectory || path.basename(outputDirectory) !== "dist") {
    throw new Error(`안전하지 않은 빌드 정리 경로입니다: ${outputDirectory}`);
}

fs.rmSync(outputDirectory, { recursive: true, force: true });
