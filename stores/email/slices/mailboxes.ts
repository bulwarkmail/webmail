import { destroyTrashChildren, FolderTreeChanged, trashChildren, trashIds } from '@/lib/folder-trash';
import { KEYWORD_SEEN } from "@/lib/jmap/patch-pointer";
import { IncompleteDeleteError } from "@/lib/jmap/delete-error";
import type { Email, Mailbox} from "@/lib/jmap/types";
import { isUnifiedMailboxId, isCrossViewId } from "@/lib/jmap/types";
import type { IJMAPClient } from "@/lib/jmap/client-interface";
import { useSettingsStore } from "@/stores/settings-store";
import { emailHooks } from "@/lib/plugin-hooks";
import { mailboxToView } from "@/lib/plugin-mail-hooks";
import { emailInMailbox } from "@/lib/move-targets";
import { emailKeyFor } from "@/lib/thread-utils";
import { jmapIdOf } from "@/lib/unified-mailbox";
import { isAllFoldersSearchScope } from "@/lib/search-scope-folders";
import { useAuthStore } from "@/stores/auth-store";
import { currentStoreEpoch } from "@/lib/store-epoch";
import { refreshMailboxesForViewingAccount } from "@/stores/email/archive";
import { markReadAskingPlugins } from "@/stores/email/batch-writes";
import { patchViewedFolders } from "@/stores/email/counters";
import { emptyFolderMovesToTrash, findTrashMailbox } from "@/stores/email/deletes";
import { captureEmailListView, newList, readFoldersInTurn, setForThisLogin, withoutGoneFolder, withoutListLeft } from "@/stores/email/list-requests";
import { coalesceRefresh } from "@/stores/email/refresh-coalescing";
import { invalidateUnifiedMailboxes, seedUnifiedMailboxes, withUnansweredAccounts } from "@/stores/email/account-clients";
import { dropSourceMailboxSnapshots, isClientOnScreen, listRowSource, loginClient, loginOfChange, mailboxesInView, namespacedFolder, resolveActionClient, resolveMailboxAccountTarget, resolveMailboxMutationContext, resolveOwnerAccountTarget, sourceMailboxesKey, viewedClient } from "@/stores/email/routing";
import { setKeyword, withCachedKeyword, withRowKeywords } from "@/stores/email/row-patches";
import { VIRTUAL_SCHEDULED_MAILBOX_ID } from "@/stores/email/scheduled";
import { currentSearchScopeDefault } from "@/stores/email/search-helpers";
import { startMailFolder } from "@/stores/email/snapshot";
import { cancelEmailSearch } from "@/stores/email/search-results";
import type { EmailStore, FolderChange, StoreGet, StoreSet } from "@/stores/email/types";

/** Writes `update` to the folder list of `browsed`, the login browsed when the action started, or of the active login. */
function patchBrowsedFolders(browsed: string | null, update: (mb: Mailbox) => Mailbox, set: StoreSet, get: StoreGet): void {
  if (browsed) {
    set((state) => ({
      accountMailboxes: {
        ...state.accountMailboxes,
        [browsed]: (state.accountMailboxes[browsed] ?? []).map(update),
      },
    }));
  } else {
    set({ mailboxes: get().mailboxes.map(update) });
  }
}

/**
 * Where emptying a folder takes its mail: the account's Trash, unless the
 * folder is Trash or Junk or the user deletes permanently (no Trash then).
 * Throws when it goes to a Trash the account doesn't have: the user asked to
 * move to trash, not permanently delete.
 */
function emptyTarget(mailbox: Mailbox | undefined, mailboxes: Mailbox[], accountId: string | undefined): { trashMailbox?: Mailbox; markAsRead: boolean } {
  if (!mailbox || !emptyFolderMovesToTrash(mailbox)) return { markAsRead: false };
  const trashMailbox = findTrashMailbox(mailboxes, { accountId });
  if (!trashMailbox) throw new Error('Trash mailbox not found - cannot move emails to trash');
  return { trashMailbox, markAsRead: useSettingsStore.getState().deleteAction === 'trash-and-read' };
}

/** The list without the rows a partly failed empty destroyed; a refused or unacknowledged destroy leaves its message accessible. */
function withoutDestroyedFolderRows(state: EmailStore, wasDestroyed: (email: Email) => boolean): Partial<EmailStore> {
  const selectedEmailKeys = new Set(state.selectedEmailKeys);
  const keep = (email: Email) => {
    if (!wasDestroyed(email)) return true;
    selectedEmailKeys.delete(emailKeyFor(email));
    return false;
  };
  const emails = state.emails.filter(keep);
  const threadEmailsCache = new Map(state.threadEmailsCache);
  for (const [key, members] of state.threadEmailsCache) {
    const remaining = members.filter(keep);
    if (remaining.length !== members.length) threadEmailsCache.set(key, remaining);
  }
  return {
    emails,
    selectedEmailKeys,
    threadEmailsCache,
    selectedEmail: state.selectedEmail && wasDestroyed(state.selectedEmail) ? null : state.selectedEmail,
    totalEmails: Math.max(emails.length, state.totalEmails - (state.emails.length - emails.length)),
  };
}

/** The counters once the folder is empty: none in it, and its messages in the Trash when they went there. */
function emptiedCounters(mailboxId: string, mailbox: Mailbox | undefined, trashMailbox: Mailbox | undefined, markAsRead: boolean): (mb: Mailbox) => Mailbox {
  return (mb) => {
    if (mb.id === mailboxId) {
      return { ...mb, totalEmails: 0, unreadEmails: 0, totalThreads: 0, unreadThreads: 0 };
    }
    if (mailbox && mb.id === trashMailbox?.id) {
      return {
        ...mb,
        totalEmails: mb.totalEmails + mailbox.totalEmails,
        unreadEmails: mb.unreadEmails + (markAsRead ? 0 : mailbox.unreadEmails),
        totalThreads: mb.totalThreads + mailbox.totalThreads,
        unreadThreads: mb.unreadThreads + (markAsRead ? 0 : mailbox.unreadThreads),
      };
    }
    return mb;
  };
}

/** An empty of one folder, as it started. */
interface FolderEmpty {
  client: IJMAPClient;
  actionClient: IJMAPClient;
  mailboxId: string;
  mailbox: Mailbox;
  accountId: string | undefined;
  browsed: string | null;
  isCurrentView: () => boolean;
  /** Whether the folder counters on screen are still this empty's login's. */
  ownsCounters: () => boolean;
}

/**
 * Reconcile folder counts for the owning account from the server after
 * emptying (messages shared with another folder only left the emptied folder
 * and did not enter Trash).
 */
