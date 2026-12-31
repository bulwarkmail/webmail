import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createConfig } from '@/lib/__tests__/fixtures/config';

// Another tab removes account T and gives its cookie slot to account B while
// this tab runs a "sign in again" for T without a page load. This tab's
// account list never hears of it; the stored list does, and the sign-in
// goes by it.
vi.mock('@/lib/jmap/client', async () => ({ JMAPClient: (await import('./helpers/login-client')).TokenLoginClient }));
vi.mock('@/lib/stalwart/principal', () => ({ fetchPrincipalDisplayName: async () => null }));

import * as nav from '@/lib/browser-navigation';
import { useAuthStore } from '@/stores/auth-store';
import { useAccountStore } from '@/stores/account-store';
import { useEmailStore } from '@/stores/email-store';
import { clients } from '@/stores/auth/connected-clients';
import { requireAccountSignIn } from '@/stores/auth/account-eviction';
import { closingSlots } from '@/stores/auth/slot-credentials';

const SERVER = 'https://mail.example.com';
const T = 't@example.com';
const B = 'b@example.com';
let requests: string[] = [];
/** Who signs in on the provider's page. */
let ssoUser = T;
let onContextRequest: (() => void) | null = null;
let onVerify: (() => void) | null = null;
/** The server takes a two-step code and hands out tokens. */
let exchanged = false;
let renewal: (url: string) => Response = () => new Response('{}', { status: 200 });
let session: () => Response = () => new Response('{}', { status: 200 });

beforeEach(() => {
  sessionStorage.clear();
  localStorage.clear();
  // A page that starts again keeps its slot closing; here the page stays.
  closingSlots.clear();
  requests = [];
  ssoUser = T;
  onContextRequest = null;
  onVerify = null;
  exchanged = false;
  renewal = () => new Response('{}', { status: 200 });
  session = () => new Response(JSON.stringify({ error: 'No session' }), { status: 401 });
  useAccountStore.setState({ accounts: [], activeAccountId: null, defaultAccountId: null });
  useAuthStore.setState({ isAuthenticated: false, client: null, activeAccountId: null, error: null });
  vi.spyOn(nav, 'replaceWindowLocation').mockImplementation(() => {});
  useEmailStore.setState({ prefetchInitialData: async () => {} } as never);
  vi.stubGlobal('fetch', vi.fn(async (input: unknown, init?: RequestInit) => {
    const url = String(input);
    if (!url.includes('/api/config')) requests.push(`${init?.method ?? 'GET'} ${url}`);
    if (url === '/api/auth/verify') onVerify?.();
    if (url === '/api/auth/totp-token-exchange' && exchanged) return new Response(JSON.stringify({ access_token: T, expires_in: 3600 }), { status: 200 });
    if (url === '/api/auth/verify') return new Response(JSON.stringify({ result: 'ok' }), { status: 200 });
    if (url.startsWith('/api/auth/token') && init?.method === 'PUT') return renewal(url);
    if (url.startsWith('/api/auth/session') && init?.method === 'PUT') return session();
    if (url === '/api/auth/sso/complete') return new Response(JSON.stringify({ access_token: ssoUser, expires_in: 3600, remember: true }), { status: 200 });
    if (url === '/api/auth/stalwart-context') onContextRequest?.();
    if (url.includes('/api/config')) return new Response(JSON.stringify(createConfig()), { status: 200 });
    return new Response('{}', { status: 200 });
  }));
});

/** T, listed and waiting for a new sign-in on slot 0, in this tab and in storage. */
function waitingT(): string {
  const id = useAccountStore.getState().addAccount({
    label: T, serverUrl: SERVER, username: T, authMode: 'basic', rememberMe: true,
    displayName: T, email: T, lastLoginAt: 1, isConnected: false, hasError: false, isDefault: true,
  });
  useAccountStore.getState().updateAccount(id, { awaitingSignIn: true });
  return id;
}

/** What another tab writes: T gone, B on T's slot. This tab's store hears nothing. */
function otherTabGivesSlotToB(tId: string): void {
  const stored = JSON.parse(localStorage.getItem('account-registry')!);
  const t = stored.state.accounts.find((account: { id: string }) => account.id === tId);
  stored.state.accounts = [{ ...t, id: `${B}@mail.example.com`, username: B, email: B, awaitingSignIn: false }];
  localStorage.setItem('account-registry', JSON.stringify(stored));
}

