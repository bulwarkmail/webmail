import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { useEmailStore } from '@/stores/email-store';
import { useAuthStore } from '@/stores/auth-store';
import { useSettingsStore } from '@/stores/settings-store';
import { useMessageListTabsStore } from '@/stores/message-list-tabs-store';
import { DEFAULT_SEARCH_FILTERS, type SearchFilters } from '@/lib/jmap/search-utils';
import { clearAllHooks, emailHooks } from '@/lib/plugin-hooks';
import { emailSummary } from '@/lib/plugin-projection';
import { flushOpenAnnouncement } from '@/stores/email/slices/selection';
import { usePolicyStore } from '@/stores/policy-store';
import { resetListFilters, setListFilterActive, setPluginListFilters } from '@/lib/plugin-sandbox/list-filters';
import { confirmGroups, resetConfirmedGroups } from '@/lib/plugin-sandbox/account-kind';
import { makeClientDouble } from '@/lib/__tests__/helpers/client-double';
import { ensureArchiveMailbox } from '@/stores/email/archive';
import { emailKeyFor } from '@/lib/thread-utils';
import { SEARCH_SCOPE_ALL_FOLDERS } from '@/lib/search-scope-folders';
import { LIST_HOOK_BUDGET_MS } from '@/stores/email/scheduled';
import { forgetFolderLists } from '@/lib/folder-list-cache';
import { invalidateUnifiedMailboxes } from '@/stores/email/account-clients';
import type { Email, Mailbox } from '@/lib/jmap/types';
import type { StateChange } from '@/lib/jmap/core/protocol';
import type { IJMAPClient } from '@/lib/jmap/client-interface';
import type { ExternalSearchResult } from '@/lib/plugin-types';

// The plugin hooks the email store calls: sync, open and close, lists, folders, organizing, search and selection.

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

describe('plugin sync hooks', () => {
  beforeAll(freshStores);

  // Sync hooks: new mail in the Inbox, live-update connection, and the
  // syncing/idle/error cycle of a push or poll.

  function makeMailbox(overrides: Partial<Mailbox>): Mailbox {
    return {
      id: 'inbox', name: 'Inbox', sortOrder: 0, totalEmails: 0, unreadEmails: 0,
      totalThreads: 0, unreadThreads: 0, isSubscribed: true, isShared: false, ...overrides,
    } as Mailbox;
  }

  function makeEmail(id: string, overrides: Partial<Email> = {}): Email {
    return {
      id, threadId: `t-${id}`, subject: id, receivedAt: '2026-01-01T00:00:00Z',
      keywords: {}, mailboxIds: { inbox: true }, from: [{ name: 'A', email: 'a@x.test' }], ...overrides,
    } as Email;
  }

  const serverEmails: Record<string, Email> = {
    arrived: makeEmail('arrived'),
    draft: makeEmail('draft', { keywords: { $draft: true } }),
    sent: makeEmail('sent', { mailboxIds: { sent: true } }),
    movedIn: makeEmail('movedIn'),
    old: makeEmail('old'),
    inTab: makeEmail('inTab'),
  };

  let client: IJMAPClient;

  function change(state: string): StateChange {
    return { '@type': 'StateChange', changed: { me: { Email: state } } } as StateChange;
  }

  /** Let the void-ed new-mail check finish. */
  const settle = () => new Promise(resolve => setTimeout(resolve, 20));

  beforeEach(() => {
    clearAllHooks();
    client = {
      getAccountId: () => 'me',
      hasClientFeature: (feature: string) => feature === 'emailChanges',
      getEmailChanges: vi.fn().mockResolvedValue({
        oldState: 's0', newState: 's1', hasMoreChanges: false,
        created: ['arrived', 'draft', 'sent'], updated: ['movedIn'], destroyed: [], updatedProperties: null,
      }),
      getSomeEmails: vi.fn().mockImplementation(async (ids: string[]) => ids.map(id => serverEmails[id]).filter(Boolean)),
      getEmails: vi.fn().mockResolvedValue({ emails: [], hasMore: false, total: 0, state: 's1' }),
      getMaxObjectsInGet: () => 500,
      getThreads: vi.fn().mockResolvedValue([]),
    } as unknown as IJMAPClient;
    useAuthStore.setState({ activeAccountId: 'acct', getClientForAccount: () => client as never } as never);
    useSettingsStore.setState({ emailsPerPage: 50, emailKeywords: [] } as never);
    useEmailStore.setState({
      mailboxes: [makeMailbox({ id: 'inbox', role: 'inbox' }), makeMailbox({ id: 'sent', role: 'sent' })],
      accountMailboxes: {},
      viewingAccountId: null,
      selectedMailbox: 'inbox',
      selectedKeyword: null,
      isUnifiedView: false,
      isScheduledView: false,
      crossView: null,
      searchQuery: '',
      searchFilters: { ...DEFAULT_SEARCH_FILTERS },
      emails: [],
      emailListSync: null,
      isPushConnected: false,
    });
  });

  afterEach(() => clearAllHooks());

  describe('onNewEmailReceived', () => {
    it('reports each message created in the Inbox, and not drafts, other folders or moves', async () => {
      // A baseline other tests have not advanced yet.
      useEmailStore.setState({ emailListSync: { state: 's0', accountId: 'me', mailboxId: 'inbox' } });
      vi.mocked(client.getEmailChanges!).mockResolvedValue({
        oldState: 's0', newState: 's1', hasMoreChanges: false,
        created: ['arrived', 'draft', 'sent'], updated: ['movedIn'], destroyed: [], updatedProperties: null,
      });
      const received = vi.fn();
      emailHooks.onNewEmailReceived.register('t', received);

      await useEmailStore.getState().handleStateChange(change('s1'), client);
      await settle();

      expect(received).toHaveBeenCalledTimes(1);
      expect(received).toHaveBeenCalledWith(emailSummary(serverEmails.arrived));
      expect(client.getEmailChanges).toHaveBeenCalledWith('s0', undefined, expect.any(Number));

      // The same state again reports nothing new.
      await useEmailStore.getState().handleStateChange(change('s1'), client);
      await settle();
      expect(received).toHaveBeenCalledTimes(1);
    });

    it('reports nothing for what was there before the first sync state (the initial load)', async () => {
      const received = vi.fn();
      emailHooks.onNewEmailReceived.register('t', received);
      // A fresh account: no list baseline, so the first push only sets one.
      useAuthStore.setState({ activeAccountId: 'fresh' } as never);
      const freshClient = { ...client, getAccountId: () => 'fresh' } as IJMAPClient;
      vi.mocked(client.getEmailChanges!).mockResolvedValue({
        oldState: 'f0', newState: 'f1', hasMoreChanges: false,
        created: ['old'], updated: [], destroyed: [], updatedProperties: null,
      });

      await useEmailStore.getState().handleStateChange(
        { '@type': 'StateChange', changed: { fresh: { Email: 'f1' } } } as StateChange, freshClient,
      );
      await settle();

      expect(received).not.toHaveBeenCalled();
    });

    it('reports the first new mail after loading a category tab, which the list itself cannot delta-sync', async () => {
      const tabs = useMessageListTabsStore.getState();
      useMessageListTabsStore.setState({ getCategoryFilter: () => ({ hasKeyword: '$category_primary' }) } as never);
      try {
        const received = vi.fn();
        emailHooks.onNewEmailReceived.register('t', received);
        useAuthStore.setState({ activeAccountId: 'tabs' } as never);
        const tabsClient = { ...client, getAccountId: () => 'tabs', keepsServerTextOrder: () => true } as unknown as IJMAPClient;
        vi.mocked(client.getEmails).mockResolvedValue({ emails: [], hasMore: false, total: 0, state: 't0' } as never);
        await useEmailStore.getState().fetchEmails(tabsClient, 'inbox');
        expect(useEmailStore.getState().emailListSync).toBeNull();
        vi.mocked(client.getEmailChanges!).mockResolvedValue({
          oldState: 't0', newState: 't1', hasMoreChanges: false,
          created: ['inTab'], updated: [], destroyed: [], updatedProperties: null,
        });

        await useEmailStore.getState().handleStateChange(
          { '@type': 'StateChange', changed: { tabs: { Email: 't1' } } } as StateChange, tabsClient,
        );
        await settle();

        expect(client.getEmailChanges).toHaveBeenCalledWith('t0', undefined, expect.any(Number));
        expect(received).toHaveBeenCalledWith(emailSummary(serverEmails.inTab));
      } finally {
        useMessageListTabsStore.setState({ getCategoryFilter: tabs.getCategoryFilter } as never);
      }
    });
  });

  describe('onSyncStateChange', () => {
    it('goes syncing then idle around a state change', async () => {
      const states = vi.fn();
      emailHooks.onSyncStateChange.register('t', states);

      await useEmailStore.getState().handleStateChange({ '@type': 'StateChange', changed: {} } as StateChange, client);

      expect(states.mock.calls).toEqual([[{ state: 'syncing' }], [{ state: 'idle' }]]);
    });

    it('reports an error when handling the change failed', async () => {
      const states = vi.fn();
      emailHooks.onSyncStateChange.register('t', states);
      const broken = { ...client, getAccountId: () => { throw new Error('session gone'); } } as IJMAPClient;

      await useEmailStore.getState().handleStateChange({ '@type': 'StateChange', changed: {} } as StateChange, broken);

      expect(states.mock.calls).toEqual([[{ state: 'syncing' }], [{ state: 'error', error: 'session gone' }]]);
    });
  });

  describe('onPushConnectionChange', () => {
    it('reports when live updates connect and drop, not repeats', () => {
      const connection = vi.fn();
      emailHooks.onPushConnectionChange.register('t', connection);

      useEmailStore.getState().setPushConnected(true);
      useEmailStore.getState().setPushConnected(true);
      useEmailStore.getState().setPushConnected(false);

      expect(connection.mock.calls).toEqual([[{ connected: true }], [{ connected: false }]]);
    });
  });
});

