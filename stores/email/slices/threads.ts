import { groupByOwner, type OwnerGroups } from "@/stores/email/source-batches";
import { KEYWORD_SEEN } from "@/lib/jmap/patch-pointer";
import { setForThisLogin } from "@/stores/email/list-requests";
import type { Email } from "@/lib/jmap/types";
import { jmapErrorFailedIds } from "@/lib/jmap/core/errors";
import { useSettingsStore } from "@/stores/settings-store";
import { currentStoreEpoch } from "@/lib/store-epoch";
import { emailHooks } from "@/lib/plugin-hooks";
import { scheduleAutoMarkAsRead } from "@/lib/mark-as-read-delay";
import { resolveThreadRoute } from "@/lib/thread-routing";
import { threadKeyFor, threadIdFromKey } from "@/lib/thread-utils";
import { applyBatchMailboxCounterUpdate, applyTagCountReadDelta, knownMessages, readCounts } from "@/stores/email/counters";
import { refillAfterKeywordChange } from "@/stores/email/folder-list";
import { coalesceRefresh } from "@/stores/email/refresh-coalescing";
import { retainingCrossView, updateRetainedForView } from "@/stores/email/retained-rows";
import { isAggregateListView, isClientOnScreen, loginClient, resolveActionClient, resolveActionMailboxes, resolveEmailActionContext } from "@/stores/email/routing";
import { setKeyword, withRowKeywords } from "@/stores/email/row-patches";
import type { EmailStore, StoreGet, StoreSet } from "@/stores/email/types";

// Pending delayed "mark thread read" timers, by thread key. Collapsing the
// thread, or opening a message outside it, cancels its timer.
const pendingThreadReads = new Map<string, () => void>();

function cancelPendingThreadRead(threadKey?: string): void {
  const keys = threadKey === undefined ? [...pendingThreadReads.keys()] : [threadKey];
  for (const key of keys) {
    pendingThreadReads.get(key)?.();
    pendingThreadReads.delete(key);
  }
}

/**
 * Marks the groups' messages read on the server, each through its own client
 * and account. Resolves with the ids the server refused (a read-only shared
 * folder): those stay unread; the others are marked.
 */
async function markGroupsRead(groups: OwnerGroups<string>): Promise<Set<string>> {
  const writes = Array.from(groups.entries()).flatMap(([actionClient, byAccount]) =>
    Array.from(byAccount.entries()).map(([accountId, emailIds]) => ({
      emailIds,
      done: actionClient.batchMarkAsRead(emailIds, true, accountId),
    }))
  );
  const outcomes = await Promise.allSettled(writes.map(({ done }) => done));
  const refused = new Set<string>();
  for (let i = 0; i < outcomes.length; i++) {
    const outcome = outcomes[i];
    if (outcome.status === 'fulfilled') continue;
    console.error('Failed to mark thread as read:', outcome.reason);
    for (const id of jmapErrorFailedIds(outcome.reason) ?? writes[i].emailIds) refused.add(id);
  }
  return refused;
}

/**
 * The list once a conversation's messages are read: its rows and the open
 * message, its loaded members, the counters of every folder a marked message
 * is in (also those in other folders, a reply in Sent, as batchMarkAsRead
 * counts the members of expanded threads) in the thread's own account list
 * (#281), the tag badges, and in the unread cross view the rows kept where
 * they are until the view is opened again.
 */
function threadReadPatch(state: EmailStore, threadKey: string, markedIds: string[], members: Email[]): Partial<EmailStore> {
  const unreadSet = new Set(markedIds);
  const newCache = new Map(state.threadEmailsCache);
  const cached = newCache.get(threadKey);
  if (cached) {
    newCache.set(threadKey, cached.map(e =>
      unreadSet.has(e.id) ? { ...e, keywords: { ...e.keywords, [KEYWORD_SEEN]: true } } : e
    ));
  }
  const affectedEmails = members.filter(e => unreadSet.has(e.id));
  const known = knownMessages(state);
  const mailboxPatch = applyBatchMailboxCounterUpdate(state, affectedEmails, (mailbox, group) => readCounts(group, true, known)(mailbox));
  return {
    tagCounts: applyTagCountReadDelta(state.tagCounts, affectedEmails.map(e => ({ keywords: e.keywords, delta: -1 }))),
    ...withRowKeywords(state, (e) => unreadSet.has(e.id), setKeyword(KEYWORD_SEEN, true)),
    retainedInViewIds: retainingCrossView(state) === 'unread'
      ? affectedEmails.reduce((ids, e) => updateRetainedForView(ids, 'add', e.id), state.retainedInViewIds)
      : state.retainedInViewIds,
    threadEmailsCache: newCache,
    ...mailboxPatch,
  };
}

