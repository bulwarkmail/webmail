import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { useEmailStore } from '@/stores/email-store';
import { useAuthStore } from '@/stores/auth-store';
import { useSettingsStore } from '@/stores/settings-store';
import { emailKeyFor, threadKeyFor } from '@/lib/thread-utils';
import { makeClientDouble, type ClientDouble } from '@/lib/__tests__/helpers/client-double';
import { resolveEmailActionContext, emailLinkSource } from '@/stores/email/routing';
import { type EmailActionSource } from '@/stores/email/types';
import { stampProSource } from '@/components/pro/pro-email-view';
import { findArchiveMailbox, ArchiveMailboxNotFoundError, refreshMailboxesForViewingAccount } from '@/stores/email/archive';
import { jmapError } from '@/lib/jmap/core/errors';
import { CROSS_ALL } from '@/lib/jmap/types';
import { buildUnifiedAccountClients, invalidateUnifiedMailboxes, loadAccountMailboxes } from '@/stores/email/account-clients';
import { useAccountStore } from '@/stores/account-store';
import { DEFAULT_SEARCH_FILTERS } from '@/lib/jmap/search-utils';
import { clearAllStores } from '@/lib/account-state-manager';
import { clearAllHooks, emailHooks } from '@/lib/plugin-hooks';
import { useMessageListTabsStore } from '@/stores/message-list-tabs-store';
import { forgetFolderLists } from '@/lib/folder-list-cache';
import type { Email, Mailbox } from '@/lib/jmap/types';
import type { IJMAPClient } from '@/lib/jmap/client-interface';
import type { UnifiedAccountClient } from '@/lib/unified-mailbox';

// Which login and account an email store action writes through, when ids repeat across logins, accounts and servers.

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

describe('single namesakes', () => {
  beforeAll(freshStores);

  /**
   * Deleting one row of the unified view while another account holds a message
   * with the same id (Stalwart hands out the same ids, and the same trash id,
   * in every account). The action must reach the row that was clicked and leave
   * its namesake listed and untouched (#857).
   */
  const twin = (account: string, receivedAt: string): Email => ({
    id: 'eiaaaabc', threadId: `t-${account}`, blobId: `blob-${account}`,
    mailboxIds: { 'a': true }, keywords: { $seen: true },
    from: [{ email: `someone@${account}` }], to: [], subject: account,
    receivedAt, size: 42, preview: '', hasAttachment: false,
    sourceClientAccountId: account, sourceAccountId: account,
  } as unknown as Email);

  const mailbox = (overrides: Partial<Mailbox>): Mailbox => ({
    id: 'a', name: 'Inbox', sortOrder: 0,
    totalEmails: 1, unreadEmails: 0, totalThreads: 1, unreadThreads: 0,
    myRights: {
      mayReadItems: true, mayAddItems: true, mayRemoveItems: true, maySetSeen: true,
      maySetKeywords: true, mayCreateChild: true, mayRename: true, mayDelete: true, maySubmit: true,
    },
    isSubscribed: true, isShared: false,
    ...overrides,
  } as Mailbox);

  const makeClient = () => makeClientDouble({
    moveEmail: vi.fn().mockResolvedValue(undefined),
    moveToTrash: vi.fn().mockResolvedValue(undefined),
    deleteEmail: vi.fn().mockResolvedValue(undefined),
    getMailboxes: vi.fn().mockResolvedValue([]),
    markAsRead: vi.fn().mockResolvedValue(undefined),
    toggleStar: vi.fn().mockResolvedValue(undefined),
    batchUpdateKeywords: vi.fn().mockResolvedValue(undefined),
    markAsSpam: vi.fn().mockResolvedValue(undefined),
    undoSpam: vi.fn().mockResolvedValue(undefined),
  });

  // The list is newest first: account A's namesake sits right above the row
  // that gets deleted.
  const above = twin('account-a', '2026-10-16T09:00:00Z');
  const clicked = twin('account-b', '2026-10-16T08:00:00Z');
  let clientA: ReturnType<typeof makeClient>;
  let clientB: ReturnType<typeof makeClient>;

  const accountMailboxes = (account: string) => [
    mailbox({ id: 'a', role: 'inbox', accountId: account }),
    mailbox({ id: 'b', name: 'Trash', role: 'trash', accountId: account }),
  ];

  beforeEach(() => {
    clientA = makeClient();
    clientB = makeClient();
    useAuthStore.setState({
      activeAccountId: 'account-a',
      client: clientA,
      getClientForAccount: (id: string) =>
        (id === 'account-a' ? clientA : id === 'account-b' ? clientB : undefined) as never,
    } as never);
    useSettingsStore.setState({ deleteAction: 'trash' } as never);
    useEmailStore.setState({
      isUnifiedView: true,
      unifiedRole: 'inbox',
      selectedMailbox: '',
      selectedKeyword: null,
      emails: [above, clicked],
      selectedEmail: clicked,
      selectedEmailKeys: new Set(),
      mailboxes: [],
      accountMailboxes: {
        'account-a': accountMailboxes('account-a'),
        'account-b': accountMailboxes('account-b'),
      },
      error: null,
    } as never);
  });

  describe('single-email actions with a namesake in another account', () => {
    it('moves only the clicked row to trash and keeps the row above it', async () => {
      await useEmailStore.getState().moveToMailbox(clientA, clicked.id, 'b', emailKeyFor(clicked));

      expect(clientB.moveEmail).toHaveBeenCalledWith('eiaaaabc', 'b', 'account-b');
      expect(clientA.moveEmail).not.toHaveBeenCalled();
      const state = useEmailStore.getState();
      expect(state.emails.map(e => e.sourceAccountId)).toEqual(['account-a']);
      expect(state.selectedEmail?.sourceAccountId).toBe('account-a');
    });

    it('permanently deletes only the clicked row', async () => {
      // A listed message is destroyed by where it is or by this setting, not by a caller's flag.
      useSettingsStore.setState({ deleteAction: 'permanent' } as never);
      await useEmailStore.getState().deleteEmail(clientA, clicked.id, true, emailKeyFor(clicked));

      expect(clientB.deleteEmail).toHaveBeenCalledWith('eiaaaabc', 'account-b');
      expect(clientA.deleteEmail).not.toHaveBeenCalled();
      expect(useEmailStore.getState().emails.map(e => e.sourceAccountId)).toEqual(['account-a']);
    });

    it('moves only the clicked row with the trash delete action', async () => {
      await useEmailStore.getState().deleteEmail(clientA, clicked.id, false, emailKeyFor(clicked));

      expect(clientB.moveToTrash).toHaveBeenCalledWith('eiaaaabc', 'b', 'account-b', false);
      expect(clientA.moveToTrash).not.toHaveBeenCalled();
      expect(useEmailStore.getState().emails.map(e => e.sourceAccountId)).toEqual(['account-a']);
    });
  });

  /**
   * The other single-email actions resolved the row by its bare id as well, so in
   * a merged view a hover star, a hover or menu read toggle, a tag or "spam" went
   * to the FIRST row with that id - another account's message (measured against
   * Stalwart 0.16: the hover star on one account's Sent message flagged another
   * account's). With the row's key each reaches only the clicked row.
   */
  describe('keyword and spam actions with a namesake in another account', () => {
    beforeEach(() => {
      useEmailStore.setState({
        emails: [above, { ...clicked, keywords: {} } as Email],
        selectedEmail: null,
        processingReadStatus: new Set(),
      } as never);
    });

    it('stars only the clicked row', async () => {
      await useEmailStore.getState().toggleStar(clientA, clicked.id, emailKeyFor(clicked));

      expect(clientB.toggleStar).toHaveBeenCalledWith('eiaaaabc', true, 'account-b');
      expect(clientA.toggleStar).not.toHaveBeenCalled();
      const [a, b] = useEmailStore.getState().emails;
      expect(a.keywords.$flagged).toBeFalsy();
      expect(b.keywords.$flagged).toBe(true);
    });

    it('marks only the clicked row read', async () => {
      await useEmailStore.getState().markAsRead(clientA, clicked.id, true, emailKeyFor(clicked));

      expect(clientB.markAsRead).toHaveBeenCalledWith('eiaaaabc', true, 'account-b');
      expect(clientA.markAsRead).not.toHaveBeenCalled();
      const [a, b] = useEmailStore.getState().emails;
      expect(a.keywords.$seen).toBe(true);
      expect(b.keywords.$seen).toBe(true);
    });

    it('marks only the clicked row unread and leaves the namesake read', async () => {
      useEmailStore.setState({ emails: [above, clicked] } as never);
      await useEmailStore.getState().markAsRead(clientA, clicked.id, false, emailKeyFor(clicked));

      expect(clientB.markAsRead).toHaveBeenCalledWith('eiaaaabc', false, 'account-b');
      expect(clientA.markAsRead).not.toHaveBeenCalled();
      const [a, b] = useEmailStore.getState().emails;
      expect(a.keywords.$seen).toBe(true);
      expect(b.keywords.$seen).toBeFalsy();
    });

    it('writes a keyword change only to the clicked row', async () => {
      await useEmailStore.getState().patchEmailKeywords(clientA, clicked.id, { $label1: true }, emailKeyFor(clicked));

      expect(clientB.batchUpdateKeywords).toHaveBeenCalledWith(['eiaaaabc'], { 'keywords/$label1': true }, 'account-b');
      expect(clientA.batchUpdateKeywords).not.toHaveBeenCalled();
      const [a, b] = useEmailStore.getState().emails;
      expect(a.keywords.$label1).toBeUndefined();
      expect(b.keywords.$label1).toBe(true);
    });

    it('without a key keeps the previous single-account behaviour (bare id)', async () => {
      useEmailStore.setState({ isUnifiedView: false, emails: [{ ...clicked, sourceClientAccountId: undefined, sourceAccountId: undefined } as Email] } as never);
      await useEmailStore.getState().toggleStar(clientA, clicked.id);

      expect(clientA.toggleStar).toHaveBeenCalledWith('eiaaaabc', true, undefined);
    });
  });

  /**
   * Spam and "not spam" took the row by its bare id too, the toast's undo cache
   * was keyed by it, and the next open message was picked by it: with a namesake
   * listed above, both rows dropped out of the selection walk.
   */
  describe('spam actions with a namesake in another account', () => {
    it('reports only the clicked row and opens the namesake next', async () => {
      await useEmailStore.getState().markAsSpam(clientA, clicked.id, emailKeyFor(clicked));

      expect(clientB.markAsSpam).toHaveBeenCalledWith('eiaaaabc', 'account-b', false);
      expect(clientA.markAsSpam).not.toHaveBeenCalled();
      const state = useEmailStore.getState();
      expect(state.emails.map(e => e.sourceAccountId)).toEqual(['account-a']);
      expect(state.selectedEmail?.sourceAccountId).toBe('account-a');
    });

    it('moves only the clicked row out of junk with "not spam"', async () => {
      // The list is refetched after the move; keep the local result in view.
      useEmailStore.setState({ fetchUnifiedEmails: vi.fn() } as never);
      await useEmailStore.getState().undoSpam(clientA, clicked.id, emailKeyFor(clicked));

      expect(clientB.undoSpam).toHaveBeenCalledWith('eiaaaabc', 'a', 'account-b');
      expect(clientA.undoSpam).not.toHaveBeenCalled();
      const state = useEmailStore.getState();
      expect(state.emails.map(e => e.sourceAccountId)).toEqual(['account-a']);
      expect(state.selectedEmail?.sourceAccountId).toBe('account-a');
    });

    it('keeps one undo entry per row when both namesakes are reported', async () => {
      useEmailStore.setState({ spamUndoCache: new Map() } as never);
      await useEmailStore.getState().markAsSpam(clientA, clicked.id, emailKeyFor(clicked));
      useEmailStore.setState({ emails: [above] } as never);
      await useEmailStore.getState().markAsSpam(clientA, above.id, emailKeyFor(above));

      await useEmailStore.getState().undoSpam(clientA, clicked.id, emailKeyFor(clicked));

      expect(clientB.undoSpam).toHaveBeenCalledWith('eiaaaabc', 'a', 'account-b');
      expect(clientA.undoSpam).not.toHaveBeenCalled();
    });
  });
});

describe('gone login', () => {
  beforeAll(freshStores);

  // A row stamped with a login that is no longer connected must not be written
  // through another login: email and account ids repeat across logins and
  // servers, so the active login's client would act on its own message with
  // the same id (GHSA-8x23 class).

  function mailbox(id: string, role: string, accountId: string): Mailbox {
    return { id, originalId: id, name: id, role, accountId, isShared: false, sortOrder: 0, totalEmails: 0, unreadEmails: 0, totalThreads: 0, unreadThreads: 0, isSubscribed: true } as Mailbox;
  }

  function makeClient(accountId: string) {
    return {
      getAccountId: () => accountId,
      markAsRead: vi.fn().mockResolvedValue(undefined),
      toggleStar: vi.fn().mockResolvedValue(undefined),
      moveEmail: vi.fn().mockResolvedValue(undefined),
      moveToTrash: vi.fn().mockResolvedValue(undefined),
      setKeyword: vi.fn().mockResolvedValue(undefined),
      batchUpdateKeywords: vi.fn().mockResolvedValue(undefined),
      batchMarkAsRead: vi.fn().mockResolvedValue(undefined),
    } as unknown as IJMAPClient;
  }

  // A message of login B (gone), with the same id and account id as one of the
  // active login A's own messages.
  const goneRow = {
    id: 'eaaaaab', threadId: 't', subject: 'B', receivedAt: '2026-10-26T10:00:00Z',
    keywords: {}, mailboxIds: { a: true },
    sourceClientAccountId: 'login-b', sourceAccountId: 'cf',
  } as unknown as Email;

  describe('a row of a login that is no longer connected', () => {
    let active: IJMAPClient;

    beforeEach(() => {
      active = makeClient('cf');
      useAuthStore.setState({
        activeAccountId: 'login-a',
        client: active as never,
        getClientForAccount: (id: string) => (id === 'login-a' ? active : undefined) as never,
      } as never);
      useEmailStore.setState({
        isUnifiedView: true, viewingAccountId: null, selectedMailbox: '',
        mailboxes: [mailbox('a', 'inbox', 'cf'), mailbox('b', 'trash', 'cf')],
        accountMailboxes: {},
        emails: [goneRow], selectedEmail: null, selectedEmailKeys: new Set(),
        processingReadStatus: new Set(),
        threadEmailsCache: new Map(), expandedThreadIds: new Set(),
      } as never);
    });

    it('resolves to no client instead of the active one', () => {
      expect(() => resolveEmailActionContext(useEmailStore.getState, goneRow, active)).toThrow('Not connected');
    });

    it('is not marked read through the active login', async () => {
      await expect(useEmailStore.getState().markAsRead(active, 'eaaaaab', true)).rejects.toThrow('Not connected');
      expect(active.markAsRead).not.toHaveBeenCalled();
    });

    it('is not starred through the active login', async () => {
      await expect(useEmailStore.getState().toggleStar(active, 'eaaaaab')).rejects.toThrow('Not connected');
      expect(active.toggleStar).not.toHaveBeenCalled();
    });

    it('is not moved through the active login', async () => {
      await expect(useEmailStore.getState().moveToMailbox(active, 'eaaaaab', 'b')).rejects.toThrow('Not connected');
      expect(active.moveEmail).not.toHaveBeenCalled();
      expect(useEmailStore.getState().emails).toEqual([goneRow]);
    });

    it('gets no keyword through the active login', async () => {
      await expect(useEmailStore.getState().markEmailKeyword(active, 'eaaaaab', '$answered')).rejects.toThrow('Not connected');
      expect(active.setKeyword).not.toHaveBeenCalled();
    });

    it('is not moved back to the Inbox through the active login', async () => {
      (active as unknown as { undoSpam: unknown }).undoSpam = vi.fn().mockResolvedValue(undefined);
      await expect(useEmailStore.getState().undoSpam(active, 'eaaaaab')).rejects.toThrow('Not connected');
      expect((active as unknown as { undoSpam: ReturnType<typeof vi.fn> }).undoSpam).not.toHaveBeenCalled();
    });

    it('is not marked read with its expanded thread through the active login', async () => {
      useEmailStore.setState({ emails: [{ ...goneRow, threadId: 't' }] } as never);
      vi.spyOn(console, 'error').mockImplementation(() => {});
      await useEmailStore.getState().markThreadAsRead(active, 'login-b/cf:t');
      expect(active.batchMarkAsRead).not.toHaveBeenCalled();
      expect(useEmailStore.getState().emails[0].keywords.$seen).toBeUndefined();
    });
  });
});

describe('link owner', () => {
  beforeAll(freshStores);

  // Email ids repeat across accounts (Stalwart numbers each account's mail the
  // same way). A message link only named the id, so a link to a shared or group
  // account's message opened the own message with that id (#1351).

  const row = (id: string, mailboxId: string): Email => ({
    id, threadId: `t-${id}`, mailboxIds: { [mailboxId]: true }, keywords: {}, subject: `Subject ${id}`,
    receivedAt: '2026-10-01T00:00:00Z', from: [], to: [], preview: '', size: 1, hasAttachment: false,
  } as Email);

  const mailbox = (id: string, extra: Partial<Mailbox> = {}): Mailbox => ({
    id, originalId: id, name: id, role: null, accountId: 'own', totalEmails: 1, unreadEmails: 0,
    totalThreads: 1, unreadThreads: 0, sortOrder: 0, isSubscribed: true, myRights: {}, ...extra,
  } as unknown as Mailbox);

  const OWN_INBOX = mailbox('inbox', { role: 'inbox' });
  const GROUP_INBOX = mailbox('grp:inbox', { originalId: 'inbox', role: 'inbox', accountId: 'grp', isShared: true });

  function client() {
    return {
      getAccountId: () => 'own',
      getEmail: vi.fn(async (id: string, accountId?: string) => row(id, accountId ? `${accountId}:inbox` : 'inbox')),
    } as unknown as IJMAPClient & { getEmail: ReturnType<typeof vi.fn> };
  }

  describe('message links and the account that owns the message', () => {
    let c: ReturnType<typeof client>;
    beforeEach(() => {
      c = client();
      useAuthStore.setState({ client: c, activeAccountId: 'alice@example.org' } as never);
      useEmailStore.setState({
        mailboxes: [OWN_INBOX, GROUP_INBOX],
        accountMailboxes: {},
        viewingAccountId: null,
        selectedMailbox: 'inbox',
        selectedEmail: null,
        emails: [row('e1', 'inbox')],
        searchQuery: '',
      });
    });

    it('fetches a linked message from the account the link names, not the own row with its id', async () => {
      const email = await useEmailStore.getState().fetchEmailContent(c, 'e1', 'grp');
      expect(c.getEmail).toHaveBeenCalledWith('e1', 'grp');
      expect(email?.mailboxIds).toEqual({ 'grp:inbox': true });
    });

    it('fetches from the listed row\'s account without an owner', async () => {
      await useEmailStore.getState().fetchEmailContent(c, 'e1');
      expect(c.getEmail).toHaveBeenCalledWith('e1', undefined);
    });

    it('names the owner of a row in a shared folder, none for the own one, and the login of both', () => {
      expect(emailLinkSource(useEmailStore.getState, row('e1', 'inbox'))).toEqual({ ownerAccountId: null, loginId: 'alice@example.org' });
      useEmailStore.setState({ selectedMailbox: 'grp:inbox' });
      expect(emailLinkSource(useEmailStore.getState, row('e1', 'grp:inbox'))).toEqual({ ownerAccountId: 'grp', loginId: 'alice@example.org' });
    });

    it('names the account and login a stamped row of a merged view comes from', () => {
      const fromBob = { ...row('e1', 'inbox'), sourceClientAccountId: 'bob@example.org', sourceAccountId: 'b1' };
      const bobClient = { getAccountId: () => 'b1' };
      useAuthStore.setState({ getClientForAccount: (id: string) => (id === 'bob@example.org' ? bobClient : null) } as never);
      expect(emailLinkSource(useEmailStore.getState, fromBob)).toEqual({ ownerAccountId: null, loginId: 'bob@example.org' });
      expect(emailLinkSource(useEmailStore.getState, { ...fromBob, sourceAccountId: 'b-grp' })).toEqual({ ownerAccountId: 'b-grp', loginId: 'bob@example.org' });
    });
  });
});

