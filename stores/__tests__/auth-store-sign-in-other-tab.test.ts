import { beforeEach, describe, expect, it, vi } from 'vitest';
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
import { closingSlots } from '@/stores/auth/slot-credentials';

const SERVER = 'https://mail.example.com';
const T = 't@example.com';
const B = 'b@example.com';
let requests: string[] = [];
let onContextRequest: (() => void) | null = null;
let renewal: () => Response = () => new Response('{}', { status: 200 });
let session: () => Response = () => new Response('{}', { status: 200 });

beforeEach(() => {
  sessionStorage.clear();
  localStorage.clear();
  // A page that starts again keeps its slot closing; here the page stays.
  closingSlots.clear();
  requests = [];
  onContextRequest = null;
  renewal = () => new Response('{}', { status: 200 });
  session = () => new Response(JSON.stringify({ error: 'No session' }), { status: 401 });
  useAccountStore.setState({ accounts: [], activeAccountId: null, defaultAccountId: null });
  useAuthStore.setState({ isAuthenticated: false, client: null, activeAccountId: null, error: null });
  vi.spyOn(nav, 'replaceWindowLocation').mockImplementation(() => {});
  useEmailStore.setState({ prefetchInitialData: async () => {} } as never);
  vi.stubGlobal('fetch', vi.fn(async (input: unknown, init?: RequestInit) => {
    const url = String(input);
    if (!url.includes('/api/config')) requests.push(`${init?.method ?? 'GET'} ${url}`);
    if (url === '/api/auth/verify') return new Response(JSON.stringify({ result: 'ok' }), { status: 200 });
    if (url.startsWith('/api/auth/token') && init?.method === 'PUT') return renewal();
    if (url.startsWith('/api/auth/session') && init?.method === 'PUT') return session();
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

  describe('when this tab wrote its own view of the list since', () => {
    const PASSWORD_SESSION = () => new Response(JSON.stringify({ serverUrl: SERVER, username: T, password: 'fake-password' }), { status: 200 });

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
