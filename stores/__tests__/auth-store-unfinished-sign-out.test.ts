import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createConfig } from '@/lib/__tests__/fixtures/config';
import { installFakeLocks } from '@/lib/app-lock/__tests__/fake-locks';

// A sign-out the server or a proxy in front of it doesn't let through: it is
// tried again, kept in a note until it is finished, and no start signs anyone
// back in meanwhile. Each window is a fresh copy of the app on the same storage
// and the same cookies.

vi.mock('@/lib/jmap/client', async () => ({ JMAPClient: (await import('./helpers/login-client')).TokenLoginClient }));
vi.mock('@/lib/stalwart/principal', () => ({ fetchPrincipalDisplayName: async () => null }));

const SERVER = 'https://mail.example.test';
/** What this browser keeps about an unfinished sign-out. */
const noted = () => Object.entries({ ...localStorage }).filter(([key]) => /^bulwark-(cookies-to-clear|sign-in-hold|sign-out-failed)/.test(key));
const PROVIDER_LOGOUT = 'https://id.example.test/logout?client_id=webmail';

const account = (name: string, cookieSlot: number, over: object = {}) => ({
  id: `${name}@mail.example.test`, label: name, serverUrl: SERVER, username: name, authMode: 'basic', rememberMe: true, cookieSlot,
  displayName: name, email: name, isConnected: true, hasError: false, lastLoginAt: 1, avatarColor: '#000', isDefault: cookieSlot === 0, ...over,
});

/** The browser's cookies: whose remembered session each slot holds. */
const jar = new Map<number, string>();
/** Those a sign-in with tokens has set aside until it is up (lib/oauth/provider-sign-in-cookies.ts). */
const aside = new Map<number, string>();
const calls: string[] = [];
/** What comes back for a DELETE instead of the server's answer: a status, or 'unreached'. */
let inTheWay: (call: string) => number | 'unreached' | null;
/** The same for the write of a sign-in's context. */
let contextInTheWay: number | 'unreached' | null;
let moreAnswers: number;
const deletes = () => calls.filter((call) => call.startsWith('DELETE'));

async function server(input: unknown, init?: RequestInit): Promise<Response> {
  const url = new URL(String(input), 'https://webmail.example.test');
  const call = `${init?.method ?? 'GET'} ${url.pathname}${url.search}`;
  calls.push(call);
  const slot = Number(url.searchParams.get('slot') ?? 0);
  if (init?.method === 'DELETE') {
    const answer = inTheWay(call);
    if (answer === 'unreached') throw new TypeError('Failed to fetch');
    if (answer !== null) return new Response('<html>', { status: answer });
    if (url.pathname === '/api/auth/session') {
      for (const cookies of [jar, aside]) {
        if (url.searchParams.get('all') === 'true') cookies.clear();
        else cookies.delete(slot);
      }
    }
    const ending = url.searchParams.has('end_session') || url.searchParams.has('end_session_slot');
    return Response.json({ ok: true, ...(moreAnswers-- > 0 ? { more: true } : {}), ...(ending ? { end_session_url: PROVIDER_LOGOUT } : {}) });
  }
  if (url.pathname === '/api/auth/session' && init?.method === 'PUT') {
    const setAside = url.searchParams.has('slot') ? aside.get(slot) : undefined;
    if (!jar.has(slot) && setAside) { jar.set(slot, setAside); aside.delete(slot); }
    const username = jar.get(slot);
    return username ? Response.json({ serverUrl: SERVER, username, password: 'pw' }) : Response.json({ error: 'No session' }, { status: 401 });
  }
  if (url.pathname === '/api/auth/session' && init?.method === 'POST') {
    jar.set(slot, (JSON.parse(String(init.body)) as { username: string }).username);
    return Response.json({ ok: true });
  }
  if (url.pathname === '/api/auth/token' && init?.method === 'POST') {
    const earlier = jar.get(slot);
    if (earlier) { aside.set(slot, earlier); jar.delete(slot); }
    return Response.json({ access_token: 'dora', expires_in: 3600 });
  }
  if (url.pathname === '/api/auth/token' && init?.method === 'PUT') return Response.json({ error: 'No refresh token' }, { status: 401 });
  if (url.pathname === '/api/auth/stalwart-context') {
    if (contextInTheWay === 'unreached') throw new TypeError('Failed to fetch');
    if (contextInTheWay !== null) return new Response('<html>', { status: contextInTheWay });
    const context = JSON.parse(String(init?.body)) as { slot: number; newSignIn?: boolean; sessionKept?: boolean; tokenSignIn?: boolean };
    if (context.newSignIn || context.tokenSignIn) aside.delete(context.slot);
    if (context.tokenSignIn || (context.newSignIn && !context.sessionKept)) jar.delete(context.slot);
    return Response.json({ ok: true });
  }
  if (url.pathname === '/api/config') return Response.json(createConfig());
  return Response.json({});
}

