import { currentStoreEpoch } from "@/lib/store-epoch";
import type { EmailActionSource } from "@/stores/email/types";
import { KEYWORD_SEEN } from "@/lib/jmap/patch-pointer";
import { captureListPlace, listLoading, setForThisLogin } from "@/stores/email/list-requests";
import { jmapErrorFailedIds, type JmapError } from "@/lib/jmap/core/errors";
import { rememberTrashOrigins } from "@/lib/trash-origin";
import type { Email, Mailbox } from "@/lib/jmap/types";
import type { IJMAPClient } from "@/lib/jmap/client-interface";
import { useSettingsStore } from "@/stores/settings-store";
import { emailHooks } from "@/lib/plugin-hooks";
import { noteDraftsDeleted } from "@/lib/compose/deleted-drafts";
import { emailInMailbox } from "@/lib/move-targets";
import { emailKeyFor } from "@/lib/thread-utils";
import { ruleKeys } from "@/stores/email/row-where";
import { jmapIdOf } from "@/lib/unified-mailbox";
import { applyBatchMailboxCounterUpdate, applyMailboxCounterUpdate, countOut, knownMessages, movedCounts, patchViewedFolders } from "@/stores/email/counters";
import { MessageMovedError, REFUSED_WITHOUT_REASON, TRASH_MISSING, TrashMailboxNotFoundError, capturePermanentDeletePlan, currentLeaveView, deleteDestroys, deleteDestroysIn, findTrashMailbox, folderIdsOf, folderToLeave, folderToLeaveOnDelete, foreverDelete, mailboxIdsOf, permanentlyDeleteSelection, stillDestroysWhereAsked } from "@/stores/email/deletes";
import type { ForeverDelete } from "@/stores/email/deletes";
import type { SourceActionContext} from "@/stores/email/routing";
import { inAccountFolder, isAggregateListView, mailboxesInView, resolveEmailActionContext, resolveSourceActionContext, sourceActionFolders } from "@/stores/email/routing";
import { messageMatcher, messagesMatcher, singleEmailMatcher, withFolders, withoutRows } from "@/stores/email/row-patches";
import { refreshOnScreen } from "@/stores/email/slices/move";
import type { SourceBatch} from "@/stores/email/source-batches";
import { NOT_IN_LIST, groupForWrite, resolveSelectionRows, sourceBatchClient, sourceBatchMailboxes } from "@/stores/email/source-batches";
import type { EmailStore, StoreGet, StoreSet } from "@/stores/email/types";

/** The message a single delete is about, and where its request goes. */
interface DeleteTarget {
  isTarget: (email: Email) => boolean;
  row: Email | undefined;
  email: Pick<Email, 'id' | 'threadId' | 'keywords' | 'mailboxIds' | 'sourceAccountId' | 'sourceClientAccountId'>;
  client: IJMAPClient;
  mailboxes: Mailbox[];
  accountId: string | undefined;
  /** The folder the message is deleted from; Junk can mean permanently. */
  currentMailbox: Mailbox | undefined;
  /** With a source: the rows that are the message in the list as it is when the request comes back. */
  matcherFor: SourceActionContext['matcherFor'] | null;
}

/** A message read outside the list: its own login and account, whatever is listed. */
async function sourceDeleteTarget(get: StoreGet, source: EmailActionSource, emailId: string): Promise<DeleteTarget> {
  const context = resolveSourceActionContext(get, source, emailId);
  const mailboxes = await sourceActionFolders(context);
  const message = source.email ?? context.row;
  const email = {
    id: emailId,
    threadId: message?.threadId ?? `#${emailId}`,
    keywords: message?.keywords ?? {},
    mailboxIds: message?.mailboxIds ?? {},
    sourceClientAccountId: source.clientAccountId,
    sourceAccountId: source.accountId ?? message?.sourceAccountId,
  };
  return {
    isTarget: context.isTarget, row: context.row, email, client: context.client, mailboxes, accountId: context.accountId,
    currentMailbox: mailboxes.find(mb => inAccountFolder(email, mb)), matcherFor: context.matcherFor,
  };
}

/**
 * A listed row, or the open message the list no longer holds (the Unread
 * filter drops it once it is read): delete the open message then, as
 * markAsSpam does (#695, #1958). Undefined when neither is the message.
 */
