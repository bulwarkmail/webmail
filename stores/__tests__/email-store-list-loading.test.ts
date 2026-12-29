import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { useEmailStore, useEmailStore as store } from '@/stores/email-store';
import { loadDraftThreads, pendingInitialData, withDraftChanges } from '@/stores/email/folder-list';
import { useSettingsStore } from '@/stores/settings-store';
import { makeClientDouble } from '@/lib/__tests__/helpers/client-double';
import { useAuthStore, useAuthStore as auth } from '@/stores/auth-store';
import { DEFAULT_SEARCH_FILTERS } from '@/lib/jmap/search-utils';
import { forgetFolderLists } from '@/lib/folder-list-cache';
import { clearAllStores, evictAll, restoreAccount, snapshotAccount } from '@/lib/account-state-manager';
import { clearAllHooks, emailHooks } from '@/lib/plugin-hooks';
import { clientHostOf, JMAPClient } from '@/lib/jmap/client';
import { createStore } from 'zustand/vanilla';
import { bootEmailSnapshot, settleStartMailLink } from '@/stores/email/snapshot';
import { forgetMailSnapshot, useOfflineStore } from '@/lib/offline/state';
import type { Mailbox, Email, CollectionChanges } from '@/lib/jmap/types';
import type { JmapResponse, StateChange } from '@/lib/jmap/core/protocol';
import type { IJMAPClient } from '@/lib/jmap/client-interface';
import type { UnifiedAccountClient } from '@/lib/unified-mailbox';
import type { SortLevel } from '@/lib/message-list-order';
import { firstPageIn } from '@/stores/email/list-requests';
import type { EmailStore } from '@/stores/email/types';
import { freshStores } from './helpers/fresh-stores';

// Loading the message list: first load, delta sync, remembered folders, account switches and the boot snapshot.

describe('initial data', () => {
  beforeAll(freshStores);

  // login() starts loading the mail data (prefetchInitialData). The mail view's
  // bootstrap asks pendingInitialData whether that load is running or has just
  // finished, and joins or skips it instead of sending everything again.

  const inbox = { id: 'inbox', name: 'Inbox', role: 'inbox', totalEmails: 0, unreadEmails: 0, sortOrder: 0, myRights: {} } as unknown as Mailbox;

  function makeClient() {
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    const client = makeClientDouble({
      getAllMailboxes: vi.fn(async () => { await gate; return [inbox]; }),
      getQuota: vi.fn(async () => null),
      getEmails: vi.fn(async () => ({ emails: [], hasMore: false, total: 0, state: 's1' })),
      getTagCounts: vi.fn(async () => ({})),
      getAccountId: () => 'acc',
    });
    return { client, release };
  }

  describe('pendingInitialData', () => {
    beforeEach(() => {
      useSettingsStore.setState({ emailsPerPage: 50 });
      useEmailStore.setState({ mailboxes: [], emails: [], selectedMailbox: 'inbox', accountMailboxes: {} });
    });

    it('hands out the running load, then reports it done once', async () => {
      const { client, release } = makeClient();
      expect(pendingInitialData(client)).toBeUndefined();

      const loading = useEmailStore.getState().prefetchInitialData(client);
      expect(pendingInitialData(client)).toBeInstanceOf(Promise);

      release();
      await loading;
      expect(pendingInitialData(client)).toBe('done');
      // Only the bootstrap right after the login may skip its fetch.
      expect(pendingInitialData(client)).toBeUndefined();
    });

    it('hands a second call the running load instead of starting another', async () => {
      const { client, release } = makeClient();
      const first = useEmailStore.getState().prefetchInitialData(client);
      const running = pendingInitialData(client);
      const second = useEmailStore.getState().prefetchInitialData(client);
      expect(pendingInitialData(client)).toBe(running);
      release();
      await Promise.all([first, second]);
      expect(client.getAllMailboxes).toHaveBeenCalledTimes(1);
      expect(client.getEmails).toHaveBeenCalledTimes(1);
    });

    it('reports a load that found no folders as not done', async () => {
      const { client, release } = makeClient();
      client.getAllMailboxes.mockResolvedValue([]);
      release();
      await useEmailStore.getState().prefetchInitialData(client);
      expect(pendingInitialData(client)).toBeUndefined();
    });

    it('loads again when asked after the load finished', async () => {
      const { client, release } = makeClient();
      release();
      await useEmailStore.getState().prefetchInitialData(client);
      useEmailStore.setState({ mailboxes: [] });
      await useEmailStore.getState().prefetchInitialData(client);
      expect(client.getAllMailboxes).toHaveBeenCalledTimes(2);
    });

    it('starts a load of its own for another client', async () => {
      const one = makeClient();
      const two = makeClient();
      const first = useEmailStore.getState().prefetchInitialData(one.client);
      const second = useEmailStore.getState().prefetchInitialData(two.client);
      expect(pendingInitialData(two.client)).toBeInstanceOf(Promise);
      expect(pendingInitialData(two.client)).not.toBe(pendingInitialData(one.client));
      one.release();
      two.release();
      await Promise.all([first, second]);
      expect(one.client.getAllMailboxes).toHaveBeenCalledTimes(1);
      expect(two.client.getAllMailboxes).toHaveBeenCalledTimes(1);
    });
  });
});

describe('initial loading', () => {
  beforeAll(freshStores);

  // On a first load the folders arrive before the first page of mail. If the
  // folder fetch turned isLoading off, the list showed "No emails" until the
  // page fetch turned it on again, then a fresh skeleton.

  const initialState = useEmailStore.getState();

  const clientWith = (mailboxes: unknown[]) => ({
    getAllMailboxesWithState: async () => ({ mailboxes, states: {} }),
  });

  beforeEach(() => {
    useEmailStore.setState(initialState, true);
  });

  describe('fetchMailboxes on a first load', () => {
    it('leaves the list loading for the page fetch that follows', async () => {
      const inbox = { id: 'inbox', name: 'Inbox', role: 'inbox', totalEmails: 3, unreadEmails: 0, sortOrder: 0 };
      await useEmailStore.getState().fetchMailboxes(clientWith([inbox]) as never);

      expect(useEmailStore.getState().selectedMailbox).toBe('inbox');
      expect(useEmailStore.getState().isLoading).toBe(true);
    });

    it('stops loading when the server has no folders', async () => {
      await useEmailStore.getState().fetchMailboxes(clientWith([]) as never);

      expect(useEmailStore.getState().isLoading).toBe(false);
    });
  });
});

const makeEmail = (id: string, extra: Partial<Email> = {}): Email =>
  ({
    id,
    threadId: `t-${id}`,
    mailboxIds: { inbox: true },
    keywords: {},
    from: [{ email: 'a@example.com' }],
    to: [{ email: 'b@example.com' }],
    subject: `mail ${id}`,
    receivedAt: '2026-08-29T10:00:00Z',
    preview: '',
    hasAttachment: false,
    size: 1,
    ...extra,
  }) as unknown as Email;

