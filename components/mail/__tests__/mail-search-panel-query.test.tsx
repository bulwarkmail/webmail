import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_SEARCH_FILTERS, type SearchFilters } from '@/lib/jmap/search-utils';
import { useEmailStore } from '@/stores/email-store';
import type { MailSearchBarProps } from '../mail-search-bar';

// The filter panels show the search bar's text as "Has the words". Their
// field writes it with the store's setter, not the bar's, which ignores an
// emptied text with no filter set; and their Clear empties it before the
// search runs, as the search reads it from the store.

vi.mock('@/components/email/mail-list-menus', () => ({ MailFolderMenu: () => null }));
vi.mock('@/components/email/mv-list-toolbar', () => ({ MvListToolbar: () => null }));
vi.mock('@/components/plugins/plugin-actions', () => ({ PluginActions: () => null }));
vi.mock('@/components/search/filter-panel-host', () => ({ FilterPanelHost: ({ children }: { children: React.ReactNode }) => <div>{children}</div> }));
vi.mock('@/stores/contact-store', () => {
  const state = { contacts: [], recentRecipients: [], directoryPrincipals: [], getAutocomplete: () => [] };
  const hook = (sel?: (s: typeof state) => unknown) => (typeof sel === 'function' ? sel(state) : state);
  hook.getState = () => state;
  return { useContactStore: hook };
});

const { renderMailSearchBar } = await import('../mail-search-bar');
const { useMailSearch } = await import('../use-mail-search');

function renderBar({ mvShell, searchQuery, searchFilters = {} }: { mvShell: boolean; searchQuery: string; searchFilters?: Partial<SearchFilters> }) {
  const calls: string[] = [];
  const record = (name: string) => vi.fn(async (...args: unknown[]) => { calls.push(args.length ? `${name}(${JSON.stringify(args[0])})` : name); });
  const props = {
    activeEmails: [], advancedSearch: record('advancedSearch'),
    clearSearchFilters: record('clearSearchFilters'), clearSelection: vi.fn(), client: {} as never, conversationRole: 'inbox',
    filterAnchor: null, flushAdvancedSearch: record('flushAdvancedSearch'), folderIsEmptyable: false, folderMenuEmpty: vi.fn(), folderMenuMarkAllRead: vi.fn(), folderMenuMarkRead: vi.fn(),
    handleAdvancedSearch: vi.fn(), handleAdvancedSearchDebounced: record('handleAdvancedSearchDebounced'),
    handleClearSearch: record('handleClearSearch'), handleCreateFolder: vi.fn(), handleEmptyFolder: vi.fn(), handleManualRefresh: vi.fn(),
    handleMarkAllFoldersRead: vi.fn(), handleMarkFolderRead: vi.fn(), handleSearch: vi.fn(), handleSelectContactSuggestion: vi.fn(),
    isAdvancedSearchOpen: true, isManualRefreshing: false, isMobile: false, isScheduledView: false, isUnifiedView: true,
    mailboxes: [], mobileSearchOpen: false, mvShell, renderSearchFolderSelect: () => <span />,
    runAdvancedSearchNow: record('runAdvancedSearchNow'), saveSearchButtons: null, savedSearchHelp: undefined, savedSearchHelpId: 'h',
    searchFilters: { ...DEFAULT_SEARCH_FILTERS, ...searchFilters }, searchQuery, selectAllEmails: vi.fn(), selectedEmailKeys: new Set(),
    selectedFolderHasUnread: false, selectedMailbox: 'inbox', setMobileSearchOpen: vi.fn(), setSearchFilters: record('setSearchFilters'),
    // The bar's handler, which drops an emptied text: the panels must not use it.
    setSearchQuery: record('setSearchQuery'), setStoreSearchQuery: record('setStoreSearchQuery'),
    t: ((key: string) => key) as never, toggleAdvancedSearch: vi.fn(),
  } satisfies MailSearchBarProps;
  render(<>{renderMailSearchBar(props)}</>);
  return { calls, props };
}

const wordsField = () => screen.getByLabelText('has_words') as HTMLInputElement;

