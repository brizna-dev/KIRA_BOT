import fs from 'node:fs';
import path from 'node:path';
import {
  INTEGRATIONS_DIR,
  fetchWithTimeout,
  isValidExternalUrl,
  parseRssItems
} from './utils.js';
import { logger } from './logger.js';

export class ApiManager {
  constructor({ db, vault, catalogPath } = {}) {
    this.db = db;
    this.vault = vault;
    this.catalogPath = catalogPath || path.join(INTEGRATIONS_DIR, 'catalog.json');
    this.catalog = { version: '1.0.0', integrations: [] };
    this.healthCache = new Map();
  }

  loadCatalog() {
    if (!fs.existsSync(this.catalogPath)) {
      this.catalog = { version: '1.0.0', integrations: [] };
      return this.catalog;
    }
    const raw = fs.readFileSync(this.catalogPath, 'utf8');
    this.catalog = JSON.parse(raw);

    if (this.db) {
      const existingMap = new Map(this.db.getApiIntegrations().map((i) => [i.id, i]));
      for (const item of this.catalog.integrations || []) {
        const prev = existingMap.get(item.id);
        this.db.upsertApiIntegration({
          ...item,
          enabled: prev ? prev.enabled : true,
          status: prev ? prev.status : (item.auth_type === 'api_key' && !this.hasKey(item.env_key) ? 'needs_key' : 'unknown'),
          last_latency_ms: prev ? prev.last_latency_ms : null,
          last_checked_at: prev ? prev.last_checked_at : null,
          last_error: prev ? prev.last_error : ''
        });
      }
    }
    return this.catalog;
  }

  saveCatalog() {
    this.catalog.updatedAt = new Date().toISOString();
    fs.writeFileSync(this.catalogPath, JSON.stringify(this.catalog, null, 2), 'utf8');
  }

  hasKey(envKey) {
    if (!envKey) return false;
    return this.vault ? this.vault.has(envKey) : Boolean(process.env[envKey]);
  }

  getKey(envKey) {
    if (!envKey) return '';
    return this.vault ? this.vault.get(envKey) : (process.env[envKey] || '');
  }

  listIntegrations() {
    const dbRows = this.db ? this.db.getApiIntegrations() : [];
    const byId = new Map((this.catalog.integrations || []).map((c) => [c.id, c]));
    return dbRows.map((row) => {
      const def = byId.get(row.id) || {};
      const keyConfigured = row.env_key ? this.hasKey(row.env_key) : false;
      let effectiveStatus = row.status;
      if (row.auth_type === 'api_key' && !keyConfigured && effectiveStatus === 'unknown') {
        effectiveStatus = 'needs_key';
      }
      return {
        ...row,
        testUrl: def.testUrl || '',
        keyConfigured,
        status: effectiveStatus
      };
    });
  }

  getIntegration(id) {
    return this.listIntegrations().find((i) => i.id === id) || null;
  }

  setEnabled(id, enabled) {
    if (this.db) this.db.setApiEnabled(id, enabled);
    logger.info('api-manager', `Integration ${id} ${enabled ? 'enabled' : 'disabled'}`);
    return this.getIntegration(id);
  }

