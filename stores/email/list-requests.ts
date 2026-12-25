import { useAuthStore } from "@/stores/auth-store";
import { currentStoreEpoch } from "@/lib/store-epoch";
import type { EmailStore, StoreSet, StoreGet } from "@/stores/email/types";

export function captureEmailListView(get: StoreGet): () => boolean {
  const view = get();
  const activeAccountId = useAuthStore.getState().activeAccountId;
  // A local copy's late answer must not overwrite what the real client loaded.
  const authClient = useAuthStore.getState().client;
  const epoch = currentStoreEpoch();
  return () => {
    const current = get();
    return currentStoreEpoch() === epoch
      && useAuthStore.getState().client === authClient
      && current.viewToken === view.viewToken
      && current.selectedMailbox === view.selectedMailbox
      && current.selectedKeyword === view.selectedKeyword
      && current.viewingAccountId === view.viewingAccountId
      && current.isUnifiedView === view.isUnifiedView
      && current.unifiedRole === view.unifiedRole
      && current.crossView === view.crossView
      && useAuthStore.getState().activeAccountId === activeAccountId;
  };
}

// First-page replacements (including background fetchEmails) take ownership.
// Pagination, refreshCurrentMailbox and delta sync only capture it, so they
// can still merge within this list, but never into a newer search/folder request.
// Each store counts its own.
const emailListRequests = new WeakMap<StoreGet, number>();
const listRequestOf = (get: StoreGet) => emailListRequests.get(get) ?? 0;

/**
 * What opening another folder or tag drops of the list left. It leaves any
 * unified view, so a pending unified fetch or refresh can't take the new list
 * over (#1102).
 */
export function withoutListLeft(state: EmailStore) {
  return {
    isLoadingMore: false,
    listError: null,
    selectedEmail: null,
    selectedEmailKeys: new Set<string>(),
    expandedThreadIds: new Set<string>(),
    threadEmailsCache: new Map(),
    threadEmailCounts: new Map(),
    draftThreads: new Map(),
    isLoadingThread: null,
    viewToken: state.viewToken + 1,
    isUnifiedView: false,
    unifiedRole: null,
    crossView: null,
  } satisfies Partial<EmailStore>;
}

export function captureEmailListRequest(get: StoreGet): () => boolean {
  const request = listRequestOf(get);
  const isCurrentView = captureEmailListView(get);
  return () => request === listRequestOf(get) && isCurrentView();
}

function captureSearch(get: StoreGet): () => boolean {
  const { searchQuery, searchFilters, searchMailboxId } = get();
  return () => {
    const current = get();
    return current.searchQuery === searchQuery
      && current.searchFilters === searchFilters && current.searchMailboxId === searchMailboxId;
  };
}

// Passive reads must still describe the query they dispatched. In particular,
// quick search writes its query later, after a refresh/page may have started.
export function captureEmailListQuery(get: StoreGet): () => boolean {
  const isCurrentRequest = captureEmailListRequest(get);
  const isCurrentSearch = captureSearch(get);
  return () => isCurrentRequest() && isCurrentSearch();
}

/** Whether the view still shows this folder or search, however often it was read again since. */
export function captureShownList(get: StoreGet): () => boolean {
  const isCurrentView = captureEmailListView(get);
  const isCurrentSearch = captureSearch(get);
  return () => isCurrentView() && isCurrentSearch();
}

export function beginEmailListRequest(get: StoreGet): () => boolean {
  emailListRequests.set(get, listRequestOf(get) + 1);
  return captureEmailListRequest(get);
}

// captureEmailListQuery drops a page in flight once the search input
// changes, so whatever changes it has to clear the page's loading flag too.
export function dropPageOnSearchEdit(state: EmailStore, next: Partial<EmailStore>): Partial<EmailStore> {
  const changed = ('searchQuery' in next && next.searchQuery !== state.searchQuery)
    || ('searchFilters' in next && next.searchFilters !== state.searchFilters)
    || ('searchMailboxId' in next && next.searchMailboxId !== state.searchMailboxId);
  return changed ? { ...next, isLoadingMore: false } : next;
}

// fetchUnifiedEmails/fetchCrossView start a new view generation of their own,
// so they cannot tell that the user left while the caller was still awaiting
// something (e.g. the unified account list). Such callers capture this before
// the await and skip the fetch if it reports false; otherwise the unified view
// is switched back on over the folder the user picked meanwhile (#1102).
export function captureViewToken(get: StoreGet): () => boolean {
  const token = get().viewToken;
  return () => get().viewToken === token;
}

/**
 * `set` for an action's answer: once an account switch handed the stores to
 * another login (lib/store-epoch), it writes nothing, as the answer is about
 * the previous login's mail and folders, whose ids name other things in the
 * next login's.
 */
export function setForThisLogin(set: StoreSet): StoreSet {
  const epoch = currentStoreEpoch();
  return (partial) => {
    if (currentStoreEpoch() === epoch) set(partial);
  };
}
