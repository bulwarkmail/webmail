import { beforeEach, expect, it, vi } from 'vitest';
import { createConfig } from '@/lib/__tests__/fixtures/config';

// A sign-in through the identity provider kept the "Remember me" of whichever
// account was active before it in the signed-in state, instead of its own.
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
let remember = true;
let ssoServer: string | undefined;

beforeEach(() => {
  sessionStorage.clear();
  localStorage.clear();
  ssoServer = undefined;
  useAccountStore.setState({ accounts: [], activeAccountId: null, defaultAccountId: null });
  useAuthStore.setState({ isAuthenticated: false, client: null, activeAccountId: null, rememberMe: false });
  vi.spyOn(nav, 'replaceWindowLocation').mockImplementation(() => {});
  useEmailStore.setState({ prefetchInitialData: async () => {} } as never);
  vi.stubGlobal('fetch', vi.fn(async (input: unknown) => {
    const url = String(input);
    if (url === '/api/auth/verify') return new Response(JSON.stringify({ result: 'ok' }), { status: 200 });
    if (url.startsWith('/api/auth/token') || url === '/api/auth/sso/complete') {
      return new Response(JSON.stringify({ access_token: 'b@example.com', expires_in: 3600, remember, server_url: ssoServer }), { status: 200 });
    }
    if (url.includes('/api/config')) return new Response(JSON.stringify(createConfig()), { status: 200 });
    return new Response('{}', { status: 200 });
  }));
});

const SIGN_IN = {
  OAuth: (keep: boolean) => {
    sessionStorage.setItem('oauth_remember', String(keep));
    return useAuthStore.getState().loginWithOAuth(SERVER, 'fake-code', 'fake-verifier', `${SERVER}/callback`);
  },
  'server-side SSO': (keep: boolean) => {
    remember = keep;
    return useAuthStore.getState().loginWithServerSso('fake-code', 'fake-state');
  },
};

it.each(Object.entries(SIGN_IN))('takes "Remember me" from the account signed in over %s', async (_, signIn) => {
  expect(await useAuthStore.getState().login(SERVER, 'a@example.com', 'fake-password', undefined, true)).toBe(true);
  expect(useAuthStore.getState().rememberMe).toBe(true);

  expect(await signIn(false)).toBe(true);
  const accountId = useAuthStore.getState().activeAccountId!;
  expect(useAccountStore.getState().getAccountById(accountId)?.rememberMe).toBe(false);
  expect(useAuthStore.getState().rememberMe).toBe(false);
});

// #2273: the token went to the global server, whichever one the sign-in was for.
it('connects a server-side SSO sign-in to the server it was for', async () => {
  ssoServer = 'https://jmap.org2.example';
  expect(await SIGN_IN['server-side SSO'](true)).toBe(true);
  const accountId = useAuthStore.getState().activeAccountId!;
  expect(useAccountStore.getState().getAccountById(accountId)?.serverUrl).toBe('https://jmap.org2.example');
});
