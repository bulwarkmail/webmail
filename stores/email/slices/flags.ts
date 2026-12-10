import type { BatchActionTarget } from "@/stores/email/types";
import { setForThisLogin } from "@/stores/email/list-requests";
import type { Email } from "@/lib/jmap/types";
import type { IJMAPClient } from "@/lib/jmap/client-interface";
import { jmapErrorFailedIds } from "@/lib/jmap/core/errors";
import { useSettingsStore } from "@/stores/settings-store";
import { emailHooks } from "@/lib/plugin-hooks";
import { keywordChangeLists } from "@/lib/plugin-mail-hooks";
import { emailInMailbox } from "@/lib/move-targets";
import { emailKeyFor, KEYWORD_PREFIX, KEYWORD_PREFIX_LEGACY } from "@/lib/thread-utils";
import { useAuthStore } from "@/stores/auth-store";
import { currentStoreEpoch } from "@/lib/store-epoch";
import { KEYWORD_FLAGGED, KEYWORD_SEEN, keywordPointer } from "@/lib/jmap/patch-pointer";
import { applyBatchMailboxCounterUpdate, applyMailboxCounterUpdate, applyTagCountReadDelta, readCounts } from "@/stores/email/counters";
import { refillAfterKeywordChange } from "@/stores/email/folder-list";
import { retainingCrossView, updateRetainedForView } from "@/stores/email/retained-rows";
import { isAggregateListView, loginClient, resolveActionClient, resolveEmailActionContext, resolveEmailBlobContext, resolveKeywordActionContext, resolveSourceActionContext, resolveViewAccountId, sourceRowMatcher } from "@/stores/email/routing";
import { setKeyword, singleEmailMatcher, withCachedKeyword, withRowKeywords } from "@/stores/email/row-patches";
import { NOT_IN_LIST, groupBySource, resolveSelectedEmails, resolveSelectionRows, sourceBatchClient, sourceRowKey } from "@/stores/email/source-batches";
import type { EmailActionSource, EmailStore, StoreGet, StoreSet } from "@/stores/email/types";

/** One request of a batch read-state change, and the rows it covers. */
interface ReadWrite {
  ids: string[];
  rows: Email[];
  write: () => Promise<void>;
}

/**
 * The requests of a batch read-state change. Each names the rows it covers:
 * by key for the selection, so a refusal in one account leaves a namesake in
 * another marked; by id for a targeted call, whose messages need not be
 * loaded (the caller names their account, as the list's source stamps cannot
 * route them). In a list that mixes accounts, one request per login and
 * owning JMAP account, through the reaching login's client (groupBySource);
 * else one through the active client, to the viewed shared/group account if
 * any.
 */
function readStateWrites(
  client: IJMAPClient,
  read: boolean,
  target: BatchActionTarget | undefined,
  selectedEmails: Email[],
  emailIds: string[],
  notFound: string[],
): ReadWrite[] {
  if (target) {
    return [{ ids: emailIds, rows: [], write: () => target.client.batchMarkAsRead(emailIds, read, target.accountId) }];
  }
  if (!isAggregateListView()) {
    return [{ ids: emailIds, rows: selectedEmails, write: () => resolveActionClient(client).batchMarkAsRead(emailIds, read, resolveViewAccountId()) }];
  }
  const writes: ReadWrite[] = groupBySource(selectedEmails).map((batch) => {
    const acctClient = sourceBatchClient(batch, client);
    return {
      ids: batch.ids,
      rows: batch.messages,
      write: acctClient
        ? () => acctClient.batchMarkAsRead(batch.ids, read, batch.accountId)
        : () => Promise.reject(new Error('Not connected')),
    };
  });
  if (notFound.length > 0) {
    writes.push({ ids: [], rows: [], write: () => Promise.reject(new Error(NOT_IN_LIST)) });
  }
  return writes;
}

/**
 * What the server accepted of the requests: a message it refused (a read-only
 * shared folder) keeps its state, and the first refusal is reported.
 */
