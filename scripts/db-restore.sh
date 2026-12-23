#!/bin/sh
set -eu
PROJECT_DIR=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
FILE=${1:-}
if [ -z "$FILE" ] || [ ! -f "$FILE" ]; then echo "사용법: pnpm db:restore -- <dump>" >&2; exit 64; fi
if [ -z "${DATABASE_URL:-}" ] && [ -f "$PROJECT_DIR/.env" ]; then
    DATABASE_URL=$(cd "$PROJECT_DIR" && node -e "require('dotenv').config({quiet:true}); process.stdout.write(process.env.DATABASE_URL || '')")
    export DATABASE_URL
fi
if [ -z "${DATABASE_URL:-}" ]; then echo "DATABASE_URL이 필요합니다." >&2; exit 78; fi
if ! command -v psql >/dev/null 2>&1; then echo "postgresql-client의 psql이 필요합니다." >&2; exit 78; fi
umask 077
TEMP_PGPASS=$(mktemp)
cleanup() { rm -f -- "$TEMP_PGPASS"; }
trap cleanup EXIT INT TERM

eval "$(node "$PROJECT_DIR/scripts/pg-env.cjs" "$TEMP_PGPASS")"
export PGPASSFILE="$TEMP_PGPASS"

DATABASE_NAME=$(psql -Atqc 'SELECT current_database()')
echo "[Restore] 대상 DB: $DATABASE_NAME"
echo "[Restore] 백업 파일: $(basename "$FILE")"
CONFIRM_VALUE=${CONFIRM_RESTORE:-}
if [ -t 0 ] && [ -z "$CONFIRM_VALUE" ]; then
    printf "복원하려면 대상 DB 이름(%s)을 입력하세요: " "$DATABASE_NAME"
    IFS= read -r CONFIRM_VALUE
fi
if [ "$CONFIRM_VALUE" != "$DATABASE_NAME" ]; then
    echo "복원을 중단했습니다. 자동 실행은 CONFIRM_RESTORE=$DATABASE_NAME 을 지정해야 합니다." >&2
    exit 78
fi
sh "$PROJECT_DIR/scripts/db-backup-verify.sh" "$FILE"
pg_restore --dbname="$PGDATABASE" --clean --if-exists --no-owner --no-acl --exit-on-error "$FILE"
echo "[Restore] 복원 완료. pnpm db:migrate와 pnpm ops:restart를 실행해주세요."
