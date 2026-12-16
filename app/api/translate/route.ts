import { createHash } from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import { observeUpstream } from '@/lib/metrics/upstream';
import { rejectCrossOriginRequest } from '@/lib/security/same-origin';
import { readFileEnv } from "@/lib/read-file-env";
import { getStalwartCredentials } from '@/lib/stalwart/credentials';
import { isNoThirdPartyTrafficOn, thirdPartyRefusal } from '@/lib/admin/third-party-mode';
import { notAuthenticated } from '@/lib/api/responses';
import { readJsonBody } from '@/lib/api/json-body';
import { loggableError } from '@/lib/oauth/answer-summary';
import { getStore } from '@/lib/shared-store';
import { baseLanguage as baseLang, detectLanguage } from '@/lib/language-detect';

// The translation service of this server. The host's api.translate (the
// `translate` plugin permission) calls it without naming a provider; the
// server picks the one the administrator set up. Older Translate plugins
// still POST { text, target, source, provider } through api.http.post with
// "/api/translate" in their apiPostPaths; their provider choice counts only
// while TRANSLATION_PROVIDER is unset.
//
// Providers:
//   - "libretranslate": the admin's own server at LIBRETRANSLATE_URL (with
//     LIBRETRANSLATE_API_KEY or LIBRETRANSLATE_API_KEY_FILE when it needs
//     one). Detects the source language itself.
//   - "mymemory": the public MyMemory API. Its langpair needs a source
//     language, so "auto" is detected locally first. Refused while the
//     no-third-party mode is on.
//
// TRANSLATION_PROVIDER = libretranslate | mymemory | off fixes the choice.
// Unset: LibreTranslate when LIBRETRANSLATE_URL is set, else MyMemory.
//
// GET answers which provider a request would use and its languages, so the
// plugin can say "ask your administrator" before the user tries.
//
// Every call counts against a per-user limit (TRANSLATE_LIMITS), shared by
// all instances through the shared store.

export const runtime = 'nodejs';

const MAX_CHARS = 5000;
// Long bodies are split into ~480-char chunks for MyMemory and translated
// sequentially, so allow enough headroom for ~10 round-trips.
const TIMEOUT_MS = 25000;

/** Calls per user: a burst limit and an hourly one. */
export const TRANSLATE_LIMITS = [
  { name: 'minute', max: 30, windowMs: 60_000 },
  { name: 'hour', max: 300, windowMs: 60 * 60_000 },
] as const;

type Provider = 'mymemory' | 'libretranslate';

interface TranslateBody {
  text?: unknown;
  target?: unknown;
  source?: unknown;
  provider?: unknown;
}

interface TranslateResult {
  translatedText: string;
  detectedSource?: string;
}

/** The languages MyMemory takes (a subset; the ones the app ships in and the larger others). */
const MYMEMORY_LANGUAGES = [
  'ar', 'bg', 'ca', 'cs', 'da', 'de', 'el', 'en', 'es', 'et', 'fa', 'fi', 'fr', 'he', 'hi', 'hr', 'hu', 'id', 'it',
  'ja', 'ko', 'lt', 'lv', 'mn', 'nb', 'nl', 'nn', 'pl', 'pt', 'ro', 'ru', 'sk', 'sl', 'sr', 'sv', 'th', 'tr', 'uk', 'vi', 'zh',
];

/**
 * The provider the administrator fixed with TRANSLATION_PROVIDER: 'off', a
 * provider, or null when it is unset (or names nothing known).
 */
function fixedProvider(): Provider | 'off' | null {
  const value = (process.env.TRANSLATION_PROVIDER ?? '').trim().toLowerCase();
  if (value === 'off' || value === 'none') return 'off';
  if (value === 'libretranslate' || value === 'mymemory') return value;
  return null;
}

/** Which provider a request uses: the admin's choice, else the old plugin's, else the default. */
function providerFor(asked: unknown): Provider | null {
  const fixed = fixedProvider();
  if (fixed === 'off') return null;
  if (fixed) return fixed;
  if (asked === 'libretranslate' || asked === 'mymemory') return asked;
  return process.env.LIBRETRANSLATE_URL ? 'libretranslate' : 'mymemory';
}

function notConfigured(): NextResponse {
  return NextResponse.json(
    { error: 'No translation service is set up on this server. Ask your administrator.', code: 'not_configured' },
    { status: 503, headers: { 'Cache-Control': 'no-store' } },
  );
}

/** A counter key for the user, hashed so the name doesn't sit in the store. */
function userKey(username: string): string {
  return createHash('sha256').update(username).digest('base64url').slice(0, 32);
}

/** Counts the call; false when the user is over a limit. An unreachable store lets it through. */
async function withinUserLimit(username: string): Promise<{ ok: boolean; retryAfterMs: number }> {
  const key = userKey(username);
  try {
    const result = await getStore().counters.reserve(
      TRANSLATE_LIMITS.map((l) => ({ key: `translate:user:${l.name}:${key}`, max: l.max, windowMs: l.windowMs })),
    );
    return { ok: result.ok, retryAfterMs: result.retryAfterMs };
  } catch {
    return { ok: true, retryAfterMs: 0 };
  }
}

