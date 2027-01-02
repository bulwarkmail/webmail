// @vitest-environment node
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { NextRequest } from 'next/server';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SettingsPolicy } from '@/lib/admin/types';
import { resetLocalStoreForTests } from '@/lib/shared-store/local';
import { SECRET, mintJwt } from './helpers/impersonation-token';
import { requestWith, setCookieHeaders } from './helpers/next-cookies';

/**
 * A cookie is deleted with the options it was set with, in every answer that
 * deletes one. Next's own cookie store builds the headers here.
 */

vi.mock('@/lib/auth/session-secret', () => ({ getSessionSecret: () => 's'.repeat(64), hasSessionSecret: () => true }));
vi.mock('@/lib/logger', () => ({ logger: { warn: () => {}, error: () => {}, info: () => {}, debug: () => {} } }));
vi.mock('@/lib/telemetry/login-tracker', () => ({ recordLogin: () => {} }));
vi.mock('next/headers', async () => (await import('./helpers/next-cookies')).nextHeaders());

let sameSite: 'lax' | 'none';
let policy: Partial<SettingsPolicy>;
vi.mock('@/lib/admin/config-manager', () => ({
  configManager: {
    ensureLoaded: async () => {},
    get: (key: string, fallback: unknown) => (key === 'jmapServerUrl' ? 'https://mail.example.org' : key === 'cookieSameSite' ? sameSite : fallback),
    getPolicy: () => policy,
  },
}));
vi.mock('@/lib/oauth/token-exchange', () => ({
  getMetadata: async () => null,
  getRequiredConfig: () => ({ clientId: 'webmail', serverUrl: 'https://mail.example.org', discoveryUrl: 'https://id.example.org' }),
  getTokenEndpoint: async () => 'https://id.example.org/token',
  getTokenMetadata: async () => ({ token_endpoint: 'https://id.example.org/token' }),
  buildOAuthRequest: (fields: Record<string, string>) => ({ headers: {}, body: new URLSearchParams(fields).toString(), clientAuth: 'none' }),
  defaultClientOptions: async () => ({}),
  DEFAULT_CLIENT_ID: 'bulwark-webmail',
}));

const stateDir = mkdtempSync(path.join(tmpdir(), 'bw-cookie-deletion-'));
process.env.ADMIN_STATE_DIR = stateDir;
afterAll(() => rmSync(stateDir, { recursive: true, force: true }));

const { encryptPayload, encryptSession } = await import('@/lib/auth/crypto');
const { refreshTokenHash } = await import('@/lib/auth/session-age');
const { createAdminSession, requireAdminAuth } = await import('@/lib/admin/session');
const sessionRoute = await import('@/app/api/auth/session/route');
const tokenRoute = await import('@/app/api/auth/token/route');

const SERVER = 'https://mail.example.org';
const USER = 'alice@example.org';
const HOUR = 60 * 60 * 1000;
const SAME_ORIGIN = { 'sec-fetch-site': 'same-origin', 'sec-fetch-mode': 'cors', 'sec-fetch-dest': 'empty' };
const WITH_NONE = 'Secure; HttpOnly; SameSite=none';

const named = (base: string, slot: number) => (slot === 0 ? base : `${base}_${slot}`);
const sealedContext = (signedInAt: number) => encryptPayload({ serverUrl: SERVER, username: USER, authHeader: 'Basic eA==', signedInAt }, 'session-context');

/** The cookies of a remembered password sign-in. */
function passwordCookies(slot: number, signedInAt = Date.now()): Record<string, string> {
  return {
    [named('jmap_session', slot)]: encryptSession(SERVER, USER, 'pw', signedInAt, USER, true, USER),
    [named('jmap_stalwart_ctx', slot)]: sealedContext(signedInAt),
  };
}

