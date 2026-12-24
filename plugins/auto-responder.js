export default {
  id: 'auto-responder',
  name: 'Smart Greeting & Utilities',
  version: '1.0.0',
  author: 'BRIZNA-DEV',
  description: 'Quick utility commands for time, dice roll, and API health status.',
  defaultEnabled: true,
  commands: {
    apistatus: {
      description: 'Muestra el estado real de las integraciones API',
      execute: async ({ reply, ctx }) => {
        const apis = ctx.apiManager.listIntegrations();
        const online = apis.filter((a) => a.status === 'online');
        const needsKey = apis.filter((a) => a.status === 'needs_key');
        const down = apis.filter((a) => ['down', 'rate_limited', 'deprecated', 'auth_error'].includes(a.status));
        const lines = [
          `🔌 *Estado de APIs KIRA_BOT*`,
          `• Online: *${online.length}*`,
          `• Requieren clave: *${needsKey.length}*`,
          `• Degradadas / caídas: *${down.length}*`,
          `• Total registradas: *${apis.length}*`
        ];
        if (online.length) {
          lines.push('', '✅ *Activas:* ' + online.slice(0, 8).map((a) => a.name).join(', '));
        }
        await reply(lines.join('\n'));
      }
    }
  }
};
