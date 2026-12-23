import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * #1964: with the cross-account option off, the Unified Inbox of one login
 * listed the inbox of another login after an account switch. The account
 * switch re-fetches the selected unified mailbox through the store, and the
 * store's unified loaders built their account list without the active-login
 * scope, so every connected login went into it. These tests pin that every
 * store path builds the list from the active login only, and from every login
 * once the cross-account option is on.
 */

const { fetchUnifiedMock, searchUnifiedMock, advancedSearchUnifiedMock } = vi.hoisted(() => {
  const page = async () => ({ emails: [], hasMore: false, total: 0, errors: new Map() });
  return {
    fetchUnifiedMock: vi.fn(page),
    searchUnifiedMock: vi.fn(page),
    advancedSearchUnifiedMock: vi.fn(page),
  };
});

vi.mock('@/lib/unified-mailbox', async (importActual) => {
  const actual = await importActual<typeof import('@/lib/unified-mailbox')>();
  return {
    ...actual,
    fetchUnifiedEmails: fetchUnifiedMock,
    searchUnifiedEmails: searchUnifiedMock,
    advancedSearchUnifiedEmails: advancedSearchUnifiedMock,
  };
});

import { useEmailStore } from '../email-store';
import { buildUnifiedAccountClients, unifiedScopeOptions, invalidateUnifiedMailboxes } from '@/stores/email/account-clients';
import { useAccountStore } from '../account-store';
import { useAuthStore } from '../auth-store';
import { useSettingsStore } from '../settings-store';
import { usePolicyStore } from '../policy-store';
import { UNIFIED_INBOX, type Mailbox } from '@/lib/jmap/types';
import type { IJMAPClient } from '@/lib/jmap/client-interface';
import { DEFAULT_SEARCH_FILTERS } from '@/lib/jmap/search-utils';
import { makeClientDouble } from '@/lib/__tests__/helpers/client-double';

const inbox = (name: string): Mailbox =>
  ({ id: `${name}-inbox`, name: 'Inbox', role: 'inbox', unreadEmails: 0, totalEmails: 1, parentId: null }) as unknown as Mailbox;

function fakeClient(name: string) {
  return makeClientDouble({
    getMailboxes: vi.fn(async () => [inbox(name)]),
    getAllMailboxes: vi.fn(async () => [inbox(name)]),
    getAccountId: () => `jmap-${name}`,
    getEmails: vi.fn(async () => ({ emails: [], hasMore: false, total: 0 })),
  }) as unknown as IJMAPClient;
}

const clients = { a: fakeClient('a'), b: fakeClient('b') };

function connect(active: 'a' | 'b') {
  useAccountStore.setState({
    activeAccountId: active,
    accounts: Object.keys(clients).map((id) => ({
      id, label: id, email: id, username: id, serverUrl: `https://${id}.example.org`, displayName: id,
      cookieSlot: 0, avatarColor: '#123456', rememberMe: true, isConnected: true, hasError: false,
      isDefault: false, lastLoginAt: 0, authMode: 'basic',
    })) as never,
  });
  const map = new Map(Object.entries(clients));
  useAuthStore.setState({ getAllConnectedClients: () => map } as never);
}

function allowCrossAccount(enabled: boolean) {
  useSettingsStore.setState({ unifiedCrossAccount: enabled, includeGroupInUnified: false });
  usePolicyStore.setState({
    isFeatureEnabled: (key: string) => (key === 'unifiedCrossAccountEnabled' ? enabled : true),
  } as never);
}

/** The login ids the given loader was last asked to read. */
const accountsOf = (mock: ReturnType<typeof vi.fn>) =>
  (mock.mock.calls.at(-1)?.[0] as { accountId: string }[]).map((x) => x.accountId);

function openUnifiedInbox() {
  useEmailStore.setState({
    selectedMailbox: UNIFIED_INBOX,
    isUnifiedView: true,
    unifiedRole: 'inbox',
    crossView: null,
    selectedKeyword: null,
    searchQuery: '',
    searchFilters: DEFAULT_SEARCH_FILTERS,
    emails: [],
    hasMoreEmails: true,
    isLoading: false,
    isLoadingMore: false,
  } as never);
}

