import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { JMAPClient } from '@/lib/jmap/client';
import { SessionConnection } from '@/lib/jmap/core/session';
import { useAuthStore } from '@/stores/auth-store';
import { useAccountStore } from '@/stores/account-store';
import { usePolicyStore } from '@/stores/policy-store';
import { DEFAULT_ORGANISATION_POLICY } from '@/lib/admin/organisation-policy';
import { setStoreBackend } from '@/lib/store/client/api';
import { CAL, FakeCalendarJmap } from '@/lib/store/__tests__/helpers/fake-calendar';
import { InProcessStore } from '@/lib/store/__tests__/helpers/in-process-store';
import { JMAP_ACCOUNT } from '@/lib/store/__tests__/helpers/fake-jmap';
import { calendarStore } from '@/lib/store/__tests__/helpers/calendar-store';
import { calendarArea } from '@/lib/store/calendar';
import { AccountEngine } from '@/lib/store/engine/account-engine';
import { openMemoryStore } from '@/lib/store/__tests__/helpers/node-adapter';
import { CALENDAR_SESSION } from '@/lib/store/__tests__/helpers/fake-calendar';
import { DEFAULT_SCOPE } from '@/lib/store/area';
import { getTaskSortOrder } from '@/lib/task-order';
import { startOfflineMode, wipeEverything } from '../offline-mode';
import { forgetLegacyMove } from '../migrate-legacy';
import { useOfflineStore, writeEnabled } from '../state';

vi.mock('@/lib/offline/state', async (original) => ({ ...(await original<object>()), storeIsOf: () => true }));

const SERVER = 'https://mail.example.org';
const SESSION = {
  apiUrl: `${SERVER}/jmap/`,
  downloadUrl: `${SERVER}/jmap/download/{accountId}/{blobId}/{name}?accept={type}`,
  uploadUrl: `${SERVER}/jmap/upload/{accountId}/`,
  accounts: {
    [JMAP_ACCOUNT]: {
      name: 'alice',
      isPersonal: true,
      accountCapabilities: {
        'urn:ietf:params:jmap:mail': {},
        [CAL]: { maxExpandedQueryDuration: 'P52W1D' },
      },
    },
  },
  primaryAccounts: { 'urn:ietf:params:jmap:mail': JMAP_ACCOUNT, [CAL]: JMAP_ACCOUNT },
  capabilities: {
    'urn:ietf:params:jmap:core': { maxObjectsInGet: 500, maxObjectsInSet: 500, maxCallsInRequest: 16 },
    'urn:ietf:params:jmap:mail': {},
    [CAL]: {},
  },
  username: 'alice@example.org',
};

let probeOk = true;
let apiFails = false;
let server: FakeCalendarJmap;
let store: InProcessStore;
const networkRetryDelay = SessionConnection.NETWORK_RETRY_DELAY_MS;

beforeEach(async () => {
  probeOk = true;
  apiFails = false;
  SessionConnection.NETWORK_RETRY_DELAY_MS = 0;
  server = new FakeCalendarJmap('1.0');
  server.addEvent({
    id: 't1',
    '@type': 'Task',
    uid: 'uid-t1',
    title: 'Keep my extra props',
    start: undefined,
    due: '2026-11-10T10:00:00',
    calendarIds: { cal1: true },
    iCalendar: {
      name: 'vtodo',
      properties: [
        ['x-apple-sort-order', {}, 'unknown', '100'],
        ['x-other-app', {}, 'unknown', 'keep-me'],
      ],
      components: [['valarm', [['action', {}, 'text', 'DISPLAY']], []]],
    },
  });
  store = new InProcessStore(server, SESSION);
  setStoreBackend(store);
  forgetLegacyMove();
  localStorage.clear();
  useOfflineStore.setState({ enabled: [], downServers: [], browserOffline: false, startedOffline: false, outbox: [], pendingChanges: 0, conflicts: [] });
  usePolicyStore.setState({ loaded: true, subject: { email: 'alice@example.org', groups: [] }, policy: { ...usePolicyStore.getState().policy, organisation: DEFAULT_ORGANISATION_POLICY } });
  useAccountStore.setState({ accounts: [{ id: 'acc', serverUrl: SERVER, username: 'alice@example.org' } as never] });
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    if (init?.mode === 'no-cors') {
      if (!probeOk) throw new TypeError('Failed to fetch');
      return new Response(null, { status: 200 });
    }
    if (String(url).endsWith('/.well-known/jmap')) return new Response(JSON.stringify(SESSION), { status: 200 });
    if (apiFails) throw new TypeError('Failed to fetch');
    const body = JSON.parse(String(init?.body)) as { methodCalls: never[] };
    return new Response(JSON.stringify(await server.request(body.methodCalls)), { status: 200 });
  }));
});

