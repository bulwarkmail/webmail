import { afterEach, describe, it, expect, beforeEach, vi } from 'vitest';
import { useEmailStore } from '../email-store';
import { useAuthStore } from '../auth-store';
import { DEFAULT_SEARCH_FILTERS } from '@/lib/jmap/search-utils';
import { mailOrigin, markOrigin } from '@/lib/mail-origin';
import { emailKeyFor } from '@/lib/thread-utils';
import { useSettingsStore } from '@/stores/settings-store';
import type { IJMAPClient } from '@/lib/jmap/client-interface';
import { placesAsShown } from '@/lib/__tests__/helpers/places';
import type { Email } from '@/lib/jmap/types';
import { makeEmail } from './helpers/mail-rows';

const row = (id: string, threadId = `thread-${id}`) => makeEmail({ id, threadId });

describe('email-store selection', () => {
  beforeEach(() => {
    useEmailStore.setState({
      emails: [row('a'), row('b'), row('c'), row('d'), row('e')],
      selectedEmailKeys: new Set(),
      lastSelectedEmailKey: null,
      selectedEmail: null,
      listRows: null,
    });
  });

  describe('a different search', () => {
    const ticked = () => useEmailStore.getState().selectedEmailKeys.size;
    beforeEach(() => {
      useEmailStore.setState({ searchQuery: 'beacon', searchFilters: { ...DEFAULT_SEARCH_FILTERS } });
      useEmailStore.getState().toggleEmailSelection({ id: 'b' });
      expect(ticked()).toBe(1);
    });

    it('drops the ticks when the query changes, also to nothing', () => {
      useEmailStore.getState().setSearchQuery('');
      expect(ticked()).toBe(0);
      expect(useEmailStore.getState().lastSelectedEmailKey).toBeNull();
    });

    it('keeps them when the same query is set again', () => {
      useEmailStore.getState().setSearchQuery('beacon');
      expect(ticked()).toBe(1);
    });

    it('leaves an empty selection the same object, so nothing reading it renders again', () => {
      useEmailStore.setState({ selectedEmailKeys: new Set(), lastSelectedEmailKey: 'opened' });
      const empty = useEmailStore.getState().selectedEmailKeys;
      const pending = new Promise<never>(() => {});
      useEmailStore.getState().setSearchQuery('rollback');
      void useEmailStore.getState().searchEmails({ searchEmails: () => pending } as never, 'other');
      useEmailStore.getState().clearSelection();
      expect(useEmailStore.getState().selectedEmailKeys).toBe(empty);
      expect(useEmailStore.getState().lastSelectedEmailKey).toBeNull();
    });

    it('drops them when a search runs for another query, before its results land', () => {
      const pending = new Promise<never>(() => {});
      void useEmailStore.getState().searchEmails({ searchEmails: () => pending } as never, 'rollback');
      expect(ticked()).toBe(0);
    });

    it('keeps them when the same search runs again', () => {
      const pending = new Promise<never>(() => {});
      void useEmailStore.getState().searchEmails({ searchEmails: () => pending } as never, 'beacon');
      expect(ticked()).toBe(1);
    });

    it('drops them when the folder searched in changes', () => {
      useEmailStore.getState().setSearchMailboxId('archive');
      expect(ticked()).toBe(0);
    });

    it('keeps them when the same folder searched in is set again', () => {
      useEmailStore.setState({ searchMailboxId: 'archive' });
      useEmailStore.getState().setSearchMailboxId('archive');
      expect(ticked()).toBe(1);
    });

    it('keeps them when the folder searched in changes with no search running: the list stays', () => {
      useEmailStore.setState({ searchQuery: '' });
      useEmailStore.getState().setSearchMailboxId('archive');
      expect(ticked()).toBe(1);
    });

    it('drops them when a filter changes or the filters are cleared', () => {
      useEmailStore.getState().setSearchFilters({ isUnread: true });
      expect(ticked()).toBe(0);
      useEmailStore.getState().toggleEmailSelection({ id: 'b' });
      useEmailStore.getState().clearSearchFilters();
      expect(ticked()).toBe(0);
    });

    it('keeps them when clearing filters that were not set', () => {
      useEmailStore.getState().clearSearchFilters();
      expect(ticked()).toBe(1);
    });
  });

  describe('toggleEmailSelection', () => {
    it('should remove email from selection when toggled again', () => {
      useEmailStore.getState().toggleEmailSelection({ id: 'b' });
      useEmailStore.getState().toggleEmailSelection({ id: 'b' });
      expect(useEmailStore.getState().selectedEmailKeys.has('b')).toBe(false);
    });
  });

  describe('selectRangeEmails', () => {
    it('should select range from last selected to target (forward)', () => {
      useEmailStore.getState().toggleEmailSelection({ id: 'b' }); // anchor at index 1
      useEmailStore.getState().selectRangeEmails({ id: 'd' }); // target at index 3
      const ids = useEmailStore.getState().selectedEmailKeys;
      expect(ids.has('b')).toBe(true);
      expect(ids.has('c')).toBe(true);
      expect(ids.has('d')).toBe(true);
      expect(ids.size).toBe(3);
    });

    it('should select range backward', () => {
      useEmailStore.getState().toggleEmailSelection({ id: 'd' }); // anchor at index 3
      useEmailStore.getState().selectRangeEmails({ id: 'b' }); // target at index 1
      const ids = useEmailStore.getState().selectedEmailKeys;
      expect(ids.has('b')).toBe(true);
      expect(ids.has('c')).toBe(true);
      expect(ids.has('d')).toBe(true);
      expect(ids.size).toBe(3);
    });

    it('should use first email as anchor when no previous selection', () => {
      useEmailStore.getState().selectRangeEmails({ id: 'c' }); // no anchor → uses first email 'a'
      const ids = useEmailStore.getState().selectedEmailKeys;
      expect(ids.has('a')).toBe(true);
      expect(ids.has('b')).toBe(true);
      expect(ids.has('c')).toBe(true);
      expect(ids.size).toBe(3);
    });

    it('should add to existing selection', () => {
      useEmailStore.getState().toggleEmailSelection({ id: 'a' });
      useEmailStore.getState().toggleEmailSelection({ id: 'b' }); // anchor now at 'b'
      useEmailStore.getState().selectRangeEmails({ id: 'd' });
      const ids = useEmailStore.getState().selectedEmailKeys;
      // 'a' still selected, plus b-d range
      expect(ids.has('a')).toBe(true);
      expect(ids.has('b')).toBe(true);
      expect(ids.has('c')).toBe(true);
      expect(ids.has('d')).toBe(true);
      expect(ids.size).toBe(4);
    });

    it('should handle single-item range', () => {
      useEmailStore.getState().toggleEmailSelection({ id: 'c' });
      useEmailStore.getState().selectRangeEmails({ id: 'c' });
      const ids = useEmailStore.getState().selectedEmailKeys;
      expect(ids.has('c')).toBe(true);
      expect(ids.size).toBe(1);
    });
  });

  // #1230: the list shows a thread once, at its newest message. A range used
  // to walk the flat date order, so a thread whose older message fell between
  // the two ends got pulled in although its row was outside the range.
  describe('selectRangeEmails over list rows', () => {
    // Flat date order: t3 17:00, A 16:45, B 16:00, C 15:15, t2 15:00, D 14:30, t1 13:00.
    const flat = ['t3', 'A', 'B', 'C', 't2', 'D', 't1'];
    const rows = [
      { key: 't3', members: ['t3', 't2', 't1'] },
      { key: 'A', members: ['A'] },
      { key: 'B', members: ['B'] },
      { key: 'C', members: ['C'] },
      { key: 'D', members: ['D'] },
    ];

    beforeEach(() => {
      useEmailStore.setState({
        emails: flat.map((id) => row(id, id.startsWith('t') ? 'thread-t' : `thread-${id}`)),
        listRows: rows,
      });
    });

    it('selects the rows between the two ends, not a thread dated between them', () => {
      useEmailStore.getState().toggleEmailSelection({ id: 'D' });
      useEmailStore.getState().selectRangeEmails({ id: 'B' });
      expect([...useEmailStore.getState().selectedEmailKeys].sort()).toEqual(['B', 'C', 'D']);
    });

    it('selects every message of a thread whose row is in the range', () => {
      useEmailStore.getState().toggleEmailSelection({ id: 'B' });
      useEmailStore.getState().selectRangeEmails({ id: 't3' });
      expect([...useEmailStore.getState().selectedEmailKeys].sort()).toEqual(['A', 'B', 't1', 't2', 't3']);
    });

    it('takes single messages of an unfolded conversation, its newest included', () => {
      useEmailStore.setState({ listRows: [rows[0], ...['t3', 't2', 't1'].map((id) => ({ key: id, members: [id] })), ...rows.slice(1)] });
      useEmailStore.getState().toggleEmailSelection({ id: 't3' });
      useEmailStore.getState().selectRangeEmails({ id: 't2' }, true);
      expect([...useEmailStore.getState().selectedEmailKeys].sort()).toEqual(['t2', 't3']);
    });

    it('finds a thread row from an older message of that thread', () => {
      useEmailStore.setState({ lastSelectedEmailKey: 't1' });
      useEmailStore.getState().selectRangeEmails({ id: 'A' });
      expect([...useEmailStore.getState().selectedEmailKeys].sort()).toEqual(['A', 't1', 't2', 't3']);
    });
  });

  // #992: Shift+Arrow grows the selection from the open message one row at a
  // time and shrinks it again when the direction reverses.
  describe('extendSelection', () => {
    const keys = () => [...useEmailStore.getState().selectedEmailKeys].sort();

    beforeEach(() => {
      // Opening a message makes it the anchor, as selectEmail does.
      useEmailStore.setState({ lastSelectedEmailKey: 'b', selectionFocus: null });
    });

    it('selects the open message and the next one on the first press', () => {
      useEmailStore.getState().extendSelection(1);
      expect(keys()).toEqual(['b', 'c']);
    });

    it('keeps growing in the same direction', () => {
      useEmailStore.getState().extendSelection(1);
      useEmailStore.getState().extendSelection(1);
      expect(keys()).toEqual(['b', 'c', 'd']);
    });

    it('shrinks back when the direction reverses', () => {
      useEmailStore.getState().extendSelection(1);
      useEmailStore.getState().extendSelection(1);
      useEmailStore.getState().extendSelection(-1);
      expect(keys()).toEqual(['b', 'c']);
    });

    it('crosses the anchor and grows the other way', () => {
      useEmailStore.getState().extendSelection(1);
      useEmailStore.getState().extendSelection(-1);
      useEmailStore.getState().extendSelection(-1);
      expect(keys()).toEqual(['a', 'b']);
    });

    it('stops at the end of the list', () => {
      for (let i = 0; i < 10; i++) useEmailStore.getState().extendSelection(1);
      expect(keys()).toEqual(['b', 'c', 'd', 'e']);
    });

    it('continues a shift-click range', () => {
      useEmailStore.getState().selectRangeEmails({ id: 'd' });
      useEmailStore.getState().extendSelection(-1);
      expect(keys()).toEqual(['b', 'c']);
    });

    it('walks list rows, taking a whole thread with its row', () => {
      useEmailStore.setState({
        emails: ['t2', 'x', 't1', 'y'].map((id) => row(id, id.startsWith('t') ? 'thread-t' : `thread-${id}`)),
        listRows: [
          { key: 'x', members: ['x'] },
          { key: 't2', members: ['t2', 't1'] },
          { key: 'y', members: ['y'] },
        ],
        lastSelectedEmailKey: 'x',
      });
      useEmailStore.getState().extendSelection(1);
      expect(keys()).toEqual(['t1', 't2', 'x']);
      useEmailStore.getState().extendSelection(-1);
      expect(keys()).toEqual(['x']);
    });
  });

  it('starts a range at the top of a folder just opened, not at a message of the last one with the same id', () => {
    const { selectEmail, selectMailbox, selectRangeEmails } = useEmailStore.getState();
    selectEmail(row('c'));
    selectMailbox('team:inbox');
    selectEmail(null);
    selectRangeEmails(row('d'));
    expect([...useEmailStore.getState().selectedEmailKeys]).toEqual(['a', 'b', 'c', 'd']);
  });

  describe('clearSelection', () => {
    it('should clear all selections and reset anchor', () => {
      useEmailStore.getState().toggleEmailSelection({ id: 'a' });
      useEmailStore.getState().toggleEmailSelection({ id: 'b' });
      useEmailStore.getState().clearSelection();
      expect(useEmailStore.getState().selectedEmailKeys.size).toBe(0);
      expect(useEmailStore.getState().lastSelectedEmailKey).toBeNull();
    });
  });
});

