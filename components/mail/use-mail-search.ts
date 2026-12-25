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
import type { ConfirmFn } from "@/lib/mail-removal-confirm";
import { afterRequestDispatch } from "@/lib/after-request-dispatch";
import { generateUUID } from "@/lib/uuid";
import { useAuthStore } from "@/stores/auth-store";
import { useEmailStore } from "@/stores/email-store";
import { useSettingsStore } from "@/stores/settings-store";
import { useSearchHistoryStore } from "@/stores/search-history-store";
import { captureViewToken } from "@/stores/email/list-requests";
import { useEmailStoreApi } from "@/hooks/use-email-store-api";

type PromptFn = (options: { title: string; message?: string; placeholder?: string; defaultValue?: string; confirmText?: string }) => Promise<string | null>;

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
  confirmDialog: ConfirmFn;
  promptDialog: PromptFn;
}

/**
 * The mail search: the text query, a contact picked from its suggestions,
 * the advanced filters (run at once or debounced while typing), clearing it,
 * and the saved searches of the active login.
 */
export function useMailSearch({
  client, activeAccountId, viewingAccountId, mailboxes, selectedMailbox, selectedKeyword, isUnifiedView,
  searchQuery, searchFilters, mvShell, cursorOnly, showCrossStarred, showListOnPhone, handleMailboxSelect,
  buildPopulatedUnifiedAccounts, confirmDialog, promptDialog,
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
    openedSavedSearch !== null && state.viewToken === openedSavedSearch.viewToken);
  const savedSearchHelpId = useId();

  // Mountain View shows an open message in place of the list, so a search
  // started while reading would fill a list nobody can see. Close the
  // message first and show the results, as its back button would. (#1468)
  const showSearchResults = () => {
    if (!mvShell || cursorOnly || !emailStore.getState().selectedEmail) return;
    selectEmail(null);
  };

  const handleSearch = async (query: string) => {
    if (!client) return;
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
    showSearchResults();
    setSearchQuery("");
    setSearchFilters({ [field]: contact.email });
    await advancedSearch(client);
  };

  const handleClearSearch = async () => {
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
    showSearchResults();
    await advancedSearch(client);
  };

  const advancedSearchDebounceRef = useRef<NodeJS.Timeout | null>(null);
  const handleAdvancedSearchDebounced = useCallback(() => {
    if (advancedSearchDebounceRef.current) {
      clearTimeout(advancedSearchDebounceRef.current);
    }
    advancedSearchDebounceRef.current = setTimeout(() => {
      advancedSearchDebounceRef.current = null;
      if (client) advancedSearch(client);
    }, 300);
  }, [client, advancedSearch]);

  // Runs the search at once, dropping a run still waiting on the debounce.
  const runAdvancedSearchNow = async () => {
    if (advancedSearchDebounceRef.current) {
      clearTimeout(advancedSearchDebounceRef.current);
      advancedSearchDebounceRef.current = null;
    }
    await handleAdvancedSearch();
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

  const saveSearch = async (existing?: SavedSearch) => {
    if (!canSaveSearch || !activeAccountId) return;
    const state = emailStore.getState();
    const { pluginFilter, ...filters } = state.searchFilters;
    if (pluginFilter || state.viewingAccountId || state.isUnifiedView || state.selectedKeyword
      || (!state.searchQuery.trim() && isFilterEmpty(filters))) return;
    const criteria = { query: state.searchQuery, mailboxId: state.searchMailboxId, filters };
    const name = existing?.name ?? await promptDialog({
      title: tSaved("save"),
      placeholder: tSaved("name"),
      confirmText: tSaved("save"),
    });
    const latest = emailStore.getState();
    if (!name || latest.viewToken !== state.viewToken || latest.searchFilters.pluginFilter
      || useAuthStore.getState().activeAccountId !== activeAccountId) return;
    const id = existing?.id ?? generateUUID();
    changeSavedSearches((searches) => existing
      ? searches.map((search) => search.id === id ? { ...search, ...criteria } : search)
      : [...searches, { id, name, ...criteria }]);
    setOpenedSavedSearch({ id, accountId: activeAccountId, viewToken: state.viewToken });
  };

  const openSavedSearch = async (search: SavedSearch) => {
    if (!client || !activeAccountId || viewingAccountId) return;
    const folder = mailboxes.find((mailbox) => mailbox.id === selectedMailbox)
      ?? mailboxes.find((mailbox) => mailbox.role === "inbox" && !mailbox.isShared);
    if (!folder) return;
    selectAccountMailbox(null, folder.id);
    setScheduledView(false);
    setSearchMailboxId(search.mailboxId);
    setSearchQuery(search.query);
    setSearchFilters({ ...DEFAULT_SEARCH_FILTERS, ...search.filters });
    setOpenedSavedSearch({ id: search.id, accountId: activeAccountId, viewToken: emailStore.getState().viewToken });
    showListOnPhone();
    if (isFilterEmpty(search.filters)) {
      if (advancedSearchDebounceRef.current) clearTimeout(advancedSearchDebounceRef.current);
      advancedSearchDebounceRef.current = null;
      await searchEmails(client, search.query);
    } else {
      await runAdvancedSearchNow();
    }
  };

  const manageSavedSearch = async (search: SavedSearch, action: "rename" | "delete") => {
    if (action === "rename") {
      const name = await promptDialog({
        title: tSaved("rename"),
        placeholder: tSaved("name"),
        defaultValue: search.name,
        confirmText: tSaved("rename"),
      });
      if (name && name !== search.name) {
        changeSavedSearches((searches) => searches.map((item) => item.id === search.id ? { ...item, name } : item));
      }
    } else if (await confirmDialog({
      title: tSaved("delete"),
      message: tSaved("confirm_delete", { name: search.name }),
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
    savedSearches, selectedSavedSearch, canSaveSearch, savedSearchHelp, savedSearchHelpId, saveSearch,
    openSavedSearch, manageSavedSearch, handleSearch, handleSelectContactSuggestion, handleClearSearch,
    handleSearchQueryChange, goToStarred,
    handleAdvancedSearch, handleAdvancedSearchDebounced, runAdvancedSearchNow, advancedSearchDebounceRef,
  };
}
