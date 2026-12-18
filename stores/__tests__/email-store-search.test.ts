import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { emailKeyFor } from '@/lib/thread-utils';
import { useEmailStore } from '@/stores/email-store';
import { useSettingsStore } from '@/stores/settings-store';
import { useAuthStore } from '@/stores/auth-store';
import { useMessageListTabsStore } from '@/stores/message-list-tabs-store';
import { DEFAULT_SEARCH_FILTERS } from '@/lib/jmap/search-utils';
import { SEARCH_SCOPE_ALL_FOLDERS } from '@/lib/search-scope-folders';
import { makeClientDouble } from '@/lib/__tests__/helpers/client-double';
import { resolveUnstampedEmailAccountId } from '@/stores/email/routing';
import { clearAllHooks } from '@/lib/plugin-hooks';
import { forgetFolderLists } from '@/lib/folder-list-cache';
import { invalidateUnifiedMailboxes } from '@/stores/email/account-clients';
import type { Email, Mailbox } from '@/lib/jmap/types';
import type { IJMAPClient, SearchEmailsResult } from '@/lib/jmap/client-interface';
import type { SearchSnippetResult } from '@/lib/search-snippet';

// Quick and advanced search in the email store: scope, accounts, races and results.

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

describe('search accounts', () => {
  beforeAll(freshStores);

  // Issue #1082: in the standard interface the search scoped to "All folders"
  // (searchMailboxId "") issued a single Email/query against the login's own
  // JMAP account. A group account delegated to the same login - its folders in
  // the sidebar and in the Folder dropdown - was never queried, so its mail was
  // missing from every unscoped search with nothing but "No results found" to
  // show for it; picking the group's folder in the dropdown found the same mail.
  // "All folders" now fans out over the own + group accounts like the tag
  // views (#1038), and the hits carry their source stamps so opening and
  // acting on them routes to the owning account.

  // Every folder-less query leaves the team notes out, in every scope.
  const NOT_A_NOTE = { notKeyword: '$bulwark-note' };
  const textNotANote = (text: string) => ({ operator: 'AND', conditions: [{ text }, NOT_A_NOTE] });

  const ownInbox = { id: 'inbox', name: 'Inbox', role: 'inbox', isShared: false } as Mailbox;
  const ownSent = { id: 'sent', name: 'Sent', role: 'sent', isShared: false } as Mailbox;
  const groupInbox = {
    id: 'group:inbox', originalId: 'inbox', name: 'Abrir Chamados', role: 'inbox',
    isShared: true, accountId: 'group', accountName: 'chamados@server.tld',
  } as Mailbox;

  function email(id: string, mailbox: string, receivedAt: string, subject: string, seen = true): Email {
    return {
      id, threadId: `thread-${id}`, mailboxIds: { [mailbox]: true },
      keywords: seen ? { $seen: true } : {},
      subject, preview: subject, receivedAt,
      from: [{ email: 'sender@example.com' }], to: [], size: 1, hasAttachment: false,
    } as Email;
  }

  // "acesso" occurs only in the group account, "fatura" only in the own one.
  const own = [
    email('own-1', 'inbox', '2026-09-14T00:00:00Z', 'fatura de setembro'),
    email('own-2', 'sent', '2026-09-12T00:00:00Z', 'fatura enviada'),
  ];
  const group = [
    email('grp-1', 'group:inbox', '2026-09-13T00:00:00Z', 'acesso liberado', false),
    email('grp-2', 'group:inbox', '2026-09-11T00:00:00Z', 'acesso negado'),
  ];

  function makeClient() {
    const rowsFor = (accountId?: string) => (accountId === 'group' ? group : own);
    const matching = (accountId: string | undefined, term: string) =>
      rowsFor(accountId).filter(row => (row.subject ?? '').includes(term.replace(/\*$/, '')));
    const page = (rows: Email[], limit: number, position: number) => ({
      emails: rows.slice(position, position + limit),
      total: rows.length,
      hasMore: position + limit < rows.length,
    });
    const searchEmails = vi.fn<IJMAPClient['searchEmails']>(async (
      query: string, _mailboxId?: string, accountId?: string, limit = 50, position = 0,
    ) => page(matching(accountId, query), limit, position));
    const advancedSearchEmails = vi.fn<IJMAPClient['advancedSearchEmails']>(async (
      filter: Record<string, unknown>, accountId?: string, limit = 50, position = 0,
    ) => {
      const text = JSON.stringify(filter).match(/"text":"([^"*]+)/)?.[1] ?? '';
      return page(matching(accountId, text), limit, position);
    });
    const client = makeClientDouble({
      searchEmails,
      advancedSearchEmails,
      getSomeEmails: vi.fn(async () => []),
      getThreads: vi.fn(async () => []),
      batchMarkAsRead: vi.fn(async () => undefined),
      getAccountId: () => 'me',
    }) as unknown as IJMAPClient & {
      searchEmails: typeof searchEmails;
      advancedSearchEmails: typeof advancedSearchEmails;
      batchMarkAsRead: ReturnType<typeof vi.fn>;
    };
    return client;
  }

  describe('"All folders" search across the own and group accounts (#1082)', () => {
    let client: ReturnType<typeof makeClient>;

    beforeEach(() => {
      client = makeClient();
      useAuthStore.setState({
        activeAccountId: 'login',
        getClientForAccount: ((id: string) => (id === 'login' ? client : undefined)) as never,
        getAllConnectedClients: (() => new Map([['login', client]])) as never,
      } as never);
      useMessageListTabsStore.setState(useMessageListTabsStore.getInitialState());
      useSettingsStore.setState({
        emailsPerPage: 50, messageListOrder: [], messageListOrderScope: 'inbox', emailKeywords: [],
      } as never);
      useEmailStore.setState({
        ...useEmailStore.getInitialState(),
        selectedMailbox: ownInbox.id,
        searchMailboxId: '',
        searchFilters: { ...DEFAULT_SEARCH_FILTERS },
        mailboxes: [ownInbox, ownSent, groupInbox],
      });
    });

    it('finds mail that exists only in the group account', async () => {
      await useEmailStore.getState().searchEmails(client, 'acesso');

      const state = useEmailStore.getState();
      expect(state.emails.map(e => e.id)).toEqual(['grp-1', 'grp-2']);
      expect(state.totalEmails).toBe(2);
      expect(state.hasMoreEmails).toBe(false);
      // One folder-less query per account, leaving the team notes out.
      expect(client.searchEmails).not.toHaveBeenCalled();
      expect(client.advancedSearchEmails).toHaveBeenCalledTimes(2);
      expect(client.advancedSearchEmails).toHaveBeenCalledWith(textNotANote('acesso'), undefined, 50, 0, { deferSnippets: true });
      expect(client.advancedSearchEmails).toHaveBeenCalledWith(textNotANote('acesso'), 'group', 50, 0, { deferSnippets: true });
    });

    it('merges own and group hits newest first and stamps each with its source', async () => {
      await useEmailStore.getState().searchEmails(client, 'a');

      const { emails } = useEmailStore.getState();
      expect(emails.map(e => e.id)).toEqual(['own-1', 'grp-1', 'own-2', 'grp-2']);
      const byId = Object.fromEntries(emails.map(e => [e.id, e]));
      expect(byId['own-1']).toMatchObject({ sourceClientAccountId: 'login', sourceAccountId: 'me', sourceFolder: 'Inbox' });
      expect(byId['own-2']).toMatchObject({ sourceAccountId: 'me', sourceFolder: 'Sent' });
      expect(byId['grp-1']).toMatchObject({
        sourceClientAccountId: 'login', sourceAccountId: 'group',
        accountLabel: 'chamados@server.tld', sourceFolder: 'Abrir Chamados',
      });
    });

    it('runs an advanced search with a folder-less filter in every account', async () => {
      useEmailStore.setState({ searchQuery: 'acesso', searchFilters: { ...DEFAULT_SEARCH_FILTERS, from: 'sender@example.com' } });

      await useEmailStore.getState().advancedSearch(client);

      const calls = client.advancedSearchEmails.mock.calls;
      expect(calls).toHaveLength(2);
      expect(calls.map(([, accountId]) => accountId)).toEqual([undefined, 'group']);
      for (const [filter] of calls) {
        expect(filter).toEqual({
          operator: 'AND',
          conditions: [{ text: 'acesso' }, { from: 'sender@example.com' }, NOT_A_NOTE],
        });
      }
      expect(useEmailStore.getState().emails.map(e => e.id)).toEqual(['grp-1', 'grp-2']);
    });

    it('sends a quoted phrase to every account as a condition of its own', async () => {
      useEmailStore.setState({
        searchQuery: '"acesso negado" 2026',
        searchFilters: { ...DEFAULT_SEARCH_FILTERS, from: 'sender@example.com' },
      });

      await useEmailStore.getState().advancedSearch(client);

      const calls = client.advancedSearchEmails.mock.calls;
      expect(calls.map(([, accountId]) => accountId)).toEqual([undefined, 'group']);
      for (const [filter] of calls) {
        expect(filter).toEqual({
          operator: 'AND',
          conditions: [{ text: '"acesso negado"' }, { text: '2026' }, { from: 'sender@example.com' }, NOT_A_NOTE],
        });
      }
    });

    it('still asks only the chosen account when the search is scoped to a group folder', async () => {
      useEmailStore.getState().setSearchMailboxId(groupInbox.id);

      await useEmailStore.getState().searchEmails(client, 'acesso');

      expect(client.searchEmails).toHaveBeenCalledTimes(1);
      expect(client.searchEmails).toHaveBeenCalledWith('acesso', 'inbox', 'group', 50, 0, { deferSnippets: true });
    });

    it('makes a single own-account query for a login without group folders', async () => {
      useEmailStore.setState({ mailboxes: [ownInbox, ownSent] });

      await useEmailStore.getState().searchEmails(client, 'fatura');

      expect(client.searchEmails).not.toHaveBeenCalled();
      expect(client.advancedSearchEmails).toHaveBeenCalledTimes(1);
      expect(client.advancedSearchEmails).toHaveBeenCalledWith(textNotANote('fatura'), undefined, 50, 0, { deferSnippets: true });
      expect(useEmailStore.getState().emails.map(e => e.id)).toEqual(['own-1', 'own-2']);
    });

    it('paginates the fan-out from the loaded position in every account', async () => {
      useSettingsStore.setState({ emailsPerPage: 1 } as never);
      await useEmailStore.getState().searchEmails(client, 'a');
      expect(useEmailStore.getState().emails.map(e => e.id)).toEqual(['own-1', 'grp-1']);
      expect(useEmailStore.getState().hasMoreEmails).toBe(true);

      await useEmailStore.getState().loadMoreEmails(client);

      // Each account continues after its own rows, not at the merged length.
      expect(client.advancedSearchEmails).toHaveBeenCalledWith(textNotANote('a'), undefined, 1, 1);
      expect(client.advancedSearchEmails).toHaveBeenCalledWith(textNotANote('a'), 'group', 1, 1);
      expect(useEmailStore.getState().emails.map(e => e.id)).toEqual(['own-1', 'grp-1', 'own-2', 'grp-2']);
      expect(useEmailStore.getState().hasMoreEmails).toBe(false);
    });

    it('marks a mixed selection read in each owning account', async () => {
      await useEmailStore.getState().searchEmails(client, 'a');
      useEmailStore.setState({ selectedEmailKeys: new Set(useEmailStore.getState().emails
        .filter(e => ['own-1', 'grp-1'].includes(e.id)).map(emailKeyFor)) });

      await useEmailStore.getState().batchMarkAsRead(client, true);

      expect(client.batchMarkAsRead).toHaveBeenCalledWith(['own-1'], true, 'me');
      expect(client.batchMarkAsRead).toHaveBeenCalledWith(['grp-1'], true, 'group');
    });

    it('re-runs the fan-out when a push reports a change in the group account only', async () => {
      await useEmailStore.getState().searchEmails(client, 'acesso');
      client.searchEmails.mockClear();
      client.advancedSearchEmails.mockClear();

      await useEmailStore.getState().handleStateChange({
        '@type': 'StateChange', changed: { group: { Email: '2' } },
      }, client);

      const calls = client.advancedSearchEmails.mock.calls;
      expect(calls.map(([, accountId]) => accountId)).toEqual([undefined, 'group']);
      expect(calls.every(([filter]) => !JSON.stringify(filter).includes('inMailbox'))).toBe(true);
      expect(useEmailStore.getState().emails.map(e => e.id)).toEqual(['grp-1', 'grp-2']);
    });
  });

  // The default scope, "All folders except Spam and Trash" (searchMailboxId
  // ""), leaves every account's Trash and Junk out; "All folders" (the
  // SEARCH_SCOPE_ALL_FOLDERS sentinel) searches them too. While Spam or Trash
  // is open, the default scope is that folder itself.
  describe('Spam and Trash in the folder-less search scopes', () => {
    const ownTrash = { id: 'trash', name: 'Trash', role: 'trash', isShared: false } as Mailbox;
    const ownJunk = { id: 'junk', name: 'Junk', role: 'junk', isShared: false } as Mailbox;
    const groupTrash = {
      id: 'group:trash', originalId: 'trash', name: 'Lixeira', role: 'trash',
      isShared: true, accountId: 'group', accountName: 'chamados@server.tld',
    } as Mailbox;
    let client: ReturnType<typeof makeClient>;

    const exclusionsSent = () => client.advancedSearchEmails.mock.calls.map(([filter, accountId]) => [
      accountId,
      ((filter.conditions ?? []) as Record<string, unknown>[]).find(c => 'inMailboxOtherThan' in c)?.inMailboxOtherThan,
    ]);

    beforeEach(() => {
      client = makeClient();
      useAuthStore.setState({
        activeAccountId: 'login',
        getClientForAccount: ((id: string) => (id === 'login' ? client : undefined)) as never,
        getAllConnectedClients: (() => new Map([['login', client]])) as never,
      } as never);
      useMessageListTabsStore.setState(useMessageListTabsStore.getInitialState());
      useSettingsStore.setState({
        emailsPerPage: 50, messageListOrder: [], messageListOrderScope: 'inbox', emailKeywords: [],
      } as never);
      useEmailStore.setState({
        ...useEmailStore.getInitialState(),
        selectedMailbox: ownInbox.id,
        searchFilters: { ...DEFAULT_SEARCH_FILTERS },
        mailboxes: [ownInbox, ownTrash, ownJunk, groupInbox, groupTrash],
      });
    });

    it('defaults to leaving every account\'s Spam and Trash out', async () => {
      expect(useEmailStore.getState().searchMailboxId).toBe('');

      await useEmailStore.getState().searchEmails(client, 'acesso');

      expect(client.searchEmails).not.toHaveBeenCalled();
      expect(client.advancedSearchEmails.mock.calls.map(([filter, accountId]) => [accountId, filter])).toEqual([
        [undefined, { operator: 'AND', conditions: [{ text: 'acesso' }, NOT_A_NOTE, { inMailboxOtherThan: ['trash', 'junk'] }] }],
        ['group', { operator: 'AND', conditions: [{ text: 'acesso' }, NOT_A_NOTE, { inMailboxOtherThan: ['trash'] }] }],
      ]);
      expect(useEmailStore.getState().emails.map(e => e.id)).toEqual(['grp-1', 'grp-2']);
    });

    it('keeps them out of the advanced search, the next page and a push refresh', async () => {
      useEmailStore.setState({ searchQuery: 'a', searchFilters: { ...DEFAULT_SEARCH_FILTERS, from: 'sender@example.com' } });
      await useEmailStore.getState().advancedSearch(client);

      useSettingsStore.setState({ emailsPerPage: 1 } as never);
      await useEmailStore.getState().advancedSearch(client);
      await useEmailStore.getState().loadMoreEmails(client);

      await useEmailStore.getState().handleStateChange({
        '@type': 'StateChange', changed: { group: { Email: '2' } },
      }, client);

      const sent = exclusionsSent();
      expect(sent.length).toBeGreaterThanOrEqual(8);
      for (const [accountId, excluded] of sent) {
        expect(excluded).toEqual(accountId === 'group' ? ['trash'] : ['trash', 'junk']);
      }
    });

    it('searches them too under "All folders"', async () => {
      useEmailStore.getState().setSearchMailboxId(SEARCH_SCOPE_ALL_FOLDERS);

      await useEmailStore.getState().searchEmails(client, 'acesso');

      // Only the team notes are left out.
      expect(client.searchEmails).not.toHaveBeenCalled();
      expect(client.advancedSearchEmails).toHaveBeenCalledWith(textNotANote('acesso'), undefined, 50, 0, { deferSnippets: true });
      expect(client.advancedSearchEmails).toHaveBeenCalledWith(textNotANote('acesso'), 'group', 50, 0, { deferSnippets: true });

      client.advancedSearchEmails.mockClear();
      useEmailStore.setState({ searchFilters: { ...DEFAULT_SEARCH_FILTERS, from: 'sender@example.com' } });
      await useEmailStore.getState().advancedSearch(client);
      expect(exclusionsSent()).toEqual([[undefined, undefined], ['group', undefined]]);
    });

    it('goes back to the default scope when the filters are cleared', () => {
      useEmailStore.getState().setSearchMailboxId(SEARCH_SCOPE_ALL_FOLDERS);
      useEmailStore.getState().clearSearchFilters();
      expect(useEmailStore.getState().searchMailboxId).toBe('');
    });

    it('searches Spam or Trash alone while that folder is open, and all but them after leaving', async () => {
      useEmailStore.getState().selectMailbox(ownTrash.id);
      expect(useEmailStore.getState().searchMailboxId).toBe('trash');

      await useEmailStore.getState().searchEmails(client, 'fatura');
      expect(client.searchEmails).toHaveBeenCalledTimes(1);
      expect(client.searchEmails).toHaveBeenCalledWith('fatura', 'trash', undefined, 50, 0, { deferSnippets: true });

      useEmailStore.getState().selectMailbox(ownJunk.id);
      expect(useEmailStore.getState().searchMailboxId).toBe('junk');

      useEmailStore.getState().selectMailbox(ownInbox.id);
      expect(useEmailStore.getState().searchMailboxId).toBe('');
    });

    it('searches an open group Trash in the group account', async () => {
      useEmailStore.getState().selectMailbox(groupTrash.id);

      await useEmailStore.getState().searchEmails(client, 'acesso');

      expect(client.searchEmails).toHaveBeenCalledTimes(1);
      expect(client.searchEmails).toHaveBeenCalledWith('acesso', 'trash', 'group', 50, 0, { deferSnippets: true });
    });

    it('keeps a scope the user picked when entering or leaving Spam and Trash', () => {
      const { selectMailbox, setSearchMailboxId } = useEmailStore.getState();

      setSearchMailboxId(SEARCH_SCOPE_ALL_FOLDERS);
      selectMailbox(ownTrash.id);
      expect(useEmailStore.getState().searchMailboxId).toBe(SEARCH_SCOPE_ALL_FOLDERS);
      selectMailbox(ownInbox.id);
      expect(useEmailStore.getState().searchMailboxId).toBe(SEARCH_SCOPE_ALL_FOLDERS);

      setSearchMailboxId(groupInbox.id);
      selectMailbox(ownJunk.id);
      expect(useEmailStore.getState().searchMailboxId).toBe(groupInbox.id);

      // "All folders except Spam and Trash" picked while inside Trash stays too.
      selectMailbox(ownTrash.id);
      setSearchMailboxId('');
      selectMailbox(ownInbox.id);
      expect(useEmailStore.getState().searchMailboxId).toBe('');
    });

    it('resets to the open folder\'s default when the filters are cleared', () => {
      useEmailStore.getState().selectMailbox(ownTrash.id);
      useEmailStore.getState().setSearchMailboxId(SEARCH_SCOPE_ALL_FOLDERS);

      useEmailStore.getState().clearSearchFilters();

      expect(useEmailStore.getState().searchMailboxId).toBe('trash');
    });

    it('scopes to another account\'s Spam by that account\'s own folder list', () => {
      useEmailStore.setState({
        accountMailboxes: {
          'account-b': [
            { id: 'b-junk', name: 'Spam', role: 'junk', isShared: false } as Mailbox,
            // Same id as the primary account's Trash, but an ordinary folder here.
            { id: 'trash', name: 'Old', role: null, isShared: false } as unknown as Mailbox,
          ],
        },
      });

      useEmailStore.getState().selectAccountMailbox('account-b', 'b-junk');
      expect(useEmailStore.getState().searchMailboxId).toBe('b-junk');

      useEmailStore.getState().selectAccountMailbox('account-b', 'trash');
      expect(useEmailStore.getState().searchMailboxId).toBe('');
    });
  });
});

