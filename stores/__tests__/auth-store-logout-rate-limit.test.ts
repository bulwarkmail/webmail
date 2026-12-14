import { beforeEach, expect, it, vi } from 'vitest';
import { createConfig } from '@/lib/__tests__/fixtures/config';

// Signing out of a rate-limited account, with another one left to switch to,
// kept the rate limit of the account that left on screen for the next one.
const rateLimited = vi.hoisted(() => new Set<string>());

vi.mock('@/lib/jmap/client', () => {
  class JMAPClient {
    constructor(public serverUrl: string, public username: string) {}
    static withBearer() { throw new Error('not used'); }
    async connect() {}
    getSessionUsername() { return this.username; }
    getUsername() { return this.username; }
    async getIdentities() { return [{ id: `id-${this.username}`, email: this.username, name: this.username, mayDelete: false }]; }
    getAuthHeader() { return 'Basic eA=='; }
    onConnectionChange() {}
    onRateLimit() {}
    getRateLimitRemainingMs() { return rateLimited.has(this.username) ? 60_000 : 0; }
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
vi.mock('@/lib/web-push', () => ({ endWebPushForSignOut: async () => {}, dropAllWebPushRegistrations: async () => {} }));

import * as nav from '@/lib/browser-navigation';
import { useAuthStore } from '@/stores/auth-store';
import { useAccountStore } from '@/stores/account-store';
import { useEmailStore } from '@/stores/email-store';

const SERVER = 'https://mail.example.com';

beforeEach(() => {
  rateLimited.clear();
  sessionStorage.clear();
  localStorage.clear();
  useAccountStore.setState({ accounts: [], activeAccountId: null, defaultAccountId: null });
  useAuthStore.setState({ isAuthenticated: false, client: null, activeAccountId: null, isRateLimited: false, rateLimitUntil: null });
  vi.spyOn(nav, 'replaceWindowLocation').mockImplementation(() => {});
  useEmailStore.setState({ prefetchInitialData: async () => {} } as never);
  vi.stubGlobal('fetch', vi.fn(async (input: unknown) => {
    const url = String(input);
    if (url === '/api/auth/verify') return new Response(JSON.stringify({ result: 'ok' }), { status: 200 });
    if (url.includes('/api/config')) return new Response(JSON.stringify(createConfig()), { status: 200 });
    return new Response('{}', { status: 200 });
  }));
});

it('shows the next account without the rate limit of the one signed out of', async () => {
  expect(await useAuthStore.getState().login(SERVER, 'a@example.com', 'fake-password', undefined, true)).toBe(true);
  const accountA = useAuthStore.getState().activeAccountId;
  rateLimited.add('b@example.com');
  expect(await useAuthStore.getState().login(SERVER, 'b@example.com', 'fake-password', undefined, true)).toBe(true);
  expect(useAuthStore.getState().isRateLimited).toBe(true);

  await useAuthStore.getState().logout();

  expect(useAuthStore.getState().activeAccountId).toBe(accountA);
  expect(useAuthStore.getState().isRateLimited).toBe(false);
  expect(useAuthStore.getState().rateLimitUntil).toBeNull();
});