/**
 * Email ids are per-account, so the same id exists in several accounts
 * ("eiaaaabc" is an ordinary first id). Reported on #1013 by @alyyousuf7:
 * selection keyed by the bare id ticks both, and a batch action then hits a
 * message the user never selected.
 */
const twin = (account: string, subject: string): Email => ({
  id: 'eiaaaabc', threadId: 'taaaabc', blobId: `blob-${account}`,
  mailboxIds: { inbox: true }, keywords: {},
  from: [{ email: `someone@${account}` }], to: [], subject,
  receivedAt: '2026-09-19T08:00:00Z', size: 42, preview: '', hasAttachment: false,
  sourceClientAccountId: account, sourceAccountId: account,
} as unknown as Email);

const initialAuthState = useAuthStore.getState();
const initialEmailState = useEmailStore.getState();
const makeClient = () => ({
  batchDeleteEmails: vi.fn(async () => {}), getEmailPlaces: placesAsShown,
  getMailboxes: vi.fn(async () => []),
}) as unknown as IJMAPClient;
let clientA: IJMAPClient;
let clientB: IJMAPClient;

const mine = twin('account-a', 'mia');
const theirs = twin('account-b', 'di un altro account');

describe('selection across accounts sharing an email id (#1013)', () => {
  beforeEach(() => {
    useSettingsStore.setState({ deleteAction: 'trash' } as never);
    clientA = makeClient();
    clientB = makeClient();
    useAuthStore.setState({
      activeAccountId: 'account-a', client: clientA,
      getClientForAccount: (id: string) => (id === 'account-a' ? clientA : id === 'account-b' ? clientB : undefined) as never,
    });
    useEmailStore.setState(initialEmailState, true);
    useEmailStore.setState({ emails: [mine, theirs], selectedEmailKeys: new Set(), lastSelectedEmailKey: null });
  });

  afterEach(() => {
    useEmailStore.setState(initialEmailState, true);
    useAuthStore.setState(initialAuthState, true);
  });

  it('ticks only the row that was clicked', () => {
    useEmailStore.getState().toggleEmailSelection(mine);
    const { emails, selectedEmailKeys } = useEmailStore.getState();
    const affected = emails.filter(e => selectedEmailKeys.has(emailKeyFor(e)));
    expect(affected).toHaveLength(1);
    expect(affected[0]!.sourceAccountId).toBe('account-a');
  });

  it('unticks its namesake independently', () => {
    const store = useEmailStore.getState();
    store.toggleEmailSelection(mine);
    store.toggleEmailSelection(theirs);
    expect(useEmailStore.getState().selectedEmailKeys.size).toBe(2);
    store.toggleEmailSelection(theirs);
    const { selectedEmailKeys } = useEmailStore.getState();
    expect([...selectedEmailKeys]).toEqual([emailKeyFor(mine)]);
  });

  it('selects every account copy when the whole list is selected', () => {
    useEmailStore.getState().selectAllEmails();
    expect(useEmailStore.getState().selectedEmailKeys.size).toBe(2);
  });

  it('deletes only the selected account copy', async () => {
    useEmailStore.getState().toggleEmailSelection(theirs);
    useSettingsStore.setState({ deleteAction: 'permanent' } as never);
    expect(await useEmailStore.getState().batchDelete(clientA)).toBe(true);
    const remaining = useEmailStore.getState().emails;
    expect(remaining.map(e => e.sourceAccountId)).toEqual(['account-a']);
    expect(remaining[0]).toBe(mine);
    expect(clientB.batchDeleteEmails).toHaveBeenCalledTimes(1);
    expect(clientB.batchDeleteEmails).toHaveBeenCalledWith(['eiaaaabc'], 'account-b');
    expect(clientA.batchDeleteEmails).not.toHaveBeenCalled();
    expect(useEmailStore.getState().error).toBeNull();
  });

  it('retains both copies when the selected source client is unavailable', async () => {
    useAuthStore.setState({
      getClientForAccount: (id: string) => (id === 'account-a' ? clientA : undefined) as never,
    });
    useEmailStore.getState().toggleEmailSelection(theirs);
    useSettingsStore.setState({ deleteAction: 'permanent' } as never);
    expect(await useEmailStore.getState().batchDelete(clientA)).toBe(false);
    const state = useEmailStore.getState();
    expect(state.error).toBe('Not connected');
    expect(state.emails).toEqual([mine, theirs]);
    expect([...state.selectedEmailKeys]).toEqual([emailKeyFor(theirs)]);
    expect(clientA.batchDeleteEmails).not.toHaveBeenCalled();
    expect(clientB.batchDeleteEmails).not.toHaveBeenCalled();
  });
});

