"use client";

import { useShallow } from "zustand/react/shallow";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { useTranslations } from "next-intl";
import { CROSS_VIEW_IDS, type Mailbox } from "@/lib/jmap/types";
import type { IJMAPClient } from "@/lib/jmap/client-interface";
import { isFilterEmpty, DEFAULT_SEARCH_FILTERS, type SavedSearch, type SearchFilters } from "@/lib/jmap/search-utils";
import type { ContactSearchField } from "@/components/search/search-box";
import type { ContactSuggestion } from "@/lib/search-suggestions";
import type { UnifiedAccountClient } from "@/lib/unified-mailbox";
import type { MailAsk } from "@/components/email/mail-ask";
import { afterRequestDispatch } from "@/lib/after-request-dispatch";
import { generateUUID } from "@/lib/uuid";
import { currentStoreEpoch } from "@/lib/store-epoch";
import type { ComposerCloseOutcome } from "@/components/email/email-composer";
import { useAuthStore } from "@/stores/auth-store";
import { useEmailStore } from "@/stores/email-store";
import { useSettingsStore } from "@/stores/settings-store";
import { useSearchHistoryStore } from "@/stores/search-history-store";
import { captureViewToken } from "@/stores/email/list-requests";
import { useEmailStoreApi } from "@/hooks/use-email-store-api";

interface MailSearchOptions {
  client: IJMAPClient | null;
  activeAccountId: string | null;
  viewingAccountId: string | null;
  mailboxes: Mailbox[];
  selectedMailbox: string;
  selectedKeyword: string | null;
  isUnifiedView: boolean;
  searchQuery: string;
  searchFilters: SearchFilters;
  mvShell: boolean;
  /** Mountain View's list cursor is on a row that isn't open. */
  cursorOnly: boolean;
  showCrossStarred: boolean;
  showListOnPhone: () => void;
  handleMailboxSelect: (mailboxId: string) => Promise<void>;
  buildPopulatedUnifiedAccounts: () => Promise<UnifiedAccountClient[]>;
  ask: MailAsk;
  /** Closes a non-floating composer before switching the list to a saved search. */
  beforeLeaveList?: (proceed: () => void | Promise<void>) => Promise<ComposerCloseOutcome>;
}

const runDirectly = (proceed: () => void | Promise<void>): Promise<ComposerCloseOutcome> =>
  Promise.resolve(proceed()).then(() => 'closed');

/**
 * The mail search: the text query, a contact picked from its suggestions,
 * the advanced filters (run at once or debounced while typing), clearing it,
 * and the saved searches of the active login.
 */
