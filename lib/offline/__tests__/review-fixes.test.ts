import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CredentialsRefusedError } from '@/lib/jmap/core/errors';
import { useAuthStore } from '@/stores/auth-store';
import { useAccountStore } from '@/stores/account-store';
import { useEmailStore } from '@/stores/email-store';
import { usePolicyStore } from '@/stores/policy-store';
import { DEFAULT_ORGANISATION_POLICY } from '@/lib/admin/organisation-policy';
import { runBeforeSignOut } from '@/lib/sign-out-cleanup';
import { setSendGuardSource } from '@/lib/plugin-send-guards';
import { clearAllHooks, emailHooks } from '@/lib/plugin-hooks';
import { beginComposeTakeover, completesComposeTakeover, endComposeTakeover, resetComposeTakeovers } from '@/lib/outgoing/compose-takeover';
import { setStoreBackend } from '@/lib/store/client/api';
import { InProcessStore } from '@/lib/store/__tests__/helpers/in-process-store';
import { FakeJmapMail } from '@/lib/store/__tests__/helpers/fake-jmap-mail';
import { JMAP_ACCOUNT } from '@/lib/store/__tests__/helpers/fake-jmap';
import type { JMAPClient } from '@/lib/jmap/client';
import type { InstalledPlugin } from '@/lib/plugin-types';
import {
  confirmLoss,
  disableOffline,
  enforcePolicy,
  offlineSessionFor,
  pluginsNotRunning,
  onStoreEvent,
  refreshQueueState,
  setOfflineNotifier,
  startOfflineMode,
  stricterNow,
  unsentCount,
  wipeAccount,
  wipeEverything,
} from '../offline-mode';
import { offlineSupported } from '../availability';
import { flushQueue, forgetOrphanCheck, LOOKUP_WAIT_MS, ORPHAN_FILE_AGE_MS, SENDING_STALE_MS } from '../flush';
import { installMayPass } from '@/lib/store/adapters/wasm';
import { isServerOutage, SendNotStartedError } from '@/lib/jmap/offline-hooks';
import { claimForSending, holdFile, queueSend, readQueue, updateOutboxEntry } from '../queue';
import { LOCAL_BLOB_PREFIX } from '@/lib/store/outbox/items';
import { forgetLegacyMove, strandedLegacyMessages } from '../migrate-legacy';
import { consumeLost } from '../lost';
import { getOutboxHooks } from '../outbox-hooks';
import { installFakeLocks } from '@/lib/app-lock/__tests__/fake-locks';
import { shellFiles } from '../shell';
import { isOfflineNow, OFFLINE_ACCOUNTS_KEY, OFFLINE_EVICTED_KEY, OFFLINE_HEALTH_KEY, setServerDown, useOfflineStore, writeEnabled } from '../state';

// Whose the store is, isn't asked here (store-owner.test.ts).
vi.mock('@/lib/offline/state', async (original) => ({ ...(await original<object>()), storeIsOf: () => true }));

function fakeClient(server = 'https://mail.example.org', overrides: Record<string, unknown> = {}) {
  return {
    getServerUrl: () => server,
    getUsername: () => 'alice@example.org',
    getAccountId: () => 'j1',
    isOfflineOnly: () => false,
    getClientKind: () => 'server' as const, getSessionSnapshot: () => ({ apiUrl: `${server}/jmap` }),
    getAuthHeader: () => 'Basic x',
    keywordSortInverted: () => null,
    sendEmail: vi.fn(async () => ({ scheduled: false, emailId: 'sent-1', emailSubmissionId: 'sub-1' })),
    uploadBlob: vi.fn(async (file: File) => ({ blobId: `server-${file.name}`, size: file.size, type: file.type })),
    pruneEmailSubmissions: vi.fn(async () => {}),
    ...overrides,
  };
}

function setPolicyOrg(organisation: Record<string, unknown>) {
  usePolicyStore.setState({ loaded: true, source: 'server', subject: { email: 'alice@example.org', groups: [] }, subjectPending: false, policy: { ...usePolicyStore.getState().policy, organisation: { ...DEFAULT_ORGANISATION_POLICY, ...organisation } as never } });
}

function setOnline(online: boolean) {
  Object.defineProperty(window.navigator, 'onLine', { configurable: true, get: () => online });
}

let stop: () => void = () => {};
const useRealClient = useAuthStore.getState().getClientForAccount;
let store: InProcessStore;

beforeEach(async () => {
  store = new InProcessStore();
  setStoreBackend(store);
  forgetLegacyMove();
  localStorage.clear();
  sessionStorage.clear();
  setOnline(true);
  writeEnabled([]);
  useOfflineStore.setState({ outbox: [], pendingChanges: 0, conflicts: [], browserOffline: false, downServers: [], startedOffline: false });
  setPolicyOrg({});
  useAccountStore.setState({ accounts: [{ id: 'acc', label: 'alice', serverUrl: 'https://mail.example.org', username: 'alice@example.org' } as never] });
  useAuthStore.setState({ isAuthenticated: true, activeAccountId: 'acc', client: null });
  setSendGuardSource(null);
  resetComposeTakeovers();
});

afterEach(async () => {
  stop();
  stop = () => {};
  setOnline(true);
  setSendGuardSource(null);
  await wipeEverything();
  setStoreBackend(null);
});

