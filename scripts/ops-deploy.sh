#!/bin/sh
set -eu
PROJECT_DIR=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
cd "$PROJECT_DIR"
mkdir -p logs backups/postgres
chmod 700 backups/postgres
echo "[Deploy] 의존성 설치"
pnpm install --frozen-lockfile
echo "[Deploy] 테스트 및 빌드"
pnpm run ci:check
echo "[Deploy] DB 백업"
pnpm run db:backup:deploy
if pnpm exec pm2 describe bito >/dev/null 2>&1; then pnpm exec pm2 stop bito; fi
echo "[Deploy] DB 마이그레이션"
pnpm run db:migrate
echo "[Deploy] 환경 및 DB 진단"
pnpm run ops:doctor
echo "[Deploy] Discord 명령어 동기화"
pnpm run commands:deploy
echo "[Deploy] Bito 시작"
pnpm exec pm2 startOrRestart ecosystem.config.cjs --env production
pnpm exec pm2 save
pnpm exec pm2 describe bito
PID=$(pnpm exec pm2 pid bito)
case "$PID" in
    ''|0|*[!0-9]*) echo "[Deploy] PM2가 bito 온라인 PID를 확인하지 못했습니다." >&2; exit 1 ;;
esac
echo "[Deploy] 완료: bito pid=$PID"