async function openWindow() {
  vi.resetModules();
  const { useAuthStore } = await import('../auth-store');
  const { useAccountStore } = await import('../account-store');
  const nav = await import('@/lib/browser-navigation');
  const leave = vi.spyOn(nav, 'replaceWindowLocation').mockImplementation(() => {});
  return { auth: useAuthStore, accounts: useAccountStore, leave, note: await import('@/lib/auth/unfinished-sign-out') };
}

type Page = Awaited<ReturnType<typeof openWindow>>;

/** A window signed in to these accounts, the first on screen, with their cookies in the browser. */
async function signedIn(...entries: ReturnType<typeof account>[]) {
  const page = await openWindow();
  for (const entry of entries) jar.set(entry.cookieSlot, entry.username);
  page.accounts.setState({ accounts: entries as never, activeAccountId: entries[0].id, defaultAccountId: entries[0].id });
  page.auth.setState({ isAuthenticated: true, activeAccountId: entries[0].id, authMode: entries[0].authMode as never, username: entries[0].username, serverUrl: SERVER });
  return page;
}

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  jar.clear();
  aside.clear();
  calls.length = 0;
  inTheWay = () => null;
  contextInTheWay = null;
  moreAnswers = 0;
  window.history.pushState({}, '', '/en');
  vi.stubGlobal('fetch', vi.fn(server));
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => vi.unstubAllGlobals());

describe('which slots a sign-out clears', () => {
  it('the last account\'s takes a slot this page doesn\'t know along', async () => {
    const page = await signedIn(account('alice', 0));
    jar.set(7, 'somebody');
    await page.auth.getState().logout();
    expect([...jar.keys()]).toEqual([]);
    expect(noted()).toEqual([]);
  });

  it('one of two accounts\' leaves the other\'s alone', async () => {
    const page = await signedIn(account('alice', 0), account('bob', 1));
    await page.auth.getState().logout();
    await vi.waitFor(() => expect(noted()).toEqual([]));
    expect(deletes()).toEqual(['DELETE /api/auth/session?slot=0', 'DELETE /api/auth/token?slot=0']);
    expect([...jar]).toEqual([[1, 'bob']]);
  });
});

describe('asking the server', () => {
  it('asks again as long as an answer says more, and for the provider\'s address once', async () => {
    const page = await signedIn(account('alice', 3, { authMode: 'oauth', providerSession: true }));
    moreAnswers = 3;
    await page.auth.getState().logout();
    expect(deletes()).toHaveLength(5);
    expect(deletes().filter((call) => call.includes('end_session'))).toEqual(['DELETE /api/auth/token?all=true&end_session_slot=3']);
    expect(page.leave).toHaveBeenCalledWith(PROVIDER_LOGOUT);
  });

  it('stops when the browser keeps the cookies', async () => {
    const page = await signedIn(account('alice', 0));
    moreAnswers = Infinity;
    await page.auth.getState().logout();
    // Two endpoints, two tries each.
    expect(deletes()).toHaveLength(80);
    expect(page.note.signOutFailed()).toBe(true);
  });

  it('sends the token request once more after the session one when it is refused for its size, and takes the provider\'s address from there', async () => {
    const page = await signedIn(account('alice', 0, { authMode: 'oauth', providerSession: true }));
    inTheWay = (call) => (call.includes('/token') && jar.size > 0 ? 431 : null);
    // Both go out at once: the token request reaches the proxy with all cookies.
    vi.mocked(fetch).mockImplementationOnce(async (...args) => { await new Promise((resolve) => setTimeout(resolve, 20)); return server(...args); });
    await page.auth.getState().logout();
    const token = 'DELETE /api/auth/token?all=true&end_session_slot=0';
    expect(deletes()).toEqual([token, 'DELETE /api/auth/session?all=true', token]);
    expect(page.leave).toHaveBeenCalledWith(PROVIDER_LOGOUT);
    expect(noted()).toEqual([]);
  });

  it('keeps a note without a name when it is refused twice', async () => {
    const page = await signedIn(account('alice', 0));
    inTheWay = () => 502;
    await page.auth.getState().logout();
    expect(deletes()).toHaveLength(4);
    expect(page.auth.getState().isAuthenticated).toBe(false);
    expect(page.note.signOutFailed()).toBe(true);
    expect(noted()).not.toEqual([]);
    expect(JSON.stringify(noted())).not.toMatch(/alice|example/);
  });

  it('takes a page in the place of the server\'s answer for a refusal', async () => {
    const page = await signedIn(account('alice', 0));
    inTheWay = () => 200;
    await page.auth.getState().logout();
    expect(page.note.signOutFailed()).toBe(true);
  });

  it('tries again when the server was out of reach for a moment', async () => {
    const page = await signedIn(account('alice', 0));
    let out = 2;
    inTheWay = () => (out-- > 0 ? 'unreached' : null);
    await page.auth.getState().logout();
    expect(jar.size).toBe(0);
    expect(noted()).toEqual([]);
  });

  it('has the note before the first request, for a tab that is closed then', async () => {
    const page = await signedIn(account('alice', 0));
    const slots: number[][] = [];
    inTheWay = () => { slots.push(page.note.unfinishedSlots()); return null; };
    await page.auth.getState().logout();
    expect(slots).toHaveLength(2);
    expect(slots.every((list) => list.includes(0))).toBe(true);
  });
});

