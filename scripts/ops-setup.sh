#!/bin/sh
set -eu
PROJECT_DIR=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
cd "$PROJECT_DIR"
mkdir -p logs backups/postgres
chmod 700 backups/postgres
pnpm install --frozen-lockfile
if ! pnpm exec pm2 conf pm2-logrotate:max_size >/dev/null 2>&1; then pnpm exec pm2 install pm2-logrotate; fi
pnpm exec pm2 set pm2-logrotate:max_size 10M
pnpm exec pm2 set pm2-logrotate:retain 7
pnpm exec pm2 set pm2-logrotate:compress true
PNPM_BIN=$(command -v pnpm)
# Ubuntu 서버는 UTC를 사용하므로 18:30 UTC = 다음 날 03:30 KST입니다.
CRON_LINE="30 18 * * * cd \"$PROJECT_DIR\" && \"$PNPM_BIN\" run db:backup >> \"$PROJECT_DIR/logs/backup.log\" 2>&1"
CRON_TEMP=$(mktemp)
trap 'rm -f "$CRON_TEMP"' EXIT INT TERM
(crontab -l 2>/dev/null || true) | grep -v '# Bito PostgreSQL backup' > "$CRON_TEMP" || true
printf '%s\n' "$CRON_LINE # Bito PostgreSQL backup" >> "$CRON_TEMP"
crontab "$CRON_TEMP"
echo "[Setup] 출력되는 sudo 명령을 한 번 실행해 PM2 부팅 자동실행을 등록하세요."
pnpm exec pm2 startup
echo "[Setup] 이후 pnpm ops:deploy를 실행하세요."
