import { beforeEach, expect, it, vi } from 'vitest';
import { createConfig } from '@/lib/__tests__/fixtures/config';

// A start from the local copy asks for the synced settings at once, while the
// slot still holds the access token from last time. When the server doesn't
// take that one any more, the settings load with the renewed login.
vi.mock('@/lib/offline/offline-mode', () => ({
  registerOfflineHooks: () => {},
  offlineSessionFor: async () => ({ apiUrl: 'x' }),
  moveOutOfTheWay: async (...[, , note]: [string, unknown, () => void]) => note(),
  whenSettled: async () => {},
  serverUnreachable: async () => false,
  markStartedOffline: () => {},
}));

let connected: () => void = () => {};
let connectGate: Promise<void> = Promise.resolve();
/** Whether the slot's context holds a token the mail server takes. */
let contextRenewed = false;

vi.mock('@/lib/jmap/client', async () => {
  const { JMAPClient } = await import('./helpers/login-client');
  class Client extends JMAPClient {
    offlineOnly = false;
    static withBearer(serverUrl: string, _token: string, username: string) { return new this(serverUrl, username); }
    static fromOfflineSession(serverUrl: string, username: string) {
      const client = new this(serverUrl, username);
      client.offlineOnly = true;
      return client;
    }
    isOfflineOnly() { return this.offlineOnly; }
    async connect() { await connectGate; }
    getAuthHeader() { return 'Bearer renewed'; }
  }
  return { JMAPClient: Client };
});
vi.mock('@/lib/stalwart/principal', () => ({ fetchPrincipalDisplayName: async () => null }));

import { useAuthStore } from '@/stores/auth-store';
import { useAccountStore } from '@/stores/account-store';
import { useSettingsStore } from '@/stores/settings-store';
import { useOfflineStore } from '@/lib/offline/state';

// The auth store keeps its clients for good, so each test gets an account of its own.
let run = 0;
let settingsRequests: number[] = [];

beforeEach(() => {
  run += 1;
  const username = `bob${run}@x.test`;
  const id = `${username}@mail.x.test`;
  settingsRequests = [];
  contextRenewed = false;
  connectGate = new Promise((resolve) => { connected = resolve; });
  useAccountStore.setState({
    accounts: [{
      id, label: 'Bob', serverUrl: 'https://mail.x.test', username, authMode: 'oauth',
      rememberMe: true, cookieSlot: 0, displayName: 'Bob', email: username, isConnected: false, hasError: false,
      lastLoginAt: 1, avatarColor: '#000000', isDefault: true,
    }] as never,
    activeAccountId: id, defaultAccountId: id,
  });
  useOfflineStore.setState({ enabled: [id], startedOffline: false });
  useSettingsStore.setState({ mailLayout: 'split' });
  useAuthStore.setState({ client: null, isAuthenticated: false, activeAccountId: id, identities: [], primaryIdentity: null });
  vi.stubGlobal('fetch', vi.fn(async (input: unknown, init?: RequestInit) => {
    const url = String(input);
    if (url.includes('/api/auth/token')) return Response.json({ access_token: 'renewed', expires_in: 3600 });
    if (url.includes('/api/config')) return Response.json(createConfig({ settingsSyncEnabled: true }));
    if (url.includes('/api/auth/stalwart-context')) {
      contextRenewed = true;
      return Response.json({ ok: true });
    }
    if (url.includes('/api/settings') && (init?.method ?? 'GET') === 'GET') {
      const status = contextRenewed ? 200 : 503;
      settingsRequests.push(status);
      return status === 200 ? Response.json({ settings: { mailLayout: 'focus' } }) : Response.json({ error: 'Mail server unavailable' }, { status });
    }
    return Response.json({});
  }));
});

const onServer = () => useAuthStore.getState().client?.isOfflineOnly() === false;

it('loads the synced settings with the renewed login when the one from last time had run out', async () => {
  const token = globalThis.fetch;
  let renew: () => void = () => {};
  const renewal = new Promise<void>((resolve) => { renew = resolve; });
  vi.stubGlobal('fetch', vi.fn(async (input: unknown, init?: RequestInit) => {
    if (String(input).includes('/api/auth/token')) await renewal;
    return token(input as string, init);
  }));
  await useAuthStore.getState().checkAuth();
  await vi.waitFor(() => expect(settingsRequests).toEqual([503]));
  expect(useSettingsStore.getState().mailLayout).toBe('split');

  renew();
  connected();
  await vi.waitFor(() => expect(onServer()).toBe(true));
  await vi.waitFor(() => expect(useSettingsStore.getState().mailLayout).toBe('focus'));
  expect(settingsRequests).toEqual([503, 200]);
});

it('asks for them once when the login from last time still works', async () => {
  contextRenewed = true;
  await useAuthStore.getState().checkAuth();
  await vi.waitFor(() => expect(useSettingsStore.getState().mailLayout).toBe('focus'));

  connected();
  await vi.waitFor(() => expect(onServer()).toBe(true));
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(settingsRequests).toEqual([200]);
});
