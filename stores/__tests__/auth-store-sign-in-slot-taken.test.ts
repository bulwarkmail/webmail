import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createConfig } from '@/lib/__tests__/fixtures/config';

// A "sign in again" for account T on slot s, while another tab removes T and
// gives slot s to account B. Nothing of T's may end up in B's slot: the
// sign-in stops before its token exchange when the slot is no longer T's,
// and when the slot changes hands after the exchange, it is cleared and B
// signs in again.
const server = vi.hoisted(() => ({ onConnect: null as ((renew: () => Promise<string | null>) => Promise<void>) | null }));
vi.mock('@/lib/jmap/client', async () => {
  const { TokenLoginClient } = await import('./helpers/login-client');
  class Client extends TokenLoginClient {
    renew: () => Promise<string | null> = async () => null;
    static withBearer(serverUrl: string, token: string, _username?: string, renew?: () => Promise<string | null>) {
      const client = new this(serverUrl, token);
      if (renew) client.renew = renew;
      return client;
    }
    async connect() { await server.onConnect?.(this.renew); }
  }
  return { JMAPClient: Client };
});
vi.mock('@/lib/stalwart/principal', () => ({ fetchPrincipalDisplayName: async () => null }));

import * as nav from '@/lib/browser-navigation';
import { useAuthStore } from '@/stores/auth-store';
import { useAccountStore } from '@/stores/account-store';
import { useEmailStore } from '@/stores/email-store';
import { requireAccountSignIn } from '@/stores/auth/account-eviction';
import { waitForCredentialCleanup } from '@/stores/auth/slot-credentials';
import { useIdentityStore } from '@/stores/identity-store';

const SERVER = 'https://mail.example.com';
const T = 't@example.com';
const B = 'b@example.com';
let requests: string[] = [];
let holdDeletes: Promise<void> | null = null;
let onContextRequest: (() => void) | null = null;

beforeEach(() => {
  sessionStorage.clear();
  localStorage.clear();
  requests = [];
  holdDeletes = null;
  onContextRequest = null;
  server.onConnect = null;
  useAccountStore.setState({ accounts: [], activeAccountId: null, defaultAccountId: null });
  useAuthStore.setState({ isAuthenticated: false, client: null, activeAccountId: null, error: null });
  vi.spyOn(nav, 'replaceWindowLocation').mockImplementation(() => {});
  useEmailStore.setState({ prefetchInitialData: async () => {} } as never);
  vi.stubGlobal('fetch', vi.fn(async (input: unknown, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? 'GET';
    requests.push(`${method} ${url}`);
    if (method === 'DELETE' && holdDeletes) await holdDeletes;
    if (url === '/api/auth/stalwart-context') {
      onContextRequest?.();
      return new Response('{}', { status: 200 });
    }
    if ((url.startsWith('/api/auth/token') && method === 'POST') || url === '/api/auth/sso/complete') {
      return new Response(JSON.stringify({ access_token: T, expires_in: 3600, remember: true }), { status: 200 });
    }
    if (url.includes('/api/config')) return new Response(JSON.stringify(createConfig()), { status: 200 });
    return new Response('{}', { status: 200 });
  }));
});

function addAccount(username: string): string {
  return useAccountStore.getState().addAccount({
    label: username, serverUrl: SERVER, username, authMode: 'oauth', rememberMe: true,
    displayName: username, email: username, lastLoginAt: 1, isConnected: false, hasError: false, isDefault: false,
  });
}

/** Another tab removes T, and B gets T's slot. */
function giveSlotToB(tId: string): string {
  useAccountStore.getState().removeAccount(tId);
  return addAccount(B);
}

