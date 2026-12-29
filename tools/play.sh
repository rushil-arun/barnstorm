#!/usr/bin/env bash
# Builds a frozen development snapshot (with the window.__bs test hook) and serves it, so playtests never see half-edited files.
# Usage: tools/play.sh [dir] [port]
set -euo pipefail
repo="$(cd "$(dirname "$0")/.." && pwd)"
dir="${1:-${TMPDIR:-/tmp}/toofan-play}"
port="${2:-8090}"
mkdir -p "$dir/dist"
cd "$repo"
NODE_ENV=development npx vite build --mode development --outDir "$dir/dist/client" --emptyOutDir --logLevel warn
npx esbuild ./server/main.ts --bundle --platform=node --format=esm --packages=external --log-level=warning --outfile="$dir/dist/server/main.js"
ln -sfn "$repo/node_modules" "$dir/node_modules"
cd "$dir"
PORT="$port" RTC_PORT="${RTC_PORT:-$((port + 1000))}" exec node dist/server/main.js
