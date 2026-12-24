# Security Policy

## Supported Versions

| Version | Supported |
| ------- | --------- |
| 1.0.x   | Yes       |

## Built-in Protections

- **Session Protection**: `sessions/` and `.env` are excluded from Git and release ZIP packages.
- **Encrypted Secret Storage**: API keys configured via the Control Center are encrypted at rest with **AES-256-GCM** (`data/.secrets.enc`). Keys are never sent back to the browser in plaintext (only masked previews).
- **Log Redaction**: `src/logger.js` automatically strips tokens and API keys (`AIza...`, `gsk_...`, `sk-...`, Bearer headers, query parameters) before writing to console or disk.
- **Dashboard Authentication**: The Control Center enforces authentication via HttpOnly SameSite=Strict session cookies or Bearer tokens with rate-limited login attempts.
- **No Arbitrary Command Execution**: WhatsApp messages are routed strictly against registered commands; no shell evaluation of user text is permitted.
- **SSRF Protection**: `src/api-discovery.js` and `src/api-manager.js` reject private, loopback, link-local, and non-HTTP(S) URLs.
- **Safe Media Processing**: `src/stickers.js` invokes `ffmpeg` via `execFile` with fixed arguments and temporary file cleanup.

## Reporting a Vulnerability

If you discover a security issue, please open a private security advisory on GitHub at [BRIZNA-DEV/KIRA_BOT Security](https://github.com/brizna-dev/KIRA_BOT/security/advisories). Do not post live credentials or exploit payloads publicly.