const SIGN_IN_AGAIN = {
  OAuth: (id: string) => {
    sessionStorage.setItem('oauth_reauthenticate_account', id);
    return useAuthStore.getState().loginWithOAuth(SERVER, 'fake-code', 'fake-verifier', `${SERVER}/callback`);
  },
  'server-side SSO': (id: string) => {
    sessionStorage.setItem('oauth_reauthenticate_account', id);
    return useAuthStore.getState().loginWithServerSso('fake-code', 'fake-state');
  },
};
const EXCHANGE = { OAuth: 'POST /api/auth/token?slot=0', 'server-side SSO': 'POST /api/auth/sso/complete' };

it.each(Object.entries(SIGN_IN_AGAIN))('does not redeem the %s code into a slot that went to another account', async (kind, signIn) => {
  const tId = addAccount(T);
  // T's earlier session is still being cleared from slot 0, so the sign-in waits for that.
  let release = () => {};
  holdDeletes = new Promise<void>((resolve) => { release = resolve; });
  void requireAccountSignIn(tId, null);
  expect(useAccountStore.getState().getAccountById(tId)?.awaitingSignIn).toBe(true);

  const signedIn = signIn(tId);
  await vi.waitFor(() => expect(requests.filter((r) => r.startsWith('DELETE')).length).toBeGreaterThan(0));
  const bId = giveSlotToB(tId);
  expect(useAccountStore.getState().getAccountById(bId)?.cookieSlot).toBe(0);
  release();

  expect(await signedIn).toBe(false);
  expect(requests).not.toContain(EXCHANGE[kind as keyof typeof EXCHANGE]);
});

it('clears a slot that went to another account after the code was redeemed, and has its owner sign in again', async () => {
  const tId = addAccount(T);
  useAccountStore.getState().updateAccount(tId, { awaitingSignIn: true });
  let bId = '';
  onContextRequest = () => { bId = giveSlotToB(tId); };

  expect(await SIGN_IN_AGAIN.OAuth(tId)).toBe(false);

  expect(useAuthStore.getState().getClientForAccount(tId)).toBeUndefined();
  expect(useAccountStore.getState().getAccountById(tId)).toBeUndefined();
  await vi.waitFor(() => expect(requests).toContain('DELETE /api/auth/session?slot=0'));
  expect(requests).toContain('DELETE /api/auth/token?slot=0');
  expect(useAccountStore.getState().getAccountById(bId)?.awaitingSignIn).toBe(true);
});

it('signs out the account on screen whose slot this sign-in wrote to, shows the next one, and never shows the target\'s identities under its name', async () => {
  const C = 'c@example.com';
  expect(await useAuthStore.getState().login(SERVER, C, 'fake-password', undefined, true)).toBe(true);
  expect(await useAuthStore.getState().login(SERVER, B, 'fake-password', undefined, true)).toBe(true);
  const cId = useAccountStore.getState().accounts.find((account) => account.username === C)!.id;
  const bId = useAuthStore.getState().activeAccountId!;
  const tId = addAccount(T);
  useAccountStore.getState().updateAccount(tId, { awaitingSignIn: true });
  const tSlot = useAccountStore.getState().getAccountById(tId)!.cookieSlot;
  // T's identities in the identity store while B is the account on screen.
  let shownUnderB = false;
  const stop = useIdentityStore.subscribe((state) => {
    if (useAuthStore.getState().activeAccountId === bId && state.identities.some((identity) => identity.email === T)) shownUnderB = true;
  });
  // Meanwhile T goes and B is moved onto T's slot.
  onContextRequest = () => {
    useAccountStore.getState().removeAccount(tId);
    useAccountStore.getState().updateAccount(bId, { cookieSlot: tSlot });
  };

  expect(await SIGN_IN_AGAIN.OAuth(tId)).toBe(false);
  stop();

  expect(shownUnderB).toBe(false);
  await vi.waitFor(() => expect(requests).toContain(`DELETE /api/auth/session?slot=${tSlot}`));
  expect(requests).toContain(`DELETE /api/auth/token?slot=${tSlot}`);
  expect(useAccountStore.getState().getAccountById(bId)?.awaitingSignIn).toBe(true);
  // C is up, as the sign-out left it.
  const auth = useAuthStore.getState();
  expect(auth.activeAccountId).toBe(cId);
  expect(auth.isAuthenticated).toBe(true);
  expect(auth.client).toBe(auth.getClientForAccount(cId));
  expect(useIdentityStore.getState().identities.map((identity) => identity.email)).not.toContain(T);
});

