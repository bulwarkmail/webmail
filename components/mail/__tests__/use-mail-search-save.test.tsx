import { act, renderHook } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import type { IJMAPClient } from '@/lib/jmap/client-interface';
import { useAuthStore } from '@/stores/auth-store';
import { useEmailStore } from '@/stores/email-store';
import { withoutGoneFolder } from '@/stores/email/list-requests';
import { useSettingsStore } from '@/stores/settings-store';
import { useMailSearch } from '../use-mail-search';

// "Save" keeps the search as it was pressed, while its name is typed.

const client = {} as IJMAPClient;
const useSearch = () => {
  const { searchQuery, searchFilters, selectedMailbox } = useEmailStore();
  return useMailSearch({
    client, activeAccountId: 'me', viewingAccountId: null, mailboxes: [], selectedMailbox, selectedKeyword: null, isUnifiedView: false,
    searchQuery, searchFilters, mvShell: false, cursorOnly: false, showCrossStarred: false, showListOnPhone: vi.fn(), handleMailboxSelect: vi.fn(),
    buildPopulatedUnifiedAccounts: vi.fn(), ask: {} as never,
  });
};
const saved = () => useSettingsStore.getState().savedSearches.me ?? [];

beforeEach(() => {
  useAuthStore.setState({ activeAccountId: 'me', client });
  useSettingsStore.setState({ savedSearches: {} });
  useEmailStore.setState({ ...useEmailStore.getInitialState(), selectedMailbox: 'projects', searchMailboxId: 'projects', searchQuery: 'report' }, true);
});

it.each([
  ['is saved under its name', () => {}, ['Reports']],
  ['is not saved once its folder is gone', () => useEmailStore.setState((state) => ({ ...withoutGoneFolder(state), selectedMailbox: 'inbox' })), []],
])('a search %s', (_what, meanwhile, names) => {
  const { result } = renderHook(useSearch);
  act(() => result.current.saveSearch());
  act(() => { meanwhile(); });
  act(() => { if (result.current.searchNaming) result.current.searchNaming.onSave('Reports'); });
  expect(saved().map((search) => search.name)).toEqual(names);
});
