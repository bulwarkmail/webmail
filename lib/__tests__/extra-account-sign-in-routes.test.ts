// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createHash } from 'crypto';
import { NextRequest } from 'next/server';

// A server that is only an extra account (#1687) signs this browser in only
// next to a sign-in to another server here, whichever route the sign-in
// takes: a password with a second factor, a provider's code, an SSO
// callback, the web app's and the desktop app's hand-offs, and the sign-in
// context. A context that only renews the slot's own sign-in needs none.
// The phone never gets such a server (extra-account-phone-routes.test.ts).

vi.mock('@/lib/auth/session-secret', () => ({
  getSessionSecret: () => 's'.repeat(64),
  hasSessionSecret: () => true,
}));
vi.mock('@/lib/logger', () => ({ logger: { warn: vi.fn(), error: vi.fn(), debug: vi.fn(), info: vi.fn() } }));
vi.mock('@/lib/telemetry/login-tracker', () => ({ recordLogin: () => {} }));

const jar = vi.hoisted(() => new Map<string, string>());
const cookieStore = vi.hoisted(() => ({
  get: (name: string) => (jar.has(name) ? { name, value: jar.get(name)! } : undefined),
  set: (name: string, value: string, options?: { maxAge?: number }) => { if (options?.maxAge === 0) jar.delete(name); else jar.set(name, value); },
  delete: (arg: string | { name: string }) => { jar.delete(typeof arg === 'string' ? arg : arg.name); },
  getAll: () => [...jar].map(([name, value]) => ({ name, value })),
  has: (name: string) => jar.has(name),
}));
vi.mock('next/headers', () => ({ cookies: async () => cookieStore }));

const MAIN = 'https://mail.family.test';
const PROXY = 'https://proxy.family.test';
const SECRET = 'a-shared-secret-of-at-least-32-characters!';
const config = vi.hoisted(() => ({ values: {} as Record<string, unknown> }));
vi.mock('@/lib/admin/config-manager', () => ({
  configManager: {
    ensureLoaded: async () => {},
    get: (key: string, fallback: unknown) => (key in config.values ? config.values[key] : fallback),
  },
}));

// The browser's sign-ins, by cookie slot: slot 0 holds the primary one when a test puts it there.
const contexts = vi.hoisted(() => new Map<number, { serverUrl: string; username: string; authHeader: string }>());
vi.mock('@/lib/stalwart/auth-context', async (original) => ({
  ...(await original<object>()),
  readCurrentStalwartAuthContext: async (_store: unknown, slot: number) => contexts.get(slot) ?? null,
}));

const checked = vi.hoisted(() => [] as { serverUrl: string; authHeader: string; extraHeaders?: Record<string, string> }[]);
vi.mock('@/lib/auth/verify-jmap-auth', async (original) => ({
  ...(await original<object>()),
  // The primary sign-in still works at its server.
  fetchJmapSessionIdentity: async (serverUrl: string, authHeader: string) => {
    if (authHeader !== 'Bearer primary') throw new Error('signed out');
    return { serverUrl, addresses: ['bob@family.test'] };
  },
  resolveJmapIdentity: async (serverUrl: string, authHeader: string, username: string, options: { extraHeaders?: Record<string, string> } = {}) => {
    checked.push({ serverUrl, authHeader, extraHeaders: options.extraHeaders });
    return { serverUrl, accountName: username };
  },
}));

