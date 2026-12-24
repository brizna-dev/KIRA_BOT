import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { ensureDir, LOGS_DIR, redactSensitiveText } from './utils.js';

const LEVELS = { debug: 10, info: 20, warn: 30, error: 40, fatal: 50 };

class KiraLogger extends EventEmitter {
  constructor() {
    super();
    this.setMaxListeners(50);
    this.logDir = LOGS_DIR;
    this.levelName = (process.env.LOG_LEVEL || 'info').toLowerCase();
    this.level = LEVELS[this.levelName] || LEVELS.info;
    this.maxMemoryLogs = 300;
    this.memoryLogs = [];
    this.maxFileBytes = 5 * 1024 * 1024;
    ensureDir(this.logDir);
    this.logFile = path.join(this.logDir, 'kira_bot.log');
  }

  configure({ logDir, level } = {}) {
    if (logDir) {
      this.logDir = path.resolve(logDir);
      ensureDir(this.logDir);
      this.logFile = path.join(this.logDir, 'kira_bot.log');
    }
    if (level && LEVELS[level.toLowerCase()]) {
      this.levelName = level.toLowerCase();
      this.level = LEVELS[this.levelName];
    }
  }

  _rotateIfNeeded() {
    try {
      if (fs.existsSync(this.logFile)) {
        const stat = fs.statSync(this.logFile);
        if (stat.size >= this.maxFileBytes) {
          const backup = `${this.logFile}.1`;
          if (fs.existsSync(backup)) fs.unlinkSync(backup);
          fs.renameSync(this.logFile, backup);
        }
      }
    } catch {
      // Ignore rotation errors to keep bot alive
    }
  }

  _formatMeta(meta) {
    if (meta === undefined || meta === null) return undefined;
    if (meta instanceof Error) {
      return {
        name: meta.name,
        message: redactSensitiveText(meta.message),
        stack: meta.stack ? redactSensitiveText(meta.stack.split('\n').slice(0, 4).join('\n')) : undefined
      };
    }
    try {
      const json = JSON.stringify(meta);
      return JSON.parse(redactSensitiveText(json));
    } catch {
      return redactSensitiveText(String(meta));
    }
  }

  log(level, category, message, meta) {
    const lvl = LEVELS[level] || LEVELS.info;
    if (lvl < this.level) return null;

    const entry = {
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      timestamp: new Date().toISOString(),
      level,
      category: category || 'system',
      message: redactSensitiveText(String(message ?? '')),
      meta: this._formatMeta(meta)
    };

    this.memoryLogs.push(entry);
    if (this.memoryLogs.length > this.maxMemoryLogs) {
      this.memoryLogs.shift();
    }

    try {
      this._rotateIfNeeded();
      fs.appendFileSync(this.logFile, JSON.stringify(entry) + '\n', 'utf8');
    } catch {
      // Do not crash if disk log fails
    }

    const prefix = {
      debug: '\x1b[90m[DBG]\x1b[0m',
      info: '\x1b[35m[INF]\x1b[0m',
      warn: '\x1b[33m[WRN]\x1b[0m',
      error: '\x1b[31m[ERR]\x1b[0m',
      fatal: '\x1b[41m[FTL]\x1b[0m'
    }[level] || '[LOG]';

    const timeShort = entry.timestamp.slice(11, 19);
    const metaStr = entry.meta ? ` ${typeof entry.meta === 'string' ? entry.meta : JSON.stringify(entry.meta)}` : '';
    if (!process.env.KIRA_QUIET_LOGS) {
      const stream = lvl >= LEVELS.error ? process.stderr : process.stdout;
      stream.write(`${timeShort} ${prefix} [${entry.category}] ${entry.message}${metaStr}\n`);
    }

    this.emit('entry', entry);
    return entry;
  }

  debug(category, message, meta) { return this.log('debug', category, message, meta); }
  info(category, message, meta) { return this.log('info', category, message, meta); }
  warn(category, message, meta) { return this.log('warn', category, message, meta); }
  error(category, message, meta) { return this.log('error', category, message, meta); }
  fatal(category, message, meta) { return this.log('fatal', category, message, meta); }

  getRecent({ limit = 100, level, category } = {}) {
    let list = this.memoryLogs;
    if (level && LEVELS[level]) {
      const min = LEVELS[level];
      list = list.filter((e) => (LEVELS[e.level] || 0) >= min);
    }
    if (category) {
      const cat = category.toLowerCase();
      list = list.filter((e) => e.category.toLowerCase() === cat);
    }
    return list.slice(-Math.min(limit, this.maxMemoryLogs)).reverse();
  }

  clearMemory() {
    this.memoryLogs = [];
  }

  createPinoAdapter(category = 'baileys') {
    const adapter = {
      level: 'silent',
      trace: () => {},
      debug: () => {},
      info: () => {},
      warn: (obj, msg) => this.warn(category, msg || String(obj || ''), typeof obj === 'object' ? obj : undefined),
      error: (obj, msg) => this.error(category, msg || String(obj || ''), typeof obj === 'object' ? obj : undefined),
      fatal: (obj, msg) => this.fatal(category, msg || String(obj || ''), typeof obj === 'object' ? obj : undefined),
      child: () => adapter
    };
    return adapter;
  }
}

export const logger = new KiraLogger();
export default logger;
