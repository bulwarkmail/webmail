import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_SEARCH_FILTERS, type SearchFilters } from '@/lib/jmap/search-utils';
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

function renderBar({ mvShell, searchQuery, searchFilters = {} }: { mvShell: boolean; searchQuery: string; searchFilters?: Partial<SearchFilters> }) {
  const calls: string[] = [];
  const record = (name: string) => vi.fn(async (...args: unknown[]) => { calls.push(args.length ? `${name}(${JSON.stringify(args[0])})` : name); });
  const props = {
    activeEmails: [], advancedSearch: record('advancedSearch'), advancedSearchDebounceRef: { current: null },
    clearSearchFilters: record('clearSearchFilters'), clearSelection: vi.fn(), client: {} as never, conversationRole: 'inbox',
    filterAnchor: null, folderIsEmptyable: false, folderMenuEmpty: vi.fn(), folderMenuMarkAllRead: vi.fn(), folderMenuMarkRead: vi.fn(),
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