describe('delta sync', () => {
  beforeAll(freshStores);

  /**
   * A push (StateChange) for the plain folder list is resolved with
   * Email/changes and Mailbox/changes (RFC 8620 §5.2) against the state the
   * list was loaded at, instead of re-querying the first page and every folder
   * tree. The full refresh stays the fallback whenever the delta cannot be
   * applied safely.
   */

  const inbox = {
    id: 'inbox',
    originalId: 'inbox',
    name: 'Inbox',
    role: 'inbox',
    accountId: 'acc',
    totalEmails: 3,
    unreadEmails: 1,
    totalThreads: 3,
    unreadThreads: 1,
    sortOrder: 0,
    isSubscribed: true,
    myRights: {},
  } as unknown as Mailbox;

  const delta = (partial: Partial<CollectionChanges>): CollectionChanges => ({
    oldState: 's1',
    newState: 's2',
    hasMoreChanges: false,
    created: [],
    updated: [],
    destroyed: [],
    updatedProperties: null,
    ...partial,
  });

  interface ClientMocks {
    getEmailChanges: ReturnType<typeof vi.fn>;
    getMailboxChanges: ReturnType<typeof vi.fn>;
    getMailboxesByIds: ReturnType<typeof vi.fn>;
    getSomeEmails: ReturnType<typeof vi.fn>;
    getEmails: ReturnType<typeof vi.fn>;
    getAllMailboxesWithState: ReturnType<typeof vi.fn>;
    getAllMailboxes: ReturnType<typeof vi.fn>;
    getTagCounts: ReturnType<typeof vi.fn>;
    getThreads: ReturnType<typeof vi.fn>;
  }

  function makeClient(overrides: Partial<ClientMocks> = {}): IJMAPClient & ClientMocks {
    const mocks: ClientMocks = {
      getEmailChanges: vi.fn(async () => delta({})),
      getMailboxChanges: vi.fn(async () => delta({})),
      getMailboxesByIds: vi.fn(async () => []),
      getSomeEmails: vi.fn(async () => []),
      getEmails: vi.fn(async () => ({ emails: [], hasMore: false, total: 0, state: 's9' })),
      getAllMailboxesWithState: vi.fn(async () => ({ mailboxes: [inbox], states: { acc: 'm9' } })),
      getAllMailboxes: vi.fn(async () => [inbox]),
      getTagCounts: vi.fn(async () => ({})),
      getThreads: vi.fn(async () => []),
      ...overrides,
    };
    return makeClientDouble({
      ...mocks,
      getAccountId: () => 'acc',
      getThreadEmails: vi.fn(async () => []),
    }) as unknown as IJMAPClient & ClientMocks;
  }

  const push = (changed: StateChange['changed']): StateChange => ({ '@type': 'StateChange', changed });

  describe('Email/changes delta sync', () => {
    beforeEach(() => {
      useSettingsStore.setState({ emailsPerPage: 3 });
      useEmailStore.setState({
        selectedMailbox: 'inbox',
        mailboxes: [inbox],
        accountMailboxes: {},
        viewingAccountId: null,
        emails: [makeEmail('a'), makeEmail('b'), makeEmail('c')],
        totalEmails: 3,
        hasMoreEmails: false,
        emailListSync: { state: 's1', accountId: 'acc', mailboxId: 'inbox' },
        mailboxSyncStates: { acc: 'm1' },
        threadEmailsCache: new Map([['t-b', [makeEmail('b')]]]),
        isUnifiedView: false,
        isScheduledView: false,
        selectedKeyword: null,
        searchQuery: '',
      });
    });

    it('skips every request when the push carries the state already held', async () => {
      const client = makeClient();
      await useEmailStore.getState().handleStateChange(push({ acc: { Email: 's1' } }), client);
      expect(client.getEmailChanges).not.toHaveBeenCalled();
      expect(client.getEmails).not.toHaveBeenCalled();
    });

    it('drops destroyed rows and patches updated ones without re-querying', async () => {
      const client = makeClient({
        getEmailChanges: vi.fn(async () => delta({ updated: ['b'], destroyed: ['c'] })),
        getSomeEmails: vi.fn(async () => [makeEmail('b', { keywords: { $seen: true } })]),
      });

      await useEmailStore.getState().handleStateChange(push({ acc: { Email: 's2' } }), client);

      const state = useEmailStore.getState();
      expect(client.getEmailChanges).toHaveBeenCalledWith('s1', undefined, expect.any(Number));
      expect(client.getEmails).not.toHaveBeenCalled();
      expect(state.emails.map((e) => e.id)).toEqual(['a', 'b']);
      expect(state.emails[1].keywords).toEqual({ $seen: true });
      expect(state.totalEmails).toBe(2);
      expect(state.emailListSync?.state).toBe('s2');
      // The patched row's thread cache is invalidated.
      expect(state.threadEmailsCache.has('t-b')).toBe(false);
    });

    it('removes a row the delta reports as updated but that left the folder', async () => {
      const client = makeClient({
        getEmailChanges: vi.fn(async () => delta({ updated: ['a'] })),
        getSomeEmails: vi.fn(async () => [makeEmail('a', { mailboxIds: { trash: true } })]),
      });

      await useEmailStore.getState().handleStateChange(push({ acc: { Email: 's2' } }), client);

      expect(useEmailStore.getState().emails.map((e) => e.id)).toEqual(['b', 'c']);
      expect(client.getEmails).not.toHaveBeenCalled();
    });

    it('ignores changes to mail in other folders', async () => {
      const client = makeClient({
        getEmailChanges: vi.fn(async () => delta({ created: ['x'], updated: ['y'] })),
        getSomeEmails: vi.fn(async () => [
          makeEmail('x', { mailboxIds: { sent: true } }),
          makeEmail('y', { mailboxIds: { archive: true } }),
        ]),
      });

      await useEmailStore.getState().handleStateChange(push({ acc: { Email: 's2' } }), client);

      expect(client.getSomeEmails).toHaveBeenCalledWith(['x', 'y'], undefined);
      expect(client.getEmails).not.toHaveBeenCalled();
      expect(useEmailStore.getState().emails.map((e) => e.id)).toEqual(['a', 'b', 'c']);
      expect(useEmailStore.getState().emailListSync?.state).toBe('s2');
    });

    it('refreshes a listed conversation\'s count when a reply is filed in another folder (#2307)', async () => {
      const listed = makeEmail('a');
      const reply = makeEmail('reply', { threadId: 't-a', mailboxIds: { sent: true } });
      useEmailStore.setState({
        emails: [listed], totalEmails: 1,
        threadEmailCounts: new Map([['t-a', 1]]),
        threadEmailsCache: new Map([['t-a', [listed]]]),
      });
      const client = makeClient({
        getEmailChanges: vi.fn(async () => delta({ created: ['reply'], updated: ['a'] })),
        getSomeEmails: vi.fn(async () => [reply, makeEmail('a', { keywords: { $answered: true } })]),
        getThreads: vi.fn(async () => [{ id: 't-a', emailIds: ['a', 'reply'] }]),
      });

      await useEmailStore.getState().handleStateChange(push({ acc: { Email: 's2' } }), client);

      expect(useEmailStore.getState().emails[0].keywords).toEqual({ $answered: true });
      expect(useEmailStore.getState().threadEmailsCache.has('t-a')).toBe(false);
      await vi.waitFor(() => expect(useEmailStore.getState().threadEmailCounts.get('t-a')).toBe(2));
      expect(client.getThreads).toHaveBeenCalledWith(['t-a'], undefined);
    });

    it('refreshes a listed conversation\'s count when only another folder changed (#2307)', async () => {
      const listed = makeEmail('a');
      const reply = makeEmail('reply', { threadId: 't-a', mailboxIds: { sent: true } });
      useEmailStore.setState({
        emails: [listed], totalEmails: 1,
        threadEmailCounts: new Map([['t-a', 1]]),
        threadEmailsCache: new Map([['t-a', [listed]]]),
      });
      const client = makeClient({
        getEmailChanges: vi.fn(async () => delta({ created: ['reply'] })),
        getSomeEmails: vi.fn(async () => [reply]),
        getThreads: vi.fn(async () => [{ id: 't-a', emailIds: ['a', 'reply'] }]),
      });

      await useEmailStore.getState().handleStateChange(push({ acc: { Email: 's2' } }), client);

      expect(useEmailStore.getState().emails).toEqual([listed]);
      expect(useEmailStore.getState().threadEmailsCache.has('t-a')).toBe(false);
      await vi.waitFor(() => expect(useEmailStore.getState().threadEmailCounts.get('t-a')).toBe(2));
      expect(client.getThreads).toHaveBeenCalledWith(['t-a'], undefined);
    });

    it('drops the "Draft" marker of a reply draft moved to Trash, which keeps $draft there (#1950)', async () => {
      const trash = { ...inbox, id: 'trash', originalId: 'trash', name: 'Trash', role: 'trash' } as Mailbox;
      useEmailStore.setState({ mailboxes: [inbox, trash], draftThreads: new Map([['d', 't-a']]) });
      const client = makeClient({
        getEmailChanges: vi.fn(async () => delta({ updated: ['d'] })),
        getSomeEmails: vi.fn(async () => [
          makeEmail('d', { threadId: 't-a', mailboxIds: { trash: true }, keywords: { $draft: true, $seen: true } }),
        ]),
      });

      await useEmailStore.getState().handleStateChange(push({ acc: { Email: 's2' } }), client);

      expect(client.getEmails).not.toHaveBeenCalled();
      expect(useEmailStore.getState().draftThreads.size).toBe(0);
    });

    it('falls back to the first-page refresh when new mail entered the folder', async () => {
      const fresh = makeEmail('new');
      const client = makeClient({
        getEmailChanges: vi.fn(async () => delta({ created: ['new'] })),
        getSomeEmails: vi.fn(async () => [fresh]),
        getEmails: vi.fn(async () => ({ emails: [fresh, makeEmail('a'), makeEmail('b')], hasMore: true, total: 4, state: 's2' })),
      });

      await useEmailStore.getState().handleStateChange(push({ acc: { Email: 's2' } }), client);

      expect(client.getEmails).toHaveBeenCalledTimes(1);
      expect(useEmailStore.getState().emails.map((e) => e.id)).toEqual(['new', 'a', 'b', 'c']);
      // The refresh re-baselines the delta sync at the state it was read at.
      expect(useEmailStore.getState().emailListSync).toEqual({ state: 's2', accountId: 'acc', mailboxId: 'inbox' });
    });

    // A total of 0 beside the rows it was read with is a total the server did
    // not give; it says nothing about mail past the page (#1364).
    it('keeps paging when the refresh after new mail comes back without a total', async () => {
      useEmailStore.setState({ totalEmails: 10, hasMoreEmails: true });
      const client = makeClient({
        getEmailChanges: vi.fn(async () => delta({ created: ['new'] })),
        getSomeEmails: vi.fn(async () => [makeEmail('new')]),
        getEmails: vi.fn(async () => ({ emails: [makeEmail('new'), makeEmail('a'), makeEmail('b')], hasMore: true, total: 0, state: 's2' })),
      });

      await useEmailStore.getState().handleStateChange(push({ acc: { Email: 's2' } }), client);

      expect(useEmailStore.getState().emails.map((e) => e.id)).toEqual(['new', 'a', 'b']);
      expect(useEmailStore.getState().hasMoreEmails).toBe(true);
    });

    it('keeps paging when a delta is applied to a list whose total is not known', async () => {
      useEmailStore.setState({ totalEmails: 0, hasMoreEmails: true });
      const client = makeClient({ getEmailChanges: vi.fn(async () => delta({ destroyed: ['c'] })) });

      await useEmailStore.getState().handleStateChange(push({ acc: { Email: 's2' } }), client);

      expect(client.getEmails).not.toHaveBeenCalled();
      expect(useEmailStore.getState().emails.map((e) => e.id)).toEqual(['a', 'b']);
      expect(useEmailStore.getState().hasMoreEmails).toBe(true);
    });

    it('falls back when the server cannot compute the delta', async () => {
      const client = makeClient({ getEmailChanges: vi.fn(async () => null) });
      await useEmailStore.getState().handleStateChange(push({ acc: { Email: 's2' } }), client);
      expect(client.getEmails).toHaveBeenCalledTimes(1);
    });

    it('falls back when the delta is truncated (hasMoreChanges)', async () => {
      const client = makeClient({ getEmailChanges: vi.fn(async () => delta({ hasMoreChanges: true, destroyed: ['a'] })) });
      await useEmailStore.getState().handleStateChange(push({ acc: { Email: 's2' } }), client);
      expect(client.getEmails).toHaveBeenCalledTimes(1);
    });

    it('never applies a delta to a search result list', async () => {
      useEmailStore.setState({ searchQuery: 'invoice' });
      const client = makeClient({
        getEmailChanges: vi.fn(async () => delta({ destroyed: ['a'] })),
        // The refresh path re-runs the search; keep the mock minimal.
        advancedSearchEmails: vi.fn(async () => ({ emails: [], hasMore: false, total: 0 })),
      } as Partial<ClientMocks>);
      await useEmailStore.getState().handleStateChange(push({ acc: { Email: 's2' } }), client);
      expect(client.getEmailChanges).not.toHaveBeenCalled();
    });

    it('never applies a delta once the user navigated to another folder', async () => {
      useEmailStore.setState({ selectedMailbox: 'sent', mailboxes: [inbox, { ...inbox, id: 'sent', originalId: 'sent', role: 'sent' }] });
      const client = makeClient({ getEmailChanges: vi.fn(async () => delta({ destroyed: ['a'] })) });
      await useEmailStore.getState().handleStateChange(push({ acc: { Email: 's2' } }), client);
      expect(client.getEmailChanges).not.toHaveBeenCalled();
      expect(client.getEmails).toHaveBeenCalledTimes(1);
    });

    it('applies a delta for a shared folder whose owner account changed', async () => {
      const shared = { ...inbox, id: 'owner:inbox', originalId: 'inbox', accountId: 'owner', isShared: true } as Mailbox;
      useEmailStore.setState({
        selectedMailbox: 'owner:inbox',
        mailboxes: [inbox, shared],
        emails: [makeEmail('s1', { mailboxIds: { 'owner:inbox': true } })],
        totalEmails: 1,
        emailListSync: { state: 'o1', accountId: 'owner', mailboxId: 'owner:inbox' },
      });
      const client = makeClient({
        getEmailChanges: vi.fn(async () => delta({ oldState: 'o1', newState: 'o2', destroyed: ['s1'] })),
      });

      // The push names the owner account only.
      await useEmailStore.getState().handleStateChange(push({ owner: { Email: 'o2' } }), client);

      expect(client.getEmailChanges).toHaveBeenCalledWith('o1', 'owner', expect.any(Number));
      expect(useEmailStore.getState().emails).toEqual([]);
      expect(useEmailStore.getState().emailListSync?.state).toBe('o2');
    });

    it('records the sync baseline when a folder is loaded', async () => {
      useEmailStore.setState({ emailListSync: null });
      const client = makeClient({
        getEmails: vi.fn(async () => ({ emails: [makeEmail('a')], hasMore: false, total: 1, state: 's5' })),
      });
      await useEmailStore.getState().fetchEmails(client, 'inbox');
      expect(useEmailStore.getState().emailListSync).toEqual({ state: 's5', accountId: 'acc', mailboxId: 'inbox' });
    });

    it('records no baseline for a tag view', async () => {
      useEmailStore.setState({ emailListSync: null, selectedKeyword: 'work' });
      const client = makeClient({
        getEmails: vi.fn(async () => ({ emails: [makeEmail('a')], hasMore: false, total: 1, state: 's5' })),
      });
      await useEmailStore.getState().fetchEmails(client, 'inbox');
      expect(useEmailStore.getState().emailListSync).toBeNull();
    });
  });

  describe('Mailbox/changes delta sync', () => {
    beforeEach(() => {
      useSettingsStore.setState({ emailsPerPage: 3 });
      useEmailStore.setState({
        selectedMailbox: 'inbox',
        mailboxes: [inbox, { ...inbox, id: 'sent', originalId: 'sent', role: 'sent', name: 'Sent' }],
        accountMailboxes: {},
        viewingAccountId: null,
        emails: [],
        totalEmails: 0,
        emailListSync: null,
        mailboxSyncStates: { acc: 'm1' },
        isUnifiedView: false,
        isScheduledView: false,
        selectedKeyword: null,
        searchQuery: '',
      });
    });

    it('patches only the updated folders instead of refetching the tree', async () => {
      const client = makeClient({
        getMailboxChanges: vi.fn(async () => delta({ oldState: 'm1', newState: 'm2', updated: ['inbox'], updatedProperties: ['totalEmails', 'unreadEmails', 'totalThreads', 'unreadThreads'] })),
        getMailboxesByIds: vi.fn(async () => [{ ...inbox, totalEmails: 4, unreadEmails: 2 }]),
      });

      await useEmailStore.getState().handleStateChange(push({ acc: { Mailbox: 'm2' } }), client);

      expect(client.getMailboxChanges).toHaveBeenCalledWith('m1', 'acc');
      expect(client.getMailboxesByIds).toHaveBeenCalledWith(['inbox'], 'acc');
      expect(client.getAllMailboxesWithState).not.toHaveBeenCalled();
      const state = useEmailStore.getState();
      expect(state.mailboxes.find((m) => m.id === 'inbox')?.unreadEmails).toBe(2);
      expect(state.mailboxes.find((m) => m.id === 'sent')?.name).toBe('Sent');
      expect(state.mailboxSyncStates).toEqual({ acc: 'm2' });
    });

    it('skips the request when the pushed state is already held', async () => {
      const client = makeClient();
      await useEmailStore.getState().handleStateChange(push({ acc: { Mailbox: 'm1' } }), client);
      expect(client.getMailboxChanges).not.toHaveBeenCalled();
      expect(client.getAllMailboxesWithState).not.toHaveBeenCalled();
    });

    it('ignores the team notes folder, so writing a note refetches no folder tree', async () => {
      const client = Object.assign(makeClient({
        getMailboxChanges: vi.fn(async () => delta({ oldState: 'm1', newState: 'm2', updated: ['notes'] })),
      }), { hiddenMailboxIds: (accountId?: string) => (accountId === 'acc' ? ['notes'] : []) });

      await useEmailStore.getState().handleStateChange(push({ acc: { Mailbox: 'm2' } }), client);

      expect(client.getMailboxesByIds).not.toHaveBeenCalled();
      expect(client.getAllMailboxesWithState).not.toHaveBeenCalled();
      expect(useEmailStore.getState().mailboxSyncStates).toEqual({ acc: 'm2' });
      expect(useEmailStore.getState().mailboxes.map((m) => m.id)).toEqual(['inbox', 'sent']);
    });

    it('refetches the whole tree when a folder was created or destroyed', async () => {
      const client = makeClient({
        getMailboxChanges: vi.fn(async () => delta({ oldState: 'm1', newState: 'm2', created: ['new'] })),
      });
      await useEmailStore.getState().handleStateChange(push({ acc: { Mailbox: 'm2' } }), client);
      expect(client.getMailboxesByIds).not.toHaveBeenCalled();
      expect(client.getAllMailboxesWithState).toHaveBeenCalledTimes(1);
      // The full fetch re-baselines the sync state.
      expect(useEmailStore.getState().mailboxSyncStates).toEqual({ acc: 'm9' });
    });

    it('refetches when the changed account has no known baseline', async () => {
      const client = makeClient();
      await useEmailStore.getState().handleStateChange(push({ other: { Mailbox: 'x2' } }), client);
      expect(client.getMailboxChanges).not.toHaveBeenCalled();
      expect(client.getAllMailboxesWithState).toHaveBeenCalledTimes(1);
    });

    it('refetches with a client that cannot report changes (demo)', async () => {
      // The demo answers Mailbox/changes with null: it keeps no change log.
      const client = makeClient({ getMailboxChanges: vi.fn(async () => null) });
      await useEmailStore.getState().handleStateChange(push({ acc: { Mailbox: 'm2' } }), client);
      expect(client.getAllMailboxesWithState).toHaveBeenCalledTimes(1);
    });
  });
});

