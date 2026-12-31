// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createHash } from 'crypto';
import { NextRequest } from 'next/server';

// The phone app never gets a server that is only an extra account (#1687),
// not even next to a sign-in to another server in this browser: the app has
// no extra accounts. Every route that hands the phone a sign-in refuses it:
// the provider sign-in (sso start and complete), the password hand-off
// (handoff create and redeem), pairing with its step-up (pair create, sso
// start and reauth complete, pair redeem) and renewals through the token
// proxy (pair token). An ordinary server goes through each of them as before.

vi.mock('@/lib/auth/session-secret', () => ({
  getSessionSecret: () => 's'.repeat(64),
  hasSessionSecret: () => true,
}));
vi.mock('@/lib/logger', () => ({ logger: { warn: vi.fn(), error: vi.fn(), debug: vi.fn(), info: vi.fn() } }));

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
const config = vi.hoisted(() => ({ values: {} as Record<string, unknown> }));
vi.mock('@/lib/admin/config-manager', () => ({
  configManager: {
    ensureLoaded: async () => {},
    get: (key: string, fallback: unknown) => (key in config.values ? config.values[key] : fallback),
  },
}));

// The browser's sign-ins, by cookie slot.
const contexts = vi.hoisted(() => new Map<number, { serverUrl: string; username: string; authHeader: string }>());
vi.mock('@/lib/stalwart/auth-context', async (original) => ({
  ...(await original<object>()),
  readCurrentStalwartAuthContext: async (_store: unknown, slot: number) => contexts.get(slot) ?? null,
}));
vi.mock('@/lib/stalwart/server-fetch', async (original) => ({
  ...(await original<object>()),
  isTrustedJmapServerUrl: async () => true,
}));
vi.mock('@/lib/auth/verify-jmap-auth', async (original) => ({
  ...(await original<object>()),
  fetchJmapSessionIdentity: async (serverUrl: string, authHeader: string) => {
    if (authHeader !== 'Bearer primary') throw new Error('signed out');
    return { serverUrl, addresses: ['bob@family.test'] };
  },
  verifyJmapIdentity: async () => ({}),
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
  getTokenEndpoint: async (serverId?: string | null) => `${serverId === 'extern' ? PROXY : MAIN}/auth/token`,
  hasClientSecret: () => false,
  getClientSecret: () => '',
  getDiscoveryValidator: () => undefined,
  DEFAULT_CLIENT_ID: 'webmail',
}));
vi.mock('@/lib/oauth/discovery', async (original) => ({
  ...(await original<object>()),
  discoverOAuth: async (url: string) => ({ authorization_endpoint: `${url}/authorize` }),
}));

const mintGrantWithPassword = vi.hoisted(() => vi.fn());
const disposeUnusedGrant = vi.hoisted(() => vi.fn());
vi.mock('@/lib/auth/pair-grant', () => ({
  mintGrantWithPassword: (...args: unknown[]) => mintGrantWithPassword(...args),
  disposeUnusedGrant: (...args: unknown[]) => disposeUnusedGrant(...args),
}));

import { encryptPayload } from '@/lib/auth/crypto';
import { resetHandoffStoreForTests, stashHandoff } from '@/lib/auth/handoff-store';
import { createPairingCode, resetPairingStoreForTests, stashGrant, type PairingGrant } from '@/lib/auth/pairing-store';
import { pairingOwner } from '@/lib/auth/pair-reauth';
import { sealPhoneRefreshToken } from '@/lib/auth/pair-bundle';
import { setStoreForTests } from '@/lib/shared-store';
import { resetLocalStoreForTests } from '@/lib/shared-store/local';
import { POST as ssoStart } from '@/app/api/auth/sso/start/route';
import { POST as ssoComplete } from '@/app/api/auth/sso/complete/route';
import { POST as reauthComplete } from '@/app/api/auth/reauth/sso/complete/route';
import { POST as handoffCreate } from '@/app/api/auth/handoff/create/route';
import { POST as handoffRedeem } from '@/app/api/auth/handoff/redeem/route';
import { POST as pairCreate } from '@/app/api/auth/pair/create/route';
import { POST as pairRedeem } from '@/app/api/auth/pair/redeem/route';
import { POST as pairToken } from '@/app/api/auth/pair/token/route';