describe('the default filter panel', () => {
  it('shows the bar text and empties it with the store setter, searching after the pause', () => {
    const { calls, props } = renderBar({ mvShell: false, searchQuery: 'invoice' });
    expect(wordsField().value).toBe('invoice');
    fireEvent.change(wordsField(), { target: { value: '' } });
    expect(calls).toEqual(['setStoreSearchQuery("")', 'handleAdvancedSearchDebounced']);
    expect(props.setSearchQuery).not.toHaveBeenCalled();
  });

  it('Clear all empties the text before the search runs, and the filters', () => {
    const { calls, props } = renderBar({ mvShell: false, searchQuery: 'invoice', searchFilters: { subject: 'march' } });
    fireEvent.click(screen.getByRole('button', { name: /clear_all/ }));
    expect(calls).toEqual(['setStoreSearchQuery("")', 'clearSearchFilters', 'runAdvancedSearchNow']);
    expect(props.handleClearSearch).not.toHaveBeenCalled();
  });

  it('offers Clear all for the text alone', () => {
    const { calls } = renderBar({ mvShell: false, searchQuery: 'invoice' });
    fireEvent.click(screen.getByRole('button', { name: /clear_all/ }));
    expect(calls).toEqual(['setStoreSearchQuery("")', 'clearSearchFilters', 'runAdvancedSearchNow']);
  });
});

describe('the Mountain View form', () => {
  it('shows the bar text and sets it with the store setter without searching', () => {
    const { calls, props } = renderBar({ mvShell: true, searchQuery: 'invoice' });
    expect(wordsField().value).toBe('invoice');
    fireEvent.change(wordsField(), { target: { value: '' } });
    expect(calls).toEqual(['setStoreSearchQuery("")']);
    expect(props.setSearchQuery).not.toHaveBeenCalled();
  });

  it('Clear empties the text before the search runs, and the filters', () => {
    const { calls, props } = renderBar({ mvShell: true, searchQuery: 'invoice', searchFilters: { from: 'bob' } });
    fireEvent.click(screen.getByRole('button', { name: 'clear' }));
    expect(calls).toEqual(['setStoreSearchQuery("")', 'clearSearchFilters', 'advancedSearch({})']);
    expect(props.handleClearSearch).not.toHaveBeenCalled();
  });
});