describe('1: two tabs never send the same message', () => {
  it('a message another tab took isn’t sent here', async () => {
    const id = await queueSend('acc', { subject: 'S', to: [] }, { kind: 'email', args: [['b@example.org'], 'S', 'x'] });
    await claimForSending('acc', id);
    const client = fakeClient();
    await flushQueue('acc', client as unknown as JMAPClient, { notify: vi.fn(), allowed: () => true });
    expect(client.sendEmail).not.toHaveBeenCalled();
  });

  it('runs under a Web Lock per account where the browser has them', async () => {
    const request = vi.fn(async (_name: string, run: () => Promise<void>) => run());
    Object.defineProperty(window.navigator, 'locks', { configurable: true, value: { request } });
    try {
      await flushQueue('acc', fakeClient() as unknown as JMAPClient, { notify: vi.fn(), allowed: () => true });
      expect(request).toHaveBeenCalledWith('bulwark-offline-flush:acc', expect.any(Function));
    } finally {
      delete (window.navigator as { locks?: unknown }).locks;
    }
  });
});

describe('2: a send that may have reached the server is never queued or sent again blindly', () => {
  it('the store keeps a composer send again only when it never started', async () => {
    writeEnabled(['acc']);
    stop = startOfflineMode();
    const args = [['b@example.org'], 'S', 'x', undefined, undefined, 'i1', 'alice@example.org', undefined, 'Alice', undefined, undefined, undefined, undefined, undefined, undefined, { outbox: true }] as const;
    // The browser goes offline between the click and the submission.
    const notStarted = vi.fn(async () => { setOnline(false); throw Object.assign(new Error('x'), { name: 'SendNotStartedError' }); });
    const result = await useEmailStore.getState().sendEmail(fakeClient(undefined, { sendEmail: notStarted }) as never, ...(args as unknown as [string[], string, string]));
    expect(result.queued).toBe(true);
    setOnline(true);
    const midway = vi.fn(async () => { setOnline(false); throw new TypeError('Failed to fetch'); });
    await expect(useEmailStore.getState().sendEmail(fakeClient(undefined, { sendEmail: midway }) as never, ...(args as unknown as [string[], string, string]))).rejects.toThrow('Failed to fetch');
    expect((await readQueue('acc')).outbox).toHaveLength(1);
  });
});

describe('3: every sign-out the user didn’t agree to names the lost messages', () => {
  it('names them for the sign-in page, unless the user agreed', async () => {
    writeEnabled(['acc']);
    stop = startOfflineMode();
    await queueSend('acc', { subject: 'Quarterly', to: [] }, { kind: 'email', args: [] });
    await runBeforeSignOut('all');
    expect(consumeLost()).toEqual(['Quarterly']);

    sessionStorage.clear();
    confirmLoss('all');
    await runBeforeSignOut('all');
    expect(consumeLost()).toEqual([]);
  });

  it('switching offline mode off with nothing waiting agrees to no later loss', async () => {
    useAccountStore.setState({ accounts: [{ id: 'acc' } as never, { id: 'other' } as never] });
    writeEnabled(['acc', 'other']);
    stop = startOfflineMode();
    await disableOffline('acc');
    writeEnabled(['other', 'acc']);
    await queueSend('acc', { subject: 'Not agreed', to: [] }, { kind: 'email', args: [] });
    await wipeAccount('acc');
    expect(consumeLost()).toEqual(['Not agreed']);
  });

  it('an account removed while another stays signed in: a notice now', async () => {
    useAccountStore.setState({ accounts: [{ id: 'acc' } as never, { id: 'other' } as never] });
    writeEnabled(['acc', 'other']);
    const notices: unknown[] = [];
    const { setOfflineNotifier } = await import('../offline-mode');
    setOfflineNotifier((n) => notices.push(n));
    stop = startOfflineMode();
    await queueSend('acc', { subject: 'Lost one', to: [] }, { kind: 'email', args: [] });
    useAccountStore.getState().removeAccount('acc');
    await vi.waitFor(() => expect(notices).toContainEqual({ kind: 'lost', subjects: ['Lost one'] }));
    setOfflineNotifier(() => {});
  });
});

describe('the outbox line of a raw (signed) message', () => {
  it('reads names, quoted commas and split subjects', async () => {
    writeEnabled(['acc']);
    stop = startOfflineMode();
    const raw = new Blob([[
      'From: alice@example.org',
      'To: =?UTF-8?Q?J=C3=B6rg_M=C3=BCller?= <joerg@example.org>, "Doe, Jane"',
      ' <jane@example.org>',
      'Cc: bob@example.org',
      'Subject: =?UTF-8?B?UsO8Y2tmcmFnZSB6dW0gQW5n?=',
      ' =?UTF-8?B?ZWJvdCBmw7xyIE3DvG5jaGVu?=',
      'Message-ID: <m1@example.org>',
      '',
      'body',
    ].join('\r\n')]);
    await getOutboxHooks()!.queueRaw(fakeClient() as never, raw, {} as never);
    expect((await readQueue('acc')).outbox[0].summary).toEqual({
      subject: 'Rückfrage zum Angebot für München',
      to: ['Jörg Müller <joerg@example.org>', 'Doe, Jane <jane@example.org>', 'bob@example.org'],
    });
  });
});

