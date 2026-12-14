import { beforeEach, expect, it, vi } from 'vitest';
import { createConfig } from '@/lib/__tests__/fixtures/config';

// A sign-in that finishes when the account list is already full fails, and
// leaves no connected client behind under an account that doesn't exist.
const disconnected = vi.hoisted(() => [] as string[]);

vi.mock('@/lib/jmap/client', () => {
  class JMAPClient {
    constructor(public serverUrl: string, public username: string) {}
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
    disconnect() { disconnected.push(this.username); }
    getAccountId() { return `acct-${this.username}`; }
  }
  return { JMAPClient };
});
vi.mock('@/lib/stalwart/principal', () => ({ fetchPrincipalDisplayName: async () => null }));

import * as nav from '@/lib/browser-navigation';
import { useAuthStore } from '@/stores/auth-store';
import { useAccountStore } from '@/stores/account-store';
import { useEmailStore } from '@/stores/email-store';
import { generateAccountId, getMaxAccounts, MAX_ACCOUNT_SLOTS } from '@/lib/account-utils';

const SERVER = 'https://mail.example.com';
const requests: string[] = [];

beforeEach(() => {
  disconnected.length = 0;
  sessionStorage.clear();
  localStorage.clear();
  useAccountStore.setState({ accounts: [], activeAccountId: null, defaultAccountId: null });
  useAuthStore.setState({ isAuthenticated: false, client: null, activeAccountId: null, error: null });
  vi.spyOn(nav, 'replaceWindowLocation').mockImplementation(() => {});
  useEmailStore.setState({ prefetchInitialData: async () => {} } as never);
  requests.length = 0;
  vi.stubGlobal('fetch', vi.fn(async (input: unknown, init?: RequestInit) => {
    const url = String(input);
    if (!url.includes('/api/config')) requests.push(`${init?.method ?? 'GET'} ${url}`);
    if (url === '/api/auth/verify') return new Response(JSON.stringify({ result: 'ok' }), { status: 200 });
    if (url.startsWith('/api/auth/token') && init?.method === 'POST') {
      return new Response(JSON.stringify({ access_token: 'extra@example.com', expires_in: 3600 }), { status: 200 });
    }
    if (url.includes('/api/config')) return new Response(JSON.stringify(createConfig()), { status: 200 });
    return new Response('{}', { status: 200 });
  }));
});

it('holds no client for a sign-in the account limit turns away', async () => {
  for (let i = 0; i < getMaxAccounts(); i++) {
    useAccountStore.getState().addAccount({
      label: `u${i}`, serverUrl: SERVER, username: `u${i}@example.com`, authMode: 'basic', rememberMe: true,
      displayName: `u${i}`, email: `u${i}@example.com`, lastLoginAt: 1, isConnected: false, hasError: false, isDefault: i === 0,
    });
  }
  const extra = 'extra@example.com';

  // OAuth learns the account only once connected, so the limit turns it away there.
  expect(await useAuthStore.getState().loginWithOAuth(SERVER, 'fake-code', 'fake-verifier', `${SERVER}/callback`)).toBe(false);

  expect(useAuthStore.getState().getClientForAccount(generateAccountId(extra, SERVER))).toBeUndefined();
  expect(useAuthStore.getState().getAllConnectedClients().size).toBe(0);
  expect(disconnected).toContain(extra);
});

/** The account list at its limit, every account on its own slot from 0 up. */
function fillAccountList(count = getMaxAccounts()): void {
  useAccountStore.setState({
    accounts: Array.from({ length: count }, (_, i) => ({
      id: generateAccountId(`u${i}@example.com`, SERVER), label: `u${i}`, serverUrl: SERVER, username: `u${i}@example.com`,
      authMode: 'basic' as const, rememberMe: true, cookieSlot: i, avatarColor: '#000000', displayName: `u${i}`,
      email: `u${i}@example.com`, lastLoginAt: 1, isConnected: false, hasError: false, isDefault: i === 0,
    })),
  });
}

it('refuses a new account past the limit before a password sign-in writes anything', async () => {
  fillAccountList();
  const slot = getMaxAccounts();

  expect(await useAuthStore.getState().login(SERVER, 'extra@example.com', 'fake-password', undefined, true)).toBe(false);

  expect(requests.filter((r) => r.includes(`slot=${slot}`) || r.includes('stalwart-context'))).toEqual([]);
});

it('clears the slot an OAuth sign-in wrote when the account limit turns it away', async () => {
  fillAccountList();
  const slot = getMaxAccounts();

  expect(await useAuthStore.getState().loginWithOAuth(SERVER, 'fake-code', 'fake-verifier', `${SERVER}/callback`)).toBe(false);

  expect(requests).toContain(`POST /api/auth/token?slot=${slot}`);
  await vi.waitFor(() => expect(requests).toContain(`DELETE /api/auth/session?slot=${slot}`));
  expect(requests).toContain(`DELETE /api/auth/token?slot=${slot}`);
});

it('writes nothing when every slot is in use, so slot 0 keeps its owner\'s cookies', async () => {
  fillAccountList(MAX_ACCOUNT_SLOTS);

  expect(await useAuthStore.getState().loginWithOAuth(SERVER, 'fake-code', 'fake-verifier', `${SERVER}/callback`)).toBe(false);

  expect(requests.filter((r) => r.startsWith('POST /api/auth/') || r.startsWith('DELETE /api/auth/'))).toEqual([]);
});