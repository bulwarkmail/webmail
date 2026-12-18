import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest';
import type { InstalledPlugin } from '../plugin-types';

vi.mock('@/stores/toast-store', () => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() },
}));

import { dispatchApiCall } from '../plugin-sandbox/host-api';
import { MAX_PLUGIN_FETCH_BYTES } from '../plugin-sandbox/host-api-input';
import { setNoThirdPartyTraffic } from '../third-party-mode';

function plugin(overrides: Partial<InstalledPlugin> = {}): InstalledPlugin {
  return {
    id: 'p1',
    name: 'Test plugin',
    version: '1.0.0',
    author: 'test',
    description: '',
    type: 'hook',
    permissions: ['http:fetch'],
    grantedPermissions: ['http:fetch'],
    httpOrigins: ['https://api.example.com'],
    entrypoint: 'index.js',
    enabled: true,
    status: 'running',
    settings: {},
    ...overrides,
  };
}

/** A fetch Response whose final URL is `url`, as after following redirects. */
function responseAt(url: string, body: BodyInit = '{"ok":true}', init: ResponseInit = {}): Response {
  const res = new Response(body, { status: 200, ...init });
  Object.defineProperty(res, 'url', { value: url });
  return res;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('http.fetch', () => {
  it('returns the response when it stays on an allowlisted origin', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => responseAt('https://api.example.com/v1/items')));

    const result = await dispatchApiCall(plugin(), 'http.fetch', ['https://api.example.com/v1/items']) as { status: number; bodyText: string };

    expect(result.status).toBe(200);
    expect(result.bodyText).toBe('{"ok":true}');
  });

  it('refuses a response that a redirect moved off the allowlist', async () => {
    // The request carries the webmail origin, so a server that trusts that
    // origin in CORS would answer it; the plugin must not get to read it.
    vi.stubGlobal('fetch', vi.fn(async () => responseAt('https://mail.example.org/jmap/session', '{"secret":1}')));

    await expect(dispatchApiCall(plugin(), 'http.fetch', ['https://api.example.com/redirect']))
      .rejects.toThrow(/redirected to https:\/\/mail\.example\.org/);
  });

  it('refuses a body larger than the cap', async () => {
    const big = new Uint8Array(MAX_PLUGIN_FETCH_BYTES + 1);
    vi.stubGlobal('fetch', vi.fn(async () => responseAt('https://api.example.com/big', big)));

    await expect(dispatchApiCall(plugin(), 'http.fetch', ['https://api.example.com/big']))
      .rejects.toThrow(/larger than/);
  });

  it('still refuses an origin that is not in the allowlist', async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);

    await expect(dispatchApiCall(plugin(), 'http.fetch', ['https://evil.example/']))
      .rejects.toThrow(/not in plugin httpOrigins/);
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});

// #903: the host API's own locks, behind the loader that already refuses
// plugins declaring network access: api.http.fetch and the WKD key lookup
// reach nothing outside while third-party traffic is off.

describe('with third-party traffic off (#903)', () => {
  function netPlugin(overrides: Partial<InstalledPlugin> = {}): InstalledPlugin {
    return {
      id: 'net', name: 'Net', version: '1.0.0', author: '', description: '', type: 'hook',
      permissions: [], entrypoint: 'index.js', enabled: true, status: 'running', settings: {},
      ...overrides,
    };
  }

  const fetchSpy = vi.fn(async () => new Response('{}', { headers: { 'content-type': 'application/json' } }));
  beforeEach(() => {
    fetchSpy.mockClear();
    vi.stubGlobal('fetch', fetchSpy);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    setNoThirdPartyTraffic(false);
  });

  describe('api.http.fetch', () => {
    const fetcher = netPlugin({ permissions: ['http:fetch'], grantedPermissions: ['http:fetch'], httpOrigins: ['https://api.vendor.example'] });

    it('is refused with no third-party traffic, even for a plugin that got started', async () => {
      setNoThirdPartyTraffic(true);
      await expect(dispatchApiCall(fetcher, 'http.fetch', ['https://api.vendor.example/x'])).rejects.toThrow(/Outside requests are off/);
      expect(fetchSpy).not.toHaveBeenCalled();
    });
  });

  describe('api.crypto.getPublicKeyFromWKD', () => {
    const pgp = netPlugin({ permissions: ['crypto:full'], grantedPermissions: ['crypto:full'] });

    it('asks nobody with no third-party traffic', async () => {
      setNoThirdPartyTraffic(true);
      expect(await dispatchApiCall(pgp, 'crypto.getPublicKeyFromWKD', ['joe@vendor.example'], { privileged: true })).toMatchObject({ status: 'ERROR' });
      expect(fetchSpy).not.toHaveBeenCalled();
    });

    it('asks the recipient\'s domain with the mode off', async () => {
      fetchSpy.mockImplementation(async () => new Response('', { status: 404 }));
      await dispatchApiCall(pgp, 'crypto.getPublicKeyFromWKD', ['joe@vendor.example'], { privileged: true });
      // The server makes the request to the domain (key servers send no CORS
      // headers); the client sends the parts of the address, not a URL.
      const [path, init] = fetchSpy.mock.calls[0] as unknown as [unknown, RequestInit];
      expect(String(path)).toMatch(/\/api\/wkd-lookup$/);
      expect(JSON.parse(init.body as string)).toMatchObject({ domain: 'vendor.example', variant: 0 });
    });
  });
});
