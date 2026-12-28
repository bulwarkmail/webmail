import { beforeEach, expect, it, vi } from 'vitest';
import { createConfig } from '@/lib/__tests__/fixtures/config';

// A start-up whose usual account could not be restored went on with another
// connected one, but never turned settings sync on for it: its settings
// stayed the local ones and later edits were never saved to the server.
vi.mock('@/lib/jmap/client', async () => {
  const { JMAPClient } = await import('./helpers/login-client');
  class Client extends JMAPClient {
    async connect() { if (this.username === 'a@example.com') throw new Error('Failed to get session: 401'); }
  }
  return { JMAPClient: Client };
});
vi.mock('@/lib/stalwart/principal', () => ({ fetchPrincipalDisplayName: async () => null }));

import { useAuthStore } from '@/stores/auth-store';
import { useAccountStore } from '@/stores/account-store';
import { useSettingsStore } from '@/stores/settings-store';
import { useEmailStore } from '@/stores/email-store';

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

// The rows saved for the next start stayed in the list, and a click on one
// opened the other account's message with the same id.
it("drops the lost account's saved rows and keeps the account for sign-in", async () => {
  const lost = 'a@example.com@mail.example.com';
  useAuthStore.setState({ isAuthenticated: true, activeAccountId: lost });
  useEmailStore.setState({ emails: [{ id: 'm1', subject: 'Mail of a' }] as never, mailboxes: [{ id: 'inbox', name: 'Inbox', role: 'inbox' }] as never });

  await useAuthStore.getState().checkAuth();

  expect(useAuthStore.getState().activeAccountId).toBe('b@example.com@mail.example.com');
  expect(useEmailStore.getState()).toMatchObject({ emails: [], mailboxes: [] });
  expect(useAccountStore.getState().getAccountById(lost)?.awaitingSignIn).toBe(true);
});
