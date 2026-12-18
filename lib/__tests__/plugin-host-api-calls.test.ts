// What a plugin's frame asks the host for through dispatchApiCall: the
// search, the team APIs, the slots it offers, uploads, storage and its
// sync, and what goes when a plugin is removed.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { InstalledPlugin } from '../plugin-types';
import type { IJMAPClient } from '../jmap/client-interface';
import type { Email, Mailbox } from '../jmap/types';
import { useAuthStore } from '@/stores/auth-store';
import { useEmailStore } from '@/stores/email-store';
import { usePolicyStore } from '@/stores/policy-store';
import { useAccountStore } from '@/stores/account-store';
import { useSettingsStore } from '@/stores/settings-store';
import { DEFAULT_SEARCH_FILTERS, buildJMAPFilter, isFilterEmpty, isPluginMessageList } from '../jmap/search-utils';
import { onUploadProgress } from '../upload-progress';

vi.mock('@/stores/toast-store', () => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() },
}));

import { dispatchApiCall } from '../plugin-sandbox/host-api';
import { resetPluginRateLimits } from '../plugin-sandbox/host-api-input';
import { resetConfirmedGroups } from '../plugin-sandbox/account-kind';
import { pluginDeclaresNetwork } from '../outgoing-hosts';
import { actionApplies, checkActions } from '../plugin-sandbox/actions';
import {
  activeListFilterCondition, clearPluginListFilters, listFilterRevision, listFilters, resetListFilters,
  setListFilterActive,
} from '../plugin-sandbox/list-filters';
import { register, deregister, offersForSlot, subscribe } from '../plugin-sandbox/registry';
import { forgetHostKeysOf } from '../plugin-sandbox/host-keys';
import { offersNow } from '../plugin-sandbox/slot-narrowing';
import { clearPluginStorageForAccount, pluginStoragePrefix } from '../plugin-sandbox/storage-scope';
import { appLifecycleHooks, UNINSTALL_HOOK_BUDGET_MS } from '../plugin-hooks';
import { runUninstallHook } from '../plugin-sandbox/loader';
import { exportPluginSync, forgetSyncedPlugin, importPluginSync, setPluginSyncAccount } from '../plugin-sandbox/synced-prefs';
import { pluginSyncKey } from '../plugin-sync';
import { generateAccountId } from '../account-utils';

describe('api.search.run and search.clear', () => {
  function plugin(overrides: Partial<InstalledPlugin> = {}): InstalledPlugin {
    return {
      id: 'related',
      name: 'Related mail',
      version: '1.0.0',
      author: 'test',
      description: '',
      type: 'hook',
      permissions: ['email:read'],
      grantedPermissions: ['email:read'],
      entrypoint: 'index.js',
      enabled: true,
      status: 'running',
      settings: {},
      ...overrides,
    };
  }

  const inbox = {
    id: 'mb-inbox', name: 'Inbox', role: 'inbox', sortOrder: 0,
    totalEmails: 0, unreadEmails: 0, totalThreads: 0, unreadThreads: 0,
  } as unknown as Mailbox;

  const QUERY = {
    operator: 'AND',
    conditions: [
      { from: 'alice@example.com' },
      { header: ['List-Id'] },
      { notKeyword: '$seen' },
    ],
  };

  let advancedSearchEmails: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    advancedSearchEmails = vi.fn(async () => ({
      emails: [{ id: 'e1', threadId: 't1', mailboxIds: { 'mb-inbox': true }, keywords: {} }],
      hasMore: false,
      total: 1,
    }));
    const client = { advancedSearchEmails } as unknown as IJMAPClient;
    useAuthStore.setState({ client });
    useEmailStore.setState({
      mailboxes: [inbox],
      selectedMailbox: 'mb-inbox',
      // A folder picked in the search panel: the search stays in it.
      searchMailboxId: 'mb-inbox',
      searchQuery: 'typed text',
      searchFilters: { ...DEFAULT_SEARCH_FILTERS, subject: 'old' },
      emails: [],
    });
  });

  afterEach(() => {
    useAuthStore.setState({ client: null });
    useEmailStore.setState({
      searchQuery: '',
      searchFilters: { ...DEFAULT_SEARCH_FILTERS },
      searchMailboxId: '',
      emails: [],
      mailboxes: [],
    });
  });

  describe('api.search.run (#1024)', () => {
    it('needs email:read', async () => {
      await expect(dispatchApiCall(plugin({ permissions: [], grantedPermissions: [] }), 'search.run', [QUERY]))
        .rejects.toThrow(/lacks permission "email:read"/);
    });

    it('runs the filter as the list search, replacing the user search', async () => {
      await dispatchApiCall(plugin(), 'search.run', [QUERY]);

      expect(advancedSearchEmails).toHaveBeenCalledTimes(1);
      expect(advancedSearchEmails.mock.calls[0][0]).toEqual({
        operator: 'AND',
        conditions: [QUERY, { inMailbox: 'mb-inbox' }],
      });

      const state = useEmailStore.getState();
      expect(state.searchQuery).toBe('');
      expect(state.searchFilters.subject).toBe('');
      expect(state.searchFilters.pluginFilter).toEqual({ pluginId: 'related', label: 'Related mail', filter: QUERY });
      expect(state.emails.map((e) => e.id)).toEqual(['e1']);
    });

    it('uses the label the plugin passes for the chip', async () => {
      await dispatchApiCall(plugin(), 'search.run', [QUERY, { label: '  From Alice  ' }]);
      expect(useEmailStore.getState().searchFilters.pluginFilter?.label).toBe('From Alice');
    });

    it('stores a plain copy, so later changes to the object do not reach the request', async () => {
      const query = { from: 'alice@example.com' };
      await dispatchApiCall(plugin(), 'search.run', [query]);
      query.from = 'mallory@example.com';
      expect(useEmailStore.getState().searchFilters.pluginFilter?.filter).toEqual({ from: 'alice@example.com' });
    });

    it.each([
      ['an array', [[{ from: 'a' }]], /must be a JMAP filter object/],
      ['a string', ['from:alice'], /must be a JMAP filter object/],
      ['an empty filter', [{}], /must not be empty/],
      ['an oversized filter', [{ text: 'x'.repeat(17 * 1024) }], /exceeds/],
      ['a non-string label', [{ from: 'a' }, { label: 5 }], /label must be a string/],
    ])('rejects %s without touching the search', async (_name, args, error) => {
      await expect(dispatchApiCall(plugin(), 'search.run', args)).rejects.toThrow(error);
      expect(advancedSearchEmails).not.toHaveBeenCalled();
      expect(useEmailStore.getState().searchQuery).toBe('typed text');
    });
  });

  describe('api.search.clear', () => {
    const own = { pluginId: 'related', label: 'Related mail', filter: { from: 'alice@example.com' } };

    it('needs email:read', async () => {
      await expect(dispatchApiCall(plugin({ permissions: [], grantedPermissions: [] }), 'search.clear', []))
        .rejects.toThrow(/lacks permission "email:read"/);
    });

    it("ends the plugin's own search as clearing the chips does", async () => {
      useEmailStore.setState({ searchQuery: '', searchFilters: { ...DEFAULT_SEARCH_FILTERS, pluginFilter: own } });

      const { fetchEmails } = useEmailStore.getState();
      const loadFolder = vi.fn(async () => {});
      useEmailStore.setState({ fetchEmails: loadFolder });
      try {
        await expect(dispatchApiCall(plugin(), 'search.clear', [])).resolves.toBe(true);
      } finally {
        useEmailStore.setState({ fetchEmails });
      }

      expect(isFilterEmpty(useEmailStore.getState().searchFilters)).toBe(true);
      // Nothing left to search for: the open folder's list again (#1430).
      expect(advancedSearchEmails).not.toHaveBeenCalled();
      expect(loadFolder).toHaveBeenCalledTimes(1);
    });

    it('keeps filters the user added on top and searches again with them', async () => {
      useEmailStore.setState({ searchQuery: '', searchFilters: { ...DEFAULT_SEARCH_FILTERS, pluginFilter: own, hasAttachment: true } });
      await expect(dispatchApiCall(plugin(), 'search.clear', [])).resolves.toBe(true);
      const { searchFilters } = useEmailStore.getState();
      expect(searchFilters.pluginFilter).toBeNull();
      expect(searchFilters.hasAttachment).toBe(true);
      expect(advancedSearchEmails).toHaveBeenCalledTimes(1);
    });

    it('leaves a search the user typed', async () => {
      await expect(dispatchApiCall(plugin(), 'search.clear', [])).resolves.toBe(false);
      const state = useEmailStore.getState();
      expect(state.searchQuery).toBe('typed text');
      expect(state.searchFilters.subject).toBe('old');
      expect(advancedSearchEmails).not.toHaveBeenCalled();
    });

    it("leaves another plugin's search", async () => {
      const other = { ...own, pluginId: 'other' };
      useEmailStore.setState({ searchQuery: '', searchFilters: { ...DEFAULT_SEARCH_FILTERS, pluginFilter: other } });
      await expect(dispatchApiCall(plugin(), 'search.clear', [])).resolves.toBe(false);
      expect(useEmailStore.getState().searchFilters.pluginFilter).toEqual(other);
      expect(advancedSearchEmails).not.toHaveBeenCalled();
    });

    it('ends a search the plugin ran with search.run', async () => {
      await dispatchApiCall(plugin(), 'search.run', [QUERY]);
      await expect(dispatchApiCall(plugin(), 'search.clear', [])).resolves.toBe(true);
      expect(isFilterEmpty(useEmailStore.getState().searchFilters)).toBe(true);
    });
  });

  describe('plugin filter in SearchFilters', () => {
    const pluginFilter = { pluginId: 'related', label: 'Related', filter: { from: 'alice@example.com' } };

    it('counts as an active search and is ANDed with the other fields', () => {
      const filters = { ...DEFAULT_SEARCH_FILTERS, isUnread: true, pluginFilter };
      expect(isFilterEmpty(filters)).toBe(false);
      expect(buildJMAPFilter('', filters, undefined)).toEqual({
        operator: 'AND',
        conditions: [{ notKeyword: '$seen' }, { from: 'alice@example.com' }],
      });
    });

    it('is gone after the filters are cleared', () => {
      useEmailStore.setState({ searchFilters: { ...DEFAULT_SEARCH_FILTERS, pluginFilter } });
      useEmailStore.getState().clearSearchFilters();
      expect(isFilterEmpty(useEmailStore.getState().searchFilters)).toBe(true);
    });
  });
});