/** The cookies of a sign-in at a provider that the token route clears. */
function tokenCookies(slot: number, signedInAt = Date.now()): Record<string, string> {
  return {
    [named('jmap_rt', slot)]: `refresh-${slot}`,
    [named('jmap_rts', slot)]: 'server',
    [named('jmap_at', slot)]: `${Math.floor(Date.now() / 1000) + 300}.access`,
    [named('jmap_signed_in', slot)]: encryptPayload({ signedInAt, tokenHash: refreshTokenHash(`refresh-${slot}`), account: USER, remember: true }, 'session-age'),
    [named('jmap_rtu', slot)]: 'sealed',
    [named('jmap_idt', slot)]: 'id-token',
  };
}

const deletion = (name: string, flags = WITH_NONE) =>
  `${name}=; Path=${name.startsWith('jmap_idt') ? '/api/auth/token' : '/'}; Max-Age=0; ${flags}`;
const deletions = (names: string[], flags = WITH_NONE) => names.map((name) => deletion(name, flags)).sort();
/** Every header of the answer that sets no value. */
const deleted = (response: Response) => setCookieHeaders(response).filter((header) => /^[^=]+=;/.test(header)).sort();

const request = (url: string, method: string, headers: Record<string, string> = SAME_ORIGIN) =>
  new NextRequest(`https://webmail.example${url}`, { method, headers });

