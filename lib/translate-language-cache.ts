// The languages the LibreTranslate server named last, kept for a while so
// /api/translate doesn't ask on every call. Lives outside the route module:
// a route may only export its handlers and options.

export interface LibreLanguages {
  at: number;
  endpoint: string;
  codes: string[];
}

let cached: LibreLanguages | null = null;

export function cachedLibreLanguages(): LibreLanguages | null {
  return cached;
}

export function cacheLibreLanguages(value: LibreLanguages): void {
  cached = value;
}

/** Forget the cached LibreTranslate languages (tests). */
export function resetTranslateLanguageCache(): void {
  cached = null;
}
