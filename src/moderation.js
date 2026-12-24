import {
  containsUrl,
  containsWhatsAppInvite,
  escapeRegex,
  jidToNumber
} from './utils.js';
import { logger } from './logger.js';

export class ModerationEngine {
  constructor({ db, config = {} } = {}) {
    this.db = db;
    this.config = config;
    this.floodMaxMessages = Number(config.floodMaxMessages) || 6;
    this.floodWindowMs = Number(config.floodWindowMs) || 8000;
    this.spamRepeatThreshold = Number(config.spamRepeatThreshold) || 3;
    this.defaultBannedWords = Array.isArray(config.bannedWords) ? config.bannedWords : [];

    // In-memory sliding windows (keyed by `${groupJid}:${userJid}`)
    this.floodTracker = new Map();
    this.repeatTracker = new Map();
  }

  _getKey(groupJid, userJid) {
    return `${groupJid}:${userJid}`;
  }

  _checkFlood(groupJid, userJid) {
    const key = this._getKey(groupJid, userJid);
    const now = Date.now();
    const list = (this.floodTracker.get(key) || []).filter((ts) => now - ts < this.floodWindowMs);
    list.push(now);
    this.floodTracker.set(key, list);
    return list.length > this.floodMaxMessages;
  }

  _checkRepeat(groupJid, userJid, text) {
    const normalized = String(text || '').trim().toLowerCase();
    if (normalized.length < 4) return false;
    const key = this._getKey(groupJid, userJid);
    const prev = this.repeatTracker.get(key);
    const now = Date.now();
    if (prev && prev.text === normalized && now - prev.ts < 60_000) {
      prev.count += 1;
      prev.ts = now;
      this.repeatTracker.set(key, prev);
      return prev.count >= this.spamRepeatThreshold;
    }
    this.repeatTracker.set(key, { text: normalized, count: 1, ts: now });
    return false;
  }

  _checkBannedWords(text, customWords = []) {
    const words = [...new Set([...this.defaultBannedWords, ...customWords])].filter(Boolean);
    if (!words.length || !text) return null;
    for (const word of words) {
      const pattern = new RegExp(`\\b${escapeRegex(word)}\\b`, 'i');
      if (pattern.test(text)) return word;
    }
    return null;
  }

  /**
   * Pure evaluation logic so it can be unit-tested cleanly without WhatsApp sockets.
   */
  evaluateMessage({ group, userJid, text, isAdmin = false, isOwner = false, isModerator = false }) {
    if (!group || !text) return { violation: null };
    if (isAdmin || isOwner || isModerator) return { violation: null };

    if (group.anti_invite && containsWhatsAppInvite(text)) {
      return { violation: 'anti_invite', reason: 'WhatsApp invite link detected' };
    }
    if (group.antilink && containsUrl(text)) {
      return { violation: 'antilink', reason: 'External link is not allowed in this group' };
    }
    if (group.filter_enabled) {
      const word = this._checkBannedWords(text, group.banned_words);
      if (word) {
        return { violation: 'filter', reason: `Prohibited word detected: "${word}"`, word };
      }
    }
    if (group.antiflood && this._checkFlood(group.jid, userJid)) {
      return { violation: 'antiflood', reason: 'Sending messages too quickly (flood detected)' };
    }
    if (group.antispam && this._checkRepeat(group.jid, userJid, text)) {
      return { violation: 'antispam', reason: 'Repeated spam message detected' };
    }

    return { violation: null };
  }

  async enforce({ sock, msg, groupJid, senderJid, text, isAdmin, isOwner, botIsAdmin }) {
    if (!groupJid || !senderJid || !this.db) return false;
    const group = this.db.ensureGroup(groupJid);
    const isModerator = (group.moderators || []).includes(senderJid);

    const check = this.evaluateMessage({ group, userJid: senderJid, text, isAdmin, isOwner, isModerator });
    if (!check.violation) return false;

    const num = jidToNumber(senderJid);
    const warnings = this.db.addWarning(groupJid, senderJid, check.reason, 'KIRA_BOT');
    const maxWarnings = group.max_warnings || Number(this.config.maxWarnings) || 3;

    this.db.logEvent('moderation_action', {
      actorJid: 'KIRA_BOT',
      targetJid: senderJid,
      groupJid,
      details: `${check.violation}: ${check.reason} (warn ${warnings.length}/${maxWarnings})`
    });
    logger.info('moderation', `[${groupJid}] ${check.violation} triggered by ${num} (${warnings.length}/${maxWarnings})`);

    if (botIsAdmin && msg?.key) {
      try {
        await sock.sendMessage(groupJid, { delete: msg.key });
      } catch (err) {
        logger.warn('moderation', `Failed to delete offending message: ${err.message}`);
      }
    }

    const notice =
      `⚠️ *Moderación KIRA_BOT*\n` +
      `Usuario: @${num}\n` +
      `Motivo: ${check.reason}\n` +
      `Advertencias: *${warnings.length}/${maxWarnings}*`;

    await sock.sendMessage(groupJid, { text: notice, mentions: [senderJid] });

    if (warnings.length >= maxWarnings && botIsAdmin) {
      try {
        await sock.groupParticipantsUpdate(groupJid, [senderJid], 'remove');
        this.db.resetWarnings(groupJid, senderJid);
        this.db.logEvent('user_kicked_autowarn', { targetJid: senderJid, groupJid, details: `Reached ${maxWarnings} warnings` });
        await sock.sendMessage(groupJid, {
          text: `🚫 @${num} fue expulsado/a por alcanzar el límite de advertencias (${maxWarnings}/${maxWarnings}).`,
          mentions: [senderJid]
        });
      } catch (err) {
        logger.warn('moderation', `Failed to auto-kick user: ${err.message}`);
      }
    }

    return true;
  }

  cleanupTrackers() {
    const now = Date.now();
    for (const [k, list] of this.floodTracker.entries()) {
      const fresh = list.filter((ts) => now - ts < this.floodWindowMs);
      if (fresh.length === 0) this.floodTracker.delete(k);
      else this.floodTracker.set(k, fresh);
    }
    for (const [k, rec] of this.repeatTracker.entries()) {
      if (now - rec.ts > 120_000) this.repeatTracker.delete(k);
    }
  }
}
