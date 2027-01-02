// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createHash } from 'crypto';
import { NextRequest } from 'next/server';

let sessionSecret = 's'.repeat(64);
vi.mock('@/lib/auth/session-secret', () => ({
  getSessionSecret: () => sessionSecret,
  hasSessionSecret: () => sessionSecret.length > 0,
}));

const loggerWarn = vi.hoisted(() => vi.fn());
vi.mock('@/lib/logger', () => ({
  logger: { warn: loggerWarn, error: () => {}, info: () => {}, debug: () => {} },
}));
vi.mock('@/lib/telemetry/login-tracker', () => ({ recordLogin: () => {} }));

const cookieJar = vi.hoisted(() => new Map<string, string>());
const cookieStore = {
  get: (name: string) => (cookieJar.has(name) ? { name, value: cookieJar.get(name)! } : undefined),
  set: (name: string, value: string) => { cookieJar.set(name, value); },
  delete: (arg: string | { name: string }) => { cookieJar.delete(typeof arg === 'string' ? arg : arg.name); },
  getAll: () => [...cookieJar.entries()].map(([name, value]) => ({ name, value })),
};
vi.mock('next/headers', () => ({ cookies: async () => cookieStore }));

const config = vi.hoisted(() => ({} as Record<string, unknown>));
vi.mock('@/lib/admin/config-manager', () => ({
  configManager: {
    ensureLoaded: async () => {},
    get: (key: string, fallback: unknown) => (key in config ? config[key] : fallback),
    getPolicy: () => ({}),
  },
}));

let injectedLiteClientId: string | null = null;
vi.mock('@/lib/lite', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/lite')>();
  return { ...actual, getLiteInjectedClientId: () => injectedLiteClientId };
});

interface Call { url: string; method: string; body: string }
let calls: Call[];
type Handler = (call: Call) => Response;
let handler: Handler;

async function fakeFetch(input: unknown, init?: RequestInit): Promise<Response> {
  const call = { url: String(input), method: (init?.method ?? 'GET').toUpperCase(), body: String(init?.body ?? '') };
  calls.push(call);
  return handler(call);
}

vi.mock('@/lib/security/url-guard', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/security/url-guard')>();
  return { ...actual, isPublicHttpUrl: async () => true, fetchPublicUrl: fakeFetch };
});

import {
  STALWART_LOOPBACK_REDIRECT_URI,
  resetStalwartDefaultClients,
  stalwartDefaultClientId,
  stalwartPasswordLogin,
} from '@/lib/auth/stalwart-password-login';
import { POST as totpPost } from '@/app/api/auth/totp-token-exchange/route';
import { POST as contextPost } from '@/app/api/auth/stalwart-context/route';
import { PUT as tokenPut, DELETE as tokenDelete } from '@/app/api/auth/token/route';
import { POST as parkPost } from '@/app/api/auth/desktop-handoff/park/route';
import { POST as redeemPost } from '@/app/api/auth/desktop-handoff/redeem/route';
import { POST as discardPost } from '@/app/api/auth/desktop-handoff/discard/route';
import { resetHandoffStoreForTests } from '@/lib/auth/handoff-store';
import { resetRedemptionsForTests } from '@/lib/oauth/slot-renewal';
import { liteTokenLogin, resetLiteRegisteredClients } from '@/lib/auth/lite-tokens';
import { mintGrantWithPassword } from '@/lib/auth/pair-grant';
import { readSignInStamp, writeSignInStamp } from '@/lib/auth/session-age';
import { parseOAuthClientId } from '@/lib/auth/stalwart-login-request';
import { resolveCustomUpstream } from '@/lib/oauth/custom-upstream';

const SERVER = 'https://mail.example.org';
const WEB_REDIRECT = 'https://webmail.example.org/en/auth/callback';
const OTHER_REDIRECT = 'https://desktop.local/en/auth/callback';
const DYN_CLIENT = 'swc1.registered-public';

/**
 * Simulates Stalwart with `bulwark-webmail` registered ONLY for `WEB_REDIRECT`.
 * `style`: 'v14' emits 1.3.2/1.4.0 `reason: 'redirectUriMismatch'`, 'v10' emits
 * 1.0.3's `description` naming `redirect_uri`. Refresh tokens are bound to the
 * client that minted them; revocation only revokes when `client_id` matches.
 */
