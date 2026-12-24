import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { downloadMediaMessage, extractMessageContent, getContentType } from '@whiskeysockets/baileys';
import {
  formatBytes,
  formatUptime,
  jidToNumber,
  numberToJid,
  PLUGINS_DIR,
  RateLimiter
} from './utils.js';
import { logger } from './logger.js';
import { translateText } from './translate.js';
import { compressMedia, mediaToMp3, mediaToStickerWebp, stickerToPng } from './stickers.js';

export class CommandRouter {
  constructor({ db, ai, apiManager, groupManager, moderation, config = {}, botStartTime = Date.now() } = {}) {
    this.db = db;
    this.ai = ai;
    this.apiManager = apiManager;
    this.groupManager = groupManager;
    this.moderation = moderation;
    this.config = config;
    this.botStartTime = botStartTime;
    this.cooldown = new RateLimiter(1, Number(config.bot?.commandCooldownMs) || 1200);
    this.plugins = new Map();
    this.commands = new Map();
    this._registerCoreCommands();
  }

  getPrefix() {
    return this.db?.getSetting('bot.prefix', process.env.PREFIX || this.config.bot?.prefix || '!') || '!';
  }

  getOwnerNumber() {
    return String(this.db?.getSetting('bot.ownerNumber', process.env.OWNER_NUMBER || this.config.bot?.ownerNumber || '')).replace(/[^\d]/g, '');
  }

  getLanguage() {
    return this.db?.getSetting('bot.language', process.env.LANGUAGE || this.config.bot?.language || 'es') || 'es';
  }

  async loadPlugins(pluginsDir = PLUGINS_DIR) {
    this.plugins.clear();
    if (!fs.existsSync(pluginsDir)) return [];

    const files = fs.readdirSync(pluginsDir).filter((f) => f.endsWith('.js')).sort();
    for (const file of files) {
      const fullPath = path.join(pluginsDir, file);
      try {
        const mod = await import(`${pathToFileURL(fullPath).href}?t=${Date.now()}`);
        const plugin = mod.default || mod.plugin;
        if (!plugin || !plugin.id || !plugin.commands) continue;
        this.plugins.set(plugin.id, plugin);
        this.db?.upsertPlugin({
          id: plugin.id,
          name: plugin.name || plugin.id,
          version: plugin.version || '1.0.0',
          description: plugin.description || '',
          enabled: plugin.defaultEnabled !== false
        });
        logger.info('plugins', `Loaded plugin: ${plugin.name || plugin.id} v${plugin.version || '1.0.0'}`);
      } catch (err) {
        logger.error('plugins', `Failed to load plugin ${file}: ${err.message}`);
      }
    }
    return this.listPlugins();
  }

  listPlugins() {
    const dbPlugins = new Map((this.db?.getPlugins() || []).map((p) => [p.id, p]));
    return Array.from(this.plugins.values()).map((p) => {
      const dbRec = dbPlugins.get(p.id);
      return {
        id: p.id,
        name: p.name || p.id,
        version: p.version || '1.0.0',
        description: p.description || '',
        author: p.author || 'BRIZNA-DEV',
        commands: Object.keys(p.commands || {}),
        enabled: dbRec ? dbRec.enabled : true
      };
    });
  }

  isPluginEnabled(id) {
    const found = this.listPlugins().find((p) => p.id === id);
    return found ? found.enabled : true;
  }

  listCommands() {
    const core = Array.from(this.commands.entries()).map(([name, def]) => ({
      name,
      category: def.category,
      description: def.description,
      usage: def.usage || '',
      adminOnly: Boolean(def.adminOnly),
      groupOnly: Boolean(def.groupOnly)
    }));
    for (const plugin of this.plugins.values()) {
      if (!this.isPluginEnabled(plugin.id)) continue;
      for (const [cmdName, handlerDef] of Object.entries(plugin.commands || {})) {
        core.push({
          name: cmdName,
          category: 'plugin',
          description: handlerDef.description || `Plugin: ${plugin.name}`,
          usage: handlerDef.usage || '',
          adminOnly: Boolean(handlerDef.adminOnly),
          groupOnly: Boolean(handlerDef.groupOnly)
        });
      }
    }
    return core;
  }

  register(name, def) {
    this.commands.set(name.toLowerCase(), def);
  }

