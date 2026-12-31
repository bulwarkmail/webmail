// @vitest-environment node
import { createHash } from 'node:crypto';
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

// A refresh token is only ever sent to the server that issued it, for renewal
// and for revocation. The server is recorded in the token's sealed sign-in
// stamp; the plain jmap_rts cookie only repeats it, and a cookie that says
// otherwise is refused. A password + two-factor sign-in to a server the user
// typed (allowCustomJmapEndpoint) is renewed at that server, not the default.

vi.mock('@/lib/logger', () => ({
  logger: { warn: vi.fn(), error: vi.fn(), debug: vi.fn(), info: vi.fn() },
}));
vi.mock('@/lib/auth/session-secret', () => ({
  getSessionSecret: () => 's'.repeat(64),
  hasSessionSecret: () => true,
}));
vi.mock('@/lib/telemetry/login-tracker', () => ({ recordLogin: () => {} }));
// Every host in this test counts as a public address.
vi.mock('@/lib/security/url-guard', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/security/url-guard')>()),
  isPublicHttpUrl: async () => true,
  fetchPublicUrl: (url: string, init: RequestInit) => fetch(url, init),
}));
/** Off: sign-ins get an access token alone. */
let issuesRefreshTokens = true;
// The sign-in itself is not under test: the typed server accepts the password and code.
vi.mock('@/lib/auth/stalwart-password-login', () => ({
  STALWART_LOOPBACK_REDIRECT_URI: 'http://127.0.0.1/bulwark-webmail/callback',
  stalwartPasswordLogin: async (opts: { serverUrl: string }) => ({
    ok: true,
    tokens: { access_token: 'AT-OWN', ...(issuesRefreshTokens ? { refresh_token: 'RT-OWN-SERVER' } : {}), expires_in: 3600 },
    tokenEndpoint: `${opts.serverUrl}/auth/token`,
    clientId: 'bulwark-webmail',
  }),
  stalwartDefaultClientId: async (_serverUrl: string, clientId: string) => clientId,
}));
// The page then stores the sign-in context; the typed server knows the access token.
vi.mock('@/lib/auth/verify-jmap-auth', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/auth/verify-jmap-auth')>()),
  resolveJmapIdentity: async (serverUrl: string, _authHeader: string, username: string) => ({ serverUrl, accountName: username }),
}));

let config: Record<string, unknown> = {};
vi.mock('@/lib/admin/config-manager', () => ({
  configManager: {
    ensureLoaded: async () => {},
    get: (key: string, fallback?: unknown) => (key in config ? config[key] : fallback),
    getPolicy: () => ({}),
  },
}));

let jar = new Map<string, string>();
vi.mock('next/headers', () => ({
  cookies: async () => ({
    get: (name: string) => (jar.has(name) ? { name, value: jar.get(name)! } : undefined),
    set: (name: string, value: string, options?: { maxAge?: number }) => { if (options?.maxAge === 0) jar.delete(name); else jar.set(name, value); },
    delete: (name: string | { name: string }) => { jar.delete(typeof name === 'string' ? name : name.name); },
    getAll: () => [...jar].map(([name, value]) => ({ name, value })),
  }),
}));

const SAME_ORIGIN = { 'sec-fetch-site': 'same-origin', 'sec-fetch-mode': 'cors', 'sec-fetch-dest': 'empty', 'content-type': 'application/json' };

/** Every request body a host received, by host. */
let received: Array<{ host: string; path: string; body: string }>;

/** Each host is its own OAuth provider with endpoints on its own origin. */
function providers(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const url = new URL(String(input));
  const body = typeof init?.body === 'string' ? init.body : '';
  received.push({ host: url.host, path: url.pathname, body });
  if (url.pathname.startsWith('/.well-known/')) {
    return Promise.resolve(Response.json({
      issuer: url.origin,
      authorization_endpoint: `${url.origin}/authorize`,
      token_endpoint: `${url.origin}/auth/token`,
      revocation_endpoint: `${url.origin}/auth/revoke`,
    }));
  }
  if (url.pathname === '/auth/token') {
    const params = new URLSearchParams(body);
    if (params.get('grant_type') === 'authorization_code') {
      return Promise.resolve(Response.json({ access_token: `AT-${url.host}`, ...(issuesRefreshTokens ? { refresh_token: `RT-ISSUED-BY-${url.host}` } : {}), expires_in: 3600 }));
    }
    return Promise.resolve(Response.json({ access_token: `AT2-${url.host}`, refresh_token: params.get('refresh_token'), expires_in: 3600 }));
  }
  if (url.pathname === '/auth/revoke') return Promise.resolve(new Response(null, { status: 200 }));
  return Promise.resolve(new Response('not found', { status: 404 }));
}