export function createThreadsSlice(set: StoreSet, get: StoreGet): Pick<EmailStore, 'toggleThreadExpansion' | 'fetchThreadEmails' | 'autoMarkExpandedThreadAsRead' | 'cancelAutoMarkThreadAsRead' | 'markThreadAsRead' | 'collapseAllThreads' | 'updateThreadCache' | 'fetchThreadEmailCounts'> {
  return {
    // Thread expansion actions
    toggleThreadExpansion: (threadKey) => {
      const { expandedThreadIds } = get();
      const newExpandedThreadIds = new Set(expandedThreadIds);

      if (newExpandedThreadIds.has(threadKey)) {
        newExpandedThreadIds.delete(threadKey);
        cancelPendingThreadRead(threadKey);
      } else {
        newExpandedThreadIds.add(threadKey);
        // Expanding may mark the thread read; hold it before that lands.
        get().holdListRow(threadKey);
      }

      set({ expandedThreadIds: newExpandedThreadIds });
    },

    fetchThreadEmails: async (client, threadKey) => {
      // The answer is about this login: after an account switch it touches nothing.
      const setHere = setForThisLogin(set);
      const { threadEmailsCache, selectedMailbox } = get();
      const mailboxes = resolveActionMailboxes(get);

      // Check if we already have this thread cached
      const cachedEmails = threadEmailsCache.get(threadKey);
      if (cachedEmails && cachedEmails.length > 0) {
        return cachedEmails;
      }

      // Set loading state
      set({ isLoadingThread: threadKey });

      try {
        // Route to the thread's own account. In aggregate views `selectedMailbox`
        // is virtual, so derive the client + accountId from a list email of this
        // thread (handles shared/group accounts); otherwise fall back to the
        // selected-mailbox shared-folder logic. (#281) The key is account-scoped,
        // so this can't pick up another account's thread with the same id.
        const threadEmail = get().emails.find(e => threadKeyFor(e) === threadKey);
        const threadId = threadEmail?.threadId ?? threadIdFromKey(threadKey);
        const route = resolveThreadRoute({
          isUnifiedView: isAggregateListView(get),
          ref: threadEmail,
          mailboxes,
          selectedMailbox,
        });
        // The thread's own login, never another one's: thread ids repeat.
        const routed = route.clientAccountId ? loginClient(route.clientAccountId) : resolveActionClient(get, client);
        if (!routed) throw new Error('Not connected');
        const actionClient = routed;

        // Fetch all emails in the thread
        const emails = await actionClient.getThreadEmails(threadId, route.accountId);

        // Re-stamp the source reference so actions on thread emails resolve to the
        // right account (the fetched objects don't carry it).
        if (isAggregateListView(get) && threadEmail) {
          for (const e of emails) {
            e.accountId = threadEmail.accountId;
            e.accountLabel = threadEmail.accountLabel;
            e.sourceClientAccountId = threadEmail.sourceClientAccountId;
            e.sourceAccountId = threadEmail.sourceAccountId;
          }
        }

        // Update cache
        const newCache = new Map(get().threadEmailsCache);
        newCache.set(threadKey, emails);

        setHere({
          threadEmailsCache: newCache,
          isLoadingThread: null
        });

        return emails;
      } catch (error) {
        console.error('Failed to fetch thread emails:', error);
        setHere({ isLoadingThread: null });
        return [];
      }
    },

    autoMarkExpandedThreadAsRead: (client, threadKey) => {
      cancelPendingThreadRead(threadKey);
      const { markAsReadDelay } = useSettingsStore.getState();
      const cancel = scheduleAutoMarkAsRead(markAsReadDelay, () => {
        pendingThreadReads.delete(threadKey);
        // Collapsed (or the list was reset) before the delay ran out.
        if (!get().expandedThreadIds.has(threadKey)) return;
        void get().markThreadAsRead(client, threadKey);
      });
      if (markAsReadDelay > 0) pendingThreadReads.set(threadKey, cancel);
    },

    cancelAutoMarkThreadAsRead: (threadKey) => {
      cancelPendingThreadRead(threadKey);
    },

    markThreadAsRead: async (client, threadKey) => {
      const state = get();
      const threadEmails = state.threadEmailsCache.get(threadKey) ?? [];
      const mainEmails = state.emails.filter(e => threadKeyFor(e) === threadKey);

      // Combine unique emails from both sources
      const allEmailMap = new Map<string, Email>();
      for (const e of mainEmails) allEmailMap.set(e.id, e);
      for (const e of threadEmails) allEmailMap.set(e.id, e);

      const unreadIds = Array.from(allEmailMap.values())
        .filter(e => !e.keywords?.[KEYWORD_SEEN])
        .map(e => e.id);

      if (unreadIds.length === 0) return;
      // The messages, and the counts below, are this login's: an account
      // switch meanwhile leaves the stores to another login (batchMarkAsRead).
      const epoch = currentStoreEpoch();
      if (emailHooks.onBeforeEmailReadStateChange.size > 0
        && !(await emailHooks.onBeforeEmailReadStateChange.intercept({ emailIds: [...unreadIds], read: true }))) {
        return;
      }
      if (currentStoreEpoch() !== epoch) return;

      // The unread ids by the client and the JMAP account that own them (groupByOwner):
      // a thread in a shared or group folder has to name its account.
      let groups: OwnerGroups<string>;
      try {
        groups = groupByOwner(unreadIds, (id) => resolveEmailActionContext(get, allEmailMap.get(id)!, client));
      } catch (error) {
        // A message of a login that is gone: the thread stays unread.
        console.error('Failed to mark thread as read:', error);
        return;
      }

      const refused = await markGroupsRead(groups);
      const markedIds = unreadIds.filter(id => !refused.has(id));
      if (markedIds.length === 0) return;
      // The write went through, but none of it is on screen any more.
      if (currentStoreEpoch() !== epoch) {
        void emailHooks.onEmailReadStateChange.emit({ emailIds: markedIds, read: true });
        return;
      }

      set((state) => threadReadPatch(state, threadKey, markedIds, [...allEmailMap.values()]));
      void emailHooks.onEmailReadStateChange.emit({ emailIds: markedIds, read: true });
      refillAfterKeywordChange(get, client, [KEYWORD_SEEN]);
    },

    collapseAllThreads: () => {
      cancelPendingThreadRead();
      set({
        expandedThreadIds: new Set(),
        isLoadingThread: null
      });
    },

    updateThreadCache: (threadId, emails) => {
      const newCache = new Map(get().threadEmailsCache);
      newCache.set(threadId, emails);
      set({ threadEmailsCache: newCache });
    },

    fetchThreadEmailCounts: (client) => coalesceRefresh(client, 'threadCounts', async () => {
      // A fetch through a login not on screen has nothing to show here (isClientOnScreen).
      if (!isClientOnScreen(get, client)) return;
      // The answer is about this login: after an account switch it touches nothing.
      const setHere = setForThisLogin(set);
      const { emails } = get();
      if (emails.length === 0) return;

      // Thread ids are per-account, so ask each source account for its own
      // threads and file the counts under the account-scoped key. One client
      // answering for every id would return the ACTIVE account's unrelated
      // thread "b" for every other account's thread "b" in an aggregate view.
      const bySource = new Map<string, { ref: Email; threadIds: Set<string> }>();
      for (const e of emails) {
        if (!e.threadId) continue;
        const source = `${e.sourceClientAccountId ?? ''}/${e.sourceAccountId ?? ''}`;
        const entry = bySource.get(source) ?? { ref: e, threadIds: new Set<string>() };
        entry.threadIds.add(e.threadId);
        bySource.set(source, entry);
      }
      if (bySource.size === 0) return;

      try {
        const newCounts = new Map(get().threadEmailCounts);
        for (const { ref, threadIds } of bySource.values()) {
          const { client: sourceClient, accountId } = resolveEmailActionContext(get, ref, client);
          const threads = await sourceClient.getThreads([...threadIds], accountId);
          for (const thread of threads) {
            const key = threadKeyFor({
              threadId: thread.id,
              sourceClientAccountId: ref.sourceClientAccountId,
              sourceAccountId: ref.sourceAccountId,
            });
            newCounts.set(key, thread.emailIds?.length ?? 0);
          }
        }
        setHere({ threadEmailCounts: newCounts });
      } catch {
        // Non-critical — fall back to inbox-only counts
      }
    }, { list: get }),
  };
}
