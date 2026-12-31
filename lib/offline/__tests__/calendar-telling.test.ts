import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useAccountStore } from '@/stores/account-store';
import { useAuthStore } from '@/stores/auth-store';
import { onNotTold } from '@/lib/jmap/not-told';
import { DEFAULT_ORGANISATION_POLICY } from '@/lib/admin/organisation-policy';
import { usePolicyStore } from '@/stores/policy-store';
import { setStoreBackend, type StoreBackend, type StorePageHooks } from '@/lib/store/client/api';
import { flushAll, refreshQueueState, startOfflineMode } from '../offline-mode';
import { setServerDown, useOfflineStore, writeEnabled } from '../state';

// What offline mode passes on of the calendar changes others are to be told of.

vi.mock('@/lib/offline/state', async (original) => ({ ...(await original<object>()), storeIsOf: () => true }));
const page = vi.hoisted(() => ({ hooks: null as unknown }));
vi.mock('@/lib/store/client/api', async (original) => {
  const api = await original<typeof import('@/lib/store/client/api')>();
  return { ...api, configureStore: (hooks: StorePageHooks | null) => { page.hooks = hooks ?? page.hooks; api.configureStore(hooks); } };
});

let stop: () => void = () => {};
const area = vi.fn(async (_account: string, _name: string, _params?: unknown): Promise<unknown> => undefined);

beforeEach(() => {
  localStorage.clear();
  area.mockReset().mockResolvedValue(undefined);
  setStoreBackend({ supported: () => true, area, stop: async () => {} } as unknown as StoreBackend);
  useAccountStore.setState({ accounts: [{ id: 'acc', label: 'alice', serverUrl: 'https://mail.example.org', username: 'alice@example.org' } as never] });
  useAuthStore.setState({ isAuthenticated: true, activeAccountId: 'acc', client: null });
  writeEnabled(['acc']);
});

afterEach(() => {
  stop();
  stop = () => {};
  setStoreBackend(null);
  useOfflineStore.setState({ enabled: [], areaConflicts: [], waitingChanges: [], untoldEvents: {} });
});

describe('a calendar change made offline', () => {
  it('that reached the server, but not everybody, is said on the page', () => {
    const heard = vi.fn();
    const stopListening = onNotTold(heard);
    stop = startOfflineMode();
    const reasons = [{ code: 'over', description: 'the meeting is over' }];
    (page.hooks as StorePageHooks).onEvent({ type: 'notTold', account: 'acc', reasons });
    stopListening();
    expect(heard).toHaveBeenCalledExactlyOnceWith(reasons);
  });

  it('that waits is shown apart from those that were given up', async () => {
    const telling = { code: 'unreachable', description: 'no mail server' };
    area.mockImplementation(async (_account, name) => (name === 'calendar.waiting'
      ? [{ id: 3, recordId: 'e1', kind: 'destroy', title: 'Planning', createdAt: 5, telling }, { id: 4, recordId: 'e2', kind: 'update', title: 'Lunch', createdAt: 6, telling: null }]
      : name === 'outbox.read' ? { patches: 0, entries: [], conflicts: [] } : undefined));
    await refreshQueueState();
    expect(useOfflineStore.getState()).toMatchObject({
      areaConflicts: [],
      waitingChanges: [{ area: 'calendar', account: 'acc', id: 3, title: 'Planning', destroy: true, telling, waiting: true }],
      // One not tried yet has no reason to list, but the others don't know of it either.
      untoldEvents: { acc: ['e1', 'e2'] },
    });
  });

  it('that waits is tried again after a while, also while another account\'s server is down', async () => {
    const client = {
      getServerUrl: () => 'https://mail.example.org', getAccountId: () => 'j1', isOfflineOnly: () => false, getClientKind: () => 'server',
      getUsername: () => 'alice@example.org', getSessionSnapshot: () => ({ apiUrl: 'https://mail.example.org/jmap' }), getAuthHeader: () => 'Basic x',
    };
    const { getClientForAccount } = useAuthStore.getState();
    const { fetchPolicy } = usePolicyStore.getState();
    useAuthStore.setState({ getClientForAccount: () => client } as never);
    usePolicyStore.setState({
      loaded: true, source: 'server', subject: { email: 'alice@example.org', groups: [] }, subjectPending: false, fetchPolicy: async () => {},
      policy: { ...usePolicyStore.getState().policy, organisation: DEFAULT_ORGANISATION_POLICY },
    } as never);
    area.mockImplementation(async (_account, name) => (name === 'calendar.flush' ? { sent: 0, conflicts: 0, pending: 1 }
      : name === 'outbox.read' ? { patches: 0, entries: [], conflicts: [] } : undefined));
    const flushes = () => area.mock.calls.filter(([, name]) => name === 'calendar.flush').length;
    vi.useFakeTimers();
    try {
      setServerDown('https://other.example.net', true);
      await flushAll();
      expect(flushes()).toBe(1);
      await vi.advanceTimersByTimeAsync(5 * 60_000 + 1_000);
      expect(flushes()).toBe(2);
      // Its own server is down: it goes when that is back.
      setServerDown('https://mail.example.org', true);
      await vi.advanceTimersByTimeAsync(5 * 60_000 + 1_000);
      expect(flushes()).toBe(2);
    } finally {
      vi.useRealTimers();
      setServerDown('https://other.example.net', false);
      setServerDown('https://mail.example.org', false);
      useAuthStore.setState({ getClientForAccount });
      usePolicyStore.setState({ fetchPolicy });
    }
  });
});
