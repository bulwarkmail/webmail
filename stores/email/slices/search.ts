import { afterRequestDispatch } from "@/lib/after-request-dispatch";
import { useSettingsStore, getMessageListOrderFor } from "@/stores/settings-store";
import { DEFAULT_SEARCH_FILTERS, buildJMAPFilter, isFilterEmpty, isPluginMessageList, textFilter } from "@/lib/jmap/search-utils";
import { knownTagIds } from "@/lib/known-tag-ids";
import { emailHooks } from "@/lib/plugin-hooks";
import { searchUnifiedEmails, advancedSearchUnifiedEmails, searchCrossViewEmails, advancedSearchCrossViewEmails, fetchTagEmails, searchAcrossAccounts, advancedSearchAcrossAccounts, emailsByIdAcrossAccounts } from "@/lib/unified-mailbox";
import { isAllFoldersSearchScope } from "@/lib/search-scope-folders";
import { buildTagViewAccountClients, buildUnifiedAccountClients, tagViewAccounts, unifiedScopeOptions } from "@/stores/email/account-clients";
import { beginEmailListRequest, dropPageOnSearchEdit } from "@/stores/email/list-requests";
import { mailboxesInView, resolveActionClient, resolveActionMailboxes } from "@/stores/email/routing";
import { NO_SELECTION } from "@/stores/email/row-patches";
import { prepareFetchedRows } from "@/stores/email/scheduled";
import { acrossAccountsSearchOptions, currentSearchScopeDefault, pluginSearchResultIds, transformSearch, withSnippetBatches } from "@/stores/email/search-helpers";
import { cancelEmailSearch, forgetProvidedSearchResults, highlightWhenSnippetsArrive, startProvidedSearchResults } from "@/stores/email/search-results";
import { EmailStore, StoreGet, StoreSet } from "@/stores/email/types";

