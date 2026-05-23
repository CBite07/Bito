#!/bin/sh
export NODE_OPTIONS="--max-old-space-size=180"

if [ "${DEPLOY_COMMANDS_ON_BOOT:-false}" = "true" ]; then
    echo "[PM2 Start] Discord 명령어를 먼저 동기화합니다."
    pnpm run commands:deploy
    status=$?

    if [ "$status" -ne 0 ]; then
        echo "[PM2 Start] Discord 명령어 동기화 실패로 봇 실행을 중단합니다. exit=$status" >&2
        exit 78
    fi
fi

exec ./node_modules/.bin/tsx src/pm2Entry.ts "$@"