describe('open close hooks', () => {
  beforeAll(freshStores);

  const email = (id: string) => ({
    id, threadId: `t-${id}`, mailboxIds: { inbox: true }, keywords: {}, subject: `Subject ${id}`,
    from: [{ name: 'Bob', email: 'bob@example.org' }], to: [], receivedAt: '2026-10-01T00:00:00Z',
    preview: 'p', size: 1, hasAttachment: false, blobId: 'raw-blob',
  } as unknown as Email);
  const full = (id: string) => ({
    ...email(id),
    textBody: [{ partId: '1', type: 'text/plain' }],
    bodyValues: { 1: { value: `body ${id}`, isTruncated: false, isEncodingProblem: false } },
  } as unknown as Email);

  beforeEach(() => {
    clearAllHooks();
    useEmailStore.setState({ selectedEmail: null });
  });

  describe('message open and close hooks', () => {
    it('hands plugins plain views, not the store object', () => {
      const opened = vi.fn();
      const closed = vi.fn();
      emailHooks.onEmailOpen.register('t', opened);
      emailHooks.onEmailClose.register('t', closed);

      useEmailStore.getState().selectEmail(email('a'));
      flushOpenAnnouncement();
      useEmailStore.getState().selectEmail(email('b'));
      flushOpenAnnouncement();

      expect(opened).toHaveBeenCalledTimes(2);
      expect(opened.mock.calls[0][0]).toMatchObject({ id: 'a', subject: 'Subject a', from: [{ name: 'Bob', email: 'bob@example.org' }] });
      expect(opened.mock.calls[0][0]).not.toHaveProperty('blobId');
      expect(closed).toHaveBeenCalledWith({ emailId: 'a' });
    });

    // The view went to every plugin with the hook (a copy each, on the page's
    // thread) in the click's own task, before the reader drew the body: with
    // all official plugins the body came 90-130 ms later on a desktop.
    it('tells plugins after the body has been drawn, not in the click', async () => {
      const opened = vi.fn();
      emailHooks.onEmailOpen.register('t', opened);
      useEmailStore.getState().selectEmail(full('a'));
      expect(opened).not.toHaveBeenCalled();
      await vi.waitFor(() => expect(opened).toHaveBeenCalledTimes(1));
      expect(opened.mock.calls[0][0]).toMatchObject({ id: 'a', text: 'body a' });
    });

    it('tells plugins nothing of a message closed before it was drawn', async () => {
      const opened = vi.fn();
      const closed = vi.fn();
      emailHooks.onEmailOpen.register('t', opened);
      emailHooks.onEmailClose.register('t', closed);
      useEmailStore.getState().selectEmail(full('a'));
      useEmailStore.getState().selectEmail(full('b'));
      await vi.waitFor(() => expect(opened).toHaveBeenCalledTimes(1));
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(opened.mock.calls.map(([view]) => (view as { id: string }).id)).toEqual(['b']);
      expect(closed).not.toHaveBeenCalled();
    });
  });

  describe('the next message after a move (#1975)', () => {
    const folder = (id: string, role: string) => ({
      id, name: role, role, sortOrder: 0, totalEmails: 0, unreadEmails: 0, totalThreads: 0, unreadThreads: 0, isSubscribed: true,
    } as Mailbox);
    let client: IJMAPClient;
    let heard: string[];

    beforeEach(() => {
      client = {
        getAccountId: () => 'me',
        moveEmail: vi.fn().mockResolvedValue(undefined),
        moveToTrash: vi.fn().mockResolvedValue(undefined),
        getEmail: vi.fn(async (id: string) => full(id)),
      } as unknown as IJMAPClient;
      useAuthStore.setState({ activeAccountId: 'acct', getClientForAccount: () => client as never } as never);
      useSettingsStore.setState({ deleteAction: 'trash', permanentlyDeleteJunk: false } as never);
      useEmailStore.setState({
        mailboxes: [folder('inbox', 'inbox'), folder('archive', 'archive'), folder('trash', 'trash')],
        accountMailboxes: {}, viewingAccountId: null, selectedMailbox: 'inbox', selectedKeyword: null,
        isUnifiedView: false, unifiedRole: null, crossView: null, searchQuery: '', searchMailboxId: 'inbox',
        emails: [email('a'), email('b')], selectedEmail: full('a'), selectedEmailKeys: new Set(),
        threadEmailsCache: new Map(), processingReadStatus: new Set(), error: null,
      } as never);
      heard = [];
      emailHooks.onEmailOpen.register('t', ((view: { id: string }) => { heard.push(`open ${view.id}`); }) as never);
      emailHooks.onEmailClose.register('t', ((event: { emailId: string }) => { heard.push(`close ${event.emailId}`); }) as never);
      // 'a' was drawn: the plugins heard it open.
      flushOpenAnnouncement();
      heard.length = 0;
    });

    it('closes the moved message and opens the next one once it arrives', async () => {
      await useEmailStore.getState().moveToMailbox(client, 'a', 'archive');
      expect(useEmailStore.getState().selectedEmail?.id).toBe('b');
      // The next row is in the reader, its message still on its way.
      expect(heard).toEqual(['close a']);

      await useEmailStore.getState().fetchEmailContent(client, 'b');
      flushOpenAnnouncement();
      expect(heard).toEqual(['close a', 'open b']);
    });

    it('closes a deleted message with nothing left to open', async () => {
      useEmailStore.setState({ emails: [email('a')] });
      await useEmailStore.getState().deleteEmail(client, 'a');
      expect(useEmailStore.getState().selectedEmail).toBeNull();
      expect(heard).toEqual(['close a']);
    });
  });
});

describe('open email', () => {
  beforeAll(freshStores);

  // Opening a message shows its list row at once (beginOpenEmail) and swaps in
  // the fetched message when it lands (finishOpenEmail). Plugins hear the open
  // once, with the full message, and the close of whatever was open before.

  const row = (id: string): Email => ({
    id, threadId: `t-${id}`, mailboxIds: { inbox: true }, keywords: {}, subject: `Subject ${id}`,
    receivedAt: '2026-10-01T00:00:00Z', from: [], to: [], preview: 'preview', size: 1, hasAttachment: false,
  } as Email);
  const full = (id: string): Email => ({
    ...row(id),
    textBody: [{ partId: '1', type: 'text/plain' }],
    bodyValues: { 1: { value: 'body text' } },
  } as unknown as Email);

  describe('opening a message from the list', () => {
    const opened: string[] = [];
    const closed: string[] = [];
    let offOpen: () => void;
    let offClose: () => void;

    beforeEach(() => {
      const openReg = emailHooks.onEmailOpen.register('test', ((view: { id: string; text?: string }) => { opened.push(`${view.id}:${view.text ?? ''}`); }) as never);
      const closeReg = emailHooks.onEmailClose.register('test', ((e: { emailId: string }) => { closed.push(e.emailId); }) as never);
      offOpen = () => openReg.dispose();
      offClose = () => closeReg.dispose();
      useEmailStore.setState({ selectedEmail: full('a'), isLoadingEmail: false });
      // Plugins hear an open once the body is drawn (flushOpenAnnouncement does what the paint does).
      flushOpenAnnouncement();
      // Only what the test does: putting 'a' on screen is heard too.
      opened.length = 0;
      closed.length = 0;
    });
    afterEach(() => { offOpen(); offClose(); });

    it('shows the row and its loading state in one write, then the fetched message', () => {
      // Every state the subscribers see: never the row without its loading
      // state (that would be a render with an empty body), never two writes.
      const seen: string[] = [];
      const unsubscribe = useEmailStore.subscribe((state, prev) => {
        if (state.selectedEmail !== prev.selectedEmail || state.isLoadingEmail !== prev.isLoadingEmail) {
          seen.push(`${state.selectedEmail?.id}:${state.isLoadingEmail}`);
        }
      });
      useEmailStore.getState().beginOpenEmail(row('b'));
      unsubscribe();

      expect(seen).toEqual(['b:true']);
      expect(useEmailStore.getState()).toMatchObject({ selectedEmail: { id: 'b' }, isLoadingEmail: true });
      expect(closed).toEqual(['a']);
      // No open for the row: it has no body, headers or attachments yet.
      expect(opened).toEqual([]);

      useEmailStore.getState().finishOpenEmail(full('b'));
      flushOpenAnnouncement();
      expect(useEmailStore.getState()).toMatchObject({ selectedEmail: { id: 'b', bodyValues: { 1: { value: 'body text' } } }, isLoadingEmail: false });
      expect(opened).toEqual(['b:body text']);
      expect(closed).toEqual(['a']);
    });

    it('reopens what was open before when the fetch fails', () => {
      const previous = useEmailStore.getState().selectedEmail;
      useEmailStore.getState().beginOpenEmail(row('b'));
      useEmailStore.getState().abandonOpenEmail(previous);
      flushOpenAnnouncement();

      expect(useEmailStore.getState()).toMatchObject({ selectedEmail: previous, isLoadingEmail: false });
      expect(opened).toEqual(['a:body text']);
    });

    it('announces close and open when the message comes without a row shown first', () => {
      useEmailStore.getState().finishOpenEmail(full('c'));
      flushOpenAnnouncement();
      expect(closed).toEqual(['a']);
      expect(opened).toEqual(['c:body text']);
    });
  });
});

