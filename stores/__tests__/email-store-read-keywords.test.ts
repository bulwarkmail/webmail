import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { useEmailStore } from '@/stores/email-store';
import { useAuthStore } from '@/stores/auth-store';
import { useSettingsStore } from '@/stores/settings-store';
import { clearAllStores } from '@/lib/account-state-manager';
import { clearAllHooks, emailHooks } from '@/lib/plugin-hooks';
import { jmapError } from '@/lib/jmap/core/errors';
import { emailKeyFor, threadKeyFor } from '@/lib/thread-utils';
import { currentStoreEpoch } from '@/lib/store-epoch';
import { useToastStore } from '@/stores/toast-store';
import { undoKeywordAction } from '@/lib/email-action-toast';
import { JMAPClient } from '@/lib/jmap/client';
import { DEFAULT_SEARCH_FILTERS } from '@/lib/jmap/search-utils';
import { useMessageListTabsStore } from '@/stores/message-list-tabs-store';
import { forgetFolderLists } from '@/lib/folder-list-cache';
import { invalidateUnifiedMailboxes } from '@/stores/email/account-clients';
import type { Email, Mailbox } from '@/lib/jmap/types';
import type { IJMAPClient } from '@/lib/jmap/client-interface';

// Read state, stars, tags and keywords in the email store, and the folder and tag counters that follow them.

/** Every block starts from fresh stores, hooks and caches, as a test file of its own would. */
function freshStores() {
  vi.useRealTimers();
  useEmailStore.setState(useEmailStore.getInitialState(), true);
  useAuthStore.setState(useAuthStore.getInitialState(), true);
  useSettingsStore.setState(useSettingsStore.getInitialState(), true);
  useMessageListTabsStore.setState(useMessageListTabsStore.getInitialState(), true);
  clearAllHooks();
  forgetFolderLists();
  invalidateUnifiedMailboxes();
  localStorage.clear();
}

describe('bulk read ownership', () => {
  beforeAll(freshStores);

  function deferred<T = void>() {
    let resolve!: (value: T) => void;
    let reject!: (error: Error) => void;
    const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
    return { promise, resolve, reject };
  }
  const mail = (account: string, id: string, seen: boolean, folder = 'inbox'): Email => ({
    id, blobId: `${account}-${id}`, threadId: `t-${id}`, subject: `${account} ${id}`,
    mailboxIds: { [folder]: true }, keywords: { $seen: seen, '$label:work': true },
    receivedAt: '2026-11-13T09:00:00Z', size: 10, hasAttachment: false,
  }) as Email;
  const boxes = (unread: number): Mailbox[] => ['inbox', 'archive'].map(id => ({
    id, name: id, role: id, totalEmails: 2, totalThreads: 2, unreadEmails: unread,
    unreadThreads: unread, myRights: {},
  }) as Mailbox);
  function client(account: string) {
    return {
      getAccountId: () => `owner-${account}`,
      batchMarkAsRead: vi.fn<(...args: unknown[]) => Promise<void>>(),
      getTagCounts: vi.fn().mockResolvedValue({ work: { total: 2, unread: 0 } }),
    };
  }
  let a: ReturnType<typeof client>, b: ReturnType<typeof client>;
  const asClient = (c: ReturnType<typeof client>) => c as unknown as IJMAPClient;
  function seed(account: 'A' | 'B', seen: boolean) {
    const rows = [mail(account, 'shared', seen), mail(account, `${account.toLowerCase()}-only`, seen)];
    useAuthStore.setState({ client: asClient(account === 'A' ? a : b), activeAccountId: account });
    useEmailStore.setState({ emails: rows, selectedMailbox: 'inbox', mailboxes: boxes(seen ? 0 : 2),
      selectedEmailKeys: new Set(rows.map(e => e.id)), tagCounts: { work: { total: 2, unread: seen ? 0 : 2 } },
      isLoading: false, error: null });
    return rows;
  }
  function state() {
    const s = useEmailStore.getState();
    return { rows: s.emails, reader: s.selectedEmail, boxes: s.mailboxes, tags: s.tagCounts,
      selection: s.selectedEmailKeys, loading: s.isLoading, error: s.error };
  }
  function finish(service: ReturnType<typeof deferred<void>>, outcome: string) {
    if (outcome === 'accepted') service.resolve();
    else if (outcome === 'partial') {
      const error = jmapError('A refused a-only', { type: 'forbidden' });
      error.jmapFailedIds = ['a-only']; service.reject(error);
    } else service.reject(new TypeError('A outcome unknown'));
  }
  beforeEach(() => {
    clearAllHooks(); clearAllStores(); useEmailStore.setState(useEmailStore.getInitialState(), true);
    a = client('A'); b = client('B');
    useAuthStore.setState({ getClientForAccount: ((id: string) => id === 'A' ? asClient(a) : asClient(b)) as never });
    useSettingsStore.setState({ emailKeywords: [{ id: 'work', label: 'Work', color: 'blue' }],
      disableThreading: true, messageListOrder: [], emailsPerPage: 50 } as never);
  });
  afterEach(() => { clearAllHooks(); vi.restoreAllMocks(); });

  describe('a mark read', () => {
    const read = true;
    it.each(['accepted', 'partial', 'rejected'])("a %s completion for account A leaves account B's list alone", async outcome => {
      seed('A', !read);
      const service = deferred(); a.batchMarkAsRead.mockReturnValueOnce(service.promise);
      const running = useEmailStore.getState().batchMarkAsRead(asClient(a), read);
      clearAllStores(); const rows = seed('B', !read);
      useEmailStore.setState({ selectedEmail: rows[0], selectedEmailKeys: new Set(['b-only']),
        isLoading: true, error: 'B folder refresh failed' });
      const before = state();
      finish(service, outcome);
      // The write went out for A; losing its list does not undo it.
      expect(await running).toBe(outcome !== 'rejected');
      expect(a.batchMarkAsRead).toHaveBeenCalledExactlyOnceWith(['shared', 'a-only'], read, undefined);
      expect(state()).toEqual(before);
      expect(b.batchMarkAsRead).not.toHaveBeenCalled();
    });

    it('patches the rows of a folder opened meanwhile and keeps its selection', async () => {
      seed('A', !read);
      const service = deferred(); a.batchMarkAsRead.mockReturnValueOnce(service.promise);
      const running = useEmailStore.getState().batchMarkAsRead(asClient(a), read);
      useEmailStore.getState().selectMailbox('archive');
      const latest = [mail('A', 'shared', !read, 'archive'), mail('A', 'archive-only', !read, 'archive')];
      const selected = new Set(['archive-only']);
      useEmailStore.setState({ emails: latest, selectedEmailKeys: selected });
      service.resolve(); expect(await running).toBe(true);
      expect(useEmailStore.getState().emails).toEqual(latest.map(e => e.id === 'shared'
        ? { ...e, keywords: { ...e.keywords, $seen: read } } : e));
      expect(useEmailStore.getState().selectedEmailKeys).toBe(selected);
    });
  });

  it('sends nothing when the account changed while a plugin was asked', async () => {
    seed('A', false);
    const answer = deferred<boolean>();
    emailHooks.onBeforeEmailReadStateChange.register('test-wait', () => answer.promise);
    const running = useEmailStore.getState().batchMarkAsRead(asClient(a), true);
    clearAllStores(); seed('B', false); const before = state();
    answer.resolve(true);
    expect(await running).toBe(false);
    expect(a.batchMarkAsRead).not.toHaveBeenCalled(); expect(b.batchMarkAsRead).not.toHaveBeenCalled();
    expect(state()).toEqual(before);
  });

  it("drops tag counts that arrive after a switch to another account", async () => {
    seed('A', false);
    const counts = deferred<Record<string, { total: number; unread: number }>>();
    a.getTagCounts.mockReturnValueOnce(counts.promise);
    const running = useEmailStore.getState().fetchTagCounts(asClient(a));
    clearAllStores(); seed('B', false);
    counts.resolve({ work: { total: 99, unread: 99 } }); await running;
    expect(useEmailStore.getState().tagCounts).toEqual({ work: { total: 2, unread: 2 } });
  });
});

describe('bulk reader', () => {
  beforeAll(freshStores);

  function deferred() {
    let resolve!: () => void;
    let reject!: (error: Error) => void;
    const promise = new Promise<void>((yes, no) => { resolve = yes; reject = no; });
    return { promise, resolve, reject };
  }
  function mail(id: string, read: boolean, login?: string, owner?: string): Email {
    return { id, threadId: `thread-${id}`, blobId: `blob-${id}`, subject: id,
      mailboxIds: { inbox: true }, keywords: { '$label:work': true, ...(read ? { $seen: true } : {}) },
      receivedAt: '2026-11-12T09:00:00Z', size: 42, hasAttachment: false,
      sourceClientAccountId: login, sourceAccountId: owner } as Email;
  }
  const makeClient = () => ({ getAccountId: () => 'owner', batchMarkAsRead: vi.fn<() => Promise<void>>() });
  let client: ReturnType<typeof makeClient>;
  let otherClient: ReturnType<typeof makeClient>;
  const asClient = () => client as unknown as IJMAPClient;
  function seed(read: boolean, scoped = false) {
    const a = mail('a', !read, scoped ? 'login' : undefined, scoped ? 'owner' : undefined);
    const b = mail('b', !read, scoped ? 'login' : undefined, scoped ? 'owner' : undefined);
    const rich = { ...a, preview: 'Loaded reader', keywords: { ...a.keywords, $answered: true },
      textBody: [{ partId: '1', blobId: 'body-1', size: 16, type: 'text/plain' }], bodyValues: { '1': { value: 'Reader body', isTruncated: false } } };
    useEmailStore.setState({ emails: [a, b], isUnifiedView: scoped, unifiedRole: scoped ? 'inbox' : null,
      mailboxes: [{ id: 'inbox', name: 'Inbox', role: 'inbox', totalEmails: 2, totalThreads: 2,
        unreadEmails: read ? 2 : 0, unreadThreads: read ? 2 : 0 } as Mailbox],
      tagCounts: { work: { total: 2, unread: read ? 2 : 0 } }, selectedMailbox: 'inbox',
      threadEmailsCache: new Map([[threadKeyFor(a), [a]], [threadKeyFor(b), [b]]]),
      selectedEmailKeys: new Set([emailKeyFor(a), emailKeyFor(b)]) });
    useEmailStore.getState().selectEmail(rich);
    return { a, b, rich };
  }
  function expectCounts(unread: number) {
    expect(useEmailStore.getState().mailboxes[0]).toMatchObject({ totalEmails: 2, totalThreads: 2, unreadEmails: unread, unreadThreads: unread });
    expect(useEmailStore.getState().tagCounts).toEqual({ work: { total: 2, unread } });
  }
  beforeEach(() => {
    clearAllHooks(); useEmailStore.setState(useEmailStore.getInitialState(), true);
    client = makeClient(); otherClient = makeClient();
    useAuthStore.setState({ client: asClient(), activeAccountId: 'login',
      getClientForAccount: ((id: string) => id === 'login' ? asClient() : otherClient as unknown as IJMAPClient) as never });
    useSettingsStore.setState({ emailKeywords: [{ id: 'work', label: 'Work', color: 'blue' }] } as never);
    vi.stubGlobal('fetch', vi.fn(() => { throw new Error('No network in bulk reader regressions'); }));
  });
  afterEach(() => { expect(globalThis.fetch).not.toHaveBeenCalled(); vi.unstubAllGlobals(); clearAllHooks(); });

  for (const read of [true, false]) {
    it(`bulk read=${read} patches the current rich reader only after acceptance and keeps caches/counters`, async () => {
      const { a, b, rich } = seed(read, true);
      const service = deferred(); client.batchMarkAsRead.mockReturnValueOnce(service.promise);
      const running = useEmailStore.getState().batchMarkAsRead(asClient(), read);
      expect(useEmailStore.getState().selectedEmail).toBe(rich); expectCounts(read ? 2 : 0);
      // A fuller version of the same open message arrives before completion.
      const fuller = { ...rich, preview: 'More complete reader', bodyValues: { '1': { value: 'Latest body', isTruncated: false } } };
      useEmailStore.getState().selectEmail(fuller);
      service.resolve(); expect(await running).toBe(true);
      expect(useEmailStore.getState().selectedEmail).toEqual({ ...fuller, keywords: { ...fuller.keywords, $seen: read } });
      expectCounts(read ? 0 : 2);
      for (const row of [a, b]) expect(useEmailStore.getState().threadEmailsCache.get(threadKeyFor(row))?.[0].keywords.$seen).toBe(read);
      expect(useEmailStore.getState().selectedEmailKeys.size).toBe(0);
      expect(useEmailStore.getState().processingReadStatus.size).toBe(0);
      expect(useEmailStore.getState().error).toBeNull();
    });

    it(`leaves a refused selected reader unchanged for bulk read=${read}`, async () => {
      const { rich } = seed(read);
      const service = deferred(); client.batchMarkAsRead.mockReturnValueOnce(service.promise);
      const running = useEmailStore.getState().batchMarkAsRead(asClient(), read);
      const refused = jmapError('Refused a', { type: 'forbidden' }); refused.jmapFailedIds = ['a'];
      service.reject(refused); expect(await running).toBe(true);
      expect(useEmailStore.getState().selectedEmail).toBe(rich); expectCounts(1);
      expect(useEmailStore.getState().error).toBe('Refused a');
    });
  }

  // Which open message follows a bulk write is the same for either direction.
  describe('the open message after a bulk read', () => {
    const read = true;

    it.each(['unrelated', 'other owner', 'other login', 'unstamped namesake'])('leaves %s reader alone', async kind => {
      seed(read, true);
      const selected = kind === 'unrelated' ? mail('outside', !read, 'login', 'owner')
        : kind === 'other owner' ? mail('a', !read, 'login', 'other-owner')
          : kind === 'other login' ? mail('a', !read, 'other-login', 'owner') : mail('a', !read);
      useEmailStore.getState().selectEmail(selected);
      const service = deferred(); client.batchMarkAsRead.mockReturnValueOnce(service.promise);
      const running = useEmailStore.getState().batchMarkAsRead(asClient(), read);
      service.resolve(); await running;
      expect(useEmailStore.getState().selectedEmail).toBe(selected);
    });

    it('does not restore an old reader after another message is opened', async () => {
      seed(read);
      const service = deferred(); client.batchMarkAsRead.mockReturnValueOnce(service.promise);
      const running = useEmailStore.getState().batchMarkAsRead(asClient(), read);
      const outside = mail('outside', !read); useEmailStore.getState().selectEmail(outside);
      service.resolve(); await running;
      expect(useEmailStore.getState().selectedEmail).toBe(outside);
    });

    it.each(['same source', 'other owner', 'other login'])('targeted bulk completion checks reader source (%s)', async kind => {
      seed(read, true);
      const selected = mail('a', !read, kind === 'other login' ? 'other-login' : 'login', kind === 'other owner' ? 'other-owner' : 'owner');
      useEmailStore.getState().selectEmail(selected);
      const service = deferred(); client.batchMarkAsRead.mockReturnValueOnce(service.promise);
      const running = useEmailStore.getState().batchMarkAsRead(asClient(), read, { emailIds: ['a'], client: asClient(), accountId: 'owner' });
      service.resolve(); await running;
      if (kind === 'same source') expect(useEmailStore.getState().selectedEmail).toEqual({ ...selected, keywords: { ...selected.keywords, $seen: read } });
      else expect(useEmailStore.getState().selectedEmail).toBe(selected);
    });

    it.each(['record', 'method', 'transport'])('preserves the reader, selection and counters after complete %s refusal/rejection', async kind => {
      const { rich } = seed(true);
      const service = deferred(); client.batchMarkAsRead.mockReturnValueOnce(service.promise);
      const running = useEmailStore.getState().batchMarkAsRead(asClient(), true);
      const error = kind === 'transport' ? new TypeError('Outcome unknown') : jmapError('Refused', { type: 'forbidden' });
      if (kind === 'record') Object.assign(error, { jmapFailedIds: ['a', 'b'] });
      service.reject(error); expect(await running).toBe(false);
      expect(useEmailStore.getState().selectedEmail).toBe(rich); expectCounts(2);
      expect([...useEmailStore.getState().selectedEmailKeys]).toEqual(['a', 'b']);
      expect(useEmailStore.getState().processingReadStatus.size).toBe(0);
      expect(useEmailStore.getState().isLoading).toBe(false);
    });

    it(`targeted read does not infer an unstamped reader's client from the old passed client`, async () => {
      seed(read);
      const service = deferred(); client.batchMarkAsRead.mockReturnValueOnce(service.promise);
      const running = useEmailStore.getState().batchMarkAsRead(asClient(), read,
        { emailIds: ['a'], client: asClient(), accountId: 'owner' });
      // The current client changes without relying on an epoch change: the old
      // method argument alone cannot establish ownership of this unstamped copy.
      useAuthStore.setState({ activeAccountId: 'other-login', client: otherClient as unknown as IJMAPClient });
      const bReader = { ...mail('a', !read), subject: 'B namesake' };
      useEmailStore.getState().setEmails([bReader]); useEmailStore.getState().selectEmail(bReader);
      service.resolve(); await running;
      expect(useEmailStore.getState().selectedEmail).toBe(bReader);
    });

    it('leaves an unstamped reader alone after an account-store epoch change', async () => {
      seed(read);
      const service = deferred(); client.batchMarkAsRead.mockReturnValueOnce(service.promise);
      const running = useEmailStore.getState().batchMarkAsRead(asClient(), read);
      clearAllStores();
      useAuthStore.setState({ activeAccountId: 'other-login', client: otherClient as unknown as IJMAPClient });
      const bReader = { ...mail('a', !read), subject: 'B namesake' };
      useEmailStore.getState().setEmails([bReader]); useEmailStore.getState().selectEmail(bReader);
      service.resolve(); await running;
      expect(useEmailStore.getState().selectedEmail).toBe(bReader);
    });

    it('still synchronizes a rich accepted reader after same-account folder navigation', async () => {
      const { a, rich } = seed(read);
      const sharedRow = { ...a, mailboxIds: { inbox: true, archive: true } };
      const full = { ...rich, mailboxIds: sharedRow.mailboxIds };
      useEmailStore.getState().setEmails([sharedRow]);
      const service = deferred(); client.batchMarkAsRead.mockReturnValueOnce(service.promise);
      const epoch = currentStoreEpoch();
      const running = useEmailStore.getState().batchMarkAsRead(asClient(), read);
      useEmailStore.getState().selectMailbox('archive');
      useEmailStore.getState().setEmails([sharedRow]); useEmailStore.getState().selectEmail(full);
      expect(currentStoreEpoch()).toBe(epoch);
      service.resolve(); await running;
      expect(useEmailStore.getState().selectedEmail).toEqual({ ...full, keywords: { ...full.keywords, $seen: read } });
    });
  });
});

