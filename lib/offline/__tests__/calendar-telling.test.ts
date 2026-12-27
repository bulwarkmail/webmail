import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useAccountStore } from '@/stores/account-store';
import { useAuthStore } from '@/stores/auth-store';
import { onNotTold } from '@/lib/jmap/not-told';
import { setStoreBackend, type StoreBackend, type StorePageHooks } from '@/lib/store/client/api';
import { refreshQueueState, startOfflineMode } from '../offline-mode';
import { useOfflineStore, writeEnabled } from '../state';

// What offline mode passes on of the calendar changes others are to be told of.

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
  useOfflineStore.setState({ enabled: [], areaConflicts: [], waitingChanges: [] });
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
      ? [{ id: 3, kind: 'destroy', title: 'Planning', createdAt: 5, telling }]
      : name === 'outbox.read' ? { patches: 0, entries: [], conflicts: [] } : undefined));
    await refreshQueueState();
    expect(useOfflineStore.getState()).toMatchObject({
      areaConflicts: [],
      waitingChanges: [{ area: 'calendar', account: 'acc', id: 3, title: 'Planning', destroy: true, telling, waiting: true }],
    });
  });
});