describe('a plugin that asks for the list to be drawn again', () => {
  beforeAll(freshStores);
  afterEach(() => clearAllHooks());

  it('does not bring back the messages of the folder left meanwhile', async () => {
    const row = (id: string) => ({ id, threadId: id, keywords: {}, mailboxIds: {} }) as unknown as Email;
    let answer!: () => void;
    const asked = new Promise<void>((resolve) => { answer = resolve; });
    const seen = vi.fn();
    emailHooks.onEmailsFetched.register('t', async (emails: Email[]) => {
      seen(emails.map((e) => e.id));
      if (emails[0]?.id === 'inbox-1') await asked;
      return emails.map((e) => ({ ...e, subject: 'drawn again' }));
    });
    useEmailStore.setState({ emails: [row('inbox-1')] });
    window.dispatchEvent(new CustomEvent('plugin:rerender-fetched-emails'));
    await vi.waitFor(() => expect(seen).toHaveBeenCalledWith(['inbox-1']));

    useEmailStore.setState({ emails: [row('archive-1')] });
    answer();

    await vi.waitFor(() => expect(useEmailStore.getState().emails).toEqual([expect.objectContaining({ id: 'archive-1', subject: 'drawn again' })]));
  });
});

describe('plugin list filters', () => {
  beforeAll(freshStores);

  // Plugins' list filters (api.ui.setListFilters): a filter the user turned on
  // is part of the folder's query, only in the folders it applies to, and
  // leaves it again when turned off.

  const teamInbox = { id: 'ch:a', originalId: 'a', role: 'inbox', isShared: true, accountId: 'ch' } as unknown as Mailbox;
  const ownInbox = { id: 'a', role: 'inbox', isShared: false } as Mailbox;

  function email(id: string, keywords: Record<string, boolean> = {}): Email {
    return {
      id, threadId: `thread-${id}`, mailboxIds: { a: true }, keywords,
      subject: id, receivedAt: '2026-10-01T00:00:00Z', from: [{ email: 'sender@example.com' }], to: [],
      preview: '', size: 1, hasAttachment: false,
    } as Email;
  }

  // Plugins hear "group" once the server confirmed the account is one.
  async function signIn(c: IJMAPClient) {
    useAuthStore.setState({ client: c });
    await confirmGroups(c);
  }

  function client(rows: Email[] = []) {
    return makeClientDouble({
      getEmails: vi.fn(async () => ({ emails: rows, total: rows.length, hasMore: false, state: 's' })),
      getThreads: vi.fn(async () => []),
      getAccountId: () => 'ci',
      getAccountInfo: (id: string) => (id === 'ch' ? { name: 'org-team@example.org', isPersonal: false, isReadOnly: false, accountCapabilities: {} } : null),
      getSharedAccounts: () => [{ id: 'ci', name: 'org-alice@example.org', isPrimary: true, capabilities: { mail: true } }, { id: 'ch', name: 'org-team@example.org', isPrimary: false, capabilities: { mail: true } }],
      getPrincipalTypes: async () => ({ ch: 'group' }),
      batchUpdateKeywords: vi.fn(async () => undefined),
    }) as unknown as IJMAPClient;
  }

  beforeEach(() => {
    resetListFilters();
    resetConfirmedGroups();
    useAuthStore.setState(useAuthStore.getInitialState());
    useMessageListTabsStore.setState(useMessageListTabsStore.getInitialState());
    useSettingsStore.setState({
      emailsPerPage: 25, messageListOrder: [], messageListOrderScope: 'inbox',
      notificationMutes: { accounts: [], mailboxes: {} },
    });
    useEmailStore.setState({ ...useEmailStore.getInitialState(), selectedMailbox: 'ch:a', mailboxes: [ownInbox, teamInbox] });
    setPluginListFilters('team-inbox', 'Team inbox', [
      { id: 'open', label: 'Open', notKeyword: '$done', accounts: ['group'] },
      { id: 'mine', label: 'Assigned to me', hasKeyword: '$assigned:ci', accounts: ['group'] },
    ]);
  });

  afterEach(() => {
    resetListFilters();
    usePolicyStore.setState({ subject: null });
  });

  describe('plugin list filters in the folder query', () => {
    it('queries a team folder with the filters that are on, and without them once removed', async () => {
      const c = client();
      await signIn(c);
      await useEmailStore.getState().fetchEmails(c, 'ch:a');
      expect(vi.mocked(c.getEmails).mock.calls[0][6]).toBeUndefined();

      setListFilterActive('team-inbox:open');
      setListFilterActive('team-inbox:mine');
      await useEmailStore.getState().fetchEmails(c, 'ch:a');
      expect(vi.mocked(c.getEmails).mock.calls[1][0]).toBe('a');
      expect(vi.mocked(c.getEmails).mock.calls[1][1]).toBe('ch');
      expect(vi.mocked(c.getEmails).mock.calls[1][6]).toEqual({
        operator: 'AND', conditions: [{ hasKeyword: '$assigned:ci' }, { notKeyword: '$done' }],
      });

      setListFilterActive('team-inbox:mine', false);
      await useEmailStore.getState().fetchEmails(c, 'ch:a');
      expect(vi.mocked(c.getEmails).mock.calls[2][6]).toEqual({ notKeyword: '$done' });
    });

    it('leaves the user\'s own folders alone', async () => {
      const c = client();
      await signIn(c);
      setListFilterActive('team-inbox:open');
      useEmailStore.setState({ selectedMailbox: 'a' });
      await useEmailStore.getState().fetchEmails(c, 'a');
      expect(vi.mocked(c.getEmails).mock.calls[0][6]).toBeUndefined();
    });

    it('loads the list again when a message changes a keyword an active filter tests', async () => {
      const c = client([email('m1')]);
      await signIn(c);
      setListFilterActive('team-inbox:open');
      await useEmailStore.getState().fetchEmails(c, 'ch:a');
      const calls = vi.mocked(c.getEmails).mock.calls.length;
      await useEmailStore.getState().patchEmailKeywords(c, 'm1', { $done: true });
      await vi.waitFor(() => expect(vi.mocked(c.getEmails).mock.calls.length).toBeGreaterThan(calls));
      expect(vi.mocked(c.getEmails).mock.calls.at(-1)?.[6]).toEqual({ notKeyword: '$done' });
    });

    it('filters a refresh and the next page the same way', async () => {
      const c = client([email('m1')]);
      await signIn(c);
      setListFilterActive('team-inbox:open');
      await useEmailStore.getState().fetchEmails(c, 'ch:a');
      const before = vi.mocked(c.getEmails).mock.calls.length;
      await useEmailStore.getState().refreshCurrentMailbox(c);
      expect(vi.mocked(c.getEmails).mock.calls.length).toBeGreaterThan(before);
      expect(vi.mocked(c.getEmails).mock.calls.at(-1)?.[6]).toEqual({ notKeyword: '$done' });

      useEmailStore.setState({ hasMoreEmails: true, isLoadingMore: false });
      const beforeMore = vi.mocked(c.getEmails).mock.calls.length;
      await useEmailStore.getState().loadMoreEmails(c);
      expect(vi.mocked(c.getEmails).mock.calls.length).toBeGreaterThan(beforeMore);
      expect(vi.mocked(c.getEmails).mock.calls.at(-1)?.[6]).toEqual({ notKeyword: '$done' });
    });

    it('leaves a tag view alone', async () => {
      const c = client();
      await signIn(c);
      setListFilterActive('team-inbox:open');
      useEmailStore.setState({ selectedKeyword: 'work' });
      await useEmailStore.getState().fetchEmails(c, 'ch:a');
      expect(vi.mocked(c.getEmails).mock.calls.length).toBeGreaterThan(0);
      for (const args of vi.mocked(c.getEmails).mock.calls) expect(JSON.stringify(args[6] ?? null)).not.toContain('$done');
    });

    it('applies nothing to a team folder before the server confirmed it is a group', async () => {
      const c = makeClientDouble({ ...client(), getPrincipalTypes: async () => null }) as unknown as IJMAPClient;
      await signIn(c);
      setListFilterActive('team-inbox:open');
      await useEmailStore.getState().fetchEmails(c, 'ch:a');
      expect(vi.mocked(c.getEmails).mock.calls[0][6]).toBeUndefined();
    });
  });
});