describe('read state', () => {
  beforeAll(freshStores);

  function deferred() {
    let resolve!: () => void;
    let reject!: (error: Error) => void;
    const promise = new Promise<void>((yes, no) => { resolve = yes; reject = no; });
    return { promise, resolve, reject };
  }
  const makeClient = (account: string) => ({ getAccountId: () => account, markAsRead: vi.fn<(...args: unknown[]) => Promise<void>>() });
  type Client = ReturnType<typeof makeClient>;
  const asClient = (client: Client) => client as unknown as IJMAPClient;
  let loginA: Client;
  let loginB: Client;

  function message(login: string, owner: string, seen?: boolean, shared = false): Email {
    return {
      id: 'same-id', threadId: 'same-thread', blobId: `${owner}-blob`, subject: owner,
      size: 42, hasAttachment: false,
      receivedAt: '2026-11-06T00:00:00Z', mailboxIds: { [shared ? `${owner}:inbox` : 'inbox']: true },
      keywords: { '$label:work': true, $flagged: true, ...(seen === undefined ? {} : { $seen: seen }) },
      sourceClientAccountId: login, sourceAccountId: owner,
    } as Email;
  }
  function folder(owner: string, seen?: boolean, shared = false): Mailbox {
    const unread = seen ? 0 : 1;
    return {
      id: shared ? `${owner}:inbox` : 'inbox', originalId: 'inbox', accountId: owner, isShared: shared,
      name: 'Inbox', role: 'inbox', totalEmails: 1, totalThreads: 1,
      unreadEmails: unread, unreadThreads: unread,
    } as Mailbox;
  }
  function seed(kind: 'logins' | 'shared', seen?: boolean) {
    const shared = kind === 'shared';
    if (shared) loginA.getAccountId = () => 'primary-account';
    const first = message('login-a', 'owner-a', seen, shared);
    const second = message(shared ? 'login-a' : 'login-b', 'owner-b', seen, shared);
    useEmailStore.setState({
      isUnifiedView: true, unifiedRole: 'inbox', emails: [first, second], selectedEmail: second,
      mailboxes: shared ? [folder('owner-a', seen, true), folder('owner-b', seen, true)] : [folder('owner-a', seen)],
      accountMailboxes: kind === 'shared' ? {} : { 'login-b': [folder('owner-b', seen)] },
      tagCounts: { work: { total: 2, unread: seen ? 0 : 2 } },
      threadEmailsCache: new Map([[threadKeyFor(first), [first]], [threadKeyFor(second), [second]]]),
    });
    return { first, second, client: kind === 'shared' ? loginA : loginB };
  }
  function pending(client: Client) {
    const request = deferred();
    client.markAsRead.mockImplementationOnce(() => request.promise);
    return request;
  }
  function act(row: Email, read: boolean) {
    return useEmailStore.getState().markAsRead(asClient(loginA), row.id, read, emailKeyFor(row));
  }
  function counts() {
    const state = useEmailStore.getState();
    return {
      folders: [...state.mailboxes, ...Object.values(state.accountMailboxes).flat()].map(m => ({
        owner: m.accountId, total: m.totalEmails, threads: m.totalThreads,
        unread: m.unreadEmails, unreadThreads: m.unreadThreads,
      })),
      tags: state.tagCounts,
    };
  }
  function expectRows(first: Email, second: Email) {
    const state = useEmailStore.getState();
    expect(state.emails).toEqual([first, second]);
    expect(state.selectedEmail).toEqual(second);
    expect(state.threadEmailsCache.get(threadKeyFor(first))).toEqual([first]);
    expect(state.threadEmailsCache.get(threadKeyFor(second))).toEqual([second]);
  }
  beforeEach(() => {
    clearAllHooks();
    useEmailStore.setState(useEmailStore.getInitialState(), true);
    loginA = makeClient('owner-a'); loginB = makeClient('owner-b');
    useAuthStore.setState({ activeAccountId: 'login-a', client: asClient(loginA) as never,
      getClientForAccount: ((id: string) => id === 'login-a' ? loginA : id === 'login-b' ? loginB : undefined) as never });
    useSettingsStore.setState({ emailKeywords: [{ id: 'work', label: 'Work', color: 'blue' }] } as never);
    vi.stubGlobal('fetch', vi.fn(() => { throw new Error('No network in read-state regressions'); }));
  });
  afterEach(() => {
    expect(globalThis.fetch).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
    clearAllHooks();
  });

  for (const kind of ['logins', 'shared'] as const) {
    describe(`same id across ${kind}`, () => {
      for (const read of [true, false]) {
        it(`cleans up a failed ${read ? 'read' : 'unread'} and retries after navigation without clearing another pending action`, async () => {
          const { first, second, client } = seed(kind, !read);
          const before = counts();
          const other = pending(loginA);
          const otherResult = act(first, read);
          const request = pending(client);
          const failed = act(second, read);
          const rejection = expect(failed).rejects.toThrow('refused');
          const firstKey = `${emailKeyFor(first)}-${read}`;
          const secondKey = `${emailKeyFor(second)}-${read}`;
          expect(useEmailStore.getState().processingReadStatus).toEqual(new Set([firstKey, secondKey]));
          // Failure arrives after navigating to a different account/folder.
          useEmailStore.getState().selectAccountMailbox('login-a', 'archive');
          request.reject(new Error('refused'));
          await rejection;
          expect(useEmailStore.getState().processingReadStatus).toEqual(new Set([firstKey]));
          expect(counts()).toEqual(before);
          // Model a loaded folder after returning; use actual selection actions.
          useEmailStore.getState().selectMailbox('inbox');
          useEmailStore.getState().setEmails([first, second]);
          useEmailStore.getState().selectEmail(second);
          const retry = pending(client);
          const retried = act(second, read);
          expect(client.markAsRead.mock.calls.filter(call => call[2] === 'owner-b')).toEqual([
            [second.id, read, 'owner-b'], [second.id, read, 'owner-b'],
          ]);
          expectRowsAfterNavigation(first, second);
          retry.resolve(); expect(await retried).toBe(true);
          expect(useEmailStore.getState().processingReadStatus).toEqual(new Set([firstKey]));
          other.resolve(); expect(await otherResult).toBe(true);
          expect(useEmailStore.getState().processingReadStatus.size).toBe(0);
          const result = useEmailStore.getState();
          expect(result.emails).toEqual([first, second].map(e => ({ ...e, keywords: { ...e.keywords, $seen: read } })));
          expect(result.selectedEmail).toEqual(result.emails[1]);
          expect(counts()).toEqual({ folders: ['owner-a', 'owner-b'].map(owner => ({
            owner, total: 1, threads: 1, unread: read ? 0 : 1, unreadThreads: read ? 0 : 1,
          })), tags: { work: { total: 2, unread: read ? 0 : 2 } } });
        });

        it(`deduplicates pending ${read ? 'read' : 'unread'}, updates the right owner exactly once, and cleans up success`, async () => {
          const { first, second, client } = seed(kind, !read);
          const before = counts();
          const request = pending(client);
          const changing = act(second, read);
          expect(await act(second, read)).toBe(true);
          expect(client.markAsRead).toHaveBeenCalledExactlyOnceWith(second.id, read, 'owner-b');
          expectRows(first, second); expect(counts()).toEqual(before);
          request.resolve(); expect(await changing).toBe(true);
          const changed = { ...second, keywords: { ...second.keywords, $seen: read } };
          expectRows(first, changed);
          expect(useEmailStore.getState().processingReadStatus.size).toBe(0);
          const expected = { folders: [
            { owner: 'owner-a', total: 1, threads: 1, unread: read ? 1 : 0, unreadThreads: read ? 1 : 0 },
            { owner: 'owner-b', total: 1, threads: 1, unread: read ? 0 : 1, unreadThreads: read ? 0 : 1 },
          ], tags: { work: { total: 2, unread: 1 } } };
          expect(counts()).toEqual(expected);
          expect(await act(changed, read)).toBe(true);
          expect(client.markAsRead).toHaveBeenCalledTimes(1); expect(counts()).toEqual(expected);
        });
      }
    });
  }

  // Navigation clears thread caches, independently of mutation cleanup.
  function expectRowsAfterNavigation(first: Email, second: Email) {
    const state = useEmailStore.getState();
    expect(state.emails).toEqual([first, second]);
    expect(state.selectedEmail).toEqual(second);
  }

  it.each([undefined, false])('already-unread $seen=%s sends no mutation and preserves counters and keywords', async seen => {
    const { first, second, client } = seed('logins', seen);
    const before = counts();
    expect(await act(second, false)).toBe(true);
    expect.soft(client.markAsRead).not.toHaveBeenCalled();
    expect.soft(counts()).toEqual(before); expectRows(first, second);
    expect(useEmailStore.getState().processingReadStatus.size).toBe(0);
  });

  it.each([undefined, false])('a genuine absent/false-to-read transition from %s updates counters once', async seen => {
    const { first, second, client } = seed('shared', seen);
    const request = pending(client); const changing = act(second, true);
    request.resolve(); expect(await changing).toBe(true);
    expectRows(first, { ...second, keywords: { ...second.keywords, $seen: true } });
    expect(counts().folders.map(m => m.unread)).toEqual([1, 0]);
    expect(counts().folders.map(m => m.unreadThreads)).toEqual([1, 0]);
    expect(counts().tags.work).toEqual({ total: 2, unread: 1 });
    expect(await act(second, true)).toBe(true);
    expect(client.markAsRead).toHaveBeenCalledTimes(1);
    expect(counts().tags.work.unread).toBe(1);
  });

  it.each([undefined, false])('post-response comparison treats current $seen=%s as already unread', async seen => {
    const { first, second, client } = seed('logins', true);
    const request = pending(client); const changing = act(second, false);
    // An independent refresh has already reflected the requested change and its
    // counters while the mutation is pending. The late success must not add again.
    const refreshed = { ...second, keywords: { ...second.keywords } };
    delete refreshed.keywords.$seen;
    if (seen !== undefined) refreshed.keywords.$seen = seen;
    useEmailStore.setState({ emails: [first, refreshed], selectedEmail: refreshed,
      accountMailboxes: { 'login-b': [folder('owner-b', seen)] },
      tagCounts: { work: { total: 2, unread: 1 } },
      threadEmailsCache: new Map([[threadKeyFor(first), [first]], [threadKeyFor(refreshed), [refreshed]]]),
    });
    const before = counts();
    request.resolve(); expect(await changing).toBe(true);
    expect(counts()).toEqual(before); expectRows(first, refreshed);
    expect(useEmailStore.getState().processingReadStatus.size).toBe(0);
  });

  it('a scoped failure preserves an actual bare-id request pending for another view of the same id', async () => {
    const { first, second, client } = seed('logins');
    const bare = pending(loginA);
    const bareResult = useEmailStore.getState().markAsRead(asClient(loginA), first.id, true).catch((error: unknown) => error);
    const scoped = pending(client); const scopedResult = act(second, true);
    const scopedRejection = expect(scopedResult).rejects.toThrow('scoped failure');
    scoped.reject(new Error('scoped failure')); await scopedRejection;
    expect(useEmailStore.getState().processingReadStatus).toEqual(new Set([`${first.id}-true`]));
    bare.reject(new Error('bare failure')); expect(await bareResult).toEqual(new Error('bare failure'));
    expect(useEmailStore.getState().processingReadStatus.size).toBe(0);
    expectRows(first, second);
  });

  it('plugin veto cleans up only its own guard without a mutation', async () => {
    const read = true;
    const { first, second, client } = seed('shared', !read);
    const other = pending(loginA); const otherResult = act(first, read);
    const before = counts();
    emailHooks.onBeforeEmailReadStateChange.register('veto', () => false);
    expect(await act(second, read)).toBe(false);
    expect(client.markAsRead).toHaveBeenCalledExactlyOnceWith(first.id, read, 'owner-a');
    expect(useEmailStore.getState().processingReadStatus).toEqual(new Set([`${emailKeyFor(first)}-${read}`]));
    expectRows(first, second); expect(counts()).toEqual(before);
    other.resolve(); await otherResult;
    expect(useEmailStore.getState().processingReadStatus.size).toBe(0);
  });
});

