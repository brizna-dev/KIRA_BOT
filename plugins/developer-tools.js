export default {
  id: 'developer-tools',
  name: 'Developer Tools',
  version: '1.0.0',
  author: 'BRIZNA-DEV',
  description: 'Search MDN Web Docs and npm packages directly from WhatsApp.',
  defaultEnabled: true,
  commands: {
    mdn: {
      description: 'Busca en la documentación de MDN Web Docs',
      usage: '<consulta>',
      execute: async ({ argText, reply, ctx }) => {
        if (!argText) return reply('Uso: *!mdn <término>*');
        const res = await ctx.apiManager.searchDocs(argText, 4);
        if (!res.items.length) return reply('Sin resultados en MDN.');
        const text = res.items.map((d, i) => `${i + 1}. *${d.title}*\n   ${d.url}`).join('\n\n');
        await reply(`📘 *MDN Web Docs*\n\n${text}`);
      }
    }
  }
};