beforeEach(() => {
  sameSite = 'none';
  policy = {};
  resetLocalStoreForTests();
  vi.stubGlobal('fetch', vi.fn(async () => new Response(null, { status: 503 })));
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe('deleting cookies with cookieSameSite none', () => {
  it('signs out of one account with its session, its context and the cookies of the impersonation slot', async () => {
    requestWith({ ...passwordCookies(0), ...passwordCookies(1), jmap_aside: 'x' });
    expect(deleted(await sessionRoute.DELETE(request('/api/auth/session?slot=0', 'DELETE'))))
      .toEqual(deletions(['jmap_session', 'jmap_stalwart_ctx', 'jmap_aside', 'jmap_impersonation', 'jmap_impersonation_restore']));
  });

  it('removes a second account and leaves the first', async () => {
    requestWith({ ...passwordCookies(0), ...passwordCookies(1), ...tokenCookies(1) });
    expect(deleted(await sessionRoute.DELETE(request('/api/auth/session?slot=1', 'DELETE'))))
      .toEqual(deletions(['jmap_session_1', 'jmap_stalwart_ctx_1']));
    requestWith({ ...passwordCookies(0), ...passwordCookies(1), ...tokenCookies(1) });
    expect(deleted(await tokenRoute.DELETE(request('/api/auth/token?slot=1', 'DELETE'))))
      .toEqual(deletions(Object.keys(tokenCookies(1))));
  });

  it('signs out of all accounts, with a header for each cookie the browser sent and no other', async () => {
    const pair = encryptPayload({ purpose: 'pair', created_at: Date.now(), grant_id: 'g', owner: `0:${USER}` }, 'pair-reauth');
    requestWith({ ...passwordCookies(0), ...passwordCookies(3), pair_reauth: pair, bulwark_wopi: 'browser' });
    expect(deleted(await sessionRoute.DELETE(request('/api/auth/session?all=true', 'DELETE'))))
      .toEqual(deletions([
        'jmap_session', 'jmap_stalwart_ctx', 'jmap_session_3', 'jmap_stalwart_ctx_3',
        'pair_reauth', 'bulwark_wopi', 'jmap_impersonation', 'jmap_impersonation_restore',
      ]));
    requestWith({ ...tokenCookies(0), ...tokenCookies(3) });
    expect(deleted(await tokenRoute.DELETE(request('/api/auth/token?all=true', 'DELETE'))))
      .toEqual(deletions([...Object.keys(tokenCookies(0)), ...Object.keys(tokenCookies(3))]));
  });

  it('signs out of all accounts from the first slot to the last', async () => {
    const both = <T>(of: (slot: number) => Record<string, T>) => ({ ...of(0), ...of(49) });
    requestWith(both(passwordCookies));
    expect(deleted(await sessionRoute.DELETE(request('/api/auth/session?all=true', 'DELETE'))))
      .toEqual(deletions([...Object.keys(both(passwordCookies)), 'jmap_impersonation', 'jmap_impersonation_restore']));
    requestWith(both(tokenCookies));
    expect(deleted(await tokenRoute.DELETE(request('/api/auth/token?all=true', 'DELETE'))))
      .toEqual(deletions(Object.keys(both(tokenCookies))));
  });

  it('keeps the answer to signing out of eight accounts within what a proxy takes', async () => {
    const eight = Array.from({ length: 8 }, (_, slot) => slot);
    const bytes = (response: Response) => setCookieHeaders(response).reduce((sum, header) => sum + `Set-Cookie: ${header}\r\n`.length, 0);
    requestWith(Object.assign({}, ...eight.map((slot) => passwordCookies(slot))));
    expect(bytes(await sessionRoute.DELETE(request('/api/auth/session?all=true', 'DELETE')))).toBeLessThan(3500);
    // At the one configured provider: no cookie names a server beside the tokens.
    const listed = (slot: number) => Object.entries(tokenCookies(slot)).filter(([name]) => !/^jmap_rt[su]/.test(name));
    requestWith(Object.fromEntries(eight.flatMap(listed)));
    expect(bytes(await tokenRoute.DELETE(request('/api/auth/token?all=true', 'DELETE')))).toBeLessThan(3500);
  });

  it('ends a session older than the organisation allows', async () => {
    policy = {
      features: {} as never, restrictions: {}, defaults: {},
      scopes: [{ id: 'example', label: 'example.org', match: { domains: ['example.org'] }, policy: { organisation: { session: { maxHours: 8 } } } }],
    };
    const old = Date.now() - 9 * HOUR;
    requestWith(passwordCookies(1, old));
    const restored = await sessionRoute.PUT(request('/api/auth/session?slot=1', 'PUT'));
    expect(restored.status).toBe(401);
    expect(deleted(restored)).toEqual(deletions(['jmap_session_1', 'jmap_stalwart_ctx_1']));

    const { jmap_rts_1: _server, jmap_rtu_1: _typed, ...tokens } = tokenCookies(1, old);
    requestWith({ ...tokens, jmap_stalwart_ctx_1: sealedContext(old) });
    const renewed = await tokenRoute.PUT(request('/api/auth/token?slot=1', 'PUT'));
    expect(renewed.status).toBe(401);
    expect(deleted(renewed)).toEqual(deletions([...Object.keys(tokens), 'jmap_stalwart_ctx_1']));
  });

  it('drops a session that does not open', async () => {
    requestWith({ ...passwordCookies(0), jmap_session: 'not-sealed-here' });
    const response = await sessionRoute.GET(request('/api/auth/session', 'GET'));
    expect(response.status).toBe(401);
    expect(deleted(response)).toEqual(deletions(['jmap_session', 'jmap_stalwart_ctx']));
  });

  it('drops the pending sign-in of an SSO answer that does not match', async () => {
    const { POST } = await import('@/app/api/auth/sso/complete/route');
    requestWith({ sso_pending: encryptPayload({ state: 'one', created_at: Date.now() }, 'sso-pending') });
    const response = await POST(new NextRequest('https://webmail.example/api/auth/sso/complete', {
      method: 'POST', headers: { ...SAME_ORIGIN, 'content-type': 'application/json' }, body: JSON.stringify({ code: 'c', state: 'two' }),
    }));
    expect(response.status).toBe(400);
    expect(deleted(response)).toEqual(deletions(['sso_pending']));
  });

  it('ends an impersonation, the marker with the options the page can read it by', async () => {
    vi.stubEnv('BULWARK_JWT_AUTH_SECRET', SECRET);
    vi.stubEnv('BULWARK_STALWART_MASTER_USER', 'master@example.org');
    vi.stubEnv('BULWARK_STALWART_MASTER_PASSWORD', 'M4ster-P4ss-for-every-mailbox');
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (!init?.body) {
        return Response.json({ username: USER, accounts: { acc: {} }, apiUrl: `${SERVER}/jmap/`, primaryAccounts: { 'urn:ietf:params:jmap:mail': 'acc' } });
      }
      const [name, args] = JSON.parse(String(init.body)).methodCalls[0] as [string, Record<string, unknown>];
      const answer = name === 'x:AppPassword/get' ? { list: [] } : args.create ? { created: { imp: { id: 'cred', secret: 'app-secret' } } } : { destroyed: args.destroy };
      return Response.json({ methodResponses: [[name, answer, '0']] });
    }));
    // No remembered session of the own account in slot 0: nothing goes back there.
    requestWith(passwordCookies(1));
    const { GET } = await import('@/app/api/auth/impersonate/route');
    const opened = setCookieHeaders(await GET(request(`/api/auth/impersonate?token=${mintJwt(USER)}`, 'GET')));
    expect(opened).toContainEqual(expect.stringMatching(/^jmap_impersonated=1; .*; Secure; SameSite=none$/));

    requestWith(Object.fromEntries(opened.map((header) => {
      const pair = header.split(';')[0]!;
      const at = pair.indexOf('=');
      return [pair.slice(0, at), decodeURIComponent(pair.slice(at + 1))];
    })));
    const { POST } = await import('@/app/api/auth/impersonate/return/route');
    const returned = await POST(request('/api/auth/impersonate/return', 'POST'));
    expect(returned.status).toBe(200);
    expect(deleted(returned)).toEqual([
      ...deletions(['jmap_session', 'jmap_stalwart_ctx', 'jmap_impersonation', 'jmap_impersonation_restore']),
      deletion('jmap_impersonated', 'Secure; SameSite=none'),
    ].sort());
  });

  it('signs the dashboard out with its own fixed SameSite, Secure by the request', async () => {
    const { DELETE } = await import('@/app/api/admin/auth/route');
    requestWith({ admin_session: createAdminSession() });
    expect(deleted(await DELETE(request('/api/admin/auth', 'DELETE')))).toEqual(deletions(['admin_session'], 'Secure; HttpOnly; SameSite=lax'));
    requestWith({ admin_session: createAdminSession() });
    const overHttp = new NextRequest('http://webmail.example/api/admin/auth', { method: 'DELETE', headers: SAME_ORIGIN });
    expect(deleted(await DELETE(overHttp))).toEqual(deletions(['admin_session'], 'HttpOnly; SameSite=lax'));
  });

  it('drops a dashboard session that does not open in the same way', async () => {
    requestWith({ admin_session: 'not-sealed-here' });
    const refused = await requireAdminAuth(request('/api/admin/config', 'GET'));
    if (!('error' in refused)) throw new Error('It opened');
    expect(refused.error.status).toBe(401);
    expect(deleted(refused.error)).toEqual(deletions(['admin_session'], 'Secure; HttpOnly; SameSite=lax'));
  });
});

describe('deleting cookies over plain http', () => {
  it('leaves Secure out where COOKIE_SECURE is false', async () => {
    sameSite = 'lax';
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('COOKIE_SECURE', 'false');
    requestWith({ ...passwordCookies(1), ...tokenCookies(1) });
    expect(deleted(await sessionRoute.DELETE(request('/api/auth/session?slot=1', 'DELETE'))))
      .toEqual(deletions(['jmap_session_1', 'jmap_stalwart_ctx_1'], 'HttpOnly; SameSite=lax'));
    requestWith({ ...passwordCookies(1), ...tokenCookies(1) });
    expect(deleted(await tokenRoute.DELETE(request('/api/auth/token?slot=1', 'DELETE'))))
      .toEqual(deletions(Object.keys(tokenCookies(1)), 'HttpOnly; SameSite=lax'));
  });
});
