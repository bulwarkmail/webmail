import { create } from "zustand";
import { useSettingsStore } from "@/stores/settings-store";
import { emailHooks } from "@/lib/plugin-hooks";
import { idsFromSelectionKeys, quotaToView } from "@/lib/plugin-mail-hooks";
import { defaultSearchScopeFor } from "@/lib/search-scope-folders";
import { bindEmailStore } from "@/stores/email/store-handle";
import { createSelectionSlice, announceOpenEmail } from "@/stores/email/slices/selection";
import { createSearchSlice } from "@/stores/email/slices/search";
import { createFlagsSlice } from "@/stores/email/slices/flags";
import { createMoveSlice } from "@/stores/email/slices/move";
import { createDeleteSlice } from "@/stores/email/slices/delete";
import { createArchiveSlice } from "@/stores/email/slices/archive";
import { createMailboxesSlice } from "@/stores/email/slices/mailboxes";
import { createRefreshSlice } from "@/stores/email/slices/refresh";
import { createListSlice, followShownFolderList } from "@/stores/email/slices/list";
import { createSendSlice } from "@/stores/email/slices/send";
import { createSpamSlice } from "@/stores/email/slices/spam";
import { createPushSlice } from "@/stores/email/slices/push";
import { createScheduledSlice } from "@/stores/email/slices/scheduled";
import { createUnifiedSlice } from "@/stores/email/slices/unified";
import { createThreadsSlice } from "@/stores/email/slices/threads";
import { prepareFetchedRows } from "@/stores/email/scheduled";
import { listRowKey } from "@/stores/email/folder-list";
import { mailboxesInView } from "@/stores/email/routing";
import { followUnifiedCounts } from "@/stores/email/unified-projection";
import { bootEmailSnapshot } from "@/stores/email/snapshot";
import { initialEmailState } from "@/stores/email/initial-state";
import type { EmailStore } from "@/stores/email/types";
// Public names of the email store that live in its modules.
export { buildTagViewAccountClients, buildUnifiedAccountClients, invalidateUnifiedMailboxes, loadAccountMailboxes, unifiedScopeOptions } from "@/stores/email/account-clients";
export { ArchiveMailboxNotFoundError, ensureArchiveMailbox, findArchiveMailbox } from "@/stores/email/archive";
export { TrashMailboxNotFoundError, bulkDeleteIsPermanent, emptyFolderMovesToTrash, findTrashMailbox, shouldConfirmBulkDelete, viewedFolder } from "@/stores/email/deletes";
export { pendingInitialData, withDraftChanges } from "@/stores/email/folder-list";
export { captureViewToken } from "@/stores/email/list-requests";
export { canRemoveFromFolder, captureListedMove, removalFolder } from "@/stores/email/moves";
export { emailRestorePoint, restoreBatchesFor, restoreBatchesForSelection } from "@/stores/email/restore-points";
export { MoveFolderUnavailableError, accountFolders, emailLinkSource, emailWriteSource, isAggregateListView, listRowSource, mailboxesInView, moveFoldersFor, resolveEmailActionContext, resolveEmailBlobContext, resolveKeywordActionContext, resolveUnstampedEmailAccountId } from "@/stores/email/routing";
export { annotateScheduledEmail, annotateScheduledEmails } from "@/stores/email/scheduled";
export { isUnscopedSearchActive } from "@/stores/email/search-helpers";
export { resolveSelectedEmails } from "@/stores/email/source-batches";
export type { BatchActionTarget, CrossAccountMoveReceipt, EmailActionSource, EmailBlobContext, EmailRestoreBatch, EmailRestorePoint, EmailWriteSource, ListRow, MoveFolders, MoveUnavailableReason } from "@/stores/email/types";
// End of public names.

export const useEmailStore = create<EmailStore>((set, get) => ({
  ...initialEmailState(),
  ...createListSlice(set, get),
  ...createRefreshSlice(set, get),
  ...createMailboxesSlice(set, get),
  ...createArchiveSlice(set, get),
  ...createDeleteSlice(set, get),
  ...createMoveSlice(set, get),
  ...createFlagsSlice(set, get),
  ...createSearchSlice(set, get),
  ...createSelectionSlice(set, get),
  ...createThreadsSlice(set, get),
  ...createUnifiedSlice(set, get),
  ...createScheduledSlice(set, get),
  ...createPushSlice(set, get),
  ...createSpamSlice(set, get),
  ...createSendSlice(set, get),
}));

bindEmailStore(useEmailStore);

// Plugin re-render for already fetched emails.
// Plugins can trigger: window.dispatchEvent(new Event('plugin:rerender-fetched-emails'))
if (typeof window !== 'undefined') {
  window.addEventListener('plugin:rerender-fetched-emails', async () => {
    const emails = await prepareFetchedRows(useEmailStore.getState().emails, useEmailStore.getState);
    useEmailStore.setState({ emails });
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

// Opening a message holds its list row (see listHold), however it was opened:
// a click, next/previous, or the pick after a delete. This runs before the
// message is marked read, so the hold records it unread.
useEmailStore.subscribe((state, prev) => {
  const email = state.selectedEmail;
  if (!email || email.id === prev.selectedEmail?.id) return;
  state.holdListRow(listRowKey(email, state.isScheduledView));
});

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

if (typeof window !== 'undefined') bootEmailSnapshot(useEmailStore);