// ─── Chunking ─────────────────────────────────────────────────
//
// MyMemory's free endpoint caps each request's `q` at 500 characters and
// silently returns only the translated prefix beyond that — which is why long
// emails came back truncated ("…about Sel…"). We split the text into
// line-aware chunks under the limit, translate each, then rejoin so the whole
// body is covered.

const MYMEMORY_CHUNK = 480;

function chunkText(text: string, max: number): string[] {
  const chunks: string[] = [];
  let cur = '';
  const flush = () => {
    if (cur) {
      chunks.push(cur);
      cur = '';
    }
  };
  for (const line of text.split('\n')) {
    if (line.length > max) {
      flush();
      // A single over-long line (e.g. a long URL list): split on words, and
      // hard-cut any word that is itself longer than the limit.
      let seg = '';
      for (const word of line.split(' ')) {
        const piece = seg ? seg + ' ' + word : word;
        if (piece.length > max) {
          if (seg) {
            chunks.push(seg);
            seg = '';
          }
          if (word.length > max) {
            for (let i = 0; i < word.length; i += max) chunks.push(word.slice(i, i + max));
          } else {
            seg = word;
          }
        } else {
          seg = piece;
        }
      }
      if (seg) chunks.push(seg);
      continue;
    }
    if (cur && cur.length + 1 + line.length > max) flush();
    cur = cur ? cur + '\n' + line : line;
  }
  flush();
  return chunks;
}

// ─── Providers ────────────────────────────────────────────────

async function mymemoryRequest(
  q: string,
  langpair: string,
  signal: AbortSignal,
): Promise<string> {
  const url = new URL('https://api.mymemory.translated.net/get');
  url.searchParams.set('q', q);
  url.searchParams.set('langpair', langpair);

  const res = await observeUpstream('translate', () => fetch(url.toString(), {
    signal,
    headers: { 'User-Agent': 'Bulwark-Webmail-Translate (+https://bulwarkmail.org)' },
  }));
  const data = (await res.json().catch(() => null)) as
    | { responseStatus?: number | string; responseData?: { translatedText?: string }; responseDetails?: string }
    | null;
  if (!res.ok || !data) {
    throw new Error(`MyMemory returned ${res.status}`);
  }
  const status = Number(data.responseStatus);
  if (status && status !== 200) {
    throw new Error(data.responseDetails || `MyMemory error ${status}`);
  }
  const translatedText = data.responseData?.translatedText || '';
  if (!translatedText) {
    throw new Error('MyMemory returned no translation');
  }
  return translatedText;
}

async function translateMyMemory(
  text: string,
  source: string,
  target: string,
  signal: AbortSignal,
): Promise<TranslateResult> {
  const detected = source === 'auto' || !source ? (detectLanguage(text) ?? 'en') : baseLang(source);
  const tgt = baseLang(target);
  // Nothing to do if already in the target language; the plugin skips display.
  if (detected === tgt) {
    return { translatedText: text, detectedSource: detected };
  }
  const langpair = `${detected}|${tgt}`;
  const chunks = chunkText(text, MYMEMORY_CHUNK);
  // Sequential to stay friendly to MyMemory's free-tier rate limits; emails are
  // usually one or two chunks.
  const translated: string[] = [];
  for (const chunk of chunks) {
    translated.push(await mymemoryRequest(chunk, langpair, signal));
  }
  return { translatedText: translated.join('\n'), detectedSource: detected };
}

async function translateLibre(
  text: string,
  source: string,
  target: string,
  signal: AbortSignal,
): Promise<TranslateResult> {
  const endpoint = process.env.LIBRETRANSLATE_URL;
  if (!endpoint) {
    throw new Error('LibreTranslate is not configured on this server');
  }
  const apiKey =
    process.env.LIBRETRANSLATE_API_KEY ||
    readFileEnv(process.env.LIBRETRANSLATE_API_KEY_FILE);
  const url = endpoint.replace(/\/+$/, '') + '/translate';
  const res = await observeUpstream('translate', () => fetch(url, {
    method: 'POST',
    signal,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      q: text,
      source: source || 'auto',
      target: baseLang(target),
      format: 'text',
      ...(apiKey ? { api_key: apiKey } : {}),
    }),
  }));
  const data = (await res.json().catch(() => null)) as
    | { translatedText?: string; detectedLanguage?: { language?: string }; error?: string }
    | null;
  if (!res.ok || !data) {
    throw new Error(data?.error || `LibreTranslate returned ${res.status}`);
  }
  if (!data.translatedText) {
    throw new Error(data.error || 'LibreTranslate returned no translation');
  }
  return {
    translatedText: data.translatedText,
    detectedSource: data.detectedLanguage?.language || (source !== 'auto' ? baseLang(source) : undefined),
  };
}

// ─── LibreTranslate's languages ──────────────────────────────

const LANGUAGES_TTL_MS = 60 * 60_000;
let libreLanguages: { at: number; endpoint: string; codes: string[] } | null = null;