  async testIntegration(id) {
    const def = (this.catalog.integrations || []).find((i) => i.id === id);
    if (!def) {
      return { ok: false, id, status: 'not_found', error: `Unknown integration: ${id}` };
    }

    if (def.auth_type === 'api_key' && !this.hasKey(def.env_key)) {
      const res = {
        ok: false,
        id,
        status: 'needs_key',
        latencyMs: null,
        error: `Missing API key (${def.env_key}). Register at: ${def.signup_url}`,
        signupUrl: def.signup_url
      };
      this.db?.updateApiHealth(id, { status: 'needs_key', error: res.error });
      return res;
    }

    const targetUrl = def.testUrl || def.endpoint;
    if (!isValidExternalUrl(targetUrl)) {
      return { ok: false, id, status: 'error', error: 'Blocked or invalid external URL' };
    }

    const start = Date.now();
    try {
      const headers = {};
      if (def.auth_type === 'api_key') {
        const key = this.getKey(def.env_key);
        if (id === 'gemini') {
          const url = `${def.endpoint}/models?key=${encodeURIComponent(key)}`;
          const r = await fetchWithTimeout(url, {}, 9000);
          return this._finalizeHealth(id, r, Date.now() - start, true);
        }
        if (id === 'groq' || id === 'openrouter' || id === 'openai') {
          const r = await fetchWithTimeout(`${def.endpoint}/models`, {
            headers: { Authorization: `Bearer ${key}` }
          }, 9000);
          return this._finalizeHealth(id, r, Date.now() - start, true);
        }
        if (id === 'brave-search') {
          const r = await fetchWithTimeout(`${def.endpoint}?q=test&count=1`, {
            headers: { 'X-Subscription-Token': key }
          }, 9000);
          return this._finalizeHealth(id, r, Date.now() - start, true);
        }
        if (id === 'giphy') {
          const r = await fetchWithTimeout(`${def.endpoint}?api_key=${encodeURIComponent(key)}&q=cat&limit=1`, {}, 9000);
          return this._finalizeHealth(id, r, Date.now() - start, true);
        }
        if (id === 'newsapi') {
          const r = await fetchWithTimeout(`${def.endpoint}?country=us&pageSize=1`, {
            headers: { 'X-Api-Key': key }
          }, 9000);
          return this._finalizeHealth(id, r, Date.now() - start, true);
        }
      }

      const response = await fetchWithTimeout(targetUrl, { headers }, 9000);
      return await this._finalizeHealth(id, response, Date.now() - start, Boolean(def.metadata?.expectsJson));
    } catch (err) {
      const latencyMs = Date.now() - start;
      const msg = err.name === 'AbortError' ? 'Request timeout (9s)' : err.message;
      this.db?.updateApiHealth(id, { status: 'down', latencyMs, error: msg });
      logger.warn('api-manager', `Health check failed for ${id}: ${msg}`);
      return { ok: false, id, status: 'down', latencyMs, error: msg };
    }
  }

  async _finalizeHealth(id, response, latencyMs, expectsJson) {
    const httpStatus = response.status;
    if (httpStatus === 429) {
      const error = 'HTTP 429 Rate limited';
      this.db?.updateApiHealth(id, { status: 'rate_limited', latencyMs, error });
      return { ok: false, id, status: 'rate_limited', httpStatus, latencyMs, error };
    }
    if (httpStatus === 401 || httpStatus === 403) {
      const error = `HTTP ${httpStatus} Authentication/access rejected`;
      this.db?.updateApiHealth(id, { status: 'auth_error', latencyMs, error });
      return { ok: false, id, status: 'auth_error', httpStatus, latencyMs, error };
    }
    if (!response.ok) {
      const error = `HTTP ${httpStatus}`;
      this.db?.updateApiHealth(id, { status: 'down', latencyMs, error });
      return { ok: false, id, status: 'down', httpStatus, latencyMs, error };
    }

    if (expectsJson) {
      const text = await response.text();
      try {
        const parsed = JSON.parse(text);
        if (parsed && parsed.success === false && parsed.errors?.[0]?.code?.includes('deprecated')) {
          const error = parsed.errors[0].message || 'Endpoint deprecated';
          this.db?.updateApiHealth(id, { status: 'deprecated', latencyMs, error });
          return { ok: false, id, status: 'deprecated', httpStatus, latencyMs, error };
        }
      } catch {
        const error = 'Invalid JSON response';
        this.db?.updateApiHealth(id, { status: 'degraded', latencyMs, error });
        return { ok: false, id, status: 'degraded', httpStatus, latencyMs, error };
      }
    }

    this.db?.updateApiHealth(id, { status: 'online', latencyMs, error: '' });
    this.healthCache.set(id, { status: 'online', latencyMs, checkedAt: Date.now() });
    return { ok: true, id, status: 'online', httpStatus, latencyMs, error: '' };
  }

  async testAll({ onlyKeyless = false } = {}) {
    const results = [];
    for (const item of this.catalog.integrations || []) {
      if (onlyKeyless && item.auth_type !== 'none') continue;
      const r = await this.testIntegration(item.id);
      results.push(r);
    }
    const online = results.filter((r) => r.ok).length;
    logger.info('api-manager', `API health scan complete: ${online}/${results.length} online`);
    return results;
  }

  _recordCall() {
    this.db?.incrementStat('api_calls', 1);
    this.db?.recordHourlyMetric('api_calls', 1);
  }

  _isEnabled(id) {
    const rec = this.getIntegration(id);
    return rec ? rec.enabled : true;
  }

  // =============================================
  // Live API Service Methods (with auto-fallback)
  // =============================================