describe('plugin mailbox hooks', () => {
  beforeAll(freshStores);

  // Folder hooks: create, rename, delete, empty, the refreshed folder list and
  // the storage quota.

  function makeMailbox(overrides: Partial<Mailbox>): Mailbox {
    return {
      id: 'inbox',
      name: 'Inbox',
      sortOrder: 0,
      totalEmails: 0,
      unreadEmails: 0,
      totalThreads: 0,
      unreadThreads: 0,
      isSubscribed: true,
      isShared: false,
      myRights: { mayRename: true, mayDelete: true },
      ...overrides,
    } as Mailbox;
  }

  const mailboxes = [
    makeMailbox({ id: 'inbox', role: 'inbox', totalEmails: 4, unreadEmails: 1 }),
    makeMailbox({ id: 'projects', name: 'Projects', parentId: 'inbox' }),
    makeMailbox({ id: 'junk', name: 'Junk', role: 'junk', totalEmails: 7 }),
    makeMailbox({ id: 'trash', name: 'Trash', role: 'trash' }),
  ];

  let client: IJMAPClient;

  beforeEach(() => {
    clearAllHooks();
    client = makeClientDouble({
      getAccountId: () => 'me',
      createMailbox: vi.fn().mockResolvedValue(makeMailbox({ id: 'new-1', name: 'Receipts' })),
      updateMailbox: vi.fn().mockResolvedValue(undefined),
      deleteMailbox: vi.fn().mockResolvedValue(undefined),
      emptyMailbox: vi.fn().mockResolvedValue(undefined),
      moveMailboxContents: vi.fn().mockResolvedValue(undefined),
      getAllMailboxes: vi.fn().mockResolvedValue(mailboxes),
      // A fresh object per read, as from the server.
      getQuota: vi.fn().mockImplementation(async () => ({ used: 50, total: 200 })),
      markMailboxAsRead: vi.fn().mockResolvedValue(2),
      markAllAsRead: vi.fn().mockResolvedValue(5),
      queryEmailFields: vi.fn().mockResolvedValue([{ id: 'u1' }, { id: 'u2' }]),
      batchMarkAsRead: vi.fn().mockResolvedValue(undefined),
      getMailboxes: vi.fn().mockResolvedValue(mailboxes),
      fetchTagCounts: vi.fn(),
    }) as unknown as IJMAPClient;
    useAuthStore.setState({ activeAccountId: 'acct', getClientForAccount: () => client as never } as never);
    useSettingsStore.setState({ deleteAction: 'trash' } as never);
    useEmailStore.setState({
      mailboxes,
      accountMailboxes: {},
      viewingAccountId: null,
      selectedMailbox: 'inbox',
      emails: [],
      quota: null,
      error: null,
    });
  });

  afterEach(() => clearAllHooks());

  describe('folder hooks', () => {
    it('asks before creating a folder and reports the new folder', async () => {
      const before = vi.fn(() => true);
      const after = vi.fn();
      emailHooks.onBeforeMailboxCreate.register('t', before);
      emailHooks.onMailboxCreate.register('t', after);

      expect(await useEmailStore.getState().createMailbox(client, 'Receipts', 'inbox')).toBe(true);

      expect(before).toHaveBeenCalledWith({ name: 'Receipts', parentId: 'inbox' });
      expect(after).toHaveBeenCalledWith({ mailboxId: 'new-1', name: 'Receipts', parentId: 'inbox' });
    });

    it('creates nothing when a plugin refuses', async () => {
      const after = vi.fn();
      emailHooks.onBeforeMailboxCreate.register('t', () => false);
      emailHooks.onMailboxCreate.register('t', after);

      expect(await useEmailStore.getState().createMailbox(client, 'Receipts')).toBe(false);

      expect(client.createMailbox).not.toHaveBeenCalled();
      expect(after).not.toHaveBeenCalled();
    });

    it('does not report a folder the server refused to create', async () => {
      vi.mocked(client.createMailbox).mockRejectedValue(new Error('nope'));
      const after = vi.fn();
      emailHooks.onMailboxCreate.register('t', after);

      await expect(useEmailStore.getState().createMailbox(client, 'Receipts')).rejects.toThrow('nope');
      expect(after).not.toHaveBeenCalled();
    });

    it('reports a rename with the previous name', async () => {
      const before = vi.fn(() => true);
      const after = vi.fn();
      emailHooks.onBeforeMailboxRename.register('t', before);
      emailHooks.onMailboxRename.register('t', after);

      expect(await useEmailStore.getState().renameMailbox(client, 'projects', 'Work')).toBe(true);

      expect(before).toHaveBeenCalledWith({ mailboxId: 'projects', name: 'Work' });
      expect(after).toHaveBeenCalledWith({ mailboxId: 'projects', name: 'Work', previousName: 'Projects' });
    });

    it('keeps the name when a plugin refuses a rename', async () => {
      emailHooks.onBeforeMailboxRename.register('t', () => false);

      expect(await useEmailStore.getState().renameMailbox(client, 'projects', 'Work')).toBe(false);

      expect(client.updateMailbox).not.toHaveBeenCalled();
      expect(useEmailStore.getState().mailboxes.find(m => m.id === 'projects')?.name).toBe('Projects');
    });

    it('asks before deleting a folder and reports it', async () => {
      const before = vi.fn(() => true);
      const after = vi.fn();
      emailHooks.onBeforeMailboxDelete.register('t', before);
      emailHooks.onMailboxDelete.register('t', after);

      expect(await useEmailStore.getState().deleteMailbox(client, 'projects')).toBe(true);

      expect(before).toHaveBeenCalledWith({ mailboxId: 'projects', name: 'Projects' });
      expect(after).toHaveBeenCalledWith({ mailboxId: 'projects', name: 'Projects' });
    });

    it('keeps a folder a plugin refuses to delete', async () => {
      emailHooks.onBeforeMailboxDelete.register('t', () => false);

      expect(await useEmailStore.getState().deleteMailbox(client, 'projects')).toBe(false);

      expect(client.deleteMailbox).not.toHaveBeenCalled();
      expect(useEmailStore.getState().mailboxes.some(m => m.id === 'projects')).toBe(true);
    });

    it('asks before emptying a folder and reports how many messages it held', async () => {
      const before = vi.fn(() => true);
      const after = vi.fn();
      emailHooks.onBeforeMailboxEmpty.register('t', before);
      emailHooks.onMailboxEmpty.register('t', after);

      expect(await useEmailStore.getState().emptyMailbox(client, 'junk')).toBe(true);

      expect(before).toHaveBeenCalledWith({ mailboxId: 'junk', role: 'junk' });
      expect(after).toHaveBeenCalledWith({ mailboxId: 'junk', role: 'junk', count: 7 });
    });

    it('leaves a folder full when a plugin refuses to empty it', async () => {
      const after = vi.fn();
      emailHooks.onBeforeMailboxEmpty.register('t', () => false);
      emailHooks.onMailboxEmpty.register('t', after);

      expect(await useEmailStore.getState().emptyMailbox(client, 'junk')).toBe(false);

      expect(client.emptyMailbox).not.toHaveBeenCalled();
      expect(useEmailStore.getState().mailboxes.find(m => m.id === 'junk')?.totalEmails).toBe(7);
      expect(after).not.toHaveBeenCalled();
    });

    it('hands plugins plain folder views on refresh', async () => {
      const refreshed = vi.fn();
      emailHooks.onMailboxesRefresh.register('t', refreshed);

      await useEmailStore.getState().fetchMailboxes(client);

      expect(refreshed).toHaveBeenCalledTimes(1);
      expect(refreshed.mock.calls[0][0][1]).toEqual({
        id: 'projects', name: 'Projects', role: null, totalEmails: 0, unreadEmails: 0, parentId: 'inbox',
      });
    });
  });

  describe('quota hook', () => {
    it('reports the quota when it was read and changed, not when it stayed the same', async () => {
      const changed = vi.fn();
      emailHooks.onQuotaChange.register('t', changed);

      await useEmailStore.getState().fetchQuota(client);
      await useEmailStore.getState().fetchQuota(client);
      vi.mocked(client.getQuota).mockImplementation(async () => ({ used: 60, total: 200 }));
      await useEmailStore.getState().fetchQuota(client);

      expect(changed.mock.calls).toEqual([
        [{ used: 50, total: 200, percentUsed: 25 }],
        [{ used: 60, total: 200, percentUsed: 30 }],
      ]);
    });
  });

  // Marking a whole folder read is one server call that doesn't say which
  // messages it touched, so plugins listening get the ids listed first.
  describe('marking a folder read', () => {
    it('uses the one bulk call when no plugin listens', async () => {
      expect(await useEmailStore.getState().markMailboxAsRead(client, 'inbox')).toBe(2);
      expect(client.markMailboxAsRead).toHaveBeenCalled();
      expect(client.queryEmailFields).not.toHaveBeenCalled();
    });

    it('asks plugins with the unread ids and tells them afterwards', async () => {
      const before = vi.fn(() => true);
      const after = vi.fn();
      emailHooks.onBeforeEmailReadStateChange.register('t', before);
      emailHooks.onEmailReadStateChange.register('t', after);

      expect(await useEmailStore.getState().markMailboxAsRead(client, 'inbox')).toBe(2);

      expect(client.queryEmailFields).toHaveBeenCalledWith({ inMailbox: 'inbox', notKeyword: '$seen' }, [], undefined, expect.any(Number));
      expect(before).toHaveBeenCalledWith({ emailIds: ['u1', 'u2'], read: true });
      expect(client.batchMarkAsRead).toHaveBeenCalledWith(['u1', 'u2'], true, undefined);
      expect(after).toHaveBeenCalledWith({ emailIds: ['u1', 'u2'], read: true });
      expect(client.markMailboxAsRead).not.toHaveBeenCalled();
    });

    it('leaves the folder unread when a plugin says no', async () => {
      emailHooks.onBeforeEmailReadStateChange.register('t', () => false);

      expect(await useEmailStore.getState().markMailboxAsRead(client, 'inbox')).toBeNull();
      expect(client.batchMarkAsRead).not.toHaveBeenCalled();
      expect(client.markMailboxAsRead).not.toHaveBeenCalled();
      expect(useEmailStore.getState().mailboxes.find(m => m.id === 'inbox')?.unreadEmails).toBe(1);
    });

    it('asks the same way for every folder at once', async () => {
      emailHooks.onBeforeEmailReadStateChange.register('t', () => false);

      expect(await useEmailStore.getState().markAllMailboxesAsRead(client)).toBeNull();
      expect(client.queryEmailFields).toHaveBeenCalledWith({ notKeyword: '$seen' }, [], undefined, expect.any(Number));
      expect(client.markAllAsRead).not.toHaveBeenCalled();
    });
  });

  describe('folders created outside the store', () => {
    it('asks before creating the Archive folder, and archives nothing when refused', async () => {
      emailHooks.onBeforeMailboxCreate.register('t', () => false);
      const refresh = vi.fn(async () => mailboxes);

      const archive = await ensureArchiveMailbox({ client, mailboxes, selectedMailboxId: 'inbox', refresh });

      expect(archive).toBeNull();
      expect(client.createMailbox).not.toHaveBeenCalled();
    });

    it('reports the Archive folder it created', async () => {
      const created = vi.fn();
      emailHooks.onMailboxCreate.register('t', created);
      const archive = makeMailbox({ id: 'archive', name: 'Archive', role: 'archive' });
      const refresh = vi.fn(async () => [...mailboxes, archive]);

      expect(await ensureArchiveMailbox({ client, mailboxes, selectedMailboxId: 'inbox', refresh })).toBe(archive);
      expect(client.createMailbox).toHaveBeenCalledWith('Archive', undefined, undefined, { role: 'archive' });
      expect(created).toHaveBeenCalledWith(expect.objectContaining({ name: 'Archive', parentId: null }));
    });
  });
});