describe('multi account', () => {
  beforeAll(freshStores);

  function makeMailbox(overrides: Partial<Mailbox> = {}): Mailbox {
    return {
      id: overrides.id ?? 'inbox',
      name: overrides.name ?? 'Inbox',
      sortOrder: 0,
      totalEmails: 0,
      unreadEmails: 0,
      totalThreads: 0,
      unreadThreads: 0,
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

  describe('useEmailStore multi-account state', () => {
    beforeEach(() => {
      useEmailStore.setState({
        accountMailboxes: {},
        viewingAccountId: null,
        selectedMailbox: '',
        selectedEmail: null,
        selectedEmailKeys: new Set(),
        selectedKeyword: null,
        expandedThreadIds: new Set(),
        threadEmailsCache: new Map(),
        isLoadingThread: null,
        isScheduledView: false,
        scheduledAccountScope: null,
      });
    });

    it('selectAccountMailbox sets viewing and selected together, and clears email selection state', () => {
      useEmailStore.setState({
        selectedEmail: { id: 'e1' } as unknown as ReturnType<typeof useEmailStore.getState>['selectedEmail'],
        selectedEmailKeys: new Set(['e1', 'e2']),
        selectedKeyword: 'work',
        expandedThreadIds: new Set(['thread-1']),
      });

      useEmailStore.getState().selectAccountMailbox('account-b', 'b-inbox');

      const state = useEmailStore.getState();
      expect(state.viewingAccountId).toBe('account-b');
      expect(state.selectedMailbox).toBe('b-inbox');
      expect(state.selectedEmail).toBeNull();
      expect(state.selectedEmailKeys.size).toBe(0);
      expect(state.selectedKeyword).toBeNull();
      expect(state.expandedThreadIds.size).toBe(0);
    });

    it('selectAccountMailbox drops a search scope belonging to the account being left', () => {
      // The scope names a folder of the previous account and resolves against
      // resolveActionMailboxes(), which now returns the new account's list. Kept,
      // it would query that foreign folder id against the wrong account and come
      // back empty, while the dropdown has no matching option and reads "All
      // folders". (#1082)
      useEmailStore.setState({ searchMailboxId: 'a-archive' });

      useEmailStore.getState().selectAccountMailbox('account-b', 'b-inbox');

      expect(useEmailStore.getState().searchMailboxId).toBe('');
    });

    it('selectAccountMailbox leaves the Scheduled view', () => {
      // #1944
      useEmailStore.getState().setScheduledView(true, 'shared-account');

      useEmailStore.getState().selectAccountMailbox('account-b', 'b-inbox');

      const state = useEmailStore.getState();
      expect(state.isScheduledView).toBe(false);
      expect(state.scheduledAccountScope).toBeNull();
    });

    it('fetchAccountMailboxes caches the result keyed by accountId', async () => {
      const mailboxes = [makeMailbox({ id: 'a-inbox' }), makeMailbox({ id: 'a-sent', name: 'Sent' })];
      const client = {
        getMailboxes: vi.fn().mockResolvedValue(mailboxes),
      } as unknown as IJMAPClient;

      await useEmailStore.getState().fetchAccountMailboxes(client, 'account-a');

      expect(client.getMailboxes).toHaveBeenCalledTimes(1);
      expect(useEmailStore.getState().accountMailboxes['account-a']).toEqual(mailboxes);
    });

    it('fetchAccountMailboxes leaves the cache untouched when the client throws', async () => {
      useEmailStore.getState().setAccountMailboxes('account-a', [makeMailbox({ id: 'a-inbox' })]);
      const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});

      const client = {
        getMailboxes: vi.fn().mockRejectedValue(new Error('boom')),
      } as unknown as IJMAPClient;

      await useEmailStore.getState().fetchAccountMailboxes(client, 'account-a');

      expect(useEmailStore.getState().accountMailboxes['account-a']).toEqual([
        makeMailbox({ id: 'a-inbox' }),
      ]);
      consoleError.mockRestore();
    });
  });
});

describe('source folders', () => {
  beforeAll(freshStores);

  // A single-message action on a stamped row takes role folders (Trash, Junk,
  // Inbox) from that row's login and account. The list cached under the bare
  // account id holds whichever login's list was fetched last, and another
  // server numbers its accounts the same way: its "cf" is another account,
  // whose Deleted Items has another id.

  function mailbox(id: string, role: string | undefined, accountId: string, extra: Partial<Mailbox> = {}): Mailbox {
    return { id, originalId: id, name: id, role, accountId, isShared: false, sortOrder: 0, totalEmails: 1, unreadEmails: 0, totalThreads: 1, unreadThreads: 0, isSubscribed: true, ...extra } as Mailbox;
  }

  function makeClient(accountId: string) {
    return {
      getAccountId: () => accountId,
      moveToTrash: vi.fn().mockResolvedValue(undefined),
      markAsSpam: vi.fn().mockResolvedValue(undefined),
    } as unknown as IJMAPClient;
  }

  // Login B's message in its own account "cf", listed in a tag view of login A.
  const row = {
    id: 'eaaaaab', threadId: 't', subject: 'B', receivedAt: '2026-10-26T10:00:00Z',
    keywords: { $seen: true }, mailboxIds: { a: true },
    sourceClientAccountId: 'login-b', sourceAccountId: 'cf',
  } as unknown as Email;

  describe('role folders of a stamped row', () => {
    let a: IJMAPClient;
    let b: IJMAPClient;

    beforeEach(() => {
      a = makeClient('cf');
      b = makeClient('cf');
      useAuthStore.setState({
        activeAccountId: 'login-a', client: a as never,
        getClientForAccount: (id: string) => (id === 'login-a' ? a : id === 'login-b' ? b : undefined) as never,
      } as never);
      useSettingsStore.setState({ deleteAction: 'trash', permanentlyDeleteJunk: false } as never);
      useEmailStore.setState({
        isUnifiedView: false, viewingAccountId: null, selectedMailbox: 'tag-red',
        mailboxes: [mailbox('a', 'inbox', 'cf'), mailbox('x9', 'trash', 'cf')],
        accountMailboxes: {
          // Login B's folders, as the sidebar loaded them.
          'login-b': [mailbox('a', 'inbox', 'cf'), mailbox('b', 'trash', 'cf'), mailbox('c', 'junk', 'cf')],
          // Under the bare id: another login's "cf", fetched last.
          cf: [mailbox('a', 'inbox', 'cf'), mailbox('x9', 'trash', 'cf'), mailbox('x8', 'junk', 'cf')],
        },
        emails: [row], selectedEmail: null, selectedEmailKeys: new Set(),
        threadEmailsCache: new Map(), expandedThreadIds: new Set(),
      } as never);
    });

    it('come from its own login, not from the list cached under the bare account id', () => {
      expect(resolveEmailActionContext(useEmailStore.getState, row, a).mailboxes.map(m => m.id)).toEqual(['a', 'b', 'c']);
    });

    it('come from the list cached for its login and account when there is one', () => {
      useEmailStore.setState(s => ({ accountMailboxes: { ...s.accountMailboxes, 'login-b|cf': [mailbox('b', 'trash', 'cf')] } }));
      expect(resolveEmailActionContext(useEmailStore.getState, row, a).mailboxes.map(m => m.id)).toEqual(['b']);
    });

    it('delete moves it to its own Deleted Items', async () => {
      await useEmailStore.getState().deleteEmail(a, 'eaaaaab', false, 'login-b/cf:eaaaaab');
      expect(b.moveToTrash).toHaveBeenCalledWith('eaaaaab', 'b', 'cf', false);
      expect(a.moveToTrash).not.toHaveBeenCalled();
    });
  });
});

describe('tab message namesake', () => {
  beforeAll(freshStores);

  // A Pro message tab holds a message of the active login's OWN account. The
  // Mail tab meanwhile lists another account's folder that holds a message with
  // the same JMAP id. The tab's actions call the store the way
  // components/pro/pro-email-view.tsx does: (client, email.id, ...,
  // emailKeyFor(email), source), where the source is the login and JMAP account
  // the tab read the message from.

  const OWN = 'own-acct';        // primary JMAP account of the login
  const GROUP = 'group-acct';    // group mailbox reached through the same login
  const LOGIN = 'user@server';
  const OTHER_LOGIN = 'other@elsewhere';
  const ID = 'eaaaaab';

  function makeMailbox(overrides: Partial<Mailbox> = {}): Mailbox {
    return {
      id: 'a', name: 'Inbox', sortOrder: 0, totalEmails: 1, unreadEmails: 1, totalThreads: 1, unreadThreads: 1,
      myRights: { mayReadItems: true, mayAddItems: true, mayRemoveItems: true, maySetSeen: true, maySetKeywords: true, mayCreateChild: true, mayRename: true, mayDelete: true, maySubmit: true },
      isSubscribed: true, isShared: false, ...overrides,
    } as Mailbox;
  }

  function makeEmail(overrides: Partial<Email> = {}): Email {
    return { id: ID, threadId: 'b', subject: 'x', receivedAt: new Date().toISOString(), keywords: {}, mailboxIds: {}, ...overrides } as Email;
  }

  function makeClient(accountId: string, serverUrl = 'https://one.example') {
    return {
      getAccountId: () => accountId,
      getServerUrl: () => serverUrl,
      markAsRead: vi.fn().mockResolvedValue(undefined),
      toggleStar: vi.fn().mockResolvedValue(undefined),
      moveEmail: vi.fn().mockResolvedValue(undefined),
      moveToTrash: vi.fn().mockResolvedValue(undefined),
      deleteEmail: vi.fn().mockResolvedValue(undefined),
      getEmails: vi.fn().mockResolvedValue({ emails: [], hasMore: false, total: 0 }),
      getMailboxes: vi.fn().mockResolvedValue([]),
    } as unknown as IJMAPClient & Record<'markAsRead' | 'toggleStar' | 'moveEmail' | 'moveToTrash' | 'deleteEmail', ReturnType<typeof vi.fn>>;
  }

  const ownMailboxes = [
    makeMailbox({ id: 'a', role: 'inbox', accountId: OWN }),
    makeMailbox({ id: 'b', name: 'Deleted Items', role: 'trash', accountId: OWN }),
    makeMailbox({ id: 'f', name: 'Archive', role: 'archive', accountId: OWN }),
  ];
  const groupMailboxes = [
    makeMailbox({ id: `${GROUP}:a`, originalId: 'a', name: 'Team Inbox', role: 'inbox', isShared: true, accountId: GROUP }),
    makeMailbox({ id: `${GROUP}:b`, originalId: 'b', name: 'Deleted Items', role: 'trash', isShared: true, accountId: GROUP }),
    makeMailbox({ id: `${GROUP}:f`, originalId: 'f', name: 'Projects', isShared: true, accountId: GROUP }),
  ];

  /** What the tab passes: the login and account it read the message from, and the message. */
  const sourceOf = (email: Email): EmailActionSource => ({ clientAccountId: LOGIN, accountId: OWN, email });

  describe('Pro message tab of an own message while another account\'s folder is listed', () => {
    let client: ReturnType<typeof makeClient>;
    let otherClient: ReturnType<typeof makeClient>;
    /** The message as the tab holds it: read from the own account, stamped by the tab's own helper. */
    let tabEmail: Email;

    beforeEach(() => {
      client = makeClient(OWN);
      otherClient = makeClient('other-acct', 'https://two.example');
      useAuthStore.setState({
        activeAccountId: LOGIN,
        client,
        getClientForAccount: (id: string) => (id === LOGIN ? client : id === OTHER_LOGIN ? otherClient : undefined) as never,
        getAllConnectedClients: () => new Map([[LOGIN, client], [OTHER_LOGIN, otherClient]]) as never,
      } as never);
      useSettingsStore.setState({ deleteAction: 'trash', permanentlyDeleteJunk: false } as never);

      // The group mailbox's Inbox is open in the Mail tab (the "Shared" sidebar
      // section, not a unified view). Its rows are unstamped.
      useEmailStore.setState({
        isUnifiedView: false,
        unifiedRole: null,
        viewingAccountId: null,
        selectedMailbox: `${GROUP}:a`,
        mailboxes: [...ownMailboxes, ...groupMailboxes],
        accountMailboxes: {},
        processingReadStatus: new Set(),
        selectedEmail: null,
        emails: [makeEmail({ subject: 'group message', mailboxIds: { [`${GROUP}:a`]: true } })],
        selectedEmailKeys: new Set(),
      } as never);

      // ProEmailTabBody for a row double-clicked in the own Inbox:
      // client = the login's client, accountId = its own account.
      const loaded = makeEmail({ subject: 'own message', mailboxIds: { a: true } });
      tabEmail = stampProSource(loaded, { client, accountId: OWN }, LOGIN);
    });

    it('the tab stamps an own message of the active login with its login and account', () => {
      expect(tabEmail).toMatchObject({ sourceClientAccountId: LOGIN, sourceAccountId: OWN });
      // So its key is not the bare id the group's unstamped row has.
      expect(emailKeyFor(tabEmail)).not.toBe(ID);
    });

    it('Delete does not move the group mailbox\'s same-id message to Trash', async () => {
      expect(await useEmailStore.getState().deleteEmail(client, tabEmail.id, false, emailKeyFor(tabEmail), sourceOf(tabEmail))).toBe(true);
      expect(client.moveToTrash).toHaveBeenCalledTimes(1);
      for (const call of client.moveToTrash.mock.calls) {
        expect(call[2]).not.toBe(GROUP);
        // The own Trash.
        expect(call[1]).toBe('b');
      }
      // The group row is still listed.
      expect(useEmailStore.getState().emails.map((e) => e.subject)).toContain('group message');
    });

    it('Delete forever (own message in Trash) does not destroy the group mailbox\'s same-id message', async () => {
      // In the own Trash (b), whose raw id is the group's Trash too.
      const inTrash = { ...tabEmail, mailboxIds: { b: true } } as typeof tabEmail;
      await useEmailStore.getState().deleteEmail(client, inTrash.id, true, emailKeyFor(inTrash), sourceOf(inTrash));
      expect(client.deleteEmail).toHaveBeenCalledTimes(1);
      for (const call of client.deleteEmail.mock.calls) {
        expect(call[1]).not.toBe(GROUP);
      }
      expect(useEmailStore.getState().emails.map((e) => e.subject)).toContain('group message');
    });

    it('the "Delete permanently" setting destroys the own message, not the group one', async () => {
      useSettingsStore.setState({ deleteAction: 'permanent' } as never);
      await useEmailStore.getState().deleteEmail(client, tabEmail.id, false, emailKeyFor(tabEmail), sourceOf(tabEmail));
      expect(client.deleteEmail).toHaveBeenCalledTimes(1);
      expect(client.deleteEmail.mock.calls[0][1]).not.toBe(GROUP);
      expect(client.moveToTrash).not.toHaveBeenCalled();
    });

    it('Star does not flag the group mailbox\'s same-id message', async () => {
      await useEmailStore.getState().toggleStar(client, tabEmail.id, emailKeyFor(tabEmail), sourceOf(tabEmail));
      expect(client.toggleStar).toHaveBeenCalledTimes(1);
      for (const call of client.toggleStar.mock.calls) {
        expect(call[2]).not.toBe(GROUP);
      }
      expect(useEmailStore.getState().emails[0].keywords?.$flagged).toBeFalsy();
    });

    it('Mark read (also sent automatically when the tab opens) does not touch the group message', async () => {
      await useEmailStore.getState().markAsRead(client, tabEmail.id, true, undefined, sourceOf(tabEmail));
      expect(client.markAsRead).toHaveBeenCalledTimes(1);
      for (const call of client.markAsRead.mock.calls) {
        expect(call[2]).not.toBe(GROUP);
      }
      expect(useEmailStore.getState().emails[0].keywords?.$seen).toBeFalsy();
    });

    it('Move (to the own Archive) does not move the group message', async () => {
      await useEmailStore.getState().moveToMailbox(client, tabEmail.id, 'f', emailKeyFor(tabEmail), sourceOf(tabEmail));
      expect(client.moveEmail).toHaveBeenCalledTimes(1);
      for (const call of client.moveEmail.mock.calls) {
        expect(call[2]).not.toBe(GROUP);
      }
      expect(useEmailStore.getState().emails.map((e) => e.subject)).toContain('group message');
    });

    it('Move to a folder of another account is refused, even when its bare id exists in the own account', async () => {
      await expect(useEmailStore.getState().moveToMailbox(client, tabEmail.id, `${GROUP}:f`, emailKeyFor(tabEmail), sourceOf(tabEmail)))
        .rejects.toThrow();
      expect(client.moveEmail).not.toHaveBeenCalled();
    });

    it('with another LOGIN\'s folder listed, Delete does not go to that login\'s server', async () => {
      useEmailStore.setState({
        viewingAccountId: OTHER_LOGIN,
        selectedMailbox: 'a',
        accountMailboxes: {
          [OTHER_LOGIN]: [
            makeMailbox({ id: 'a', role: 'inbox', accountId: 'other-acct' }),
            makeMailbox({ id: 'b', role: 'trash', accountId: 'other-acct' }),
          ],
        },
        emails: [makeEmail({ subject: 'other login message', mailboxIds: { a: true } })],
      } as never);
      await useEmailStore.getState().deleteEmail(client, tabEmail.id, false, emailKeyFor(tabEmail), sourceOf(tabEmail));
      expect(otherClient.moveToTrash).not.toHaveBeenCalled();
      expect(otherClient.deleteEmail).not.toHaveBeenCalled();
      expect(client.moveToTrash).toHaveBeenCalledTimes(1);
      expect(useEmailStore.getState().emails.map((e) => e.subject)).toEqual(['other login message']);
    });

    it('a login without a client is refused, never written through another one', async () => {
      // A message the tab read through a third login, which has no client now.
      const gone: EmailActionSource = { clientAccountId: 'gone@server', email: tabEmail };
      await expect(useEmailStore.getState().deleteEmail(client, tabEmail.id, false, emailKeyFor(tabEmail), gone))
        .rejects.toThrow('Not connected');
      await expect(useEmailStore.getState().markAsRead(client, tabEmail.id, true, undefined, gone)).rejects.toThrow('Not connected');
      await expect(useEmailStore.getState().toggleStar(client, tabEmail.id, emailKeyFor(tabEmail), gone)).rejects.toThrow('Not connected');
      await expect(useEmailStore.getState().moveToMailbox(client, tabEmail.id, 'f', emailKeyFor(tabEmail), gone)).rejects.toThrow('Not connected');
      for (const c of [client, otherClient]) {
        expect(c.moveToTrash).not.toHaveBeenCalled();
        expect(c.markAsRead).not.toHaveBeenCalled();
        expect(c.toggleStar).not.toHaveBeenCalled();
        expect(c.moveEmail).not.toHaveBeenCalled();
      }
    });
  });

  describe('Pro message tab: the list row that is the same message', () => {
    let client: ReturnType<typeof makeClient>;
    let tabEmail: Email;

    beforeEach(() => {
      client = makeClient(OWN);
      useAuthStore.setState({
        activeAccountId: LOGIN,
        client,
        getClientForAccount: (id: string) => (id === LOGIN ? client : undefined) as never,
        getAllConnectedClients: () => new Map([[LOGIN, client]]) as never,
      } as never);
      useSettingsStore.setState({ deleteAction: 'trash', permanentlyDeleteJunk: false } as never);
      useEmailStore.setState({
        isUnifiedView: false, unifiedRole: null, viewingAccountId: null,
        selectedMailbox: `${GROUP}:a`,
        mailboxes: [...ownMailboxes, ...groupMailboxes],
        accountMailboxes: {}, processingReadStatus: new Set(), selectedEmail: null, selectedEmailKeys: new Set(),
        emails: [makeEmail({ id: 'eaaaaac', subject: 'other id', mailboxIds: { [`${GROUP}:a`]: true } })],
      } as never);
      tabEmail = stampProSource(makeEmail({ subject: 'own message', mailboxIds: { a: true } }), { client, accountId: OWN }, LOGIN);
    });

    it('works when the message is not in the list', async () => {
      const done = await useEmailStore.getState().deleteEmail(client, tabEmail.id, false, emailKeyFor(tabEmail), sourceOf(tabEmail));
      expect(done).toBe(true);
      expect(client.moveToTrash).toHaveBeenCalledWith(ID, 'b', undefined, false);
      expect(useEmailStore.getState().emails.map((e) => e.subject)).toEqual(['other id']);
    });

    it('a stamped namesake row (unified view) is left alone', async () => {
      useEmailStore.setState({
        isUnifiedView: true, unifiedRole: 'inbox', selectedMailbox: null,
        emails: [makeEmail({ subject: 'group message', mailboxIds: { a: true }, sourceClientAccountId: LOGIN, sourceAccountId: GROUP })],
      } as never);
      const done = await useEmailStore.getState().deleteEmail(client, tabEmail.id, false, emailKeyFor(tabEmail), sourceOf(tabEmail));
      expect(done).toBe(true);
      expect(client.moveToTrash.mock.calls[0][2]).not.toBe(GROUP);
      expect(useEmailStore.getState().emails.map((e) => e.subject)).toEqual(['group message']);
    });

    it('unified view: Mark read from the tab does not touch a stamped group namesake', async () => {
      useEmailStore.setState({
        isUnifiedView: true, unifiedRole: 'inbox', selectedMailbox: null,
        emails: [makeEmail({ subject: 'group message', mailboxIds: { a: true }, sourceClientAccountId: LOGIN, sourceAccountId: GROUP })],
      } as never);
      await useEmailStore.getState().markAsRead(client, tabEmail.id, true, undefined, sourceOf(tabEmail));
      for (const call of client.markAsRead.mock.calls) {
        expect(call[2]).not.toBe(GROUP);
      }
      expect(useEmailStore.getState().emails[0].keywords?.$seen).toBeFalsy();
    });

    it('the stamped unified row of the same message follows the write', async () => {
      useEmailStore.setState({
        isUnifiedView: true, unifiedRole: 'inbox', selectedMailbox: null,
        emails: [
          makeEmail({ subject: 'group message', mailboxIds: { a: true }, sourceClientAccountId: LOGIN, sourceAccountId: GROUP }),
          makeEmail({ subject: 'own message', mailboxIds: { a: true }, sourceClientAccountId: LOGIN, sourceAccountId: OWN }),
        ],
      } as never);
      await useEmailStore.getState().toggleStar(client, tabEmail.id, emailKeyFor(tabEmail), sourceOf(tabEmail));
      const flagged = Object.fromEntries(useEmailStore.getState().emails.map((e) => [e.subject, !!e.keywords?.$flagged]));
      expect(flagged).toEqual({ 'group message': false, 'own message': true });
    });

    it('an unstamped row of the own folder that is listed is the same message and follows the write', async () => {
      useEmailStore.setState({
        selectedMailbox: 'a',
        emails: [makeEmail({ subject: 'own message', mailboxIds: { a: true } })],
      } as never);
      await useEmailStore.getState().deleteEmail(client, tabEmail.id, false, emailKeyFor(tabEmail), sourceOf(tabEmail));
      expect(client.moveToTrash).toHaveBeenCalledWith(ID, 'b', undefined, false);
      expect(useEmailStore.getState().emails).toEqual([]);
    });
  });
});