describe('search hit account', () => {
  beforeAll(freshStores);

  // #923: with an unscoped ("All folders") search active while a shared folder
  // is selected, the hit belongs to the primary account. Deriving the owner
  // from the selected shared folder made getEmail() look in the wrong account.

  const mailboxes = [
    { id: 'inbox', name: 'Inbox', role: 'inbox', isShared: false },
    { id: 'owner-x:x-inbox', name: 'Shared Inbox', role: 'inbox', isShared: true, accountId: 'owner-x' },
  ] as unknown as Mailbox[];

  describe('resolveUnstampedEmailAccountId (#923)', () => {
    it.each(['', SEARCH_SCOPE_ALL_FOLDERS])('uses the primary account for an unscoped search (%j) even with a shared folder selected', (scope) => {
      expect(
        resolveUnstampedEmailAccountId({
          mailboxes,
          selectedMailbox: 'owner-x:x-inbox',
          searchActive: true,
          searchMailboxId: scope,
        }),
      ).toBeUndefined();
    });

    it('keeps the shared owner when browsing the shared folder without a search', () => {
      expect(
        resolveUnstampedEmailAccountId({
          mailboxes,
          selectedMailbox: 'owner-x:x-inbox',
          searchActive: false,
          searchMailboxId: '',
        }),
      ).toBe('owner-x');
    });

    it('keeps the shared owner for a search scoped to the shared folder', () => {
      expect(
        resolveUnstampedEmailAccountId({
          mailboxes,
          selectedMailbox: 'owner-x:x-inbox',
          searchActive: true,
          searchMailboxId: 'owner-x:x-inbox',
        }),
      ).toBe('owner-x');
    });

    it('is undefined for an own folder', () => {
      expect(
        resolveUnstampedEmailAccountId({ mailboxes, selectedMailbox: 'inbox', searchActive: false, searchMailboxId: '' }),
      ).toBeUndefined();
    });
  });
});

