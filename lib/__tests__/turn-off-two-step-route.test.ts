// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const log = vi.hoisted(() => vi.fn());
vi.mock('@/lib/logger', () => ({ logger: { warn: log, error: log, info: log, debug: log } }));
vi.mock('@/lib/admin/config-manager', () => ({
  configManager: { ensureLoaded: async () => {}, get: (_key: string, fallback: unknown) => fallback },
}));
const getStalwartCredentials = vi.hoisted(() => vi.fn());
vi.mock('@/lib/stalwart/credentials', () => ({ getStalwartCredentials }));

import { POST } from '@/app/api/account/stalwart/turn-off-two-step/route';

// Answers as Stalwart 1.0.3 and 1.3.2 gave them.
const MAIL = 'https://mail.example.org';
const USER = 'alice@example.org';
const calls: Array<{ url: string; auth: string | null; body: string }> = [];
let wrongCode = false;
let tooMany = false;
let changed: unknown;

beforeEach(() => {
  calls.length = 0;
  wrongCode = false;
  tooMany = false;
  changed = { updated: { singleton: null } };
  log.mockClear();
  getStalwartCredentials.mockResolvedValue({
    serverUrl: MAIL, authHeader: 'Bearer session', username: USER, accountName: USER, slot: 0, trusted: true,
  });
  vi.stubGlobal('fetch', vi.fn(async (input: unknown, init?: RequestInit) => {
    const url = String(input);
    const body = String(init?.body ?? '');
    calls.push({ url, auth: new Headers(init?.headers).get('authorization'), body });
    switch (url) {
      case `${MAIL}/auth/register`: return Response.json({ client_id: 'one-off' }, { status: 201 });
      case `${MAIL}/api/auth`: {
        if (tooMany) return new Response('', { status: 429, headers: { 'Retry-After': '900' } });
        if (wrongCode) return Response.json({ type: 'failure' });
        const query = new URLSearchParams(JSON.parse(body).query);
        return Response.json({ type: 'authenticated', location: `${query.get('redirect_uri')}?code=c&state=${query.get('state')}` });
      }
      case `${MAIL}/auth/token`: return Response.json({ access_token: 'one-off-at', refresh_token: 'one-off-rt', expires_in: 3600 });
      case `${MAIL}/jmap/`: return Response.json({ methodResponses: [['x:AccountPassword/set', changed, '0']] });
      case `${MAIL}/auth/revoke`: return new Response(null, { status: 200 });
      default: return new Response(null, { status: 404 });
    }
  }));
});
afterEach(() => { vi.unstubAllGlobals(); });

const turnOff = (overrides: Record<string, unknown> = {}) => POST(new NextRequest('https://webmail.example.org/api/account/stalwart/turn-off-two-step', {
  method: 'POST',
  headers: { origin: 'https://webmail.example.org', host: 'webmail.example.org', 'sec-fetch-site': 'same-origin', 'content-type': 'application/json' },
  body: JSON.stringify({ accountId: 'a1', serverUrl: MAIL, username: USER, password: 'typed-pw', code: '123456', ...overrides }),
}));
const to = (path: string) => calls.find((call) => call.url === `${MAIL}${path}`)!;

describe('turning two-step sign-in off with the typed password and code', () => {
  it('signs in once for these settings only, makes the change and revokes the sign-in', async () => {
    const response = await turnOff();

    expect(response.status).toBe(200);
    expect(JSON.parse(to('/auth/register').body).scope).toBe('urn:stalwart:oauth:scope:security');
    const login = JSON.parse(to('/api/auth').body);
    expect(login).toMatchObject({ accountName: USER, accountSecret: 'typed-pw', mfaToken: '123456' });
    expect(new URLSearchParams(login.query).get('scope')).toBe('urn:stalwart:oauth:scope:security');
    expect(to('/jmap/').auth).toBe('Bearer one-off-at');
    expect(JSON.parse(to('/jmap/').body).methodCalls).toEqual([['x:AccountPassword/set', {
      accountId: 'a1', update: { singleton: { currentSecret: 'typed-pw', otpAuth: { otpUrl: null, otpCode: '123456' } } },
    }, '0']]);
    expect(calls.at(-1)!.url).toBe(`${MAIL}/auth/revoke`);
    expect(new URLSearchParams(calls.at(-1)!.body).get('token')).toBe('one-off-rt');
    expect(response.headers.get('set-cookie')).toBeNull();
    expect(await response.text()).not.toContain('one-off');
  });

  it.each([
    ['another account', { username: 'bob@example.org' }],
    ['another server', { serverUrl: 'https://other.example.org' }],
  ])('sends nothing anywhere when the slot holds %s by now', async (_name, named) => {
    expect((await turnOff(named)).status).toBe(409);
    expect(calls).toEqual([]);
  });

  it('answers a wrong code as one, and logs neither it nor the password', async () => {
    wrongCode = true;
    const response = await turnOff();
    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({ error: 'invalid_credentials' });
    expect(calls.some((call) => call.url === `${MAIL}/jmap/`)).toBe(false);
    expect(JSON.stringify(log.mock.calls)).not.toMatch(/typed-pw|123456/);
  });

  it('passes on a 429 of the mail server with its Retry-After', async () => {
    tooMany = true;
    const response = await turnOff();
    expect(response.status).toBe(429);
    expect(response.headers.get('Retry-After')).toBe('900');
    expect(await response.json()).toEqual({ error: 'too_many_attempts' });
  });

  it('revokes the sign-in too when the server refused the change', async () => {
    changed = { notUpdated: { singleton: { type: 'forbidden', description: 'typed-pw' } } };
    expect((await turnOff()).status).toBe(502);
    expect(calls.at(-1)!.url).toBe(`${MAIL}/auth/revoke`);
    expect(JSON.stringify(log.mock.calls)).not.toMatch(/typed-pw|123456/);
  });
});