describe('api.search.showMessages', () => {
  function plugin(overrides: Partial<InstalledPlugin> = {}): InstalledPlugin {
    return {
      id: 'finder',
      name: 'Finder',
      version: '1.0.0',
      author: 'test',
      description: '',
      type: 'hook',
      permissions: ['email:read'],
      grantedPermissions: ['email:read'],
      entrypoint: 'index.js',
      enabled: true,
      status: 'running',
      settings: {},
      ...overrides,
    };
  }

  const inbox = {
    id: 'mb-inbox', name: 'Inbox', role: 'inbox', sortOrder: 0,
    totalEmails: 0, unreadEmails: 0, totalThreads: 0, unreadThreads: 0,
  } as unknown as Mailbox;
  const teamInbox = {
    id: 'team:mb-1', originalId: 'mb-1', name: 'Inbox', role: 'inbox', sortOrder: 0, isShared: true, accountId: 'team',
    accountName: 'Team', totalEmails: 0, unreadEmails: 0, totalThreads: 0, unreadThreads: 0,
  } as unknown as Mailbox;

  const mail = (id: string, day: number) =>
    ({ id, threadId: `t-${id}`, mailboxIds: { 'mb-inbox': true }, keywords: {}, receivedAt: `2026-11-${10 + day}T10:00:00Z` }) as unknown as Email;

  const stored: Record<string, Email[]> = {
    own: [mail('e1', 1), mail('e2', 2), mail('e3', 3)],
    team: [mail('t1', 4)],
  };

  let getSomeEmails: ReturnType<typeof vi.fn>;
  let advancedSearchEmails: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    getSomeEmails = vi.fn(async (ids: string[], accountId?: string) =>
      stored[accountId ?? 'own'].filter((e) => ids.includes(e.id)));
    advancedSearchEmails = vi.fn(async () => ({ emails: [], hasMore: false, total: 0 }));
    const client = {
      getSomeEmails,
      advancedSearchEmails,
      getAccountId: () => 'own',
    } as unknown as IJMAPClient;
    useAuthStore.setState({ client });
    useEmailStore.setState({
      mailboxes: [inbox, teamInbox],
      selectedMailbox: 'mb-inbox',
      searchMailboxId: 'mb-inbox',
      searchQuery: 'typed text',
      searchFilters: { ...DEFAULT_SEARCH_FILTERS, subject: 'old' },
      emails: [],
    });
  });

  afterEach(() => {
    useAuthStore.setState({ client: null });
    useEmailStore.setState({
      searchQuery: '',
      searchFilters: { ...DEFAULT_SEARCH_FILTERS },
      searchMailboxId: '',
      emails: [],
      mailboxes: [],
    });
  });

  describe('api.search.showMessages (#954)', () => {
    it('needs email:read', async () => {
      await expect(dispatchApiCall(plugin({ permissions: [], grantedPermissions: [] }), 'search.showMessages', [['e1']]))
        .rejects.toThrow(/lacks permission "email:read"/);
    });

    it("lists exactly the plugin's messages in its order, under its chip, in place of the user's search", async () => {
      await dispatchApiCall(plugin(), 'search.showMessages', [['e3', 'e1', 'gone'], { label: ' Answers ' }]);

      const state = useEmailStore.getState();
      expect(state.emails.map((e) => e.id)).toEqual(['e3', 'e1']);
      expect(state.totalEmails).toBe(2);
      expect(state.hasMoreEmails).toBe(false);
      expect(state.searchQuery).toBe('');
      expect(state.searchFilters.subject).toBe('');
      expect(state.searchFilters.pluginFilter?.label).toBe('Answers');
      // Read by id, never through a query.
      expect(advancedSearchEmails).not.toHaveBeenCalled();
    });

    it("reads a shared account's message from that account and stamps it with it", async () => {
      await dispatchApiCall(plugin(), 'search.showMessages', [[{ id: 't1', accountId: 'team' }, 'e2']]);

      expect(getSomeEmails).toHaveBeenCalledWith(['t1'], 'team');
      const [team, own] = useEmailStore.getState().emails;
      expect([team.id, own.id]).toEqual(['t1', 'e2']);
      expect(team.sourceAccountId).toBe('team');
      expect(own.sourceAccountId).toBe('own');
    });

    it("leaves out messages of accounts the user can't reach", async () => {
      await dispatchApiCall(plugin(), 'search.showMessages', [[{ id: 'x1', accountId: 'stranger' }, 'e1']]);
      expect(useEmailStore.getState().emails.map((e) => e.id)).toEqual(['e1']);
      expect(getSomeEmails).not.toHaveBeenCalledWith(expect.anything(), 'stranger');
    });

    it.each([
      ['no array', ['e1'], /emails must be an array/],
      ['too many', [Array.from({ length: 201 }, (_, i) => `e${i}`)], /at most 200/],
      ['an empty id', [['']], /id must be a string/],
      ['an unknown field', [[{ id: 'e1', mailboxId: 'x' }]], /unknown property "mailboxId"/],
      ['a non-string label', [['e1'], { label: 5 }], /label must be a string/],
    ])('rejects %s without touching the search', async (_name, args, error) => {
      await expect(dispatchApiCall(plugin(), 'search.showMessages', args)).rejects.toThrow(error);
      expect(getSomeEmails).not.toHaveBeenCalled();
      expect(useEmailStore.getState().searchQuery).toBe('typed text');
    });

    it('is ended by search.clear', async () => {
      await dispatchApiCall(plugin(), 'search.showMessages', [['e1']]);
      const { fetchEmails } = useEmailStore.getState();
      useEmailStore.setState({ fetchEmails: vi.fn(async () => {}) });
      try {
        await expect(dispatchApiCall(plugin(), 'search.clear', [])).resolves.toBe(true);
      } finally {
        useEmailStore.setState({ fetchEmails });
      }
      expect(useEmailStore.getState().searchFilters.pluginFilter).toBeNull();
    });
  });

  describe("the user's own search replaces a plugin's list", () => {
    beforeEach(async () => {
      await dispatchApiCall(plugin(), 'search.showMessages', [['e1']]);
    });

    it('when the user types a search', () => {
      useEmailStore.getState().setSearchQuery('invoice');
      expect(useEmailStore.getState().searchFilters.pluginFilter).toBeNull();
    });

    it('when the user adds a filter', () => {
      useEmailStore.getState().setSearchFilters({ isUnread: true });
      const { searchFilters } = useEmailStore.getState();
      expect(searchFilters.pluginFilter).toBeNull();
      expect(searchFilters.isUnread).toBe(true);
    });

    it('but not when the search text is only emptied', () => {
      useEmailStore.getState().setSearchQuery('');
      expect(isPluginMessageList(useEmailStore.getState().searchFilters)).toBe(true);
    });

    it('while a query from search.run stays under added filters', async () => {
      await dispatchApiCall(plugin(), 'search.run', [{ from: 'alice@example.com' }]);
      useEmailStore.getState().setSearchFilters({ isUnread: true });
      expect(useEmailStore.getState().searchFilters.pluginFilter?.filter).toEqual({ from: 'alice@example.com' });
    });

    it('and the list adds nothing to a JMAP filter', () => {
      expect(buildJMAPFilter('', useEmailStore.getState().searchFilters, 'mb-inbox')).toEqual({ inMailbox: 'mb-inbox' });
    });
  });
});

