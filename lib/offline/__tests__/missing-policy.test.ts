import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Offline mode on a page that is signed in without the organisation's policy
// (stores/policy-store.ts `missing`). Its strict values include "no offline
// copy", which as a word of the organisation deletes what a device keeps. Here
// nobody said it: nothing more is copied, and what is there stays, readable
// without a connection, with mail written offline waiting in the outbox.

const fetchMock = vi.hoisted(() => vi.fn());
vi.mock('@/lib/browser-navigation', async (importOriginal) => ({ ...(await importOriginal<object>()), apiFetch: fetchMock }));

import { DEFAULT_POLICY } from '@/lib/admin/types';
import { getOfflineHooks } from '@/lib/jmap/offline-hooks';
import { setStoreBackend } from '@/lib/store/client/api';
import { FakeJmapMail } from '@/lib/store/__tests__/helpers/fake-jmap-mail';
import { InProcessStore } from '@/lib/store/__tests__/helpers/in-process-store';
import { useAccountStore } from '@/stores/account-store';
import { useAuthStore } from '@/stores/auth-store';
import { useEmailStore } from '@/stores/email-store';
import { usePolicyStore } from '@/stores/policy-store';
import { keptCopyUsable, offlineActive } from '../availability';
import { forgetLegacyMove } from '../migrate-legacy';
import { enableOffline, enforcePolicy, offlineSessionFor, scheduleSync, setOfflineNotifier, startOfflineMode, wipeEverything, type OfflineNotice } from '../offline-mode';
import { readQueue } from '../queue';
import { useOfflineStore, writeEnabled } from '../state';

let server: FakeJmapMail;
let store: InProcessStore;
let stop: () => void = () => {};
const notices: OfflineNotice[] = [];

function fakeClient() {
  return {
    getServerUrl: () => 'https://mail.example.org',
    getUsername: () => 'alice@example.org',
    getAccountId: () => 'acc1',
    isOfflineOnly: () => false,
    getClientKind: () => 'server' as const, getSessionSnapshot: () => null,
    getAuthHeader: () => 'Basic x',
    keywordSortInverted: () => null,
    getSharedAccounts: () => [],
    getAccountInfo: () => null,
    getPrincipalTypes: async () => ({}),
    sendEmail: vi.fn(async () => ({ scheduled: false, emailId: 'sent-1', emailSubmissionId: 'sub-1' })),
    uploadBlob: vi.fn(async (file: File) => ({ blobId: `server-${file.name}`, size: file.size, type: file.type })),
    requestNetworkOnly: vi.fn((calls: never) => server.request(calls)),
    getMaxObjectsInGet: () => 500,
    getMaxObjectsInSet: () => 500,
    resolveSendAccountId: vi.fn(async () => 'acc1'),
    submissionAccountFor: () => 'acc1',
    pruneEmailSubmissions: vi.fn(async () => {}),
    getMailboxes: vi.fn(async () => [{ id: 'sent', role: 'sent' }, { id: 'drafts', role: 'drafts' }]),
  };
}

function setOnline(online: boolean) {
  Object.defineProperty(window.navigator, 'onLine', { configurable: true, get: () => online });
  window.dispatchEvent(new Event(online ? 'online' : 'offline'));
}

const send = (client: unknown) => useEmailStore.getState().sendEmail(
  client as never, ['bob@example.org'], 'Quarterly numbers', 'Hi Bob', undefined, undefined, 'id-1', 'alice@example.org',
  undefined, 'Alice', '<p>Hi Bob</p>', undefined, undefined, undefined, undefined, undefined, { outbox: true } as never,
);

/** Signed in, and the policy fetch fails with no copy to fall back on. */
async function withoutPolicy(): Promise<void> {
  fetchMock.mockImplementation(() => Promise.reject(new TypeError('Failed to fetch')));
  usePolicyStore.setState({ policy: { ...DEFAULT_POLICY }, rawPolicy: { ...DEFAULT_POLICY }, loaded: false, fetching: false, source: 'none', partial: false, missing: false, remembered: false });
  usePolicyStore.getState().setSignedIn(true);
  await usePolicyStore.getState().fetchPolicy();
  expect(usePolicyStore.getState().missing).toBe(true);
}

