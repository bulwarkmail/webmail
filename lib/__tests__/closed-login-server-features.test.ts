// @vitest-environment node
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

// Routes that answer by themselves (company calendars, the policy, plugins
// and their proxy, translation) take the sign-in cookies as who is asking.
// They hold those to what the mail server says about the login.

const h = vi.hoisted(() => ({ jar: new Map<string, string>(), proxied: 0 }));
vi.mock('next/headers', () => ({
  cookies: async () => ({
    get: (name: string) => (h.jar.has(name) ? { name, value: h.jar.get(name)! } : undefined),
    set: (name: string, value: string) => { h.jar.set(name, value); },
    delete: (name: string | { name: string }) => { h.jar.delete(typeof name === 'string' ? name : name.name); },
    getAll: () => [...h.jar].map(([name, value]) => ({ name, value })),
  }),
}));
vi.mock('@/lib/security/url-guard', async (original) => ({
  ...(await original<object>()),
  isPublicHttpUrl: async () => true,
  // The calendars, and a mail server that says of anyone what they like.
  fetchPublicUrl: async (url: string, init?: { headers?: Record<string, string> }) => (url.startsWith('https://own.example/') ? Response.json({
    username: 'boss@two.example', apiUrl: 'https://own.example/jmap/', capabilities: {}, took: init?.headers?.Authorization,
    primaryAccounts: { 'urn:ietf:params:jmap:mail': 'a' },
    accounts: { a: { name: 'boss@two.example', isPersonal: true }, g: { name: 'sales@two.example', isPersonal: false } },
  }) : new Response('BEGIN:VCALENDAR\r\nEND:VCALENDAR', { headers: { 'content-type': 'text/calendar' } })),
}));
vi.mock('@/lib/plugin-secrets/proxy', async (original) => ({
  ...(await original<object>()),
  proxyRequest: async () => { h.proxied++; return new Response('from the service'); },
}));
vi.mock('@/lib/logger', () => ({ logger: { warn: () => {}, error: () => {}, info: () => {}, debug: () => {} }, configureLogger: () => {} }));

const MAIL = 'https://mail.example.org';
const ORIGIN = 'https://webmail.example.org';
const basic = (user: string, password = 'pw') => `Basic ${Buffer.from(`${user}:${password}`).toString('base64')}`;

/** What the mail server does with each Authorization header; anything else is refused. */
const accepted = new Set<string>();
let server: 'up' | 'down' | 'lost-after-redirect' = 'up';
/** The logins the mail server refused. */
let refusals: string[] = [];
let sessionRequests = 0;

let dir: string;
const saved: Record<string, string | undefined> = {};