describe('keyword completion owner', () => {
  beforeAll(freshStores);

  const mail = (owner: string, seen: boolean) => ({
    id: 'same', blobId: `${owner}-body`, subject: `${owner} message`,
    keywords: { $seen: seen, '$label:work': true, $flagged: true }, mailboxIds: { inbox: true },
    bodyValues: { body: { value: `${owner} body` } },
  }) as unknown as Email;
  const folder = (id: string, unread: number) => ({
    id, name: id, totalEmails: 12, totalThreads: 12, unreadEmails: unread, unreadThreads: unread,
  }) as Mailbox;
  function deferred() {
    let resolve!: () => void;
    const promise = new Promise<void>(yes => { resolve = yes; });
    return { promise, resolve };
  }
  function client(owner: string) {
    return { getAccountId: () => owner, batchUpdateKeywords: vi.fn().mockResolvedValue(undefined) } as unknown as IJMAPClient;
  }
  const snapshot = () => {
    const state = useEmailStore.getState();
    return JSON.parse(JSON.stringify({ keywords: state.emails.map(e => e.keywords), reader: state.selectedEmail,
      folders: state.mailboxes, tags: state.tagCounts, error: state.error }));
  };
  beforeEach(() => {
    useEmailStore.setState(useEmailStore.getInitialState(), true);
    useSettingsStore.setState({ emailKeywords: [{ id: 'work', label: 'Work', color: 'blue' }] } as never);
    useToastStore.setState({ toasts: [] });
    vi.stubGlobal('fetch', vi.fn(() => { throw new Error('Unexpected network'); }));
  });
  afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

  it('keeps B unchanged after A keyword Undo confirms', async () => {
    const restoredRead = true;
    const ca = client('owner-a'), cb = client('owner-b');
    const serverA = mail('A', !restoredRead), serverB = mail('B', !restoredRead);
    const pending = deferred();
    vi.mocked(ca.batchUpdateKeywords).mockImplementation(() => pending.promise.then(() => {
      serverA.keywords.$seen = restoredRead;
    }));
    useAuthStore.setState({ client: ca, activeAccountId: 'login-a',
      getClientForAccount: ((id: string) => id === 'login-a' ? ca : cb) as never });
    useEmailStore.setState({ emails: [serverA], selectedEmail: serverA, selectedMailbox: 'inbox',
      mailboxes: [folder('inbox', 3)], tagCounts: { work: { total: 12, unread: 3 } } });
    expect(emailKeyFor(serverA)).toBe('same');
    const undo = undoKeywordAction(useEmailStore.getState, ca, [{ id: 'same', key: 'same', changes: { $seen: restoredRead } }],
      { undo: 'Undo', done: 'Done', failed: 'Failed', undone: 'Undone' });
    undo!.onClick();
    expect(ca.batchUpdateKeywords).toHaveBeenCalledWith(['same'], { 'keywords/$seen': restoredRead ? true : null }, undefined);
    const epoch = currentStoreEpoch();
    // The real account-switch lifecycle clears account-scoped state and advances
    // its epoch before the next login's unstamped rows are restored/loaded.
    clearAllStores();
    useAuthStore.setState({ client: cb, activeAccountId: 'login-b' });
    useEmailStore.setState({ emails: [serverB], selectedEmail: { ...serverB }, selectedMailbox: 'inbox',
      mailboxes: [folder('inbox', restoredRead ? 4 : 3)], tagCounts: { work: { total: 12, unread: restoredRead ? 4 : 3 } } });
    expect(currentStoreEpoch()).not.toBe(epoch);
    expect(emailKeyFor(serverB)).toBe('same');
    const before = snapshot();
    pending.resolve();
    await vi.waitFor(() => expect(useToastStore.getState().toasts.at(-1)?.title).toBe('Undone'));
    expect(serverA.keywords.$seen).toBe(restoredRead);
    expect(cb.batchUpdateKeywords).not.toHaveBeenCalled();
    const after = snapshot();
    expect(after).toEqual(before);
  });

  it('keeps confirmed same-account restoration after folder navigation and matches a reader outside the list', async () => {
    const ca = client('owner-a'); const pending = deferred();
    vi.mocked(ca.batchUpdateKeywords).mockReturnValue(pending.promise);
    useAuthStore.setState({ client: ca, activeAccountId: 'login-a', getClientForAccount: (() => ca) as never });
    useEmailStore.setState({ emails: [mail('A', true)], selectedMailbox: 'inbox',
      mailboxes: [folder('inbox', 3), folder('archive', 4)], tagCounts: { work: { total: 12, unread: 3 } } });
    const restore = useEmailStore.getState().patchEmailKeywords(ca, 'same', { $seen: false }, 'same');
    const epoch = currentStoreEpoch();
    useEmailStore.getState().selectMailbox('archive');
    useEmailStore.setState({ emails: [], selectedEmail: { ...mail('A', true), mailboxIds: { archive: true } } });
    expect(currentStoreEpoch()).toBe(epoch);
    pending.resolve(); expect(await restore).toBe(true);
    expect(useEmailStore.getState().mailboxes.map(m => m.unreadEmails)).toEqual([3, 5]);
    expect(useEmailStore.getState().mailboxes.map(m => m.unreadThreads)).toEqual([3, 5]);
    expect(!!useEmailStore.getState().selectedEmail?.keywords.$seen).toBe(false);
    expect(useEmailStore.getState().selectedEmail?.bodyValues?.body?.value).toBe('A body');
  });
});

describe('keyword counters', () => {
  beforeAll(freshStores);

  const initial = useEmailStore.getInitialState();
  const folder = (id: string, unread = 2, extra: Partial<Mailbox> = {}) => ({
    id, name: id, totalEmails: 9, totalThreads: 8, unreadEmails: unread, unreadThreads: unread, ...extra,
  }) as Mailbox;
  const mail = (id = 'same', extra: Partial<Email> = {}) => ({
    id, keywords: { $seen: true, '$label:work': true }, mailboxIds: { inbox: true }, ...extra,
  }) as Email;
  let client: IJMAPClient;
  const deferred = () => {
    let resolve!: () => void;
    let reject!: (reason: Error) => void;
    const promise = new Promise<void>((yes, no) => { resolve = yes; reject = no; });
    return { promise, resolve, reject };
  };
  const counts = () => ({ mailboxes: useEmailStore.getState().mailboxes, accountMailboxes: useEmailStore.getState().accountMailboxes });
  const expectCount = (box: Mailbox, unread: number) => expect(box).toMatchObject({
    totalEmails: 9, totalThreads: 8, unreadEmails: unread, unreadThreads: unread,
  });

  beforeEach(() => {
    client = { getAccountId: () => 'owner-a', batchUpdateKeywords: vi.fn().mockResolvedValue(undefined) } as unknown as IJMAPClient;
    useAuthStore.setState({ client, activeAccountId: 'login-a', getClientForAccount: (() => client) as never });
    useEmailStore.setState(initial, true);
    useEmailStore.setState({ emails: [mail()], mailboxes: [folder('inbox')], selectedMailbox: 'inbox' });
    useSettingsStore.setState({ emailKeywords: [{ id: 'work', label: 'Work', color: 'blue' }] } as never);
    useEmailStore.setState({ tagCounts: { work: { total: 9, unread: 2 } } });
    useToastStore.setState({ toasts: [] });
    vi.stubGlobal('fetch', vi.fn(() => { throw new Error('Unexpected network'); }));
  });
  afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

  it('uses the keyed message and its folders in accountMailboxes, leaving active namesakes alone', () => {
    const own = mail('same', { sourceClientAccountId: 'login-a', sourceAccountId: 'owner-a' });
    const other = mail('same', { sourceClientAccountId: 'login-b', sourceAccountId: 'owner-b', mailboxIds: { inbox: true, archive: true } });
    useEmailStore.setState({
      emails: [own, other], selectedEmail: own,
      accountMailboxes: { 'login-b': [folder('inbox', 4), folder('archive', 3), folder('elsewhere', 7)] },
    });
    const before = counts();
    const restore = () => useEmailStore.getState().setEmailKeywordsLocal('same', { ...other.keywords, $seen: false }, emailKeyFor(other));
    restore();
    expect(useEmailStore.getState().mailboxes).toBe(before.mailboxes);
    expectCount(useEmailStore.getState().accountMailboxes['login-b'][0], 5);
    expectCount(useEmailStore.getState().accountMailboxes['login-b'][1], 4);
    expectCount(useEmailStore.getState().accountMailboxes['login-b'][2], 7);
    expect(useEmailStore.getState().selectedEmail).toBe(own);
    expect(useEmailStore.getState().emails[0]).toBe(own);
    // A repeated confirmed state must not apply another delta.
    const after = counts(); restore(); expect(counts()).toEqual(after);
  });

  it('keeps a shared owner separate from the reaching login and another shared namesake', () => {
    const target = mail('same', { sourceClientAccountId: 'login-a', sourceAccountId: 'shared-x', mailboxIds: { 'shared-x:inbox': true } });
    const namesake = mail('same', { sourceClientAccountId: 'login-a', sourceAccountId: 'shared-y', mailboxIds: { 'shared-y:inbox': true } });
    useEmailStore.setState({ emails: [namesake, target], selectedEmail: namesake, mailboxes: [
      folder('inbox'), folder('shared-x:inbox', 4, { isShared: true, accountId: 'shared-x', originalId: 'inbox' }),
      folder('shared-y:inbox', 5, { isShared: true, accountId: 'shared-y', originalId: 'inbox' }),
    ] });
    useEmailStore.getState().setEmailKeywordsLocal('same', { ...target.keywords, $seen: false }, emailKeyFor(target));
    const boxes = useEmailStore.getState().mailboxes;
    expectCount(boxes[0], 2); expectCount(boxes[1], 5); expectCount(boxes[2], 5);
    expect(useEmailStore.getState().selectedEmail).toBe(namesake);
  });

  it('uses a matching reader when the message is not listed', () => {
    const reader = mail('reader', { mailboxIds: { archive: true } });
    useEmailStore.setState({ emails: [], selectedEmail: reader, mailboxes: [folder('inbox'), folder('archive', 4)] });
    useEmailStore.getState().setEmailKeywordsLocal('reader', { ...reader.keywords, $seen: false }, 'reader');
    expectCount(useEmailStore.getState().mailboxes[0], 2);
    expectCount(useEmailStore.getState().mailboxes[1], 5);
    expect(useEmailStore.getState().selectedEmail?.keywords.$seen).toBe(false);
  });

  it('routes an unstamped row of the viewed login to that login’s cached folders', () => {
    useEmailStore.setState({ viewingAccountId: 'login-b', accountMailboxes: { 'login-b': [folder('inbox', 4)] } });
    useEmailStore.getState().setEmailKeywordsLocal('same', { $seen: false }, 'same');
    expectCount(useEmailStore.getState().mailboxes[0], 2);
    expectCount(useEmailStore.getState().accountMailboxes['login-b'][0], 5);
  });

  it('does not infer a missing message’s read state or membership from an unrelated reader', () => {
    useEmailStore.setState({ emails: [], selectedEmail: mail('unrelated') });
    const before = counts(); const tags = useEmailStore.getState().tagCounts;
    useEmailStore.getState().setEmailKeywordsLocal('missing', { $seen: false, '$label:work': true }, 'missing');
    expect(counts()).toEqual(before);
    expect(useEmailStore.getState().tagCounts).toEqual(tags);
    expect(useEmailStore.getState().selectedEmail?.id).toBe('unrelated');
  });

  it('adjusts only confirmed restorations when the server refuses one', async () => {
    const refused = ['a'];
    const pending = { a: deferred(), b: deferred() };
    vi.mocked(client.batchUpdateKeywords).mockImplementation(ids => pending[ids[0] as 'a' | 'b'].promise);
    useEmailStore.setState({ emails: [mail('a'), mail('b')], selectedEmail: mail('a') });
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    const undo = undoKeywordAction(useEmailStore.getState, client, ['a', 'b'].map(id => ({ id, key: id, changes: { $seen: false } })),
      { undo: 'Undo', done: 'Done', failed: 'Failed', undone: 'Undone' });
    undo!.onClick();
    expectCount(useEmailStore.getState().mailboxes[0], 2);
    for (const id of ['a', 'b'] as const) {
      if (refused.includes(id)) pending[id].reject(new Error('Synthetic refusal'));
      else pending[id].resolve();
    }
    await vi.waitFor(() => expect(useToastStore.getState().toasts.at(-1)?.title).toBe('Failed'));
    const succeeded = 2 - refused.length;
    expectCount(useEmailStore.getState().mailboxes[0], 2 + succeeded);
    expect(useEmailStore.getState().tagCounts.work.unread).toBe(2 + succeeded);
    for (const row of useEmailStore.getState().emails) expect(!!row.keywords.$seen).toBe(refused.includes(row.id));
    expect(consoleError).toHaveBeenCalledTimes(1);
    expect(client.batchUpdateKeywords).toHaveBeenCalledWith(['a'], { 'keywords/$seen': null }, undefined);
    expect(client.batchUpdateKeywords).toHaveBeenCalledWith(['b'], { 'keywords/$seen': null }, undefined);
  });
});