describe('submitting the filter panel with text typed in the search bar', () => {
  const advancedSearch = vi.fn().mockResolvedValue(undefined);
  const searchEmails = vi.fn().mockResolvedValue(undefined);

  beforeEach(() => {
    advancedSearch.mockClear();
    searchEmails.mockClear();
    useEmailStore.setState({
      searchQuery: '',
      searchFilters: { ...DEFAULT_SEARCH_FILTERS },
      isAdvancedSearchOpen: false,
      viewToken: 1,
      advancedSearch,
      searchEmails,
    } as never);
  });

  function LiveSearchBar({ isMobile = false }: { isMobile?: boolean }) {
    const searchQuery = useEmailStore((s) => s.searchQuery);
    const searchFilters = useEmailStore((s) => s.searchFilters);
    const isAdvancedSearchOpen = useEmailStore((s) => s.isAdvancedSearchOpen);
    const setStoreSearchQuery = useEmailStore((s) => s.setSearchQuery);
    const setSearchFilters = useEmailStore((s) => s.setSearchFilters);
    const clearSearchFilters = useEmailStore((s) => s.clearSearchFilters);
    const toggleAdvancedSearch = useEmailStore((s) => s.toggleAdvancedSearch);
    const [mobileSearchOpen, setMobileSearchOpen] = React.useState(isMobile);

    const search = useMailSearch({
      client: {} as never,
      activeAccountId: 'acc1',
      viewingAccountId: null,
      mailboxes: [],
      selectedMailbox: 'inbox',
      selectedKeyword: null,
      isUnifiedView: false,
      searchQuery,
      searchFilters,
      mvShell: false,
      cursorOnly: false,
      showCrossStarred: false,
      showListOnPhone: vi.fn(),
      handleMailboxSelect: vi.fn().mockResolvedValue(undefined),
      buildPopulatedUnifiedAccounts: vi.fn().mockResolvedValue([]),
      ask: {} as never,
    });

    return (
      <>
        {renderMailSearchBar({
          activeEmails: [],
          advancedSearch,
          clearSearchFilters,
          clearSelection: vi.fn(),
          client: {} as never,
          conversationRole: 'inbox',
          filterAnchor: null,
          flushAdvancedSearch: search.flushAdvancedSearch,
          folderIsEmptyable: false,
          folderMenuEmpty: vi.fn(),
          folderMenuMarkAllRead: vi.fn(),
          folderMenuMarkRead: vi.fn(),
          handleAdvancedSearch: search.handleAdvancedSearch,
          handleAdvancedSearchDebounced: search.handleAdvancedSearchDebounced,
          handleClearSearch: search.handleClearSearch,
          handleCreateFolder: vi.fn(),
          handleEmptyFolder: vi.fn(),
          handleManualRefresh: vi.fn(),
          handleMarkAllFoldersRead: vi.fn(),
          handleMarkFolderRead: vi.fn(),
          handleSearch: search.handleSearch,
          handleSelectContactSuggestion: search.handleSelectContactSuggestion,
          isAdvancedSearchOpen,
          isManualRefreshing: false,
          isMobile,
          isScheduledView: false,
          isUnifiedView: false,
          mailboxes: [],
          mobileSearchOpen,
          mvShell: false,
          renderSearchFolderSelect: () => <span />,
          runAdvancedSearchNow: search.runAdvancedSearchNow,
          saveSearchButtons: null,
          savedSearchHelp: undefined,
          savedSearchHelpId: 'h',
          searchFilters,
          searchQuery,
          selectAllEmails: vi.fn(),
          selectedEmailKeys: new Set(),
          selectedFolderHasUnread: false,
          selectedMailbox: 'inbox',
          setMobileSearchOpen,
          setSearchFilters,
          setSearchQuery: search.handleSearchQueryChange,
          setStoreSearchQuery,
          t: ((key: string) => key) as never,
          toggleAdvancedSearch,
        })}
        <span data-testid="mobile-open">{String(mobileSearchOpen)}</span>
        {isMobile && !mobileSearchOpen && (
          <button type="button" onClick={() => setMobileSearchOpen(true)}>reopen-mobile</button>
        )}
      </>
    );
  }

  it.each([false, true])('runs the search for an unsubmitted bar term when Filters is submitted (isMobile=%s)', (isMobile) => {
    render(<LiveSearchBar isMobile={isMobile} />);
    const bar = screen.getByRole('combobox') as HTMLInputElement;
    fireEvent.change(bar, { target: { value: 'invoice' } });
    fireEvent.blur(bar);
    fireEvent.click(screen.getByRole('button', { name: 'advanced_search.toggle_filters' }));

    expect(wordsField().value).toBe('invoice');
    expect(advancedSearch).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'search' }));

    expect(advancedSearch).toHaveBeenCalledTimes(1);
    expect(useEmailStore.getState().searchQuery).toBe('invoice');
    expect(useEmailStore.getState().isAdvancedSearchOpen).toBe(false);
    expect(screen.getByTestId('mobile-open').textContent).toBe('false');
  });

  it.each([false, true])('runs the search after removing a trailing space from an unsubmitted bar term (isMobile=%s)', (isMobile) => {
    render(<LiveSearchBar isMobile={isMobile} />);
    const bar = screen.getByRole('combobox') as HTMLInputElement;
    fireEvent.change(bar, { target: { value: 'invoice ' } });
    fireEvent.blur(bar);
    fireEvent.change(bar, { target: { value: 'invoice' } });
    fireEvent.blur(bar);
    fireEvent.click(screen.getByRole('button', { name: 'advanced_search.toggle_filters' }));

    expect(wordsField().value).toBe('invoice');
    expect(advancedSearch).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'search' }));

    expect(advancedSearch).toHaveBeenCalledTimes(1);
    expect(useEmailStore.getState().searchQuery).toBe('invoice');
    expect(useEmailStore.getState().isAdvancedSearchOpen).toBe(false);
    expect(screen.getByTestId('mobile-open').textContent).toBe('false');
  });

  it.each([false, true])('does not run when only spaces were typed in the bar before submitting Filters (isMobile=%s)', (isMobile) => {
    render(<LiveSearchBar isMobile={isMobile} />);
    const bar = screen.getByRole('combobox') as HTMLInputElement;
    fireEvent.change(bar, { target: { value: '   ' } });
    fireEvent.blur(bar);
    fireEvent.click(screen.getByRole('button', { name: 'advanced_search.toggle_filters' }));
    fireEvent.click(screen.getByRole('button', { name: 'search' }));

    expect(advancedSearch).not.toHaveBeenCalled();
  });

  it.each([false, true])('runs when the bar text is emptied or replaced with spaces after a filtered search and does not repeat once run (isMobile=%s)', (isMobile) => {
    useEmailStore.setState({ searchFilters: { ...DEFAULT_SEARCH_FILTERS, from: 'bob' } });
    render(<LiveSearchBar isMobile={isMobile} />);
    const bar = () => screen.getByRole('combobox') as HTMLInputElement;
    const ensureOpen = () => {
      if (isMobile && screen.getByTestId('mobile-open').textContent === 'false') {
        fireEvent.click(screen.getByRole('button', { name: 'reopen-mobile' }));
      }
    };

    fireEvent.change(bar(), { target: { value: 'invoice' } });
    fireEvent.blur(bar());
    fireEvent.submit(bar().closest('form')!);
    expect(advancedSearch).toHaveBeenCalledTimes(1);

    ensureOpen();
    fireEvent.change(bar(), { target: { value: '' } });
    fireEvent.blur(bar());
    fireEvent.click(screen.getByRole('button', { name: 'advanced_search.toggle_filters' }));
    fireEvent.click(screen.getByRole('button', { name: 'search' }));

    expect(advancedSearch).toHaveBeenCalledTimes(2);
    expect(useEmailStore.getState().searchQuery).toBe('');

    ensureOpen();
    fireEvent.change(bar(), { target: { value: '   ' } });
    fireEvent.blur(bar());
    fireEvent.click(screen.getByRole('button', { name: 'advanced_search.toggle_filters' }));
    fireEvent.click(screen.getByRole('button', { name: 'search' }));
    expect(advancedSearch).toHaveBeenCalledTimes(2);
  });

  it.each([false, true])('flushes a pending filter edit when the text did not change, and skips a duplicate run after debounce (isMobile=%s)', (isMobile) => {
    vi.useFakeTimers();
    try {
      render(<LiveSearchBar isMobile={isMobile} />);
      const bar = () => screen.getByRole('combobox') as HTMLInputElement;
      const ensureOpen = () => {
        if (isMobile && screen.getByTestId('mobile-open').textContent === 'false') {
          fireEvent.click(screen.getByRole('button', { name: 'reopen-mobile' }));
        }
      };

      fireEvent.change(bar(), { target: { value: 'invoice' } });
      fireEvent.blur(bar());
      fireEvent.submit(bar().closest('form')!);
      expect(searchEmails).toHaveBeenCalledTimes(1);

      ensureOpen();
      fireEvent.click(screen.getByRole('button', { name: 'advanced_search.toggle_filters' }));
      fireEvent.change(screen.getByLabelText('from'), { target: { value: 'bob' } });
      fireEvent.click(screen.getByRole('button', { name: 'search' }));
      expect(advancedSearch).toHaveBeenCalledTimes(1);

      ensureOpen();
      fireEvent.click(screen.getByRole('button', { name: 'advanced_search.toggle_filters' }));
      fireEvent.change(screen.getByLabelText('from'), { target: { value: 'alice' } });
      act(() => { vi.advanceTimersByTime(300); });
      expect(advancedSearch).toHaveBeenCalledTimes(2);

      fireEvent.click(screen.getByRole('button', { name: 'search' }));
      expect(advancedSearch).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not re-run when the bar term was blurred and then searched with Enter', () => {
    render(<LiveSearchBar />);
    const bar = screen.getByRole('combobox') as HTMLInputElement;
    fireEvent.change(bar, { target: { value: 'invoice' } });
    fireEvent.blur(bar);
    fireEvent.submit(bar.closest('form')!);
    expect(searchEmails).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: 'advanced_search.toggle_filters' }));
    fireEvent.click(screen.getByRole('button', { name: 'search' }));

    expect(advancedSearch).not.toHaveBeenCalled();
  });

  it('runs again when the view token changed even if the text matches an earlier search', () => {
    render(<LiveSearchBar />);
    const bar = screen.getByRole('combobox') as HTMLInputElement;
    fireEvent.change(bar, { target: { value: 'invoice' } });
    fireEvent.blur(bar);
    fireEvent.submit(bar.closest('form')!);
    expect(searchEmails).toHaveBeenCalledTimes(1);

    act(() => { useEmailStore.setState({ searchQuery: 'invoice', viewToken: 2 }); });
    fireEvent.click(screen.getByRole('button', { name: 'advanced_search.toggle_filters' }));
    fireEvent.click(screen.getByRole('button', { name: 'search' }));

    expect(advancedSearch).toHaveBeenCalledTimes(1);
  });

  it('does not run a stale bar term after switching folders', () => {
    render(<LiveSearchBar />);
    const bar = screen.getByRole('combobox') as HTMLInputElement;
    fireEvent.change(bar, { target: { value: 'invoice' } });
    fireEvent.blur(bar);

    act(() => { useEmailStore.setState({ searchQuery: '', viewToken: 2 }); });
    fireEvent.click(screen.getByRole('button', { name: 'advanced_search.toggle_filters' }));
    fireEvent.click(screen.getByRole('button', { name: 'search' }));

    expect(advancedSearch).not.toHaveBeenCalled();
  });
});
