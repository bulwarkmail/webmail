import { beforeEach, expect, it, vi } from 'vitest';
import { createConfig } from '@/lib/__tests__/fixtures/config';

// A "sign in again" for account T on slot s, while another tab removes T and
// gives slot s to account B. Nothing of T's may end up in B's slot: the
// sign-in stops before its token exchange when the slot is no longer T's,
// and when the slot changes hands after the exchange, it is cleared and B
// signs in again.
vi.mock('@/lib/jmap/client', () => {
  class JMAPClient {
    constructor(public serverUrl: string, public username: string) {}
    // The test's token is the account's address.
    static withBearer(serverUrl: string, token: string) { return new JMAPClient(serverUrl, token); }
    async connect() {}
    getSessionUsername() { return this.username; }
    getUsername() { return this.username; }
    async getIdentities() { return [{ id: `id-${this.username}`, email: this.username, name: this.username, mayDelete: false }]; }
    getAuthHeader() { return 'Basic eA=='; }
    onConnectionChange() {}
    onRateLimit() {}
    getRateLimitRemainingMs() { return 0; }
    supportsContacts() { return false; }
    supportsPrincipals() { return false; }
    supportsVacationResponse() { return false; }
    supportsCalendars() { return false; }
    supportsSieve() { return false; }
    disconnect() {}
    getAccountId() { return `acct-${this.username}`; }
  }
  return { JMAPClient };
});
vi.mock('@/lib/stalwart/principal', () => ({ fetchPrincipalDisplayName: async () => null }));

import * as nav from '@/lib/browser-navigation';
import { useAuthStore } from '@/stores/auth-store';
import { useAccountStore } from '@/stores/account-store';
import { useEmailStore } from '@/stores/email-store';
import { requireAccountSignIn } from '@/stores/auth/account-eviction';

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