describe('search in tag view', () => {
  beforeAll(freshStores);

  // Selecting a tag does not clear an active search (`handleTagSelect` leaves
  // searchQuery/searchFilters alone, and `selectKeyword` leaves selectedMailbox),
  // so a tag view and a search can be active together. The paths disagreed about
  // which one wins: fetchEmails and refreshCurrentMailbox tested `selectedKeyword`
  // first (tag fan-out, query dropped), while searchEmails / advancedSearch /
  // loadMoreEmails tested the search first (all-folders fan-out, tag dropped).
  // A push-triggered refresh therefore silently replaced a search result list
  // with the whole tag, and page 2 appended rows the tag did not contain.
  //
  // A search inside a tag view now NARROWS the tag everywhere.

  const ownInbox = { id: 'inbox', name: 'Inbox', role: 'inbox', isShared: false } as Mailbox;
  const groupInbox = {
    id: 'group:inbox', originalId: 'inbox', name: 'Team', role: 'inbox',
    isShared: true, accountId: 'group', accountName: 'team@example.org',
  } as Mailbox;

  function email(id: string, mailbox: string, receivedAt: string, subject: string): Email {
    return {
      id, threadId: `thread-${id}`, mailboxIds: { [mailbox]: true },
      keywords: { $seen: true, '$label:red': true },
      subject, preview: subject, receivedAt,
      from: [{ email: 'sender@example.com' }], to: [], size: 1, hasAttachment: false,
    } as Email;
  }

  const tagged: Record<string, Email[]> = {
    me: [email('own-1', 'inbox', '2026-09-14T00:00:00Z', 'invoice red')],
    group: [email('grp-1', 'group:inbox', '2026-09-13T00:00:00Z', 'invoice team')],
  };

  function makeClient() {
    // getEmails is the tag-view call: (mailboxId, accountId, limit, position,
    // hasKeyword, pinnedFirst, extraFilter, order).
    const getEmails = vi.fn<IJMAPClient['getEmails']>(async (
      _mailboxId?: string, accountId?: string, limit = 50, position = 0,
      hasKeyword?: string, _pinnedFirst?: boolean, extraFilter?: Record<string, unknown>,
    ) => {
      let rows = hasKeyword ? (tagged[accountId ?? 'me'] ?? []) : [];
      if (extraFilter) {
        // Match either a free-text condition or a `subject` field filter.
        const blob = JSON.stringify(extraFilter);
        const term = (blob.match(/"text":"([^"*]+)/) ?? blob.match(/"subject":"([^"*]+)/))?.[1] ?? '';
        if (term) rows = rows.filter(r => (r.subject ?? '').includes(term));
      }
      return {
        emails: rows.slice(position, position + limit),
        total: rows.length,
        hasMore: position + limit < rows.length,
      };
    });
    return makeClientDouble({
      getEmails,
      searchEmails: vi.fn(async () => ({ emails: [], total: 0, hasMore: false })),
      advancedSearchEmails: vi.fn(async () => ({ emails: [], total: 0, hasMore: false })),
      getSomeEmails: vi.fn(async () => []),
      getThreads: vi.fn(async () => []),
      getAccountId: () => 'me',
    }) as unknown as IJMAPClient & { getEmails: typeof getEmails };
  }

  /** The `extraFilter` of every tag-view getEmails call. */
  const filtersOf = (c: ReturnType<typeof makeClient>) =>
    c.getEmails.mock.calls.filter(args => !!args[4]).map(args => args[6]);

  describe('searching inside a tag view narrows the tag', () => {
    let client: ReturnType<typeof makeClient>;

    beforeEach(() => {
      client = makeClient();
      useAuthStore.setState({
        activeAccountId: 'login',
        getClientForAccount: ((id: string) => (id === 'login' ? client : undefined)) as never,
        getAllConnectedClients: (() => new Map([['login', client]])) as never,
      } as never);
      useMessageListTabsStore.setState(useMessageListTabsStore.getInitialState());
      useSettingsStore.setState({
        emailsPerPage: 50, messageListOrder: [], messageListOrderScope: 'inbox', emailKeywords: [],
      } as never);
      useEmailStore.setState({
        ...useEmailStore.getInitialState(),
        selectedMailbox: ownInbox.id,
        selectedKeyword: 'red',
        searchMailboxId: '',
        searchFilters: { ...DEFAULT_SEARCH_FILTERS },
        mailboxes: [ownInbox, groupInbox],
      });
    });

    it('keeps the keyword and applies the query, instead of searching all folders', async () => {
      await useEmailStore.getState().searchEmails(client, 'team');

      expect(useEmailStore.getState().emails.map(e => e.id)).toEqual(['grp-1']);
      // The tag fan-out ran (one keyword query per account), not a folder search.
      expect(client.searchEmails).not.toHaveBeenCalled();
      expect(client.getEmails).toHaveBeenCalled();
      for (const f of filtersOf(client)) expect(JSON.stringify(f)).toContain('team');
    });

    it('carries the query into a field-filter search too', async () => {
      useEmailStore.setState({
        searchQuery: '',
        searchFilters: { ...DEFAULT_SEARCH_FILTERS, subject: 'team' },
      });
      await useEmailStore.getState().advancedSearch(client);

      expect(useEmailStore.getState().emails.map(e => e.id)).toEqual(['grp-1']);
      expect(client.advancedSearchEmails).not.toHaveBeenCalled();
    });

    it('carries the query into a refresh, so a push does not widen the list', async () => {
      useEmailStore.setState({ searchQuery: 'team' });
      await useEmailStore.getState().refreshCurrentMailbox(client);

      expect(useEmailStore.getState().emails.map(e => e.id)).toEqual(['grp-1']);
      const applied = filtersOf(client);
      expect(applied.length).toBeGreaterThan(0);
      for (const f of applied) expect(JSON.stringify(f)).toContain('team');
    });

    it('still lists the whole tag when no search is active', async () => {
      await useEmailStore.getState().refreshCurrentMailbox(client);

      expect(useEmailStore.getState().emails.map(e => e.id).sort()).toEqual(['grp-1', 'own-1']);
      // Only the team notes are left out.
      for (const f of filtersOf(client)) expect(f).toEqual({ notKeyword: '$bulwark-note' });
    });

    it('sends quoted phrases and prefixes as conditions of their own on every tag-view path', async () => {
      const expected = { operator: 'AND', conditions: [{ text: '"invoice team"' }, { text: 'inv*' }, { notKeyword: '$bulwark-note' }] };
      const steps: Array<() => Promise<void>> = [
        () => useEmailStore.getState().searchEmails(client, '"invoice team" inv*'),
        () => useEmailStore.getState().fetchEmails(client, ownInbox.id),
        () => useEmailStore.getState().refreshCurrentMailbox(client),
        async () => {
          useEmailStore.setState({ hasMoreEmails: true, isLoadingMore: false });
          await useEmailStore.getState().loadMoreEmails(client);
        },
      ];
      for (const step of steps) {
        client.getEmails.mockClear();
        await step();
        const applied = filtersOf(client);
        expect(applied.length).toBeGreaterThan(0);
        for (const f of applied) expect(f).toEqual(expected);
      }
    });
  });
});