const ADD_ACCOUNT = {
  OAuth: () => useAuthStore.getState().loginWithOAuth(SERVER, 'fake-code', 'fake-verifier', `${SERVER}/callback`),
  'server-side SSO': () => useAuthStore.getState().loginWithServerSso('fake-code', 'fake-state'),
};

it.each(Object.entries(ADD_ACCOUNT))('fails an account added through %s whose token the server refuses, and renews nobody else\'s', async (_kind, signIn) => {
  const activeId = addAccount(B);
  useAccountStore.setState({ activeAccountId: activeId });
  useAuthStore.setState({ isAuthenticated: true, activeAccountId: activeId });
  server.onConnect = async (renew) => {
    if (await renew() === null) throw new Error('Invalid username or password');
  };

  expect(await signIn()).toBe(false);

  expect(requests.filter((request) => request.startsWith('PUT /api/auth/token'))).toEqual([]);
  expect(useAuthStore.getState().activeAccountId).toBe(activeId);
  expect(useAccountStore.getState().accounts.map((account) => account.id)).toEqual([activeId]);
});

it('renews nothing for an account that isn\'t in the list yet', async () => {
  addAccount(B);
  expect(await useAuthStore.getState().refreshAccessToken({ accountId: 'new@example.com@mail.example.com' })).toBeNull();
  expect(requests.filter((request) => request.startsWith('PUT /api/auth/token'))).toEqual([]);
});

describe('an account signed in with its password that signs in again through the provider, without a target', () => {
  const again = {
    OAuth: () => useAuthStore.getState().loginWithOAuth(SERVER, 'fake-code', 'fake-verifier', `${SERVER}/callback`),
    'server-side SSO': () => useAuthStore.getState().loginWithServerSso('fake-code', 'fake-state'),
  };
  const deletes = () => requests.filter((request) => request.startsWith('DELETE'));

  it.each(Object.entries(again))('leaves nothing in its earlier slot: %s', async (_name, signIn) => {
    expect(await useAuthStore.getState().login(SERVER, T, 'fake-password', undefined, true)).toBe(true);
    requests = [];

    expect(await signIn()).toBe(true);

    expect(useAccountStore.getState().accounts).toMatchObject([{ username: T, cookieSlot: 1 }]);
    // The provider may count the earlier tokens and the new ones as one session: they are not revoked there.
    await vi.waitFor(() => expect(deletes().sort()).toEqual(['DELETE /api/auth/session?slot=0', 'DELETE /api/auth/token?slot=0&revoke=false']));
  });

  it('leaves its earlier slot alone when another tab gave it to another account', async () => {
    expect(await useAuthStore.getState().login(SERVER, T, 'fake-password', undefined, true)).toBe(true);
    const stored = JSON.parse(localStorage.getItem('account-registry')!);
    stored.state.accounts = [{ ...stored.state.accounts[0], id: `${B}@mail.example.com`, username: B, email: B }];
    localStorage.setItem('account-registry', JSON.stringify(stored));
    localStorage.setItem('account-sign-ins', JSON.stringify([{ id: `${B}@mail.example.com`, cookieSlot: 0, authMode: 'basic' }]));
    requests = [];

    expect(await again['server-side SSO']()).toBe(true);

    expect(useAccountStore.getState().accounts).toMatchObject([{ username: T, cookieSlot: 1 }]);
    await waitForCredentialCleanup(0);
    expect(deletes()).toEqual([]);
  });
});