describe('4: no queueing while a plugin isn’t running', () => {
  const plugin = (status: InstalledPlugin['status']) => ({ id: 'smime', name: 'S/MIME', status, permissions: [] }) as unknown as InstalledPlugin;
  const source = (plugins: InstalledPlugin[]) => ({ snapshot: () => ({ plugins, forced: () => false }), subscribe: () => () => {} });

  it('refuses while an enabled plugin hasn’t started', async () => {
    setSendGuardSource(source([plugin('enabled')]));
    expect(pluginsNotRunning()).toBe(true);
    writeEnabled(['acc']);
    stop = startOfflineMode();
    setOnline(false);
    await expect(useEmailStore.getState().sendEmail(fakeClient() as never, ['b@example.org'], 'S', 'x', undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, { outbox: true }))
      .rejects.toMatchObject({ name: 'OfflinePluginsDownError' });
    expect((await readQueue('acc')).outbox).toHaveLength(0);
  });

  it('keeps it when every plugin runs, or is off', () => {
    setSendGuardSource(source([plugin('running'), plugin('disabled')]));
    expect(pluginsNotRunning()).toBe(false);
  });
});

describe('a message another tab put in the outbox', () => {
  it('counts it here too', async () => {
    writeEnabled(['acc']);
    stop = startOfflineMode();
    await vi.waitFor(() => expect(store.engines.has('acc')).toBe(true));
    // This tab queued nothing. The event is what another tab's store sends.
    expect(useOfflineStore.getState().outbox).toEqual([]);
    store.onEvent = onStoreEvent;
    await queueSend('acc', { subject: 'From the other tab', to: ['b@example.org'] }, { kind: 'email', args: [] });
    await vi.waitFor(() => expect(useOfflineStore.getState().outbox).toHaveLength(1));
    expect(useOfflineStore.getState().outbox[0].subject).toBe('From the other tab');
  });

  it('drops it here when the other tab deletes it', async () => {
    writeEnabled(['acc']);
    stop = startOfflineMode();
    await vi.waitFor(() => expect(store.engines.has('acc')).toBe(true));
    store.onEvent = onStoreEvent;
    const id = await queueSend('acc', { subject: 'Deleted', to: [] }, { kind: 'email', args: [] });
    await vi.waitFor(() => expect(useOfflineStore.getState().outbox).toHaveLength(1));
    await store.area('acc', 'outbox.remove', { id });
    await vi.waitFor(() => expect(useOfflineStore.getState().outbox).toEqual([]));
  });

  it('reads the list once more for a change that comes in while it reads', async () => {
    writeEnabled(['acc']);
    store.onEvent = onStoreEvent;
    const area = store.area.bind(store);
    let answer = () => {};
    const answered = new Promise<void>((done) => { answer = done; });
    let reads = 0;
    vi.spyOn(store, 'area').mockImplementation(async (account, call, params) => {
      const result = await area(account, call, params);
      if (call === 'outbox.read' && (reads += 1) === 1) await answered;
      return result as never;
    });
    await queueSend('acc', { subject: 'First', to: [] }, { kind: 'email', args: [] });
    await vi.waitFor(() => expect(reads).toBe(1));
    await queueSend('acc', { subject: 'Second', to: [] }, { kind: 'email', args: [] });
    await queueSend('acc', { subject: 'Third', to: [] }, { kind: 'email', args: [] });
    answer();
    await vi.waitFor(() => expect(useOfflineStore.getState().outbox).toHaveLength(3));
    expect(reads).toBe(2);
  });

  it('doesn’t bring back a deleted one with a read that began before', async () => {
    writeEnabled(['acc']);
    const id = await queueSend('acc', { subject: 'Deleted', to: [] }, { kind: 'email', args: [] });
    const area = store.area.bind(store);
    let answer = () => {};
    const answered = new Promise<void>((done) => { answer = done; });
    let reads = 0;
    vi.spyOn(store, 'area').mockImplementation(async (account, call, params) => {
      const result = await area(account, call, params);
      if (call === 'outbox.read' && (reads += 1) === 1) await answered;
      return result as never;
    });
    const before = refreshQueueState();
    await vi.waitFor(() => expect(reads).toBe(1));
    await store.area('acc', 'outbox.remove', { id });
    await refreshQueueState();
    answer();
    await before;
    expect(useOfflineStore.getState().outbox).toEqual([]);
  });

  it('shows nothing of a read that was under way when everything was deleted', async () => {
    writeEnabled(['acc']);
    await queueSend('acc', { subject: 'Private', to: [] }, { kind: 'email', args: [] });
    const area = store.area.bind(store);
    let answer = () => {};
    const answered = new Promise<void>((done) => { answer = done; });
    let reads = 0;
    vi.spyOn(store, 'area').mockImplementation(async (account, call, params) => {
      const result = await area(account, call, params);
      if (call === 'outbox.read' && (reads += 1) === 1) await answered;
      return result as never;
    });
    const before = refreshQueueState();
    await vi.waitFor(() => expect(reads).toBe(1));
    await wipeEverything();
    answer();
    await before;
    expect(useOfflineStore.getState().outbox).toEqual([]);
    expect(localStorage.getItem(OFFLINE_HEALTH_KEY) ?? '').not.toContain('acc');
  });
});