it('does not write a password sign-in again into a slot another tab gave away', async () => {
  const tId = waitingT();
  otherTabGivesSlotToB(tId);

  expect(await useAuthStore.getState().login(SERVER, T, 'fake-password', undefined, true, tId)).toBe(false);

  expect(requests.filter((r) => r.startsWith('POST /api/auth/session') || r === 'POST /api/auth/stalwart-context')).toEqual([]);
  expect(useAuthStore.getState().getClientForAccount(tId)).toBeUndefined();
});

it.each([
  ['a password', (id: string) => useAuthStore.getState().login(SERVER, T, 'fake-password', undefined, true, id)],
  ['an access token', (id: string) => useAuthStore.getState().loginWithToken(SERVER, T, true, id)],
  ['a provider', (id: string) => {
    sessionStorage.setItem('oauth_reauthenticate_account', id);
    return useAuthStore.getState().loginWithOAuth(SERVER, 'fake-code', 'fake-verifier', `${SERVER}/callback`);
  }],
  ['server-side SSO', (id: string) => {
    sessionStorage.setItem('oauth_reauthenticate_account', id);
    return useAuthStore.getState().loginWithServerSso('fake-code', 'fake-state');
  }],
])('says that the account no longer waits, not that something is wrong with %s, when another tab removed it', async (_how, signIn) => {
  const tId = waitingT();
  otherTabGivesSlotToB(tId);
  expect(await signIn(tId)).toBe(false);
  expect(useAuthStore.getState().error).toBe('not_waiting');
});

it.each(['before', 'after'])('keeps the sign-in of another tab that was a moment earlier, %s the mail server answered', async (when) => {
  const tId = waitingT();
  const signsIn = () => {
    const stored = JSON.parse(localStorage.getItem('account-registry')!);
    stored.state.accounts[0].awaitingSignIn = false;
    localStorage.setItem('account-registry', JSON.stringify(stored));
  };
  if (when === 'before') onVerify = signsIn;
  else onContextRequest = signsIn;
  expect(await useAuthStore.getState().login(SERVER, T, 'fake-password', undefined, true, tId)).toBe(true);
  expect(requests.filter((r) => r.startsWith('DELETE /api/auth/session'))).toEqual([]);
  clients.clear();
});

describe('a sign-in that joins the one another tab just made', () => {
  const stored = () => JSON.parse(localStorage.getItem('account-registry')!);
  /** T signed in by the other tab, whose list this one hasn't heard of. */
  function joining(mailboxOwner?: string): string {
    const tId = waitingT();
    if (mailboxOwner) useAccountStore.getState().updateAccount(tId, { mailboxOwner });
    const list = stored();
    list.state.accounts[0].awaitingSignIn = false;
    localStorage.setItem('account-registry', JSON.stringify(list));
    return tId;
  }
  const signIn = (tId: string, totp?: string) => useAuthStore.getState().login(SERVER, T, 'fake-password', totp, true, tId);
  const slotCalls = () => requests.filter((r) => /slot=0|POST \/api\/auth\/(session|stalwart-context)/.test(r));

  it('goes on when nothing changed', async () => {
    expect(await signIn(joining(`acct-${T}`))).toBe(true);
    clients.clear();
  });

  it('writes nothing to the slot when it went to somebody else while the mail server was asked', async () => {
    const tId = joining();
    onVerify = () => otherTabGivesSlotToB(tId);
    expect(await signIn(tId)).toBe(false);
    expect(useAuthStore.getState().error).toBe('not_waiting');
    expect(slotCalls()).toEqual([]);
    expect(useAuthStore.getState().getClientForAccount(tId)).toBeUndefined();
  });

  it('does not open another mailbox that has the name by now', async () => {
    const tId = joining('somebody-before');
    expect(await signIn(tId)).toBe(false);
    expect(useAuthStore.getState().error).toBe('other_account');
    expect(slotCalls()).toEqual([]);
    expect(useAuthStore.getState().getClientForAccount(tId)).toBeUndefined();
  });

  it('leaves no tokens of that mailbox behind after a two-step code', async () => {
    const tId = joining('somebody-before');
    exchanged = true;
    expect(await signIn(tId, '123456')).toBe(false);
    expect(useAuthStore.getState().error).toBe('other_account');
    expect(requests).toContain('DELETE /api/auth/token?slot=0');
  });
});