describe('team APIs: accounts, directory, keywords, list filters, account data', () => {
  function plugin(perms: string[], id = 'team-inbox'): InstalledPlugin {
    return {
      id, name: 'Team inbox', version: '1.0.0', author: 'test', description: '',
      type: 'hook', permissions: perms, grantedPermissions: perms, entrypoint: 'index.js',
      enabled: true, status: 'running', settings: {},
    };
  }
  const call = (p: InstalledPlugin, method: string, ...args: unknown[]) => dispatchApiCall(p, method, args);

  const ACCOUNTS: Record<string, { name: string; isPersonal: boolean; isReadOnly: boolean }> = {
    ci: { name: 'org-alice@example.org', isPersonal: true, isReadOnly: false },
    ch: { name: 'org-team@example.org', isPersonal: false, isReadOnly: false },
    cx: { name: 'boss@example.org', isPersonal: false, isReadOnly: true },
  };

  const teamInbox = { id: 'ch:a', originalId: 'a', name: 'Inbox', role: 'inbox', isShared: true, accountId: 'ch', totalEmails: 1, unreadEmails: 0, sortOrder: 0 } as unknown as Mailbox;
  const ownInbox = { id: 'a', name: 'Inbox', role: 'inbox', totalEmails: 1, unreadEmails: 0, sortOrder: 0 } as unknown as Mailbox;

  function mail(id: string, over: Partial<Email> = {}): Email {
    return {
      id, threadId: `t-${id}`, mailboxIds: { a: true }, keywords: { $seen: true },
      from: [{ name: 'Bob', email: 'bob@example.com' }], subject: id, receivedAt: '2026-10-01T10:00:00Z',
      preview: '', size: 1, hasAttachment: false, ...over,
    } as Email;
  }

  let client: Record<string, ReturnType<typeof vi.fn>>;

  beforeEach(() => {
    resetConfirmedGroups();
    resetPluginRateLimits();
    resetListFilters();
    client = {
      getAccountId: vi.fn(() => 'ci'),
      getUsername: vi.fn(() => 'org-alice@example.org'),
      getAccountInfo: vi.fn((id: string) => (ACCOUNTS[id] ? { ...ACCOUNTS[id], accountCapabilities: {} } : null)),
      getSharedAccounts: vi.fn(() => Object.keys(ACCOUNTS).map((id) => ({
        id, name: ACCOUNTS[id].name, isPrimary: id === 'ci',
        capabilities: { mail: true, sieve: false, calendars: false, contacts: false, filenode: false },
      }))),
      supportsPrincipals: vi.fn(() => true),
      listPrincipals: vi.fn(async () => ({
        status: 'restricted',
        principals: [
          { id: 'ci', type: 'individual', name: 'org-alice@example.org', description: 'Org Alice', email: 'org-alice@example.org' },
          { id: 'ch', type: 'group', name: 'org-team@example.org', description: 'Org Team', email: 'org-team@example.org' },
        ],
      })),
      getPrincipals: vi.fn(async () => []),
      getPrincipalTypes: vi.fn(async () => ({ ch: 'group', cx: 'individual' })),
      batchUpdateKeywords: vi.fn(async () => undefined),
      supportsBulwarkMetadata: vi.fn(() => false),
      getBulwarkMetadata: vi.fn(async () => null),
      setBulwarkMetadata: vi.fn(async () => undefined),
    };
    useAuthStore.setState({ client: client as unknown as IJMAPClient, activeAccountId: 'login1' });
    usePolicyStore.setState({ subject: { email: 'org-alice@example.org', groups: ['org-team@example.org'] } });
    useEmailStore.setState({ mailboxes: [ownInbox, teamInbox], selectedMailbox: 'ch:a', emails: [], selectedEmail: null, viewingAccountId: null });
  });

  afterEach(() => {
    useAuthStore.setState({ client: null, activeAccountId: null });
    usePolicyStore.setState({ subject: null });
    useEmailStore.setState({ mailboxes: [], selectedMailbox: '', emails: [], selectedEmail: null, threadEmailsCache: new Map() });
  });

  describe('account info for plugins (account:read)', () => {
    it('is refused without account:read', async () => {
      await expect(call(plugin([]), 'user.getSelf')).rejects.toThrow(/lacks permission "account:read"/);
      await expect(call(plugin(['email:read']), 'user.getMailAccounts')).rejects.toThrow(/account:read/);
    });

    it('names the user by their own account id, which is their principal id', async () => {
      await expect(call(plugin(['account:read']), 'user.getSelf')).resolves.toEqual(expect.objectContaining({
        accountId: 'ci', email: 'org-alice@example.org',
      }));
    });

    it('tells group accounts from mailboxes a person shared, and marks the open folder\'s', async () => {
      const accounts = await call(plugin(['account:read']), 'user.getMailAccounts');
      expect(accounts).toEqual([
        { accountId: 'ci', name: 'org-alice@example.org', kind: 'personal', isReadOnly: false, isOpen: false },
        { accountId: 'ch', name: 'org-team@example.org', kind: 'group', isReadOnly: false, isOpen: true },
        { accountId: 'cx', name: 'boss@example.org', kind: 'shared', isReadOnly: true, isOpen: false },
      ]);
    });

    it('says group only for accounts the server confirmed, whatever the policy subject says', async () => {
      // The policy subject (above) lists the team; the server can't say.
      client.getPrincipalTypes.mockRejectedValue(new Error('Principal/get failed'));
      const accounts = await call(plugin(['account:read']), 'user.getMailAccounts') as Array<{ accountId: string; kind: string }>;
      expect(accounts.find((a) => a.accountId === 'ch')?.kind).toBe('shared');
      expect(accounts.find((a) => a.accountId === 'cx')?.kind).toBe('shared');
    });

    it('counts a person\'s shared mailbox as shared even when the subject calls it a group', async () => {
      usePolicyStore.setState({ subject: { email: 'org-alice@example.org', groups: ['org-team@example.org', 'boss@example.org'] } });
      const accounts = await call(plugin(['account:read']), 'user.getMailAccounts') as Array<{ accountId: string; kind: string }>;
      expect(accounts.find((a) => a.accountId === 'cx')?.kind).toBe('shared');
    });
  });

  describe('the directory for plugins (directory:read)', () => {
    const finder = () => plugin(['directory:read']);

    it('needs directory:read, which account:read doesn\'t give and isn\'t network access', async () => {
      await expect(call(plugin(['account:read']), 'user.findPeople', { text: 'team' })).rejects.toThrow(/lacks permission "directory:read"/);
      // Installed by a user who didn't agree to it yet: refused.
      const unconsented = { ...finder(), managed: false, grantedPermissions: ['account:read'] };
      await expect(call(unconsented, 'user.findPeople', { text: 'team' })).rejects.toThrow(/directory:read/);
      expect(pluginDeclaresNetwork({ permissions: ['email:read', 'email:write', 'account:read', 'directory:read', 'ui:message-list', 'ui:toolbar'] })).toBe(false);
    });

    it('looks people up by text or id and says when the directory is off', async () => {
      await expect(call(finder(), 'user.findPeople', { text: 'team' })).resolves.toEqual({
        people: [{ id: 'ch', type: 'group', name: 'Org Team', email: 'org-team@example.org' }],
        complete: false,
      });
      await expect(call(finder(), 'user.findPeople', { ids: ['ci', 'nobody'] })).resolves.toEqual({
        people: [{ id: 'ci', type: 'individual', name: 'Org Alice', email: 'org-alice@example.org' }],
        complete: false,
      });
      // One directory listing serves both lookups.
      expect(client.listPrincipals).toHaveBeenCalledTimes(1);
      await expect(call(finder(), 'user.findPeople', {})).rejects.toThrow(/text or ids/);
      await expect(call(finder(), 'user.findPeople', { name: 'x' })).rejects.toThrow(/unknown property/);
    });

    it('wants at least 3 characters of text and at most 20 ids', async () => {
      await expect(call(finder(), 'user.findPeople', { text: 'or' })).rejects.toThrow(/at least 3 characters/);
      const ids = Array.from({ length: 21 }, (_, i) => `p${i}`);
      await expect(call(finder(), 'user.findPeople', { ids })).rejects.toThrow(/1 to 20 ids/);
      await expect(call(finder(), 'user.findPeople', { ids: ids.slice(0, 20) })).resolves.toMatchObject({ people: [] });
    });

    it('answers at most 20 people and 10 lookups a minute', async () => {
      client.listPrincipals.mockResolvedValue({
        status: 'ok',
        principals: Array.from({ length: 30 }, (_, i) => ({ id: `p${i}`, type: 'individual', name: `org-p${i}@example.org`, email: `org-p${i}@example.org` })),
      });
      const first = await call(finder(), 'user.findPeople', { text: 'org-p' }) as { people: unknown[]; complete: boolean };
      expect(first.people).toHaveLength(20);
      expect(first.complete).toBe(true);
      for (let i = 1; i < 10; i++) await call(finder(), 'user.findPeople', { text: 'org-p' });
      await expect(call(finder(), 'user.findPeople', { text: 'org-p' })).rejects.toThrow(/too many lookups/);
    });

    it('asks the directory of the account the call names, and only the login\'s own accounts', async () => {
      await call(finder(), 'user.findPeople', { text: 'team', accountId: 'ch' });
      expect(client.listPrincipals).toHaveBeenCalledWith('ch');
      await expect(call(finder(), 'user.findPeople', { text: 'team', accountId: 'elsewhere' })).rejects.toThrow(/no mail account/);
    });

    it('keeps one load in flight per client', async () => {
      let release!: () => void;
      const gate = new Promise<void>((resolve) => { release = resolve; });
      const listing = (id: string) => async () => {
        await gate;
        return { status: 'ok', principals: [{ id, type: 'individual', name: `${id}@example.org`, email: `${id}@example.org` }] };
      };
      client.listPrincipals.mockImplementation(listing('from-first'));
      const firstA = call(finder(), 'user.findPeople', { text: 'example' });
      const firstB = call(finder(), 'user.findPeople', { text: 'example' });
      const other = { ...client, listPrincipals: vi.fn(listing('from-second')) };
      useAuthStore.setState({ client: other as unknown as IJMAPClient });
      const second = call(finder(), 'user.findPeople', { text: 'example' });
      release();
      const [a, b, c] = await Promise.all([firstA, firstB, second]) as Array<{ people: Array<{ id: string }> }>;
      expect(client.listPrincipals).toHaveBeenCalledTimes(1);
      expect(other.listPrincipals).toHaveBeenCalledTimes(1);
      expect([a.people[0].id, b.people[0].id, c.people[0].id]).toEqual(['from-first', 'from-first', 'from-second']);
    });
  });

  describe('email.updateKeywords', () => {
    it('needs email:write and real keywords', async () => {
      await expect(call(plugin(['email:read']), 'email.updateKeywords', 'm1', { $done: true })).rejects.toThrow(/email:write/);
      const writer = plugin(['email:write']);
      await expect(call(writer, 'email.updateKeywords', 'm1', { 'bad@kw': true })).rejects.toThrow(/Invalid JMAP keyword/);
      await expect(call(writer, 'email.updateKeywords', 'm1', { $done: 'yes' })).rejects.toThrow(/true \(set\) or false/);
    });

    it('swaps two keywords of a listed team message in one change and shows it in the list', async () => {
      useEmailStore.setState({ emails: [mail('m1', { keywords: { $seen: true, '$assigned:cj': true } })] });
      const done = await call(plugin(['email:write']), 'email.updateKeywords', 'm1', { '$assigned:cj': false, '$assigned:ck': true }, 'ch');
      expect(done).toBe(true);
      expect(client.batchUpdateKeywords).toHaveBeenCalledTimes(1);
      expect(client.batchUpdateKeywords).toHaveBeenCalledWith(['m1'], { 'keywords/$assigned:cj': null, 'keywords/$assigned:ck': true }, 'ch');
      expect(useEmailStore.getState().emails[0].keywords).toEqual({ $seen: true, '$assigned:ck': true });
    });

    it('refuses the keywords that change how the app and the server treat a message', async () => {
      const writer = plugin(['email:write']);
      for (const keyword of ['$draft', '$junk', '$NotJunk', '$phishing']) {
        await expect(call(writer, 'email.updateKeywords', 'm1', { [keyword]: true })).rejects.toThrow(/can't be changed by a plugin/);
        await expect(call(writer, 'email.setKeyword', 'm1', keyword)).rejects.toThrow(/can't be changed by a plugin/);
        await expect(call(writer, 'email.removeKeyword', 'm1', keyword)).rejects.toThrow(/can't be changed by a plugin/);
      }
      await expect(call(writer, 'email.setKeyword', 'm1', 'a b')).rejects.toThrow(/Invalid JMAP keyword/);
      expect(client.batchUpdateKeywords).not.toHaveBeenCalled();
    });

    it('updates the message in an expanded conversation too', async () => {
      const inner = mail('m2', { keywords: { $seen: true }, threadId: 't-m1' });
      useEmailStore.setState({
        emails: [mail('m1', { keywords: { $seen: true } })],
        threadEmailsCache: new Map([['t-m1', [mail('m1'), inner]]]),
      });
      await call(plugin(['email:write']), 'email.updateKeywords', 'm2', { $done: true }, 'ch');
      expect(useEmailStore.getState().threadEmailsCache.get('t-m1')?.[1].keywords).toEqual({ $seen: true, $done: true });
      expect(useEmailStore.getState().threadEmailsCache.get('t-m1')?.[0].keywords).toEqual({ $seen: true });
    });

    it('changes a message that isn\'t listed on the server only, in the named account', async () => {
      await call(plugin(['email:write']), 'email.updateKeywords', 'other', { $done: true }, 'ch');
      expect(client.batchUpdateKeywords).toHaveBeenCalledWith(['other'], { 'keywords/$done': true }, 'ch');
    });
  });

  describe('ui.setListFilters', () => {
    it('needs ui:message-list and checks what it gets', async () => {
      await expect(call(plugin([]), 'ui.setListFilters', [{ id: 'open', label: 'Open', notKeyword: '$done' }])).rejects.toThrow(/ui:message-list/);
      const lister = plugin(['ui:message-list']);
      await expect(call(lister, 'ui.setListFilters', [{ id: 'x', label: 'No condition' }])).rejects.toThrow(/hasKeyword or notKeyword/);
      await expect(call(lister, 'ui.setListFilters', [{ id: 'x', label: 'X', hasKeyword: 'a@b' }])).rejects.toThrow(/must be a keyword/);
      await expect(call(lister, 'ui.setListFilters', [{ id: 'x', label: 'X', hasKeyword: '$a', accounts: ['team'] }])).rejects.toThrow(/accounts/);
      await call(lister, 'ui.setListFilters', [{ id: 'open', label: 'Open', notKeyword: '$done', accounts: ['group'] }]);
      expect(listFilters().map((f) => f.key)).toEqual(['team-inbox:open']);
    });

    it('adds the conditions of the filters that are on, only where they apply', async () => {
      await call(plugin(['ui:message-list']), 'ui.setListFilters', [
        { id: 'mine', label: 'Assigned to me', hasKeyword: '$assigned:ci', accounts: ['group'] },
        { id: 'open', label: 'Open', notKeyword: '$done', accounts: ['group'] },
      ]);
      const team = { role: 'inbox', accountKind: 'group' as const };
      expect(activeListFilterCondition(team)).toBeNull();
      setListFilterActive('team-inbox:open');
      expect(activeListFilterCondition(team)).toEqual({ notKeyword: '$done' });
      setListFilterActive('team-inbox:mine');
      expect(activeListFilterCondition(team)).toEqual({ operator: 'AND', conditions: [{ hasKeyword: '$assigned:ci' }, { notKeyword: '$done' }] });
      expect(activeListFilterCondition({ role: 'inbox', accountKind: 'personal' })).toBeNull();
      setListFilterActive('team-inbox:mine');
      expect(activeListFilterCondition(team)).toEqual({ notKeyword: '$done' });
    });

    it('drops a filter that was on when the plugin goes away, and says the list must load again', async () => {
      await call(plugin(['ui:message-list']), 'ui.setListFilters', [{ id: 'open', label: 'Open', notKeyword: '$done' }]);
      setListFilterActive('team-inbox:open');
      const before = listFilterRevision();
      clearPluginListFilters('team-inbox');
      expect(listFilterRevision()).toBe(before + 1);
      expect(activeListFilterCondition({ role: 'inbox', accountKind: 'group' })).toBeNull();
    });
  });

  describe('action conditions', () => {
    const [assign, unassign, done, reopen] = checkActions([
      { id: 'assign', label: 'Assign to me', accounts: ['group'] },
      { id: 'unassign', label: 'Unassign', accounts: ['group'], hasKeyword: '$assigned:*' },
      { id: 'done', label: 'Mark done', accounts: ['group'], notKeyword: '$done' },
      { id: 'reopen', label: 'Reopen', accounts: ['group'], hasKeyword: '$DONE' },
    ]);

    it('shows team actions only on messages of group accounts', () => {
      expect(actionApplies(assign, { accountKind: 'group', keywords: [] })).toBe(true);
      expect(actionApplies(assign, { accountKind: 'personal', keywords: [] })).toBe(false);
      expect(actionApplies(assign, { accountKind: 'shared', keywords: [] })).toBe(false);
      // A surface that doesn't know the account hides them.
      expect(actionApplies(assign, {})).toBe(false);
    });

    it('follows the message\'s keywords, with a prefix and in any case', () => {
      expect(actionApplies(unassign, { accountKind: 'group', keywords: ['$seen'] })).toBe(false);
      expect(actionApplies(unassign, { accountKind: 'group', keywords: ['$assigned:cj'] })).toBe(true);
      expect(actionApplies(done, { accountKind: 'group', keywords: ['$done'] })).toBe(false);
      expect(actionApplies(reopen, { accountKind: 'group', keywords: ['$done'] })).toBe(true);
      expect(actionApplies(done, { accountKind: 'group', keywords: null })).toBe(false);
    });

    it('refuses conditions that aren\'t keywords or account kinds', () => {
      expect(() => checkActions([{ id: 'a', label: 'A', hasKeyword: 'a b' }])).toThrow(/hasKeyword/);
      expect(() => checkActions([{ id: 'a', label: 'A', accounts: [] }])).toThrow(/accounts/);
      expect(() => checkActions([{ id: 'a', label: 'A', accounts: ['team'] }])).toThrow(/accounts/);
    });
  });

  describe('accountData (shared plugin data in a mail account)', () => {
    it('needs email:read to read and email:write to change', async () => {
      await expect(call(plugin([]), 'accountData.get', 'ch')).rejects.toThrow(/email:read/);
      await expect(call(plugin(['email:read']), 'accountData.set', 'ch', {})).rejects.toThrow(/email:write/);
    });

    it('says unsupported where the server keeps no metadata', async () => {
      await expect(call(plugin(['email:read']), 'accountData.get', 'ch')).resolves.toEqual({ supported: false, value: null });
      await expect(call(plugin(['email:write']), 'accountData.set', 'ch', { a: 1 })).rejects.toThrow(/keeps no shared data/);
    });

    it('keeps the plugin\'s value under its own entry of the account\'s Inbox', async () => {
      client.supportsBulwarkMetadata.mockReturnValue(true);
      client.getBulwarkMetadata.mockResolvedValue({ tags: [1], 'plugin.team-inbox': { names: { cj: 'Bob' } } });
      await expect(call(plugin(['email:read']), 'accountData.get', 'ch')).resolves.toEqual({ supported: true, value: { names: { cj: 'Bob' } } });
      expect(client.getBulwarkMetadata).toHaveBeenCalledWith('ch');
      await call(plugin(['email:write']), 'accountData.set', 'ch', { names: {} });
      expect(client.setBulwarkMetadata).toHaveBeenCalledWith('ch', 'plugin.team-inbox', { names: {} });
    });

    it('refuses an account the user doesn\'t reach and a value over 4 KB, leaving room for Bulwark\'s own entries', async () => {
      client.supportsBulwarkMetadata.mockReturnValue(true);
      await expect(call(plugin(['email:read']), 'accountData.get', 'zz')).rejects.toThrow(/no mail account/);
      await expect(call(plugin(['email:write']), 'accountData.set', 'ch', 'x'.repeat(5000))).rejects.toThrow(/at most 4096/);
      expect(client.setBulwarkMetadata).not.toHaveBeenCalled();
      await call(plugin(['email:write']), 'accountData.set', 'ch', 'x'.repeat(4000));
      expect(client.setBulwarkMetadata).toHaveBeenCalledTimes(1);
    });

    it('reads at most 30 times a minute', async () => {
      client.supportsBulwarkMetadata.mockReturnValue(true);
      client.getBulwarkMetadata.mockResolvedValue({});
      for (let i = 0; i < 30; i++) await call(plugin(['email:read']), 'accountData.get', 'ch');
      await expect(call(plugin(['email:read']), 'accountData.get', 'ch')).rejects.toThrow(/too many reads/);
      expect(client.getBulwarkMetadata).toHaveBeenCalledTimes(30);
    });
  });
});

describe('api.ui.setOfferedSlots', () => {
  const plugin = {
    id: 'agenda', name: 'Agenda', version: '1.0.0', author: '', description: '', type: 'hook', entrypoint: 'index.js',
    permissions: ['ui:sidebar-widget', 'ui:email-details'], grantedPermissions: ['ui:sidebar-widget', 'ui:email-details'],
    enabled: true, status: 'running', settings: {}, managed: true,
  } as unknown as InstalledPlugin;

  function activate() {
    register({
      plugin, code: '', tier: 'untrusted', background: {} as never, hookDisposables: [],
      slotOffers: [
        { name: 'sidebar-section', order: 100, hasShouldShow: false },
        { name: 'email-detail-sidebar', order: 100, hasShouldShow: false },
      ],
    });
  }

  beforeEach(() => {
    useAccountStore.setState({ activeAccountId: 'acc-1' });
  });

  afterEach(() => {
    deregister('agenda');
    localStorage.clear();
  });

  describe('api.ui.setOfferedSlots', () => {
    it('takes declared slots down and puts them back without a reload', async () => {
      activate();
      const seen = vi.fn();
      const off = subscribe(seen);
      expect(offersForSlot('email-detail-sidebar').map((o) => o.pluginId)).toEqual(['agenda']);
      await dispatchApiCall(plugin, 'ui.setOfferedSlots', [['sidebar-section']]);
      expect(seen).toHaveBeenCalled();
      expect(offersForSlot('email-detail-sidebar')).toEqual([]);
      expect(offersForSlot('sidebar-section').map((o) => o.pluginId)).toEqual(['agenda']);
      await dispatchApiCall(plugin, 'ui.setOfferedSlots', [null]);
      expect(offersForSlot('email-detail-sidebar').map((o) => o.pluginId)).toEqual(['agenda']);
      off();
    });

    it('keeps the choice for the next page load, until the plugin is removed', async () => {
      activate();
      await dispatchApiCall(plugin, 'ui.setOfferedSlots', [['email-detail-sidebar']]);
      deregister('agenda');
      // Next load: the remembered offers come back, narrowed from the first render.
      activate();
      expect(offersForSlot('sidebar-section')).toEqual([]);
      forgetHostKeysOf('agenda');
      expect(offersNow('agenda', 'sidebar-section')).toBe(true);
    });

    // A choice of the account's (where calendar-agenda goes), not of the browser's.
    it('keeps the choice per account, and drops it with the account at sign-out', async () => {
      activate();
      await dispatchApiCall(plugin, 'ui.setOfferedSlots', [['email-detail-sidebar']]);
      expect(offersNow('agenda', 'sidebar-section')).toBe(false);
      useAccountStore.setState({ activeAccountId: 'acc-2' });
      expect(offersNow('agenda', 'sidebar-section')).toBe(true);
      useAccountStore.setState({ activeAccountId: 'acc-1' });
      expect(offersNow('agenda', 'sidebar-section')).toBe(false);
      clearPluginStorageForAccount('acc-1');
      expect(offersNow('agenda', 'sidebar-section')).toBe(true);
    });

    it('drops a choice an older version kept for the whole browser', () => {
      localStorage.setItem('plugin-slot-narrowing:older', JSON.stringify(['email-detail-sidebar']));
      expect(offersNow('older', 'sidebar-section')).toBe(true);
      expect(localStorage.getItem('plugin-slot-narrowing:older')).toBeNull();
    });

    it('only takes away: an undeclared slot does not appear, and a name must be a slot', async () => {
      activate();
      await dispatchApiCall(plugin, 'ui.setOfferedSlots', [['side-panel']]);
      expect(offersForSlot('side-panel')).toEqual([]);
      await expect(dispatchApiCall(plugin, 'ui.setOfferedSlots', [['nope']])).rejects.toThrow(/not a slot/);
      await expect(dispatchApiCall(plugin, 'ui.setOfferedSlots', ['sidebar-section'])).rejects.toThrow(/list/);
    });
  });
});

describe('api.http.post upload progress', () => {
  function plugin(overrides: Partial<InstalledPlugin> = {}): InstalledPlugin {
    return {
      id: 'p1',
      name: 'Test plugin',
      version: '1.0.0',
      author: 'test',
      description: '',
      type: 'hook',
      permissions: ['http:post'],
      grantedPermissions: ['http:post'],
      entrypoint: 'index.js',
      enabled: true,
      status: 'running',
      settings: {},
      apiPostPaths: ['/api/upload'],
      ...overrides,
    };
  }

  /**
   * Stand-in for XMLHttpRequest that records the request and lets the test
   * drive upload progress and completion by hand.
   */
  class FakeXHR {
    static instances: FakeXHR[] = [];
    method = '';
    url = '';
    headers: Record<string, string> = {};
    sentBody: unknown = null;
    status = 200;
    responseText = '{"url":"https://example.test/d/1"}';
    upload: { onprogress: ((e: { lengthComputable: boolean; loaded: number; total: number }) => void) | null } = { onprogress: null };
    onload: (() => void) | null = null;
    onerror: (() => void) | null = null;
    ontimeout: (() => void) | null = null;
    open(method: string, url: string) { this.method = method; this.url = url; }
    setRequestHeader(name: string, value: string) { this.headers[name] = value; }
    send(body: unknown) { this.sentBody = body; FakeXHR.instances.push(this); }
  }

  describe('plugin binary upload progress', () => {
    beforeEach(() => {
      FakeXHR.instances = [];
      vi.stubGlobal('XMLHttpRequest', FakeXHR);
      useAuthStore.setState({
        client: {
          getAuthHeader: () => 'Basic dGVzdA==',
          getUsername: () => 'tester',
        } as never,
      });
    });

    afterEach(() => {
      vi.unstubAllGlobals();
      useAuthStore.setState({ client: null });
    });

    it('reports byte progress into the registry keyed by progressFileId', async () => {
      const seen: Array<[number, number]> = [];
      const off = onUploadProgress('staged-1', (loaded, total) => seen.push([loaded, total]));

      const call = dispatchApiCall(plugin(), 'http.post', [
        '/api/upload',
        new Blob(['0123456789']),
        { progressFileId: 'staged-1' },
      ]);

      // send() is synchronous inside the promise executor, so the request is
      // already captured even though the call promise is still pending.
      expect(FakeXHR.instances).toHaveLength(1);
      const xhr = FakeXHR.instances[0];
      xhr.upload.onprogress?.({ lengthComputable: true, loaded: 4, total: 10 });
      xhr.upload.onprogress?.({ lengthComputable: true, loaded: 10, total: 10 });
      xhr.onload?.();

      const result = await call as { ok: boolean; status: number; data: unknown };
      expect(seen).toEqual([[4, 10], [10, 10]]);
      expect(result.ok).toBe(true);
      expect(result.data).toEqual({ url: 'https://example.test/d/1' });
      off();
    });

    it('still applies credential headers after plugin headers on the XHR path', async () => {
      const call = dispatchApiCall(plugin(), 'http.post', [
        '/api/upload',
        new Blob(['x'], { type: 'application/octet-stream' }),
        { headers: { 'X-Plugin-Name': 'a.bin' }, progressFileId: 'staged-2' },
      ]);
      const xhr = FakeXHR.instances[0];
      expect(xhr.headers['Authorization']).toBe('Basic dGVzdA==');
      expect(xhr.headers['X-JMAP-Username']).toBe('tester');
      expect(xhr.headers['X-Plugin-Name']).toBe('a.bin');
      xhr.onload?.();
      await call;
    });

    it('skips progress events whose length is not computable', async () => {
      const listener = vi.fn();
      const off = onUploadProgress('staged-3', listener);
      const call = dispatchApiCall(plugin(), 'http.post', [
        '/api/upload',
        new Blob(['x']),
        { progressFileId: 'staged-3' },
      ]);
      const xhr = FakeXHR.instances[0];
      xhr.upload.onprogress?.({ lengthComputable: false, loaded: 0, total: 0 });
      xhr.onload?.();
      await call;
      expect(listener).not.toHaveBeenCalled();
      off();
    });

    it('rejects a malformed progressFileId', async () => {
      await expect(
        dispatchApiCall(plugin(), 'http.post', [
          '/api/upload',
          new Blob(['x']),
          { progressFileId: 'x'.repeat(129) },
        ]),
      ).rejects.toThrow(/progressFileId/);
      expect(FakeXHR.instances).toHaveLength(0);
    });

    it('keeps the fetch path when no progressFileId is given', async () => {
      const fetchSpy = vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ ok: 1 }), { status: 200 }),
      );
      vi.stubGlobal('fetch', fetchSpy);
      await dispatchApiCall(plugin(), 'http.post', ['/api/upload', new Blob(['x']), {}]);
      expect(fetchSpy).toHaveBeenCalledTimes(1);
      expect(FakeXHR.instances).toHaveLength(0);
    });

    it('surfaces a network error as a rejection', async () => {
      const call = dispatchApiCall(plugin(), 'http.post', [
        '/api/upload',
        new Blob(['x']),
        { progressFileId: 'staged-4' },
      ]);
      FakeXHR.instances[0].onerror?.();
      await expect(call).rejects.toThrow(/Network error/);
    });
  });
});

