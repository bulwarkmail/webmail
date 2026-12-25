import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import {
  snapshotAccount,
  restoreAccount,
  clearAllStores,
  evictAccount,
  evictAll,
} from '@/lib/account-state-manager';
import { useEmailStore } from '@/stores/email-store';
import { useAuthStore } from '@/stores/auth-store';
import { useContactStore } from '@/stores/contact-store';
import { useCalendarStore } from '@/stores/calendar-store';
import { useFilterStore } from '@/stores/filter-store';
import { useIdentityStore } from '@/stores/identity-store';
import { useVacationStore } from '@/stores/vacation-store';
import { useFileStore } from '@/stores/file-store';
import { useTaskStore } from '@/stores/task-store';
import type { CalendarTask } from '@/lib/jmap/types';
import { DEFAULT_SEARCH_FILTERS } from '@/lib/jmap/search-utils';
import { makeEmail, makeMailbox } from './helpers/factories';

// The store singletons and the module-level snapshot cache persist across
// tests; reset both around every test.
beforeEach(() => evictAll());
afterEach(() => evictAll());

describe('snapshotAccount / restoreAccount', () => {
  it('round-trips the captured fields across all six stores', () => {
    useEmailStore.setState({
      emails: [makeEmail({ id: 'a1' })],
      mailboxes: [makeMailbox({ id: 'a-in' })],
      selectedMailbox: 'a-in',
      searchQuery: 'queryA',
      quota: { used: 1, total: 2 },
    });
    useContactStore.setState({ supportsSync: true, contactsLoaded: true });
    useCalendarStore.setState({ viewMode: 'week', supportsCalendar: true });
    useFilterStore.setState({ isSupported: true });
    useIdentityStore.setState({ preferredPrimaryId: 'idA' });
    useVacationStore.setState({ isEnabled: true });

    snapshotAccount('A');

    // Mutate everything to "account B" values.
    useEmailStore.setState({ emails: [], selectedMailbox: 'b-in', searchQuery: 'queryB', quota: null });
    useContactStore.setState({ supportsSync: false });
    useCalendarStore.setState({ viewMode: 'month', supportsCalendar: false });
    useFilterStore.setState({ isSupported: false });
    useIdentityStore.setState({ preferredPrimaryId: 'idB' });
    useVacationStore.setState({ isEnabled: false });

    expect(restoreAccount('A')).toBe(true);

    expect(useEmailStore.getState().emails.map((e) => e.id)).toEqual(['a1']);
    expect(useEmailStore.getState().selectedMailbox).toBe('a-in');
    expect(useEmailStore.getState().searchQuery).toBe('queryA');
    expect(useEmailStore.getState().quota).toEqual({ used: 1, total: 2 });
    expect(useContactStore.getState().supportsSync).toBe(true);
    expect(useCalendarStore.getState().viewMode).toBe('week');
    expect(useFilterStore.getState().isSupported).toBe(true);
    expect(useIdentityStore.getState().preferredPrimaryId).toBe('idA');
    expect(useVacationStore.getState().isEnabled).toBe(true);
  });

  it('resets fields outside the snapshot subset to their defaults (no cross-account leak)', () => {
    // isLoading is NOT part of the email snapshot subset.
    useEmailStore.setState({ selectedMailbox: 'a-in', isLoading: false });
    snapshotAccount('A');
    useEmailStore.setState({ selectedMailbox: 'b-in', isLoading: true });

    restoreAccount('A');

    expect(useEmailStore.getState().selectedMailbox).toBe('a-in'); // captured → restored
    expect(useEmailStore.getState().isLoading).toBe(false); // uncaptured → reset, not leaked
  });

  it('decouples the snapshot from later in-place mutation of the source array', () => {
    const arr = [makeEmail({ id: '1' })];
    useEmailStore.setState({ emails: arr });
    snapshotAccount('A');
    arr.push(makeEmail({ id: '2' })); // mutate the same array after snapshot
    useEmailStore.setState({ emails: [] });

    restoreAccount('A');
    // The post-snapshot mutation did NOT leak into the snapshot.
    expect(useEmailStore.getState().emails.map((e) => e.id)).toEqual(['1']);
  });

  it('returns false and leaves stores untouched for an unknown account', () => {
    useEmailStore.setState({ searchQuery: 'keep' });
    expect(restoreAccount('nope')).toBe(false);
    expect(useEmailStore.getState().searchQuery).toBe('keep');
  });
});