it('clears the slot when another tab gives it away while the password sign-in runs', async () => {
  const tId = waitingT();
  onContextRequest = () => otherTabGivesSlotToB(tId);

  expect(await useAuthStore.getState().login(SERVER, T, 'fake-password', undefined, true, tId)).toBe(false);

  expect(useAuthStore.getState().getClientForAccount(tId)).toBeUndefined();
  expect(useAuthStore.getState().isAuthenticated).toBe(false);
  await vi.waitFor(() => expect(requests).toContain('DELETE /api/auth/session?slot=0'));
  expect(requests).toContain('DELETE /api/auth/token?slot=0');
});

it('goes by its own list when the stored one cannot be read', async () => {
  const tId = waitingT();
  localStorage.setItem('account-registry', '{not json');

  expect(await useAuthStore.getState().login(SERVER, T, 'fake-password', undefined, true, tId)).toBe(true);
});

describe('an account another tab signed in to at a second server on the same host', () => {
  const SECOND = `${SERVER}/second`;
  /** T listed here at the first server, on tokens. */
  function signedInElsewhere(): string {
    const id = useAccountStore.getState().addAccount({
      label: T, serverUrl: SERVER, username: T, authMode: 'oauth', rememberMe: true,
      displayName: T, email: T, lastLoginAt: 1, isConnected: false, hasError: false, isDefault: true,
    });
    localStorage.setItem('account-sign-ins', JSON.stringify([{ id, cookieSlot: 0, serverUrl: SECOND, authMode: 'oauth', signInId: 'theirs' }]));
    renewal = () => new Response(JSON.stringify({ access_token: T, expires_in: 3600 }), { status: 200 });
    return id;
  }

  afterEach(() => clients.clear());

  it('gets no token of that sign-in for its client here: the page starts again', async () => {
    const id = signedInElsewhere();
    const { JMAPClient } = await import('@/lib/jmap/client');
    clients.set(id, new JMAPClient(SERVER, T, ''));
    useAuthStore.setState({ isAuthenticated: true, activeAccountId: id });

    expect(await useAuthStore.getState().refreshAccessToken({ accountId: id })).toBeNull();

    expect(requests.filter((request) => request.includes('/api/auth/'))).toEqual([]);
    expect(nav.replaceWindowLocation).toHaveBeenCalledOnce();
  });

  it('is connected there, not here, once this tab opens it', async () => {
    const id = signedInElsewhere();
    const { JMAPClient } = await import('@/lib/jmap/client');
    const connected = vi.spyOn(JMAPClient, 'withBearer');

    await useAuthStore.getState().switchAccount(id);

    expect(connected.mock.calls.map(([server]) => server)).toEqual([SECOND]);
    connected.mockRestore();
  });
});