function settleReadWrites(writes: ReadWrite[], outcomes: PromiseSettledResult<void>[]): { changedIds: Set<string>; changedKeys: Set<string>; failure: unknown } {
  const changedIds = new Set<string>();
  const changedKeys = new Set<string>();
  let failure: unknown = null;
  for (let i = 0; i < outcomes.length; i++) {
    const outcome = outcomes[i];
    let refused: Set<string> | null = null;
    if (outcome.status === 'rejected') {
      failure ??= outcome.reason;
      refused = new Set(jmapErrorFailedIds(outcome.reason) ?? writes[i].ids);
    }
    for (const id of writes[i].ids) if (!refused?.has(id)) changedIds.add(id);
    for (const row of writes[i].rows) if (!refused?.has(row.id)) changedKeys.add(emailKeyFor(row));
  }
  return { changedIds, changedKeys, failure };
}

/**
 * The rows on screen now with the accepted read state (a folder opened
 * meanwhile owns the list), the counters and tag badges of the messages that
 * changed in their own account's list (#281), the Unread view's kept rows,
 * the members of expanded threads, and the open message.
 */
function readStatePatch(
  get: StoreGet,
  read: boolean,
  target: BatchActionTarget | undefined,
  selectedEmails: Email[],
  changed: (email: Email) => boolean,
  changedIds: Set<string>,
  changedKeys: Set<string>,
): Partial<EmailStore> {
  const { emails } = get();
  const updatedEmails = withRowKeywords({ emails, selectedEmail: null }, changed, setKeyword(KEYWORD_SEEN, read)).emails;

  // The selection's rows include the members of expanded threads.
  const affectedEmails = (target ? emails : selectedEmails).filter(changed);
  const mailboxPatch = applyBatchMailboxCounterUpdate(get(), affectedEmails, (mailbox, group) =>
    readCounts(group.filter(email => (email.keywords?.[KEYWORD_SEEN] ?? false) !== read), read)(mailbox));

  // Tag badges follow the same delta as the folder counters, counting only
  // the emails whose read state actually changed.
  const tagCounts = applyTagCountReadDelta(
    get().tagCounts,
    affectedEmails
      .filter(email => (email.keywords?.[KEYWORD_SEEN] ?? false) !== read)
      .map(email => ({ keywords: email.keywords, delta: read ? -1 : 1 })),
  );

  // In the unread cross view, retain every mail we just marked read so the
  // rows stay put (status + counter update only); marking unread drops them.
  let retainedInViewIds = get().retainedInViewIds;
  if (retainingCrossView(get()) === 'unread') {
    const op = read ? 'add' : 'remove';
    for (const e of affectedEmails) {
      retainedInViewIds = updateRetainedForView(retainedInViewIds, op, e.id);
    }
  }

  const affectedKeys = new Set(affectedEmails.map(sourceRowKey));
  const threadEmailsCache = withCachedKeyword(get().threadEmailsCache, member => affectedKeys.has(sourceRowKey(member)), KEYWORD_SEEN, read);

  // Keep the current reader's full message, patching only the accepted
  // read state. A targeted write has ids rather than scoped selection keys.
  const selectedEmail = get().selectedEmail;
  const selectedSource = target && selectedEmail ? resolveEmailBlobContext(selectedEmail, useAuthStore.getState().client) : null;
  const selectedChanged = selectedEmail && (target
    ? changedIds.has(selectedEmail.id) && selectedSource?.client === target.client
      && (selectedSource.accountId ?? target.client.getAccountId()) === (target.accountId ?? target.client.getAccountId())
    : changedKeys.has(emailKeyFor(selectedEmail)));

  return {
    emails: updatedEmails,
    selectedEmail: selectedEmail && selectedChanged
      ? { ...selectedEmail, keywords: { ...selectedEmail.keywords, [KEYWORD_SEEN]: read } }
      : selectedEmail,
    ...mailboxPatch,
    tagCounts,
    retainedInViewIds,
    threadEmailsCache,
  };
}