afterEach(async () => {
  vi.unstubAllGlobals();
  SessionConnection.NETWORK_RETRY_DELAY_MS = networkRetryDelay;
  await wipeEverything();
  setStoreBackend(null);
});

describe('task sort order with real offline hooks', () => {
  it('never reads stripped offline iCalendar or queues sort-order writes when the network drops', async () => {
    const client = new JMAPClient(SERVER, 'alice@example.org', 'pw');
    await client.connect();
    useAuthStore.setState({ client: client as never, activeAccountId: 'acc', serverUrl: SERVER });
    writeEnabled(['acc']);
    const stop = startOfflineMode();
    try {
      await store.sync('acc');

      // Local SQLite copy keeps ONLY X-APPLE-SORT-ORDER (no extra X- properties or components).
      const db = store.dbs.get('acc')!;
      const row = db.get<{ json: string }>('SELECT json FROM calendar_event WHERE id = ?', ['t1']);
      const stored = JSON.parse(row!.json);
      expect(stored.iCalendar).toEqual({
        name: 'vtodo',
        properties: [['x-apple-sort-order', {}, 'unknown', '100']],
      });

      // Network drops: reading tasks offline still shows the sort order, but writing sort order MUST fail
      // and MUST NOT queue anything into calendar_pending.
      apiFails = true;
      probeOk = false;

      const offlineTasks = await client.getCalendarTasks(['cal1']);
      expect(getTaskSortOrder(offlineTasks[0])).toBe(100);

      await expect(client.batchSetTaskSortOrder([{ id: 't1', sortOrder: 200 }])).rejects.toThrow();

      const pending = db.all('SELECT * FROM calendar_pending');
      expect(pending).toHaveLength(0);

      // Reconnect and flush/sync: server still has its original X-OTHER-APP and VALARM intact.
      apiFails = false;
      probeOk = true;
      await store.area('acc', 'calendar.flush');
      await store.sync('acc');
      expect(server.events.get('t1')?.iCalendar).toEqual({
        name: 'vtodo',
        properties: [
          ['x-apple-sort-order', {}, 'unknown', '100'],
          ['x-other-app', {}, 'unknown', 'keep-me'],
        ],
        components: [['valarm', [['action', {}, 'text', 'DISPLAY']], []]],
      });
    } finally {
      stop();
      client.disconnect();
    }
  });

  it('backfills X-APPLE-SORT-ORDER once for pre-existing 1.26.4 tasks and commits nothing half-done on stop', async () => {
    const s = calendarStore('1.0', undefined, { ...DEFAULT_SCOPE, days: null });
    s.server.addEvent({
      id: 'legacy-task',
      '@type': 'Task',
      uid: 'uid-legacy',
      title: 'Pre-upgrade task',
      start: undefined,
      due: '2026-11-10T10:00:00',
      calendarIds: { cal1: true },
      iCalendar: {
        name: 'vtodo',
        properties: [
          ['x-apple-sort-order', {}, 'unknown', '42000'],
          ['x-other-app', {}, 'unknown', 'keep'],
        ],
      },
    });
    // First sync populates the store.
    await s.engine.requestSync();

    // Simulate a 1.26.4 SQLite database: strip iCalendar from the stored task row and remove the backfill mark.
    const row = s.db.get<{ json: string }>('SELECT json FROM calendar_event WHERE id = ?', ['legacy-task']);
    const legacyObj = JSON.parse(row!.json);
    delete legacyObj.iCalendar;
    s.db.run('UPDATE calendar_event SET json = ? WHERE id = ?', [JSON.stringify(legacyObj), 'legacy-task']);
    s.db.run("DELETE FROM meta WHERE k LIKE 'calendar.task_sort_order%'");

    // Next sync runs delta (no changes on server), yet backfills X-APPLE-SORT-ORDER once.
    s.server.calls.length = 0;
    await s.engine.requestSync();
    const afterBackfill = JSON.parse(
      s.db.get<{ json: string }>('SELECT json FROM calendar_event WHERE id = ?', ['legacy-task'])!.json,
    );
    expect(afterBackfill.iCalendar).toEqual({
      name: 'vtodo',
      properties: [['x-apple-sort-order', {}, 'unknown', '42000']],
    });
    const icalGetsFirst = s.server.calls.filter(
      ([m, a]) => m === 'CalendarEvent/get' && Array.isArray(a.properties) && (a.properties as string[]).includes('iCalendar'),
    );
    expect(icalGetsFirst).toHaveLength(1);

    // Subsequent sync does NOT re-run the backfill (meta mark is set).
    s.server.calls.length = 0;
    await s.engine.requestSync();
    const icalGetsSecond = s.server.calls.filter(
      ([m, a]) => m === 'CalendarEvent/get' && Array.isArray(a.properties) && (a.properties as string[]).includes('iCalendar'),
    );
    expect(icalGetsSecond).toHaveLength(0);
  });

  it('rejects batchSetTaskSortOrder and queues nothing when started from an offline-only session', async () => {
    // Seed local copy first while online.
    const online = new JMAPClient(SERVER, 'alice@example.org', 'pw');
    await online.connect();
    useAuthStore.setState({ client: online as never, activeAccountId: 'acc', serverUrl: SERVER });
    writeEnabled(['acc']);
    const stop = startOfflineMode();
    try {
      await store.sync('acc');
      online.disconnect();

      const offlineClient = JMAPClient.fromOfflineSession(SERVER, 'alice@example.org', SESSION);
      useAuthStore.setState({ client: offlineClient as never, activeAccountId: 'acc', serverUrl: SERVER });
      useOfflineStore.setState({ startedOffline: true });

      const offlineTasks = await offlineClient.getCalendarTasks(['cal1']);
      expect(getTaskSortOrder(offlineTasks[0])).toBe(100);

      await expect(offlineClient.batchSetTaskSortOrder([{ id: 't1', sortOrder: 250 }])).rejects.toThrow();

      const db = store.dbs.get('acc')!;
      expect(db.all('SELECT * FROM calendar_pending')).toHaveLength(0);
    } finally {
      stop();
    }
  });

  it('commits nothing half-done when sync stops during hydrateTaskSortOrders', async () => {
    const fakeServer = new FakeCalendarJmap('1.0');
    fakeServer.addEvent({
      id: 't1',
      '@type': 'Task',
      uid: 'uid-t1',
      title: 'Task 1',
      start: undefined,
      due: '2026-11-10T10:00:00',
      calendarIds: { cal1: true },
      iCalendar: { name: 'vtodo', properties: [['x-apple-sort-order', {}, 'unknown', '100']] },
    });
    fakeServer.addEvent({
      id: 't2',
      '@type': 'Task',
      uid: 'uid-t2',
      title: 'Task 2',
      start: undefined,
      due: '2026-11-11T10:00:00',
      calendarIds: { cal1: true },
      iCalendar: { name: 'vtodo', properties: [['x-apple-sort-order', {}, 'unknown', '200']] },
    });

    const db = openMemoryStore();
    // Force maxObjectsInGet = 1 so hydrateTaskSortOrders makes 2 pages and we stop between page 1 and page 2.
    const smallSession = {
      ...CALENDAR_SESSION,
      capabilities: {
        ...CALENDAR_SESSION.capabilities,
        'urn:ietf:params:jmap:core': { maxObjectsInGet: 1, maxObjectsInSet: 500, maxCallsInRequest: 16 },
      },
    };
    let icalCalls = 0;
    let engine!: AccountEngine;
    const transport = {
      download: fakeServer.download.bind(fakeServer),
      upload: fakeServer.upload.bind(fakeServer),
      request: async (calls: Parameters<FakeCalendarJmap['request']>[0]) => {
        const isIcalGet = calls.some(([m, a]) =>
          m === 'CalendarEvent/get' && Array.isArray(a.properties) && (a.properties as string[]).includes('iCalendar'),
        );
        const res = await fakeServer.request(calls);
        if (isIcalGet) {
          icalCalls += 1;
          if (icalCalls === 1) engine.setOnline(false);
        }
        return res;
      },
    };
    engine = new AccountEngine({
      account: 'a@fake.test',
      db,
      session: smallSession,
      transport,
      areas: [calendarArea],
      scope: { ...DEFAULT_SCOPE, days: null },
      emit: () => {},
      now: () => Date.UTC(2026, 10, 3, 12),
      sleep: async () => {},
    });

    await engine.requestSync();

    // Stopped between page 1 and page 2 -> MUST NOT have committed t2 without its order (nor committed the page at all).
    const rows = db.all<{ id: string; json: string }>('SELECT id, json FROM calendar_event');
    expect(rows).toHaveLength(0);
    const syncState = db.get<{ state: string | null }>(`SELECT state FROM sync_state WHERE type = 'CalendarEvent'`);
    expect(syncState?.state ?? null).toBeNull();
  });
});