describe('search loading', () => {
  beforeAll(freshStores);

  // Starting a search keeps the rows on screen (dimmed by the loading state)
  // instead of blanking the list, and writes that loading state only after the
  // request has left, so the click's render pass does not hold the request back.

  const row = (id: string): Email => ({
    id, threadId: `t-${id}`, mailboxIds: { inbox: true }, keywords: {}, subject: id,
    receivedAt: '2026-10-01T00:00:00Z', from: [], to: [], preview: '', size: 1, hasAttachment: false,
  } as Email);

  const nextTask = () => new Promise((resolve) => setTimeout(resolve, 0));

  describe('starting a search', () => {
    let answer: (result: SearchEmailsResult) => void;
    let client: IJMAPClient;
    const folderRows = [row('old-1'), row('old-2')];

    beforeEach(() => {
      client = {
        searchEmails: vi.fn(() => new Promise<SearchEmailsResult>((resolve) => { answer = resolve; })),
        advancedSearchEmails: vi.fn(),
        getSomeEmails: vi.fn().mockResolvedValue([]),
        getAccountId: () => 'me',
      } as unknown as IJMAPClient;
      useAuthStore.setState({
        activeAccountId: 'account-a',
        getClientForAccount: (id: string) => (id === 'account-a' ? client : undefined) as never,
      } as never);
      useSettingsStore.setState({ emailsPerPage: 50 } as never);
      useEmailStore.setState({
        isUnifiedView: false, unifiedRole: null, crossView: null, viewingAccountId: null, selectedKeyword: null,
        selectedMailbox: 'inbox', searchMailboxId: 'inbox',
        searchQuery: '', searchFilters: { ...DEFAULT_SEARCH_FILTERS }, searchAbortController: null,
        emails: folderRows, isLoading: false,
        mailboxes: [{ id: 'inbox', name: 'Inbox', role: 'inbox', totalEmails: 2, unreadEmails: 0 } as Mailbox],
        accountMailboxes: {},
      });
    });

    it('sends the request before anything the list renders from changes', async () => {
      const done = useEmailStore.getState().searchEmails(client, 'invoice');

      expect(client.searchEmails).toHaveBeenCalledTimes(1);
      expect(useEmailStore.getState()).toMatchObject({ emails: folderRows, isLoading: false, searchQuery: '' });

      await nextTask();
      // Loading now, over the old rows rather than an empty list.
      expect(useEmailStore.getState()).toMatchObject({ emails: folderRows, isLoading: true, searchQuery: 'invoice' });

      answer({ emails: [row('hit')], hasMore: false, total: 1 });
      await done;
      expect(useEmailStore.getState().emails.map((e) => e.id)).toEqual(['hit']);
      expect(useEmailStore.getState()).toMatchObject({ isLoading: false, searchQuery: 'invoice' });
    });

    it('records the query when the answer lands before the deferred loading write', async () => {
      const done = useEmailStore.getState().searchEmails(client, 'invoice');
      answer({ emails: [row('hit')], hasMore: false, total: 1 });
      await done;

      expect(useEmailStore.getState()).toMatchObject({ searchQuery: 'invoice', isLoading: false });
      await nextTask();
      // The late loading write sees a finished search and stays out.
      expect(useEmailStore.getState().isLoading).toBe(false);
    });
  });
});