// Uninstalling a plugin: its onUninstall runs within a budget while it still
// runs, and what the account keeps for it in synced settings goes on every
// browser.
describe('uninstalling a plugin', () => {
  describe('onUninstall', () => {
    afterEach(() => {
      appLifecycleHooks.onUninstall.removePlugin('p');
      deregister('p');
      vi.useRealTimers();
    });

    function activate(): void {
      register({ plugin: { id: 'p' } as never, code: '', tier: 'untrusted', background: {} as never, slotOffers: [], hookDisposables: [] });
    }

    it('reaches only the plugin being removed, with the reason', async () => {
      activate();
      const mine = vi.fn();
      const other = vi.fn();
      appLifecycleHooks.onUninstall.register('p', mine);
      appLifecycleHooks.onUninstall.register('q', other);
      await runUninstallHook('p', 'admin');
      expect(mine).toHaveBeenCalledWith({ reason: 'admin' });
      expect(other).not.toHaveBeenCalled();
      appLifecycleHooks.onUninstall.removePlugin('q');
    });

    it('stops waiting after the budget', async () => {
      vi.useFakeTimers();
      activate();
      appLifecycleHooks.onUninstall.register('p', () => new Promise(() => {}));
      let done = false;
      void runUninstallHook('p', 'user').then(() => { done = true; });
      await vi.advanceTimersByTimeAsync(UNINSTALL_HOOK_BUDGET_MS - 100);
      expect(done).toBe(false);
      await vi.advanceTimersByTimeAsync(200);
      expect(done).toBe(true);
    });

    it('does nothing for a plugin that is not running', async () => {
      const handler = vi.fn();
      appLifecycleHooks.onUninstall.register('p', handler);
      await runUninstallHook('p', 'user');
      expect(handler).not.toHaveBeenCalled();
    });
  });

  describe('synced settings of an uninstalled plugin', () => {
    beforeEach(() => {
      localStorage.clear();
      setPluginSyncAccount(() => 'acc1');
    });

    it('turns its synced keys into tombstones and clears its settings, so other browsers drop them', () => {
      const at = Date.now() - 1000;
      importPluginSync('acc1', {
        [pluginSyncKey.storage('papra', 'organization')]: { at, v: 'org-1' },
        [pluginSyncKey.settings('papra')]: { at, v: { size: 2 } },
        [pluginSyncKey.storage('other', 'k')]: { at, v: 1 },
      });
      forgetSyncedPlugin('papra');
      const record = exportPluginSync('acc1');
      expect(record[pluginSyncKey.storage('papra', 'organization')]).toMatchObject({ gone: true });
      expect(record[pluginSyncKey.settings('papra')]).toMatchObject({ v: {} });
      expect(record[pluginSyncKey.storage('other', 'k')]).toMatchObject({ v: 1 });

      // Another browser that still has the old value takes the removal.
      localStorage.setItem('plugin:papra:@acc1:organization', '"org-1"');
      localStorage.removeItem('plugin-sync:@acc1');
      importPluginSync('acc1', { [pluginSyncKey.storage('papra', 'organization')]: { at, v: 'org-1' } });
      importPluginSync('acc1', record);
      expect(localStorage.getItem('plugin:papra:@acc1:organization')).toBeNull();
    });
  });
});

