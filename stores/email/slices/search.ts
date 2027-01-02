import type { Email, Mailbox } from "@/lib/jmap/types";
import type { IJMAPClient } from "@/lib/jmap/client-interface";
import type { SearchFilters } from "@/lib/jmap/search-utils";
import { askedFilters } from "@/stores/email/asked-filters";
import type { DeferredSnippetBatch } from "@/lib/search-snippet";
import { afterRequestDispatch } from "@/lib/after-request-dispatch";
import { useSettingsStore, getMessageListOrderFor } from "@/stores/settings-store";
import { DEFAULT_SEARCH_FILTERS, buildJMAPFilter, isFilterEmpty, isPluginMessageList, textFilter } from "@/lib/jmap/search-utils";
import { knownTagIds } from "@/lib/known-tag-ids";
import { emailHooks } from "@/lib/plugin-hooks";
import { searchUnifiedEmails, advancedSearchUnifiedEmails, searchCrossViewEmails, advancedSearchCrossViewEmails, fetchTagEmails, searchAcrossAccounts, advancedSearchAcrossAccounts, emailsByIdAcrossAccounts } from "@/lib/unified-mailbox";
import { isAllFoldersSearchScope } from "@/lib/search-scope-folders";
import { buildTagViewAccountClients, buildUnifiedAccountClients, tagViewAccounts, unifiedScopeOptions, withHitSource } from "@/stores/email/account-clients";
import { beginFirstPage, dropPageOnSearchEdit, newList, noList } from "@/stores/email/list-requests";
import { mailboxesInView, resolveActionClient } from "@/stores/email/routing";
import { NO_SELECTION } from "@/stores/email/row-patches";
import { LIST_HOOK_BUDGET_MS, prepareFetchedRows } from "@/stores/email/scheduled";
import { emailStoreOf } from "@/stores/email/store-handle";
import { endFirstPage } from "@/stores/email/reload-list";
import { acrossAccountsSearchOptions, currentSearchScopeDefault, pinSearchTime, pluginSearchResultIds, transformSearch, withSnippetBatches, type SearchTime } from "@/stores/email/search-helpers";
import { cancelEmailSearch, forgetProvidedSearchResults, highlightWhenSnippetsArrive, startProvidedSearchResults } from "@/stores/email/search-results";
import type { EmailStore, StoreGet, StoreSet } from "@/stores/email/types";

/** A page of search results, from one account or several. */
interface SearchPage {
  emails: Email[];
  total: number;
  hasMore: boolean;
  errors?: Map<string, string>;
  snippets?: Promise<DeferredSnippetBatch[]>;
}

/** A search running: superseded by the next one, or by the user leaving the list. */
interface SearchRun {
  controller: AbortController;
  isCurrentSearch: () => boolean;
  /** The list still shows this search's results (it may be done). */
  stillShown: () => boolean;
  /** The search is done with the list, or gave up (beginFirstPage). */
  end: () => boolean;
}

/** Stops the search still running and starts this one's run. */
function beginSearchRun(searchAbortController: AbortController | null, get: StoreGet): SearchRun {
  if (searchAbortController) {
    searchAbortController.abort();
  }
  const controller = new AbortController();
  const { isCurrentView, end } = beginFirstPage(get);
  return {
    controller, end,
    isCurrentSearch: () => isCurrentView() && !controller.signal.aborted
      && get().searchAbortController === controller,
    stillShown: () => isCurrentView() && !controller.signal.aborted,
  };
}

/** Where a search looks: the view on screen and the scope picked for searches. */
type SearchView = Pick<EmailStore, 'isUnifiedView' | 'unifiedRole' | 'crossView' | 'searchMailboxId' | 'selectedKeyword'>;

/** The query and filters a search runs with, after the plugins' onSearch. */
interface SearchTerms {
  query: string;
  filters: SearchFilters;
  /** The advanced search (filters on fields) rather than the quick text search. */
  advanced: boolean;
}

/** The first page a search finds, and the account a folder-scoped search ran in. */
interface SearchFound {
  page: SearchPage;
  /** The shared folder's owner, for a search scoped to one; plugins' extra ids are read there. */
  accountId: string | undefined;
}

