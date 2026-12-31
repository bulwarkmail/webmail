// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

// Signing out ends the session at the identity provider the slot signed in
// at, and hands that provider the id token. A sign-in that got no refresh
// token is no different: its sealed stamp says where it was, and the plain
// jmap_rts cookie doesn't choose between providers.

vi.mock('@/lib/logger', () => ({ logger: { warn: vi.fn(), error: vi.fn(), debug: vi.fn(), info: vi.fn() } }));
let secret = true;
vi.mock('@/lib/auth/session-secret', () => ({
  getSessionSecret: () => (secret ? 's'.repeat(64) : ''),
  hasSessionSecret: () => secret,
}));
vi.mock('@/lib/security/url-guard', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/security/url-guard')>()),
  isPublicHttpUrl: async () => true,
}));

const A = { id: 'a', label: 'A', url: 'https://a.example', oauth: { clientId: 'webmail-a' } };
const B = { id: 'b', label: 'B', url: 'https://b.example', oauth: { clientId: 'webmail-b' } };
let config: Record<string, unknown> = {};
vi.mock('@/lib/admin/config-manager', () => ({
  configManager: {
    ensureLoaded: async () => {},
    get: (key: string, fallback?: unknown) => (key in config ? config[key] : fallback),
    getPolicy: () => ({}),
  },
}));

const jar = new Map<string, string>();
vi.mock('next/headers', () => ({
  cookies: async () => ({
    get: (name: string) => (jar.has(name) ? { name, value: jar.get(name)! } : undefined),
    set: (name: string, value: string, options?: { maxAge?: number }) => { if (options?.maxAge === 0) jar.delete(name); else jar.set(name, value); },
    delete: (name: string | { name: string }) => { jar.delete(typeof name === 'string' ? name : name.name); },
    getAll: () => [...jar].map(([name, value]) => ({ name, value })),
  }),
}));

let refreshToken: string | undefined;
/** Each host is its own provider, which logs out at its own address. */
async function providers(input: RequestInfo | URL): Promise<Response> {
  const url = new URL(String(input));
  if (url.pathname.startsWith('/.well-known/')) {
    return Response.json({ issuer: url.origin, authorization_endpoint: `${url.origin}/authorize`, token_endpoint: `${url.origin}/token`, end_session_endpoint: `${url.origin}/logout` });
  }
  if (url.pathname === '/token') return Response.json({ access_token: `at.${url.host}`, id_token: `id.${url.host}.sig`, refresh_token: refreshToken, expires_in: 3600 });
  return new Response(null, { status: 404 });
}

const HEADERS = { 'sec-fetch-site': 'same-origin', 'content-type': 'application/json' };

async function signIn(serverId: string | null) {
  const { POST } = await import('@/app/api/auth/token/route');
  const res = await POST(new NextRequest('https://webmail.example/api/auth/token', {
    method: 'POST',
    headers: HEADERS,
    body: JSON.stringify({ code: 'c', code_verifier: 'v'.repeat(43), redirect_uri: 'https://webmail.example/en/auth/callback', server_id: serverId, slot: 0 }),
  }));
  expect(res.status).toBe(200);
}

/** Where the sign-out sends the browser, and the id token in that address. */
async function signOut(): Promise<{ at: string; hint: string | null } | null> {
  const { DELETE } = await import('@/app/api/auth/token/route');
  const body = await (await DELETE(new NextRequest('https://webmail.example/api/auth/token?slot=0&end_session=true', { method: 'DELETE', headers: HEADERS }))).json();
  expect([...jar.keys()].filter((name) => name !== 'jmap_stalwart_ctx')).toEqual([]);
  if (!body.end_session_url) return null;
  const url = new URL(body.end_session_url);
  return { at: url.host, hint: url.searchParams.get('id_token_hint') };
}

vi.setConfig({ testTimeout: 30_000 });
beforeEach(() => {
  vi.resetModules();
  jar.clear();
  secret = true;
  refreshToken = undefined;
  config = { jmapServers: [A, B] };
  vi.stubGlobal('fetch', vi.fn(providers));
});
afterEach(() => vi.unstubAllGlobals());

describe('with several providers', () => {
  it('ends the session where the slot signed in, with its id token', async () => {
    await signIn('a');
    expect(jar.has('jmap_rt')).toBe(false);
    expect(await signOut()).toEqual({ at: 'a.example', hint: 'id.a.example.sig' });
  });

  it('does so whatever the jmap_rts cookie says', async () => {
    await signIn('a');
    jar.set('jmap_rts', 'b');
    expect(await signOut()).toEqual({ at: 'a.example', hint: 'id.a.example.sig' });
  });

  it('finds it by the access token when the id token wasn\'t kept', async () => {
    await signIn('b');
    jar.delete('jmap_idt');
    jar.set('jmap_rts', 'a');
    expect(await signOut()).toEqual({ at: 'b.example', hint: null });
  });

  it('gives an id token of another sign-in to nobody', async () => {
    await signIn('a');
    jar.set('jmap_idt', 'someone.elses.token');
    expect(await signOut()).toEqual({ at: 'a.example', hint: null });
  });

  it('signs out here alone when only jmap_rts names a provider', async () => {
    jar.set('jmap_idt', 'header.idtoken.sig');
    jar.set('jmap_rts', 'b');
    expect(await signOut()).toBeNull();
  });

  it('keeps the id token from the configured server when nothing says it is its own', async () => {
    config = { jmapServerUrl: 'https://main.example', oauthClientId: 'webmail', jmapServers: [A, B] };
    jar.set('jmap_idt', 'header.idtoken.sig');
    expect(await signOut()).toEqual({ at: 'main.example', hint: null });
  });

  it('goes by the refresh token\'s stamp when there is one', async () => {
    refreshToken = 'rt';
    await signIn('a');
    jar.set('jmap_rts', 'b');
    expect(await signOut()).toEqual({ at: 'a.example', hint: 'id.a.example.sig' });
  });
});

it('ends the session at the only provider, also of a sign-in from before stamps named it', async () => {
  config = { jmapServerUrl: 'https://main.example', oauthClientId: 'webmail' };
  jar.set('jmap_idt', 'header.idtoken.sig');
  expect(await signOut()).toEqual({ at: 'main.example', hint: 'header.idtoken.sig' });
});

it('goes by the cookies without a session secret, when nothing can be sealed', async () => {
  secret = false;
  await signIn('b');
  expect(await signOut()).toEqual({ at: 'b.example', hint: 'id.b.example.sig' });
});
