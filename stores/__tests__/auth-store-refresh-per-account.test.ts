import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Each test loads a fresh store: the clients and refresh timers live at module level.
let useAuthStore: typeof import('../auth-store').useAuthStore;
let useAccountStore: typeof import('../account-store').useAccountStore;

type FetchInput = Parameters<typeof fetch>[0];
type FetchInit = Parameters<typeof fetch>[1];

const SERVER = 'https://mail.example.test';

function account(id: string, slot: number, active: boolean) {
  return {
    id,
    label: id,
    serverUrl: SERVER,
    username: `${id}@example.test`,
    authMode: 'oauth' as const,
    rememberMe: true,
    displayName: id,
    email: `${id}@example.test`,
    lastLoginAt: Date.now(),
    isConnected: false,
    hasError: false,
    isDefault: active,
    cookieSlot: slot,
    avatarColor: '#000',
  };
}

function session(username: string) {
  return {
    username,
    accounts: { acc: { name: username } },
    primaryAccounts: { 'urn:ietf:params:jmap:mail': 'acc' },
    apiUrl: `${SERVER}/jmap`,
    downloadUrl: `${SERVER}/download`,
    uploadUrl: `${SERVER}/upload`,
    capabilities: {},
  };
}

function jsonResponse(status: number, body: unknown) {
  const res = {
    ok: status >= 200 && status < 300,
    status,
    redirected: false,
    url: '',
    headers: { get: () => null },
    json: async () => body,
    text: async () => JSON.stringify(body),
    clone() { return res; },
  };
  return res;
}

/**
 * Reproduction for the silent account drop (#989).
 *
 * Two OAuth accounts: A (active, slot 0) and B (background, slot 1). B's
 * cached access token is already expired as far as the mail server is
 * concerned, so B's first JMAP call gets a 401 and its client asks the store
 * for a fresh token. The store must refresh SLOT 1 (B's refresh token) and
 * hand B a token minted for B - not force-rotate the active account's
 * refresh token and hand B the active account's token.
 */