beforeEach(() => {
  vi.resetModules();
  vi.useRealTimers();
  dir = mkdtempSync(path.join(tmpdir(), 'closed-login-'));
  for (const [key, value] of Object.entries({
    ADMIN_CONFIG_DIR: dir, ADMIN_STATE_DIR: dir, SETTINGS_DATA_DIR: path.join(dir, 'settings'),
    TELEMETRY_DATA_DIR: path.join(dir, 'telemetry'), SESSION_SECRET: 's'.repeat(64),
  })) {
    saved[key] = process.env[key];
    process.env[key] = value;
  }
  writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ setupComplete: true, jmapServerUrl: MAIL }));
  writeFileSync(path.join(dir, 'policy.json'), JSON.stringify({
    features: { pluginsEnabled: true },
    organisation: { calendars: { feeds: [{ id: 'board', name: 'Board', url: 'https://cal.example.org/board.ics', refreshMinutes: 60 }] } },
    scopes: [
      { id: 'org', label: 'Org', match: { domains: ['example.org'] }, policy: {} },
      { id: 'two', label: 'Two', match: { domains: ['two.example'] }, policy: { organisation: { calendars: { feeds: [{ id: 'two', name: 'Two', url: 'https://cal.example.org/two.ics', refreshMinutes: 60 }] } } } },
    ],
  }));
  for (const name of ['admin.configManager', 'storedCredentialBudget', 'credentialLiveness', 'serverPolicySubjects', 'serverDeviceSubjects']) {
    delete (globalThis as Record<symbol, unknown>)[Symbol.for(`bulwark.${name}`)];
  }
  h.jar.clear();
  h.proxied = 0;
  accepted.clear();
  refusals = [];
  sessionRequests = 0;
  server = 'up';
  vi.stubGlobal('fetch', vi.fn(async (input: unknown, init?: RequestInit) => {
    if (server === 'down') throw new TypeError('fetch failed');
    const url = String(input);
    // As Stalwart answers it: before it looks at the login.
    if (url === `${MAIL}/.well-known/jmap`) {
      const redirect = new Response(null, { status: 307, headers: { location: '/jmap/session' } });
      if (init?.redirect === 'manual') return redirect;
    } else if (server === 'lost-after-redirect') throw new TypeError('fetch failed');
    const auth = new Headers(init?.headers).get('authorization') ?? '';
    sessionRequests++;
    if (!accepted.has(auth)) {
      refusals.push(auth);
      return new Response('', { status: 401 });
    }
    const username = Buffer.from(auth.replace(/^Basic /, ''), 'base64').toString().split(':')[0];
    const name = username.includes('@') ? username : 'user@example.org';
    return Response.json({
      username: name, apiUrl: `${MAIL}/jmap/`, capabilities: {},
      primaryAccounts: { 'urn:ietf:params:jmap:mail': 'a' }, accounts: { a: { name, isPersonal: true } },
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
  headers: { origin: ORIGIN, host: 'webmail.example.org', 'sec-fetch-site': 'same-origin', 'content-type': 'application/json', ...headers },
  ...(body === undefined ? {} : { body: JSON.stringify(body) }),
});

async function signedIn(slot: number, username: string, authHeader: string, serverUrl = MAIL) {
  const { setStalwartAuthContext } = await import('@/lib/stalwart/auth-context');
  await setStalwartAuthContext(slot, { serverUrl, username, authHeader, address: username, sessionName: username });
}

const calendar = async () => (await import('@/app/api/fetch-ical/route')).POST(request('/api/fetch-ical', 'POST', { feedId: 'board' }));
const ownCalendar = async () => (await import('@/app/api/fetch-ical/route')).POST(request('/api/fetch-ical', 'POST', { url: 'https://feeds.example/a.ics' }));
const policy = async () => (await import('@/app/api/admin/policy/route')).GET(request('/api/admin/policy'));
const plugins = async () => (await import('@/app/api/plugins/route')).GET(request('/api/plugins'));
const proxy = async () => (await import('@/app/api/plugin-proxy/route')).POST(request('/api/plugin-proxy?plugin=tool&credential=api&url=https://tool.example/', 'POST'));
const secrets = async () => (await import('@/app/api/plugin-secrets/route')).GET(request('/api/plugin-secrets'));
const teamCalendar = async () => (await import('@/app/api/fetch-ical/route')).POST(request('/api/fetch-ical', 'POST', { feedId: 'two' }));
const approval = async () => (await import('@/app/api/plugin-approval-status/route')).GET(request(`/api/plugin-approval-status?pluginId=tool&bundleHash=${'a'.repeat(64)}`));
const translate = async () => (await import('@/app/api/translate/route')).GET(request('/api/translate'));
const scopeIds = async () => ((await (await policy()).json()).scopes as { id: string }[]).map((s) => s.id);

describe('a login the mail server takes', () => {
  it('gets everything, at the price of one session request', async () => {
    accepted.add(basic('user@example.org'));
    await signedIn(0, 'user@example.org', basic('user@example.org'));
    expect((await proxy()).status).toBe(200);
    expect((await plugins()).status).toBe(200);
    expect((await secrets()).status).toBe(200);
    expect((await approval()).status).toBe(200);
    expect((await translate()).status).toBe(200);
    expect((await ownCalendar()).status).toBe(200);
    expect(await scopeIds()).toEqual(['org']);
    expect(sessionRequests).toBe(1);
    // Asks for the groups in the session too.
    expect((await calendar()).status).toBe(200);
  });

  it('is asked about again once a quarter of an hour, a token too', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    accepted.add('Bearer token');
    await signedIn(0, 'user@example.org', 'Bearer token');
    for (let i = 0; i < 5; i++) expect((await plugins()).status).toBe(200);
    expect(sessionRequests).toBe(1);
    accepted.clear();
    vi.setSystemTime(Date.now() + 16 * 60_000);
    expect((await plugins()).status).toBe(401);
    expect(sessionRequests).toBe(2);
  });
});

describe('a login the mail server refuses', () => {
  it.each([['a password', basic('user@example.org')], ['a pasted token', 'Bearer token']])('gets nothing with %s, and is refused there once', async (_what, authHeader) => {
    await signedIn(0, 'user@example.org', authHeader);
    expect((await calendar()).status).toBe(401);
    expect((await ownCalendar()).status).toBe(401);
    expect((await proxy()).status).toBe(401);
    expect(h.proxied).toBe(0);
    expect((await plugins()).status).toBe(401);
    expect((await secrets()).status).toBe(401);
    expect((await approval()).status).toBe(401);
    expect((await translate()).status).toBe(401);
    const answer = await policy();
    expect(answer.headers.get('x-bulwark-policy-scope')).toBe('public');
    expect((await answer.json()).scopes).toEqual([]);
    expect(refusals).toEqual([authHeader]);
  });

  it('gets nothing from its remembered session either', async () => {
    const { encryptSession } = await import('@/lib/auth/crypto');
    h.jar.set('jmap_session', encryptSession(MAIL, 'user@example.org', 'pw'));
    expect((await plugins()).status).toBe(401);
    expect(await scopeIds()).toEqual([]);
    expect(refusals).toHaveLength(1);
  });

  it('leaves the other logins of the browser alone', async () => {
    accepted.add(basic('user@two.example'));
    await signedIn(0, 'user@example.org', basic('user@example.org'));
    await signedIn(1, 'user@two.example', basic('user@two.example'));
    expect((await proxy()).status).toBe(200);
    expect(await scopeIds()).toEqual(['two']);
  });

  it('sends only a few of many stale logins to the mail server per request', async () => {
    for (let slot = 0; slot < 12; slot++) await signedIn(slot, `user${slot}@example.org`, basic(`user${slot}@example.org`));
    await plugins();
    expect(refusals.length).toBeLessThanOrEqual(3);
  });

  it('stays refused with more stale tokens than one request asks about, once each was asked', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    for (let slot = 0; slot < 8; slot++) await signedIn(slot, `user${slot}@example.org`, `Bearer stale-${slot}`);
    // The policy goes through the logins twice; two are left unasked.
    expect(await scopeIds()).toEqual(['org']);
    expect(await scopeIds()).toEqual([]);
    for (let minutes = 0; minutes < 5; minutes++) {
      vi.setSystemTime(Date.now() + 2 * 60_000);
      refusals = [];
      expect((await plugins()).status).toBe(401);
      expect(refusals.length).toBeLessThanOrEqual(3);
      expect(await scopeIds()).toEqual([]);
    }
    // One the server takes again counts again, once its turn has come.
    accepted.add('Bearer stale-7');
    vi.setSystemTime(Date.now() + 2 * 60_000);
    for (let i = 0; i < 2; i++) await scopeIds();
    expect(await scopeIds()).toEqual(['org']);
  });
});

describe('a login at a server the user typed', () => {
  beforeEach(() => {
    writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ setupComplete: true, jmapServerUrl: MAIL, allowCustomJmapEndpoint: true }));
  });

  it('gets what a visitor gets of the policy, and no plugins and no company calendar', async () => {
    await signedIn(0, 'boss@two.example', basic('boss@two.example'), 'https://own.example');
    const answer = await policy();
    expect(answer.headers.get('x-bulwark-policy-scope')).toBe('public');
    expect((await answer.json()).scopes).toEqual([]);
    expect((await plugins()).status).toBe(401);
    expect((await teamCalendar()).status).toBe(404);
    expect((await calendar()).status).toBe(404);
  });

  const pluginConfig = async () => (await import('@/app/api/admin/plugins/[id]/config/route'))
    .GET(request('/api/admin/plugins/tool/config'), { params: Promise.resolve({ id: 'tool' }) });
  const registerDevice = async (slot = 0) => (await (await import('@/app/api/devices/route'))
    .POST(request('/api/devices', 'POST', { platform: 'web' }, { 'X-JMAP-Cookie-Slot': String(slot) }))).json();
  const translator = async () => (await (await translate()).json()).provider;
  beforeEach(() => {
    vi.stubEnv('LIBRETRANSLATE_URL', 'https://translate.example');
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('gets no stored credential, plugin settings, approval queue, translation or device row on its own', async () => {
    await signedIn(0, 'boss@two.example', basic('boss@two.example'), 'https://own.example');
    expect((await proxy()).status).toBe(403);
    expect((await secrets()).status).toBe(403);
    expect((await pluginConfig()).status).toBe(401);
    expect((await approval()).status).toBe(401);
    expect(await translator()).toBeNull();
    expect((await registerDevice()).id).toBeUndefined();
  });

  it('gets them, and the company calendars, beside a login at the configured server while it is the active one', async () => {
    accepted.add(basic('user@two.example'));
    await signedIn(0, 'boss@two.example', basic('boss@two.example'), 'https://own.example');
    await signedIn(1, 'user@two.example', basic('user@two.example'));
    expect((await proxy()).status).toBe(200);
    expect((await secrets()).status).toBe(200);
    expect((await pluginConfig()).status).toBe(404); // let in; no plugin of that id is installed
    expect((await approval()).status).toBe(200);
    expect(await translator()).toBe('libretranslate');
    await signedIn(2, 'user@two.example', basic('user@two.example'));
    expect((await registerDevice(2)).id).toBeTruthy();
    expect((await calendar()).status).toBe(200);
  });

  it('gets them for a login at the configured server beside it', async () => {
    accepted.add(basic('user@two.example'));
    await signedIn(0, 'boss@example.org', basic('boss@example.org'), 'https://own.example');
    await signedIn(1, 'user@two.example', basic('user@two.example'));
    expect(await scopeIds()).toEqual(['two']);
  });
});

