import { act, fireEvent, render, screen, within } from '@testing-library/react';
import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ContactHit, MailHit, SearchOutcome } from '@/lib/global-search/types';
import { emptyOutcome } from '@/lib/global-search/types';
import { parseSearchQuery } from '@/lib/global-search/query-parser';
import { useGlobalSearchStore } from '@/stores/global-search-store';
import { useProTabStore } from '@/stores/pro-tab-store';
import { useSearchHistoryStore } from '@/stores/search-history-store';

const openHit = vi.fn();
vi.mock('@/lib/global-search/open-hit', () => ({ openHit: (...args: unknown[]) => openHit(...args) }));

const searchState: {
  outcome: SearchOutcome;
  parsed: ReturnType<typeof parseSearchQuery>;
  isSearching: boolean;
  isEmpty: boolean;
} = {
  outcome: emptyOutcome(),
  parsed: parseSearchQuery(''),
  isSearching: false,
  isEmpty: true,
};
vi.mock('@/hooks/use-global-search', () => ({
  useGlobalSearch: () => ({ ...searchState, rerun: vi.fn(), loadMoreMail: vi.fn(), mailLimit: 25 }),
}));

vi.mock('@/stores/account-store', () => {
  const state = {
    accounts: [
      { id: 'login-a', label: 'Work', email: 'a@x', isConnected: true },
      { id: 'login-b', label: 'Home', email: 'b@x', isConnected: true },
    ],
  };
  const hook = (sel?: (s: typeof state) => unknown) => (typeof sel === 'function' ? sel(state) : state);
  hook.getState = () => state;
  return { useAccountStore: hook };
});

import { CommandPalette } from '../command-palette-modal';

/** As the host draws it in Pro (`proShell`), where a search has a tab of its own. */
function GlobalSearchPalette({ proShell = true }: { proShell?: boolean }) {
  const open = useGlobalSearchStore((s) => s.isOpen);
  return open ? <CommandPalette proShell={proShell} onClose={useGlobalSearchStore.getState().closePalette} onShowShortcuts={() => {}} /> : null;
}

function mailHit(id: string, title: string): MailHit {
  return {
    kind: 'mail', localAccountId: 'login-a', jmapAccountId: 'j', id, accountLabel: 'Work',
    title, subtitle: 'Inbox', date: '2026-01-01T00:00:00Z', source: 'remote',
    email: { id } as MailHit['email'], snippet: null,
  };
}

function contactHit(id: string, title: string): ContactHit {
  return {
    kind: 'contacts', localAccountId: 'login-a', jmapAccountId: 'j', id, accountLabel: 'Work',
    title, subtitle: 'Personal', date: null, source: 'remote',
    contact: { id } as ContactHit['contact'], storeId: `login-a::${id}`,
  };
}

