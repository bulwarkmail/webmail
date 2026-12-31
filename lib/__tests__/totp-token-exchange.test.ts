// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { stalwartAuthenticated } from './helpers/stalwart-login';

// The password + TOTP sign-in route against a fake Stalwart. A configured
// server is reached with the plain fetch, a server the user typed through the
// rebinding-safe fetch; both end in `answer` here.

vi.mock('@/lib/logger', () => ({
  logger: { warn: () => {}, error: () => {}, info: () => {}, debug: () => {} },
}));
const written: Array<{ name: string; value: string; options?: { maxAge?: number } }> = [];
vi.mock('next/headers', () => ({
  cookies: async () => ({
    get: () => undefined,
    set: (name: string, value: string, options?: { maxAge?: number }) => { written.push({ name, value, options }); },
    delete: () => {},
  }),
}));
vi.mock('@/lib/telemetry/login-tracker', () => ({ recordLogin: () => {} }));

const config: Record<string, unknown> = {};
vi.mock('@/lib/admin/config-manager', () => ({
  configManager: {
    ensureLoaded: async () => {},
    get: (key: string, fallback: unknown) => (key in config ? config[key] : fallback),
  },
}));

/** What reached the fake Stalwart: the origin and body of every request. */
const requests: Array<{ origin: string; body: string }> = [];

function signedIn(url: unknown, init?: RequestInit): Response {
  return String(url).endsWith('/api/auth')
    ? Response.json(stalwartAuthenticated(init?.body, 'code-1'))
    : Response.json({ access_token: 'at', refresh_token: 'rt', expires_in: 3600 });
}

let answer: (url: unknown, init?: RequestInit) => Response = signedIn;

function stalwart(url: unknown, init?: RequestInit): Response {
  requests.push({ origin: new URL(String(url)).origin, body: String(init?.body ?? '') });
  return answer(url, init);
}

vi.mock('@/lib/security/url-guard', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/security/url-guard')>();
  return { ...actual, isPublicHttpUrl: async () => true, fetchPublicUrl: async (url: unknown, init?: RequestInit) => stalwart(url, init) };
});

import { POST } from '@/app/api/auth/totp-token-exchange/route';

function login(fields: { serverUrl?: string; rememberMe?: boolean } = {}) {
  return new NextRequest('https://webmail.example/api/auth/totp-token-exchange', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'sec-fetch-site': 'same-origin' },
    body: JSON.stringify({ serverUrl: 'https://mail.example.org', username: 'u', password: 'p', totp: '123456', ...fields }),
  });
}

beforeEach(() => {
  for (const key of Object.keys(config)) delete config[key];
  config.jmapServerUrl = 'https://mail.example.org';
  written.length = 0;
  requests.length = 0;
  answer = signedIn;
  vi.stubGlobal('fetch', vi.fn(async (url: unknown, init?: RequestInit) => stalwart(url, init)));
});

// On a failed login the route handed back the first 500 bytes of the
// upstream error body. With custom JMAP endpoints on and no configured
// server, the upstream is any address the caller names, so the route read
// other servers' responses for them.
describe('error detail', () => {
  const SECRET_BODY = 'internal admin page: api-key=sk_live_123';

  beforeEach(() => {
    answer = () => new Response(SECRET_BODY, { status: 403 });
  });

  it('does not reflect the body of a user-chosen server', async () => {
    delete config.jmapServerUrl;
    config.allowCustomJmapEndpoint = true;
    const res = await POST(login({ serverUrl: 'https://somewhere.example' }));
    expect(res.status).toBe(502);
    expect(JSON.stringify(await res.json())).not.toContain('sk_live_123');
  });

  it('still shows the start of the error from a configured server', async () => {
    const res = await POST(login());
    expect((await res.json()).detail).toBe(SECRET_BODY);
  });
});

// The webmail's OAuth client secret belongs to the admin's own server. A
// user-chosen server (custom JMAP endpoints) must never receive it.
describe('client secret', () => {
  it('does not send the client secret to a user-chosen server', async () => {
    delete config.jmapServerUrl;
    config.allowCustomJmapEndpoint = true;
    config.oauthClientSecret = 'webmail-client-secret';
    const res = await POST(login({ serverUrl: 'https://somewhere.example' }));
    expect(res.status).toBe(200);
    expect(requests).toHaveLength(2);
    expect(requests.map((r) => r.body).join(' ')).not.toContain('webmail-client-secret');
  });

  it('still sends it to the configured server', async () => {
    config.oauthClientSecret = 'webmail-client-secret';
    const res = await POST(login());
    expect(res.status).toBe(200);
    expect(new URLSearchParams(requests[1].body).get('client_secret')).toBe('webmail-client-secret');
  });

  it("does not send it to a listed server with a client of its own, only that client's", async () => {
    config.oauthClientId = 'webmail';
    config.oauthClientSecret = 'webmail-client-secret';
    const listed = (oauth?: Record<string, string>) => { config.jmapServers = [{ id: 'b', label: 'B', url: 'https://b.example.org', oauth }]; };
    const sentSecret = async () => {
      requests.length = 0;
      expect((await POST(login({ serverUrl: 'https://b.example.org' }))).status).toBe(200);
      return new URLSearchParams(requests[1].body).get('client_secret');
    };
    listed({ clientId: 'webmail-b' });
    expect(await sentSecret()).toBeNull();
    listed({ clientId: 'webmail-b', clientSecret: 'secret-b' });
    expect(await sentSecret()).toBe('secret-b');
    listed();
    expect(await sentSecret()).toBe('webmail-client-secret');
  });
});