describe('an account on renewed tokens that another tab signs in to with its password', () => {
  let signIns = 0;
  /** T signed in here on tokens. */
  async function signedInOnTokens(): Promise<string> {
    renewal = () => new Response(JSON.stringify({ access_token: T, expires_in: 3600 }), { status: 200 });
    const id = useAccountStore.getState().addAccount({
      label: T, serverUrl: SERVER, username: T, authMode: 'oauth', rememberMe: true,
      displayName: T, email: T, lastLoginAt: 1, isConnected: false, hasError: false, isDefault: true,
    });
    useAccountStore.getState().updateAccount(id, { signedInAt: ++signIns });
    await useAuthStore.getState().checkAuth();
    expect(useAuthStore.getState().isAuthenticated).toBe(true);
    requests = [];
    renewal = () => new Response(JSON.stringify({ error: 'No refresh token' }), { status: 401 });
    return id;
  }

  it('is loaded again once its renewal is refused, and its new sign-in stays', async () => {
    const id = await signedInOnTokens();
    const stored = JSON.parse(localStorage.getItem('account-registry')!);
    stored.state.accounts[0].authMode = 'basic';
    localStorage.setItem('account-registry', JSON.stringify(stored));

    expect(await useAuthStore.getState().refreshAccessToken({ accountId: id })).toBeNull();

    expect(nav.replaceWindowLocation).toHaveBeenCalledExactlyOnceWith(window.location.pathname + window.location.search);
    expect(requests.filter((r) => r.startsWith('DELETE'))).toEqual([]);
    expect(JSON.parse(localStorage.getItem('account-registry')!)).toEqual(stored);
    expect(sessionStorage.getItem('session_expired')).toBeNull();
  });

  it.each([
    ['another account is on screen', { active: B }],
    ['a message could not be saved', { failed: 1 }],
    ['saving a message takes too long', { timedOut: true }],
    ['another account would not outlive the reload', { forgetful: true }],
  ])('stays open and asks for a new sign-in when %s', async (_name, { active, failed = 0, timedOut = false, forgetful = false }: { active?: string; failed?: number; timedOut?: boolean; forgetful?: boolean }) => {
    const { toast } = await import('@/stores/toast-store');
    const error = vi.spyOn(toast, 'error');
    if (forgetful) expect(await useAuthStore.getState().login(SERVER, B, 'fake-password', undefined, false)).toBe(true);
    const id = await signedInOnTokens();
    useAuthStore.setState({ activeAccountId: active ?? id });
    const flush = vi.spyOn(await import('@/lib/compose-flush-registry'), 'flushComposers').mockResolvedValue({ failed, timedOut } as never);
    const stored = JSON.parse(localStorage.getItem('account-registry')!);
    stored.state.accounts.find((account: { id: string }) => account.id === id).authMode = 'basic';
    localStorage.setItem('account-registry', JSON.stringify(stored));
    vi.mocked(nav.replaceWindowLocation).mockClear();

    expect(await useAuthStore.getState().refreshAccessToken({ accountId: id })).toBeNull();
    expect(await useAuthStore.getState().refreshAccessToken({ accountId: id })).toBeNull();

    await vi.waitFor(() => expect(error).toHaveBeenCalledOnce());
    expect(nav.replaceWindowLocation).not.toHaveBeenCalled();
    expect(requests.filter((r) => r.startsWith('DELETE'))).toEqual([]);
    flush.mockRestore();
    error.mockRestore();
  });

  const PASSWORD_SESSION = () => new Response(JSON.stringify({ serverUrl: SERVER, username: T, password: 'fake-password' }), { status: 200 });

  describe('while another account is on screen', () => {
    let error: ReturnType<typeof vi.spyOn>;
    beforeEach(async () => {
      error = vi.spyOn((await import('@/stores/toast-store')).toast, 'error');
      error.mockClear();
    });
    afterEach(() => error.mockRestore());

    /** T in the background on tokens another tab's sign-in ended, B on screen. */
    async function inBackground(listed: boolean): Promise<{ id: string; ended: ReturnType<typeof vi.spyOn> }> {
      expect(await useAuthStore.getState().login(SERVER, B, 'fake-password', undefined, true)).toBe(true);
      const id = await signedInOnTokens();
      useAuthStore.setState({ activeAccountId: `${B}@mail.example.com` });
      if (listed) {
        const stored = JSON.parse(localStorage.getItem('account-registry')!);
        stored.state.accounts.find((account: { id: string }) => account.id === id).authMode = 'basic';
        localStorage.setItem('account-registry', JSON.stringify(stored));
      }
      return { id, ended: vi.spyOn(clients.get(id)!, 'disconnect') };
    }

    it.each([['the list names', true], ['only its slot holds', false]])('is connected again with the sign-in %s', async (_name, listed) => {
      const { id, ended } = await inBackground(listed);
      const old = clients.get(id);
      session = PASSWORD_SESSION;

      expect(await useAuthStore.getState().refreshAccessToken({ accountId: id })).toBeNull();

      expect(ended).toHaveBeenCalled();
      expect(clients.get(id)).toMatchObject({ password: 'fake-password' });
      expect(clients.get(id)).not.toBe(old);
      expect(useAccountStore.getState().getAccountById(id)).toMatchObject({ authMode: 'basic', isConnected: true });
      expect(nav.replaceWindowLocation).not.toHaveBeenCalled();
      expect(error).not.toHaveBeenCalled();
    });

    it('is left for the next switch to it when the server cannot give the sign-in now', async () => {
      const { id, ended } = await inBackground(true);
      session = () => new Response('{}', { status: 503 });

      expect(await useAuthStore.getState().refreshAccessToken({ accountId: id })).toBeNull();

      expect(ended).toHaveBeenCalled();
      expect(clients.has(id)).toBe(false);
      expect(useAccountStore.getState().getAccountById(id)).toMatchObject({ authMode: 'basic', isConnected: false });

      session = PASSWORD_SESSION;
      await useAuthStore.getState().switchAccount(id);
      expect(useAuthStore.getState()).toMatchObject({ activeAccountId: id, isAuthenticated: true, client: { password: 'fake-password' } });
    });

    it('waits for a sign-in here when what is kept for it could not be moved out of the way', async () => {
      const { id } = await inBackground(true);
      session = PASSWORD_SESSION;
      const offline = await import('@/lib/offline/state');
      const check = vi.spyOn(offline, 'checkStoreOwner').mockRejectedValue(new Error(offline.STORE_NOT_CLEARED));

      expect(await useAuthStore.getState().refreshAccessToken({ accountId: id })).toBeNull();

      expect(check).toHaveBeenCalled();
      check.mockRestore();
      expect(clients.has(id)).toBe(false);
      expect(useAccountStore.getState().getAccountById(id)).toMatchObject({ awaitingSignIn: true });
      await vi.waitFor(() => expect(error).toHaveBeenCalled());
    });
  });

  describe('when this tab wrote its own view of the list since', () => {

    it('is loaded again on the password its slot holds, and its new sign-in stays', async () => {
      const id = await signedInOnTokens();
      session = PASSWORD_SESSION;

      expect(await useAuthStore.getState().refreshAccessToken({ accountId: id })).toBeNull();

      expect(nav.replaceWindowLocation).toHaveBeenCalledOnce();
      expect(requests.filter((r) => r.startsWith('DELETE'))).toEqual([]);
      expect(JSON.parse(localStorage.getItem('account-registry')!).state.accounts).toMatchObject([{ id, authMode: 'basic' }]);
    });

    it('opens on that password when the page is loaded first', async () => {
      const id = waitingT();
      useAccountStore.getState().updateAccount(id, { awaitingSignIn: false, authMode: 'oauth' });
      clients.clear();
      renewal = () => new Response(JSON.stringify({ error: 'No refresh token' }), { status: 401 });
      session = PASSWORD_SESSION;

      await useAuthStore.getState().checkAuth();

      expect(useAuthStore.getState()).toMatchObject({ isAuthenticated: true, authMode: 'basic', activeAccountId: id });
      expect(requests.filter((r) => r.startsWith('DELETE'))).toEqual([]);
    });

    it('stays signed in while the server cannot say what the slot holds', async () => {
      const id = await signedInOnTokens();
      session = () => new Response('{}', { status: 503 });
      expect(await useAuthStore.getState().refreshAccessToken({ accountId: id })).toBeNull();
      expect(requests).toContain('PUT /api/auth/session?slot=0');
      expect(useAuthStore.getState().isAuthenticated).toBe(true);
      expect(requests.filter((r) => r.startsWith('DELETE'))).toEqual([]);
    });
  });

  it('goes on in the slot it moved to when another tab signed in to it there', async () => {
    const id = await signedInOnTokens();
    const stored = JSON.parse(localStorage.getItem('account-registry')!);
    stored.state.accounts[0].cookieSlot = 3;
    localStorage.setItem('account-registry', JSON.stringify(stored));
    expect(await useAuthStore.getState().refreshAccessToken({ accountId: id })).toBeNull();
    expect(requests.filter((r) => r.startsWith('DELETE'))).toEqual([]);

    renewal = () => new Response(JSON.stringify({ access_token: T, expires_in: 3600 }), { status: 200 });
    expect(await useAuthStore.getState().refreshAccessToken({ accountId: id })).toBe(T);
    expect(requests).toContain('PUT /api/auth/token?slot=3&force=true');
    expect(nav.replaceWindowLocation).not.toHaveBeenCalled();
  });

  it('still ends here when the renewal is refused and no other tab signed in to it', async () => {
    const id = await signedInOnTokens();
    await useAuthStore.getState().refreshAccessToken({ accountId: id });
    await vi.waitFor(() => expect(requests).toContain('DELETE /api/auth/token?slot=0'));
    expect(useAuthStore.getState().isAuthenticated).toBe(false);
  });
});