async function renew() {
  const { PUT } = await import('@/app/api/auth/token/route');
  return PUT(new NextRequest('https://webmail.example/api/auth/token?slot=0&force=true', { method: 'PUT', headers: SAME_ORIGIN }));
}

const sentTo = (host: string, token: string) => received.filter((r) => r.host === host && r.body.includes(token));
const sentAnywhere = (token: string) => received.filter((r) => r.body.includes(token));

const TWO_SERVERS = {
  jmapServers: [
    { id: 'a', label: 'A', url: 'https://a.example', oauth: { clientId: 'webmail-a' } },
    { id: 'b', label: 'B', url: 'https://b.example', oauth: { clientId: 'webmail-b' } },
  ],
};

/** A provider sign-in at server entry `a`, as the page-driven flow completes it. */
async function signInAtA() {
  const { POST } = await import('@/app/api/auth/token/route');
  const signIn = await POST(new NextRequest('https://webmail.example/api/auth/token', {
    method: 'POST',
    headers: SAME_ORIGIN,
    body: JSON.stringify({ code: 'c', code_verifier: 'v'.repeat(43), redirect_uri: 'https://webmail.example/en/auth/callback', server_id: 'a', slot: 0 }),
  }));
  expect(signIn.status).toBe(200);
  expect(jar.get('jmap_rt')).toBe('RT-ISSUED-BY-a.example');
  expect(jar.get('jmap_rts')).toBe('a');
}

// Every test loads the routes afresh (vi.resetModules), which takes a while.
vi.setConfig({ testTimeout: 30_000 });