/**
 * The first page of a search over the view on screen. The unified and
 * cross-account views search their own fan-out. A tag view takes precedence
 * over the folder, as it does in fetchEmails and refreshCurrentMailbox, so
 * searching inside one NARROWS the tag rather than silently replacing the
 * list with an unrelated all-folders result that the next push refresh would
 * throw away again. A folder-less scope searches the folders of the own
 * account AND of every group/shared account this login reaches - the same
 * fan-out the tag views use (#1038); a single own-account query silently
 * skipped the shared accounts' mail (#1082). The default scope leaves every
 * account's Trash and Junk out; "All folders" searches them too. Else the
 * folder picked in the search panel. Undefined when the search was replaced.
 */
async function findSearchPage(
  get: StoreGet, client: IJMAPClient,
  view: SearchView,
  terms: SearchTerms,
  mailboxes: () => Mailbox[],
  isCurrentSearch: () => boolean,
  searchTime: SearchTime,
): Promise<SearchFound | undefined> {
  const { isUnifiedView, unifiedRole, crossView, searchMailboxId, selectedKeyword } = view;
  const { query, filters, advanced } = terms;
  const emailsPerPage = useSettingsStore.getState().emailsPerPage;
  const viewing = get().viewingAccountId;
  const fieldFilter = (mailboxId?: string, login = viewing) =>
    buildJMAPFilter(query, askedFilters(get, filters), mailboxId, knownTagIds(login), searchTime.timeZone, searchTime.now);
  if (isUnifiedView && crossView) {
    const built = await buildUnifiedAccountClients(unifiedScopeOptions());
    if (!isCurrentSearch()) return undefined;
    // Cross views apply the advanced filter (text + fields) on top of the
    // view membership; an empty filter degrades to a plain membership query.
    const page = advanced
      ? await advancedSearchCrossViewEmails(built, crossView, (account) => fieldFilter(undefined, account.clientAccountId), emailsPerPage, 0)
      : await searchCrossViewEmails(built, crossView, query, emailsPerPage, 0);
    return { page, accountId: undefined };
  }
  if (isUnifiedView && unifiedRole) {
    const built = await buildUnifiedAccountClients(unifiedScopeOptions());
    if (!isCurrentSearch()) return undefined;
    const page = advanced
      ? await advancedSearchUnifiedEmails(built, unifiedRole, (mailboxId, account) => fieldFilter(mailboxId, account.clientAccountId), emailsPerPage, 0)
      : await searchUnifiedEmails(built, unifiedRole, query, emailsPerPage, 0);
    return { page, accountId: undefined };
  }
  if (selectedKeyword) {
    const page = await fetchTagEmails(
      tagViewAccounts(get, client), `$label:${selectedKeyword}`, emailsPerPage, 0, getMessageListOrderFor(null),
      advanced ? fieldFilter() : textFilter(query),
    );
    return { page, accountId: undefined };
  }
  if (isAllFoldersSearchScope(searchMailboxId)) {
    const built = tagViewAccounts(get, client);
    const options = { ...acrossAccountsSearchOptions(searchMailboxId), deferSnippets: true };
    const page = advanced
      ? await advancedSearchAcrossAccounts(built, fieldFilter(), emailsPerPage, 0, options)
      : await searchAcrossAccounts(built, query, emailsPerPage, 0, options);
    return { page, accountId: undefined };
  }
  const mailbox = mailboxes().find(mb => mb.id === searchMailboxId);
  // Use originalId for shared mailboxes
  const jmapMailboxId = mailbox?.originalId || searchMailboxId;
  // Only pass accountId for shared mailboxes, not for primary account
  const accountId = mailbox?.isShared ? mailbox.accountId : undefined;
  const actionClient = resolveActionClient(get, client);
  const page = withSnippetBatches(advanced
    ? await actionClient.advancedSearchEmails(fieldFilter(jmapMailboxId), accountId, emailsPerPage, 0, { deferSnippets: true })
    : await actionClient.searchEmails(query, jmapMailboxId, accountId, emailsPerPage, 0, { deferSnippets: true }));
  return { page: { ...page, emails: withHitSource(get, client, accountId, page.emails) }, accountId };
}

/**
 * The found page as the list shows it: with the messages plugins add by id
 * (read from the server, so a plugin can't put made-up rows in the list),
 * through the plugins' onEmailsFetched. `pluginTerms`: what plugins adding
 * results are told was searched; null asks none. Undefined when the search
 * was replaced.
 */
