import { fetchWithTimeout, RateLimiter } from './utils.js';
import { logger } from './logger.js';

export const AI_PROVIDER_META = {
  gemini: {
    id: 'gemini',
    name: 'Google Gemini',
    envKey: 'GEMINI_API_KEY',
    signupUrl: 'https://aistudio.google.com/apikey',
    defaultModel: 'gemini-2.5-flash',
    defaultBaseUrl: 'https://generativelanguage.googleapis.com/v1beta',
    models: ['gemini-2.5-flash', 'gemini-2.5-pro', 'gemini-2.0-flash']
  },
  groq: {
    id: 'groq',
    name: 'Groq Cloud',
    envKey: 'GROQ_API_KEY',
    signupUrl: 'https://console.groq.com/keys',
    defaultModel: 'llama-3.3-70b-versatile',
    defaultBaseUrl: 'https://api.groq.com/openai/v1',
    models: ['llama-3.3-70b-versatile', 'llama-3.1-8b-instant', 'mixtral-8x7b-32768', 'gemma2-9b-it']
  },
  openrouter: {
    id: 'openrouter',
    name: 'OpenRouter',
    envKey: 'OPENROUTER_API_KEY',
    signupUrl: 'https://openrouter.ai/keys',
    defaultModel: 'meta-llama/llama-3.3-70b-instruct:free',
    defaultBaseUrl: 'https://openrouter.ai/api/v1',
    models: [
      'meta-llama/llama-3.3-70b-instruct:free',
      'google/gemini-2.0-flash-exp:free',
      'deepseek/deepseek-chat:free',
      'openai/gpt-4o-mini'
    ]
  },
  openai: {
    id: 'openai',
    name: 'OpenAI-Compatible',
    envKey: 'OPENAI_API_KEY',
    signupUrl: 'https://platform.openai.com/api-keys',
    defaultModel: 'gpt-4o-mini',
    defaultBaseUrl: 'https://api.openai.com/v1',
    models: ['gpt-4o-mini', 'gpt-4o', 'gpt-4.1-mini']
  }
};

export class AIManager {
  constructor({ db, vault, config = {} } = {}) {
    this.db = db;
    this.vault = vault;
    this.config = config;
    const rpm = Number(config.maxRequestsPerMinute) || 20;
    this.rateLimiter = new RateLimiter(rpm, 60_000);
    this.maxHistory = Number(config.maxHistoryPerChat) || 12;
  }

  getActiveProvider() {
    return this.db?.getSetting('ai.defaultProvider', this.config.defaultProvider || 'gemini') || 'gemini';
  }

  getSystemPrompt() {
    return (
      this.db?.getSetting('ai.systemPrompt', null) ||
      this.config.systemPrompt ||
      'You are KIRA_BOT, a helpful WhatsApp AI assistant by BRIZNA-DEV.'
    );
  }

  getProviderModel(providerId) {
    const meta = AI_PROVIDER_META[providerId];
    if (!meta) return '';
    return (
      this.db?.getSetting(`ai.model.${providerId}`, null) ||
      process.env[`${providerId.toUpperCase()}_MODEL`] ||
      this.config.providers?.[providerId]?.model ||
      meta.defaultModel
    );
  }

  getProviderBaseUrl(providerId) {
    const meta = AI_PROVIDER_META[providerId];
    if (!meta) return '';
    return (
      this.db?.getSetting(`ai.baseUrl.${providerId}`, null) ||
      (providerId === 'openai' ? process.env.OPENAI_BASE_URL : null) ||
      this.config.providers?.[providerId]?.baseUrl ||
      meta.defaultBaseUrl
    ).replace(/\/+$/, '');
  }

  getApiKey(providerId) {
    const meta = AI_PROVIDER_META[providerId];
    if (!meta) return '';
    return this.vault ? this.vault.get(meta.envKey) : (process.env[meta.envKey] || '');
  }

  getStatus() {
    const active = this.getActiveProvider();
    const providers = Object.values(AI_PROVIDER_META).map((meta) => {
      const configured = Boolean(this.getApiKey(meta.id));
      return {
        id: meta.id,
        name: meta.name,
        envKey: meta.envKey,
        signupUrl: meta.signupUrl,
        model: this.getProviderModel(meta.id),
        baseUrl: this.getProviderBaseUrl(meta.id),
        availableModels: meta.models,
        configured,
        active: meta.id === active
      };
    });
    return {
      activeProvider: active,
      systemPrompt: this.getSystemPrompt(),
      fallbackOrder: this.config.fallbackOrder || ['gemini', 'groq', 'openrouter', 'openai'],
      providers
    };
  }

  updateSettings({ defaultProvider, systemPrompt, models, baseUrls } = {}) {
    if (defaultProvider && AI_PROVIDER_META[defaultProvider]) {
      this.db?.setSetting('ai.defaultProvider', defaultProvider);
    }
    if (typeof systemPrompt === 'string' && systemPrompt.trim()) {
      this.db?.setSetting('ai.systemPrompt', systemPrompt.trim().slice(0, 1500));
    }
    if (models && typeof models === 'object') {
      for (const [p, m] of Object.entries(models)) {
        if (AI_PROVIDER_META[p] && typeof m === 'string' && m.trim()) {
          this.db?.setSetting(`ai.model.${p}`, m.trim());
        }
      }
    }
    if (baseUrls && typeof baseUrls === 'object') {
      for (const [p, url] of Object.entries(baseUrls)) {
        if (AI_PROVIDER_META[p] && typeof url === 'string' && /^https?:\/\//i.test(url.trim())) {
          this.db?.setSetting(`ai.baseUrl.${p}`, url.trim().replace(/\/+$/, ''));
        }
      }
    }
    return this.getStatus();
  }