describe('mark read on reply', () => {
  beforeAll(freshStores);

  // #1756: with "Mark as read: Never", a message replied to or forwarded kept
  // $answered / $forwarded but stayed unread. "Mark as read after replying or
  // forwarding" (on by default) sets $seen in the same Email/set, and the list row
  // and the folder's unread count follow.

  function mailbox(id: string, role: string, unread: number): Mailbox {
    return { id, originalId: id, name: id, role, accountId: 'acc', isShared: false, sortOrder: 0, totalEmails: 5, unreadEmails: unread, totalThreads: 5, unreadThreads: unread, isSubscribed: true } as Mailbox;
  }

  function makeClient() {
    return {
      getAccountId: () => 'acc',
      getThread: vi.fn().mockResolvedValue(null),
      setKeyword: vi.fn().mockResolvedValue(undefined),
      batchUpdateKeywords: vi.fn().mockResolvedValue(undefined),
    } as unknown as IJMAPClient & { setKeyword: ReturnType<typeof vi.fn>; batchUpdateKeywords: ReturnType<typeof vi.fn> };
  }

  const unreadRow = {
    id: 'm1', threadId: 't1', subject: 'Hi', receivedAt: '2026-11-17T10:00:00Z',
    keywords: {}, mailboxIds: { inbox: true },
  } as unknown as Email;

  describe('marking a replied or forwarded message read (#1756)', () => {
    const originalAuth = useAuthStore.getState();
    const originalSettings = useSettingsStore.getState();
    const originalEmail = useEmailStore.getState();
    let client: ReturnType<typeof makeClient>;

    beforeEach(() => {
      client = makeClient();
      useAuthStore.setState({ activeAccountId: 'login-a', client: client as never } as never);
      useSettingsStore.setState({ markReadOnReply: true, markAsReadDelay: -1 } as never);
      useEmailStore.setState({
        isUnifiedView: false, viewingAccountId: null, selectedMailbox: 'inbox',
        mailboxes: [mailbox('inbox', 'inbox', 3)],
        accountMailboxes: {},
        emails: [unreadRow], selectedEmail: null, selectedEmailKeys: new Set(),
        processingReadStatus: new Set(),
        threadEmailsCache: new Map(), expandedThreadIds: new Set(),
      } as never);
    });

    afterEach(() => {
      vi.restoreAllMocks();
      useAuthStore.setState(originalAuth, true);
      useSettingsStore.setState(originalSettings, true);
      useEmailStore.setState(originalEmail, true);
    });

    it.each(['$answered', '$forwarded'])('sets %s and $seen in one Email/set and counts the message read', async (keyword) => {
      await useEmailStore.getState().markEmailKeyword(client, 'm1', keyword);

      expect(client.setKeyword).not.toHaveBeenCalled();
      expect(client.batchUpdateKeywords).toHaveBeenCalledTimes(1);
      expect(client.batchUpdateKeywords).toHaveBeenCalledWith(['m1'], { [`keywords/${keyword}`]: true, 'keywords/$seen': true }, 'acc');

      const state = useEmailStore.getState();
      expect(state.emails[0].keywords).toEqual({ [keyword]: true, $seen: true });
      expect(state.mailboxes[0].unreadEmails).toBe(2);
    });

    it('still marks a message replied whose id another account listed shares, without touching the rows', async () => {
      const namesake = { ...unreadRow, sourceClientAccountId: 'login-b', sourceAccountId: 'other' } as Email;
      useEmailStore.setState({ emails: [unreadRow, namesake] });

      await useEmailStore.getState().markEmailKeyword(client, 'm1', '$answered');

      expect(client.batchUpdateKeywords).toHaveBeenCalledTimes(1);
      expect(client.batchUpdateKeywords.mock.calls[0].slice(0, 2)).toEqual([['m1'], { 'keywords/$answered': true, 'keywords/$seen': true }]);
      expect(client.getThread).not.toHaveBeenCalled();
      expect(useEmailStore.getState().emails.map((row) => row.keywords)).toEqual([{}, {}]);
    });

    it('leaves the message unread when the setting is off', async () => {
      useSettingsStore.setState({ markReadOnReply: false } as never);
      const earlier = { ...unreadRow, id: 'older', receivedAt: '2026-11-17T09:00:00Z' };
      useEmailStore.setState({ emails: [unreadRow, earlier] });

      await useEmailStore.getState().markEmailKeyword(client, 'm1', '$answered');

      expect(client.batchUpdateKeywords).not.toHaveBeenCalled();
      expect(client.getThread).not.toHaveBeenCalled();
      expect(client.setKeyword).toHaveBeenCalledExactlyOnceWith('m1', '$answered', undefined);
      const state = useEmailStore.getState();
      expect(state.emails.map(row => row.keywords)).toEqual([{}, {}]);
      expect(state.mailboxes[0].unreadEmails).toBe(3);
    });

    it('does not read a message for a sent read receipt', async () => {
      await useEmailStore.getState().markEmailKeyword(client, 'm1', '$mdnsent');

      expect(client.batchUpdateKeywords).not.toHaveBeenCalled();
      expect(client.setKeyword).toHaveBeenCalledWith('m1', '$mdnsent', undefined);
      expect(useEmailStore.getState().mailboxes[0].unreadEmails).toBe(3);
    });

    it('does not count an already read message again', async () => {
      useEmailStore.setState({ emails: [{ ...unreadRow, keywords: { $seen: true } }] } as never);

      await useEmailStore.getState().markEmailKeyword(client, 'm1', '$answered');

      expect(useEmailStore.getState().mailboxes[0].unreadEmails).toBe(3);
      expect(useEmailStore.getState().emails[0].keywords).toEqual({ $seen: true, $answered: true });
    });

    it('sets $answered and reads the earlier conversation messages in one Email/set on the owning account (#2005)', async () => {
      const keyword = '$answered';
      const owner = new JMAPClient('https://owner.example.test', 'owner@example.test', 'pass');
      Object.assign(owner, { apiUrl: 'https://owner.example.test/api', accountId: 'acc' });
      const source = { clientAccountId: 'login-b', accountId: 'shared' };
      const stamp = { sourceClientAccountId: 'login-b', sourceAccountId: 'shared' };
      const namesake = { ...unreadRow, sourceClientAccountId: 'login-a', sourceAccountId: 'acc' };
      const answered = { ...unreadRow, mailboxIds: { 'shared:inbox': true } };
      const older = { ...answered, id: 'older', receivedAt: '2026-11-17T09:00:00Z' };
      const sameTime = { ...answered, id: 'same-time' };
      const newer = { ...answered, id: 'newer', receivedAt: '2026-11-17T11:00:00Z' };
      const trash = { ...older, id: 'deleted', mailboxIds: { 'shared:inbox': true, 'shared:removed': true } };
      const spam = { ...older, id: 'spam', mailboxIds: { 'shared:held': true } };
      const alreadyRead = { ...older, id: 'read', keywords: { $seen: true } };
      const unrelated = { ...older, id: 'unrelated', threadId: 'elsewhere' };
      const thread = [answered, older, sameTime, newer, trash, spam, alreadyRead];
      const ownerFolders = [mailbox('inbox', 'inbox', 5), mailbox('removed', 'trash', 1), mailbox('held', 'junk', 1)]
        .map((folder) => ({ ...folder, id: `shared:${folder.id}`, accountId: 'shared', isShared: true }));
      useAuthStore.setState({ getClientForAccount: (login) => login === 'login-b' ? owner : undefined });
      useEmailStore.setState({
        isUnifiedView: true,
        emails: [namesake, { ...older, ...stamp }, { ...answered, ...stamp }, { ...newer, ...stamp }],
        accountMailboxes: { 'login-b': ownerFolders },
        threadEmailsCache: new Map([
          ['login-b/shared:t1', thread.map((row) => ({ ...row, ...stamp }))],
          ['login-a/acc:t1', [namesake]],
        ]),
      });
      const getThread = vi.spyOn(owner, 'getThread').mockResolvedValue({ id: 't1', emailIds: thread.map((row) => row.id) });
      const getSomeEmails = vi.spyOn(owner, 'getSomeEmails').mockResolvedValue([...thread.slice(1), unrelated]);
      const calls: unknown[] = [];
      vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url, init) => {
        const { methodCalls } = JSON.parse(String(init?.body));
        calls.push(...methodCalls);
        return new Response(JSON.stringify({ methodResponses: [['Email/set', { updated: {} }, '0']] }));
      });

      await useEmailStore.getState().markEmailKeyword(client, 'm1', keyword, source);

      expect(calls).toEqual([['Email/set', { accountId: 'shared', update: {
        m1: { [`keywords/${keyword}`]: true, 'keywords/$seen': true },
        older: { 'keywords/$seen': true },
        'same-time': { 'keywords/$seen': true },
      } }, '0']]);
      expect(getThread).toHaveBeenCalledExactlyOnceWith('t1', 'shared');
      expect(getSomeEmails).toHaveBeenCalledExactlyOnceWith(thread.slice(1).map((row) => row.id), 'shared');
      expect(client.batchUpdateKeywords).not.toHaveBeenCalled();
      const state = useEmailStore.getState();
      expect(state.emails.map((row) => Boolean(row.keywords.$seen))).toEqual([false, true, true, false]);
      expect(state.mailboxes[0].unreadEmails).toBe(3);
      expect(state.accountMailboxes['login-b'].map((folder) => folder.unreadEmails)).toEqual([2, 1, 1]);
      expect(state.threadEmailsCache.get('login-a/acc:t1')?.[0].keywords).toEqual({});
      expect(state.threadEmailsCache.get('login-b/shared:t1')?.map((row) => row.keywords)).toEqual([
        { [keyword]: true, $seen: true }, { $seen: true }, { $seen: true }, {}, {}, {}, { $seen: true },
      ]);
    });
  });
});

describe('mdnsent clears unconfirmed', () => {
  beforeAll(freshStores);

  // markEmailKeyword's `clear`: keywords taken off in the write that sets one.
  describe('setting a keyword and clearing others', () => {
    const client = {
      getAccountId: () => 'acc',
      setKeyword: vi.fn().mockResolvedValue(undefined),
      batchUpdateKeywords: vi.fn().mockResolvedValue(undefined),
    } as unknown as IJMAPClient & { setKeyword: ReturnType<typeof vi.fn>; batchUpdateKeywords: ReturnType<typeof vi.fn> };

    beforeEach(() => {
      vi.clearAllMocks();
      useAuthStore.setState({ activeAccountId: 'login-a', client: client as never } as never);
      useEmailStore.setState({ emails: [], selectedEmail: null, isUnifiedView: false, viewingAccountId: null } as never);
    });

    it('goes out as one write', async () => {
      await useEmailStore.getState().markEmailKeyword(client, 'm1', '$mdnsent', undefined, ['$bulwark-mdn-unconfirmed']);
      expect(client.setKeyword).not.toHaveBeenCalled();
      expect(client.batchUpdateKeywords).toHaveBeenCalledTimes(1);
      expect(client.batchUpdateKeywords).toHaveBeenCalledWith(
        ['m1'], { 'keywords/$mdnsent': true, 'keywords/$bulwark-mdn-unconfirmed': null }, undefined,
      );
    });
  });
});