describe('plugin organize hooks', () => {
  beforeAll(freshStores);

  // The organize hooks (delete, move, archive, spam, read, star, keywords) fire
  // from the store actions every button, menu and shortcut goes through.

  function makeMailbox(overrides: Partial<Mailbox>): Mailbox {
    return {
      id: 'inbox',
      name: 'Inbox',
      sortOrder: 0,
      totalEmails: 0,
      unreadEmails: 0,
      totalThreads: 0,
      unreadThreads: 0,
      isSubscribed: true,
      isShared: false,
      ...overrides,
    } as Mailbox;
  }

  function makeEmail(id: string, overrides: Partial<Email> = {}): Email {
    return {
      id,
      threadId: `t-${id}`,
      subject: id,
      receivedAt: '2026-01-01T00:00:00Z',
      keywords: { $seen: true },
      mailboxIds: { inbox: true },
      ...overrides,
    } as Email;
  }

  const mailboxes = [
    makeMailbox({ id: 'inbox', role: 'inbox' }),
    makeMailbox({ id: 'custom', name: 'Projects' }),
    makeMailbox({ id: 'archive', name: 'Archive', role: 'archive' }),
    makeMailbox({ id: 'archive-2026', name: '2026', parentId: 'archive' }),
    makeMailbox({ id: 'trash', name: 'Trash', role: 'trash' }),
    makeMailbox({ id: 'junk', name: 'Junk', role: 'junk' }),
  ];

  function makeClient(): IJMAPClient {
    return {
      getAccountId: () => 'me',
      moveToTrash: vi.fn().mockResolvedValue(undefined),
      deleteEmail: vi.fn().mockResolvedValue(undefined),
      batchDeleteEmails: vi.fn().mockResolvedValue(undefined),
      moveEmail: vi.fn().mockResolvedValue(undefined),
      batchMoveEmails: vi.fn().mockResolvedValue(undefined),
      batchArchiveEmails: vi.fn().mockResolvedValue(undefined),
      markAsRead: vi.fn().mockResolvedValue(undefined),
      batchMarkAsRead: vi.fn().mockResolvedValue(undefined),
      toggleStar: vi.fn().mockResolvedValue(undefined),
      batchUpdateKeywords: vi.fn().mockResolvedValue(undefined),
      setKeyword: vi.fn().mockResolvedValue(undefined),
      markAsSpam: vi.fn().mockResolvedValue(undefined),
      undoSpam: vi.fn().mockResolvedValue(undefined),
      getMailboxes: vi.fn().mockResolvedValue(mailboxes),
      getAllMailboxes: vi.fn().mockResolvedValue(mailboxes),
      getEmails: vi.fn().mockResolvedValue({ emails: [], hasMore: false, total: 0 }),
      getMaxObjectsInGet: () => 500,
      getThreads: vi.fn().mockResolvedValue([]),
    } as unknown as IJMAPClient;
  }

  let client: IJMAPClient;

  function openFolder(folderId: string, emails: Email[]) {
    useEmailStore.setState({
      mailboxes,
      accountMailboxes: {},
      viewingAccountId: null,
      selectedMailbox: folderId,
      selectedKeyword: null,
      isUnifiedView: false,
      unifiedRole: null,
      crossView: null,
      searchQuery: '',
      searchMailboxId: folderId,
      emails,
      selectedEmail: null,
      selectedEmailKeys: new Set(),
      threadEmailsCache: new Map(),
      processingReadStatus: new Set(),
      error: null,
    });
  }

  beforeEach(() => {
    clearAllHooks();
    client = makeClient();
    useAuthStore.setState({
      activeAccountId: 'acct',
      getClientForAccount: () => client as never,
    } as never);
    useSettingsStore.setState({ deleteAction: 'trash', permanentlyDeleteJunk: false, archiveMode: 'single' } as never);
  });

  afterEach(() => clearAllHooks());

  describe('delete hooks', () => {
    it('asks before moving to Trash and reports a non-permanent delete', async () => {
      openFolder('inbox', [makeEmail('e1')]);
      const order: string[] = [];
      const before = vi.fn(() => { order.push('before'); return true; });
      vi.mocked(client.moveToTrash).mockImplementation(async () => { order.push('server'); });
      const after = vi.fn();
      emailHooks.onBeforeEmailDelete.register('t', before);
      emailHooks.onAfterEmailDelete.register('t', after);

      expect(await useEmailStore.getState().deleteEmail(client, 'e1')).toBe(true);

      expect(before).toHaveBeenCalledWith({ emailIds: ['e1'], permanent: false });
      expect(order).toEqual(['before', 'server']);
      expect(after).toHaveBeenCalledTimes(1);
      expect(after).toHaveBeenCalledWith({ emailIds: ['e1'], permanent: false });
    });

    it('reports permanent when the message is destroyed', async () => {
      openFolder('inbox', [makeEmail('e1')]);
      // A listed message is destroyed by where it is or by this setting, not by a caller's flag.
      useSettingsStore.setState({ deleteAction: 'permanent' } as never);
      const after = vi.fn();
      emailHooks.onAfterEmailDelete.register('t', after);

      expect(await useEmailStore.getState().deleteEmail(client, 'e1', true)).toBe(true);

      expect(client.deleteEmail).toHaveBeenCalled();
      expect(after).toHaveBeenCalledWith({ emailIds: ['e1'], permanent: true });
    });

    it('stops when a plugin says no', async () => {
      openFolder('inbox', [makeEmail('e1')]);
      const after = vi.fn();
      emailHooks.onBeforeEmailDelete.register('t', () => false);
      emailHooks.onAfterEmailDelete.register('t', after);

      expect(await useEmailStore.getState().deleteEmail(client, 'e1')).toBe(false);

      expect(client.moveToTrash).not.toHaveBeenCalled();
      expect(useEmailStore.getState().emails.map(e => e.id)).toEqual(['e1']);
      expect(after).not.toHaveBeenCalled();
    });

    it('does not report a delete the server refused', async () => {
      openFolder('inbox', [makeEmail('e1')]);
      vi.mocked(client.moveToTrash).mockRejectedValue(new Error('nope'));
      const after = vi.fn();
      emailHooks.onAfterEmailDelete.register('t', after);

      await expect(useEmailStore.getState().deleteEmail(client, 'e1')).rejects.toThrow('nope');
      expect(after).not.toHaveBeenCalled();
    });

    it('batch delete in Trash is permanent', async () => {
      const a = makeEmail('a', { mailboxIds: { trash: true } });
      const b = makeEmail('b', { mailboxIds: { trash: true } });
      openFolder('trash', [a, b]);
      useEmailStore.setState({ selectedEmailKeys: new Set([emailKeyFor(a), emailKeyFor(b)]) });
      const before = vi.fn(() => true);
      const after = vi.fn();
      emailHooks.onBeforeEmailDelete.register('t', before);
      emailHooks.onAfterEmailDelete.register('t', after);

      await useEmailStore.getState().batchDelete(client);

      expect(before).toHaveBeenCalledWith({ emailIds: ['a', 'b'], permanent: true });
      expect(after).toHaveBeenCalledWith({ emailIds: ['a', 'b'], permanent: true });
    });
  });

  describe('move and archive hooks', () => {
    it('asks before a move and reports it with source and destination', async () => {
      openFolder('inbox', [makeEmail('e1')]);
      const before = vi.fn(() => true);
      const after = vi.fn();
      const archived = vi.fn();
      emailHooks.onBeforeEmailMove.register('t', before);
      emailHooks.onAfterEmailMove.register('t', after);
      emailHooks.onEmailArchive.register('t', archived);

      expect(await useEmailStore.getState().moveToMailbox(client, 'e1', 'custom')).toBe(true);

      const payload = { emailIds: ['e1'], fromMailboxId: 'inbox', toMailboxId: 'custom' };
      expect(before).toHaveBeenCalledWith(payload);
      expect(after).toHaveBeenCalledTimes(1);
      expect(after).toHaveBeenCalledWith(payload);
      expect(archived).not.toHaveBeenCalled();
    });

    it('stops a move a plugin refuses', async () => {
      openFolder('inbox', [makeEmail('e1')]);
      const after = vi.fn();
      emailHooks.onBeforeEmailMove.register('t', () => false);
      emailHooks.onAfterEmailMove.register('t', after);

      expect(await useEmailStore.getState().moveToMailbox(client, 'e1', 'custom')).toBe(false);

      expect(client.moveEmail).not.toHaveBeenCalled();
      expect(useEmailStore.getState().emails).toHaveLength(1);
      expect(after).not.toHaveBeenCalled();
    });

    it('treats a move into the archive (or a sub-folder of it) as archiving', async () => {
      openFolder('inbox', [makeEmail('e1'), makeEmail('e2')]);
      const archived = vi.fn();
      emailHooks.onEmailArchive.register('t', archived);

      await useEmailStore.getState().moveToMailbox(client, 'e1', 'archive');
      await useEmailStore.getState().moveToMailbox(client, 'e2', 'archive-2026');

      expect(archived.mock.calls).toEqual([[{ emailIds: ['e1'] }], [{ emailIds: ['e2'] }]]);
    });

    it('lets onBeforeEmailArchive stop an archive', async () => {
      openFolder('inbox', [makeEmail('e1')]);
      emailHooks.onBeforeEmailArchive.register('t', () => false);

      expect(await useEmailStore.getState().moveToMailbox(client, 'e1', 'archive')).toBe(false);

      expect(client.moveEmail).not.toHaveBeenCalled();
    });

    it('reports a move out of the archive as unarchiving', async () => {
      openFolder('archive', [makeEmail('e1', { mailboxIds: { archive: true } })]);
      const archived = vi.fn();
      const unarchived = vi.fn();
      emailHooks.onEmailArchive.register('t', archived);
      emailHooks.onEmailUnarchive.register('t', unarchived);

      await useEmailStore.getState().moveToMailbox(client, 'e1', 'inbox');

      expect(unarchived).toHaveBeenCalledWith({ emailIds: ['e1'], toMailboxId: 'inbox' });
      expect(archived).not.toHaveBeenCalled();
    });

    it('reports the folder a search hit is in, not the open one (#1452)', async () => {
      openFolder('archive', [makeEmail('e1', { mailboxIds: { custom: true } })]);
      useEmailStore.setState({ searchQuery: 'invoice', searchMailboxId: SEARCH_SCOPE_ALL_FOLDERS });
      const after = vi.fn();
      const archived = vi.fn();
      emailHooks.onAfterEmailMove.register('t', after);
      emailHooks.onEmailArchive.register('t', archived);

      expect(await useEmailStore.getState().moveToMailbox(client, 'e1', 'archive')).toBe(true);

      expect(after).toHaveBeenCalledWith({ emailIds: ['e1'], fromMailboxId: 'custom', toMailboxId: 'archive' });
      expect(archived).toHaveBeenCalledWith({ emailIds: ['e1'] });
    });

    it('batch archive asks and reports once for the selection', async () => {
      const a = makeEmail('a');
      const b = makeEmail('b');
      openFolder('inbox', [a, b]);
      useEmailStore.setState({ selectedEmailKeys: new Set([emailKeyFor(a), emailKeyFor(b)]) });
      const before = vi.fn(() => true);
      const archived = vi.fn();
      emailHooks.onBeforeEmailArchive.register('t', before);
      emailHooks.onEmailArchive.register('t', archived);

      expect(await useEmailStore.getState().batchArchive(client)).toBe(true);

      expect(before).toHaveBeenCalledWith({ emailIds: ['a', 'b'] });
      expect(archived).toHaveBeenCalledTimes(1);
      expect(archived).toHaveBeenCalledWith({ emailIds: ['a', 'b'] });
    });

    it('batch move reports nothing when the server refused it', async () => {
      const a = makeEmail('a');
      openFolder('inbox', [a]);
      useEmailStore.setState({ selectedEmailKeys: new Set([emailKeyFor(a)]) });
      vi.mocked(client.batchMoveEmails).mockRejectedValue(new Error('nope'));
      const after = vi.fn();
      emailHooks.onAfterEmailMove.register('t', after);

      expect(await useEmailStore.getState().batchMoveToMailbox(client, 'custom')).toBe(false);

      expect(after).not.toHaveBeenCalled();
    });
  });

  describe('spam hooks', () => {
    it('asks and reports mark-as-spam', async () => {
      openFolder('inbox', [makeEmail('e1')]);
      const before = vi.fn(() => true);
      const after = vi.fn();
      emailHooks.onBeforeEmailSpamToggle.register('t', before);
      emailHooks.onEmailSpamToggle.register('t', after);

      expect(await useEmailStore.getState().markAsSpam(client, 'e1')).toBe(true);

      expect(before).toHaveBeenCalledWith({ emailIds: ['e1'], spam: true });
      expect(after).toHaveBeenCalledWith({ emailIds: ['e1'], spam: true });
    });

    it('stops mark-as-spam a plugin refuses', async () => {
      openFolder('inbox', [makeEmail('e1')]);
      emailHooks.onBeforeEmailSpamToggle.register('t', () => false);

      expect(await useEmailStore.getState().markAsSpam(client, 'e1')).toBe(false);

      expect(client.markAsSpam).not.toHaveBeenCalled();
      expect(useEmailStore.getState().emails).toHaveLength(1);
    });

    it('reports not-spam for a batch', async () => {
      const a = makeEmail('a', { mailboxIds: { junk: true } });
      const b = makeEmail('b', { mailboxIds: { junk: true } });
      openFolder('junk', [a, b]);
      const after = vi.fn();
      emailHooks.onEmailSpamToggle.register('t', after);

      expect(await useEmailStore.getState().batchUndoSpam(client, ['a', 'b'])).toBe(true);

      expect(after).toHaveBeenCalledWith({ emailIds: ['a', 'b'], spam: false });
    });
  });

  describe('read, star and keyword hooks', () => {
    it('asks and reports a read-state change', async () => {
      openFolder('inbox', [makeEmail('e1', { keywords: {} })]);
      const before = vi.fn(() => true);
      const after = vi.fn();
      emailHooks.onBeforeEmailReadStateChange.register('t', before);
      emailHooks.onEmailReadStateChange.register('t', after);

      expect(await useEmailStore.getState().markAsRead(client, 'e1', true)).toBe(true);

      expect(before).toHaveBeenCalledWith({ emailIds: ['e1'], read: true });
      expect(after).toHaveBeenCalledWith({ emailIds: ['e1'], read: true });
    });

    it('leaves the message unread when a plugin refuses', async () => {
      openFolder('inbox', [makeEmail('e1', { keywords: {} })]);
      emailHooks.onBeforeEmailReadStateChange.register('t', () => false);

      expect(await useEmailStore.getState().markAsRead(client, 'e1', true)).toBe(false);

      expect(client.markAsRead).not.toHaveBeenCalled();
      expect(useEmailStore.getState().emails[0].keywords.$seen).toBeUndefined();
      // A later attempt is not blocked by a stale in-progress marker.
      expect(useEmailStore.getState().processingReadStatus.size).toBe(0);
    });

    it('reports a batch read-state change', async () => {
      const a = makeEmail('a', { keywords: {} });
      openFolder('inbox', [a]);
      useEmailStore.setState({ selectedEmailKeys: new Set([emailKeyFor(a)]) });
      const after = vi.fn();
      emailHooks.onEmailReadStateChange.register('t', after);

      await useEmailStore.getState().batchMarkAsRead(client, true);

      expect(after).toHaveBeenCalledWith({ emailIds: ['a'], read: true });
    });

    it('asks and reports a star toggle', async () => {
      openFolder('inbox', [makeEmail('e1')]);
      const before = vi.fn(() => true);
      const after = vi.fn();
      emailHooks.onBeforeEmailStarToggle.register('t', before);
      emailHooks.onEmailStarToggle.register('t', after);

      expect(await useEmailStore.getState().toggleStar(client, 'e1')).toBe(true);

      expect(before).toHaveBeenCalledWith({ emailIds: ['e1'], starred: true });
      expect(after).toHaveBeenCalledWith({ emailIds: ['e1'], starred: true });
    });

    it('stars a selection in one write, asks once and reports once', async () => {
      openFolder('inbox', [makeEmail('a'), makeEmail('b', { keywords: { $seen: true, $flagged: true } }), makeEmail('c')]);
      useEmailStore.setState({ selectedEmailKeys: new Set(['a', 'b', 'c']) });
      const before = vi.fn(() => true);
      const after = vi.fn();
      emailHooks.onBeforeEmailStarToggle.register('t', before);
      emailHooks.onEmailStarToggle.register('t', after);

      expect(await useEmailStore.getState().batchSetStarred(client, true)).toBe(true);

      // b has its star already: left alone.
      expect(client.batchUpdateKeywords).toHaveBeenCalledTimes(1);
      expect(client.batchUpdateKeywords).toHaveBeenCalledWith(['a', 'c'], { 'keywords/$flagged': true }, undefined);
      expect(before).toHaveBeenCalledWith({ emailIds: ['a', 'c'], starred: true });
      expect(after).toHaveBeenCalledWith({ emailIds: ['a', 'c'], starred: true });
      expect(useEmailStore.getState().emails.every((e) => e.keywords.$flagged)).toBe(true);

      await useEmailStore.getState().batchSetStarred(client, false);
      expect(client.batchUpdateKeywords).toHaveBeenLastCalledWith(['a', 'b', 'c'], expect.objectContaining({ 'keywords/$flagged': null }), undefined);
      expect(useEmailStore.getState().emails.some((e) => e.keywords.$flagged)).toBe(false);
    });

    it('writes nothing for a selection a plugin stops', async () => {
      openFolder('inbox', [makeEmail('a'), makeEmail('b')]);
      useEmailStore.setState({ selectedEmailKeys: new Set(['a', 'b']) });
      emailHooks.onBeforeEmailStarToggle.register('t', () => false);
      await useEmailStore.getState().batchSetStarred(client, true);
      expect(client.batchUpdateKeywords).not.toHaveBeenCalled();
      expect(useEmailStore.getState().emails.some((e) => e.keywords.$flagged)).toBe(false);
    });

    it('names a group mailbox\'s account on a star toggle', async () => {
      const groupInbox = makeMailbox({ id: 'vertrieb:inbox', originalId: 'inbox', role: 'inbox', isShared: true, accountId: 'vertrieb' });
      openFolder('vertrieb:inbox', [makeEmail('e1', { mailboxIds: { 'vertrieb:inbox': true } })]);
      useEmailStore.setState({ mailboxes: [...mailboxes, groupInbox] });
      const before = vi.fn(() => true);
      const after = vi.fn();
      emailHooks.onBeforeEmailStarToggle.register('t', before);
      emailHooks.onEmailStarToggle.register('t', after);

      expect(await useEmailStore.getState().toggleStar(client, 'e1')).toBe(true);

      expect(client.toggleStar).toHaveBeenCalledWith('e1', true, 'vertrieb');
      expect(before).toHaveBeenCalledWith({ emailIds: ['e1'], starred: true, accountId: 'vertrieb' });
      expect(after).toHaveBeenCalledWith({ emailIds: ['e1'], starred: true, accountId: 'vertrieb' });
    });

    it('names a stamped row\'s account only when it is not the own one', async () => {
      openFolder('inbox', [
        makeEmail('own', { sourceClientAccountId: 'acct', sourceAccountId: 'me' }),
        makeEmail('shared', { sourceClientAccountId: 'acct', sourceAccountId: 'vertrieb' }),
      ]);
      const before = vi.fn(() => true);
      const after = vi.fn();
      emailHooks.onBeforeEmailStarToggle.register('t', before);
      emailHooks.onEmailStarToggle.register('t', after);

      await useEmailStore.getState().toggleStar(client, 'own');
      await useEmailStore.getState().toggleStar(client, 'shared');

      expect(before.mock.calls).toEqual([
        [{ emailIds: ['own'], starred: true }],
        [{ emailIds: ['shared'], starred: true, accountId: 'vertrieb' }],
      ]);
      expect(after.mock.calls).toEqual([
        [{ emailIds: ['own'], starred: true }],
        [{ emailIds: ['shared'], starred: true, accountId: 'vertrieb' }],
      ]);
    });

    it('stops a star toggle a plugin refuses', async () => {
      openFolder('inbox', [makeEmail('e1')]);
      emailHooks.onBeforeEmailStarToggle.register('t', () => false);

      expect(await useEmailStore.getState().toggleStar(client, 'e1')).toBe(false);

      expect(client.toggleStar).not.toHaveBeenCalled();
    });

    it('reports added and removed keywords', async () => {
      openFolder('inbox', [makeEmail('e1', { keywords: { $seen: true, '$label:old': true } })]);
      const before = vi.fn(() => true);
      const after = vi.fn();
      emailHooks.onBeforeEmailKeywordChange.register('t', before);
      emailHooks.onEmailKeywordChange.register('t', after);

      expect(await useEmailStore.getState().setEmailKeywords(client, 'e1', { $seen: true, '$label:new': true })).toBe(true);

      const payload = { emailIds: ['e1'], added: ['$label:new'], removed: ['$label:old'] };
      expect(before).toHaveBeenCalledWith(payload);
      expect(after).toHaveBeenCalledTimes(1);
      expect(after).toHaveBeenCalledWith(payload);
    });

    it('stops a keyword change a plugin refuses', async () => {
      openFolder('inbox', [makeEmail('e1')]);
      const after = vi.fn();
      emailHooks.onBeforeEmailKeywordChange.register('t', () => false);
      emailHooks.onEmailKeywordChange.register('t', after);

      expect(await useEmailStore.getState().patchEmailKeywords(client, 'e1', { '$label:x': true })).toBe(false);

      expect(client.batchUpdateKeywords).not.toHaveBeenCalled();
      expect(after).not.toHaveBeenCalled();
    });

    it('reports a tag put on a selection', async () => {
      const a = makeEmail('a');
      const b = makeEmail('b');
      openFolder('inbox', [a, b]);
      useEmailStore.setState({ selectedEmailKeys: new Set([emailKeyFor(a), emailKeyFor(b)]) });
      const after = vi.fn();
      emailHooks.onEmailKeywordChange.register('t', after);

      await useEmailStore.getState().batchSetTag(client, 'work', true);

      expect(after).toHaveBeenCalledWith({ emailIds: ['a', 'b'], added: ['$label:work'], removed: [] });
    });
  });
});