// api.storage.onChange: every frame of a plugin, and its background, hears
// when one of its keys changes, from this tab, another tab, or (synced keys)
// another browser of the account. Plugins polled storage for this before.
describe('api.storage.onChange on the host', () => {
  const plugin = { id: 'notes', name: 'Notes', version: '1.0.0', permissions: [], settings: {}, settingsSchema: {} } as never;

  // The bridge is a large module: its first import is slow under a loaded test run.
  describe('host side', { timeout: 30_000 }, () => {
    let sent: unknown[];
    let destroy: () => void;

    beforeEach(async () => {
      localStorage.clear();
      useAccountStore.setState({ activeAccountId: 'acc1' } as never);
      const { createBackgroundInstance } = await import('@/lib/plugin-sandbox/host-bridge');
      const instance = createBackgroundInstance({ plugin, tier: 'privileged', code: '', locale: 'en' });
      sent = [];
      (instance as unknown as { pendingInit: unknown }).pendingInit = null;
      (instance as unknown as { send: (m: unknown) => void }).send = (m) => sent.push(m);
      destroy = () => instance.destroy();
    }, 30_000);

    afterEach(() => {
      destroy();
      document.body.innerHTML = '';
    });

    const storageChanges = () => sent.filter((m) => (m as { type: string }).type === 'storage-change');

    it('tells the plugin\'s frames about a set and a remove in this tab', async () => {
      const { dispatchApiCall } = await import('@/lib/plugin-sandbox/host-api');
      await dispatchApiCall(plugin, 'storage.set', ['draft', { text: 'hi' }]);
      await dispatchApiCall(plugin, 'storage.remove', ['draft']);
      expect(storageChanges()).toEqual([
        { type: 'storage-change', key: 'draft', value: { text: 'hi' }, removed: false },
        { type: 'storage-change', key: 'draft', value: null, removed: true },
      ]);
    });

    it('stays quiet for the same value again and for removing a missing key', async () => {
      const { dispatchApiCall } = await import('@/lib/plugin-sandbox/host-api');
      await dispatchApiCall(plugin, 'storage.set', ['n', 1]);
      await dispatchApiCall(plugin, 'storage.set', ['n', 1]);
      await dispatchApiCall(plugin, 'storage.remove', ['missing']);
      expect(storageChanges()).toHaveLength(1);
    });

    it('passes on another tab\'s change of the signed-in account\'s keys only', () => {
      const fire = (key: string, newValue: string | null) =>
        window.dispatchEvent(new StorageEvent('storage', { key, newValue, storageArea: localStorage }));
      fire('plugin:notes:@acc1:count', '3');
      fire('plugin:notes:@acc2:count', '4');
      fire('plugin:other:@acc1:count', '5');
      fire('settings', '{}');
      expect(storageChanges()).toEqual([{ type: 'storage-change', key: 'count', value: 3, removed: false }]);
    });

    it('passes on a synced value that arrived from another browser', async () => {
      const { importPluginSync } = await import('@/lib/plugin-sandbox/synced-prefs');
      const { pluginSyncKey } = await import('@/lib/plugin-sync');
      importPluginSync('acc1', { [pluginSyncKey.storage('notes', 'list')]: { at: Date.now(), v: ['a'] } });
      expect(storageChanges()).toEqual([{ type: 'storage-change', key: 'list', value: ['a'], removed: false }]);
    });
  });
});