describe('5: another tab switching it off sticks', () => {
  it('follows the switch from another tab and doesn’t open the store for it again', async () => {
    writeEnabled(['acc']);
    stop = startOfflineMode();
    await vi.waitFor(() => expect(store.has('acc')).toBe(true));
    await new Promise((r) => setTimeout(r, 10));
    store.stop();
    localStorage.removeItem(OFFLINE_ACCOUNTS_KEY);
    window.dispatchEvent(new StorageEvent('storage', { key: OFFLINE_ACCOUNTS_KEY, newValue: null }));
    expect(useOfflineStore.getState().enabled).toEqual([]);
    await new Promise((r) => setTimeout(r, 20));
    expect(store.has('acc')).toBe(false);
    expect((await indexedDB.databases()).map((d) => d.name)).not.toContain('bulwark-store');
  });
});

describe('6: queued mail and a stricter policy', () => {
  it('holds a message finished without a label once a label is required', async () => {
    const id = await queueSend('acc', { subject: 'S', to: [] }, { kind: 'email', args: [] }, { labelRequired: false, hasLabel: false, guards: [] });
    const entry = (await readQueue('acc')).outbox.find((e) => e.id === id)!;
    expect(stricterNow(entry)).toBe(false);
    setPolicyOrg({ labels: { list: [{ id: 'c', name: 'C', color: '#000000', marking: 'C', description: '', sensitivity: '', subjectPrefix: '', extraHeaderValue: '' }], defaultId: '', required: true, extraHeader: '' } });
    expect(stricterNow(entry)).toBe(true);
    const client = fakeClient();
    await flushQueue('acc', client as unknown as JMAPClient, { notify: vi.fn(), allowed: () => true, stricterNow });
    expect(client.sendEmail).not.toHaveBeenCalled();
    expect((await readQueue('acc')).outbox[0].status).toBe('held');
  });
});

describe('10: no decision on an account whose groups aren’t known yet', () => {
  it('doesn’t wipe the active account while its subject is pending', async () => {
    writeEnabled(['acc']);
    setPolicyOrg({ devices: { ...DEFAULT_ORGANISATION_POLICY.devices, noOffline: true } });
    usePolicyStore.setState({ subjectPending: true });
    enforcePolicy();
    expect(useOfflineStore.getState().enabled).toEqual(['acc']);
    usePolicyStore.setState({ subjectPending: false });
    enforcePolicy();
    await vi.waitFor(() => expect(useOfflineStore.getState().enabled).toEqual([]));
  });
});

describe('11: starting from the device', () => {
  it('uses the policy kept from the last fetch, never the defaults', async () => {
    writeEnabled(['acc']);
    localStorage.setItem('bulwark-policy-last', JSON.stringify({ ...usePolicyStore.getState().policy, organisation: { ...DEFAULT_ORGANISATION_POLICY, devices: { ...DEFAULT_ORGANISATION_POLICY.devices, noOffline: true } } }));
    usePolicyStore.setState({ loaded: false, fetching: false, source: 'none' });
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('Failed to fetch'); }));
    try {
      expect(await offlineSessionFor('acc')).toBeNull();
      expect(usePolicyStore.getState().source).toBe('cache');
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('hands out the session kept with the account', async () => {
    writeEnabled(['acc']);
    expect(await offlineSessionFor('acc')).toMatchObject({ primaryAccounts: { 'urn:ietf:params:jmap:mail': JMAP_ACCOUNT } });
  });

  it('gives up on a policy fetch that never answers', async () => {
    writeEnabled(['acc']);
    usePolicyStore.setState({ loaded: false, fetching: false, source: 'none' });
    vi.useFakeTimers();
    vi.stubGlobal('fetch', vi.fn(() => new Promise(() => {})));
    try {
      const session = offlineSessionFor('acc');
      await vi.advanceTimersByTimeAsync(10_000);
      expect(await session).toBeNull();
    } finally {
      vi.unstubAllGlobals();
      vi.useRealTimers();
    }
  });

  it('doesn\'t wait for the old database to finish moving', async () => {
    writeEnabled(['acc']);
    forgetLegacyMove();
    const legacy = indexedDB.open;
    vi.spyOn(indexedDB, 'open').mockImplementation(((name: string, version?: number) => {
      // A database that never opens.
      if (name === 'bulwark-offline') return { result: null } as never;
      return legacy.call(indexedDB, name, version);
    }) as never);
    vi.useFakeTimers();
    try {
      const session = offlineSessionFor('acc');
      await vi.advanceTimersByTimeAsync(10_000);
      expect(await session).toMatchObject({ primaryAccounts: { 'urn:ietf:params:jmap:mail': JMAP_ACCOUNT } });
    } finally {
      vi.useRealTimers();
      vi.restoreAllMocks();
    }
  });

  it('doesn\'t offer a quick start before the store has its folders', async () => {
    store = new InProcessStore(new FakeJmapMail());
    setStoreBackend(store);
    writeEnabled(['acc']);
    expect(await offlineSessionFor('acc', { withFolders: true })).toBeNull();
    await store.sync('acc');
    expect(await offlineSessionFor('acc', { withFolders: true })).toMatchObject({ primaryAccounts: { 'urn:ietf:params:jmap:mail': JMAP_ACCOUNT } });
  });
});