describe('the provider\'s session', () => {
  const FRESH_LOGIN = 'bulwark-fresh-login';
  const viaProvider = account('alice', 0, { authMode: 'oauth', providerSession: true });

  it('asks for a real login next time when the sign-out that ends it got no answer', async () => {
    const page = await signedIn(viaProvider);
    inTheWay = (call) => (call.includes('/token') ? 'unreached' : null);
    await page.auth.getState().logout();
    expect(page.leave).not.toHaveBeenCalledWith(PROVIDER_LOGOUT);
    expect(localStorage.getItem(FRESH_LOGIN)).not.toBeNull();
    // Finished later, it still doesn't end that session.
    inTheWay = () => null;
    const next = await openWindow();
    expect(await next.note.finishSignOut()).toBe(true);
    expect(localStorage.getItem(FRESH_LOGIN)).not.toBeNull();
  });

  it('asks for one from before the first request, for a tab that is closed then', async () => {
    const page = await signedIn(viaProvider);
    const asked: (string | null)[] = [];
    inTheWay = () => { asked.push(localStorage.getItem(FRESH_LOGIN)); return null; };
    await page.auth.getState().logout();
    expect(asked).toHaveLength(2);
    expect(asked).not.toContain(null);
    expect(page.leave).toHaveBeenCalledWith(PROVIDER_LOGOUT);
    expect(localStorage.getItem(FRESH_LOGIN)).toBeNull();
  });

  it('goes on asking for one until somebody signed in there', async () => {
    const page = await signedIn(viaProvider);
    inTheWay = (call) => (call.includes('/token') ? 'unreached' : null);
    await page.auth.getState().logout();
    inTheWay = () => null;
    expect(await page.auth.getState().login(SERVER, 'carol', 'pw', undefined, true)).toBe(true);
    expect(localStorage.getItem(FRESH_LOGIN)).not.toBeNull();
    expect(await page.auth.getState().loginWithOAuth(SERVER, 'code', 'verifier', `${SERVER}/en/auth/callback`)).toBe(true);
    expect(localStorage.getItem(FRESH_LOGIN)).toBeNull();
  });

  it('leaves it asked for when it was before', async () => {
    const page = await signedIn(viaProvider);
    localStorage.setItem(FRESH_LOGIN, '1');
    await page.auth.getState().logout();
    expect(localStorage.getItem(FRESH_LOGIN)).not.toBeNull();
  });
});

describe('the note', () => {
  it('of one slot leaves alone what another window changes about the others meanwhile', async () => {
    const page = await openWindow();
    page.note.noteSignOut(0);
    const write = vi.spyOn(Storage.prototype, 'setItem').mockImplementationOnce(function (this: Storage, key, value) {
      localStorage.removeItem('bulwark-cookies-to-clear:0');
      this.setItem(key, value);
    });
    page.note.noteSignOut(1);
    write.mockRestore();
    expect(page.note.unfinishedSlots()).toEqual([1]);
  });
});

