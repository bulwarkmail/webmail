// @vitest-environment node
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

// The organisation's domain rules follow the address the mail server reports
// for the account, whatever name or alias was typed at sign-in. What is kept
// per user (synced settings) stays keyed on the name it always was.

const h = vi.hoisted(() => ({ jar: new Map<string, string>() }));
vi.mock('next/headers', () => ({
  cookies: async () => ({
    get: (name: string) => (h.jar.has(name) ? { name, value: h.jar.get(name)! } : undefined),
    set: (name: string, value: string) => { h.jar.set(name, value); },
    delete: (name: string | { name: string }) => { h.jar.delete(typeof name === 'string' ? name : name.name); },
    getAll: () => [...h.jar].map(([name, value]) => ({ name, value })),
  }),
}));
vi.mock('@/lib/logger', () => ({ logger: { warn: () => {}, error: () => {}, info: () => {}, debug: () => {} }, configureLogger: () => {} }));
vi.mock('@/lib/telemetry/login-tracker', () => ({ recordLogin: () => {} }));

const MAIL = 'https://mail.a.test';
const ORIGIN = 'https://webmail.a.test';
const basic = (user: string) => `Basic ${Buffer.from(`${user}:pw`).toString('base64')}`;

/** What the server calls the account, whichever login it takes for it. */
let reported = 'john@a.test';
let down = false;
let sessionRequests = 0;
/** The client each session request named. */
let clients: (string | null)[] = [];
let dir: string;
const saved: Record<string, string | undefined> = {};

beforeEach(() => {
  vi.resetModules();
  dir = mkdtempSync(path.join(tmpdir(), 'reported-address-'));
  for (const [key, value] of Object.entries({
    ADMIN_CONFIG_DIR: dir, ADMIN_STATE_DIR: dir, SETTINGS_DATA_DIR: path.join(dir, 'settings'),
    TELEMETRY_DATA_DIR: path.join(dir, 'telemetry'), SESSION_SECRET: 's'.repeat(64), SETTINGS_SYNC_ENABLED: 'true',
  })) {
    saved[key] = process.env[key];
    process.env[key] = value;
  }
  writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ setupComplete: true, jmapServerUrl: MAIL }));
  writeFileSync(path.join(dir, 'policy.json'), JSON.stringify({
    scopes: [
      { id: 'a', label: 'A', match: { domains: ['a.test'] }, policy: {
        restrictions: { externalContentPolicy: { locked: true, value: 'block' } },
        organisation: { session: { maxHours: 1 }, devices: { noDownloads: true } },
      } },
      { id: 'team', label: 'Team', match: { groups: ['sales@a.test'] }, policy: {} },
      { id: 'b', label: 'B', match: { domains: ['b.test'] }, policy: { organisation: { session: { maxHours: 0 } } } },
    ],
  }));
  for (const name of ['admin.configManager', 'storedCredentialBudget', 'credentialLiveness', 'policyAddresses', 'serverPolicySubjects', 'serverDeviceSubjects', 'sessionLimitsSince']) {
    delete (globalThis as Record<symbol, unknown>)[Symbol.for(`bulwark.${name}`)];
  }
  h.jar.clear();
  reported = 'john@a.test';
  down = false;
  sessionRequests = 0;
  clients = [];
  vi.stubGlobal('fetch', vi.fn(async (_input: unknown, init?: RequestInit) => {
    if (down) throw new TypeError('fetch failed');
    if (init?.method === 'POST') {
      return Response.json({ methodResponses: [['Identity/get', { list: [{ email: 'john@a.test' }, { email: 'john@b.test' }] }, '0']] });
    }
    sessionRequests++;
    clients.push(new Headers(init?.headers).get('x-forwarded-for'));
    return Response.json({
      username: reported, apiUrl: `${MAIL}/jmap/`, capabilities: {},
      primaryAccounts: { 'urn:ietf:params:jmap:mail': 'm' }, accounts: { m: { name: reported, isPersonal: true } },
    });
  }));
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
  for (const [key, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  rmSync(dir, { recursive: true, force: true });
});

