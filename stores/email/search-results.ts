import { withSearchSnippets, type DeferredSnippetBatch } from "@/lib/search-snippet";
import { provideSearchResults, type ProvidedSearchResult } from "@/lib/plugin-search-results";
import { captureEmailListRequest } from "@/stores/email/list-requests";
import { emailState, setEmailState } from "@/stores/email/store-handle";
import type { EmailStore } from "@/stores/email/types";

/**
 * Plugins' results for the search that is running (onProvideSearchResults).
 * Asked beside the search, not before its list is shown: a slow plugin never
 * delays the messages, and the answer to a search that was replaced is dropped.
 * Each plugin's entries show as soon as it answers, in the plugins' order; the
 * ones still asked are kept as pending.
 */
let providedSearchRun: object | null = null;

export function startProvidedSearchResults(
  query: string,
  filters: unknown,
  store: { get: () => EmailStore; set: (partial: Partial<EmailStore>) => void },
): void {
  const run = {};
  const isCurrentView = captureEmailListRequest();
  providedSearchRun = run;
  const answers = new Map<string, ProvidedSearchResult[]>();
  let asked: string[] = [];
  // Written only when it changes: a search without plugin results renders as before.
  const show = () => {
    if (providedSearchRun !== run || !isCurrentView()) return;
    const results = asked.flatMap((id) => answers.get(id) ?? []);
    const pending = asked.filter((id) => !answers.has(id));
    const shown = store.get();
    if (results.length > 0 || pending.length > 0 || shown.externalSearchResults.length > 0 || shown.externalSearchPending.length > 0) {
      store.set({ externalSearchResults: results, externalSearchPending: pending });
    }
  };
  show();
  asked = provideSearchResults(query, filters, (pluginId, results) => {
    if (providedSearchRun !== run) return;
    answers.set(pluginId, results);
    show();
  });
  show();
}

/**
 * Highlights the results of an interactive search once its deferred
 * SearchSnippet/get lands (see SearchRequestOptions.deferSnippets). The list
 * is on screen by then, so this applies only while that same search still is:
 * matching ids would not do, since a folder opened in the meantime can hold
 * the same messages and must not show search excerpts.
 */
export function highlightWhenSnippetsArrive(snippets: Promise<DeferredSnippetBatch[]> | undefined): void {
  if (!snippets) return;
  const { searchQuery, searchFilters, searchMailboxId } = emailState();
  const isSameView = captureEmailListRequest();
  void snippets.then((batches) => {
    const state = emailState();
    if (!isSameView() || state.isLoading) return;
    if (state.searchQuery !== searchQuery || state.searchFilters !== searchFilters || state.searchMailboxId !== searchMailboxId) return;
    const emails = withSearchSnippets(state.emails, batches);
    if (emails !== state.emails) setEmailState({ emails });
  });
}

/** Stop a search's deferred loading/response writes when its input is left. */
export function cancelEmailSearch(state: EmailStore): Partial<EmailStore> {
  providedSearchRun = null;
  if (!state.searchAbortController) return {};
  state.searchAbortController.abort();
  return { searchAbortController: null, isLoading: false };
}

/** Drops the plugins' answers still to come for the search that ran: a new search or view replaces it. */
export function forgetProvidedSearchResults(): void {
  providedSearchRun = null;
}
