import { KEYWORD_SEEN } from "@/lib/jmap/patch-pointer";
import { setForThisLogin } from "@/stores/email/list-requests";
import type { IJMAPClient } from "@/lib/jmap/client-interface";
import type { Email, Mailbox } from "@/lib/jmap/types";
import { useSettingsStore } from "@/stores/settings-store";
import { emailHooks } from "@/lib/plugin-hooks";
import { emailInMailbox } from "@/lib/move-targets";
import { jmapIdOf } from "@/lib/unified-mailbox";
import { buildUnifiedAccountClients, unifiedScopeOptions } from "@/stores/email/account-clients";
import { runBatchSpamAction } from "@/stores/email/batch-writes";
import { applyMailboxCounterUpdate, knownMessages, movedCounts } from "@/stores/email/counters";
import { captureViewToken } from "@/stores/email/list-requests";
import { inAccountFolder, isAggregateListView, listRowSource, loginClient, mailboxesInView, resolveActionClient, resolveEmailActionContext, sourceElsewhere, sourceMailboxes, type SourceStamps, stampedClient } from "@/stores/email/routing";
import { listedOrOpen, messageMatcher, singleEmailMatcher, withoutRows } from "@/stores/email/row-patches";
import type { EmailStore, SpamUndoRecord, StoreGet, StoreSet } from "@/stores/email/types";
import { markOrigin, splitActionKey } from "@/lib/mail-origin";
import { emailKeyFor } from "@/lib/thread-utils";

/**
 * What the undo record of a message is kept under. Ids repeat between accounts and logins, and
 * the records stay when the active login changes, so an unstamped message's key names its
 * login and account (listRowSource), as a stamped one's does (emailKeyFor).
 */
function spamRecordKey(get: StoreGet, email: SourceStamps & { id: string }, emailKey: string | undefined): string {
  if (emailKey && splitActionKey(emailKey).rowKey !== email.id) return emailKey;
  if (email.sourceAccountId) return emailKeyFor(email);
  const { login, account } = listRowSource(get())(email);
  return emailKeyFor({ id: email.id, sourceClientAccountId: login, sourceAccountId: account });
}

/**
 * Where "not spam" puts a message back, and through which login and account.
 * Right after "spam" the undo record names the folder it came from and its
 * login (#281). Otherwise (the button or menu, no record)
 * the Inbox of the message's own account: in aggregate views (All Junk) the
 * message's own login and account, so shared and group messages go back to
 * their Inbox through their client; else the account of the folder on screen.
 */
function spamRestoreTarget(get: StoreGet, client: IJMAPClient, record: SpamUndoRecord | undefined, email: Email | undefined, selectedMailbox: string, mailboxes: Mailbox[]): { undoClient: IJMAPClient; targetMailboxId: string; accountId: string | undefined } {
  // Through the login it was marked in, whichever is on screen by now, and no other.
  if (record) {
    const undoClient = record.sourceClientAccountId ? loginClient(record.sourceClientAccountId) : client;
    if (!undoClient) throw new Error('Not connected');
    return { undoClient, targetMailboxId: record.originalMailboxId, accountId: record.accountId };
  }
  const stamped = email?.sourceClientAccountId && email.sourceAccountId
    ? { login: email.sourceClientAccountId, account: email.sourceAccountId } : undefined;
  const source = stamped ?? sourceElsewhere(get(), email);
  const undoClient = source ? stampedClient(source.login) : resolveActionClient(get, client);
  const accountId = source ? source.account : mailboxes.find(m => m.id === selectedMailbox)?.accountId;
  const inAccount = source ? sourceMailboxes(get(), source.login, source.account)
    : mailboxes.filter(m => (accountId ? m.accountId === accountId : !m.accountId));
  const inboxMailbox = inAccount.find(m => m.role === 'inbox');
  if (!inboxMailbox) {
    throw new Error('Inbox not found');
  }
  return { undoClient, targetMailboxId: jmapIdOf(inboxMailbox), accountId };
}

/**
 * Reloads the list the user is looking at: the cross view, the unified folder
 * or `selectedMailbox`, the folder the action started in. Left while the
 * account list loads, it skips the fetch rather than re-enter the view; a
 * folder opened meanwhile is on screen with its own load, which the started
 * folder's rows must not replace.
 */