describe('tab write in flight', () => {
  beforeAll(freshStores);

  // A Pro message tab acts on an own message while the Mail tab lists the own
  // Inbox (the row there is the same message). The request is still on its way
  // when the user opens the team mailbox's Inbox in the Mail tab, which lists a
  // message with the same id. When the request comes back, only a row that is
  // the same message may follow it: the team's row is another message.

  const OWN = 'own-acct';
  const GROUP = 'group-acct';
  const LOGIN = 'user@server';
  const ID = 'eaaaaab';

  function makeMailbox(overrides: Partial<Mailbox> = {}): Mailbox {
    return {
      id: 'a', name: 'Inbox', sortOrder: 0, totalEmails: 1, unreadEmails: 1, totalThreads: 1, unreadThreads: 1,
      myRights: { mayReadItems: true, mayAddItems: true, mayRemoveItems: true, maySetSeen: true, maySetKeywords: true, mayCreateChild: true, mayRename: true, mayDelete: true, maySubmit: true },
      isSubscribed: true, isShared: false, ...overrides,
    } as Mailbox;
  }

  const makeEmail = (overrides: Partial<Email> = {}): Email => ({ id: ID, threadId: 'b', subject: 'x', receivedAt: new Date().toISOString(), keywords: {}, mailboxIds: {}, ...overrides } as Email);

  const ownMailboxes = [
    makeMailbox({ id: 'a', role: 'inbox', accountId: OWN }),
    makeMailbox({ id: 'b', name: 'Deleted Items', role: 'trash', accountId: OWN }),
  ];
  const groupMailboxes = [
    makeMailbox({ id: `${GROUP}:a`, originalId: 'a', name: 'Team Inbox', role: 'inbox', isShared: true, accountId: GROUP }),
    makeMailbox({ id: `${GROUP}:b`, originalId: 'b', name: 'Deleted Items', role: 'trash', isShared: true, accountId: GROUP }),
  ];

  function deferred() {
    let resolve!: () => void;
    const promise = new Promise<void>((r) => { resolve = r; });
    return { promise, resolve };
  }

  describe('a write from a Pro message tab that is still on its way when the Mail tab opens another account\'s folder', () => {
    let gate: ReturnType<typeof deferred>;
    let client: IJMAPClient & Record<'markAsRead' | 'toggleStar' | 'moveToTrash' | 'batchUpdateKeywords', ReturnType<typeof vi.fn>>;
    const ownRow = makeEmail({ subject: 'own message', mailboxIds: { a: true } });
    const source: EmailActionSource = { clientAccountId: LOGIN, accountId: OWN, email: ownRow };

    /** The user opens the team's Inbox in the Mail tab: its row has the same id. */
    const openTeamInbox = () => useEmailStore.setState({
      selectedMailbox: `${GROUP}:a`,
      emails: [makeEmail({ subject: 'group message', mailboxIds: { [`${GROUP}:a`]: true } })],
      selectedEmail: null,
    } as never);

    beforeEach(() => {
      gate = deferred();
      const held = () => vi.fn(() => gate.promise);
      client = {
        getAccountId: () => OWN,
        getServerUrl: () => 'https://one.example',
        markAsRead: held(), toggleStar: held(), moveToTrash: held(), batchUpdateKeywords: held(),
        getEmails: vi.fn().mockResolvedValue({ emails: [], hasMore: false, total: 0 }),
        getMailboxes: vi.fn().mockResolvedValue([]),
      } as never;
      useAuthStore.setState({
        activeAccountId: LOGIN, client,
        getClientForAccount: (id: string) => (id === LOGIN ? client : undefined) as never,
        getAllConnectedClients: () => new Map([[LOGIN, client]]) as never,
      } as never);
      useSettingsStore.setState({ deleteAction: 'trash', permanentlyDeleteJunk: false } as never);
      useEmailStore.setState({
        isUnifiedView: false, unifiedRole: null, viewingAccountId: null,
        selectedMailbox: 'a',
        mailboxes: [...ownMailboxes, ...groupMailboxes], accountMailboxes: {},
        processingReadStatus: new Set(), selectedEmail: null,
        emails: [ownRow], selectedEmailKeys: new Set(),
        threadEmailsCache: new Map(),
      } as never);
    });

    it('Mark read leaves the team row unread', async () => {
      const pending = useEmailStore.getState().markAsRead(client, ID, true, undefined, source);
      await Promise.resolve();
      openTeamInbox();
      gate.resolve();
      await pending;
      expect(client.markAsRead).toHaveBeenCalledWith(ID, true, undefined);
      const listed = useEmailStore.getState().emails;
      expect(listed.map((e) => e.subject)).toEqual(['group message']);
      expect(listed[0].keywords?.$seen ?? false).toBe(false);
      // The team Inbox's unread counter is the team's, not this message's.
      expect(useEmailStore.getState().mailboxes.find((m) => m.id === `${GROUP}:a`)?.unreadEmails).toBe(1);
    });

    it('Star leaves the team row unflagged', async () => {
      const pending = useEmailStore.getState().toggleStar(client, ID, undefined, source);
      await Promise.resolve();
      openTeamInbox();
      gate.resolve();
      await pending;
      expect(useEmailStore.getState().emails[0].keywords?.$flagged ?? false).toBe(false);
    });

    it('Delete leaves the team row listed', async () => {
      const pending = useEmailStore.getState().deleteEmail(client, ID, false, undefined, source);
      await Promise.resolve();
      await Promise.resolve();
      openTeamInbox();
      gate.resolve();
      await pending;
      expect(client.moveToTrash).toHaveBeenCalledWith(ID, 'b', undefined, false);
      expect(useEmailStore.getState().emails.map((e) => e.subject)).toEqual(['group message']);
    });

    it('a tag leaves the team row untagged', async () => {
      const pending = useEmailStore.getState().patchEmailKeywords(client, ID, { '$label:red': true }, undefined, source);
      await Promise.resolve();
      openTeamInbox();
      gate.resolve();
      await pending;
      expect(useEmailStore.getState().emails[0].keywords?.['$label:red'] ?? false).toBe(false);
    });
  });
});

describe('shared folder actions', () => {
  beforeAll(freshStores);

  // Regression coverage for batch actions performed while viewing a shared/group
  // mailbox DIRECTLY (the "Shared" sidebar section), not through the unified inbox.
  //
  // In this view the emails are undecorated (no `sourceAccountId`): they are
  // fetched from the owner account through the active login client, and only their
  // `mailboxIds` are namespaced. The batch actions grouped such emails under the
  // `'__default__'` bucket and dispatched them to the *user's own* account with no
  // JMAP accountId. Stalwart then returns the ids as `updated: null` with an
  // unchanged state (a silent no-op, no `notUpdated`), so the UI drops the rows
  // optimistically and they reappear on the next reload. The action must instead
  // carry the viewed shared folder's owner accountId (reached via the active
  // client), exactly like the single-email path and `fetchEmails` already do.

  function makeMailbox(overrides: Partial<Mailbox> = {}): Mailbox {
    return {
      id: 'inbox',
      name: 'Inbox',
      sortOrder: 0,
      totalEmails: 0,
      unreadEmails: 0,
      totalThreads: 0,
      unreadThreads: 0,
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
      mailboxIds: {},
      ...overrides,
    } as Email;
  }

  function makeClient() {
    return makeClientDouble({
      markAsRead: vi.fn().mockResolvedValue(undefined),
      toggleStar: vi.fn().mockResolvedValue(undefined),
      moveEmail: vi.fn().mockResolvedValue(undefined),
      getThread: vi.fn().mockResolvedValue({ id: 'thread-1', emailIds: ['e1'] }),
      batchMarkAsRead: vi.fn().mockResolvedValue(undefined),
      batchDeleteEmails: vi.fn().mockResolvedValue(undefined),
      batchMoveEmails: vi.fn().mockResolvedValue(undefined),
      batchArchiveEmails: vi.fn().mockResolvedValue(undefined),
      markAsSpam: vi.fn().mockResolvedValue(undefined),
      undoSpam: vi.fn().mockResolvedValue(undefined),
      getEmails: vi.fn().mockResolvedValue({ emails: [], hasMore: false, total: 0 }),
      getMailboxes: vi.fn().mockResolvedValue([]),
    }) as unknown as IJMAPClient;
  }

  describe('non-unified shared-folder batch action routing', () => {
    let activeClient: IJMAPClient; // account-a, the logged-in user, also reaches owner-x

    beforeEach(() => {
      activeClient = makeClient();

      // Only the active login exists; the shared owner 'owner-x' is reached
      // THROUGH it (there is no separate login client for a group mailbox).
      useAuthStore.setState({
        activeAccountId: 'account-a',
        getClientForAccount: (id: string) => (id === 'account-a' ? activeClient : undefined) as never,
      } as never);

      useSettingsStore.setState({ deleteAction: 'trash', permanentlyDeleteJunk: false } as never);

      // Viewing the shared inbox directly: not unified, no viewingAccountId set (the
      // "Shared" section selects the namespaced folder id through handleMailboxSelect).
      // `mailboxes` is the merged own+shared list the sidebar renders, so it contains
      // BOTH the user's own trash and the shared folders.
      useEmailStore.setState({
        isUnifiedView: false,
        unifiedRole: null,
        viewingAccountId: null,
        selectedMailbox: 'owner-x:x-inbox',
        mailboxes: [
          // Own folders are listed first (as getMailboxes emits them), so an
          // unscoped `find(role==='archive'|'trash')` would wrongly pick these.
          makeMailbox({ id: 'a-inbox', role: 'inbox' }),
          makeMailbox({ id: 'a-trash', name: 'Deleted Items', role: 'trash' }),
          makeMailbox({ id: 'a-archive', name: 'Archive', role: 'archive' }),
          makeMailbox({ id: 'owner-x:x-inbox', originalId: 'x-inbox', name: 'Shared Inbox', role: 'inbox', isShared: true, accountId: 'owner-x', unreadEmails: 2, totalEmails: 5 }),
          makeMailbox({ id: 'owner-x:x-trash', originalId: 'x-trash', name: 'Deleted Items', role: 'trash', isShared: true, accountId: 'owner-x' }),
          makeMailbox({ id: 'owner-x:x-archive', originalId: 'x-archive', name: 'Archive', role: 'archive', isShared: true, accountId: 'owner-x' }),
        ],
        accountMailboxes: {
          'owner-x': [
            makeMailbox({ id: 'owner-x:x-inbox', originalId: 'x-inbox', role: 'inbox', isShared: true, accountId: 'owner-x' }),
            makeMailbox({ id: 'owner-x:x-trash', originalId: 'x-trash', role: 'trash', isShared: true, accountId: 'owner-x' }),
            makeMailbox({ id: 'owner-x:x-archive', originalId: 'x-archive', role: 'archive', isShared: true, accountId: 'owner-x' }),
          ],
        },
        processingReadStatus: new Set(),
        selectedEmail: null,
        emails: [
          makeEmail({ id: 'e1', keywords: {}, mailboxIds: { 'owner-x:x-inbox': true } }),
          makeEmail({ id: 'e2', keywords: {}, mailboxIds: { 'owner-x:x-inbox': true } }),
        ],
        selectedEmailKeys: new Set(['e1', 'e2']),
      });
    });

    it('batchDelete moves shared emails to the SHARED trash on the owner account', async () => {
      useSettingsStore.setState({ deleteAction: 'trash' } as never);
      await useEmailStore.getState().batchDelete(activeClient);

      // Owner account + owner's trash id, reached via the active client — NOT the
      // user's own trash on their own account.
      expect(activeClient.batchMoveEmails).toHaveBeenCalledWith(['e1', 'e2'], 'x-trash', 'owner-x', false);
    });

    it('batchMoveToMailbox moves shared emails within the owner account', async () => {
      await useEmailStore.getState().batchMoveToMailbox(activeClient, 'owner-x:x-archive');

      expect(activeClient.batchMoveEmails).toHaveBeenCalledWith(['e1', 'e2'], 'x-archive', 'owner-x');
    });

    it('batchMarkAsRead marks shared emails read on the owner account', async () => {
      await useEmailStore.getState().batchMarkAsRead(activeClient, true);

      expect(activeClient.batchMarkAsRead).toHaveBeenCalledWith(['e1', 'e2'], true, 'owner-x');
    });

    it('markThreadAsRead marks a shared conversation read on the owner account', async () => {
      // Opening a conversation in the shared inbox. Its ids belong to owner-x;
      // the login's own account may hold unrelated messages with the same ids.
      useEmailStore.setState({
        emails: [
          makeEmail({ id: 'e1', threadId: 'thread-1', keywords: {}, mailboxIds: { 'owner-x:x-inbox': true } }),
          makeEmail({ id: 'e2', threadId: 'thread-1', keywords: {}, mailboxIds: { 'owner-x:x-inbox': true } }),
        ],
      });

      await useEmailStore.getState().markThreadAsRead(activeClient, 'thread-1');

      expect(activeClient.batchMarkAsRead).toHaveBeenCalledTimes(1);
      expect(activeClient.batchMarkAsRead).toHaveBeenCalledWith(['e1', 'e2'], true, 'owner-x');
    });

    it('batchArchive archives shared emails into the SHARED archive on the owner account', async () => {
      await useEmailStore.getState().batchArchive(activeClient);

      // Owner archive id + owner accountId — not the user's own archive/account.
      expect(activeClient.batchArchiveEmails).toHaveBeenCalledWith(
        [{ id: 'e1', receivedAt: expect.any(String) }, { id: 'e2', receivedAt: expect.any(String) }],
        'x-archive',
        'single',
        expect.anything(),
        'owner-x',
      );
    });

    it('batchMarkAsSpam moves shared emails to junk on the owner account', async () => {
      await useEmailStore.getState().batchMarkAsSpam(activeClient, ['e1', 'e2']);

      expect((activeClient.markAsSpam as ReturnType<typeof vi.fn>).mock.calls).toEqual([['e1', 'owner-x', false], ['e2', 'owner-x', false]]);
      expect(useEmailStore.getState().emails).toEqual([]);
    });

    it('batchMarkAsSpam rejects, instead of letting the caller report a move, when the viewed folder is unknown', async () => {
      useEmailStore.setState({ selectedMailbox: 'owner-x:gone' });

      await expect(useEmailStore.getState().batchMarkAsSpam(activeClient, ['e1'])).rejects.toThrow('Mailbox not found');
      expect(activeClient.markAsSpam).not.toHaveBeenCalled();
      expect(useEmailStore.getState().emails.map((e) => e.id)).toEqual(['e1', 'e2']);
    });

    it('batchUndoSpam puts shared emails back in the owner account Inbox', async () => {
      await useEmailStore.getState().batchUndoSpam(activeClient, ['e1', 'e2']);

      expect((activeClient.undoSpam as ReturnType<typeof vi.fn>).mock.calls).toEqual([['e1', 'x-inbox', 'owner-x'], ['e2', 'x-inbox', 'owner-x']]);
    });

    it('single-email archive resolves the SHARED archive when a shared inbox is selected (#889)', async () => {
      // mail-app's handleArchive resolves its target with the same helper as
      // batchArchive; with the shared inbox selected it must pick the owner's
      // archive, not the user's own one listed first in the merged list.
      const { mailboxes, selectedMailbox } = useEmailStore.getState();
      const archive = findArchiveMailbox(mailboxes, selectedMailbox);
      expect(archive?.id).toBe('owner-x:x-archive');
      expect(archive?.accountId).toBe('owner-x');

      // Moving into that folder targets the owner account with the owner's bare id.
      await useEmailStore.getState().moveThreadToMailbox(activeClient, 'e1', archive!.id);
      expect(activeClient.moveEmail).toHaveBeenCalledWith('e1', 'x-archive', 'owner-x');
    });

    it('single-email archive resolves the OWN archive when an own folder is selected', () => {
      const { mailboxes } = useEmailStore.getState();
      expect(findArchiveMailbox(mailboxes, 'a-inbox')?.id).toBe('a-archive');
      // Unified view pins the owning account explicitly.
      expect(findArchiveMailbox(mailboxes, 'unified-inbox', 'owner-x')?.id).toBe('owner-x:x-archive');
    });

    it('takes the folder with the archive role over one that is only named Archive, whatever comes first', () => {
      const named = { id: 'named', name: 'Archive', parentId: 'projects' } as Mailbox;
      const real = { id: 'real', name: 'Old mail', role: 'archive' } as Mailbox;
      expect(findArchiveMailbox([named, real], null)?.id).toBe('real');
      expect(findArchiveMailbox([named], null)?.id).toBe('named');
    });

    it('leaves own-account batch delete untouched (no owner accountId)', async () => {
      // Selecting the user's own inbox: undecorated emails must still route to the
      // own account with no JMAP accountId (undefined), moving to the own trash.
      useEmailStore.setState({
        selectedMailbox: 'a-inbox',
        emails: [
          makeEmail({ id: 'o1', keywords: {}, mailboxIds: { 'a-inbox': true } }),
          makeEmail({ id: 'o2', keywords: {}, mailboxIds: { 'a-inbox': true } }),
        ],
        selectedEmailKeys: new Set(['o1', 'o2']),
      });

      useSettingsStore.setState({ deleteAction: 'trash' } as never);
      await useEmailStore.getState().batchDelete(activeClient);

      expect(activeClient.batchMoveEmails).toHaveBeenCalledWith(['o1', 'o2'], 'a-trash', undefined, false);
    });
  });
});