describe('what a sign-out would delete', () => {
  beforeEach(() => writeEnabled(['acc', 'other']));

  const addCalendarEdit = async (account: string) => {
    await store.ensureOpen(account);
    store.dbs.get(account)!.run("INSERT INTO calendar_pending (jmap, record_id, kind, patch, queued_at) VALUES ('j1', 'ev', 'update', '{}', 1)");
  };

  it('counts the queue itself, not what the screen last saw', async () => {
    await queueSend('acc', { subject: 'A', to: [] }, { kind: 'email', args: [] });
    await queueSend('other', { subject: 'B', to: [] }, { kind: 'email', args: [] });
    expect(useOfflineStore.getState().outbox).toEqual([]);
    expect(await unsentCount('acc')).toEqual({ messages: 1, changes: 0 });
    expect(await unsentCount('all')).toEqual({ messages: 2, changes: 0 });
  });

  it('counts changes and calendar edits, for the account asked about', async () => {
    await addCalendarEdit('acc');
    await store.area('acc', 'outbox.queueSend', { summary: { subject: 'A', to: [] }, item: { kind: 'email', args: [] } });
    expect(await unsentCount('other')).toEqual({ messages: 0, changes: 0 });
    expect(await unsentCount('acc')).toEqual({ messages: 1, changes: 1 });
  });

  it('counts an area that isn\'t here as nothing', async () => {
    store.failArea = (name) => name === 'contacts.pending';
    await addCalendarEdit('acc');
    expect((await unsentCount('acc')).changes).toBe(1);
  });

  it('answers with the last known count when the store hangs', async () => {
    useOfflineStore.setState({ outbox: [{ id: 1, account: 'acc', createdAt: 1, subject: 'A', to: [], status: 'waiting' }] as never, changesBy: { acc: 2 } });
    const hung: Array<(error: Error) => void> = [];
    vi.spyOn(store, 'area').mockImplementation(() => new Promise((_resolve, reject) => { hung.push(reject); }));
    expect(await unsentCount('acc', 10)).toEqual({ messages: 1, changes: 2 });
    for (const reject of hung) reject(new Error('Gone'));
  });

  it('doesn\'t count another signed-out account\'s waiting mail', async () => {
    await queueSend('other', { subject: 'B', to: [] }, { kind: 'email', args: [] });
    localStorage.setItem(OFFLINE_EVICTED_KEY, JSON.stringify({ other: Date.now() }));
    expect(await unsentCount('all')).toEqual({ messages: 0, changes: 0 });
  });
});

describe('a store that won\'t open', () => {
  beforeEach(() => writeEnabled(['acc', 'other']));

  it('holds up no other account, and keeps what it last showed', async () => {
    await queueSend('acc', { subject: 'A', to: [] }, { kind: 'email', args: [] });
    await queueSend('other', { subject: 'B', to: [] }, { kind: 'email', args: [] });
    await refreshQueueState();
    const area = store.area.bind(store);
    vi.spyOn(store, 'area').mockImplementation(((account: string, name: string, params: unknown) => (account === 'other' ? Promise.reject(new Error('The local store could not start')) : area(account, name, params))) as never);
    const notify = vi.fn();
    setOfflineNotifier(notify);
    await refreshQueueState();
    expect(useOfflineStore.getState().outbox.map((row) => row.subject).sort()).toEqual(['A', 'B']);
    expect(notify).toHaveBeenCalledWith({ kind: 'store-unavailable' });
    // Not again right away.
    notify.mockClear();
    await refreshQueueState();
    expect(notify).not.toHaveBeenCalled();
  });

  it('doesn\'t call an unreadable queue empty', async () => {
    await queueSend('acc', { subject: 'A', to: [] }, { kind: 'email', args: [] });
    await refreshQueueState();
    vi.spyOn(store, 'area').mockRejectedValue(new Error('The local store could not start'));
    await refreshQueueState();
    expect(useOfflineStore.getState().outbox.map((row) => row.subject)).toEqual(['A']);
    await expect(readQueue()).rejects.toThrow('could not start');
  });
});