describe('an account another tab signed in again to another slot, with the list written over by this tab', () => {
  const inSlot1 = (url: string) => (url.includes('slot=1')
    ? new Response(JSON.stringify({ access_token: T, expires_in: 3600 }), { status: 200 })
    : new Response(JSON.stringify({ error: 'No refresh token' }), { status: 401 }));

  /** T on its password in slot 0 signs in again through SSO, in slot 1. Then the list is this tab's again. */
  async function movedElsewhere(authMode: 'basic' | 'oauth'): Promise<string> {
    expect(await useAuthStore.getState().login(SERVER, T, 'fake-password', undefined, true)).toBe(true);
    const id = useAuthStore.getState().activeAccountId!;
    useAccountStore.getState().updateAccount(id, { authMode });
    const { accounts } = useAccountStore.getState();
    expect(await useAuthStore.getState().loginWithServerSso('fake-code', 'fake-state')).toBe(true);
    expect(useAccountStore.getState().getAccountById(id)?.cookieSlot).toBe(1);
    await vi.waitFor(() => expect(closingSlots.size).toBe(0));
    useAccountStore.setState({ accounts });
    renewal = inSlot1;
    requests = [];
    return id;
  }

  it('goes on there when its renewal is refused', async () => {
    const id = await movedElsewhere('oauth');

    expect(await useAuthStore.getState().refreshAccessToken({ accountId: id })).toBeNull();
    expect(await useAuthStore.getState().refreshAccessToken({ accountId: id })).toBe(T);

    expect(useAccountStore.getState().accounts).toMatchObject([{ id, cookieSlot: 1 }]);
    expect(useAuthStore.getState().isAuthenticated).toBe(true);
    expect(requests.filter((r) => r.startsWith('DELETE'))).toEqual([]);
  });

  it.each(['basic', 'oauth'] as const)('opens from there when the page is loaded, listed as %s', async (authMode) => {
    const id = await movedElsewhere(authMode);
    clients.clear();
    useAuthStore.setState({ isAuthenticated: false, client: null });
    const contexts: unknown[] = [];
    const answer = vi.mocked(fetch).getMockImplementation()!;
    vi.mocked(fetch).mockImplementation(async (input, init) => {
      if (String(input) === '/api/auth/stalwart-context') contexts.push(JSON.parse(String(init?.body)).slot);
      return answer(input, init);
    });

    await useAuthStore.getState().checkAuth();

    expect(useAuthStore.getState()).toMatchObject({ isAuthenticated: true, authMode: 'oauth', activeAccountId: id });
    expect(useAccountStore.getState().accounts).toMatchObject([{ id, cookieSlot: 1 }]);
    expect(contexts).toEqual([1]);
    expect(requests.filter((r) => r.startsWith('DELETE'))).toEqual([]);
  });

  it('forgets where an account signed in once it signs out', async () => {
    const stored = () => localStorage.getItem('account-sign-ins') ?? '';
    expect(await useAuthStore.getState().login(SERVER, T, 'fake-password', undefined, true)).toBe(true);
    expect(await useAuthStore.getState().login(SERVER, B, 'fake-password', undefined, true)).toBe(true);
    expect(stored()).toContain(T);
    useAuthStore.getState().removeAccount(`${T}@mail.example.com`);
    expect(stored()).not.toContain(T);
    expect(stored()).toContain(B);
    await useAuthStore.getState().logout();
    expect(stored()).not.toContain(B);
  });
});