describe('draft threads', () => {
  beforeAll(freshStores);

  // #1798: the drafts' conversations come with the folder page and stay with
  // the folder; the rows of those conversations show "Draft".

  const row = (id: string, threadId: string, keywords: Record<string, boolean> = {}): Email => ({
    id, threadId, mailboxIds: { inbox: true }, keywords, subject: id,
    receivedAt: '2026-10-01T00:00:00Z', from: [], to: [], preview: '', size: 1, hasAttachment: false,
  } as Email);

  function makeClient(page: { draftThreads?: Record<string, string>; threadCounts?: Record<string, number> }) {
    return makeClientDouble({
      getEmails: vi.fn(async () => ({ emails: [row('e1', 't1'), row('e2', 't2')], hasMore: false, total: 2, state: 's1', threadCounts: { t1: 2, t2: 1 }, ...page })),
      getThreads: vi.fn(async () => [{ id: 't1', emailIds: ['e1', 'a'] }, { id: 't2', emailIds: ['e2'] }]),
      getAccountId: () => 'me',
    }) as unknown as IJMAPClient;
  }

  describe('draft conversations and thread sizes with the folder page', () => {
    beforeEach(() => {
      forgetFolderLists();
      useSettingsStore.setState({ emailsPerPage: 50 } as never);
      useEmailStore.setState({
        isUnifiedView: false, unifiedRole: null, crossView: null, viewingAccountId: null, selectedKeyword: null,
        selectedMailbox: 'inbox', searchQuery: '', searchFilters: { ...DEFAULT_SEARCH_FILTERS },
        emails: [], emailListSync: null, threadEmailCounts: new Map(), draftThreads: new Map(),
        mailboxes: [
          { id: 'inbox', name: 'Inbox', role: 'inbox', totalEmails: 2, unreadEmails: 0 } as Mailbox,
          { id: 'sent', name: 'Sent', role: 'sent', totalEmails: 0, unreadEmails: 0 } as Mailbox,
        ],
        accountMailboxes: {},
      });
    });

    function connect(client: IJMAPClient) {
      useAuthStore.setState({
        activeAccountId: 'account-a', client,
        getClientForAccount: (id: string) => (id === 'account-a' ? client : undefined) as never,
      } as never);
    }

    it.each(['finish', 'switch', 'fail'])('shows rows before a legacy proxy draft lookup: %s', async mode => {
      const client = makeClient({});
      const pending = Promise.withResolvers<Record<string, string>>();
      vi.spyOn(client, 'hasCapability').mockImplementation(cap => cap === 'urn:bulwark:params:jmap:sieve');
      const read = vi.spyOn(client, 'getDraftThreads').mockReturnValue(pending.promise);
      connect(client);
      await useEmailStore.getState().fetchEmails(client, 'inbox');
      expect(useEmailStore.getState().isLoading).toBe(false);
      expect(useEmailStore.getState().emails[0].id).toBe('e1');
      expect(read).toHaveBeenCalledOnce();
      if (mode === 'switch') useEmailStore.getState().selectMailbox('sent');
      if (mode === 'fail') pending.reject(new Error('draft lookup failed'));
      else pending.resolve({ d1: 't1' });
      await pending.promise.catch(() => {});
      expect(Object.fromEntries(useEmailStore.getState().draftThreads)).toEqual(mode === 'finish' ? { d1: 't1' } : {});
      expect(read).toHaveBeenCalledOnce();
    });

    it.each(['finish', 'leave', 'failure'])('recovers drafts missing from a cold-load delta: %s', async mode => {
      const client = makeClient({});
      vi.spyOn(client, 'hasCapability').mockImplementation(cap => cap === 'urn:bulwark:params:jmap:sieve');
      client.getEmailChanges = vi.fn(async (oldState: string) => ({
        oldState, newState: 's2', hasMoreChanges: false, updatedProperties: null,
        created: oldState === 's1' ? ['saved'] : [], updated: [], destroyed: [],
      }));
      vi.spyOn(client, 'getSomeEmails').mockResolvedValue([
        { ...row('saved', 't2', { $draft: true }), mailboxIds: { drafts: true } },
      ]);
      const first = Promise.withResolvers<Record<string, string>>();
      const retry = Promise.withResolvers<Record<string, string>>();
      const complete = { existing: 't1', saved: 't2' };
      const read = vi.spyOn(client, 'getDraftThreads')
        .mockReturnValueOnce(first.promise).mockReturnValueOnce(retry.promise).mockResolvedValue(complete);
      connect(client);
      const get = useEmailStore.getState;
      const reopen = async () => {
        if (get().selectedMailbox !== 'sent') get().selectMailbox('sent');
        get().selectMailbox('inbox');
        await get().fetchEmails(client, 'inbox');
        expect(client.getEmails).toHaveBeenCalledOnce();
      };
      await get().fetchEmails(client, 'inbox');
      await get().handleStateChange({ '@type': 'StateChange', changed: { me: { Email: 's2' } } }, client);
      const partial = get().draftThreads;
      expect(Object.fromEntries(partial)).toEqual({ saved: 't2' });
      if (mode === 'leave') get().selectMailbox('sent');
      first.resolve({ existing: 't1', obsolete: 't3' });
      await first.promise;
      if (mode === 'leave') {
        expect(read).toHaveBeenCalledOnce();
        expect(get().draftThreads.size).toBe(0);
        await reopen();
      }
      expect(get().draftThreads).toBe(partial);
      expect(get().isLoading).toBe(false);
      expect(read).toHaveBeenCalledTimes(2);
      if (mode === 'failure') {
        retry.reject(new Error('offline'));
        await retry.promise.catch(() => {});
        expect(get().draftThreads).toBe(partial);
        expect(read).toHaveBeenCalledTimes(2);
        await reopen();
      } else {
        retry.resolve(complete);
        await retry.promise;
      }
      expect(Object.fromEntries(get().draftThreads)).toEqual(complete);
      await reopen();
      expect(Object.fromEntries(get().draftThreads)).toEqual(complete);
      expect(read).toHaveBeenCalledTimes(mode === 'failure' ? 3 : 2);
    });

    it.each(['destroyed', 'trashed', 'sent'] as const)('does not bring back a reply draft removed before the first scan finishes: %s', async mode => {
      const client = makeClient({});
      vi.spyOn(client, 'hasCapability').mockImplementation(cap => cap === 'urn:bulwark:params:jmap:sieve');
      useEmailStore.setState({
        mailboxes: [
          ...useEmailStore.getState().mailboxes,
          { id: 'trash', name: 'Trash', role: 'trash', totalEmails: 0, unreadEmails: 0 } as Mailbox,
        ],
      });
      client.getEmailChanges = vi.fn(async (oldState: string) => ({
        oldState, newState: 's2', hasMoreChanges: false, updatedProperties: null,
        created: [],
        updated: mode === 'destroyed' ? [] : ['d1'],
        destroyed: mode === 'destroyed' ? ['d1'] : [],
      }));
      vi.spyOn(client, 'getSomeEmails').mockResolvedValue(
        mode === 'trashed'
          ? [{ ...row('d1', 't1', { $draft: true }), mailboxIds: { trash: true } }]
          : mode === 'sent'
            ? [{ ...row('d1', 't1', { $seen: true }), mailboxIds: { sent: true } }]
            : [],
      );
      const first = Promise.withResolvers<Record<string, string>>();
      const read = vi.spyOn(client, 'getDraftThreads').mockReturnValueOnce(first.promise);
      connect(client);
      const get = useEmailStore.getState;

      await get().fetchEmails(client, 'inbox');
      expect(get().draftThreads.size).toBe(0);

      await get().handleStateChange({ '@type': 'StateChange', changed: { me: { Email: 's2' } } }, client);
      expect(get().emailListSync?.state).toBe('s2');

      // The first scan read the account before the draft was discarded.
      first.resolve({ d1: 't1', d2: 't2' });
      await first.promise;

      expect(Object.fromEntries(get().draftThreads)).toEqual({ d2: 't2' });

      // Reopening the folder from the cache must keep the discarded draft gone.
      get().selectMailbox('sent');
      get().selectMailbox('inbox');
      await get().fetchEmails(client, 'inbox');
      expect(Object.fromEntries(get().draftThreads)).toEqual({ d2: 't2' });
      expect(read).toHaveBeenCalledOnce();
    });

    it('keeps a completed scan as the baseline when a later delta removes the last draft', async () => {
      const client = makeClient({});
      vi.spyOn(client, 'hasCapability').mockImplementation(cap => cap === 'urn:bulwark:params:jmap:sieve');
      const read = vi.spyOn(client, 'getDraftThreads').mockResolvedValue({ old: 't1' });
      client.getEmailChanges = vi.fn(async () => ({
        oldState: 's1', newState: 's2', hasMoreChanges: false, updatedProperties: null,
        created: [], updated: [], destroyed: ['old'],
      }));
      connect(client);
      const get = useEmailStore.getState;
      await get().fetchEmails(client, 'inbox');
      expect(get().draftThreads.get('old')).toBe('t1');
      await get().handleStateChange({ '@type': 'StateChange', changed: { me: { Email: 's2' } } }, client);
      expect(get().draftThreads.size).toBe(0);
      get().selectMailbox('sent');
      get().selectMailbox('inbox');
      await get().fetchEmails(client, 'inbox');
      expect(read).toHaveBeenCalledOnce();
      expect(get().draftThreads.size).toBe(0);
    });

    it.each(['saved', 'removed', 'state advanced'])('does not reuse a pending draft scan after a reply changed: %s', async change => {
      // Exercise the real client: stubbing getDraftThreads would hide a shared request.
      const client = new JMAPClient('https://mail.example.com', 'user@example.com', 'pass');
      vi.spyOn(client, 'hasCapability').mockImplementation(cap => cap === 'urn:bulwark:params:jmap:sieve');
      vi.spyOn(client, 'getAccountId').mockReturnValue('me');
      vi.spyOn(client, 'getEmails').mockImplementation(makeClient({}).getEmails);
      const state = vi.spyOn(client, 'getKnownState').mockReturnValue('s1');
      const reads = vi.spyOn(client, 'getDraftThreads');
      const first = Promise.withResolvers<JmapResponse>();
      const second = Promise.withResolvers<JmapResponse>();
      const scan = vi.spyOn(clientHostOf(client).backgroundTransport, 'request')
        .mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
      const answer = (id: string, threadId: string): JmapResponse => ({
        methodResponses: [['Email/get', { list: [{ id, threadId }] }, 'draftThreads']],
      });
      connect(client);
      if (change === 'removed') useEmailStore.setState({ draftThreads: new Map([['old', 't1']]) });
      await useEmailStore.getState().fetchEmails(client, 'inbox');
      expect(scan).toHaveBeenCalledOnce();

      if (change === 'state advanced') state.mockReturnValue('s2');
      else useEmailStore.setState({ draftThreads: change === 'saved' ? new Map([['new', 't2']]) : new Map() });
      const current = useEmailStore.getState().draftThreads;
      await useEmailStore.getState().refreshCurrentMailbox(client);
      expect(scan).toHaveBeenCalledTimes(2);
      expect(useEmailStore.getState().isLoading).toBe(false);

      // The old answer must neither replace the delta nor clear the new pending read.
      first.resolve(answer('old', 't1'));
      await reads.mock.results[0].value;
      expect(useEmailStore.getState().draftThreads).toBe(current);
      await useEmailStore.getState().refreshCurrentMailbox(client);
      expect(scan).toHaveBeenCalledTimes(2);
      second.resolve(answer('fresh', 't2'));
      await reads.mock.results[1].value;
      expect(Object.fromEntries(useEmailStore.getState().draftThreads)).toEqual({ fresh: 't2' });
    });

    it.each(['success', 'failure'])('ignores a late scan after the newer scan settled: %s', async outcome => {
      const client = makeClient({});
      const old = Promise.withResolvers<Record<string, string>>();
      const fresh = Promise.withResolvers<Record<string, string>>();
      const read = vi.spyOn(client, 'getDraftThreads')
        .mockReturnValueOnce(old.promise).mockReturnValueOnce(fresh.promise).mockResolvedValue(undefined);
      const load = () => loadDraftThreads(client, 'me', () => true, useEmailStore.setState, useEmailStore.getState);
      load();
      useEmailStore.setState({ draftThreads: new Map([['saved', 't2']]) });
      load();
      expect(read).toHaveBeenCalledTimes(2);
      if (outcome === 'success') fresh.resolve({ saved: 't2', other: 't1' });
      else fresh.reject(new Error('offline'));
      await fresh.promise.catch(() => {});
      old.resolve({});
      await old.promise;
      expect(Object.fromEntries(useEmailStore.getState().draftThreads)).toEqual(
        outcome === 'success' ? { saved: 't2', other: 't1' } : { saved: 't2' });
      load();
      expect(read).toHaveBeenCalledTimes(3);
    });

    it('only shares a pending scan within the same client and account', () => {
      const a = makeClient({});
      const b = makeClient({});
      const load = (client: IJMAPClient, account?: string) =>
        loadDraftThreads(client, account, () => true, useEmailStore.setState, useEmailStore.getState);
      load(a);
      load(a, 'me');
      expect(a.getDraftThreads).toHaveBeenCalledOnce();
      load(a, 'other');
      load(b, 'other');
      expect(a.getDraftThreads).toHaveBeenCalledTimes(2);
      expect(b.getDraftThreads).toHaveBeenCalledOnce();
    });

    it('stores the drafts the page brought', async () => {
      const client = makeClient({ draftThreads: { d1: 't1' } });
      connect(client);
      await useEmailStore.getState().fetchEmails(client, 'inbox');
      expect(Object.fromEntries(useEmailStore.getState().draftThreads)).toEqual({ d1: 't1' });
    });

    it('forgets them on a switch to another folder, until its page comes', () => {
      useEmailStore.setState({ draftThreads: new Map([['d1', 't1']]) });
      useEmailStore.getState().selectMailbox('sent');
      expect(useEmailStore.getState().draftThreads.size).toBe(0);
    });

    // Thread/get is chained onto the list request; only a page without the
    // sizes sends the separate one.
    it('stores the counts the page brought and sends no Thread/get of its own', async () => {
      const client = makeClient({ threadCounts: { t1: 4, t2: 1 } });
      connect(client);

      await useEmailStore.getState().fetchEmails(client, 'inbox');

      expect(Object.fromEntries(useEmailStore.getState().threadEmailCounts)).toEqual({ t1: 4, t2: 1 });
      expect(client.getThreads).not.toHaveBeenCalled();
    });

    it('asks for the counts separately when the page came without them', async () => {
      const client = makeClient({ threadCounts: undefined });
      connect(client);

      await useEmailStore.getState().fetchEmails(client, 'inbox');
      await vi.waitFor(() => expect(client.getThreads).toHaveBeenCalled());
      await vi.waitFor(() => expect(useEmailStore.getState().threadEmailCounts.get('t1')).toBe(2));
    });
  });

  describe('withDraftChanges', () => {
    const current = new Map([['d1', 't1'], ['d2', 't2']]);

    it('adds a draft saved since, and drops one sent or deleted', () => {
      const next = withDraftChanges(current, [
        row('d3', 't3', { $draft: true }),
        // Sent: the same id, no longer a draft.
        row('d2', 't2', { $seen: true }),
      ], ['d1']);
      expect(next && Object.fromEntries(next)).toEqual({ d3: 't3' });
    });

    it('is null when no draft changed, so the list is not drawn again', () => {
      expect(withDraftChanges(current, [row('e9', 't1', { $seen: true }), row('d1', 't1', { $draft: true })], ['x'])).toBeNull();
    });

    it('drops a draft moved to Trash, where it keeps $draft (#1950)', () => {
      const trashed = { ...row('d1', 't1', { $draft: true, $seen: true }), mailboxIds: { trash: true } };
      const next = withDraftChanges(current, [trashed], [], new Set(['trash']));
      expect(next && Object.fromEntries(next)).toEqual({ d2: 't2' });
    });

    it('leaves the map it was given alone', () => {
      withDraftChanges(current, [], ['d1']);
      expect(current.has('d1')).toBe(true);
    });
  });
});