// A password + TOTP sign-in keeps its refresh token in a cookie. Without
// "Remember me" that cookie was still written for 30 days, so the session
// outlived the browser like a remembered one.
describe('refresh-token cookie', () => {
  it('ends with the browser session without Remember me', async () => {
    expect((await POST(login({ rememberMe: false }))).status).toBe(200);
    const cookie = written.find((c) => c.name === 'jmap_rt');
    expect(cookie?.value).toBe('rt');
    expect(cookie?.options?.maxAge).toBeUndefined();
  });

  it('keeps the refresh token for 30 days with Remember me', async () => {
    expect((await POST(login({ rememberMe: true }))).status).toBe(200);
    expect(written.find((c) => c.name === 'jmap_rt')?.options?.maxAge).toBe(30 * 24 * 60 * 60);
  });
});

// #1550: the sign-in sent a fixed scope, so on Stalwart 1.0.3 its token never
// reached Account security, whatever Stalwart scopes the admin configured for
// the webmail's client.
describe('scope', () => {
  async function signIn(): Promise<string[]> {
    expect((await POST(login())).status).toBe(200);
    const query = JSON.parse(requests[0].body).query as string;
    return (new URLSearchParams(query).get('scope') ?? '').split(' ');
  }

  it('asks for the Stalwart scopes configured for the admin\'s client', async () => {
    config.oauthClientId = 'bulwark-webmail';
    config.oauthExtraScopes = 'urn:stalwart:oauth:scope:security urn:stalwart:oauth:scope:settings';
    const scope = await signIn();
    expect(scope).toEqual(expect.arrayContaining([
      'urn:ietf:params:oauth:scope:mail',
      'urn:stalwart:oauth:scope:security',
      'urn:stalwart:oauth:scope:settings',
    ]));
    expect(scope).not.toContain('urn:stalwart:oauth:scope:full');
  });

  it('takes them from an explicit scope list too, without its other scopes', async () => {
    config.oauthClientId = 'bulwark-webmail';
    config.oauthScopes = 'openid email profile urn:stalwart:oauth:scope:full';
    const scope = await signIn();
    expect(scope).toContain('urn:stalwart:oauth:scope:full');
    expect(scope).not.toContain('email');
  });

  it('asks for the data scopes only when none are configured', async () => {
    config.oauthClientId = 'bulwark-webmail';
    expect((await signIn()).some((s) => s.startsWith('urn:stalwart:'))).toBe(false);
  });

  it('never asks for them with the built-in default client', async () => {
    config.oauthExtraScopes = 'urn:stalwart:oauth:scope:security';
    expect((await signIn()).some((s) => s.startsWith('urn:stalwart:'))).toBe(false);
  });
});

// With custom JMAP endpoints allowed and a default server configured, a
// sign-in to a server the user typed went to the default server instead: the
// password for one server was sent to another, and the browser then used that
// server's token against the one the user picked.
describe('upstream', () => {
  const contacted = () => requests.map((r) => r.origin);

  it('signs in at the server the user typed when custom endpoints are allowed', async () => {
    config.allowCustomJmapEndpoint = true;
    expect((await POST(login({ serverUrl: 'https://custom.example' }))).status).toBe(200);
    expect(contacted()).toEqual(['https://custom.example', 'https://custom.example']);
  });

  it('still signs in at the configured server when the user picked it', async () => {
    config.allowCustomJmapEndpoint = true;
    expect((await POST(login({ serverUrl: 'https://mail.example.org/' }))).status).toBe(200);
    expect(contacted()).toEqual(['https://mail.example.org', 'https://mail.example.org']);
  });

  it('uses the configured server when custom endpoints are off', async () => {
    expect((await POST(login({ serverUrl: 'https://custom.example' }))).status).toBe(200);
    expect(contacted()).toEqual(['https://mail.example.org', 'https://mail.example.org']);
  });
});