describe('shared folder keywords', () => {
  beforeAll(freshStores);

  // Regression coverage for keyword writes (tags, $pinned, $answered/$forwarded,
  // $mdnsent) performed while viewing a shared/group mailbox DIRECTLY from the
  // "Shared" sidebar section, rather than through the unified inbox.
  //
  // Same shape as email-store-shared-folder-actions.test.ts: in this view the
  // emails are undecorated (no `sourceAccountId`) because they are fetched from
  // the owner account through the active login client. The keyword call sites
  // resolved the target account as `isUnifiedView ? email.sourceAccountId :
  // undefined`, so outside the unified view the write went to the reaching
  // client's own account. Stalwart answers that with `notUpdated` / an unchanged
  // state and no error, so the UI showed the tag until the next reload and then
  // silently lost it.
  //
  // `toggleStar` never had the bug because it routes through
  // `resolveEmailActionContext`, which resolves the owner from the selected
  // mailbox when the email carries no source reference. These tests pin the
  // keyword paths to that same resolver.

  function makeMailbox(overrides: Partial<Mailbox> = {}): Mailbox {
    return {
      id: 'inbox',
      name: 'Inbox',
      sortOrder: 0,
      totalEmails: 0,
      unreadEmails: 0,
      totalThreads: 0,
      unreadThreads: 0,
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
      mailboxIds: {},
      ...overrides,
    } as Email;
  }

  function makeClient() {
    return {
      updateEmailKeywords: vi.fn().mockResolvedValue(undefined),
      batchUpdateKeywords: vi.fn().mockResolvedValue(undefined),
      setKeyword: vi.fn().mockResolvedValue(undefined),
      toggleStar: vi.fn().mockResolvedValue(undefined),
    } as unknown as IJMAPClient;
  }

  describe('non-unified shared-folder keyword routing', () => {
    let activeClient: IJMAPClient; // account-a, the logged-in user, also reaches owner-x

    beforeEach(() => {
      activeClient = makeClient();

      // Only the active login exists; the shared owner 'owner-x' is reached
      // THROUGH it (a group mailbox has no separate login client).
      useAuthStore.setState({
        activeAccountId: 'account-a',
        getClientForAccount: (id: string) => (id === 'account-a' ? activeClient : undefined) as never,
      } as never);

      // Viewing the shared inbox directly: not unified, no viewingAccountId.
      useEmailStore.setState({
        isUnifiedView: false,
        unifiedRole: null,
        viewingAccountId: null,
        selectedMailbox: 'owner-x:x-inbox',
        mailboxes: [
          makeMailbox({ id: 'a-inbox', role: 'inbox' }),
          makeMailbox({
            id: 'owner-x:x-inbox',
            originalId: 'x-inbox',
            name: 'Shared Inbox',
            role: 'inbox',
            isShared: true,
            accountId: 'owner-x',
          }),
        ],
        accountMailboxes: {},
        selectedEmail: null,
        emails: [makeEmail({ id: 'e1', keywords: {}, mailboxIds: { 'owner-x:x-inbox': true } })],
        selectedEmailKeys: new Set<string>(),
      } as never);
    });

    it('setEmailKeywords writes tags to the OWNER account, not the reaching account', async () => {
      await useEmailStore.getState().setEmailKeywords(activeClient, 'e1', { '$label:work': true });

      expect(activeClient.batchUpdateKeywords).toHaveBeenCalledWith(
        ['e1'],
        { 'keywords/$label:work': true },
        'owner-x',
      );
      // The tag shows at once.
      expect(useEmailStore.getState().emails.find(e => e.id === 'e1')?.keywords).toEqual({ '$label:work': true });
    });

    it('setEmailKeywords keeps the old tags when Stalwart 1.0 refuses the keyword', async () => {
      // What batchUpdateKeywords throws for a `notUpdated` entry on 1.0 (0.16
      // accepts the write and cuts the keyword to 128 characters instead).
      const refusal = jmapError('Failed to update keywords: Keywords cannot be longer than 128 bytes.', {
        type: 'invalidProperties', properties: ['keywords'],
      });
      vi.mocked(activeClient.batchUpdateKeywords).mockRejectedValueOnce(refusal);

      await expect(useEmailStore.getState().setEmailKeywords(activeClient, 'e1', { [`$label:${'x'.repeat(130)}`]: true }))
        .rejects.toBe(refusal);
      expect(useEmailStore.getState().emails.find(e => e.id === 'e1')?.keywords).toEqual({});
    });

    it('writes only the keywords that change, not the whole set from the row', async () => {
      // The row is stale: another client has since marked the mail read. A
      // whole-map write from this row would clear $seen again.
      useEmailStore.setState({
        emails: [makeEmail({ id: 'e1', keywords: { $flagged: true }, mailboxIds: { 'owner-x:x-inbox': true } })],
      } as never);

      await useEmailStore.getState().setEmailKeywords(activeClient, 'e1', { $flagged: true, '$label:work': true });

      expect(activeClient.updateEmailKeywords).not.toHaveBeenCalled();
      expect(activeClient.batchUpdateKeywords).toHaveBeenCalledWith(['e1'], { 'keywords/$label:work': true }, 'owner-x');
    });

    it('clears a keyword with null rather than writing false', async () => {
      useEmailStore.setState({
        emails: [makeEmail({ id: 'e1', keywords: { '$label:work': true }, mailboxIds: { 'owner-x:x-inbox': true } })],
      } as never);

      await useEmailStore.getState().patchEmailKeywords(activeClient, 'e1', { '$label:work': false });

      expect(activeClient.batchUpdateKeywords).toHaveBeenCalledWith(['e1'], { 'keywords/$label:work': null }, 'owner-x');
      expect(useEmailStore.getState().emails.find(e => e.id === 'e1')?.keywords).toEqual({});
    });

    it('markEmailKeyword writes $answered to the OWNER account', async () => {
      await useEmailStore.getState().markEmailKeyword(activeClient, 'e1', '$answered');

      // With $seen in the same Email/set, as "Mark as read after replying or forwarding" is on (#1756).
      expect(activeClient.batchUpdateKeywords).toHaveBeenCalledWith(['e1'], { 'keywords/$answered': true, 'keywords/$seen': true }, 'owner-x');
    });

    it('markEmailKeyword writes to the login and account the reply started from, not a namesake in the open folder', async () => {
      // The reply was written to the group's e1; by the time it is sent the
      // own Inbox is open, and the own account has an e1 too.
      useEmailStore.setState({
        selectedMailbox: 'a-inbox',
        emails: [makeEmail({ id: 'e1', mailboxIds: { 'a-inbox': true } })],
      } as never);

      await useEmailStore.getState().markEmailKeyword(activeClient, 'e1', '$answered', { clientAccountId: 'account-a', accountId: 'owner-x' });

      expect(activeClient.batchUpdateKeywords).toHaveBeenCalledWith(['e1'], { 'keywords/$answered': true, 'keywords/$seen': true }, 'owner-x');
    });

    it('markEmailKeyword with a source that names only an account writes there, not to the listed row with the id', async () => {
      // The source of a message read outside the list (a reader that was not
      // told its login): the own account, while the group folder is listed and
      // holds an e1 too.
      await useEmailStore.getState().markEmailKeyword(activeClient, 'e1', '$mdnsent', { accountId: 'account-a-primary' });

      expect(activeClient.setKeyword).toHaveBeenCalledTimes(1);
      expect(activeClient.setKeyword).toHaveBeenCalledWith('e1', '$mdnsent', 'account-a-primary');
    });

    it('markEmailKeyword writes nothing when the login the reply started from is gone', async () => {
      await expect(useEmailStore.getState().markEmailKeyword(activeClient, 'e1', '$answered', { clientAccountId: 'account-b', accountId: 'owner-x' }))
        .rejects.toThrow('Not connected');

      expect(activeClient.setKeyword).not.toHaveBeenCalled();
    });

    it('routes a keyword write for an email that is only the selected email', async () => {
      // The read-receipt ($mdnsent) path acts on the open message, which is not
      // necessarily in the current `emails` page.
      useEmailStore.setState({
        emails: [],
        selectedEmail: makeEmail({ id: 'open-1', mailboxIds: { 'owner-x:x-inbox': true } }),
      } as never);

      await useEmailStore.getState().markEmailKeyword(activeClient, 'open-1', '$mdnsent');

      expect(activeClient.setKeyword).toHaveBeenCalledWith('open-1', '$mdnsent', 'owner-x');
    });

    it('does NOT guess an owner for an email the store does not know', async () => {
      // A Pro tab fetches its own email and never puts it in `emails` or
      // `selectedEmail`. The selected mailbox says nothing about that message's
      // owner, so routing by it would send an own-account write to the shared
      // account merely because a shared folder happened to be open. Such a write
      // must keep the previous behaviour: no explicit accountId.
      useEmailStore.setState({ emails: [], selectedEmail: null } as never);

      await useEmailStore.getState().markEmailKeyword(activeClient, 'tab-only', '$mdnsent');

      expect(activeClient.setKeyword).toHaveBeenCalledWith('tab-only', '$mdnsent', undefined);
    });

    it('leaves own-account keyword writes untouched (no JMAP accountId)', async () => {
      // Selecting the user's own inbox must still write to the own account with
      // no explicit accountId, exactly as before.
      useEmailStore.setState({
        selectedMailbox: 'a-inbox',
        emails: [makeEmail({ id: 'o1', keywords: {}, mailboxIds: { 'a-inbox': true } })],
      } as never);

      await useEmailStore.getState().setEmailKeywords(activeClient, 'o1', { '$label:work': true });

      expect(activeClient.batchUpdateKeywords).toHaveBeenCalledWith(
        ['o1'],
        { 'keywords/$label:work': true },
        undefined,
      );
    });

    it('still routes by the email source in the unified view', async () => {
      // The aggregate path keeps precedence: a decorated email routes to its own
      // source account even though a different mailbox is selected.
      useEmailStore.setState({
        isUnifiedView: true,
        selectedMailbox: 'a-inbox',
        emails: [
          makeEmail({
            id: 'u1',
            sourceClientAccountId: 'account-a',
            sourceAccountId: 'owner-y',
            mailboxIds: {},
          }),
        ],
      } as never);

      await useEmailStore.getState().setEmailKeywords(activeClient, 'u1', { '$label:work': true });

      expect(activeClient.batchUpdateKeywords).toHaveBeenCalledWith(
        ['u1'],
        { 'keywords/$label:work': true },
        'owner-y',
      );
    });
  });

  describe('batchSetTag (#1077)', () => {
    let client: IJMAPClient;
    const fetchTagCounts = vi.fn().mockResolvedValue(undefined);

    beforeEach(() => {
      client = makeClient();
      fetchTagCounts.mockClear();
      useAuthStore.setState({
        activeAccountId: 'account-a',
        getClientForAccount: (id: string) => (id === 'account-a' ? client : undefined) as never,
      } as never);
      useEmailStore.setState({
        isUnifiedView: false,
        unifiedRole: null,
        viewingAccountId: null,
        selectedKeyword: null,
        selectedMailbox: 'a-inbox',
        mailboxes: [makeMailbox({ id: 'a-inbox', role: 'inbox' })],
        accountMailboxes: {},
        selectedEmail: null,
        emails: [
          makeEmail({ id: 'e1', keywords: { $seen: true, '$label:home': true } }),
          makeEmail({ id: 'e2', keywords: { '$label:work': true } }),
          makeEmail({ id: 'e3', keywords: { '$color:work': true } }),
          makeEmail({ id: 'e4', keywords: {} }),
        ],
        selectedEmailKeys: new Set(['e1', 'e2', 'e3']),
        fetchTagCounts,
      } as never);
    });

    const keywordsOf = (id: string) => useEmailStore.getState().emails.find(e => e.id === id)?.keywords;

    it('adds the tag to the selected messages that lack it and keeps their other keywords', async () => {
      await useEmailStore.getState().batchSetTag(client, 'work', true);

      // e2 and e3 already carry it (e3 under the legacy prefix); e4 is not selected.
      expect(client.batchUpdateKeywords).toHaveBeenCalledTimes(1);
      expect(client.batchUpdateKeywords).toHaveBeenCalledWith(['e1'], { 'keywords/$label:work': true }, undefined);
      expect(keywordsOf('e1')).toEqual({ $seen: true, '$label:home': true, '$label:work': true });
      expect(keywordsOf('e4')).toEqual({});
      expect(useEmailStore.getState().selectedEmailKeys.size).toBe(3);
      expect(fetchTagCounts).toHaveBeenCalled();
    });

    it('removes the tag under either prefix and leaves other tags alone', async () => {
      await useEmailStore.getState().batchSetTag(client, 'work', false);

      expect(client.batchUpdateKeywords).toHaveBeenCalledWith(
        ['e2', 'e3'],
        { 'keywords/$label:work': null, 'keywords/$color:work': null },
        undefined,
      );
      expect(keywordsOf('e1')).toEqual({ $seen: true, '$label:home': true });
      expect(keywordsOf('e2')).toEqual({});
      expect(keywordsOf('e3')).toEqual({});
    });

    it('writes each message to its own account in an aggregate view', async () => {
      const other = makeClient();
      useAuthStore.setState({
        getClientForAccount: (id: string) => (id === 'account-a' ? client : id === 'account-b' ? other : undefined) as never,
      } as never);
      useEmailStore.setState({
        isUnifiedView: true,
        emails: [
          makeEmail({ id: 'e1', sourceClientAccountId: 'account-a', sourceAccountId: 'jmap-a' }),
          makeEmail({ id: 'e2', sourceClientAccountId: 'account-b', sourceAccountId: 'jmap-b' }),
        ],
        selectedEmailKeys: new Set(['account-a/jmap-a:e1', 'account-b/jmap-b:e2']),
      } as never);

      await useEmailStore.getState().batchSetTag(client, 'work', true);

      expect(client.batchUpdateKeywords).toHaveBeenCalledWith(['e1'], { 'keywords/$label:work': true }, 'jmap-a');
      expect(other.batchUpdateKeywords).toHaveBeenCalledWith(['e2'], { 'keywords/$label:work': true }, 'jmap-b');
    });

    it('leaves a namesake in another account alone', async () => {
      const other = makeClient();
      useAuthStore.setState({
        getClientForAccount: (id: string) => (id === 'account-a' ? client : id === 'account-b' ? other : undefined) as never,
      } as never);
      useEmailStore.setState({
        isUnifiedView: true,
        emails: [
          makeEmail({ id: 'e1', sourceClientAccountId: 'account-a', sourceAccountId: 'jmap-a' }),
          makeEmail({ id: 'e1', sourceClientAccountId: 'account-b', sourceAccountId: 'jmap-b' }),
        ],
        selectedEmailKeys: new Set(['account-a/jmap-a:e1']),
      } as never);

      await useEmailStore.getState().batchSetTag(client, 'work', true);

      expect(client.batchUpdateKeywords).toHaveBeenCalledWith(['e1'], { 'keywords/$label:work': true }, 'jmap-a');
      expect(other.batchUpdateKeywords).not.toHaveBeenCalled();
      const [mine, namesake] = useEmailStore.getState().emails;
      expect(mine.keywords).toEqual({ '$label:work': true });
      expect(namesake.keywords ?? {}).toEqual({});
    });

    it('rejects and leaves the rows untouched when the write fails', async () => {
      vi.mocked(client.batchUpdateKeywords).mockRejectedValueOnce(new Error('nope'));

      await expect(useEmailStore.getState().batchSetTag(client, 'work', true)).rejects.toThrow('nope');
      expect(keywordsOf('e1')).toEqual({ $seen: true, '$label:home': true });
    });
  });
});

