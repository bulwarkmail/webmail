import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Mail that waits in the outbox on a page that goes by the policy of its last
// visit, because the server only gives the public part.

const fetchMock = vi.hoisted(() => vi.fn());
vi.mock('@/lib/browser-navigation', async (importOriginal) => ({ ...(await importOriginal<object>()), apiFetch: fetchMock }));

import { DEFAULT_POLICY } from '@/lib/admin/types';
import { setStoreBackend } from '@/lib/store/client/api';
import { FakeJmapMail } from '@/lib/store/__tests__/helpers/fake-jmap-mail';
import { InProcessStore } from '@/lib/store/__tests__/helpers/in-process-store';
import { useAccountStore } from '@/stores/account-store';
import { useAuthStore } from '@/stores/auth-store';
import { useEmailStore } from '@/stores/email-store';
import { usePolicyStore } from '@/stores/policy-store';
import { forgetLegacyMove } from '../migrate-legacy';
import { setOfflineNotifier, startOfflineMode, wipeEverything, type OfflineNotice } from '../offline-mode';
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

const PUBLIC = () => new Response(JSON.stringify(DEFAULT_POLICY), { headers: { 'X-Bulwark-Policy-Scope': 'public' } });
/** A restart: the page starts with the copy of its last visit, and the server only gives the public part. */
async function restart() {
  usePolicyStore.setState({ policy: { ...DEFAULT_POLICY }, rawPolicy: { ...DEFAULT_POLICY }, loaded: false, fetching: false, source: 'none', partial: false, missing: false, remembered: true });
  usePolicyStore.getState().setSignedIn(true);
  fetchMock.mockImplementation(async () => PUBLIC());
  await usePolicyStore.getState().fetchPolicy();
  expect(usePolicyStore.getState()).toMatchObject({ source: 'cache', partial: false });
}

describe('mail written offline', () => {
  it('goes out once the server has answered, also with the public part alone', async () => {
    const client = fakeClient();
    writeEnabled(['acc']); await store.sync('acc'); await restart();
    useAuthStore.setState({ client: client as never, getClientForAccount: ((id: string) => (id === 'acc' ? client : undefined)) as never });
    stop = startOfflineMode(); setOnline(false);
    expect((await send(client)).queued).toBe(true);
    setOnline(true);
    await vi.waitFor(() => expect(client.sendEmail).toHaveBeenCalledTimes(1), { timeout: 9_000 });
  }, 20_000);
});
