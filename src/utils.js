import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const PROJECT_ROOT = path.resolve(__dirname, '..');
export const DATA_DIR = path.join(PROJECT_ROOT, 'data');
export const CONFIG_DIR = path.join(PROJECT_ROOT, 'config');
export const LOGS_DIR = path.join(PROJECT_ROOT, 'logs');
export const SESSIONS_DIR = path.join(PROJECT_ROOT, 'sessions');
export const PLUGINS_DIR = path.join(PROJECT_ROOT, 'plugins');
export const INTEGRATIONS_DIR = path.join(PROJECT_ROOT, 'integrations');
export const DASHBOARD_DIR = path.join(PROJECT_ROOT, 'dashboard');

export function ensureDir(dirPath) {
  if (!fs.existsSync(dirPath)) {
    fs.mkdirSync(dirPath, { recursive: true });
  }
  return dirPath;
}

export function loadDefaultConfig() {
  const defaultPath = path.join(CONFIG_DIR, 'default.json');
  const raw = fs.readFileSync(defaultPath, 'utf8');
  return JSON.parse(raw);
}

export function normalizePhoneNumber(input) {
  if (!input || typeof input !== 'string') return '';
  const digits = input.replace(/[^\d]/g, '');
  if (digits.length < 8 || digits.length > 15) return '';
  return digits;
}

export function formatPairingCode(code) {
  if (!code || typeof code !== 'string') return '';
  const clean = code.replace(/[^A-Za-z0-9]/g, '').toUpperCase();
  return clean.match(/.{1,4}/g)?.join('-') || clean;
}

export function jidToNumber(jid) {
  if (!jid || typeof jid !== 'string') return '';
  return jid.split('@')[0].split(':')[0].replace(/[^\d]/g, '');
}

export function numberToJid(num) {
  const clean = normalizePhoneNumber(String(num || ''));
  return clean ? `${clean}@s.whatsapp.net` : '';
}