// #1327 / plugins#27: api.storage keys a plugin stores with { sync: true }
// follow the account to its other browsers through Settings Sync.
describe('api.storage with { sync: true }', () => {
  const USER = 'alice@example.com';
  const SERVER = 'https://mail.example.com';
  const ACCOUNT = generateAccountId(USER, SERVER);
  const KEY = pluginStoragePrefix('ai-assistant', ACCOUNT);

  const plugin = {
    id: 'ai-assistant', name: 'AI Assistant', version: '1.0.0', author: 'x', description: '', type: 'hook',
    entrypoint: 'index.js', permissions: [], enabled: true, status: 'running', managed: true, settings: {},
  } as unknown as InstalledPlugin;

  const call = (method: string, args: unknown[]) => dispatchApiCall(plugin, method, args);

  function pushed(): Record<string, { at: number; v?: unknown; gone?: true }> {
    return JSON.parse(useSettingsStore.getState().exportSettings({ forSync: true })).pluginSync ?? {};
  }

  beforeEach(() => {
    localStorage.clear();
    useAccountStore.setState({ activeAccountId: ACCOUNT });
    useSettingsStore.getState().enableSync(USER, SERVER);
  });

  describe('api.storage.set with { sync: true }', () => {
    it('sends the key up with the settings, and keeps it here', async () => {
      const prefs = { useOwn: true, own: { provider: 'openai', baseUrl: 'https://api.example.com/v1', model: 'm' } };
      await call('storage.set', ['prefs', prefs, { sync: true }]);
      expect(pushed()['ai-assistant|s:prefs'].v).toEqual(prefs);
      expect(await call('storage.get', ['prefs'])).toEqual(prefs);
    });

    it('keeps a key without the option in this browser', async () => {
      await call('storage.set', ['chat:1', { turns: [] }]);
      expect(pushed()['ai-assistant|s:chat:1']).toBeUndefined();
    });

    it('keeps syncing a key once synced, also for a set without the option', async () => {
      await call('storage.set', ['prefs', { a: 1 }, { sync: true }]);
      await call('storage.set', ['prefs', { a: 2 }]);
      expect(pushed()['ai-assistant|s:prefs'].v).toEqual({ a: 2 });
    });

    it('removes a synced key on every device', async () => {
      await call('storage.set', ['prefs', { a: 1 }, { sync: true }]);
      await call('storage.remove', ['prefs']);
      expect(pushed()['ai-assistant|s:prefs'].gone).toBe(true);
    });

    it('counts a value this browser already had as the oldest change, so the account copy wins', async () => {
      localStorage.setItem(`${KEY}prefs`, JSON.stringify({ model: 'old here' }));
      await call('storage.set', ['prefs', { model: 'old here' }, { sync: true }]);
      expect(pushed()['ai-assistant|s:prefs'].at).toBe(1);
    });

    it('refuses more than 16 KB per plugin, and stores nothing then', async () => {
      await expect(call('storage.set', ['big', 'x'.repeat(17 * 1024), { sync: true }])).rejects.toThrow(/Synced plugin storage is full/);
      expect(localStorage.getItem(`${KEY}big`)).toBeNull();
    });

    it('refuses an option that is not { sync: boolean }', async () => {
      await expect(call('storage.set', ['prefs', 1, { sync: 'yes' }])).rejects.toThrow(/sync must be true or false/);
      await expect(call('storage.set', ['prefs', 1, { share: true }])).rejects.toThrow(/unknown property "share"/);
    });
  });

  describe('a synced key from another browser', () => {
    const pull = (pluginSync: unknown) =>
      useSettingsStore.getState().importSettings(JSON.stringify({ pluginSync }), { serverAccountId: ACCOUNT });

    it('is there for the plugin here', async () => {
      pull({ 'ai-assistant|s:prefs': { at: 5, v: { useOwn: true } } });
      expect(await call('storage.get', ['prefs'])).toEqual({ useOwn: true });
    });

    it('removed there is removed here', async () => {
      await call('storage.set', ['prefs', { a: 1 }, { sync: true }]);
      pull({ 'ai-assistant|s:prefs': { at: Date.now() + 1000, gone: true } });
      expect(await call('storage.get', ['prefs'])).toBeNull();
    });

    it("doesn't replace a newer value set here", async () => {
      await call('storage.set', ['prefs', { a: 'here' }, { sync: true }]);
      pull({ 'ai-assistant|s:prefs': { at: 5, v: { a: 'there' } } });
      expect(await call('storage.get', ['prefs'])).toEqual({ a: 'here' });
    });
  });
});