function listDeleteTarget(client: IJMAPClient, emailId: string, emailKey: string | undefined, get: StoreGet): DeleteTarget | undefined {
  const isTarget = singleEmailMatcher(emailId, emailKey);
  const isShown = captureListPlace(get);
  const { emails: listedRows, selectedEmail } = get();
  const row = listedRows.find(isTarget)
    ?? (selectedEmail && isTarget(selectedEmail) ? selectedEmail : undefined);
  if (!row) return undefined;
  // In unified view route to the email's own account (client + that
  // account's mailbox list); otherwise the active/viewing context. (#281)
  const { client: effectiveClient, mailboxes, accountId } = resolveEmailActionContext(get, row, client);
  // The email's current mailbox drives the junk auto-permanent-delete rule.
  // In unified view it comes from the email's own folders (matching the
  // unified role), not the active account's selected mailbox.
  const currentMailbox = isAggregateListView(get, [row])
    ? (mailboxes.find(mb => emailInMailbox(row, mb) && mb.role === get().unifiedRole)
        ?? mailboxes.find(mb => emailInMailbox(row, mb)))
    : mailboxes.find(mb => mb.id === get().selectedMailbox);
  // Once another list is shown, none of its rows.
  const isRow = messageMatcher(row);
  return { isTarget: (email) => isShown() && isRow(email), row, email: row, client: effectiveClient, mailboxes, accountId, currentMailbox, matcherFor: null };
}

/**
 * The list without the deleted message and the open message moved on to the
 * next. Counter changes go to the message's own account list (#281), only
 * for a listed row: out of its folders, into `destination` (the Trash, or
 * none for a permanent delete).
 */
function deletedRowPatch(state: EmailStore, target: DeleteTarget, destination: string | null, arrivesUnread: boolean, isUnread: boolean): Partial<EmailStore> {
  const matches = target.matcherFor ? target.matcherFor(state) : target.isTarget;
  const listedRow = target.matcherFor ? state.emails.find(matches) : target.row;
  const mailboxPatch = listedRow?.mailboxIds
    ? applyMailboxCounterUpdate(state, listedRow, movedCounts([listedRow], () => destination, () => arrivesUnread, () => isUnread, knownMessages(state)))
    : {};
  return { ...withoutRows(state, matches), ...mailboxPatch };
}

/** What moving a selection to the Trash did. */
interface TrashMove {
  /** Ids the server confirmed, for onAfterEmailDelete. */
  deletedIds: Set<string>;
  /** Keys, not ids (a namesake in an account that failed must stay): each moved message's Trash, which gains it. */
  movedKeys: Map<string, string>;
  /** Groups whose login is gone or whose account has no Trash. */
  failedAccounts: number;
  /** Why the server refused some messages, in its own words; REFUSED_WITHOUT_REASON when it gave none. */
  refusal: string | null;
}

/**
 * Moves each group of the selection to its own account's Trash. Each group's
 * Trash comes from its own login's folder list: another login may use the
 * same account id for an account with other folders, which is what the list
 * cached under the bare account id can hold. A group without a Trash is
 * skipped rather than destroyed: the user asked to move to the trash, not to
 * delete permanently.
 */
async function moveSelectionToTrash(
  get: StoreGet, client: IJMAPClient,
  batches: SourceBatch[],
  mailboxes: Mailbox[],
  viewAccountId: string | undefined,
  alsoMarkRead: boolean,
): Promise<TrashMove> {
  const result: TrashMove = { deletedIds: new Set(), movedKeys: new Map(), failedAccounts: 0, refusal: null };
  const mailboxesFor = (batch: SourceBatch) => (!batch.accountId ? mailboxes : sourceBatchMailboxes(get, batch));
  const jmapIdFor = (batch: SourceBatch) => batch.accountId ?? viewAccountId;
  await Promise.allSettled(batches.map(async (batch) => {
    const acctClient = sourceBatchClient(get, batch, client);
    if (!acctClient) {
      result.failedAccounts++;
      return;
    }
    const trashMailbox = findTrashMailbox(mailboxesFor(batch), { accountId: jmapIdFor(batch) });
    if (!trashMailbox) {
      result.failedAccounts++;
      return;
    }
    // The server may refuse some messages of a batch and move the others (a
    // shared folder where only some may be deleted): the error names the
    // refused ones, and the rest did move.
    let refused = new Set<string>();
    try {
      await acctClient.batchMoveEmails(batch.ids, jmapIdOf(trashMailbox), jmapIdFor(batch), alsoMarkRead);
    } catch (error) {
      refused = new Set(jmapErrorFailedIds(error) ?? batch.ids);
      // Only the server's own words, never the client's English around them.
      result.refusal ??= (error as JmapError).jmapDescription || REFUSED_WITHOUT_REASON;
    }
    batch.messages.forEach(email => { if (!refused.has(email.id)) result.movedKeys.set(emailKeyFor(email), trashMailbox.id); });
    batch.ids.forEach(id => { if (!refused.has(id)) result.deletedIds.add(id); });
  }));
  return result;
}