const ORIGIN = 'https://webmail.example';
const PHONE = 'bulwarkmobile://auth/callback';
const VERIFIER = 'v'.repeat(64);
const CHALLENGE = createHash('sha256').update(VERIFIER, 'ascii').digest('base64url');
const REFUSED = { error: 'primary_sign_in_required' };

let client = 0;
async function call(route: (request: NextRequest) => Promise<Response>, path: string, body: Record<string, unknown>) {
  const res = await route(new NextRequest(`${ORIGIN}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: ORIGIN, host: 'webmail.example', 'sec-fetch-site': 'same-origin', 'x-forwarded-for': `198.51.100.${client}` },
    body: JSON.stringify(body),
  }));
  return { status: res.status, cacheControl: res.headers.get('cache-control'), body: await res.json() as Record<string, unknown> };
}

/** A sign-in to the main server in slot 0, which doesn't make the phone's sign-in allowed. */
function signedInToMain() {
  contexts.set(0, { serverUrl: MAIN, username: 'bob@family.test', authHeader: 'Bearer primary' });
}

function oauthGrant(serverId: string, serverUrl: string): PairingGrant {
  return {
    flow: 'oauth', serverUrl, serverId, accessToken: 'at', refreshToken: 'rt', expiresIn: 3600, issuedAt: Date.now(),
    tokenEndpoint: `${serverUrl}/auth/token`, clientId: 'webmail', confidential: false, trusted: true,
  };
}

let fetched: string[];

beforeEach(() => {
  client += 1;
  jar.clear();
  contexts.clear();
  resetLocalStoreForTests();
  setStoreForTests(null);
  resetHandoffStoreForTests();
  resetPairingStoreForTests();
  config.values = {
    jmapServerUrl: MAIN,
    jmapServers: [
      { id: 'main', label: 'Family', url: MAIN },
      { id: 'extern', label: 'External', url: PROXY, extraAccountOnly: true },
    ],
    oauthClientId: 'webmail',
  };
  exchangeCodeForTokens.mockReset().mockResolvedValue({ access_token: 'at', refresh_token: 'rt-new', expires_in: 3600 });
  mintGrantWithPassword.mockReset().mockImplementation(async (opts: { serverUrl: string; serverId: string | null }) => ({
    ok: true, grant: oauthGrant(opts.serverId ?? 'main', opts.serverUrl),
  }));
  disposeUnusedGrant.mockReset();
  fetched = [];
  vi.stubGlobal('fetch', vi.fn(async (url: unknown) => {
    fetched.push(String(url));
    return Response.json({ access_token: 'at-2', refresh_token: 'rt-2', expires_in: 3600 });
  }));
  return () => vi.unstubAllGlobals();
});

describe('POST /api/auth/sso/start', () => {
  const start = (serverId: string, extra: Record<string, unknown> = {}) => call(ssoStart, '/api/auth/sso/start', {
    redirect_uri: `${ORIGIN}/en/auth/callback`, server_id: serverId, ...extra,
  });
  const forPhone = { mobile_redirect_uri: PHONE, mobile_state: 'm', mobile_code_challenge: CHALLENGE };

  it('does not send the phone to the provider of an extra-only server, even next to a sign-in to the main one', async () => {
    signedInToMain();
    const res = await start('extern', forPhone);
    expect(res.status).toBe(403);
    expect(res.body).toEqual(REFUSED);
    expect(res.cacheControl).toBe('no-store');
    expect(jar.has('sso_pending')).toBe(false);
  });

  it('does not start the step-up that would pair a phone to an extra-only server', async () => {
    const res = await start('extern', { purpose: 'reauth', slot: 1 });
    expect(res.status).toBe(403);
    expect(res.body).toEqual(REFUSED);
    expect(jar.has('sso_pending')).toBe(false);
  });

  it('sends the phone and the step-up to the main server\'s provider as before', async () => {
    expect((await start('main', forPhone)).body.authorize_url).toMatch(/^https:\/\/mail\.family\.test\/authorize\?/);
    expect((await start('main', { purpose: 'reauth', slot: 1 })).status).toBe(200);
  });

  it('still starts a browser sign-in to an extra-only server, which sso/complete checks', async () => {
    expect((await start('extern')).status).toBe(200);
  });
});

describe('POST /api/auth/sso/complete for the phone', () => {
  function pending(serverId: string) {
    jar.set('sso_pending', encryptPayload({
      state: 'state-1', code_verifier: VERIFIER, redirect_uri: `${ORIGIN}/en/auth/callback`, created_at: Date.now(),
      server_id: serverId, mobile_redirect_uri: PHONE, mobile_state: 'm', mobile_code_challenge: CHALLENGE,
    }, 'sso-pending'));
  }
  const complete = () => call(ssoComplete, '/api/auth/sso/complete', { code: 'code-1', state: 'state-1', slot: 1 });

  it('refuses an extra-only server before the code is redeemed, even next to a sign-in to the main one', async () => {
    signedInToMain();
    pending('extern');
    const res = await complete();
    expect(res.status).toBe(403);
    expect(res.body).toEqual(REFUSED);
    expect(exchangeCodeForTokens).not.toHaveBeenCalled();
    expect(jar.has('sso_pending')).toBe(false);
  });

  it('parks the sign-in to the main server for the phone as before', async () => {
    pending('main');
    const res = await complete();
    expect(res.status).toBe(200);
    expect(res.body.server_url).toBe(MAIN);
    expect(res.body.mobile_handoff_code).toEqual(expect.any(String));
  });
});

describe('POST /api/auth/handoff/create', () => {
  const create = (serverUrl: string) => call(handoffCreate, '/api/auth/handoff/create', {
    code_challenge: CHALLENGE, state: 'm', server_url: serverUrl, username: 'bob@gmx.test', password: 'secret',
  });

  it('does not park a password for an extra-only server', async () => {
    signedInToMain();
    const res = await create(PROXY);
    expect(res.status).toBe(403);
    expect(res.body).toEqual(REFUSED);
    expect(res.cacheControl).toBe('no-store');
  });

  it('parks one for the main server as before', async () => {
    const res = await create(MAIN);
    expect(res.status).toBe(200);
    expect(res.body.code).toEqual(expect.any(String));
  });
});

describe('POST /api/auth/handoff/redeem', () => {
  const parked = (serverUrl: string) => stashHandoff(
    { flow: 'password', server_url: serverUrl, username: 'bob@gmx.test', password: 'secret' },
    { challenge: CHALLENGE, state: 'm' },
  );
  const redeem = (code: string) => call(handoffRedeem, '/api/auth/handoff/redeem', { code, code_verifier: VERIFIER });

  it('does not hand the phone a sign-in to an extra-only server parked before', async () => {
    const res = await redeem(await parked(PROXY));
    expect(res.status).toBe(403);
    expect(res.body).toEqual(REFUSED);
  });

  it('hands over a sign-in to the main server as before', async () => {
    const res = await redeem(await parked(MAIN));
    expect(res.status).toBe(200);
    expect(res.body.password).toBe('secret');
  });
});

describe('POST /api/auth/pair/create', () => {
  const create = () => call(pairCreate, '/api/auth/pair/create', { slot: 1, webmail_base: ORIGIN, password: 'secret' });

  it('does not pair a phone to a slot signed in to an extra-only server, and spends no password', async () => {
    signedInToMain();
    contexts.set(1, { serverUrl: PROXY, username: 'bob@gmx.test', authHeader: 'Basic x' });
    const res = await create();
    expect(res.status).toBe(403);
    expect(res.body).toEqual(REFUSED);
    expect(mintGrantWithPassword).not.toHaveBeenCalled();
  });

  it('pairs one to a slot signed in to the main server as before', async () => {
    contexts.set(1, { serverUrl: MAIN, username: 'bob@family.test', authHeader: 'Basic x' });
    const res = await create();
    expect(res.status).toBe(200);
    expect(res.body.pairing_code).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe('POST /api/auth/reauth/sso/complete', () => {
  function pending(serverId: string) {
    jar.set('sso_pending', encryptPayload({
      state: 'state-1', code_verifier: VERIFIER, redirect_uri: `${ORIGIN}/en/auth/callback`, created_at: Date.now(),
      server_id: serverId, purpose: 'reauth', slot: 1,
    }, 'sso-pending'));
  }
  const complete = () => call(reauthComplete, '/api/auth/reauth/sso/complete', { code: 'code-1', state: 'state-1' });

  it('does not mint a phone grant for an extra-only server', async () => {
    contexts.set(1, { serverUrl: PROXY, username: 'bob@gmx.test', authHeader: 'Bearer x' });
    pending('extern');
    const res = await complete();
    expect(res.status).toBe(403);
    expect(res.body).toEqual(REFUSED);
    expect(exchangeCodeForTokens).not.toHaveBeenCalled();
  });

  it('mints one for the main server as before', async () => {
    contexts.set(1, { serverUrl: MAIN, username: 'bob@family.test', authHeader: 'Bearer x' });
    pending('main');
    const res = await complete();
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ ok: true });
  });
});

describe('POST /api/auth/pair/redeem', () => {
  async function code(grant: PairingGrant) {
    const owner = pairingOwner(1, 'bob');
    const pairing = await createPairingCode(await stashGrant(grant, owner), owner, ORIGIN);
    return pairing!.code;
  }
  const redeem = (pairingCode: string) => call(pairRedeem, '/api/auth/pair/redeem', { pairing_code: pairingCode });

  it('does not hand the phone a grant for an extra-only server minted before, and drops it', async () => {
    const grant = oauthGrant('extern', PROXY);
    const res = await redeem(await code(grant));
    expect(res.status).toBe(403);
    expect(res.body).toEqual(REFUSED);
    expect(res.cacheControl).toBe('no-store');
    expect(disposeUnusedGrant).toHaveBeenCalledWith(grant);
  });

  it('hands over a grant for the main server as before', async () => {
    const res = await redeem(await code(oauthGrant('main', MAIN)));
    expect(res.status).toBe(200);
    expect(res.body.server_url).toBe(MAIN);
  });
});

describe('POST /api/auth/pair/token', () => {
  async function refresh(serverId: string | null, serverUrl: string) {
    const sealed = sealPhoneRefreshToken({
      refreshToken: 'rt', serverId, clientId: 'webmail', tokenEndpoint: `${serverUrl}/auth/token`, trusted: true,
    });
    const res = await pairToken(new NextRequest(`${ORIGIN}/api/auth/pair/token`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: sealed }).toString(),
    }));
    return { status: res.status, body: await res.json() as Record<string, unknown> };
  }

  it('signs a phone paired to an extra-only server out instead of renewing it', async () => {
    const res = await refresh('extern', PROXY);
    expect(res).toEqual({ status: 400, body: { error: 'invalid_grant' } });
    expect(fetched).toEqual([]);
  });

  it('knows the server of a password grant by its token endpoint', async () => {
    expect((await refresh(null, PROXY)).body).toEqual({ error: 'invalid_grant' });
    expect(fetched).toEqual([]);
  });

  it('renews a phone paired to the main server as before', async () => {
    const res = await refresh('main', MAIN);
    expect(res.status).toBe(200);
    expect(res.body.access_token).toBe('at-2');
    expect(fetched).toEqual([`${MAIN}/auth/token`]);
  });
});
