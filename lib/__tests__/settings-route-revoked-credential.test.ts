// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

// GHSA-pgpj-r2xr-985r: settings sync took the context cookie as proof of
// identity without asking the mail server, so after an app password was
// revoked the cookie it had minted still read and wrote the settings.

vi.mock('@/lib/auth/session-secret', () => ({
  getSessionSecret: () => 's'.repeat(64),
  hasSessionSecret: () => true,
}));
vi.mock('@/lib/logger', () => ({
  logger: { warn: () => {}, error: () => {}, info: () => {}, debug: () => {} },
}));
vi.mock('@/lib/admin/config-manager', () => ({
  configManager: {
    ensureLoaded: async () => {},
    get: (key: string, fallback: unknown) => {
      if (key === 'settingsSyncEnabled') return true;
      if (key === 'jmapServerUrl') return SERVER;
      return fallback;
    },
    getPolicy: () => ({ restrictions: {} }),
  },
}));

const jar = new Map<string, string>();
vi.mock('next/headers', () => ({
  cookies: async () => ({
    get: (name: string) => (jar.has(name) ? { name, value: jar.get(name)! } : undefined),
    set: (name: string, value: string) => { jar.set(name, value); },
    delete: (name: string) => { jar.delete(name); },
    getAll: () => [...jar].map(([name, value]) => ({ name, value })),
  }),
}));

const store = new Map<string, Record<string, unknown>>();
vi.mock('@/lib/settings-sync', () => ({
  loadUserSettings: async (username: string, serverUrl: string) => store.get(`${username}|${serverUrl}`) ?? null,
  updateUserSettings: async (username: string, serverUrl: string, change: (stored: Record<string, unknown> | null) => Record<string, unknown>) => {
    store.set(`${username}|${serverUrl}`, change(store.get(`${username}|${serverUrl}`) ?? null));
  },
  deleteUserSettings: async (username: string, serverUrl: string) => { store.delete(`${username}|${serverUrl}`); },
}));

const SERVER = 'https://mail.example.org';
const USER = 'alice@example.org';
const SAME_ORIGIN = { 'sec-fetch-site': 'same-origin', 'content-type': 'application/json' };

/** App passwords the mail server takes right now. */
const valid = new Set<string>();
/** Authorization headers of access tokens it takes. */
const validTokens = new Set<string>();
let serverDown = false;
let fetchSpy: ReturnType<typeof vi.spyOn>;

function basic(pass: string): string {
  return `Basic ${Buffer.from(`${USER}:${pass}`).toString('base64')}`;
}

async function signIn(authHeader: string) {
  jar.clear();
  const { setStalwartAuthContextInStore } = await import('@/lib/stalwart/auth-context');
  const cookieStore = {
    get: (n: string) => (jar.has(n) ? { name: n, value: jar.get(n)! } : undefined),
    set: (n: string, v: string) => { jar.set(n, v); },
    delete: (n: string) => { jar.delete(n); },
  };
  setStalwartAuthContextInStore(cookieStore as never, 0, { serverUrl: SERVER, username: USER, authHeader });
}

async function read() {
  const { GET } = await import('@/app/api/settings/route');
  return GET(new NextRequest('https://webmail.example/api/settings', {
    headers: { 'x-settings-username': USER, 'x-settings-server': SERVER },
  }));
}

async function write(settings: Record<string, unknown>) {
  const { POST } = await import('@/app/api/settings/route');
  return POST(new NextRequest('https://webmail.example/api/settings', {
    method: 'POST',
    headers: SAME_ORIGIN,
    body: JSON.stringify({ username: USER, serverUrl: SERVER, settings }),
  }));
}

beforeEach(async () => {
  store.clear();
  valid.clear();
  validTokens.clear();
  serverDown = false;
  process.env.SETTINGS_SYNC_ENABLED = 'true';
  const { resetStoredCredentialBudgetForTests } = await import('@/lib/stalwart/stored-credential-budget');
  resetStoredCredentialBudgetForTests();
  const { resetCredentialLivenessForTests } = await import('@/lib/stalwart/credential-liveness');
  resetCredentialLivenessForTests();
  fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    if (serverDown) throw new TypeError('fetch failed');
    expect(String(input)).toBe(`${SERVER}/.well-known/jmap`);
    const auth = new Headers(init?.headers).get('authorization') ?? '';
    const ok = validTokens.has(auth) || [...valid].some((pass) => basic(pass) === auth);
    return new Response(ok ? '{}' : '', { status: ok ? 200 : 401 });
  });
});

afterEach(() => {
  fetchSpy.mockRestore();
});

describe('settings sync with a stored app password (GHSA-pgpj-r2xr-985r)', () => {
  it('reads and writes while the mail server takes the app password', async () => {
    valid.add('app-pass');
    await signIn(basic('app-pass'));
    expect((await write({ theme: 'dark' })).status).toBe(200);
    expect(await (await read()).json()).toEqual({ settings: { theme: 'dark' } });
    // Seen working once: the next calls in the window don't ask again.
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });

  it('refuses reads and writes once the app password is revoked', async () => {
    store.set(`${USER}|${SERVER}`, { signature: 'private' });
    await signIn(basic('revoked-pass'));
    const res = await read();
    expect(res.status).toBe(403);
    expect((await write({ signature: 'attacker' })).status).toBe(403);
    expect(store.get(`${USER}|${SERVER}`)).toEqual({ signature: 'private' });
    // The refusal is remembered: the server isn't asked again for a while.
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });

  it('answers 503, not a match, when the mail server cannot be asked', async () => {
    serverDown = true;
    store.set(`${USER}|${SERVER}`, { signature: 'private' });
    await signIn(basic('app-pass'));
    expect((await read()).status).toBe(503);
  });

  it('holds an access token to the same check, once per window', async () => {
    validTokens.add('Bearer tok');
    await signIn('Bearer tok');
    expect((await write({ theme: 'light' })).status).toBe(200);
    expect((await read()).status).toBe(200);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    await signIn('Bearer revoked');
    expect((await read()).status).toBe(403);
    expect((await write({ theme: 'dark' })).status).toBe(403);
    expect(store.get(`${USER}|${SERVER}`)).toEqual({ theme: 'light' });
  });
});
