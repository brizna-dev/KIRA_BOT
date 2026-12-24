import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.KIRA_QUIET_LOGS = '1';

import { KiraDatabase } from '../src/database.js';
import { ApiManager } from '../src/api-manager.js';
import { ApiDiscoveryEngine } from '../src/api-discovery.js';
import { translateText } from '../src/translate.js';
import { SecretVault } from '../src/utils.js';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kira-api-test-'));
const db = new KiraDatabase(path.join(tmpDir, 'api-test.sqlite'));
await db.init();
const vault = new SecretVault(tmpDir);
const manager = new ApiManager({ db, vault });
manager.loadCatalog();
const discovery = new ApiDiscoveryEngine({ apiManager: manager, db });

console.log('Running LIVE API Discovery & Functional Endpoint Tests...\n');
const report = await discovery.runDiscovery();

console.log(`Catalog total: ${report.totalCatalog}`);
console.log(`Online:        ${report.onlineCount}`);
console.log(`Needs key:     ${report.needsKeyCount}`);
console.log(`Rate limited:  ${report.rateLimitedCount}`);
console.log(`Down/other:    ${report.downCount}\n`);

console.log('--- Catalog Status ---');
for (const r of report.catalogResults) {
  console.log(`  [${r.status.padEnd(12)}] ${r.id.padEnd(22)} ${r.latencyMs != null ? `${r.latencyMs}ms` : '—'} ${r.error ? `| ${r.error}` : ''}`);
}

console.log('\n--- Alerts ---');
for (const a of report.alerts) {
  console.log(`  ! [${a.type}] ${a.message}`);
}

console.log('\n--- Functional Service Checks ---');
const checks = [
  ['weather(Mexico City)', () => manager.getWeather('Mexico City').then((w) => `${w.location}: ${w.temperature}°C, ${w.condition}`)],
  ['country(Mexico)', () => manager.getCountry('Mexico').then((c) => `${c.name} | Capital: ${c.capital} | ${c.provider}`)],
  ['wiki(Node.js, en)', () => manager.getWiki('Node.js', 'en').then((w) => `${w.title} (${w.provider})`)],
  ['currency(100 USD MXN)', () => manager.getCurrency(100, 'USD', 'MXN').then((r) => `100 USD = ${r.result.toFixed(2)} MXN (${r.provider})`)],
  ['news(technology)', () => manager.getNews('technology', 'en', 2).then((n) => `${n.items.length} items (${n.provider})`)],
  ['technology(AI)', () => manager.getTechnology('AI', 2).then((t) => `${t.items.length} items (${t.provider})`)],
  ['translate(en->es)', () => translateText('Hello world', 'es', 'en').then((t) => `"${t.translated}" (${t.provider})`)],
  ['searchDocs(fetch)', () => manager.searchDocs('fetch', 2).then((d) => `${d.items.length} docs (${d.provider})`)]
];

for (const [label, fn] of checks) {
  try {
    const out = await fn();
    console.log(`  ✔ ${label} -> ${out}`);
  } catch (err) {
    console.log(`  ✘ ${label} -> ${err.message}`);
  }
}

db.close();
fs.rmSync(tmpDir, { recursive: true, force: true });