describe('folder list cache', () => {
  beforeAll(freshStores);

  /**
   * Opening a folder paints the rows it showed last time and loads the fresh
   * page behind them, so a slow server does
   * not hold the previous folder's mail under a spinner - and a failed load
   * does not empty a folder that had mail a moment ago.
   */

  const folder = (id: string, role: string | null) =>
    ({
      id,
      originalId: id,
      name: id,
      role,
      accountId: 'acc',
      totalEmails: 2,
      unreadEmails: 0,
      totalThreads: 2,
      unreadThreads: 0,
      sortOrder: 0,
      isSubscribed: true,
      myRights: {},
    }) as unknown as Mailbox;

  type Page = { emails: Email[]; hasMore: boolean; total: number; state?: string; threadCounts?: Record<string, number> };

  function makeClient(pages: Record<string, () => Promise<Page>>) {
    const getEmails = vi.fn((mailboxId: string) => pages[mailboxId]());
    return {
      client: makeClientDouble({
        getEmails,
        getAccountId: () => 'acc',
        getThreadEmails: vi.fn(async () => []),
      }) as unknown as IJMAPClient,
      getEmails,
    };
  }

  const ids = () => useEmailStore.getState().emails.map((e) => e.id);

  async function open(client: IJMAPClient, mailboxId: string) {
    useEmailStore.getState().selectMailbox(mailboxId);
    return useEmailStore.getState().fetchEmails(client, mailboxId);
  }

  beforeEach(() => {
    forgetFolderLists();
    useSettingsStore.setState({ emailsPerPage: 50 });
    useEmailStore.setState({
      selectedMailbox: 'inbox',
      mailboxes: [folder('inbox', 'inbox'), folder('work', null)],
      accountMailboxes: {},
      viewingAccountId: null,
      emails: [],
      totalEmails: 0,
      hasMoreEmails: false,
      emailListSync: null,
      isUnifiedView: false,
      isScheduledView: false,
      selectedKeyword: null,
      searchQuery: '',
      isLoading: false,
      error: null,
    });
  });

  describe('remembered folder lists', () => {
    it('paints a visited folder at once and replaces it when the fresh page lands', async () => {
      const fresh = Promise.withResolvers<Page>();
      let inboxCalls = 0;
      const { client } = makeClient({
        inbox: () =>
          ++inboxCalls === 1
            ? Promise.resolve({ emails: [makeEmail('a'), makeEmail('b')], hasMore: false, total: 2, state: 's1' })
            : fresh.promise,
        work: async () => ({ emails: [makeEmail('w')], hasMore: false, total: 1, state: 's1' }),
      });

      await open(client, 'inbox');
      await open(client, 'work');
      expect(ids()).toEqual(['w']);

      const loading = open(client, 'inbox');
      expect(ids()).toEqual(['a', 'b']);
      expect(useEmailStore.getState().isLoading).toBe(false);

      fresh.resolve({ emails: [makeEmail('new'), makeEmail('a'), makeEmail('b')], hasMore: false, total: 3, state: 's2' });
      await loading;
      expect(ids()).toEqual(['new', 'a', 'b']);
      expect(useEmailStore.getState().emailListSync?.state).toBe('s2');
    });

    it('keeps the remembered rows when the refresh fails', async () => {
      let inboxCalls = 0;
      const { client } = makeClient({
        inbox: async () => {
          if (++inboxCalls > 1) throw new Error('rate limited; retry later');
          return { emails: [makeEmail('a')], hasMore: false, total: 1, state: 's1' };
        },
        work: async () => ({ emails: [makeEmail('w')], hasMore: false, total: 1, state: 's1' }),
      });
      vi.spyOn(console, 'error').mockImplementation(() => {});

      await open(client, 'inbox');
      await open(client, 'work');
      await open(client, 'inbox');

      expect(ids()).toEqual(['a']);
      expect(useEmailStore.getState().error).toBe('rate limited; retry later');
    });

    it('remembers what happened to the list on screen, not the list as it was loaded', async () => {
      const { client } = makeClient({
        inbox: async () => ({ emails: [makeEmail('a'), makeEmail('b')], hasMore: false, total: 2, state: 's1' }),
        work: async () => ({ emails: [makeEmail('w')], hasMore: false, total: 1, state: 's1' }),
      });

      await open(client, 'inbox');
      useEmailStore.setState({ emails: [makeEmail('a', { keywords: { $seen: true } })], totalEmails: 1 });
      await open(client, 'work');

      useEmailStore.getState().selectMailbox('inbox');
      void useEmailStore.getState().fetchEmails(client, 'inbox');
      expect(ids()).toEqual(['a']);
      expect(useEmailStore.getState().emails[0].keywords).toEqual({ $seen: true });
    });

    it('shows the spinner for a folder never opened in this tab', async () => {
      const fresh = Promise.withResolvers<Page>();
      const { client } = makeClient({
        inbox: async () => ({ emails: [makeEmail('a')], hasMore: false, total: 1, state: 's1' }),
        work: () => fresh.promise,
      });

      await open(client, 'inbox');
      const loading = open(client, 'work');
      expect(useEmailStore.getState().isLoading).toBe(true);
      // The inbox rows stay up during the transition but are not this folder's.
      fresh.resolve({ emails: [makeEmail('w')], hasMore: false, total: 1, state: 's1' });
      await loading;
      expect(ids()).toEqual(['w']);
    });
  });

  describe('remembered folder lists with Email/changes', () => {
    function clientWithChanges(changes: { created?: string[]; updated?: string[]; destroyed?: string[] }) {
      const { client, getEmails } = makeClient({
        inbox: async () => ({ emails: [makeEmail('a'), makeEmail('b')], hasMore: false, total: 2, state: 's1', threadCounts: { 't-a': 3, 't-b': 1 } } as Page),
        work: async () => ({ emails: [makeEmail('w')], hasMore: false, total: 1, state: 's1' }),
      });
      const getEmailChanges = vi.fn(async () => ({
        oldState: 's1', newState: 's2', hasMoreChanges: false,
        created: changes.created ?? [], updated: changes.updated ?? [], destroyed: changes.destroyed ?? [],
      }));
      const getSomeEmails = vi.fn(async (wanted: string[]) => wanted.map((id) => makeEmail(id, { keywords: { $seen: true } })));
      Object.assign(client, { getEmailChanges, getSomeEmails });
      return { client, getEmails, getEmailChanges };
    }

    it('asks only what changed on a revisit and keeps the rows when nothing did', async () => {
      const { client, getEmails, getEmailChanges } = clientWithChanges({});
      await open(client, 'inbox');
      await open(client, 'work');
      getEmails.mockClear();

      const loading = open(client, 'inbox');
      const painted = useEmailStore.getState().emails;
      await loading;

      expect(getEmailChanges).toHaveBeenCalledWith('s1', undefined, expect.any(Number));
      expect(getEmails).not.toHaveBeenCalled();
      // The very same list: nothing for the rows to render again.
      expect(useEmailStore.getState().emails).toBe(painted);
      expect(useEmailStore.getState().emailListSync?.state).toBe('s2');
      // The conversation sizes come back with the page; a switch cleared them.
      expect(useEmailStore.getState().threadEmailCounts.get('t-a')).toBe(3);
    });

    it('patches a row that changed elsewhere without re-reading the page', async () => {
      const { client, getEmails } = clientWithChanges({ updated: ['a'] });
      await open(client, 'inbox');
      await open(client, 'work');
      getEmails.mockClear();

      await open(client, 'inbox');

      expect(getEmails).not.toHaveBeenCalled();
      expect(ids()).toEqual(['a', 'b']);
      expect(useEmailStore.getState().emails[0].keywords).toEqual({ $seen: true });
    });

    it('re-reads the page when mail arrived in the folder', async () => {
      const { client, getEmails } = clientWithChanges({ created: ['new'] });
      (client.getSomeEmails as ReturnType<typeof vi.fn>).mockImplementation(async (wanted: string[]) => wanted.map((id) => makeEmail(id)));
      await open(client, 'inbox');
      await open(client, 'work');
      getEmails.mockClear();

      await open(client, 'inbox');
      expect(getEmails).toHaveBeenCalledTimes(1);
    });

    it('remembers conversation counts raised while the folder is on screen (#2307)', async () => {
      const { client } = clientWithChanges({});
      await open(client, 'inbox');
      useEmailStore.setState({ threadEmailCounts: new Map([['t-a', 5], ['t-b', 1]]) });
      await open(client, 'work');

      await open(client, 'inbox');

      expect(useEmailStore.getState().threadEmailCounts.get('t-a')).toBe(5);
    });

    it('asks for the conversation counts a remembered list lacks (#2307)', async () => {
      const getThreads = vi.fn(async () => [
        { id: 't-a', emailIds: ['a', 'x', 'y'] }, { id: 't-b', emailIds: ['b', 'z'] },
      ]);
      const getEmailChanges = vi.fn(async () => ({
        oldState: 's1', newState: 's2', hasMoreChanges: false, created: [], updated: [], destroyed: [],
      }));
      const { client, getEmails } = makeClient({
        inbox: async () => ({ emails: [makeEmail('a'), makeEmail('b')], hasMore: false, total: 2, state: 's1', threadCounts: { 't-a': 3 } } as Page),
        work: async () => ({ emails: [makeEmail('w')], hasMore: false, total: 1, state: 's1' }),
      });
      Object.assign(client, { getThreads, getEmailChanges, getSomeEmails: vi.fn(async () => []) });
      await open(client, 'inbox');
      await open(client, 'work');
      getEmails.mockClear();

      await open(client, 'inbox');

      await vi.waitFor(() => expect(useEmailStore.getState().threadEmailCounts.get('t-b')).toBe(2));
      expect(getThreads).toHaveBeenCalledWith(['t-a', 't-b'], undefined);
      expect(getEmails).not.toHaveBeenCalled();
    });
  });
});