describe('search race', () => {
  beforeAll(freshStores);

  // Quick search fired an unguarded request per keystroke: no AbortController and
  // no staleness check, so whichever response landed LAST won regardless of which
  // query it belonged to. advancedSearch already guarded every write with
  // `controller.signal.aborted`; searchEmails did not.
  //
  // The visible symptom is nasty because it looks like a server bug: type an
  // address slowly and a short-prefix response arrives after the full-query one
  // and repaints the list, so the box and the results disagree. Retype the same
  // string in one go and you get the (correct) empty result, which reads as "the
  // same search works sometimes and not others".

  function makeMailbox(overrides: Partial<Mailbox> = {}): Mailbox {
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

  function makeEmail(id: string): Email {
    return { id, subject: id, receivedAt: '2026-01-01T00:00:00Z', mailboxIds: { inbox: true } } as unknown as Email;
  }

  describe('quick search staleness', () => {
    let client: IJMAPClient;
    type Pending = {
      resolve: (value: { emails: Email[]; hasMore: boolean; total: number }) => void;
      reject: (reason: unknown) => void;
    };
    let pending: Pending[];

    beforeEach(() => {
      pending = [];

      client = makeClientDouble({
        // Hand back a promise per call that the test settles by hand, so the
        // responses can be made to arrive out of order. Quick search goes through
        // the filtered search, which leaves the team notes out.
        searchEmails: vi.fn().mockResolvedValue({ emails: [], hasMore: false, total: 0 }),
        advancedSearchEmails: vi.fn().mockImplementation(
          () => new Promise((resolve, reject) => { pending.push({ resolve, reject }); })
        ),
        getSomeEmails: vi.fn().mockResolvedValue([]),
        getAccountId: () => 'me',
      }) as unknown as IJMAPClient;

      useAuthStore.setState({
        activeAccountId: 'account-a',
        getClientForAccount: (id: string) => (id === 'account-a' ? client : undefined) as never,
      } as never);

      useSettingsStore.setState({ emailsPerPage: 50 } as never);

      useEmailStore.setState({
        isUnifiedView: false,
        unifiedRole: null,
        crossView: null,
        viewingAccountId: null,
        selectedMailbox: 'inbox',
        searchMailboxId: '',
        searchQuery: '',
        searchFilters: { ...DEFAULT_SEARCH_FILTERS },
        searchAbortController: null,
        emails: [],
        mailboxes: [makeMailbox({ id: 'inbox', role: 'inbox' })],
        accountMailboxes: {},
      });
    });

    it('discards a slow response once a newer query has been started', async () => {
      // Keystroke 1 goes out and stalls.
      const first = useEmailStore.getState().searchEmails(client, 'qeti');
      // Keystroke 2 goes out before the first came back.
      const second = useEmailStore.getState().searchEmails(client, 'qeti@smartchoice.ge');

      expect(client.advancedSearchEmails).toHaveBeenCalledTimes(2);

      // The newer query legitimately matches nothing.
      pending[1].resolve({ emails: [], hasMore: false, total: 0 });
      await second;

      // The older, broader query now answers late with hits.
      pending[0].resolve({ emails: [makeEmail('stale-1'), makeEmail('stale-2')], hasMore: false, total: 2 });
      await first;

      const state = useEmailStore.getState();
      expect(state.searchQuery).toBe('qeti@smartchoice.ge');
      // Without the guard the late response repaints the list and the user sees
      // two results for a query that matched none.
      expect(state.emails).toEqual([]);
      expect(state.totalEmails).toBe(0);
    });

    it('aborts the in-flight request when a new search starts', async () => {
      const first = useEmailStore.getState().searchEmails(client, 'qeti');
      const controllerForFirst = useEmailStore.getState().searchAbortController;
      expect(controllerForFirst?.signal.aborted).toBe(false);

      const second = useEmailStore.getState().searchEmails(client, 'qeti@smartchoice.ge');
      expect(controllerForFirst?.signal.aborted).toBe(true);

      pending.forEach(p => p.resolve({ emails: [], hasMore: false, total: 0 }));
      await Promise.all([first, second]);
    });

    it('does not let a stale failure wipe the current results', async () => {
      const first = useEmailStore.getState().searchEmails(client, 'qeti');
      const second = useEmailStore.getState().searchEmails(client, 'qeti@smartchoice.ge');

      pending[1].resolve({ emails: [makeEmail('good-1')], hasMore: false, total: 1 });
      await second;

      // The superseded request rejects after the fact.
      pending[0].reject(new Error("network blip"));
      await first;

      const state = useEmailStore.getState();
      expect(state.error).toBeNull();
      expect(state.emails.map(e => e.id)).toEqual(['good-1']);
    });
  });
});

describe('search refresh toast', () => {
  beforeAll(freshStores);

  // A refresh during a search in the Inbox can bring a row only the local store
  // found, for example once an old message's body has arrived. It isn't new mail,
  // even when it's the newest row on the page and not in the list yet.

  const inbox = { id: 'inbox', role: 'inbox', isShared: false } as Mailbox;

  function email(id: string, receivedAt: string, extra: Partial<Email> = {}): Email {
    return {
      id, threadId: `thread-${id}`, mailboxIds: { inbox: true }, keywords: {},
      subject: id, receivedAt, from: [{ email: 'sender@example.com' }], to: [],
      preview: '', size: 1, hasAttachment: false, ...extra,
    } as Email;
  }

  function client(rows: Email[]) {
    return {
      advancedSearchEmails: vi.fn(async () => ({ emails: rows, total: rows.length, hasMore: false })),
      getThreads: vi.fn(async () => []),
      getAccountId: () => 'me',
    } as unknown as IJMAPClient;
  }

  async function refreshWith(row: Email) {
    const listed = email('listed', '2026-10-01T00:00:00Z');
    useEmailStore.setState({ emails: [listed], totalEmails: 1 });
    await useEmailStore.getState().refreshCurrentMailbox(client([row, listed]));
    return useEmailStore.getState();
  }

  describe('the new-mail notification during a search', () => {
    beforeEach(() => {
      useAuthStore.setState(useAuthStore.getInitialState());
      useSettingsStore.setState({
        emailsPerPage: 25, messageListOrder: [], messageListOrderScope: 'inbox',
        notificationMutes: { accounts: [], mailboxes: {} },
      });
      useEmailStore.setState({
        ...useEmailStore.getInitialState(),
        selectedMailbox: 'inbox', mailboxes: [inbox], searchQuery: 'rechnung', searchMailboxId: 'inbox',
      });
    });

    it('stays quiet for a row only the local store found, and lists it', async () => {
      const state = await refreshWith(email('old-find', '2026-10-15T00:00:00Z', { foundLocally: true }));
      expect(state.newEmailNotification).toBeNull();
      expect(state.emails.map((row) => row.id)).toContain('old-find');
    });

    it('still notifies for a new row from the server', async () => {
      const state = await refreshWith(email('new', '2026-10-15T00:00:00Z'));
      expect(state.newEmailNotification?.id).toBe('new');
    });
  });
});

describe('search scope', () => {
  beforeAll(freshStores);

  // Regression coverage for #788: the Advanced Search folder filter used to be
  // bound straight to `selectedMailbox`, so a search started inside "Sent Items"
  // was silently narrowed to that folder and the dropdown snapped back to the
  // open folder every time the panel was reopened. The scope now lives in its own
  // `searchMailboxId` ("" = all folders), independent of the mail list.

  function makeMailbox(overrides: Partial<Mailbox> = {}): Mailbox {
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

  function makeClient() {
    return makeClientDouble({
      searchEmails: vi.fn().mockResolvedValue({ emails: [], hasMore: false, total: 0 }),
      advancedSearchEmails: vi.fn().mockResolvedValue({ emails: [], hasMore: false, total: 0 }),
      getSomeEmails: vi.fn().mockResolvedValue([]),
      getEmails: vi.fn().mockResolvedValue({ emails: [], hasMore: false, total: 0, state: 'email-state' }),
      getThreads: vi.fn().mockResolvedValue([]),
      getAccountId: () => 'me',
    }) as unknown as IJMAPClient;
  }

  describe('search folder scope (#788)', () => {
    let client: IJMAPClient;

    beforeEach(() => {
      client = makeClient();

      useAuthStore.setState({
        activeAccountId: 'account-a',
        getClientForAccount: (id: string) => (id === 'account-a' ? client : undefined) as never,
      } as never);

      useSettingsStore.setState({ emailsPerPage: 50 } as never);

      // The user is looking at Sent Items, the case from the bug report.
      useEmailStore.setState({
        isUnifiedView: false,
        unifiedRole: null,
        crossView: null,
        viewingAccountId: null,
        selectedMailbox: 'sent',
        searchMailboxId: '',
        searchQuery: '',
        searchFilters: { ...DEFAULT_SEARCH_FILTERS },
        searchAbortController: null,
        emails: [],
        mailboxes: [
          makeMailbox({ id: 'inbox', role: 'inbox' }),
          makeMailbox({ id: 'sent', name: 'Sent Items', role: 'sent' }),
          makeMailbox({ id: 'owner-x:x-inbox', originalId: 'x-inbox', name: 'Shared Inbox', role: 'inbox', isShared: true, accountId: 'owner-x' }),
        ],
        accountMailboxes: {},
      });
    });

    it('honours an explicitly chosen folder that differs from the open one', async () => {
      useEmailStore.getState().setSearchMailboxId('inbox');
      useEmailStore.setState({ searchFilters: { ...DEFAULT_SEARCH_FILTERS, from: 'bob@example.com' } });

      await useEmailStore.getState().advancedSearch(client);

      const [filter] = (client.advancedSearchEmails as ReturnType<typeof vi.fn>).mock.calls[0];
      expect(filter).toEqual({
        operator: 'AND',
        conditions: [{ from: 'bob@example.com' }, { inMailbox: 'inbox' }],
      });
    });

    it('resolves a shared folder scope to its owner account and original id', async () => {
      useEmailStore.getState().setSearchMailboxId('owner-x:x-inbox');

      await useEmailStore.getState().advancedSearch(client);

      const [filter, accountId] = (client.advancedSearchEmails as ReturnType<typeof vi.fn>).mock.calls[0];
      expect(filter).toEqual({ inMailbox: 'x-inbox' });
      expect(accountId).toBe('owner-x');
    });

    it('puts the folder next to the phrase conditions, not into an operator object', async () => {
      useEmailStore.getState().setSearchMailboxId('owner-x:x-inbox');
      useEmailStore.setState({
        searchQuery: '"annual report" 2024',
        searchFilters: { ...DEFAULT_SEARCH_FILTERS, from: 'bob@example.com' },
      });

      await useEmailStore.getState().advancedSearch(client);

      // Stalwart rejects an operator object that also carries inMailbox.
      const [filter, accountId] = (client.advancedSearchEmails as ReturnType<typeof vi.fn>).mock.calls[0];
      expect(filter).toEqual({
        operator: 'AND',
        conditions: [
          { text: '"annual report"' },
          { text: '2024' },
          { from: 'bob@example.com' },
          { inMailbox: 'x-inbox' },
        ],
      });
      expect(accountId).toBe('owner-x');
    });

    it('paginates search results under the search scope, not the open folder', async () => {
      useEmailStore.getState().setSearchMailboxId('inbox');
      useEmailStore.setState({
        searchQuery: 'invoice',
        searchFilters: { ...DEFAULT_SEARCH_FILTERS, from: 'bob@example.com' },
        hasMoreEmails: true,
        isLoadingMore: false,
        emails: [],
      });

      await useEmailStore.getState().loadMoreEmails(client);

      const [filter] = (client.advancedSearchEmails as ReturnType<typeof vi.fn>).mock.calls[0];
      expect(JSON.stringify(filter)).toContain('"inMailbox":"inbox"');
      expect(JSON.stringify(filter)).not.toContain('"inMailbox":"sent"');
    });

    // #1430: "Clear" in the filter panel re-runs the search with nothing left
    // to search for, which listed every message of the account in the folder.
    it('shows the open folder again when the filters are cleared', async () => {
      useEmailStore.setState({ searchFilters: { ...DEFAULT_SEARCH_FILTERS, from: 'bob@example.com' } });
      await useEmailStore.getState().advancedSearch(client);
      (client.advancedSearchEmails as ReturnType<typeof vi.fn>).mockClear();

      useEmailStore.getState().clearSearchFilters();
      await useEmailStore.getState().advancedSearch(client);

      expect(client.advancedSearchEmails).not.toHaveBeenCalled();
      expect(client.getEmails).toHaveBeenCalledTimes(1);
      expect((client.getEmails as ReturnType<typeof vi.fn>).mock.calls[0][0]).toBe('sent');
    });
  });

  // #1485: "Search in" set to the open folder makes a new search look only in
  // the folder that is open, without picking it in the filters first.
  describe('"Search in: the open folder" setting (#1485)', () => {
    let client: IJMAPClient;

    beforeEach(() => {
      client = makeClient();
      useAuthStore.setState({
        activeAccountId: 'account-a',
        getClientForAccount: (id: string) => (id === 'account-a' ? client : undefined) as never,
      } as never);
      useSettingsStore.setState({ emailsPerPage: 50, searchDefaultScope: 'folder' } as never);
      useEmailStore.setState({
        isUnifiedView: false,
        unifiedRole: null,
        crossView: null,
        viewingAccountId: null,
        selectedKeyword: null,
        selectedMailbox: 'inbox',
        searchMailboxId: 'inbox',
        searchScopeFollowsFolder: false,
        searchQuery: '',
        searchFilters: { ...DEFAULT_SEARCH_FILTERS },
        searchAbortController: null,
        emails: [],
        mailboxes: [
          makeMailbox({ id: 'inbox', role: 'inbox' }),
          makeMailbox({ id: 'sent', name: 'Sent Items', role: 'sent' }),
          makeMailbox({ id: 'owner-x:x-inbox', originalId: 'x-inbox', name: 'Shared Inbox', role: 'inbox', isShared: true, accountId: 'owner-x' }),
        ],
        accountMailboxes: {},
      });
    });

    afterEach(() => {
      useSettingsStore.setState({ searchDefaultScope: 'all' } as never);
    });

    it('quick search looks only in the folder that is open', async () => {
      useEmailStore.getState().selectMailbox('sent');
      expect(useEmailStore.getState().searchMailboxId).toBe('sent');

      await useEmailStore.getState().searchEmails(client, 'invoice');

      expect(client.searchEmails).toHaveBeenCalledTimes(1);
      expect(client.searchEmails).toHaveBeenCalledWith('invoice', 'sent', undefined, 50, 0, { deferSnippets: true });
    });

    it('searches a shared folder in its owner account', async () => {
      useEmailStore.getState().selectMailbox('owner-x:x-inbox');
      useEmailStore.setState({ searchFilters: { ...DEFAULT_SEARCH_FILTERS, from: 'bob@example.com' } });

      await useEmailStore.getState().advancedSearch(client);

      const calls = (client.advancedSearchEmails as ReturnType<typeof vi.fn>).mock.calls;
      expect(calls).toHaveLength(1);
      expect(calls[0][0]).toEqual({ operator: 'AND', conditions: [{ from: 'bob@example.com' }, { inMailbox: 'x-inbox' }] });
      expect(calls[0][1]).toBe('owner-x');
    });

    it('keeps a scope picked in the filters when another folder is opened', () => {
      useEmailStore.getState().setSearchMailboxId('');
      useEmailStore.getState().selectMailbox('sent');

      expect(useEmailStore.getState().searchMailboxId).toBe('');
    });

    it('clearing the filters goes back to the open folder', () => {
      useEmailStore.getState().setSearchMailboxId('*');
      useEmailStore.getState().clearSearchFilters();

      expect(useEmailStore.getState().searchMailboxId).toBe('inbox');
    });

    it('a view that is not a folder searches all folders', () => {
      useEmailStore.getState().selectMailbox('__unified_inbox');

      expect(useEmailStore.getState().searchMailboxId).toBe('');
    });

    it('changing the setting moves the open folder\'s scope with it', () => {
      useSettingsStore.setState({ searchDefaultScope: 'all' } as never);
      expect(useEmailStore.getState().searchMailboxId).toBe('');

      useSettingsStore.setState({ searchDefaultScope: 'folder' } as never);
      expect(useEmailStore.getState().searchMailboxId).toBe('inbox');

      // Then it follows the folders the user opens.
      useEmailStore.getState().selectMailbox('sent');
      expect(useEmailStore.getState().searchMailboxId).toBe('sent');
    });

    it('changing the setting leaves a scope picked in the filters alone', () => {
      useEmailStore.getState().setSearchMailboxId('sent');
      useSettingsStore.setState({ searchDefaultScope: 'all' } as never);

      expect(useEmailStore.getState().searchMailboxId).toBe('sent');
    });

    it('scopes the inbox the app opens with once the folder list arrives', async () => {
      useEmailStore.setState({ mailboxes: [], selectedMailbox: '', searchMailboxId: '' });
      const folders = [makeMailbox({ id: 'inbox', role: 'inbox' }), makeMailbox({ id: 'sent', role: 'sent' })];
      const listClient = makeClientDouble({ ...makeClient(), getAllMailboxes: vi.fn().mockResolvedValue(folders) }) as unknown as IJMAPClient;

      await useEmailStore.getState().fetchMailboxes(listClient);

      expect(useEmailStore.getState().selectedMailbox).toBe('inbox');
      expect(useEmailStore.getState().searchMailboxId).toBe('inbox');
    });

    it('scopes a folder opened before the folder list arrived', async () => {
      useEmailStore.setState({ mailboxes: [], selectedMailbox: '', searchMailboxId: '' });
      useEmailStore.getState().selectMailbox('sent');
      const folders = [makeMailbox({ id: 'inbox', role: 'inbox' }), makeMailbox({ id: 'sent', role: 'sent' })];
      const listClient = makeClientDouble({ ...makeClient(), getAllMailboxes: vi.fn().mockResolvedValue(folders) }) as unknown as IJMAPClient;

      await useEmailStore.getState().fetchMailboxes(listClient);

      expect(useEmailStore.getState().selectedMailbox).toBe('sent');
      expect(useEmailStore.getState().searchMailboxId).toBe('sent');
    });
  });

  describe('unread badge scope', () => {
    let client: IJMAPClient;

    beforeEach(() => {
      client = makeClient();
      useAuthStore.setState({
        activeAccountId: 'account-a',
        getClientForAccount: (id: string) => (id === 'account-a' ? client : undefined) as never,
      } as never);
      useSettingsStore.setState({ emailsPerPage: 50 } as never);
      useEmailStore.setState({
        isUnifiedView: false,
        unifiedRole: null,
        crossView: null,
        viewingAccountId: null,
        selectedKeyword: null,
        selectedMailbox: 'sent',
        searchMailboxId: '',
        searchScopeFollowsFolder: false,
        searchQuery: '',
        searchFilters: { ...DEFAULT_SEARCH_FILTERS },
        searchAbortController: null,
        emails: [],
        mailboxes: [
          makeMailbox({ id: 'inbox', role: 'inbox' }),
          makeMailbox({ id: 'sent', name: 'Sent Items', role: 'sent' }),
          makeMailbox({ id: 'owner-x:x-inbox', originalId: 'x-inbox', name: 'Shared Inbox', role: 'inbox', isShared: true, accountId: 'owner-x' }),
        ],
        accountMailboxes: {},
      });
    });

    // What a click on a folder's unread count used to do with the store. The
    // count is plain text now (usability test 2026-11-04, mail-8); the store
    // keeps the folder-following scope.
    async function clickUnreadBadge(mailboxId: string) {
      const store = useEmailStore.getState();
      store.selectMailbox(mailboxId);
      store.clearSearchFilters();
      store.scopeSearchToOpenFolder();
      store.setSearchFilters({ isUnread: true });
      await useEmailStore.getState().advancedSearch(client);
    }

    const searchCalls = () => (client.advancedSearchEmails as ReturnType<typeof vi.fn>).mock.calls;

    it('lists the unread mail of that folder, not of every folder and account', async () => {
      await clickUnreadBadge('inbox');

      expect(searchCalls()).toHaveLength(1);
      const [filter, accountId] = searchCalls()[0];
      expect(filter).toEqual({
        operator: 'AND',
        conditions: [{ notKeyword: '$seen' }, { inMailbox: 'inbox' }],
      });
      expect(accountId).toBeUndefined();
    });

    it('lists a shared folder in its owner account', async () => {
      await clickUnreadBadge('owner-x:x-inbox');

      expect(searchCalls()).toHaveLength(1);
      const [filter, accountId] = searchCalls()[0];
      expect(JSON.stringify(filter)).toContain('"inMailbox":"x-inbox"');
      expect(accountId).toBe('owner-x');
    });

    it('moves to the next folder the user opens instead of listing the old one there', async () => {
      await clickUnreadBadge('inbox');
      useEmailStore.getState().selectMailbox('sent');

      expect(useEmailStore.getState().searchMailboxId).toBe('sent');

      await useEmailStore.getState().advancedSearch(client);
      const [filter] = searchCalls()[1];
      expect(JSON.stringify(filter)).toContain('"inMailbox":"sent"');
      expect(JSON.stringify(filter)).not.toContain('"inMailbox":"inbox"');
    });

    it('stops following once the user picks a scope', async () => {
      await clickUnreadBadge('inbox');
      useEmailStore.getState().setSearchMailboxId('owner-x:x-inbox');
      useEmailStore.getState().selectMailbox('sent');

      expect(useEmailStore.getState().searchMailboxId).toBe('owner-x:x-inbox');
    });

    // mail-8: the scope stayed on Inbox and a later search for mail in
    // Archive found nothing.
    it('drops the following scope when a new search is typed', async () => {
      await clickUnreadBadge('inbox');
      useEmailStore.getState().setSearchQuery('O');
      useEmailStore.getState().setSearchQuery('Old conversation');

      expect(useEmailStore.getState().searchMailboxId).toBe('');
      expect(useEmailStore.getState().searchScopeFollowsFolder).toBe(false);
    });

    it('keeps a scope picked in the filter panel when a new search is typed', () => {
      useEmailStore.getState().setSearchMailboxId('inbox');
      useEmailStore.getState().setSearchQuery('Old conversation');

      expect(useEmailStore.getState().searchMailboxId).toBe('inbox');
    });

    it('stops following once the filters are cleared', async () => {
      await clickUnreadBadge('inbox');
      useEmailStore.getState().clearSearchFilters();
      useEmailStore.getState().selectMailbox('sent');

      expect(useEmailStore.getState().searchMailboxId).toBe('');
    });
  });
});

describe('search snippets', () => {
  beforeAll(freshStores);

  // An interactive search lists its hits as soon as Email/query + Email/get
  // answer; the SearchSnippet/get highlighting follows in a request of its own
  // and is applied to the rows already on screen.

  const hit = (id: string): Email => ({
    id, threadId: `t-${id}`, mailboxIds: { inbox: true }, keywords: {}, subject: `Subject ${id}`,
    receivedAt: '2026-10-01T00:00:00Z', from: [], to: [], preview: '', size: 1, hasAttachment: false,
  } as Email);

  function deferred<T>() {
    let resolve!: (value: T) => void;
    const promise = new Promise<T>((r) => { resolve = r; });
    return { promise, resolve };
  }

  describe('interactive search with deferred snippets', () => {
    let client: IJMAPClient;
    let snippets: ReturnType<typeof deferred<SearchSnippetResult[] | undefined>>;

    beforeEach(() => {
      snippets = deferred();
      client = {
        searchEmails: vi.fn(async () => ({ emails: [hit('e1'), hit('e2')], hasMore: false, total: 2, snippets: snippets.promise })),
        advancedSearchEmails: vi.fn(),
        getSomeEmails: vi.fn().mockResolvedValue([]),
        getAccountId: () => 'me',
      } as unknown as IJMAPClient;
      useAuthStore.setState({
        activeAccountId: 'account-a',
        getClientForAccount: (id: string) => (id === 'account-a' ? client : undefined) as never,
      } as never);
      useSettingsStore.setState({ emailsPerPage: 50 } as never);
      useEmailStore.setState({
        isUnifiedView: false, unifiedRole: null, crossView: null, viewingAccountId: null, selectedKeyword: null,
        selectedMailbox: 'inbox',
        // Scoped to one folder: a single searchEmails call on the client.
        searchMailboxId: 'inbox',
        searchQuery: '', searchFilters: { ...DEFAULT_SEARCH_FILTERS }, searchAbortController: null, emails: [],
        mailboxes: [{ id: 'inbox', name: 'Inbox', role: 'inbox', totalEmails: 2, unreadEmails: 0 } as Mailbox],
        accountMailboxes: {},
      });
    });

    it('lists the results before the snippets arrive and highlights them after', async () => {
      await useEmailStore.getState().searchEmails(client, 'subject');

      expect(client.searchEmails).toHaveBeenCalledWith('subject', 'inbox', undefined, 50, 0, { deferSnippets: true });
      const listed = useEmailStore.getState().emails;
      expect(listed.map((e) => e.id)).toEqual(['e1', 'e2']);
      expect(listed[0].searchSnippet).toBeUndefined();

      snippets.resolve([{ emailId: 'e2', subject: '<mark>Subject</mark> e2', preview: null }]);
      await vi.waitFor(() => expect(useEmailStore.getState().emails[1].searchSnippet).toBeDefined());
      const highlighted = useEmailStore.getState().emails;
      expect(highlighted[1].searchSnippet).toEqual({ subject: '<mark>Subject</mark> e2', preview: null });
      // The row without a snippet keeps its object, so it does not re-render.
      expect(highlighted[0]).toBe(listed[0]);
    });

    it('drops the snippets when the search was left before they arrived', async () => {
      await useEmailStore.getState().searchEmails(client, 'subject');
      useEmailStore.setState({ searchQuery: '' });

      snippets.resolve([{ emailId: 'e1', subject: '<mark>Subject</mark> e1', preview: null }]);
      await snippets.promise;
      await new Promise((r) => setTimeout(r, 0));

      expect(useEmailStore.getState().emails.every((e) => e.searchSnippet === undefined)).toBe(true);
    });
  });
});
