import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const scanDirs = ['src', 'plugins', 'dashboard', 'tests'];
const files = [];

for (const dir of scanDirs) {
  const full = path.join(root, dir);
  if (!fs.existsSync(full)) continue;
  for (const entry of fs.readdirSync(full)) {
    if (entry.endsWith('.js')) files.push(path.join(full, entry));
  }
}

let failed = 0;
for (const file of files) {
  const stat = fs.statSync(file);
  if (stat.size === 0) {
    console.error(`[EMPTY] ${path.relative(root, file)}`);
    failed++;
    continue;
  }
  try {
    execFileSync(process.execPath, ['--check', file], { stdio: 'pipe' });
    console.log(`[OK] ${path.relative(root, file)}`);
  } catch (err) {
    console.error(`[FAIL] ${path.relative(root, file)}: ${err.stderr?.toString() || err.message}`);
    failed++;
  }
}

if (failed > 0) {
  console.error(`\nSyntax verification failed on ${failed} file(s).`);
  process.exit(1);
}
console.log(`\nAll ${files.length} JavaScript files passed syntax & non-empty verification.`);
