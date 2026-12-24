import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import type { SearchScope } from '@/lib/global-search/query-parser';

/**
 * State of the palette (components/command-palette), which holds the commands and the
 * global search (#641). One modal for both layouts; the search tab keeps its own results per tab through
 * `useGlobalSearch`, so only what the palette needs lives here. The last scope
 * is remembered across reloads; the account chip and the query are not.
 */
interface GlobalSearchState {
  isOpen: boolean;
  query: string;
  scope: SearchScope;
  /** `AccountEntry.id` to restrict to, or null for every login. */
  accountId: string | null;
  openPalette: (initialQuery?: string) => void;
  closePalette: () => void;
  togglePalette: () => void;
  setQuery: (query: string) => void;
  setScope: (scope: SearchScope) => void;
  setAccountId: (accountId: string | null) => void;
}

const SCOPES: readonly SearchScope[] = ['all', 'mail', 'contacts', 'calendar', 'files'];

export const useGlobalSearchStore = create<GlobalSearchState>()(
  persist(
    (set, get) => ({
      isOpen: false,
      query: '',
      scope: 'all',
      accountId: null,

      // Fresh each time: it lists the commands until something is typed.
      openPalette: (initialQuery = '') => set({ isOpen: true, query: initialQuery }),
      closePalette: () => set({ isOpen: false }),
      togglePalette: () => (get().isOpen ? get().closePalette() : get().openPalette()),
      setQuery: (query) => set({ query }),
      setScope: (scope) => set({ scope: SCOPES.includes(scope) ? scope : 'all' }),
      setAccountId: (accountId) => set({ accountId }),
    }),
    {
      name: 'global-search',
      version: 1,
      partialize: (state) => ({ scope: state.scope }),
      merge: (persisted, current) => {
        const saved = persisted as Partial<GlobalSearchState> | undefined;
        const scope = saved?.scope && SCOPES.includes(saved.scope) ? saved.scope : 'all';
        return { ...current, scope };
      },
    },
  ),
);