function stalwartWithWebClient(style: 'v14' | 'v10' = 'v14') {
  const issued = new Map<string, string>(); // refresh_token -> client_id
  const revoked = new Set<string>();
  const codes = new Map<string, { clientId: string; redirectUri: string }>();
  let seq = 0;

  const mismatchBody = () => (style === 'v14'
    ? { type: 'invalid', error: 'invalid_request', reason: 'redirectUriMismatch' }
    : { type: 'invalid', error: 'invalid_request', description: 'The redirect_uri parameter is missing or does not match the client registration.' });

  const serve: Handler = (call) => {
    if (call.url === `${SERVER}/.well-known/oauth-authorization-server`) {
      return Response.json({
        issuer: SERVER,
        authorization_endpoint: `${SERVER}/auth/authorize`,
        token_endpoint: `${SERVER}/auth/token`,
        revocation_endpoint: `${SERVER}/auth/revoke`,
        registration_endpoint: `${SERVER}/auth/register`,
        scopes_supported: ['openid', 'offline_access', 'urn:ietf:params:oauth:scope:mail', 'urn:stalwart:oauth:scope:full'],
      });
    }
    if (call.url.startsWith(`${SERVER}/api/auth/client?`)) {
      const q = new URL(call.url).searchParams;
      if (q.get('client_id') === 'bulwark-webmail') {
        if (q.get('redirect_uri') === WEB_REDIRECT) return Response.json({ name: 'Bulwark', scopes: [] });
        return Response.json({ ...mismatchBody(), redirect: false });
      }
      return Response.json({ error: 'invalid_client', description: 'Unknown client id', redirect: false });
    }
    if (call.url === `${SERVER}/auth/register`) {
      return Response.json({ client_id: DYN_CLIENT, redirect_uris: [STALWART_LOOPBACK_REDIRECT_URI] }, { status: 201 });
    }
    if (call.url === `${SERVER}/api/auth`) {
      const body = JSON.parse(call.body) as { query?: string; accountSecret?: string };
      const q = new URLSearchParams(body.query ?? '');
      const cid = q.get('client_id') ?? '';
      const uri = q.get('redirect_uri') ?? '';
      const allowed = (cid === 'bulwark-webmail' && uri === WEB_REDIRECT)
        || (cid === DYN_CLIENT && uri === STALWART_LOOPBACK_REDIRECT_URI);
      if (!allowed) {
        if (cid === 'bulwark-webmail') return Response.json(mismatchBody());
        return Response.json({ type: 'invalid', error: 'invalid_client', description: 'Unknown client id' });
      }
      if (body.accountSecret !== 'hunter2') return Response.json({ type: 'failure' });
      const code = `code-${++seq}`;
      codes.set(code, { clientId: cid, redirectUri: uri });
      return Response.json({
        type: 'authenticated',
        location: `${uri}?code=${code}&state=${encodeURIComponent(q.get('state') ?? '')}&iss=${encodeURIComponent(SERVER)}`,
      });
    }
    if (call.url === `${SERVER}/auth/token`) {
      const p = new URLSearchParams(call.body);
      const grantType = p.get('grant_type');
      const cid = p.get('client_id') ?? '';
      if (grantType === 'authorization_code') {
        const record = codes.get(p.get('code') ?? '');
        if (!record || record.clientId !== cid || record.redirectUri !== p.get('redirect_uri')) {
          return Response.json({ error: 'invalid_grant' }, { status: 400 });
        }
        const rt = `rt-${++seq}`;
        issued.set(rt, cid);
        return Response.json({ access_token: `at-${seq}`, refresh_token: rt, expires_in: 3600 });
      }
      if (grantType === 'refresh_token') {
        const rt = p.get('refresh_token') ?? '';
        if (!issued.has(rt) || revoked.has(rt) || issued.get(rt) !== cid) {
          return Response.json({ error: 'invalid_grant' }, { status: 400 });
        }
        const nextRt = `rt-${++seq}`;
        issued.set(nextRt, cid);
        return Response.json({ access_token: `at-${seq}`, refresh_token: nextRt, expires_in: 3600 });
      }
    }
    if (call.url === `${SERVER}/.well-known/jmap` || call.url === `${SERVER}/jmap/session`) {
      return Response.json({
        apiUrl: `${SERVER}/jmap/`,
        username: 'alice@example.org',
        primaryAccounts: { 'urn:ietf:params:jmap:mail': 'a1' },
        accounts: { a1: { name: 'alice@example.org', accountCapabilities: { 'urn:ietf:params:jmap:mail': {} } } },
        capabilities: {},
      });
    }
    if (call.url === `${SERVER}/auth/revoke`) {
      const p = new URLSearchParams(call.body);
      const rt = p.get('token') ?? '';
      if (issued.get(rt) === p.get('client_id')) revoked.add(rt);
      return new Response('', { status: 200 });
    }
    return new Response('not found', { status: 404 });
  };

  return { serve, issued, revoked };
}