describe('the next start', () => {
  /** Everyone signed out, and the server never heard of it. */
  async function leftBehind() {
    const page = await signedIn(account('alice', 0), account('bob', 1));
    inTheWay = () => 'unreached';
    await page.auth.getState().logoutAll();
    expect([...jar.keys()]).toEqual([0, 1]);
    calls.length = 0;
  }

  it('finishes the sign-out first and signs nobody in', async () => {
    await leftBehind();
    inTheWay = () => null;
    const page = await openWindow();
    await page.auth.getState().checkAuth();
    expect(calls.indexOf('DELETE /api/auth/session?all=true')).toBe(calls.findIndex((call) => call.includes('/api/auth/')));
    expect(jar.size).toBe(0);
    expect(noted()).toEqual([]);
    expect(page.auth.getState().isAuthenticated).toBe(false);
  });

  it('adopts nothing while the server stays out of reach', async () => {
    await leftBehind();
    const page = await openWindow();
    await page.auth.getState().checkAuth();
    expect(calls.filter((call) => call.startsWith('PUT'))).toEqual([]);
    expect(page.auth.getState().isAuthenticated).toBe(false);
    expect(page.note.signOutFailed()).toBe(true);
  });

  it('restores the account that stayed signed in, and not one still listed in a slot of the note', async () => {
    const page = await signedIn(account('alice', 0), account('bob', 1));
    page.note.noteSignOut(1);
    inTheWay = () => 502;
    const next = await openWindow();
    await next.auth.getState().checkAuth();
    await vi.waitFor(() => expect(next.auth.getState().restoringAccounts).toBeFalsy());
    expect(next.auth.getState().activeAccountId).toBe('alice@mail.example.test');
    expect(next.accounts.getState().getAccountById('bob@mail.example.test')).toMatchObject({ awaitingSignIn: true });
    expect(calls).not.toContain('PUT /api/auth/session?slot=1');
    expect(deletes().every((call) => call.endsWith('slot=1'))).toBe(true);
    expect(jar.get(0)).toBe('alice');
  });
});