describe('a refresh token only goes to the server that issued it', () => {
  beforeEach(() => {
    vi.resetModules();
    jar = new Map();
    received = [];
    config = {};
    vi.stubGlobal('fetch', vi.fn(providers));
  });
  afterEach(() => vi.unstubAllGlobals());

  it('not to another listed server when the jmap_rts cookie is changed; the renewal sets the cookie back', async () => {
    config = TWO_SERVERS;
    await signInAtA();

    // One cookie overwritten from outside the app.
    jar.set('jmap_rts', 'b');
    received = [];
    const res = await renew();

    expect(sentTo('b.example', 'RT-ISSUED-BY-a.example')).toEqual([]);
    expect(res.status).toBe(200);
    expect(sentTo('a.example', 'RT-ISSUED-BY-a.example')).toEqual([expect.objectContaining({ path: '/auth/token' })]);
    expect(jar.get('jmap_rts')).toBe('a');
  });

  it('renews at the server that issued it, also after its token rotated and the cookie changed', async () => {
    config = TWO_SERVERS;
    await signInAtA();
    received = [];
    expect((await renew()).status).toBe(200);
    expect(sentTo('a.example', 'RT-ISSUED-BY-a.example')).toHaveLength(1);
    // The rotated token keeps the binding (the stub hands back the same token,
    // so the kept redemption is dropped to make the second one go out).
    (await import('@/lib/oauth/slot-renewal')).resetRedemptionsForTests();
    jar.set('jmap_rts', 'b');
    received = [];
    expect((await renew()).status).toBe(200);
    expect(sentTo('b.example', 'RT-ISSUED-BY-a.example')).toEqual([]);
    expect(sentTo('a.example', 'RT-ISSUED-BY-a.example')).toHaveLength(1);
  });

  it('is not renewed for a page that knows another sign-in on the slot', async () => {
    config = TWO_SERVERS;
    await signInAtA();
    const { PUT } = await import('@/app/api/auth/token/route');
    const ask = (signedInAt: unknown) => PUT(new NextRequest('https://webmail.example/api/auth/token?slot=0&force=true', {
      method: 'PUT', headers: { ...SAME_ORIGIN, 'X-Signed-In-At': String(signedInAt) },
    }));
    const { signed_in_at } = await (await renew()).json();
    (await import('@/lib/oauth/slot-renewal')).resetRedemptionsForTests();
    received = [];

    const refused = await ask(signed_in_at - 1);
    expect(refused.status).toBe(409);
    expect(await refused.json()).toEqual({ error: 'other_sign_in', signed_in_at, server_url: 'https://a.example' });
    expect(sentAnywhere('RT-ISSUED-BY-a.example')).toEqual([]);
    expect(jar.get('jmap_rt')).toBe('RT-ISSUED-BY-a.example');

    expect((await ask(signed_in_at)).status).toBe(200);

    // After a new session secret nobody can read the sign-in's time any more: the account goes on.
    for (const name of [...jar.keys()].filter((name) => name.startsWith('jmap_') && !['jmap_rt', 'jmap_rts'].includes(name))) jar.set(name, 'sealed-with-an-earlier-secret');
    jar.delete('jmap_rts');
    config = { jmapServerUrl: 'https://a.example', oauthClientId: 'webmail-a' };
    (await import('@/lib/oauth/slot-renewal')).resetRedemptionsForTests();
    const unreadable = await ask(signed_in_at);
    expect(unreadable.status).toBe(200);
    expect(await unreadable.json()).toMatchObject({ unstamped: true, server_url: 'https://a.example' });
  });

  it('is not revoked at another server when signing out with a changed cookie', async () => {
    config = TWO_SERVERS;
    await signInAtA();
    jar.set('jmap_rts', 'b');
    received = [];
    const { DELETE } = await import('@/app/api/auth/token/route');
    const res = await DELETE(new NextRequest('https://webmail.example/api/auth/token?slot=0', { method: 'DELETE', headers: SAME_ORIGIN }));
    expect(res.status).toBe(200);
    expect(sentTo('b.example', 'RT-ISSUED-BY-a.example')).toEqual([]);
    expect(sentTo('a.example', 'RT-ISSUED-BY-a.example')).toEqual([expect.objectContaining({ path: '/auth/revoke' })]);
    expect(jar.has('jmap_rt')).toBe(false);
  });

  it('starts a re-authentication only at the server that issued the token', async () => {
    config = TWO_SERVERS;
    await signInAtA();
    const { POST: start } = await import('@/app/api/auth/sso/start/route');
    const reauth = () => start(new NextRequest('https://webmail.example/api/auth/sso/start', {
      method: 'POST',
      headers: { ...SAME_ORIGIN, origin: 'https://webmail.example' },
      body: JSON.stringify({ redirect_uri: 'https://webmail.example/en/auth/callback', purpose: 'reauth', slot: 0 }),
    }));
    const honest = await reauth();
    expect(new URL((await honest.json()).authorize_url).host).toBe('a.example');

    jar.set('jmap_rts', 'b');
    const changed = await reauth();
    expect(new URL((await changed.json()).authorize_url).host).toBe('a.example');
  });

  it('is not renewed at another server by the push preview', async () => {
    config = TWO_SERVERS;
    await signInAtA();
    jar.set('jmap_rts', 'b');
    received = [];
    const { renewPushAuthHeader } = await import('@/lib/stalwart/push-token-renewal');
    const store = await (await import('next/headers')).cookies();
    const renewed = await renewPushAuthHeader(store as never, 0, {
      serverUrl: 'https://a.example',
      username: 'me@a.example',
      authHeader: 'Bearer AT-a.example',
    }, undefined);
    expect(renewed).toBe('Bearer AT2-a.example');
    expect(sentTo('b.example', 'RT-ISSUED-BY-a.example')).toEqual([]);
  });

  it('takes the cookie once for a stamp from before it named the server, then keeps to it', async () => {
    config = TWO_SERVERS;
    const { writeSignInStamp } = await import('@/lib/auth/session-age');
    const store = await (await import('next/headers')).cookies();
    jar.set('jmap_rt', 'RT-ISSUED-BY-a.example');
    jar.set('jmap_rts', 'a');
    writeSignInStamp(store as never, 0, { signedInAt: Date.now(), refreshToken: 'RT-ISSUED-BY-a.example', remember: true });

    expect((await renew()).status).toBe(200);
    expect(sentTo('a.example', 'RT-ISSUED-BY-a.example')).toHaveLength(1);

    (await import('@/lib/oauth/slot-renewal')).resetRedemptionsForTests();
    jar.set('jmap_rts', 'b');
    received = [];
    expect((await renew()).status).toBe(200);
    expect(sentTo('b.example', 'RT-ISSUED-BY-a.example')).toEqual([]);
    expect(sentTo('a.example', 'RT-ISSUED-BY-a.example')).toHaveLength(1);
  });

  it('is not sent anywhere without a stamp when its cookie names a listed server', async () => {
    config = TWO_SERVERS;
    jar.set('jmap_rt', 'RT-ISSUED-BY-a.example');
    jar.set('jmap_rts', 'b');
    const res = await renew();
    expect(res.status).toBe(401);
    expect(sentAnywhere('RT-ISSUED-BY-a.example')).toEqual([]);
  });

  it('is not sent anywhere without a stamp when a typed server is recorded for the slot', async () => {
    config = { jmapServerUrl: 'https://default.example', oauthClientId: 'webmail', allowCustomJmapEndpoint: true };
    const { writeCustomUpstream } = await import('@/lib/oauth/custom-upstream');
    const store = await (await import('next/headers')).cookies();
    jar.set('jmap_rt', 'RT-OWN-SERVER');
    writeCustomUpstream(store as never, 0, { serverUrl: 'https://own.example', clientId: 'bulwark-webmail' }, true);
    const res = await renew();
    expect(res.status).toBe(401);
    expect(sentAnywhere('RT-OWN-SERVER')).toEqual([]);
  });

  it('renews at the configured server without a stamp when the slot names no other server', async () => {
    // A sign-in from before stamps, or one whose stamp the session secret no longer opens.
    config = { ...TWO_SERVERS, jmapServerUrl: 'https://default.example', oauthClientId: 'webmail', allowCustomJmapEndpoint: true };
    jar.set('jmap_rt', 'RT-ISSUED-BY-default.example');
    jar.set('jmap_signed_in', 'sealed-with-an-earlier-secret');
    const res = await renew();
    expect(res.status).toBe(200);
    expect(sentTo('default.example', 'RT-ISSUED-BY-default.example')).toEqual([expect.objectContaining({ path: '/auth/token' })]);
    expect(sentAnywhere('RT-ISSUED-BY-default.example').filter((r) => r.host !== 'default.example')).toEqual([]);

    // The renewal stamps the token with the configured server; a cookie set afterwards changes nothing.
    jar.set('jmap_rts', 'b');
    received = [];
    await renew();
    expect(sentTo('b.example', 'RT-ISSUED-BY-default.example')).toEqual([]);
  });

  it('is not sent to the configured server once its own server is no longer listed', async () => {
    config = { ...TWO_SERVERS, jmapServerUrl: 'https://default.example', oauthClientId: 'webmail' };
    await signInAtA();
    config = { jmapServers: [TWO_SERVERS.jmapServers[1]], jmapServerUrl: 'https://default.example', oauthClientId: 'webmail' };
    received = [];
    expect((await renew()).status).toBe(401);
    expect(sentAnywhere('RT-ISSUED-BY-a.example')).toEqual([]);
  });

  it('keeps working on a single-server instance, which writes no jmap_rts', async () => {
    config = { jmapServerUrl: 'https://single.example', oauthClientId: 'webmail' };
    const { POST } = await import('@/app/api/auth/token/route');
    const signIn = await POST(new NextRequest('https://webmail.example/api/auth/token', {
      method: 'POST',
      headers: SAME_ORIGIN,
      body: JSON.stringify({ code: 'c', code_verifier: 'v'.repeat(43), redirect_uri: 'https://webmail.example/en/auth/callback', slot: 0 }),
    }));
    expect(signIn.status).toBe(200);
    expect(jar.has('jmap_rts')).toBe(false);
    received = [];
    expect((await renew()).status).toBe(200);
    expect(sentTo('single.example', 'RT-ISSUED-BY-single.example')).toHaveLength(1);
  });

  it('not to the default server after a two-factor sign-in to a typed server', async () => {
    config = { jmapServerUrl: 'https://default.example', allowCustomJmapEndpoint: true };
    await twoFactorSignIn('https://own.example');

    received = [];
    const res = await renew();

    expect(sentTo('default.example', 'RT-OWN-SERVER')).toEqual([]);
    // It is renewed where it came from, with no configured secret.
    expect(res.status).toBe(200);
    expect(sentTo('own.example', 'RT-OWN-SERVER')).toEqual([expect.objectContaining({ path: '/auth/token' })]);
  });

  it('stays with the typed server after the page stores the sign-in context, which names the account in the stamp', async () => {
    config = { jmapServerUrl: 'https://default.example', allowCustomJmapEndpoint: true };
    await twoFactorSignIn('https://own.example');
    const { POST } = await import('@/app/api/auth/stalwart-context/route');
    const stored = await POST(new NextRequest('https://webmail.example/api/auth/stalwart-context', {
      method: 'POST',
      headers: SAME_ORIGIN,
      body: JSON.stringify({ serverUrl: 'https://own.example', username: 'me@own.example', authHeader: 'Bearer AT-OWN', slot: 0 }),
    }));
    expect(stored.status).toBe(200);
    const { readSignInStamp } = await import('@/lib/auth/session-age');
    const store = await (await import('next/headers')).cookies();
    expect(readSignInStamp(store as never, 0, 'RT-OWN-SERVER')).toMatchObject({ account: 'me@own.example', customServer: 'https://own.example', passwordLogin: true });

    received = [];
    expect((await renew()).status).toBe(200);
    expect(sentTo('default.example', 'RT-OWN-SERVER')).toEqual([]);
    expect(sentTo('own.example', 'RT-OWN-SERVER')).toEqual([expect.objectContaining({ path: '/auth/token' })]);
  });

  it('is revoked at the typed server on sign-out', async () => {
    config = { jmapServerUrl: 'https://default.example', allowCustomJmapEndpoint: true, oauthClientSecret: 'admin-secret' };
    await twoFactorSignIn('https://own.example');
    received = [];
    const { DELETE } = await import('@/app/api/auth/token/route');
    await DELETE(new NextRequest('https://webmail.example/api/auth/token?slot=0', { method: 'DELETE', headers: SAME_ORIGIN }));
    expect(sentTo('default.example', 'RT-OWN-SERVER')).toEqual([]);
    expect(sentTo('own.example', 'RT-OWN-SERVER')).toEqual([expect.objectContaining({ path: '/auth/revoke' })]);
    expect(received.some((r) => r.body.includes('admin-secret'))).toBe(false);
    expect(jar.has('jmap_rtu')).toBe(false);
  });

  it('is renewed nowhere once typed servers are no longer allowed, and the slot is signed out', async () => {
    config = { jmapServerUrl: 'https://default.example', allowCustomJmapEndpoint: true };
    await twoFactorSignIn('https://own.example');
    config = { jmapServerUrl: 'https://default.example' };
    received = [];
    const res = await renew();
    expect(res.status).toBe(401);
    expect(sentAnywhere('RT-OWN-SERVER')).toEqual([]);
    expect(jar.has('jmap_rt')).toBe(false);
  });

  it('is renewed nowhere when the record of the typed server is gone', async () => {
    config = { jmapServerUrl: 'https://default.example', allowCustomJmapEndpoint: true };
    await twoFactorSignIn('https://own.example');
    jar.delete('jmap_rtu');
    received = [];
    expect((await renew()).status).toBe(401);
    expect(sentAnywhere('RT-OWN-SERVER')).toEqual([]);
  });

  it('leaves a later sign-in to the configured server with the configured server', async () => {
    config = { jmapServerUrl: 'https://default.example', allowCustomJmapEndpoint: true };
    await twoFactorSignIn('https://own.example');
    // The record of the typed server stays behind; the next sign-in is not one.
    await twoFactorSignIn('https://default.example');
    received = [];
    expect((await renew()).status).toBe(200);
    expect(sentTo('own.example', 'RT-OWN-SERVER')).toEqual([]);
    expect(sentTo('default.example', 'RT-OWN-SERVER')).toHaveLength(1);
  });

  it("renews the desktop app's browser sign-in to a typed server at that server", async () => {
    config = { jmapServerUrl: 'https://default.example', allowCustomJmapEndpoint: true };
    const { stashHandoff } = await import('@/lib/auth/handoff-store');
    const verifier = 'v'.repeat(64);
    const code = await stashHandoff({
      flow: 'desktop-tokens',
      server_url: 'https://own.example',
      server_id: null,
      custom: true,
      password_login: true,
      username: 'me@own.example',
      access_token: 'AT-OWN',
      refresh_token: 'RT-OWN-SERVER',
      expires_in: 3600,
      signed_in_at: Date.now(),
    }, { challenge: createHash('sha256').update(verifier, 'ascii').digest('base64url'), state: 's' });
    const { POST } = await import('@/app/api/auth/desktop-handoff/redeem/route');
    const redeemed = await POST(new NextRequest('https://webmail.example/api/auth/desktop-handoff/redeem', {
      method: 'POST',
      headers: SAME_ORIGIN,
      body: JSON.stringify({ code, code_verifier: verifier, slot: 0, remember: true, allowed_servers: null, custom_servers_allowed: true }),
    }));
    expect(redeemed.status).toBe(200);
    expect(jar.get('jmap_rt')).toBe('RT-OWN-SERVER');

    received = [];
    expect((await renew()).status).toBe(200);
    expect(sentTo('default.example', 'RT-OWN-SERVER')).toEqual([]);
    expect(sentTo('own.example', 'RT-OWN-SERVER')).toHaveLength(1);
  });
});