describe('thread key', () => {
  beforeAll(freshStores);

  /**
   * #1012: JMAP thread ids are only unique within their account - Stalwart hands
   * out per-account counters such as "b" - so in the cross-account views two
   * accounts routinely list a thread "b" that has nothing in common. Thread state
   * has to be keyed by the account-scoped thread key, and thread fetches routed
   * to the account that owns the thread.
   */

  const makeMailbox = (overrides: Partial<Mailbox> = {}): Mailbox => ({
    id: 'inbox',
    name: 'Inbox',
    role: 'inbox',
    sortOrder: 0,
    totalEmails: 0,
    unreadEmails: 0,
    totalThreads: 0,
    unreadThreads: 0,
    myRights: {
      mayReadItems: true, mayAddItems: true, mayRemoveItems: true, maySetSeen: true,
      maySetKeywords: true, mayCreateChild: true, mayRename: true, mayDelete: true, maySubmit: true,
    },
    isSubscribed: true,
    isShared: false,
    ...overrides,
  });

  type Login = 'a' | 'b';

  // Both accounts have a thread "b"; only the source stamps tell them apart.
  const inAccount = (login: Login, id: string, overrides: Partial<Email> = {}): Email =>
    ({
      id,
      threadId: 'b',
      mailboxIds: { inbox: true },
      keywords: {},
      size: 1,
      receivedAt: '2026-09-10T10:00:00Z',
      from: [{ email: `${login}@example.com` }],
      subject: id,
      preview: '',
      hasAttachment: false,
      accountId: `login-${login}`,
      accountLabel: `${login}@example.com`,
      sourceClientAccountId: `login-${login}`,
      sourceAccountId: `acct-${login}`,
      ...overrides,
    }) as unknown as Email;

  function makeClient(login: Login, threadSize: number) {
    return {
      getAccountId: () => `acct-${login}`,
      getThreads: vi.fn(async (ids: string[]) =>
        ids.map((id) => ({ id, emailIds: Array.from({ length: threadSize }, (_, i) => `${login}-${id}-${i}`) })),
      ),
      batchMarkAsRead: vi.fn(async () => {}),
      getThreadEmails: vi.fn(async (threadId: string) => [
        inAccount(login, `${login}-full-1`, { threadId, sourceClientAccountId: undefined, sourceAccountId: undefined }),
        inAccount(login, `${login}-full-2`, { threadId, sourceClientAccountId: undefined, sourceAccountId: undefined }),
      ]),
    } as unknown as IJMAPClient & {
      getThreads: ReturnType<typeof vi.fn>;
      getThreadEmails: ReturnType<typeof vi.fn>;
      batchMarkAsRead: ReturnType<typeof vi.fn>;
    };
  }

  describe('thread identity across accounts (#1012)', () => {
    let clientA: ReturnType<typeof makeClient>;
    let clientB: ReturnType<typeof makeClient>;
    const a1 = inAccount('a', 'a1');
    const b1 = inAccount('b', 'b1');

    beforeEach(() => {
      clientA = makeClient('a', 3);
      clientB = makeClient('b', 1);
      useAuthStore.setState({
        activeAccountId: 'login-a',
        getClientForAccount: (id: string) =>
          (id === 'login-a' ? clientA : id === 'login-b' ? clientB : undefined) as never,
      } as never);
      useEmailStore.setState({
        isUnifiedView: true,
        unifiedRole: null,
        crossView: 'all',
        selectedMailbox: CROSS_ALL,
        viewingAccountId: null,
        mailboxes: [makeMailbox()],
        accountMailboxes: { 'acct-a': [makeMailbox()], 'acct-b': [makeMailbox()] },
        emails: [a1, b1],
        expandedThreadIds: new Set(),
        threadEmailsCache: new Map(),
        threadEmailCounts: new Map(),
        isLoadingThread: null,
        processingReadStatus: new Set(),
      });
    });

    it('asks each account for its own threads and files the counts under the scoped key', async () => {
      await useEmailStore.getState().fetchThreadEmailCounts(clientA);

      expect(clientA.getThreads).toHaveBeenCalledWith(['b'], 'acct-a');
      expect(clientB.getThreads).toHaveBeenCalledWith(['b'], 'acct-b');
      const counts = useEmailStore.getState().threadEmailCounts;
      expect(counts.get(threadKeyFor(a1))).toBe(3);
      expect(counts.get(threadKeyFor(b1))).toBe(1);
      // The bare id must not be a key any more: it could only ever hold one
      // account's answer.
      expect(counts.has('b')).toBe(false);
    });

    it('fetches a thread from the account that owns it and caches it under the scoped key', async () => {
      const emails = await useEmailStore.getState().fetchThreadEmails(clientA, threadKeyFor(b1));

      expect(clientB.getThreadEmails).toHaveBeenCalledWith('b', 'acct-b');
      expect(clientA.getThreadEmails).not.toHaveBeenCalled();
      expect(emails.map((e) => e.id)).toEqual(['b-full-1', 'b-full-2']);
      // Re-stamped with the owning account so later actions route correctly.
      expect(emails.every((e) => e.sourceAccountId === 'acct-b' && e.sourceClientAccountId === 'login-b')).toBe(true);

      const cache = useEmailStore.getState().threadEmailsCache;
      expect(cache.has(threadKeyFor(b1))).toBe(true);
      expect(cache.has(threadKeyFor(a1))).toBe(false);
      expect(cache.has('b')).toBe(false);
    });

    it('loads an expanded thread again from its own account when the list is refreshed', async () => {
      const teamInbox = makeMailbox({ id: 'acct-team:inbox', originalId: 'inbox', accountId: 'acct-team', isShared: true });
      const plain = (id: string) => inAccount('a', id, {
        threadId: 't7', sourceClientAccountId: undefined, sourceAccountId: undefined, accountId: undefined,
      });
      Object.assign(clientA, {
        getEmails: vi.fn(async () => ({ emails: [plain('m2'), plain('m1')], total: 2, hasMore: false })),
        getMaxObjectsInGet: () => 500,
      });
      useEmailStore.setState({
        isUnifiedView: false,
        crossView: null,
        selectedMailbox: teamInbox.id,
        mailboxes: [makeMailbox(), teamInbox],
        emails: [plain('m1')],
        totalEmails: 1,
        expandedThreadIds: new Set(['t7']),
      });

      await useEmailStore.getState().refreshCurrentMailbox(clientA);

      await vi.waitFor(() => expect(useEmailStore.getState().threadEmailsCache.get('t7')?.map((e) => e.id)).toEqual(['a-full-1', 'a-full-2']));
      expect(clientA.getThreadEmails.mock.calls).toEqual([['t7', 'acct-team']]);
    });

    it('marks only the owning account\'s messages read when a thread is expanded', async () => {
      await useEmailStore.getState().markThreadAsRead(clientA, threadKeyFor(a1));

      expect(clientA.batchMarkAsRead).toHaveBeenCalledWith(['a1'], true, 'acct-a');
      expect(clientB.batchMarkAsRead).not.toHaveBeenCalled();
      const byId = new Map(useEmailStore.getState().emails.map((e) => [e.id, e]));
      expect(byId.get('a1')?.keywords?.$seen).toBe(true);
      expect(byId.get('b1')?.keywords?.$seen).toBeUndefined();
    });

    it('marks a thread of a shared account read in that account, through the login that reaches it', async () => {
      // A group's mailbox in the unified view: reached through login a, owned
      // by the group's JMAP account. Without the account id the write lands in
      // the login's own account, where Stalwart answers notFound or marks an
      // unrelated message with the same id.
      const shared = inAccount('a', 'g1', { threadId: 'c', sourceAccountId: 'acct-team' });
      useEmailStore.setState({ emails: [a1, b1, shared] });

      await useEmailStore.getState().markThreadAsRead(clientA, threadKeyFor(shared));

      expect(clientA.batchMarkAsRead).toHaveBeenCalledTimes(1);
      expect(clientA.batchMarkAsRead).toHaveBeenCalledWith(['g1'], true, 'acct-team');
      expect(useEmailStore.getState().emails.find((e) => e.id === 'g1')?.keywords?.$seen).toBe(true);
    });

    it('marks a thread read in the group account whose folder is open, outside the unified view', async () => {
      // The sidebar's shared section lists a group folder's mail without source
      // stamps; the open folder names the account.
      const groupInbox = makeMailbox({ id: 'acct-team:inbox', originalId: 'inbox', accountId: 'acct-team', isShared: true });
      const plain = (id: string) => inAccount('a', id, {
        threadId: 't7', sourceClientAccountId: undefined, sourceAccountId: undefined, accountId: undefined,
      });
      useEmailStore.setState({
        isUnifiedView: false,
        crossView: null,
        selectedMailbox: groupInbox.id,
        mailboxes: [makeMailbox(), groupInbox],
        emails: [plain('m1'), plain('m2')],
      });

      await useEmailStore.getState().markThreadAsRead(clientA, threadKeyFor(plain('m1')));

      expect(clientA.batchMarkAsRead).toHaveBeenCalledWith(['m1', 'm2'], true, 'acct-team');
    });

    it('marks the messages of a thread the server accepted when it refuses some (Stalwart 0.16 and 1.0)', async () => {
      // A message the user may not mark in a shared folder stays unread; the
      // error names it, the rest of the batch was written.
      const g1 = inAccount('a', 'g1', { threadId: 'c', sourceAccountId: 'acct-team' });
      const g2 = inAccount('a', 'g2', { threadId: 'c', sourceAccountId: 'acct-team' });
      useEmailStore.setState({ emails: [a1, b1, g1, g2] });
      const refusal = jmapError('Failed to mark as read: forbidden', { type: 'forbidden' });
      refusal.jmapFailedIds = ['g2'];
      clientA.batchMarkAsRead.mockRejectedValueOnce(refusal);
      const logged = vi.spyOn(console, 'error').mockImplementation(() => {});

      await useEmailStore.getState().markThreadAsRead(clientA, threadKeyFor(g1));

      const byId = new Map(useEmailStore.getState().emails.map((e) => [e.id, e]));
      expect(byId.get('g1')?.keywords?.$seen).toBe(true);
      expect(byId.get('g2')?.keywords?.$seen).toBeUndefined();
      logged.mockRestore();
    });

    it('keeps expansion state apart for same-id threads of different accounts', () => {
      useEmailStore.getState().toggleThreadExpansion(threadKeyFor(a1));

      const expanded = useEmailStore.getState().expandedThreadIds;
      expect(expanded.has(threadKeyFor(a1))).toBe(true);
      expect(expanded.has(threadKeyFor(b1))).toBe(false);
    });
  });
});

