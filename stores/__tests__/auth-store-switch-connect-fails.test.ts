import { beforeEach, expect, it, vi } from 'vitest';
import { createConfig } from '@/lib/__tests__/fixtures/config';

// A switch to an account that first has to be restored made the restored
// client active even when its connect failed, so the app showed an account
// with no session behind it instead of staying on the one it came from.
const unreachable = vi.hoisted(() => new Set<string>());

vi.mock('@/lib/jmap/client', async () => {
  const { JMAPClient } = await import('./helpers/login-client');
  class Client extends JMAPClient {
    static withBearer(serverUrl: string, _token: string, username: string) { return new this(serverUrl, username); }
    async connect() { if (unreachable.has(this.username)) throw new TypeError('Failed to fetch'); }
  }
  return { JMAPClient: Client };
});
vi.mock('@/lib/stalwart/principal', () => ({ fetchPrincipalDisplayName: async () => null }));

import * as nav from '@/lib/browser-navigation';
import { useAuthStore } from '@/stores/auth-store';
import { useAccountStore } from '@/stores/account-store';
import { useEmailStore } from '@/stores/email-store';
import { useSettingsStore } from '@/stores/settings-store';

const SERVER = 'https://mail.example.com';
/** Whose settings sync is on, as the settings store was told. */
let syncTarget: string | null = null;

beforeEach(() => {
  unreachable.clear();
  sessionStorage.clear();
  localStorage.clear();
  useAccountStore.setState({ accounts: [], activeAccountId: null, defaultAccountId: null });
  useAuthStore.setState({ isAuthenticated: false, client: null, activeAccountId: null, error: null });
  vi.spyOn(nav, 'replaceWindowLocation').mockImplementation(() => {});
  useEmailStore.setState({ prefetchInitialData: async () => {} } as never);
  syncTarget = null;
  useSettingsStore.setState({
    loadFromServer: async () => {},
    enableSync: (username: string) => { syncTarget = username; },
    disableSync: () => { syncTarget = null; },
    flushSync: async () => {},
  } as never);
  vi.stubGlobal('fetch', vi.fn(async (input: unknown, init?: RequestInit) => {
    const url = String(input);
    if (url === '/api/auth/verify') return new Response(JSON.stringify({ result: 'ok' }), { status: 200 });
    if (url.startsWith('/api/auth/token') && init?.method === 'PUT') {
      return new Response(JSON.stringify({ access_token: 'fake-token', expires_in: 3600 }), { status: 200 });
    }
    if (url.startsWith('/api/auth/session') && init?.method === 'PUT') {
      return new Response(JSON.stringify({ serverUrl: SERVER, username: 'b@example.com', password: 'fake-password' }), { status: 200 });
    }
    if (url.includes('/api/config')) return new Response(JSON.stringify(createConfig({ settingsSyncEnabled: true })), { status: 200 });
    return new Response('{}', { status: 200 });
  }));
});

it.each([
  ['a proxy says 404', () => new Response('404 page not found', { status: 404 }), false],
  ['the web server says its session is over', () => new Response(JSON.stringify({ error: 'No session' }), { status: 401 }), true],
])('switching to an account whose session is not there: %s', async (_label, answer, over) => {
  expect(await useAuthStore.getState().login(SERVER, 'a@example.com', 'fake-password', undefined, true)).toBe(true);
  const accountA = useAuthStore.getState().activeAccountId!;
  const accountB = useAccountStore.getState().addAccount({
    label: 'B', serverUrl: SERVER, username: 'b@example.com', authMode: 'basic', rememberMe: true,
    displayName: 'B', email: 'b@example.com', lastLoginAt: 1, isConnected: false, hasError: false, isDefault: false,
  });
  const usual = vi.mocked(fetch).getMockImplementation()!;
  vi.mocked(fetch).mockImplementation(async (input, init) => (String(input).startsWith('/api/auth/session') && init?.method === 'PUT' ? answer() : usual(input, init)));
  await useAuthStore.getState().switchAccount(accountB);
  expect(useAuthStore.getState().activeAccountId).toBe(accountA);
  expect(!!useAccountStore.getState().getAccountById(accountB)?.awaitingSignIn).toBe(over);
});

it.each(['oauth', 'basic'] as const)('stays on the current account when a %s account it switches to cannot connect', async (authMode) => {
  expect(await useAuthStore.getState().login(SERVER, 'a@example.com', 'fake-password', undefined, true)).toBe(true);
  const accountA = useAuthStore.getState().activeAccountId!;
  const clientA = useAuthStore.getState().client;
  await vi.waitFor(() => expect(syncTarget).toBe('a@example.com'));
  const accountB = useAccountStore.getState().addAccount({
    label: 'B', serverUrl: SERVER, username: 'b@example.com', authMode, rememberMe: true,
    displayName: 'B', email: 'b@example.com', lastLoginAt: 1, isConnected: false, hasError: false, isDefault: false,
  });
  unreachable.add('b@example.com');

  await useAuthStore.getState().switchAccount(accountB);

  expect(useAuthStore.getState().activeAccountId).toBe(accountA);
  expect(useAuthStore.getState().client).toBe(clientA);
  expect(useAuthStore.getState().error).toBe('connection_failed');
  expect(useAuthStore.getState().getClientForAccount(accountB)).toBeUndefined();
  // A comes back as it was, its settings sync included.
  await vi.waitFor(() => expect(syncTarget).toBe('a@example.com'));
});
