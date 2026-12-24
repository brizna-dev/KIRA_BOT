import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.KIRA_QUIET_LOGS = '1';

import {
  containsUrl,
  containsWhatsAppInvite,
  formatPairingCode,
  isValidExternalUrl,
  loadDefaultConfig,
  normalizePhoneNumber,
  parseRssItems,
  redactSensitiveText,
  SecretVault
} from '../src/utils.js';
import { KiraDatabase } from '../src/database.js';
import { ModerationEngine } from '../src/moderation.js';
import { ApiManager } from '../src/api-manager.js';
import { AIManager } from '../src/ai.js';
import { CommandRouter } from '../src/commands.js';
import { DashboardServer } from '../src/dashboard.js';
import { isFfmpegAvailable } from '../src/stickers.js';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kira-test-'));
let passed = 0;

async function test(name, fn) {
  try {
    await fn();
    passed++;
    console.log(`  ✔ ${name}`);
  } catch (err) {
    console.error(`  ✘ ${name}\n    ${err.stack || err.message}`);
    process.exitCode = 1;
  }
}

console.log('KIRA_BOT Unit & Integration Tests\n');

await test('Phone normalization and Pairing Code formatting', () => {
  assert.equal(normalizePhoneNumber('+52 (1) 55-1234-5678'), '5215512345678');
  assert.equal(normalizePhoneNumber('123'), '');
  assert.equal(formatPairingCode('abcd1234'), 'ABCD-1234');
});

await test('URL / SSRF protection rejects private & local addresses', () => {
  assert.equal(isValidExternalUrl('https://api.open-meteo.com/v1/forecast'), true);
  assert.equal(isValidExternalUrl('http://127.0.0.1:3000/api'), false);
  assert.equal(isValidExternalUrl('http://169.254.169.254/latest/meta-data/'), false);
  assert.equal(isValidExternalUrl('http://192.168.1.1/admin'), false);
  assert.equal(isValidExternalUrl('file:///etc/passwd'), false);
});

await test('Sensitive secret redaction removes API keys & tokens', () => {
  const sample = 'Error key=AIzaSyTestFakeKeyValue12345678901234 and Bearer sk-1234567890abcdef123456';
  const clean = redactSensitiveText(sample);
  assert.ok(!clean.includes('AIzaSyTestFakeKeyValue'));
  assert.ok(!clean.includes('sk-1234567890abcdef'));
  assert.ok(clean.includes('[REDACTED]'));
});

await test('SecretVault encrypts and decrypts with AES-256-GCM', () => {
  const vault = new SecretVault(tmpDir);
  vault.set('TEST_API_KEY', 'secret-value-987654321');
  assert.equal(vault.has('TEST_API_KEY'), true);
  assert.equal(vault.get('TEST_API_KEY'), 'secret-value-987654321');
  const raw = fs.readFileSync(path.join(tmpDir, '.secrets.enc'), 'utf8');
  assert.ok(!raw.includes('secret-value-987654321'));
  const status = vault.maskedStatus(['TEST_API_KEY']);
  assert.equal(status.TEST_API_KEY.configured, true);
  assert.ok(status.TEST_API_KEY.preview.includes('••••'));
});

await test('RSS XML parser extracts real feed entries', () => {
  const xml = '<rss><channel><item><title>Node 22 Released</title><link>https://example.com/1</link><source>Tech</source></item></channel></rss>';
  const items = parseRssItems(xml, 3);
  assert.equal(items.length, 1);
  assert.equal(items[0].title, 'Node 22 Released');
});

await test('SQLite database persists settings, groups, warnings, stats across reload', async () => {
  const dbPath = path.join(tmpDir, 'test.sqlite');
  const db1 = new KiraDatabase(dbPath);
  await db1.init();
  db1.setSetting('bot.prefix', '#');
  db1.ensureGroup('123@g.us', 'Dev Group');
  db1.updateGroup('123@g.us', { antilink: true, banned_words: ['spamword'] });
  db1.addWarning('123@g.us', '52155@s.whatsapp.net', 'Test warning', 'admin');
  db1.incrementStat('messages_processed', 5);
  db1.save(true);
  db1.close();

  const db2 = new KiraDatabase(dbPath);
  await db2.init();
  assert.equal(db2.getSetting('bot.prefix'), '#');
  const group = db2.getGroup('123@g.us');
  assert.equal(group.name, 'Dev Group');
  assert.equal(group.antilink, true);
  assert.deepEqual(group.banned_words, ['spamword']);
  assert.equal(db2.getWarnings('123@g.us', '52155@s.whatsapp.net').length, 1);
  assert.equal(db2.getStats().messages_processed, 5);
  db2.close();
});

