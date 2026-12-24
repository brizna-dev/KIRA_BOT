import { jidToNumber } from './utils.js';
import { logger } from './logger.js';

export class GroupManager {
  constructor({ db, config = {} } = {}) {
    this.db = db;
    this.defaultWelcome = config.welcomeMessage || '¡Bienvenido/a @user a *{group}*!';
    this.defaultGoodbye = config.goodbyeMessage || 'Hasta pronto @user. Gracias por formar parte de *{group}*.';
  }

  async getMetadata(sock, groupJid) {
    const meta = await sock.groupMetadata(groupJid);
    const admins = meta.participants
      .filter((p) => p.admin === 'admin' || p.admin === 'superadmin')
      .map((p) => ({ jid: p.id, role: p.admin }));
    this.db?.ensureGroup(groupJid, meta.subject || '');
    this.db?.syncGroupAdmins(groupJid, admins);
    return meta;
  }

  isUserAdmin(meta, userJid) {
    const num = jidToNumber(userJid);
    return meta.participants.some(
      (p) => (p.id === userJid || jidToNumber(p.id) === num) && (p.admin === 'admin' || p.admin === 'superadmin')
    );
  }

  async handleParticipantUpdate(sock, update) {
    const { id: groupJid, participants, action } = update;
    if (!groupJid || !participants?.length) return;

    let meta;
    try {
      meta = await this.getMetadata(sock, groupJid);
    } catch {
      meta = { subject: 'este grupo', participants: [] };
    }

    const group = this.db?.ensureGroup(groupJid, meta.subject || '') || {
      welcome_enabled: true,
      goodbye_enabled: true
    };

    for (const participant of participants) {
      const pJid = typeof participant === 'string' ? participant : participant.id;
      const num = jidToNumber(pJid);

      if (action === 'add' && group.welcome_enabled) {
        const template = group.welcome_message || this.defaultWelcome;
        const text = template
          .replace(/@user/gi, `@${num}`)
          .replace(/\{group\}/gi, meta.subject || 'el grupo');
        try {
          await sock.sendMessage(groupJid, { text, mentions: [pJid] });
          this.db?.logEvent('member_joined', { targetJid: pJid, groupJid, details: meta.subject });
        } catch (err) {
          logger.warn('group', `Welcome message error: ${err.message}`);
        }
      }

      if (action === 'remove' && group.goodbye_enabled) {
        const template = group.goodbye_message || this.defaultGoodbye;
        const text = template
          .replace(/@user/gi, `@${num}`)
          .replace(/\{group\}/gi, meta.subject || 'el grupo');
        try {
          await sock.sendMessage(groupJid, { text, mentions: [pJid] });
          this.db?.logEvent('member_left', { targetJid: pJid, groupJid, details: meta.subject });
        } catch (err) {
          logger.warn('group', `Goodbye message error: ${err.message}`);
        }
      }

      if (action === 'promote' || action === 'demote') {
        this.db?.logEvent(`member_${action}d`, { targetJid: pJid, groupJid, details: meta.subject });
      }
    }
  }

  formatGroupInfo(meta, groupSettings) {
    const admins = meta.participants.filter((p) => p.admin);
    return (
      `📋 *Información del Grupo*\n` +
      `• *Nombre:* ${meta.subject}\n` +
      `• *ID:* ${meta.id}\n` +
      `• *Miembros:* ${meta.participants.length}\n` +
      `• *Administradores:* ${admins.length}\n` +
      `• *Descripción:* ${meta.desc ? meta.desc.slice(0, 220) : 'Sin descripción'}\n\n` +
      `🛡️ *Protecciones*\n` +
      `• Antilink: ${groupSettings?.antilink ? '✅ ON' : '❌ OFF'}\n` +
      `• Antispam: ${groupSettings?.antispam ? '✅ ON' : '❌ OFF'}\n` +
      `• Antiflood: ${groupSettings?.antiflood ? '✅ ON' : '❌ OFF'}\n` +
      `• Anti-invite: ${groupSettings?.anti_invite ? '✅ ON' : '❌ OFF'}\n` +
      `• Filtro palabras: ${groupSettings?.filter_enabled ? '✅ ON' : '❌ OFF'}\n` +
      `• Bienvenida: ${groupSettings?.welcome_enabled !== false ? '✅ ON' : '❌ OFF'}\n` +
      `• Despedida: ${groupSettings?.goodbye_enabled !== false ? '✅ ON' : '❌ OFF'}`
    );
  }
}
