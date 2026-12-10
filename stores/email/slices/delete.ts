import { KEYWORD_SEEN } from "@/lib/jmap/patch-pointer";
import { setForThisLogin } from "@/stores/email/list-requests";
import { rememberTrashOrigins } from "@/lib/trash-origin";
import type { Email, Mailbox } from "@/lib/jmap/types";
import type { IJMAPClient } from "@/lib/jmap/client-interface";
import { useSettingsStore } from "@/stores/settings-store";
import { emailHooks } from "@/lib/plugin-hooks";
import { emailInMailbox } from "@/lib/move-targets";
import { emailKeyFor } from "@/lib/thread-utils";
import { jmapIdOf } from "@/lib/unified-mailbox";
import { applyBatchMailboxCounterUpdate, applyMailboxCounterUpdate, movedCounts } from "@/stores/email/counters";
import { TrashMailboxNotFoundError, bulkDeleteIsPermanent, findTrashMailbox, permanentlyDeleteSelection, viewedFolder } from "@/stores/email/deletes";
import type { SourceActionContext} from "@/stores/email/routing";
import { inAccountFolder, isAggregateListView, resolveActionMailboxes, resolveEmailActionContext, resolveSourceActionContext, sourceActionFolders } from "@/stores/email/routing";
import { singleEmailMatcher, withoutRows } from "@/stores/email/row-patches";
import type { SourceBatch} from "@/stores/email/source-batches";
import { NOT_IN_LIST, groupBySource, resolveSelectedEmails, resolveSelectionRows, sourceBatchClient, sourceBatchMailboxes } from "@/stores/email/source-batches";
import type { EmailStore, StoreGet, StoreSet } from "@/stores/email/types";