const exchangeCodeForTokens = vi.hoisted(() => vi.fn());
vi.mock('@/lib/oauth/token-exchange', () => ({
  exchangeCodeForTokens: (...args: unknown[]) => exchangeCodeForTokens(...args),
  getRequiredConfig: (serverId?: string | null) => ({
    clientId: 'webmail',
    serverUrl: serverId === 'extern' ? PROXY : MAIN,
    discoveryUrl: serverId === 'extern' ? PROXY : MAIN,
    serverId: serverId ?? undefined,
  }),
  getMetadata: async () => ({}),
  getTokenEndpoint: async () => `${MAIN}/auth/token`,
  getClientSecret: () => '',
  hasClientSecret: () => false,
  getDiscoveryValidator: () => undefined,
  buildOAuthRequest: (fields: Record<string, string>) => ({ headers: {}, body: new URLSearchParams(fields).toString(), clientAuth: 'none' }),
  defaultClientOptions: async () => ({ fallbackClientId: 'webmail' }),
  DEFAULT_CLIENT_ID: 'webmail',
}));
vi.mock('@/lib/oauth/discovery', async (original) => ({
  ...(await original<object>()),
  discoverOAuth: async () => ({ revocation_endpoint: `${PROXY}/revoke` }),
}));

import { encryptPayload, encryptSession } from '@/lib/auth/crypto';
import { writeSignInStamp } from '@/lib/auth/session-age';
import { sessionCookieName } from '@/lib/auth/session-cookie';
import { refreshTokenCookieName } from '@/lib/oauth/tokens';
import { stalwartAuthContextCookieName } from '@/lib/stalwart/auth-context';
import { resetHandoffStoreForTests, stashHandoff } from '@/lib/auth/handoff-store';
import { holdWebAppSignIn, newWebAppState, parkWebAppSignIn, takeWebAppSignIn } from '@/lib/auth/web-app-handoff';
import { setStoreForTests } from '@/lib/shared-store';
import { resetLocalStoreForTests } from '@/lib/shared-store/local';
import { POST as totpExchange } from '@/app/api/auth/totp-token-exchange/route';
import { POST as tokenExchange } from '@/app/api/auth/token/route';
import { POST as ssoComplete } from '@/app/api/auth/sso/complete/route';
import { POST as webAppRedeem } from '@/app/api/auth/handoff/web-app/route';
import { POST as desktopRedeem } from '@/app/api/auth/desktop-handoff/redeem/route';
import { POST as desktopCheck } from '@/app/api/auth/desktop-handoff/check/route';
import { POST as desktopPark } from '@/app/api/auth/desktop-handoff/park/route';
import { POST as ssoStart } from '@/app/api/auth/sso/start/route';
import { POST as stalwartContext } from '@/app/api/auth/stalwart-context/route';
import { stalwartAuthenticated } from './helpers/stalwart-login';

const ORIGIN = 'https://webmail.example';
const VERIFIER = 'v'.repeat(64);
const CHALLENGE = createHash('sha256').update(VERIFIER, 'ascii').digest('base64url');
const BASIC = `Basic ${Buffer.from('bob@gmx.test:secret').toString('base64')}`;

