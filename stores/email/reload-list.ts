import { useAuthStore } from "@/stores/auth-store";
import { isFilterEmpty } from "@/lib/jmap/search-utils";
import { crossViewId, UNIFIED_MAILBOX_IDS } from "@/lib/jmap/types";
import type { IJMAPClient } from "@/lib/jmap/client-interface";
import { isClientOnScreen } from "@/stores/email/routing";
import { emailStoreOf } from "@/stores/email/store-handle";
import type { StoreGet } from "@/stores/email/types";

/** Reads the list on screen again, through the login on screen by then: for the end of an action, whichever login that was in. */
export async function refreshListOnScreen(get: StoreGet): Promise<void> {
  const { client } = useAuthStore.getState();
  if (client) await get().refreshCurrentMailbox(client);
}

export interface ReloadListOptions {
  background?: boolean;
  isScheduledView?: boolean;
}

/**
 * Reloads the active message list for `client` (scheduled view, active
 * search/filters, unified/cross view, or selected folder). Fetches mailboxes
 * first when the initial folder load has not succeeded yet.
 */
export function reloadCurrentEmailList(get: StoreGet, client: IJMAPClient, opts?: ReloadListOptions): void {
  const fetchOpts = opts?.background !== undefined ? { background: opts.background } : undefined;
  const dispatch = () => {
    const next = get();
    if (opts?.isScheduledView || next.isScheduledView) {
      void next.fetchScheduledEmails(client);
    } else if (!isFilterEmpty(next.searchFilters)) {
      void next.advancedSearch(client);
    } else if (next.searchQuery.trim()) {
      void next.searchEmails(client, next.searchQuery);
    } else if (next.isUnifiedView && (next.unifiedRole || next.crossView)) {
      const virtualId = next.selectedMailbox
        || (next.unifiedRole ? UNIFIED_MAILBOX_IDS[next.unifiedRole] : crossViewId(next.crossView!));
      void next.fetchEmails(client, virtualId, fetchOpts);
    } else {
      void next.fetchEmails(client, next.selectedMailbox || undefined, fetchOpts);
    }
  };

  const state = get();
  if (state.mailboxes.length === 0 && !state.viewingAccountId && !opts?.isScheduledView && !state.isScheduledView && !state.isUnifiedView) {
    void state.fetchMailboxes(client).then(() => {
      if (useAuthStore.getState().client !== client) return;
      if (get().mailboxes.length === 0) {
        emailStoreOf(get)?.setState({ isLoading: false });
        return;
      }
      dispatch();
    });
    return;
  }
  dispatch();
}

/**
 * Ends a first page's load. One that something else took the place of (`isCurrent`), such as a
 * search broken off by typing on, may leave the folder without a list: it is read again then,
 * for what is asked by now, instead of saying that nothing is there.
 */
export function endFirstPage(end: () => boolean, isCurrent: () => boolean, get: StoreGet, client: IJMAPClient): void {
  const isAsked = isCurrent();
  if (!end() || isAsked || !isClientOnScreen(get, client)) return;
  emailStoreOf(get)?.setState({ isLoading: true });
  reloadCurrentEmailList(get, client);
}
