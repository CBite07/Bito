#!/bin/sh
set -eu
PROJECT_DIR=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
BACKUP_DIR="$PROJECT_DIR/backups/postgres"
FILE=${1:-}
if [ -z "$FILE" ]; then FILE=$(find "$BACKUP_DIR" -maxdepth 1 -type f -name 'bito-*.dump' -print | sort -r | sed -n '1p'); fi
if [ -z "$FILE" ] || [ ! -f "$FILE" ] || [ ! -f "$FILE.sha256" ]; then echo "[Backup] 검증할 파일이 없습니다." >&2; exit 1; fi
if command -v sha256sum >/dev/null 2>&1; then
    (cd "$(dirname "$FILE")" && sha256sum --check "$(basename "$FILE").sha256")
else
    EXPECTED=$(awk '{print $1}' "$FILE.sha256")
    ACTUAL=$(shasum -a 256 "$FILE" | awk '{print $1}')
    [ "$EXPECTED" = "$ACTUAL" ] || { echo "[Backup] 체크섬 불일치" >&2; exit 1; }
fi
pg_restore --list "$FILE" >/dev/null
echo "[Backup] 검증 완료: $FILE"
