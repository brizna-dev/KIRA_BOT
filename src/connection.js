import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import makeWASocket, {
  Browsers,
  DisconnectReason,
  fetchLatestBaileysVersion,
  makeCacheableSignalKeyStore,
  useMultiFileAuthState
} from '@whiskeysockets/baileys';
import { ensureDir, SESSIONS_DIR, sleep, normalizePhoneNumber } from './utils.js';
import { logger } from './logger.js';
import { printConnectionHeader, promptPhoneNumber, requestWhatsAppPairingCode } from './pairing.js';

export class WhatsAppConnection extends EventEmitter {
  constructor({ config = {}, db = null } = {}) {
    super();
    this.config = config;
    this.db = db;
    this.sessionDir = path.resolve(process.env.SESSION_DIR || config.sessionDir || path.join(SESSIONS_DIR, 'default'));
    this.maxReconnectAttempts = Number(config.maxReconnectAttempts) || 12;
    this.reconnectBaseDelayMs = Number(config.reconnectBaseDelayMs) || 3000;
    this.reconnectAttempts = 0;
    this.reconnectTimer = null;
    this.stopped = false;
    this.sock = null;
    this.status = {
      state: 'disconnected',
      connected: false,
      user: null,
      phone: null,
      pairingCode: null,
      lastConnectedAt: null,
      lastDisconnectReason: null,
      reconnectAttempts: 0
    };
  }

  _setStatus(patch) {
    this.status = { ...this.status, ...patch, reconnectAttempts: this.reconnectAttempts };
    this.emit('status', this.status);
  }

  getStatus() {
    return { ...this.status };
  }

  getSocket() {
    return this.sock;
  }