describe('unified actions', () => {
  beforeAll(freshStores);

  // Regression coverage for issue #281: single-email actions performed in the
  // unified inbox must be routed to the *email's own account* client, not the
  // active account's. Sending them to the active account silently no-ops
  // server-side (JMAP returns notUpdated without throwing), so the change is lost
  // on the next reload.

  function makeMailbox(overrides: Partial<Mailbox> = {}): Mailbox {
    return {
      id: 'inbox',
      name: 'Inbox',
      sortOrder: 0,
      totalEmails: 0,
      unreadEmails: 0,
      totalThreads: 0,
      unreadThreads: 0,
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
      mailboxIds: {},
      ...overrides,
    } as Email;
  }

  /** The selection key of a row stamped with `login` and `account` (emailKeyFor). */
  function keyOf(login: string, account: string, id: string): string {
    return emailKeyFor({ id, sourceClientAccountId: login, sourceAccountId: account });
  }

  function makeClient() {
    return makeClientDouble({
      markAsRead: vi.fn().mockResolvedValue(undefined),
      toggleStar: vi.fn().mockResolvedValue(undefined),
      moveEmail: vi.fn().mockResolvedValue(undefined),
      moveToTrash: vi.fn().mockResolvedValue(undefined),
      batchMarkAsRead: vi.fn().mockResolvedValue(undefined),
      batchDeleteEmails: vi.fn().mockResolvedValue(undefined),
      batchMoveEmails: vi.fn().mockResolvedValue(undefined),
      batchArchiveEmails: vi.fn().mockResolvedValue(undefined),
      markAsSpam: vi.fn().mockResolvedValue(undefined),
      undoSpam: vi.fn().mockResolvedValue(undefined),
      getMailboxes: vi.fn().mockResolvedValue([]),
    }) as unknown as IJMAPClient;
  }

  /** What `client` reads with Mailbox/get, by account (bulk archive reads its folders live). */
  function servesFolders(client: IJMAPClient, byAccount: Record<string, Mailbox[]>): IJMAPClient {
    (client.getMailboxes as ReturnType<typeof vi.fn>).mockImplementation(async (accountId: string) => byAccount[accountId] ?? []);
    return client;
  }

  /** An account without an Archive gets one, unless the server refuses it. */
  function refuseArchiveCreation(client: IJMAPClient): void {
    Object.assign(client, { getAccountCapability: () => ({ mayCreateTopLevelMailbox: false }) });
  }

  // Some tests replace these with spies.
  const realCrossAccountMoveEmails = useEmailStore.getState().crossAccountMoveEmails;
  const realRefreshCurrentMailbox = useEmailStore.getState().refreshCurrentMailbox;

  describe('unified-view single-email action routing (#281)', () => {
    let activeClient: IJMAPClient; // account-a, also the "passed" client
    let accountBClient: IJMAPClient;

    beforeEach(() => {
      activeClient = makeClient();
      accountBClient = makeClient();

      // Route each login by its AccountEntry.id (the `sourceClientAccountId` key).
      // account-a is the active login; account-b is a second direct login; the
      // active login (account-a) also delegates access to the shared owner 'owner-x'.
      useAuthStore.setState({
        activeAccountId: 'account-a',
        getClientForAccount: (id: string) =>
          (id === 'account-b' ? accountBClient : id === 'account-a' ? activeClient : undefined) as never,
      } as never);

      useEmailStore.setState({
        isUnifiedView: true,
        unifiedRole: 'inbox',
        viewingAccountId: null,
        selectedMailbox: '',
        mailboxes: [makeMailbox({ id: 'a-inbox', role: 'inbox' })],
        // Owner mailbox lists are cached by their JMAP id (`sourceAccountId`).
        accountMailboxes: {
          'account-a': [makeMailbox({ id: 'a-inbox', role: 'inbox' })],
          'account-b': [
            makeMailbox({ id: 'b-inbox', role: 'inbox' }),
            makeMailbox({ id: 'b-archive', name: 'Archive', role: 'archive' }),
          ],
          // Shared owner reached through account-a's client.
          'owner-x': [
            makeMailbox({ id: 'owner-x:x-inbox', originalId: 'x-inbox', role: 'inbox', isShared: true, accountId: 'owner-x' }),
            makeMailbox({ id: 'owner-x:x-trash', originalId: 'x-trash', name: 'Trash', role: 'trash', isShared: true, accountId: 'owner-x' }),
          ],
        },
        processingReadStatus: new Set(),
        selectedEmail: null,
        selectedEmailKeys: new Set(),
        unifiedScope: [],
        unifiedCounts: [],
        crossUnreadCount: 0,
        emails: [
          // Second direct login: sourceClientAccountId === sourceAccountId === 'account-b'.
          makeEmail({ id: 'email-b', accountId: 'account-b', sourceClientAccountId: 'account-b', sourceAccountId: 'account-b', keywords: {}, mailboxIds: { 'b-inbox': true } }),
          // Shared/group source: reached via account-a's client, owned by 'owner-x'.
          makeEmail({ id: 'email-shared', accountId: 'owner-x', sourceClientAccountId: 'account-a', sourceAccountId: 'owner-x', keywords: {}, mailboxIds: { 'owner-x:x-inbox': true } }),
        ],
      });
    });

    it('routes markAsRead to the email’s account client', async () => {
      await useEmailStore.getState().markAsRead(activeClient, 'email-b', true);

      expect(accountBClient.markAsRead).toHaveBeenCalledWith('email-b', true, 'account-b');
      expect(activeClient.markAsRead).not.toHaveBeenCalled();
    });

    it('routes toggleStar to the email’s account client with the owner accountId', async () => {
      await useEmailStore.getState().toggleStar(activeClient, 'email-b');

      expect(accountBClient.toggleStar).toHaveBeenCalledWith('email-b', true, 'account-b');
      expect(activeClient.toggleStar).not.toHaveBeenCalled();
    });

    it('routes moveToMailbox to the email’s account client with that account’s destination', async () => {
      await useEmailStore.getState().moveToMailbox(activeClient, 'email-b', 'b-archive');

      expect(accountBClient.moveEmail).toHaveBeenCalledWith('email-b', 'b-archive', 'account-b');
      expect(activeClient.moveEmail).not.toHaveBeenCalled();
    });

    it('updates the unread counter on the email’s own account, not the active one (id collision)', async () => {
      // Real per-account JMAP ids can collide; here both inboxes use the same id.
      useEmailStore.setState({
        mailboxes: [makeMailbox({ id: 'inbox', role: 'inbox', unreadEmails: 5 })],
        accountMailboxes: {
          'account-a': [makeMailbox({ id: 'inbox', role: 'inbox', unreadEmails: 5 })],
          'account-b': [makeMailbox({ id: 'inbox', role: 'inbox', unreadEmails: 3 })],
        },
        emails: [
          makeEmail({ id: 'b1', sourceClientAccountId: 'account-b', sourceAccountId: 'account-b', keywords: {}, mailboxIds: { inbox: true } }),
        ],
      });

      await useEmailStore.getState().markAsRead(activeClient, 'b1', true);

      const s = useEmailStore.getState();
      expect(s.accountMailboxes['account-b'][0].unreadEmails).toBe(2); // account-b decremented
      expect(s.mailboxes[0].unreadEmails).toBe(5);                     // active account untouched
      expect(s.accountMailboxes['account-a'][0].unreadEmails).toBe(5); // active list untouched
    });

    it('batchMarkAsRead adjusts each email’s own account counter (cross-account)', async () => {
      useEmailStore.setState({
        mailboxes: [makeMailbox({ id: 'inbox', role: 'inbox', unreadEmails: 5 })],
        accountMailboxes: {
          'account-a': [makeMailbox({ id: 'inbox', role: 'inbox', unreadEmails: 5 })],
          'account-b': [makeMailbox({ id: 'inbox', role: 'inbox', unreadEmails: 3 })],
        },
        emails: [
          makeEmail({ id: 'a1', sourceClientAccountId: 'account-a', sourceAccountId: 'account-a', keywords: {}, mailboxIds: { inbox: true } }),
          makeEmail({ id: 'b1', sourceClientAccountId: 'account-b', sourceAccountId: 'account-b', keywords: {}, mailboxIds: { inbox: true } }),
        ],
        selectedEmailKeys: new Set([
          emailKeyFor({ id: 'a1', sourceClientAccountId: 'account-a', sourceAccountId: 'account-a' }),
          emailKeyFor({ id: 'b1', sourceClientAccountId: 'account-b', sourceAccountId: 'account-b' }),
        ]),
      });

      await useEmailStore.getState().batchMarkAsRead(activeClient, true);

      const s = useEmailStore.getState();
      expect(s.mailboxes[0].unreadEmails).toBe(4);                     // active account: -1
      expect(s.accountMailboxes['account-b'][0].unreadEmails).toBe(2); // account-b: -1
    });

    describe('when the server refuses part of a selection (read-only shared folder, Stalwart 0.16 and 1.0)', () => {
      // What JMAPClient.batchMarkAsRead throws for a `notUpdated` answer: the
      // refused ids ride on the error, the rest of the batch was written.
      const refusal = () => {
        const error = jmapError('Failed to mark as read: forbidden', { type: 'forbidden' });
        error.jmapFailedIds = ['x2'];
        return error;
      };

      const selection = [keyOf('account-a', 'account-a', 'a1'), keyOf('account-a', 'owner-x', 'x1'), keyOf('account-a', 'owner-x', 'x2')];

      beforeEach(() => {
        useEmailStore.setState({
          emails: [
            makeEmail({ id: 'a1', sourceClientAccountId: 'account-a', sourceAccountId: 'account-a', keywords: {}, mailboxIds: { inbox: true } }),
            makeEmail({ id: 'x1', sourceClientAccountId: 'account-a', sourceAccountId: 'owner-x', keywords: {}, mailboxIds: { 'x-inbox': true } }),
            makeEmail({ id: 'x2', sourceClientAccountId: 'account-a', sourceAccountId: 'owner-x', keywords: {}, mailboxIds: { 'x-inbox': true } }),
          ],
          selectedEmailKeys: new Set(selection),
        });
      });

      const seen = (id: string) => useEmailStore.getState().emails.find((e) => e.id === id)?.keywords?.$seen;

      it('marks what the server accepted and reports the rest', async () => {
        (activeClient.batchMarkAsRead as ReturnType<typeof vi.fn>).mockImplementation(
          async (_ids: string[], _read: boolean, accountId?: string) => {
            if (accountId === 'owner-x') throw refusal();
          },
        );

        await useEmailStore.getState().batchMarkAsRead(activeClient, true);

        expect([seen('a1'), seen('x1'), seen('x2')]).toEqual([true, true, undefined]);
        const s = useEmailStore.getState();
        expect(s.error).toBe('Failed to mark as read: forbidden');
        expect(s.selectedEmailKeys.size).toBe(0);
      });

      it('changes nothing and keeps the selection when every message is refused', async () => {
        (activeClient.batchMarkAsRead as ReturnType<typeof vi.fn>).mockRejectedValue(new TypeError('Failed to fetch'));

        await useEmailStore.getState().batchMarkAsRead(activeClient, true);

        expect([seen('a1'), seen('x1'), seen('x2')]).toEqual([undefined, undefined, undefined]);
        const s = useEmailStore.getState();
        expect(s.error).toBe('Failed to fetch');
        expect(s.selectedEmailKeys).toEqual(new Set(selection));
      });
    });

    it('routes a shared/group email through the delegating login client + owner accountId', async () => {
      await useEmailStore.getState().markAsRead(activeClient, 'email-shared', true);
      // Reached via account-a's client (the active one), targeting the owner account.
      expect(activeClient.markAsRead).toHaveBeenCalledWith('email-shared', true, 'owner-x');
      expect(accountBClient.markAsRead).not.toHaveBeenCalled();
    });

    it('stars a shared/group email via the delegating client + owner accountId', async () => {
      await useEmailStore.getState().toggleStar(activeClient, 'email-shared');
      expect(activeClient.toggleStar).toHaveBeenCalledWith('email-shared', true, 'owner-x');
    });

    it('decrements the unified-section badges when deleting from the unified view (live projection)', async () => {
      // The unified-section badges (unifiedCounts / crossUnreadCount) must be a
      // live projection of the per-account mailbox lists, NOT a stale server
      // snapshot. Deleting a message in the unified view patches the folder's
      // counter; the badge must follow in lockstep without a re-fetch.
      const scope: UnifiedAccountClient[] = [
        {
          accountId: 'account-a', accountLabel: 'A', client: activeClient,
          clientAccountId: 'account-a', jmapAccountId: 'account-a', isShared: false,
          mailboxes: [makeMailbox({ id: 'a-inbox', role: 'inbox' })],
        },
        {
          accountId: 'owner-x', accountLabel: 'Shared', client: activeClient,
          clientAccountId: 'account-a', jmapAccountId: 'owner-x', isShared: true,
          mailboxes: [makeMailbox({ id: 'owner-x:x-inbox', originalId: 'x-inbox', role: 'inbox', isShared: true, accountId: 'owner-x' })],
        },
      ];

      useEmailStore.setState({
        mailboxes: [
          makeMailbox({ id: 'a-inbox', role: 'inbox', unreadEmails: 2, totalEmails: 5 }),
          makeMailbox({
            id: 'owner-x:x-inbox', originalId: 'x-inbox', name: 'Shared Inbox',
            role: 'inbox', isShared: true, accountId: 'owner-x',
            unreadEmails: 4, totalEmails: 10,
          }),
        ],
        emails: [
          makeEmail({
            id: 'email-shared', accountId: 'owner-x',
            sourceClientAccountId: 'account-a', sourceAccountId: 'owner-x',
            keywords: {}, // unread
            mailboxIds: { 'x-inbox': true }, // BARE owner id (not namespaced)
          }),
        ],
        selectedEmailKeys: new Set([
          emailKeyFor({ id: 'email-shared', sourceClientAccountId: 'account-a', sourceAccountId: 'owner-x' }),
        ]),
      });

      // Seed the badges from the scope (also stores unifiedScope).
      useEmailStore.getState().refreshUnifiedCounts(scope);
      useEmailStore.getState().refreshCrossCounts(scope);

      const before = useEmailStore.getState();
      expect(before.unifiedCounts.find(c => c.role === 'inbox')).toMatchObject({ unreadEmails: 6, totalEmails: 15 });
      expect(before.crossUnreadCount).toBe(6);

      useSettingsStore.setState({ deleteAction: 'permanent' } as never);
      await useEmailStore.getState().batchDelete(activeClient);

      expect(activeClient.batchDeleteEmails).toHaveBeenCalledWith(['email-shared'], 'owner-x');
      const after = useEmailStore.getState();
      // The shared folder's counter dropped, though the row names its folder by
      // the owner's bare id (emailInMailbox missed it and the badge stayed)...
      expect(after.mailboxes.find(m => m.id === 'owner-x:x-inbox')).toMatchObject({ unreadEmails: 3, totalEmails: 9 });
      // ...and the unified-section badges followed via the live projection.
      expect(after.unifiedCounts.find(c => c.role === 'inbox')).toMatchObject({ unreadEmails: 5, totalEmails: 14 });
      expect(after.crossUnreadCount).toBe(5);
    });

    it('still uses the active/passed client outside unified view', async () => {
      useEmailStore.setState({
        isUnifiedView: false,
        emails: [makeEmail({ id: 'email-a', accountId: 'account-a', mailboxIds: { 'a-inbox': true } })],
      });

      await useEmailStore.getState().markAsRead(activeClient, 'email-a', true);

      expect(activeClient.markAsRead).toHaveBeenCalledWith('email-a', true, undefined);
      expect(accountBClient.markAsRead).not.toHaveBeenCalled();
    });
  });

  // JMAP account ids are only unique per server. Stalwart numbers accounts the
  // same way on every install: userb logged in to the Stalwart 0.16.23 and the
  // 1.0 test server is account `e` on both, and the team group is `c` on both
  // (message ids repeat too). Batch writes in the unified view used to be
  // grouped by account id alone, so both logins' messages went into one group
  // and out through whichever login's client came first - to a server where the
  // same ids name other messages.
  describe('unified-view batch actions with two logins that share account ids', () => {
    let client016: IJMAPClient; // userb on 0.16.23, the active login
    let client10: IJMAPClient;  // userb on 1.0

    // Two installs need not number their folders alike: here the 1.0 login's
    // Deleted Items are `k` (own) and `q` (team), the 0.16.23 login's `b`.
    // Folders the users made get the next free id of their account: the
    // 0.16.23 login's own Archive is `f`, and so is the team's "Projects".
    const own016 = [
      makeMailbox({ id: 'a', role: 'inbox', accountId: 'e' }),
      makeMailbox({ id: 'b', name: 'Deleted Items', role: 'trash', accountId: 'e' }),
      makeMailbox({ id: 'c', name: 'Junk Mail', role: 'junk', accountId: 'e' }),
      makeMailbox({ id: 'f', name: 'Archive', role: 'archive', accountId: 'e' }),
    ];
    const own10 = [
      makeMailbox({ id: 'a', role: 'inbox', accountId: 'e' }),
      makeMailbox({ id: 'k', name: 'Deleted Items', role: 'trash', accountId: 'e' }),
      makeMailbox({ id: 'c', name: 'Junk Mail', role: 'junk', accountId: 'e' }),
      makeMailbox({ id: 'h', name: 'Archive', role: 'archive', accountId: 'e' }),
    ];
    const team016 = [
      makeMailbox({ id: 'c:a', originalId: 'a', name: 'Inbox', role: 'inbox', isShared: true, accountId: 'c' }),
      makeMailbox({ id: 'c:b', originalId: 'b', name: 'Deleted Items', role: 'trash', isShared: true, accountId: 'c' }),
      makeMailbox({ id: 'c:f', originalId: 'f', name: 'Projects', isShared: true, accountId: 'c' }),
      makeMailbox({ id: 'c:g', originalId: 'g', name: 'Archive', role: 'archive', isShared: true, accountId: 'c' }),
    ];
    const team10 = [
      makeMailbox({ id: 'c:a', originalId: 'a', name: 'Inbox', role: 'inbox', isShared: true, accountId: 'c' }),
      makeMailbox({ id: 'c:q', originalId: 'q', name: 'Deleted Items', role: 'trash', isShared: true, accountId: 'c' }),
      makeMailbox({ id: 'c:i', originalId: 'i', name: 'Archive', role: 'archive', isShared: true, accountId: 'c' }),
    ];

    beforeEach(() => {
      client016 = servesFolders(makeClient(), { e: own016, c: team016 });
      client10 = servesFolders(makeClient(), { e: own10, c: team10 });
      useAuthStore.setState({
        activeAccountId: 'userb@v016',
        getClientForAccount: (id: string) =>
          (id === 'userb@v016' ? client016 : id === 'userb@v10' ? client10 : undefined) as never,
      } as never);
      useEmailStore.setState({
        isUnifiedView: true,
        unifiedRole: 'inbox',
        viewingAccountId: null,
        selectedMailbox: '',
        selectedKeyword: null,
        mailboxes: own016,
        // What buildUnifiedAccountClients leaves behind: the bare account ids
        // hold the list of the login fetched last.
        accountMailboxes: {
          'userb@v016': own016,
          'userb@v10': own10,
          e: own10,
          c: team10,
          'userb@v016|e': own016,
          'userb@v10|e': own10,
          'userb@v016|c': team016,
          'userb@v10|c': team10,
        },
        emails: [
          makeEmail({ id: 'm016', sourceClientAccountId: 'userb@v016', sourceAccountId: 'e', mailboxIds: { a: true } }),
          makeEmail({ id: 'm10', sourceClientAccountId: 'userb@v10', sourceAccountId: 'e', mailboxIds: { a: true } }),
          makeEmail({ id: 't016', sourceClientAccountId: 'userb@v016', sourceAccountId: 'c', mailboxIds: { a: true } }),
          makeEmail({ id: 't10', sourceClientAccountId: 'userb@v10', sourceAccountId: 'c', mailboxIds: { a: true } }),
        ],
        selectedEmail: null,
        selectedEmailKeys: new Set([
          keyOf('userb@v016', 'e', 'm016'), keyOf('userb@v10', 'e', 'm10'),
          keyOf('userb@v016', 'c', 't016'), keyOf('userb@v10', 'c', 't10'),
        ]),
        processingReadStatus: new Set(),
        unifiedScope: [],
        unifiedCounts: [],
        crossUnreadCount: 0,
        error: null,
        // The cross-account move and the list refresh have tests of their own.
        crossAccountMoveEmails: vi.fn().mockResolvedValue(undefined) as never,
        refreshCurrentMailbox: vi.fn().mockResolvedValue(undefined) as never,
      });
    });

    afterEach(() => {
      useEmailStore.setState({ crossAccountMoveEmails: realCrossAccountMoveEmails, refreshCurrentMailbox: realRefreshCurrentMailbox });
    });

    const callsOf = (fn: unknown) => (fn as ReturnType<typeof vi.fn>).mock.calls;
    const crossMoves = () => callsOf(useEmailStore.getState().crossAccountMoveEmails);
    const listed = () => useEmailStore.getState().emails.map((e) => `${e.sourceClientAccountId}/${e.sourceAccountId}/${e.id}`);

    it('marks each login\'s messages read through its own client', async () => {
      await useEmailStore.getState().batchMarkAsRead(client016, true);

      expect(callsOf(client016.batchMarkAsRead)).toEqual([[['m016'], true, 'e'], [['t016'], true, 'c']]);
      expect(callsOf(client10.batchMarkAsRead)).toEqual([[['m10'], true, 'e'], [['t10'], true, 'c']]);
    });

    it('destroys each login\'s messages through its own client', async () => {
      useSettingsStore.setState({ deleteAction: 'permanent' } as never);
      await useEmailStore.getState().batchDelete(client016);

      expect(callsOf(client016.batchDeleteEmails)).toEqual([[['m016'], 'e'], [['t016'], 'c']]);
      expect(callsOf(client10.batchDeleteEmails)).toEqual([[['m10'], 'e'], [['t10'], 'c']]);
    });

    it('moves each login\'s messages to that login\'s own Deleted Items', async () => {
      useSettingsStore.setState({ deleteAction: 'trash' } as never);
      await useEmailStore.getState().batchDelete(client016);

      expect(callsOf(client016.batchMoveEmails)).toEqual([[['m016'], 'b', 'e', false], [['t016'], 'b', 'c', false]]);
      expect(callsOf(client10.batchMoveEmails)).toEqual([[['m10'], 'k', 'e', false], [['t10'], 'q', 'c', false]]);
    });

    // "Move to" offers the folders of the login the selection is in, and only
    // for a selection of one login. A folder id means nothing in another
    // account: the team's `f` is its "Projects", and the 1.0 server's `e` has
    // folders of its own.
    const selectOnly016 = () => useEmailStore.setState({
      selectedEmailKeys: new Set([keyOf('userb@v016', 'e', 'm016'), keyOf('userb@v016', 'c', 't016')]),
    });

    it('moves a selection of one login in place only in the folder\'s own account', async () => {
      selectOnly016();
      await useEmailStore.getState().batchMoveToMailbox(client016, 'f');

      expect(callsOf(client016.batchMoveEmails)).toEqual([[['m016'], 'f', 'e']]);
      expect(callsOf(client10.batchMoveEmails)).toEqual([]);
      // The team's message is moved across accounts, from its own account.
      expect(crossMoves()).toEqual([
        [new Map([['userb@v016', ['t016']]]), 'userb@v016', 'f', undefined, 'c'],
      ]);
      expect(listed()).not.toContain('userb@v016/e/m016');
      expect(useEmailStore.getState().error).toBeNull();
    });

    it('moves a selection into a group folder in place only in that group account of the same login', async () => {
      useEmailStore.setState({ mailboxes: [...own016, ...team016] });
      selectOnly016();

      await useEmailStore.getState().batchMoveToMailbox(client016, 'c:g');

      expect(callsOf(client016.batchMoveEmails)).toEqual([[['t016'], 'g', 'c']]);
      expect(callsOf(client10.batchMoveEmails)).toEqual([]);
      expect(crossMoves()).toEqual([
        [new Map([['userb@v016', ['m016']]]), 'userb@v016', 'g', 'c', 'e'],
      ]);
    });

    it('keeps what could not be moved listed and selected, and says why', async () => {
      const refusal = jmapError('Failed to move emails: forbidden', { type: 'forbidden' });
      refusal.jmapFailedIds = ['m016'];
      (client016.batchMoveEmails as ReturnType<typeof vi.fn>).mockRejectedValue(refusal);
      selectOnly016();
      // As crossAccountMoveEmails does: what it moved leaves the list and the selection.
      useEmailStore.setState({
        crossAccountMoveEmails: vi.fn(async (bySource: Map<string, string[]>) => {
          const [[login, ids]] = [...bySource];
          if (login === 'userb@v016' && ids.includes('t016')) throw new Error('Failed to move email: Failed to import email');
          useEmailStore.setState((s) => {
            const gone = new Set(s.emails.filter((e) => e.sourceClientAccountId === login && ids.includes(e.id)).map(emailKeyFor));
            return {
              emails: s.emails.filter((e) => !gone.has(emailKeyFor(e))),
              selectedEmailKeys: new Set([...s.selectedEmailKeys].filter((key) => !gone.has(key))),
            };
          });
        }) as never,
      });

      await useEmailStore.getState().batchMoveToMailbox(client016, 'f');

      const s = useEmailStore.getState();
      expect(listed()).toEqual(['userb@v016/e/m016', 'userb@v10/e/m10', 'userb@v016/c/t016', 'userb@v10/c/t10']);
      expect(s.selectedEmailKeys).toEqual(new Set([keyOf('userb@v016', 'e', 'm016'), keyOf('userb@v016', 'c', 't016')]));
      expect(s.error).toBe('Failed to move 2 emails; first error: Failed to move emails: forbidden');
    });

    it('moves dropped messages in place only in the login the folder is listed under', async () => {
      // Dropped on the 1.0 login's Archive (`h`) in the multi-account sidebar.
      await useEmailStore.getState().moveEmailsToMailbox(client016, ['m016', 'm10', 't10'], 'h', 'userb@v10');

      expect(callsOf(client10.batchMoveEmails)).toEqual([[['m10'], 'h', 'e']]);
      expect(callsOf(client016.batchMoveEmails)).toEqual([]);
      expect(crossMoves()).toEqual([
        [new Map([['userb@v016', ['m016']]]), 'userb@v10', 'h', undefined, 'e'],
        [new Map([['userb@v10', ['t10']]]), 'userb@v10', 'h', undefined, 'c'],
      ]);
      expect(listed()).toEqual(['userb@v016/e/m016', 'userb@v016/c/t016', 'userb@v10/c/t10']);
    });

    it('moves one dropped group message across accounts, not into the group folder with the same id', async () => {
      await useEmailStore.getState().moveEmailsToMailbox(client016, ['t016'], 'f');

      expect(callsOf(client016.moveEmail)).toEqual([]);
      expect(callsOf(client016.batchMoveEmails)).toEqual([]);
      expect(crossMoves()).toEqual([[new Map([['userb@v016', ['t016']]]), 'userb@v016', 'f', undefined, 'c']]);
    });

    it('throws for a drop that left messages where they were, keeping their rows', async () => {
      (client10.batchMoveEmails as ReturnType<typeof vi.fn>).mockRejectedValue(new TypeError('Failed to fetch'));

      await expect(useEmailStore.getState().moveEmailsToMailbox(client016, ['m10'], 'h', 'userb@v10'))
        .rejects.toThrow('Failed to fetch');
      expect(listed()).toContain('userb@v10/e/m10');
    });

    it('"Move to" on one group message moves it across accounts, and on an own one in place', async () => {
      await useEmailStore.getState().moveToMailboxCrossAware(client016, 't016', 'f');
      await useEmailStore.getState().moveToMailboxCrossAware(client016, 'm016', 'f');

      expect(callsOf(client016.moveEmail)).toEqual([]);
      expect(crossMoves()).toEqual([[new Map([['userb@v016', ['t016']]]), 'userb@v016', 'f', undefined, 'c']]);
      expect(callsOf(client016.batchMoveEmails)).toEqual([[['m016'], 'f', 'e']]);
    });

    const archiveCalls = (client: IJMAPClient) => callsOf(client.batchArchiveEmails)
      .map(([emails, archiveId, mode, , accountId]) => [(emails as Array<{ id: string }>).map((e) => e.id), archiveId, mode, accountId]);

    it('archives each login\'s and account\'s messages into their own Archive (0.16.23 and 1.0 logins)', async () => {
      useSettingsStore.setState({ archiveMode: 'single' } as never);

      await useEmailStore.getState().batchArchive(client016);

      expect(archiveCalls(client016)).toEqual([[['m016'], 'f', 'single', 'e'], [['t016'], 'g', 'single', 'c']]);
      expect(archiveCalls(client10)).toEqual([[['m10'], 'h', 'single', 'e'], [['t10'], 'i', 'single', 'c']]);
      expect(listed()).toEqual([]);
      expect(useEmailStore.getState().selectedEmailKeys.size).toBe(0);
    });

    it('archives in a tag view by each message\'s account, not by the group folder still selected underneath', async () => {
      useSettingsStore.setState({ archiveMode: 'single' } as never);
      useEmailStore.setState({ isUnifiedView: false, unifiedRole: null, selectedKeyword: 'work', selectedMailbox: 'c:a', mailboxes: [...own016, ...team016] });

      await useEmailStore.getState().batchArchive(client016);

      expect(archiveCalls(client016)).toEqual([[['m016'], 'f', 'single', 'e'], [['t016'], 'g', 'single', 'c']]);
      expect(archiveCalls(client10)).toEqual([[['m10'], 'h', 'single', 'e'], [['t10'], 'i', 'single', 'c']]);
    });

    it('keeps the messages of an account without an Archive listed and selected, archiving the others', async () => {
      useSettingsStore.setState({ archiveMode: 'single' } as never);
      servesFolders(client10, { e: own10, c: team10.filter((m) => m.role !== 'archive') });
      refuseArchiveCreation(client10);
      useEmailStore.setState((s) => ({
        accountMailboxes: { ...s.accountMailboxes, 'userb@v10|c': team10.filter((m) => m.role !== 'archive') },
      }));

      await useEmailStore.getState().batchArchive(client016);

      const s = useEmailStore.getState();
      expect(listed()).toEqual(['userb@v10/c/t10']);
      expect(s.selectedEmailKeys).toEqual(new Set([keyOf('userb@v10', 'c', 't10')]));
      expect(s.error).toMatch(/archive mailbox not found/i);
    });

    it('rejects with ArchiveMailboxNotFoundError when no message could be archived', async () => {
      servesFolders(client10, { e: own10.filter((m) => m.role !== 'archive') });
      refuseArchiveCreation(client10);
      useEmailStore.setState({
        accountMailboxes: {},
        selectedEmailKeys: new Set([keyOf('userb@v10', 'e', 'm10')]),
      });

      await expect(useEmailStore.getState().batchArchive(client016)).rejects.toBeInstanceOf(ArchiveMailboxNotFoundError);
      expect(callsOf(client10.batchArchiveEmails)).toEqual([]);
      expect(listed()).toContain('userb@v10/e/m10');
      expect(useEmailStore.getState().selectedEmailKeys).toEqual(new Set([keyOf('userb@v10', 'e', 'm10')]));
    });

    it('marks each message as spam in its own login and account', async () => {
      useSettingsStore.setState({ deleteAction: 'trash' } as never);

      await useEmailStore.getState().batchMarkAsSpam(client016, ['m016', 'm10', 't016', 't10']);

      expect(callsOf(client016.markAsSpam)).toEqual([['m016', 'e', false], ['t016', 'c', false]]);
      expect(callsOf(client10.markAsSpam)).toEqual([['m10', 'e', false], ['t10', 'c', false]]);
      expect(listed()).toEqual([]);
    });

    it('rejects for a message the server would not mark as spam and keeps it, moving the others', async () => {
      useSettingsStore.setState({ deleteAction: 'trash' } as never);
      (client10.markAsSpam as ReturnType<typeof vi.fn>).mockRejectedValueOnce(new Error('Failed to mark as spam: forbidden'));

      await expect(useEmailStore.getState().batchMarkAsSpam(client016, ['m016', 'm10'])).rejects.toThrow('Failed to mark as spam: forbidden');

      expect(listed()).toEqual(['userb@v10/e/m10', 'userb@v016/c/t016', 'userb@v10/c/t10']);
    });

    it('puts each message back in the Inbox of its own login and account ("All Junk")', async () => {
      useEmailStore.setState({ unifiedRole: 'junk' });

      await useEmailStore.getState().batchUndoSpam(client016, ['m016', 'm10', 't016', 't10']);

      expect(callsOf(client016.undoSpam)).toEqual([['m016', 'a', 'e'], ['t016', 'a', 'c']]);
      expect(callsOf(client10.undoSpam)).toEqual([['m10', 'a', 'e'], ['t10', 'a', 'c']]);
      expect(listed()).toEqual([]);
    });

    it('deletes a single message into its own login\'s Deleted Items', async () => {
      // The bare `e` entry holds the 1.0 login's folders; this is the other one's.
      await useEmailStore.getState().deleteEmail(client016, 'm016');

      expect(client016.moveToTrash).toHaveBeenCalledWith('m016', 'b', 'e', false);
      expect(client10.moveToTrash).not.toHaveBeenCalled();
    });

    it('caches each login\'s folder lists apart when building the unified view', async () => {
      Object.assign(client016, { getAccountId: () => 'e', getAllMailboxes: vi.fn().mockResolvedValue([...own016, ...team016]) });
      Object.assign(client10, { getAccountId: () => 'e', getAllMailboxes: vi.fn().mockResolvedValue([...own10, ...team10]) });
      useAccountStore.setState({
        accounts: [
          { id: 'userb@v016', label: 'userb (0.16)', email: 'userb@example.org', isConnected: true },
          { id: 'userb@v10', label: 'userb (1.0)', email: 'userb@example.org', isConnected: true },
        ],
      } as never);
      useAuthStore.setState({
        getAllConnectedClients: () => new Map([['userb@v016', client016], ['userb@v10', client10]]),
      } as never);
      useEmailStore.setState({ accountMailboxes: {} });

      await buildUnifiedAccountClients({ includeGroup: true });

      const cached = useEmailStore.getState().accountMailboxes;
      expect(cached['userb@v016|e']).toEqual(own016);
      expect(cached['userb@v10|e']).toEqual(own10);
      expect(cached['userb@v016|c']).toEqual(team016);
      expect(cached['userb@v10|c']).toEqual(team10);
    });
  });

  // A tag view and the default "All folders" search stamp their rows with
  // login and account like the unified views, but only the unified views cache
  // their sources' folder lists; the Pro shell keeps the login browsed before a
  // list that mixes accounts opens; and a selected id can be a member of an
  // expanded thread only, or name rows of two accounts.
  describe('lists that mix accounts, without the unified views\' cache and after browsing another login', () => {
    let client016: IJMAPClient; // usera on 0.16.23, the active login
    let client10: IJMAPClient;  // usera on 1.0

    // usera is account `d` on both servers, with the team `c` on 0.16.23.
    // Folder ids repeat across servers: `f` is the 0.16.23 login's Archive and
    // the 1.0 login's "Old stuff".
    const own016 = [
      makeMailbox({ id: 'a', role: 'inbox', accountId: 'd' }),
      makeMailbox({ id: 'b', name: 'Deleted Items', role: 'trash', accountId: 'd' }),
      makeMailbox({ id: 'c', name: 'Junk Mail', role: 'junk', accountId: 'd' }),
      makeMailbox({ id: 'f', name: 'Archive', role: 'archive', accountId: 'd' }),
    ];
    const team016 = [
      makeMailbox({ id: 'c:a', originalId: 'a', name: 'Inbox', role: 'inbox', isShared: true, accountId: 'c' }),
      makeMailbox({ id: 'c:b', originalId: 'b', name: 'Deleted Items', role: 'trash', isShared: true, accountId: 'c' }),
      makeMailbox({ id: 'c:c', originalId: 'c', name: 'Junk Mail', role: 'junk', isShared: true, accountId: 'c' }),
      makeMailbox({ id: 'c:g', originalId: 'g', name: 'Archive', role: 'archive', isShared: true, accountId: 'c' }),
    ];
    const own10 = [
      makeMailbox({ id: 'a', role: 'inbox', accountId: 'd' }),
      makeMailbox({ id: 'k', name: 'Deleted Items', role: 'trash', accountId: 'd' }),
      makeMailbox({ id: 'f', name: 'Old stuff', accountId: 'd' }),
      makeMailbox({ id: 'h', name: 'Archive', role: 'archive', accountId: 'd' }),
    ];
    const row = (id: string, login: string, account: string, extra: Partial<Email> = {}) =>
      makeEmail({ id, sourceClientAccountId: login, sourceAccountId: account, mailboxIds: { a: true }, ...extra });

    beforeEach(() => {
      client016 = servesFolders(Object.assign(makeClient(), { getAccountId: () => 'd' }), { d: own016, c: team016 });
      client10 = servesFolders(Object.assign(makeClient(), { getAccountId: () => 'd' }), { d: own10 });
      useSettingsStore.setState({ archiveMode: 'single', deleteAction: 'trash' } as never);
      useAuthStore.setState({
        activeAccountId: 'usera@v016',
        getClientForAccount: (id: string) =>
          (id === 'usera@v016' ? client016 : id === 'usera@v10' ? client10 : undefined) as never,
      } as never);
      useEmailStore.setState({
        isUnifiedView: false,
        unifiedRole: null,
        crossView: null,
        viewingAccountId: null,
        selectedMailbox: 'a',
        selectedKeyword: null,
        searchQuery: '',
        searchMailboxId: '',
        mailboxes: [...own016, ...team016],
        // Nothing cached by login and account: no unified view was built. The
        // Pro sidebar holds the 1.0 login's folders under its login.
        accountMailboxes: { 'usera@v10': own10 },
        emails: [row('m1', 'usera@v016', 'd'), row('m2', 'usera@v016', 'd')],
        threadEmailsCache: new Map(),
        expandedThreadIds: new Set(),
        selectedEmail: null,
        selectedEmailKeys: new Set([keyOf('usera@v016', 'd', 'm1'), keyOf('usera@v016', 'd', 'm2')]),
        error: null,
        isLoading: false,
        crossAccountMoveEmails: vi.fn().mockResolvedValue(undefined) as never,
        refreshCurrentMailbox: vi.fn().mockResolvedValue(undefined) as never,
      });
    });

    afterEach(() => {
      useEmailStore.setState({ crossAccountMoveEmails: realCrossAccountMoveEmails, refreshCurrentMailbox: realRefreshCurrentMailbox });
    });

    const callsOf = (fn: unknown) => (fn as ReturnType<typeof vi.fn>).mock.calls;
    const archiveCalls = (client: IJMAPClient) => callsOf(client.batchArchiveEmails)
      .map(([emails, archiveId, , , accountId]) => [(emails as Array<{ id: string }>).map((e) => e.id), archiveId, accountId]);
    const listed = () => useEmailStore.getState().emails.map((e) => `${e.sourceClientAccountId}/${e.sourceAccountId}/${e.id}`);

    it('archives an "All folders" search\'s own messages into the own Archive', async () => {
      useEmailStore.setState({ searchQuery: 'invoice' });

      await useEmailStore.getState().batchArchive(client016);

      expect(archiveCalls(client016)).toEqual([[['m1', 'm2'], 'f', 'd']]);
      expect(listed()).toEqual([]);
      expect(useEmailStore.getState().error).toBeNull();
    });

    it('archives a tag view\'s own messages into the own Archive', async () => {
      useEmailStore.setState({ selectedKeyword: 'work' });

      await useEmailStore.getState().batchArchive(client016);

      expect(archiveCalls(client016)).toEqual([[['m1', 'm2'], 'f', 'd']]);
    });

    it('puts a tag view\'s messages back in their own Inbox with "Not spam", entered from Junk', async () => {
      useEmailStore.setState({ selectedKeyword: 'work', selectedMailbox: 'c' });

      await useEmailStore.getState().batchUndoSpam(client016, ['m1', 'm2']);

      expect(callsOf(client016.undoSpam)).toEqual([['m1', 'a', 'd'], ['m2', 'a', 'd']]);
    });

    // Pro shell: a folder of the 1.0 login browsed, then a tag. A unified view
    // built earlier left the 0.16.23 login's list under the bare account id `d`.
    describe('in a tag view of the 1.0 login browsed in the Pro shell', () => {
      beforeEach(() => {
        useEmailStore.setState({
          viewingAccountId: 'usera@v10',
          selectedKeyword: 'work',
          accountMailboxes: { 'usera@v10': own10, 'usera@v016|d': own016, d: own016 },
          emails: [row('m10', 'usera@v10', 'd')],
          selectedEmailKeys: new Set([keyOf('usera@v10', 'd', 'm10')]),
        });
      });

      it('archives into that login\'s own Archive, not the folder with the other server\'s Archive id', async () => {
        await useEmailStore.getState().batchArchive(client016);

        expect(archiveCalls(client016)).toEqual([]);
        expect(archiveCalls(client10)).toEqual([[['m10'], 'h', 'd']]);
      });

      it('deletes into that login\'s own Deleted Items', async () => {
        useSettingsStore.setState({ deleteAction: 'trash' } as never);
        await useEmailStore.getState().batchDelete(client016);

        expect(callsOf(client10.batchMoveEmails)).toEqual([[['m10'], 'k', 'd', false]]);
        expect(callsOf(client016.batchMoveEmails)).toEqual([]);
      });
    });

    // Pro shell: a folder of the 1.0 login browsed, then "All Inboxes". The
    // "Move to" menus list the folders of the login the selection is in: for
    // the active login's message its own, whichever login was browsed before.
    it('moves into the folder "Move to" offers, the selection\'s login\'s, after another login was browsed', async () => {
      useEmailStore.setState({
        isUnifiedView: true,
        unifiedRole: 'inbox',
        selectedMailbox: '__unified_inbox',
        viewingAccountId: 'usera@v10',
        emails: [row('m016', 'usera@v016', 'd'), row('m10', 'usera@v10', 'd')],
        selectedEmailKeys: new Set([keyOf('usera@v016', 'd', 'm016')]),
      });

      await useEmailStore.getState().batchMoveToMailbox(client016, 'f');

      expect(callsOf(client016.batchMoveEmails)).toEqual([[['m016'], 'f', 'd']]);
      expect(callsOf(client10.batchMoveEmails)).toEqual([]);
      expect(callsOf(useEmailStore.getState().crossAccountMoveEmails)).toEqual([]);
    });

    it('moves one dragged row, not the team\'s unrelated message with the same id', async () => {
      const own = row('x', 'usera@v016', 'd');
      useEmailStore.setState({
        isUnifiedView: true,
        unifiedRole: 'inbox',
        selectedMailbox: '__unified_inbox',
        emails: [own, row('x', 'usera@v016', 'c', { mailboxIds: { 'c:a': true } })],
        selectedEmailKeys: new Set(),
      });

      await useEmailStore.getState().moveEmailsToMailbox(client016, ['x'], 'f', 'usera@v016', [own]);

      expect(callsOf(client016.batchMoveEmails)).toEqual([[['x'], 'f', 'd']]);
      expect(callsOf(useEmailStore.getState().crossAccountMoveEmails)).toEqual([]);
      expect(listed()).toEqual(['usera@v016/c/x']);
    });

    // A thread of the team is expanded and one of its members that is not a
    // row of the list is selected. Its id also names usera's own first message
    // (`eaaaaab` on both test servers).
    describe('with a selected member of an expanded thread', () => {
      const member = row('eaaaaab', 'usera@v016', 'c', { threadId: 'tt', mailboxIds: { 'c:a': true } });
      const teamThread = threadKeyFor(member);

      beforeEach(() => {
        useEmailStore.setState({
          isUnifiedView: true,
          unifiedRole: 'inbox',
          selectedMailbox: '__unified_inbox',
          emails: [row('other', 'usera@v016', 'c', { threadId: 'tt', mailboxIds: { 'c:a': true } })],
          threadEmailsCache: new Map([[teamThread, [member]]]),
          expandedThreadIds: new Set([teamThread]),
          selectedEmailKeys: new Set([emailKeyFor(member)]),
        });
      });

      it('marks it as spam in the team account', async () => {
        await useEmailStore.getState().batchMarkAsSpam(client016, ['eaaaaab']);

        expect(callsOf(client016.markAsSpam)).toEqual([['eaaaaab', 'c', false]]);
      });

      it('puts it back in the team\'s Inbox with "Not spam" in "All Junk"', async () => {
        useEmailStore.setState({ unifiedRole: 'junk', selectedMailbox: '__unified_junk' });

        await useEmailStore.getState().batchUndoSpam(client016, ['eaaaaab']);

        expect(callsOf(client016.undoSpam)).toEqual([['eaaaaab', 'a', 'c']]);
      });

      it('reports a selected id found neither listed nor in a thread, and writes nothing for it', async () => {
        useEmailStore.setState({ selectedEmailKeys: new Set([keyOf('usera@v016', 'c', 'gone')]) });

        await expect(useEmailStore.getState().batchMarkAsSpam(client016, ['gone'])).rejects.toThrow(/not found/);

        expect(callsOf(client016.markAsSpam)).toEqual([]);
        expect(useEmailStore.getState().selectedEmailKeys).toEqual(new Set([keyOf('usera@v016', 'c', 'gone')]));
      });

      // The id with no account went to the account the list is reached
      // through, where it names usera's own message.
      it('deletes it into the team\'s Deleted Items, not the own account\'s', async () => {
        useSettingsStore.setState({ deleteAction: 'trash' } as never);
        await useEmailStore.getState().batchDelete(client016);

        expect(callsOf(client016.batchMoveEmails)).toEqual([[['eaaaaab'], 'b', 'c', false]]);
        expect(useEmailStore.getState().error).toBeNull();
      });

      it('destroys it in the team account', async () => {
        useSettingsStore.setState({ deleteAction: 'permanent' } as never);
        await useEmailStore.getState().batchDelete(client016);

        expect(callsOf(client016.batchDeleteEmails)).toEqual([[['eaaaaab'], 'c']]);
      });

      it('marks it read in the team account and shows it read in the thread', async () => {
        await useEmailStore.getState().batchMarkAsRead(client016, true);

        expect(callsOf(client016.batchMarkAsRead)).toEqual([[['eaaaaab'], true, 'c']]);
        expect(useEmailStore.getState().threadEmailsCache.get(teamThread)?.[0].keywords.$seen).toBe(true);
      });

      it('archives it into the team\'s Archive', async () => {
        await useEmailStore.getState().batchArchive(client016);

        expect(archiveCalls(client016)).toEqual([[['eaaaaab'], 'g', 'c']]);
      });

      it('moves it out of the team account into the folder "Move to" offers', async () => {
        await useEmailStore.getState().batchMoveToMailbox(client016, 'f');

        expect(callsOf(client016.batchMoveEmails)).toEqual([]);
        expect(callsOf(useEmailStore.getState().crossAccountMoveEmails)).toEqual([
          [new Map([['usera@v016', ['eaaaaab']]]), 'usera@v016', 'f', undefined, 'c'],
        ]);
      });

      it('reports an id found neither listed nor in an expanded thread to every batch action, writing nothing', async () => {
        useEmailStore.setState({ selectedEmailKeys: new Set([keyOf('usera@v016', 'c', 'gone')]) });
        const error = () => useEmailStore.getState().error;

        await useEmailStore.getState().batchMarkAsRead(client016, true);
        expect(error()).toBe('Message not found in the list');
        useSettingsStore.setState({ deleteAction: 'trash' } as never);
        await useEmailStore.getState().batchDelete(client016);
        expect(error()).toBe('Message not found in the list');
        await useEmailStore.getState().batchMoveToMailbox(client016, 'f');
        expect(error()).toBe('Message not found in the list');
        await expect(useEmailStore.getState().batchArchive(client016)).rejects.toThrow('Message not found in the list');

        for (const write of [client016.batchMarkAsRead, client016.batchMoveEmails, client016.batchDeleteEmails, client016.batchArchiveEmails]) {
          expect(callsOf(write)).toEqual([]);
        }
        expect(callsOf(useEmailStore.getState().crossAccountMoveEmails)).toEqual([]);
        expect(useEmailStore.getState().selectedEmailKeys).toEqual(new Set([keyOf('usera@v016', 'c', 'gone')]));
      });

      // A listed row can share a thread member's id; the selection is keyed by
      // account, so ticking the row leaves the member alone.
      it('acts on a ticked row, not on a thread member with the same id', async () => {
        const own = row('eaaaaab', 'usera@v016', 'd');
        useEmailStore.setState({ emails: [own], selectedEmailKeys: new Set([emailKeyFor(own)]) });

        await useEmailStore.getState().batchMarkAsSpam(client016, ['eaaaaab']);
        expect(callsOf(client016.markAsSpam)).toEqual([['eaaaaab', 'd', false]]);

        useEmailStore.setState({ emails: [own], selectedEmailKeys: new Set([emailKeyFor(own)]) });
        useSettingsStore.setState({ deleteAction: 'trash' } as never);
        await useEmailStore.getState().batchDelete(client016);
        expect(callsOf(client016.batchMoveEmails)).toEqual([[['eaaaaab'], 'b', 'd', false]]);
      });
    });
  });
});

