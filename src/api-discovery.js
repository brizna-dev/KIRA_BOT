import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { fetchWithTimeout, isValidExternalUrl } from './utils.js';
import { logger } from './logger.js';
import { KiraDatabase } from './database.js';
import { ApiManager } from './api-manager.js';

/**
 * Trusted, static catalog of candidate public APIs that the Discovery Engine
 * can probe, verify, and safely adopt without executing remote code or
 * installing unverified npm packages.
 */
const VERIFIED_CANDIDATES = [
  {
    id: 'open-meteo',
    name: 'Open-Meteo Weather',
    category: 'information',
    provider: 'Open-Meteo',
    endpoint: 'https://api.open-meteo.com/v1/forecast',
    testUrl: 'https://api.open-meteo.com/v1/forecast?latitude=19.43&longitude=-99.13&current_weather=true',
    docs_url: 'https://open-meteo.com/en/docs',
    auth_type: 'none',
    expectsJson: true
  },
  {
    id: 'api-countries',
    name: 'API Countries',
    category: 'information',
    provider: 'APICountries',
    endpoint: 'https://www.apicountries.com/name/mexico',
    testUrl: 'https://www.apicountries.com/name/mexico',
    docs_url: 'https://www.apicountries.com/',
    auth_type: 'none',
    expectsJson: true
  },
  {
    id: 'frankfurter',
    name: 'Frankfurter Exchange Rates',
    category: 'information',
    provider: 'Frankfurter / ECB',
    endpoint: 'https://api.frankfurter.dev/v1/latest',
    testUrl: 'https://api.frankfurter.dev/v1/latest?base=USD&symbols=EUR,MXN',
    docs_url: 'https://frankfurter.dev/',
    auth_type: 'none',
    expectsJson: true
  },
  {
    id: 'wikipedia-rest',
    name: 'Wikipedia REST API',
    category: 'information',
    provider: 'Wikimedia Foundation',
    endpoint: 'https://en.wikipedia.org/api/rest_v1/page/summary/Node.js',
    testUrl: 'https://en.wikipedia.org/api/rest_v1/page/summary/Node.js',
    docs_url: 'https://www.mediawiki.org/wiki/API:REST_API',
    auth_type: 'none',
    expectsJson: true
  },
  {
    id: 'hn-algolia',
    name: 'Hacker News Algolia Search',
    category: 'search',
    provider: 'Algolia / HN',
    endpoint: 'https://hn.algolia.com/api/v1/search',
    testUrl: 'https://hn.algolia.com/api/v1/search?query=AI&hitsPerPage=2',
    docs_url: 'https://hn.algolia.com/api',
    auth_type: 'none',
    expectsJson: true
  },
  {
    id: 'mdn-search',
    name: 'MDN Web Docs Search',
    category: 'search',
    provider: 'Mozilla',
    endpoint: 'https://developer.mozilla.org/api/v1/search',
    testUrl: 'https://developer.mozilla.org/api/v1/search?q=fetch&size=2',
    docs_url: 'https://developer.mozilla.org/',
    auth_type: 'none',
    expectsJson: true
  },
  {
    id: 'npm-registry',
    name: 'npm Registry Search API',
    category: 'search',
    provider: 'npm / GitHub',
    endpoint: 'https://registry.npmjs.org/-/v1/search',
    testUrl: 'https://registry.npmjs.org/-/v1/search?text=baileys&size=2',
    docs_url: 'https://github.com/npm/registry/blob/main/docs/REGISTRY-API.md',
    auth_type: 'none',
    expectsJson: true
  },
  {
    id: 'dictionaryapi',
    name: 'Free Dictionary API',
    category: 'information',
    provider: 'DictionaryAPI',
    endpoint: 'https://api.dictionaryapi.dev/api/v2/entries/en',
    testUrl: 'https://api.dictionaryapi.dev/api/v2/entries/en/hello',
    docs_url: 'https://dictionaryapi.dev/',
    auth_type: 'none',
    expectsJson: true
  },
  {
    id: 'rest-countries-legacy-check',
    name: 'REST Countries v3.1 (Deprecation Monitor)',
    category: 'information',
    provider: 'REST Countries',
    endpoint: 'https://restcountries.com/v3.1/name/mexico',
    testUrl: 'https://restcountries.com/v3.1/name/mexico?fields=name',
    docs_url: 'https://restcountries.com/',
    auth_type: 'none',
    expectsJson: true,
    monitorOnly: true
  }
];

export class ApiDiscoveryEngine {
  constructor({ apiManager, db } = {}) {
    this.apiManager = apiManager;
    this.db = db;
    this.lastReport = null;
  }

