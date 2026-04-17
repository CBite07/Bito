#!/bin/sh
export NODE_OPTIONS="--max-old-space-size=180"
exec ./node_modules/.bin/tsx src/pm2Entry.ts "$@"
