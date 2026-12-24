export default {
  id: 'fun-media',
  name: 'Media Fun',
  version: '1.0.0',
  author: 'BRIZNA-DEV',
  description: 'Fetch random cat and anime images from free keyless media APIs.',
  defaultEnabled: true,
  commands: {
    cat: {
      description: 'Envía una imagen aleatoria de un gato (CATAAS)',
      execute: async ({ reply, ctx }) => {
        const img = await ctx.apiManager.getRandomImage('cat');
        await reply({ image: { url: img.url }, caption: `🐱 _Fuente: ${img.provider}_` });
      }
    }
  }
};