describe('a send the server couldn\'t take right now', () => {
  const statusAfter = async (error: Error) => {
    writeEnabled(['acc']);
    await queueSend('acc', { subject: 'Hello', to: [] }, { kind: 'email', args: [] });
    const notify = vi.fn();
    const retryLater = vi.fn();
    const sendEmail = vi.fn(async () => { throw error; });
    await flushQueue('acc', fakeClient('https://mail.example.org', { sendEmail }) as unknown as JMAPClient, { notify, allowed: () => true, retryLater });
    const row = (await readQueue('acc')).outbox[0];
    return { row, notify, retryLater };
  };

  it.each([
    ['a rate limit', Object.assign(new Error('Rate limited by server'), { name: 'RateLimitError' })],
    ['a login that needs renewing', new Error('Request failed: 401 - ')],
    ['a login whose password the server refused', new CredentialsRefusedError()],
    ['a store that went away', Object.assign(new Error('gone'), { name: 'StoreOwnerGoneError' })],
    ['a connection lost before the send started', Object.assign(new Error('upload failed'), { name: 'SendNotStartedError' })],
    ['a full disk', Object.assign(new Error('full'), { name: 'QuotaExceededError' })],
  ])('goes back to waiting, on a timer, after %s', async (_name, error) => {
    const { row, notify, retryLater } = await statusAfter(error);
    expect(row.status).toBe('waiting');
    expect(retryLater).toHaveBeenCalled();
    expect(notify).not.toHaveBeenCalled();
  });

  it.each(['Request failed: 500 - oops', 'Request failed: 501 - nope'])('is looked up after %s, which may have got through', async (message) => {
    const { row, notify, retryLater } = await statusAfter(new Error(message));
    expect(row.status).toBe('uncertain');
    expect(retryLater).toHaveBeenCalled();
    expect(notify).not.toHaveBeenCalled();
  });

  it('fails, for the user to see, on a refusal', async () => {
    const { row, notify } = await statusAfter(new Error('Request failed: 400 - {"type":"urn:ietf:params:jmap:error:notRequest"}'));
    expect(row.status).toBe('failed');
    expect(notify).toHaveBeenCalledWith(expect.objectContaining({ kind: 'send-failed' }));
  });

  it('keeps the copy on the server through a wait', async () => {
    writeEnabled(['acc']);
    const id = await queueSend('acc', { subject: 'Hello', to: [] }, { kind: 'email', args: [] });
    const [entry] = (await readQueue('acc')).outbox;
    await updateOutboxEntry(entry, { status: 'waiting', copyId: 'copy-1' });
    const sendEmail = vi.fn(async () => { throw new Error('Request failed: 429 - '); });
    await flushQueue('acc', fakeClient('https://mail.example.org', { sendEmail }) as unknown as JMAPClient, { notify: vi.fn(), allowed: () => true });
    const row = (await readQueue('acc')).outbox.find((candidate) => candidate.id === id);
    expect(row).toMatchObject({ status: 'waiting', copyId: 'copy-1' });
  });

  it('doesn\'t hand an online send a stand-in for a file the upload held again', async () => {
    writeEnabled(['acc']);
    stop = startOfflineMode();
    const { blobId } = await holdFile('acc', new File(['x'], 'x.txt', { type: 'text/plain' }), 'x.txt');
    const client = fakeClient('https://mail.example.org', { uploadBlob: vi.fn(async () => ({ blobId: `${LOCAL_BLOB_PREFIX}stand-in`, size: 1, type: 'text/plain' })) });
    useAuthStore.setState({ client: client as never, activeAccountId: 'acc', getClientForAccount: () => client } as never);
    try {
      await expect(getOutboxHooks()!.resolveHeldAttachments(client as never, [{ blobId }])).rejects.toMatchObject({ name: 'SendNotStartedError' });
    } finally {
      useAuthStore.setState({ getClientForAccount: useRealClient, client: null });
    }
  });

  it('doesn\'t send a stand-in for a file the upload held again', async () => {
    writeEnabled(['acc']);
    const { blobId } = await holdFile('acc', new File(['x'], 'x.txt', { type: 'text/plain' }), 'x.txt');
    await queueSend('acc', { subject: 'Hello', to: [] }, { kind: 'email', args: [undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, [{ blobId, name: 'x.txt', type: 'text/plain', size: 1 }]] });
    const sendEmail = vi.fn(async () => ({ scheduled: false, emailId: 'e', emailSubmissionId: 's' }));
    const uploadBlob = vi.fn(async () => ({ blobId: `${LOCAL_BLOB_PREFIX}stand-in`, size: 1, type: 'text/plain' }));
    await flushQueue('acc', fakeClient('https://mail.example.org', { sendEmail, uploadBlob }) as unknown as JMAPClient, { notify: vi.fn(), allowed: () => true });
    expect(sendEmail).not.toHaveBeenCalled();
    expect((await readQueue('acc')).outbox[0].status).toBe('waiting');
  });
});