  /**
   * Safely probe a candidate HTTP/HTTPS endpoint (read-only GET, SSRF-protected, no code execution).
   */
  async probeEndpoint(candidate) {
    const url = candidate.testUrl || candidate.endpoint;
    if (!isValidExternalUrl(url)) {
      return { id: candidate.id, ok: false, status: 'blocked_url', error: 'Non-public or invalid URL rejected' };
    }
    const start = Date.now();
    try {
      const res = await fetchWithTimeout(url, { method: 'GET' }, 9000);
      const latencyMs = Date.now() - start;
      const contentType = res.headers.get('content-type') || '';
      const raw = await res.text();

      let jsonValid = false;
      let deprecationNotice = '';
      if (contentType.includes('json') || candidate.expectsJson) {
        try {
          const parsed = JSON.parse(raw);
          jsonValid = true;
          if (parsed?.errors?.[0]?.code?.includes('deprecated')) {
            deprecationNotice = parsed.errors[0].message;
          }
        } catch {
          jsonValid = false;
        }
      }

      const authRequired = res.status === 401 || res.status === 403;
      const rateLimited = res.status === 429;
      const ok = res.ok && !deprecationNotice && (!candidate.expectsJson || jsonValid);

      return {
        id: candidate.id,
        name: candidate.name,
        provider: candidate.provider,
        endpoint: candidate.endpoint,
        docs_url: candidate.docs_url,
        httpStatus: res.status,
        latencyMs,
        contentType,
        jsonValid,
        authRequired,
        rateLimited,
        deprecationNotice,
        status: deprecationNotice ? 'deprecated' : rateLimited ? 'rate_limited' : authRequired ? 'auth_required' : ok ? 'online' : 'down',
        ok
      };
    } catch (err) {
      return {
        id: candidate.id,
        name: candidate.name,
        provider: candidate.provider,
        endpoint: candidate.endpoint,
        httpStatus: 0,
        latencyMs: Date.now() - start,
        status: 'unreachable',
        ok: false,
        error: err.name === 'AbortError' ? 'Timeout' : err.message
      };
    }
  }

  /**
   * Run full discovery & health verification pass over catalog and verified candidates.
   * Detects down/deprecated endpoints and logs recommended fallbacks.
   */
  async runDiscovery() {
    logger.info('api-discovery', 'Starting autonomous API discovery & verification scan...');
    const startedAt = new Date().toISOString();
    const probeResults = [];
    const alerts = [];

    for (const candidate of VERIFIED_CANDIDATES) {
      const result = await this.probeEndpoint(candidate);
      probeResults.push(result);
      if (result.deprecationNotice) {
        alerts.push({
          type: 'deprecation',
          id: result.id,
          message: `${result.name}: ${result.deprecationNotice}`
        });
      }
      if (!result.ok && !candidate.monitorOnly) {
        alerts.push({
          type: 'unavailable',
          id: result.id,
          message: `${result.name} is ${result.status} (${result.error || result.httpStatus})`
        });
      }
    }

    const catalogResults = this.apiManager ? await this.apiManager.testAll() : [];
    const degraded = catalogResults.filter((r) => !r.ok && r.status !== 'needs_key');
    const recommendations = [];

    for (const item of degraded) {
      const def = this.apiManager.getIntegration(item.id);
      if (def?.fallback_ids?.length) {
        const activeFallback = def.fallback_ids.find((fid) => {
          const match = catalogResults.find((cr) => cr.id === fid);
          return match && match.ok;
        });
        if (activeFallback) {
          recommendations.push({
            failed: item.id,
            status: item.status,
            useFallback: activeFallback
          });
        }
      }
    }

    const report = {
      startedAt,
      finishedAt: new Date().toISOString(),
      totalCatalog: catalogResults.length,
      onlineCount: catalogResults.filter((r) => r.ok).length,
      needsKeyCount: catalogResults.filter((r) => r.status === 'needs_key').length,
      rateLimitedCount: catalogResults.filter((r) => r.status === 'rate_limited').length,
      downCount: catalogResults.filter((r) => ['down', 'deprecated', 'degraded', 'auth_error'].includes(r.status)).length,
      candidateProbes: probeResults,
      alerts,
      recommendations,
      catalogResults
    };

    this.lastReport = report;
    this.db?.logEvent('api_discovery', {
      details: `${report.onlineCount}/${report.totalCatalog} online, ${report.needsKeyCount} need keys, ${alerts.length} alerts`
    });
    logger.info(
      'api-discovery',
      `Discovery complete: ${report.onlineCount}/${report.totalCatalog} online, ${report.needsKeyCount} awaiting keys, ${report.rateLimitedCount} rate-limited`
    );
    return report;
  }

  getLastReport() {
    return this.lastReport;
  }
}

// Allow running as standalone CLI: `node src/api-discovery.js --cli`
if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href && process.argv.includes('--cli')) {
  (async () => {
    const db = new KiraDatabase();
    await db.init();
    const manager = new ApiManager({ db });
    manager.loadCatalog();
    const engine = new ApiDiscoveryEngine({ apiManager: manager, db });
    const report = await engine.runDiscovery();
    console.log(JSON.stringify({
      summary: {
        total: report.totalCatalog,
        online: report.onlineCount,
        needsKey: report.needsKeyCount,
        rateLimited: report.rateLimitedCount,
        down: report.downCount
      },
      alerts: report.alerts,
      recommendations: report.recommendations
    }, null, 2));
    db.close();
  })();
}
