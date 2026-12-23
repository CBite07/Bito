#!/bin/sh
set -eu

PROJECT_DIR=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
BACKUP_KIND=${1:-daily}
case "$BACKUP_KIND" in
    daily|deploy) ;;
    *)
        echo "[Backup] 허용되지 않은 백업 종류입니다: $BACKUP_KIND (daily 또는 deploy만 허용)" >&2
        exit 64
        ;;
esac
BACKUP_DIR="$PROJECT_DIR/backups/postgres"
if [ -z "${DATABASE_URL:-}" ] && [ -f "$PROJECT_DIR/.env" ]; then
    DATABASE_URL=$(cd "$PROJECT_DIR" && node -e "require('dotenv').config({quiet:true}); process.stdout.write(process.env.DATABASE_URL || '')")
    export DATABASE_URL
fi
if [ -z "${DATABASE_URL:-}" ]; then echo "[Backup] DATABASE_URL이 필요합니다." >&2; exit 78; fi
if ! command -v pg_dump >/dev/null 2>&1 || ! command -v pg_restore >/dev/null 2>&1; then
    echo "[Backup] postgresql-client를 설치해주세요." >&2
    exit 78
fi
mkdir -p "$BACKUP_DIR"
chmod 700 "$BACKUP_DIR"
STAMP=$(date -u +%Y%m%dT%H%M%SZ)
FINAL="$BACKUP_DIR/bito-${BACKUP_KIND}-${STAMP}.dump"
TEMP="$FINAL.tmp"
TEMP_CHECKSUM="$FINAL.sha256.tmp"
umask 077
TEMP_PGPASS=$(mktemp)
cleanup() { rm -f -- "$TEMP" "$TEMP_CHECKSUM" "$TEMP_PGPASS"; }
trap cleanup EXIT INT TERM

eval "$(node "$PROJECT_DIR/scripts/pg-env.cjs" "$TEMP_PGPASS")"
export PGPASSFILE="$TEMP_PGPASS"

pg_dump --format=custom --compress=9 --no-owner --no-acl --file="$TEMP"
pg_restore --list "$TEMP" >/dev/null
if command -v sha256sum >/dev/null 2>&1; then
    (cd "$BACKUP_DIR" && sha256sum "$(basename "$TEMP")") > "$TEMP_CHECKSUM"
    (cd "$BACKUP_DIR" && sha256sum --check "$(basename "$TEMP_CHECKSUM")") >/dev/null
    HASH=$(awk '{print $1}' "$TEMP_CHECKSUM")
else
    HASH=$(shasum -a 256 "$TEMP" | awk '{print $1}')
    printf '%s  %s\n' "$HASH" "$(basename "$TEMP")" > "$TEMP_CHECKSUM"
    (cd "$BACKUP_DIR" && shasum -a 256 --check "$(basename "$TEMP_CHECKSUM")") >/dev/null
fi
printf '%s  %s\n' "$HASH" "$(basename "$FINAL")" > "$TEMP_CHECKSUM"
mv -- "$TEMP" "$FINAL"
mv -- "$TEMP_CHECKSUM" "$FINAL.sha256"
chmod 600 "$FINAL" "$FINAL.sha256"
KEEP=14
[ "$BACKUP_KIND" = "deploy" ] && KEEP=10
find "$BACKUP_DIR" -maxdepth 1 -type f -name "bito-${BACKUP_KIND}-*.dump" -print | sort -r | sed -n "$((KEEP + 1)),\$p" | while IFS= read -r OLD; do
    [ -n "$OLD" ] || continue
    rm -f -- "$OLD" "$OLD.sha256"
done
echo "[Backup] 완료: $FINAL"