describe('waiting mail after a normal start', () => {
  const realFetchPolicy = usePolicyStore.getState().fetchPolicy;

  beforeEach(() => {
    vi.useFakeTimers();
    // rawPolicy: what the policy is worked out from again when the subject changes.
    usePolicyStore.setState({ fetchPolicy: vi.fn(async () => {}), source: 'server', rawPolicy: usePolicyStore.getState().policy } as never);
    useOfflineStore.setState({ downServers: [] });
    writeEnabled(['acc']);
  });

  afterEach(() => {
    vi.useRealTimers();
    usePolicyStore.setState({ fetchPolicy: realFetchPolicy });
    useOfflineStore.setState({ downServers: [] });
  });

  it('goes when the client becomes real after the flush at the start', async () => {
    await queueSend('acc', { subject: 'Hello', to: [] }, { kind: 'email', args: [] });
    stop = startOfflineMode();
    // The flush at the start finds no client yet.
    await vi.advanceTimersByTimeAsync(5_000);
    const client = fakeClient();
    useAuthStore.setState({ getClientForAccount: () => client, client: client as never } as never);
    try {
      await vi.advanceTimersByTimeAsync(1_500);
      expect(client.sendEmail).toHaveBeenCalledTimes(1);
    } finally {
      useAuthStore.setState({ getClientForAccount: useRealClient, client: null });
    }
  });

  it('comes back to a send a closed tab left behind', async () => {
    const id = await queueSend('acc', { subject: 'Hello', to: [] }, { kind: 'email', args: [] });
    await claimForSending('acc', id);
    stop = startOfflineMode();
    await vi.advanceTimersByTimeAsync(5_000);
    expect((await readQueue('acc')).outbox[0].status).toBe('sending');
    await vi.advanceTimersByTimeAsync(SENDING_STALE_MS);
    expect((await readQueue('acc')).outbox[0].status).toBe('uncertain');
  });

  it('leaves a long upload alone while a tab is at it', async () => {
    const locks = installFakeLocks();
    try {
      const id = await queueSend('acc', { subject: 'Hello', to: [] }, { kind: 'email', args: [] });
      await claimForSending('acc', id);
      let sent = () => {};
      void navigator.locks.request('bulwark-offline-flush:acc', () => new Promise<void>((done) => { sent = done; }));
      stop = startOfflineMode();
      await vi.advanceTimersByTimeAsync(5_000);
      const { fetchPolicy } = usePolicyStore.getState();
      vi.mocked(fetchPolicy).mockClear();
      await vi.advanceTimersByTimeAsync(3 * SENDING_STALE_MS);
      expect((await readQueue('acc')).outbox[0].status).toBe('sending');
      expect(fetchPolicy).not.toHaveBeenCalled();
      sent();
      await vi.advanceTimersByTimeAsync(SENDING_STALE_MS + 1_000);
      expect((await readQueue('acc')).outbox[0].status).toBe('uncertain');
    } finally {
      locks.uninstall();
    }
  });

  it('asks nothing more once a send another tab took is through', async () => {
    stop = startOfflineMode();
    store.onEvent = onStoreEvent;
    await vi.advanceTimersByTimeAsync(10_000);
    const id = await queueSend('acc', { subject: 'Hello', to: [] }, { kind: 'email', args: [] });
    await claimForSending('acc', id);
    await vi.advanceTimersByTimeAsync(300);
    await store.area('acc', 'outbox.remove', { id });
    await vi.advanceTimersByTimeAsync(300);
    const { fetchPolicy } = usePolicyStore.getState();
    vi.mocked(fetchPolicy).mockClear();
    await vi.advanceTimersByTimeAsync(SENDING_STALE_MS + 2_000);
    expect(fetchPolicy).not.toHaveBeenCalled();
  });

  it('asks a server that was down, on an interval, and flushes when it answers', async () => {
    const fetcher = vi.fn(async (_url: string) => new Response(null, { status: 200 }));
    vi.stubGlobal('fetch', fetcher);
    try {
      stop = startOfflineMode();
      await vi.advanceTimersByTimeAsync(5_000);
      setServerDown('https://mail.example.org', true);
      await vi.advanceTimersByTimeAsync(30_000);
      expect(fetcher.mock.calls.map(([url]) => String(url))).toContain('https://mail.example.org/.well-known/jmap');
      expect(isOfflineNow('https://mail.example.org')).toBe(false);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe('old files', () => {
  it('go after a flush, once a day, not a file that\'s still recent', async () => {
    forgetOrphanCheck();
    writeEnabled(['acc']);
    const { blobId } = await holdFile('acc', new File(['x'], 'x.txt', { type: 'text/plain' }), 'x.txt');
    const client = fakeClient() as unknown as JMAPClient;
    const flush = () => flushQueue('acc', client, { notify: vi.fn(), allowed: () => true });
    await flush();
    expect(await store.area('acc', 'outbox.heldFile', { blobId })).not.toBeNull();

    const area = vi.spyOn(store, 'area');
    await flush();
    expect(area.mock.calls.some(([, name]) => name === 'outbox.dropOrphans')).toBe(false);

    const later = Date.now() + ORPHAN_FILE_AGE_MS + 1000;
    const clock = vi.spyOn(Date, 'now').mockReturnValue(later);
    try {
      await flush();
      expect(area.mock.calls.some(([, name]) => name === 'outbox.dropOrphans')).toBe(true);
      expect(await store.area('acc', 'outbox.heldFile', { blobId })).toBeNull();
    } finally {
      clock.mockRestore();
      area.mockRestore();
    }
  });
});

describe('a browser that can\'t run the store', () => {
  it('says so when the old database holds unsent mail', async () => {
    await new Promise<void>((resolve) => {
      const request = indexedDB.open('bulwark-offline', 1);
      request.onupgradeneeded = () => { request.result.createObjectStore('queue', { keyPath: 'id' }); };
      request.onsuccess = () => {
        const put = request.result.transaction('queue', 'readwrite').objectStore('queue');
        put.put({ id: 1, kind: 'patch' });
        put.put({ id: 2, kind: 'send' });
        put.transaction.oncomplete = () => { request.result.close(); resolve(); };
      };
    });
    expect(await strandedLegacyMessages()).toBe(1);
    store.isSupported = false;
    const notify = vi.fn();
    setOfflineNotifier(notify);
    stop = startOfflineMode();
    await vi.waitFor(() => expect(notify).toHaveBeenCalledWith({ kind: 'legacy-stranded' }));
    store.isSupported = true;
    await new Promise<void>((resolve) => {
      const remove = indexedDB.deleteDatabase('bulwark-offline');
      remove.onsuccess = () => resolve();
    });
    expect(await strandedLegacyMessages()).toBe(0);
  });

  it('turns the switch off in a window that refuses the private file system, and wipes nothing', async () => {
    writeEnabled(['acc']);
    Object.defineProperty(window.navigator, 'storage', { configurable: true, value: { getDirectory: async () => { throw new DOMException('The operation is insecure.', 'SecurityError'); } } });
    try {
      stop = startOfflineMode();
      await vi.waitFor(() => expect(useOfflineStore.getState().storageBlocked).toBe(true));
      expect(offlineSupported()).toBe(false);
      enforcePolicy();
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(useOfflineStore.getState().enabled).toEqual(['acc']);
    } finally {
      delete (window.navigator as { storage?: unknown }).storage;
      useOfflineStore.setState({ storageBlocked: false });
    }
  });

  it('doesn\'t retry the install where the browser refuses it', () => {
    expect(installMayPass(new DOMException('The operation is insecure.', 'SecurityError'))).toBe(false);
    expect(installMayPass(new DOMException('Handle is busy', 'NoModificationAllowedError'))).toBe(true);
  });
});

describe('the wording of an outage', () => {
  it('tells a proxy with no server behind it from a missing connection', () => {
    const gateway = Object.assign(new Error('Request failed: 502'), { name: 'GatewayError' });
    expect(isServerOutage(gateway)).toBe(true);
    expect(isServerOutage(new SendNotStartedError(gateway))).toBe(true);
    expect(isServerOutage(new SendNotStartedError(new TypeError('Failed to fetch')))).toBe(false);
    expect(isServerOutage(new TypeError('Failed to fetch'))).toBe(false);
  });
});

describe('looking up a send that may have gone', () => {
  it('waits until about 30 seconds after the last try', async () => {
    writeEnabled(['acc']);
    const id = await queueSend('acc', { subject: 'Hello', to: [] }, { kind: 'email', args: [] }, undefined, 'fixed@example.org');
    await claimForSending('acc', id);
    await updateOutboxEntry({ account: 'acc', id }, { status: 'uncertain' });
    const requestNetworkOnly = vi.fn(async () => { throw new TypeError('Failed to fetch'); });
    const client = fakeClient('https://mail.example.org', { requestNetworkOnly, resolveSendAccountId: async () => 'j1', submissionAccountFor: () => 'j1' }) as unknown as JMAPClient;
    const retryLater = vi.fn();
    await flushQueue('acc', client, { notify: vi.fn(), allowed: () => true, retryLater });
    expect(requestNetworkOnly).not.toHaveBeenCalled();
    expect(retryLater).toHaveBeenCalled();
    const later = Date.now() + LOOKUP_WAIT_MS + 1000;
    const clock = vi.spyOn(Date, 'now').mockReturnValue(later);
    try {
      await flushQueue('acc', client, { notify: vi.fn(), allowed: () => true, retryLater });
      expect(requestNetworkOnly).toHaveBeenCalled();
    } finally {
      clock.mockRestore();
    }
  });
});

describe('a send on the local copy', () => {
  it('queues, before the swap too, while the probes say the server is up', () => {
    writeEnabled(['acc']);
    stop = startOfflineMode();
    useAuthStore.setState({ client: fakeClient('https://mail.example.org', { isOfflineOnly: () => true }) as never });
    const client = useAuthStore.getState().client as never;
    expect(isOfflineNow('https://mail.example.org')).toBe(false);
    expect(getOutboxHooks()?.shouldQueue(client)).toBe(true);
    useAuthStore.setState({ client: fakeClient() as never });
    expect(getOutboxHooks()?.shouldQueue(useAuthStore.getState().client as never)).toBe(false);
  });
});

describe('12: one server down doesn’t hold another’s mail', () => {
  it('counts servers apart', () => {
    setServerDown('https://a.example.org', true);
    expect(isOfflineNow('https://a.example.org/')).toBe(true);
    expect(isOfflineNow('https://b.example.org')).toBe(false);
  });
});

describe('13: file names stay sealed', () => {
  it('keeps the name and type of a held file only in the encrypted store', async () => {
    const held = await holdFile('acc', new File(['x'], 'merger-plan.pdf', { type: 'application/pdf' }), 'merger-plan.pdf');
    expect(held.blobId).not.toMatch(/merger|pdf/);
    const db = store.dbs.get('acc')!;
    expect(db.get<{ name: string }>('SELECT name FROM upload')?.name).toBe('merger-plan.pdf');
    const everythingElse = JSON.stringify({ local: { ...localStorage }, session: { ...sessionStorage }, dbs: await indexedDB.databases() });
    expect(everythingElse).not.toMatch(/merger/);
  });
});

describe('14: the shell of another build isn’t kept under this one', () => {
  it('lists nothing when the server runs another build', async () => {
    vi.stubEnv('NEXT_PUBLIC_BUILD_ID', 'build-a');
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ buildId: 'build-b', files: ['/_next/static/x.js'] }))));
    try {
      expect(await shellFiles()).toEqual([]);
      vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ buildId: 'build-a', files: ['/_next/static/x.js'] }))));
      expect(await shellFiles()).toEqual(['/_next/static/x.js']);
    } finally {
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();
    }
  });
});

describe('15: only the plugin running the composer’s send counts', () => {
  it('matches the plugin and the identity of an open takeover', async () => {
    const seen: boolean[] = [];
    const token = beginComposeTakeover('i1');
    emailHooks.onComposeSend.register('smime', () => {
      seen.push(completesComposeTakeover('smime', 'i1'), completesComposeTakeover('other', 'i1'), completesComposeTakeover('smime', 'i2'));
      return false;
    });
    await emailHooks.onComposeSend.takeOver({} as never);
    endComposeTakeover(token);
    clearAllHooks();
    expect(seen).toEqual([true, false, false]);
    expect(completesComposeTakeover('smime', 'i1')).toBe(false);
  });
});