function nextReq(path: string, method: string, body?: unknown) {
  return new NextRequest(`https://desktop.local${path}`, {
    method,
    headers: {
      'content-type': 'application/json',
      origin: 'https://desktop.local',
      host: 'desktop.local',
      'sec-fetch-site': 'same-origin',
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
}

beforeEach(() => {
  sessionSecret = 's'.repeat(64);
  cookieJar.clear();
  for (const key of Object.keys(config)) delete config[key];
  config.jmapServerUrl = SERVER;
  injectedLiteClientId = null;
  calls = [];
  loggerWarn.mockClear();
  resetStalwartDefaultClients();
  resetHandoffStoreForTests();
  resetRedemptionsForTests();
  resetLiteRegisteredClients();
  vi.stubGlobal('fetch', vi.fn(fakeFetch));
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('stalwartPasswordLogin redirect mismatch fallback', () => {
  it.each(['v14', 'v10'] as const)('falls back to a registered public client on %s redirectUriMismatch without sending a secret', async (style) => {
    handler = stalwartWithWebClient(style).serve;
    const result = await stalwartPasswordLogin({
      serverUrl: SERVER,
      username: 'alice@example.org',
      password: 'hunter2',
      totp: '123456',
      clientId: 'bulwark-webmail',
      clientSecret: 'admin-secret',
      redirectUri: OTHER_REDIRECT,
      trusted: true,
      registerUnknownClient: true,
    });
    expect(result).toMatchObject({ ok: true, clientId: DYN_CLIENT });
    const tokenCall = calls.find((c) => c.url === `${SERVER}/auth/token`)!;
    expect(new URLSearchParams(tokenCall.body).get('client_id')).toBe(DYN_CLIENT);
    expect(new URLSearchParams(tokenCall.body).get('client_secret')).toBeNull();
  });

  it('does not poison stalwartDefaultClientId or another login whose redirect matches bulwark-webmail', async () => {
    handler = stalwartWithWebClient('v14').serve;

    const desktopLogin = await stalwartPasswordLogin({
      serverUrl: SERVER,
      username: 'alice@example.org',
      password: 'hunter2',
      clientId: 'bulwark-webmail',
      redirectUri: OTHER_REDIRECT,
      trusted: true,
      registerUnknownClient: true,
    });
    expect(desktopLogin).toMatchObject({ ok: true, clientId: DYN_CLIENT });

    // Renewal for a web login without a stored clientId must still see bulwark-webmail.
    expect(await stalwartDefaultClientId(SERVER, 'bulwark-webmail', true)).toBe('bulwark-webmail');

    // A web login whose redirect matches bulwark-webmail keeps using bulwark-webmail.
    const webLogin = await stalwartPasswordLogin({
      serverUrl: SERVER,
      username: 'alice@example.org',
      password: 'hunter2',
      clientId: 'bulwark-webmail',
      redirectUri: WEB_REDIRECT,
      trusted: true,
      registerUnknownClient: true,
    });
    expect(webLogin).toMatchObject({ ok: true, clientId: 'bulwark-webmail' });
  });

  it('never registers on redirect mismatch when an admin client is set, when disabled, or on type=redirect errors', async () => {
    handler = stalwartWithWebClient('v14').serve;
    expect(await stalwartPasswordLogin({
      serverUrl: SERVER,
      username: 'alice@example.org',
      password: 'hunter2',
      clientId: 'bulwark-webmail',
      redirectUri: OTHER_REDIRECT,
      trusted: true,
      registerUnknownClient: false,
    })).toMatchObject({ ok: false, error: 'login_rejected' });
    expect(calls.some((c) => c.url.endsWith('/auth/register'))).toBe(false);

    expect(await stalwartPasswordLogin({
      serverUrl: SERVER,
      username: 'alice@example.org',
      password: 'hunter2',
      clientId: 'bulwark-webmail',
      redirectUri: OTHER_REDIRECT,
      trusted: true,
      registerUnknownClient: true,
      registerOnRedirectMismatch: false,
    })).toMatchObject({ ok: false, error: 'login_rejected' });
    expect(calls.some((c) => c.url.endsWith('/auth/register'))).toBe(false);

    // type="redirect" with error="invalid_request" (e.g. bad PKCE) must not register.
    handler = () => Response.json({
      type: 'redirect',
      location: `${OTHER_REDIRECT}?error=invalid_request&error_description=A+PKCE+code_challenge+is+required.&state=x`,
    });
    expect(await stalwartPasswordLogin({
      serverUrl: SERVER,
      username: 'alice@example.org',
      password: 'hunter2',
      clientId: 'bulwark-webmail',
      redirectUri: OTHER_REDIRECT,
      trusted: true,
      registerUnknownClient: true,
    })).toMatchObject({ ok: false, error: 'login_rejected' });
    expect(calls.some((c) => c.url.endsWith('/auth/register'))).toBe(false);
  });
});

describe('totp-token-exchange renewal and revocation across restarts', () => {
  it('typed server keeps the registered client id without calling /api/auth/client, renews after restart, and revokes', async () => {
    delete config.jmapServerUrl;
    config.allowCustomJmapEndpoint = true;
    const stw = stalwartWithWebClient('v14');
    handler = stw.serve;

    const signIn = await totpPost(nextReq('/api/auth/totp-token-exchange', 'POST', {
      serverUrl: SERVER,
      username: 'alice@example.org',
      password: 'hunter2',
      totp: '123456',
      redirectUri: OTHER_REDIRECT,
    }));
    expect(signIn.status).toBe(200);
    expect(calls.some((c) => c.url.includes('/api/auth/client'))).toBe(false);

    // Simulate a webmail restart: forget in-memory caches.
    resetStalwartDefaultClients();
    resetRedemptionsForTests();

    const renew = await tokenPut(nextReq('/api/auth/token?slot=0&force=true', 'PUT'));
    expect(renew.status).toBe(200);
    const rtAfterRenew = cookieJar.get('jmap_rt')!;

    const signOut = await tokenDelete(nextReq('/api/auth/token?slot=0', 'DELETE'));
    expect(signOut.status).toBe(200);
    expect(stw.revoked.has(rtAfterRenew)).toBe(true);
  });

  it('configured server without OAuth client seals the registered client id in the stamp, renews after restart without sending a secret, and revokes', async () => {
    config.oauthClientSecret = 'stray-secret';
    const stw = stalwartWithWebClient('v14');
    handler = stw.serve;

    const signIn = await totpPost(nextReq('/api/auth/totp-token-exchange', 'POST', {
      serverUrl: SERVER,
      username: 'alice@example.org',
      password: 'hunter2',
      totp: '123456',
      redirectUri: OTHER_REDIRECT,
    }));
    expect(signIn.status).toBe(200);
    const rt1 = cookieJar.get('jmap_rt')!;
    expect(readSignInStamp(cookieStore as never, 0, rt1)?.clientId).toBe(DYN_CLIENT);
    const { access_token } = await signIn.json() as { access_token: string };

    // Updating the stamp's account name in stalwart-context must preserve clientId.
    const ctx = await contextPost(nextReq('/api/auth/stalwart-context', 'POST', {
      serverUrl: SERVER,
      username: 'alice@example.org',
      authHeader: `Bearer ${access_token}`,
      slot: 0,
    }));
    expect(ctx.status).toBe(200);
    expect(readSignInStamp(cookieStore as never, 0, rt1)).toMatchObject({ account: 'alice@example.org', clientId: DYN_CLIENT });

    // Simulate a restart.
    resetStalwartDefaultClients();
    resetRedemptionsForTests();
    calls = [];

    const renew = await tokenPut(nextReq('/api/auth/token?slot=0&force=true', 'PUT'));
    expect(renew.status).toBe(200);
    expect(calls.some((c) => c.url.includes('/api/auth/client'))).toBe(false);
    const refreshCall = calls.find((c) => c.url === `${SERVER}/auth/token`)!;
    expect(new URLSearchParams(refreshCall.body).get('client_id')).toBe(DYN_CLIENT);
    expect(new URLSearchParams(refreshCall.body).get('client_secret')).toBeNull();

    const rt2 = cookieJar.get('jmap_rt')!;
    expect(readSignInStamp(cookieStore as never, 0, rt2)?.clientId).toBe(DYN_CLIENT);

    const signOut = await tokenDelete(nextReq('/api/auth/token?slot=0', 'DELETE'));
    expect(signOut.status).toBe(200);
    expect(stw.revoked.has(rt2)).toBe(true);
  });

  it('configured server without SESSION_SECRET refuses at sign-in and logs one warning naming SESSION_SECRET per server', async () => {
    sessionSecret = '';
    handler = stalwartWithWebClient('v14').serve;

    for (let i = 0; i < 2; i++) {
      const signIn = await totpPost(nextReq('/api/auth/totp-token-exchange', 'POST', {
        serverUrl: SERVER,
        username: 'alice@example.org',
        password: 'hunter2',
        totp: '123456',
        redirectUri: OTHER_REDIRECT,
      }));
      expect(signIn.status).toBe(502);
    }
    expect(calls.some((c) => c.url.endsWith('/auth/register'))).toBe(false);
    const secretWarnings = loggerWarn.mock.calls.filter(([msg]) => typeof msg === 'string' && msg.includes('SESSION_SECRET'));
    expect(secretWarnings).toHaveLength(1);
    expect(secretWarnings[0][1]).toEqual({ server: SERVER });
  });
});

describe('desktop-handoff keeps the registered client id for redeem and discard', () => {
  const VERIFIER = 'v'.repeat(64);
  const CHALLENGE = createHash('sha256').update(VERIFIER, 'ascii').digest('base64url');

  it('typed server redeems and revokes with the registered client id without calling /api/auth/client', async () => {
    config.jmapServerUrl = 'https://other.example.org';
    config.allowCustomJmapEndpoint = true;
    const stw = stalwartWithWebClient('v14');
    handler = stw.serve;

    const parked = await parkPost(nextReq('/api/auth/desktop-handoff/park', 'POST', {
      code_challenge: CHALLENGE,
      state: 's1',
      server_url: SERVER,
      username: 'alice@example.org',
      password: 'hunter2',
      totp: '123456',
      redirect_uri: OTHER_REDIRECT,
    }));
    expect(parked.status).toBe(200);
    const { code } = await parked.json() as { code: string };

    const redeemed = await redeemPost(nextReq('/api/auth/desktop-handoff/redeem', 'POST', {
      code,
      code_verifier: VERIFIER,
      slot: 0,
      remember: true,
      allowed_servers: null,
      custom_servers_allowed: true,
    }));
    expect(redeemed.status).toBe(200);
    expect(calls.some((c) => c.url.includes('/api/auth/client'))).toBe(false);

    resetStalwartDefaultClients();
    resetRedemptionsForTests();
    expect((await tokenPut(nextReq('/api/auth/token?slot=0&force=true', 'PUT'))).status).toBe(200);

    // Park a second one and discard it: revocation must actually revoke it at Stalwart.
    const parked2 = await parkPost(nextReq('/api/auth/desktop-handoff/park', 'POST', {
      code_challenge: CHALLENGE,
      state: 's2',
      server_url: SERVER,
      username: 'alice@example.org',
      password: 'hunter2',
      totp: '123456',
      redirect_uri: OTHER_REDIRECT,
    }));
    const { code: code2 } = await parked2.json() as { code: string };
    const latestRt = [...stw.issued.keys()].at(-1)!;
    expect((await discardPost(nextReq('/api/auth/desktop-handoff/discard', 'POST', { code: code2 }))).status).toBe(200);
    expect(stw.revoked.has(latestRt)).toBe(true);
    expect(calls.some((c) => c.url.includes('/api/auth/client'))).toBe(false);
  });
});

describe('other sign-in paths with redirectUriMismatch', () => {
  it.each(['v14', 'v10'] as const)('liteTokenLogin falls back on %s redirectUriMismatch and returns the registered clientId', async (style) => {
    handler = stalwartWithWebClient(style).serve;
    const tokens = await liteTokenLogin({
      serverUrl: SERVER,
      username: 'alice@example.org',
      password: 'hunter2',
      totp: '123456',
      redirectUri: OTHER_REDIRECT,
    });
    expect(tokens.clientId).toBe(DYN_CLIENT);

    // With an explicit injected client id, Lite must not register behind the admin's back.
    resetLiteRegisteredClients();
    calls = [];
    injectedLiteClientId = 'bulwark-webmail';
    await expect(liteTokenLogin({
      serverUrl: SERVER,
      username: 'alice@example.org',
      password: 'hunter2',
      totp: '123456',
      redirectUri: OTHER_REDIRECT,
    })).rejects.toThrow();
    expect(calls.some((c) => c.url.endsWith('/auth/register'))).toBe(false);
  });

  it('mintGrantWithPassword falls back to a registered public client when bulwark-webmail has another redirect', async () => {
    handler = stalwartWithWebClient('v14').serve;
    const withRedirect = await mintGrantWithPassword({
      serverUrl: SERVER,
      trusted: true,
      serverId: null,
      username: 'alice@example.org',
      password: 'hunter2',
      totp: '123456',
      webmailRedirectUri: OTHER_REDIRECT,
    });
    expect(withRedirect).toMatchObject({ ok: true, grant: { flow: 'oauth', clientId: DYN_CLIENT, confidential: false } });

    resetStalwartDefaultClients();
    const withoutRedirect = await mintGrantWithPassword({
      serverUrl: SERVER,
      trusted: true,
      serverId: null,
      username: 'alice@example.org',
      password: 'hunter2',
      totp: '123456',
    });
    expect(withoutRedirect).toMatchObject({ ok: true, grant: { flow: 'oauth', clientId: DYN_CLIENT, confidential: false } });
  });
});

describe('registered client_id validation (RFC 6749 Appendix A.1)', () => {
  it.each([
    ['over 512 characters', 'c'.repeat(513)],
    ['a line break', 'swc1.good\nbad'],
    ['CRLF', 'swc1.good\r\nbad'],
  ])('refuses registration when the server hands out a client_id with %s', async (_label, badClientId) => {
    const base = stalwartWithWebClient('v14').serve;
    handler = (call) => (call.url === `${SERVER}/auth/register`
      ? Response.json({ client_id: badClientId, redirect_uris: [STALWART_LOOPBACK_REDIRECT_URI] }, { status: 201 })
      : base(call));

    expect(parseOAuthClientId(badClientId)).toBeNull();
    expect(parseOAuthClientId('c'.repeat(512))).toBe('c'.repeat(512));

    const pw = await stalwartPasswordLogin({
      serverUrl: SERVER,
      username: 'alice@example.org',
      password: 'hunter2',
      clientId: 'bulwark-webmail',
      redirectUri: OTHER_REDIRECT,
      trusted: true,
      registerUnknownClient: true,
    });
    expect(pw).toMatchObject({ ok: false, error: 'login_rejected' });
    expect(calls.filter((c) => c.url === `${SERVER}/api/auth`)).toHaveLength(1);

    await expect(liteTokenLogin({
      serverUrl: SERVER,
      username: 'alice@example.org',
      password: 'hunter2',
      redirectUri: OTHER_REDIRECT,
    })).rejects.toThrow();

    config.allowCustomJmapEndpoint = true;
    expect(await resolveCustomUpstream(SERVER, badClientId)).toBeNull();
  });
});

describe('mail-server discovery when an external OAuth issuer is configured later', () => {
  const EXTERNAL_IDP = 'https://external-idp.example.org';

  it('keeps renewing and revoking a registered-client session at the mail server, never at the new issuer', async () => {
    const stw = stalwartWithWebClient('v14');
    handler = stw.serve;

    const signIn = await totpPost(nextReq('/api/auth/totp-token-exchange', 'POST', {
      serverUrl: SERVER,
      username: 'alice@example.org',
      password: 'hunter2',
      totp: '123456',
      redirectUri: OTHER_REDIRECT,
    }));
    expect(signIn.status).toBe(200);

    // Admin later configures an external IdP with its own client and secret.
    config.oauthIssuerUrl = EXTERNAL_IDP;
    config.oauthClientId = 'idp-client';
    config.oauthClientSecret = 'idp-secret';
    config.oauthEndSessionUrl = `${EXTERNAL_IDP}/logout`;
    calls = [];

    const renew = await tokenPut(nextReq('/api/auth/token?slot=0&force=true', 'PUT'));
    expect(renew.status).toBe(200);
    expect(calls.every((c) => c.url.startsWith(`${SERVER}/`))).toBe(true);
    const refreshCall = calls.find((c) => c.url === `${SERVER}/auth/token`)!;
    expect(new URLSearchParams(refreshCall.body).get('client_id')).toBe(DYN_CLIENT);
    expect(new URLSearchParams(refreshCall.body).get('client_secret')).toBeNull();

    const rt2 = cookieJar.get('jmap_rt')!;
    calls = [];
    const signOut = await tokenDelete(nextReq('/api/auth/token?slot=0&end_session=true', 'DELETE'));
    expect(signOut.status).toBe(200);
    expect(await signOut.json()).toEqual({ ok: true });
    expect(calls.every((c) => c.url.startsWith(`${SERVER}/`))).toBe(true);
    expect(calls.map((c) => c.body).join(' ')).not.toContain('idp-secret');
    expect(stw.revoked.has(rt2)).toBe(true);
  });

  it('keeps a pre-change passwordLogin stamp (no clientId) on the mail server and preserves passwordLogin across rotations', async () => {
    const stw = stalwartWithWebClient('v14');
    handler = stw.serve;

    // Seed a pre-change Stalwart password-login token issued to bulwark-webmail (passwordLogin: true, no clientId).
    const preChangeRt = 'rt-prechange';
    stw.issued.set(preChangeRt, 'bulwark-webmail');
    cookieJar.set('jmap_rt', preChangeRt);
    writeSignInStamp(cookieStore as never, 0, {
      signedInAt: Date.now(),
      refreshToken: preChangeRt,
      serverId: null,
      passwordLogin: true,
    });

    // Admin later configures an external IdP with its own client and secret.
    config.oauthIssuerUrl = EXTERNAL_IDP;
    config.oauthClientId = 'idp-client';
    config.oauthClientSecret = 'idp-secret';
    calls = [];

    const renew = await tokenPut(nextReq('/api/auth/token?slot=0&force=true', 'PUT'));
    expect(renew.status).toBe(200);
    expect(calls.every((c) => c.url.startsWith(`${SERVER}/`))).toBe(true);
    const refreshCall = calls.find((c) => c.url === `${SERVER}/auth/token`)!;
    expect(new URLSearchParams(refreshCall.body).get('client_id')).toBe('bulwark-webmail');
    expect(new URLSearchParams(refreshCall.body).get('client_secret')).toBeNull();

    // Rotation must preserve passwordLogin and backfill the resolved clientId so later renewals and sign-out also stay on Stalwart.
    const rt2 = cookieJar.get('jmap_rt')!;
    expect(readSignInStamp(cookieStore as never, 0, rt2)).toMatchObject({
      passwordLogin: true,
      clientId: 'bulwark-webmail',
    });

    calls = [];
    const signOut = await tokenDelete(nextReq('/api/auth/token?slot=0', 'DELETE'));
    expect(signOut.status).toBe(200);
    expect(calls.every((c) => c.url.startsWith(`${SERVER}/`))).toBe(true);
    expect(calls.map((c) => c.body).join(' ')).not.toContain('idp-secret');
    expect(stw.revoked.has(rt2)).toBe(true);
  });

  it('never sends the configured client secret for a dynamically registered client even if configured with the same id', async () => {
    const stw = stalwartWithWebClient('v14');
    handler = stw.serve;

    const signIn = await totpPost(nextReq('/api/auth/totp-token-exchange', 'POST', {
      serverUrl: SERVER,
      username: 'alice@example.org',
      password: 'hunter2',
      totp: '123456',
      redirectUri: OTHER_REDIRECT,
    }));
    expect(signIn.status).toBe(200);
    const rt1 = cookieJar.get('jmap_rt')!;
    expect(readSignInStamp(cookieStore as never, 0, rt1)).toMatchObject({
      clientId: DYN_CLIENT,
      clientRegistered: true,
    });

    config.oauthClientId = DYN_CLIENT;
    config.oauthClientSecret = 'must-never-be-sent';
    calls = [];

    const renew = await tokenPut(nextReq('/api/auth/token?slot=0&force=true', 'PUT'));
    expect(renew.status).toBe(200);
    const refreshCall = calls.find((c) => c.url === `${SERVER}/auth/token`)!;
    expect(new URLSearchParams(refreshCall.body).get('client_id')).toBe(DYN_CLIENT);
    expect(new URLSearchParams(refreshCall.body).get('client_secret')).toBeNull();
    expect(calls.map((c) => c.body).join(' ')).not.toContain('must-never-be-sent');
  });
});

describe('one Stalwart under two names with a configured client', () => {
  const SSO_NAME = 'https://login.example.org';

  function twoNameStalwart() {
    const issued = new Map<string, string>();
    const revoked = new Set<string>();
    let seq = 0;

    const serve: Handler = (call) => {
      const u = new URL(call.url);
      const p = new URLSearchParams(call.body);
      if (u.pathname === '/.well-known/oauth-authorization-server' || u.pathname === '/.well-known/openid-configuration') {
        return Response.json({
          issuer: u.origin,
          authorization_endpoint: `${u.origin}/auth/authorize`,
          token_endpoint: `${u.origin}/auth/token`,
          revocation_endpoint: `${u.origin}/auth/revoke`,
        });
      }
      if (u.pathname === '/api/auth/client') {
        return Response.json({
          error: u.searchParams.get('client_id') === 'webmail' ? undefined : 'invalid_client',
        });
      }
      if (u.pathname === '/auth/register') {
        return Response.json({ client_id: DYN_CLIENT }, { status: 201 });
      }
      if (u.pathname === '/api/auth') {
        const q = new URLSearchParams(JSON.parse(call.body).query ?? '');
        if (q.get('client_id') !== 'webmail') return Response.json({ type: 'invalid', error: 'invalid_client' });
        return Response.json({
          type: 'authenticated',
          location: `${q.get('redirect_uri')}?code=c-${++seq}&state=${encodeURIComponent(q.get('state') ?? '')}`,
        });
      }
      if (u.pathname === '/auth/token') {
        const cid = p.get('client_id') ?? '';
        if (p.get('client_secret') !== 'sec') return Response.json({ error: 'invalid_client' }, { status: 401 });
        if (p.get('grant_type') === 'refresh_token') {
          const rt = p.get('refresh_token') ?? '';
          if (revoked.has(rt) || issued.get(rt) !== cid) return Response.json({ error: 'invalid_grant' }, { status: 400 });
        }
        const rt = `rt-${++seq}`;
        issued.set(rt, cid);
        return Response.json({ access_token: `at-${seq}`, refresh_token: rt, expires_in: 3600 });
      }
      if (u.pathname === '/auth/revoke') {
        const cid = p.get('client_id') ?? '';
        if (p.get('client_secret') !== 'sec') return Response.json({ error: 'invalid_client' }, { status: 401 });
        const rt = p.get('token') ?? '';
        if (issued.get(rt) === cid) revoked.add(rt);
        return new Response('', { status: 200 });
      }
      return new Response('not found', { status: 404 });
    };

    return { serve, issued, revoked };
  }

  it('keeps the configured client id in the stamp and renews and revokes with its secret at the mail server', async () => {
    const stw = twoNameStalwart();
    handler = stw.serve;
    config.oauthIssuerUrl = SSO_NAME;
    config.oauthClientId = 'webmail';
    config.oauthClientSecret = 'sec';

    const signIn = await totpPost(nextReq('/api/auth/totp-token-exchange', 'POST', {
      serverUrl: SERVER,
      username: 'alice@example.org',
      password: 'hunter2',
      totp: '123456',
      redirectUri: OTHER_REDIRECT,
    }));
    expect(signIn.status).toBe(200);
    const rt1 = cookieJar.get('jmap_rt')!;
    expect(readSignInStamp(cookieStore as never, 0, rt1)).toMatchObject({
      passwordLogin: true,
      clientId: 'webmail',
    });
    expect(readSignInStamp(cookieStore as never, 0, rt1)?.clientRegistered).toBeUndefined();

    calls = [];
    const renew = await tokenPut(nextReq('/api/auth/token?slot=0&force=true', 'PUT'));
    expect(renew.status).toBe(200);
    expect(calls.every((c) => c.url.startsWith(`${SERVER}/`))).toBe(true);
    const refreshCall = calls.find((c) => c.url === `${SERVER}/auth/token`)!;
    expect(new URLSearchParams(refreshCall.body).get('client_id')).toBe('webmail');
    expect(new URLSearchParams(refreshCall.body).get('client_secret')).toBe('sec');

    const rt2 = cookieJar.get('jmap_rt')!;
    calls = [];
    const signOut = await tokenDelete(nextReq('/api/auth/token?slot=0', 'DELETE'));
    expect(signOut.status).toBe(200);
    expect(calls.every((c) => c.url.startsWith(`${SERVER}/`))).toBe(true);
    expect(stw.revoked.has(rt2)).toBe(true);
  });

  it('carries the configured client id through desktop hand-off park, redeem, renewal, and discard', async () => {
    const stw = twoNameStalwart();
    handler = stw.serve;
    config.oauthIssuerUrl = SSO_NAME;
    config.oauthClientId = 'webmail';
    config.oauthClientSecret = 'sec';
    config.desktopHandoff = true;

    const verifier = 'b'.repeat(43);
    const challenge = createHash('sha256').update(verifier, 'ascii').digest('base64url');
    const park = await parkPost(nextReq('/api/auth/desktop-handoff/park', 'POST', {
      server_url: SERVER,
      username: 'alice@example.org',
      password: 'hunter2',
      totp: '123456',
      code_challenge: challenge,
      state: 'st-two-names',
      redirect_uri: OTHER_REDIRECT,
    }));
    expect(park.status).toBe(200);
    const { code } = await park.json() as { code: string };

    const redeem = await redeemPost(nextReq('/api/auth/desktop-handoff/redeem', 'POST', {
      code,
      code_verifier: verifier,
      slot: 0,
      allowed_servers: [SERVER],
    }));
    expect(redeem.status).toBe(200);
    const rt1 = cookieJar.get('jmap_rt')!;
    expect(readSignInStamp(cookieStore as never, 0, rt1)).toMatchObject({
      passwordLogin: true,
      clientId: 'webmail',
    });

    calls = [];
    const renew = await tokenPut(nextReq('/api/auth/token?slot=0&force=true', 'PUT'));
    expect(renew.status).toBe(200);
    expect(calls.every((c) => c.url.startsWith(`${SERVER}/`))).toBe(true);

    // Also verify discard revokes with the configured client and secret at the mail server.
    const park2 = await parkPost(nextReq('/api/auth/desktop-handoff/park', 'POST', {
      server_url: SERVER,
      username: 'alice@example.org',
      password: 'hunter2',
      totp: '123456',
      code_challenge: challenge,
      state: 'st-two-names-2',
      redirect_uri: OTHER_REDIRECT,
    }));
    expect(park2.status).toBe(200);
    const { code: code2 } = await park2.json() as { code: string };
    const parkedRt = [...stw.issued.keys()].at(-1)!;

    calls = [];
    const disc = await discardPost(nextReq('/api/auth/desktop-handoff/discard', 'POST', { code: code2 }));
    expect(disc.status).toBe(200);
    expect(stw.revoked.has(parkedRt)).toBe(true);
    expect(calls.every((c) => c.url.startsWith(`${SERVER}/`))).toBe(true);
  });

  it('asks the mail server for old passwordLogin stamps without a clientId and uses the configured client when known', async () => {
    const stw = twoNameStalwart();
    handler = stw.serve;
    config.oauthIssuerUrl = SSO_NAME;
    config.oauthClientId = 'webmail';
    config.oauthClientSecret = 'sec';

    const oldRt = 'rt-old-configured';
    stw.issued.set(oldRt, 'webmail');
    cookieJar.set('jmap_rt', oldRt);
    writeSignInStamp(cookieStore as never, 0, {
      signedInAt: Date.now(),
      refreshToken: oldRt,
      serverId: null,
      passwordLogin: true,
    });

    calls = [];
    const renew = await tokenPut(nextReq('/api/auth/token?slot=0&force=true', 'PUT'));
    expect(renew.status).toBe(200);
    expect(calls.some((c) => c.url.startsWith(`${SERVER}/api/auth/client?`) && c.url.includes('client_id=webmail'))).toBe(true);
    const refreshCall = calls.find((c) => c.url === `${SERVER}/auth/token`)!;
    expect(new URLSearchParams(refreshCall.body).get('client_id')).toBe('webmail');
    expect(new URLSearchParams(refreshCall.body).get('client_secret')).toBe('sec');

    const rt2 = cookieJar.get('jmap_rt')!;
    expect(readSignInStamp(cookieStore as never, 0, rt2)).toMatchObject({
      passwordLogin: true,
      clientId: 'webmail',
    });
  });

  it('returns 503 and keeps cookies on renewal (and skips revoke on sign-out) when the mail server does not answer the client check for an old stamp', async () => {
    const stw = twoNameStalwart();
    handler = (call) => {
      if (new URL(call.url).pathname === '/api/auth/client') {
        return new Response('unavailable', { status: 503 });
      }
      return stw.serve(call);
    };
    config.oauthIssuerUrl = SSO_NAME;
    config.oauthClientId = 'webmail';
    config.oauthClientSecret = 'sec';

    const oldRt = 'rt-old-outage';
    stw.issued.set(oldRt, 'webmail');
    cookieJar.set('jmap_rt', oldRt);
    writeSignInStamp(cookieStore as never, 0, {
      signedInAt: Date.now(),
      refreshToken: oldRt,
      serverId: null,
      passwordLogin: true,
    });

    calls = [];
    const renew = await tokenPut(nextReq('/api/auth/token?slot=0&force=true', 'PUT'));
    expect(renew.status).toBe(503);
    expect(cookieJar.get('jmap_rt')).toBe(oldRt);
    expect(calls.some((c) => c.url.endsWith('/auth/token'))).toBe(false);

    calls = [];
    const signOut = await tokenDelete(nextReq('/api/auth/token?slot=0', 'DELETE'));
    expect(signOut.status).toBe(200);
    expect(cookieJar.get('jmap_rt')).toBe('');
    expect(calls.some((c) => c.url.endsWith('/auth/revoke'))).toBe(false);
  });
});

describe('refusal error and detail length caps', () => {
  it('caps logged error names and trusted refusal detail to 500 characters', async () => {
    handler = () => Response.json({
      type: 'invalid',
      error: 'E'.repeat(2000),
      reason: 'R'.repeat(2000),
      detail: 'D'.repeat(2000),
    });

    const result = await stalwartPasswordLogin({
      serverUrl: SERVER,
      username: 'alice@example.org',
      password: 'hunter2',
      clientId: 'bulwark-webmail',
      redirectUri: OTHER_REDIRECT,
      trusted: true,
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.detail).toHaveLength(500);
    }
    const logged = loggerWarn.mock.calls.find(([msg]) => msg === 'Stalwart password login: authorization refused');
    expect(logged?.[1]).toEqual({ error: 'E'.repeat(500) });
  });
});
