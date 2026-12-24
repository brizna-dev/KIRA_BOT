# KIRA_BOT Verified API Catalog

Generated and verified live on **2026-12-24** by the **Autonomous API Discovery Engine** (`npm run test:apis`).

No API keys are invented or embedded in this repository. Optional keyed providers expose their official registration links and are configured securely via `.env` or the Control Center Dashboard (AES-256-GCM encrypted at rest).

## Free / Keyless APIs (Live-Tested)

| ID | Service | Category | Provider | Status | Latency | Notes / Fallback |
| --- | --- | --- | --- | --- | --- | --- |
| `open-meteo` | Open-Meteo Weather | Information | Open-Meteo | `online` | 73 ms | Paired with Open-Meteo Geocoding API |
| `api-countries` | API Countries | Information | APICountries | `online` | 158 ms | Auto-selected over deprecated `restcountries.com/v3.1` |
| `world-countries-cdn` | World Countries Dataset | Information | jsDelivr / mledoze | `online` | 184 ms | Static JSON fallback for countries |
| `wikipedia-rest` | Wikipedia REST API (EN) | Information | Wikimedia Foundation | `online` | 23 ms | Falls back to ES/EN automatically |
| `wikipedia-es` | Wikipedia REST API (ES) | Information | Wikimedia Foundation | `online` | 89 ms | Spanish summary endpoint |
| `frankfurter` | Frankfurter Exchange Rates | Information | Frankfurter / ECB | `online` | 22 ms | Primary currency provider |
| `open-er-api` | Open Exchange Rate API | Information | ExchangeRate-API | `online` | 315 ms | Fallback currency provider |
| `exchangerate-v4` | ExchangeRate-API v4 | Information | ExchangeRate-API | `online` | 364 ms | Secondary fallback currency provider |
| `google-translate-gtx` | Google Translate (GTX) | Translation | Google Translate Public | `online` | 35 ms | Primary translator |
| `mymemory` | MyMemory Translation | Translation | Translated | `rate_limited` | 467 ms | HTTP 429 on shared IP; fallback behind GTX |
| `google-news-rss` | Google News RSS | News | Google News | `online` | 23 ms | Primary keyless news feed |
| `spaceflight-news` | Spaceflight News v4 | News | Spaceflight News API | `online` | 218 ms | Open JSON news fallback |
| `hackernews-firebase` | Hacker News API | Search | Y Combinator | `online` | 47 ms | Top stories feed |
| `hn-algolia` | HN Algolia Search | Search | Algolia / HN | `online` | 227 ms | Primary `!technology` provider |
| `devto` | DEV.to Articles API | Search | Forem / DEV | `online` | 95 ms | Fallback tech news feed |
| `mdn-search` | MDN Web Docs Search | Search | Mozilla | `online` | 14 ms | Used by `!mdn` plugin |
| `npm-registry` | npm Registry Search | Search | npm / GitHub | `online` | 392 ms | Package metadata discovery |
| `github-search` | GitHub REST API | Search | GitHub | `online` | 181 ms | 60 req/hr unauthenticated |
| `dictionaryapi` | Free Dictionary API | Information | DictionaryAPI | `online` | 43 ms | Open English dictionary |
| `cataas` | CATAAS Images | Media | CATAAS | `online` | 394 ms | Used by `!cat` plugin |
| `nekos-best` | Nekos Best Media & GIF | Media | nekos.best | `online` | 258 ms | Free image/GIF fallback |
| `catbox` | Catbox File Host | Media | Catbox.moe | `online` | 249 ms | Used by `!tourl` |

## Optional Keyed APIs (User Credentials Required)

| ID | Service | Category | Env Variable | Status | Official Registration Link |
| --- | --- | --- | --- | --- | --- |
| `gemini` | Google Gemini AI | AI | `GEMINI_API_KEY` | `needs_key` | https://aistudio.google.com/apikey |
| `groq` | Groq Cloud AI | AI | `GROQ_API_KEY` | `needs_key` | https://console.groq.com/keys |
| `openrouter` | OpenRouter AI | AI | `OPENROUTER_API_KEY` | `needs_key` | https://openrouter.ai/keys |
| `openai` | OpenAI-Compatible AI | AI | `OPENAI_API_KEY` | `needs_key` | https://platform.openai.com/api-keys |
| `giphy` | GIPHY GIF Search | Media | `GIPHY_API_KEY` | `needs_key` | https://developers.giphy.com/ |
| `newsapi` | NewsAPI Headlines | News | `NEWS_API_KEY` | `needs_key` | https://newsapi.org/register |
| `brave-search` | Brave Web Search | Search | `BRAVE_SEARCH_API_KEY` | `needs_key` | https://brave.com/search/api/ |

## Live Deprecation Alert Detected

- **REST Countries v3.1** (`https://restcountries.com/v3.1/name/mexico`): returned deprecation response pointing to v5 migration. KIRA_BOT's Discovery Engine automatically routes `!country` to **APICountries** (`online`, 158 ms) with **World Countries CDN** as fallback.