describe('list ownership', () => {
  beforeAll(freshStores);

  // Exercise the real stores and plugin buses. Only read responses are deferred;
  // no authenticated client or mail mutation is used.
  const initial = store.getState();
  const initialAuth = auth.getState();
  const initialSettings = useSettingsStore.getState();
  const row = (id: string): Email => ({
    id, threadId: `t-${id}`, mailboxIds: { inbox: true }, keywords: {}, subject: id,
    receivedAt: '2026-11-05T10:00:00Z', from: [], to: [], preview: '', size: 1, hasAttachment: false,
  });
  const page = (...ids: string[]) => ({
    emails: ids.map(row), hasMore: false, total: ids.length, threadCounts: {},
  });
  const mailbox = (id: string): Mailbox => ({
    id, name: id, role: id === 'inbox' ? 'inbox' : undefined, sortOrder: 0,
    totalEmails: 0, unreadEmails: 0, totalThreads: 0, unreadThreads: 0, isSubscribed: true,
    myRights: {
      mayReadItems: true, mayAddItems: true, mayRemoveItems: true, maySetSeen: true,
      maySetKeywords: true, mayCreateChild: true, mayRename: true, mayDelete: true, maySubmit: true,
    },
  });
  type Read = {
    method: string;
    account: string;
    args: unknown[];
    reply: PromiseWithResolvers<ReturnType<typeof page>>;
  };
  let reads: Read[];
  function client(account: string): JMAPClient {
    const request = (method: string) => vi.fn((...args: unknown[]) => {
      const reply = Promise.withResolvers<ReturnType<typeof page>>();
      reads.push({ method, account, args, reply });
      return reply.promise;
    });
    return makeClientDouble({
      getAccountId: () => account,
      getEmails: request('getEmails'), searchEmails: request('searchEmails'),
      advancedSearchEmails: request('advancedSearchEmails'),
      getSomeEmails: vi.fn().mockResolvedValue([]), getThreadEmailCounts: vi.fn().mockResolvedValue({}),
    }) as unknown as JMAPClient;
  }
  let a: JMAPClient, b: JMAPClient;
  const tick = () => new Promise(resolve => setTimeout(resolve, 0));
  function snapshot() {
    const state = store.getState();
    return {
      ids: state.emails.map(email => email.id), mailbox: state.selectedMailbox,
      viewing: state.viewingAccountId, active: auth.getState().activeAccountId, query: state.searchQuery,
      loading: state.isLoading, loadingMore: state.isLoadingMore, error: state.error,
    };
  }
  function visible(ids: string[], overrides: Partial<ReturnType<typeof snapshot>> = {}) {
    expect(snapshot()).toEqual({
      ids, mailbox: 'inbox', viewing: null, active: 'login-a', query: '',
      loading: false, loadingMore: false, error: null, ...overrides,
    });
  }
  function settle(read: Read, outcome: 'success' | 'error', id = 'stale') {
    if (outcome === 'success') read.reply.resolve(page(id));
    else read.reply.reject(new Error('stale failure'));
  }
  const kinds = ['folder', 'quick', 'advanced'] as const;
  type Kind = typeof kinds[number];
  function load(kind: Kind) {
    if (kind === 'folder') return store.getState().fetchEmails(a);
    if (kind === 'advanced') {
      store.getState().setSearchQuery('invoice');
      return store.getState().advancedSearch(a);
    }
    return store.getState().searchEmails(a, 'invoice');
  }
  function leaveSearch(destination: 'clear' | 'viewing account' | 'reset') {
    if (destination === 'viewing account') store.getState().selectAccountMailbox('login-b', 'inbox');
    if (destination === 'reset') {
      clearAllStores();
      auth.setState({ client: b, activeAccountId: 'login-b' });
      store.setState({ mailboxes: [mailbox('inbox')], viewingAccountId: null });
      store.getState().selectMailbox('inbox');
    } else {
      store.getState().setSearchQuery('');
      store.getState().clearSearchFilters();
    }
  }
  const scope = (destination: 'clear' | 'viewing account' | 'reset') =>
    destination === 'reset' ? { active: 'login-b' } : destination === 'viewing account' ? { viewing: 'login-b' } : {};

  beforeEach(() => {
    clearAllHooks();
    forgetFolderLists();
    reads = [];
    store.setState(initial, true);
    a = client('owner-a'); b = client('owner-b');
    auth.setState({
      client: a, activeAccountId: 'login-a',
      getClientForAccount: id => id === 'login-a' ? a : id === 'login-b' ? b : undefined,
      getAllConnectedClients: () => new Map([['login-a', a], ['login-b', b]]),
    });
    useSettingsStore.setState({ emailsPerPage: 25, interfaceLayout: 'default', mvInboxType: 'default' });
    store.setState({
      selectedMailbox: 'inbox', mailboxes: [mailbox('inbox'), mailbox('later')],
      accountMailboxes: { 'login-b': [mailbox('inbox')] }, searchMailboxId: 'inbox',
      searchFilters: { ...DEFAULT_SEARCH_FILTERS }, emails: [], isLoading: false,
    });
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.stubGlobal('fetch', vi.fn(() => { throw new Error('Unexpected network access'); }));
  });
  afterEach(async () => {
    store.getState().searchAbortController?.abort();
    await tick(); // Drain deferred loading callbacks before restoring the stores.
    clearAllHooks();
    store.setState(initial, true);
    auth.setState(initialAuth, true);
    useSettingsStore.setState(initialSettings, true);
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  describe('message-list replacement ownership', () => {
    for (const kind of kinds) {
      it.each(['success', 'error'] as const)(`${kind}: preserves normal completion and current %s`, async outcome => {
        const done = load(kind);
        await tick();
        const query = kind === 'folder' ? '' : 'invoice';
        visible([], { query, loading: true });
        settle(reads[0], outcome, 'current');
        await done;
        visible(outcome === 'success' ? ['current'] : [], {
          query, error: outcome === 'error' ? 'stale failure' : null,
        });
        await tick();
        visible(outcome === 'success' ? ['current'] : [], {
          query, error: outcome === 'error' ? 'stale failure' : null,
        });
      });
    }

    for (const navigation of ['folder', 'viewing account'] as const) {
      for (const outcome of ['success', 'error'] as const) {
        it.each([false, true])(`A -> B -> A (${navigation}): ignores old A ${outcome}, newer pending=%s`, async pending => {
          const old = load('folder');
          if (navigation === 'folder') store.getState().selectMailbox('later');
          else store.getState().selectAccountMailbox('login-b', 'inbox');
          const middle = load('folder');
          expect(reads[1].account).toBe(navigation === 'folder' ? 'owner-a' : 'owner-b');
          store.getState().selectAccountMailbox(null, 'inbox');
          const current = load('folder');
          if (!pending) { reads[2].reply.resolve(page('a-new')); await current; }
          const before = snapshot();
          settle(reads[0], outcome, 'a-old');
          await old;
          expect(snapshot()).toEqual(before);
          reads[1].reply.resolve(page('b-middle')); await middle;
          expect(snapshot()).toEqual(before);
          if (pending) { reads[2].reply.resolve(page('a-new')); await current; }
          visible(['a-new']);
        });
      }
    }

    it.each(['success', 'error'] as const)('drops older same-folder %s without navigation', async outcome => {
      const old = load('folder');
      const current = load('folder');
      reads[1].reply.resolve(page('new')); await current;
      settle(reads[0], outcome, 'old'); await old;
      visible(['new']);
    });

    it.each(['success', 'error'] as const)('older folder %s cannot replace a newer search or its error', async outcome => {
      const old = load('folder');
      const current = load('quick'); await tick();
      reads[1].reply.resolve(page('invoice-hit')); await current;
      settle(reads[0], outcome, 'unfiltered'); await old;
      visible(['invoice-hit'], { query: 'invoice' });
    });

    for (const kind of ['quick', 'advanced'] as const) {
      for (const destination of ['clear', 'viewing account', 'reset'] as const) {
        for (const outcome of ['success', 'error'] as const) {
          it.each([false, true])(`${kind}: ignores ${outcome} after ${destination}, newer pending=%s`, async pending => {
            const old = load(kind); await tick();
            expect(reads[0].account).toBe('owner-a');
            leaveSearch(destination);
            const current = store.getState().fetchEmails(destination === 'reset' ? b : a);
            expect(reads[1].account).toBe(destination === 'clear' ? 'owner-a' : 'owner-b');
            if (!pending) { reads[1].reply.resolve(page('current-folder')); await current; }
            const before = snapshot();
            settle(reads[0], outcome, 'a-stale-search'); await old;
            expect(snapshot()).toEqual(before);
            if (pending) { reads[1].reply.resolve(page('current-folder')); await current; }
            visible(['current-folder'], scope(destination));
          });
        }
        it(`${kind}: delayed loading cannot resurrect a search after ${destination}`, async () => {
          const old = load(kind); // Do not yield to afterRequestDispatch yet.
          leaveSearch(destination);
          store.setState({ emails: [row('current')], isLoading: false, error: 'current error' });
          await tick();
          visible(['current'], { ...scope(destination), error: 'current error' });
          reads[0].reply.resolve(page('old-hit')); await old;
          visible(['current'], { ...scope(destination), error: 'current error' });
        });
      }
      it(`${kind}: navigation without starting another request rejects old results`, async () => {
        const old = load(kind); await tick();
        store.getState().selectAccountMailbox('login-b', 'inbox');
        store.setState({ emails: [row('b-visible')], isLoading: false, error: 'B error' });
        reads[0].reply.resolve(page('a-stale')); await old;
        visible(['b-visible'], { viewing: 'login-b', query: 'invoice', error: 'B error' });
      });
      it(`${kind}: checks ownership after onSearch before dispatching reads`, async () => {
        const transformed = Promise.withResolvers<{ query: string; filters: typeof DEFAULT_SEARCH_FILTERS }>();
        emailHooks.onSearch.register('ownership-test', () => transformed.promise);
        const old = load(kind);
        store.getState().selectAccountMailbox('login-b', 'inbox');
        store.setState({ emails: [row('b-visible')], isLoading: false });
        transformed.resolve({ query: 'invoice', filters: { ...DEFAULT_SEARCH_FILTERS } });
        await tick();
        // Settle an incorrectly dispatched read too, so the base fails an
        // ownership assertion rather than hanging on its mocked transport.
        for (const read of reads) read.reply.resolve(page('old'));
        await old;
        expect(reads).toHaveLength(0);
        visible(['b-visible'], { viewing: 'login-b', query: kind === 'advanced' ? 'invoice' : '' });
      });
    }

    for (const kind of kinds) {
      it(`${kind}: checks ownership after an awaited onEmailsFetched transform`, async () => {
        const transformed = Promise.withResolvers<Email[]>();
        const entered = Promise.withResolvers<void>();
        emailHooks.onEmailsFetched.register('ownership-test', (emails: Email[]) => {
          if (emails[0]?.id !== 'old') return emails;
          entered.resolve();
          return transformed.promise;
        });
        const old = load(kind); await tick();
        reads[0].reply.resolve(page('old')); await entered.promise;
        const current = load('quick'); await tick();
        reads[1].reply.resolve(page('new-hit')); await current;
        transformed.resolve([row('old')]); await old;
        visible(['new-hit'], { query: 'invoice' });
      });
    }

    it('keeps a newer current error when an old folder request completes', async () => {
      const old = load('folder');
      const current = load('quick'); await tick();
      reads[1].reply.reject(new Error('current error')); await current;
      reads[0].reply.resolve(page('old')); await old;
      visible([], { query: 'invoice', error: 'current error' });
    });
  });

  describe('pagination and refresh compatibility', () => {
    function seed() {
      store.setState({ emails: [row('head')], totalEmails: 2, hasMoreEmails: true });
    }
    it.each(['pagination', 'refresh'] as const)('%s still commits within the current view', async operation => {
      seed();
      const done = operation === 'pagination' ? store.getState().loadMoreEmails(a) : store.getState().refreshCurrentMailbox(a);
      expect(reads[0].account).toBe('owner-a');
      reads[0].reply.resolve(operation === 'pagination' ? page('page-two') : page('fresh-head'));
      await done;
      visible(operation === 'pagination' ? ['head', 'page-two'] : ['fresh-head']);
    });
    for (const outcome of ['success', 'error'] as const) {
      it.each([false, true])(`pagination before the query write preserves search ${outcome}, deferred=%s`, async delayed => {
        seed();
        const search = load('quick'); // searchQuery has not been written yet.
        const passive = store.getState().loadMoreEmails(a);
        expect(reads[1].method).toBe('getEmails');
        if (delayed) await tick();
        settle(reads[0], outcome, 'search-hit'); await search;
        reads[1].reply.resolve(page('unfiltered-folder-row')); await passive;
        visible(outcome === 'success' ? ['search-hit'] : [], {
          query: 'invoice', error: outcome === 'error' ? 'stale failure' : null,
        });
      });
      it.each([false, true])(`refresh before the query write waits for search ${outcome} and asks for the search, deferred=%s`, async delayed => {
        seed();
        const search = load('quick'); // searchQuery has not been written yet.
        const refresh = store.getState().refreshCurrentMailbox(a);
        if (delayed) await tick();
        expect(reads).toHaveLength(1);
        settle(reads[0], outcome, 'search-hit'); await search;
        await vi.waitFor(() => expect(reads).toHaveLength(2));
        expect(reads[1].method).toBe('advancedSearchEmails');
        reads[1].reply.resolve(page('newer-hit')); await refresh;
        visible(['newer-hit'], { query: 'invoice', error: outcome === 'error' ? 'stale failure' : null });
      });
    }
    // The search box hands over its text on blur and the filter panel writes
    // filters before any search runs: the page in flight is dropped, and the
    // list must still be able to load its next page afterwards.
    const editSearch = {
      query: () => store.getState().setSearchQuery('invoice'),
      filters: () => store.getState().setSearchFilters({ isStarred: true }),
      scope: () => store.getState().setSearchMailboxId('later'),
      'clear filters': () => store.getState().clearSearchFilters(),
    };
    it.each(Object.keys(editSearch) as (keyof typeof editSearch)[])(
      'editing the search %s without searching does not leave pagination stuck', async edit => {
        seed();
        const more = store.getState().loadMoreEmails(a);
        expect(store.getState().isLoadingMore).toBe(true);
        editSearch[edit]();
        reads[0].reply.resolve(page('page-two')); await more;
        expect(store.getState().isLoadingMore).toBe(false);
      },
    );
    it('starting pagination does not invalidate an in-flight refresh', async () => {
      seed();
      const refresh = store.getState().refreshCurrentMailbox(a);
      const more = store.getState().loadMoreEmails(a);
      reads[1].reply.resolve(page('page-two')); await more;
      reads[0].reply.resolve(page('fresh-head')); await refresh;
      visible(['fresh-head']);
    });
    it('starting refresh does not invalidate pagination', async () => {
      seed();
      const more = store.getState().loadMoreEmails(a);
      const refresh = store.getState().refreshCurrentMailbox(a);
      reads[1].reply.resolve(page('fresh-head')); await refresh;
      reads[0].reply.resolve(page('page-two')); await more;
      visible(['fresh-head', 'page-two']);
    });
    for (const operation of ['pagination', 'refresh'] as const) {
      it(`${operation}: navigation A -> B -> A drops the old response`, async () => {
        seed();
        const old = operation === 'pagination' ? store.getState().loadMoreEmails(a) : store.getState().refreshCurrentMailbox(a);
        store.getState().selectMailbox('later'); store.getState().selectMailbox('inbox');
        store.setState({ emails: [row('new-a')], isLoading: false });
        reads[0].reply.resolve(page('old-a')); await old;
        visible(['new-a']);
      });
      it(`${operation}: an older response cannot change a newer search`, async () => {
        seed();
        const old = operation === 'pagination' ? store.getState().loadMoreEmails(a) : store.getState().refreshCurrentMailbox(a);
        const current = load('quick'); await tick();
        reads[1].reply.resolve(page('search-hit')); await current;
        reads[0].reply.resolve(page('stale-page')); await old;
        visible(['search-hit'], { query: 'invoice' });
      });
    }
    for (const view of ['unified', 'cross'] as const) {
      it(`${view}: normal completion keeps account stamps and allows returning to a folder`, async () => {
        const accounts: UnifiedAccountClient[] = [{
          accountId: 'login-a', accountLabel: 'A', client: a, mailboxes: [mailbox('inbox')],
          clientAccountId: 'login-a', jmapAccountId: 'owner-a',
        }];
        const done = view === 'unified'
          ? store.getState().fetchUnifiedEmails(accounts, 'inbox')
          : store.getState().fetchCrossView(accounts, 'all');
        await vi.waitFor(() => expect(reads).toHaveLength(1));
        reads[0].reply.resolve(page('unified-head')); await done;
        visible(['unified-head']);
        // Its reading is over: a refresh or a push doesn't wait for it any more.
        await firstPageIn(store.getState);
        expect(store.getState().emails[0]).toMatchObject({ sourceAccountId: 'owner-a', sourceClientAccountId: 'login-a' });
        // fetchEmails' virtual-id routing is covered by the existing dedicated tests;
        // leave this view through the real navigation action, not a manual flag edit.
        store.getState().selectMailbox('inbox');
        const folder = load('folder'); reads[1].reply.resolve(page('folder')); await folder;
        visible(['folder']);
      });
    }
  });
});

describe('mailbox pagination', () => {
  beforeAll(freshStores);

  const initialState = useEmailStore.getState();
  type MethodCall = [string, Record<string, unknown>, string];
  type RequestTarget = { request(calls: MethodCall[]): Promise<unknown> };

  beforeEach(() => useEmailStore.setState(initialState, true));
  afterEach(() => {
    vi.restoreAllMocks();
    useEmailStore.setState(initialState, true);
  });

  describe('failed mailbox pagination during a store refresh', () => {
    it('preserves the entire folder list, collection states, and selection when another account succeeds', async () => {
      const client = new JMAPClient('https://jmap.example.com', 'user@example.com', 'pass');
      Object.assign(client, {
        apiUrl: 'https://jmap.example.com/api',
        accountId: 'primary',
        accounts: { primary: { name: 'Self' }, shared: { name: 'Shared' } },
        capabilities: { 'urn:ietf:params:jmap:core': { maxObjectsInGet: 2 } },
      });
      const previousMailboxes = [
        { id: 'inbox', name: 'Inbox', role: 'inbox', accountId: 'primary', isShared: false },
        { id: 'child', name: 'Selected folder', parentId: 'inbox', accountId: 'primary', isShared: false },
        { id: 'shared:inbox', originalId: 'inbox', name: 'Shared Inbox', accountId: 'shared', isShared: true },
      ] as Mailbox[];
      const previousStates = { primary: 'old-primary', shared: 'old-shared' };
      useEmailStore.setState({
        mailboxes: previousMailboxes,
        mailboxSyncStates: previousStates,
        selectedMailbox: 'child',
        isLoading: false,
        error: null,
      });
      vi.spyOn(console, 'error').mockImplementation(() => {});
      const request = vi.spyOn(client as unknown as RequestTarget, 'request')
        .mockResolvedValueOnce({ methodResponses: [
          // Too many for one get: Stalwart refuses the whole list (RFC 8620 §5.1).
          ['error', { type: 'requestTooLarge' }, '0'],
          ['Mailbox/get', { list: [{ id: 'inbox', name: 'Shared Inbox', role: 'inbox' }], state: 'new-shared' }, '1'],
        ] })
        .mockResolvedValueOnce({ methodResponses: [
          ['Mailbox/query', { ids: ['inbox', 'child'], queryState: 'q', total: 3 }, 'query'],
          ['Mailbox/get', { list: [{ id: 'inbox', name: 'Inbox' }, { id: 'child', name: 'Selected folder' }], state: 'new-primary', notFound: [] }, 'get'],
        ] })
        .mockRejectedValueOnce(new Error('Later mailbox page failed'));

      await useEmailStore.getState().fetchMailboxes(client);

      expect(request).toHaveBeenCalledTimes(3);
      expect(request.mock.calls[2][0][0][1].position).toBe(2);
      const state = useEmailStore.getState();
      expect(state.mailboxes).toBe(previousMailboxes);
      expect(state.mailboxSyncStates).toBe(previousStates);
      expect(state.selectedMailbox).toBe('child');
      expect(state.isLoading).toBe(false);
      expect(state.error).toBeTruthy();
    });
  });

  it('keeps the folders of a shared account that fails for now, and drops those of one that refuses access', async () => {
    const client = new JMAPClient('https://jmap.example.com', 'user@example.com', 'pass');
    Object.assign(client, {
      apiUrl: 'https://jmap.example.com/api',
      accountId: 'primary',
      accounts: { primary: { name: 'Self' }, busy: { name: 'Busy' }, cut: { name: 'Cut' }, gone: { name: 'Gone' } },
      capabilities: { 'urn:ietf:params:jmap:core': { maxCallsInRequest: 3 } },
    });
    const shared = (accountId: string) => ({ id: `${accountId}:inbox`, originalId: 'inbox', name: 'Inbox', accountId, isShared: true });
    useEmailStore.setState({
      mailboxes: [{ id: 'inbox', name: 'Old', role: 'inbox', accountId: 'primary', isShared: false }, shared('busy'), shared('cut'), shared('gone')] as Mailbox[],
      selectedMailbox: 'cut:inbox',
    });
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(client as unknown as RequestTarget, 'request').mockImplementation(async (calls) => {
      if (calls.some(([, args]) => args.accountId === 'gone')) throw new TypeError('Failed to fetch');
      return { methodResponses: calls.map(([, { accountId }, id]) => accountId === 'primary'
        ? ['Mailbox/get', { list: [{ id: 'inbox', name: 'New', role: 'inbox' }], state: 'p2' }, id]
        : ['error', { type: accountId === 'busy' ? 'serverUnavailable' : 'forbidden' }, id]) };
    });

    await useEmailStore.getState().fetchMailboxes(client);

    const state = useEmailStore.getState();
    expect(state.mailboxes.map(({ id, name }) => [id, name])).toEqual([['inbox', 'New'], ['busy:inbox', 'Inbox'], ['gone:inbox', 'Inbox']]);
    expect(state.mailboxSyncStates).toEqual({ primary: 'p2' });
    expect(state.selectedMailbox).toBe('inbox');
  });
});

describe('switch repaint', () => {
  beforeAll(freshStores);

  /**
   * Switching back to an account repainted its list several times: the restored
   * rows were drawn by date because the snapshot did not keep the order they
   * were fetched in ("unread first" jumped when the refresh landed), and the
   * refresh re-read the whole page even when nothing had changed.
   */

  const UNREAD_FIRST: SortLevel[] = [{ criterion: 'unread', direction: 'desc' }];

  const makeEmail = (id: string): Email =>
    ({
      id,
      threadId: `t-${id}`,
      mailboxIds: { inbox: true },
      keywords: {},
      from: [{ email: 'a@example.com' }],
      subject: id,
      receivedAt: '2026-10-08T10:00:00Z',
      size: 1,
    }) as unknown as Email;

  const inbox = {
    id: 'inbox',
    originalId: 'inbox',
    name: 'Inbox',
    role: 'inbox',
    accountId: 'acc',
    totalEmails: 2,
    unreadEmails: 1,
    myRights: {},
  } as unknown as Mailbox;

  function makeClient() {
    const getEmails = vi.fn(async () => ({ emails: [makeEmail('b'), makeEmail('a')], hasMore: false, total: 2, state: 's2' }));
    const getEmailChanges = vi.fn(async () => ({ created: [], updated: [], destroyed: [], newState: 's2', hasMoreChanges: false }));
    const client = makeClientDouble({
      getEmails,
      getEmailChanges,
      getSomeEmails: vi.fn(async () => []),
      getAccountId: () => 'acc',
      getThreadEmails: vi.fn(async () => []),
    }) as unknown as IJMAPClient;
    return { client, getEmails, getEmailChanges };
  }

  beforeEach(() => {
    evictAll();
    forgetFolderLists();
    useSettingsStore.setState({ emailsPerPage: 50, messageListOrder: UNREAD_FIRST, messageListOrderScope: 'inbox' });
    clearAllStores();
  });

  describe('account snapshot', () => {
    it('keeps the order and sync state the rows were fetched with', () => {
      useEmailStore.setState({
        emails: [makeEmail('a')],
        mailboxes: [inbox],
        selectedMailbox: 'inbox',
        listOrder: UNREAD_FIRST,
        emailListSync: { state: 's1', accountId: 'acc', mailboxId: 'inbox' },
        threadEmailCounts: new Map([['t-a', 3]]),
      });
      snapshotAccount('A');
      clearAllStores();

      expect(useEmailStore.getState().listOrder).toEqual([]);
      expect(useEmailStore.getState().emailListSync).toBeNull();

      restoreAccount('A');
      const s = useEmailStore.getState();
      expect(s.listOrder).toEqual(UNREAD_FIRST);
      expect(s.emailListSync).toEqual({ state: 's1', accountId: 'acc', mailboxId: 'inbox' });
      expect(s.threadEmailCounts.get('t-a')).toBe(3);
    });
  });

  describe('background refresh of restored rows', () => {
    function restoreRows(order: SortLevel[]) {
      useEmailStore.setState({
        emails: [makeEmail('a'), makeEmail('b')],
        mailboxes: [inbox],
        selectedMailbox: 'inbox',
        listOrder: order,
        emailListSync: { state: 's1', accountId: 'acc', mailboxId: 'inbox' },
        threadEmailCounts: new Map([['t-a', 1], ['t-b', 1]]),
      });
    }

    it('asks only for what changed and leaves the rows alone when nothing did', async () => {
      restoreRows(UNREAD_FIRST);
      const before = useEmailStore.getState().emails;
      const { client, getEmails, getEmailChanges } = makeClient();

      await useEmailStore.getState().fetchEmails(client, 'inbox', { background: true });

      expect(getEmailChanges).toHaveBeenCalledWith('s1', undefined, expect.any(Number));
      expect(getEmails).not.toHaveBeenCalled();
      expect(useEmailStore.getState().emails).toBe(before);
      expect(useEmailStore.getState().emailListSync?.state).toBe('s2');
    });

    it("re-reads the page when the rows' baseline is another account's", async () => {
      // Rows of another login in a folder with the same id (every Stalwart
      // Inbox is "a"): catching them up against this account's state kept
      // them on screen until the folder was clicked again (#2129).
      restoreRows(UNREAD_FIRST);
      useEmailStore.setState({ emailListSync: { state: 's1', accountId: 'other', mailboxId: 'inbox' } });
      const { client, getEmails, getEmailChanges } = makeClient();

      await useEmailStore.getState().fetchEmails(client, 'inbox', { background: true });

      expect(getEmailChanges).not.toHaveBeenCalled();
      expect(getEmails).toHaveBeenCalled();
      expect(useEmailStore.getState().emails.map((e) => e.id)).toEqual(['b', 'a']);
      expect(useEmailStore.getState().emailListSync).toEqual({ state: 's2', accountId: 'acc', mailboxId: 'inbox' });
    });

    it('re-reads the page when the order changed since the rows were fetched', async () => {
      restoreRows([]);
      const { client, getEmails } = makeClient();

      await useEmailStore.getState().fetchEmails(client, 'inbox', { background: true });

      expect(getEmails).toHaveBeenCalled();
      expect(useEmailStore.getState().emails.map((e) => e.id)).toEqual(['b', 'a']);
      expect(useEmailStore.getState().listOrder).toEqual(UNREAD_FIRST);
    });
  });
});

describe('snapshot account', () => {
  beforeAll(freshStores);

  // The boot snapshot of the mailbox list was not tied to an account: it was
  // restored for whichever account the last session had active.

  const MAILBOXES = [{ id: 'inbox', name: 'Inbox', role: 'inbox' }];

  function persistSession(activeAccountId: string) {
    localStorage.setItem('auth-storage', JSON.stringify({ state: { isAuthenticated: true, activeAccountId } }));
  }

  /** A store as the page boots it: the email store's start state, then the snapshot. */
  function bootStore() {
    const store = createStore<EmailStore>(() => ({ ...useEmailStore.getInitialState() }));
    bootEmailSnapshot(store);
    return store;
  }

  beforeEach(() => localStorage.clear());

  describe('email boot snapshot', () => {
    // The store restores the snapshot when its module loads.
    it('is restored for the account it was taken from', { timeout: 30_000 }, async () => {
      persistSession('alice@mail.example');
      localStorage.setItem('email-snapshot', JSON.stringify({ v: 4, account: 'alice@mail.example', mailboxes: MAILBOXES }));
      vi.resetModules();
      const fresh = await import('@/stores/email-store');
      expect(fresh.useEmailStore.getState().mailboxes).toHaveLength(1);
    });

    it('is ignored for another account', () => {
      persistSession('bob@mail.example');
      localStorage.setItem('email-snapshot', JSON.stringify({ v: 4, account: 'alice@mail.example', mailboxes: MAILBOXES }));
      expect(bootStore().getState().mailboxes).toHaveLength(0);
    });

    it('is ignored when it may hold the hits of a search with filters as the folder\'s rows', () => {
      persistSession('alice@mail.example');
      localStorage.setItem('email-snapshot', JSON.stringify({ v: 3, account: 'alice@mail.example', mailboxes: MAILBOXES }));
      expect(bootStore().getState().mailboxes).toHaveLength(0);
    });

    it('discards snapshots that name no account', () => {
      persistSession('alice@mail.example');
      localStorage.setItem('email-snapshot', JSON.stringify({ v: 2, mailboxes: MAILBOXES }));
      expect(bootStore().getState().mailboxes).toHaveLength(0);
    });
  });

  // With the local store on, mail doesn't go to localStorage in plain text too.
  describe('email boot snapshot for an account in the local store', () => {
    const STATE = { mailboxes: MAILBOXES, selectedMailbox: 'inbox', emails: [{ id: 'e1', mailboxIds: { inbox: true } }] };

    beforeEach(() => {
      vi.useFakeTimers();
      useAuthStore.setState({ activeAccountId: 'alice@mail.example' });
      persistSession('alice@mail.example');
    });

    afterEach(() => {
      vi.useRealTimers();
      useAuthStore.setState({ activeAccountId: null });
      useOfflineStore.setState({ enabled: [] });
    });

    it('isn\'t written', async () => {
      const store = bootStore();
      useOfflineStore.setState({ enabled: ['alice@mail.example'] });
      store.setState(STATE as never);
      await vi.advanceTimersByTimeAsync(1500);
      expect(localStorage.getItem('email-snapshot')).toBeNull();
    });

    it('is written for an account outside it', async () => {
      const store = bootStore();
      useOfflineStore.setState({ enabled: ['bob@mail.example'] });
      store.setState(STATE as never);
      await vi.advanceTimersByTimeAsync(1500);
      expect(JSON.parse(localStorage.getItem('email-snapshot') ?? '{}').account).toBe('alice@mail.example');
    });

    it('goes only when that account\'s store can take over', () => {
      localStorage.setItem('email-snapshot', JSON.stringify({ v: 4, account: 'alice@mail.example', mailboxes: MAILBOXES }));
      forgetMailSnapshot('bob@mail.example');
      expect(localStorage.getItem('email-snapshot')).not.toBeNull();
      forgetMailSnapshot('alice@mail.example');
      expect(localStorage.getItem('email-snapshot')).toBeNull();
    });
  });

  // A client's late answer doesn't land on the client that replaced it.
  describe('a list answer from a client that was replaced', () => {
    const auth = useAuthStore.getState();
    afterEach(() => {
      useAuthStore.setState(auth, true);
      useEmailStore.setState(useEmailStore.getInitialState(), true);
    });

    it('is dropped', async () => {
      const rows = [{ id: 'stale', mailboxIds: { inbox: true } }];
      let answer: (value: unknown) => void = () => {};
      const local = {
        getAccountId: () => 'acc',
        getEmails: vi.fn(() => new Promise((resolve) => { answer = resolve; })),
        getThreadEmailCounts: vi.fn(async () => ({})),
      };
      useAuthStore.setState({ client: local as never, activeAccountId: 'alice@mail.example' });
      useEmailStore.setState({ mailboxes: MAILBOXES as never, selectedMailbox: 'inbox', emails: [] });
      const fetching = useEmailStore.getState().fetchEmails(local as never, 'inbox');
      await vi.waitFor(() => expect(local.getEmails).toHaveBeenCalled());
      useAuthStore.setState({ client: { getAccountId: () => 'acc' } as never });
      answer({ emails: rows, hasMore: false, total: 1, state: 's1' });
      await fetching;
      expect(useEmailStore.getState().emails).toEqual([]);
    });
  });

  // The snapshot keeps the last plain folder that was open; a session that
  // ended in a unified view left Trash there, and every visit to "/" opened it.
  describe('email boot snapshot folder', () => {
    const FOLDERS = [
      { id: 'm-inbox', name: 'Inbox', role: 'inbox' },
      { id: 'm-trash', name: 'Trash', role: 'trash' },
      { id: 'shared-inbox', name: 'Inbox', role: 'inbox', isShared: true },
    ];
    const TRASH_ROWS = [{ id: 'e1', mailboxIds: { 'm-trash': true } }];

    function boot(path: string, snapshot: Record<string, unknown>) {
      window.history.replaceState(null, '', path);
      persistSession('alice@mail.example');
      localStorage.setItem('email-snapshot', JSON.stringify({ v: 4, account: 'alice@mail.example', ...snapshot }));
      return bootStore().getState();
    }

    afterEach(() => {
      window.history.replaceState(null, '', '/');
      // The link read at boot stays with the store module until a page applies it.
      settleStartMailLink();
    });

    it('opens the own inbox on a plain visit and drops rows cached for another folder', () => {
      const state = boot('/en', { mailboxes: FOLDERS, selectedMailbox: 'm-trash', emails: TRASH_ROWS, totalEmails: 1 });
      expect(state.mailboxes).toHaveLength(3);
      expect(state.selectedMailbox).toBe('m-inbox');
      expect(state.emails).toHaveLength(0);
    });

    it('keeps the cached rows when the snapshot is the inbox', () => {
      const state = boot('/', { mailboxes: FOLDERS, selectedMailbox: 'm-inbox', emails: [{ id: 'e2' }], totalEmails: 1 });
      expect(state.selectedMailbox).toBe('m-inbox');
      expect(state.emails.map(e => e.id)).toEqual(['e2']);
    });

    it('continues in the snapshot folder when a folder link is reloaded', () => {
      const state = boot('/webmail/en/mail/folder/trash', { mailboxes: FOLDERS, selectedMailbox: 'm-trash', emails: TRASH_ROWS, totalEmails: 1 });
      expect(state.selectedMailbox).toBe('m-trash');
      expect(state.emails).toHaveLength(1);
    });

    // The snapshot is shared by every tab: another tab left Trash in it, and
    // reloading the inbox here showed Trash's mail until the link swapped back.
    it('opens the folder a reloaded link names, not the one another tab left in the snapshot', () => {
      const state = boot('/de/mail/folder/inbox', { mailboxes: FOLDERS, selectedMailbox: 'm-trash', emails: TRASH_ROWS, totalEmails: 1 });
      expect(state.selectedMailbox).toBe('m-inbox');
      expect(state.emails).toHaveLength(0);
    });

    it('opens a linked folder by its id', () => {
      const state = boot('/mail/folder/shared-inbox', { mailboxes: FOLDERS, selectedMailbox: 'm-trash', emails: TRASH_ROWS });
      expect(state.selectedMailbox).toBe('shared-inbox');
      expect(state.emails).toHaveLength(0);
    });

    // Reloading a message of a shared account's inbox showed the own inbox,
    // and its mail, until the message was open.
    describe('for a message link', () => {
      const ACCOUNT_FOLDERS = [
        { id: 'm-inbox', name: 'Inbox', role: 'inbox', accountId: 'acc' },
        { id: 'shr:inbox', originalId: 'inbox', name: 'Inbox', role: 'inbox', accountId: 'shr', isShared: true },
        { id: 'shr:archive', originalId: 'archive', name: 'Archive', role: 'archive', accountId: 'shr', isShared: true },
      ];

      it('opens the inbox of the shared account the link names', () => {
        const state = boot('/en/mail/message/e9?owner=shr', { mailboxes: ACCOUNT_FOLDERS, selectedMailbox: 'm-inbox', emails: [{ id: 'e2' }] });
        expect(state.selectedMailbox).toBe('shr:inbox');
        expect(state.emails).toHaveLength(0);
      });

      // A reload of an open message: the folder it was opened from is the one saved.
      it('keeps the saved folder and its rows when it is in the link\'s account', () => {
        const state = boot('/en/mail/message/e9?owner=shr', { mailboxes: ACCOUNT_FOLDERS, selectedMailbox: 'shr:archive', emails: [{ id: 'e9' }] });
        expect(state.selectedMailbox).toBe('shr:archive');
        expect(state.emails.map(e => e.id)).toEqual(['e9']);
      });
    });

    it('starts in the own inbox when the linked folder is not in the snapshot', () => {
      const state = boot('/mail/folder/gone', { mailboxes: FOLDERS, selectedMailbox: 'm-trash', emails: TRASH_ROWS });
      expect(state.selectedMailbox).toBe('m-inbox');
      expect(state.emails).toHaveLength(0);
    });

    // Without the order the cached "unread first" page was drawn by date and
    // jumped when the live fetch re-sorted it.
    it('restores the order and sync state the cached rows were fetched with', () => {
      const listOrder = [{ criterion: 'unread', direction: 'desc' }];
      const emailListSync = { state: 's1', accountId: 'acc', mailboxId: 'm-inbox' };
      const state = boot('/', { mailboxes: FOLDERS, selectedMailbox: 'm-inbox', emails: [{ id: 'e2' }], listOrder, emailListSync });
      expect(state.listOrder).toEqual(listOrder);
      expect(state.emailListSync).toEqual(emailListSync);
    });

    // A snapshot that says "no more mail" beside rows its total does not cover
    // kept the inbox at one page across reloads: the delta catch-up after boot
    // never re-reads the total (#1364).
    it('re-reads a page whose saved total does not cover its rows', async () => {
      const rows = [{ id: 'e1' }, { id: 'e2' }];
      const emailListSync = { state: 's1', accountId: 'acc', mailboxId: 'm-inbox' };
      const state = boot('/', {
        mailboxes: FOLDERS, selectedMailbox: 'm-inbox', emails: rows, totalEmails: 0, hasMoreEmails: false, emailListSync,
      });
      expect(state.emails).toHaveLength(2);
      // The booted state, actions included, in the store the app uses.
      useEmailStore.setState(state, true);
      const settings = useSettingsStore.getState().emailsPerPage;
      useSettingsStore.setState({ emailsPerPage: 2 });
      const client = makeClientDouble({
        getAccountId: () => 'acc',
        hasClientFeature: (feature: string) => feature === 'emailChanges',
        getEmailChanges: vi.fn(async () => ({ oldState: 's1', newState: 's1', hasMoreChanges: false, created: [], updated: [], destroyed: [], updatedProperties: null })),
        getEmails: vi.fn(async () => ({ emails: rows, hasMore: true, total: 10853, state: 's1' })),
        getThreadEmailCounts: vi.fn(async () => ({})),
      });
      try {
        await useEmailStore.getState().fetchEmails(client as never, 'm-inbox', { background: true });
        expect(client.getEmails).toHaveBeenCalled();
        expect(useEmailStore.getState().totalEmails).toBe(10853);
        expect(useEmailStore.getState().hasMoreEmails).toBe(true);
      } finally {
        useSettingsStore.setState({ emailsPerPage: settings });
        useEmailStore.setState(useEmailStore.getInitialState(), true);
      }
    });

    // An older build may have written the team notes folder of a group account.
    it('never brings back a team notes folder', () => {
      const notes = { id: 'g:notes', name: 'Team notes', isShared: true };
      const state = boot('/', { mailboxes: [...FOLDERS, notes], selectedMailbox: 'm-inbox' });
      expect(state.mailboxes.map((m) => m.id)).toEqual(['m-inbox', 'm-trash', 'shared-inbox']);
    });

    it('keeps the snapshot folder when the account has no inbox of its own', () => {
      const state = boot('/', { mailboxes: FOLDERS.slice(1), selectedMailbox: 'm-trash', emails: TRASH_ROWS });
      expect(state.selectedMailbox).toBe('m-trash');
    });
  });
});