let client = 0;
async function call(route: (request: NextRequest) => Promise<Response>, path: string, body: Record<string, unknown>) {
  const res = await route(new NextRequest(`${ORIGIN}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: ORIGIN, host: 'webmail.example', 'sec-fetch-site': 'same-origin', 'x-forwarded-for': `198.51.100.${client}` },
    body: JSON.stringify(body),
  }));
  return { status: res.status, body: await res.json() as Record<string, unknown> };
}

function signedInToMain() {
  contexts.set(0, { serverUrl: MAIN, username: 'bob@family.test', authHeader: 'Bearer primary' });
}

/** The cookies a sign-in left, leaving out the one of the primary sign-in a test set up. */
const signInCookies = () => [...jar.keys()].filter((name) => /^jmap_(rt|session|idt|at|ctx|srv)/.test(name) || name.startsWith('stalwart'));

type Fetched = { url: string; headers: Record<string, string> };
let fetched: Fetched[];

beforeEach(() => {
  client += 1;
  jar.clear();
  contexts.clear();
  checked.length = 0;
  resetLocalStoreForTests();
  setStoreForTests(null);
  resetHandoffStoreForTests();
  config.values = {
    jmapServerUrl: MAIN,
    jmapServers: [
      { id: 'main', label: 'Family', url: MAIN },
      { id: 'extern', label: 'External', url: PROXY, extraAccountOnly: true },
    ],
    oauthClientId: 'webmail',
    loginGrantSecret: SECRET,
  };
  exchangeCodeForTokens.mockReset().mockResolvedValue({ access_token: 'at', refresh_token: 'rt-new', expires_in: 3600 });
  fetched = [];
  vi.stubGlobal('fetch', vi.fn(async (url: unknown, init?: RequestInit) => {
    fetched.push({ url: String(url), headers: (init?.headers ?? {}) as Record<string, string> });
    if (String(url).endsWith('/api/auth')) return Response.json(stalwartAuthenticated(init?.body, 'code-1'));
    if (String(url).endsWith('/auth/token')) return Response.json({ access_token: 'at', refresh_token: 'rt-new', expires_in: 3600 });
    return new Response('{}', { status: 200 });
  }));
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('POST /api/auth/totp-token-exchange', () => {
  const login = (serverUrl: string) => call(totpExchange, '/api/auth/totp-token-exchange', {
    serverUrl, username: 'bob@gmx.test', password: 'secret', totp: '123456', slot: 1,
  });

  it('refuses an extra-only server without a sign-in to another one, before the password goes anywhere', async () => {
    const res = await login(PROXY);
    expect(res.status).toBe(403);
    expect(res.body).toEqual({ error: 'primary_sign_in_required' });
    expect(fetched).toEqual([]);
    expect(signInCookies()).toEqual([]);
  });

  it('signs in next to a sign-in to the main server, with the login grant on the password check', async () => {
    signedInToMain();
    const res = await login(PROXY);
    expect(res.status).toBe(200);
    expect(fetched.map((f) => f.url)).toEqual([`${PROXY}/api/auth`, `${PROXY}/auth/token`]);
    expect(fetched[0].headers['X-Bulwark-Login-Grant']).toMatch(/^bwg1\./);
    expect(fetched[1].headers['X-Bulwark-Login-Grant']).toBeUndefined();
    expect(jar.get(refreshTokenCookieName(1))).toBe('rt-new');
  });

  it('signs in to the main server as before', async () => {
    const res = await login(MAIN);
    expect(res.status).toBe(200);
    expect(fetched[0].headers['X-Bulwark-Login-Grant']).toBeUndefined();
  });
});

describe('POST /api/auth/token', () => {
  const exchange = (serverId: string) => call(tokenExchange, '/api/auth/token', {
    code: 'code-1', code_verifier: VERIFIER, redirect_uri: `${ORIGIN}/en/auth/callback`, slot: 1, server_id: serverId,
  });

  it('refuses a provider code for an extra-only server without a sign-in to another one, and spends nothing', async () => {
    const res = await exchange('extern');
    expect(res.status).toBe(403);
    expect(exchangeCodeForTokens).not.toHaveBeenCalled();
    expect(signInCookies()).toEqual([]);
  });

  it('takes it next to a sign-in to the main server', async () => {
    signedInToMain();
    const res = await exchange('extern');
    expect(res.status).toBe(200);
    expect(jar.get(refreshTokenCookieName(1))).toBe('rt-new');
  });

  it('takes a code for the main server as before', async () => {
    expect((await exchange('main')).status).toBe(200);
  });
});

describe('POST /api/auth/sso/complete', () => {
  function pending(serverId: string, extra: Record<string, unknown> = {}) {
    jar.set('sso_pending', encryptPayload({
      state: 'state-1', code_verifier: VERIFIER, redirect_uri: `${ORIGIN}/en/auth/callback`, created_at: Date.now(), server_id: serverId, ...extra,
    }, 'sso-pending'));
  }
  const complete = () => call(ssoComplete, '/api/auth/sso/complete', { code: 'code-1', state: 'state-1', slot: 1 });

  it('refuses to sign this browser in to an extra-only server without a sign-in to another one', async () => {
    pending('extern');
    const res = await complete();
    expect(res.status).toBe(403);
    expect(exchangeCodeForTokens).not.toHaveBeenCalled();
    expect(signInCookies()).toEqual([]);
    expect(jar.has('sso_pending')).toBe(false);
  });

  it('signs it in next to a sign-in to the main server', async () => {
    signedInToMain();
    pending('extern');
    const res = await complete();
    expect(res.status).toBe(200);
    expect(jar.get(refreshTokenCookieName(1))).toBe('rt-new');
  });

  it('hands a phone a sign-in to the main server without asking this browser', async () => {
    pending('main', { mobile_redirect_uri: 'bulwarkmobile://auth/callback', mobile_state: 'm' });
    const res = await complete();
    expect(res.status).toBe(200);
    expect(res.body.server_url).toBe(MAIN);
    expect(signInCookies()).toEqual([]);
  });
});

describe('POST /api/auth/handoff/web-app', () => {
  async function parked(serverId: string, serverUrl: string) {
    const state = newWebAppState();
    await holdWebAppSignIn(state, {}, CHALLENGE);
    const taken = await takeWebAppSignIn(state);
    const code = await parkWebAppSignIn(state, CHALLENGE, {
      server_url: serverUrl, server_id: serverId, access_token: 'at', refresh_token: 'rt-new', expires_in: 3600, signed_in_at: Date.now(), remember: true,
    }, taken!.deadline);
    return { state, code };
  }
  const redeem = ({ state, code }: { state: string; code: string }) =>
    call(webAppRedeem, '/api/auth/handoff/web-app', { state, code, code_verifier: VERIFIER, slot: 1 });

  it('refuses to sign the web app in to an extra-only server without a sign-in to another one in it', async () => {
    const res = await redeem(await parked('extern', PROXY));
    expect(res.status).toBe(403);
    expect(res.body.access_token).toBeUndefined();
    expect(signInCookies()).toEqual([]);
  });

  it('signs it in next to a sign-in to the main server', async () => {
    signedInToMain();
    const res = await redeem(await parked('extern', PROXY));
    expect(res.status).toBe(200);
    expect(jar.get(refreshTokenCookieName(1))).toBe('rt-new');
  });
});

describe('POST /api/auth/desktop-handoff/redeem', () => {
  async function parkedTokens(serverId: string, serverUrl: string) {
    return stashHandoff({
      flow: 'desktop-tokens', server_url: serverUrl, server_id: serverId, custom: false,
      access_token: 'at', refresh_token: 'rt-new', expires_in: 3600, signed_in_at: Date.now(),
    }, { challenge: CHALLENGE, state: 'state-1' });
  }
  const redeem = (code: string) => call(desktopRedeem, '/api/auth/desktop-handoff/redeem', {
    code, code_verifier: VERIFIER, slot: 1, remember: true, allowed_servers: null, custom_servers_allowed: true,
  });

  it('refuses to sign the app in to an extra-only server without a sign-in to another one in it, and revokes the token', async () => {
    const res = await redeem(await parkedTokens('extern', PROXY));
    expect(res.status).toBe(403);
    expect(res.body.access_token).toBeUndefined();
    expect(signInCookies()).toEqual([]);
    expect(fetched.map((f) => f.url)).toEqual([`${PROXY}/revoke`]);
  });

  it('signs it in next to a sign-in to the main server', async () => {
    signedInToMain();
    const res = await redeem(await parkedTokens('extern', PROXY));
    expect(res.status).toBe(200);
    expect(jar.get(refreshTokenCookieName(1))).toBe('rt-new');
  });
});

describe('the desktop app\'s sign-in in the browser', () => {
  const password = { server_url: PROXY, server_id: 'extern', username: 'bob@gmx.test', password: 'secret' };

  it.each([
    ['check', desktopCheck],
    ['park', desktopPark],
  ])('%s sends no password for an extra-only server anywhere', async (name, route) => {
    signedInToMain();
    const res = await call(route, `/api/auth/desktop-handoff/${name}`, { ...password, code_challenge: CHALLENGE, state: 'state-1' });
    expect(res).toEqual({ status: 403, body: { error: 'primary_sign_in_required' } });
    expect(checked).toEqual([]);
    expect(fetched).toEqual([]);
  });

  it('redeem hands the app no password for one without a sign-in to another server in it', async () => {
    const code = await stashHandoff({ flow: 'desktop-password', server_url: PROXY, server_id: 'extern', custom: false, username: 'bob@gmx.test', password: 'secret' }, { challenge: CHALLENGE, state: 'state-1' });
    const res = await call(desktopRedeem, '/api/auth/desktop-handoff/redeem', { code, code_verifier: VERIFIER, slot: 1, allowed_servers: null });
    expect(res.status).toBe(403);
    expect(res.body.password).toBeUndefined();
  });

  it('is not started at the provider for one', async () => {
    const res = await call(ssoStart, '/api/auth/sso/start', {
      server_id: 'extern', redirect_uri: `${ORIGIN}/en/auth/callback`, mobile_redirect_uri: 'http://127.0.0.1:49152/bulwark-desktop/callback', mobile_state: 'state-1', mobile_code_challenge: CHALLENGE,
    });
    expect(res.status).toBe(403);
    expect(res.body.error).toBe('primary_sign_in_required');
  });
});

describe('POST /api/auth/stalwart-context', () => {
  const context = (authHeader: string, username = 'bob@gmx.test') =>
    call(stalwartContext, '/api/auth/stalwart-context', { serverUrl: PROXY, username, authHeader, slot: 1 });

  it('refuses a new sign-in to an extra-only server without a sign-in to another one, and keeps nothing', async () => {
    const res = await context(BASIC);
    expect(res.status).toBe(403);
    expect(res.body).toEqual({ error: 'primary_sign_in_required' });
    expect(checked).toEqual([]);
    expect(jar.has(stalwartAuthContextCookieName(1))).toBe(false);
  });

  it('takes it next to a sign-in to the main server, with the login grant on the password check', async () => {
    signedInToMain();
    const res = await context(BASIC);
    expect(res.status).toBe(200);
    expect(checked).toHaveLength(1);
    expect(checked[0].extraHeaders?.['X-Bulwark-Login-Grant']).toMatch(/^bwg1\./);
  });

  it('renews the slot\'s own password sign-in to it without one', async () => {
    jar.set(sessionCookieName(1), encryptSession(PROXY, 'bob@gmx.test', 'secret'));
    const res = await context(BASIC);
    expect(res.status).toBe(200);
    expect(checked[0].extraHeaders).toEqual({});
  });

  it('does not count the slot\'s sign-in for another login on the same server', async () => {
    jar.set(sessionCookieName(1), encryptSession(PROXY, 'bob@gmx.test', 'secret'));
    const other = `Basic ${Buffer.from('eve@gmx.test:other').toString('base64')}`;
    expect((await context(other, 'eve@gmx.test')).status).toBe(403);
  });

  it('renews the slot\'s own provider sign-in to it without one', async () => {
    jar.set(refreshTokenCookieName(1), 'rt-1');
    writeSignInStamp(cookieStore as never, 1, { signedInAt: Date.now(), refreshToken: 'rt-1', serverId: 'extern' });
    expect((await context('Bearer renewed')).status).toBe(200);
  });

  it('does not count a provider sign-in to another server', async () => {
    jar.set(refreshTokenCookieName(1), 'rt-1');
    writeSignInStamp(cookieStore as never, 1, { signedInAt: Date.now(), refreshToken: 'rt-1', serverId: 'main' });
    expect((await context('Bearer renewed')).status).toBe(403);
  });
});
