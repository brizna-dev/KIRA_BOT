import fs from 'node:fs';
import path from 'node:path';
import initSqlJs from 'sql.js';
import { DATA_DIR, ensureDir } from './utils.js';
import { logger } from './logger.js';

export class KiraDatabase {
  constructor(dbPath = path.join(DATA_DIR, 'kira_bot.sqlite')) {
    this.dbPath = path.resolve(dbPath);
    this.SQL = null;
    this.db = null;
    this.dirty = false;
    this.saveTimer = null;
    this.initialized = false;
  }

  async init() {
    if (this.initialized) return this;
    ensureDir(path.dirname(this.dbPath));
    this.SQL = await initSqlJs();

    if (fs.existsSync(this.dbPath)) {
      const buffer = fs.readFileSync(this.dbPath);
      this.db = new this.SQL.Database(buffer);
      logger.info('database', `Loaded SQLite database from ${this.dbPath}`);
    } else {
      this.db = new this.SQL.Database();
      logger.info('database', `Created new SQLite database at ${this.dbPath}`);
    }

    this._createSchema();
    this.save(true);
    this.initialized = true;
    return this;
  }

  _createSchema() {
    this.db.run(`
      CREATE TABLE IF NOT EXISTS users (
        jid TEXT PRIMARY KEY,
        name TEXT DEFAULT '',
        phone TEXT DEFAULT '',
        is_owner INTEGER DEFAULT 0,
        is_moderator INTEGER DEFAULT 0,
        language TEXT DEFAULT '',
        messages_count INTEGER DEFAULT 0,
        commands_count INTEGER DEFAULT 0,
        first_seen TEXT,
        last_seen TEXT
      );

      CREATE TABLE IF NOT EXISTS groups (
        jid TEXT PRIMARY KEY,
        name TEXT DEFAULT '',
        welcome_enabled INTEGER DEFAULT 1,
        welcome_message TEXT DEFAULT '',
        goodbye_enabled INTEGER DEFAULT 1,
        goodbye_message TEXT DEFAULT '',
        antilink INTEGER DEFAULT 0,
        antispam INTEGER DEFAULT 0,
        antiflood INTEGER DEFAULT 0,
        anti_invite INTEGER DEFAULT 0,
        filter_enabled INTEGER DEFAULT 0,
        banned_words TEXT DEFAULT '[]',
        moderators TEXT DEFAULT '[]',
        auto_messages TEXT DEFAULT '[]',
        max_warnings INTEGER DEFAULT 3,
        messages_count INTEGER DEFAULT 0,
        updated_at TEXT
      );

      CREATE TABLE IF NOT EXISTS group_admins (
        group_jid TEXT NOT NULL,
        user_jid TEXT NOT NULL,
        role TEXT DEFAULT 'admin',
        added_at TEXT,
        PRIMARY KEY (group_jid, user_jid)
      );

      CREATE TABLE IF NOT EXISTS warnings (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        group_jid TEXT NOT NULL,
        user_jid TEXT NOT NULL,
        reason TEXT DEFAULT '',
        issued_by TEXT DEFAULT '',
        created_at TEXT
      );

      CREATE TABLE IF NOT EXISTS settings (
        key TEXT PRIMARY KEY,
        value TEXT,
        updated_at TEXT
      );

      CREATE TABLE IF NOT EXISTS stats (
        key TEXT PRIMARY KEY,
        value INTEGER DEFAULT 0,
        updated_at TEXT
      );

      CREATE TABLE IF NOT EXISTS hourly_metrics (
        bucket TEXT PRIMARY KEY,
        messages INTEGER DEFAULT 0,
        commands INTEGER DEFAULT 0,
        ai_requests INTEGER DEFAULT 0,
        api_calls INTEGER DEFAULT 0
      );

      CREATE TABLE IF NOT EXISTS event_logs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        event_type TEXT NOT NULL,
        actor_jid TEXT DEFAULT '',
        target_jid TEXT DEFAULT '',
        group_jid TEXT DEFAULT '',
        details TEXT DEFAULT '',
        created_at TEXT
      );

      CREATE TABLE IF NOT EXISTS api_integrations (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        category TEXT NOT NULL,
        provider TEXT NOT NULL,
        endpoint TEXT NOT NULL,
        docs_url TEXT DEFAULT '',
        auth_type TEXT DEFAULT 'none',
        env_key TEXT DEFAULT '',
        signup_url TEXT DEFAULT '',
        enabled INTEGER DEFAULT 1,
        status TEXT DEFAULT 'unknown',
        last_latency_ms INTEGER,
        last_checked_at TEXT,
        last_error TEXT DEFAULT '',
        rate_limit_hint TEXT DEFAULT '',
        fallback_ids TEXT DEFAULT '[]',
        is_free INTEGER DEFAULT 1,
        metadata TEXT DEFAULT '{}'
      );

      CREATE TABLE IF NOT EXISTS plugins (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        version TEXT DEFAULT '1.0.0',
        description TEXT DEFAULT '',
        enabled INTEGER DEFAULT 1,
        config TEXT DEFAULT '{}',
        updated_at TEXT
      );

      CREATE TABLE IF NOT EXISTS ai_conversations (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        chat_jid TEXT NOT NULL,
        provider TEXT DEFAULT '',
        role TEXT NOT NULL,
        content TEXT NOT NULL,
        created_at TEXT
      );
    `);
    this._scheduleSave();
  }