const request = (url: string, method = 'GET', body?: unknown, headers: Record<string, string> = {}) => new NextRequest(ORIGIN + url, {
  method,
  headers: {
    origin: ORIGIN, host: 'webmail.a.test', 'content-type': 'application/json',
    'sec-fetch-site': 'same-origin', 'sec-fetch-mode': 'cors', 'sec-fetch-dest': 'empty', ...headers,
  },
  ...(body === undefined ? {} : { body: JSON.stringify(body) }),
});

async function signIn(username: string, credential: { password: string } | { token: string } = { password: 'pw' }) {
  const { POST } = await import('@/app/api/auth/session/route');
  const res = await POST(request('/api/auth/session', 'POST', { serverUrl: MAIL, username, slot: 0, ...credential }));
  expect(res.status).toBe(200);
}

const policy = async () => (await import('@/app/api/admin/policy/route')).GET(request('/api/admin/policy'));
const scopes = async () => ((await (await policy()).json()).scopes as { id: string }[]).map((s) => s.id);
const credentials = async () => (await import('@/lib/stalwart/credentials')).getStalwartCredentials(request('/'));
const later = (hours: number) => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(Date.now() + hours * 60 * 60_000);
};

describe('the domain rules of a sign-in', () => {
  it.each([
    ['the name without its domain', 'john', { password: 'pw' }],
    ['the full address', 'john@a.test', { password: 'pw' }],
    ['an alias in another domain', 'john@b.test', { password: 'pw' }],
    ['a token for the name without its domain', 'john', { token: 'tok' }],
    ['a token for an alias in another domain', 'john@b.test', { token: 'tok' }],
  ])('are those of the account with %s', async (_what, username, credential) => {
    await signIn(username, credential);
    expect(await scopes()).toEqual(['a', 'team']);
    expect((await policy()).headers.get('x-bulwark-policy-domains')).toBe('a.test');
    const { serverPolicySubject } = await import('@/lib/admin/server-policy-subject');
    expect((await serverPolicySubject((await credentials())!)).email).toBe('john@a.test');
    const { serverDevicePolicy } = await import('@/lib/admin/server-device-policy');
    expect((await serverDevicePolicy((await credentials())!)).noDownloads).toBe(true);
    // The maximum session length of a.test, on both cookies.
    later(2);
    expect(await credentials()).toBeNull();
    const { GET } = await import('@/app/api/auth/session/route');
    expect((await GET(request('/api/auth/session?slot=0'))).status).toBe(401);
  });

  it('hold for its synced settings, which lie under the name the mail server gives', async () => {
    const { settingsId } = await import('@/lib/settings-sync');
    const { existsSync } = await import('node:fs');
    await signIn('john');
    const { GET, POST } = await import('@/app/api/settings/route');
    const save = await POST(request('/api/settings', 'POST', { username: 'john', serverUrl: MAIL, settings: { density: 'compact', externalContentPolicy: 'allow' } }));
    expect(save.status).toBe(200);
    expect(existsSync(path.join(dir, 'settings', `${settingsId('john@a.test', MAIL)}.enc`))).toBe(true);
    const load = await GET(request('/api/settings', 'GET', undefined, { 'x-settings-username': 'john', 'x-settings-server': MAIL }));
    expect((await load.json()).settings).toEqual({ density: 'compact' });
  });
});