  extractText(msg) {
    const content = extractMessageContent(msg?.message);
    if (!content) return '';
    return (
      content.conversation ||
      content.extendedTextMessage?.text ||
      content.imageMessage?.caption ||
      content.videoMessage?.caption ||
      content.documentMessage?.caption ||
      ''
    );
  }

  _extractMentionedJids(msg, args) {
    const content = extractMessageContent(msg?.message);
    const mentioned = content?.extendedTextMessage?.contextInfo?.mentionedJid || [];
    const quotedParticipant = content?.extendedTextMessage?.contextInfo?.participant;
    const targets = [...mentioned];
    if (quotedParticipant && !targets.includes(quotedParticipant)) targets.push(quotedParticipant);
    if (targets.length === 0 && args?.[0]) {
      const fromArg = numberToJid(args[0]);
      if (fromArg) targets.push(fromArg);
    }
    return targets;
  }

  _getTargetMediaMessage(msg) {
    const raw = extractMessageContent(msg?.message);
    const contextInfo = raw?.extendedTextMessage?.contextInfo;
    if (contextInfo?.quotedMessage) {
      return {
        key: { ...msg.key, id: contextInfo.stanzaId, participant: contextInfo.participant },
        message: contextInfo.quotedMessage
      };
    }
    return msg;
  }

  async _downloadTargetMedia(sock, msg) {
    const target = this._getTargetMediaMessage(msg);
    const content = extractMessageContent(target?.message);
    const type = getContentType(content);
    if (!type || !['imageMessage', 'videoMessage', 'stickerMessage', 'audioMessage', 'documentMessage'].includes(type)) {
      throw new Error('Responde o envía una imagen, video, audio o sticker.');
    }
    const buffer = await downloadMediaMessage(target, 'buffer', {}, { reuploadRequest: sock.updateMediaMessage });
    return { buffer, type, content: content[type] };
  }

  async handleMessage(sock, msg) {
    if (!msg?.message || msg.key?.fromMe) return;
    const remoteJid = msg.key.remoteJid;
    if (!remoteJid || remoteJid === 'status@broadcast') return;

    const isGroup = remoteJid.endsWith('@g.us');
    const senderJid = isGroup ? (msg.key.participant || remoteJid) : remoteJid;
    const senderNumber = jidToNumber(senderJid);
    const pushName = msg.pushName || '';
    const ownerNumber = this.getOwnerNumber();
    const isOwner = Boolean(ownerNumber && senderNumber === ownerNumber);

    this.db?.upsertUser({ jid: senderJid, name: pushName, phone: senderNumber, isOwner });
    this.db?.incrementStat('messages_processed', 1);
    this.db?.recordHourlyMetric('messages', 1);
    if (isGroup) {
      const g = this.db?.ensureGroup(remoteJid);
      if (g) this.db?.updateGroup(remoteJid, { messages_count: (g.messages_count || 0) + 1 });
    }

    const text = this.extractText(msg).trim();
    if (!text) return;

    let groupMeta = null;
    let isAdmin = false;
    let botIsAdmin = false;
    if (isGroup && this.groupManager) {
      try {
        groupMeta = await this.groupManager.getMetadata(sock, remoteJid);
        isAdmin = this.groupManager.isUserAdmin(groupMeta, senderJid);
        const botId = sock.user?.id || '';
        botIsAdmin = this.groupManager.isUserAdmin(groupMeta, botId);
      } catch (err) {
        logger.debug('group', `Could not fetch metadata for ${remoteJid}: ${err.message}`);
      }
    }

    const prefix = this.getPrefix();
    const isCommand = text.startsWith(prefix);

    // Enforce moderation on non-command messages (and links even inside commands from non-admins)
    if (isGroup && this.moderation && !isAdmin && !isOwner) {
      const violated = await this.moderation.enforce({
        sock,
        msg,
        groupJid: remoteJid,
        senderJid,
        text,
        isAdmin,
        isOwner,
        botIsAdmin
      });
      if (violated && !isCommand) return;
      if (violated && isCommand) return;
    }

    if (!isCommand) return;

    const withoutPrefix = text.slice(prefix.length).trim();
    if (!withoutPrefix) return;
    const parts = withoutPrefix.split(/\s+/);
    const cmdName = parts[0].toLowerCase();
    const args = parts.slice(1);
    const argText = withoutPrefix.slice(parts[0].length).trim();

    let handlerDef = this.commands.get(cmdName);
    let source = 'core';
    if (!handlerDef) {
      for (const plugin of this.plugins.values()) {
        if (!this.isPluginEnabled(plugin.id)) continue;
        if (plugin.commands?.[cmdName]) {
          handlerDef = plugin.commands[cmdName];
          source = `plugin:${plugin.id}`;
          break;
        }
      }
    }
    if (!handlerDef) return;

    if (!isOwner && !this.cooldown.allow(senderJid).allowed) return;

    const reply = (content) => sock.sendMessage(remoteJid, typeof content === 'string' ? { text: content } : content, { quoted: msg });

    if (handlerDef.groupOnly && !isGroup) {
      return reply('⚠️ Este comando solo puede usarse dentro de un grupo.');
    }
    if (handlerDef.adminOnly && isGroup && !isAdmin && !isOwner) {
      return reply('🔒 Este comando requiere permisos de administrador.');
    }
    if (handlerDef.botAdminRequired && isGroup && !botIsAdmin) {
      return reply('⚠️ Necesito permisos de administrador en el grupo para ejecutar esta acción.');
    }

    this.db?.incrementStat('commands_executed', 1);
    this.db?.incrementUserCommands(senderJid);
    this.db?.recordHourlyMetric('commands', 1);
    this.db?.logEvent('command_executed', {
      actorJid: senderJid,
      groupJid: isGroup ? remoteJid : '',
      details: `${prefix}${cmdName} (${source})`
    });

    try {
      await handlerDef.execute({
        sock,
        msg,
        reply,
        remoteJid,
        senderJid,
        senderNumber,
        pushName,
        isGroup,
        isAdmin,
        isOwner,
        botIsAdmin,
        groupMeta,
        args,
        argText,
        prefix,
        cmdName,
        ctx: this
      });
    } catch (err) {
      logger.error('commands', `Command ${prefix}${cmdName} failed: ${err.message}`);
      await reply(`❌ *Error en ${prefix}${cmdName}:*\n${err.message}`);
    }
  }