async function libreLanguageCodes(): Promise<string[]> {
  const endpoint = (process.env.LIBRETRANSLATE_URL ?? '').replace(/\/+$/, '');
  if (!endpoint) return [];
  if (libreLanguages && libreLanguages.endpoint === endpoint && Date.now() - libreLanguages.at < LANGUAGES_TTL_MS) {
    return libreLanguages.codes;
  }
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 5000);
  try {
    const res = await observeUpstream('translate', () => fetch(`${endpoint}/languages`, { signal: controller.signal }));
    const data = (await res.json().catch(() => null)) as Array<{ code?: unknown }> | null;
    const codes = res.ok && Array.isArray(data)
      ? data.map((l) => (typeof l?.code === 'string' ? l.code : '')).filter(Boolean)
      : [];
    if (codes.length) libreLanguages = { at: Date.now(), endpoint, codes };
    return codes;
  } catch {
    return [];
  } finally {
    clearTimeout(timeout);
  }
}

/** Forget the cached LibreTranslate languages (tests). */
export function resetTranslateLanguageCache(): void {
  libreLanguages = null;
}

// ─── Route ────────────────────────────────────────────────────

/**
 * Which provider this server translates with for a caller that names none
 * (api.translate), and its languages. `provider` is null when there is none:
 * TRANSLATION_PROVIDER=off, LibreTranslate chosen without its URL, or only
 * MyMemory while the no-third-party mode is on.
 */
export async function GET(request: NextRequest) {
  const crossOrigin = rejectCrossOriginRequest(request);
  if (crossOrigin) return crossOrigin;
  const creds = await getStalwartCredentials(request);
  if (!creds) return notAuthenticated();
  const headers = { 'Cache-Control': 'no-store' };
  const provider = providerFor(undefined);
  if (provider === 'libretranslate' && process.env.LIBRETRANSLATE_URL) {
    return NextResponse.json({ provider, languages: await libreLanguageCodes() }, { headers });
  }
  if (provider === 'mymemory' && !(await isNoThirdPartyTrafficOn())) {
    return NextResponse.json({ provider, languages: MYMEMORY_LANGUAGES }, { headers });
  }
  return NextResponse.json({ provider: null, languages: [] }, { headers });
}

export async function POST(request: NextRequest) {
  // CSRF gate (GHSA-9mvj-98f5-9q6g): this handler acts with the caller's
  // session cookie, which SameSite=Lax still sends from a same-site page.
  const crossOrigin = rejectCrossOriginRequest(request);
  if (crossOrigin) return crossOrigin;
  // Same session gate as the other authenticated API routes: nothing but a
  // signed-in user's page may relay requests through this deployment to
  // the backends. (#903)
  const creds = await getStalwartCredentials(request);
  if (!creds) return notAuthenticated();

  const body: TranslateBody = await readJsonBody(request);
  if (body === undefined) return NextResponse.json({ error: 'Invalid request body' }, { status: 400 });

  const text = typeof body.text === 'string' ? body.text.trim() : '';
  const target = typeof body.target === 'string' && body.target.trim() ? body.target.trim() : 'en';
  const source = typeof body.source === 'string' && body.source.trim() ? body.source.trim() : 'auto';
  const provider = providerFor(body.provider);
  if (!provider) return notConfigured();
  if (provider === 'libretranslate' && !process.env.LIBRETRANSLATE_URL) return notConfigured();
  // MyMemory is a public service; the admin's own LibreTranslate is not (#903).
  if (provider === 'mymemory' && await isNoThirdPartyTrafficOn()) {
    return thirdPartyRefusal('Translation through MyMemory');
  }

  if (!text) {
    return NextResponse.json({ error: 'No text to translate', code: 'empty' }, { status: 400 });
  }
  if (text.length > MAX_CHARS) {
    return NextResponse.json(
      { error: `Text exceeds the ${MAX_CHARS}-character limit`, code: 'too_long' },
      { status: 413 },
    );
  }

  const limit = await withinUserLimit(creds.username || creds.authHeader);
  if (!limit.ok) {
    return NextResponse.json(
      { error: 'Too many translations; try again in a moment', code: 'rate_limited', retryAfterMs: limit.retryAfterMs },
      { status: 429, headers: { 'Retry-After': String(Math.max(1, Math.ceil(limit.retryAfterMs / 1000))) } },
    );
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const result =
      provider === 'libretranslate'
        ? await translateLibre(text, source, target, controller.signal)
        : await translateMyMemory(text, source, target, controller.signal);
    return NextResponse.json({ ...result, provider }, { status: 200 });
  } catch (error: unknown) {
    if (error instanceof Error && error.name === 'AbortError') {
      return NextResponse.json({ error: 'Translation timed out', code: 'timeout' }, { status: 504 });
    }
    // A parser's message would quote the provider's answer.
    const message = error instanceof Error ? loggableError(error) : 'Translation failed';
    return NextResponse.json({ error: message, code: 'failed' }, { status: 502 });
  } finally {
    clearTimeout(timeout);
  }
}