describe('clearAllStores', () => {
  it('forgets the outgoing account\'s tasks', () => {
    useTaskStore.setState({ tasks: [{ id: 't1' } as CalendarTask], selectedTaskId: 't1', error: 'x' });

    clearAllStores();

    const s = useTaskStore.getState();
    expect(s.tasks).toEqual([]);
    expect(s.selectedTaskId).toBeNull();
    expect(s.error).toBeNull();
  });

  it('resets the email store to fresh empty collections', () => {
    useEmailStore.setState({
      emails: [makeEmail({ id: 'x' })],
      selectedEmailKeys: new Set(['x']),
      searchQuery: 'q',
      tagCounts: { a: { total: 1, unread: 0 } },
      threadEmailsCache: new Map([['t', []]]),
    });

    clearAllStores();

    const s = useEmailStore.getState();
    expect(s.emails).toEqual([]);
    expect(s.searchQuery).toBe('');
    expect(s.selectedEmailKeys.size).toBe(0);
    expect(s.threadEmailsCache.size).toBe(0);
    expect(s.tagCounts).toEqual({});
    expect(s.searchFilters).toEqual(DEFAULT_SEARCH_FILTERS);
  });

  it('resets the account-scoped Files drive (no stale resources across a switch)', () => {
    // Simulate account A having opened the drive: client attached, a folder
    // navigated into, and its listing loaded.
    const fakeClient = {} as never;
    useFileStore.getState().initClient(fakeClient, 'A');
    useFileStore.setState({
      resources: [{ id: 'r1', name: 'A-secret.txt' } as never],
      pathStack: [{ id: null, name: '' }, { id: 'folderA', name: 'Folder A' }],
      currentPath: '/Folder A',
      currentParentId: 'folderA',
      supportsFiles: true,
      selectedResources: new Set(['r1']),
    });

    clearAllStores();

    const f = useFileStore.getState();
    expect(f.client).toBeNull();
    expect(f.currentAccountId).toBeNull();
    expect(f.resources).toEqual([]);
    expect(f.selectedResources.size).toBe(0);
    expect(f.currentParentId).toBeNull();
    expect(f.currentPath).toBe('/');
    expect(f.pathStack).toEqual([{ id: null, name: '' }]);
    expect(f.supportsFiles).toBeNull();
  });

  it('forgets the team notes and the team filter of the outgoing login', async () => {
    const { useTeamMailboxStore } = await import('@/stores/team-mailbox-store');
    const { useTeamListFilter, toggleTeamListFilter } = await import('@/lib/team-mailboxes/list-filter');
    useTeamMailboxStore.setState({ teams: { 'A|g': { notes: { n1: { text: 'secret' } } } as never }, seen: { A: {} } });
    toggleTeamListFilter('A|g', 'mine');

    clearAllStores();

    expect(useTeamMailboxStore.getState().teams).toEqual({});
    expect(useTeamMailboxStore.getState().seen).toEqual({});
    expect(useTeamListFilter.getState().active).toBeNull();
  });
});

describe('clearAllStores and the outgoing login’s mail view', () => {
  it('leaves nothing of the outgoing view: browsed login, unified view, tag scope, scheduled list, sections', () => {
    useEmailStore.setState({
      viewingAccountId: 'login-b',
      isUnifiedView: true,
      unifiedRole: 'inbox',
      selectedKeywordAccountId: 'group',
      scheduledEmails: [makeEmail({ id: 's1' })] as never,
      scheduledTotal: 1,
      unreadSection: { mailboxId: 'in', ids: ['a'], total: 1, position: 0 } as never,
      mailboxSyncStates: { a: 's1' },
      draftThreads: new Map([['d1', 't1']]),
      isLoadingMore: true,
      accountMailboxes: { 'login-b': [makeMailbox({ id: 'b-in' })] },
      unifiedCounts: [{ role: 'inbox', unreadEmails: 3, totalEmails: 9 }] as never,
      crossUnreadCount: 4,
      viewToken: 7,
    });

    clearAllStores();

    const s = useEmailStore.getState();
    expect(s.viewingAccountId).toBeNull();
    expect(s.isUnifiedView).toBe(false);
    expect(s.unifiedRole).toBeNull();
    expect(s.selectedKeywordAccountId).toBeNull();
    expect(s.scheduledEmails).toEqual([]);
    expect(s.scheduledTotal).toBe(0);
    expect(s.unreadSection).toBeNull();
    expect(s.mailboxSyncStates).toEqual({});
    expect(s.draftThreads.size).toBe(0);
    expect(s.isLoadingMore).toBe(false);
    // Kept: the sidebar's per-login folder lists, and a token that only grows.
    expect(Object.keys(s.accountMailboxes)).toEqual(['login-b']);
    expect(s.viewToken).toBe(7);
    // Kept: the unified rows and the "All unread" badge, which span every login.
    expect(s.unifiedCounts).toHaveLength(1);
    expect(s.crossUnreadCount).toBe(4);
  });
});

describe('clearAllStores and a search still running', () => {
  it('stops the search request of the outgoing login', () => {
    const search = new AbortController();
    useEmailStore.setState({ searchAbortController: search });
    clearAllStores();
    expect(search.signal.aborted).toBe(true);
    expect(useEmailStore.getState().searchAbortController).toBeNull();
  });
});

describe('signing out', () => {
  it('keeps nothing of the session, also what an account switch keeps', () => {
    useAuthStore.setState({ isAuthenticated: true } as never);
    useEmailStore.setState({
      unifiedScope: [{ accountId: 'login-a', clientAccountId: 'login-a', mailboxes: [] }] as never,
      unifiedCounts: [{ role: 'inbox', unreadEmails: 3, totalEmails: 9 }] as never,
      crossUnreadCount: 4,
      accountMailboxes: { 'login-b': [makeMailbox({ id: 'b-in' })] },
      pendingUndoSend: { submissionId: 's1', sendAt: '2026-12-11T10:00:00Z', isSmime: false },
      viewToken: 7,
    });

    useAuthStore.setState({ isAuthenticated: false, client: null, activeAccountId: null } as never);
    clearAllStores();

    const s = useEmailStore.getState();
    expect(s.unifiedScope).toEqual([]);
    expect(s.unifiedCounts).toEqual([]);
    expect(s.crossUnreadCount).toBe(0);
    expect(s.accountMailboxes).toEqual({});
    expect(s.pendingUndoSend).toBeNull();
    // The token only grows.
    expect(s.viewToken).toBe(7);
  });
});

describe('evictAccount / evictAll', () => {
  it('evictAccount drops a single snapshot', () => {
    snapshotAccount('A');
    evictAccount('A');
    expect(restoreAccount('A')).toBe(false);
  });

  it('evictAll drops every snapshot', () => {
    snapshotAccount('B');
    snapshotAccount('C');
    evictAll();
    expect(restoreAccount('B')).toBe(false);
    expect(restoreAccount('C')).toBe(false);
  });
});