async function finishSearchPage(
  client: IJMAPClient,
  found: SearchFound,
  pluginTerms: { query: string; filters: unknown } | null,
  isCurrentSearch: () => boolean,
  get: StoreGet,
  stillShown: () => boolean,
): Promise<SearchPage | undefined> {
  const { page, accountId } = found;
  if (!isCurrentSearch()) return undefined;
  // Plugins adding results get LIST_HOOK_BUDGET_MS before the results show;
  // what a slower one adds joins them when it comes.
  const asked = pluginTerms ? pluginSearchResultIds(pluginTerms.query, pluginTerms.filters, page.emails) : null;
  let extraIds: string[] = [];
  if (asked) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const inTime = await Promise.race([asked, new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), LIST_HOOK_BUDGET_MS); })]);
    clearTimeout(timer);
    if (inTime) extraIds = inTime;
    else void asked.then((ids) => addLateSearchResults(client, accountId, ids, stillShown, get)).catch(() => {});
  }
  if (!isCurrentSearch()) return undefined;
  if (extraIds.length > 0) {
    const newEmails = await resolveActionClient(get, client).getSomeEmails(extraIds, accountId);
    page.emails.push(...withHitSource(get, client, accountId, newEmails));
    page.total += newEmails.length;
  }
  if (!isCurrentSearch()) return undefined;
  page.emails = await prepareFetchedRows(page.emails, get);
  if (!isCurrentSearch()) return undefined;
  return page;
}

/** Messages a plugin added to a search after the results were shown: they join the list if it still shows that search. */
async function addLateSearchResults(client: IJMAPClient, accountId: string | undefined, ids: string[], stillShown: () => boolean, get: StoreGet): Promise<void> {
  const store = emailStoreOf(get);
  if (!store || ids.length === 0 || !stillShown()) return;
  const shown = new Set(get().emails.map((e) => e.id));
  const wanted = ids.filter((id) => !shown.has(id));
  if (wanted.length === 0) return;
  const found = await resolveActionClient(get, client).getSomeEmails(wanted, accountId);
  const rows = await prepareFetchedRows(withHitSource(get, client, accountId, found), get);
  if (!stillShown()) return;
  store.setState((state) => {
    const have = new Set(state.emails.map((e) => e.id));
    const added = rows.filter((e) => !have.has(e.id));
    return added.length === 0 ? state : { emails: [...state.emails, ...added], totalEmails: state.totalEmails + added.length };
  });
}

/** What a failed search leaves: no rows, no plugins' results, no search running. */
function failedSearch(get: StoreGet, error: unknown): Partial<EmailStore> {
  // Plugins still answering this search have nothing to add to an error.
  forgetProvidedSearchResults(get);
  const message = error instanceof Error ? error.message : "Failed to search emails";
  return {
    error: message,
    listError: message,
    isLoading: false,
    ...noList(),
    externalSearchResults: [],
    externalSearchPending: [],
    searchAbortController: null,
  };
}

