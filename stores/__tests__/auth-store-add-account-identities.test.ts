import { beforeEach, expect, it, vi } from 'vitest';
import { createConfig } from '@/lib/__tests__/fixtures/config';

// An account added over OAuth or server-side SSO loaded its identities into
// the identity store before the previous account's state was set aside. The
// previous account was snapshotted with the new account's identities, and
// the clear that followed left the composer with none at all.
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
import { useIdentityStore } from '@/stores/identity-store';
import { useEmailStore } from '@/stores/email-store';

const SERVER = 'https://mail.example.com';

beforeEach(() => {
  sessionStorage.clear();
  localStorage.clear();
  useAccountStore.setState({ accounts: [], activeAccountId: null, defaultAccountId: null });
  useAuthStore.setState({ isAuthenticated: false, client: null, activeAccountId: null });
  useIdentityStore.setState({ identities: [], preferredPrimaryId: null, preferredPrimaryAccountId: null });
  vi.spyOn(nav, 'replaceWindowLocation').mockImplementation(() => {});
  useEmailStore.setState({ prefetchInitialData: async () => {} } as never);
  vi.stubGlobal('fetch', vi.fn(async (input: unknown) => {
    const url = String(input);
    if (url === '/api/auth/verify') return new Response(JSON.stringify({ result: 'ok' }), { status: 200 });
    if (url.startsWith('/api/auth/token') || url === '/api/auth/sso/complete') {
      return new Response(JSON.stringify({ access_token: 'b@example.com', expires_in: 3600 }), { status: 200 });
    }
    if (url.includes('/api/config')) return new Response(JSON.stringify(createConfig()), { status: 200 });
    return new Response('{}', { status: 200 });
  }));
});

const identityIds = () => useIdentityStore.getState().identities.map((identity) => identity.id);

const ADD_ACCOUNT = {
  OAuth: () => useAuthStore.getState().loginWithOAuth(SERVER, 'fake-code', 'fake-verifier', `${SERVER}/callback`),
  'server-side SSO': () => useAuthStore.getState().loginWithServerSso('fake-code', 'fake-state'),
};

it.each(Object.entries(ADD_ACCOUNT))('keeps each account its own identities when one is added over %s', async (_, addAccount) => {
  expect(await useAuthStore.getState().login(SERVER, 'a@example.com', 'fake-password', undefined, true)).toBe(true);
  const accountA = useAuthStore.getState().activeAccountId!;
  expect(identityIds()).toEqual(['id-a@example.com']);

  expect(await addAccount()).toBe(true);
  const accountB = useAuthStore.getState().activeAccountId!;
  expect(identityIds()).toEqual(['id-b@example.com']);
  expect(useAuthStore.getState().identities.map((identity) => identity.id)).toEqual(['id-b@example.com']);

  await useAuthStore.getState().switchAccount(accountA);
  expect(identityIds()).toEqual(['id-a@example.com']);
  expect(useAuthStore.getState().primaryIdentity?.id).toBe('id-a@example.com');

  await useAuthStore.getState().switchAccount(accountB);
  expect(identityIds()).toEqual(['id-b@example.com']);
});