  async ask(prompt, { chatJid = 'global', provider = null, saveHistory = true } = {}) {
    const cleanPrompt = String(prompt || '').trim();
    if (!cleanPrompt) throw new Error('Prompt cannot be empty.');

    const rate = this.rateLimiter.allow(chatJid);
    if (!rate.allowed) {
      const secs = Math.ceil(rate.retryAfterMs / 1000);
      throw new Error(`AI rate limit reached. Try again in ${secs}s.`);
    }

    const fallbackList = this.config.fallbackOrder || ['gemini', 'groq', 'openrouter', 'openai'];
    const order = provider
      ? [provider, ...fallbackList.filter((p) => p !== provider)]
      : [this.getActiveProvider(), ...fallbackList.filter((p) => p !== this.getActiveProvider())];

    const configuredOrder = order.filter((p) => Boolean(this.getApiKey(p)));
    if (configuredOrder.length === 0) {
      const links = Object.values(AI_PROVIDER_META)
        .map((m) => `• ${m.name} (${m.envKey}): ${m.signupUrl}`)
        .join('\n');
      throw new Error(
        `No AI API keys are configured yet. Add a key in the Dashboard (AI Settings) or .env:\n${links}`
      );
    }

    const history = saveHistory && this.db ? this.db.getAiHistory(chatJid, this.maxHistory) : [];
    const errors = [];

    for (const providerId of configuredOrder) {
      try {
        const answer = await this._callProvider(providerId, cleanPrompt, history);
        if (saveHistory && this.db) {
          this.db.appendAiMessage(chatJid, providerId, 'user', cleanPrompt, this.maxHistory);
          this.db.appendAiMessage(chatJid, providerId, 'assistant', answer, this.maxHistory);
        }
        this.db?.incrementStat('ai_requests', 1);
        this.db?.recordHourlyMetric('ai_requests', 1);
        return {
          provider: providerId,
          providerName: AI_PROVIDER_META[providerId].name,
          model: this.getProviderModel(providerId),
          reply: answer
        };
      } catch (err) {
        errors.push(`${AI_PROVIDER_META[providerId].name}: ${err.message}`);
        logger.warn('ai', `Provider ${providerId} failed, trying fallback: ${err.message}`);
      }
    }

    throw new Error(`All configured AI providers failed:\n${errors.join('\n')}`);
  }

  async testProvider(providerId) {
    if (!AI_PROVIDER_META[providerId]) {
      return { ok: false, provider: providerId, error: 'Unknown AI provider' };
    }
    const key = this.getApiKey(providerId);
    if (!key) {
      return {
        ok: false,
        provider: providerId,
        status: 'needs_key',
        error: `Missing ${AI_PROVIDER_META[providerId].envKey}`,
        signupUrl: AI_PROVIDER_META[providerId].signupUrl
      };
    }
    const start = Date.now();
    try {
      const reply = await this._callProvider(providerId, 'Reply with exactly: KIRA_OK', []);
      return {
        ok: true,
        provider: providerId,
        model: this.getProviderModel(providerId),
        latencyMs: Date.now() - start,
        sample: reply.slice(0, 80)
      };
    } catch (err) {
      return {
        ok: false,
        provider: providerId,
        model: this.getProviderModel(providerId),
        latencyMs: Date.now() - start,
        error: err.message
      };
    }
  }

  async _callProvider(providerId, prompt, history) {
    const key = this.getApiKey(providerId);
    const model = this.getProviderModel(providerId);
    const baseUrl = this.getProviderBaseUrl(providerId);
    const systemPrompt = this.getSystemPrompt();

    if (providerId === 'gemini') {
      const url = `${baseUrl}/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(key)}`;
      const contents = [
        ...history.map((m) => ({
          role: m.role === 'assistant' ? 'model' : 'user',
          parts: [{ text: m.content }]
        })),
        { role: 'user', parts: [{ text: prompt }] }
      ];
      const res = await fetchWithTimeout(
        url,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            systemInstruction: { parts: [{ text: systemPrompt }] },
            contents,
            generationConfig: { temperature: 0.7, maxOutputTokens: 1024 }
          })
        },
        25_000
      );
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data?.error?.message || `HTTP ${res.status}`);
      }
      const text = data?.candidates?.[0]?.content?.parts?.map((p) => p.text || '').join('').trim();
      if (!text) throw new Error('Empty response from Gemini');
      return text;
    }

    // OpenAI-compatible protocol (Groq, OpenRouter, OpenAI, Ollama/vLLM/etc.)
    const messages = [
      { role: 'system', content: systemPrompt },
      ...history.map((m) => ({
        role: m.role === 'assistant' ? 'assistant' : 'user',
        content: m.content
      })),
      { role: 'user', content: prompt }
    ];
    const headers = {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${key}`
    };
    if (providerId === 'openrouter') {
      headers['HTTP-Referer'] = 'https://github.com/brizna-dev/KIRA_BOT';
      headers['X-Title'] = 'KIRA_BOT';
    }
    const res = await fetchWithTimeout(
      `${baseUrl}/chat/completions`,
      {
        method: 'POST',
        headers,
        body: JSON.stringify({ model, messages, temperature: 0.7, max_tokens: 1024 })
      },
      25_000
    );
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(data?.error?.message || `HTTP ${res.status}`);
    }
    const text = data?.choices?.[0]?.message?.content?.trim();
    if (!text) throw new Error(`Empty response from ${providerId}`);
    return text;
  }
}