describe('Unified Inbox account scope (#1964)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    invalidateUnifiedMailboxes();
    useSettingsStore.setState({ emailsPerPage: 25 });
    connect('b');
    allowCrossAccount(false);
    openUnifiedInbox();
  });

  it('keeps six personal folders on the background login and honors the cross-view policy', async () => {
    allowCrossAccount(true);
    const before = useSettingsStore.getState().enableUnifiedMailbox;
    useSettingsStore.setState({ enableUnifiedMailbox: true });
    const folders = Array.from({ length: 6 }, (_, index) => ({
      ...inbox('a'), id: String(index), name: 'Folder ' + index, role: undefined,
    } as Mailbox));
    vi.mocked(clients.a.getMailboxes).mockResolvedValueOnce([inbox('a'), ...folders]);
    try {
      const both = await buildUnifiedAccountClients(unifiedScopeOptions());
      expect(both.find(a => a.accountId === 'a')?.automaticFolders).toHaveLength(6);
      expect(both.find(a => a.accountId === 'b')?.automaticFolders).toEqual([]);
      usePolicyStore.setState({ isFeatureEnabled: (key: string) => key !== 'crossAllViewEnabled' } as never);
      const denied = await buildUnifiedAccountClients(unifiedScopeOptions());
      expect(denied.every(a => a.automaticFolders === undefined)).toBe(true);
      allowCrossAccount(false);
      const single = await buildUnifiedAccountClients(unifiedScopeOptions());
      expect(single.map(a => a.accountId)).toEqual(['b']);
      expect(single[0].automaticFolders).toBeUndefined();
    } finally {
      useSettingsStore.setState({ enableUnifiedMailbox: before });
    }
  });

  it.each([false, true])('reads no login without an active account when the admin gate is %s', async (gate) => {
    allowCrossAccount(gate);
    useSettingsStore.setState({ unifiedCrossAccount: !gate });
    useAccountStore.setState({ activeAccountId: null });

    expect(await buildUnifiedAccountClients(unifiedScopeOptions())).toEqual([]);
    for (const client of Object.values(clients)) {
      expect(client.getMailboxes).not.toHaveBeenCalled();
      expect(client.getAllMailboxes).not.toHaveBeenCalled();
    }
  });

  it('re-fetching the selected Unified Inbox (as an account switch does) reads only the active login', async () => {
    await useEmailStore.getState().fetchEmails(clients.b, UNIFIED_INBOX, { background: true });
    expect(accountsOf(fetchUnifiedMock)).toEqual(['b']);
  });

  it('loading the next page reads only the active login', async () => {
    await useEmailStore.getState().loadMoreEmails(clients.b);
    expect(accountsOf(fetchUnifiedMock)).toEqual(['b']);
  });

  it('searching reads only the active login', async () => {
    await useEmailStore.getState().searchEmails(clients.b, 'invoice');
    expect(accountsOf(searchUnifiedMock)).toEqual(['b']);
  });

  it('refreshing the list reads only the active login', async () => {
    await useEmailStore.getState().refreshCurrentMailbox(clients.b);
    expect(accountsOf(fetchUnifiedMock)).toEqual(['b']);
  });

  it('spans every login when the cross-account option is on and allowed', async () => {
    allowCrossAccount(true);
    await useEmailStore.getState().fetchEmails(clients.b, UNIFIED_INBOX, { background: true });
    expect(accountsOf(fetchUnifiedMock).sort()).toEqual(['a', 'b']);
  });

  it('stays on the active login when the admin turned the cross-account feature off', async () => {
    useSettingsStore.setState({ unifiedCrossAccount: true });
    await useEmailStore.getState().fetchEmails(clients.b, UNIFIED_INBOX, { background: true });
    expect(accountsOf(fetchUnifiedMock)).toEqual(['b']);
  });
});
