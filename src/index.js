import 'dotenv/config';
import { loadDefaultConfig, SecretVault } from './utils.js';
import { logger } from './logger.js';
import { KiraDatabase } from './database.js';
import { ApiManager } from './api-manager.js';
import { ApiDiscoveryEngine } from './api-discovery.js';
import { AIManager } from './ai.js';
import { ModerationEngine } from './moderation.js';
import { GroupManager } from './group.js';
import { CommandRouter } from './commands.js';
import { WhatsAppConnection } from './connection.js';
import { DashboardServer } from './dashboard.js';

async function main() {
  const startTime = Date.now();
  const config = loadDefaultConfig();
  logger.configure({ logDir: config.storage?.logDir, level: process.env.LOG_LEVEL || 'info' });

  logger.info('system', 'Booting KIRA_BOT v1.0.0 by BRIZNA-DEV...');

  const db = new KiraDatabase(process.env.DB_PATH || config.storage?.dbPath);
  await db.init();

  const vault = new SecretVault();
  const apiManager = new ApiManager({ db, vault, catalogPath: config.storage?.apiCatalogPath });
  apiManager.loadCatalog();

  const discoveryEngine = new ApiDiscoveryEngine({ apiManager, db });
  const ai = new AIManager({ db, vault, config: config.ai });
  const moderation = new ModerationEngine({ db, config: config.moderation });
  const groupManager = new GroupManager({ db, config: config.moderation });
  const router = new CommandRouter({
    db,
    ai,
    apiManager,
    groupManager,
    moderation,
    config,
    botStartTime: startTime
  });
  await router.loadPlugins();

  const connection = new WhatsAppConnection({ config: config.connection, db });

  // Wire WhatsApp events to Group Manager & Command Router
  connection.on('messages.upsert', async ({ messages, type }) => {
    if (type !== 'notify' && type !== 'append') return;
    const sock = connection.getSocket();
    if (!sock) return;
    for (const msg of messages || []) {
      try {
        await router.handleMessage(sock, msg);
      } catch (err) {
        logger.error('system', `Message handler error: ${err.message}`);
      }
    }
  });

  connection.on('group-participants.update', async (update) => {
    const sock = connection.getSocket();
    if (!sock) return;
    await groupManager.handleParticipantUpdate(sock, update);
  });

  // Start Web Dashboard Control Center
  let dashboard = null;
  const dashEnabled = (process.env.DASHBOARD_ENABLED ?? String(config.dashboard?.enabled ?? true)) !== 'false';
  if (dashEnabled) {
    dashboard = new DashboardServer({
      db,
      vault,
      connection,
      apiManager,
      discoveryEngine,
      ai,
      router,
      config,
      botStartTime: startTime
    });
    await dashboard.start();
  }

  // Run non-blocking initial API health check in background
  discoveryEngine.runDiscovery().catch((err) => {
    logger.warn('api-discovery', `Initial background scan failed: ${err.message}`);
  });

  // Connect to WhatsApp using Pairing Code (no QR required)
  await connection.connect({ pairingPhone: process.env.WHATSAPP_NUMBER || '' });

  // Periodic housekeeping (memory trackers & DB flush)
  const cleanupTimer = setInterval(() => {
    moderation.cleanupTrackers();
    db.save(false);
  }, 5 * 60_000);
  if (cleanupTimer.unref) cleanupTimer.unref();

  const shutdown = async (signal) => {
    logger.info('system', `Received ${signal} — shutting down KIRA_BOT cleanly...`);
    clearInterval(cleanupTimer);
    await connection.disconnect();
    if (dashboard) await dashboard.close();
    db.close();
    process.exit(0);
  };

  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('unhandledRejection', (reason) => {
    logger.error('system', 'Unhandled promise rejection', reason instanceof Error ? reason : String(reason));
  });
}

main().catch((err) => {
  logger.fatal('system', 'Fatal startup error', err);
  process.exit(1);
});
