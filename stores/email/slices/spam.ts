import { KEYWORD_SEEN } from "@/lib/jmap/patch-pointer";
import { setForThisLogin } from "@/stores/email/list-requests";
import type { IJMAPClient } from "@/lib/jmap/client-interface";
import { useSettingsStore } from "@/stores/settings-store";
import { emailHooks } from "@/lib/plugin-hooks";
import { emailInMailbox } from "@/lib/move-targets";
import { jmapIdOf } from "@/lib/unified-mailbox";
import { buildUnifiedAccountClients, unifiedScopeOptions } from "@/stores/email/account-clients";
import { runBatchSpamAction } from "@/stores/email/batch-writes";
import { applyMailboxCounterUpdate, knownMessages, movedCounts } from "@/stores/email/counters";
import { captureViewToken } from "@/stores/email/list-requests";
import { isAggregateListView, resolveActionClient, resolveActionMailboxes, resolveEmailActionContext, sourceMailboxes, stampedClient } from "@/stores/email/routing";
import { singleEmailMatcher, withoutRows } from "@/stores/email/row-patches";
import type { EmailStore, StoreGet, StoreSet } from "@/stores/email/types";

export function createSpamSlice(set: StoreSet, get: StoreGet): Pick<EmailStore, 'markAsSpam' | 'undoSpam' | 'batchMarkAsSpam' | 'batchUndoSpam'> {
  return {
    // Spam operations
    markAsSpam: async (client, emailId, emailKey, options): Promise<boolean> => {
      // The answer is about this login: after an account switch it touches nothing.
      const setHere = setForThisLogin(set);
      const isTarget = singleEmailMatcher(emailId, emailKey);
      // The viewer may show an email the list no longer holds (e.g. the unread
      // quick-filter dropped it once it was read), so fall back to the selected
      // email like moveThreadToMailbox does. Throw rather than no-op so the
      // caller's success toast cannot fire for a message that was not moved. (#695)
      const state = get();
      const email = state.emails.find(isTarget)
        ?? ((!!state.selectedEmail && isTarget(state.selectedEmail)) ? state.selectedEmail : null);
      if (!email) {
        throw new Error('Email not found - cannot mark as spam');
      }
      if (emailHooks.onBeforeEmailSpamToggle.size > 0
        && !(await emailHooks.onBeforeEmailSpamToggle.intercept({ emailIds: [emailId], spam: true }))) {
        return false;
      }

      // In unified view route to the email's own account (client + that account's
      // mailbox list); otherwise the active/viewing context. (#281)
      const { client: actionClient, mailboxes, accountId } = resolveEmailActionContext(email, client);

      // The email's current mailbox is what undo restores it to. In unified view
      // derive it from the email's own folders (preferring the unified role),
      // otherwise the active account's selected mailbox.
      const currentMailbox = isAggregateListView()
        ? (mailboxes.find(mb => emailInMailbox(email, mb) && mb.role === get().unifiedRole)
            ?? mailboxes.find(mb => emailInMailbox(email, mb)))
        : mailboxes.find(m => m.id === get().selectedMailbox);

      // Without a known source folder there is nothing for undo to restore to;
      // still move the message, and undo falls back to the inbox. Returning
      // here let the caller show a success toast for a message never moved.
      if (currentMailbox) {
        get().spamUndoCache.set(emailKey ?? emailId, {
          emailId,
          originalMailboxId: jmapIdOf(currentMailbox),
          accountId,
          sourceClientAccountId: email.sourceClientAccountId,
        });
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
      const isTarget = singleEmailMatcher(emailId, emailKey);
      if (emailHooks.onBeforeEmailSpamToggle.size > 0
        && !(await emailHooks.onBeforeEmailSpamToggle.intercept({ emailIds: [emailId], spam: false }))) {
        return false;
      }
      const { selectedMailbox } = get();
      const mailboxes = resolveActionMailboxes();

      // Try cache first (preserves exact original mailbox for toast undo)
      const cachedData = get().spamUndoCache.get(emailKey ?? emailId);

      let targetMailboxId: string;
      let accountId: string | undefined;
      // In unified view the cache records the email's owning account so the undo
      // is routed to that account's client, not the active one. (#281)
      let undoClient: IJMAPClient = resolveActionClient(client);

      if (cachedData) {
        // Use cached original mailbox (more accurate for immediate undo)
        targetMailboxId = cachedData.originalMailboxId;
        accountId = cachedData.accountId;
        if (cachedData.sourceClientAccountId) {
          undoClient = stampedClient(cachedData.sourceClientAccountId);
        }
        get().spamUndoCache.delete(emailKey ?? emailId);
      } else {
        // Generic "not spam" (button/menu, no undo cache). In aggregate views
        // (e.g. "All Junk") route to the email's own account so shared/group
        // messages move back to *their* inbox via *their* client, not the active
        // account's. (#281)
        const listEmail = get().emails.find(isTarget);
        let inboxMailboxes = mailboxes;
        if (listEmail?.sourceClientAccountId && listEmail?.sourceAccountId) {
          undoClient = stampedClient(listEmail.sourceClientAccountId);
          accountId = listEmail.sourceAccountId;
          inboxMailboxes = sourceMailboxes(get(), listEmail.sourceClientAccountId, listEmail.sourceAccountId);
        } else {
          const currentMailbox = mailboxes.find(m => m.id === selectedMailbox);
          accountId = currentMailbox?.accountId;
        }

        // Find inbox in same account
        const inboxMailbox = inboxMailboxes.find(m =>
          m.role === 'inbox' &&
          (accountId ? m.accountId === accountId : !m.accountId)
        );

        if (!inboxMailbox) {
          throw new Error('Inbox not found');
        }

        targetMailboxId = jmapIdOf(inboxMailbox);
      }

      try {
        if (options?.clearKeywords?.length) await undoClient.undoSpam(emailId, targetMailboxId, accountId, options.clearKeywords);
        else await undoClient.undoSpam(emailId, targetMailboxId, accountId);

        // Drop the restored mail from the current junk view and advance the open
        // message to the next one, mirroring markAsSpam. Without this the viewer
        // stays stuck on the mail that just left the folder.
        setHere(state => withoutRows(state, isTarget));
        void emailHooks.onEmailSpamToggle.emit({ emailIds: [emailId], spam: false });

        // Refresh the view the user is actually looking at. If they leave it
        // while the account list loads, skip the fetch rather than re-enter it.
        if (get().isUnifiedView && get().crossView) {
          const isSameView = captureViewToken();
          const view = get().crossView!;
          const accounts = await buildUnifiedAccountClients(unifiedScopeOptions());
          if (isSameView()) await get().fetchCrossView(accounts, view);
        } else if (get().isUnifiedView && get().unifiedRole) {
          const isSameView = captureViewToken();
          const role = get().unifiedRole!;
          const accounts = await buildUnifiedAccountClients(unifiedScopeOptions());
          if (isSameView()) await get().fetchUnifiedEmails(accounts, role);
        } else {
          await get().fetchEmails(client, selectedMailbox);
        }

        // Folder counts don't move on their own without a reliable JMAP push
        // (often absent on subpath/cross-origin deploys), so refresh them here so
        // the junk folder's badge drops right away.
        void get().fetchMailboxes(client);
      } catch (error) {
        console.error('Failed to restore email:', error);
        throw error;
      }
      return true;
    },

    batchMarkAsSpam: async (client, emailIds): Promise<boolean> => {
      const alsoMarkRead = useSettingsStore.getState().deleteAction === 'trash-and-read';
      return await runBatchSpamAction(get, set, client, emailIds, 'junk', (actionClient, email, accountId) =>
        actionClient.markAsSpam(email.id, accountId, alsoMarkRead && !email.keywords?.[KEYWORD_SEEN]),
        // After marking read in the same request, the email arrives in junk as read.
        (email) => !email.keywords?.[KEYWORD_SEEN] && !alsoMarkRead,
      );
    },

    // Batch "not spam" goes to the Inbox: unlike the toast undo there is no
    // record of where each message came from.
    batchUndoSpam: async (client: IJMAPClient, emailIds: string[]): Promise<boolean> => {
      return await runBatchSpamAction(get, set, client, emailIds, 'inbox', (actionClient, email, accountId, destination) =>
        actionClient.undoSpam(email.id, jmapIdOf(destination!), accountId),
        (email) => !email.keywords?.[KEYWORD_SEEN],
      );
    },
  };
}
