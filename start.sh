#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$SCRIPT_DIR"

if [ ! -d node_modules ]; then
  echo "[KIRA_BOT] Dependencies missing. Running install.sh first..."
  bash ./install.sh
fi

if [ ! -f .env ] && [ -f .env.example ]; then
  cp .env.example .env
fi

mkdir -p data sessions logs

if [ "${1:-}" = "--dashboard" ]; then
  echo "[KIRA_BOT] Starting Control Center Dashboard in standalone mode..."
  exec node src/dashboard.js --standalone
elif [ "${1:-}" = "--discover" ]; then
  echo "[KIRA_BOT] Running Autonomous API Discovery Engine..."
  exec node src/api-discovery.js --cli
else
  exec node src/index.js
fi
