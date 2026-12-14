import { beforeEach, expect, it, vi } from 'vitest';
import { createConfig } from '@/lib/__tests__/fixtures/config';

// A "sign in again" for an account that is removed while the sign-in runs
// (in another tab, or by a second click) must not bring it back: the last
// check of the sign-in target, after the Stalwart context is written, stops
// it, and the slot's credentials go.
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

const SERVER = 'https://mail.example.com';
const T = 't@example.com';
let requests: string[] = [];
/** Runs once the Stalwart context request is in flight, before it answers. */
let onContextRequest: (() => void) | null = null;

beforeEach(() => {
  sessionStorage.clear();
  localStorage.clear();
  requests = [];
  onContextRequest = null;
  useAccountStore.setState({ accounts: [], activeAccountId: null, defaultAccountId: null });
  useAuthStore.setState({ isAuthenticated: false, client: null, activeAccountId: null, error: null });
  vi.spyOn(nav, 'replaceWindowLocation').mockImplementation(() => {});
  useEmailStore.setState({ prefetchInitialData: async () => {} } as never);
  vi.stubGlobal('fetch', vi.fn(async (input: unknown, init?: RequestInit) => {
    const url = String(input);
    requests.push(`${init?.method ?? 'GET'} ${url}`);
    if (url === '/api/auth/verify') return new Response(JSON.stringify({ result: 'ok' }), { status: 200 });
    if (url === '/api/auth/stalwart-context') {
      onContextRequest?.();
      return new Response('{}', { status: 200 });
    }
    if (url.startsWith('/api/auth/token') && init?.method === 'POST') {
      return new Response(JSON.stringify({ access_token: T, expires_in: 3600 }), { status: 200 });
    }
    if (url.includes('/api/config')) return new Response(JSON.stringify(createConfig()), { status: 200 });
    return new Response('{}', { status: 200 });
  }));
});

/** T, listed and waiting for a new sign-in on its slot. */
function waitingAccount(authMode: 'basic' | 'oauth'): { id: string; slot: number } {
  const store = useAccountStore.getState();
  const id = store.addAccount({
    label: T, serverUrl: SERVER, username: T, authMode, rememberMe: true,
    displayName: T, email: T, lastLoginAt: 1, isConnected: false, hasError: false, isDefault: true,
  });
  store.updateAccount(id, { awaitingSignIn: true });
  return { id, slot: store.getAccountById(id)!.cookieSlot };
}

const SIGN_IN_AGAIN = {
  password: (id: string) => useAuthStore.getState().login(SERVER, T, 'fake-password', undefined, true, id),
  OAuth: (id: string) => {
    sessionStorage.setItem('oauth_reauthenticate_account', id);
    return useAuthStore.getState().loginWithOAuth(SERVER, 'fake-code', 'fake-verifier', `${SERVER}/callback`);
  },
};

it.each(Object.entries(SIGN_IN_AGAIN))('does not bring back an account removed during its %s sign-in', async (kind, signIn) => {
  const { id, slot } = waitingAccount(kind === 'OAuth' ? 'oauth' : 'basic');
  onContextRequest = () => useAccountStore.getState().removeAccount(id);

  expect(await signIn(id)).toBe(false);

  expect(useAccountStore.getState().accounts).toEqual([]);
  expect(useAuthStore.getState().getClientForAccount(id)).toBeUndefined();
  expect(useAuthStore.getState().isAuthenticated).toBe(false);
  await vi.waitFor(() => expect(requests).toContain(`DELETE /api/auth/session?slot=${slot}`));
  expect(requests).toContain(`DELETE /api/auth/token?slot=${slot}`);
});

it('clears the slot when an account restored from the backup is removed while it signs in', async () => {
  const { id, slot } = waitingAccount('basic');
  onContextRequest = () => useAccountStore.getState().removeAccount(id);

  expect(await useAuthStore.getState().signInRestoredAccount(id, 'fake-password', true)).toBe(false);

  expect(useAuthStore.getState().getClientForAccount(id)).toBeUndefined();
  await vi.waitFor(() => expect(requests).toContain(`DELETE /api/auth/session?slot=${slot}`));
  expect(requests).toContain(`DELETE /api/auth/token?slot=${slot}`);
});