describe('a sign-in from before the address was kept', () => {
  it.each(['context', 'remembered session'])('needs no new one (%s), and one request for its address', async (kind) => {
    if (kind === 'context') {
      const { setStalwartAuthContext } = await import('@/lib/stalwart/auth-context');
      await setStalwartAuthContext(0, { serverUrl: MAIL, username: 'john', authHeader: basic('john') });
    } else {
      const { encryptSession } = await import('@/lib/auth/crypto');
      h.jar.set('jmap_session', encryptSession(MAIL, 'john', 'pw', Date.now(), 'john', true));
      const { GET } = await import('@/app/api/auth/session/route');
      expect((await GET(request('/api/auth/session?slot=0'))).status).toBe(200);
    }
    for (let i = 0; i < 3; i++) expect(await scopes()).toEqual(['a', 'team']);
    expect(sessionRequests).toBe(1);
    later(2);
    expect(await credentials()).toBeNull();
  });

  it('has the question name the browser it came from', async () => {
    const from = { 'x-forwarded-for': '203.0.113.7' };
    const { setStalwartAuthContext } = await import('@/lib/stalwart/auth-context');
    const { encryptSession } = await import('@/lib/auth/crypto');
    const context = (user: string) => setStalwartAuthContext(0, { serverUrl: MAIL, username: user, authHeader: basic(user) });
    const remembered = (user: string) => { h.jar.set('jmap_session', encryptSession(MAIL, user, 'pw', Date.now(), user, true)); };
    const ways: [string, () => Promise<unknown>][] = [
      ['policy', async () => { await context('policy'); return (await import('@/app/api/admin/policy/route')).GET(request('/api/admin/policy', 'GET', undefined, from)); }],
      ['restore', async () => { remembered('restore'); return (await import('@/app/api/auth/session/route')).GET(request('/api/auth/session?slot=0', 'GET', undefined, from)); }],
      ['settings', async () => {
        await context('settings');
        return (await import('@/app/api/settings/route')).GET(request('/api/settings', 'GET', undefined, { ...from, 'x-settings-username': 'settings', 'x-settings-server': MAIL }));
      }],
    ];
    for (const [name, ask] of ways) {
      h.jar.clear();
      clients = [];
      await ask();
      expect([name, clients]).toEqual([name, ['203.0.113.7']]);
    }
  });

  it('goes by its login name while the mail server cannot be asked', async () => {
    down = true;
    const { setStalwartAuthContext } = await import('@/lib/stalwart/auth-context');
    await setStalwartAuthContext(0, { serverUrl: MAIL, username: 'john@a.test', authHeader: basic('john@a.test') });
    expect(await scopes()).toEqual(['a', 'team']);
  });

  it('reads the groups once the mail server answers again', async () => {
    await signIn('john@a.test');
    const { serverPolicySubject } = await import('@/lib/admin/server-policy-subject');
    const creds = (await credentials())!;
    delete (globalThis as Record<symbol, unknown>)[Symbol.for('bulwark.serverPolicySubjects')];
    const answer = Response.json({
      username: 'john@a.test', primaryAccounts: { 'urn:ietf:params:jmap:mail': 'm' },
      accounts: { m: { name: 'john@a.test', isPersonal: true }, g: { name: 'sales@a.test', isPersonal: false } },
    });
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('fetch failed'); }));
    expect(await serverPolicySubject(creds)).toEqual({ email: 'john@a.test', groups: [] });
    vi.stubGlobal('fetch', vi.fn(async (_input: unknown, init?: RequestInit) => {
      if (init?.method === 'POST') throw new TypeError('fetch failed');
      return answer.clone();
    }));
    expect(await serverPolicySubject(creds)).toEqual({ email: 'john@a.test', groups: ['sales@a.test'] });
  });
});

describe('a directory whose accounts have no address', () => {
  it('goes by the login name', async () => {
    reported = 'john';
    await signIn('john');
    expect(await scopes()).toEqual([]);
    h.jar.clear();
    await signIn('john@b.test');
    expect(await scopes()).toEqual(['b']);
    // Nothing is asked again for it.
    expect(sessionRequests).toBe(2);
  });
});

describe('a provider sign-in', () => {
  it('is renewed under the maximum session length of the account, not of the alias it named', async () => {
    const { refreshTokenCookieName } = await import('@/lib/oauth/tokens');
    const { readSignInStamp, writeSignInStamp } = await import('@/lib/auth/session-age');
    const { cookies } = await import('next/headers');
    const jar = await cookies();
    h.jar.set(refreshTokenCookieName(0), 'rt');
    // A stamp an older version named after the alias.
    writeSignInStamp(jar, 0, { signedInAt: Date.now(), refreshToken: 'rt', account: 'john@b.test' });
    const { POST } = await import('@/app/api/auth/stalwart-context/route');
    const res = await POST(request('/api/auth/stalwart-context', 'POST', { serverUrl: MAIL, username: 'john@b.test', authHeader: 'Bearer at', slot: 0 }));
    expect(res.status).toBe(200);
    expect(readSignInStamp(jar, 0, 'rt')?.account).toBe('john@a.test');
  });
});