describe('a range of ticks and the open message', () => {
  const from = (account: string, email: Email) => markOrigin(email, mailOrigin('https://mail.example.org', 'me', account));
  const mine = (id: string, threadId?: string) => from('me', row(id, threadId));
  const store = () => useEmailStore.getState();
  const ticked = () => [...store().selectedEmailKeys].sort();
  beforeEach(() => {
    useEmailStore.setState({ emails: ['a', 'b', 'c', 'd'].map((id) => mine(id)), selectedEmailKeys: new Set(), lastSelectedEmailKey: null, selectedEmail: null, selectionFocus: null, listRows: null, oldRows: false, threadEmailsCache: new Map() });
  });

  it('ticks nothing for a message without a row, and starts at the first one', () => {
    store().selectEmail(mine('z'));
    store().toggleEmailSelection(mine('z'));
    expect(ticked()).toEqual([]);
    store().selectRangeEmails(store().emails[1]);
    expect(ticked()).toEqual(['a', 'b']);
  });

  it('goes by where the message was read in a list of several accounts', () => {
    const stamped = { ...from('team', row('b')), sourceClientAccountId: 'login', sourceAccountId: 'team' };
    useEmailStore.setState({ emails: [mine('a'), stamped] });
    const linked = from('team', row('a'));
    store().selectEmail(linked);
    store().toggleEmailSelection(linked);
    expect(ticked()).toEqual([]);
    expect(store().lastSelectedEmailKey).toBeNull();
  });

  it('ticks a message of an unfolded conversation', () => {
    useEmailStore.setState({ threadEmailsCache: new Map([['thread-a', [mine('a'), mine('a2', 'thread-a')]]]) });
    store().toggleEmailSelection(mine('a2', 'thread-a'));
    expect(ticked()).toEqual(['a2']);
  });

  it('starts at the open message when that came before its list', () => {
    const emails = store().emails;
    useEmailStore.setState({ emails: [] });
    store().selectEmail(mine('b'));
    useEmailStore.setState({ emails });
    store().selectRangeEmails(emails[2]);
    expect(ticked()).toEqual(['b', 'c']);
  });

  it('starts at the open message again when the next one did not open', () => {
    const open = store().emails[1];
    store().selectEmail(open);
    store().beginOpenEmail(store().emails[3]);
    store().abandonOpenEmail(open);
    store().selectRangeEmails(store().emails[2]);
    expect(ticked()).toEqual(['b', 'c']);
  });
});