describe('auth-store: token refresh is scoped to the account that needs it', () => {
  const forcedRefreshSlots: number[] = [];
  const deletedSessions: string[] = [];
  let freshCounter = 0;
  let bCachedExpired = true;
  let slot1Refused = false;
  /** What the token route says about slot 1's sign-in. */
  let slot1SignIn: { server_url?: string; signed_in_at?: number; account?: string | null; unstamped?: boolean } = {};
  /** The remembered password session of slot 1. */
  let slot1Session: Record<string, unknown> | null = null;

  beforeEach(async () => {
    vi.restoreAllMocks();
    vi.resetModules();
    ({ useAuthStore } = await import('../auth-store'));
    ({ useAccountStore } = await import('../account-store'));
    const browserNavigation = await import('@/lib/browser-navigation');
    sessionStorage.clear();
    localStorage.clear();
    forcedRefreshSlots.length = 0;
    deletedSessions.length = 0;
    freshCounter = 0;
    bCachedExpired = true;
    slot1Refused = false;
    slot1SignIn = {};
    slot1Session = null;
    window.history.pushState({}, '', '/en');
    vi.spyOn(browserNavigation, 'replaceWindowLocation').mockImplementation(() => {});

    useAccountStore.setState({
      accounts: [account('A', 0, true), account('B', 1, false)],
      activeAccountId: 'A',
      defaultAccountId: 'A',
    });
    useAuthStore.setState({
      isAuthenticated: true,
      isLoading: false,
      error: null,
      serverUrl: SERVER,
      username: 'A@example.test',
      client: null,
      authMode: 'oauth',
      rememberMe: true,
      accessToken: null,
      tokenExpiresAt: null,
      connectionLost: false,
      activeAccountId: 'A',
    });

    const fetchMock = vi.fn(async (input: FetchInput, init?: FetchInit) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      const headers = (init?.headers ?? {}) as Record<string, string>;

      // Bulwark token route: plain PUT hands back the cached token for the
      // slot; force=true mints a fresh one for that slot.
      const m = url.match(/^\/api\/auth\/token\?slot=(\d+)(&force=true)?$/);
      if (m && method === 'PUT') {
        const slot = Number(m[1]);
        const who = slot === 0 ? 'A' : 'B';
        const expected = headers['X-Signed-In-At'];
        if (slot === 1 && expected && !slot1SignIn.unstamped && slot1SignIn.signed_in_at !== undefined && expected !== String(slot1SignIn.signed_in_at)) {
          return jsonResponse(409, { error: 'other_sign_in', ...slot1SignIn });
        }
        if (m[2]) {
          forcedRefreshSlots.push(slot);
          if (slot === 1 && slot1Refused) return jsonResponse(401, { error: 'invalid_grant' });
          freshCounter += 1;
          return jsonResponse(200, { access_token: `${who}-fresh-${freshCounter}`, expires_in: 3600, ...(slot === 1 ? slot1SignIn : {}) });
        }
        return jsonResponse(200, { access_token: `${who}-cached`, expires_in: 3600, ...(slot === 1 ? slot1SignIn : {}) });
      }
      if (url === '/api/auth/session?slot=1' && method === 'PUT' && slot1Session) return jsonResponse(200, slot1Session);
      if (url.startsWith('/api/auth/session') && method === 'DELETE') {
        deletedSessions.push(url);
        return jsonResponse(200, {});
      }
      if (url.startsWith('/api/auth/token') && method === 'DELETE') {
        return jsonResponse(200, {});
      }
      // Without an answer the page asks again, also after the test.
      if (/^\/api\/(admin\/)?policy/.test(url)) return jsonResponse(200, {});
      if (url === '/api/auth/stalwart-context') {
        return jsonResponse(200, { ok: true });
      }

      // Mail server: B's cached token is expired; everything else is accepted
      // and answered with the session of the account the token belongs to.
      if (url === `${SERVER}/.well-known/jmap`) {
        const auth = headers.Authorization ?? '';
        if (auth === 'Bearer B-cached' && bCachedExpired) return jsonResponse(401, {});
        const owner = auth.includes('Bearer A') ? 'A' : 'B';
        return jsonResponse(200, session(`${owner}@example.test`));
      }
      // Anything else (display-name lookups etc.) is irrelevant here.
      return jsonResponse(404, {});
    });
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    for (const client of useAuthStore.getState().getAllConnectedClients().values()) {
      try { client.disconnect(); } catch { /* ignore */ }
    }
    vi.unstubAllGlobals();
  });

  it('refreshes the background account\'s own slot and hands its client its own token', async () => {
    await useAuthStore.getState().checkAuth();

    // Background restore of B runs fire-and-forget after A is up.
    await vi.waitFor(() => {
      expect(forcedRefreshSlots.length).toBeGreaterThan(0);
    });
    // Give the retry-after-refresh a moment to land.
    await vi.waitFor(() => {
      expect(useAuthStore.getState().getClientForAccount('B')).toBeDefined();
    });

    // The refresh B asked for must be spent on B's slot, never on A's.
    expect(forcedRefreshSlots).toEqual([1]);

    // B ends up holding a token minted for B, not A's.
    const clientB = useAuthStore.getState().getClientForAccount('B')!;
    expect(clientB.getAuthHeader()).toMatch(/^Bearer B-fresh-/);

    // Nobody got evicted and the active session is untouched.
    const ids = useAccountStore.getState().accounts.map((a) => a.id).sort();
    expect(ids).toEqual(['A', 'B']);
    expect(useAuthStore.getState().isAuthenticated).toBe(true);
    expect(deletedSessions).toEqual([]);
  });

  it('renews each account through its own slot when the scheduled refresh fires', async () => {
    bCachedExpired = false;
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      await useAuthStore.getState().checkAuth();
      await vi.waitFor(() => {
        expect(useAuthStore.getState().getClientForAccount('B')).toBeDefined();
      });
      expect(forcedRefreshSlots).toEqual([]);

      await vi.advanceTimersByTimeAsync(3600_000);

      expect([...forcedRefreshSlots].sort()).toEqual([0, 1]);
      expect(useAuthStore.getState().getClientForAccount('A')!.getAuthHeader()).toMatch(/^Bearer A-fresh-/);
      expect(useAuthStore.getState().getClientForAccount('B')!.getAuthHeader()).toMatch(/^Bearer B-fresh-/);
      expect(useAuthStore.getState().accessToken).toMatch(/^A-fresh-/);
    } finally {
      vi.useRealTimers();
    }
  });

  describe('when another tab uses the slot', () => {
    const SIGNED_IN = Date.now() - 60_000;
    const LATER = SIGNED_IN + 5000;
    const storedList = (id: string) => localStorage.setItem('account-registry', JSON.stringify({ state: { accounts: [account('A', 0, true), account(id, 1, false)] }, version: 0 }));
    const renewB = () => useAuthStore.getState().refreshAccessToken({ accountId: 'B' });
    const headerOfB = () => useAuthStore.getState().getClientForAccount('B')?.getAuthHeader();

    /** B is connected in this tab; then slot 1 holds `signIn`, and the stored list has `holder` there. */
    async function slotTaken(signIn: typeof slot1SignIn, holder: string, { active = 'B' } = {}) {
      bCachedExpired = false;
      slot1SignIn = { server_url: SERVER, signed_in_at: SIGNED_IN, account: 'B@example.test' };
      useAccountStore.getState().updateAccount('B', { signedInAt: SIGNED_IN });
      await useAuthStore.getState().checkAuth();
      await vi.waitFor(() => expect(useAuthStore.getState().getClientForAccount('B')).toBeDefined());
      forcedRefreshSlots.length = 0;
      useAuthStore.setState({ activeAccountId: active });
      slot1SignIn = signIn;
      storedList(holder);
    }

    it.each([
      ['on another server', { server_url: 'https://other.example.test', signed_in_at: LATER, account: 'B@example.test' }, 'C'],
      ['on the same server', { server_url: SERVER, signed_in_at: LATER, account: 'C@example.test' }, 'C'],
      ['on the same server, and never got a name', { server_url: SERVER, signed_in_at: LATER, account: null }, 'B'],
      // An old tab wrote its own view of the list, with B on the slot.
      ['on the same server, unknown to the list', { server_url: SERVER, signed_in_at: LATER, account: 'C@example.test' }, 'B'],
    ])('takes no token of an account signed in there and starts the page again: %s', async (_name, signIn, holder) => {
      const { replaceWindowLocation } = await import('@/lib/browser-navigation');
      await slotTaken(signIn, holder);
      vi.mocked(replaceWindowLocation).mockClear();
      const list = localStorage.getItem('account-registry');
      const clientB = useAuthStore.getState().getClientForAccount('B')!;
      const before = clientB.getAuthHeader();
      expect(await renewB()).toBeNull();
      expect(await renewB()).toBeNull();

      expect(clientB.getAuthHeader()).toBe(before);
      expect(replaceWindowLocation).toHaveBeenCalledExactlyOnceWith('/en');
      // The other account's sign-in is neither spent nor ended, and its place in the list stays.
      expect(forcedRefreshSlots).toEqual([]);
      expect(deletedSessions).toEqual([]);
      expect(localStorage.getItem('account-registry')).toBe(list);
    });

    it.each([
      ['another account is on screen', 'A', {}],
      ['a message could not be saved', 'B', { failed: 1 }],
      ['another account would not outlive the reload', 'B', { forgetful: true }],
    ])('stays open and asks for a new sign-in, once, when %s', async (_name, active, { failed = 0, forgetful = false }: { failed?: number; forgetful?: boolean }) => {
      const { replaceWindowLocation } = await import('@/lib/browser-navigation');
      const { toast } = await import('../toast-store');
      const error = vi.spyOn(toast, 'error');
      await slotTaken({ server_url: SERVER, signed_in_at: LATER, account: 'C@example.test' }, 'C', { active });
      if (failed) vi.spyOn(await import('@/lib/compose-flush-registry'), 'flushComposers').mockResolvedValue({ failed, timedOut: false } as never);
      if (forgetful) useAccountStore.getState().updateAccount('A', { rememberMe: false });
      vi.mocked(replaceWindowLocation).mockClear();
      expect(await renewB()).toBeNull();
      expect(await renewB()).toBeNull();
      await vi.waitFor(() => expect(error).toHaveBeenCalledOnce());
      expect(replaceWindowLocation).not.toHaveBeenCalled();
      expect(forcedRefreshSlots).toEqual([]);
    });

    it('waits while a new sign-in on the slot has no name yet', async () => {
      const { replaceWindowLocation } = await import('@/lib/browser-navigation');
      await slotTaken({ server_url: SERVER, signed_in_at: LATER }, 'B');
      vi.mocked(replaceWindowLocation).mockClear();
      const before = headerOfB();
      expect(await renewB()).toBeNull();
      expect(headerOfB()).toBe(before);
      expect(forcedRefreshSlots).toEqual([]);
      expect(replaceWindowLocation).not.toHaveBeenCalled();

      // It was the account itself, signed in again in the other tab.
      slot1SignIn = { ...slot1SignIn, account: 'B@example.test' };
      expect(await renewB()).toMatch(/^B-fresh-/);
    });

    it.each([
      ['the server got a new address', { server_url: 'https://new-name.example.test', signed_in_at: SIGNED_IN, account: 'B@example.test' }, 'B'],
      ['an older tab wrote its own list', { server_url: SERVER, signed_in_at: SIGNED_IN }, 'C'],
      ['the account signed in again in the other tab', { server_url: `${SERVER}/`, signed_in_at: LATER, account: 'b@example.test' }, 'C'],
      ['the server says nothing about it', {}, 'B'],
      ['the server can no longer read when it signed in', { server_url: SERVER, signed_in_at: LATER, unstamped: true }, 'B'],
    ])('goes on renewing its own token when %s', async (_name, signIn, holder) => {
      await slotTaken(signIn, holder);
      const token = await renewB();
      expect(token).toMatch(/^B-fresh-/);
      expect(headerOfB()).toBe(`Bearer ${token}`);
    });

    it('does not open another account\'s remembered session as this one', async () => {
      useAccountStore.getState().updateAccount('B', { authMode: 'basic', signedInAt: SIGNED_IN });
      slot1Session = { serverUrl: SERVER, username: 'C@example.test', password: 'fake-password', signedInAt: LATER };
      await useAuthStore.getState().checkAuth();
      await vi.waitFor(() => expect(useAccountStore.getState().getAccountById('B')?.awaitingSignIn).toBe(true));
      expect(useAuthStore.getState().getClientForAccount('B')).toBeUndefined();
    });
  });

  it('requires sign-in only for the background account whose refresh token is refused', async () => {
    bCachedExpired = false;
    slot1Refused = true;
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      await useAuthStore.getState().checkAuth();
      await vi.waitFor(() => {
        expect(useAuthStore.getState().getClientForAccount('B')).toBeDefined();
      });

      await vi.advanceTimersByTimeAsync(3600_000);

      expect(useAccountStore.getState().accounts.map((a) => a.id)).toEqual(['A', 'B']);
      expect(useAccountStore.getState().getAccountById('B')).toMatchObject({ awaitingSignIn: true, isConnected: false });
      expect(useAuthStore.getState().getClientForAccount('B')).toBeUndefined();
      expect(useAuthStore.getState().isAuthenticated).toBe(true);
      expect(useAuthStore.getState().activeAccountId).toBe('A');
      expect(deletedSessions).not.toContain('/api/auth/session?slot=0');
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('failed renewals after a sign-out', () => {
  it.each(['one account', 'all accounts'])('do not count against the next sign-in, signing out %s', async (which) => {
    const { MAX_PERMANENT_REFRESH_FAILURES, clearAllRefreshTimers, clearRefreshTimer, recordPermanentRefreshFailure } =
      await import('../auth/refresh-schedule');
    for (let i = 1; i < MAX_PERMANENT_REFRESH_FAILURES; i++) expect(recordPermanentRefreshFailure(500, which)).toBe(false);
    if (which === 'one account') clearRefreshTimer(which);
    else clearAllRefreshTimers();
    expect(recordPermanentRefreshFailure(500, which)).toBe(false);
  });
});

it("keeps the server's sign-in time on a computer whose clock is wrong", async () => {
  vi.resetModules();
  const { noteSessionAnswer, signedInAtForSlot } = await import('../auth/slot-credentials');
  const accounts = (await import('../account-store')).useAccountStore;
  const hourAgo = Date.now() - 3600_000;
  accounts.setState({ accounts: [{ ...account('B', 1, false), signedInAt: hourAgo }] });
  const answer = (at: number) => new Response(JSON.stringify({ access_token: 'x', signed_in_at: at }));

  // A restore of a sign-in the list has already is not a new one.
  await noteSessionAnswer(answer(hourAgo), 1);
  expect(signedInAtForSlot(1)).toBeGreaterThan(hourAgo + 3000_000);
  await noteSessionAnswer(answer(hourAgo + 5000), 1);
  expect(signedInAtForSlot(1)).toBe(hourAgo + 5000);
});