  async getWeather(city) {
    if (!this._isEnabled('open-meteo')) throw new Error('Open-Meteo integration is disabled.');
    this._recordCall();

    const geoUrl = `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(city)}&count=1&language=es&format=json`;
    const geoRes = await fetchWithTimeout(geoUrl, {}, 9000);
    if (!geoRes.ok) throw new Error(`Geocoding failed (HTTP ${geoRes.status})`);
    const geo = await geoRes.json();
    const place = geo.results?.[0];
    if (!place) throw new Error(`Location not found: ${city}`);

    const wxUrl = `https://api.open-meteo.com/v1/forecast?latitude=${place.latitude}&longitude=${place.longitude}&current=temperature_2m,relative_humidity_2m,apparent_temperature,wind_speed_10m,weather_code&daily=temperature_2m_max,temperature_2m_min&timezone=auto&forecast_days=1`;
    const wxRes = await fetchWithTimeout(wxUrl, {}, 9000);
    if (!wxRes.ok) throw new Error(`Weather API failed (HTTP ${wxRes.status})`);
    const wx = await wxRes.json();

    const wmoDescriptions = {
      0: 'Clear sky', 1: 'Mainly clear', 2: 'Partly cloudy', 3: 'Overcast',
      45: 'Fog', 48: 'Rime fog', 51: 'Light drizzle', 53: 'Drizzle', 55: 'Heavy drizzle',
      61: 'Slight rain', 63: 'Moderate rain', 65: 'Heavy rain',
      71: 'Slight snow', 73: 'Moderate snow', 75: 'Heavy snow',
      80: 'Rain showers', 81: 'Moderate showers', 82: 'Violent showers',
      95: 'Thunderstorm', 96: 'Thunderstorm w/ hail', 99: 'Heavy thunderstorm'
    };

    const cur = wx.current || {};
    return {
      provider: 'Open-Meteo',
      location: `${place.name}${place.admin1 ? ', ' + place.admin1 : ''}, ${place.country || place.country_code || ''}`,
      latitude: place.latitude,
      longitude: place.longitude,
      temperature: cur.temperature_2m,
      feelsLike: cur.apparent_temperature,
      humidity: cur.relative_humidity_2m,
      windSpeed: cur.wind_speed_10m,
      condition: wmoDescriptions[cur.weather_code] || `Code ${cur.weather_code}`,
      minTemp: wx.daily?.temperature_2m_min?.[0],
      maxTemp: wx.daily?.temperature_2m_max?.[0]
    };
  }

  async getCountry(query) {
    this._recordCall();
    const errors = [];

    if (this._isEnabled('api-countries')) {
      try {
        const res = await fetchWithTimeout(`https://www.apicountries.com/name/${encodeURIComponent(query)}`, {}, 9000);
        if (res.ok) {
          const data = await res.json();
          const c = Array.isArray(data) ? data[0] : data;
          if (c && c.name) {
            return {
              provider: 'APICountries',
              name: c.name,
              officialName: c.nativeName || c.name,
              capital: c.capital || 'N/A',
              region: `${c.region || ''}${c.subregion ? ' / ' + c.subregion : ''}`,
              population: Number(c.population) || 0,
              area: Number(c.area) || 0,
              currencies: (c.currencies || []).map((x) => `${x.name} (${x.code}${x.symbol ? ' ' + x.symbol : ''})`),
              languages: (c.languages || []).map((x) => x.name),
              flag: c.flag || '',
              callingCodes: c.callingCodes || []
            };
          }
        }
        errors.push(`APICountries HTTP ${res.status}`);
      } catch (err) {
        errors.push(`APICountries: ${err.message}`);
      }
    }

    if (this._isEnabled('world-countries-cdn')) {
      try {
        const res = await fetchWithTimeout('https://cdn.jsdelivr.net/npm/world-countries@5/countries.json', {}, 12000);
        if (res.ok) {
          const list = await res.json();
          const q = query.toLowerCase();
          const match = list.find(
            (c) => c.name?.common?.toLowerCase() === q || c.name?.official?.toLowerCase().includes(q) || c.cca2?.toLowerCase() === q
          ) || list.find((c) => c.name?.common?.toLowerCase().includes(q));
          if (match) {
            return {
              provider: 'World Countries CDN',
              name: match.name?.common,
              officialName: match.name?.official,
              capital: (match.capital || []).join(', ') || 'N/A',
              region: `${match.region || ''}${match.subregion ? ' / ' + match.subregion : ''}`,
              population: 0,
              area: Number(match.area) || 0,
              currencies: Object.entries(match.currencies || {}).map(([k, v]) => `${v.name} (${k} ${v.symbol || ''})`),
              languages: Object.values(match.languages || {}),
              flag: match.flag || '',
              callingCodes: []
            };
          }
        }
      } catch (err) {
        errors.push(`WorldCountries CDN: ${err.message}`);
      }
    }

    throw new Error(`Country not found (${query}). ${errors.join('; ')}`);
  }