describe('tag counts', () => {
  beforeAll(freshStores);

  // Sidebar tag badges render from `tagCounts`, which is fetched from the server
  // (`fetchTagCounts` -> `client.getTagCounts`) rather than derived from
  // `state.emails`. Read/unread mutations therefore have to keep it in step the
  // same way they keep `mailboxes[].unreadEmails` in step, or the tag unread
  // count (and the bold tag name) stays stale until a full page reload.

  function makeMailbox(overrides: Partial<Mailbox> = {}): Mailbox {
    return {
      id: 'inbox',
      name: 'Inbox',
      role: 'inbox',
      sortOrder: 0,
      totalEmails: 10,
      unreadEmails: 5,
      totalThreads: 10,
      unreadThreads: 5,
      myRights: {
        mayReadItems: true,
        mayAddItems: true,
        mayRemoveItems: true,
        maySetSeen: true,
        maySetKeywords: true,
        mayCreateChild: true,
        mayRename: true,
        mayDelete: true,
        maySubmit: true,
      },
      isSubscribed: true,
      isShared: false,
      ...overrides,
    };
  }

  function makeEmail(overrides: Partial<Email> = {}): Email {
    return {
      id: 'email-1',
      threadId: 'thread-1',
      subject: 'Hi',
      receivedAt: new Date().toISOString(),
      keywords: {},
      mailboxIds: { inbox: true },
      ...overrides,
    } as Email;
  }

  function makeClient() {
    return {
      markAsRead: vi.fn().mockResolvedValue(undefined),
      batchMarkAsRead: vi.fn().mockResolvedValue(undefined),
      markMailboxAsRead: vi.fn().mockResolvedValue(3),
      getTagCounts: vi.fn().mockResolvedValue({}),
      getAccountId: vi.fn().mockReturnValue('account-a'),
    } as unknown as IJMAPClient;
  }

  describe('email-store tag counts stay in step with read state', () => {
    let client: IJMAPClient;

    beforeEach(() => {
      client = makeClient();

      useAuthStore.setState({
        activeAccountId: 'account-a',
        getClientForAccount: (() => client) as never,
      } as never);

      useSettingsStore.setState({
        emailKeywords: [
          { id: 'ingsel', label: 'Ingsel', color: 'red' },
          { id: 'work', label: 'Work', color: 'blue' },
        ],
      } as never);

      useEmailStore.setState({
        isUnifiedView: false,
        viewingAccountId: null,
        selectedMailbox: 'inbox',
        mailboxes: [makeMailbox()],
        accountMailboxes: {},
        emails: [],
        selectedEmail: null,
        selectedEmailKeys: new Set(),
        processingReadStatus: new Set(),
        threadEmailsCache: new Map(),
        tagCounts: {
          ingsel: { total: 1658, unread: 47 },
          work: { total: 200, unread: 9 },
        },
      } as never);
    });

    it('decrements only the matching tag when a tagged email is marked read', async () => {
      useEmailStore.setState({
        emails: [makeEmail({ keywords: { '$label:ingsel': true } })],
      } as never);

      await useEmailStore.getState().markAsRead(client, 'email-1', true);

      expect(useEmailStore.getState().tagCounts).toEqual({
        ingsel: { total: 1658, unread: 46 },
        work: { total: 200, unread: 9 },
      });
    });

    it('increments the tag again when the email is marked unread', async () => {
      useEmailStore.setState({
        emails: [makeEmail({ keywords: { '$label:ingsel': true, $seen: true } })],
      } as never);

      await useEmailStore.getState().markAsRead(client, 'email-1', false);

      expect(useEmailStore.getState().tagCounts.ingsel).toEqual({ total: 1658, unread: 48 });
    });

    it('updates both tags when an email carries two tags', async () => {
      useEmailStore.setState({
        emails: [makeEmail({ keywords: { '$label:ingsel': true, '$label:work': true } })],
      } as never);

      await useEmailStore.getState().markAsRead(client, 'email-1', true);

      expect(useEmailStore.getState().tagCounts).toEqual({
        ingsel: { total: 1658, unread: 46 },
        work: { total: 200, unread: 8 },
      });
    });

    it('leaves tag counts alone for an untagged email', async () => {
      useEmailStore.setState({ emails: [makeEmail({ keywords: {} })] } as never);

      await useEmailStore.getState().markAsRead(client, 'email-1', true);

      expect(useEmailStore.getState().tagCounts).toEqual({
        ingsel: { total: 1658, unread: 47 },
        work: { total: 200, unread: 9 },
      });
    });

    it('does not double-decrement when an already-read email is marked read', async () => {
      useEmailStore.setState({
        emails: [makeEmail({ keywords: { '$label:ingsel': true, $seen: true } })],
      } as never);

      await useEmailStore.getState().markAsRead(client, 'email-1', true);

      expect(useEmailStore.getState().tagCounts.ingsel).toEqual({ total: 1658, unread: 47 });
    });

    it('never drives a tag unread count negative', async () => {
      useEmailStore.setState({
        emails: [makeEmail({ keywords: { '$label:ingsel': true } })],
        tagCounts: { ingsel: { total: 3, unread: 0 } },
      } as never);

      await useEmailStore.getState().markAsRead(client, 'email-1', true);

      expect(useEmailStore.getState().tagCounts.ingsel).toEqual({ total: 3, unread: 0 });
    });

    describe('batchMarkAsRead', () => {
      it('applies the delta once per tag per changed email', async () => {
        useEmailStore.setState({
          emails: [
            makeEmail({ id: 'e1', keywords: { '$label:ingsel': true } }),
            makeEmail({ id: 'e2', keywords: { '$label:ingsel': true, '$label:work': true } }),
            // Already read: must not contribute a delta.
            makeEmail({ id: 'e3', keywords: { '$label:work': true, $seen: true } }),
            // Untagged: must not contribute a delta.
            makeEmail({ id: 'e4', keywords: {} }),
          ],
          selectedEmailKeys: new Set(['e1', 'e2', 'e3', 'e4']),
        } as never);

        await useEmailStore.getState().batchMarkAsRead(client, true);

        expect(useEmailStore.getState().tagCounts).toEqual({
          ingsel: { total: 1658, unread: 45 },
          work: { total: 200, unread: 8 },
        });
      });
    });

    describe('markMailboxAsRead', () => {
      it.each([false, true])('refreshes after a partial mark-read only in the same view (switched %s)', async switched => {
        const { fetchMailboxes, fetchEmails, fetchTagCounts } = useEmailStore.getState();
        const reload = { fetchMailboxes: vi.fn(), fetchEmails: vi.fn(), fetchTagCounts: vi.fn() };
        useEmailStore.setState({ ...reload, selectedMailbox: 'inbox', error: null });
        vi.mocked(client.markMailboxAsRead).mockImplementationOnce(async () => {
          if (switched) useEmailStore.setState({ selectedMailbox: 'other' });
          throw new Error('second page refused');
        });
        try {
          await expect(useEmailStore.getState().markMailboxAsRead(client, 'inbox')).rejects.toThrow('second page refused');
          for (const refresh of Object.values(reload)) expect(refresh).toHaveBeenCalledTimes(switched ? 0 : 1);
          expect(useEmailStore.getState().error).toBe(switched ? null : 'second page refused');
        } finally {
          useEmailStore.setState({ fetchMailboxes, fetchEmails, fetchTagCounts });
        }
      });

      // A tag view, the unified inbox or a search shows the folder's messages
      // too: it has to follow the pages that were written.
      it('refreshes the view on screen when it is not the folder itself', async () => {
        const { fetchMailboxes, fetchEmails, fetchTagCounts, refreshCurrentMailbox } = useEmailStore.getState();
        const reload = { fetchMailboxes: vi.fn(), fetchEmails: vi.fn(), fetchTagCounts: vi.fn(), refreshCurrentMailbox: vi.fn() };
        useEmailStore.setState({ ...reload, selectedMailbox: 'inbox', selectedKeyword: 'work', error: null });
        vi.mocked(client.markMailboxAsRead).mockRejectedValueOnce(new Error('second page refused'));
        try {
          await expect(useEmailStore.getState().markMailboxAsRead(client, 'inbox')).rejects.toThrow('second page refused');
          expect(reload.refreshCurrentMailbox).toHaveBeenCalledTimes(1);
          expect(reload.fetchEmails).not.toHaveBeenCalled();
        } finally {
          useEmailStore.setState({ fetchMailboxes, fetchEmails, fetchTagCounts, refreshCurrentMailbox, selectedKeyword: null });
        }
      });

      it('tells read-state plugins about the messages that were marked before the failure', async () => {
        const { fetchMailboxes, fetchEmails, fetchTagCounts } = useEmailStore.getState();
        useEmailStore.setState({ fetchMailboxes: vi.fn(), fetchEmails: vi.fn(), fetchTagCounts: vi.fn(), selectedMailbox: 'inbox' });
        const told = vi.fn();
        emailHooks.onEmailReadStateChange.register('reader', told);
        Object.assign(client, {
          queryEmailFields: vi.fn().mockResolvedValue([{ id: 'a' }, { id: 'b' }, { id: 'c' }]),
          batchMarkAsRead: vi.fn().mockRejectedValue(Object.assign(new Error('second page refused'), { jmapFailedIds: ['c'] })),
        });
        try {
          await expect(useEmailStore.getState().markMailboxAsRead(client, 'inbox')).rejects.toThrow('second page refused');
          await vi.waitFor(() => expect(told).toHaveBeenCalledWith({ emailIds: ['a', 'b'], read: true }));
        } finally {
          clearAllHooks();
          useEmailStore.setState({ fetchMailboxes, fetchEmails, fetchTagCounts });
        }
      });

      it('refetches tag counts from the server rather than applying a local delta', async () => {
        (client.getTagCounts as ReturnType<typeof vi.fn>).mockResolvedValue({
          ingsel: { total: 1658, unread: 0 },
          work: { total: 200, unread: 4 },
        });

        useEmailStore.setState({
          emails: [makeEmail({ keywords: { '$label:ingsel': true } })],
        } as never);

        const count = await useEmailStore.getState().markMailboxAsRead(client, 'inbox');
        expect(count).toBe(3);

        // The server bulk-marks emails that are not in `state.emails`, so a local
        // delta would under-count: it has to refetch.
        expect(client.getTagCounts).toHaveBeenCalledWith(['ingsel', 'work'], undefined, []);

        await vi.waitFor(() => {
          expect(useEmailStore.getState().tagCounts).toEqual({
            ingsel: { total: 1658, unread: 0 },
            work: { total: 200, unread: 4 },
          });
        });
      });
    });

    describe('setEmailKeywordsLocal', () => {
      it('adjusts tag unread counts when the local keyword patch flips $seen', () => {
        useEmailStore.setState({
          emails: [makeEmail({ keywords: { '$label:ingsel': true } })],
        } as never);

        useEmailStore.getState().setEmailKeywordsLocal('email-1', {
          '$label:ingsel': true,
          $seen: true,
        });

        expect(useEmailStore.getState().tagCounts.ingsel).toEqual({ total: 1658, unread: 46 });
      });

      it('leaves tag unread counts alone when $seen is unchanged', () => {
        useEmailStore.setState({
          emails: [makeEmail({ keywords: { '$label:ingsel': true } })],
        } as never);

        // Pin toggle: labels/pin change, read state does not.
        useEmailStore.getState().setEmailKeywordsLocal('email-1', {
          '$label:ingsel': true,
          $pinned: true,
        });

        expect(useEmailStore.getState().tagCounts.ingsel).toEqual({ total: 1658, unread: 47 });
      });
    });
  });
});

describe('star thread cache', () => {
  beforeAll(freshStores);

  // #1985: an unfolded conversation shows each message's star from the thread
  // cache. Taking the star off a message left its copy there starred.

  const mail = (id: string, flagged: boolean): Email => ({
    id, threadId: 't1', blobId: `blob-${id}`, mailboxIds: { inbox: true },
    keywords: { $seen: true, ...(flagged ? { $flagged: true } : {}) },
    from: [{ email: 'someone@example.com' }], to: [], subject: 'Lunch',
    receivedAt: `2026-12-0${id === 'older' ? 1 : 2}T10:00:00Z`, size: 1, preview: '', hasAttachment: false,
  } as unknown as Email);

  const client = {
    toggleStar: vi.fn().mockResolvedValue(undefined),
    getAccountId: () => 'acct',
  } as unknown as IJMAPClient;

  const initial = useEmailStore.getState();

  beforeEach(() => {
    useEmailStore.setState(initial, true);
    const older = mail('older', true);
    const newer = mail('newer', false);
    useEmailStore.setState({
      emails: [newer, older],
      threadEmailsCache: new Map([['t1', [newer, older]]]),
    });
  });

  describe('toggleStar and an unfolded conversation', () => {
    it('takes the star off the cached copy too', async () => {
      expect(await useEmailStore.getState().toggleStar(client, 'older')).toBe(true);

      const cached = useEmailStore.getState().threadEmailsCache.get('t1')!;
      expect(cached.find((e) => e.id === 'older')!.keywords.$flagged).toBe(false);
      expect(cached.find((e) => e.id === 'newer')!.keywords.$flagged).toBeFalsy();
    });
  });
});

