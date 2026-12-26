import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_SEARCH_FILTERS } from '@/lib/jmap/search-utils';
import { useSearchHistoryStore } from '@/stores/search-history-store';

// Escape in the search box closes the innermost open thing first: the
// suggestions, then the filter panel, and only then the search. With the
// panel open it cleared the text and every filter, and left the panel open
// with its fields empty.

vi.mock('@/components/email/mail-list-menus', () => ({ MailFolderMenu: () => null }));
vi.mock('@/components/ui/avatar', () => ({ Avatar: () => null }));
vi.mock('@/components/plugins/plugin-actions', () => ({ PluginActions: () => null }));
vi.mock('@/components/search/filter-panel-host', () => ({ FilterPanelHost: ({ children }: { children: React.ReactNode }) => <div>{children}</div> }));
vi.mock('@/components/search/search-filter-panel', () => ({ SearchFilterPanel: () => <div>filter panel</div>, SELECT_CLASS: '' }));
vi.mock('@/hooks/use-config', () => ({ useConfig: () => ({ appName: 'Mail' }) }));
vi.mock('@/hooks/use-stalwart-admin', () => ({ useStalwartAdmin: () => false }));
vi.mock('@/i18n/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), back: vi.fn(), replace: vi.fn() }),
  usePathname: () => '/',
  Link: ({ children }: { children: React.ReactNode }) => children,
}));
vi.mock('@/stores/contact-store', () => {
  const state = {
    contacts: [], recentRecipients: [], directoryPrincipals: [],
    getAutocomplete: (query: string) => (query.startsWith('al') ? [{ name: 'Alice Doe', email: 'alice@example.com' }] : []),
  };
  const hook = (sel?: (s: typeof state) => unknown) => (typeof sel === 'function' ? sel(state) : state);
  hook.getState = () => state;
  return { useContactStore: hook };
});

const { renderMailSearchBar } = await import('../mail-search-bar');
const { MvTopBar } = await import('@/components/layout/mv-top-bar');

beforeEach(() => {
  useSearchHistoryStore.setState({ recentSearches: [] });
});

const field = () => screen.getByRole('combobox') as HTMLInputElement;
const escape = () => fireEvent.keyDown(field(), { key: 'Escape' });

/** The search bar above the list, with the filter panel's state held here. */
function ListSearch({ onClear }: { onClear: () => void }) {
  const [open, setOpen] = React.useState(true);
  const [query, setQuery] = React.useState('invoice');
  return renderMailSearchBar({
    activeEmails: [], advancedSearch: vi.fn(), advancedSearchDebounceRef: { current: null }, clearSearchFilters: vi.fn(),
    clearSelection: vi.fn(), client: null, conversationRole: 'inbox', filterAnchor: null, folderIsEmptyable: false,
    folderMenuEmpty: vi.fn(), folderMenuMarkAllRead: vi.fn(), folderMenuMarkRead: vi.fn(), handleAdvancedSearch: vi.fn(),
    handleAdvancedSearchDebounced: vi.fn(), handleClearSearch: async () => { onClear(); setQuery(''); },
    handleCreateFolder: vi.fn(), handleEmptyFolder: vi.fn(), handleManualRefresh: vi.fn(),
    handleMarkAllFoldersRead: vi.fn(), handleMarkFolderRead: vi.fn(), handleSearch: vi.fn(), handleSelectContactSuggestion: vi.fn(),
    isAdvancedSearchOpen: open, isManualRefreshing: false, isMobile: false, isScheduledView: false, isUnifiedView: false,
    mailboxes: [], mobileSearchOpen: false, mvShell: false, renderSearchFolderSelect: () => <span />, runAdvancedSearchNow: vi.fn(),
    saveSearchButtons: null, savedSearchHelp: undefined, savedSearchHelpId: 'h', searchFilters: { ...DEFAULT_SEARCH_FILTERS, from: 'bob@example.org' },
    searchQuery: query, selectAllEmails: vi.fn(), selectedEmailKeys: new Set(), selectedFolderHasUnread: false, selectedMailbox: 'inbox',
    setMobileSearchOpen: vi.fn(), setSearchFilters: vi.fn(), setSearchQuery: setQuery, setStoreSearchQuery: setQuery,
    t: ((key: string) => key) as never, toggleAdvancedSearch: () => setOpen((value) => !value),
  });
}

/** Mountain View's top bar, whose filter panel drops from its search field. */
function TopBarSearch({ onClear }: { onClear: () => void }) {
  const [open, setOpen] = React.useState(true);
  return (
    <MvTopBar
      showMenuButton={false}
      search={{
        query: 'invoice', onQueryChange: vi.fn(), onSubmit: vi.fn(), onClear, onSelectContact: vi.fn(),
        // No count, so the toggle's tint shows only whether the panel is open.
        onToggleFilters: () => setOpen((value) => !value), filtersOpen: open, activeFilterCount: 0,
      }}
    />
  );
}

describe.each([
  ['the search bar above the list', ListSearch, () => screen.queryByText('filter panel') !== null],
  ['the Mountain View top bar', TopBarSearch, () => screen.getByRole('button', { name: 'toggle_filters' }).className.includes('bg-primary/10')],
])('Escape in %s', (_name, Search, panelOpen) => {
  it('closes the suggestions, then the filter panel, and only then leaves the search', () => {
    const onClear = vi.fn();
    render(<Search onClear={onClear} />);
    fireEvent.change(field(), { target: { value: 'al' } });
    expect(screen.getByRole('listbox')).toBeInTheDocument();

    escape();
    expect(screen.queryByRole('listbox')).toBeNull();
    expect(panelOpen()).toBe(true);
    expect(onClear).not.toHaveBeenCalled();

    escape();
    expect(panelOpen()).toBe(false);
    expect(onClear).not.toHaveBeenCalled();

    escape();
    expect(onClear).toHaveBeenCalledTimes(1);
  });
});