  async getWiki(query, lang = 'es') {
    this._recordCall();
    const cleanLang = /^[a-z]{2}$/i.test(lang) ? lang.toLowerCase() : 'es';
    const order = cleanLang === 'en' ? ['en', 'es'] : [cleanLang, 'en'];

    for (const l of order) {
      const searchUrl = `https://${l}.wikipedia.org/w/api.php?action=opensearch&search=${encodeURIComponent(query)}&limit=1&namespace=0&format=json`;
      const sRes = await fetchWithTimeout(searchUrl, {}, 9000);
      if (!sRes.ok) continue;
      const sData = await sRes.json();
      const title = sData?.[1]?.[0] || query;

      const sumUrl = `https://${l}.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(title.replace(/ /g, '_'))}`;
      const sumRes = await fetchWithTimeout(sumUrl, {}, 9000);
      if (sumRes.ok) {
        const data = await sumRes.json();
        if (data.extract) {
          return {
            provider: `Wikipedia (${l.toUpperCase()})`,
            title: data.title,
            description: data.description || '',
            extract: data.extract,
            url: data.content_urls?.desktop?.page || `https://${l}.wikipedia.org/wiki/${encodeURIComponent(title)}`
          };
        }
      }
    }
    throw new Error(`No Wikipedia article found for "${query}".`);
  }

  async getCurrency(amount = 1, from = 'USD', to = 'MXN') {
    this._recordCall();
    const base = from.toUpperCase();
    const target = to.toUpperCase();
    const num = Number(amount);
    if (!Number.isFinite(num) || num <= 0) throw new Error('Invalid amount.');

    const providers = [
      {
        id: 'frankfurter',
        name: 'Frankfurter (ECB)',
        url: `https://api.frankfurter.dev/v1/latest?base=${encodeURIComponent(base)}&symbols=${encodeURIComponent(target)}`,
        extract: (d) => ({ rate: d.rates?.[target], date: d.date })
      },
      {
        id: 'open-er-api',
        name: 'Open Exchange Rate API',
        url: `https://open.er-api.com/v6/latest/${encodeURIComponent(base)}`,
        extract: (d) => ({ rate: d.rates?.[target], date: d.time_last_update_utc })
      },
      {
        id: 'exchangerate-v4',
        name: 'ExchangeRate-API v4',
        url: `https://api.exchangerate-api.com/v4/latest/${encodeURIComponent(base)}`,
        extract: (d) => ({ rate: d.rates?.[target], date: d.date })
      }
    ];

    for (const p of providers) {
      if (!this._isEnabled(p.id)) continue;
      try {
        const res = await fetchWithTimeout(p.url, {}, 8000);
        if (!res.ok) continue;
        const json = await res.json();
        const { rate, date } = p.extract(json);
        if (rate) {
          return {
            provider: p.name,
            amount: num,
            from: base,
            to: target,
            rate,
            result: num * rate,
            date: date || new Date().toISOString().slice(0, 10)
          };
        }
      } catch {
        // Auto-fallback to next provider
      }
    }
    throw new Error(`Could not convert ${base} -> ${target}. Check currency codes.`);
  }

  async getNews(query = '', lang = 'es', limit = 5) {
    this._recordCall();

    if (this.hasKey('NEWS_API_KEY') && this._isEnabled('newsapi')) {
      try {
        const key = this.getKey('NEWS_API_KEY');
        const url = query
          ? `https://newsapi.org/v2/everything?q=${encodeURIComponent(query)}&pageSize=${limit}&language=${lang}`
          : `https://newsapi.org/v2/top-headlines?country=${lang === 'es' ? 'mx' : 'us'}&pageSize=${limit}`;
        const res = await fetchWithTimeout(url, { headers: { 'X-Api-Key': key } }, 9000);
        if (res.ok) {
          const json = await res.json();
          if (json.articles?.length) {
            return {
              provider: 'NewsAPI',
              items: json.articles.slice(0, limit).map((a) => ({
                title: a.title,
                link: a.url,
                source: a.source?.name || '',
                pubDate: a.publishedAt
              }))
            };
          }
        }
      } catch {
        // Fall through to free RSS
      }
    }

    if (this._isEnabled('google-news-rss')) {
      try {
        const hl = lang === 'es' ? 'es-419' : 'en-US';
        const gl = lang === 'es' ? 'MX' : 'US';
        const ceid = lang === 'es' ? 'MX:es-419' : 'US:en';
        const url = query
          ? `https://news.google.com/rss/search?q=${encodeURIComponent(query)}&hl=${hl}&gl=${gl}&ceid=${ceid}`
          : `https://news.google.com/rss?hl=${hl}&gl=${gl}&ceid=${ceid}`;
        const res = await fetchWithTimeout(url, {}, 9000);
        if (res.ok) {
          const xml = await res.text();
          const items = parseRssItems(xml, limit);
          if (items.length) {
            return { provider: 'Google News RSS', items };
          }
        }
      } catch {
        // Fall through to Spaceflight News
      }
    }

    const sfRes = await fetchWithTimeout(`https://api.spaceflightnewsapi.net/v4/articles/?limit=${limit}`, {}, 9000);
    if (!sfRes.ok) throw new Error('All news providers unavailable');
    const sf = await sfRes.json();
    return {
      provider: 'Spaceflight News API',
      items: (sf.results || []).map((a) => ({
        title: a.title,
        link: a.url,
        source: a.news_site,
        pubDate: a.published_at
      }))
    };
  }