export function createSearchSlice(set: StoreSet, get: StoreGet): Pick<EmailStore, 'setSearchQuery' | 'searchEmails' | 'advancedSearch' | 'setSearchFilters' | 'setSearchMailboxId' | 'scopeSearchToOpenFolder' | 'clearSearchFilters' | 'toggleAdvancedSearch'> {
  return {
    // Another search lists other mail: ticks kept from the last list would stay
    // counted in the selection bar, with Delete acting on rows nobody can see.
    setSearchQuery: (query) => set((state) => dropPageOnSearchEdit(state, {
      ...cancelEmailSearch(state),
      searchQuery: query,
      // The user's own search replaces a plugin's list of messages (#954).
      ...(query.trim() && isPluginMessageList(state.searchFilters)
        ? { searchFilters: { ...state.searchFilters, pluginFilter: null } }
        : {}),
      ...(query === state.searchQuery ? {} : NO_SELECTION(state)),
      // A new search looks where searches look by default. A scope that only
      // followed the open folder (scopeSearchToOpenFolder) is dropped; one the
      // person picked in the filter panel stays.
      ...(state.searchScopeFollowsFolder && !state.searchQuery.trim() && query.trim()
        ? { searchMailboxId: currentSearchScopeDefault(mailboxesInView(state), state.selectedMailbox), searchScopeFollowsFolder: false }
        : {}),
    })),

    searchEmails: async (client, typedQuery) => {
      const { searchAbortController } = get();

      if (searchAbortController) {
        searchAbortController.abort();
      }

      const controller = new AbortController();
      const isCurrentView = beginEmailListRequest();
      const isCurrentSearch = () => isCurrentView() && !controller.signal.aborted
        && get().searchAbortController === controller;
      // The rows on screen stay, dimmed, until the results land, as on a folder
      // switch, instead of being torn down for a skeleton and rebuilt a round
      // trip later. What the mail view renders from is written only once the
      // request is on its way (see afterRequestDispatch); the controller is
      // recorded at once so a superseding search can still cancel this one.
      set({ isLoadingMore: false, searchAbortController: controller, ...(typedQuery === get().searchQuery ? {} : NO_SELECTION(get())) });
      afterRequestDispatch(() => {
        if (isCurrentSearch()) set({
          isLoading: true, error: null, searchQuery: typedQuery,
          // A page dispatched before this query write still belongs to the old list.
          ...(get().searchQuery !== typedQuery ? { isLoadingMore: false } : {}),
        });
      });
      try {
        // The store keeps what the user typed; plugins' changes apply to this run.
        // Without listeners the request goes out in this same tick, as before.
        const search = emailHooks.onSearch.size > 0
          ? await transformSearch(typedQuery, get().searchFilters)
          : { query: typedQuery, filters: get().searchFilters };
        if (!isCurrentSearch()) return;
        if (!isFilterEmpty(search.filters)) {
          // A plugin added filters: only the advanced search applies them.
          await get().advancedSearch(client, search);
          return;
        }
        const query = search.query;
        const { isUnifiedView, unifiedRole, crossView, searchMailboxId, searchFilters, selectedKeyword } = get();
        startProvidedSearchResults(query, searchFilters, { get, set });
        const emailsPerPage = useSettingsStore.getState().emailsPerPage;

        let result;
        let accountId;
        let unifiedErrors;

        if (isUnifiedView && crossView) {
          const built = await buildUnifiedAccountClients(unifiedScopeOptions());
          if (!isCurrentSearch()) return;
          result = await searchCrossViewEmails(built, crossView, query, emailsPerPage, 0);
          unifiedErrors = result.errors;
          
        } else if (isUnifiedView && unifiedRole) {
          const built = await buildUnifiedAccountClients(unifiedScopeOptions());
          if (!isCurrentSearch()) return;
          result = await searchUnifiedEmails(built, unifiedRole, query, emailsPerPage, 0);
          unifiedErrors = result.errors;

        } else if (selectedKeyword) {
          // A tag view takes precedence over the folder, as it does in
          // fetchEmails and refreshCurrentMailbox — so searching inside one
          // NARROWS the tag rather than silently replacing the list with an
          // unrelated all-folders result that the next push refresh would throw
          // away again.
          const built = tagViewAccounts(client);
          result = await fetchTagEmails(
            built, `$label:${selectedKeyword}`, emailsPerPage, 0, getMessageListOrderFor(null),
            textFilter(query),
          );
          unifiedErrors = result.errors;

        } else if (isAllFoldersSearchScope(searchMailboxId)) {
          // Folder-less scope: the folders of the own account AND of every
          // group/shared account this login reaches - the same fan-out the tag
          // views use (#1038). A single own-account query silently skipped the
          // shared accounts' mail (#1082). The default scope leaves every
          // account's Trash and Junk out; "All folders" searches them too.
          const built = tagViewAccounts(client);
          result = await searchAcrossAccounts(built, query, emailsPerPage, 0, { ...acrossAccountsSearchOptions(searchMailboxId), deferSnippets: true });
          unifiedErrors = result.errors;

        } else {
          // Scope the search to the folder picked in the search panel.
          const mailboxes = resolveActionMailboxes();
          const mailbox = mailboxes.find(mb => mb.id === searchMailboxId);
          // Use originalId for shared mailboxes
          const jmapMailboxId = mailbox?.originalId || searchMailboxId;
          // Only pass accountId for shared mailboxes, not for primary account
          accountId = mailbox?.isShared ? mailbox.accountId : undefined;

          result = withSnippetBatches(await resolveActionClient(client).searchEmails(query, jmapMailboxId, accountId, emailsPerPage, 0, { deferSnippets: true }));
        }

        // Plugins may add messages to the results by id; the messages are
        // fetched from the server, so a plugin can't put made-up rows in the list.
        if (!isCurrentSearch()) return;
        const extraIds = await pluginSearchResultIds(query, searchFilters, result.emails);
        if (!isCurrentSearch()) return;
        if (extraIds.length > 0) {
          const newEmails = await resolveActionClient(client).getSomeEmails(extraIds, accountId);
          result.emails.push(...newEmails);
          result.total += newEmails.length;
        }

        if (!isCurrentSearch()) return;
        result.emails = await prepareFetchedRows(result.emails, get);
        if (!isCurrentSearch()) return;
        set({
          emails: result.emails,
          hasMoreEmails: result.hasMore,
          totalEmails: result.total,
          // Also here: a fast answer can land before the deferred loading write.
          searchQuery: typedQuery,
          ...(get().searchQuery !== typedQuery ? { isLoadingMore: false } : {}),
          isLoading: false,
          searchAbortController: null,
          ...(unifiedErrors ? { unifiedErrors } : {})
        });
        highlightWhenSnippetsArrive('snippets' in result ? result.snippets : undefined);
      } catch (error) {
        if (!isCurrentSearch()) return;
        // Plugins still answering this search have nothing to add to an error.
        forgetProvidedSearchResults();
        set({
          error: error instanceof Error ? error.message : "Failed to search emails",
          searchQuery: typedQuery,
          ...(get().searchQuery !== typedQuery ? { isLoadingMore: false } : {}),
          isLoading: false,
          emails: [],
          externalSearchResults: [],
          externalSearchPending: [],
          hasMoreEmails: false,
          totalEmails: 0,
          searchAbortController: null,
        });
      }
    },

    advancedSearch: async (client, transformed) => {
      const { searchQuery: typedQuery, searchFilters: typedFilters, searchMailboxId, searchAbortController, isUnifiedView, unifiedRole, crossView, selectedKeyword } = get();
      const mailboxes = resolveActionMailboxes();

      if (searchAbortController) {
        searchAbortController.abort();
      }

      const controller = new AbortController();
      const isCurrentView = beginEmailListRequest();
      const isCurrentSearch = () => isCurrentView() && !controller.signal.aborted
        && get().searchAbortController === controller;
      // See searchEmails: the rows stay, the loading state follows the request.
      set({ isLoadingMore: false, searchAbortController: controller });
      afterRequestDispatch(() => {
        if (isCurrentSearch()) set({ isLoading: true, error: null });
      });

      try {
        const { query: searchQuery, filters: searchFilters } = transformed
          ?? (emailHooks.onSearch.size > 0 ? await transformSearch(typedQuery, typedFilters) : { query: typedQuery, filters: typedFilters });
        if (!isCurrentSearch()) return;
        // Clearing the filters leaves nothing to search for. Under the
        // all-folders scope that empty search listed every message of the
        // account in place of the open folder (#1430), so load the folder.
        if (!isUnifiedView && !selectedKeyword && get().selectedMailbox && isAllFoldersSearchScope(searchMailboxId)
          && !searchQuery.trim() && isFilterEmpty(searchFilters)) {
          set({ searchAbortController: null });
          await get().fetchEmails(client);
          return;
        }
        // A plugin's list is no search other plugins could add to.
        const pluginList = searchFilters.pluginFilter?.emails;
        if (pluginList) {
          forgetProvidedSearchResults();
          if (get().externalSearchResults.length > 0 || get().externalSearchPending.length > 0) {
            set({ externalSearchResults: [], externalSearchPending: [] });
          }
        } else {
          startProvidedSearchResults(searchQuery, searchFilters, { get, set });
        }
        const emailsPerPage = useSettingsStore.getState().emailsPerPage;
        let result;
        let accountId;
        let unifiedErrors;

        if (pluginList) {
          // A plugin's own list (#954): exactly those messages, in its order,
          // wherever the user is, read from the accounts this login reaches.
          result = await emailsByIdAcrossAccounts(buildTagViewAccountClients(client), pluginList);
          unifiedErrors = result.errors;
        } else if (isUnifiedView && crossView) {
          const built = await buildUnifiedAccountClients(unifiedScopeOptions());
          if (!isCurrentSearch()) return;
          // Cross views apply the advanced filter (text + fields) on top of the
          // view membership; an empty filter degrades to a plain membership query.
          result = await advancedSearchCrossViewEmails(
            built, crossView, buildJMAPFilter(searchQuery, searchFilters, undefined, knownTagIds()), emailsPerPage, 0,
          );
          unifiedErrors = result.errors;

        } else if (isUnifiedView && unifiedRole) {
          const built = await buildUnifiedAccountClients(unifiedScopeOptions());
          if (!isCurrentSearch()) return;
          result = await advancedSearchUnifiedEmails(
            built,
            unifiedRole,
            (mailboxId) => buildJMAPFilter(searchQuery, searchFilters, mailboxId, knownTagIds()),
            emailsPerPage,
            0,
          );
          unifiedErrors = result.errors;

        } else if (selectedKeyword) {
          // Narrow the tag rather than replace it — see searchEmails.
          const built = tagViewAccounts(client);
          result = await fetchTagEmails(
            built, `$label:${selectedKeyword}`, emailsPerPage, 0, getMessageListOrderFor(null),
            buildJMAPFilter(searchQuery, searchFilters, undefined, knownTagIds()),
          );
          unifiedErrors = result.errors;

        } else if (isAllFoldersSearchScope(searchMailboxId)) {
          // Folder-less scope: fan out over the own + group/shared accounts with
          // a filter that carries no inMailbox clause (#1082).
          const built = tagViewAccounts(client);
          result = await advancedSearchAcrossAccounts(
            built, buildJMAPFilter(searchQuery, searchFilters, undefined, knownTagIds()), emailsPerPage, 0,
            { ...acrossAccountsSearchOptions(searchMailboxId), deferSnippets: true },
          );
          unifiedErrors = result.errors;

        } else {
          const mailbox = mailboxes.find(mb => mb.id === searchMailboxId);
          const jmapMailboxId = mailbox?.originalId || searchMailboxId;
          accountId = mailbox?.isShared ? mailbox.accountId : undefined;

          const filter = buildJMAPFilter(searchQuery, searchFilters, jmapMailboxId, knownTagIds());
          result = withSnippetBatches(await resolveActionClient(client).advancedSearchEmails(filter, accountId, emailsPerPage, 0, { deferSnippets: true }));
        }

        // Plugins may add messages to the results by id; the messages are
        // fetched from the server, so a plugin can't put made-up rows in the list.
        if (!isCurrentSearch()) return;
        const extraIds = pluginList ? [] : await pluginSearchResultIds(searchQuery, searchFilters, result.emails);
        if (!isCurrentSearch()) return;
        if (extraIds.length > 0) {
          const newEmails = await resolveActionClient(client).getSomeEmails(extraIds, accountId);
          result.emails.push(...newEmails);
          result.total += newEmails.length;
        }

        if (!isCurrentSearch()) return;
        result.emails = await prepareFetchedRows(result.emails, get);
        if (!isCurrentSearch()) return;
        set({
          emails: result.emails,
          hasMoreEmails: result.hasMore,
          totalEmails: result.total,
          isLoading: false,
          searchAbortController: null,
          ...(unifiedErrors ? { unifiedErrors } : {})
        });
        highlightWhenSnippetsArrive('snippets' in result ? result.snippets : undefined);
      } catch (error) {
        if (!isCurrentSearch()) return;
        // Plugins still answering this search have nothing to add to an error.
        forgetProvidedSearchResults();
        set({
          error: error instanceof Error ? error.message : "Failed to search emails",
          isLoading: false,
          emails: [],
          externalSearchResults: [],
          externalSearchPending: [],
          hasMoreEmails: false,
          totalEmails: 0,
          searchAbortController: null,
        });
      }
    },

    setSearchFilters: (filters) => {
      set((state) => dropPageOnSearchEdit(state, {
        ...cancelEmailSearch(state),
        // A filter the user adds replaces a plugin's list of messages, which no
        // filter can narrow (#954).
        searchFilters: isPluginMessageList(state.searchFilters) && !('pluginFilter' in filters)
          ? { ...state.searchFilters, ...filters, pluginFilter: null }
          : { ...state.searchFilters, ...filters },
        ...NO_SELECTION(state),
      }));
    },

    setSearchMailboxId: (mailboxId) => {
      // Another scope lists other mail once a search is running (see setSearchQuery).
      set((state) => dropPageOnSearchEdit(state, {
        ...cancelEmailSearch(state),
        searchMailboxId: mailboxId,
        searchScopeFollowsFolder: false,
        ...(mailboxId !== state.searchMailboxId && (state.searchQuery.trim() || !isFilterEmpty(state.searchFilters)) ? NO_SELECTION(state) : {}),
      }));
    },

    // The unread badge filters its own folder. The default scope searches
    // every folder of every account (#788, #1082), so it has to name the
    // folder, and keep naming whichever folder is open.
    scopeSearchToOpenFolder: () => {
      set((state) => dropPageOnSearchEdit(state, {
        ...cancelEmailSearch(state), searchMailboxId: state.selectedMailbox, searchScopeFollowsFolder: true,
      }));
    },

    clearSearchFilters: () => {
      set((state) => dropPageOnSearchEdit(state, {
        ...cancelEmailSearch(state),
        searchFilters: { ...DEFAULT_SEARCH_FILTERS },
        searchMailboxId: currentSearchScopeDefault(mailboxesInView(state), state.selectedMailbox),
        searchScopeFollowsFolder: false,
        ...(isFilterEmpty(state.searchFilters) ? {} : NO_SELECTION(state)),
      }));
    },

    toggleAdvancedSearch: () => {
      set((state) => ({ isAdvancedSearchOpen: !state.isAdvancedSearchOpen }));
    },
  };
}