beforeEach(() => {
  localStorage.clear();
  fetchMock.mockReset();
  server = new FakeJmapMail({ mailboxes: [{ id: 'inbox', role: 'inbox' }, { id: 'drafts', role: 'drafts' }, { id: 'sent', role: 'sent' }] });
  server.addEmail({ id: 'm1', keywords: {}, subject: 'One' });
  store = new InProcessStore(server);
  setStoreBackend(store);
  forgetLegacyMove();
  notices.length = 0;
  setOfflineNotifier((notice) => notices.push(notice));
  useOfflineStore.setState({ enabled: [], outbox: [], pendingChanges: 0, conflicts: [], browserOffline: false, downServers: [], startedOffline: false });
  useAccountStore.setState({ accounts: [{ id: 'acc', label: 'alice', serverUrl: 'https://mail.example.org', username: 'alice@example.org' } as never] });
  useAuthStore.setState({ activeAccountId: 'acc', client: null, isLoading: false });
  usePolicyStore.getState().setPolicySubject({ email: 'alice@example.org', groups: [] });
});

afterEach(async () => {
  stop();
  stop = () => {};
  setOnline(true);
  usePolicyStore.getState().setSignedIn(false);
  setOfflineNotifier(() => {});
  await wipeEverything();
  setStoreBackend(null);
});

describe('offline mode without a policy', () => {
  it('deletes nothing this device keeps', async () => {
    writeEnabled(['acc']);
    await store.sync('acc');
    await withoutPolicy();
    stop = startOfflineMode();
    enforcePolicy();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(store.removed).toEqual([]);
    expect(useOfflineStore.getState().enabled).toEqual(['acc']);
    expect(notices.map((notice) => notice.kind)).not.toContain('forbidden');
  });

  it('copies nothing more, and can\'t be turned on', async () => {
    await withoutPolicy();
    await enableOffline('acc');
    expect(useOfflineStore.getState().enabled).toEqual([]);

    writeEnabled(['acc']);
    expect(offlineActive('acc')).toBe(false);
    const sync = vi.spyOn(store, 'sync');
    scheduleSync('acc', 0);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(sync).not.toHaveBeenCalled();
  });

  it('still reads what is kept without a connection, also at a start', async () => {
    writeEnabled(['acc']);
    await store.sync('acc');
    await withoutPolicy();
    expect(keptCopyUsable('acc')).toBe(true);
    expect(keptCopyUsable('someone-else')).toBe(false);
    const area = vi.spyOn(store, 'area').mockResolvedValue({ primaryAccounts: {} } as never);
    expect(await offlineSessionFor('acc')).toEqual({ primaryAccounts: {} });
    area.mockRestore();

    const client = fakeClient();
    useAuthStore.setState({ client: client as never });
    stop = startOfflineMode();
    setOnline(false);
    expect(getOfflineHooks()?.skipNetwork(client as never)).toBe(true);
    const answer = await getOfflineHooks()?.answer(client as never, [['Email/get', { ids: ['m1'], properties: ['id', 'subject'] }, '0']]);
    expect(answer?.methodResponses[0][1].list).toEqual([expect.objectContaining({ id: 'm1', subject: 'One' })]);
  });

  it('keeps mail written offline in the outbox, and sends it once a policy is there', async () => {
    const client = fakeClient();
    writeEnabled(['acc']);
    await store.sync('acc');
    await withoutPolicy();
    useAuthStore.setState({ client: client as never, getClientForAccount: ((id: string) => (id === 'acc' ? client : undefined)) as never });
    stop = startOfflineMode();
    setOnline(false);
    expect((await send(client)).queued).toBe(true);
    expect((await readQueue('acc')).outbox).toHaveLength(1);
    expect(client.sendEmail).not.toHaveBeenCalled();

    setOnline(true);
    fetchMock.mockImplementation(async () => new Response(JSON.stringify(DEFAULT_POLICY)));
    await usePolicyStore.getState().fetchPolicy();
    await vi.waitFor(() => expect(client.sendEmail).toHaveBeenCalledTimes(1), { timeout: 8_000 });
    await vi.waitFor(async () => expect((await readQueue('acc')).outbox).toEqual([]), { timeout: 4_000 });
    expect(offlineActive('acc')).toBe(true);
  }, 20_000);

  it('deletes once a policy arrives that does forbid it', async () => {
    writeEnabled(['acc']);
    await withoutPolicy();
    stop = startOfflineMode();
    expect(useOfflineStore.getState().enabled).toEqual(['acc']);
    fetchMock.mockImplementation(async () => new Response(JSON.stringify({ ...DEFAULT_POLICY, organisation: { devices: { noOffline: true } } })));
    await usePolicyStore.getState().fetchPolicy();
    await vi.waitFor(() => expect(useOfflineStore.getState().enabled).toEqual([]));
    expect(notices.map((notice) => notice.kind)).toContain('forbidden');
  });
});
