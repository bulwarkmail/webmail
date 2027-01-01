// @vitest-environment node
import http from 'node:http';
import dns from 'node:dns';
import { createRequire } from 'node:module';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

/**
 * How the server reaches an OAuth provider (lib/oauth/provider-fetch.ts). A
 * server the user typed is only ever asked at a public address, checked as the
 * request connects. A configured one may be on a private address, and so may
 * an endpoint on its own origin; endpoints on other hosts must be public
 * unless the admin allows private ones.
 */

vi.mock('@/lib/logger', () => ({ logger: { warn: vi.fn(), error: vi.fn(), debug: vi.fn(), info: vi.fn() } }));
vi.mock('@/lib/auth/session-secret', () => ({ hasSessionSecret: () => true, getSessionSecret: () => 's'.repeat(64) }));

let config: Record<string, unknown> = {};
vi.mock('@/lib/admin/config-manager', () => ({
  configManager: {
    ensureLoaded: async () => {},
    get: (key: string, fallback: unknown) => (key in config ? config[key] : fallback),
    getPolicy: () => ({ features: {} }),
  },
}));

const jar = new Map<string, string>();
const cookieStore = {
  get: (name: string) => (jar.has(name) ? { name, value: jar.get(name)! } : undefined),
  set: (name: string, value: string) => { jar.set(name, value); },
  delete: (name: string) => { jar.delete(name); },
  getAll: () => [...jar].map(([name, value]) => ({ name, value })),
};
vi.mock('next/headers', () => ({ cookies: async () => cookieStore }));

/** What a name resolves to when it is looked up before a request, and what it resolves to for the request itself. */
let answers = { check: '203.0.113.5', connect: '127.0.0.1' };
let hostAddresses: Record<string, string> | null = null;
let lookups = 0;
vi.mock('@/lib/security/host-lookup', () => {
  const lookupHost = async (host: string) => {
    if (hostAddresses && host in hostAddresses) {
      return [{ address: hostAddresses[host], family: 4 }];
    }
    return [{ address: lookups++ === 0 ? answers.check : answers.connect, family: 4 }];
  };
  return { lookupHost };
});

/** The pinned fetch, recorded; `real` lets it run. */
const pinned = vi.hoisted(() => ({ real: false, calls: [] as { url: string; signal: unknown; body?: unknown }[], answer: (_url: string): Response => new Response('{}') }));
vi.mock('@/lib/security/url-guard', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/security/url-guard')>();
  return {
    ...actual,
    isPublicHttpUrl: async (url: string) => (pinned.real ? actual.isPublicHttpUrl(url) : true),
    fetchPublicUrl: async (url: string, init: { signal?: unknown; body?: unknown }) => {
      pinned.calls.push({ url, signal: init.signal, body: init.body });
      return pinned.real ? actual.fetchPublicUrl(url, init as never) : pinned.answer(url);
    },
  };
});

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const metadata = (origin: string, endpoints = origin) => ({
  issuer: origin,
  authorization_endpoint: `${endpoints}/authorize`,
  token_endpoint: `${endpoints}/token`,
  revocation_endpoint: `${endpoints}/revoke`,
});

/** Every provider in one: discovery documents name endpoints at `endpoints`, everything else issues tokens. */
let endpoints: string | undefined;
function provider(url: string): Response {
  const { origin, pathname } = new URL(url);
  if (pathname.includes('/.well-known/')) return json({ ...metadata(origin, endpoints), userinfo_endpoint: `${endpoints ?? origin}/userinfo` });
  if (pathname === '/userinfo') return new Response(JSON.stringify({ sub: 'u1' }), { headers: { 'content-type': 'application/json' } });
  return json({ access_token: 'AT', refresh_token: 'RT-2', expires_in: 300 });
}

const plain = vi.fn(async (url: string, _init?: RequestInit) => provider(url));
const plainUrls = () => plain.mock.calls.map(([url]) => url);
const pinnedUrls = () => pinned.calls.map(({ url }) => url);

/** The cookies a sign-in to a server the user typed leaves behind. */
async function typedSignIn(serverUrl: string) {
  const { writeCustomUpstream } = await import('@/lib/oauth/custom-upstream');
  const { writeSignInStamp } = await import('@/lib/auth/session-age');
  const { refreshTokenCookieName } = await import('@/lib/oauth/tokens');
  jar.set(refreshTokenCookieName(0), 'RT-1');
  writeSignInStamp(cookieStore as never, 0, { signedInAt: Date.now(), refreshToken: 'RT-1', serverId: null, customServer: serverUrl } as never, {} as never);
  writeCustomUpstream(cookieStore as never, 0, { serverUrl, clientId: 'bulwark-webmail' }, true);
}

