<div align="center">

<img src="./docs/assets/banner.jpg" alt="KIRA_BOT Banner" width="100%" />

<br />

<img src="./docs/assets/logo.jpg" alt="KIRA_BOT Logo" width="110" style="border-radius:18px" />

# KIRA_BOT

**Advanced WhatsApp Automation Bot with AI, Autonomous API Integrations, Group Management & Web Dashboard.**

Built by **BRIZNA-DEV** · Optimized for **Termux / Android / ARM64**

[![Node.js](https://img.shields.io/badge/Node.js-%3E%3D20_LTS-8b5cf6?style=flat-square&logo=node.js&logoColor=white)](https://nodejs.org/)
[![Baileys](https://img.shields.io/badge/Baileys-v7.3.0-6d28d9?style=flat-square)](https://github.com/WhiskeySockets/Baileys)
[![SQLite](https://img.shields.io/badge/SQLite-sql.js_WASM-a78bfa?style=flat-square&logo=sqlite&logoColor=white)](https://sql.js.org/)
[![Termux](https://img.shields.io/badge/Termux-ARM64_Ready-16161e?style=flat-square&logo=android&logoColor=a78bfa)](https://termux.dev/)
[![Version](https://img.shields.io/badge/Version-v1.0.0-8b5cf6?style=flat-square)](https://github.com/brizna-dev/KIRA_BOT/releases)
[![License](https://img.shields.io/badge/License-MIT-22c55e?style=flat-square)](./LICENSE)

[English](./README.md) · [Español](./docs/README.es.md) · [API Catalog](./docs/API_CATALOG.md) · [Security](./SECURITY.md)

</div>

---

## Overview

**KIRA_BOT** is a modular, open-source WhatsApp automation framework designed to run cleanly on **Termux (Android ARM64)** without root access, native C++ build failures, or QR scanning. It combines Baileys Pairing Code linking, SQLite persistence, multi-provider AI orchestration, autonomous API health discovery, group moderation, multimedia tools, plugins, and a dark-themed responsive Web Control Center.

## Key Features

| Module | Capabilities |
| --- | --- |
| **WhatsApp Pairing Code** | Automatic phone-number linking with Pairing Code (no QR required), session persistence, exponential auto-reconnect, live status updates. |
| **Group Administration** | Custom welcome/goodbye templates, antilink, antispam (repeat detection), antiflood, anti-invite, word filter, warnings w/ auto-kick, promote/demote/kick, tagall/hidetag, polls, audit logs. |
| **Autonomous API Manager** | 29 real API entries (21 live-verified keyless endpoints online), latency tracking, rate-limit detection (`429`), deprecation alerts, automatic fallback routing. |
| **API Discovery Engine** | SSRF-safe read-only endpoint probing, JSON validation, deprecation monitoring (automatically detected `restcountries.com/v3.1` deprecation and routed to `APICountries`). |
| **Multi-Provider AI Hub** | Google Gemini, Groq Cloud, OpenRouter & OpenAI-compatible providers with SQLite conversation memory, rate limiting, and fallback ordering. |
| **Control Center Dashboard** | Responsive obsidian/purple web UI (`KIRA_BOT Control Center`) with authentication, live WebSocket logs, SVG charts, encrypted API key vault, AI settings, group rules & Plugin Manager. |
| **Termux / ARM64 Ready** | Pure-WASM SQLite (`sql.js`) for zero `node-gyp` errors, safe `execFile` ffmpeg wrapper, automated `install.sh` and `start.sh` scripts. |

## Screenshots

<p align="center">
  <img src="./docs/assets/dashboard-overview.png" alt="KIRA_BOT Control Center Overview" width="49%" />
  <img src="./docs/assets/dashboard-apis.png" alt="Autonomous API Manager" width="49%" />
</p>
<p align="center">
  <img src="./docs/assets/dashboard-ai.png" alt="AI Provider Settings" width="49%" />
  <img src="./docs/assets/dashboard-plugins.png" alt="Plugin Manager" width="49%" />
</p>
<p align="center">
  <img src="./docs/assets/dashboard-login.png" alt="Authenticated Login Screen" width="49%" />
  <img src="./docs/assets/dashboard-mobile.png" alt="Android Mobile Responsive View" width="24%" />
</p>

## Architecture

```mermaid
flowchart TD
    WA["WhatsApp Web (Baileys v7)"] <--> CONN["connection.js + pairing.js"]
    CONN --> MOD["moderation.js + group.js"]
    CONN --> CMD["commands.js + plugins/"]
    CMD --> MEDIA["stickers.js (ffmpeg) + translate.js"]
    CMD --> AI["ai.js (Gemini / Groq / OpenRouter / OpenAI)"]
    CMD --> API["api-manager.js"]
    DISC["api-discovery.js"] --> API
    API --> CAT["integrations/catalog.json"]
    MOD --> DB["database.js (sql.js SQLite)"]
    CMD --> DB
    AI --> DB
    API --> DB
    DASH["dashboard.js (Express 5 + WS)"] <--> DB
    DASH <--> API
    DASH <--> AI
    DASH <--> CONN
    UI["dashboard/ (Control Center UI)"] <--> DASH
```

## Requirements

- **Node.js** `>= 20.0.0` (LTS recommended)
- **Git**, **Unzip**
- **ffmpeg** (optional — required for `!sticker`, `!toimg`, `!tomp3`, `!compress`)
- **Android Termux** (ARM64) or any Linux environment (no root required)

## Installation (Termux / Android / Linux)

### Option A: Clone from GitHub

```bash
pkg update && pkg upgrade -y
pkg install -y git nodejs-lts ffmpeg unzip
git clone https://github.com/brizna-dev/KIRA_BOT.git
cd KIRA_BOT
chmod +x install.sh start.sh
./install.sh
./start.sh
```

### Option B: Install from Downloaded `KIRA_BOT.zip` in Termux

```bash
termux-setup-storage
cp ~/storage/downloads/KIRA_BOT.zip ~/
cd ~
unzip KIRA_BOT.zip
cd KIRA_BOT
chmod +x install.sh start.sh
./install.sh
./start.sh
```

## Pairing Code Setup

On first launch (no QR code needed):

```text
========================================
              KIRA_BOT
     WhatsApp Connection System
========================================

Introduce tu número (con código de país, ej. 5215512345678): 5215512345678
Generando código de vinculación...

┌──────────────────────────────────────┐
│  Código de vinculación: ABCD-1234    │
└──────────────────────────────────────┘
WhatsApp > Dispositivos vinculados > Vincular con número de teléfono
Esperando autorización...
Conexión establecida.
```

Sessions are persisted in `sessions/default/` and automatically recovered after restarts.

## Web Dashboard (`KIRA_BOT Control Center`)

When the bot starts (or standalone via `./start.sh --dashboard`), the dashboard runs at:

```text
http://127.0.0.1:3000
```

- **Username**: `admin` (or `DASHBOARD_USERNAME` in `.env`)
- **Password**: set `DASHBOARD_PASSWORD` in `.env`, or view the auto-generated password stored in `data/.dashboard_auth`
- All API keys saved from the dashboard are encrypted with **AES-256-GCM** in `data/.secrets.enc` and are never exposed in plaintext.

## Command Reference

| Category | Commands |
| --- | --- |
| **General** | `!help` `!menu` `!ping` `!info` `!owner` `!uptime` `!runtime` `!stats` |
| **Administration** | `!kick` `!warn` `!warnings` `!resetwarn` `!promote` `!demote` `!tagall` `!hidetag` `!groupinfo` `!admins` `!poll` |
| **Protection** | `!antilink on/off` `!antispam on/off` `!antiflood on/off` `!filter on/off` `!antiinvite on/off` `!welcome on/off` `!goodbye on/off` |
| **Multimedia** | `!sticker` `!toimg` `!tourl` `!tomp3` `!compress` `!translate` |
| **Information** | `!weather` `!news` `!wiki` `!currency` `!country` `!technology` |
| **AI** | `!ai` `!ask` `!gemini` `!groq` `!openrouter` |
| **Plugins** | `!mdn` (`developer-tools`) · `!cat` (`fun-media`) · `!apistatus` (`auto-responder`) |

## API Integrations

See the complete live-verified table in [docs/API_CATALOG.md](./docs/API_CATALOG.md).

- **21 / 29** keyless APIs verified `online` (Open-Meteo, APICountries, World Countries CDN, Wikipedia EN/ES, Frankfurter, Open Exchange Rate API, ExchangeRate-API v4, Google Translate GTX, Google News RSS, Spaceflight News v4, Hacker News, HN Algolia, DEV.to, MDN Search, npm Registry, GitHub API, Free Dictionary, CATAAS, nekos.best, Catbox).
- **1** rate-limited (`mymemory` HTTP 429 — handled automatically behind Google Translate GTX).
- **7** optional keyed providers (`gemini`, `groq`, `openrouter`, `openai`, `giphy`, `newsapi`, `brave-search`) with official signup links and zero hardcoded credentials.

Run a live discovery scan anytime:

```bash
npm run test:apis
# or
./start.sh --discover
```

## Configuration

Copy `.env.example` to `.env` to configure optional values:

| Variable | Description |
| --- | --- |
| `PREFIX` | Command prefix (default `!`) |
| `LANGUAGE` | Default language (`es` / `en`) |
| `OWNER_NUMBER` | Owner WhatsApp number with country code |
| `WHATSAPP_NUMBER` | Optional pre-filled number for Pairing Code |
| `DASHBOARD_PORT` | Dashboard HTTP port (default `3000`) |
| `DASHBOARD_PASSWORD` | Custom admin password (auto-generated if empty) |
| `GEMINI_API_KEY` | Optional — [Google AI Studio](https://aistudio.google.com/apikey) |
| `GROQ_API_KEY` | Optional — [Groq Console](https://console.groq.com/keys) |
| `OPENROUTER_API_KEY` | Optional — [OpenRouter Keys](https://openrouter.ai/keys) |
| `OPENAI_API_KEY` | Optional — [OpenAI Platform](https://platform.openai.com/api-keys) |

## Testing

```bash
npm run check      # Syntax & non-empty verification (22 JS files)
npm test           # Unit & integration tests (10/10 passing)
npm run test:apis  # Live API discovery & functional checks
```

## FAQ & Troubleshooting

**Q: Why is there no QR code?**  
A: KIRA_BOT uses WhatsApp Pairing Code by design so you can link directly inside Termux on Android without needing a second screen.

**Q: `!sticker`, `!toimg`, `!tomp3`, or `!compress` says ffmpeg is missing.**  
A: Install it with `pkg install ffmpeg` (Termux) or `sudo apt install ffmpeg` (Ubuntu/Debian).

**Q: My AI command says no API key is configured.**  
A: Add a free key from Google AI Studio, Groq, or OpenRouter in `.env` or inside **Dashboard → AI Settings**.

**Q: How do I reset a corrupted WhatsApp session?**  
A: Stop the bot, delete files inside `sessions/default/`, and restart `./start.sh` to generate a new Pairing Code.

## License

MIT License — Copyright (c) 2026 **BRIZNA-DEV**. See [LICENSE](./LICENSE).

## Credits

- **Developer**: [BRIZNA-DEV](https://github.com/brizna-dev)
- **WhatsApp Engine**: [@whiskeysockets/baileys](https://github.com/WhiskeySockets/Baileys)
- **Embedded SQLite**: [sql.js](https://github.com/sql-js/sql.js)
- **Open API Providers**: Open-Meteo, Wikimedia, Frankfurter, APICountries, Hacker News, Mozilla MDN, DEV.to, Catbox, CATAAS, nekos.best.