  _scheduleSave() {
    this.dirty = true;
    if (this.saveTimer) return;
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      this.save(false);
    }, 500);
    if (this.saveTimer.unref) this.saveTimer.unref();
  }

  save(force = false) {
    if (!this.db || (!this.dirty && !force)) return;
    try {
      const data = this.db.export();
      const buffer = Buffer.from(data);
      const tmpPath = `${this.dbPath}.tmp`;
      fs.writeFileSync(tmpPath, buffer);
      fs.renameSync(tmpPath, this.dbPath);
      this.dirty = false;
    } catch (err) {
      logger.error('database', 'Failed to persist SQLite database', err);
    }
  }

  run(sql, params = []) {
    this.db.run(sql, params);
    this._scheduleSave();
  }

  get(sql, params = []) {
    const stmt = this.db.prepare(sql);
    try {
      stmt.bind(params);
      if (stmt.step()) {
        return stmt.getAsObject();
      }
      return null;
    } finally {
      stmt.free();
    }
  }

  all(sql, params = []) {
    const stmt = this.db.prepare(sql);
    const rows = [];
    try {
      stmt.bind(params);
      while (stmt.step()) {
        rows.push(stmt.getAsObject());
      }
      return rows;
    } finally {
      stmt.free();
    }
  }

  // ---- Settings ----
  getSetting(key, fallback = null) {
    const row = this.get('SELECT value FROM settings WHERE key = ?', [key]);
    if (!row || row.value === null || row.value === undefined) return fallback;
    try {
      return JSON.parse(row.value);
    } catch {
      return row.value;
    }
  }

  setSetting(key, value) {
    const serialized = typeof value === 'string' ? JSON.stringify(value) : JSON.stringify(value);
    this.run(
      'INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at',
      [key, serialized, new Date().toISOString()]
    );
  }

  getAllSettings() {
    const rows = this.all('SELECT key, value FROM settings');
    const out = {};
    for (const row of rows) {
      try { out[row.key] = JSON.parse(row.value); } catch { out[row.key] = row.value; }
    }
    return out;
  }

  // ---- Stats & Metrics ----
  incrementStat(key, delta = 1) {
    this.run(
      'INSERT INTO stats (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = value + excluded.value, updated_at = excluded.updated_at',
      [key, delta, new Date().toISOString()]
    );
  }

  getStats() {
    const rows = this.all('SELECT key, value FROM stats');
    const out = {};
    for (const row of rows) out[row.key] = Number(row.value) || 0;
    return out;
  }

  recordHourlyMetric(field, delta = 1) {
    const allowed = ['messages', 'commands', 'ai_requests', 'api_calls'];
    if (!allowed.includes(field)) return;
    const bucket = new Date().toISOString().slice(0, 13) + ':00';
    this.run(
      `INSERT INTO hourly_metrics (bucket, ${field}) VALUES (?, ?) ON CONFLICT(bucket) DO UPDATE SET ${field} = ${field} + excluded.${field}`,
      [bucket, delta]
    );
  }

  getHourlyMetrics(hours = 24) {
    return this.all(
      'SELECT bucket, messages, commands, ai_requests, api_calls FROM hourly_metrics ORDER BY bucket DESC LIMIT ?',
      [hours]
    ).reverse();
  }

  // ---- Users ----
  upsertUser({ jid, name = '', phone = '', isOwner = false }) {
    const now = new Date().toISOString();
    const existing = this.get('SELECT jid FROM users WHERE jid = ?', [jid]);
    if (existing) {
      this.run(
        'UPDATE users SET name = COALESCE(NULLIF(?, ""), name), phone = COALESCE(NULLIF(?, ""), phone), messages_count = messages_count + 1, last_seen = ? WHERE jid = ?',
        [name, phone, now, jid]
      );
    } else {
      this.run(
        'INSERT INTO users (jid, name, phone, is_owner, messages_count, commands_count, first_seen, last_seen) VALUES (?, ?, ?, ?, 1, 0, ?, ?)',
        [jid, name, phone, isOwner ? 1 : 0, now, now]
      );
    }
  }

  incrementUserCommands(jid) {
    this.run('UPDATE users SET commands_count = commands_count + 1, last_seen = ? WHERE jid = ?', [new Date().toISOString(), jid]);
  }

  // ---- Groups ----
  getGroup(jid) {
    const row = this.get('SELECT * FROM groups WHERE jid = ?', [jid]);
    if (!row) return null;
    return this._hydrateGroup(row);
  }

  ensureGroup(jid, name = '') {
    const existing = this.getGroup(jid);
    if (existing) {
      if (name && name !== existing.name) {
        this.run('UPDATE groups SET name = ?, updated_at = ? WHERE jid = ?', [name, new Date().toISOString(), jid]);
        existing.name = name;
      }
      return existing;
    }
    const now = new Date().toISOString();
    this.run(
      'INSERT INTO groups (jid, name, updated_at) VALUES (?, ?, ?)',
      [jid, name, now]
    );
    return this.getGroup(jid);
  }

  updateGroup(jid, patch = {}) {
    this.ensureGroup(jid, patch.name || '');
    const allowed = [
      'name', 'welcome_enabled', 'welcome_message', 'goodbye_enabled', 'goodbye_message',
      'antilink', 'antispam', 'antiflood', 'anti_invite', 'filter_enabled',
      'banned_words', 'moderators', 'auto_messages', 'max_warnings', 'messages_count'
    ];
    const sets = [];
    const params = [];
    for (const key of allowed) {
      if (Object.prototype.hasOwnProperty.call(patch, key)) {
        sets.push(`${key} = ?`);
        let val = patch[key];
        if (['banned_words', 'moderators', 'auto_messages'].includes(key) && typeof val !== 'string') {
          val = JSON.stringify(val);
        } else if (typeof val === 'boolean') {
          val = val ? 1 : 0;
        }
        params.push(val);
      }
    }
    if (sets.length === 0) return this.getGroup(jid);
    sets.push('updated_at = ?');
    params.push(new Date().toISOString(), jid);
    this.run(`UPDATE groups SET ${sets.join(', ')} WHERE jid = ?`, params);
    return this.getGroup(jid);
  }

  listGroups() {
    return this.all('SELECT * FROM groups ORDER BY updated_at DESC').map((r) => this._hydrateGroup(r));
  }

  syncGroupAdmins(groupJid, adminJids = []) {
    this.run('DELETE FROM group_admins WHERE group_jid = ?', [groupJid]);
    const now = new Date().toISOString();
    for (const item of adminJids) {
      const userJid = typeof item === 'string' ? item : item.jid;
      const role = typeof item === 'string' ? 'admin' : (item.role || 'admin');
      if (!userJid) continue;
      this.run(
        'INSERT INTO group_admins (group_jid, user_jid, role, added_at) VALUES (?, ?, ?, ?)',
        [groupJid, userJid, role, now]
      );
    }
  }

  getGroupAdmins(groupJid) {
    return this.all('SELECT * FROM group_admins WHERE group_jid = ?', [groupJid]);
  }

  _hydrateGroup(row) {
    const parseArr = (str) => {
      try { const v = JSON.parse(str || '[]'); return Array.isArray(v) ? v : []; } catch { return []; }
    };
    return {
      ...row,
      welcome_enabled: Boolean(row.welcome_enabled),
      goodbye_enabled: Boolean(row.goodbye_enabled),
      antilink: Boolean(row.antilink),
      antispam: Boolean(row.antispam),
      antiflood: Boolean(row.antiflood),
      anti_invite: Boolean(row.anti_invite),
      filter_enabled: Boolean(row.filter_enabled),
      banned_words: parseArr(row.banned_words),
      moderators: parseArr(row.moderators),
      auto_messages: parseArr(row.auto_messages),
      max_warnings: Number(row.max_warnings) || 3,
      messages_count: Number(row.messages_count) || 0
    };
  }

  // ---- Warnings ----
  addWarning(groupJid, userJid, reason = '', issuedBy = '') {
    this.run(
      'INSERT INTO warnings (group_jid, user_jid, reason, issued_by, created_at) VALUES (?, ?, ?, ?, ?)',
      [groupJid, userJid, reason, issuedBy, new Date().toISOString()]
    );
    return this.getWarnings(groupJid, userJid);
  }

  getWarnings(groupJid, userJid) {
    return this.all(
      'SELECT * FROM warnings WHERE group_jid = ? AND user_jid = ? ORDER BY id DESC',
      [groupJid, userJid]
    );
  }

  resetWarnings(groupJid, userJid) {
    this.run('DELETE FROM warnings WHERE group_jid = ? AND user_jid = ?', [groupJid, userJid]);
  }

  // ---- Events / Audit Log ----
  logEvent(eventType, { actorJid = '', targetJid = '', groupJid = '', details = '' } = {}) {
    this.run(
      'INSERT INTO event_logs (event_type, actor_jid, target_jid, group_jid, details, created_at) VALUES (?, ?, ?, ?, ?, ?)',
      [eventType, actorJid, targetJid, groupJid, typeof details === 'string' ? details : JSON.stringify(details), new Date().toISOString()]
    );
  }

  getRecentEvents(limit = 50, eventType = '') {
    if (eventType) {
      return this.all('SELECT * FROM event_logs WHERE event_type = ? ORDER BY id DESC LIMIT ?', [eventType, limit]);
    }
    return this.all('SELECT * FROM event_logs ORDER BY id DESC LIMIT ?', [limit]);
  }

  // ---- API Integrations ----
  upsertApiIntegration(item) {
    this.run(
      `INSERT INTO api_integrations (
        id, name, category, provider, endpoint, docs_url, auth_type, env_key, signup_url,
        enabled, status, last_latency_ms, last_checked_at, last_error, rate_limit_hint,
        fallback_ids, is_free, metadata
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        name=excluded.name,
        category=excluded.category,
        provider=excluded.provider,
        endpoint=excluded.endpoint,
        docs_url=excluded.docs_url,
        auth_type=excluded.auth_type,
        env_key=excluded.env_key,
        signup_url=excluded.signup_url,
        enabled=COALESCE(excluded.enabled, api_integrations.enabled),
        status=excluded.status,
        last_latency_ms=excluded.last_latency_ms,
        last_checked_at=excluded.last_checked_at,
        last_error=excluded.last_error,
        rate_limit_hint=excluded.rate_limit_hint,
        fallback_ids=excluded.fallback_ids,
        is_free=excluded.is_free,
        metadata=excluded.metadata`,
      [
        item.id,
        item.name,
        item.category,
        item.provider,
        item.endpoint,
        item.docs_url || '',
        item.auth_type || 'none',
        item.env_key || '',
        item.signup_url || '',
        item.enabled === false ? 0 : 1,
        item.status || 'unknown',
        item.last_latency_ms ?? null,
        item.last_checked_at || null,
        item.last_error || '',
        item.rate_limit_hint || '',
        JSON.stringify(item.fallback_ids || []),
        item.is_free === false ? 0 : 1,
        JSON.stringify(item.metadata || {})
      ]
    );
  }

  getApiIntegrations() {
    return this.all('SELECT * FROM api_integrations ORDER BY category, name').map((r) => ({
      ...r,
      enabled: Boolean(r.enabled),
      is_free: Boolean(r.is_free),
      fallback_ids: (() => { try { return JSON.parse(r.fallback_ids || '[]'); } catch { return []; } })(),
      metadata: (() => { try { return JSON.parse(r.metadata || '{}'); } catch { return {}; } })()
    }));
  }

  setApiEnabled(id, enabled) {
    this.run('UPDATE api_integrations SET enabled = ? WHERE id = ?', [enabled ? 1 : 0, id]);
  }

  updateApiHealth(id, { status, latencyMs = null, error = '' }) {
    this.run(
      'UPDATE api_integrations SET status = ?, last_latency_ms = ?, last_checked_at = ?, last_error = ? WHERE id = ?',
      [status, latencyMs, new Date().toISOString(), error, id]
    );
  }

  // ---- Plugins ----
  upsertPlugin(plugin) {
    this.run(
      `INSERT INTO plugins (id, name, version, description, enabled, config, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         name=excluded.name,
         version=excluded.version,
         description=excluded.description,
         updated_at=excluded.updated_at`,
      [
        plugin.id,
        plugin.name,
        plugin.version || '1.0.0',
        plugin.description || '',
        plugin.enabled === false ? 0 : 1,
        JSON.stringify(plugin.config || {}),
        new Date().toISOString()
      ]
    );
  }

  getPlugins() {
    return this.all('SELECT * FROM plugins ORDER BY name').map((r) => ({
      ...r,
      enabled: Boolean(r.enabled),
      config: (() => { try { return JSON.parse(r.config || '{}'); } catch { return {}; } })()
    }));
  }

  setPluginEnabled(id, enabled) {
    this.run('UPDATE plugins SET enabled = ?, updated_at = ? WHERE id = ?', [enabled ? 1 : 0, new Date().toISOString(), id]);
  }

  // ---- AI Conversation History ----
  appendAiMessage(chatJid, provider, role, content, maxMessages = 12) {
    this.run(
      'INSERT INTO ai_conversations (chat_jid, provider, role, content, created_at) VALUES (?, ?, ?, ?, ?)',
      [chatJid, provider, role, content, new Date().toISOString()]
    );
    this.run(
      `DELETE FROM ai_conversations WHERE chat_jid = ? AND id NOT IN (
        SELECT id FROM ai_conversations WHERE chat_jid = ? ORDER BY id DESC LIMIT ?
      )`,
      [chatJid, chatJid, maxMessages]
    );
  }

  getAiHistory(chatJid, limit = 12) {
    return this.all(
      'SELECT role, content, provider, created_at FROM ai_conversations WHERE chat_jid = ? ORDER BY id DESC LIMIT ?',
      [chatJid, limit]
    ).reverse();
  }

  clearAiHistory(chatJid) {
    this.run('DELETE FROM ai_conversations WHERE chat_jid = ?', [chatJid]);
  }

  close() {
    if (this.saveTimer) {
      clearTimeout(this.saveTimer);
      this.saveTimer = null;
    }
    this.save(true);
    if (this.db) {
      this.db.close();
      this.db = null;
    }
    this.initialized = false;
  }
}
