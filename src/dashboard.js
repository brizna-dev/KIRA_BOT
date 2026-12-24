import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import express from 'express';
import { WebSocketServer } from 'ws';
import 'dotenv/config';
import {
  DASHBOARD_DIR,
  DATA_DIR,
  ensureDir,
  formatBytes,
  formatUptime,
  loadDefaultConfig,
  RateLimiter,
  SecretVault
} from './utils.js';
import { logger } from './logger.js';
import { KiraDatabase } from './database.js';
import { ApiManager } from './api-manager.js';
import { ApiDiscoveryEngine } from './api-discovery.js';
import { AIManager, AI_PROVIDER_META } from './ai.js';
import { CommandRouter } from './commands.js';

function loadOrCreateDashboardAuth() {
  const username = process.env.DASHBOARD_USERNAME || 'admin';
  if (process.env.DASHBOARD_PASSWORD && process.env.DASHBOARD_PASSWORD.length >= 4) {
    return { username, password: process.env.DASHBOARD_PASSWORD, source: 'env' };
  }
  ensureDir(DATA_DIR);
  const authFile = path.join(DATA_DIR, '.dashboard_auth');
  if (fs.existsSync(authFile)) {
    try {
      const saved = JSON.parse(fs.readFileSync(authFile, 'utf8'));
      if (saved.username && saved.password) return { ...saved, source: 'file' };
    } catch {
      // Regenerate below
    }
  }
  const password = crypto.randomBytes(9).toString('base64url');
  fs.writeFileSync(authFile, JSON.stringify({ username, password, createdAt: new Date().toISOString() }, null, 2), { mode: 0o600 });
  return { username, password, source: 'generated' };
}

function parseCookies(cookieHeader = '') {
  const cookies = {};
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    cookies[key] = decodeURIComponent(val);
  }
  return cookies;
}