export function createFlagsSlice(set: StoreSet, get: StoreGet): Pick<EmailStore, 'markAsRead' | 'toggleStar' | 'markEmailKeyword' | 'setEmailKeywords' | 'patchEmailKeywords' | 'setEmailKeywordsLocal' | 'batchMarkAsRead' | 'batchSetTag' | 'batchSetStarred'> {
  return {
    markAsRead: async (client, emailId, read, emailKey, source): Promise<boolean> => {
      // The answer is about this login: after an account switch it touches nothing.
      const setHere = setForThisLogin(set);
      let isTarget = singleEmailMatcher(emailId, emailKey);
      const processingKey = source
        ? `${source.clientAccountId}|${source.accountId ?? ''}#${emailId}-${read}`
        : `${emailKey ?? emailId}-${read}`;
      try {
        // Check if this email is already being processed
        const currentProcessing = get().processingReadStatus;
        if (currentProcessing.has(processingKey)) {
          return true; // Already being processed
        }

        // Read outside the list: its own login and account, whatever is listed.
        const context = source ? resolveSourceActionContext(source, emailId) : null;
        if (context) isTarget = context.isTarget;
        if (context && source?.listedOnly && !context.row) return false;

        // Get the email to check its current state and mailboxes
        const email = context ? source?.email ?? context.row : get().emails.find(isTarget);
        if (!email && !context) return false;

        // Check if already in the desired state
        const isCurrentlyRead = email?.keywords?.[KEYWORD_SEEN] ?? false;
        if (email && isCurrentlyRead === read) {
          return true; // Already in desired state
        }

        // Add to processing set
        set((state) => ({
          processingReadStatus: new Set([...state.processingReadStatus, processingKey])
        }));

        if (emailHooks.onBeforeEmailReadStateChange.size > 0
          && !(await emailHooks.onBeforeEmailReadStateChange.intercept({ emailIds: [emailId], read }))) {
          setHere((state) => {
            const next = new Set(state.processingReadStatus);
            next.delete(processingKey);
            return { processingReadStatus: next };
          });
          return false;
        }

        // In unified view route to the email's own account client; otherwise use
        // the active/viewing client and the shared-folder accountId. (#281)
        const { client: actionClient, accountId } = context ?? resolveEmailActionContext(email as Email, client);

        await actionClient.markAsRead(emailId, read, accountId);

        // Update local state including mailbox counters
        setHere((state) => {
          // The rows that are the message in the list as it is now.
          const target = context ? context.matcherFor(state) : isTarget;
          // Remove from processing set
          const newProcessingSet = new Set(state.processingReadStatus);
          newProcessingSet.delete(processingKey);

          // Only update counters if the state is actually changing
          const emailInState = state.emails.find(target);
          if (!emailInState) return { processingReadStatus: newProcessingSet };

          const wasRead = emailInState.keywords?.[KEYWORD_SEEN] ?? false;
          if (wasRead === read) {
            return { processingReadStatus: newProcessingSet }; // State unchanged, skip counter update
          }

          // Adjust the unread counter on the folder(s) holding this email, in the
          // email's *own* account's mailbox list (#281). -1 marking read, +1 unread.
          const delta = read ? -1 : 1;
          const mailboxPatch = applyMailboxCounterUpdate(state, emailInState, (mailbox) =>
            emailInMailbox(emailInState, mailbox)
              ? {
                  ...mailbox,
                  unreadEmails: Math.max(0, mailbox.unreadEmails + delta),
                  unreadThreads: Math.max(0, mailbox.unreadThreads + delta),
                }
              : mailbox,
          );

          // In the unread cross view, a mail just marked read no longer matches the
          // filter. Retain it so the row stays put (status + counter update only)
          // rather than vanishing on the next push refresh; marking it unread again
          // makes it match, so drop the retention.
          const retainedInViewIds = updateRetainedForView(
            state.retainedInViewIds,
            retainingCrossView(state) === 'unread' ? (read ? 'add' : 'remove') : 'none',
            emailId,
          );

          return {
            ...withRowKeywords(state, target, setKeyword(KEYWORD_SEEN, read)),
            retainedInViewIds,
            ...mailboxPatch,
            // Same delta, applied to every tag this email carries, so the sidebar
            // tag badges track the folder counters instead of going stale.
            tagCounts: applyTagCountReadDelta(state.tagCounts, [
              { keywords: emailInState.keywords, delta },
            ]),
            processingReadStatus: newProcessingSet,
            // Also update threadEmailsCache so expanded dropdowns reflect the change
            threadEmailsCache: withCachedKeyword(state.threadEmailsCache, target, KEYWORD_SEEN, read),
          };
        });
        void emailHooks.onEmailReadStateChange.emit({ emailIds: [emailId], read });
        refillAfterKeywordChange(get, client, [KEYWORD_SEEN]);
      } catch (error) {
        // Remove from processing set on error
        setHere((state) => {
          const newProcessingSet = new Set(state.processingReadStatus);
          newProcessingSet.delete(processingKey);
          return {
            processingReadStatus: newProcessingSet,
            error: error instanceof Error ? error.message : "Failed to update email"
          };
        });
        throw error;
      }
      return true;
    },

    toggleStar: async (client, emailId, emailKey, source): Promise<boolean> => {
      // The answer is about this login: after an account switch it touches nothing.
      const setHere = setForThisLogin(set);
      let isTarget = singleEmailMatcher(emailId, emailKey);
      try {
        // Read outside the list: its own login and account, whatever is listed.
        const context = source ? resolveSourceActionContext(source, emailId) : null;
        if (context) isTarget = context.isTarget;
        const email = context ? source?.email ?? context.row : get().emails.find(isTarget);
        if (!email && !context) return false;

        const isFlagged = email?.keywords?.[KEYWORD_FLAGGED] || false;
        // In unified view route to the email's own account client + owner accountId
        // (the reaching client's primary is not the owner for shared sources). (#281)
        const { client: actionClient, accountId } = context ?? resolveEmailActionContext(email as Email, client);
        // The hooks name the account as message-row-actions' click does: only
        // when it is not the user's own, since ids repeat across accounts.
        const hookAccountId = accountId && accountId !== actionClient.getAccountId?.() ? accountId : undefined;
        const hookPayload = { emailIds: [emailId], starred: !isFlagged, ...(hookAccountId ? { accountId: hookAccountId } : {}) };
        if (emailHooks.onBeforeEmailStarToggle.size > 0
          && !(await emailHooks.onBeforeEmailStarToggle.intercept(hookPayload))) {
          return false;
        }
        await actionClient.toggleStar(emailId, !isFlagged, accountId);

        // Update local state: the rows that are the message in the list as it is now.
        setHere((state) => {
          const target = context ? context.matcherFor(state) : isTarget;
          return {
            ...withRowKeywords(state, target, setKeyword(KEYWORD_FLAGGED, !isFlagged)),
            // An unfolded conversation's messages show their own star (#1985).
            threadEmailsCache: withCachedKeyword(state.threadEmailsCache, target, KEYWORD_FLAGGED, !isFlagged),
            // In the starred cross view, un-starring drops the mail out of the
            // hasKeyword:$flagged filter. Retain the row so it stays visible until the
            // view is re-opened; re-starring makes it match again, so drop retention.
            retainedInViewIds: updateRetainedForView(
              state.retainedInViewIds,
              retainingCrossView(state) === 'starred' ? (isFlagged ? 'add' : 'remove') : 'none',
              emailId,
            ),
          };
        });
        void emailHooks.onEmailStarToggle.emit(hookPayload);
        refillAfterKeywordChange(get, client, [KEYWORD_FLAGGED]);
      } catch (error) {
        setHere({
          error: error instanceof Error ? error.message : "Failed to update star"
        });
        throw error;
      }
      return true;
    },

    markEmailKeyword: async (client, emailId, keyword, source) => {
      // Single-flag counterpart of setEmailKeywords ($answered / $forwarded /
      // $mdnsent). Same routing, same reason: an unrouted write against the
      // reaching client's primary account is a silent no-op on a shared/group
      // message. Best-effort by contract - callers treat a failure as non-fatal.
      // Replying to or forwarding a message reads it too, in the same Email/set,
      // unless the user turned that off; "Mark as read" only covers opening (#1756).
      const alsoRead = (keyword === '$answered' || keyword === '$forwarded')
        && useSettingsStore.getState().markReadOnReply !== false;
      const added = alsoRead ? [keyword, KEYWORD_SEEN] : [keyword];
      if (emailHooks.onBeforeEmailKeywordChange.size > 0
        && !(await emailHooks.onBeforeEmailKeywordChange.intercept({ emailIds: [emailId], added, removed: [] }))) {
        return;
      }
      // A source says where the message is: its login's client, or the caller's
      // for a source that names an account only. The list is asked only when
      // the caller knows nothing but the id: a listed row with that id may be
      // another account's message.
      let target: { client: IJMAPClient; accountId: string | undefined };
      if (source?.clientAccountId) {
        const own = loginClient(source.clientAccountId);
        if (!own) throw new Error('Not connected');
        target = { client: own, accountId: source.accountId };
      } else if (source) target = { client, accountId: source.accountId };
      else target = resolveKeywordActionContext(emailId, client);
      const { client: actionClient, accountId } = target;
      if (!alsoRead) {
        await actionClient.setKeyword(emailId, keyword, accountId);
        void emailHooks.onEmailKeywordChange.emit({ emailIds: [emailId], added, removed: [] });
        return;
      }
      const epoch = currentStoreEpoch();
      await actionClient.batchUpdateKeywords([emailId], { [keywordPointer(keyword)]: true, [keywordPointer(KEYWORD_SEEN)]: true }, accountId);
      // The listed row and the unread counters follow, as when the message is
      // marked read. Only a row that is surely this message: by its login when
      // the source names one, else the one id in the list. The write is done;
      // a login gone meanwhile leaves the row to the next refresh.
      if (currentStoreEpoch() === epoch) try {
        const state = get();
        let row: Email | undefined;
        let rowKey: string | undefined;
        let rowSource: EmailActionSource | undefined;
        if (source?.clientAccountId) {
          rowSource = { clientAccountId: source.clientAccountId, accountId: source.accountId };
          const context = resolveSourceActionContext(rowSource, emailId);
          row = context.row ?? (state.selectedEmail && context.isTarget(state.selectedEmail) ? state.selectedEmail : undefined);
        } else {
          const rows = [...state.emails, ...(state.selectedEmail ? [state.selectedEmail] : [])].filter((e) => e.id === emailId);
          if (new Set(rows.map(emailKeyFor)).size === 1) {
            row = rows[0];
            rowKey = emailKeyFor(row);
          }
        }
        if (row) {
          get().setEmailKeywordsLocal(emailId, { ...row.keywords, [keyword]: true, [KEYWORD_SEEN]: true }, rowKey, rowSource);
          if (!row.keywords?.[KEYWORD_SEEN]) refillAfterKeywordChange(get, client, [KEYWORD_SEEN]);
        }
      } catch (error) {
        console.warn('Replied message not updated in the list:', error);
      }
      void emailHooks.onEmailKeywordChange.emit({ emailIds: [emailId], added, removed: [] });
    },

    setEmailKeywords: async (client, emailId, keywords, emailKey): Promise<boolean> => {
      const isTarget = singleEmailMatcher(emailId, emailKey);
      // Route the write to the email's OWN account, exactly like toggleStar and
      // every other single-email action. `resolveEmailActionContext` covers both
      // shapes: in an aggregate view the owner comes from the email's
      // `sourceAccountId`, and when a shared/group folder is selected directly in
      // the "Shared" sidebar section - where emails are undecorated - it falls back
      // to the owner of the selected mailbox.
      //
      // Resolving only the aggregate shape (`isUnifiedView ? ... : undefined`) sent
      // the write to the reaching client's primary account, which the server
      // answers with `notUpdated`/`updated: null` and no error, so the keyword was
      // silently lost on the next reload - the same class of bug as the batch
      // actions in `email-store-shared-folder-actions.test.ts`. (#281)
      //
      // Only the keywords that differ from the row are written (see
      // patchEmailKeywords): replacing the whole set from the row undid what
      // another client had set since, such as `$seen` or `$answered`.
      const previous = (get().emails.find(isTarget) ?? get().selectedEmail)?.keywords ?? {};
      const changes: Record<string, boolean> = {};
      for (const key of new Set([...Object.keys(previous), ...Object.keys(keywords)])) {
        if (!!previous[key] !== !!keywords[key]) changes[key] = !!keywords[key];
      }
      return await get().patchEmailKeywords(client, emailId, changes, emailKey);
    },

    patchEmailKeywords: async (client, emailId, changes, emailKey, source): Promise<boolean> => {
      let isTarget = singleEmailMatcher(emailId, emailKey);
      const keys = Object.keys(changes);
      if (keys.length === 0) return true;
      if (emailHooks.onBeforeEmailKeywordChange.size > 0
        && !(await emailHooks.onBeforeEmailKeywordChange.intercept({ emailIds: [emailId], ...keywordChangeLists(changes) }))) {
        return false;
      }
      // Read outside the list: its own login and account, whatever is listed.
      const context = source ? resolveSourceActionContext(source, emailId) : null;
      if (context) isTarget = context.isTarget;
      const { client: actionClient, accountId } = context ?? resolveKeywordActionContext(emailId, client, emailKey);
      // `keywords/<name>` pointers touch only these keywords on the server;
      // a cleared keyword is removed (null), since a keyword map holds `true`
      // values only.
      const patch = Object.fromEntries(keys.map(key => [keywordPointer(key), changes[key] ? true : null]));
      const epoch = currentStoreEpoch();
      await actionClient.batchUpdateKeywords([emailId], patch, accountId);

      // An account switch can replace an unstamped row with another login's
      // namesake. The write succeeded, but its local completion no longer owns
      // these stores. Keep the confirmed outcome and hook without patching them.
      if (currentStoreEpoch() !== epoch) {
        void emailHooks.onEmailKeywordChange.emit({ emailIds: [emailId], ...keywordChangeLists(changes) });
        return true;
      }

      const previous = (context
        ? source?.email ?? get().emails.find(isTarget)
        : get().emails.find(isTarget) ?? get().selectedEmail)?.keywords ?? {};
      const next: Record<string, boolean> = { ...previous };
      for (const key of keys) {
        if (changes[key]) next[key] = true;
        else delete next[key];
      }
      get().setEmailKeywordsLocal(emailId, next, emailKey, source);
      void emailHooks.onEmailKeywordChange.emit({ emailIds: [emailId], ...keywordChangeLists(changes) });
      refillAfterKeywordChange(get, client, keys.filter(k => !!previous[k] !== !!changes[k]));
      return true;
    },

    setEmailKeywordsLocal: (emailId, keywords, emailKey, source) => {
      set((state) => {
        const isTarget = source
          ? sourceRowMatcher(state, emailId, source.clientAccountId, source.accountId
            ?? loginClient(source.clientAccountId)?.getAccountId())
          : singleEmailMatcher(emailId, emailKey);
        // A message read outside the list changes only a row that is that message.
        if (source && !state.emails.some(isTarget) && !(state.selectedEmail && isTarget(state.selectedEmail))) return {};
        // Only this message can supply the old read state and folder membership.
        const previous = state.emails.find(isTarget)
          ?? (state.selectedEmail && isTarget(state.selectedEmail) ? state.selectedEmail : undefined);
        const wasRead = previous?.keywords?.[KEYWORD_SEEN] ?? false;
        const isRead = keywords[KEYWORD_SEEN] ?? false;
        const delta = !previous || wasRead === isRead ? 0 : (isRead ? -1 : 1);
        // A confirmed keyword restore can change $seen too. Use the same folder
        // counter convention as markAsRead, in the message's own login's list.
        const mailboxPatch = previous && delta !== 0
          ? applyMailboxCounterUpdate(state, {
              ...previous,
              sourceClientAccountId: previous.sourceClientAccountId ?? source?.clientAccountId
                ?? state.viewingAccountId ?? undefined,
            }, (mailbox) => emailInMailbox(previous, mailbox)
              ? {
                  ...mailbox,
                  unreadEmails: Math.max(0, mailbox.unreadEmails + delta),
                  unreadThreads: Math.max(0, mailbox.unreadThreads + delta),
                }
              : mailbox)
          : {};

        return {
          ...withRowKeywords(state, isTarget, () => ({ ...keywords })),
          ...mailboxPatch,
          tagCounts: applyTagCountReadDelta(state.tagCounts, [{ keywords, delta }]),
        };
      });
    },

    // Batch operations
    batchMarkAsRead: async (client, read, target): Promise<boolean> => {
      const { selectedEmailKeys } = get();
      const epoch = currentStoreEpoch();
      // The selection is keyed by owning account; JMAP takes the bare ids of
      // exactly those emails, never the keys and never a lookup by id (which
      // is what let a namesake in another account ride along). A targeted call
      // names its messages, and the account they belong to, itself. In a list
      // that mixes accounts a selected row found nowhere is left alone and
      // reported (resolveSelectionRows).
      const selection = target ? null : resolveSelectionRows();
      const selectedEmails = selection?.rows ?? [];
      const notFound = selection && isAggregateListView() ? selection.unknown : [];
      const targetIds = target ? new Set(target.emailIds) : null;
      const emailIdsArray = targetIds ? Array.from(targetIds) : selectedEmails.map(e => e.id);
      if (emailIdsArray.length === 0 && notFound.length === 0) return true;
      if (emailIdsArray.length > 0 && emailHooks.onBeforeEmailReadStateChange.size > 0
        && !(await emailHooks.onBeforeEmailReadStateChange.intercept({ emailIds: [...new Set(emailIdsArray)], read }))) {
        return false;
      }

      // A plugin may have yielded across an account switch. The writes below
      // read the view's account, which is now another one's: send nothing.
      if (currentStoreEpoch() !== epoch) return false;
      set({ isLoading: true, error: null });
      try {
        const writes = readStateWrites(client, read, target, selectedEmails, emailIdsArray, notFound);
        const outcomes = await Promise.allSettled(writes.map(({ write }) => write()));
        const { changedIds, changedKeys, failure } = settleReadWrites(writes, outcomes);
        const changed = (email: Email) => (targetIds ? changedIds.has(email.id) : changedKeys.has(emailKeyFor(email)));
        if (failure && (targetIds ? changedIds.size : changedKeys.size) === 0) throw failure;

        // After an account switch the stores hold another account's mail: the
        // write went through, but none of it is on screen any more.
        if (currentStoreEpoch() !== epoch) {
          if (changedIds.size > 0) void emailHooks.onEmailReadStateChange.emit({ emailIds: [...changedIds], read });
          return true;
        }

        set({
          ...readStatePatch(get, read, target, selectedEmails, changed, changedIds, changedKeys),
          // The user's own selection is not what a targeted call acted on, and
          // one made since (in another folder) is newer than this action.
          selectedEmailKeys: target || get().selectedEmailKeys !== selectedEmailKeys
            ? get().selectedEmailKeys : new Set(notFound),
          isLoading: false,
          error: failure ? (failure instanceof Error ? failure.message : "Failed to update emails") : null,
        });
        if (changedIds.size > 0) void emailHooks.onEmailReadStateChange.emit({ emailIds: [...changedIds], read });
        refillAfterKeywordChange(get, client, [KEYWORD_SEEN]);
      } catch (error) {
        if (currentStoreEpoch() !== epoch) return false;
        set({
          error: error instanceof Error ? error.message : "Failed to update emails",
          isLoading: false
        });
        return false;
      }
      return true;
    },

    batchSetTag: async (client, tagId, add, target): Promise<boolean> => {
      // The answer is about this login: after an account switch it touches nothing.
      const setHere = setForThisLogin(set);
      const { selectedEmailKeys } = get();
      if (!target && selectedEmailKeys.size === 0) return true;

      // Both prefixes name the same tag when read, so taking one off clears
      // either spelling; putting one on writes the current spelling only.
      const tagKeys = [KEYWORD_PREFIX + tagId, KEYWORD_PREFIX_LEGACY + tagId];
      const changedKeys = add ? [tagKeys[0]] : tagKeys;
      const patch = Object.fromEntries(changedKeys.map(key => [keywordPointer(key), add ? true : null]));

      // Group by the account each message lives in, exactly as a single-message
      // tag change is routed: its source in an aggregate view, the selected
      // folder's owner in a shared folder. (#281) The selection is keyed by
      // owning account, so a namesake in another account is never written.
      const groups = new Map<IJMAPClient, Map<string | undefined, Email[]>>();
      for (const email of target ? target.emails ?? [] : resolveSelectedEmails(get())) {
        // A message already in the wanted state needs no write.
        if (tagKeys.some(key => email.keywords?.[key] === true) === add) continue;
        // A targeted call names the login and account of its messages itself.
        const { client: actionClient, accountId } = target
          ? { client: target.client, accountId: target.accountId }
          : resolveEmailActionContext(email, client);
        const byAccount = groups.get(actionClient) ?? new Map<string | undefined, Email[]>();
        groups.set(actionClient, byAccount);
        byAccount.set(accountId, [...(byAccount.get(accountId) ?? []), email]);
      }

      if (groups.size === 0) return true;
      const tagChange = add ? { added: changedKeys, removed: [] } : { added: [], removed: changedKeys };
      if (emailHooks.onBeforeEmailKeywordChange.size > 0) {
        const emailIds = [...new Set([...groups.values()].flatMap(byAccount => [...byAccount.values()].flat().map(e => e.id)))];
        if (!(await emailHooks.onBeforeEmailKeywordChange.intercept({ emailIds, ...tagChange }))) return false;
      }

      const writes = [...groups].flatMap(([actionClient, byAccount]) =>
        [...byAccount].map(async ([accountId, group]) => {
          await actionClient.batchUpdateKeywords(group.map(e => e.id), patch, accountId);
          return group;
        }),
      );
      const settled = await Promise.allSettled(writes);
      const writtenEmails = settled.flatMap(result => result.status === 'fulfilled' ? result.value : []);
      const results = settled.map(result => result.status === 'fulfilled'
        ? { status: 'fulfilled' as const, value: result.value.map(emailKeyFor) }
        : result);

      // Only the accounts whose write went through are patched locally.
      const written = new Set(results.flatMap(result => result.status === 'fulfilled' ? result.value : []));
      const retag = (keywords: Record<string, boolean> | undefined) => {
        const next = { ...keywords };
        if (add) next[tagKeys[0]] = true;
        else for (const key of tagKeys) delete next[key];
        return next;
      };
      setHere((state) => withRowKeywords(state, (e) => written.has(emailKeyFor(e)), retag));
      if (written.size > 0) {
        void emailHooks.onEmailKeywordChange.emit({ emailIds: [...new Set(writtenEmails.map(e => e.id))], ...tagChange });
        void get().fetchTagCounts(client);
        refillAfterKeywordChange(get, client, changedKeys);
      }

      const failed = results.find((result): result is PromiseRejectedResult => result.status === 'rejected');
      if (failed) throw failed.reason;
      return true;
    },

    batchSetStarred: async (client, starred): Promise<boolean> => {
      // The answer is about this login: after an account switch it touches nothing.
      const setHere = setForThisLogin(set);
      if (get().selectedEmailKeys.size === 0) return true;
      // By the account each message lives in, as toggleStar routes one.
      const groups = new Map<IJMAPClient, Map<string | undefined, Email[]>>();
      for (const email of resolveSelectedEmails(get())) {
        if (!!email.keywords?.[KEYWORD_FLAGGED] === starred) continue;
        const { client: actionClient, accountId } = resolveEmailActionContext(email, client);
        const byAccount = groups.get(actionClient) ?? new Map<string | undefined, Email[]>();
        groups.set(actionClient, byAccount);
        byAccount.set(accountId, [...(byAccount.get(accountId) ?? []), email]);
      }
      if (groups.size === 0) return true;

      const writes = [...groups].flatMap(([actionClient, byAccount]) =>
        [...byAccount].map(async ([accountId, group]) => {
          const hookAccountId = accountId && accountId !== actionClient.getAccountId?.() ? accountId : undefined;
          const payload = { emailIds: group.map(e => e.id), starred, ...(hookAccountId ? { accountId: hookAccountId } : {}) };
          if (emailHooks.onBeforeEmailStarToggle.size > 0 && !(await emailHooks.onBeforeEmailStarToggle.intercept(payload))) return [];
          await actionClient.batchUpdateKeywords(payload.emailIds, { [keywordPointer(KEYWORD_FLAGGED)]: starred ? true : null }, accountId);
          void emailHooks.onEmailStarToggle.emit(payload);
          return group;
        }),
      );
      const settled = await Promise.allSettled(writes);
      const written = new Set(settled.flatMap(result => result.status === 'fulfilled' ? result.value.map(emailKeyFor) : []));
      const restar = (keywords: Record<string, boolean> | undefined) => {
        const next = { ...keywords };
        if (starred) next[KEYWORD_FLAGGED] = true;
        else delete next[KEYWORD_FLAGGED];
        return next;
      };
      setHere((state) => {
        let retained = state.retainedInViewIds;
        // In the starred cross view an un-starred row stays until the view is opened again.
        if (retainingCrossView(state) === 'starred') {
          for (const e of state.emails) {
            if (written.has(emailKeyFor(e))) retained = updateRetainedForView(retained, starred ? 'remove' : 'add', e.id);
          }
        }
        return {
          ...withRowKeywords(state, (e) => written.has(emailKeyFor(e)), restar),
          // An unfolded conversation's messages show their own star (#1985).
          threadEmailsCache: withCachedKeyword(state.threadEmailsCache, (e) => written.has(emailKeyFor(e)), KEYWORD_FLAGGED, starred),
          retainedInViewIds: retained,
        };
      });
      if (written.size > 0) refillAfterKeywordChange(get, client, [KEYWORD_FLAGGED]);

      const failed = settled.find((result): result is PromiseRejectedResult => result.status === 'rejected');
      if (failed) throw failed.reason;
      return true;
    },
  };
}