  async getTechnology(query = '', limit = 5) {
    this._recordCall();

    if (this._isEnabled('hn-algolia')) {
      try {
        const url = query
          ? `https://hn.algolia.com/api/v1/search?query=${encodeURIComponent(query)}&tags=story&hitsPerPage=${limit}`
          : `https://hn.algolia.com/api/v1/search?tags=front_page&hitsPerPage=${limit}`;
        const res = await fetchWithTimeout(url, {}, 9000);
        if (res.ok) {
          const data = await res.json();
          const items = (data.hits || []).map((h) => ({
            title: h.title,
            url: h.url || `https://news.ycombinator.com/item?id=${h.objectID}`,
            points: h.points || 0,
            author: h.author || ''
          }));
          if (items.length) return { provider: 'Hacker News (Algolia)', items };
        }
      } catch {
        // Fallback to DEV.to
      }
    }

    const devUrl = query
      ? `https://dev.to/api/articles?tag=${encodeURIComponent(query.toLowerCase())}&per_page=${limit}`
      : `https://dev.to/api/articles?per_page=${limit}`;
    const res = await fetchWithTimeout(devUrl, {}, 9000);
    if (!res.ok) throw new Error('Technology feeds unavailable');
    const list = await res.json();
    return {
      provider: 'DEV.to API',
      items: list.slice(0, limit).map((a) => ({
        title: a.title,
        url: a.url,
        points: a.positive_reactions_count || 0,
        author: a.user?.name || ''
      }))
    };
  }

  async searchDocs(query, limit = 5) {
    this._recordCall();
    const res = await fetchWithTimeout(`https://developer.mozilla.org/api/v1/search?q=${encodeURIComponent(query)}&size=${limit}`, {}, 9000);
    if (!res.ok) throw new Error(`MDN Docs search failed (HTTP ${res.status})`);
    const data = await res.json();
    return {
      provider: 'MDN Web Docs',
      items: (data.documents || []).map((d) => ({
        title: d.title,
        summary: d.summary,
        url: `https://developer.mozilla.org${d.mdn_url}`
      }))
    };
  }

  async uploadToCatbox(buffer, filename = 'file.bin') {
    if (!this._isEnabled('catbox')) throw new Error('Catbox upload integration is disabled.');
    this._recordCall();
    const form = new FormData();
    form.append('reqtype', 'fileupload');
    form.append('fileToUpload', new Blob([buffer]), filename);
    const res = await fetchWithTimeout('https://catbox.moe/user/api.php', {
      method: 'POST',
      body: form
    }, 20_000);
    if (!res.ok) throw new Error(`Upload failed (HTTP ${res.status})`);
    const url = (await res.text()).trim();
    if (!url.startsWith('https://')) throw new Error(`Unexpected upload response: ${url.slice(0, 100)}`);
    return url;
  }

  async getRandomImage(kind = 'cat') {
    this._recordCall();
    if (kind === 'neko' && this._isEnabled('nekos-best')) {
      const res = await fetchWithTimeout('https://nekos.best/api/v2/neko', {}, 9000);
      if (res.ok) {
        const data = await res.json();
        return { provider: 'nekos.best', url: data.results?.[0]?.url };
      }
    }
    const res = await fetchWithTimeout('https://cataas.com/cat?json=true', {}, 9000);
    if (!res.ok) throw new Error('Image API unavailable');
    const data = await res.json();
    return { provider: 'CATAAS', url: data.url?.startsWith('http') ? data.url : `https://cataas.com${data.url || '/cat'}` };
  }
}