describe('a sign-in on a slot that still holds the cookies of an earlier account', () => {
  beforeEach(() => {
    vi.resetModules();
    jar = new Map();
    received = [];
    config = { jmapServerUrl: 'https://default.example', oauthClientId: 'webmail', allowCustomJmapEndpoint: true };
    vi.stubGlobal('fetch', vi.fn(providers));
  });
  afterEach(() => {
    issuesRefreshTokens = true;
    vi.unstubAllGlobals();
  });

  /** What a sign-in to a typed server leaves in `slot` when its sign-out never got through. */
  async function leaveBehind(slot: number) {
    const store = await (await import('next/headers')).cookies() as never;
    const { writeSignInStamp } = await import('@/lib/auth/session-age');
    const { writeCustomUpstream } = await import('@/lib/oauth/custom-upstream');
    const { encodeCachedAccessToken } = await import('@/lib/oauth/tokens');
    const suffix = slot === 0 ? '' : `_${slot}`;
    jar.set(`jmap_rt${suffix}`, `RT-EARLIER-${slot}`);
    jar.set(`jmap_rts${suffix}`, 'earlier');
    jar.set(`jmap_at${suffix}`, encodeCachedAccessToken(`AT-EARLIER-${slot}`, 3600)!);
    jar.set(`jmap_idt${suffix}`, `ID-EARLIER-${slot}`);
    writeSignInStamp(store, slot, { signedInAt: 1, refreshToken: `RT-EARLIER-${slot}`, serverId: null, customServer: 'https://earlier.example' });
    writeCustomUpstream(store, slot, { serverUrl: 'https://earlier.example', clientId: 'c' }, true);
    const { encryptSession } = await import('@/lib/auth/crypto');
    const { setStalwartAuthContextInStore } = await import('@/lib/stalwart/auth-context');
    jar.set(`jmap_session${suffix}`, encryptSession('https://earlier.example', 'earlier@earlier.example', 'earlier-pw'));
    setStalwartAuthContextInStore(store, slot, { serverUrl: 'https://earlier.example', username: 'earlier@earlier.example', authHeader: 'Basic ZWFybGllcg==' });
  }

  async function post(route: { POST: (request: NextRequest) => Promise<Response> }, path: string, body: Record<string, unknown>) {
    const res = await route.POST(new NextRequest(`https://webmail.example/api/auth/${path}`, {
      method: 'POST', headers: SAME_ORIGIN, body: JSON.stringify({ slot: 0, ...body }),
    }));
    expect(res.status).toBe(200);
  }

  const redirectUri = 'https://webmail.example/en/auth/callback';
  const signIns: Record<string, () => Promise<void>> = {
    'a password and code': async () => post(await import('@/app/api/auth/totp-token-exchange/route'), 'totp-token-exchange', { serverUrl: 'https://default.example', username: 'me@default.example', password: 'pw', totp: '123456' }),
    'the code exchange': async () => post(await import('@/app/api/auth/token/route'), 'token', { code: 'c', code_verifier: 'v'.repeat(43), redirect_uri: redirectUri }),
    'the server-side provider sign-in': async () => {
      const { encryptPayload } = await import('@/lib/auth/crypto');
      jar.set('sso_pending', encryptPayload({ state: 's', code_verifier: 'v'.repeat(43), redirect_uri: redirectUri, created_at: Date.now() }, 'sso-pending'));
      await post(await import('@/app/api/auth/sso/complete/route'), 'sso/complete', { code: 'c', state: 's' });
    },
    "the desktop app's hand-off": async () => {
      const { stashHandoff } = await import('@/lib/auth/handoff-store');
      const verifier = 'v'.repeat(64);
      const code = await stashHandoff({
        flow: 'desktop-tokens', server_url: 'https://default.example', server_id: null, custom: false,
        access_token: 'AT-OWN', ...(issuesRefreshTokens ? { refresh_token: 'RT-OWN-SERVER' } : {}), expires_in: 3600, signed_in_at: Date.now(),
      }, { challenge: createHash('sha256').update(verifier, 'ascii').digest('base64url'), state: 's' });
      await post(await import('@/app/api/auth/desktop-handoff/redeem/route'), 'desktop-handoff/redeem', { code, code_verifier: verifier, allowed_servers: null });
    },
    'a pasted token': async () => post(await import('@/app/api/auth/session/route'), 'session', { serverUrl: 'https://default.example', username: 'me@default.example', token: 'AT-PASTED' }),
    'a pasted token that is not kept': async () => post(await import('@/app/api/auth/stalwart-context/route'), 'stalwart-context', { serverUrl: 'https://default.example', username: 'me@default.example', authHeader: 'Bearer AT-PASTED', newSignIn: true }),
  };

  const cookiesOf = (slot: number) => [...jar].filter(([name]) => (slot === 0 ? !/_\d+$/.test(name) : name.endsWith(`_${slot}`)));

  it.each(Object.keys(signIns).flatMap((name) => [[name, true], [name, false]] as const))('%s keeps none of them (refresh token issued: %s), and leaves the other slots alone', async (name, issues) => {
    issuesRefreshTokens = issues;
    await leaveBehind(0);
    await leaveBehind(1);
    const earlier = new Map(cookiesOf(0));
    const other = cookiesOf(1);

    await signIns[name]();
    for (const [cookie, value] of cookiesOf(0)) expect(value, cookie).not.toBe(earlier.get(cookie));
    expect(cookiesOf(1)).toEqual(other);

    // The page is loaded again.
    received = [];
    const { PUT } = await import('@/app/api/auth/token/route');
    const reload = await PUT(new NextRequest('https://webmail.example/api/auth/token?slot=0', { method: 'PUT', headers: SAME_ORIGIN }));
    expect(JSON.stringify(await reload.json())).not.toContain('EARLIER');
    expect(sentAnywhere('EARLIER')).toEqual([]);
    expect(reload.status).toBe(issues && !name.startsWith('a pasted token') ? 200 : 401);
  });

  const tokenSignIns = Object.keys(signIns).filter((name) => !name.startsWith('a pasted token'));
  const restore = async (query: string) => {
    const { PUT } = await import('@/app/api/auth/session/route');
    return PUT(new NextRequest(`https://webmail.example/api/auth/session${query}`, { method: 'PUT', headers: SAME_ORIGIN }));
  };

  it.each(tokenSignIns)('%s that never came up leaves the remembered sign-in of the slot to be restored', async (name) => {
    await leaveBehind(0);
    const session = jar.get('jmap_session');
    await signIns[name]();

    // Until then no server helper finds the earlier account in the slot.
    expect(jar.has('jmap_session')).toBe(false);
    expect(jar.has('jmap_stalwart_ctx')).toBe(false);
    // Nobody's account list names the slot: no account is taken from it.
    expect((await restore('')).status).toBe(401);

    const restored = await restore('?slot=0');
    expect(restored.status).toBe(200);
    expect(await restored.json()).toMatchObject({ username: 'earlier@earlier.example', password: 'earlier-pw' });
    expect(jar.get('jmap_session')).toBe(session);
    expect(jar.has('jmap_stalwart_ctx')).toBe(true);
    expect([...jar.values()].filter((value) => value === session)).toHaveLength(1);
  });

  it.each(tokenSignIns)('%s that came up leaves nothing of the earlier remembered sign-in', async (name) => {
    await leaveBehind(0);
    const session = jar.get('jmap_session');
    await signIns[name]();
    await post(await import('@/app/api/auth/stalwart-context/route'), 'stalwart-context', { serverUrl: 'https://default.example', username: 'me@default.example', authHeader: 'Bearer AT-OWN', tokenSignIn: true });

    expect([...jar.values()]).not.toContain(session);
    expect((await restore('?slot=0')).status).toBe(401);
    expect((await renew()).status).toBe(200);
  });

  it.each<[string, (idToken: string) => Promise<void>]>([
    ['the server-side provider sign-in', async (idToken) => {
      const { writeProviderSignInCookies } = await import('@/lib/oauth/provider-sign-in-cookies');
      const store = await (await import('next/headers')).cookies() as never;
      writeProviderSignInCookies(store, 0, { accessToken: 'AT', refreshToken: 'RT', idToken, serverId: null, signedInAt: Date.now(), remember: true }, '');
    }],
    ["the desktop app's hand-off", async (idToken) => {
      const { stashHandoff } = await import('@/lib/auth/handoff-store');
      const verifier = 'v'.repeat(64);
      const code = await stashHandoff({
        flow: 'desktop-tokens', server_url: 'https://default.example', server_id: null, custom: false,
        access_token: 'AT', refresh_token: 'RT', id_token: idToken, expires_in: 3600, signed_in_at: Date.now(),
      }, { challenge: createHash('sha256').update(verifier, 'ascii').digest('base64url'), state: 's' });
      await post(await import('@/app/api/auth/desktop-handoff/redeem/route'), 'desktop-handoff/redeem', { code, code_verifier: verifier, allowed_servers: null });
    }],
  ])('%s keeps no id token that is too large beside the session it sets aside', async (_name, signIn) => {
    await signIn('i'.repeat(2500));
    expect(jar.has('jmap_idt')).toBe(true);
    jar.set('jmap_session', 's'.repeat(1000));
    await signIn('i'.repeat(2500));
    expect(jar.get('jmap_aside')).toBe('s'.repeat(1000));
    expect(jar.has('jmap_idt')).toBe(false);
  });

  it('a sign-out also drops the remembered sign-in an unfinished one set aside', async () => {
    await leaveBehind(0);
    const session = jar.get('jmap_session');
    await signIns['a password and code']();
    const { DELETE } = await import('@/app/api/auth/session/route');
    await DELETE(new NextRequest('https://webmail.example/api/auth/session?slot=0', { method: 'DELETE', headers: SAME_ORIGIN }));
    expect([...jar.values()]).not.toContain(session);
  });

  it('a password that is remembered beside its context stays remembered', async () => {
    await signIns['a pasted token']();
    const session = jar.get('jmap_session');
    await post(await import('@/app/api/auth/stalwart-context/route'), 'stalwart-context', { serverUrl: 'https://default.example', username: 'me@default.example', authHeader: 'Bearer AT-PASTED', newSignIn: true, sessionKept: true });
    expect(jar.get('jmap_session')).toBe(session);
  });

  it("a renewal of the slot's own sign-in keeps its context", async () => {
    await signIns['a password and code']();
    await post(await import('@/app/api/auth/stalwart-context/route'), 'stalwart-context', { serverUrl: 'https://default.example', username: 'me@default.example', authHeader: 'Bearer AT-OWN' });
    const context = jar.get('jmap_stalwart_ctx');
    expect(context).toBeTruthy();
    expect((await renew()).status).toBe(200);
    expect(jar.get('jmap_stalwart_ctx')).toBe(context);
  });

  it.each([
    ['a password', 'https://earlier.example', 'Basic bWU6cHc='],
    ['a token of another server', 'https://default.example', 'Bearer AT-PASTED'],
  ])("%s sent as the slot's context leaves the token sign-in's record of its account alone", async (_name, serverUrl, authHeader) => {
    await leaveBehind(0);
    const stamp = jar.get('jmap_signed_in');
    await post(await import('@/app/api/auth/stalwart-context/route'), 'stalwart-context', { serverUrl, username: 'me@default.example', authHeader });
    expect(jar.get('jmap_signed_in')).toBe(stamp);
    expect(jar.get('jmap_rt')).toBe('RT-EARLIER-0');
  });
});

/** A password + two-factor sign-in to `serverUrl`, which the stubbed server accepts. */
async function twoFactorSignIn(serverUrl: string) {
  const { POST } = await import('@/app/api/auth/totp-token-exchange/route');
  const signIn = await POST(new NextRequest('https://webmail.example/api/auth/totp-token-exchange', {
    method: 'POST',
    headers: SAME_ORIGIN,
    body: JSON.stringify({ serverUrl, username: 'me@own.example', password: 'pw', totp: '123456', slot: 0 }),
  }));
  expect(signIn.status).toBe(200);
  expect(jar.get('jmap_rt')).toBe('RT-OWN-SERVER');
}