async function refreshEmptiedCounts(
  actionClient: IJMAPClient,
  accountId: string | undefined,
  browsed: string | null,
  ownsCounters: () => boolean,
  set: StoreSet,
  get: StoreGet,
): Promise<void> {
  if (!ownsCounters() || typeof actionClient.getMailboxes !== 'function') return;
  const fresh = await actionClient.getMailboxes(accountId).catch(() => []);
  if (!ownsCounters() || fresh.length === 0) return;
  const byJmapId = new Map(fresh.map(mb => [mb.originalId || mb.id, mb]));
  patchBrowsedFolders(browsed, (mb) => {
    if (accountId ? mb.accountId !== accountId : mb.isShared) return mb;
    const counts = byJmapId.get(jmapIdOf(mb));
    if (!counts) return mb;
    const { totalEmails, unreadEmails, totalThreads, unreadThreads } = counts;
    return { ...mb, totalEmails, unreadEmails, totalThreads, unreadThreads };
  }, set, get);
}

/**
 * Part of the folder went (destroyed, moved to the trash, or removed from this
 * folder) before the server refused the rest (#1773, #1785): those rows leave
 * the list, and the sidebar gets the owning account's counts, also after
 * folder navigation.
 */
async function settlePartialEmpty(empty: FolderEmpty, error: IncompleteDeleteError, set: StoreSet, get: StoreGet): Promise<void> {
  const { client, actionClient, mailboxId, mailbox, accountId, browsed, isCurrentView, ownsCounters } = empty;
  if (isCurrentView() && get().selectedMailbox === mailboxId) {
    const removed = new Set(error.destroyedIds);
    const wasRemoved = (email: Email) => removed.has(email.id) && emailInMailbox(email, mailbox);
    set((state) => withoutDestroyedFolderRows(state, wasRemoved));
    if (!get().emails.length && get().hasMoreEmails) await get().refreshCurrentMailbox(client);
  }
  await refreshEmptiedCounts(actionClient, accountId, browsed, ownsCounters, set, get);
}

/**
 * The list and the loaded conversations once folder `mailboxId` of `login`
 * and `account` is read. Folder ids repeat across accounts, so a list of
 * several accounts goes by the source of each row.
 */
function readFolderRows(state: EmailStore, mailboxId: string, mailbox: Mailbox | undefined, login: string | undefined, account: string): Partial<EmailStore> {
  const sourceOf = listRowSource(state);
  const isInFolder = (e: Email) => {
    if (!(mailbox ? emailInMailbox(e, mailbox) : e.mailboxIds?.[mailboxId])) return false;
    const source = sourceOf(e);
    return source.login === login && source.account === account;
  };
  return {
    ...withRowKeywords(state, isInFolder, setKeyword(KEYWORD_SEEN, true)),
    threadEmailsCache: withCachedKeyword(state.threadEmailsCache, isInFolder, KEYWORD_SEEN, true),
  };
}

