// A small language guess from text, without sending it anywhere. Used by the
// plugin API (api.translate.detect, EmailReadView.detectedLanguage), so a plugin can tell
// a message in the reader's own language from a foreign one before anything
// leaves the browser.
//
// Non-Latin scripts are decided by Unicode range; Latin-script languages are
// scored by stop-word frequency. Good enough to pick a language pair and to
// skip text already in the target language; not a general detector.

const SCRIPT_RANGES: ReadonlyArray<[RegExp, string]> = [
  [/[぀-ヿ]/, 'ja'], // Hiragana / Katakana
  [/[가-힯]/, 'ko'], // Hangul
  [/[一-鿿]/, 'zh'], // CJK ideographs (after JP/KR checks)
  [/[Ѐ-ӿ]/, 'ru'], // Cyrillic (ru vs uk refined below)
  [/[Ͱ-Ͽ]/, 'el'], // Greek
  [/[؀-ۿ]/, 'ar'], // Arabic
  [/[֐-׿]/, 'he'], // Hebrew
  [/[ऀ-ॿ]/, 'hi'], // Devanagari
];

// Distinctive stop words per Latin-script language. Kept small and
// high-signal to avoid cross-language collisions.
const LATIN_STOPWORDS: Record<string, readonly string[]> = {
  en: ['the', 'and', 'you', 'that', 'with', 'for', 'this', 'have', 'are'],
  de: ['der', 'die', 'und', 'das', 'ist', 'nicht', 'mit', 'sie', 'ein', 'auch', 'ich', 'wir', 'zu', 'vom', 'für', 'bitte', 'grüße'],
  fr: ['les', 'des', 'une', 'est', 'pour', 'que', 'vous', 'dans', 'avec', 'pas'],
  es: ['que', 'los', 'una', 'por', 'con', 'para', 'como', 'pero', 'más', 'esta'],
  it: ['che', 'non', 'per', 'una', 'sono', 'con', 'come', 'questo', 'anche', 'della'],
  pt: ['que', 'não', 'uma', 'com', 'para', 'como', 'mais', 'você', 'está', 'isso'],
  nl: ['het', 'een', 'van', 'dat', 'niet', 'met', 'voor', 'aan', 'zijn', 'maar'],
  pl: ['nie', 'jest', 'się', 'ale', 'oraz', 'tego', 'jak', 'tym', 'przez', 'dla'],
  sv: ['och', 'att', 'det', 'som', 'för', 'med', 'inte', 'den', 'till', 'har', 'av', 'mig'],
  // Norwegian and Danish share the first ten; the rest tells them apart.
  no: ['og', 'det', 'som', 'for', 'med', 'ikke', 'har', 'til', 'denne', 'jeg', 'av', 'mye', 'hva', 'noe', 'noen', 'vært', 'meg', 'deg', 'vennlig', 'takk'],
  da: ['og', 'det', 'som', 'for', 'med', 'ikke', 'har', 'til', 'denne', 'jeg', 'af', 'meget', 'hvad', 'noget', 'nogle', 'været', 'mig', 'jer', 'venlig', 'bliver'],
  fi: ['että', 'olen', 'tämä', 'kanssa', 'mutta', 'sekä', 'ei', 'on', 'ja', 'jotta'],
  cs: ['není', 'jsem', 'pro', 'ale', 'jako', 'tento', 'také', 'přes', 'jsou', 'své'],
  ro: ['este', 'pentru', 'care', 'dar', 'sunt', 'această', 'mai', 'din', 'sau', 'nu'],
  hu: ['hogy', 'nem', 'egy', 'van', 'ezt', 'vagy', 'mint', 'csak', 'ezzel', 'így'],
  tr: ['bir', 'için', 'değil', 'bu', 'çok', 'daha', 'ama', 'gibi', 've', 'ile'],
};

/** The languages detectLanguage can name. */
export const DETECTABLE_LANGUAGES: readonly string[] = [
  ...new Set([...SCRIPT_RANGES.map(([, lang]) => lang), 'uk', ...Object.keys(LATIN_STOPWORDS)]),
];

/**
 * The language `text` is most likely written in (a two-letter code), or null
 * when nothing in the first 1000 characters points to one.
 */
export function detectLanguage(text: string): string | null {
  const sample = String(text ?? '').slice(0, 1000);
  for (const [range, lang] of SCRIPT_RANGES) {
    if (range.test(sample)) {
      // Ukrainian shares Cyrillic with Russian; its unique glyphs decide it.
      if (lang === 'ru' && /[єіїґ]/.test(sample)) return 'uk';
      return lang;
    }
  }

  // Lower-casing the Turkish İ leaves a dot of its own behind the i.
  const words = sample.normalize('NFC').toLowerCase().replace(/i\u0307/g, 'i').match(/[\p{L}\p{M}]+/gu) || [];
  if (words.length === 0) return null;
  const wordSet = new Set(words);
  let best: string | null = null;
  let bestScore = 0;
  for (const [lang, stops] of Object.entries(LATIN_STOPWORDS)) {
    let score = 0;
    for (const stop of stops) if (wordSet.has(stop)) score += 1;
    if (score > bestScore) {
      best = lang;
      bestScore = score;
    }
  }
  return best;
}

/** "de-CH" → "de". */
export function baseLanguage(code: string): string {
  return String(code || '').toLowerCase().split('-')[0];
}