export function createSearchSlice(set: StoreSet, get: StoreGet): Pick<EmailStore, 'setSearchQuery' | 'searchEmails' | 'advancedSearch' | 'setSearchFilters' | 'setSearchMailboxId' | 'scopeSearchToOpenFolder' | 'clearSearchFilters' | 'toggleAdvancedSearch'> {
  return {
    // Another search lists other mail: ticks kept from the last list would stay
    // counted in the selection bar, with Delete acting on rows nobody can see.
    setSearchQuery: (query) => set((state) => dropPageOnSearchEdit(state, {
      ...cancelEmailSearch(get, state),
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
      const { controller, isCurrentSearch, stillShown, end } = beginSearchRun(get().searchAbortController, get);
      try {
        // The rows on screen stay, dimmed, until the results land, as on a folder
        // switch, instead of being torn down for a skeleton and rebuilt a round
        // trip later. What the mail view renders from is written only once the
        // request is on its way (see afterRequestDispatch); the controller is
        // recorded at once so a superseding search can still cancel this one.
        set({ isLoadingMore: false, searchAbortController: controller, ...(typedQuery === get().searchQuery ? {} : NO_SELECTION(get())) });
        afterRequestDispatch(() => {
          if (isCurrentSearch()) set({
            isLoading: true, error: null, listError: null, searchQuery: typedQuery,
            // A page dispatched before this query write still belongs to the old list.
            ...(get().searchQuery !== typedQuery ? { isLoadingMore: false } : {}),
          });
        });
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
        const view = get();
        startProvidedSearchResults(search.query, view.searchFilters, { get, set });
        const terms: SearchTerms = { ...search, advanced: false };
        const found = await findSearchPage(get, client, view, terms, () => mailboxesInView(get()), isCurrentSearch, pinSearchTime(get));
        if (!found) return;
        const page = await finishSearchPage(client, found, { query: search.query, filters: view.searchFilters }, isCurrentSearch, get, stillShown);
        if (!page) return;
        set({
          ...newList(page.emails),
          hasMoreEmails: page.hasMore,
          totalEmails: page.total,
          // Also here: a fast answer can land before the deferred loading write.
          searchQuery: typedQuery,
          ...(get().searchQuery !== typedQuery ? { isLoadingMore: false } : {}),
          isLoading: false,
          listError: null,
          searchAbortController: null,
          unifiedErrors: page.errors ?? new Map(),
        });
        highlightWhenSnippetsArrive(get, set, page.snippets);
      } catch (error) {
        if (!isCurrentSearch()) return;
        set({
          ...failedSearch(get, error),
          searchQuery: typedQuery,
          ...(get().searchQuery !== typedQuery ? { isLoadingMore: false } : {}),
        });
      } finally {
        endFirstPage(end, isCurrentSearch, get, client);
      }
    },

    advancedSearch: async (client, transformed) => {
      const view = get();
      const { searchQuery: typedQuery, searchFilters: typedFilters, searchMailboxId, isUnifiedView, selectedKeyword } = view;
      const mailboxes = mailboxesInView(get());
      const { controller, isCurrentSearch, stillShown, end } = beginSearchRun(view.searchAbortController, get);
      try {
        // See searchEmails: the rows stay, the loading state follows the request.
        set({ isLoadingMore: false, searchAbortController: controller });
        afterRequestDispatch(() => {
          if (isCurrentSearch()) set({ isLoading: true, error: null, listError: null });
        });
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
          forgetProvidedSearchResults(get);
          if (get().externalSearchResults.length > 0 || get().externalSearchPending.length > 0) {
            set({ externalSearchResults: [], externalSearchPending: [] });
          }
        } else {
          startProvidedSearchResults(searchQuery, searchFilters, { get, set });
        }
        const terms: SearchTerms = { query: searchQuery, filters: searchFilters, advanced: true };
        const searchTime = pinSearchTime(get);
        // A plugin's own list (#954): exactly those messages, in its order,
        // wherever the user is, read from the accounts this login reaches.
        const found = pluginList
          ? { page: await emailsByIdAcrossAccounts(buildTagViewAccountClients(get, client), pluginList), accountId: undefined }
          : await findSearchPage(get, client, view, terms, () => mailboxes, isCurrentSearch, searchTime);
        if (!found) return;
        const page = await finishSearchPage(client, found, pluginList ? null : terms, isCurrentSearch, get, stillShown);
        if (!page) return;
        set({
          ...newList(page.emails),
          hasMoreEmails: page.hasMore,
          totalEmails: page.total,
          isLoading: false,
          listError: null,
          searchAbortController: null,
          unifiedErrors: page.errors ?? new Map(),
        });
        highlightWhenSnippetsArrive(get, set, page.snippets);
      } catch (error) {
        if (!isCurrentSearch()) return;
        set(failedSearch(get, error));
      } finally {
        endFirstPage(end, isCurrentSearch, get, client);
      }
    },

    setSearchFilters: (filters) => {
      set((state) => {
        const nextFilters: SearchFilters = {
          ...state.searchFilters,
          ...filters,
          // A filter the user adds replaces a plugin's list of messages, which no
          // filter can narrow (#954).
          ...(isPluginMessageList(state.searchFilters) && !('pluginFilter' in filters) ? { pluginFilter: null } : {}),
        };
        // Fixed dates and relative "older than" are mutually exclusive.
        if ('olderThan' in filters && filters.olderThan !== null) {
          nextFilters.dateAfter = "";
          nextFilters.dateBefore = "";
        } else if (
          (('dateAfter' in filters && Boolean(filters.dateAfter)) || ('dateBefore' in filters && Boolean(filters.dateBefore))) &&
          !('olderThan' in filters)
        ) {
          nextFilters.olderThan = null;
        }
        return dropPageOnSearchEdit(state, {
          ...cancelEmailSearch(get, state),
          searchFilters: nextFilters,
          ...NO_SELECTION(state),
        });
      });
    },

    setSearchMailboxId: (mailboxId) => {
      // Another scope lists other mail once a search is running (see setSearchQuery).
      set((state) => dropPageOnSearchEdit(state, {
        ...cancelEmailSearch(get, state),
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
        ...cancelEmailSearch(get, state), searchMailboxId: state.selectedMailbox, searchScopeFollowsFolder: true,
      }));
    },

    clearSearchFilters: () => {
      set((state) => dropPageOnSearchEdit(state, {
        ...cancelEmailSearch(get, state),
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
