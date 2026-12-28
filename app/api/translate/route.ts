import { createHash } from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import { observeUpstream } from '@/lib/metrics/upstream';
import { rejectCrossOriginRequest } from '@/lib/security/same-origin';
import { readFileEnv } from "@/lib/read-file-env";
import { getLiveStalwartCredentials } from '@/lib/stalwart/credentials';
import { mayUseOrganisation } from '@/lib/auth/instance-details';
import { notAuthenticated } from '@/lib/api/responses';
import { readJsonBody } from '@/lib/api/json-body';
import { loggableError } from '@/lib/oauth/answer-summary';
import { getStore } from '@/lib/shared-store';
import { baseLanguage as baseLang } from '@/lib/language-detect';
import { cachedLibreLanguages, cacheLibreLanguages } from '@/lib/translate-language-cache';
import { noStore } from '@/lib/api/no-store';

// The translation service of this server: the administrator's own
// LibreTranslate at LIBRETRANSLATE_URL (with LIBRETRANSLATE_API_KEY or
// LIBRETRANSLATE_API_KEY_FILE when it needs one), which detects the source
// language itself. Nothing else: message text never goes to a service the
// administrator didn't set up. Without LIBRETRANSLATE_URL, or with
// TRANSLATION_PROVIDER=off, the server answers `not_configured`.
//
// The host's api.translate (the `translate` plugin permission) calls it
// without naming a provider. Older Translate plugins still POST { text,
// target, source, provider } through api.http.post with "/api/translate" in
// their apiPostPaths; the provider they name doesn't count. One that asks for
// "mymemory", the public service this route used by default before, gets the
// administrator's LibreTranslate, or `not_configured` without one.
//
// GET answers which provider a request would use and its languages, so the
// plugin can say "ask your administrator" before the user tries.
//
// Every call counts against a per-user limit (TRANSLATE_LIMITS), shared by
// all instances through the shared store.

export const runtime = 'nodejs';

const MAX_CHARS = 5000;
const TIMEOUT_MS = 25000;

/** Calls per user: a burst limit and an hourly one. */
const TRANSLATE_LIMITS = [
  { name: 'minute', max: 30, windowMs: 60_000 },
  { name: 'hour', max: 300, windowMs: 60 * 60_000 },
] as const;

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

/**
 * The provider this server translates with, or null when there is none:
 * no LIBRETRANSLATE_URL, or TRANSLATION_PROVIDER set to anything but
 * "libretranslate" ("off", or "mymemory" from before it was removed).
 */
function serverProvider(): 'libretranslate' | null {
  const value = (process.env.TRANSLATION_PROVIDER ?? '').trim().toLowerCase();
  if (value && value !== 'libretranslate') return null;
  return process.env.LIBRETRANSLATE_URL ? 'libretranslate' : null;
}

/**
 * The provider for a request: always the server's. What an old plugin names
 * ("mymemory" by default) doesn't count: with LibreTranslate set up its text
 * goes there, without it the answer is `not_configured`.
 */
function providerFor(_asked: unknown): 'libretranslate' | null {
  return serverProvider();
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

// ─── Providers ────────────────────────────────────────────────

async function translateLibre(
  text: string,
  source: string,
  target: string,
  signal: AbortSignal,
): Promise<TranslateResult> {
  const apiKey =
    process.env.LIBRETRANSLATE_API_KEY ||
    readFileEnv(process.env.LIBRETRANSLATE_API_KEY_FILE);
  // Set, or the route had answered not_configured.
  const url = process.env.LIBRETRANSLATE_URL!.replace(/\/+$/, '') + '/translate';
  const libreTarget = await libreTargetCode(target);
  const res = await observeUpstream('translate', () => fetch(url, {
    method: 'POST',
    signal,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      q: text,
      source: source || 'auto',
      target: libreTarget,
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

async function libreLanguageCodes(): Promise<string[]> {
  const endpoint = (process.env.LIBRETRANSLATE_URL ?? '').replace(/\/+$/, '');
  if (!endpoint) return [];
  const libreLanguages = cachedLibreLanguages();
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
    if (codes.length) cacheLibreLanguages({ at: Date.now(), endpoint, codes });
    return codes;
  } catch {
    return [];
  } finally {
    clearTimeout(timeout);
  }
}

/** The script a language is written in ("zh-TW" → "Hant"), or null. */
function scriptOf(code: string): string | null {
  try {
    return new Intl.Locale(code).maximize().script ?? null;
  } catch {
    return null;
  }
}

/**
 * The target as LibreTranslate lists it: "pt-BR" where it has that variant,
 * "zh-TW" as its "zh-Hant", and the bare language where it has no variants.
 */
async function libreTargetCode(target: string): Promise<string> {
  const base = baseLang(target);
  const wanted = target.toLowerCase();
  if (wanted === base) return base;
  const codes = await libreLanguageCodes();
  const listed = codes.find((code) => code.toLowerCase() === wanted);
  if (listed) return listed;
  const script = scriptOf(target);
  if (!script || script === scriptOf(base)) return base;
  return codes.find((code) => baseLang(code) === base && scriptOf(code) === script) ?? base;
}

// ─── Route ────────────────────────────────────────────────────

/**
 * Which provider this server translates with for a caller that names none
 * (api.translate), and its languages. `provider` is null when there is none.
 */
export const GET = noStore(async function GET(request: NextRequest) {
  const crossOrigin = rejectCrossOriginRequest(request);
  if (crossOrigin) return crossOrigin;
  const creds = await getLiveStalwartCredentials(request);
  if (!creds) return notAuthenticated();
  const headers = { 'Cache-Control': 'no-store' };
  const provider = (await mayUseOrganisation(request, creds)) ? providerFor(undefined) : null;
  if (provider === 'libretranslate') {
    return NextResponse.json({ provider, languages: await libreLanguageCodes() }, { headers });
  }
  return NextResponse.json({ provider: null, languages: [] }, { headers });
});

export const POST = noStore(async function POST(request: NextRequest) {
  // CSRF gate (GHSA-9mvj-98f5-9q6g): this handler acts with the caller's
  // session cookie, which SameSite=Lax still sends from a same-site page.
  const crossOrigin = rejectCrossOriginRequest(request);
  if (crossOrigin) return crossOrigin;
  // Same session gate as the other authenticated API routes: nothing but a
  // signed-in user's page may relay requests through this deployment to
  // the backends. (#903)
  const creds = await getLiveStalwartCredentials(request);
  if (!creds) return notAuthenticated();

  const body: TranslateBody = await readJsonBody(request);
  if (body === undefined) return NextResponse.json({ error: 'Invalid request body' }, { status: 400 });

  const text = typeof body.text === 'string' ? body.text.trim() : '';
  const target = typeof body.target === 'string' && body.target.trim() ? body.target.trim() : 'en';
  const source = typeof body.source === 'string' && body.source.trim() ? body.source.trim() : 'auto';
  const provider = providerFor(body.provider);
  if (!provider || !(await mayUseOrganisation(request, creds))) return notConfigured();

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
    const result = await translateLibre(text, source, target, controller.signal);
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
});
