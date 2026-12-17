import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { InstalledPlugin } from '../plugin-types';

vi.mock('@/stores/toast-store', () => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() },
}));

import { dispatchApiCall } from '../plugin-sandbox/host-api';
import { apiErrorFields, apiErrorFromHost } from '../plugin-sandbox/api-errors';
import { resetPluginRateLimits } from '../plugin-sandbox/host-api-input';
import { emailToReadView } from '../plugin-projection';
import type { Email } from '@/lib/jmap/types';

// api.translate: the host calls the server's translation route itself, with
// no provider, so the provider is the administrator's choice; the plugin gets
// the translation or a coded error it can turn into "ask your administrator".

function plugin(perms: string[] = ['translate']): InstalledPlugin {
  return {
    id: 'translator',
    name: 'Translator',
    version: '1.0.0',
    author: 'test',
    description: '',
    type: 'hook',
    permissions: perms,
    grantedPermissions: perms,
    entrypoint: 'index.js',
    enabled: true,
    status: 'running',
    settings: {},
  } as InstalledPlugin;
}

const fetchSpy = vi.fn();

beforeEach(() => {
  resetPluginRateLimits();
  fetchSpy.mockReset();
  vi.stubGlobal('fetch', fetchSpy);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

/** What the plugin's frame would see for a failed call. */
async function failure(promise: Promise<unknown>): Promise<Error & { code?: string }> {
  try {
    await promise;
  } catch (err) {
    return apiErrorFromHost(apiErrorFields(err)) as Error & { code?: string };
  }
  throw new Error('expected the call to fail');
}

describe('api.translate.text', () => {
  it('posts the text to the translation route without naming a provider', async () => {
    fetchSpy.mockResolvedValue(Response.json({ translatedText: 'Hello world', detectedSource: 'de', provider: 'libretranslate' }));
    const result = await dispatchApiCall(plugin(), 'translate.text', [{ text: 'Hallo Welt', to: 'en' }]);
    expect(result).toEqual({ text: 'Hello world', from: 'de', to: 'en' });
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const [url, init] = fetchSpy.mock.calls[0];
    expect(String(url)).toMatch(/\/api\/translate$/);
    const body = JSON.parse(String(init.body));
    expect(body).toEqual({ text: 'Hallo Welt', target: 'en', source: 'auto' });
    expect(body).not.toHaveProperty('provider');
  });

  it('sends the text of HTML, not its markup', async () => {
    fetchSpy.mockResolvedValue(Response.json({ translatedText: 'Hi' }));
    await dispatchApiCall(plugin(), 'translate.text', [{ html: '<p>Hallo <b>Welt</b></p><script>x()</script>', to: 'en', from: 'de' }]);
    const body = JSON.parse(String(fetchSpy.mock.calls[0][1].body));
    expect(body.text).toBe('Hallo Welt');
    expect(body.source).toBe('de');
  });

  it('turns "no service set up" into the not_configured code', async () => {
    fetchSpy.mockResolvedValue(Response.json({ error: 'No translation service', code: 'not_configured' }, { status: 503 }));
    const err = await failure(dispatchApiCall(plugin(), 'translate.text', [{ text: 'Hallo', to: 'en' }]));
    expect(err.name).toBe('TranslateError');
    expect(err.code).toBe('not_configured');
  });

  it('reads the no-third-party refusal as not_configured too', async () => {
    fetchSpy.mockResolvedValue(Response.json({ error: 'off', code: 'no-third-party-traffic' }, { status: 403 }));
    const err = await failure(dispatchApiCall(plugin(), 'translate.text', [{ text: 'Hallo', to: 'en' }]));
    expect(err.code).toBe('not_configured');
  });

  it('passes the server\'s rate limit on as rate_limited', async () => {
    fetchSpy.mockResolvedValue(Response.json({ error: 'Too many', code: 'rate_limited' }, { status: 429 }));
    const err = await failure(dispatchApiCall(plugin(), 'translate.text', [{ text: 'Hallo', to: 'en' }]));
    expect(err.code).toBe('rate_limited');
  });

  it('refuses text over the limit before any request', async () => {
    const err = await failure(dispatchApiCall(plugin(), 'translate.text', [{ text: 'a'.repeat(5001), to: 'en' }]));
    expect(err.code).toBe('too_long');
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('stops a plugin after 30 calls a minute', async () => {
    fetchSpy.mockImplementation(async () => Response.json({ translatedText: 'x' }));
    for (let i = 0; i < 30; i++) await dispatchApiCall(plugin(), 'translate.text', [{ text: 'Hallo', to: 'en' }]);
    const err = await failure(dispatchApiCall(plugin(), 'translate.text', [{ text: 'Hallo', to: 'en' }]));
    expect(err.code).toBe('rate_limited');
    expect(fetchSpy).toHaveBeenCalledTimes(30);
  });

  it('refuses a plugin without the translate permission', async () => {
    await expect(dispatchApiCall(plugin(['http:post']), 'translate.text', [{ text: 'Hallo', to: 'en' }]))
      .rejects.toThrow(/lacks permission "translate"/);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('takes no provider or address from the plugin', async () => {
    await expect(dispatchApiCall(plugin(), 'translate.text', [{ text: 'Hallo', to: 'en', provider: 'mymemory' }]))
      .rejects.toThrow(/unknown property "provider"/);
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});

describe('api.translate.languages', () => {
  it('says whether a service is set up, and its languages', async () => {
    fetchSpy.mockResolvedValue(Response.json({ provider: 'libretranslate', languages: ['de', 'en'] }));
    await expect(dispatchApiCall(plugin(), 'translate.languages', [])).resolves.toEqual({ available: true, provider: 'libretranslate', languages: ['de', 'en'] });
    fetchSpy.mockResolvedValue(Response.json({ provider: null, languages: [] }));
    await expect(dispatchApiCall(plugin(), 'translate.languages', [])).resolves.toEqual({ available: false, provider: null, languages: [] });
  });
});

describe('api.translate.detect', () => {
  it('guesses the language in the browser and sends nothing', async () => {
    await expect(dispatchApiCall(plugin(), 'translate.detect', [{ text: 'Der Hund und die Katze sind nicht mit uns' }])).resolves.toEqual({ language: 'de' });
    await expect(dispatchApiCall(plugin(), 'translate.detect', [{ text: '12345' }])).resolves.toEqual({ language: null });
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});

describe('message language in the email view', () => {
  const base = {
    id: 'e1', threadId: 't1', mailboxIds: { inbox: true }, keywords: {}, receivedAt: '2026-01-01T00:00:00Z',
    subject: 'Hi', from: [{ name: 'A', email: 'a@example.com' }], to: [], cc: [], size: 1, hasAttachment: false, preview: '',
  };

  it('names what the mail declares and what its text looks like', () => {
    const email = {
      ...base,
      headers: { 'Content-Language': 'fr' },
      textBody: [{ partId: '1', type: 'text/plain' }],
      bodyValues: { 1: { value: 'Der Hund und die Katze sind nicht mit uns' } },
    } as unknown as Email;
    const view = emailToReadView(email);
    expect(view.language).toBe('fr');
    expect(view.detectedLanguage).toBe('de');
  });

  it('reads the lang of an HTML body', () => {
    const email = {
      ...base,
      htmlBody: [{ partId: 'h', type: 'text/html' }],
      bodyValues: { h: { value: '<html lang="es"><body><p>Hola</p></body></html>' } },
    } as unknown as Email;
    expect(emailToReadView(email).language).toBe('es');
  });

  it('leaves both out when the mail says nothing and has no body', () => {
    const view = emailToReadView(base as unknown as Email);
    expect(view.language).toBeUndefined();
    expect(view.detectedLanguage).toBeUndefined();
    // What a plugin gets (the view goes to frames as JSON): neither field.
    const posted = JSON.parse(JSON.stringify(view));
    expect(posted).not.toHaveProperty('language');
    expect(posted).not.toHaveProperty('detectedLanguage');
  });
});