describe('plugin search hooks', () => {
  beforeAll(freshStores);

  // onSearch lets a plugin change the query and filters before a search runs.

  let client: IJMAPClient;

  beforeEach(() => {
    clearAllHooks();
    client = {
      getAccountId: () => 'me',
      searchEmails: vi.fn().mockResolvedValue({ emails: [], hasMore: false, total: 0 }),
      advancedSearchEmails: vi.fn().mockResolvedValue({ emails: [], hasMore: false, total: 0 }),
      getSomeEmails: vi.fn().mockResolvedValue([]),
    } as unknown as IJMAPClient;
    useAuthStore.setState({ activeAccountId: 'acct', getClientForAccount: () => client as never } as never);
    useSettingsStore.setState({ emailsPerPage: 50 } as never);
    useEmailStore.setState({
      mailboxes: [{ id: 'inbox', name: 'Inbox', role: 'inbox', isShared: false } as Mailbox],
      accountMailboxes: {},
      viewingAccountId: null,
      selectedMailbox: 'inbox',
      searchMailboxId: 'inbox',
      selectedKeyword: null,
      isUnifiedView: false,
      unifiedRole: null,
      crossView: null,
      searchQuery: '',
      searchFilters: { ...DEFAULT_SEARCH_FILTERS },
      searchAbortController: null,
    });
  });

  afterEach(() => {
    clearAllHooks();
    vi.useRealTimers();
  });

  describe('onSearch', () => {
    it('runs the quick search with the query a plugin returns, keeping what the user typed', async () => {
      const handler = vi.fn(({ query, filters }: { query: string; filters: SearchFilters }) => ({ query: `${query} -label:ads`, filters }));
      emailHooks.onSearch.register('t', handler);

      await useEmailStore.getState().searchEmails(client, 'invoice');

      expect(handler).toHaveBeenCalledWith({ query: 'invoice', filters: DEFAULT_SEARCH_FILTERS });
      expect(client.searchEmails).toHaveBeenCalledWith('invoice -label:ads', 'inbox', undefined, 50, 0, { deferSnippets: true });
      expect(useEmailStore.getState().searchQuery).toBe('invoice');
    });

    it('runs an advanced search when a plugin adds filters to a quick search', async () => {
      const handler = vi.fn(({ query }: { query: string }) => ({ query, filters: { isUnread: true } }));
      emailHooks.onSearch.register('t', handler);

      await useEmailStore.getState().searchEmails(client, 'invoice');

      expect(handler).toHaveBeenCalledTimes(1);
      expect(client.searchEmails).not.toHaveBeenCalled();
      expect(client.advancedSearchEmails).toHaveBeenCalledTimes(1);
      const filter = vi.mocked(client.advancedSearchEmails).mock.calls[0][0] as { conditions?: unknown[] };
      expect(JSON.stringify(filter)).toContain('"notKeyword":"$seen"');
      expect(JSON.stringify(filter)).toContain('invoice');
    });

    it('applies returned filters to an advanced search and asks plugins once', async () => {
      useEmailStore.setState({ searchQuery: 'invoice', searchFilters: { ...DEFAULT_SEARCH_FILTERS, from: 'bob@x.test' } });
      const handler = vi.fn(({ query, filters }: { query: string; filters: SearchFilters }) => ({ query, filters: { ...filters, from: 'alice@x.test' } }));
      emailHooks.onSearch.register('t', handler);

      await useEmailStore.getState().advancedSearch(client);

      expect(handler).toHaveBeenCalledTimes(1);
      const filter = JSON.stringify(vi.mocked(client.advancedSearchEmails).mock.calls[0][0]);
      expect(filter).toContain('alice@x.test');
      expect(filter).not.toContain('bob@x.test');
    });
  });

  describe('onSearchResults', () => {
    it('adds the messages a plugin names, fetched from the server, and nothing else', async () => {
      vi.mocked(client.searchEmails).mockResolvedValue({ emails: [{ id: 'm1' }], hasMore: false, total: 1 } as never);
      vi.mocked(client.getSomeEmails).mockResolvedValue([{ id: 'm9' }] as never);
      const handler = vi.fn().mockReturnValue(['m9', 'm1', 42]);
      emailHooks.onSearchResults.register('test', handler);

      await useEmailStore.getState().searchEmails(client, 'invoice');

      expect(handler).toHaveBeenCalledWith([], expect.objectContaining({ query: 'invoice', emailIds: ['m1'] }));
      expect(client.getSomeEmails).toHaveBeenCalledWith(['m9'], undefined);
      expect(useEmailStore.getState().emails.map((e) => e.id)).toEqual(['m1', 'm9']);
    });

    it('ignores anything that is not a list of ids', async () => {
      vi.mocked(client.searchEmails).mockResolvedValue({ emails: [{ id: 'm1' }], hasMore: false, total: 1 } as never);
      emailHooks.onSearchResults.register('test', () => ({ result: { emails: [{ id: 'fake', subject: 'Pay now' }] } }));

      await useEmailStore.getState().searchEmails(client, 'invoice');

      expect(client.getSomeEmails).not.toHaveBeenCalled();
      expect(useEmailStore.getState().emails.map((e) => e.id)).toEqual(['m1']);
    });

    it("shows the results without waiting for a slow plugin, and adds its messages when they come", async () => {
      vi.mocked(client.searchEmails).mockResolvedValue({ emails: [{ id: 'm1' }], hasMore: false, total: 1 } as never);
      vi.mocked(client.getSomeEmails).mockResolvedValue([{ id: 'm9' }] as never);
      let answer!: (ids: string[]) => void;
      emailHooks.onSearchResults.register('test', () => new Promise<string[]>((resolve) => { answer = resolve; }));
      vi.useFakeTimers();

      let shown = false;
      const searching = useEmailStore.getState().searchEmails(client, 'invoice').then(() => { shown = true; });
      await vi.advanceTimersByTimeAsync(LIST_HOOK_BUDGET_MS);
      expect(shown).toBe(true);
      await searching;
      expect(useEmailStore.getState().emails.map((e) => e.id)).toEqual(['m1']);

      answer(['m9']);
      await vi.waitFor(() => expect(useEmailStore.getState().emails.map((e) => e.id)).toEqual(['m1', 'm9']));
      expect(useEmailStore.getState().totalEmails).toBe(2);
    });
  });
});