describe('thread expand mark read', () => {
  beforeAll(freshStores);

  /**
   * Expanding a conversation in the message list (row click, expand chevron or
   * the `x` shortcut) marked its unread messages read straight away, even with
   * "Mark as read: Never". It must follow markAsReadDelay like the reading pane.
   */

  const makeMailbox = (overrides: Partial<Mailbox> = {}): Mailbox => ({
    id: 'inbox',
    name: 'Inbox',
    role: 'inbox',
    sortOrder: 0,
    totalEmails: 2,
    unreadEmails: 1,
    totalThreads: 1,
    unreadThreads: 1,
    myRights: {
      mayReadItems: true, mayAddItems: true, mayRemoveItems: true, maySetSeen: true,
      maySetKeywords: true, mayCreateChild: true, mayRename: true, mayDelete: true, maySubmit: true,
    },
    isSubscribed: true,
    isShared: false,
    ...overrides,
  });

  const makeEmail = (id: string, seen: boolean): Email =>
    ({
      id,
      threadId: 't1',
      mailboxIds: { inbox: true },
      keywords: seen ? { $seen: true } : {},
      size: 1,
      receivedAt: '2026-10-01T10:00:00Z',
      subject: id,
      preview: '',
      hasAttachment: false,
    }) as unknown as Email;

  function makeClient() {
    return {
      getAccountId: () => 'acct-a',
      batchMarkAsRead: vi.fn(async () => {}),
    } as unknown as IJMAPClient & { batchMarkAsRead: ReturnType<typeof vi.fn> };
  }

  describe('autoMarkExpandedThreadAsRead follows markAsReadDelay', () => {
    let client: ReturnType<typeof makeClient>;

    beforeEach(() => {
      vi.useFakeTimers();
      client = makeClient();
      useAuthStore.setState({
        activeAccountId: 'login-a',
        getClientForAccount: () => client as never,
      } as never);
      useEmailStore.setState({
        isUnifiedView: false,
        unifiedRole: null,
        viewingAccountId: null,
        selectedMailbox: 'inbox',
        mailboxes: [makeMailbox()],
        accountMailboxes: {},
        emails: [makeEmail('m1', true), makeEmail('m2', false)],
        expandedThreadIds: new Set(),
        threadEmailsCache: new Map(),
        processingReadStatus: new Set(),
      });
    });

    afterEach(() => {
      useEmailStore.getState().collapseAllThreads();
      vi.useRealTimers();
    });

    const expand = () => {
      useEmailStore.getState().toggleThreadExpansion('t1');
      useEmailStore.getState().autoMarkExpandedThreadAsRead(client, 't1');
    };

    it('leaves the conversation unread with "Never" (-1)', async () => {
      useSettingsStore.setState({ markAsReadDelay: -1 });
      expand();
      await vi.advanceTimersByTimeAsync(60_000);

      expect(client.batchMarkAsRead).not.toHaveBeenCalled();
      expect(useEmailStore.getState().emails.find((e) => e.id === 'm2')?.keywords?.$seen).toBeFalsy();
    });

    it('marks the unread messages read at once with "Instantly" (0)', async () => {
      useSettingsStore.setState({ markAsReadDelay: 0 });
      expand();
      await vi.advanceTimersByTimeAsync(0);

      expect(client.batchMarkAsRead).toHaveBeenCalledWith(['m2'], true, undefined);
    });

    it('marks the unread messages read after the configured delay', async () => {
      useSettingsStore.setState({ markAsReadDelay: 3000 });
      expand();
      await vi.advanceTimersByTimeAsync(2999);
      expect(client.batchMarkAsRead).not.toHaveBeenCalled();

      await vi.advanceTimersByTimeAsync(1);
      expect(client.batchMarkAsRead).toHaveBeenCalledWith(['m2'], true, undefined);
    });

    it('drops the delayed mark when the conversation is collapsed first', async () => {
      useSettingsStore.setState({ markAsReadDelay: 3000 });
      expand();
      await vi.advanceTimersByTimeAsync(1000);
      useEmailStore.getState().toggleThreadExpansion('t1');
      await vi.advanceTimersByTimeAsync(10_000);

      expect(client.batchMarkAsRead).not.toHaveBeenCalled();
    });

    it('drops the delayed mark when cancelled, and leaves the thread expanded', async () => {
      useSettingsStore.setState({ markAsReadDelay: 3000 });
      expand();
      await vi.advanceTimersByTimeAsync(1000);
      useEmailStore.getState().cancelAutoMarkThreadAsRead('t1');
      await vi.advanceTimersByTimeAsync(10_000);

      expect(client.batchMarkAsRead).not.toHaveBeenCalled();
      expect(useEmailStore.getState().expandedThreadIds.has('t1')).toBe(true);
    });

    it('drops the delayed mark when every thread is collapsed', async () => {
      useSettingsStore.setState({ markAsReadDelay: 3000 });
      expand();
      useEmailStore.getState().collapseAllThreads();
      await vi.advanceTimersByTimeAsync(10_000);

      expect(client.batchMarkAsRead).not.toHaveBeenCalled();
    });
  });
});

