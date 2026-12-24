# Changelog

All notable changes to **KIRA_BOT** are documented in this file.

## [1.0.0] - 2026-12-24

### Added
- **WhatsApp Pairing Code System** powered by `@whiskeysockets/baileys` v7.3.0 (phone-number linking, no QR required, session recovery, exponential auto-reconnect).
- **Group Moderation & Administration**: custom welcome/goodbye messages, antilink, antispam (repeated message detection), antiflood, anti-invite, banned word filter, warning system with auto-kick, promote/demote/kick, tagall/hidetag, polls, group info, and admin sync.
- **Full Command Suite** (40+ core commands plus dynamic plugins): General, Administration, Protection, Multimedia, Information, and Multi-Provider AI.
- **Autonomous API Manager & Discovery Engine**: real verified keyless APIs (`Open-Meteo`, `APICountries`, `World Countries CDN`, `Wikipedia REST`, `Frankfurter`, `Open Exchange Rate API`, `Google Translate GTX`, `MyMemory`, `Google News RSS`, `Spaceflight News`, `Hacker News`, `DEV.to`, `MDN Docs`, `npm Registry`, `GitHub API`, `Free Dictionary`, `CATAAS`, `nekos.best`, `Catbox`), deprecation detection (automatically flagged `restcountries.com/v3.1` -> replaced with `APICountries`), health checks, and automatic fallback routing.
- **Multi-Provider AI Hub**: Google Gemini, Groq Cloud, OpenRouter, and OpenAI-compatible providers with SQLite conversation memory, rate limiting, and fallback ordering.
- **KIRA_BOT Control Center (Web Dashboard)**: responsive black/charcoal/purple UI with Android support, live WebSocket log stream, SVG activity & API health charts, encrypted API key configuration, AI orchestrator settings, group toggles, and Plugin Manager.
- **Termux / ARM64 SQLite Persistence**: pure-WASM `sql.js` database (`data/kira_bot.sqlite`) requiring zero native C++ compilation.
- **Automation & Release**: `install.sh`, `start.sh`, GitHub Actions CI (`tests.yml`), Release packaging (`release.yml`), bilingual documentation (`README.md` and `docs/README.es.md`).