describe('a new sign-in after a sign-out that failed', () => {
  async function failedSignOut() {
    const page = await signedIn(account('alice', 0), account('bob', 1));
    inTheWay = () => 502;
    await page.auth.getState().logoutAll();
    return openWindow();
  }

  it('works, and only the other slots are cleared afterwards', async () => {
    const page = await failedSignOut();
    expect(await page.auth.getState().login(SERVER, 'carol', 'pw', undefined, true)).toBe(true);
    await vi.waitFor(() => expect(page.note.unfinishedSlots()).not.toContain(0));
    expect(jar.get(0)).toBe('carol');
    expect(page.note.unfinishedSlots()).toContain(1);

    inTheWay = () => null;
    calls.length = 0;
    const next = await openWindow();
    await next.auth.getState().checkAuth();
    expect(next.auth.getState().activeAccountId).toBe('carol@mail.example.test');
    expect([...jar]).toEqual([[0, 'carol']]);
    expect(deletes().some((call) => /all=true|slot=0$/.test(call))).toBe(false);
    expect(noted()).toEqual([]);
  });

  it('finishes the sign-out before it writes to the slot, when the server lets it', async () => {
    const page = await failedSignOut();
    inTheWay = () => null;
    calls.length = 0;
    expect(await page.auth.getState().login(SERVER, 'carol', 'pw', undefined, true)).toBe(true);
    await vi.waitFor(() => expect([...jar]).toEqual([[0, 'carol']]));
    expect(calls.indexOf('DELETE /api/auth/session?all=true')).toBeLessThan(calls.indexOf('POST /api/auth/session?slot=0'));
    expect(noted()).toEqual([]);
  });

  it('waits for a sign-out still under way in another window, whose answer would take its cookies', async () => {
    const locks = installFakeLocks();
    try {
      const page = await signedIn(account('alice', 0));
      let answer = () => {};
      const answered = new Promise<void>((resolve) => { answer = resolve; });
      vi.mocked(fetch).mockImplementationOnce(async (...args) => { await answered; return server(...args); });
      const signedOut = page.auth.getState().logout();
      await vi.waitFor(() => expect(deletes()).toEqual(['DELETE /api/auth/token?all=true']));

      const other = await openWindow();
      const signIn = other.auth.getState().login(SERVER, 'carol', 'pw', undefined, true);
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect(calls).not.toContain('POST /api/auth/session?slot=0');
      answer();
      await signedOut;
      expect(await signIn).toBe(true);
      await vi.waitFor(() => expect([...jar]).toEqual([[0, 'carol']]));
    } finally {
      locks.uninstall();
    }
  });

  // No earlier test's window has an account of that name.
  const DORA = 'dora@mail.example.test';
  const waysIn = [
    ['a password that isn\'t remembered', (page: Page) => page.auth.getState().login(SERVER, 'dora', 'pw', undefined, false)],
    ['the provider\'s page', (page: Page) => page.auth.getState().loginWithOAuth(SERVER, 'code', 'verifier', `${SERVER}/en/auth/callback`)],
  ] as const;
  /** Alice signed out alone, and the server never heard of it. */
  async function aliceLeftBehind() {
    const page = await signedIn(account('alice', 0));
    inTheWay = () => 502;
    await page.auth.getState().logout();
    expect([...jar]).toEqual([[0, 'alice']]);
    return openWindow();
  }

  describe.each(waysIn)('with %s', (_way, signIn) => {
    it.each([502, 200, 'unreached'] as const)('leaves the slot in the note when the write that drops the earlier session gets %s, and the next start signs nobody in', async (answer) => {
      const page = await aliceLeftBehind();
      contextInTheWay = answer;
      expect(await signIn(page)).toBe(true);
      expect(page.auth.getState().activeAccountId).toBe(DORA);
      expect([...jar.values(), ...aside.values()]).toEqual(['alice']);
      await vi.waitFor(() => expect(noted().map(([key]) => key)).not.toContain('bulwark-sign-in-hold:0'));
      expect(page.note.unfinishedSlots()).toContain(0);

      // Out of reach still, then back.
      calls.length = 0;
      const stuck = await openWindow();
      await stuck.auth.getState().checkAuth();
      expect(stuck.auth.getState().isAuthenticated).toBe(false);
      expect(calls.filter((call) => call.startsWith('PUT /api/auth/'))).toEqual([]);

      inTheWay = () => null;
      contextInTheWay = null;
      const next = await openWindow();
      await next.auth.getState().checkAuth();
      expect(next.auth.getState().isAuthenticated).toBe(false);
      expect(next.accounts.getState().accounts.map((entry) => entry.username)).not.toContain('alice');
      expect([jar.size, aside.size]).toEqual([0, 0]);
      expect(noted()).toEqual([]);
    });

    it('takes the slot out of the note when that write is confirmed', async () => {
      const page = await aliceLeftBehind();
      expect(await signIn(page)).toBe(true);
      expect([jar.size, aside.size]).toEqual([0, 0]);
      await vi.waitFor(() => expect(page.note.unfinishedSlots()).not.toContain(0));
    });
  });

  it('with a remembered password leaves the slot in the note when neither write is confirmed', async () => {
    const page = await aliceLeftBehind();
    contextInTheWay = 502;
    vi.mocked(fetch).mockImplementation(async (...args) => (String(args[0]).startsWith('/api/auth/session') && args[1]?.method === 'POST' ? new Response('<html>') : server(...args)));
    expect(await page.auth.getState().login(SERVER, 'dora', 'pw', undefined, true)).toBe(true);
    await vi.waitFor(() => expect(noted().map(([key]) => key)).not.toContain('bulwark-sign-in-hold:0'));
    expect(page.note.unfinishedSlots()).toContain(0);
  });

  it('takes over the slot from a try whose page is gone', async () => {
    const gone = await aliceLeftBehind();
    await gone.note.readyForSignIn(0);
    const page = await openWindow();
    expect(await page.auth.getState().login(SERVER, 'dora', 'pw', undefined, true)).toBe(true);
    await vi.waitFor(() => expect(page.note.unfinishedSlots()).not.toContain(0));
    expect([...jar]).toEqual([[0, 'dora']]);
  });

  it('keeps its slot while another window tries to finish', async () => {
    const page = await failedSignOut();
    await page.note.readyForSignIn(0);
    inTheWay = () => null;
    calls.length = 0;
    const other = await openWindow();
    expect(await other.note.finishSignOut()).toBe(false);
    expect(jar.has(0)).toBe(true);
    expect(jar.has(1)).toBe(false);
    // The sign-in came to nothing: what is in the slot is the old one's.
    page.note.releaseHeldSlots();
    expect(await other.note.finishSignOut()).toBe(true);
    expect(jar.has(0)).toBe(false);
  });
});