describe('counter drift', () => {
  beforeAll(freshStores);

  // The single-message and batch actions count messages out of and into
  // folders the same way.

  function folder(id: string, role: string | undefined, counts: Partial<Mailbox> = {}): Mailbox {
    return {
      id, name: id, role, sortOrder: 0,
      totalEmails: 0, unreadEmails: 0, totalThreads: 0, unreadThreads: 0,
      myRights: {
        mayReadItems: true, mayAddItems: true, mayRemoveItems: true, maySetSeen: true,
        maySetKeywords: true, mayCreateChild: true, mayRename: true, mayDelete: true, maySubmit: true,
      },
      isSubscribed: true, isShared: false,
      ...counts,
    } as Mailbox;
  }

  function row(id: string, mailboxIds: Record<string, boolean> = { inbox: true }, keywords: Record<string, boolean> = {}): Email {
    return {
      id, threadId: `t-${id}`, subject: id, receivedAt: '2026-10-01T00:00:00Z',
      keywords, mailboxIds, from: [], to: [], preview: '', size: 1, hasAttachment: false,
    } as Email;
  }

  function makeClient() {
    return {
      getAccountId: () => 'me',
      getServerUrl: () => 'https://mail.example',
      moveEmail: vi.fn().mockResolvedValue(undefined),
      batchMoveEmails: vi.fn().mockResolvedValue(undefined),
      markAsSpam: vi.fn().mockResolvedValue(undefined),
      batchUpdateKeywords: vi.fn().mockResolvedValue(undefined),
      getMailboxes: vi.fn().mockResolvedValue([]),
      getEmails: vi.fn().mockResolvedValue({ emails: [], hasMore: false, total: 0 }),
    } as unknown as IJMAPClient;
  }

  const counters = (id: string) => {
    const mb = useEmailStore.getState().mailboxes.find((m) => m.id === id)!;
    return [mb.totalEmails, mb.unreadEmails, mb.totalThreads, mb.unreadThreads];
  };

  let client: ReturnType<typeof makeClient>;

  function show(emails: Email[]) {
    useEmailStore.setState({
      emails,
      selectedEmail: null,
      selectedEmailKeys: new Set(),
      mailboxes: [
        folder('inbox', 'inbox', { totalEmails: 3, unreadEmails: 2, totalThreads: 3, unreadThreads: 2 }),
        folder('trash', 'trash', { totalEmails: 5, unreadEmails: 1, totalThreads: 5, unreadThreads: 1 }),
        folder('junk', 'junk', { totalEmails: 4, unreadEmails: 0, totalThreads: 4, unreadThreads: 0 }),
        folder('work', undefined, { totalEmails: 1, unreadEmails: 1, totalThreads: 1, unreadThreads: 1 }),
      ],
    });
  }

  beforeEach(() => {
    client = makeClient();
    useAuthStore.setState({
      activeAccountId: 'login-a', client,
      getClientForAccount: (id: string) => (id === 'login-a' ? client : undefined),
      getAllConnectedClients: () => new Map([['login-a', client]]),
    } as never);
    useSettingsStore.setState({ deleteAction: 'trash', permanentlyDeleteJunk: false, emailKeywords: [] } as never);
    useEmailStore.setState({
      isUnifiedView: false, unifiedRole: null, crossView: null, viewingAccountId: null,
      selectedKeyword: null, selectedKeywordAccountId: null, isScheduledView: false,
      selectedMailbox: 'inbox', searchQuery: '', searchFilters: { ...DEFAULT_SEARCH_FILTERS }, searchMailboxId: '',
      processingReadStatus: new Set(), retainedInViewIds: new Set(), listOrder: [], tagCounts: {},
      threadEmailsCache: new Map(), expandedThreadIds: new Set(), accountMailboxes: {}, error: null,
    });
  });

  describe('a message already in the destination folder', () => {
    it('keeps that folder\'s count when moved there from another folder', async () => {
      show([row('e1', { inbox: true, work: true })]);
      await useEmailStore.getState().moveToMailbox(client, 'e1', 'work');
      expect(counters('inbox')).toEqual([2, 1, 2, 1]);
      expect(counters('work')).toEqual([1, 1, 1, 1]);
    });
  });

  describe('conversation counts', () => {
    it('a batch move counts the conversations out of the folder and into the destination', async () => {
      show([row('e1'), row('e2', { inbox: true }, { $seen: true }), row('e3')]);
      await useEmailStore.getState().moveEmailsToMailbox(client, ['e1', 'e2'], 'work');
      expect(client.batchMoveEmails).toHaveBeenCalledWith(['e1', 'e2'], 'work', undefined);
      expect(useEmailStore.getState().emails.map((e) => e.id)).toEqual(['e3']);
      expect(counters('inbox')).toEqual([1, 1, 1, 1]);
      expect(counters('work')).toEqual([3, 2, 3, 2]);
    });

    it('batch spam counts the conversations out of the folder and into Junk', async () => {
      const rows = [row('e1'), row('e2', { inbox: true }, { $seen: true }), row('e3')];
      show(rows);
      useEmailStore.setState({ selectedEmailKeys: new Set([emailKeyFor(rows[0]), emailKeyFor(rows[1])]) });
      await useEmailStore.getState().batchMarkAsSpam(client, ['e1', 'e2']);
      expect(useEmailStore.getState().emails.map((e) => e.id)).toEqual(['e3']);
      expect(counters('inbox')).toEqual([1, 1, 1, 1]);
      expect(counters('junk')).toEqual([6, 1, 6, 1]);
    });
  });

  describe('batch delete to Trash', () => {
    it('counts the messages into the Trash, as a single delete does', async () => {
      const rows = [row('e1'), row('e2', { inbox: true }, { $seen: true }), row('e3')];
      show(rows);
      useEmailStore.setState({ selectedEmailKeys: new Set([emailKeyFor(rows[0]), emailKeyFor(rows[1])]) });
      await useEmailStore.getState().batchDelete(client);
      expect(client.batchMoveEmails).toHaveBeenCalledWith(['e1', 'e2'], 'trash', undefined, false);
      expect(useEmailStore.getState().emails.map((e) => e.id)).toEqual(['e3']);
      expect(useEmailStore.getState().selectedEmailKeys.size).toBe(0);
      expect(counters('inbox')).toEqual([1, 1, 1, 1]);
      expect(counters('trash')).toEqual([7, 2, 7, 2]);
    });

    it('with "move to Trash and mark read" they arrive read', async () => {
      useSettingsStore.setState({ deleteAction: 'trash-and-read' } as never);
      const rows = [row('e1'), row('e3')];
      show(rows);
      useEmailStore.setState({ selectedEmailKeys: new Set(rows.map(emailKeyFor)) });
      await useEmailStore.getState().batchDelete(client);
      expect(counters('trash')).toEqual([7, 1, 7, 1]);
    });
  });

  describe('a conversation marked read', () => {
    function unfolded() {
      const listed = { ...row('e1', { inbox: true }, { '$label:work': true }), threadId: 't' };
      const sent = { ...row('s1', { sent: true }, { '$label:work': true }), threadId: 't' };
      show([listed]);
      useSettingsStore.setState({ emailKeywords: [{ id: 'work', label: 'Work', color: 'blue' }] } as never);
      useEmailStore.setState({
        mailboxes: [
          ...useEmailStore.getState().mailboxes,
          folder('sent', 'sent', { totalEmails: 2, unreadEmails: 1, totalThreads: 2, unreadThreads: 1 }),
        ],
        threadEmailsCache: new Map([[threadKeyFor(listed), [listed, sent]]]),
        tagCounts: { work: { total: 2, unread: 2 } },
      });
      (client as unknown as Record<string, unknown>).batchMarkAsRead = vi.fn().mockResolvedValue(undefined);
      return threadKeyFor(listed);
    }

    it('counts every marked message out of the unread count of its folder and the tag badge', async () => {
      const key = unfolded();
      await useEmailStore.getState().markThreadAsRead(client, key);
      expect(counters('inbox')[1]).toBe(1);
      expect(counters('sent')[1]).toBe(0);
      expect(useEmailStore.getState().tagCounts.work).toEqual({ total: 2, unread: 0 });
    });

    it('stays in the Unread view until the view is opened again', async () => {
      const key = unfolded();
      useEmailStore.setState({ isUnifiedView: true, crossView: 'unread' });
      await useEmailStore.getState().markThreadAsRead(client, key);
      expect([...useEmailStore.getState().retainedInViewIds]).toEqual(['e1', 's1']);
    });

    it('tells plugins only about the messages the server marked', async () => {
      const key = unfolded();
      const refusal = Object.assign(new Error('read-only'), { jmapFailedIds: ['s1'] });
      (client as unknown as Record<string, unknown>).batchMarkAsRead = vi.fn().mockRejectedValue(refusal);
      const after = vi.fn();
      emailHooks.onEmailReadStateChange.register('t', after);
      await useEmailStore.getState().markThreadAsRead(client, key);
      expect(after).toHaveBeenCalledWith({ emailIds: ['e1'], read: true });
    });
  });

  afterEach(() => clearAllHooks());

  describe('marking a folder read while another login is browsed', () => {
    it('clears the unread count of that login’s folder, not the active login’s namesake', async () => {
      show([]);
      const other = { ...makeClient(), markMailboxAsRead: vi.fn().mockResolvedValue(3), getTagCounts: vi.fn().mockResolvedValue({}) } as unknown as IJMAPClient;
      useAuthStore.setState({
        getClientForAccount: (id: string) => (id === 'login-a' ? client : id === 'login-b' ? other : undefined),
      } as never);
      useEmailStore.setState({
        viewingAccountId: 'login-b',
        accountMailboxes: { 'login-b': [folder('inbox', 'inbox', { totalEmails: 9, unreadEmails: 3, totalThreads: 9, unreadThreads: 3 })] },
      });
      await useEmailStore.getState().markMailboxAsRead(client, 'inbox');
      const s = useEmailStore.getState();
      expect(s.accountMailboxes['login-b'][0].unreadEmails).toBe(0);
      expect(counters('inbox')).toEqual([3, 2, 3, 2]);
    });
  });

  describe('a conversation marked read while the login changes', () => {
    it('leaves the counts of the next login alone', async () => {
      let resolveWrite!: () => void;
      (client as unknown as Record<string, unknown>).batchMarkAsRead = vi.fn(() => new Promise<void>((r) => { resolveWrite = r; }));
      const listed = { ...row('e1', { a: true }), threadId: 't' };
      const member = { ...row('e2', { a: true }), threadId: 't' };
      useEmailStore.setState({
        selectedMailbox: 'a', emails: [listed],
        threadEmailsCache: new Map([[threadKeyFor(listed), [listed, member]]]),
        mailboxes: [folder('a', 'inbox', { totalEmails: 5, unreadEmails: 5, totalThreads: 5, unreadThreads: 5 })],
      });
      const done = useEmailStore.getState().markThreadAsRead(client, threadKeyFor(listed));
      await vi.waitFor(() => expect(client.batchMarkAsRead).toHaveBeenCalled());
      // Login B, whose Inbox has the same id, takes over the stores.
      clearAllStores();
      useAuthStore.setState({ activeAccountId: 'login-b' } as never);
      useEmailStore.setState({ mailboxes: [folder('a', 'inbox', { totalEmails: 7, unreadEmails: 7, totalThreads: 7, unreadThreads: 7 })], emails: [] });
      resolveWrite();
      await done;
      expect(counters('a')).toEqual([7, 7, 7, 7]);
    });
  });

  describe('marking a folder read while the browsed login changes', () => {
    it('clears the folder of the login it was started in, not the namesake of the login browsed now', async () => {
      show([]);
      let finish!: (count: number) => void;
      const other = { ...makeClient(), markMailboxAsRead: vi.fn(() => new Promise<number>((r) => { finish = r; })), getTagCounts: vi.fn().mockResolvedValue({}) } as unknown as IJMAPClient;
      useAuthStore.setState({
        getClientForAccount: (id: string) => (id === 'login-a' ? client : id === 'login-b' || id === 'login-c' ? other : undefined),
      } as never);
      useEmailStore.setState({
        viewingAccountId: 'login-b',
        accountMailboxes: {
          'login-b': [folder('inbox', 'inbox', { totalEmails: 9, unreadEmails: 3, totalThreads: 9, unreadThreads: 3 })],
          'login-c': [folder('inbox', 'inbox', { totalEmails: 8, unreadEmails: 4, totalThreads: 8, unreadThreads: 4 })],
        },
      });
      const done = useEmailStore.getState().markMailboxAsRead(client, 'inbox');
      await vi.waitFor(() => expect(other.markMailboxAsRead).toHaveBeenCalled());
      useEmailStore.setState({ viewingAccountId: 'login-c' });
      finish(3);
      await done;
      const s = useEmailStore.getState();
      expect(s.accountMailboxes['login-b'][0].unreadEmails).toBe(0);
      expect(s.accountMailboxes['login-c'][0].unreadEmails).toBe(4);
    });
  });

  describe('conversations counted once', () => {
    it('a batch move of two messages of one conversation takes one conversation from the folder', async () => {
      show([{ ...row('e1'), threadId: 't' }, { ...row('e2'), threadId: 't' }, row('e3')]);
      await useEmailStore.getState().moveEmailsToMailbox(client, ['e1', 'e2'], 'work');
      expect(counters('inbox')).toEqual([1, 0, 2, 1]);
      expect(counters('work')).toEqual([3, 3, 2, 2]);
    });

    it('a conversation with two unread messages marked read is one unread conversation less', async () => {
      (client as unknown as Record<string, unknown>).batchMarkAsRead = vi.fn().mockResolvedValue(undefined);
      const listed = { ...row('e1', { inbox: true }), threadId: 't' };
      const member = { ...row('e2', { inbox: true }), threadId: 't' };
      show([listed]);
      useEmailStore.setState({ threadEmailsCache: new Map([[threadKeyFor(listed), [listed, member]]]) });
      await useEmailStore.getState().markThreadAsRead(client, threadKeyFor(listed));
      expect(counters('inbox')).toEqual([3, 0, 3, 1]);
    });
  });

  describe('an answer that arrives after an account switch', () => {
    // Login B shows a list and folders with the same ids as login A's.
    function switchToLoginB() {
      clearAllStores();
      useAuthStore.setState({ activeAccountId: 'login-b' } as never);
      const next = {
        emails: [row('e1'), row('e2', { inbox: true }, { $seen: true }), row('e3')],
        mailboxes: [
          folder('inbox', 'inbox', { totalEmails: 9, unreadEmails: 9, totalThreads: 9, unreadThreads: 9 }),
          folder('trash', 'trash', { totalEmails: 9, unreadEmails: 9, totalThreads: 9, unreadThreads: 9 }),
          folder('junk', 'junk', { totalEmails: 9, unreadEmails: 9, totalThreads: 9, unreadThreads: 9 }),
          folder('work', undefined, { totalEmails: 9, unreadEmails: 9, totalThreads: 9, unreadThreads: 9 }),
        ],
      };
      useEmailStore.setState(next);
      return next;
    }

    const cases: Array<[string, string, (c: IJMAPClient) => Promise<unknown>, unknown]> = [
      ['delete', 'moveToTrash', (c) => useEmailStore.getState().deleteEmail(c, 'e1'), undefined],
      ['mark as read', 'markAsRead', (c) => useEmailStore.getState().markAsRead(c, 'e1', true), undefined],
      ['star', 'toggleStar', (c) => useEmailStore.getState().toggleStar(c, 'e1'), undefined],
      ['move', 'moveEmail', (c) => useEmailStore.getState().moveToMailbox(c, 'e1', 'work'), undefined],
      ['spam', 'markAsSpam', (c) => useEmailStore.getState().markAsSpam(c, 'e1'), undefined],
      ['batch move', 'batchMoveEmails', (c) => useEmailStore.getState().moveEmailsToMailbox(c, ['e1', 'e3'], 'work'), undefined],
      ['batch delete', 'batchMoveEmails', (c) => {
        useEmailStore.setState({ selectedEmailKeys: new Set(['e1', 'e3']) });
        return useEmailStore.getState().batchDelete(c);
      }, undefined],
    ];

    it.each(cases)('%s leaves the list and folders of the next login alone', async (_name, method, start, answer) => {
      show([row('e1'), row('e2', { inbox: true }, { $seen: true }), row('e3')]);
      let finish!: (value: unknown) => void;
      (client as unknown as Record<string, unknown>)[method] = vi.fn(() => new Promise((r) => { finish = r; }));
      const done = start(client);
      await vi.waitFor(() => expect((client as unknown as Record<string, ReturnType<typeof vi.fn>>)[method]).toHaveBeenCalled());
      const next = switchToLoginB();
      finish(answer);
      await done.catch(() => {});
      const s = useEmailStore.getState();
      expect(s.emails).toBe(next.emails);
      expect(s.mailboxes).toBe(next.mailboxes);
    });

    it('a quota answer is not shown for the next login', async () => {
      let finish!: (value: unknown) => void;
      (client as unknown as Record<string, unknown>).getQuota = vi.fn(() => new Promise((r) => { finish = r; }));
      const done = useEmailStore.getState().fetchQuota(client);
      await vi.waitFor(() => expect(client.getQuota).toHaveBeenCalled());
      switchToLoginB();
      finish({ used: 1, total: 2 });
      await done;
      expect(useEmailStore.getState().quota).toBeNull();
    });
  });

  describe('emptying a folder while the browsed login changes', () => {
    it('clears the folder of the login it was started in, not the namesake of the login browsed now', async () => {
      show([]);
      let finish!: () => void;
      const other = { ...makeClient(), emptyMailbox: vi.fn(() => new Promise<void>((r) => { finish = r; })) } as unknown as IJMAPClient;
      useAuthStore.setState({
        getClientForAccount: (id: string) => (id === 'login-a' ? client : id === 'login-b' || id === 'login-c' ? other : undefined),
      } as never);
      useEmailStore.setState({
        viewingAccountId: 'login-b',
        accountMailboxes: {
          'login-b': [folder('junk', 'junk', { totalEmails: 3, unreadEmails: 3, totalThreads: 3, unreadThreads: 3 })],
          'login-c': [folder('junk', 'junk', { totalEmails: 4, unreadEmails: 4, totalThreads: 4, unreadThreads: 4 })],
        },
      });
      const done = useEmailStore.getState().emptyMailbox(client, 'junk');
      await vi.waitFor(() => expect(other.emptyMailbox).toHaveBeenCalled());
      const listOfC = [row('c1', { junk: true })];
      useEmailStore.setState({ viewingAccountId: 'login-c', selectedMailbox: 'junk', emails: listOfC });
      finish();
      await done;
      const s = useEmailStore.getState();
      expect(s.accountMailboxes['login-b'][0].totalEmails).toBe(0);
      expect(s.accountMailboxes['login-c'][0].totalEmails).toBe(4);
      expect(s.emails).toBe(listOfC);
    });
  });

  describe('a batch delete while the list refreshes', () => {
    it('keeps the rows a refresh brought while the move was out', async () => {
      const rows = [row('e1'), row('e2', { inbox: true }, { $seen: true })];
      show(rows);
      useEmailStore.setState({ selectedEmailKeys: new Set([emailKeyFor(rows[0])]) });
      let finish!: () => void;
      (client as unknown as Record<string, unknown>).batchMoveEmails = vi.fn(() => new Promise<void>((r) => { finish = r; }));
      const done = useEmailStore.getState().batchDelete(client);
      await vi.waitFor(() => expect(client.batchMoveEmails).toHaveBeenCalled());
      useEmailStore.setState({ emails: [row('new'), ...useEmailStore.getState().emails] });
      finish();
      await done;
      expect(useEmailStore.getState().emails.map((e) => e.id)).toEqual(['new', 'e2']);
    });
  });

  describe('a batch move while the list changes', () => {
    function holdMove() {
      let finish!: () => void;
      (client as unknown as Record<string, unknown>).batchMoveEmails = vi.fn(() => new Promise<void>((r) => { finish = r; }));
      // The refresh after the move stays out, so the move's own write is what shows.
      (client as unknown as Record<string, unknown>).getEmails = vi.fn(() => new Promise(() => {}));
      return () => finish();
    }

    it('keeps the rows a refresh brought while the move was out', async () => {
      const rows = [row('e1'), row('e2', { inbox: true }, { $seen: true })];
      show(rows);
      useEmailStore.setState({ selectedEmailKeys: new Set([emailKeyFor(rows[0])]) });
      const finish = holdMove();
      const done = useEmailStore.getState().batchMoveToMailbox(client, 'work');
      await vi.waitFor(() => expect(client.batchMoveEmails).toHaveBeenCalled());
      useEmailStore.setState({ emails: [row('new'), ...useEmailStore.getState().emails] });
      finish();
      await vi.waitFor(() => expect(useEmailStore.getState().isLoading).toBe(false));
      expect(useEmailStore.getState().emails.map((e) => e.id)).toEqual(['new', 'e2']);
      void done;
    });

    it('leaves the list of a folder opened while the move was out', async () => {
      const rows = [row('e1'), row('e2', { inbox: true }, { $seen: true })];
      show(rows);
      useEmailStore.setState({ selectedEmailKeys: new Set([emailKeyFor(rows[0])]) });
      const finish = holdMove();
      const done = useEmailStore.getState().batchMoveToMailbox(client, 'work');
      await vi.waitFor(() => expect(client.batchMoveEmails).toHaveBeenCalled());
      const workList = [row('w1', { work: true })];
      useEmailStore.getState().selectMailbox('work');
      useEmailStore.setState({ emails: workList });
      finish();
      await vi.waitFor(() => expect(useEmailStore.getState().isLoading).toBe(false));
      expect(useEmailStore.getState().emails).toBe(workList);
      void done;
    });
  });

  describe('removing from a folder while the browsed login changes', () => {
    it('takes the count from the folder of the login it was started in', async () => {
      show([]);
      let finish!: () => void;
      const other = { ...makeClient(), removeEmailsFromMailbox: vi.fn(() => new Promise<void>((r) => { finish = r; })) } as unknown as IJMAPClient;
      useAuthStore.setState({
        getClientForAccount: (id: string) => (id === 'login-a' ? client : id === 'login-b' || id === 'login-c' ? other : undefined),
      } as never);
      const listed = row('e1', { work: true, inbox: true });
      useEmailStore.setState({
        viewingAccountId: 'login-b', selectedMailbox: 'work', emails: [listed],
        accountMailboxes: {
          'login-b': [folder('work', undefined, { totalEmails: 3, unreadEmails: 1, totalThreads: 3, unreadThreads: 1 }), folder('inbox', 'inbox')],
          'login-c': [folder('work', undefined, { totalEmails: 4, unreadEmails: 4, totalThreads: 4, unreadThreads: 4 })],
        },
      });
      const done = useEmailStore.getState().removeFromMailbox(client, [listed]);
      await vi.waitFor(() => expect(other.removeEmailsFromMailbox).toHaveBeenCalled());
      useEmailStore.setState({ viewingAccountId: 'login-c' });
      finish();
      await done;
      const s = useEmailStore.getState();
      expect(s.accountMailboxes['login-b'][0].totalEmails).toBe(2);
      expect(s.accountMailboxes['login-c'][0].totalEmails).toBe(4);
    });
  });

  describe('part of a conversation', () => {
    const member = (id: string, mailboxIds: Record<string, boolean> = { inbox: true }, keywords: Record<string, boolean> = {}) =>
      ({ ...row(id, mailboxIds, keywords), threadId: 'conv' });

    it('a message deleted while another of its conversation stays listed leaves the conversation in the folder', async () => {
      show([member('e1'), member('e2', { inbox: true }, { $seen: true })]);
      (client as unknown as Record<string, unknown>).moveToTrash = vi.fn().mockResolvedValue(undefined);
      await useEmailStore.getState().deleteEmail(client, 'e1');
      // One message and its unread state leave; the conversation stays, read.
      expect(counters('inbox')).toEqual([2, 1, 3, 1]);
    });

    it('two of three messages moved leave the conversation in the folder', async () => {
      show([member('e1'), member('e2'), member('e3', { inbox: true }, { $seen: true })]);
      await useEmailStore.getState().moveEmailsToMailbox(client, ['e1', 'e2'], 'work');
      expect(counters('inbox')).toEqual([1, 0, 3, 1]);
      expect(counters('work')).toEqual([3, 3, 2, 2]);
    });

    it('a message moved into a folder that already holds its conversation adds no conversation there', async () => {
      const already = member('w1', { work: true });
      show([member('e1')]);
      useEmailStore.setState({ threadEmailsCache: new Map([['conv-key', [member('e1'), already]]]) });
      await useEmailStore.getState().moveToMailbox(client, 'e1', 'work');
      expect(counters('work')).toEqual([2, 2, 1, 1]);
    });

    it('one of two unread messages read leaves the conversation unread', async () => {
      (client as unknown as Record<string, unknown>).markAsRead = vi.fn().mockResolvedValue(undefined);
      show([member('e1'), member('e2')]);
      await useEmailStore.getState().markAsRead(client, 'e1', true);
      expect(counters('inbox')).toEqual([3, 1, 3, 2]);
    });
  });
});