describe('searching in the palette', () => {
  beforeEach(() => {
    openHit.mockReset();
    useGlobalSearchStore.setState({ isOpen: true, query: '', scope: 'all', accountId: null });
    useSearchHistoryStore.setState({ recentSearches: [] });
    searchState.outcome = emptyOutcome();
    searchState.parsed = parseSearchQuery('');
    searchState.isSearching = false;
    searchState.isEmpty = true;
  });

  it('shows recent searches for an empty query and re-fills the input from one', () => {
    useSearchHistoryStore.setState({ recentSearches: ['zebra report'] });
    render(<GlobalSearchPalette />);
    fireEvent.click(screen.getByText('zebra report'));
    expect(useGlobalSearchStore.getState().query).toBe('zebra report');
  });

  it('groups hits by kind and opens a clicked row', () => {
    useGlobalSearchStore.setState({ query: 'zeb' });
    searchState.parsed = parseSearchQuery('zeb');
    searchState.isEmpty = false;
    const outcome = emptyOutcome();
    outcome.hits.mail = [mailHit('m1', 'Zebra subject')];
    outcome.hits.contacts = [contactHit('c1', 'Zebra Person')];
    outcome.status.mail.status = 'done';
    outcome.status.contacts.status = 'done';
    searchState.outcome = outcome;
    render(<GlobalSearchPalette />);

    expect(screen.getByText('Zebra subject')).toBeInTheDocument();
    expect(screen.getByText('Zebra Person')).toBeInTheDocument();

    fireEvent.click(screen.getByText('Zebra Person'));
    expect(openHit).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'contacts', id: 'c1', storeId: 'login-a::c1' }),
      expect.objectContaining({ proShell: true }),
    );
    expect(useGlobalSearchStore.getState().isOpen).toBe(false);
    expect(useSearchHistoryStore.getState().recentSearches).toContain('zeb');
  });

  it('shows a per-account error row', () => {
    useGlobalSearchStore.setState({ query: 'zeb' });
    searchState.parsed = parseSearchQuery('zeb');
    searchState.isEmpty = false;
    const outcome = emptyOutcome();
    outcome.status.mail.status = 'done';
    outcome.status.mail.errors = [{ localAccountId: 'login-b', accountLabel: 'Home', message: 'timeout' }];
    searchState.outcome = outcome;
    render(<GlobalSearchPalette />);
    expect(screen.getByText('account_error')).toBeInTheDocument();
  });

  it('Enter in the input opens a search tab with the query', () => {
    useGlobalSearchStore.setState({ query: 'zebra report', scope: 'mail' });
    searchState.parsed = parseSearchQuery('zebra report');
    searchState.isEmpty = false;
    render(<GlobalSearchPalette />);
    const input = screen.getByRole('combobox', { name: 'title' });
    fireEvent.keyDown(input, { key: 'Enter' });
    const tab = useProTabStore.getState().tabs.find((t) => t.kind === 'search');
    expect(tab?.searchData).toMatchObject({ query: 'zebra report', scope: 'mail', accountId: null });
    expect(useGlobalSearchStore.getState().isOpen).toBe(false);
  });

  // A combobox: the focus stays in the field and the arrow keys move the
  // highlight a screen reader follows through aria-activedescendant.
  it('ArrowDown highlights the results while the focus stays in the field', () => {
    useGlobalSearchStore.setState({ query: 'zeb' });
    searchState.parsed = parseSearchQuery('zeb');
    searchState.isEmpty = false;
    const outcome = emptyOutcome();
    outcome.hits.mail = [mailHit('m1', 'Zebra subject'), mailHit('m2', 'Second')];
    outcome.status.mail.status = 'done';
    searchState.outcome = outcome;
    render(<GlobalSearchPalette />);
    const input = screen.getByRole('combobox', { name: 'title' });
    const listbox = screen.getByRole('listbox');
    expect(input).toHaveAttribute('aria-controls', listbox.id);
    expect(screen.getByRole('group', { name: 'scope_mail' })).toBeInTheDocument();
    // All results come first, so Enter never opens one that has just moved there.
    const [all, first, second] = within(listbox).getAllByRole('option');
    expect(all).toHaveTextContent('show_all');
    expect(all).toHaveAttribute('aria-selected', 'true');
    expect(first).toHaveAttribute('aria-selected', 'false');

    input.focus();
    fireEvent.keyDown(input, { key: 'ArrowDown' });
    expect(input).toHaveFocus();
    expect(input).toHaveAttribute('aria-activedescendant', first.id);
    expect(first).toHaveAttribute('aria-selected', 'true');
    expect(first).toHaveTextContent('Zebra subject');
    fireEvent.keyDown(input, { key: 'ArrowDown' });
    expect(input).toHaveAttribute('aria-activedescendant', second.id);
    expect(second).toHaveAttribute('aria-selected', 'true');
    expect(first).toHaveAttribute('aria-selected', 'false');

    fireEvent.keyDown(input, { key: 'Enter' });
    expect(openHit).toHaveBeenCalledWith(expect.objectContaining({ id: 'm2' }), expect.anything());
  });

  it('highlights no result by itself in the standard layout, which has no tab for all of them', () => {
    useGlobalSearchStore.setState({ query: 'zeb' });
    searchState.parsed = parseSearchQuery('zeb');
    const outcome = emptyOutcome();
    outcome.hits.mail = [mailHit('m1', 'Zebra subject')];
    outcome.status.mail.status = 'done';
    searchState.outcome = outcome;
    render(<GlobalSearchPalette proShell={false} />);
    const input = screen.getByRole('combobox', { name: 'title' });
    const [only] = within(screen.getByRole('listbox')).getAllByRole('option');
    expect(only).toHaveTextContent('Zebra subject');
    expect(input).not.toHaveAttribute('aria-activedescendant');
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(openHit).not.toHaveBeenCalled();
    fireEvent.keyDown(input, { key: 'ArrowDown' });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(openHit).toHaveBeenCalledWith(expect.objectContaining({ id: 'm1' }), expect.objectContaining({ proShell: false }));
  });

  it('keeps the focus inside and gives it back on close', () => {
    useGlobalSearchStore.setState({ isOpen: false });
    const opener = document.createElement('button');
    document.body.appendChild(opener);
    opener.focus();
    const { rerender } = render(<GlobalSearchPalette />);
    act(() => { useGlobalSearchStore.setState({ isOpen: true }); });
    rerender(<GlobalSearchPalette />);
    const input = screen.getByRole('combobox', { name: 'title' });
    expect(input).toHaveFocus();
    // Shift+Tab from the first control wraps to the last one in the dialog.
    fireEvent.keyDown(input, { key: 'Tab', shiftKey: true });
    expect(screen.getByRole('dialog')).toContainElement(document.activeElement as HTMLElement);
    fireEvent.keyDown(document.activeElement as HTMLElement, { key: 'Escape' });
    expect(useGlobalSearchStore.getState().isOpen).toBe(false);
    rerender(<GlobalSearchPalette />);
    expect(opener).toHaveFocus();
    opener.remove();
  });

  it('Escape closes the palette', () => {
    render(<GlobalSearchPalette />);
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    expect(useGlobalSearchStore.getState().isOpen).toBe(false);
  });

  it('scope chips come with something typed, and update the store scope', () => {
    const { rerender } = render(<GlobalSearchPalette />);
    expect(screen.queryByRole('radio')).toBeNull();
    act(() => useGlobalSearchStore.setState({ query: 'zeb' }));
    rerender(<GlobalSearchPalette />);
    fireEvent.click(screen.getByRole('radio', { name: 'scope_files' }));
    expect(useGlobalSearchStore.getState().scope).toBe('files');
  });
});