export function createMailboxesSlice(set: StoreSet, get: StoreGet): Pick<EmailStore, 'setViewingAccount' | 'selectAccountMailbox' | 'fetchAccountMailboxes' | 'selectMailbox' | 'fetchMailboxes' | 'applyMailboxDelta' | 'createMailbox' | 'renameMailbox' | 'deleteMailbox' | 'setMailboxSubscribed' | 'setMailboxRole' | 'reorderMailboxes' | 'moveMailbox' | 'moveMailboxes' | 'emptyMailbox' | 'markAllMailboxesAsRead' | 'markMailboxAsRead' | 'fetchQuota'> {
  // A later query can fail after earlier pages were written. A skipped
  // refresh would leave the old counts indefinitely. Keep the write error
  // even when a background read fails too.
  async function markReadInView(client: IJMAPClient, write: () => Promise<number | null>, mailboxId?: string, change?: FolderChange) {
    const current = captureEmailListView(get);
    const { selectedMailbox, selectedKeyword, isUnifiedView, viewingAccountId } = get();
    const viewingId = loginOfChange(get, change);
    const sameLogin = viewingAccountId === viewingId;
    // The folder itself, or another view (a tag, the unified inbox, another
    // folder) that may show the same messages.
    const showsFolder = sameLogin && !!selectedMailbox && !selectedKeyword && !isUnifiedView && (!mailboxId || selectedMailbox === mailboxId);
    try {
      return await write();
    } catch (error) {
      if (current()) {
        const refresh = async () => {
          if (viewingId) await get().fetchAccountMailboxes(resolveActionClient(get, client, viewingId), viewingId);
          else await get().fetchMailboxes(client);
        };
        const recovery: Promise<unknown>[] = [refresh()];
        if (!viewingId) recovery.push(get().fetchTagCounts(client));
        if (sameLogin || isUnifiedView) {
          recovery.push(showsFolder
            ? get().fetchEmails(client, selectedMailbox, { background: true })
            : get().refreshCurrentMailbox(client));
        }
        await Promise.allSettled(recovery);
        if (current() && sameLogin) set({ error: error instanceof Error ? error.message : 'Failed to mark folder as read' });
      }
      throw error;
    }
  }

  return {
    setViewingAccount: (accountId) => set(state => ({
      viewingAccountId: accountId,
      ...(accountId !== state.viewingAccountId ? {
        ...cancelEmailSearch(get, state), viewToken: state.viewToken + 1,
      } : {}),
    })),

    selectAccountMailbox: (accountId, mailboxId) => set(state => ({
      ...cancelEmailSearch(get, state),
      viewingAccountId: accountId,
      selectedMailbox: mailboxId,
      // The search panel's folder scope names a folder of the account we are
      // leaving. It resolves against `mailboxesInView()`, which now
      // returns the NEW account's list, so the id no longer matches: the search
      // would query that foreign folder id against the wrong account and come
      // back empty, while the dropdown (which renders no matching option) reads
      // "All folders". Reset it so the scope matches what is shown. (#1082)
      // Only the new account's own list names its Spam/Trash: another
      // account's mailbox ids can collide with them. A scope that follows
      // the open folder moves to the new one.
      searchMailboxId: state.searchScopeFollowsFolder
        ? mailboxId
        : currentSearchScopeDefault(
          accountId ? state.accountMailboxes[accountId] ?? [] : state.mailboxes,
          mailboxId,
        ),
      ...withoutListLeft(state, { viewingAccountId: accountId, selectedMailbox: mailboxId, selectedKeyword: null }),
      selectedKeyword: null,
      selectedKeywordAccountId: null,
      // Leave the Scheduled view: its list would stay over the folder (#1944).
      isScheduledView: false,
      scheduledAccountScope: null,
    })),

    fetchAccountMailboxes: async (client, accountId, clientAccountId) => {
      try {
        // `accountId` is overloaded across callers:
        //  - a real login (AccountEntry.id, e.g. per-account sidebar / cross-account
        //    move) → `client` is that account's own login; getMailboxes() returns the
        //    right list.
        //  - a JMAP account id with no own login (a shared/group owner, used by the
        //    unified archive refresh) → must fetch by that JMAP id through the
        //    delegating client, else we'd cache the delegating account's own folders
        //    under the owner key.
        // Distinguish by whether a directly-logged-in client exists for the id.
        const hasOwnLogin = !!useAuthStore.getState().getClientForAccount(accountId);
        // Another account's folders under the ids the login lists them by.
        const mailboxes = (hasOwnLogin
          ? await client.getMailboxes()
          : await client.getMailboxes(accountId)).map(m => m.isShared ? namespacedFolder(m) : m);
        // Signed out meanwhile: the list is that session's, not the next one's.
        // The login reading it is the account's own, or the one named for it.
        const login = hasOwnLogin ? accountId : clientAccountId;
        if (login && loginClient(login) !== client) return;
        // Re-check the cache after the await to avoid stomping a more recent
        // fetch that finished while this one was in flight.
        set((state) => ({
          accountMailboxes: {
            ...(hasOwnLogin ? dropSourceMailboxSnapshots(state.accountMailboxes, accountId, client.getAccountId()) : state.accountMailboxes),
            [accountId]: mailboxes,
            ...(clientAccountId ? { [sourceMailboxesKey(clientAccountId, accountId)]: mailboxes } : {}),
          },
        }));
      } catch (error) {
        console.error(`Failed to fetch mailboxes for account ${accountId}:`, error);
      }
    },

    selectMailbox: (mailboxId) => set(state => {
      const mailboxes = mailboxesInView(state);
      // The folder's default search scope follows it (Spam and Trash search
      // themselves); a scope the user picked in the dropdown stays. The
      // unread badge's scope follows any real folder.
      const scopeIsDefault = state.searchMailboxId === currentSearchScopeDefault(mailboxes, state.selectedMailbox);
      const scopeFollows = state.searchScopeFollowsFolder && mailboxes.some(m => m.id === mailboxId);
      return {
        ...cancelEmailSearch(get, state),
        selectedMailbox: mailboxId,
        ...(scopeFollows
          ? { searchMailboxId: mailboxId }
          : scopeIsDefault ? { searchMailboxId: currentSearchScopeDefault(mailboxes, mailboxId) } : {}),
        ...withoutListLeft(state, { selectedMailbox: mailboxId, selectedKeyword: null }),
        selectedKeyword: null,
        selectedKeywordAccountId: null,
      };
    }),

    // JMAP operations
    fetchMailboxes: (client, options) => coalesceRefresh(client, 'mailboxes', async (starts) => {
      const read = await readFoldersInTurn(client, async (turn): Promise<Mailbox[] | undefined> => {
        starts();
        // The folder list is the active login's, by the time this one's turn comes too.
        if (!isClientOnScreen(get, client, null)) return;
        // An account switch while this is in flight empties the stores for the
        // next account; this account's folders must not land in them.
        const epoch = currentStoreEpoch();
        const stale = () => currentStoreEpoch() !== epoch || turn.overtaken();
        // Only toggle the email list's isLoading on the initial load. Background
        // refreshes (after a move/archive that may have created new folders) must
        // not flash the list's loading state, which hides the results-count bar
        // and dims the list while folders re-fetch.
        const isInitialLoad = get().mailboxes.length === 0;
        if (isInitialLoad) set({ isLoading: true, error: null, listError: null });
        try {
          // With their states, so a later Mailbox push can be resolved as a
          // delta (applyMailboxDelta) instead of this full refetch.
          const fetched = await client.getAllMailboxesWithState({ includeQuota: options?.includeQuota });
          if (stale()) return;
          const mailboxes = withUnansweredAccounts(fetched, get().mailboxes);
          if ('quota' in fetched && fetched.quota !== undefined) {
            options?.onQuotaResolved?.();
          }

          // Guard against a transient fetch returning an empty list (e.g. a server
          // concurrent-request limit hit during a burst of deletes). Replacing a
          // populated folder list with [] leaves the sidebar stuck on "Loading
          // mailboxes..." until the next successful refetch. Keep what we have.
          if (mailboxes.length === 0 && !isInitialLoad) {
            return;
          }

          // Auto-select inbox if no mailbox is selected or the current selection
          // doesn't exist in the fetched list (e.g. after an account switch)
          const currentSelectedMailbox = get().selectedMailbox;
          const selectionValid = currentSelectedMailbox === VIRTUAL_SCHEDULED_MAILBOX_ID
            // Another login's folder is open: these are not the folders it is one of.
            || !!get().viewingAccountId
            // Unified per-role views (All Inbox/Drafts/Junk/…) and cross-account views
            // (All unread/starred/all) use a virtual id not present in the fetched
            // list. A background refresh after a delete must not clobber it and jump
            // the user back to the inbox.
            || isUnifiedMailboxId(currentSelectedMailbox)
            || isCrossViewId(currentSelectedMailbox)
            || (currentSelectedMailbox && mailboxes.some(m => m.id === currentSelectedMailbox));
          // A first load with folders leaves isLoading on: the first page is
          // fetched next and turns it off. Dropping it here showed "No emails"
          // between the two, and a new skeleton after it.
          const loadingPatch = isInitialLoad && mailboxes.length === 0
            ? { isLoading: false, mailboxSyncStates: fetched.states }
            : { mailboxSyncStates: fetched.states };
          // Find inbox from PRIMARY account (not shared accounts)
          const inboxMailbox = mailboxes.find(m => m.role === 'inbox' && !m.isShared);
          // The first folders of a page loaded on a link: the folder the link
          // shows (a shared account's inbox for a message there), so the list
          // doesn't load the own inbox first and then swap.
          const startFolder = isInitialLoad && !selectionValid
            ? startMailFolder(mailboxes, useAuthStore.getState().activeAccountId)
            : null;
          const nextSelected = selectionValid ? currentSelectedMailbox : startFolder ?? inboxMailbox?.id ?? '';
          // A default search scope moves to the default of the folder now open:
          // a folder opened before the list arrived, or the inbox picked here,
          // only gets its scope once it is in the list (#1485). A scope naming a
          // folder that is gone (e.g. the Spam/Trash the default scope followed)
          // falls back to the default as well.
          const { searchMailboxId: scope, searchScopeFollowsFolder } = get();
          const nextInView = mailboxesInView({ ...get(), mailboxes });
          const nextDefault = currentSearchScopeDefault(nextInView, nextSelected);
          const scopeGone = !isAllFoldersSearchScope(scope) && !nextInView.some(m => m.id === scope);
          const scopeWasDefault = !searchScopeFollowsFolder
            && scope === currentSearchScopeDefault(mailboxesInView(get()), currentSelectedMailbox);
          const scopePatch = (scopeGone || scopeWasDefault) && scope !== nextDefault
            ? { searchMailboxId: nextDefault }
            : {};
          const quotaPatch = options?.includeQuota && 'quota' in fetched && fetched.quota !== undefined
            ? { quota: fetched.quota }
            : {};
          seedUnifiedMailboxes(client, mailboxes);
          // The open folder is gone: its message and rows go with it. A tag's list isn't
          // the folder's behind it.
          const folderGone = !isInitialLoad && !!currentSelectedMailbox && nextSelected !== currentSelectedMailbox && !get().selectedKeyword;
          set((state) => ({
            mailboxes,
            accountMailboxes: dropSourceMailboxSnapshots(state.accountMailboxes, useAuthStore.getState().activeAccountId),
            selectedMailbox: nextSelected, ...scopePatch, ...loadingPatch, ...quotaPatch,
            ...(folderGone ? withoutGoneFolder(state) : {}),
          }));
          turn.wrote();
          if (folderGone && nextSelected) void get().fetchEmails(client, nextSelected);
          return mailboxes;
        } catch (error) {
          if (stale()) return;
          // The existing folder list is deliberately left untouched: a failed
          // background refresh must never blank the sidebar (#780).
          const message = error instanceof Error ? error.message : "Failed to fetch mailboxes";
          set({
            error: message,
            ...(isInitialLoad ? { isLoading: false, listError: message } : {})
          });
        }
      });
      // Publish the existing mailbox-refresh extension hook after a successful
      // fetch. This is also emitted for Mailbox-only state changes (for example
      // an empty provider label), where no Email fetch follows. The next reading
      // of the folders doesn't wait for the plugins.
      if (read && emailHooks.onMailboxesRefresh.size > 0) await emailHooks.onMailboxesRefresh.emit(read.map(mailboxToView));
    }),

    // In turn: each starts from the counts and states the reading before it left.
    applyMailboxDelta: async (client, changed) => {
      const { applied, patched } = await readFoldersInTurn(client, async (turn): Promise<{ applied: boolean; patched?: Mailbox[] }> => {
        // The folder list is the active login's.
        if (!isClientOnScreen(get, client, null)) return { applied: false };
        // The answer is about this login: after an account switch it touches nothing.
        const setHere = setForThisLogin(set);
        const states = { ...get().mailboxSyncStates };
        let mailboxes = get().mailboxes;
        if (mailboxes.length === 0) return { applied: false };
        let anyPatched = false;
        const patchedAccounts: string[] = [];

        for (const [acct, types] of Object.entries(changed)) {
          const pushedState = types?.Mailbox;
          if (!pushedState) continue;
          const since = states[acct];
          // Unknown baseline for this account (e.g. it appeared after the last
          // full fetch) - the delta cannot be trusted, refetch everything.
          if (!since) return { applied: false };
          if (since === pushedState) continue;

          const delta = await client.getMailboxChanges(since, acct);
          if (!delta) return { applied: false };
          // The team notes folder isn't in the list (lib/team-mailboxes/
          // hidden-folders.ts). Every note written changes its counters; without
          // this each note would look like an unknown folder and refetch every
          // folder tree.
          const hidden = new Set(client.hiddenMailboxIds(acct));
          const updated = delta.updated.filter((id) => !hidden.has(id));
          const destroyed = delta.destroyed.filter((id) => !hidden.has(id));
          // Folders created or destroyed change the tree shape (parents,
          // selection validity, auto-created role folders) - let fetchMailboxes
          // handle that path as before.
          if (delta.hasMoreChanges || delta.created.length > 0 || destroyed.length > 0) {
            return { applied: false };
          }
          if (updated.length > 0) {
            const fresh = await client.getMailboxesByIds(updated, acct);
            const freshById = new Map(fresh.map((mb) => [jmapIdOf(mb), mb]));
            // An updated folder we don't have (or that vanished between the two
            // calls) means the local list is out of step - fall back.
            for (const id of updated) {
              const known = mailboxes.some((mb) => mb.accountId === acct && (jmapIdOf(mb)) === id);
              if (!known || !freshById.has(id)) return { applied: false };
            }
            mailboxes = mailboxes.map((mb) =>
              mb.accountId === acct ? (freshById.get(jmapIdOf(mb)) ?? mb) : mb,
            );
            anyPatched = true;
            patchedAccounts.push(acct);
          }
          states[acct] = delta.newState;
        }

        // What a later reading wrote has this change too.
        if (turn.overtaken()) return { applied: true };
        let accountMailboxes = get().accountMailboxes;
        if (patchedAccounts.length > 0) {
          invalidateUnifiedMailboxes(client);
          const activeLogin = useAuthStore.getState().activeAccountId;
          for (const acct of patchedAccounts) {
            accountMailboxes = dropSourceMailboxSnapshots(accountMailboxes, activeLogin, acct);
          }
        }
        setHere({
          mailboxes,
          mailboxSyncStates: states,
          ...(patchedAccounts.length > 0 ? { accountMailboxes } : {}),
        });
        turn.wrote();
        return { applied: true, ...(anyPatched ? { patched: mailboxes } : {}) };
      });
      // Same extension hook a full refresh publishes, so plugins that mirror
      // folder counters see delta updates too.
      if (patched && emailHooks.onMailboxesRefresh.size > 0) await emailHooks.onMailboxesRefresh.emit(patched.map(mailboxToView));
      return applied;
    },

    // Mailbox management
    createMailbox: async (client, name, parentId, accountId, change): Promise<boolean> => {
      const viewingId = loginOfChange(get, change);
      // The answer is about this login: after an account switch it touches nothing.
      const setHere = setForThisLogin(set);
      try {
        // Root creation is personal unless its UI caller explicitly supplies a
        // shared/group account (the account header's context menu). Never infer
        // a root target merely from whichever mailbox happens to be selected.
        const target = parentId
          ? resolveMailboxMutationContext(get, client, parentId, viewingId)
          : { ...resolveMailboxAccountTarget(get, client, accountId, viewingId), mailboxId: undefined };
        if (emailHooks.onBeforeMailboxCreate.size > 0
          && !(await emailHooks.onBeforeMailboxCreate.intercept({ name, parentId: parentId ?? null }))) {
          return false;
        }
        const created = await target.client.createMailbox(name, target.mailboxId, target.accountId);
        invalidateUnifiedMailboxes(target.client);
        void emailHooks.onMailboxCreate.emit({ mailboxId: created?.id ?? null, name, parentId: parentId ?? null });
        await refreshMailboxesForViewingAccount(get, set, client, viewingId);
      } catch (error) {
        setHere({ error: error instanceof Error ? error.message : 'Failed to create folder' });
        throw error;
      }
      return true;
    },

    renameMailbox: async (client, mailboxId, name, options): Promise<boolean> => {
      if (options?.loginId && options.loginId !== useAuthStore.getState().activeAccountId) {
        const targetLoginId = options.loginId;
        const targetClient = loginClient(targetLoginId);
        if (!targetClient) throw new Error('Not connected');
        const state = get();
        const ownList = state.accountMailboxes[targetLoginId] ?? [];
        const sharedList = state.accountSharedMailboxes[targetLoginId] ?? [];
        const mailbox = ownList.find((mb) => mb.id === mailboxId) ?? sharedList.find((mb) => mb.id === mailboxId);
        if (!mailbox) throw new Error('Folder not found');
        const ownerAccountId = mailbox.isShared ? mailbox.accountId : undefined;
        const target = resolveOwnerAccountTarget(targetClient, ownerAccountId);
        const jmapId = mailbox.originalId || mailboxId;
        if (emailHooks.onBeforeMailboxRename.size > 0
          && !(await emailHooks.onBeforeMailboxRename.intercept({ mailboxId, name }))) {
          return false;
        }
        await target.client.updateMailbox(jmapId, { name }, target.accountId);
        invalidateUnifiedMailboxes(target.client);
        void emailHooks.onMailboxRename.emit({ mailboxId, name, previousName: mailbox.name });
        if (loginClient(targetLoginId) !== targetClient) return true;
        const renamedAccountId = mailbox.accountId ?? targetClient.getAccountId();
        set((s) => ({
          // It can be the active login by now.
          ...(targetLoginId === useAuthStore.getState().activeAccountId ? { mailboxes: s.mailboxes.map((mb) => (mb.id === mailboxId ? { ...mb, name } : mb)) } : {}),
          accountMailboxes: {
            ...dropSourceMailboxSnapshots(s.accountMailboxes, targetLoginId, renamedAccountId),
            ...(s.accountMailboxes[targetLoginId]
              ? { [targetLoginId]: s.accountMailboxes[targetLoginId].map((mb) => (mb.id === mailboxId ? { ...mb, name } : mb)) }
              : {}),
          },
          ...(s.accountSharedMailboxes[targetLoginId] ? {
            accountSharedMailboxes: {
              ...s.accountSharedMailboxes,
              [targetLoginId]: s.accountSharedMailboxes[targetLoginId].map((mb) => (mb.id === mailboxId ? { ...mb, name } : mb)),
            },
          } : {}),
        }));
        return true;
      }

      // Resolution errors are synchronous; after dispatch, only the captured
      // login/client and mailbox owner may receive success or failure state.
      let isCurrentContext = () => true;
      try {
        const viewingId = loginOfChange(get, options);
        const folders = () => mailboxesInView({ ...get(), viewingAccountId: viewingId });
        const target = resolveMailboxMutationContext(get, client, mailboxId, viewingId);
        const epoch = currentStoreEpoch();
        const auth = useAuthStore.getState();
        const actionClient = resolveActionClient(get, client, viewingId);
        const actionAccountId = actionClient.getAccountId();
        const ownerAccountId = target.ownerAccountId ?? actionAccountId;
        const previousName = folders().find(mb => mb.id === mailboxId)?.name ?? null;
        isCurrentContext = () => {
          const currentAuth = useAuthStore.getState();
          if (currentStoreEpoch() !== epoch
            || currentAuth.activeAccountId !== auth.activeAccountId
            || currentAuth.client !== auth.client
            || loginOfChange(get, options) !== viewingId
            || viewedClient(get, client, viewingId) !== actionClient
            || actionClient.getAccountId() !== actionAccountId) return false;
          const currentTarget = resolveMailboxAccountTarget(get, client, target.ownerAccountId, viewingId);
          const currentMailbox = folders().find(mb => mb.id === mailboxId);
          return currentTarget.client === target.client && currentTarget.accountId === target.accountId
            && (!currentMailbox || (currentMailbox.accountId ?? actionAccountId) === ownerAccountId);
        };
        if (emailHooks.onBeforeMailboxRename.size > 0
          && !(await emailHooks.onBeforeMailboxRename.intercept({ mailboxId, name }))) {
          return false;
        }
        await target.client.updateMailbox(target.mailboxId, { name }, target.accountId);
        invalidateUnifiedMailboxes(target.client);
        void emailHooks.onMailboxRename.emit({ mailboxId, name, previousName });
        // The server succeeded even if an account switch made its view stale.
        // The epoch also rejects A -> B -> A, without rejecting folder navigation.
        if (!isCurrentContext()) return true;
        if (viewingId) {
          set((state) => ({
            accountMailboxes: {
              ...dropSourceMailboxSnapshots(state.accountMailboxes, viewingId, ownerAccountId),
              [viewingId]: (state.accountMailboxes[viewingId] ?? []).map(mb =>
                mb.id === mailboxId ? { ...mb, name } : mb
              ),
            },
          }));
        } else {
          set((state) => ({
            mailboxes: state.mailboxes.map(mb =>
              mb.id === mailboxId ? { ...mb, name } : mb
            ),
            accountMailboxes: dropSourceMailboxSnapshots(state.accountMailboxes, useAuthStore.getState().activeAccountId, ownerAccountId),
          }));
        }
      } catch (error) {
        if (isCurrentContext()) set({ error: error instanceof Error ? error.message : 'Failed to rename folder' });
        throw error;
      }
      return true;
    },

    deleteMailbox: async (client, mailboxId, options): Promise<boolean> => {
      const epoch = currentStoreEpoch();
      // Whose folder it is, as the sidebar can be elsewhere by the time the server answers.
      const viewingId = get().viewingAccountId;
      // The answer is about this login: after an account switch it touches nothing.
      const setHere = setForThisLogin(set);
      try {
        const target = resolveMailboxMutationContext(get, client, mailboxId);
        const deletedName = mailboxesInView(get()).find(mb => mb.id === mailboxId)?.name ?? null;
        if (emailHooks.onBeforeMailboxDelete.size > 0
          && !(await emailHooks.onBeforeMailboxDelete.intercept({ mailboxId, name: deletedName }))) {
          return false;
        }
        // Only pass the options when set: the plain call keeps the two-argument
        // shape other client implementations (demo, plugins) expect.
        if (options?.removeEmails) {
          await target.client.deleteMailbox(target.mailboxId, target.accountId, options);
        } else {
          await target.client.deleteMailbox(target.mailboxId, target.accountId);
        }
        invalidateUnifiedMailboxes(target.client);
        void emailHooks.onMailboxDelete.emit({ mailboxId, name: deletedName });
        const deletedAccountId = target.ownerAccountId ?? target.client.getAccountId();
        const wasOpen = get().selectedMailbox === mailboxId && get().viewingAccountId === viewingId;
        // The open folder's message and rows go with it. A tag's list isn't the folder's behind it.
        const folderGone = wasOpen && !get().selectedKeyword;
        const left = folderGone ? withoutGoneFolder(get()) : {};
        if (viewingId) {
          const updatedList = (get().accountMailboxes[viewingId] ?? []).filter(mb => mb.id !== mailboxId);
          const patch: Partial<EmailStore> = {
            accountMailboxes: { ...dropSourceMailboxSnapshots(get().accountMailboxes, viewingId, deletedAccountId), [viewingId]: updatedList },
            ...left,
          };
          if (wasOpen) {
            const inbox = updatedList.find(mb => mb.role === 'inbox' && !mb.isShared);
            if (inbox) patch.selectedMailbox = inbox.id;
          }
          setHere(patch);
        } else {
          const newMailboxes = get().mailboxes.filter(mb => mb.id !== mailboxId);
          const updates: Partial<EmailStore> = {
            mailboxes: newMailboxes,
            accountMailboxes: dropSourceMailboxSnapshots(get().accountMailboxes, useAuthStore.getState().activeAccountId, deletedAccountId),
            ...left,
          };
          if (wasOpen) {
            const inbox = newMailboxes.find(mb => mb.role === 'inbox' && !mb.isShared);
            if (inbox) updates.selectedMailbox = inbox.id;
          }
          setHere(updates);
        }
        // The inbox that took its place, unless the user went elsewhere meanwhile.
        if (folderGone && currentStoreEpoch() === epoch && get().selectedMailbox !== mailboxId) {
          void get().fetchEmails(client, get().selectedMailbox);
        }
      } catch (error) {
        setHere({ error: error instanceof Error ? error.message : 'Failed to delete folder' });
        throw error;
      }
      return true;
    },

    setMailboxSubscribed: async (client, mailboxId, isSubscribed, change) => {
      const viewingId = loginOfChange(get, change);
      const target = resolveMailboxMutationContext(get, client, mailboxId, viewingId);
      // The answer is about this login: after an account switch it touches nothing.
      const setHere = setForThisLogin(set);
      const apply = (value: boolean) => {
        const patch = (list: Mailbox[]) => list.map(mb => mb.id === mailboxId ? { ...mb, isSubscribed: value } : mb);
        if (viewingId) {
          setHere((state) => ({
            accountMailboxes: { ...state.accountMailboxes, [viewingId]: patch(state.accountMailboxes[viewingId] ?? []) },
          }));
        } else {
          setHere((state) => ({ mailboxes: patch(state.mailboxes) }));
        }
      };
      const previous = mailboxesInView({ ...get(), viewingAccountId: viewingId }).find(mb => mb.id === mailboxId)?.isSubscribed ?? true;
      apply(isSubscribed);
      try {
        await target.client.updateMailbox(target.mailboxId, { isSubscribed }, target.accountId);
      } catch (error) {
        apply(previous);
        throw error;
      }
    },

    setMailboxRole: async (client, mailboxId, role, change) => {
      // The answer is about this login: after an account switch it touches nothing.
      const setHere = setForThisLogin(set);
      const viewingId = loginOfChange(get, change);
      try {
        const target = resolveMailboxMutationContext(get, client, mailboxId, viewingId);
        // If assigning a role, first clear that role from every other mailbox in
        // the SAME owning account. Never clear the active user's role while
        // changing a shared/group mailbox (or vice versa).
        if (role) {
          const existing = mailboxesInView({ ...get(), viewingAccountId: viewingId }).filter((mb) =>
            mb.role === role
            && mb.id !== mailboxId
            && (target.ownerAccountId ? mb.accountId === target.ownerAccountId : !mb.isShared)
          ).map((mb) => resolveMailboxMutationContext(get, client, mb.id, viewingId));
          for (const existingTarget of existing) {
            await existingTarget.client.updateMailbox(existingTarget.mailboxId, { role: null }, existingTarget.accountId);
          }
        }
        await target.client.updateMailbox(target.mailboxId, { role }, target.accountId);
        await refreshMailboxesForViewingAccount(get, set, client, viewingId);
      } catch (error) {
        setHere({ error: error instanceof Error ? error.message : 'Failed to update folder role' });
        // The role may already be off its old folder: show what the server has.
        try {
          await refreshMailboxesForViewingAccount(get, set, client, viewingId);
        } catch { /* the role error is the one to report */ }
        throw error;
      }
    },

    reorderMailboxes: async (client, orderedIds, change) => {
      // The answer is about this login: after an account switch it touches nothing.
      const setHere = setForThisLogin(set);
      // Assign a 1-based sortOrder to the given sibling group in its new order.
      // sortOrder is the primary sort key (see buildMailboxTree), so this pins
      // the folders' arrangement in the sidebar and settings.
      const updates = orderedIds.map((id, idx) => ({ id, sortOrder: idx + 1 }));
      const applyLocal = (list: Mailbox[]) =>
        list.map(mb => {
          const u = updates.find(x => x.id === mb.id);
          return u ? { ...mb, sortOrder: u.sortOrder } : mb;
        });
      const viewingId = loginOfChange(get, change);
      const targets = updates.map((u) => ({ ...resolveMailboxMutationContext(get, client, u.id, viewingId), sortOrder: u.sortOrder }));
      // Optimistic local update so the reorder is reflected immediately.
      if (viewingId) {
        set((state) => ({
          accountMailboxes: {
            ...state.accountMailboxes,
            [viewingId]: applyLocal(state.accountMailboxes[viewingId] ?? []),
          },
        }));
      } else {
        set({ mailboxes: applyLocal(get().mailboxes) });
      }
      try {
        for (const target of targets) {
          await target.client.updateMailbox(target.mailboxId, { sortOrder: target.sortOrder }, target.accountId);
        }
      } catch (error) {
        setHere({ error: error instanceof Error ? error.message : 'Failed to reorder folders' });
        // Re-sync from server so local state doesn't drift from persisted order.
        await refreshMailboxesForViewingAccount(get, set, client, viewingId);
        throw error;
      }
    },

    moveMailbox: async (client, mailboxId, newParentId, orderedSiblingIds, scope, change) => {
      // The answer is about this login: after an account switch it touches nothing.
      const setHere = setForThisLogin(set);
      const sortUpdates = (orderedSiblingIds ?? []).map((id, idx) => ({ id, sortOrder: idx + 1 }));
      const movedSort = sortUpdates.find(u => u.id === mailboxId);

      // Optimistic local update so the folder appears under its new parent
      // immediately; the fetch below re-syncs with the server's view.
      const applyLocal = (list: Mailbox[]) =>
        list.map(mb => {
          const patch: Partial<Mailbox> = {};
          if (mb.id === mailboxId) patch.parentId = newParentId ?? undefined;
          const u = sortUpdates.find(x => x.id === mb.id);
          if (u) patch.sortOrder = u.sortOrder;
          return Object.keys(patch).length > 0 ? { ...mb, ...patch } : mb;
        });

      if (scope) {
        const auth = useAuthStore.getState();
        const scopedClient = scope.loginId
          ? loginClient(scope.loginId)
          : (!auth.activeAccountId ? client : undefined);
        if (!scopedClient) throw new Error('Not connected');
        const target = resolveOwnerAccountTarget(scopedClient, scope.ownerAccountId);
        if (scope.undo) {
          // A hidden parent can still exist, or have been deleted to Trash since the move.
          const all = await target.client.getMailboxes(target.accountId);
          const source = all.find(m => m.id === scope.jmapMailboxId);
          const trash = trashIds(all);
          const parent = scope.jmapParentId;
          if (!source || (source.parentId ?? null) !== scope.undo.from || trash.has(source.id)
            || (parent && (!all.some(m => m.id === parent) || trash.has(parent) !== scope.undo.wasInTrash))
            || (scope.loginId && loginClient(scope.loginId) !== scopedClient)) throw new FolderTreeChanged();
        }

        // Patch only the folder list that belongs to `scope.loginId`, never
        // whichever account happens to be open on screen.
        const isActiveLogin = scope.loginId === useAuthStore.getState().activeAccountId;
        const preMoveList = isActiveLogin ? get().mailboxes : (scope.loginId ? get().accountMailboxes[scope.loginId] ?? [] : []);
        const prevParentId = preMoveList.find((mb) => mb.id === mailboxId)?.parentId;
        const restoreLocal = (list: Mailbox[]) =>
          list.map((mb) => (mb.id === mailboxId ? { ...mb, parentId: prevParentId } : mb));
        set((state) => {
          const next: Partial<EmailStore> = {};
          if (isActiveLogin) next.mailboxes = applyLocal(state.mailboxes);
          if (scope.loginId && state.accountMailboxes[scope.loginId]) {
            next.accountMailboxes = {
              ...state.accountMailboxes,
              [scope.loginId]: applyLocal(state.accountMailboxes[scope.loginId]),
            };
          }
          return next;
        });

        const refreshScoped = async () => {
          if (scope.loginId && loginClient(scope.loginId) !== scopedClient) return;
          const activeNow = useAuthStore.getState().activeAccountId;
          if (scope.loginId === activeNow) {
            await get().fetchMailboxes(scopedClient);
          }
          if (scope.loginId && (scope.loginId !== activeNow || get().accountMailboxes[scope.loginId])) {
            await get().fetchAccountMailboxes(scopedClient, scope.loginId);
          }
        };

        try {
          await target.client.updateMailbox(
            scope.jmapMailboxId,
            { parentId: scope.jmapParentId, ...(movedSort ? { sortOrder: movedSort.sortOrder } : {}) },
            target.accountId,
          );
        } catch (error) {
          set((state) => {
            const next: Partial<EmailStore> = {};
            if (scope.loginId === useAuthStore.getState().activeAccountId) next.mailboxes = restoreLocal(state.mailboxes);
            if (scope.loginId && state.accountMailboxes[scope.loginId]) {
              next.accountMailboxes = {
                ...state.accountMailboxes,
                [scope.loginId]: restoreLocal(state.accountMailboxes[scope.loginId]),
              };
            }
            return next;
          });
          setHere({ error: error instanceof Error ? error.message : 'Failed to move folder' });
          await refreshScoped();
          throw error;
        }
        await refreshScoped();
        return;
      }

      const viewingId = loginOfChange(get, change);
      const target = resolveMailboxMutationContext(get, client, mailboxId, viewingId);
      // The new parent may itself be a namespaced shared id; the server needs
      // the owner's bare id. Cross-account moves are not supported by JMAP.
      const parentTarget = newParentId ? resolveMailboxMutationContext(get, client, newParentId, viewingId) : null;
      const siblingTargets = sortUpdates.filter((u) => u.id !== mailboxId)
        .map((u) => ({ ...resolveMailboxMutationContext(get, client, u.id, viewingId), sortOrder: u.sortOrder }));
      if (viewingId) {
        set((state) => ({
          accountMailboxes: {
            ...state.accountMailboxes,
            [viewingId]: applyLocal(state.accountMailboxes[viewingId] ?? []),
          },
        }));
      } else {
        set({ mailboxes: applyLocal(get().mailboxes) });
      }

      try {
        await target.client.updateMailbox(
          target.mailboxId,
          { parentId: parentTarget ? parentTarget.mailboxId : null, ...(movedSort ? { sortOrder: movedSort.sortOrder } : {}) },
          target.accountId,
        );
        for (const siblingTarget of siblingTargets) {
          await siblingTarget.client.updateMailbox(siblingTarget.mailboxId, { sortOrder: siblingTarget.sortOrder }, siblingTarget.accountId);
        }
      } catch (error) {
        setHere({ error: error instanceof Error ? error.message : 'Failed to move folder' });
        // Re-sync from server so local state doesn't drift from the real hierarchy.
        await refreshMailboxesForViewingAccount(get, set, client, viewingId);
        throw error;
      }
      // Reparenting changes the hierarchy, so always confirm against the server
      // rather than trusting the optimistic patch (GitHub #855).
      await refreshMailboxesForViewingAccount(get, set, client, viewingId);
    },

    moveMailboxes: async (client, mailboxIds, newParentId, change) => {
      const viewingId = loginOfChange(get, change);
      // The answer is about this login: after an account switch it touches nothing.
      const setHere = setForThisLogin(set);
      // One Mailbox/set per owning account instead of one request per folder,
      // so moving a hundred folders under a new parent stays quick (#1173).
      const parentTarget = newParentId ? resolveMailboxMutationContext(get, client, newParentId, viewingId) : null;
      const groups: Array<{
        client: IJMAPClient;
        accountId: string | undefined;
        updates: Record<string, { parentId: string | null }>;
        storeIds: Record<string, string>;
      }> = [];
      for (const id of mailboxIds) {
        const target = resolveMailboxMutationContext(get, client, id, viewingId);
        let group = groups.find(g => g.client === target.client && g.accountId === target.accountId);
        if (!group) {
          group = { client: target.client, accountId: target.accountId, updates: {}, storeIds: {} };
          groups.push(group);
        }
        group.updates[target.mailboxId] = { parentId: parentTarget ? parentTarget.mailboxId : null };
        group.storeIds[target.mailboxId] = id;
      }

      const moving = new Set(mailboxIds);
      const applyLocal = (list: Mailbox[]) =>
        list.map(mb => (moving.has(mb.id) ? { ...mb, parentId: newParentId ?? undefined } : mb));
      if (viewingId) {
        set((state) => ({
          accountMailboxes: {
            ...state.accountMailboxes,
            [viewingId]: applyLocal(state.accountMailboxes[viewingId] ?? []),
          },
        }));
      } else {
        set({ mailboxes: applyLocal(get().mailboxes) });
      }

      const failed: string[] = [];
      try {
        for (const group of groups) {
          const refused = await group.client.updateMailboxes(group.updates, group.accountId);
          for (const bareId of Object.keys(refused)) {
            failed.push(group.storeIds[bareId] ?? bareId);
          }
        }
      } catch (error) {
        setHere({ error: error instanceof Error ? error.message : 'Failed to move folders' });
        throw error;
      } finally {
        // Refused folders kept their old parent, so the optimistic patch is
        // wrong for them; re-sync in every case.
        await refreshMailboxesForViewingAccount(get, set, client, viewingId);
      }
      return failed;
    },

    emptyMailbox: async (client, mailboxId, confirmedChildren, confirmedCount): Promise<boolean> => {
      const epoch = currentStoreEpoch();
      const asked = get().viewingAccountId;
      const emptied = mailboxesInView(get()).find(mb => mb.id === mailboxId);
      if (emailHooks.onBeforeMailboxEmpty.size > 0
        && !(await emailHooks.onBeforeMailboxEmpty.intercept({ mailboxId, role: emptied?.role ?? null }))) {
        return false;
      }
      // The sidebar is elsewhere by now.
      if (currentStoreEpoch() !== epoch || get().viewingAccountId !== asked) return false;
      try {
        set({ isLoading: true, error: null });
        const mailboxes = mailboxesInView(get());
        const mailbox = mailboxes.find(mb => mb.id === mailboxId);
        const accountId = mailbox?.isShared ? mailbox.accountId : undefined;
        const jmapMailboxId = mailbox?.originalId || mailboxId;
        // The folder list of the login browsed now: the server answers after
        // the user may have browsed another login, whose folders the ids name too.
        const browsed = get().viewingAccountId;
        const { trashMailbox, markAsRead } = emptyTarget(mailbox, mailboxes, accountId);
        const actionClient = resolveActionClient(get, client);
        const isCurrentView = captureEmailListView(get);
        const authClient = useAuthStore.getState().client;
        const ownsCounters = () => currentStoreEpoch() === epoch
          && get().viewingAccountId === browsed
          && useAuthStore.getState().client === authClient
          && viewedClient(get, client) === actionClient;
        try {
          if (confirmedChildren && mailbox?.role !== 'trash') throw new FolderTreeChanged();
          if (mailbox?.role === 'trash') {
            const children = confirmedChildren ?? trashChildren(mailbox, mailboxes);
            if (children.length || confirmedChildren) {
              const root = { ...mailbox, totalEmails: confirmedCount ?? mailbox.totalEmails };
              try {
                await destroyTrashChildren(actionClient, accountId, root, children);
              } finally {
                if (children.length) {
                  if (browsed) await get().fetchAccountMailboxes(actionClient, browsed);
                  else await get().fetchMailboxes(client);
                }
              }
            }
          }
          // On an account with an All Mail folder (role `all`), folders are
          // labels and every message belongs to several; emptying destroys or
          // moves every message in the folder rather than stripping one label.
          const hasAllMail = mailboxes.some(mb => mb.role === 'all' && (accountId ? mb.accountId === accountId : !mb.isShared));
          if (trashMailbox) {
            if (hasAllMail) await actionClient.moveMailboxContents(jmapMailboxId, jmapIdOf(trashMailbox), accountId, markAsRead, { keepOtherFolders: false });
            else await actionClient.moveMailboxContents(jmapMailboxId, jmapIdOf(trashMailbox), accountId, markAsRead);
          } else {
            if (hasAllMail) await actionClient.emptyMailbox(jmapMailboxId, accountId, { keepOtherFolders: false });
            else await actionClient.emptyMailbox(jmapMailboxId, accountId);
          }
        } catch (error) {
          if (error instanceof IncompleteDeleteError && mailbox) {
            const empty = { client, actionClient, mailboxId, mailbox, accountId, browsed, isCurrentView, ownsCounters };
            await settlePartialEmpty(empty, error, set, get);
          }
          throw error;
        }

        if (currentStoreEpoch() !== epoch) return false;

        // Clear emails from local state if we're viewing this mailbox, in the
        // list the empty started in: another login's folder can have its id.
        if (isCurrentView() && get().selectedMailbox === mailboxId) {
          set({ ...newList([]), selectedEmail: null });
        }

        patchBrowsedFolders(browsed, emptiedCounters(mailboxId, mailbox, trashMailbox, markAsRead), set, get);
        await refreshEmptiedCounts(actionClient, accountId, browsed, ownsCounters, set, get);
        set({ isLoading: false });
        void emailHooks.onMailboxEmpty.emit({ mailboxId, role: mailbox?.role ?? null, count: mailbox?.totalEmails ?? 0 });
      } catch (error) {
        if (currentStoreEpoch() === epoch) {
          set({
            error: error instanceof Error ? error.message : 'Failed to empty folder',
            isLoading: false,
          });
        }
        throw error;
      }
      return true;
    },

    markAllMailboxesAsRead: async (client, change) => {
      const viewing = loginOfChange(get, change);
      return markReadInView(client, () => markReadAskingPlugins(resolveActionClient(get, client, viewing), {}, undefined, actionClient => actionClient.markAllAsRead()), undefined, change);
    },

    markMailboxAsRead: async (client, mailboxId, change) => markReadInView(client, async () => {
        // The login and list on screen now: the server answers after the user
        // may have browsed another login, whose folders the ids name too.
        const viewing = loginOfChange(get, change);
        const mailbox = mailboxesInView({ ...get(), viewingAccountId: viewing }).find(mb => mb.id === mailboxId);
        const accountId = mailbox?.isShared ? mailbox.accountId : undefined;
        const jmapMailboxId = mailbox?.originalId || mailboxId;
        const epoch = currentStoreEpoch();
        const isSameList = captureEmailListView(get);
        const folderClient = resolveActionClient(get, client, viewing);
        const login = viewing ?? useAuthStore.getState().activeAccountId ?? undefined;
        const account = accountId ?? folderClient.getAccountId();

        const count = await markReadAskingPlugins(
          folderClient, { inMailbox: jmapMailboxId }, accountId,
          (actionClient) => actionClient.markMailboxAsRead(jmapMailboxId, accountId),
        );
        if (count === null) return null;
        // Another login's stores now: nothing on screen is this folder.
        if (currentStoreEpoch() !== epoch) return count;

        // Update local state: mark all emails currently visible in this mailbox as read,
        // and zero-out the mailbox unread counter.
        set((state) => ({
          ...(isSameList() ? readFolderRows(state, mailboxId, mailbox, login, account) : {}),
          // In the folder list of the login the folder is from.
          ...patchViewedFolders(state, viewing, (mb) => (mb.id === mailboxId ? { ...mb, unreadEmails: 0, unreadThreads: 0 } : mb)),
        }));

        // Tag counts are refetched here rather than adjusted with a local delta
        // (as markAsRead/batchMarkAsRead do). This is a server-side bulk operation
        // over the *whole* mailbox, so it also marks emails that were never loaded
        // into `state.emails` - a local delta would only see the loaded page and
        // would leave the tag counts drifting high. Fire-and-forget: the folder
        // counters above already update instantly.
        void get().fetchTagCounts(client);

        return count;
    }, mailboxId, change),

    fetchQuota: async (client) => {
      // A fetch through a login not on screen has nothing to show here (isClientOnScreen).
      if (!isClientOnScreen(get, client)) return;
      // The answer is about this login: after an account switch it touches nothing.
      const setHere = setForThisLogin(set);
      try {
        const quota = await resolveActionClient(get, client).getQuota();
        setHere({ quota });
      } catch {
        // Don't set error state as quota is optional
      }
    },
  };
}