describe('an account signed out here after another tab signed it out and gave its slot to a new one', () => {
  const Y = 'y@example.com';
  const tId = `${T}@mail.example.com`;
  const deletes = () => requests.filter((r) => r.startsWith('DELETE')).sort();
  const BOTH = (slot: number) => [`DELETE /api/auth/session?slot=${slot}`, `DELETE /api/auth/token?slot=${slot}`];

  /** T in slot 0 and B in slot 1. T signs out, Y signs in through SSO and gets slot 0. This tab still has T and B, T on screen. */
  async function slotGoneToY(): Promise<void> {
    const auth = useAuthStore.getState();
    expect(await auth.login(SERVER, T, 'fake-password', undefined, true)).toBe(true);
    expect(await auth.login(SERVER, B, 'fake-password', undefined, true)).toBe(true);
    const { accounts } = useAccountStore.getState();
    auth.removeAccount(tId);
    await vi.waitFor(() => expect(closingSlots.size).toBe(0));
    ssoUser = Y;
    expect(await auth.loginWithServerSso('fake-code', 'fake-state')).toBe(true);
    expect(useAccountStore.getState().getAccountById(`${Y}@mail.example.com`)?.cookieSlot).toBe(0);
    clients.delete(`${Y}@mail.example.com`);
    useAccountStore.setState({ accounts, activeAccountId: tId });
    useAuthStore.setState({ activeAccountId: tId });
    requests = [];
  }

  it.each([
    ['signs out', () => useAuthStore.getState().logout()],
    ['signs out before the next account is connected', () => {
      clients.clear();
      return useAuthStore.getState().logout();
    }],
    ['is removed', async () => {
      useAuthStore.setState({ activeAccountId: `${B}@mail.example.com` });
      useAuthStore.getState().removeAccount(tId);
    }],
    ['is refused', () => requireAccountSignIn(tId, null)],
  ])('leaves the new one signed in when it %s', async (_name, signOut) => {
    await slotGoneToY();
    await signOut();
    await vi.waitFor(() => expect(closingSlots.size).toBe(0));
    expect(deletes()).toEqual([]);
    expect(useAccountStore.getState().accounts.filter((account) => !account.awaitingSignIn)).toMatchObject([{ username: B }]);
  });

  it('leaves nobody\'s sign-in behind when no account stays', async () => {
    await slotGoneToY();
    await useAuthStore.getState().logout();
    await useAuthStore.getState().logout();
    expect(useAuthStore.getState().isAuthenticated).toBe(false);
    expect(deletes()).toEqual([...BOTH(0), ...BOTH(1)].sort());
  });

  it('ends its sign-in in the slot it moved to', async () => {
    const auth = useAuthStore.getState();
    expect(await auth.login(SERVER, T, 'fake-password', undefined, true)).toBe(true);
    const [t] = useAccountStore.getState().accounts;
    expect(await auth.loginWithServerSso('fake-code', 'fake-state')).toBe(true);
    expect(await auth.login(SERVER, B, 'fake-password', undefined, true)).toBe(true);
    await vi.waitFor(() => expect(closingSlots.size).toBe(0));
    useAccountStore.getState().updateAccount(tId, t);
    requests = [];

    auth.removeAccount(tId);

    await vi.waitFor(() => expect(deletes()).toEqual(BOTH(1)));
  });
});

