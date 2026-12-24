# Contributing to KIRA_BOT

Thank you for contributing to **KIRA_BOT** by **BRIZNA-DEV**!

## How to Contribute

1. Fork the repository: `https://github.com/brizna-dev/KIRA_BOT`
2. Create a feature branch: `git checkout -b feat/your-feature`
3. Install dependencies: `npm install`
4. Make your changes following clean, modular ESM JavaScript standards.
5. Verify syntax and run tests:
   ```bash
   npm run check
   npm test
   ```
6. Commit with a clear message and open a Pull Request against `main`.

## Adding Plugins

Place your module inside `plugins/` exporting a default object with:

```js
export default {
  id: 'my-plugin',
  name: 'My Plugin',
  version: '1.0.0',
  author: 'Your Name',
  description: 'Short description of your plugin.',
  defaultEnabled: true,
  commands: {
    hello: {
      description: 'Replies with a greeting',
      execute: async ({ reply }) => reply('Hello from my plugin!')
    }
  }
};
```

## Security Guidelines

- Never commit `.env`, `sessions/`, `data/*.sqlite`, or API keys.
- Use `execFile` rather than shell-interpolated `exec` for external binaries.
- Validate external URLs using `isValidExternalUrl()` from `src/utils.js`.
- Never add remote code execution or unverified dynamic package installs.
