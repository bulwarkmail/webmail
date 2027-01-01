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
import { moveCalendarObjectAcrossAccounts } from '@/lib/jmap/calendar-move';
import { notifyOfflineCalendarChanged } from '@/lib/jmap/offline-hooks';
import { startOfflineMode, wipeEverything } from '../offline-mode';
import { forgetLegacyMove } from '../migrate-legacy';
import { useOfflineStore, writeEnabled } from '../state';

vi.mock('@/lib/offline/state', async (original) => ({ ...(await original<object>()), storeIsOf: () => true }));

const SERVER = 'https://mail.example.org';
const SHARED_ACCOUNT = 'acc-shared';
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
    [SHARED_ACCOUNT]: {
      name: 'team',
      isPersonal: false,
      accountCapabilities: {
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
let dropCreateResponseOnce = false;
let primaryServer: FakeCalendarJmap;
let sharedServer: FakeCalendarJmap;
let store: InProcessStore;
const networkRetryDelay = SessionConnection.NETWORK_RETRY_DELAY_MS;

function makeMultiAccountTransport() {
  const serverFor = (accountId: unknown) => (accountId === SHARED_ACCOUNT ? sharedServer : primaryServer);
  return {
    request: async (calls: Array<[string, Record<string, unknown>, string]>) => {
      const methodResponses: unknown[] = [];
      for (const call of calls) {
        const res = await serverFor(call[1]?.accountId).request([call] as never);
        methodResponses.push(...res.methodResponses);
      }
      return { methodResponses };
    },
    download: primaryServer.download.bind(primaryServer),
    upload: primaryServer.upload.bind(primaryServer),
  };
}

beforeEach(async () => {
  probeOk = true;
  apiFails = false;
  dropCreateResponseOnce = false;
  SessionConnection.NETWORK_RETRY_DELAY_MS = 0;
  primaryServer = new FakeCalendarJmap('1.0');
  sharedServer = new FakeCalendarJmap('1.0');
  sharedServer.calendars.clear();
  sharedServer.calendars.set('cal-shared', {
    id: 'cal-shared', name: 'Team', isDefault: true, myRights: { mayWriteAll: true },
  });
  primaryServer.addEvent({
    id: 'e1',
    '@type': 'Event',
    uid: 'uid-move-off',
    title: 'Move offline test',
    start: '2026-11-10T09:00:00',
    duration: 'PT1H',
    timeZone: 'Europe/Berlin',
    calendarIds: { cal1: true },
  });
  const transport = makeMultiAccountTransport();
  store = new InProcessStore(transport as never, SESSION);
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
    const body = JSON.parse(String(init?.body)) as { methodCalls: Array<[string, Record<string, unknown>, string]> };
    const result = await transport.request(body.methodCalls);
    if (dropCreateResponseOnce && body.methodCalls.some(([m, a]) => m === 'CalendarEvent/set' && a?.create)) {
      dropCreateResponseOnce = false;
      throw new TypeError('Failed to fetch');
    }
    return new Response(JSON.stringify(result), { status: 200 });
  }));
});

afterEach(async () => {
  vi.unstubAllGlobals();
  SessionConnection.NETWORK_RETRY_DELAY_MS = networkRetryDelay;
  await wipeEverything();
  setStoreBackend(null);
});

describe('cross-account event move with real offline hooks', () => {
  it('never queues a move when offline, and syncs both accounts in the local store when online', async () => {
    const client = new JMAPClient(SERVER, 'alice@example.org', 'pw');
    await client.connect();
    useAuthStore.setState({ client: client as never, activeAccountId: 'acc', serverUrl: SERVER });
    writeEnabled(['acc']);
    const stop = startOfflineMode();
    try {
      await store.sync('acc');
      const db = store.dbs.get('acc')!;

      // Initial state: event is in JMAP_ACCOUNT only.
      expect(db.all('SELECT jmap, id FROM calendar_event')).toEqual([{ jmap: JMAP_ACCOUNT, id: 'e1' }]);

      // 1. Offline: move is refused and nothing is queued in calendar_pending.
      probeOk = false;
      apiFails = true;
      await expect(moveCalendarObjectAcrossAccounts(
        { client, accountId: JMAP_ACCOUNT, id: 'e1' },
        { client, accountId: SHARED_ACCOUNT, calendarId: 'cal-shared' },
        { kind: 'event', userEmails: ['alice@example.org'] },
      )).rejects.toMatchObject({ code: 'offline' });
      expect(db.all('SELECT * FROM calendar_pending')).toHaveLength(0);

      // 2. Back online: move succeeds and the kept copy gets BOTH changes (removed from source, added in shared).
      probeOk = true;
      apiFails = false;
      useOfflineStore.setState({ downServers: [] });
      const moved = await moveCalendarObjectAcrossAccounts(
        { client, accountId: JMAP_ACCOUNT, id: 'e1' },
        { client, accountId: SHARED_ACCOUNT, calendarId: 'cal-shared' },
        { kind: 'event', userEmails: ['alice@example.org'] },
      );

      await vi.waitFor(() => {
        const rows = db.all<{ jmap: string; id: string }>('SELECT jmap, id FROM calendar_event WHERE hidden = 0');
        expect(rows).toEqual([{ jmap: SHARED_ACCOUNT, id: moved.createdId }]);
      });
    } finally {
      stop();
    }
  });

  it('syncs the kept offline copy for both accounts even when create response dropped and recovered by uid', async () => {
    const client = new JMAPClient(SERVER, 'alice@example.org', 'pw');
    await client.connect();
    useAuthStore.setState({ client: client as never, activeAccountId: 'acc', serverUrl: SERVER });
    writeEnabled(['acc']);
    const stop = startOfflineMode();
    try {
      await store.sync('acc');
      const db = store.dbs.get('acc')!;

      // Drop the create response after the shared server already wrote the event:
      // hooks.record never sees the CalendarEvent/set create response.
      dropCreateResponseOnce = true;
      const moved = await moveCalendarObjectAcrossAccounts(
        { client, accountId: JMAP_ACCOUNT, id: 'e1' },
        { client, accountId: SHARED_ACCOUNT, calendarId: 'cal-shared' },
        { kind: 'event', userEmails: ['alice@example.org'], createRecoveryDelaysMs: [0] },
      );
      expect(moved.recoveredByUid).toBe(true);
      // Caller notifies offline store for both accounts on UID recovery (as events.ts does).
      notifyOfflineCalendarChanged(client, JMAP_ACCOUNT);
      notifyOfflineCalendarChanged(client, SHARED_ACCOUNT);

      await vi.waitFor(() => {
        const rows = db.all<{ jmap: string; id: string }>('SELECT jmap, id FROM calendar_event WHERE hidden = 0');
        expect(rows).toEqual([{ jmap: SHARED_ACCOUNT, id: moved.createdId }]);
      });
    } finally {
      stop();
    }
  });
});
