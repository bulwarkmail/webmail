import { beforeEach, expect, it, vi } from 'vitest';
import { createConfig } from '@/lib/__tests__/fixtures/config';

// A start-up whose usual account could not be restored went on with another
// connected one, but never turned settings sync on for it: its settings
// stayed the local ones and later edits were never saved to the server.
vi.mock('@/lib/jmap/client', () => {
  class JMAPClient {
    constructor(public serverUrl: string, public username: string) {}
    static withBearer() { throw new Error('not used'); }
    async connect() { if (this.username === 'a@example.com') throw new Error('Failed to get session: 401'); }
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

import { useAuthStore } from '@/stores/auth-store';
import { useAccountStore } from '@/stores/account-store';
import { useSettingsStore } from '@/stores/settings-store';

const SERVER = 'https://mail.example.com';
const synced: string[] = [];

const entry = (username: string, cookieSlot: number) => ({
  id: `${username}@mail.example.com`, label: username, serverUrl: SERVER, username, authMode: 'basic' as const,
  rememberMe: true, cookieSlot, displayName: username, email: username, isConnected: false, hasError: false,
  lastLoginAt: 1, avatarColor: '#000000', isDefault: cookieSlot === 0,
});

beforeEach(() => {
  synced.length = 0;
  useSettingsStore.setState({
    loadFromServer: async () => {},
    enableSync: (username: string) => { synced.push(username); },
  } as never);
  useAuthStore.setState({ isAuthenticated: false, client: null, activeAccountId: null, error: null });
  useAccountStore.setState({ accounts: [entry('a@example.com', 0), entry('b@example.com', 1)] as never, activeAccountId: null, defaultAccountId: 'a@example.com@mail.example.com' });
  vi.stubGlobal('fetch', vi.fn(async (input: unknown, init?: RequestInit) => {
    const url = String(input);
    const slot = url.match(/\/api\/auth\/session\?slot=(\d)/);
    if (slot && init?.method === 'PUT') {
      const username = slot[1] === '0' ? 'a@example.com' : 'b@example.com';
      return new Response(JSON.stringify({ serverUrl: SERVER, username, password: 'fake-password' }), { status: 200 });
    }
    if (url.includes('/api/config')) return new Response(JSON.stringify(createConfig({ settingsSyncEnabled: true })), { status: 200 });
    return new Response('{}', { status: 200 });
  }));
});

it('turns settings sync on for the account a start-up falls back to', async () => {
  await useAuthStore.getState().checkAuth();
  expect(useAuthStore.getState().activeAccountId).toBe('b@example.com@mail.example.com');
  await vi.waitFor(() => expect(synced).toEqual(['b@example.com']));
});
