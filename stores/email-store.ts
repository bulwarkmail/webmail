import { useContext } from "react";
import { createStore, useStore, type StoreApi, type UseBoundStore } from "zustand";
import { useAuthStore } from "@/stores/auth-store";
import { useSettingsStore } from "@/stores/settings-store";
import { emailHooks } from "@/lib/plugin-hooks";
import { idsFromSelectionKeys, quotaToView } from "@/lib/plugin-mail-hooks";
import { defaultSearchScopeFor } from "@/lib/search-scope-folders";
import { createEmailActions } from "@/stores/email/actions";
import { EmailStoreContext } from "@/stores/email/context";
import { bindEmailStore } from "@/stores/email/store-handle";
import { announceOpenEmail } from "@/stores/email/slices/selection";
import { followShownFolderList } from "@/stores/email/slices/list";
import { prepareFetchedRows } from "@/stores/email/scheduled";
import { holdOpenedRows } from "@/stores/email/folder-list";
import { followRowsPlace } from "@/stores/email/rows-place";
import { mailboxesInView } from "@/stores/email/routing";
import { followUnifiedCounts } from "@/stores/email/unified-projection";
import { bootEmailSnapshot } from "@/stores/email/snapshot";
import { initialEmailState } from "@/stores/email/initial-state";
import type { EmailStore } from "@/stores/email/types";

/** The Mail tab's store, and the only one outside Pro. A folder's tab has one of its own (stores/email/tab-store.ts). */
const mainStore = createStore<EmailStore>((set, get) => ({ ...initialEmailState(), ...createEmailActions(set, get) }));

/**
 * What a component draws: from the store of the mail view it is in. The rest of it
 * (getState, setState, subscribe) is the main store's; a component in a mail view gets its
 * view's from useEmailStoreApi.
 */
function useViewedEmailStore<T>(selector?: (state: EmailStore) => T): T {
  return useStore(useContext(EmailStoreContext) ?? mainStore, selector as (state: EmailStore) => T);
}

export const useEmailStore = Object.assign(useViewedEmailStore, mainStore) as UseBoundStore<StoreApi<EmailStore>>;

bindEmailStore(useEmailStore);

// Plugin re-render for already fetched emails.
// Plugins can trigger: window.dispatchEvent(new Event('plugin:rerender-fetched-emails'))
const RERENDER_ATTEMPTS = 3;
if (typeof window !== 'undefined') {
  window.addEventListener('plugin:rerender-fetched-emails', async () => {
    // The plugins take a moment. A list that changed meanwhile (another folder,
    // a new message) is not overwritten: its own rows go to the plugins.
    for (let attempt = 0; attempt < RERENDER_ATTEMPTS; attempt++) {
      const shown = useEmailStore.getState().emails;
      const emails = await prepareFetchedRows(shown, useEmailStore.getState);
      if (useEmailStore.getState().emails !== shown) continue;
      useEmailStore.setState({ emails });
      return;
    }
  });
}

// Plugin hooks that follow a piece of store state rather than one action, so
// every path that changes it (clicks, keyboard, a batch action clearing the
// selection, an account switch) fires them once.
useEmailStore.subscribe((state, prev) => {
  if (state.selectedEmail !== prev.selectedEmail) announceOpenEmail(state.selectedEmail);
  if (state.selectedEmailKeys !== prev.selectedEmailKeys && emailHooks.onEmailSelectionChange.size > 0) {
    const changed = state.selectedEmailKeys.size !== prev.selectedEmailKeys.size
      || [...state.selectedEmailKeys].some(key => !prev.selectedEmailKeys.has(key));
    if (changed) void emailHooks.onEmailSelectionChange.emit({ emailIds: idsFromSelectionKeys(state.selectedEmailKeys) });
  }
  if (state.selectedMailbox !== prev.selectedMailbox && state.selectedMailbox && emailHooks.onMailboxChange.size > 0) {
    const mailbox = mailboxesInView(state).find(mb => mb.id === state.selectedMailbox);
    void emailHooks.onMailboxChange.emit({
      mailboxId: state.selectedMailbox,
      role: mailbox?.role ?? (state.isUnifiedView ? state.unifiedRole : null) ?? null,
      previousMailboxId: prev.selectedMailbox || null,
    });
  }
  if (state.quota && state.quota !== prev.quota
    && (state.quota.used !== prev.quota?.used || state.quota.total !== prev.quota?.total)) {
    void emailHooks.onQuotaChange.emit(quotaToView(state.quota));
  }
  if (state.isPushConnected !== prev.isPushConnected) {
    void emailHooks.onPushConnectionChange.emit({ connected: state.isPushConnected });
  }
});

followUnifiedCounts(useEmailStore);

holdOpenedRows(useEmailStore);

followRowsPlace(useEmailStore);

// Changing "Search in" moves the open folder's scope along with it, unless
// the user picked a scope in the search panel (#1485). Otherwise the old
// default would look like a picked scope and stick to every folder.
useSettingsStore.subscribe((settings, prevSettings) => {
  if (settings.searchDefaultScope === prevSettings.searchDefaultScope) return;
  const state = useEmailStore.getState();
  if (state.searchScopeFollowsFolder) return;
  const mailboxes = mailboxesInView(state);
  const before = defaultSearchScopeFor(mailboxes, state.selectedMailbox, prevSettings.searchDefaultScope);
  const after = defaultSearchScopeFor(mailboxes, state.selectedMailbox, settings.searchDefaultScope);
  if (state.searchMailboxId === before && before !== after) useEmailStore.setState({ searchMailboxId: after });
});

followShownFolderList(useEmailStore);

// Signing out keeps nothing of the session, also what an account switch
// keeps: the unified scope holds every login's client, the per-login folder
// lists and the Undo send are that session's. The view token only grows, so
// a fetch started before cannot take the next session's view for its own.
useAuthStore.subscribe((auth, prev) => {
  if (!prev.isAuthenticated || auth.isAuthenticated) return;
  useEmailStore.setState({ ...initialEmailState(), viewToken: useEmailStore.getState().viewToken });
});

if (typeof window !== 'undefined') bootEmailSnapshot(useEmailStore);
