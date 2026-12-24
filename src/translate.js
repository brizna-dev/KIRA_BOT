import { fetchWithTimeout } from './utils.js';
import { logger } from './logger.js';

const SUPPORTED_LANGS = new Set([
  'auto', 'en', 'es', 'fr', 'de', 'pt', 'it', 'ja', 'ko', 'zh', 'zh-CN', 'ru', 'ar', 'hi', 'nl', 'tr', 'pl', 'sv'
]);

export function normalizeLangCode(code, fallback = 'es') {
  if (!code) return fallback;
  const clean = String(code).trim();
  const lower = clean.toLowerCase();
  if (lower === 'zh-cn') return 'zh-CN';
  if (SUPPORTED_LANGS.has(lower)) return lower;
  if (/^[a-z]{2}(-[a-z]{2})?$/i.test(clean)) return lower;
  return fallback;
}

/**
 * Translate text using free public endpoints with automatic fallback.
 * Primary: Google Translate GTX endpoint
 * Fallback: MyMemory Translation API
 */
export async function translateText(text, targetLang = 'es', sourceLang = 'auto') {
  const input = String(text || '').trim();
  if (!input) throw new Error('Text to translate cannot be empty.');

  const tl = normalizeLangCode(targetLang, 'es');
  const sl = normalizeLangCode(sourceLang, 'auto');
  const errors = [];

  // Primary: Google Translate public GTX
  try {
    const url = `https://translate.googleapis.com/translate_a/single?client=gtx&sl=${encodeURIComponent(sl)}&tl=${encodeURIComponent(tl)}&dt=t&q=${encodeURIComponent(input)}`;
    const res = await fetchWithTimeout(url, {}, 9000);
    if (res.ok) {
      const data = await res.json();
      const translated = Array.isArray(data?.[0])
        ? data[0].map((segment) => segment?.[0] || '').join('')
        : '';
      const detectedLang = data?.[2] || sl;
      if (translated) {
        return {
          provider: 'Google Translate (GTX)',
          sourceLang: detectedLang,
          targetLang: tl,
          original: input,
          translated
        };
      }
    }
    errors.push(`GTX HTTP ${res.status}`);
  } catch (err) {
    errors.push(`GTX: ${err.message}`);
  }

  // Fallback: MyMemory (requires explicit source lang; default to 'en' if auto)
  try {
    const mmSource = sl === 'auto' ? 'en' : sl;
    const url = `https://api.mymemory.translated.net/get?q=${encodeURIComponent(input)}&langpair=${encodeURIComponent(mmSource)}|${encodeURIComponent(tl)}`;
    const res = await fetchWithTimeout(url, {}, 9000);
    if (res.ok) {
      const data = await res.json();
      const translated = data?.responseData?.translatedText;
      if (translated) {
        return {
          provider: 'MyMemory',
          sourceLang: mmSource,
          targetLang: tl,
          original: input,
          translated
        };
      }
    }
    errors.push(`MyMemory HTTP ${res.status}`);
  } catch (err) {
    errors.push(`MyMemory: ${err.message}`);
  }

  logger.warn('translate', `All translation providers failed: ${errors.join('; ')}`);
  throw new Error(`Translation failed (${errors.join(' | ')})`);
}