async function refreshShownList(get: StoreGet, client: IJMAPClient, selectedMailbox: string): Promise<void> {
  if (get().isUnifiedView && get().crossView) {
    const isSameView = captureViewToken(get);
    const view = get().crossView!;
    const accounts = await buildUnifiedAccountClients(unifiedScopeOptions());
    if (isSameView()) await get().fetchCrossView(accounts, view);
  } else if (get().isUnifiedView && get().unifiedRole) {
    const isSameView = captureViewToken(get);
    const role = get().unifiedRole!;
    const accounts = await buildUnifiedAccountClients(unifiedScopeOptions());
    if (isSameView()) await get().fetchUnifiedEmails(accounts, role);
  } else if (get().selectedMailbox === selectedMailbox) {
    await get().fetchEmails(client, selectedMailbox);
  }
}

export function createSpamSlice(set: StoreSet, get: StoreGet): Pick<EmailStore, 'markAsSpam' | 'undoSpam' | 'batchMarkAsSpam' | 'batchUndoSpam'> {
  return {
    // Spam operations
    markAsSpam: async (client, emailId, emailKey, options): Promise<boolean> => {
      // The answer is about this login: after an account switch it touches nothing.
      const setHere = setForThisLogin(set);
      let isTarget = singleEmailMatcher(emailId, emailKey);
      // The viewer may show an email the list no longer holds (e.g. the unread
      // quick-filter dropped it once it was read), so fall back to the selected
      // email like moveThreadToMailbox does. Throw rather than no-op so the
      // caller's success toast cannot fire for a message that was not moved. (#695)
      const state = get();
      const email = options?.held?.email ?? listedOrOpen(state, isTarget);
      if (!email) {
        throw new Error('Email not found - cannot mark as spam');
      }
      isTarget = messageMatcher(email);
      if (emailHooks.onBeforeEmailSpamToggle.size > 0
        && !(await emailHooks.onBeforeEmailSpamToggle.intercept({ emailIds: [emailId], spam: true }))) {
        return false;
      }

      // In unified view route to the email's own account (client + that account's
      // mailbox list); otherwise the active/viewing context. (#281)
      const { client: actionClient, mailboxes, accountId } = resolveEmailActionContext(get, email, client);

      // The email's current mailbox is what undo restores it to. In unified view
      // derive it from the email's own folders (preferring the unified role),
      // otherwise the active account's selected mailbox.
      const currentMailbox = isAggregateListView(get, [email])
        ? (mailboxes.find(mb => emailInMailbox(email, mb) && mb.role === get().unifiedRole)
            ?? mailboxes.find(mb => emailInMailbox(email, mb)))
        : options?.held || sourceElsewhere(get(), email) ? mailboxes.find(mb => inAccountFolder(email, mb))
          : mailboxes.find(m => m.id === get().selectedMailbox);

      // Without a known source folder there is nothing for undo to restore to;
      // still move the message, and undo falls back to the inbox. Returning
      // here let the caller show a success toast for a message never moved.
      if (currentMailbox) {
        const recordKey = spamRecordKey(get, email, emailKey);
        get().spamUndoCache.set(recordKey, {
          emailId,
          originalMailboxId: jmapIdOf(currentMailbox),
          accountId,
          sourceClientAccountId: listRowSource(get())(email).login,
        });
        options?.onRecord?.(recordKey);
      }

      try {
        const isUnread = !email.keywords?.[KEYWORD_SEEN];
        const alsoMarkRead = isUnread && (options?.markRead === true || useSettingsStore.getState().deleteAction === 'trash-and-read');
        // Extra keywords only when asked for: the plain call stays as it was.
        if (options?.keywords?.length) await actionClient.markAsSpam(emailId, accountId, alsoMarkRead, options.keywords);
        else await actionClient.markAsSpam(emailId, accountId, alsoMarkRead);

        // Same junk resolution the client used for the move itself.
        const junkMailbox = mailboxes.find(m =>
          accountId ? (m.role === 'junk' && m.accountId === accountId) : (m.role === 'junk' && !m.isShared)
        );
        // After marking read in the same request, the email arrives in junk as read.
        const arrivesUnread = isUnread && !alsoMarkRead;

        setHere(state => {
          // Counter changes go to the email's own account list; source and junk
          // live in the same account. (#281)
          const mailboxPatch = applyMailboxCounterUpdate(state, email, movedCounts([email], () => junkMailbox?.id, () => arrivesUnread, undefined, knownMessages(state)));

          return { ...withoutRows(state, isTarget), ...mailboxPatch };
        });
        void emailHooks.onEmailSpamToggle.emit({ emailIds: [emailId], spam: true });
      } catch (error) {
        console.error('Failed to mark as spam:', error);
        throw error;
      }
      return true;
    },

    undoSpam: async (client, emailId, emailKey, options): Promise<boolean> => {
      // The answer is about this login: after an account switch it touches nothing.
      const setHere = setForThisLogin(set);
      let isTarget = singleEmailMatcher(emailId, emailKey);
      const email = options?.held?.email ?? listedOrOpen(get(), isTarget);
      if (email) isTarget = messageMatcher(email);
      if (emailHooks.onBeforeEmailSpamToggle.size > 0
        && !(await emailHooks.onBeforeEmailSpamToggle.intercept({ emailIds: [emailId], spam: false }))) {
        return false;
      }
      const { selectedMailbox } = get();
      const mailboxes = mailboxesInView(get());

      const origin = emailKey ? splitActionKey(emailKey).origin : undefined;
      const recordKey = options?.record ?? spamRecordKey(get, email ?? (origin ? markOrigin({ id: emailId }, origin) : { id: emailId }), emailKey);
      const record = get().spamUndoCache.get(recordKey);
      // Undo of a move whose record is used up: the folder on screen says nothing about it.
      if (options?.record && !record) return false;
      const { undoClient, targetMailboxId, accountId } = spamRestoreTarget(get, client, record, email, selectedMailbox, mailboxes);

      try {
        if (options?.clearKeywords?.length) await undoClient.undoSpam(emailId, targetMailboxId, accountId, options.clearKeywords);
        else await undoClient.undoSpam(emailId, targetMailboxId, accountId);
        // Used up, unless the message was marked as spam again meanwhile.
        if (get().spamUndoCache.get(recordKey) === record) get().spamUndoCache.delete(recordKey);

        // Drop the restored mail from the current junk view and advance the open
        // message to the next one, mirroring markAsSpam. Without this the viewer
        // stays stuck on the mail that just left the folder.
        // Undo can come with another list on screen.
        const isListed = !options?.record || options.record === spamRecordKey(get, { id: emailId }, emailKey);
        if (isListed) setHere(state => withoutRows(state, isTarget));
        void emailHooks.onEmailSpamToggle.emit({ emailIds: [emailId], spam: false });

        await refreshShownList(get, client, selectedMailbox);

        // Folder counts don't move on their own without a reliable JMAP push
        // (often absent on subpath/cross-origin deploys), so refresh them here so
        // the junk folder's badge drops right away.
        void get().fetchMailboxes(client);
      } catch (error) {
        console.error('Failed to restore email:', error);
        // The folder it came from is gone: the next try goes to the Inbox.
        const folders = record?.sourceClientAccountId && record.accountId ? sourceMailboxes(get(), record.sourceClientAccountId, record.accountId) : get().mailboxes;
        if (record && folders.length > 0 && !folders.some((m) => m.id === record.originalMailboxId || m.originalId === record.originalMailboxId)
          && get().spamUndoCache.get(recordKey) === record) get().spamUndoCache.delete(recordKey);
        throw error;
      }
      return true;
    },

    batchMarkAsSpam: async (client, emailIds, keys): Promise<boolean> => {
      const alsoMarkRead = useSettingsStore.getState().deleteAction === 'trash-and-read';
      return await runBatchSpamAction(get, set, client, emailIds, 'junk', (actionClient, email, accountId) =>
        actionClient.markAsSpam(email.id, accountId, alsoMarkRead && !email.keywords?.[KEYWORD_SEEN]),
        // After marking read in the same request, the email arrives in junk as read.
        (email) => !email.keywords?.[KEYWORD_SEEN] && !alsoMarkRead,
        keys,
      );
    },

    // Batch "not spam" goes to the Inbox: unlike the toast undo there is no
    // record of where each message came from.
    batchUndoSpam: async (client: IJMAPClient, emailIds: string[], keys?: Set<string>): Promise<boolean> => {
      return await runBatchSpamAction(get, set, client, emailIds, 'inbox', (actionClient, email, accountId, destination) =>
        actionClient.undoSpam(email.id, jmapIdOf(destination!), accountId),
        (email) => !email.keywords?.[KEYWORD_SEEN],
        keys,
      );
    },
  };
}