describe('an account this tab drops after another tab signed it in again to the same slot', () => {
  const tId = `${T}@mail.example.com`;
  const deletes = () => requests.filter((r) => r.startsWith('DELETE')).sort();
  const SLOT_0 = ['DELETE /api/auth/session?slot=0', 'DELETE /api/auth/token?slot=0'];
  const settled = () => vi.waitFor(() => expect(closingSlots.size).toBe(0));

  /** T in slot 0 and B on screen. The other tab drops T and signs it in with its new password; this one still has the list from before. */
  async function signedInAgainElsewhere(): Promise<void> {
    const auth = useAuthStore.getState();
    expect(await auth.login(SERVER, T, 'old-password', undefined, true)).toBe(true);
    expect(await auth.login(SERVER, B, 'fake-password', undefined, true)).toBe(true);
    const { accounts, activeAccountId } = useAccountStore.getState();
    auth.removeAccount(tId, 'evicted');
    await settled();
    expect(await auth.login(SERVER, T, 'new-password', undefined, true)).toBe(true);
    expect(useAccountStore.getState().getAccountById(tId)?.cookieSlot).toBe(0);
    useAccountStore.setState({ accounts, activeAccountId });
    useAuthStore.setState({ activeAccountId });
    requests = [];
  }

  it.each([
    ['is removed', () => useAuthStore.getState().removeAccount(tId, 'evicted')],
    ['has to sign in again', () => requireAccountSignIn(tId, null)],
    ['ends on screen', () => {
      useAuthStore.setState({ activeAccountId: tId });
      return useAuthStore.getState().logout({ endProviderSession: false, keepLocalData: true });
    }],
  ])('keeps its new sign-in when it %s', async (_name, drop) => {
    await signedInAgainElsewhere();
    await drop();
    await settled();
    expect(deletes()).toEqual([]);
  });

  it('keeps its new sign-in when this tab has the account from before sign-ins had an id', async () => {
    await signedInAgainElsewhere();
    useAccountStore.getState().updateAccount(tId, { signInId: undefined });
    await requireAccountSignIn(tId, null);
    await settled();
    expect(deletes()).toEqual([]);
  });

  it('keeps its new sign-in when this tab only heard of it and is refused later', async () => {
    await signedInAgainElsewhere();
    // This tab ran on tokens until now, and an open message keeps it from starting again.
    useAccountStore.getState().updateAccount(tId, { authMode: 'oauth' });
    useAuthStore.setState({ activeAccountId: tId });
    renewal = () => new Response(JSON.stringify({ error: 'No refresh token' }), { status: 401 });
    const flush = vi.spyOn(await import('@/lib/compose-flush-registry'), 'flushComposers').mockResolvedValue({ failed: 1, timedOut: false } as never);
    await useAuthStore.getState().refreshAccessToken({ accountId: tId });
    expect(useAccountStore.getState().getAccountById(tId)?.authMode).toBe('basic');
    await useAuthStore.getState().logout({ endProviderSession: false, keepLocalData: true });
    await settled();
    expect(deletes()).toEqual([]);
    flush.mockRestore();
  });

  it('is cleared when this tab ran on the new sign-in itself', async () => {
    await signedInAgainElsewhere();
    clients.clear();
    session = () => new Response(JSON.stringify({ serverUrl: SERVER, username: T, password: 'new-password' }), { status: 200 });
    await useAuthStore.getState().switchAccount(tId);
    expect(useAuthStore.getState()).toMatchObject({ activeAccountId: tId, client: { password: 'new-password' } });
    await requireAccountSignIn(tId, null);
    await vi.waitFor(() => expect(deletes()).toEqual(SLOT_0));
  });

  it('is cleared when this tab renewed the new sign-in\'s tokens', async () => {
    await signedInAgainElsewhere();
    useAccountStore.getState().updateAccount(tId, { authMode: 'oauth' });
    renewal = () => new Response(JSON.stringify({ access_token: T, expires_in: 3600 }), { status: 200 });
    expect(await useAuthStore.getState().refreshAccessToken({ accountId: tId })).toBe(T);
    // The record is of a password sign-in: only which sign-in it was is looked at here.
    useAccountStore.getState().updateAccount(tId, { authMode: 'basic' });
    await requireAccountSignIn(tId, null);
    await vi.waitFor(() => expect(deletes()).toEqual(SLOT_0));
  });

  it('keeps the password another tab changed it to', async () => {
    const auth = useAuthStore.getState();
    expect(await auth.login(SERVER, B, 'fake-password', undefined, true)).toBe(true);
    expect(await auth.login(SERVER, T, 'old-password', undefined, true)).toBe(true);
    const { accounts } = useAccountStore.getState();
    Object.assign(clients.get(tId)!, { updateBasicAuth: () => {} });
    await auth.updateBasicPassword('new-password');
    useAccountStore.setState({ accounts });
    requests = [];
    await requireAccountSignIn(tId, null);
    await settled();
    expect(deletes()).toEqual([]);
  });
});