async function tokenRoute(method: 'PUT' | 'DELETE') {
  const route = await import('@/app/api/auth/token/route');
  return route[method](new NextRequest('https://webmail.example/api/auth/token?slot=0&force=true', { method, headers: { 'sec-fetch-site': 'same-origin' } }));
}

beforeEach(() => {
  vi.resetModules();
  jar.clear();
  config = {};
  endpoints = undefined;
  hostAddresses = null;
  lookups = 0;
  pinned.real = false;
  pinned.calls = [];
  pinned.answer = provider;
  plain.mockClear();
  vi.stubGlobal('fetch', plain);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe('a server the user typed', () => {
  const TYPED = 'https://own.example';
  beforeEach(() => { config = { jmapServerUrl: 'https://mail.example', allowCustomJmapEndpoint: true }; });

  it('is renewed at and revoked at through the pinned fetch only', async () => {
    await typedSignIn(TYPED);
    expect((await tokenRoute('PUT')).status).toBe(200);
    expect(pinnedUrls()).toEqual([`${TYPED}/.well-known/oauth-authorization-server`, `${TYPED}/token`]);
    expect((await tokenRoute('DELETE')).status).toBe(200);
    expect(pinnedUrls().slice(2)).toEqual([`${TYPED}/revoke`]);
    expect(plainUrls().filter((url) => url.startsWith(TYPED))).toEqual([]);
    for (const { signal } of pinned.calls) expect(signal).toBeInstanceOf(AbortSignal);
  });

  it('gets back the token of a desktop sign-in that was refused, and the configured provider never sees it', async () => {
    config.oauthClientSecret = 'configured-secret';
    const { revokeParkedTokens } = await import('@/lib/auth/desktop-handoff-revoke');
    await revokeParkedTokens({
      flow: 'desktop-tokens', server_url: `${TYPED}/`, server_id: null, custom: true,
      access_token: 'AT', refresh_token: 'RT-TYPED', expires_in: 300, signed_in_at: Date.now(),
    });
    expect(pinnedUrls()).toContain(`${TYPED}/revoke`);
    expect(plainUrls()).toEqual([]);
    expect(pinned.calls.map(({ body }) => String(body ?? '')).join(' ')).not.toContain('configured-secret');
  });

  it('never gets the token of a declined desktop sign-in to a server that is no longer listed', async () => {
    const { revokeParkedTokens } = await import('@/lib/auth/desktop-handoff-revoke');
    const parked = {
      flow: 'desktop-tokens' as const, server_url: 'https://listed.example', server_id: 'listed', custom: false,
      access_token: 'AT', refresh_token: 'RT-LISTED', expires_in: 300, signed_in_at: Date.now(),
    };
    config.jmapServers = [{ id: 'listed', label: 'Listed', url: 'https://listed.example' }];
    await revokeParkedTokens(parked);
    expect(plainUrls()).toContain('https://listed.example/revoke');

    plain.mockClear();
    config.jmapServers = [];
    await revokeParkedTokens(parked);
    expect(plainUrls()).toEqual([]);
    expect(pinnedUrls()).toEqual([]);
  });

  it('gets no private endpoints from the setting for the configured provider', async () => {
    config.oauthAllowPrivateEndpoints = true;
    endpoints = 'https://token.own.example';
    await typedSignIn(TYPED);
    await tokenRoute('PUT');
    expect(pinnedUrls()).toContain('https://token.own.example/token');
    expect(plain).not.toHaveBeenCalled();
  });

  it('is not renewed at when its token endpoint redirects', async () => {
    pinned.answer = (url) => (url.endsWith('/token') ? new Response(null, { status: 307, headers: { location: 'https://else.example/' } }) : provider(url));
    await typedSignIn(TYPED);
    expect((await tokenRoute('PUT')).status).toBe(503);
    expect(pinnedUrls()).not.toContain('https://else.example/');
  });

  it('may redirect its discovery document once on the same host', async () => {
    pinned.answer = (url) => (url === `${TYPED}/.well-known/oauth-authorization-server`
      ? new Response(null, { status: 302, headers: { location: '/auth/.well-known/oauth-authorization-server' } })
      : provider(url));
    await typedSignIn(TYPED);
    expect((await tokenRoute('PUT')).status).toBe(200);
    expect(pinnedUrls()[1]).toBe(`${TYPED}/auth/.well-known/oauth-authorization-server`);
  });

  it('is not reached when its name resolves to an internal address by the time of the request', async () => {
    pinned.real = true;
    vi.unstubAllGlobals();
    const seen: string[] = [];
    const internal = http.createServer((req, res) => {
      seen.push(`${req.method} ${req.url}`);
      res.setHeader('connection', 'close');
      const response = provider(`http://own.example:${port}${req.url}`);
      void response.text().then((text) => res.end(text));
    });
    const port = await new Promise<number>((resolve) => internal.listen(0, '127.0.0.1', () => resolve((internal.address() as AddressInfo).port)));
    // The lookup of a plain request.
    const systemDns = createRequire(import.meta.url)('node:dns') as typeof dns;
    const lookup = vi.spyOn(systemDns, 'lookup').mockImplementation(((_host: string, options: { all?: boolean }, done: (...args: unknown[]) => void) => {
      if (options.all) done(null, [{ address: '127.0.0.1', family: 4 }]);
      else done(null, '127.0.0.1', 4);
    }) as never);
    vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      await typedSignIn(`http://own.example:${port}`);
      expect((await tokenRoute('PUT')).status).toBe(503);
      expect(lookups).toBeGreaterThan(1);
      expect(seen).toEqual([]);
    } finally {
      lookup.mockRestore();
      internal.close();
    }
  });
});

describe('a configured provider', () => {
  const PRIVATE = 'https://mail.corp.internal';
  beforeEach(() => { config = { jmapServerUrl: PRIVATE, oauthClientId: 'webmail' }; });

  async function renewed(): Promise<string> {
    const { redeemRefreshToken } = await import('@/lib/oauth/slot-renewal');
    return (await redeemRefreshToken('RT-1', null, null)).kind;
  }

  it('may be on a private address, with endpoints on its own origin', async () => {
    expect(await renewed()).toBe('issued');
    expect(plainUrls()).toEqual(expect.arrayContaining([`${PRIVATE}/.well-known/oauth-authorization-server`, `${PRIVATE}/token`]));
    expect(pinned.calls).toEqual([]);
  });

  it('may redirect its discovery document from http to https', async () => {
    config.jmapServerUrl = 'http://mail.corp.internal';
    plain.mockImplementationOnce(async () => new Response(null, { status: 301, headers: { location: `${PRIVATE}/.well-known/oauth-authorization-server` } }));
    const { getMetadata } = await import('@/lib/oauth/token-exchange');
    expect((await getMetadata())?.token_endpoint).toBe(`${PRIVATE}/token`);
    expect(pinned.calls).toEqual([]);
  });

  it('is asked at endpoints on another host through the pinned fetch', async () => {
    endpoints = 'https://login.example.net';
    expect(await renewed()).toBe('issued');
    const { exchangeCodeForTokens } = await import('@/lib/oauth/token-exchange');
    await exchangeCodeForTokens('code', 'verifier', 'https://webmail.example/cb');
    const { fetchUserinfo } = await import('@/lib/oauth/userinfo');
    expect(await fetchUserinfo(null, 'Bearer AT')).toEqual({ sub: 'u1' });
    const { revokeParkedTokens } = await import('@/lib/auth/desktop-handoff-revoke');
    await revokeParkedTokens({ flow: 'desktop-tokens', refresh_token: 'RT', server_id: null } as never);
    expect(pinnedUrls()).toEqual(['token', 'token', 'userinfo', 'revoke'].map((path) => `https://login.example.net/${path}`));
    expect(plainUrls().filter((url) => url.startsWith('https://login.example.net'))).toEqual([]);
  });

  it('is asked at private endpoints on another host when the admin allows them', async () => {
    config.oauthAllowPrivateEndpoints = true;
    endpoints = 'https://login.corp.internal';
    expect(await renewed()).toBe('issued');
    expect(plainUrls()).toContain('https://login.corp.internal/token');
    expect(pinned.calls).toEqual([]);
  });

  it('gives up on a token endpoint that never answers', async () => {
    let signal: AbortSignal | null | undefined;
    const timeout = vi.spyOn(AbortSignal, 'timeout').mockImplementation(() => AbortSignal.abort(new Error('timed out')));
    plain.mockImplementation(async (url, init) => {
      if (!url.endsWith('/token')) return provider(url);
      signal = init?.signal;
      if (signal?.aborted) throw signal.reason;
      return provider(url);
    });
    try {
      expect(await renewed()).toBe('unreachable');
      expect(signal).toBeInstanceOf(AbortSignal);
    } finally {
      timeout.mockRestore();
      plain.mockImplementation(async (url) => provider(url));
    }
  });
});

describe('a private server approved in the desktop app', () => {
  it('is registered with, renewed at and revoked at over the plain fetch', async () => {
    const approved = { serverUrl: 'https://mail.home.internal', clientId: 'bulwark-desktop', trusted: true };
    config = { oauthClientId: 'webmail' };
    const { redeemRefreshToken } = await import('@/lib/oauth/slot-renewal');
    expect((await redeemRefreshToken('RT-1', null, approved)).kind).toBe('issued');
    const { fetchProviderEndpoint } = await import('@/lib/oauth/provider-fetch');
    await fetchProviderEndpoint(`${approved.serverUrl}/auth/register`, { method: 'POST' }, { discoveryUrl: approved.serverUrl, upstream: approved });
    expect(plainUrls()).toEqual(expect.arrayContaining([`${approved.serverUrl}/token`, `${approved.serverUrl}/auth/register`]));
    expect(pinned.calls).toEqual([]);
  });
});

describe('one Stalwart under two private names (fake DNS resolver)', () => {
  const MAIL = 'https://mail.corp.internal';
  const LOGIN = 'https://login.corp.internal';
  const OTHER = 'https://other.corp.internal';

  async function seedPasswordSignIn(clientId = 'webmail') {
    const { writeSignInStamp } = await import('@/lib/auth/session-age');
    const { refreshTokenCookieName } = await import('@/lib/oauth/tokens');
    jar.set(refreshTokenCookieName(0), 'RT-1');
    writeSignInStamp(cookieStore as never, 0, {
      signedInAt: Date.now(),
      refreshToken: 'RT-1',
      serverId: null,
      passwordLogin: true,
      clientId,
    } as never, {} as never);
  }

  beforeEach(() => {
    pinned.real = true;
    hostAddresses = {
      'mail.corp.internal': '10.0.0.5',
      'login.corp.internal': '10.0.0.5',
      'other.corp.internal': '10.0.0.99',
      'own.example': '203.0.113.5',
    };
  });

  it('allows renewal and revocation when the mail server document names the configured issuer on a private address', async () => {
    config = { jmapServerUrl: MAIL, oauthIssuerUrl: LOGIN, oauthClientId: 'webmail', oauthClientSecret: 'sec' };
    endpoints = LOGIN;
    await seedPasswordSignIn('webmail');

    expect((await tokenRoute('PUT')).status).toBe(200);
    expect(plainUrls()).toEqual([`${MAIL}/.well-known/oauth-authorization-server`, `${LOGIN}/token`]);
    expect(pinned.calls).toEqual([]);

    expect((await tokenRoute('DELETE')).status).toBe(200);
    expect(plainUrls()).toContain(`${LOGIN}/revoke`);
    expect(pinned.calls).toEqual([]);
  });

  it('refuses a third private host advertised by the mail server document', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    config = { jmapServerUrl: MAIL, oauthIssuerUrl: LOGIN, oauthClientId: 'webmail', oauthClientSecret: 'sec' };
    endpoints = OTHER;
    await seedPasswordSignIn('webmail');

    expect((await tokenRoute('PUT')).status).toBe(503);
    expect(plainUrls().filter((u) => u.startsWith(OTHER))).toEqual([]);
    expect(pinnedUrls().filter((u) => u.startsWith(OTHER))).toEqual([]);
  });

  it('never opens the guard for a server a person typed, even to the configured issuer on a private address', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    config = {
      jmapServerUrl: MAIL,
      oauthIssuerUrl: LOGIN,
      oauthClientId: 'webmail',
      allowCustomJmapEndpoint: true,
      oauthAllowPrivateEndpoints: true,
    };
    const TYPED = 'https://own.example';
    endpoints = LOGIN;
    // Allow discovery to read the typed server's document while keeping real isPublicHttpUrl checks.
    const { isPublicHttpUrl } = await import('@/lib/security/url-guard');
    expect(await isPublicHttpUrl(`${LOGIN}/token`)).toBe(false);
    expect(await isPublicHttpUrl(`${TYPED}/.well-known/oauth-authorization-server`)).toBe(true);

    pinned.real = false;
    const realGuard = await vi.importActual<typeof import('@/lib/security/url-guard')>('@/lib/security/url-guard');
    const urlGuardMod = await import('@/lib/security/url-guard');
    vi.spyOn(urlGuardMod, 'isPublicHttpUrl').mockImplementation((u) => realGuard.isPublicHttpUrl(u));

    await typedSignIn(TYPED);
    expect((await tokenRoute('PUT')).status).toBe(503);
    expect(plainUrls().filter((u) => u.startsWith(LOGIN))).toEqual([]);
    expect(pinnedUrls().filter((u) => u.startsWith(LOGIN))).toEqual([]);
  });
});
