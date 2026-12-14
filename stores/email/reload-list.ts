import { useAuthStore } from "@/stores/auth-store";
import { emailState } from "@/stores/email/store-handle";
import { isFilterEmpty } from "@/lib/jmap/search-utils";
import { CROSS_VIEW_IDS, UNIFIED_MAILBOX_IDS } from "@/lib/jmap/types";
import type { IJMAPClient } from "@/lib/jmap/client-interface";

export interface ReloadListOptions {
  background?: boolean;
  isScheduledView?: boolean;
}

/**
 * Reloads the active message list for `client` (scheduled view, active
 * search/filters, unified/cross view, or selected folder). Fetches mailboxes
 * first when the initial folder load has not succeeded yet.
 */
export function reloadCurrentEmailList(client: IJMAPClient, opts?: ReloadListOptions): void {
  const fetchOpts = opts?.background !== undefined ? { background: opts.background } : undefined;
  const dispatch = () => {
    const next = emailState();
    if (opts?.isScheduledView || next.isScheduledView) {
      void next.fetchScheduledEmails(client);
    } else if (!isFilterEmpty(next.searchFilters)) {
      void next.advancedSearch(client);
    } else if (next.searchQuery.trim()) {
      void next.searchEmails(client, next.searchQuery);
    } else if (next.isUnifiedView && (next.unifiedRole || next.crossView)) {
      const virtualId = next.selectedMailbox
        || (next.unifiedRole ? UNIFIED_MAILBOX_IDS[next.unifiedRole] : CROSS_VIEW_IDS[next.crossView!]);
      void next.fetchEmails(client, virtualId, fetchOpts);
    } else {
      void next.fetchEmails(client, next.selectedMailbox || undefined, fetchOpts);
    }
  };

  const state = emailState();
  if (state.mailboxes.length === 0 && !opts?.isScheduledView && !state.isScheduledView && !state.isUnifiedView) {
    void state.fetchMailboxes(client).then(() => {
      if (useAuthStore.getState().client !== client) return;
      if (emailState().mailboxes.length === 0) return;
      dispatch();
    });
    return;
  }
  dispatch();
}
