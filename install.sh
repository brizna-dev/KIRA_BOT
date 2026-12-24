#!/usr/bin/env bash
set -euo pipefail

PURPLE='\033[0;35m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
RED='\033[0;31m'
NC='\033[0m'

echo -e "${PURPLE}========================================${NC}"
echo -e "              ${GREEN}KIRA_BOT${NC}"
echo -e "${PURPLE}      Termux / Linux Installer${NC}"
echo -e "${PURPLE}             BRIZNA-DEV${NC}"
echo -e "${PURPLE}========================================${NC}"
echo ""

IS_TERMUX=false
if [ -n "${TERMUX_VERSION:-}" ] || [ -d "/data/data/com.termux/files/usr" ]; then
  IS_TERMUX=true
  echo -e "${GREEN}[OK]${NC} Termux environment detected (${TERMUX_VERSION:-Android})."
else
  echo -e "${YELLOW}[INFO]${NC} Non-Termux Linux environment detected."
fi

if [ "$IS_TERMUX" = true ]; then
  echo -e "${PURPLE}[STEP]${NC} Updating Termux packages..."
  pkg update -y && pkg upgrade -y
  for pkg_name in nodejs-lts git ffmpeg unzip; do
    if ! command -v "${pkg_name%%-*}" >/dev/null 2>&1; then
      echo -e "${PURPLE}[STEP]${NC} Installing $pkg_name..."
      pkg install -y "$pkg_name"
    else
      echo -e "${GREEN}[OK]${NC} $pkg_name already installed."
    fi
  done
fi

if ! command -v node >/dev/null 2>&1; then
  echo -e "${RED}[ERROR]${NC} Node.js is required (>=20.0.0). Install Node.js LTS and re-run ./install.sh"
  exit 1
fi

NODE_MAJOR=$(node -v | sed -E 's/^v([0-9]+).*/\1/')
echo -e "${GREEN}[OK]${NC} Node.js $(node -v) detected."
if [ "$NODE_MAJOR" -lt 20 ]; then
  echo -e "${RED}[ERROR]${NC} Node.js >=20.0.0 is required (found $(node -v))."
  exit 1
fi

if command -v ffmpeg >/dev/null 2>&1; then
  echo -e "${GREEN}[OK]${NC} ffmpeg available (stickers/media conversion enabled)."
else
  echo -e "${YELLOW}[WARN]${NC} ffmpeg not found. Multimedia commands (!sticker, !toimg, !tomp3, !compress) require ffmpeg."
fi

echo -e "${PURPLE}[STEP]${NC} Creating runtime directories..."
mkdir -p data sessions logs config plugins integrations docs

if [ ! -f .env ] && [ -f .env.example ]; then
  cp .env.example .env
  echo -e "${GREEN}[OK]${NC} Created .env from .env.example"
fi

echo -e "${PURPLE}[STEP]${NC} Installing Node.js dependencies..."
npm install --no-audit --no-fund

echo -e "${PURPLE}[STEP]${NC} Checking required files & syntax..."
for req_file in src/index.js src/connection.js src/pairing.js src/commands.js src/database.js src/dashboard.js integrations/catalog.json; do
  if [ ! -f "$req_file" ]; then
    echo -e "${RED}[ERROR]${NC} Missing required file: $req_file"
    exit 1
  fi
done
npm run check

echo ""
echo -e "${GREEN}========================================${NC}"
echo -e "${GREEN}  KIRA_BOT installation completed!${NC}"
echo -e "${GREEN}========================================${NC}"
echo ""
echo "Next steps:"
echo "  1. (Optional) Edit .env to add OWNER_NUMBER or AI API keys."
echo "  2. Run:  ./start.sh"
echo "  3. Enter your WhatsApp number with country code for Pairing Code."
echo "  4. Open the Control Center at: http://127.0.0.1:3000"
echo "     (Dashboard login password is saved in data/.dashboard_auth)"
echo ""
