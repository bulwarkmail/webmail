import { beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { createConfig } from '@/lib/__tests__/fixtures/config';

// A reload whose token renewal is answered 429 (a proxy's rate limit) keeps
// the OAuth login, as a switch to it and a password login already did: it says
// nothing against the sign-in.
vi.mock('@/lib/jmap/client', () => {
  class JMAPClient {
    constructor(public serverUrl: string, public username: string) {}
    static withBearer(serverUrl: string, _token: string, username: string) { return new JMAPClient(serverUrl, username); }
    async connect() {}
    getSessionUsername() { return this.username; }
    getUsername() { return this.username; }
    async getIdentities() { return []; }
    getAuthHeader() { return 'Bearer x'; }
    onConnectionChange() {}
    onRateLimit() {}
    getRateLimitRemainingMs() { return 0; }
    supportsContacts() { return false; }
    supportsPrincipals() { return false; }
    supportsVacationResponse() { return false; }
    supportsCalendars() { return false; }
    supportsSieve() { return false; }
    disconnect() {}
    getAccountId() { return 'acct'; }
  }
  return { JMAPClient };
});
vi.mock('@/lib/stalwart/principal', () => ({ fetchPrincipalDisplayName: async () => null }));
// The outage path asks offline mode whether the server is out of reach; its
// import is slow next to other files. Here it is reachable, with no local copy.
vi.mock('@/lib/offline/offline-mode', () => ({
  serverUnreachable: async () => false,
  offlineSessionFor: async () => null,
  markStartedOffline: () => {},
  registerOfflineHooks: () => {},
}));

import { useAuthStore } from '@/stores/auth-store';
import { useAccountStore } from '@/stores/account-store';

const account = {
  id: 'bob@x.test@mail.x.test', label: 'Bob', serverUrl: 'https://mail.x.test', username: 'bob@x.test', authMode: 'oauth' as const,
  rememberMe: true, cookieSlot: 0, displayName: 'Bob', email: 'bob@x.test', isConnected: false, hasError: false,
  lastLoginAt: 1, avatarColor: '#000000', isDefault: true,
};
const fetchMock = vi.fn(async (input: unknown, init?: RequestInit) => {
  const url = String(input);
  if (url.startsWith('/api/auth/token') && init?.method === 'PUT') return new Response(JSON.stringify({ error: 'Too many requests' }), { status: 429 });
  if (url.includes('/api/config')) return new Response(JSON.stringify(createConfig()), { status: 200 });
  return new Response('{}', { status: 200 });
});

function credentialsCleared() {
  return fetchMock.mock.calls.some(([input, init]) => String(input).startsWith('/api/auth/') && init?.method === 'DELETE');
}

beforeAll(() => {
  vi.stubGlobal('fetch', fetchMock);
});

beforeEach(() => {
  fetchMock.mockClear();
  useAuthStore.setState({ isAuthenticated: false, client: null, activeAccountId: null, error: null });
  useAccountStore.setState({ accounts: [account] as never, activeAccountId: account.id, defaultAccountId: account.id });
});

it('keeps an OAuth login through a rate-limited token renewal at start-up', async () => {
  await useAuthStore.getState().checkAuth();
  const entry = useAccountStore.getState().getAccountById(account.id);
  expect(entry?.awaitingSignIn).not.toBe(true);
  expect(entry).toMatchObject({ hasError: true, errorMessage: 'Server unreachable' });
  expect(credentialsCleared()).toBe(false);
});