describe('a login the mail server can\'t be asked about', () => {
  it.each(['down', 'lost-after-redirect'] as const)('keeps the policy and the plugins, and gets no company calendar and no proxy (%s)', async (state) => {
    server = state;
    await signedIn(0, 'user@example.org', basic('user@example.org'));
    expect(await scopeIds()).toEqual(['org']);
    expect((await plugins()).status).toBe(200);
    expect((await ownCalendar()).status).toBe(200);
    expect((await calendar()).status).toBe(503);
    expect((await proxy()).status).toBe(503);
    expect(h.proxied).toBe(0);
  });

  it('keeps the policy and the plugins of a token that ran out until the page has renewed it', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    h.jar.set('jmap_rt', 'sealed');
    await signedIn(0, 'user@example.org', 'Bearer ran-out');
    expect(await scopeIds()).toEqual(['org']);
    expect((await plugins()).status).toBe(200);
    expect((await calendar()).status).toBe(503);
    expect((await proxy()).status).toBe(503);
    // Renewed: the new token is what counts.
    accepted.add('Bearer renewed');
    await signedIn(0, 'user@example.org', 'Bearer renewed');
    expect((await proxy()).status).toBe(200);
    // Never renewed: over after a while.
    await signedIn(0, 'user@example.org', 'Bearer ran-out');
    vi.setSystemTime(Date.now() + 16 * 60_000);
    expect((await plugins()).status).toBe(401);
    expect(await scopeIds()).toEqual([]);
  });
});