export function createDeleteSlice(set: StoreSet, get: StoreGet): Pick<EmailStore, 'deleteEmail' | 'batchDelete'> {
  return {
    deleteEmail: async (client, emailId, forceDelete, emailKey, source): Promise<boolean> => {
      // The answer is about this login: after an account switch it touches nothing.
      const setHere = setForThisLogin(set);
      try {
        // Get the email to check if it's unread and which mailboxes it belongs to
        let isTarget: (email: Email) => boolean;
        let row: Email | undefined;
        let email: Pick<Email, 'id' | 'keywords' | 'mailboxIds'>;
        let effectiveClient: IJMAPClient;
        let mailboxes: Mailbox[];
        let accountId: string | undefined;
        let currentMailbox: Mailbox | undefined;
        // With a source: the rows that are the message in the list as it is
        // when the request comes back.
        let matcherFor: SourceActionContext['matcherFor'] | null = null;
        if (source) {
          // Read outside the list: its own login and account, whatever is listed.
          const context = resolveSourceActionContext(source, emailId);
          ({ isTarget, row, client: effectiveClient, accountId, matcherFor } = context);
          mailboxes = await sourceActionFolders(context);
          const message = source.email ?? row;
          email = { id: emailId, keywords: message?.keywords ?? {}, mailboxIds: message?.mailboxIds ?? {} };
          currentMailbox = mailboxes.find(mb => inAccountFolder(email, mb));
        } else {
          isTarget = singleEmailMatcher(emailId, emailKey);
          // The reader may show a message the list no longer holds (the Unread
          // filter drops it once it is read): delete the open message then, as
          // markAsSpam does (#695, #1958).
          const { emails: listedRows, selectedEmail } = get();
          row = listedRows.find(isTarget)
            ?? (selectedEmail && isTarget(selectedEmail) ? selectedEmail : undefined);
          if (!row) return false;
          const listed = row;
          email = listed;
          // In unified view route to the email's own account (client + that
          // account's mailbox list); otherwise the active/viewing context. (#281)
          ({ client: effectiveClient, mailboxes, accountId } = resolveEmailActionContext(listed, client));
          // The email's current mailbox drives the junk auto-permanent-delete rule.
          // In unified view it comes from the email's own folders (matching the
          // unified role), not the active account's selected mailbox.
          currentMailbox = isAggregateListView()
            ? (mailboxes.find(mb => emailInMailbox(listed, mb) && mb.role === get().unifiedRole)
                ?? mailboxes.find(mb => emailInMailbox(listed, mb)))
            : mailboxes.find(mb => mb.id === get().selectedMailbox);
        }

        const isUnread = !email.keywords?.[KEYWORD_SEEN];

        // Get delete action preference from settings
        const deleteAction = useSettingsStore.getState().deleteAction;
        const permanentlyDeleteJunk = useSettingsStore.getState().permanentlyDeleteJunk;

        // If in junk folder and setting is enabled, permanently delete
        const isInJunk = currentMailbox?.role === 'junk';
        if (isInJunk && permanentlyDeleteJunk) {
          forceDelete = true;
        }

        const permanent = !((deleteAction === 'trash' || deleteAction === 'trash-and-read') && !forceDelete);
        if (emailHooks.onBeforeEmailDelete.size > 0
          && !(await emailHooks.onBeforeEmailDelete.intercept({ emailIds: [emailId], permanent }))) {
          return false;
        }

        // If deleteAction is 'trash' or 'trash-and-read' and not forced permanent delete, try to move to trash mailbox
        if ((deleteAction === 'trash' || deleteAction === 'trash-and-read') && !forceDelete) {
          const trashMailbox = findTrashMailbox(mailboxes, { accountId });
          const alsoMarkRead = deleteAction === 'trash-and-read' && isUnread;

          if (trashMailbox) {
            // Use originalId for shared mailboxes if available
            const trashId = jmapIdOf(trashMailbox);
            // So Restore can put it back where it was (lib/trash-origin.ts).
            rememberTrashOrigins([email], mailboxes);
            await effectiveClient.moveToTrash(emailId, trashId, accountId, alsoMarkRead);

            // After marking read in the same request, the email arrives in trash as read.
            const arrivesUnread = isUnread && !alsoMarkRead;

            // Remove from local state (email moved to trash, not in current view).
            // Counter changes go to the email's own account list (#281). Source and
            // trash live in the same account. Only a listed row moves the counters.
            setHere((state) => {
              const target = matcherFor ? matcherFor(state) : isTarget;
              const listedRow = matcherFor ? state.emails.find(target) : row;
              const mailboxPatch = listedRow?.mailboxIds
                ? applyMailboxCounterUpdate(state, listedRow, movedCounts([listedRow], () => trashMailbox.id, () => arrivesUnread, () => isUnread))
                : {};

              return { ...withoutRows(state, target), ...mailboxPatch };
            });
            void emailHooks.onAfterEmailDelete.emit({ emailIds: [emailId], permanent: false });
            return true;
          }
          // No trash folder found in this account. Surface the failure rather
          // than silently destroying the email - the user asked to move it to
          // trash, not to permanently delete it.
          throw new TrashMailboxNotFoundError();
        }

        // Permanent delete - in the email's own account, like the batch path.
        await effectiveClient.deleteEmail(emailId, accountId);

        // Remove from local state and update mailbox counters (in the email's own
        // account list). Unread emails also decrement the unread counters. (#281)
        setHere((state) => {
          const target = matcherFor ? matcherFor(state) : isTarget;
          const listedRow = matcherFor ? state.emails.find(target) : row;
          const mailboxPatch = listedRow?.mailboxIds
            ? applyMailboxCounterUpdate(state, listedRow, movedCounts([listedRow], () => null, undefined, () => isUnread))
            : {};

          return { ...withoutRows(state, target), ...mailboxPatch };
        });
        void emailHooks.onAfterEmailDelete.emit({ emailIds: [emailId], permanent: true });
      } catch (error) {
        setHere({
          error: error instanceof Error ? error.message : "Failed to delete email"
        });
        throw error;
      }
      return true;
    },

    batchDelete: async (client, permanent = false): Promise<boolean> => {
      // The answer is about this login: after an account switch it touches nothing.
      const setHere = setForThisLogin(set);
      const { selectedEmailKeys, selectedMailbox } = get();
      const mailboxes = resolveActionMailboxes();
      if (selectedEmailKeys.size === 0) return true;
      if (permanent || bulkDeleteIsPermanent(viewedFolder(mailboxes, get()))) {
        return permanentlyDeleteSelection(client);
      }

      if (emailHooks.onBeforeEmailDelete.size > 0) {
        const toDelete = resolveSelectedEmails(get());
        if (toDelete.length > 0) {
          if (!(await emailHooks.onBeforeEmailDelete.intercept({ emailIds: [...new Set(toDelete.map(e => e.id))], permanent: false }))) return false;
        }
      }

      setHere({ isLoading: true, error: null });
      try {
        // The selection is keyed by owning account; JMAP takes the bare ids of
        // exactly those emails, never the keys and never a lookup by id (which
        // is what let a namesake in another account ride along). In a list that
        // mixes accounts a selected row found nowhere is left alone and
        // reported (resolveSelectionRows).
        const { rows: selectedEmails, unknown } = resolveSelectionRows();
        const notFound = isAggregateListView() ? unknown : [];
        if (selectedEmails.length === 0) {
          if (notFound.length > 0) {
            setHere({ error: NOT_IN_LIST, isLoading: false });
            return false;
          }
          setHere({ selectedEmailKeys: new Set(), isLoading: false });
          return true;
        }

        const currentMailbox = mailboxes.find(m => m.id === selectedMailbox);
        const alsoMarkRead = useSettingsStore.getState().deleteAction === 'trash-and-read';

        // Group emails by login and owning JMAP account (handles unified view and
        // search results spanning accounts). Each group resolves the reaching login
        // client via `sourceClientAccountId` and routes JMAP via `sourceAccountId`.
        // Undecorated emails (normal single-mailbox view) form one group for the
        // active client (groupBySource).
        const batches = groupBySource(selectedEmails);
        // So Restore can put them back where they were (lib/trash-origin.ts).
        rememberTrashOrigins(selectedEmails, mailboxes);

        // Undecorated emails viewed in a shared/group folder directly (non-unified)
        // are reached through the active client but must carry the owner accountId,
        // or the move/destroy silently no-ops on the user's own account (see
        // resolveViewAccountId). undefined for a normal own-account view.
        const viewAccountId = currentMailbox?.isShared ? currentMailbox.accountId : undefined;
        // Each group's trash comes from its own login's folder list: another
        // login may use the same account id for an account with other folders,
        // which is what the list cached under the bare account id can hold.
        const mailboxesFor = (batch: SourceBatch) => (!batch.accountId ? mailboxes : sourceBatchMailboxes(batch));
        const jmapIdFor = (batch: SourceBatch) => batch.accountId ?? viewAccountId;

        // Ids the server confirmed, for onAfterEmailDelete.
        const deletedIds = new Set<string>();
        // Keys, not ids: a namesake in an account that failed must stay.
        // Each moved message's Trash, which gains it.
        const movedKeys = new Map<string, string>();
        const intoTrash = (mailbox: Mailbox, group: Email[]) =>
          movedCounts(group, e => movedKeys.get(emailKeyFor(e)), e => !alsoMarkRead && !e.keywords?.[KEYWORD_SEEN])(mailbox);
        {
          // Move to trash per account.
          let failedAccounts = 0;
          const promises = batches.map(async (batch) => {
            const acctClient = sourceBatchClient(batch, client);
            if (!acctClient) {
              failedAccounts++;
              return;
            }
            const trashMailbox = findTrashMailbox(mailboxesFor(batch), {
              accountId: jmapIdFor(batch),
            });
            if (!trashMailbox) {
              // No trash for this account: skip rather than silently destroying.
              // The user asked to move to trash, not permanently delete.
              failedAccounts++;
              return;
            }
            const trashId = jmapIdOf(trashMailbox);
            await acctClient.batchMoveEmails(batch.ids, trashId, jmapIdFor(batch), alsoMarkRead);
            batch.messages.forEach(email => movedKeys.set(emailKeyFor(email), trashMailbox.id));
            batch.ids.forEach(id => deletedIds.add(id));
          });
          await Promise.allSettled(promises);

          if (failedAccounts > 0 && movedKeys.size === 0) {
            // Nothing moved - bail out so the UI doesn't drop the emails from view.
            throw new Error('Trash mailbox not found - cannot move emails to trash');
          }

          // Only remove successfully moved emails from local state.
          if (movedKeys.size < selectedEmails.length) {
            const deletedEmails = selectedEmails.filter(e => movedKeys.has(emailKeyFor(e)));
            // The list as it is now: a refresh may have landed while the move was out.
            const remainingEmails = get().emails.filter(e => !movedKeys.has(emailKeyFor(e)));
            const mailboxPatch = applyBatchMailboxCounterUpdate(get(), deletedEmails, intoTrash);
            setHere({
              emails: remainingEmails,
              ...mailboxPatch,
              selectedEmailKeys: new Set(notFound),
              selectedEmail: null,
              isLoading: false,
              error: 'Some emails could not be moved: trash folder missing for one or more accounts',
            });
            void emailHooks.onAfterEmailDelete.emit({ emailIds: [...deletedIds], permanent: false });
            return false;
          }
        }

        // Remove deleted emails from the list as it is now: a refresh may have
        // landed while the move was out.
        const remainingEmails = get().emails.filter(e => !selectedEmailKeys.has(emailKeyFor(e)));

        // Update mailbox counters per the email's own account list (#281). The
        // selection's rows include the members of expanded threads.
        const mailboxPatch = applyBatchMailboxCounterUpdate(get(), selectedEmails, intoTrash);

        setHere({
          emails: remainingEmails,
          ...mailboxPatch,
          selectedEmailKeys: new Set(notFound),
          selectedEmail: null,
          isLoading: false,
          ...(notFound.length > 0 ? { error: NOT_IN_LIST } : {}),
        });
        if (deletedIds.size > 0) void emailHooks.onAfterEmailDelete.emit({ emailIds: [...deletedIds], permanent: false });
      } catch (error) {
        setHere({
          error: error instanceof Error ? error.message : "Failed to delete emails",
          isLoading: false
        });
        return false;
      }
      return true;
    },
  };
}