  _registerCoreCommands() {
    // ================= GENERALES =================
    const menuHandler = async ({ reply, prefix }) => {
      const p = prefix;
      const lines = [
        `╔══════════════════════════╗`,
        `       *KIRA_BOT v1.0.0*`,
        `      by *BRIZNA-DEV*`,
        `╚══════════════════════════╝`,
        ``,
        `📌 *Generales*`,
        `${p}help · ${p}menu · ${p}ping · ${p}info`,
        `${p}owner · ${p}uptime · ${p}runtime · ${p}stats`,
        ``,
        `🛡️ *Administración*`,
        `${p}kick · ${p}warn · ${p}warnings · ${p}resetwarn`,
        `${p}promote · ${p}demote · ${p}tagall · ${p}hidetag`,
        `${p}groupinfo · ${p}admins · ${p}poll`,
        ``,
        `🔒 *Protección*`,
        `${p}antilink on/off · ${p}antispam on/off`,
        `${p}antiflood on/off · ${p}filter on/off`,
        `${p}antiinvite on/off · ${p}welcome on/off · ${p}goodbye on/off`,
        ``,
        `🎨 *Multimedia*`,
        `${p}sticker · ${p}toimg · ${p}tourl`,
        `${p}tomp3 · ${p}compress · ${p}translate`,
        ``,
        `🌍 *Información*`,
        `${p}weather · ${p}news · ${p}wiki`,
        `${p}currency · ${p}country · ${p}technology`,
        ``,
        `🤖 *Inteligencia Artificial*`,
        `${p}ai · ${p}gemini · ${p}groq · ${p}openrouter · ${p}ask`
      ];
      const activePlugins = this.listPlugins().filter((pl) => pl.enabled && pl.commands.length);
      if (activePlugins.length) {
        lines.push('', '🧩 *Plugins*');
        for (const pl of activePlugins) {
          lines.push(`• ${pl.name}: ${pl.commands.map((c) => p + c).join(' ')}`);
        }
      }
      await reply(lines.join('\n'));
    };

    this.register('help', { category: 'general', description: 'Muestra la ayuda y comandos', execute: menuHandler });
    this.register('menu', { category: 'general', description: 'Muestra el menú principal', execute: menuHandler });

    this.register('ping', {
      category: 'general',
      description: 'Verifica la latencia del bot',
      execute: async ({ reply }) => {
        const start = Date.now();
        await reply(`🏓 *Pong!* Latencia de respuesta: *${Date.now() - start} ms*\nUptime: ${formatUptime((Date.now() - this.botStartTime) / 1000)}`);
      }
    });

    this.register('info', {
      category: 'general',
      description: 'Información de KIRA_BOT',
      execute: async ({ reply }) => {
        const mem = process.memoryUsage();
        const apis = this.apiManager?.listIntegrations() || [];
        const online = apis.filter((a) => a.status === 'online').length;
        await reply(
          `🤖 *KIRA_BOT v1.0.0*\n` +
          `👨‍💻 Desarrollador: *BRIZNA-DEV*\n` +
          `📦 Runtime: Node.js ${process.version}\n` +
          `💾 RAM: ${formatBytes(mem.rss)} / Heap: ${formatBytes(mem.heapUsed)}\n` +
          `⏱️ Uptime: ${formatUptime((Date.now() - this.botStartTime) / 1000)}\n` +
          `🔌 APIs Online: ${online}/${apis.length}\n` +
          `🔗 GitHub: https://github.com/brizna-dev/KIRA_BOT`
        );
      }
    });

    this.register('owner', {
      category: 'general',
      description: 'Información del propietario',
      execute: async ({ reply }) => {
        const owner = this.getOwnerNumber();
        const name = this.db?.getSetting('bot.ownerName', process.env.OWNER_NAME || 'BRIZNA-DEV');
        await reply(
          `👑 *Propietario de KIRA_BOT*\n` +
          `• Nombre: ${name}\n` +
          `• Contacto: ${owner ? '+' + owner : 'No configurado'}\n` +
          `• Proyecto: https://github.com/brizna-dev/KIRA_BOT`
        );
      }
    });

    const uptimeHandler = async ({ reply }) => {
      await reply(`⏱️ *Tiempo activo:* ${formatUptime((Date.now() - this.botStartTime) / 1000)}`);
    };
    this.register('uptime', { category: 'general', description: 'Tiempo activo del bot', execute: uptimeHandler });
    this.register('runtime', { category: 'general', description: 'Tiempo de ejecución actual', execute: uptimeHandler });

    this.register('stats', {
      category: 'general',
      description: 'Estadísticas de uso del bot',
      execute: async ({ reply }) => {
        const s = this.db?.getStats() || {};
        const groups = this.db?.listGroups().length || 0;
        const users = this.db?.get('SELECT COUNT(*) AS cnt FROM users')?.cnt || 0;
        await reply(
          `📊 *Estadísticas KIRA_BOT*\n` +
          `• Mensajes procesados: *${s.messages_processed || 0}*\n` +
          `• Comandos ejecutados: *${s.commands_executed || 0}*\n` +
          `• Consultas IA: *${s.ai_requests || 0}*\n` +
          `• Llamadas API: *${s.api_calls || 0}*\n` +
          `• Grupos registrados: *${groups}*\n` +
          `• Usuarios vistos: *${users}*`
        );
      }
    });

    // ================= ADMINISTRACIÓN =================
    this.register('kick', {
      category: 'admin', groupOnly: true, adminOnly: true, botAdminRequired: true,
      description: 'Expulsa a un usuario del grupo', usage: '@usuario',
      execute: async ({ sock, msg, remoteJid, args, senderJid, reply }) => {
        const targets = this._extractMentionedJids(msg, args);
        if (!targets.length) return reply('⚠️ Menciona o responde al usuario a expulsar.');
        await sock.groupParticipantsUpdate(remoteJid, targets, 'remove');
        this.db?.logEvent('user_kicked', { actorJid: senderJid, targetJid: targets.join(','), groupJid: remoteJid });
        await reply(`🚫 Expulsado(s): ${targets.map((j) => '@' + jidToNumber(j)).join(', ')}`);
      }
    });

    this.register('promote', {
      category: 'admin', groupOnly: true, adminOnly: true, botAdminRequired: true,
      description: 'Promueve a un usuario a administrador', usage: '@usuario',
      execute: async ({ sock, msg, remoteJid, args, senderJid, reply }) => {
        const targets = this._extractMentionedJids(msg, args);
        if (!targets.length) return reply('⚠️ Menciona o responde al usuario a promover.');
        await sock.groupParticipantsUpdate(remoteJid, targets, 'promote');
        this.db?.logEvent('user_promoted', { actorJid: senderJid, targetJid: targets.join(','), groupJid: remoteJid });
        await reply({ text: `👑 Promovido(s) a administrador: ${targets.map((j) => '@' + jidToNumber(j)).join(', ')}`, mentions: targets });
      }
    });

    this.register('demote', {
      category: 'admin', groupOnly: true, adminOnly: true, botAdminRequired: true,
      description: 'Quita privilegios de administrador', usage: '@usuario',
      execute: async ({ sock, msg, remoteJid, args, senderJid, reply }) => {
        const targets = this._extractMentionedJids(msg, args);
        if (!targets.length) return reply('⚠️ Menciona o responde al administrador.');
        await sock.groupParticipantsUpdate(remoteJid, targets, 'demote');
        this.db?.logEvent('user_demoted', { actorJid: senderJid, targetJid: targets.join(','), groupJid: remoteJid });
        await reply({ text: `📉 Se removió rol admin a: ${targets.map((j) => '@' + jidToNumber(j)).join(', ')}`, mentions: targets });
      }
    });

    this.register('warn', {
      category: 'admin', groupOnly: true, adminOnly: true,
      description: 'Advierte a un usuario', usage: '@usuario [motivo]',
      execute: async ({ sock, msg, remoteJid, args, senderJid, botIsAdmin, reply }) => {
        const targets = this._extractMentionedJids(msg, args);
        if (!targets.length) return reply('⚠️ Menciona o responde al usuario.');
        const target = targets[0];
        const reason = args.filter((a) => !a.startsWith('@')).join(' ').trim() || 'Incumplimiento de reglas';
        const group = this.db.ensureGroup(remoteJid);
        const list = this.db.addWarning(remoteJid, target, reason, senderJid);
        const max = group.max_warnings || 3;
        this.db.logEvent('user_warned', { actorJid: senderJid, targetJid: target, groupJid: remoteJid, details: reason });

        await reply({
          text: `⚠️ *Advertencia registrada*\nUsuario: @${jidToNumber(target)}\nMotivo: ${reason}\nTotal: *${list.length}/${max}*`,
          mentions: [target]
        });

        if (list.length >= max && botIsAdmin) {
          await sock.groupParticipantsUpdate(remoteJid, [target], 'remove');
          this.db.resetWarnings(remoteJid, target);
          await reply({ text: `🚫 @${jidToNumber(target)} expulsado por alcanzar *${max}* advertencias.`, mentions: [target] });
        }
      }
    });

    this.register('warnings', {
      category: 'admin', groupOnly: true,
      description: 'Consulta las advertencias de un usuario', usage: '[@usuario]',
      execute: async ({ msg, remoteJid, args, senderJid, reply }) => {
        const targets = this._extractMentionedJids(msg, args);
        const target = targets[0] || senderJid;
        const list = this.db.getWarnings(remoteJid, target);
        if (!list.length) {
          return reply({ text: `✅ @${jidToNumber(target)} no tiene advertencias.`, mentions: [target] });
        }
        const details = list.slice(0, 5).map((w, i) => `${i + 1}. ${w.reason} (${w.created_at.slice(0, 10)})`).join('\n');
        await reply({ text: `⚠️ *Advertencias de @${jidToNumber(target)} (${list.length}):*\n${details}`, mentions: [target] });
      }
    });

    this.register('resetwarn', {
      category: 'admin', groupOnly: true, adminOnly: true,
      description: 'Reinicia advertencias de un usuario', usage: '@usuario',
      execute: async ({ msg, remoteJid, args, senderJid, reply }) => {
        const targets = this._extractMentionedJids(msg, args);
        if (!targets.length) return reply('⚠️ Menciona o responde al usuario.');
        this.db.resetWarnings(remoteJid, targets[0]);
        this.db.logEvent('warnings_reset', { actorJid: senderJid, targetJid: targets[0], groupJid: remoteJid });
        await reply({ text: `✅ Advertencias reiniciadas para @${jidToNumber(targets[0])}.`, mentions: [targets[0]] });
      }
    });

    this.register('tagall', {
      category: 'admin', groupOnly: true, adminOnly: true,
      description: 'Menciona a todos los miembros del grupo', usage: '[mensaje]',
      execute: async ({ groupMeta, argText, reply }) => {
        const participants = groupMeta.participants.map((p) => p.id);
        const header = argText ? `📢 *${argText}*\n\n` : '📢 *Mención General*\n\n';
        const list = participants.map((j) => `• @${jidToNumber(j)}`).join('\n');
        await reply({ text: header + list, mentions: participants });
      }
    });

    this.register('hidetag', {
      category: 'admin', groupOnly: true, adminOnly: true,
      description: 'Envía un mensaje mencionando ocultamente a todos', usage: '<mensaje>',
      execute: async ({ groupMeta, argText, reply }) => {
        const participants = groupMeta.participants.map((p) => p.id);
        await reply({ text: argText || '📢 Atención grupo.', mentions: participants });
      }
    });

    this.register('groupinfo', {
      category: 'admin', groupOnly: true,
      description: 'Muestra la información y protecciones del grupo',
      execute: async ({ groupMeta, remoteJid, reply }) => {
        const g = this.db.ensureGroup(remoteJid, groupMeta.subject);
        await reply(this.groupManager.formatGroupInfo(groupMeta, g));
      }
    });

    this.register('admins', {
      category: 'admin', groupOnly: true,
      description: 'Lista los administradores del grupo',
      execute: async ({ groupMeta, reply }) => {
        const admins = groupMeta.participants.filter((p) => p.admin === 'admin' || p.admin === 'superadmin');
        const mentions = admins.map((a) => a.id);
        const list = admins.map((a) => `• @${jidToNumber(a.id)} ${a.admin === 'superadmin' ? '(Owner)' : ''}`).join('\n');
        await reply({ text: `👑 *Administradores (${admins.length}):*\n${list}`, mentions });
      }
    });

    this.register('poll', {
      category: 'admin', groupOnly: true,
      description: 'Crea una encuesta en WhatsApp', usage: 'Pregunta | Opción 1 | Opción 2',
      execute: async ({ sock, remoteJid, argText, reply }) => {
        const parts = argText.split('|').map((p) => p.trim()).filter(Boolean);
        if (parts.length < 3) {
          return reply('Uso: *!poll Pregunta | Opción 1 | Opción 2 [| Opción 3...]*');
        }
        const [name, ...values] = parts;
        await sock.sendMessage(remoteJid, {
          poll: { name, values: values.slice(0, 12), selectableCount: 1 }
        });
      }
    });

    // ================= PROTECCIÓN =================
    const makeToggleCmd = (field, label) => ({
      category: 'protection', groupOnly: true, adminOnly: true,
      description: `Activa o desactiva ${label}`, usage: 'on/off',
      execute: async ({ remoteJid, args, senderJid, reply }) => {
        const mode = (args[0] || '').toLowerCase();
        if (!['on', 'off'].includes(mode)) return reply(`Uso: *!${label.toLowerCase().replace(/\s+/g, '')} on/off*`);
        const enabled = mode === 'on';
        this.db.updateGroup(remoteJid, { [field]: enabled });
        this.db.logEvent('protection_toggle', { actorJid: senderJid, groupJid: remoteJid, details: `${field}=${enabled}` });
        await reply(`🛡️ *${label}* ahora está *${enabled ? 'ACTIVADO ✅' : 'DESACTIVADO ❌'}*`);
      }
    });

    this.register('antilink', makeToggleCmd('antilink', 'Antilink'));
    this.register('antispam', makeToggleCmd('antispam', 'Antispam'));
    this.register('antiflood', makeToggleCmd('antiflood', 'Antiflood'));
    this.register('filter', makeToggleCmd('filter_enabled', 'Filtro de palabras'));
    this.register('antiinvite', makeToggleCmd('anti_invite', 'Anti-invitaciones'));
    this.register('welcome', makeToggleCmd('welcome_enabled', 'Bienvenidas'));
    this.register('goodbye', makeToggleCmd('goodbye_enabled', 'Despedidas'));

    // ================= MULTIMEDIA =================
    this.register('sticker', {
      category: 'media',
      description: 'Convierte imagen o video corto en sticker',
      execute: async ({ sock, msg, reply }) => {
        const { buffer, type } = await this._downloadTargetMedia(sock, msg);
        if (!['imageMessage', 'videoMessage'].includes(type)) {
          return reply('⚠️ Responde o envía una imagen o video corto (máx 6s).');
        }
        const webp = await mediaToStickerWebp(buffer, { isVideo: type === 'videoMessage' });
        await reply({ sticker: webp });
      }
    });

    this.register('toimg', {
      category: 'media',
      description: 'Convierte un sticker a imagen PNG',
      execute: async ({ sock, msg, reply }) => {
        const { buffer, type } = await this._downloadTargetMedia(sock, msg);
        if (type !== 'stickerMessage') return reply('⚠️ Responde a un sticker.');
        const png = await stickerToPng(buffer);
        await reply({ image: png, caption: '✅ Sticker convertido por KIRA_BOT' });
      }
    });

    this.register('tourl', {
      category: 'media',
      description: 'Sube un archivo multimedia y devuelve su enlace',
      execute: async ({ sock, msg, reply }) => {
        const { buffer, type } = await this._downloadTargetMedia(sock, msg);
        const extMap = { imageMessage: 'jpg', videoMessage: 'mp4', stickerMessage: 'webp', audioMessage: 'mp3', documentMessage: 'bin' };
        const url = await this.apiManager.uploadToCatbox(buffer, `kira_${Date.now()}.${extMap[type] || 'bin'}`);
        await reply(`🔗 *Archivo subido (Catbox):*\n${url}`);
      }
    });

    this.register('tomp3', {
      category: 'media',
      description: 'Extrae audio MP3 de un video o audio',
      execute: async ({ sock, msg, reply }) => {
        const { buffer, type } = await this._downloadTargetMedia(sock, msg);
        if (!['videoMessage', 'audioMessage'].includes(type)) return reply('⚠️ Responde a un video o nota de voz.');
        const mp3 = await mediaToMp3(buffer, type === 'audioMessage' ? 'ogg' : 'mp4');
        await reply({ audio: mp3, mimetype: 'audio/mpeg' });
      }
    });

    this.register('compress', {
      category: 'media',
      description: 'Comprime una imagen o video',
      execute: async ({ sock, msg, reply }) => {
        const { buffer, type } = await this._downloadTargetMedia(sock, msg);
        if (!['imageMessage', 'videoMessage'].includes(type)) return reply('⚠️ Responde a una imagen o video.');
        const isVideo = type === 'videoMessage';
        const res = await compressMedia(buffer, { isVideo });
        const caption = `📉 Comprimido: ${formatBytes(res.originalSize)} → ${formatBytes(res.compressedSize)}`;
        if (isVideo) await reply({ video: res.buffer, caption });
        else await reply({ image: res.buffer, caption });
      }
    });

    this.register('translate', {
      category: 'media',
      description: 'Traduce texto a otro idioma', usage: '<idioma> <texto>',
      execute: async ({ args, argText, reply }) => {
        if (args.length < 2) return reply('Uso: *!translate <código> <texto>*\nEj: `!translate en Hola mundo`');
        const target = args[0];
        const textToTranslate = argText.slice(target.length).trim();
        const res = await translateText(textToTranslate, target, 'auto');
        await reply(
          `🌐 *Traducción (${res.sourceLang} → ${res.targetLang})*\n` +
          `${res.translated}\n\n` +
          `_Proveedor: ${res.provider}_`
        );
      }
    });

    // ================= INFORMACIÓN =================
    this.register('weather', {
      category: 'info',
      description: 'Consulta el clima actual de una ciudad', usage: '<ciudad>',
      execute: async ({ argText, reply }) => {
        if (!argText) return reply('Uso: *!weather <ciudad>*\nEj: `!weather Ciudad de México`');
        const w = await this.apiManager.getWeather(argText);
        await reply(
          `🌤️ *Clima en ${w.location}*\n` +
          `• Condición: ${w.condition}\n` +
          `• Temperatura: *${w.temperature}°C* (Sensación: ${w.feelsLike}°C)\n` +
          `• Mín / Máx: ${w.minTemp}°C / ${w.maxTemp}°C\n` +
          `• Humedad: ${w.humidity}%\n` +
          `• Viento: ${w.windSpeed} km/h\n` +
          `_Fuente: ${w.provider}_`
        );
      }
    });

    this.register('news', {
      category: 'info',
      description: 'Muestra noticias recientes', usage: '[tema]',
      execute: async ({ argText, reply }) => {
        const res = await this.apiManager.getNews(argText, this.getLanguage(), 5);
        const list = res.items.map((n, i) => `${i + 1}. *${n.title}*${n.source ? ` _(${n.source})_` : ''}\n   ${n.link}`).join('\n\n');
        await reply(`📰 *Noticias (${res.provider})*\n\n${list}`);
      }
    });

    this.register('wiki', {
      category: 'info',
      description: 'Busca un resumen en Wikipedia', usage: '<término>',
      execute: async ({ argText, reply }) => {
        if (!argText) return reply('Uso: *!wiki <término>*');
        const res = await this.apiManager.getWiki(argText, this.getLanguage());
        await reply(
          `📚 *${res.title}*\n` +
          (res.description ? `_${res.description}_\n\n` : '\n') +
          `${res.extract.slice(0, 800)}\n\n` +
          `🔗 ${res.url}\n_Fuente: ${res.provider}_`
        );
      }
    });

    this.register('currency', {
      category: 'info',
      description: 'Convierte entre divisas', usage: '<cantidad> <DE> <A>',
      execute: async ({ args, reply }) => {
        if (args.length < 3) return reply('Uso: *!currency <cantidad> <DE> <A>*\nEj: `!currency 100 USD MXN`');
        const [amount, from, to] = args;
        const r = await this.apiManager.getCurrency(amount, from, to);
        await reply(
          `💱 *Conversión de Divisas*\n` +
          `*${r.amount} ${r.from}* = *${r.result.toFixed(2)} ${r.to}*\n` +
          `Tasa: 1 ${r.from} = ${r.rate.toFixed(4)} ${r.to}\n` +
          `_Fecha: ${r.date} · Fuente: ${r.provider}_`
        );
      }
    });

    this.register('country', {
      category: 'info',
      description: 'Obtiene información detallada de un país', usage: '<país>',
      execute: async ({ argText, reply }) => {
        if (!argText) return reply('Uso: *!country <país>*\nEj: `!country Mexico`');
        const c = await this.apiManager.getCountry(argText);
        await reply(
          `${c.flag || '🌍'} *${c.name}* (${c.officialName})\n` +
          `• Capital: ${c.capital}\n` +
          `• Región: ${c.region}\n` +
          `• Población: ${c.population ? c.population.toLocaleString('es-MX') : 'N/A'}\n` +
          `• Área: ${c.area ? c.area.toLocaleString('es-MX') + ' km²' : 'N/A'}\n` +
          `• Idiomas: ${c.languages.join(', ') || 'N/A'}\n` +
          `• Moneda: ${c.currencies.join(', ') || 'N/A'}\n` +
          `_Fuente: ${c.provider}_`
        );
      }
    });

    this.register('technology', {
      category: 'info',
      description: 'Últimas noticias y artículos de tecnología', usage: '[tema]',
      execute: async ({ argText, reply }) => {
        const res = await this.apiManager.getTechnology(argText, 5);
        const list = res.items.map((a, i) => `${i + 1}. *${a.title}* (${a.points} pts)\n   ${a.url}`).join('\n\n');
        await reply(`💻 *Tecnología (${res.provider})*\n\n${list}`);
      }
    });

    // ================= INTELIGENCIA ARTIFICIAL =================
    const makeAiCmd = (forcedProvider, desc) => ({
      category: 'ai',
      description: desc,
      usage: '<pregunta>',
      execute: async ({ argText, remoteJid, reply }) => {
        if (!argText) return reply(`Uso: *!${forcedProvider || 'ai'} <tu pregunta>*`);
        const res = await this.ai.ask(argText, { chatJid: remoteJid, provider: forcedProvider || null });
        await reply(`🤖 *${res.providerName}* _(${res.model})_\n\n${res.reply}`);
      }
    });

    this.register('ai', makeAiCmd(null, 'Consulta al proveedor de IA activo'));
    this.register('ask', makeAiCmd(null, 'Hace una pregunta a la IA con memoria'));
    this.register('gemini', makeAiCmd('gemini', 'Consulta directamente a Google Gemini'));
    this.register('groq', makeAiCmd('groq', 'Consulta directamente a Groq Cloud'));
    this.register('openrouter', makeAiCmd('openrouter', 'Consulta directamente a OpenRouter'));
  }
}