function safeEqual(a, b) {
  const bufA = Buffer.from(String(a || ''));
  const bufB = Buffer.from(String(b || ''));
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

export class DashboardServer {
  constructor({ db, vault, connection, apiManager, discoveryEngine, ai, router, config = {}, botStartTime = Date.now() } = {}) {
    this.db = db;
    this.vault = vault;
    this.connection = connection;
    this.apiManager = apiManager;
    this.discoveryEngine = discoveryEngine;
    this.ai = ai;
    this.router = router;
    this.config = config;
    this.botStartTime = botStartTime;

    this.host = process.env.DASHBOARD_HOST || config.dashboard?.host || '127.0.0.1';
    this.port = Number(process.env.DASHBOARD_PORT || config.dashboard?.port || 3000);
    this.auth = loadOrCreateDashboardAuth();
    this.sessions = new Map();
    this.loginLimiter = new RateLimiter(10, 60_000);
    this.apiLimiter = new RateLimiter(Number(config.dashboard?.rateLimitPerMinute) || 120, 60_000);

    this.app = express();
    this.server = http.createServer(this.app);
    this.wss = new WebSocketServer({ server: this.server, path: '/ws' });
    this._setupMiddleware();
    this._setupRoutes();
    this._setupWebSocket();
  }

  _extractToken(req) {
    const authHeader = req.headers.authorization || '';
    if (authHeader.startsWith('Bearer ')) return authHeader.slice(7).trim();
    const cookies = parseCookies(req.headers.cookie || '');
    return cookies.kira_session || '';
  }

  _isAuthenticated(req) {
    const token = this._extractToken(req);
    if (!token) return false;
    const session = this.sessions.get(token);
    if (!session) return false;
    if (Date.now() > session.expiresAt) {
      this.sessions.delete(token);
      return false;
    }
    return true;
  }

  _setupMiddleware() {
    this.app.disable('x-powered-by');
    this.app.use(express.json({ limit: '512kb' }));
    this.app.use((req, res, next) => {
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('X-Frame-Options', 'DENY');
      res.setHeader('Referrer-Policy', 'no-referrer');
      next();
    });
    this.app.use('/api', (req, res, next) => {
      const ip = req.ip || req.socket?.remoteAddress || 'unknown';
      const check = this.apiLimiter.allow(ip);
      if (!check.allowed) {
        return res.status(429).json({ error: 'Too many requests. Please slow down.' });
      }
      next();
    });
  }

  _requireAuth(req, res, next) {
    if (!this._isAuthenticated(req)) {
      return res.status(401).json({ error: 'Authentication required' });
    }
    next();
  }

  _setupRoutes() {
    const auth = (req, res, next) => this._requireAuth(req, res, next);

    // Public auth status & login
    this.app.get('/api/auth/session', (req, res) => {
      res.json({ authenticated: this._isAuthenticated(req), username: this._isAuthenticated(req) ? this.auth.username : null });
    });

    this.app.post('/api/auth/login', (req, res) => {
      const ip = req.ip || req.socket?.remoteAddress || 'unknown';
      if (!this.loginLimiter.allow(ip).allowed) {
        return res.status(429).json({ error: 'Too many login attempts. Wait 60 seconds.' });
      }
      const { username, password } = req.body || {};
      if (!safeEqual(username, this.auth.username) || !safeEqual(password, this.auth.password)) {
        return res.status(401).json({ error: 'Invalid credentials' });
      }
      const token = crypto.randomBytes(24).toString('hex');
      this.sessions.set(token, { username: this.auth.username, expiresAt: Date.now() + 24 * 60 * 60_000 });
      res.setHeader('Set-Cookie', `kira_session=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=86400`);
      logger.info('dashboard', `Admin session started for ${this.auth.username}`);
      res.json({ ok: true, token, username: this.auth.username });
    });

    this.app.post('/api/auth/logout', (req, res) => {
      const token = this._extractToken(req);
      if (token) this.sessions.delete(token);
      res.setHeader('Set-Cookie', 'kira_session=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0');
      res.json({ ok: true });
    });

    // Overview
    this.app.get('/api/overview', auth, (req, res) => {
      const wa = this.connection?.getStatus() || { state: 'standalone', connected: false, user: null };
      const stats = this.db?.getStats() || {};
      const apis = this.apiManager?.listIntegrations() || [];
      const groups = this.db?.listGroups() || [];
      const usersCount = this.db?.get('SELECT COUNT(*) AS cnt FROM users')?.cnt || 0;
      const plugins = this.router?.listPlugins() || this.db?.getPlugins() || [];
      const mem = process.memoryUsage();
      res.json({
        bot: {
          name: 'KIRA_BOT',
          developer: 'BRIZNA-DEV',
          version: '1.0.0',
          nodeVersion: process.version,
          uptimeSeconds: Math.floor((Date.now() - this.botStartTime) / 1000),
          uptimeFormatted: formatUptime((Date.now() - this.botStartTime) / 1000),
          memoryRss: formatBytes(mem.rss),
          memoryHeap: formatBytes(mem.heapUsed),
          prefix: this.router?.getPrefix() || '!'
        },
        whatsapp: wa,
        stats: {
          messagesProcessed: stats.messages_processed || 0,
          commandsExecuted: stats.commands_executed || 0,
          aiRequests: stats.ai_requests || 0,
          apiCalls: stats.api_calls || 0,
          groupsConnected: groups.length,
          usersCount
        },
        apisSummary: {
          total: apis.length,
          online: apis.filter((a) => a.status === 'online').length,
          needsKey: apis.filter((a) => a.status === 'needs_key').length,
          rateLimited: apis.filter((a) => a.status === 'rate_limited').length,
          down: apis.filter((a) => ['down', 'deprecated', 'degraded', 'auth_error'].includes(a.status)).length
        },
        pluginsSummary: {
          total: plugins.length,
          active: plugins.filter((p) => p.enabled).length
        },
        metrics: this.db?.getHourlyMetrics(12) || [],
        recentEvents: this.db?.getRecentEvents(8) || []
      });
    });

    // Pairing Code endpoint
    this.app.post('/api/whatsapp/pair', auth, async (req, res) => {
      if (!this.connection) {
        return res.status(400).json({ error: 'Bot is running in standalone dashboard mode.' });
      }
      try {
        const result = await this.connection.requestNewPairingCode(req.body?.phone);
        res.json({ ok: true, ...result });
      } catch (err) {
        res.status(400).json({ error: err.message });
      }
    });

    // API Manager routes
    this.app.get('/api/apis', auth, (req, res) => {
      const list = (this.apiManager?.listIntegrations() || []).map((api) => ({
        ...api,
        keyPreview: api.env_key && this.vault?.has(api.env_key) ? this.vault.maskedStatus([api.env_key])[api.env_key].preview : ''
      }));
      res.json({ integrations: list, lastDiscovery: this.discoveryEngine?.getLastReport() || null });
    });

    this.app.post('/api/apis/:id/test', auth, async (req, res) => {
      const result = await this.apiManager.testIntegration(req.params.id);
      this._broadcast({ type: 'api_update', data: result });
      res.json(result);
    });

    this.app.patch('/api/apis/:id', auth, (req, res) => {
      if (typeof req.body?.enabled !== 'boolean') {
        return res.status(400).json({ error: 'Expected { enabled: boolean }' });
      }
      const updated = this.apiManager.setEnabled(req.params.id, req.body.enabled);
      res.json({ ok: true, integration: updated });
    });

    this.app.post('/api/apis/:id/key', auth, (req, res) => {
      const integration = this.apiManager.getIntegration(req.params.id);
      if (!integration || !integration.env_key) {
        return res.status(404).json({ error: 'Integration does not accept an API key.' });
      }
      const key = String(req.body?.key || '').trim();
      this.vault.set(integration.env_key, key);
      if (key) {
        this.db.updateApiHealth(integration.id, { status: 'unknown', error: '' });
      } else {
        this.db.updateApiHealth(integration.id, { status: 'needs_key', error: 'Key removed' });
      }
      logger.info('dashboard', `Updated credential for ${integration.id} (${integration.env_key})`);
      res.json({
        ok: true,
        configured: Boolean(key),
        preview: key ? this.vault.maskedStatus([integration.env_key])[integration.env_key].preview : ''
      });
    });

    this.app.post('/api/discovery/run', auth, async (req, res) => {
      if (!this.discoveryEngine) return res.status(500).json({ error: 'Discovery engine unavailable' });
      const report = await this.discoveryEngine.runDiscovery();
      this._broadcast({ type: 'discovery_done', data: { online: report.onlineCount, total: report.totalCatalog } });
      res.json(report);
    });

    // AI Settings
    this.app.get('/api/ai', auth, (req, res) => {
      const status = this.ai.getStatus();
      status.providers = status.providers.map((p) => ({
        ...p,
        keyPreview: p.configured ? this.vault.maskedStatus([p.envKey])[p.envKey].preview : ''
      }));
      res.json(status);
    });

    this.app.put('/api/ai', auth, (req, res) => {
      const { defaultProvider, systemPrompt, models, baseUrls, keys } = req.body || {};
      if (keys && typeof keys === 'object') {
        for (const [providerId, keyValue] of Object.entries(keys)) {
          if (AI_PROVIDER_META[providerId] && typeof keyValue === 'string') {
            if (keyValue.trim()) this.vault.set(AI_PROVIDER_META[providerId].envKey, keyValue.trim());
          }
        }
      }
      const updated = this.ai.updateSettings({ defaultProvider, systemPrompt, models, baseUrls });
      logger.info('dashboard', `AI settings updated (active provider: ${updated.activeProvider})`);
      res.json(updated);
    });

    this.app.post('/api/ai/test', auth, async (req, res) => {
      const providerId = req.body?.provider || this.ai.getActiveProvider();
      const result = await this.ai.testProvider(providerId);
      res.json(result);
    });

    // Bot & Group Settings
    this.app.get('/api/settings', auth, (req, res) => {
      res.json({
        bot: {
          prefix: this.db.getSetting('bot.prefix', process.env.PREFIX || this.config.bot?.prefix || '!'),
          language: this.db.getSetting('bot.language', process.env.LANGUAGE || this.config.bot?.language || 'es'),
          ownerNumber: this.db.getSetting('bot.ownerNumber', process.env.OWNER_NUMBER || ''),
          ownerName: this.db.getSetting('bot.ownerName', process.env.OWNER_NAME || 'BRIZNA-DEV'),
          publicMode: this.db.getSetting('bot.publicMode', true)
        },
        groups: this.db.listGroups(),
        commands: this.router?.listCommands() || []
      });
    });

    this.app.put('/api/settings', auth, (req, res) => {
      const b = req.body || {};
      if (typeof b.prefix === 'string' && b.prefix.trim().length >= 1 && b.prefix.trim().length <= 3) {
        this.db.setSetting('bot.prefix', b.prefix.trim());
      }
      if (typeof b.language === 'string' && ['es', 'en', 'pt', 'fr'].includes(b.language)) {
        this.db.setSetting('bot.language', b.language);
      }
      if (typeof b.ownerNumber === 'string') {
        this.db.setSetting('bot.ownerNumber', b.ownerNumber.replace(/[^\d]/g, ''));
      }
      if (typeof b.ownerName === 'string') {
        this.db.setSetting('bot.ownerName', b.ownerName.trim().slice(0, 60));
      }
      if (typeof b.publicMode === 'boolean') {
        this.db.setSetting('bot.publicMode', b.publicMode);
      }
      logger.info('dashboard', 'Bot settings updated via Control Center');
      res.json({ ok: true });
    });

    this.app.patch('/api/groups/:jid', auth, (req, res) => {
      const updated = this.db.updateGroup(decodeURIComponent(req.params.jid), req.body || {});
      res.json({ ok: true, group: updated });
    });

    // Plugins
    this.app.get('/api/plugins', auth, (req, res) => {
      res.json({ plugins: this.router?.listPlugins() || this.db.getPlugins() });
    });

    this.app.patch('/api/plugins/:id', auth, (req, res) => {
      if (typeof req.body?.enabled !== 'boolean') {
        return res.status(400).json({ error: 'Expected { enabled: boolean }' });
      }
      this.db.setPluginEnabled(req.params.id, req.body.enabled);
      logger.info('plugins', `Plugin ${req.params.id} ${req.body.enabled ? 'enabled' : 'disabled'}`);
      res.json({ ok: true, plugins: this.router?.listPlugins() || this.db.getPlugins() });
    });

    // Logs
    this.app.get('/api/logs', auth, (req, res) => {
      const limit = Number(req.query.limit) || 120;
      const level = req.query.level || '';
      const category = req.query.category || '';
      res.json({
        logs: logger.getRecent({ limit, level, category }),
        events: this.db.getRecentEvents(40)
      });
    });

    // Static assets (dashboard frontend + brand logo)
    this.app.use('/assets', express.static(path.join(DASHBOARD_DIR, '..', 'docs', 'assets')));
    this.app.use(express.static(DASHBOARD_DIR));
    this.app.use((req, res) => {
      if (req.path.startsWith('/api/')) return res.status(404).json({ error: 'Not found' });
      res.sendFile(path.join(DASHBOARD_DIR, 'index.html'));
    });
  }

  _setupWebSocket() {
    this.wss.on('connection', (ws, req) => {
      const cookies = parseCookies(req.headers.cookie || '');
      const token = cookies.kira_session || '';
      const session = token ? this.sessions.get(token) : null;
      if (!session || Date.now() > session.expiresAt) {
        ws.close(4001, 'Unauthorized');
        return;
      }
      ws.send(JSON.stringify({ type: 'connected', status: this.connection?.getStatus() || { state: 'standalone' } }));
    });

    logger.on('entry', (entry) => this._broadcast({ type: 'log', data: entry }));
    if (this.connection) {
      this.connection.on('status', (status) => this._broadcast({ type: 'whatsapp_status', data: status }));
    }
  }

  _broadcast(payload) {
    const msg = JSON.stringify(payload);
    for (const client of this.wss.clients) {
      if (client.readyState === 1) {
        try { client.send(msg); } catch { /* ignore */ }
      }
    }
  }

  start() {
    return new Promise((resolve) => {
      this.server.listen(this.port, this.host, () => {
        const url = `http://${this.host}:${this.port}`;
        logger.info('dashboard', `KIRA_BOT Control Center running at ${url}`);
        if (this.auth.source === 'generated') {
          logger.info('dashboard', `Generated dashboard login -> user: ${this.auth.username} | pass saved in data/.dashboard_auth`);
        }
        resolve(url);
      });
    });
  }

  close() {
    return new Promise((resolve) => {
      this.wss.close(() => this.server.close(() => resolve()));
    });
  }
}

// Standalone mode: `node src/dashboard.js --standalone`
if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href && process.argv.includes('--standalone')) {
  (async () => {
    const config = loadDefaultConfig();
    const db = new KiraDatabase(config.storage?.dbPath);
    await db.init();
    const vault = new SecretVault();
    const apiManager = new ApiManager({ db, vault, catalogPath: config.storage?.apiCatalogPath });
    apiManager.loadCatalog();
    const discoveryEngine = new ApiDiscoveryEngine({ apiManager, db });
    const ai = new AIManager({ db, vault, config: config.ai });
    const router = new CommandRouter({ db, ai, apiManager, config });
    await router.loadPlugins();
    const dashboard = new DashboardServer({ db, vault, apiManager, discoveryEngine, ai, router, config });
    const url = await dashboard.start();
    console.log(`KIRA_BOT Control Center: ${url}`);
    console.log(`Username: ${dashboard.auth.username}`);
    if (dashboard.auth.source === 'generated' || dashboard.auth.source === 'file') {
      console.log(`Password stored in: data/.dashboard_auth`);
    }
  })();
}