await test('ModerationEngine detects links, invites, banned words, flood & spam repeats', () => {
  const engine = new ModerationEngine({ config: { floodMaxMessages: 3, floodWindowMs: 5000, spamRepeatThreshold: 3 } });
  const group = {
    jid: 'g@g.us',
    antilink: true,
    anti_invite: true,
    filter_enabled: true,
    antiflood: true,
    antispam: true,
    banned_words: ['badword']
  };
  assert.equal(containsUrl('check https://example.com'), true);
  assert.equal(containsWhatsAppInvite('join https://chat.whatsapp.com/ABC1234567890'), true);
  assert.equal(engine.evaluateMessage({ group, userJid: 'u1', text: 'https://chat.whatsapp.com/ABC1234567890' }).violation, 'anti_invite');
  assert.equal(engine.evaluateMessage({ group, userJid: 'u1', text: 'visit https://evil.test' }).violation, 'antilink');
  assert.equal(engine.evaluateMessage({ group, userJid: 'u1', text: 'this has badword inside' }).violation, 'filter');
  assert.equal(engine.evaluateMessage({ group, userJid: 'u1', text: 'https://evil.test', isAdmin: true }).violation, null);

  // Flood detection
  const floodGroup = { ...group, antilink: false, anti_invite: false, filter_enabled: false, antispam: false };
  assert.equal(engine.evaluateMessage({ group: floodGroup, userJid: 'u2', text: 'm1' }).violation, null);
  assert.equal(engine.evaluateMessage({ group: floodGroup, userJid: 'u2', text: 'm2' }).violation, null);
  assert.equal(engine.evaluateMessage({ group: floodGroup, userJid: 'u2', text: 'm3' }).violation, null);
  assert.equal(engine.evaluateMessage({ group: floodGroup, userJid: 'u2', text: 'm4' }).violation, 'antiflood');

  // Repeat spam detection
  const spamGroup = { ...group, antilink: false, anti_invite: false, filter_enabled: false, antiflood: false };
  assert.equal(engine.evaluateMessage({ group: spamGroup, userJid: 'u3', text: 'hello everyone' }).violation, null);
  assert.equal(engine.evaluateMessage({ group: spamGroup, userJid: 'u3', text: 'hello everyone' }).violation, null);
  assert.equal(engine.evaluateMessage({ group: spamGroup, userJid: 'u3', text: 'hello everyone' }).violation, 'antispam');
});

await test('CommandRouter registers all required commands and loads real plugins', async () => {
  const config = loadDefaultConfig();
  const db = new KiraDatabase(path.join(tmpDir, 'router.sqlite'));
  await db.init();
  const router = new CommandRouter({ db, config });
  const plugins = await router.loadPlugins();
  assert.ok(plugins.length >= 3, 'Expected at least 3 plugins loaded');

  const names = new Set(router.listCommands().map((c) => c.name));
  const required = [
    'help', 'menu', 'ping', 'info', 'owner', 'uptime', 'runtime', 'stats',
    'kick', 'warn', 'warnings', 'resetwarn', 'promote', 'demote', 'tagall', 'hidetag', 'groupinfo', 'admins', 'poll',
    'antilink', 'antispam', 'antiflood', 'filter',
    'sticker', 'toimg', 'tourl', 'tomp3', 'compress', 'translate',
    'weather', 'news', 'wiki', 'currency', 'country', 'technology',
    'ai', 'gemini', 'groq', 'openrouter', 'ask'
  ];
  for (const cmd of required) {
    assert.ok(names.has(cmd), `Missing required command: ${cmd}`);
  }
  db.close();
});

await test('Dashboard server enforces auth and exposes protected REST endpoints', async () => {
  process.env.DASHBOARD_PASSWORD = 'test-strong-password-123';
  process.env.DASHBOARD_PORT = '0';
  const config = loadDefaultConfig();
  const db = new KiraDatabase(path.join(tmpDir, 'dash.sqlite'));
  await db.init();
  const vault = new SecretVault(tmpDir);
  const apiManager = new ApiManager({ db, vault });
  apiManager.loadCatalog();
  const ai = new AIManager({ db, vault, config: config.ai });
  const router = new CommandRouter({ db, ai, apiManager, config });
  await router.loadPlugins();

  const dash = new DashboardServer({ db, vault, apiManager, ai, router, config });
  const url = await dash.start();
  const port = dash.server.address().port;
  const base = `http://127.0.0.1:${port}`;

  // Unauthorized check
  const unauth = await fetch(`${base}/api/overview`);
  assert.equal(unauth.status, 401);

  // Login check
  const loginRes = await fetch(`${base}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'admin', password: 'test-strong-password-123' })
  });
  assert.equal(loginRes.status, 200);
  const { token } = await loginRes.json();
  assert.ok(token);

  // Authenticated endpoints
  const headers = { Authorization: `Bearer ${token}` };
  const ov = await (await fetch(`${base}/api/overview`, { headers })).json();
  assert.equal(ov.bot.name, 'KIRA_BOT');
  const apis = await (await fetch(`${base}/api/apis`, { headers })).json();
  assert.ok(apis.integrations.length >= 20);
  const pl = await (await fetch(`${base}/api/plugins`, { headers })).json();
  assert.ok(pl.plugins.length >= 3);
  const page = await fetch(`${base}/`);
  assert.equal(page.status, 200);
  assert.ok((await page.text()).includes('KIRA_BOT Control Center'));

  await dash.close();
  db.close();
  assert.ok(url);
});

await test('Media helper checks ffmpeg availability cleanly', async () => {
  const avail = await isFfmpegAvailable();
  assert.equal(typeof avail, 'boolean');
});

fs.rmSync(tmpDir, { recursive: true, force: true });
console.log(`\nTests passed: ${passed}`);
