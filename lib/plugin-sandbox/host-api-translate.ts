// api.translate: text a plugin hands the host, translated by the translation
// service the administrator set up on this server (app/api/translate). The
// plugin never names the route, the provider or its address; the server
// picks them (TRANSLATION_PROVIDER, LIBRETRANSLATE_URL) and limits the calls
// per user. Language detection runs here, in the browser, and sends nothing.
//
//   translate.text({ text | html, to, from? })   → { text, from, to }
//   translate.languages()                        → { available, provider, languages }
//   translate.detect({ text | html })            → { language }

import type { ApiMethods } from './api-method';
import { apiFetch } from '../browser-navigation';
import { htmlToPlainText } from '../html-to-text';
import { baseLanguage, detectLanguage } from '../language-detect';
import { TranslateError, TRANSLATE_ERROR_CODES, type TranslateErrorCode } from './api-errors';
import { readObject, withinRate } from './host-api-input';

/** The server's limit, checked here first so a plugin hears why without a request. */
export const MAX_TRANSLATE_CHARS = 5000;
/** HTML handed in is cut to text first; past this much markup it is refused before parsing. */
const MAX_TRANSLATE_HTML = 200_000;
/** Calls per plugin per minute, on top of the server's per-user limit. */
const CALLS_PER_MINUTE = 30;

const LANGUAGE_TAG = /^[a-z]{2,3}(?:-[a-z0-9]{1,8})*$/i;

function readLanguage(value: unknown, method: string, field: string): string {
  if (typeof value !== 'string' || !LANGUAGE_TAG.test(value)) {
    throw new Error(`${method}: ${field} must be a language code such as "en" or "pt-BR"`);
  }
  return value;
}

/** The text of `{ text }` or `{ html }` (exactly one), HTML cut to text. */
function readSource(opts: Record<string, unknown>, method: string): string {
  const hasText = opts.text !== undefined;
  const hasHtml = opts.html !== undefined;
  if (hasText === hasHtml) throw new Error(`${method}: pass either text or html`);
  if (hasText) {
    if (typeof opts.text !== 'string') throw new Error(`${method}: text must be a string`);
    return opts.text.trim();
  }
  if (typeof opts.html !== 'string') throw new Error(`${method}: html must be a string`);
  if (opts.html.length > MAX_TRANSLATE_HTML) {
    throw new TranslateError('too_long', `${method}: html is longer than ${MAX_TRANSLATE_HTML} characters`);
  }
  return htmlToPlainText(opts.html, { paragraphSpacing: true }).trim();
}

function codeOf(value: unknown, status: number): TranslateErrorCode {
  if (typeof value === 'string' && (TRANSLATE_ERROR_CODES as readonly string[]).includes(value)) return value as TranslateErrorCode;
  // The route's refusal while the no-third-party mode is on: no service for this user.
  if (value === 'no-third-party-traffic' || status === 503) return 'not_configured';
  if (status === 429) return 'rate_limited';
  if (status === 413) return 'too_long';
  return 'failed';
}

async function translateText(pluginId: string, args: unknown[]): Promise<{ text: string; from: string | null; to: string }> {
  const method = 'translate.text';
  const opts = readObject(args[0], method, 'options', ['text', 'html', 'to', 'from']);
  const to = readLanguage(opts.to, method, 'to');
  const from = opts.from === undefined || opts.from === 'auto' ? 'auto' : readLanguage(opts.from, method, 'from');
  const text = readSource(opts, method);
  if (!text) throw new TranslateError('empty', `${method}: there is no text to translate`);
  if (text.length > MAX_TRANSLATE_CHARS) {
    throw new TranslateError('too_long', `${method}: at most ${MAX_TRANSLATE_CHARS} characters at a time`);
  }
  if (!withinRate('translate', pluginId, CALLS_PER_MINUTE)) {
    throw new TranslateError('rate_limited', `${method}: at most ${CALLS_PER_MINUTE} calls a minute`);
  }
  // No provider: the server uses the one the administrator set up.
  const res = await apiFetch('/api/translate', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ text, target: to, source: from }),
  });
  const data = (await res.json().catch(() => null)) as { translatedText?: unknown; detectedSource?: unknown; error?: unknown; code?: unknown } | null;
  if (!res.ok || !data || typeof data.translatedText !== 'string') {
    const code = codeOf(data?.code, res.status);
    throw new TranslateError(code, typeof data?.error === 'string' ? data.error : `Translation failed (HTTP ${res.status})`);
  }
  const detected = typeof data.detectedSource === 'string' && data.detectedSource ? baseLanguage(data.detectedSource) : null;
  return { text: data.translatedText, from: from === 'auto' ? detected : from, to };
}

async function translateLanguages(): Promise<{ available: boolean; provider: string | null; languages: string[] }> {
  const res = await apiFetch('/api/translate', { method: 'GET' });
  const data = (await res.json().catch(() => null)) as { provider?: unknown; languages?: unknown } | null;
  if (!res.ok || !data) return { available: false, provider: null, languages: [] };
  const provider = typeof data.provider === 'string' ? data.provider : null;
  const languages = Array.isArray(data.languages) ? data.languages.filter((l): l is string => typeof l === 'string') : [];
  return { available: provider !== null, provider, languages };
}

/** Local only: nothing leaves the browser. */
function detect(args: unknown[]): { language: string | null } {
  const method = 'translate.detect';
  const opts = readObject(args[0], method, 'options', ['text', 'html']);
  const text = readSource(opts, method);
  return { language: text ? detectLanguage(text) : null };
}

export const TRANSLATE_METHODS: ApiMethods = {
  'translate.text': { permission: 'translate', run: (plugin, args) => translateText(plugin.id, args) },
  'translate.languages': { permission: 'translate', run: () => translateLanguages() },
  'translate.detect': { permission: 'translate', run: (_plugin, args) => detect(args) },
};