describe('chained fetch switch', () => {
  beforeAll(freshStores);

  // An action of login A whose answer arrives after the switch to login B
  // starts no fetch through A's client: A's folders and mail never reach B's
  // sidebar and list, where the same ids name other things.

  function folder(id: string, role: string | undefined, name = id): Mailbox {
    return {
      id, name, role, sortOrder: 0, totalEmails: 0, unreadEmails: 0, totalThreads: 0, unreadThreads: 0,
      myRights: { mayReadItems: true, mayAddItems: true, mayRemoveItems: true, maySetSeen: true, maySetKeywords: true, mayCreateChild: true, mayRename: true, mayDelete: true, maySubmit: true },
      isSubscribed: true, isShared: false,
    } as Mailbox;
  }

  function row(id: string, extra: Partial<Email> = {}): Email {
    return { id, threadId: `t-${id}`, subject: id, receivedAt: '2026-10-01T00:00:00Z', keywords: {}, mailboxIds: { inbox: true }, from: [], to: [], preview: '', size: 1, hasAttachment: false, ...extra } as Email;
  }

  type Client = IJMAPClient;
  const mk = (c: Client) => c as unknown as Record<string, ReturnType<typeof vi.fn>>;

  function makeClient(tag: string): Client {
    return {
      getAccountId: () => 'me', getServerUrl: () => 'https://mail.example',
      getAccountCapability: () => undefined,
      keepsServerTextOrder: () => false,
      getDraftThreads: vi.fn().mockResolvedValue(undefined),
      createMailbox: vi.fn().mockResolvedValue({ id: 'new' }),
      updateMailbox: vi.fn().mockResolvedValue(undefined),
      getAllMailboxes: vi.fn().mockResolvedValue([folder('inbox', 'inbox', `${tag}-Inbox`), folder('junk', 'junk', `${tag}-Junk`)]),
      getMailboxes: vi.fn().mockResolvedValue([folder('inbox', 'inbox', `${tag}-Inbox`), folder('archive', 'archive', `${tag}-Archive`)]),
      undoSpam: vi.fn().mockResolvedValue(undefined),
      batchMoveEmails: vi.fn().mockResolvedValue(undefined),
      batchArchiveEmails: vi.fn().mockResolvedValue(undefined),
      batchUpdateKeywords: vi.fn().mockResolvedValue(undefined),
      toggleStar: vi.fn().mockResolvedValue(undefined),
      cancelEmailSubmission: vi.fn().mockResolvedValue(undefined),
      deleteEmail: vi.fn().mockResolvedValue(undefined),
      getEmails: vi.fn().mockResolvedValue({ emails: [row(`${tag}-mail`)], hasMore: false, total: 1 }),
      getScheduledEmails: vi.fn().mockResolvedValue({ emails: [], total: 0, hasMore: false, nextPosition: 0 }),
      getTagCounts: vi.fn().mockResolvedValue({}),
      getThreads: vi.fn().mockResolvedValue([]),
      getQuota: vi.fn().mockResolvedValue(null),
      pruneEmailSubmissions: vi.fn().mockResolvedValue(undefined),
    } as unknown as Client;
  }

  let a: Client;
  let b: Client;

  beforeEach(() => {
    a = makeClient('A');
    b = makeClient('B');
    useAuthStore.setState({
      activeAccountId: 'login-a', client: a,
      getClientForAccount: (id: string) => (id === 'login-a' ? a : id === 'login-b' ? b : undefined),
      getAllConnectedClients: () => new Map([['login-a', a], ['login-b', b]]),
    } as never);
    useSettingsStore.setState({ emailsPerPage: 25, emailKeywords: [{ id: 'work', label: 'Work', color: 'blue' }] } as never);
    useEmailStore.setState({
      isUnifiedView: false, unifiedRole: null, crossView: null, viewingAccountId: null, selectedKeyword: null,
      isScheduledView: false, selectedMailbox: 'junk', searchQuery: '', searchFilters: { ...DEFAULT_SEARCH_FILTERS }, searchMailboxId: '',
      emails: [row('x')], mailboxes: [folder('inbox', 'inbox', 'A-Inbox'), folder('junk', 'junk', 'A-Junk'), folder('archive', 'archive', 'A-Archive')],
      spamUndoCache: new Map(), selectedEmailKeys: new Set(), listOrder: [],
    });
    // The login on screen fetches through its own client: A's is recognised as A's.
    void useEmailStore.getState().fetchQuota(a);
  });

  /** Login B takes over the stores, with folders and a list of its own. */
  function switchToB() {
    clearAllStores();
    useAuthStore.setState({ activeAccountId: 'login-b', client: b } as never);
    useEmailStore.setState({ emails: [row('B-mail')], mailboxes: [folder('inbox', 'inbox', 'B-Inbox')], selectedMailbox: 'inbox' });
  }

  /** Holds `method` of A until released, starts `action`, switches to B, then lets A answer. */
  async function answerAfterSwitch(method: string, action: () => Promise<unknown>, answer?: unknown) {
    let finish!: (value: unknown) => void;
    mk(a)[method].mockImplementation(() => new Promise((r) => { finish = r; }));
    const done = action();
    await vi.waitFor(() => expect(mk(a)[method]).toHaveBeenCalled());
    const askedBefore = { mailboxes: mk(a).getAllMailboxes.mock.calls.length + mk(a).getMailboxes.mock.calls.length, emails: mk(a).getEmails.mock.calls.length, scheduled: mk(a).getScheduledEmails.mock.calls.length, tags: mk(a).getTagCounts.mock.calls.length };
    switchToB();
    finish(answer);
    await done.catch(() => {});
    await new Promise((r) => setTimeout(r, 20));
    return askedBefore;
  }

  function expectNothingOfAOnScreen() {
    const s = useEmailStore.getState();
    expect({ emails: s.emails.map((e) => e.id), boxes: s.mailboxes.map((m) => m.name) }).toEqual({ emails: ['B-mail'], boxes: ['B-Inbox'] });
  }

  describe('fetches an action of the previous login starts after an account switch', () => {
    it('folder create: A’s folder list is not re-read into B', async () => {
      const before = await answerAfterSwitch('createMailbox', () => useEmailStore.getState().createMailbox(a, 'Work'), { id: 'new' });
      expect(mk(a).getAllMailboxes.mock.calls.length + mk(a).getMailboxes.mock.calls.length).toBe(before.mailboxes);
      expectNothingOfAOnScreen();
    });

    it('folder move: A’s folder list is not re-read into B', async () => {
      useEmailStore.setState({ mailboxes: [folder('inbox', 'inbox', 'A-Inbox'), folder('work', undefined, 'A-Work')] });
      const before = await answerAfterSwitch('updateMailbox', () => useEmailStore.getState().moveMailbox(a, 'work', 'inbox'));
      expect(mk(a).getAllMailboxes.mock.calls.length + mk(a).getMailboxes.mock.calls.length).toBe(before.mailboxes);
      expectNothingOfAOnScreen();
    });

    it('hiding a folder A’s server refuses: B’s folder with that id stays as it is', async () => {
      const hidden = () => useEmailStore.getState().mailboxes.map((mb) => mb.isSubscribed);
      useEmailStore.setState({ mailboxes: [{ ...folder('inbox', 'inbox', 'A-Inbox'), isSubscribed: false }] });
      const refused = { then: (_ok: unknown, fail: (error: Error) => void) => fail(new Error('forbidden')) };
      await answerAfterSwitch('updateMailbox', () => useEmailStore.getState().setMailboxSubscribed(a, 'inbox', true), refused);
      expect(hidden()).toEqual([true]);
    });

    it('not spam: a try after a failed one still goes to the folder it came from', async () => {
      useEmailStore.setState({ spamUndoCache: new Map([['x', { emailId: 'x', originalMailboxId: 'archive' }]]) });
      mk(a).undoSpam.mockRejectedValueOnce(new Error('offline'));
      await expect(useEmailStore.getState().undoSpam(a, 'x')).rejects.toThrow('offline');
      await useEmailStore.getState().undoSpam(a, 'x');
      expect(mk(a).undoSpam.mock.calls.map((call) => call[1])).toEqual(['archive', 'archive']);
      expect(useEmailStore.getState().spamUndoCache.size).toBe(0);
    });

    it('not spam: A’s list and folders are not loaded into B', async () => {
      const before = await answerAfterSwitch('undoSpam', () => useEmailStore.getState().undoSpam(a, 'x'));
      expect(mk(a).getEmails.mock.calls.length).toBe(before.emails);
      expectNothingOfAOnScreen();
    });

    it('batch move: A’s list is not reloaded into B', async () => {
      useEmailStore.setState({ selectedMailbox: 'inbox', emails: [row('x')], selectedEmailKeys: new Set([emailKeyFor(row('x'))]), mailboxes: [folder('inbox', 'inbox', 'A-Inbox'), folder('archive', 'archive', 'A-Archive')] });
      const before = await answerAfterSwitch('batchMoveEmails', () => useEmailStore.getState().batchMoveToMailbox(a, 'archive'));
      expect(mk(a).getEmails.mock.calls.length).toBe(before.emails);
      expectNothingOfAOnScreen();
    });

    it('scheduled send cancelled: A’s scheduled list is not read into B', async () => {
      const before = await answerAfterSwitch('cancelEmailSubmission', () => useEmailStore.getState().cancelScheduledEmail(a, 'sub-1'));
      expect(mk(a).getScheduledEmails.mock.calls.length).toBe(before.scheduled);
    });

    it('batch tag: A’s tag counts are not read into B', async () => {
      useEmailStore.setState({ selectedMailbox: 'inbox', emails: [row('x')], selectedEmailKeys: new Set([emailKeyFor(row('x'))]) });
      const before = await answerAfterSwitch('batchUpdateKeywords', () => useEmailStore.getState().batchSetTag(a, 'work', true));
      expect(mk(a).getTagCounts.mock.calls.length).toBe(before.tags);
    });

    it('aggregate archive: A’s folder list is not re-read into B', async () => {
      const stamped = row('x', { sourceClientAccountId: 'login-a', sourceAccountId: 'me' });
      useEmailStore.setState({
        isUnifiedView: true, unifiedRole: 'inbox', selectedMailbox: '__unified_inbox__',
        emails: [stamped], selectedEmailKeys: new Set([emailKeyFor(stamped)]),
        accountMailboxes: { 'login-a|me': [folder('inbox', 'inbox', 'A-Inbox'), folder('archive', 'archive', 'A-Archive')] },
      });
      mk(a).getMailboxes.mockResolvedValue([
        { ...folder('inbox', 'inbox', 'A-Inbox'), accountId: 'me' },
        { ...folder('archive', 'archive', 'A-Archive'), accountId: 'me' },
      ]);
      const before = await answerAfterSwitch('batchArchiveEmails', () => useEmailStore.getState().batchArchive(a));
      expect(mk(a).getMailboxes.mock.calls.length + mk(a).getAllMailboxes.mock.calls.length).toBe(before.mailboxes);
      expectNothingOfAOnScreen();
    });
  });

  describe('what outlives an account switch', () => {
    const pending = { submissionId: 's1', sendAt: '2026-12-11T10:00:00Z', isSmime: false };

    it('a reschedule that answers after a switch moves the Undo to the new submission', async () => {
      useEmailStore.setState({ pendingUndoSend: pending });
      mk(a).rescheduleEmailSubmission = vi.fn();
      await answerAfterSwitch('rescheduleEmailSubmission',
        () => useEmailStore.getState().rescheduleScheduledEmail(a, 's1', 'e1', 'id-1', '2026-12-11T12:00:00Z'),
        { emailSubmissionId: 's2', sendAt: '2026-12-11T12:00:00Z' });
      expect(useEmailStore.getState().pendingUndoSend).toMatchObject({ submissionId: 's2', sendAt: '2026-12-11T12:00:00Z' });
    });

    it('a cancel that answers after a switch ends the Undo of the cancelled send', async () => {
      useEmailStore.setState({ pendingUndoSend: pending });
      await answerAfterSwitch('cancelEmailSubmission', () => useEmailStore.getState().cancelScheduledEmail(a, 's1'));
      expect(useEmailStore.getState().pendingUndoSend).toBeNull();
    });

    it('emptying the unified Trash zeroes the previous login’s folder in its own list after a switch', async () => {
      mk(a).emptyMailbox = vi.fn();
      const trash = { ...folder('trash', 'trash', 'A-Trash'), totalEmails: 4 };
      const account = { accountId: 'login-a', accountLabel: 'A', client: a, mailboxes: [trash], clientAccountId: 'login-a', jmapAccountId: 'me', isShared: false };
      useEmailStore.setState({ mailboxes: [trash], accountMailboxes: { 'login-a': [trash] } });
      await answerAfterSwitch('emptyMailbox', () => useEmailStore.getState().emptyUnifiedMailbox([account] as never, 'trash'), 4);
      const s = useEmailStore.getState();
      expect(s.accountMailboxes['login-a'][0].totalEmails).toBe(0);
      expect(s.mailboxes.map((m) => m.name)).toEqual(['B-Inbox']);
    });
  });
});