describe('the slots other tabs signed in to', () => {
  const tId = `${T}@mail.example.com`;
  const BOTH = (slot: number) => [`DELETE /api/auth/session?slot=${slot}`, `DELETE /api/auth/token?slot=${slot}`];

  it('are cleared when the last account here is dropped, also the one it moved to', async () => {
    const auth = useAuthStore.getState();
    expect(await auth.login(SERVER, T, 'fake-password', undefined, true)).toBe(true);
    const { accounts } = useAccountStore.getState();
    expect(await auth.loginWithServerSso('fake-code', 'fake-state')).toBe(true);
    await vi.waitFor(() => expect(closingSlots.size).toBe(0));
    useAccountStore.setState({ accounts });
    requests = [];

    await auth.logout({ endProviderSession: false, keepLocalData: true });

    expect(requests.filter((r) => r.startsWith('DELETE')).sort()).toEqual([...BOTH(0), ...BOTH(1)].sort());
  });

  it('are not given to an account added here', async () => {
    const auth = useAuthStore.getState();
    expect(await auth.login(SERVER, T, 'fake-password', undefined, true)).toBe(true);
    const { accounts } = useAccountStore.getState();
    expect(await auth.login(SERVER, B, 'fake-password', undefined, true)).toBe(true);
    useAccountStore.setState({ accounts, activeAccountId: tId });
    expect(useAccountStore.getState().getNextCookieSlot()).toBe(2);
  });

  it('include that of an account from a backup that signed in here', async () => {
    clients.clear();
    const id = waitingT();
    expect(await useAuthStore.getState().signInRestoredAccount(id, 'fake-password', true)).toBe(true);
    const account = useAccountStore.getState().getAccountById(id)!;
    expect(account.signInId).toBeTruthy();
    expect(JSON.parse(localStorage.getItem('account-sign-ins')!)).toMatchObject([{ id, serverUrl: SERVER, cookieSlot: 0, authMode: 'basic', signInId: account.signInId }]);
  });
});