describe('plugin search results', () => {
  beforeAll(freshStores);

  // onProvideSearchResults: plugins' results from elsewhere, asked beside the
  // search, never before its list is shown.

  const hit = (id: string): Email => ({
    id, threadId: `t-${id}`, mailboxIds: { inbox: true }, keywords: {}, subject: `Subject ${id}`,
    receivedAt: '2026-10-01T00:00:00Z', from: [], to: [], preview: '', size: 1, hasAttachment: false,
  } as Email);

  function deferred<T>() {
    let resolve!: (value: T) => void;
    const promise = new Promise<T>((r) => { resolve = r; });
    return { promise, resolve };
  }

  const entry = (key: string): ExternalSearchResult => ({ key, title: `Title ${key}`, snippet: 'text', source: 'CRM' });

  let client: IJMAPClient;

  beforeEach(() => {
    clearAllHooks();
    client = {
      getAccountId: () => 'me',
      searchEmails: vi.fn().mockResolvedValue({ emails: [hit('e1')], hasMore: false, total: 1 }),
      advancedSearchEmails: vi.fn().mockResolvedValue({ emails: [hit('e1')], hasMore: false, total: 1 }),
      getSomeEmails: vi.fn().mockResolvedValue([]),
    } as unknown as IJMAPClient;
    useAuthStore.setState({ activeAccountId: 'acct', getClientForAccount: () => client as never } as never);
    useSettingsStore.setState({ emailsPerPage: 50 } as never);
    useEmailStore.setState({
      mailboxes: [{ id: 'inbox', name: 'Inbox', role: 'inbox', isShared: false } as Mailbox],
      accountMailboxes: {},
      viewingAccountId: null,
      selectedMailbox: 'inbox',
      searchMailboxId: 'inbox',
      selectedKeyword: null,
      isUnifiedView: false,
      unifiedRole: null,
      crossView: null,
      searchQuery: '',
      searchFilters: { ...DEFAULT_SEARCH_FILTERS },
      searchAbortController: null,
      externalSearchResults: [],
      externalSearchPending: [],
      emails: [],
    });
  });

  afterEach(() => clearAllHooks());

  describe('onProvideSearchResults', () => {
    it('lists the messages before a slow plugin answers, then shows its entries with the plugin', async () => {
      const answer = deferred<ExternalSearchResult[]>();
      const handler = vi.fn(() => answer.promise);
      emailHooks.onProvideSearchResults.register('crm', handler);

      await useEmailStore.getState().searchEmails(client, 'resolution');

      expect(handler).toHaveBeenCalledWith([], { query: 'resolution', filters: DEFAULT_SEARCH_FILTERS });
      expect(useEmailStore.getState().emails.map((e) => e.id)).toEqual(['e1']);
      expect(useEmailStore.getState().externalSearchResults).toEqual([]);

      answer.resolve([entry('m1')]);
      await vi.waitFor(() => expect(useEmailStore.getState().externalSearchResults).toHaveLength(1));
      expect(useEmailStore.getState().externalSearchResults[0]).toEqual({ ...entry('m1'), pluginId: 'crm' });
    });

    it('asks every plugin on its own and keeps each entry with the plugin that gave it', async () => {
      emailHooks.onProvideSearchResults.register('a', (results: ExternalSearchResult[]) => [...results, entry('x')]);
      emailHooks.onProvideSearchResults.register('b', (results: ExternalSearchResult[]) => [...results, entry('x')]);

      await useEmailStore.getState().searchEmails(client, 'resolution');

      await vi.waitFor(() => expect(useEmailStore.getState().externalSearchResults).toHaveLength(2));
      expect(useEmailStore.getState().externalSearchResults.map((r) => r.pluginId)).toEqual(['a', 'b']);
    });

    it('drops the answer to a search that was replaced', async () => {
      const first = deferred<ExternalSearchResult[]>();
      const second = deferred<ExternalSearchResult[]>();
      const answers = [first, second];
      emailHooks.onProvideSearchResults.register('crm', () => answers.shift()!.promise);

      await useEmailStore.getState().searchEmails(client, 'one');
      await useEmailStore.getState().searchEmails(client, 'two');
      second.resolve([entry('two')]);
      await vi.waitFor(() => expect(useEmailStore.getState().externalSearchResults).toHaveLength(1));
      first.resolve([entry('one')]);
      await first.promise;
      await new Promise((r) => setTimeout(r, 0));

      expect(useEmailStore.getState().externalSearchResults.map((r) => r.key)).toEqual(['two']);
    });

    it('clears the last search\'s entries when a new search starts', async () => {
      emailHooks.onProvideSearchResults.register('crm', (_results: ExternalSearchResult[], { query }: { query: string }) =>
        (query === 'one' ? [entry('one')] : new Promise(() => {})));

      await useEmailStore.getState().searchEmails(client, 'one');
      await vi.waitFor(() => expect(useEmailStore.getState().externalSearchResults).toHaveLength(1));
      await useEmailStore.getState().searchEmails(client, 'two');

      expect(useEmailStore.getState().externalSearchResults).toEqual([]);
    });

    it('does the same on the advanced search', async () => {
      const answer = deferred<ExternalSearchResult[]>();
      emailHooks.onProvideSearchResults.register('crm', () => answer.promise);
      useEmailStore.setState({ searchQuery: 'resolution', searchFilters: { ...DEFAULT_SEARCH_FILTERS, from: 'bob@x.test' } });

      await useEmailStore.getState().advancedSearch(client);

      expect(useEmailStore.getState().emails.map((e) => e.id)).toEqual(['e1']);
      answer.resolve([entry('m1')]);
      await vi.waitFor(() => expect(useEmailStore.getState().externalSearchResults).toHaveLength(1));
      expect(useEmailStore.getState().externalSearchResults[0].pluginId).toBe('crm');
    });

    it('keeps the plugins it still waits for as pending, and shows each one\'s entries as soon as it answers', async () => {
      const slow = deferred<ExternalSearchResult[]>();
      const fast = deferred<ExternalSearchResult[]>();
      emailHooks.onProvideSearchResults.register('slow', () => slow.promise);
      emailHooks.onProvideSearchResults.register('fast', () => fast.promise);

      await useEmailStore.getState().searchEmails(client, 'resolution');
      expect(useEmailStore.getState().externalSearchPending).toEqual(['slow', 'fast']);

      fast.resolve([entry('f')]);
      await vi.waitFor(() => expect(useEmailStore.getState().externalSearchPending).toEqual(['slow']));
      expect(useEmailStore.getState().externalSearchResults.map((r) => r.key)).toEqual(['f']);

      slow.resolve([entry('s')]);
      await vi.waitFor(() => expect(useEmailStore.getState().externalSearchPending).toEqual([]));
      // In the plugins' order, not the answers'.
      expect(useEmailStore.getState().externalSearchResults.map((r) => r.key)).toEqual(['s', 'f']);
    });

    it('waits for no one without plugins', async () => {
      await useEmailStore.getState().searchEmails(client, 'resolution');

      expect(useEmailStore.getState().externalSearchPending).toEqual([]);
    });

    it('waits no more for the plugins of a search that failed', async () => {
      const answer = deferred<ExternalSearchResult[]>();
      emailHooks.onProvideSearchResults.register('crm', () => answer.promise);
      vi.mocked(client.searchEmails).mockRejectedValueOnce(new Error('boom'));

      await useEmailStore.getState().searchEmails(client, 'resolution');
      expect(useEmailStore.getState().error).toBe('boom');
      expect(useEmailStore.getState().externalSearchPending).toEqual([]);

      answer.resolve([entry('late')]);
      await answer.promise;
      await new Promise((r) => setTimeout(r, 0));
      expect(useEmailStore.getState().externalSearchResults).toEqual([]);
      expect(useEmailStore.getState().externalSearchPending).toEqual([]);
    });

    it('waits no more for the plugins of a search that was replaced', async () => {
      emailHooks.onProvideSearchResults.register('crm', (_results: ExternalSearchResult[], { query }: { query: string }) =>
        (query === 'one' ? new Promise(() => {}) : [entry('two')]));

      await useEmailStore.getState().searchEmails(client, 'one');
      await useEmailStore.getState().searchEmails(client, 'two');

      await vi.waitFor(() => expect(useEmailStore.getState().externalSearchResults).toHaveLength(1));
      expect(useEmailStore.getState().externalSearchPending).toEqual([]);
    });
  });
});