describe('sign out late answers', () => {
  beforeAll(freshStores);

  // Signing out keeps nothing of the session in the email store. An answer
  // that lands after the sign-out is that session's too: it must not put the
  // signed-out logins' clients, counts or folders back for the next person.

  function inbox(unread: number): Mailbox {
    return {
      id: 'inbox', name: 'Inbox', role: 'inbox', sortOrder: 0, totalEmails: unread, unreadEmails: unread, totalThreads: unread, unreadThreads: unread,
      myRights: { mayReadItems: true, mayAddItems: true, mayRemoveItems: true, maySetSeen: true, maySetKeywords: true, mayCreateChild: true, mayRename: true, mayDelete: true, maySubmit: true },
      isSubscribed: true, isShared: false,
    } as Mailbox;
  }

  let a: ClientDouble;
  let c: ClientDouble;

  beforeEach(() => {
    a = makeClientDouble({ getMailboxes: async () => [inbox(3)] });
    c = makeClientDouble({ getMailboxes: async () => [inbox(5)] });
    useAuthStore.setState({
      isAuthenticated: true, activeAccountId: 'login-a', client: a,
      getClientForAccount: (id: string) => (id === 'login-a' ? a : id === 'login-c' ? c : undefined),
    } as never);
    useEmailStore.setState({ viewingAccountId: null, accountMailboxes: {}, accountSharedMailboxes: {}, unifiedScope: [], mailboxes: [inbox(3)] });
  });

  function signOut() {
    useAuthStore.setState({ isAuthenticated: false, activeAccountId: null, client: null, getClientForAccount: () => undefined } as never);
  }

  describe('answers that land after a sign-out', () => {
    it('leave the unified scope and its badges empty', () => {
      const scope: UnifiedAccountClient[] = [{
        accountId: 'login-a', accountLabel: 'a', clientAccountId: 'login-a', jmapAccountId: 'me',
        isShared: false, client: a, mailboxes: [inbox(3)],
      }];
      signOut();
      useEmailStore.getState().refreshUnifiedCounts(scope);
      useEmailStore.getState().refreshCrossCounts(scope);
      const state = useEmailStore.getState();
      expect({ scope: state.unifiedScope, unread: state.crossUnreadCount }).toEqual({ scope: [], unread: 0 });
    });

    it("leave a browsed login's folder list out", async () => {
      let answer!: (folders: Mailbox[]) => void;
      c.getMailboxes.mockImplementation(() => new Promise<Mailbox[]>((resolve) => { answer = resolve; }));
      useEmailStore.setState({ viewingAccountId: 'login-c' });
      const done = refreshMailboxesForViewingAccount(useEmailStore.getState, useEmailStore.setState, a);
      signOut();
      answer([inbox(5)]);
      await done;
      expect(useEmailStore.getState().accountMailboxes).toEqual({});
    });
  });

  /** Login C's folder list held until `answer` is called, as getMailboxes and getAllMailboxes. */
  function holdFoldersOfC(): () => void {
    let answer!: () => void;
    const held = new Promise<Mailbox[]>((resolve) => { answer = () => resolve([inbox(5)]); });
    c.getMailboxes.mockImplementation(() => held);
    c.getAllMailboxes.mockImplementation(() => held);
    return answer;
  }

  /** Login C becomes the active login; A stays signed in. */
  function switchToC() {
    useAuthStore.setState({ activeAccountId: 'login-c', client: c } as never);
  }

  const loads: [string, () => Promise<unknown>][] = [
    ['loadAccountMailboxes', () => loadAccountMailboxes(c, 'login-c')],
    ['loadAccountMailboxes with the shared folders', () => loadAccountMailboxes(c, 'login-c', { withShared: true })],
    ['fetchAccountMailboxes', () => useEmailStore.getState().fetchAccountMailboxes(c, 'login-c')],
  ];

  describe.each(loads)("a login's folder list read by %s", (_name, load) => {
    beforeEach(() => invalidateUnifiedMailboxes());

    it('is left out when the answer lands after a sign-out', async () => {
      const answer = holdFoldersOfC();
      const done = load();
      signOut();
      answer();
      await done;
      const state = useEmailStore.getState();
      expect({ own: state.accountMailboxes, shared: state.accountSharedMailboxes }).toEqual({ own: {}, shared: {} });
    });

    it('is written when the answer lands after an account switch', async () => {
      const answer = holdFoldersOfC();
      const done = load();
      switchToC();
      answer();
      await done;
      expect(useEmailStore.getState().accountMailboxes['login-c']?.map((m) => m.unreadEmails)).toEqual([5]);
    });
  });
});

describe('rename context', () => {
  beforeAll(freshStores);

  function deferred() {
    let resolve!: () => void;
    let reject!: (error: Error) => void;
    const promise = new Promise<void>((yes, no) => { resolve = yes; reject = no; });
    return { promise, resolve, reject };
  }
  function mailbox(accountId: string, name: string): Mailbox {
    return { id: 'folder', name, accountId, isShared: false } as Mailbox;
  }
  function client(accountId: string) {
    return {
      getAccountId: () => accountId,
      getServerUrl: () => 'https://mail.example.test',
      updateMailbox: vi.fn<(...args: Parameters<IJMAPClient['updateMailbox']>) => Promise<void>>(),
    };
  }
  let pending: ReturnType<typeof deferred>;
  let a: ReturnType<typeof client>;
  let b: ReturnType<typeof client>;
  const asClient = (c: ReturnType<typeof client>) => c as unknown as IJMAPClient;

  beforeEach(() => {
    clearAllHooks();
    pending = deferred(); a = client('jmap-a'); b = client('jmap-b');
    a.updateMailbox.mockImplementation(() => pending.promise);
    useAuthStore.setState({ activeAccountId: 'login-a', client: asClient(a),
      getClientForAccount: (id: string) => id === 'login-a' ? asClient(a) : asClient(b),
      getAllConnectedClients: () => new Map([['login-a', asClient(a)], ['login-b', asClient(b)]]),
    } as never);
    useEmailStore.setState({ viewingAccountId: null, mailboxes: [mailbox('jmap-a', 'A')],
      accountMailboxes: { 'login-b': [mailbox('jmap-b', 'B')] }, selectedMailbox: 'folder', error: null });
  });
  afterEach(() => clearAllHooks());

  describe('rename completion belongs to its captured context', () => {
    it.each(['client', 'viewing', 'owner', 'owner-client'] as const)('does not patch a changed %s context, but reports confirmed server success', async (change) => {
      if (change === 'owner-client') useEmailStore.setState({ mailboxes: [{ ...mailbox('jmap-b', 'Shared'), isShared: true }] });
      const written = change === 'owner-client' ? b : a;
      written.updateMailbox.mockImplementation(() => pending.promise);
      const observer = vi.fn(); emailHooks.onMailboxRename.register('test', observer);
      const run = useEmailStore.getState().renameMailbox(asClient(a), 'folder', 'Renamed');
      if (change === 'client') useAuthStore.setState({ client: asClient(client('jmap-a')) });
      if (change === 'viewing') useEmailStore.getState().selectAccountMailbox('login-b', 'folder');
      if (change === 'owner') useEmailStore.getState().setMailboxes([mailbox('other-owner', 'Refreshed')]);
      if (change === 'owner-client') useAuthStore.setState({ getAllConnectedClients: () => new Map([['replacement', asClient(client('jmap-b'))]]) } as never);
      const before = useEmailStore.getState();
      pending.resolve();
      expect(await run).toBe(true);
      expect(useEmailStore.getState().mailboxes).toEqual(before.mailboxes);
      expect(useEmailStore.getState().accountMailboxes).toEqual(before.accountMailboxes);
      expect(observer).toHaveBeenCalledExactlyOnceWith({ mailboxId: 'folder', name: 'Renamed', previousName: change === 'owner-client' ? 'Shared' : 'A' });
    });
    it.each(['client', 'viewing', 'owner'] as const)('does not write a late failure into a changed %s context', async (change) => {
      const run = useEmailStore.getState().renameMailbox(asClient(a), 'folder', 'Renamed');
      const rejected = expect(run).rejects.toThrow('Refused');
      if (change === 'client') useAuthStore.setState({ client: asClient(client('jmap-a')) });
      if (change === 'viewing') useEmailStore.getState().selectAccountMailbox('login-b', 'folder');
      if (change === 'owner') useEmailStore.getState().setMailboxes([mailbox('other-owner', 'Refreshed')]);
      useEmailStore.getState().setError('Current error');
      pending.reject(new Error('Refused')); await rejected;
      expect(useEmailStore.getState().error).toBe('Current error');
    });
    it('keeps shared-owner routing and successful notification when navigating within the account', async () => {
      useEmailStore.setState({ mailboxes: [{ ...mailbox('shared-owner', 'Shared'), id: 'shared-owner:folder', originalId: 'folder', isShared: true }] });
      const observer = vi.fn(); emailHooks.onMailboxRename.register('test', observer);
      const run = useEmailStore.getState().renameMailbox(asClient(a), 'shared-owner:folder', 'Renamed');
      useEmailStore.getState().selectMailbox('other');
      pending.resolve(); expect(await run).toBe(true);
      expect(a.updateMailbox).toHaveBeenCalledWith('folder', { name: 'Renamed' }, 'shared-owner');
      expect(useEmailStore.getState().mailboxes[0]).toMatchObject({ id: 'shared-owner:folder', name: 'Renamed', accountId: 'shared-owner', isShared: true });
      expect(observer).toHaveBeenCalledExactlyOnceWith({ mailboxId: 'shared-owner:folder', name: 'Renamed', previousName: 'Shared' });
      expect(useEmailStore.getState().selectedMailbox).toBe('other');
    });
  });
});