export function useMailSearch({
  client, activeAccountId, viewingAccountId, mailboxes, selectedMailbox, selectedKeyword, isUnifiedView,
  searchQuery, searchFilters, mvShell, cursorOnly, showCrossStarred, showListOnPhone, handleMailboxSelect,
  buildPopulatedUnifiedAccounts, ask, beforeLeaveList = runDirectly,
}: MailSearchOptions) {
  const emailStore = useEmailStoreApi();
  const tSaved = useTranslations("saved_searches");
  const {
    setSearchQuery, setSearchFilters, clearSearchFilters, advancedSearch, searchEmails, selectEmail, fetchEmails,
    fetchUnifiedEmails: fetchUnifiedEmailsAction, fetchCrossView: fetchCrossViewAction, selectAccountMailbox,
    setScheduledView, setSearchMailboxId,
  } = useEmailStore(useShallow((state) => ({
    setSearchQuery: state.setSearchQuery, setSearchFilters: state.setSearchFilters,
    clearSearchFilters: state.clearSearchFilters, advancedSearch: state.advancedSearch,
    searchEmails: state.searchEmails, selectEmail: state.selectEmail, fetchEmails: state.fetchEmails,
    fetchUnifiedEmails: state.fetchUnifiedEmails, fetchCrossView: state.fetchCrossView,
    selectAccountMailbox: state.selectAccountMailbox, setScheduledView: state.setScheduledView,
    setSearchMailboxId: state.setSearchMailboxId,
  })));
  const savedSearches = useSettingsStore((state) => activeAccountId ? state.savedSearches?.[activeAccountId] : undefined);
  const [openedSavedSearch, setOpenedSavedSearch] = useState<{ id: string; accountId: string; viewToken: number } | null>(null);
  const isOpenedSavedSearchView = useEmailStore((state) =>
    openedSavedSearch !== null && state.viewToken === openedSavedSearch.viewToken
    && (!!state.searchQuery || !isFilterEmpty(state.searchFilters)));
  const savedSearchHelpId = useId();

  // Mountain View shows an open message in place of the list, so a search
  // started while reading would fill a list nobody can see. Close the
  // message first and show the results, as its back button would. (#1468)
  const showSearchResults = () => {
    if (!mvShell || cursorOnly || !emailStore.getState().selectedEmail) return;
    selectEmail(null);
  };

  const advancedSearchDebounceRef = useRef<NodeJS.Timeout | null>(null);

  const clearPendingDebounce = () => {
    if (advancedSearchDebounceRef.current) {
      clearTimeout(advancedSearchDebounceRef.current);
      advancedSearchDebounceRef.current = null;
    }
  };

  const handleSearch = async (query: string) => {
    if (!client) return;
    clearPendingDebounce();
    showSearchResults();
    // Nothing the mail view renders from is written before the request has
    // left (see afterRequestDispatch): searchEmails records the query itself,
    // and the history entry only feeds the suggestion dropdown.
    afterRequestDispatch(() => useSearchHistoryStore.getState().addRecentSearch(query));
    if (!isFilterEmpty(searchFilters)) {
      // advancedSearch reads the query from the store.
      setSearchQuery(query);
      await advancedSearch(client);
    } else {
      await searchEmails(client, query);
    }
  };

  // A contact picked from the search-bar suggestions (#845) becomes a
  // from:/to: filter — the typed text was only ever the lookup key, so it is
  // dropped rather than ANDed into the query as a full-text term.
  const handleSelectContactSuggestion = async (contact: ContactSuggestion, field: ContactSearchField) => {
    if (!client) return;
    clearPendingDebounce();
    showSearchResults();
    setSearchQuery("");
    setSearchFilters({ [field]: contact.email });
    await advancedSearch(client);
  };

  const handleClearSearch = async () => {
    clearPendingDebounce();
    setOpenedSavedSearch(null);
    setSearchQuery("");
    clearSearchFilters();
    if (!client) return;
    // In unified view the active "mailbox" is a virtual role or cross view, so
    // refresh via the unified fan-out instead of fetchEmails.
    if (isUnifiedView) {
      const isSameView = captureViewToken(emailStore.getState);
      const populated = await buildPopulatedUnifiedAccounts();
      if (!isSameView()) return;
      const role = emailStore.getState().unifiedRole;
      const cross = emailStore.getState().crossView;
      if (role) {
        await fetchUnifiedEmailsAction(populated, role);
      } else if (cross) {
        await fetchCrossViewAction(populated, cross);
      }
      return;
    }
    if (selectedMailbox) {
      await fetchEmails(client, selectedMailbox);
    }
  };

  // The box hands over its text when focus leaves it. A box emptied by hand
  // with no filter left keeps the search in force until Enter, Escape, its
  // clear button or the list's "Clear search": focus leaves it on the way to
  // a result, a folder or that button, and ending the search there loaded
  // the folder under the click (two list requests for a folder switch, and
  // the button gone before its click landed). With a filter set the text is
  // handed over, as the filter search reads it.
  const handleSearchQueryChange = (query: string) => {
    const state = emailStore.getState();
    if (!query.trim() && state.searchQuery.trim() && isFilterEmpty(state.searchFilters)) return;
    setSearchQuery(query);
  };

  // Starred for Mountain View: the "All starred" view when the user has one, otherwise
  // the advanced-search star toggle, which shows the same messages as a
  // search. Used by `g s` and by Mountain View's Starred row.
  const goToStarred = () => {
    if (showCrossStarred) {
      void handleMailboxSelect(CROSS_VIEW_IDS.starred);
      return;
    }
    setSearchFilters({ ...DEFAULT_SEARCH_FILTERS, isStarred: true });
    void handleAdvancedSearch();
  };

  const handleAdvancedSearch = async () => {
    if (!client) return;
    clearPendingDebounce();
    showSearchResults();
    await advancedSearch(client);
  };

  const handleAdvancedSearchDebounced = useCallback(() => {
    if (advancedSearchDebounceRef.current) {
      clearTimeout(advancedSearchDebounceRef.current);
    }
    advancedSearchDebounceRef.current = setTimeout(() => {
      advancedSearchDebounceRef.current = null;
      if (!client) return;
      advancedSearch(client);
    }, 300);
  }, [client, advancedSearch]);

  // An explicit submit retries even a cancelled search. An empty panel only
  // needs a run when clearing the last criterion is still waiting on the timer.
  const flushAdvancedSearch = async () => {
    const { searchQuery, searchFilters } = emailStore.getState();
    if (advancedSearchDebounceRef.current || searchQuery.trim() || !isFilterEmpty(searchFilters)) {
      await handleAdvancedSearch();
    }
  };

  const selectedSavedSearch = openedSavedSearch && openedSavedSearch.accountId === activeAccountId
    && isOpenedSavedSearchView
    ? savedSearches?.find((search) => search.id === openedSavedSearch.id)
    : undefined;
  const savedSearchScopeAvailable = !!activeAccountId && !viewingAccountId && !isUnifiedView && !selectedKeyword;
  const savedSearchHelp = searchFilters.pluginFilter
    ? tSaved("plugin_filter")
    : !savedSearchScopeAvailable ? tSaved("account_scope") : undefined;
  const canSaveSearch = !!client && !savedSearchHelp && (!!searchQuery.trim() || !isFilterEmpty(searchFilters));

  const changeSavedSearches = (change: (searches: SavedSearch[]) => SavedSearch[]) => {
    if (!activeAccountId || useAuthStore.getState().activeAccountId !== activeAccountId) return;
    const { savedSearches, updateSetting } = useSettingsStore.getState();
    const current = savedSearches[activeAccountId] ?? [];
    updateSetting("savedSearches", { ...savedSearches, [activeAccountId]: change(current) }, { internal: true });
  };

  // What the search was when Save was pressed, while its name is typed in the button's place.
  const [searchToName, setSearchToName] = useState<{ viewToken: number; criteria: Omit<SavedSearch, "id" | "name"> } | null>(null);
  const storeSearch = ({ viewToken, criteria }: NonNullable<typeof searchToName>, named: { existing: SavedSearch } | { name: string }) => {
    const latest = emailStore.getState();
    const ended = !latest.searchQuery && isFilterEmpty(latest.searchFilters);
    if (!activeAccountId || ended || latest.viewToken !== viewToken || latest.searchFilters.pluginFilter
      || useAuthStore.getState().activeAccountId !== activeAccountId) return;
    const id = "existing" in named ? named.existing.id : generateUUID();
    changeSavedSearches((searches) => "existing" in named
      ? searches.map((search) => search.id === id ? { ...search, ...criteria } : search)
      : [...searches, { id, name: named.name, ...criteria }]);
    setOpenedSavedSearch({ id, accountId: activeAccountId, viewToken });
  };
  const saveSearch = (existing?: SavedSearch) => {
    if (!canSaveSearch || !activeAccountId) return;
    const state = emailStore.getState();
    const { pluginFilter, ...filters } = state.searchFilters;
    if (pluginFilter || state.viewingAccountId || state.isUnifiedView || state.selectedKeyword
      || (!state.searchQuery.trim() && isFilterEmpty(filters))) return;
    const search = { viewToken: state.viewToken, criteria: { query: state.searchQuery, mailboxId: state.searchMailboxId, filters } };
    if (existing) storeSearch(search, { existing });
    else setSearchToName(search);
  };
  const searchNaming = searchToName && {
    onSave: (name: string) => storeSearch(searchToName, { name }),
    onClose: () => setSearchToName(null),
  };

  const openSavedSearch = async (search: SavedSearch) => {
    if (!client || !activeAccountId || viewingAccountId) return;
    const folder = mailboxes.find((mailbox) => mailbox.id === selectedMailbox)
      ?? mailboxes.find((mailbox) => mailbox.role === "inbox" && !mailbox.isShared);
    if (!folder) return;
    const epoch = currentStoreEpoch();
    await beforeLeaveList(async () => {
      if (currentStoreEpoch() !== epoch) return;
      const auth = useAuthStore.getState();
      const liveClient = auth.client;
      const liveAccountId = auth.activeAccountId;
      const liveState = emailStore.getState();
      if (!liveClient || !liveAccountId || liveState.viewingAccountId) return;
      const liveFolder = liveState.mailboxes.find((mailbox) => mailbox.id === liveState.selectedMailbox)
        ?? liveState.mailboxes.find((mailbox) => mailbox.role === "inbox" && !mailbox.isShared);
      if (!liveFolder) return;
      selectAccountMailbox(null, liveFolder.id);
      setScheduledView(false);
      setSearchMailboxId(search.mailboxId);
      setSearchQuery(search.query);
      setSearchFilters({ ...DEFAULT_SEARCH_FILTERS, ...search.filters });
      setOpenedSavedSearch({ id: search.id, accountId: liveAccountId, viewToken: emailStore.getState().viewToken });
      showListOnPhone();
      if (isFilterEmpty(search.filters)) {
        clearPendingDebounce();
        await searchEmails(liveClient, search.query);
      } else {
        await handleAdvancedSearch();
      }
    });
  };

  const renameSavedSearch = (search: SavedSearch, name: string) => {
    changeSavedSearches((searches) => searches.map((item) => item.id === search.id ? { ...item, name } : item));
  };
  const deleteSavedSearch = async (search: SavedSearch, at: string) => {
    if (await ask.confirm({
      at,
      title: tSaved("delete"),
      message: tSaved("confirm_delete", { name: search.name }),
      messageOnly: true,
      confirmText: tSaved("delete"),
      variant: "destructive",
    })) {
      changeSavedSearches((searches) => searches.filter((item) => item.id !== search.id));
    }
  };

  useEffect(() => {
    return () => {
      if (advancedSearchDebounceRef.current) {
        clearTimeout(advancedSearchDebounceRef.current);
      }
    };
  }, []);

  return {
    savedSearches, selectedSavedSearch, canSaveSearch, savedSearchHelp, savedSearchHelpId, saveSearch, searchNaming,
    openSavedSearch, renameSavedSearch, deleteSavedSearch, handleSearch, handleSelectContactSuggestion, handleClearSearch,
    handleSearchQueryChange, goToStarred,
    handleAdvancedSearch, handleAdvancedSearchDebounced, runAdvancedSearchNow: handleAdvancedSearch, flushAdvancedSearch,
  };
}
