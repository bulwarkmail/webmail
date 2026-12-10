import { useAuthStore } from "@/stores/auth-store";
import { currentStoreEpoch } from "@/lib/store-epoch";
import { emailState } from "@/stores/email/store-handle";
import { EmailStore } from "@/stores/email/types";

export function captureEmailListView(): () => boolean {
  const view = emailState();
  const activeAccountId = useAuthStore.getState().activeAccountId;
  // A local copy's late answer must not overwrite what the real client loaded.
  const authClient = useAuthStore.getState().client;
  const epoch = currentStoreEpoch();
  return () => {
    const current = emailState();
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
export let emailListRequest = 0;

export function captureEmailListRequest(): () => boolean {
  const request = emailListRequest;
  const isCurrentView = captureEmailListView();
  return () => request === emailListRequest && isCurrentView();
}

// Passive reads must still describe the query they dispatched. In particular,
// quick search writes its query later, after a refresh/page may have started.
export function captureEmailListQuery(): () => boolean {
  const isCurrentRequest = captureEmailListRequest();
  const { searchQuery, searchFilters, searchMailboxId } = emailState();
  return () => {
    const current = emailState();
    return isCurrentRequest() && current.searchQuery === searchQuery
      && current.searchFilters === searchFilters && current.searchMailboxId === searchMailboxId;
  };
}

export function beginEmailListRequest(): () => boolean {
  emailListRequest++;
  return captureEmailListRequest();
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
export function captureViewToken(): () => boolean {
  const token = emailState().viewToken;
  return () => emailState().viewToken === token;
}