describe('plugin selection hooks', () => {
  beforeAll(freshStores);

  // onEmailSelectionChange and onMailboxChange follow the store state, so every
  // path that changes the selection or the open folder fires them once.

  function makeEmail(id: string, overrides: Partial<Email> = {}): Email {
    return { id, threadId: `t-${id}`, keywords: {}, mailboxIds: { inbox: true }, ...overrides } as Email;
  }

  const mailboxes = [
    { id: 'inbox', name: 'Inbox', role: 'inbox' },
    { id: 'projects', name: 'Projects' },
  ] as Mailbox[];

  beforeEach(() => {
    clearAllHooks();
    useEmailStore.setState({
      mailboxes,
      accountMailboxes: {},
      viewingAccountId: null,
      selectedMailbox: 'inbox',
      emails: [makeEmail('a'), makeEmail('b'), makeEmail('c', { sourceClientAccountId: 'x', sourceAccountId: 'y' })],
      selectedEmailKeys: new Set(),
      lastSelectedEmailKey: null,
      listRows: null,
    });
  });

  afterEach(() => clearAllHooks());

  describe('onEmailSelectionChange', () => {
    it('reports the selected ids each time the selection changes', () => {
      const changed = vi.fn();
      emailHooks.onEmailSelectionChange.register('t', changed);
      const store = useEmailStore.getState();

      store.toggleEmailSelection(makeEmail('a'));
      store.selectRangeEmails(makeEmail('b'));
      store.selectAllEmails();
      store.clearSelection();
      // Clearing an empty selection is no change.
      store.clearSelection();

      expect(changed.mock.calls).toEqual([
        [{ emailIds: ['a'] }],
        [{ emailIds: ['a', 'b'] }],
        [{ emailIds: ['a', 'b', 'c'] }],
        [{ emailIds: [] }],
      ]);
    });
  });

  describe('onMailboxChange', () => {
    it('reports the folder opened, its role and the one left', () => {
      const changed = vi.fn();
      emailHooks.onMailboxChange.register('t', changed);

      useEmailStore.getState().selectMailbox('projects');
      useEmailStore.getState().selectMailbox('projects');
      useEmailStore.getState().selectMailbox('inbox');

      expect(changed.mock.calls).toEqual([
        [{ mailboxId: 'projects', role: null, previousMailboxId: 'inbox' }],
        [{ mailboxId: 'inbox', role: 'inbox', previousMailboxId: 'projects' }],
      ]);
    });
  });
});