export function formatUptime(seconds) {
  const total = Math.max(0, Math.floor(Number(seconds) || 0));
  const d = Math.floor(total / 86400);
  const h = Math.floor((total % 86400) / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const parts = [];
  if (d) parts.push(`${d}d`);
  if (h) parts.push(`${h}h`);
  if (m) parts.push(`${m}m`);
  parts.push(`${s}s`);
  return parts.join(' ');
}

export function formatBytes(bytes) {
  const num = Number(bytes) || 0;
  if (num < 1024) return `${num} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let idx = -1;
  let val = num;
  do {
    val /= 1024;
    idx++;
  } while (val >= 1024 && idx < units.length - 1);
  return `${val.toFixed(1)} ${units[idx]}`;
}

export function maskSecret(value) {
  if (!value || typeof value !== 'string') return '';
  if (value.length <= 8) return '••••••••';
  return `${value.slice(0, 4)}••••${value.slice(-4)}`;
}

export function redactSensitiveText(text) {
  if (typeof text !== 'string') return String(text ?? '');
  return text
    .replace(/AIza[0-9A-Za-z_-]{20,}/g, 'AIza[REDACTED]')
    .replace(/gsk_[0-9A-Za-z]{20,}/g, 'gsk_[REDACTED]')
    .replace(/sk-[0-9A-Za-z_-]{16,}/g, 'sk-[REDACTED]')
    .replace(/Bearer\s+[0-9A-Za-z._-]{16,}/gi, 'Bearer [REDACTED]')
    .replace(/([?&](?:api_?key|key|token|secret)=)[^&\s]+/gi, '$1[REDACTED]');
}

export function sanitizeInput(text, maxLength = 2000) {
  if (typeof text !== 'string') return '';
  return text.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '').trim().slice(0, maxLength);
}

export function isValidExternalUrl(urlString) {
  let parsed;
  try {
    parsed = new URL(urlString);
  } catch {
    return false;
  }
  if (!['https:', 'http:'].includes(parsed.protocol)) return false;
  const host = parsed.hostname.toLowerCase();
  if (
    host === 'localhost' ||
    host === '127.0.0.1' ||
    host === '::1' ||
    host === '0.0.0.0' ||
    host.endsWith('.local') ||
    host.startsWith('10.') ||
    host.startsWith('192.168.') ||
    host.startsWith('169.254.') ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(host)
  ) {
    return false;
  }
  return true;
}

export function escapeRegex(str) {
  return String(str).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function containsUrl(text) {
  if (!text || typeof text !== 'string') return false;
  const urlPattern = /(https?:\/\/[^\s]+|www\.[^\s]+|\b[a-z0-9-]+\.(com|net|org|io|me|gg|xyz|app|dev|co|ly|tv|info|biz|ru|cn|tk|ml|ga|cf|gq)(\/[^\s]*)?\b)/i;
  return urlPattern.test(text);
}

export function containsWhatsAppInvite(text) {
  if (!text || typeof text !== 'string') return false;
  return /(chat\.whatsapp\.com\/[A-Za-z0-9]{10,}|whatsapp\.com\/channel\/[A-Za-z0-9_-]{10,})/i.test(text);
}

export function parseRssItems(xml, limit = 5) {
  if (!xml || typeof xml !== 'string') return [];
  const items = [];
  const itemRegex = /<item[^>]*>([\s\S]*?)<\/item>/gi;
  let match;
  while ((match = itemRegex.exec(xml)) !== null && items.length < limit) {
    const block = match[1];
    const extract = (tag) => {
      const m = block.match(new RegExp(`<${tag}[^>]*>(?:<!\\[CDATA\\[)?([\\s\\S]*?)(?:\\]\\]>)?<\\/${tag}>`, 'i'));
      return m ? decodeXmlEntities(m[1].trim()) : '';
    };
    const title = extract('title');
    const link = extract('link');
    const pubDate = extract('pubDate');
    const source = extract('source');
    if (title) {
      items.push({ title, link, pubDate, source });
    }
  }
  return items;
}

export function decodeXmlEntities(str) {
  return String(str || '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&apos;/g, "'")
    .replace(/<[^>]+>/g, '');
}

export function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export class RateLimiter {
  constructor(maxRequests = 20, windowMs = 60_000) {
    this.maxRequests = maxRequests;
    this.windowMs = windowMs;
    this.buckets = new Map();
  }

  allow(key = 'global') {
    const now = Date.now();
    const list = (this.buckets.get(key) || []).filter((ts) => now - ts < this.windowMs);
    if (list.length >= this.maxRequests) {
      this.buckets.set(key, list);
      return { allowed: false, remaining: 0, retryAfterMs: this.windowMs - (now - list[0]) };
    }
    list.push(now);
    this.buckets.set(key, list);
    return { allowed: true, remaining: this.maxRequests - list.length, retryAfterMs: 0 };
  }

  cleanup() {
    const now = Date.now();
    for (const [key, list] of this.buckets.entries()) {
      const fresh = list.filter((ts) => now - ts < this.windowMs);
      if (fresh.length === 0) this.buckets.delete(key);
      else this.buckets.set(key, fresh);
    }
  }
}

export class SecretVault {
  constructor(dataDir = DATA_DIR) {
    ensureDir(dataDir);
    this.keyPath = path.join(dataDir, '.secret_key');
    this.vaultPath = path.join(dataDir, '.secrets.enc');
    this.key = this._loadOrCreateKey();
  }

  _loadOrCreateKey() {
    if (process.env.DASHBOARD_SECRET && process.env.DASHBOARD_SECRET.length >= 16) {
      return crypto.createHash('sha256').update(process.env.DASHBOARD_SECRET).digest();
    }
    if (fs.existsSync(this.keyPath)) {
      const hex = fs.readFileSync(this.keyPath, 'utf8').trim();
      if (/^[0-9a-f]{64}$/i.test(hex)) {
        return Buffer.from(hex, 'hex');
      }
    }
    const key = crypto.randomBytes(32);
    fs.writeFileSync(this.keyPath, key.toString('hex'), { mode: 0o600 });
    return key;
  }

  _readAll() {
    if (!fs.existsSync(this.vaultPath)) return {};
    try {
      const payload = JSON.parse(fs.readFileSync(this.vaultPath, 'utf8'));
      const decipher = crypto.createDecipheriv(
        'aes-256-gcm',
        this.key,
        Buffer.from(payload.iv, 'hex')
      );
      decipher.setAuthTag(Buffer.from(payload.tag, 'hex'));
      const decrypted = Buffer.concat([
        decipher.update(Buffer.from(payload.data, 'hex')),
        decipher.final()
      ]);
      return JSON.parse(decrypted.toString('utf8'));
    } catch {
      return {};
    }
  }

  _writeAll(obj) {
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', this.key, iv);
    const encrypted = Buffer.concat([
      cipher.update(JSON.stringify(obj), 'utf8'),
      cipher.final()
    ]);
    const payload = {
      iv: iv.toString('hex'),
      tag: cipher.getAuthTag().toString('hex'),
      data: encrypted.toString('hex'),
      updatedAt: new Date().toISOString()
    };
    fs.writeFileSync(this.vaultPath, JSON.stringify(payload, null, 2), { mode: 0o600 });
  }

  set(name, value) {
    const all = this._readAll();
    if (!value) {
      delete all[name];
    } else {
      all[name] = String(value);
    }
    this._writeAll(all);
  }

  get(name) {
    if (process.env[name]) return process.env[name];
    const all = this._readAll();
    return all[name] || '';
  }

  has(name) {
    return Boolean(this.get(name));
  }

  maskedStatus(keys = []) {
    const out = {};
    for (const k of keys) {
      const val = this.get(k);
      out[k] = { configured: Boolean(val), preview: val ? maskSecret(val) : '' };
    }
    return out;
  }
}

export async function fetchWithTimeout(url, options = {}, timeoutMs = 10_000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const headers = {
      'User-Agent': 'KIRA_BOT/1.0 (BRIZNA-DEV; https://github.com/brizna-dev/KIRA_BOT)',
      ...(options.headers || {})
    };
    return await fetch(url, { ...options, headers, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

export function safeResolveInside(baseDir, target) {
  const resolved = path.resolve(baseDir, target);
  if (!resolved.startsWith(path.resolve(baseDir) + path.sep) && resolved !== path.resolve(baseDir)) {
    throw new Error('Path traversal rejected');
  }
  return resolved;
}
