import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_SEARCH_FILTERS } from '@/lib/jmap/search-utils';
import { useAuthStore } from '../auth-store';
import { useEmailStore } from '../email-store';

// The list kept for the next start, with tabs that have different logins open, and pop-outs.

const rows = (...subjects: string[]) => subjects.map((subject, i) => ({ id: `e${i}`, subject })) as never;
const lastTabWrote = (login: string) =>
  localStorage.setItem('auth-storage', JSON.stringify({ state: { isAuthenticated: true, activeAccountId: login }, version: 0 }));
const kept = () => JSON.parse(localStorage.getItem('email-snapshot') ?? 'null') as { account: string; emails: { subject: string }[] } | null;

describe('the list kept for the next start', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    localStorage.clear();
    useAuthStore.setState({ activeAccountId: 'a@x' });
    lastTabWrote('a@x');
    useEmailStore.setState({ mailboxes: [{ id: 'a', name: 'Inbox', role: 'inbox' }] as never, selectedMailbox: 'a', emails: rows('first') });
    vi.advanceTimersByTime(1500);
  });
  afterEach(() => {
    useEmailStore.setState({ mailboxes: [], emails: [], searchQuery: '', searchFilters: { ...DEFAULT_SEARCH_FILTERS } });
    useAuthStore.setState({ activeAccountId: null });
    vi.useRealTimers();
  });

  it('names the login whose rows it holds', () => {
    expect(kept()).toMatchObject({ account: 'a@x', emails: [{ subject: 'first' }] });
  });

  it('gets no rows of this tab once another tab opened another login', () => {
    lastTabWrote('b@x');
    useEmailStore.setState({ emails: rows('new mail', 'first') });
    vi.advanceTimersByTime(1500);
    expect(kept()).toMatchObject({ account: 'a@x', emails: [{ subject: 'first' }] });
  });

  it.each([
    ['words', { searchQuery: 'invoice' }],
    ['filters only', { searchFilters: { ...DEFAULT_SEARCH_FILTERS, from: 'ann@example.org' } }],
    ['a quick filter', { searchFilters: { ...DEFAULT_SEARCH_FILTERS, isUnread: true } }],
  ])('stays as it is while a search with %s is on', (_with, search) => {
    useEmailStore.setState({ ...search, emails: rows('hit') });
    vi.advanceTimersByTime(1500);
    expect(kept()?.emails.map((email) => email.subject)).toEqual(['first']);
  });

  it('waits for the list of a folder that is still loading', () => {
    useEmailStore.setState({ selectedMailbox: 'b', isLoading: true, emails: rows('opened from a link') });
    vi.advanceTimersByTime(1500);
    expect(kept()?.emails.map((email) => email.subject)).toEqual(['first']);
    // A delete that is answered meanwhile ends the loading state, not the wait.
    useEmailStore.setState({ isLoading: false, oldRows: true, emails: rows('of the folder before') });
    vi.advanceTimersByTime(1500);
    expect(kept()?.emails.map((email) => email.subject)).toEqual(['first']);
    useEmailStore.setState({ isLoading: false, oldRows: false, emails: rows('opened from a link', 'second') });
    vi.advanceTimersByTime(1500);
    expect(kept()?.emails.map((email) => email.subject)).toEqual(['opened from a link', 'second']);
  });

  it('stays as it is while a pop-out shows one message of the folder', () => {
    useEmailStore.setState({ emails: rows('first', 'second') });
    vi.advanceTimersByTime(1500);
    window.history.replaceState(null, '', '/en/popout/message/e1');
    try {
      useEmailStore.setState({ emails: rows('second') });
      vi.advanceTimersByTime(1500);
    } finally {
      window.history.replaceState(null, '', '/');
    }
    expect(kept()?.emails.map((email) => email.subject)).toEqual(['first', 'second']);
  });
});