describe('optimistic updates', () => {
  beforeAll(freshStores);

  // What the single and batch actions do to the store once the server took the
  // write: the list, the open message, the folder counters and the loaded
  // members of expanded threads. And that a refused write leaves all of it.

  function folder(id: string, role: string | undefined, counts: Partial<Mailbox> = {}): Mailbox {
    return {
      id, name: id, role, sortOrder: 0,
      totalEmails: 0, unreadEmails: 0, totalThreads: 0, unreadThreads: 0,
      myRights: {
        mayReadItems: true, mayAddItems: true, mayRemoveItems: true, maySetSeen: true,
        maySetKeywords: true, mayCreateChild: true, mayRename: true, mayDelete: true, maySubmit: true,
      },
      isSubscribed: true, isShared: false,
      ...counts,
    } as Mailbox;
  }

  function row(id: string, keywords: Record<string, boolean> = {}): Email {
    return {
      id, threadId: `t-${id}`, subject: id, receivedAt: '2026-10-01T00:00:00Z',
      keywords, mailboxIds: { inbox: true }, from: [], to: [], preview: '', size: 1, hasAttachment: false,
    } as Email;
  }

  function makeClient() {
    return {
      getAccountId: () => 'me',
      getServerUrl: () => 'https://mail.example',
      markAsRead: vi.fn().mockResolvedValue(undefined),
      toggleStar: vi.fn().mockResolvedValue(undefined),
      moveEmail: vi.fn().mockResolvedValue(undefined),
      moveToTrash: vi.fn().mockResolvedValue(undefined),
      deleteEmail: vi.fn().mockResolvedValue(undefined),
      markAsSpam: vi.fn().mockResolvedValue(undefined),
      batchMarkAsRead: vi.fn().mockResolvedValue(undefined),
      batchMoveEmails: vi.fn().mockResolvedValue(undefined),
      batchUpdateKeywords: vi.fn().mockResolvedValue(undefined),
      getMailboxes: vi.fn().mockResolvedValue([]),
      getEmails: vi.fn().mockResolvedValue({ emails: [], hasMore: false, total: 0 }),
    } as unknown as IJMAPClient;
  }

  const counters = (id: string) => {
    const mb = useEmailStore.getState().mailboxes.find((m) => m.id === id)!;
    return [mb.totalEmails, mb.unreadEmails, mb.totalThreads, mb.unreadThreads];
  };

  let client: ReturnType<typeof makeClient>;
  const e1 = row('e1');
  const e2 = row('e2', { $seen: true });
  const e3 = row('e3');

  beforeEach(() => {
    client = makeClient();
    useAuthStore.setState({
      activeAccountId: 'login-a', client,
      getClientForAccount: (id: string) => (id === 'login-a' ? client : undefined),
      getAllConnectedClients: () => new Map([['login-a', client]]),
    } as never);
    useSettingsStore.setState({ deleteAction: 'trash', permanentlyDeleteJunk: false, emailKeywords: [], disableThreading: false } as never);
    useEmailStore.setState({
      isUnifiedView: false, unifiedRole: null, crossView: null, viewingAccountId: null,
      selectedKeyword: null, selectedKeywordAccountId: null, isScheduledView: false,
      selectedMailbox: 'inbox', searchQuery: '', searchFilters: { ...DEFAULT_SEARCH_FILTERS }, searchMailboxId: '',
      emails: [e1, e2, e3],
      selectedEmail: e2,
      selectedEmailKeys: new Set(),
      processingReadStatus: new Set(),
      retainedInViewIds: new Set(),
      listOrder: [],
      tagCounts: {},
      threadEmailsCache: new Map([[threadKeyFor(e1), [e1]]]),
      expandedThreadIds: new Set([threadKeyFor(e1)]),
      mailboxes: [
        folder('inbox', 'inbox', { totalEmails: 3, unreadEmails: 2, totalThreads: 3, unreadThreads: 2 }),
        folder('trash', 'trash', { totalEmails: 5, unreadEmails: 1, totalThreads: 5, unreadThreads: 1 }),
        folder('junk', 'junk', { totalEmails: 4, unreadEmails: 0, totalThreads: 4, unreadThreads: 0 }),
        folder('work', undefined, { totalEmails: 1, unreadEmails: 1, totalThreads: 1, unreadThreads: 1 }),
      ],
      accountMailboxes: {},
      error: null,
    });
  });

  describe('single message leaving the list', () => {
    it('delete to Trash drops the row, opens the next one and moves the counters', async () => {
      await useEmailStore.getState().deleteEmail(client, 'e2');
      const s = useEmailStore.getState();
      expect(s.emails.map((e) => e.id)).toEqual(['e1', 'e3']);
      expect(s.selectedEmail?.id).toBe('e3');
      expect(counters('inbox')).toEqual([2, 2, 2, 2]);
      expect(counters('trash')).toEqual([6, 1, 6, 1]);
    });

    it('delete to Trash and mark read: an unread message arrives in Trash read', async () => {
      useSettingsStore.setState({ deleteAction: 'trash-and-read' } as never);
      await useEmailStore.getState().deleteEmail(client, 'e1');
      expect(client.moveToTrash).toHaveBeenCalledWith('e1', 'trash', undefined, true);
      expect(counters('inbox')).toEqual([2, 1, 2, 1]);
      expect(counters('trash')).toEqual([6, 1, 6, 1]);
    });

    it('permanent delete takes the message out of its folders only', async () => {
      useSettingsStore.setState({ deleteAction: 'permanent' } as never);
      // Its question said "forever" (forceDelete): the store destroys only then.
      await useEmailStore.getState().deleteEmail(client, 'e1', true);
      expect(client.deleteEmail).toHaveBeenCalledWith('e1', undefined);
      expect(useEmailStore.getState().emails.map((e) => e.id)).toEqual(['e2', 'e3']);
      expect(useEmailStore.getState().selectedEmail?.id).toBe('e2');
      expect(counters('inbox')).toEqual([2, 1, 2, 1]);
      expect(counters('trash')).toEqual([5, 1, 5, 1]);
    });

    it('the last row deleted opens the one before it', async () => {
      useEmailStore.setState({ selectedEmail: e3 });
      await useEmailStore.getState().deleteEmail(client, 'e3');
      expect(useEmailStore.getState().selectedEmail?.id).toBe('e2');
    });

    it('move counts the message out of its folder and into the destination', async () => {
      useEmailStore.setState({ selectedEmail: e1 });
      await useEmailStore.getState().moveToMailbox(client, 'e1', 'work');
      const s = useEmailStore.getState();
      expect(client.moveEmail).toHaveBeenCalledWith('e1', 'work', undefined);
      expect(s.emails.map((e) => e.id)).toEqual(['e2', 'e3']);
      expect(s.selectedEmail?.id).toBe('e2');
      expect(counters('inbox')).toEqual([2, 1, 2, 1]);
      expect(counters('work')).toEqual([2, 2, 2, 2]);
    });

    it('spam counts the message into Junk', async () => {
      await useEmailStore.getState().markAsSpam(client, 'e3');
      expect(useEmailStore.getState().emails.map((e) => e.id)).toEqual(['e1', 'e2']);
      expect(useEmailStore.getState().selectedEmail?.id).toBe('e2');
      expect(counters('inbox')).toEqual([2, 1, 2, 1]);
      expect(counters('junk')).toEqual([5, 1, 5, 1]);
    });

    it('a refused move leaves the list, the open message and the counters', async () => {
      const before = useEmailStore.getState();
      vi.mocked(client.moveEmail).mockRejectedValueOnce(new Error('forbidden'));
      await expect(useEmailStore.getState().moveToMailbox(client, 'e2', 'work')).rejects.toThrow('forbidden');
      const s = useEmailStore.getState();
      expect(s.emails).toBe(before.emails);
      expect(s.selectedEmail).toBe(before.selectedEmail);
      expect(s.mailboxes).toBe(before.mailboxes);
      expect(s.error).toBe('forbidden');
    });

    it('a refused delete leaves the list and the counters', async () => {
      const before = useEmailStore.getState();
      vi.mocked(client.moveToTrash).mockRejectedValueOnce(new Error('forbidden'));
      await expect(useEmailStore.getState().deleteEmail(client, 'e2')).rejects.toThrow('forbidden');
      expect(useEmailStore.getState().emails).toBe(before.emails);
      expect(useEmailStore.getState().mailboxes).toBe(before.mailboxes);
    });
  });

  describe('keywords on a single message', () => {
    it('mark read patches the row, the open message, a loaded thread member and the unread counters', async () => {
      useEmailStore.setState({ selectedEmail: e1 });
      await useEmailStore.getState().markAsRead(client, 'e1', true);
      const s = useEmailStore.getState();
      expect(s.emails[0].keywords.$seen).toBe(true);
      expect(s.selectedEmail?.keywords.$seen).toBe(true);
      expect(s.threadEmailsCache.get(threadKeyFor(e1))?.[0].keywords.$seen).toBe(true);
      expect(counters('inbox')).toEqual([3, 1, 3, 1]);
      expect(s.processingReadStatus.size).toBe(0);
    });

    it('a refused mark read changes nothing but the error', async () => {
      const before = useEmailStore.getState();
      vi.mocked(client.markAsRead).mockRejectedValueOnce(new Error('read-only'));
      await expect(useEmailStore.getState().markAsRead(client, 'e1', true)).rejects.toThrow('read-only');
      const s = useEmailStore.getState();
      expect(s.emails).toBe(before.emails);
      expect(s.mailboxes).toBe(before.mailboxes);
      expect(s.threadEmailsCache).toBe(before.threadEmailsCache);
      expect(s.processingReadStatus.size).toBe(0);
      expect(s.error).toBe('read-only');
    });

    it('star patches the row, the open message and a loaded thread member', async () => {
      useEmailStore.setState({ selectedEmail: e1 });
      await useEmailStore.getState().toggleStar(client, 'e1');
      const s = useEmailStore.getState();
      expect(client.toggleStar).toHaveBeenCalledWith('e1', true, undefined);
      expect(s.emails[0].keywords.$flagged).toBe(true);
      expect(s.selectedEmail?.keywords.$flagged).toBe(true);
      expect(s.threadEmailsCache.get(threadKeyFor(e1))?.[0].keywords.$flagged).toBe(true);
    });

    it('a local keyword write replaces the row keywords and moves the unread counters', () => {
      useEmailStore.getState().setEmailKeywordsLocal('e2', { $flagged: true });
      const s = useEmailStore.getState();
      expect(s.emails[1].keywords).toEqual({ $flagged: true });
      expect(s.selectedEmail?.keywords).toEqual({ $flagged: true });
      expect(counters('inbox')).toEqual([3, 3, 3, 3]);
    });

    it('rows other than the target keep their object', async () => {
      await useEmailStore.getState().toggleStar(client, 'e1');
      const s = useEmailStore.getState();
      expect(s.emails[1]).toBe(e2);
      expect(s.emails[2]).toBe(e3);
      expect(s.selectedEmail).toBe(e2);
    });
  });

  describe('batch actions', () => {
    const select = (...emails: Email[]) => useEmailStore.setState({ selectedEmailKeys: new Set(emails.map(emailKeyFor)) });

    it('batch mark read patches the selected rows, the open message and the unread counters', async () => {
      select(e1, e3);
      useEmailStore.setState({ selectedEmail: e3 });
      await useEmailStore.getState().batchMarkAsRead(client, true);
      const s = useEmailStore.getState();
      expect(client.batchMarkAsRead).toHaveBeenCalledWith(['e1', 'e3'], true, undefined);
      expect(s.emails.map((e) => !!e.keywords.$seen)).toEqual([true, true, true]);
      expect(s.selectedEmail?.keywords.$seen).toBe(true);
      expect(s.threadEmailsCache.get(threadKeyFor(e1))?.[0].keywords.$seen).toBe(true);
      expect(counters('inbox')).toEqual([3, 0, 3, 0]);
      expect(s.selectedEmailKeys.size).toBe(0);
    });

    it('batch star patches the selected rows and the open message', async () => {
      select(e1, e2);
      await useEmailStore.getState().batchSetStarred(client, true);
      const s = useEmailStore.getState();
      expect(s.emails.map((e) => !!e.keywords.$flagged)).toEqual([true, true, false]);
      expect(s.selectedEmail?.keywords.$flagged).toBe(true);
      expect(s.emails[2]).toBe(e3);
    });

    it('batch star shows on a loaded member of an unfolded conversation', async () => {
      select(e1);
      await useEmailStore.getState().batchSetStarred(client, true);
      expect(useEmailStore.getState().threadEmailsCache.get(threadKeyFor(e1))?.[0].keywords.$flagged).toBe(true);
    });

    it('batch tag patches the selected rows and the open message', async () => {
      select(e2);
      await useEmailStore.getState().batchSetTag(client, 'work', true);
      const s = useEmailStore.getState();
      expect(s.emails[1].keywords['$label:work']).toBe(true);
      expect(s.selectedEmail?.keywords['$label:work']).toBe(true);
    });

    it('a refused batch delete keeps the rows', async () => {
      select(e1, e3);
      vi.mocked(client.batchMoveEmails).mockRejectedValueOnce(new Error('forbidden'));
      await useEmailStore.getState().batchDelete(client);
      const s = useEmailStore.getState();
      expect(s.emails.map((e) => e.id)).toEqual(['e1', 'e2', 'e3']);
      expect(counters('inbox')).toEqual([3, 2, 3, 2]);
      expect(s.isLoading).toBe(false);
    });
  });
});