/**
 * Why a delete failed, for its notice (`report`) and for the list it ran in while that is on
 * screen: another folder keeps its own error. After a switch of the login there is neither.
 */
function failureOf(isShown: () => boolean, report: ForeverDelete | undefined): (reason: string) => Partial<EmailStore> {
  const epoch = currentStoreEpoch();
  return (reason) => {
    if (report && currentStoreEpoch() === epoch) report.failure = reason;
    return isShown() ? { error: reason } : {};
  };
}

export function createDeleteSlice(set: StoreSet, get: StoreGet): Pick<EmailStore, 'deleteEmail' | 'batchDelete'> {
  /**
   * Takes messages out of the Trash or Junk on screen, each out of its own
   * (folderToLeaveOnDelete: in a view of every account's Trash, each its own
   * account's), which they share with another folder: they leave the list
   * and stay in that other folder. Sent per account and folder. `named`: the
   * caller named them, so other ticks stay.
   */
  async function takeOutOfFolder(client: IJMAPClient, leaving: Array<{ row: Email; folder: Mailbox }>, named: boolean, skipBeforeHook = false, from: StoreGet = get, isShown = captureListPlace(get), report?: ForeverDelete): Promise<boolean> {
    // The answer is about this login: after an account switch it touches nothing.
    const setHere = setForThisLogin(set);
    const loading = listLoading(get, isShown());
    const failed = failureOf(isShown, report);
    const rows = leaving.map(l => l.row);
    const ids = [...new Set(rows.map(e => e.id))];
    if (!skipBeforeHook && emailHooks.onBeforeEmailDelete.size > 0
      && !(await emailHooks.onBeforeEmailDelete.intercept({ emailIds: ids, permanent: false }))) return false;
    // The login of the list the delete is about, whose folder list holds the unstamped rows' counters.
    const browsed = from().viewingAccountId;
    // By the message's own login (its stamp, else the browsed one:
    // resolveEmailActionContext), account and folder. Logins on different
    // servers repeat account, message and folder ids, so a group is told
    // apart by its client, and sent through it.
    const groups: Array<{ client: IJMAPClient; accountId: string | undefined; folder: Mailbox; items: Array<{ row: Email; folder: Mailbox }> }> = [];
    for (const item of leaving) {
      const { row, folder } = item;
      const context = resolveEmailActionContext(from, row, client);
      const owner = folder.isShared ? folder.accountId : context.accountId;
      let group = groups.find(g => g.client === context.client && g.accountId === owner && g.folder.id === folder.id);
      if (!group) {
        group = { client: context.client, accountId: owner, folder, items: [] };
        groups.push(group);
      }
      group.items.push(item);
    }
    const succeeded: Array<{ row: Email; folder: Mailbox }> = [];
    let firstError: unknown = null;
    for (const group of groups) {
      const groupIds = group.items.map(i => i.row.id);
      try {
        await group.client.removeEmailsFromMailbox(groupIds, jmapIdOf(group.folder), group.accountId);
        succeeded.push(...group.items);
      } catch (error) {
        firstError ??= error;
        const failedIds = jmapErrorFailedIds(error);
        if (failedIds) {
          const refused = new Set(failedIds);
          succeeded.push(...group.items.filter(i => !refused.has(i.row.id)));
        }
      }
    }
    if (succeeded.length > 0) {
      const succeededRows = succeeded.map(l => l.row);
      const gone = new Set(succeededRows.map(emailKeyFor));
      const leftFrom = new Map(succeeded.map(l => [emailKeyFor(l.row), l.folder.id]));
      setHere((state) => {
        // Each leaves its folder's counters as it leaves the folder; its other
        // folder keeps it. A stamped row's in its own login's list, an
        // unstamped one's in the list of the login browsed (patchViewedFolders).
        const staying = knownMessages(isShown() ? state : from()).filter(e => !gone.has(emailKeyFor(e)));
        const countFor = (group: Email[]) => (mb: Mailbox) => {
          const out = group.filter(e => leftFrom.get(emailKeyFor(e)) === mb.id);
          return out.length > 0 ? countOut(mb, out, staying) : mb;
        };
        const stamped = succeededRows.filter(e => e.sourceClientAccountId);
        const unstamped = succeededRows.filter(e => !e.sourceClientAccountId);
        let lists: Pick<EmailStore, 'mailboxes' | 'accountMailboxes'> = { mailboxes: state.mailboxes, accountMailboxes: state.accountMailboxes };
        if (stamped.length > 0) lists = { ...lists, ...applyBatchMailboxCounterUpdate(lists, stamped, (mb, group) => countFor(group)(mb)) };
        if (unstamped.length > 0) lists = { ...lists, ...patchViewedFolders(lists, browsed, countFor(unstamped)) };
        // Another list is shown by now: it stays as it is.
        if (!isShown()) return lists;
        return {
          ...lists,
          emails: state.emails.filter(e => !gone.has(emailKeyFor(e))),
          selectedEmailKeys: named || firstError !== null
            ? new Set([...state.selectedEmailKeys].filter(key => !gone.has(key)))
            : new Set(),
          ...(state.selectedEmail && gone.has(emailKeyFor(state.selectedEmail)) ? { selectedEmail: null } : {}),
        };
      });
      void emailHooks.onAfterEmailDelete.emit({ emailIds: [...new Set(succeededRows.map(e => e.id))], permanent: false });
      noteDraftsDeleted({ ids: [...new Set(succeededRows.map(e => e.id))] });
    }
    if (firstError !== null) {
      const description = (firstError as JmapError).jmapDescription;
      setHere({ ...failed(description || (firstError instanceof Error ? firstError.message : 'Failed to delete emails')), ...loading(false) });
      return false;
    }
    return true;
  }

  /**
   * Moves `rows` to each one's own account's Trash: the rows as they were
   * when it was asked for, never looked up again. A row named but found
   * nowhere (`unknown`) is reported in a list that mixes accounts. `named`:
   * the caller named them, so other ticks stay.
   */
  async function moveRowsToTrash(client: IJMAPClient, rows: Email[], unknown: string[], named: boolean, from: StoreGet, isShown: () => boolean, report: ForeverDelete): Promise<boolean> {
      // The answer is about this login: after an account switch it touches nothing.
      const setHere = setForThisLogin(set);
      const { selectedMailbox } = from();
      const mailboxes = mailboxesInView(from());

      const loading = listLoading(get, isShown());
      const failed = failureOf(isShown, report);
      // The list without `moved`, as it is now: a refresh may have landed while the move was
      // out. Another one opened since stays as it is. The ticked rows' ticks are gone; named
      // messages leave the others' ticks. The open message closes when it went, or for the ticked rows.
      const listAfter = (moved: Email[], notFound: string[]): Partial<EmailStore> => {
        if (!isShown()) return {};
        const left = messagesMatcher(moved);
        const gone = new Set(moved.map(emailKeyFor));
        const { emails, selectedEmail: open, selectedEmailKeys: ticks } = get();
        return {
          emails: emails.filter(e => !left(e)),
          selectedEmailKeys: named ? new Set([...ticks].filter(key => !gone.has(key))) : new Set(notFound),
          ...(!named || (open && left(open)) ? { selectedEmail: null } : {}),
        };
      };

      setHere({ ...loading(true), ...(isShown() ? { error: null } : {}) });
      try {
        // The selection is keyed by owning account; JMAP takes the bare ids of
        // exactly those emails, never the keys and never a lookup by id (which
        // is what let a namesake in another account ride along). In a list that
        // mixes accounts a selected row found nowhere is left alone and
        // reported (resolveSelectionRows).
        const selectedEmails = rows;
        const notFound = isAggregateListView(from) ? unknown : [];
        if (selectedEmails.length === 0) {
          if (notFound.length > 0) {
            setHere({ ...failed(NOT_IN_LIST), ...loading(false) });
            return false;
          }
          setHere({ ...(isShown() && !named ? { selectedEmailKeys: new Set<string>() } : {}), ...loading(false) });
          return true;
        }

        const currentMailbox = mailboxes.find(m => m.id === selectedMailbox);
        const alsoMarkRead = useSettingsStore.getState().deleteAction === 'trash-and-read';
        // So Restore can put them back where they were (lib/trash-origin.ts).
        rememberTrashOrigins(from, selectedEmails, mailboxes);
        // By login and owning JMAP account (groupBySource). Undecorated emails
        // viewed in a shared/group folder directly (non-unified) are reached
        // through the active client but must carry the owner accountId, or the
        // move silently no-ops on the user's own account (resolveViewAccountId).
        const viewAccountId = currentMailbox?.isShared ? currentMailbox.accountId : undefined;
        const { deletedIds, movedKeys, failedAccounts, refusal } = await moveSelectionToTrash(from, client, groupForWrite(from, selectedEmails), mailboxes, viewAccountId, alsoMarkRead);
        const intoTrash = (mailbox: Mailbox, group: Email[]) =>
          movedCounts(group, e => movedKeys.get(emailKeyFor(e)), e => !alsoMarkRead && !e.keywords?.[KEYWORD_SEEN], undefined, knownMessages(isShown() ? get() : from()))(mailbox);

        if (failedAccounts > 0 && movedKeys.size === 0) {
          // Nothing moved - bail out so the UI doesn't drop the emails from view.
          throw new Error('Trash mailbox not found - cannot move emails to trash');
        }

        // Only remove successfully moved emails from local state.
        if (movedKeys.size < selectedEmails.length) {
          const deletedEmails = selectedEmails.filter(e => movedKeys.has(emailKeyFor(e)));
          setHere({
            ...applyBatchMailboxCounterUpdate(get(), deletedEmails, intoTrash),
            ...listAfter(deletedEmails, notFound),
            ...loading(false),
            // The server's reason when it refused some; otherwise an account had no Trash.
            ...failed(refusal ?? TRASH_MISSING),
          });
          void emailHooks.onAfterEmailDelete.emit({ emailIds: [...deletedIds], permanent: false });
          noteDraftsDeleted({ ids: [...deletedIds] });
          return false;
        }

        // Update mailbox counters per the email's own account list (#281). The
        // selection's rows include the members of expanded threads.
        setHere({
          ...applyBatchMailboxCounterUpdate(get(), selectedEmails, intoTrash),
          ...listAfter(selectedEmails, notFound),
          ...loading(false),
          ...(notFound.length > 0 ? failed(NOT_IN_LIST) : {}),
        });
        if (deletedIds.size > 0) {
          void emailHooks.onAfterEmailDelete.emit({ emailIds: [...deletedIds], permanent: false });
          noteDraftsDeleted({ ids: [...deletedIds] });
        }
      } catch (error) {
        setHere({ ...failed(error instanceof Error ? error.message : "Failed to delete emails"), ...loading(false) });
        return false;
      }
      return true;
  }

  return {
    deleteEmail: async (client, emailId, forceDelete, emailKey, source, view, askedForGood): Promise<boolean> => {
      // The answer is about this login: after an account switch it touches nothing.
      const setHere = setForThisLogin(set);
      try {
        const browsed = get().viewingAccountId;
        const target = source ? await sourceDeleteTarget(get, source, emailId) : listDeleteTarget(client, emailId, emailKey, get);
        if (!target) return false;
        const { email, mailboxes, accountId, client: effectiveClient } = target;
        const isUnread = !email.keywords?.[KEYWORD_SEEN];
        const { deleteAction, permanentlyDeleteJunk } = useSettingsStore.getState();
        // A listed row: destroyed only when it is itself in Trash (or Junk, as
        // the user chose), whatever the list shows (deleteDestroys), and the
        // caller's question said so (`forceDelete`): one that reached the
        // Trash while a "moves to the Trash" question was open stays. A message
        // read outside the list: when its caller asks for a destroy
        // (`forceDelete`, in Trash), or in Junk with the setting on, and then
        // only when the message is in nothing else (deleteDestroysIn). A
        // destroy is never asked for here without a question.
        const listed = !!target.row && !source;
        const asked = forceDelete === false
          ? false
          : !!forceDelete || (target.currentMailbox?.role === 'junk' && permanentlyDeleteJunk)
            || !(deleteAction === 'trash' || deleteAction === 'trash-and-read');
        // Asked to delete for good (Shift+Delete), it is destroyed wherever it is.
        const permanent = forceDelete === 'anywhere' || !!askedForGood || (listed
          ? !!forceDelete && deleteDestroys(get, target.row!, client)
          : asked && deleteDestroysIn(email, mailboxes));
        if (emailHooks.onBeforeEmailDelete.size > 0
          && !(await emailHooks.onBeforeEmailDelete.intercept({ emailIds: [emailId], permanent }))) {
          return false;
        }

        // In the Trash or Junk on screen and in another folder too: out of
        // the folder on screen only (folderToLeave). Read outside the list,
        // among its account's folders.
        const leave = permanent ? undefined : listed
          ? folderToLeaveOnDelete(get, target.row!, client, view)
          : folderToLeave(email, mailboxes, view ?? currentLeaveView(get), () => false);
        if (leave) {
          await effectiveClient.removeEmailsFromMailbox([emailId], jmapIdOf(leave), accountId);
          setHere((state) => {
            const matches = target.matcherFor ? target.matcherFor(state) : target.isTarget;
            // With a source (Pro tab, conversation message menu), `target.email` carries
            // the message's fresh mailboxIds and login even when the list does not hold it (#2174).
            const counted = source ? target.email : target.row;
            const counterPatch = counted
              ? (() => {
                  const adjust = (mb: Mailbox) => (
                    mb.id === leave.id || (!!leave.originalId && mb.originalId === leave.originalId && mb.accountId === leave.accountId)
                      ? countOut(mb, [counted], knownMessages(state).filter(e => !matches(e)))
                      : mb
                  );
                  return counted.sourceClientAccountId
                    ? applyMailboxCounterUpdate(state, counted, adjust)
                    : patchViewedFolders(state, browsed, adjust);
                })()
              : {};
            // Asked in another folder than the one shown by now: it is still in this one.
            const isElsewhere = !!view && view.selectedMailbox !== currentLeaveView(get, state).selectedMailbox;
            return { ...(isElsewhere ? {} : withoutRows(state, matches)), ...counterPatch };
          });
          void emailHooks.onAfterEmailDelete.emit({ emailIds: [emailId], permanent: false });
          noteDraftsDeleted({ ids: [emailId] });
          return true;
        }

        if (!permanent) {
          const trashMailbox = findTrashMailbox(mailboxes, { accountId });
          // No trash folder found in this account: surface the failure rather
          // than silently destroying the email - the user asked to move it to
          // trash, not to permanently delete it.
          if (!trashMailbox) throw new TrashMailboxNotFoundError();
          const alsoMarkRead = deleteAction === 'trash-and-read' && isUnread;
          // So Restore can put it back where it was (lib/trash-origin.ts).
          rememberTrashOrigins(get, [email], mailboxes);
          await effectiveClient.moveToTrash(emailId, jmapIdOf(trashMailbox), accountId, alsoMarkRead);
          // After marking read in the same request, the email arrives in trash as read.
          setHere((state) => deletedRowPatch(state, target, trashMailbox.id, isUnread && !alsoMarkRead, isUnread));
          void emailHooks.onAfterEmailDelete.emit({ emailIds: [emailId], permanent: false });
          noteDraftsDeleted({ ids: [emailId] });
          return true;
        }

        // Permanent delete - in the email's own account, like the batch path. Except for
        // Shift+Delete, which means wherever it is, the server says first whether it is still
        // where the user was asked about it.
        const place = forceDelete === 'anywhere' ? undefined : await effectiveClient.getEmailPlace(emailId, folderIdsOf(email), accountId);
        if (place && !stillDestroysWhereAsked(email, place, accountId)) {
          const mailboxIds = mailboxIdsOf(place);
          setHere((state) => {
            const matches = target.matcherFor ? target.matcherFor(state) : target.isTarget;
            return withFolders(state, (email) => (matches(email) ? mailboxIds : undefined));
          });
          // The folder itself can have changed, and the list is behind.
          void refreshOnScreen(get, [effectiveClient]);
          throw new MessageMovedError(mailboxIds);
        }
        // Null: it is gone already. Otherwise nothing comes between the answer and the destroy.
        const destroyed = place === null ? Promise.resolve() : effectiveClient.deleteEmail(emailId, accountId);
        destroyed.catch(() => {});
        await askedForGood?.leave?.();
        await destroyed;
        setHere((state) => (place === null
          ? withoutRows(state, target.matcherFor ? target.matcherFor(state) : target.isTarget)
          : deletedRowPatch(state, target, null, false, isUnread)));
        void emailHooks.onAfterEmailDelete.emit({ emailIds: [emailId], permanent: true });
        noteDraftsDeleted({ ids: [emailId] });
      } catch (error) {
        if (!(error instanceof MessageMovedError)) {
          setHere({ error: error instanceof Error ? error.message : "Failed to delete email" });
        }
        throw error;
      }
      return true;
    },

    // What a delete does is decided per message (deleteDestroys): those in
    // their own Trash (or Junk, as the user chose) are destroyed, every other
    // one goes to the Trash, whatever folder the list shows. `keys` names the
    // messages (a conversation row's); without it the ticked rows go. Named
    // messages leave the ticks of other rows alone.
    //
    // The destroy goes first. When it fails or a plugin stops it, nothing
    // else moves: the user is told what happened to the destroy, and nothing
    // went to the Trash unasked. A message in the Trash or Junk on screen
    // and in another folder too is taken out of that folder (folderToLeaveOnDelete).
    // One the question said is destroyed is destroyed where the question found
    // it, or stays (stillThere): it never goes to the Trash instead.
    batchDelete: async (client, named, said, anywhere = false): Promise<boolean> => {
      const { selectedEmailKeys } = get();
      // The ticks as the conversation rule lets Delete take them.
      const keys = named ?? ruleKeys(get, client, 'delete');
      const selection = keys ?? selectedEmailKeys;
      if (selection.size === 0) return true;
      const { rows, unknown } = resolveSelectionRows(get, selection);
      // The list of the yes, until the last request is out.
      const asked = get();
      const from: StoreGet = () => asked;
      const isShown = captureListPlace(get);
      // A message the question said goes to the Trash isn't destroyed, even
      // when it reached the Trash meanwhile (moved there on another device).
      const forever = said ?? foreverDelete(rows.filter(e => anywhere || deleteDestroys(get, e, client)));
      const destroyKeys = new Set(rows.map(emailKeyFor).filter(key => forever.asked.has(key)));
      const view = currentLeaveView(get);
      const leaving = rows.flatMap((row) => {
        if (destroyKeys.has(emailKeyFor(row))) return [];
        const folder = folderToLeaveOnDelete(get, row, client, view);
        return folder ? [{ row, folder }] : [];
      });
      const leaveKeys = new Set(leaving.map(l => emailKeyFor(l.row)));
      // Capture permanent-delete routing snapshot before plugin approval can
      // yield to navigation, then ask plugins once for the entire batch (#2177).
      const destroyPlan = destroyKeys.size > 0 ? capturePermanentDeletePlan(get, client, destroyKeys, forever, anywhere) : undefined;
      if (rows.length > 0 && emailHooks.onBeforeEmailDelete.size > 0) {
        const allIds = [...new Set(rows.map(e => e.id))];
        if (!(await emailHooks.onBeforeEmailDelete.intercept({ emailIds: allIds, permanent: destroyKeys.size > 0 }))) {
          return false;
        }
      }
      try {
        if (destroyPlan && !(await permanentlyDeleteSelection(get, set, destroyPlan))) return false;
        // The others' ticks go one by one when some stayed: those stay ticked.
        const keepsTicks = !!keys || forever.moved.length > 0;
        if (leaving.length > 0 && !(await takeOutOfFolder(client, leaving, keepsTicks, true, from, isShown, forever))) return false;
        const toTrash = rows.filter((row) => !destroyKeys.has(emailKeyFor(row)) && !leaveKeys.has(emailKeyFor(row)));
        if (toTrash.length === 0 && unknown.length === 0) return true;
        return await moveRowsToTrash(client, toTrash, unknown, keepsTicks, from, isShown, forever);
      } finally {
        // The folder itself can have changed, and the list is behind.
        if (forever.moved.length > 0) void refreshOnScreen(get, destroyPlan!.groups.filter(group => group.moved.size > 0).map(group => group.client));
      }
    },
  };
}