  async connect({ pairingPhone = '' } = {}) {
    this.stopped = false;
    ensureDir(this.sessionDir);
    printConnectionHeader();

    const { state, saveCreds } = await useMultiFileAuthState(this.sessionDir);
    const pinoLogger = logger.createPinoAdapter('baileys');

    let waVersion;
    try {
      const latest = await fetchLatestBaileysVersion();
      waVersion = latest.version;
      logger.info('connection', `Using WhatsApp Web protocol version v${waVersion.join('.')}`);
    } catch (err) {
      logger.warn('connection', `Could not fetch latest WA version, using built-in default: ${err.message}`);
    }

    this._setStatus({ state: 'connecting', lastDisconnectReason: null });

    const sock = makeWASocket({
      version: waVersion,
      logger: pinoLogger,
      printQRInTerminal: false,
      auth: {
        creds: state.creds,
        keys: makeCacheableSignalKeyStore(state.keys, pinoLogger)
      },
      browser: Browsers.ubuntu(this.config.browserName?.[0] || 'KIRA_BOT'),
      syncFullHistory: false,
      markOnlineOnConnect: true,
      generateHighQualityLinkPreview: false,
      defaultQueryTimeoutMs: 60_000
    });

    this.sock = sock;
    sock.ev.on('creds.update', saveCreds);

    // Pairing Code flow (NO QR required)
    if (!state.creds.registered) {
      try {
        const phone = normalizePhoneNumber(pairingPhone) || await promptPhoneNumber(this.config.ownerNumber);
        this._setStatus({ state: 'pairing', phone });

        // Give Baileys socket a brief moment to open WebSocket handshake before requesting pairing code
        setTimeout(async () => {
          if (this.stopped || state.creds.registered || this.sock !== sock) return;
          try {
            const code = await requestWhatsAppPairingCode(sock, phone, {
              onStatus: (p) => this._setStatus({ pairingCode: p.code || null, state: p.state, phone: p.phone })
            });
            this._setStatus({ pairingCode: code, state: 'awaiting_authorization', phone });
          } catch (err) {
            logger.error('pairing', `Failed to generate pairing code: ${err.message}`);
            this._setStatus({ state: 'pairing_error', lastDisconnectReason: err.message });
          }
        }, 2500);
      } catch (err) {
        logger.warn('pairing', err.message);
        this._setStatus({ state: 'needs_phone', lastDisconnectReason: err.message });
      }
    } else {
      logger.info('connection', 'Existing session found — restoring connection...');
    }

    sock.ev.on('connection.update', async (update) => {
      const { connection, lastDisconnect } = update;

      if (connection === 'open') {
        this.reconnectAttempts = 0;
        const me = sock.user || {};
        console.log('\x1b[32mConexión establecida.\x1b[0m');
        logger.info('connection', `Connected as ${me.name || me.id || 'KIRA_BOT'}`);
        this.db?.logEvent('whatsapp_connected', { details: me.id || '' });
        this._setStatus({
          state: 'connected',
          connected: true,
          pairingCode: null,
          user: { id: me.id, name: me.name || 'KIRA_BOT' },
          lastConnectedAt: new Date().toISOString(),
          lastDisconnectReason: null
        });
        this.emit('connected', sock);
      }

      if (connection === 'close') {
        const statusCode = lastDisconnect?.error?.output?.statusCode;
        const reason = lastDisconnect?.error?.message || `Code ${statusCode || 'unknown'}`;
        const loggedOut = statusCode === DisconnectReason.loggedOut;

        this._setStatus({
          state: loggedOut ? 'logged_out' : 'disconnected',
          connected: false,
          lastDisconnectReason: reason
        });
        this.db?.logEvent('whatsapp_disconnected', { details: reason });

        if (this.stopped) {
          logger.info('connection', 'Connection closed intentionally.');
          return;
        }

        if (loggedOut) {
          logger.warn('connection', 'Session logged out from WhatsApp. Clearing session files; restart to re-pair.');
          this.clearSession();
          return;
        }

        if (this.reconnectAttempts >= this.maxReconnectAttempts) {
          logger.error('connection', `Max reconnect attempts (${this.maxReconnectAttempts}) reached. Stopping auto-reconnect.`);
          this._setStatus({ state: 'failed' });
          return;
        }

        this.reconnectAttempts++;
        const delay = Math.min(this.reconnectBaseDelayMs * Math.pow(1.4, this.reconnectAttempts - 1), 60_000);
        logger.warn('connection', `Disconnected (${reason}). Reconnecting in ${(delay / 1000).toFixed(1)}s (attempt ${this.reconnectAttempts}/${this.maxReconnectAttempts})...`);
        this._setStatus({ state: 'reconnecting' });

        await sleep(delay);
        if (!this.stopped) {
          this.connect({ pairingPhone }).catch((err) => logger.error('connection', 'Reconnect error', err));
        }
      }
    });

    sock.ev.on('messages.upsert', (event) => {
      this.emit('messages.upsert', event);
    });

    sock.ev.on('group-participants.update', (event) => {
      this.emit('group-participants.update', event);
    });

    sock.ev.on('groups.update', (updates) => {
      this.emit('groups.update', updates);
    });

    return sock;
  }

  async requestNewPairingCode(phoneNumber) {
    const clean = normalizePhoneNumber(phoneNumber);
    if (!clean) throw new Error('Invalid phone number. Include country code.');
    if (!this.sock) {
      await this.connect({ pairingPhone: clean });
      return { requested: true, phone: clean };
    }
    const code = await requestWhatsAppPairingCode(this.sock, clean, {
      onStatus: (p) => this._setStatus({ pairingCode: p.code || null, state: p.state, phone: p.phone })
    });
    return { code, phone: clean };
  }

  clearSession() {
    try {
      if (fs.existsSync(this.sessionDir)) {
        for (const file of fs.readdirSync(this.sessionDir)) {
          fs.rmSync(path.join(this.sessionDir, file), { recursive: true, force: true });
        }
      }
    } catch (err) {
      logger.error('connection', 'Failed to clear session directory', err);
    }
  }

  async disconnect() {
    this.stopped = true;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.sock) {
      try {
        this.sock.end(undefined);
      } catch {
        // Ignore end errors
      }
      this.sock = null;
    }
    this._setStatus({ state: 'disconnected', connected: false });
  }
}
