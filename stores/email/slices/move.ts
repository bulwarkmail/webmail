import { KEYWORD_SEEN } from "@/lib/jmap/patch-pointer";
import { captureEmailListView, setForThisLogin } from "@/stores/email/list-requests";
import type { Email, Mailbox } from "@/lib/jmap/types";
import type { IJMAPClient } from "@/lib/jmap/client-interface";
import { allowEmailMove, emitEmailMove } from "@/lib/plugin-mail-hooks";
import { mayShareOrigin } from "@/lib/jmap/core/origin";
import { actionKeyFor } from "@/lib/mail-origin";
import { emailKeyFor, threadKeyFor } from "@/lib/thread-utils";
import { jmapIdOf } from "@/lib/unified-mailbox";
import { useAuthStore } from "@/stores/auth-store";
import { applyBatchMailboxCounterUpdate, arrivalCounts, countOut, knownMessages, patchViewedFolders, shiftCounts } from "@/stores/email/counters";
import { canRemoveFromFolder, moveRowsToMailbox, moveSourceMailboxId, movedEmailState, otherAccountFolder, removalFolder, resolveMoveDestination } from "@/stores/email/moves";
import { refreshListOnScreen } from "@/stores/email/reload-list";
import { receiptPoint, restoreBatchesFor } from "@/stores/email/restore-points";
import type { SourceActionContext} from "@/stores/email/routing";
import { ruleKeys } from "@/stores/email/row-where";
import { loginOf } from "@/stores/email/scheduled";
import { MoveFolderUnavailableError, accountFolders, inAccountFolder, isAggregateListView, isNamedBy, listRowSource, mailboxesInView, moveFoldersFor, resolveActionClient, resolveDestLocalAccountId, resolveEmailActionContext, resolveSourceActionContext, resolveViewAccountId, sourceActionFolders, isInAccountOf, messageRef, sourceElsewhere, withOwnSource, readSource, loginClient } from "@/stores/email/routing";
import { dropFromSelection, listedOrOpen, messageMatcher, messagesMatcher, nextSelectedAfterRemoval, singleEmailMatcher } from "@/stores/email/row-patches";
import { NOT_IN_LIST, batchFailureMessage, notFoundFailures, resolveSelectionRows } from "@/stores/email/source-batches";
import type { BatchActionTarget, CrossAccountMoveReceipt, EmailRestoreBatch, EmailRestorePoint, EmailStore, StoreGet, StoreSet } from "@/stores/email/types";
import { errorMessage } from "@/lib/error-message";
import { settleInPool } from "@/lib/settle-in-pool";

/** A move or copy of messages into another account (crossAccountMoveEmails). */
interface AccountTransfer {
  destAccountId: string;
  destClient: IJMAPClient;
  destMailboxId: string;
  destJmapAccountId: string | undefined;
  sourceJmapAccountId: string | undefined;
  keepOriginal: boolean;
  receipts: CrossAccountMoveReceipt[] | undefined;
}

/** What a transfer did to the messages of each source. */
interface TransferOutcome {
  movedIds: string[];
  /** `<login>|<JMAP account>#<id>` of each message moved. */
  movedRows: Set<string>;
  failures: Array<{ emailId: string; error: string }>;
}

/**
 * Moves or copies one message into the destination; resolves with its id
 * there. Delegated/shared folders: one client reaches both accounts, so a
 * server-side Email/copy moves the message. A client can't stage a blob in a
 * *delegated* account (blobNotFound), so the blob copy+import path is only
 * valid across separate login clients/servers.
 */
async function transferEmail(transfer: AccountTransfer, sourceClient: IJMAPClient, emailId: string): Promise<string> {
  const { destClient, destMailboxId, destJmapAccountId, sourceJmapAccountId, keepOriginal } = transfer;
  if (sourceClient === destClient) {
    return sourceClient.copyEmailAcrossAccounts(
      emailId,
      sourceJmapAccountId ?? sourceClient.getAccountId(),
      destJmapAccountId ?? destClient.getAccountId(),
      destMailboxId,
      keepOriginal ? { keepOriginal } : undefined,
    );
  }
  // Separate clients (cross-server multi-account): the email, its
  // blob, and the destroy all live in the owner's JMAP account, not
  // the source client's primary one.
  const full = await sourceClient.getEmail(emailId, sourceJmapAccountId);
  if (!full?.blobId) {
    throw new Error('Source email has no raw blob to copy');
  }
  const blob = await sourceClient.fetchBlob(full.blobId, undefined, undefined, sourceJmapAccountId);
  // Every keyword, the server's attachment ones included (see
  // lib/jmap/server-keywords.ts).
  const keywords: Record<string, boolean> = { ...(full.keywords ?? {}) };
  // The original date, or the copy sorts as today's mail.
  const copyId = await destClient.importRawEmail(blob, { [destMailboxId]: true }, keywords, destJmapAccountId, full.receivedAt);
  if (!keepOriginal) await sourceClient.deleteEmail(emailId, sourceJmapAccountId);
  return copyId;
}

/**
 * Messages transferred at a time. Each transfer is a few requests someone
 * waits for, one after the other; sent for a whole selection at once, they
 * queued for the server's few slots past their deadlines, and a selection of
 * 1,000 at a limit of 4 lost its tail as not sent.
 */
const TRANSFERS_AT_A_TIME = 4;

/**
 * Transfers the messages of one source login, a few at a time
 * (TRANSFERS_AT_A_TIME). JMAP has no atomic cross-account move, so a crash
 * mid-flight could leave a duplicate; the delete on success keeps the source
 * clean in the happy path.
 */
async function transferFromSource(transfer: AccountTransfer, sourceAccountId: string, emailIds: string[], outcome: TransferOutcome): Promise<void> {
  const { destAccountId, destClient, destJmapAccountId, sourceJmapAccountId, receipts } = transfer;
  const sourceClient = useAuthStore.getState().getClientForAccount(sourceAccountId);
  if (!sourceClient) {
    for (const emailId of emailIds) {
      outcome.failures.push({ emailId, error: 'Source account not connected' });
    }
    return;
  }
  const results = await settleInPool(emailIds, TRANSFERS_AT_A_TIME, async (emailId) => {
    const destEmailId = await transferEmail(transfer, sourceClient, emailId);
    receipts?.push({
      sourceLogin: sourceAccountId,
      sourceJmapAccountId: sourceJmapAccountId ?? sourceClient.getAccountId(),
      sourceEmailId: emailId,
      destLogin: destAccountId,
      destJmapAccountId: destJmapAccountId ?? destClient.getAccountId(),
      destEmailId,
    });
    return emailId;
  });
  const sourceAccount = sourceJmapAccountId ?? sourceClient.getAccountId();
  results.forEach((result, i) => {
    const emailId = emailIds[i];
    if (result.status === 'fulfilled') {
      outcome.movedIds.push(emailId);
      outcome.movedRows.add(`${sourceAccountId}|${sourceAccount ?? ''}#${emailId}`);
    } else {
      const err = result.reason;
      outcome.failures.push({
        emailId,
        error: errorMessage(err),
      });
    }
  });
}

/**
 * The list without the moved messages and their stale selection: the rows of
 * the login and account each left, not every row with its id, which can be
 * another account's message. Counter accuracy comes from the mailbox refresh.
 */
function withoutTransferredRows(state: EmailStore, movedRows: Set<string>): Partial<EmailStore> {
  const sourceOf = listRowSource(state);
  const moved = (e: Email) => {
    const { login, account } = sourceOf(e);
    return movedRows.has(`${login ?? ''}|${account ?? ''}#${e.id}`);
  };
  const selectedEmailKeys = new Set(state.selectedEmailKeys);
  for (const e of state.emails) if (moved(e)) selectedEmailKeys.delete(emailKeyFor(e));
  return {
    emails: state.emails.filter((e) => !moved(e)),
    selectedEmail: state.selectedEmail && moved(state.selectedEmail) ? null : state.selectedEmail,
    selectedEmailKeys,
    isLoading: false,
  };
}

/**
 * Re-reads the folder lists and counters of every login a transfer touched,
 * in the background so the move feels instant: the counters catch up.
 */
export function refreshTouchedLogins(logins: Iterable<string>, get: StoreGet): void {
  const activeAccountId = useAuthStore.getState().activeAccountId;
  for (const login of new Set(logins)) {
    const c = useAuthStore.getState().getClientForAccount(login);
    if (!c) continue;
    if (login === activeAccountId) {
      void get().fetchMailboxes(c);
    } else {
      void get().fetchAccountMailboxes(c, login);
    }
  }
}

/**
 * After an action through `acted`: reads the list on screen again (refreshListOnScreen),
 * its login's folders while that login is still on screen, and the folder counts of the
 * other logins among `acted`.
 */
export async function refreshOnScreen(get: StoreGet, acted: Iterable<IJMAPClient | undefined>): Promise<void> {
  const before = useAuthStore.getState().client;
  await refreshListOnScreen(get);
  const auth = useAuthStore.getState();
  // A login switched to meanwhile has read its own folders.
  const read = auth.client === before ? before : null;
  if (read) void get().fetchMailboxes(read);
  const clients = new Set(acted);
  refreshTouchedLogins([...auth.getAllConnectedClients()].filter(([, client]) => client !== read && clients.has(client)).map(([login]) => login), get);
}

/** The error a transfer with failures reports: the one reason, or how many failed and the first reason. */
function transferError(failures: TransferOutcome['failures'], keepOriginal: boolean): Error {
  const first = failures[0];
  const verb = keepOriginal ? 'copy' : 'move';
  return new Error(
    failures.length === 1
      ? `Failed to ${verb} email: ${first.error}`
      : `Failed to ${verb} ${failures.length} email(s); first error: ${first.error}`,
  );
}

/**
 * The members of `email`'s conversation that move with it: only those in the
 * folder the message is picked from, as the server reads them now (the
 * conversation's other messages, a reply in Sent or a draft, stay), with what
 * Undo puts back for each. Without a known source folder only the picked
 * message moves.
 */
async function threadMembersInSource(get: StoreGet, client: IJMAPClient, email: Email, emailId: string, mailboxes: Mailbox[], accountId: string | undefined): Promise<{ sourceId: string | null; threadEmailIds: string[]; restorePoints: EmailRestorePoint[] }> {
  const thread = await client.getThread(email.threadId, accountId);
  const memberIds = thread?.emailIds?.length ? thread.emailIds : [emailId];
  const sourceId = moveSourceMailboxId(get, [email], mailboxes);
  const source = sourceId ? mailboxes.find(mb => mb.id === sourceId) : undefined;
  const sourceJmapId = source ? (jmapIdOf(source)) : null;
  if (!sourceJmapId || memberIds.length <= 1) return { sourceId, threadEmailIds: [emailId], restorePoints: [] };
  const members = await client.getEmailFields(memberIds, ['id', 'mailboxIds', 'keywords'], accountId);
  const inSource = members.filter(m => (m.mailboxIds as Record<string, boolean> | undefined)?.[sourceJmapId]);
  return {
    sourceId,
    threadEmailIds: [...new Set([emailId, ...inSource.map(m => m.id as string)])],
    restorePoints: inSource.map(m => ({
      id: m.id as string,
      mailboxIds: { ...(m.mailboxIds as Record<string, boolean>) },
      seen: !!(m.keywords as Record<string, boolean> | undefined)?.[KEYWORD_SEEN],
    })),
  };
}

/** The list without a moved conversation's rows (`removedKeys`): out of the selection, the viewer moved on, the conversation folded. */
function withoutMovedThread(state: EmailStore, removedKeys: Set<string>, email: Email): Partial<EmailStore> {
  const threadKey = threadKeyFor(email);
  const isRemoved = (e: Email) => removedKeys.has(emailKeyFor(e)) && mayShareOrigin(email, e);
  // Another list is open by now.
  if (!state.emails.some(isRemoved) && !(state.selectedEmail && isRemoved(state.selectedEmail))) return {};
  const expandedThreadIds = new Set(state.expandedThreadIds);
  expandedThreadIds.delete(threadKey);
  const threadEmailsCache = new Map(state.threadEmailsCache);
  threadEmailsCache.delete(threadKey);
  return {
    emails: state.emails.filter(e => !isRemoved(e)),
    selectedEmail: nextSelectedAfterRemoval(state, isRemoved),
    selectedEmailKeys: new Set(Array.from(state.selectedEmailKeys).filter(key => !removedKeys.has(key))),
    expandedThreadIds,
    threadEmailsCache,
  };
}

/** What Undo of a conversation move puts back: the moved members, and the picked message as its row says. */
function movedThreadRestore(get: StoreGet, email: Email, client: IJMAPClient, effectiveClient: IJMAPClient, accountId: string | undefined, restorePoints: EmailRestorePoint[]): EmailRestoreBatch {
  const picked = restoreBatchesFor(get, [email], client)[0]?.points ?? [];
  const points = [...restorePoints, ...picked.filter(p => !restorePoints.some(r => r.id === p.id))];
  const messages = Object.fromEntries(points.map(p => [p.id, {
    key: emailKeyFor({ id: p.id, sourceClientAccountId: email.sourceClientAccountId, sourceAccountId: email.sourceAccountId }),
    subject: p.id === email.id ? email.subject : undefined,
  }]));
  return { client: effectiveClient, accountId, points, messages };
}

/**
 * Moves a selection of an aggregate view. Only messages in the folder's own
 * login and account change folders in place; the others are moved across
 * accounts (moveSourceBatches). What could not be moved stays listed and
 * selected, and so does a selected row found neither listed nor in an
 * expanded thread (`unknown`, resolveSelectionRows). The folder is one of the
 * selection's own login (moveFoldersFor): a selection of several logins moves
 * nothing. Resolves with the ids not moved and the error to show.
 */
async function moveAggregateSelection(get: StoreGet, client: IJMAPClient, rows: Email[], unknown: string[], toMailboxId: string, receipts?: CrossAccountMoveReceipt[]): Promise<{ notMoved: Set<string>; error: string | null }> {
  const offered = moveFoldersFor(get, rows);
  if (offered.unavailable || !offered.mailboxes.some((mb) => mb.id === toMailboxId)) {
    throw new MoveFolderUnavailableError(offered.unavailable ?? 'not_connected');
  }
  const failures = await moveRowsToMailbox(get, rows, resolveMoveDestination(get, client, toMailboxId, offered.login), client, receipts);
  const notMoved = new Set<string>();
  for (const failure of failures) failure.ids.forEach(id => notMoved.add(id));
  failures.push(...notFoundFailures(unknown));
  return { notMoved, error: failures.length > 0 ? batchFailureMessage(failures, 'move') : null };
}

/**
 * The move request of a folder view, or of messages a caller names
 * (`target`): those need not be loaded, so the list's source stamps cannot
 * route them; the caller names the account and the destination's JMAP id.
 * Otherwise to the viewed shared or group account (if any), through the
 * active client, with the destination's bare owner id (`originalId`), as
 * shared folders use namespaced store ids.
 */
function folderMove(get: StoreGet, client: IJMAPClient, target: BatchActionTarget | undefined, rows: Email[], emailIds: string[], toMailboxId: string): () => Promise<void> {
  if (target) return () => target.client.batchMoveEmails(emailIds, toMailboxId, target.accountId);
  // Rows of the folder left, which the next one hasn't replaced yet: the destination isn't theirs.
  if (rows.some((row) => sourceElsewhere(get(), row))) throw new Error(NOT_IN_LIST);
  const viewAccountId = resolveViewAccountId(get);
  const destMailbox = mailboxesInView(get()).find(mb => mb.id === toMailboxId);
  // Another login browsed: the folder is one of its own, or the move is
  // refused (its list not loaded); the bare id names another folder.
  if (!destMailbox && get().viewingAccountId) throw new MoveFolderUnavailableError('not_connected');
  const jmapDestId = destMailbox?.originalId || toMailboxId;
  const actionClient = resolveActionClient(get, client);
  return () => actionClient.batchMoveEmails(emailIds, jmapDestId, viewAccountId);
}

/** The login and JMAP account (undefined: the login's own) a message is copied from: its own, or the open folder's for one that doesn't say. */
function copySource(state: EmailStore, email: Email | undefined): { login: string | null | undefined; accountId: string | undefined } {
  if (email?.sourceClientAccountId && email.sourceAccountId) return { login: email.sourceClientAccountId, accountId: email.sourceAccountId };
  const from = email && readSource(email, state.viewingAccountId);
  if (from) return { login: from.localAccountId, accountId: from.accountId };
  const folder = mailboxesInView(state).find((mb) => mb.id === state.selectedMailbox);
  return { login: state.viewingAccountId ?? useAuthStore.getState().activeAccountId, accountId: folder?.isShared ? folder.accountId : undefined };
}

export function createMoveSlice(set: StoreSet, get: StoreGet): Pick<EmailStore, 'moveToMailboxCrossAware' | 'moveToMailbox' | 'moveEmailsToMailbox' | 'removeFromMailbox' | 'crossAccountMoveEmails' | 'copyEmailsToAccount' | 'copyToFolder' | 'moveThreadToMailbox' | 'restoreEmails' | 'undoMove' | 'batchMoveToMailbox'> {
  return {
    moveToMailboxCrossAware: async (client, emailId, destinationMailboxId, emailKey, receipts, held): Promise<boolean> => {
      const isTarget = singleEmailMatcher(emailId, emailKey);
      const state = get();
      const email = held?.email ?? listedOrOpen(state, isTarget);
      if (!email) return false;

      // The Move pickers offer the folders of the message's own login
      // (moveFoldersFor), and the folder is looked up there and nowhere else:
      // the same id names another folder in any other login's list.
      const offered = moveFoldersFor(get, [email], state);
      if (offered.unavailable) throw new MoveFolderUnavailableError(offered.unavailable);
      if (!offered.mailboxes.some((mb) => mb.id === destinationMailboxId)) throw new MoveFolderUnavailableError('not_connected');

      // A list that mixes accounts, or a message not of the list on screen: it
      // may be in any account of its login (moveSourceBatches moves it in
      // place or across accounts).
      if ((isAggregateListView(get) || !state.emails.includes(email)) && email.sourceAccountId) {
        const hookMailboxes = mailboxesInView(get());
        const move = { emailIds: [email.id], fromMailboxId: moveSourceMailboxId(get, [email], hookMailboxes), toMailboxId: destinationMailboxId };
        if (!(await allowEmailMove(move, hookMailboxes))) return false;
        const failures = await moveRowsToMailbox(get, [email], resolveMoveDestination(get, client, destinationMailboxId, offered.login), client, receipts);
        if (failures.length > 0) throw failures[0].error;
        emitEmailMove(move, hookMailboxes);
        return true;
      }

      // The folder lists only: the move itself goes through a login's client
      // (moveToMailbox, crossAccountMoveEmails), which refuses a login without one.
      const mailboxes = offered.mailboxes;
      const find = (id: string) => mailboxes.find((mb) => mb.id === id);
      const destMailbox = find(destinationMailboxId);
      // The login and account the message is in (listRowSource).
      const { login: listLogin, account: listAccount } = listRowSource(state)(email);
      const destListedBy = offered.login ?? listLogin ?? null;
      // A context-menu move acts on the visible list, so the source folder is the
      // one currently open. A message that isn't in it says itself where it is.
      const inOpenFolder = !held && !sourceElsewhere(state, email);
      const sourceMailbox = inOpenFolder ? find(state.selectedMailbox ?? '')
        : mailboxes.find((mb) => isInAccountOf(state, email, mb) && inAccountFolder(email, mb));

      // Cross-account when the two folders live in different JMAP accounts (both
      // own and shared mailboxes carry accountId, so this catches own↔shared too).
      const fromAccount = sourceMailbox?.accountId ?? listAccount;
      const isCrossAccount =
        !!destMailbox &&
        !!fromAccount &&
        !!destMailbox.accountId &&
        fromAccount !== destMailbox.accountId;

      if (!isCrossAccount) {
        return await get().moveToMailbox(client, emailId, destinationMailboxId, emailKey, ...(held ? [held] : []));
      }

      const destAccountId = resolveDestLocalAccountId(destMailbox!, destListedBy);
      const sourceAccountId = listLogin;
      if (!destAccountId || !sourceAccountId) {
        // Can't resolve the local endpoints — fall back rather than drop the mail.
        return await get().moveToMailbox(client, emailId, destinationMailboxId, emailKey, ...(held ? [held] : []));
      }

      // JMAP has no cross-account move: copy the raw message into the destination
      // account's mailbox, then delete the original (crossAccountMoveEmails). The
      // *Jmap* overrides target the owner account when a shared folder is reached
      // through another user's client.
      return await get().crossAccountMoveEmails(
        new Map([[sourceAccountId, [emailId]]]),
        destAccountId,
        jmapIdOf(destMailbox!),
        destMailbox!.isShared ? destMailbox!.accountId : undefined,
        (sourceMailbox ? sourceMailbox.isShared : fromAccount !== loginClient(sourceAccountId)?.getAccountId()) ? fromAccount : undefined,
        ...(receipts ? [{ receipts }] : []),
      );
    },

    moveToMailbox: async (client, emailId, destinationMailboxId, emailKey, source): Promise<boolean> => {
      // The answer is about this login: after an account switch it touches nothing.
      const setHere = setForThisLogin(set);
      try {
        let isTarget = singleEmailMatcher(emailId, emailKey);
        let row: Email | undefined;
        let actionClient: IJMAPClient;
        let mailboxes: Mailbox[];
        let accountId: string | undefined;
        let fromMailboxId: string | null;
        let matcherFor: SourceActionContext['matcherFor'] | null = null;
        if (source) {
          // Read outside the list: its own login and account, whatever is
          // listed, and a destination among that account's folders only.
          const context = resolveSourceActionContext(get, source, emailId);
          ({ isTarget, row, client: actionClient, accountId, matcherFor } = context);
          mailboxes = await sourceActionFolders(context);
          if (!mailboxes.some(mb => mb.id === destinationMailboxId)) {
            throw new Error('The folder is not in this message\'s account');
          }
          const message = source.email ?? row;
          fromMailboxId = mailboxes.find(mb => inAccountFolder(message, mb))?.id ?? null;
        } else {
          row = listedOrOpen(get(), isTarget);
          if (!row) return false;
          isTarget = messageMatcher(row);
          // In unified view route to the email's own account (client + that
          // account's mailbox list, where the destination id lives); otherwise the
          // active/viewing context. (#281)
          ({ client: actionClient, mailboxes, accountId } = resolveEmailActionContext(get, row, client));
          fromMailboxId = moveSourceMailboxId(get, [row], mailboxes);
        }

        const destMailbox = mailboxes.find(mb => mb.id === destinationMailboxId);
        const jmapDestId = destMailbox?.originalId || destinationMailboxId;

        const move = { emailIds: [emailId], fromMailboxId, toMailboxId: destinationMailboxId };
        if (!(await allowEmailMove(move, mailboxes))) return false;

        await actionClient.moveEmail(emailId, jmapDestId, accountId);

        if (matcherFor) {
          // The row that is the message in the list as it is now, if any.
          const sameMessage = matcherFor;
          setHere((state) => {
            const target = sameMessage(state);
            const current = state.emails.find(target);
            return current ? movedEmailState(state, current, destinationMailboxId, target) : {};
          });
        } else if (row) {
          const listedRow = row;
          setHere((state) => movedEmailState(state, listedRow, destinationMailboxId, isTarget));
        }
        emitEmailMove(move, mailboxes);
      } catch (error) {
        setHere({
          error: error instanceof Error ? error.message : "Failed to move email"
        });
        throw error;
      }
      return true;
    },

    moveEmailsToMailbox: async (client, emailIds, destinationMailboxId, destLocalAccountId, rows, receipts): Promise<boolean> => {
      // The answer is about this login: after an account switch it touches nothing.
      const setHere = setForThisLogin(set);
      if (emailIds.length === 0) return true;
      const idSet = new Set(emailIds);
      // The rows a drag names. Another folder can be open by the drop: a row that isn't of
      // it says its own login and account, and goes by them.
      const named = rows?.filter(e => idSet.has(e.id)).map(row => withOwnSource(get(), row)) ?? [];

      if (isAggregateListView(get) || isAggregateListView(get, named)) {
        // Emails may span logins and accounts: each group changes folders in
        // place only in the folder's own account (moveSourceBatches). Rows
        // that could not be moved stay. The rows a drag names, not every listed
        // row with one of their ids: another account's message can share it.
        const moving = named.length ? named : get().emails.filter(e => idSet.has(e.id));
        const hookMailboxes = mailboxesInView(get());
        const move = { emailIds: [...idSet], fromMailboxId: moveSourceMailboxId(get, moving, hookMailboxes), toMailboxId: destinationMailboxId };
        if (!(await allowEmailMove(move, hookMailboxes))) return false;
        const failures = await moveRowsToMailbox(
          get, moving,
          resolveMoveDestination(get, client, destinationMailboxId, destLocalAccountId),
          client,
          receipts,
        );
        const failed = new Set(failures.flatMap(f => f.ids));
        const movedIds = move.emailIds.filter(id => !failed.has(id));
        if (movedIds.length > 0) emitEmailMove({ ...move, emailIds: movedIds }, hookMailboxes);
        if (failures.length > 0) {
          const error = new Error(batchFailureMessage(failures, 'move'));
          setHere({ error: error.message });
          throw error;
        }
        return true;
      }
      // moveToMailbox acts on a listed row only; an id from elsewhere (a
      // plugin moving new mail) takes the batch path, or it was dropped.
      const key = named.length === 1 ? actionKeyFor(named[0]) : undefined;
      if (emailIds.length === 1 && get().emails.some(singleEmailMatcher(emailIds[0], key))) {
        return await get().moveToMailbox(client, emailIds[0], destinationMailboxId, ...(key ? [key] : []));
      }

      try {
        const { emails, selectedMailbox } = get();
        const mailboxes = mailboxesInView(get());
        const destMailbox = mailboxes.find(mb => mb.id === destinationMailboxId);
        const jmapDestId = destMailbox?.originalId || destinationMailboxId;
        const affected = emails.filter(e => idSet.has(e.id));
        // The rows that are those messages in the list as it is once they moved.
        const isMoved = messagesMatcher(affected);
        const move = { emailIds: [...idSet], fromMailboxId: moveSourceMailboxId(get, affected, mailboxes), toMailboxId: destinationMailboxId };
        if (affected.some((row) => sourceElsewhere(get(), row))) throw new Error(NOT_IN_LIST);
        const actionClient = resolveActionClient(get, client);
        if (!(await allowEmailMove(move, mailboxes))) return false;

        const currentMailbox = mailboxes.find(mb => mb.id === selectedMailbox);
        const accountId = currentMailbox?.isShared ? currentMailbox.accountId : undefined;
        await actionClient.batchMoveEmails(emailIds, jmapDestId, accountId);

        // Adjust counters and drop moved emails from the current view.
        setHere((state) => {
          // Decrement source folders per the email's own account list (#281).
          const known = knownMessages(state);
          const patch = applyBatchMailboxCounterUpdate(state, affected, (mb, group) => countOut(mb, group, known));
          // The destination folder (picked from the active/viewing list) gains them.
          patch.mailboxes = patch.mailboxes.map(mb => mb.id === destinationMailboxId
            ? shiftCounts(mb, arrivalCounts(affected, mb, known))
            : mb);
          return {
            emails: state.emails.filter(e => !isMoved(e)),
            selectedEmail: state.selectedEmail && isMoved(state.selectedEmail) ? null : state.selectedEmail,
            selectedEmailKeys: (() => {
              const next = new Set(state.selectedEmailKeys);
              // Keys, not ids: drop exactly the emails leaving the list.
              for (const e of state.emails) if (isMoved(e)) next.delete(emailKeyFor(e));
              return next;
            })(),
            ...patch,
          };
        });
        emitEmailMove(move, mailboxes);
      } catch (error) {
        setHere({ error: error instanceof Error ? error.message : 'Failed to move emails' });
        throw error;
      }
      return true;
    },

    removeFromMailbox: async (client, targets): Promise<boolean> => {
      // The answer is about this login: after an account switch it touches nothing.
      const setHere = setForThisLogin(set);
      // The login browsed now: the server answers after the user may have
      // browsed another login, whose folders the ids name too.
      const browsed = get().viewingAccountId;
      const folder = removalFolder(get());
      if (!folder) return false;
      // Rows are matched by key, not id: ids of different accounts can collide.
      const removable = new Map<string, Email>();
      for (const email of targets) {
        if (canRemoveFromFolder(email, folder) && isInAccountOf(get(), email, folder)) removable.set(emailKeyFor(email), email);
      }
      if (removable.size === 0) return false;

      const mailboxes = mailboxesInView(get());
      const leaving = [...removable.values()];
      // Plugins see it as a move out of the folder that lands nowhere new.
      const move = { emailIds: [...new Set(leaving.map(e => e.id))], fromMailboxId: folder.id, toMailboxId: null };
      const actionClient = resolveActionClient(get, client);
      if (!(await allowEmailMove(move, mailboxes))) return false;

      try {
        await actionClient.removeEmailsFromMailbox(
          move.emailIds,
          jmapIdOf(folder),
          folder.isShared ? folder.accountId : undefined,
        );
      } catch (error) {
        setHere({ error: error instanceof Error ? error.message : 'Failed to remove from folder' });
        throw error;
      }

      const isLeaving = (e: Email) => removable.has(emailKeyFor(e));
      const unread = leaving.filter(e => !e.keywords?.[KEYWORD_SEEN]).length;
      const withoutFolder = (e: Email): Email => {
        const mailboxIds = { ...e.mailboxIds };
        delete mailboxIds[folder.id];
        if (folder.originalId) delete mailboxIds[folder.originalId];
        return { ...e, mailboxIds };
      };

      setHere((state) => {
        // Only the open folder loses them; their other folders keep them.
        const adjust = (mb: Mailbox): Mailbox => mb.id !== folder.id ? mb : {
          ...mb,
          totalEmails: Math.max(0, mb.totalEmails - leaving.length),
          unreadEmails: Math.max(0, mb.unreadEmails - unread),
        };
        const counters = patchViewedFolders(state, browsed, adjust);

        // The open message moves on to its neighbour, as after a move.
        let selectedEmail = state.selectedEmail;
        if (selectedEmail && isLeaving(selectedEmail)) {
          const index = state.emails.findIndex(messageMatcher(selectedEmail));
          const after = state.emails.slice(index + 1).find(e => !isLeaving(e));
          const before = state.emails.slice(0, Math.max(0, index)).reverse().find(e => !isLeaving(e));
          selectedEmail = index === -1 || state.oldRows === 'loading' ? null : (removable.size === 1 ? after ?? before ?? null : null);
        }

        // Loaded thread members keep their other folders.
        let threadEmailsCache = state.threadEmailsCache;
        for (const [key, members] of state.threadEmailsCache) {
          if (!members.some(isLeaving)) continue;
          if (threadEmailsCache === state.threadEmailsCache) threadEmailsCache = new Map(state.threadEmailsCache);
          threadEmailsCache.set(key, members.map(e => (isLeaving(e) ? withoutFolder(e) : e)));
        }

        return {
          emails: state.emails.filter(e => !isLeaving(e)),
          selectedEmail,
          selectedEmailKeys: dropFromSelection(state, isLeaving),
          threadEmailsCache,
          ...counters,
        };
      });
      emitEmailMove(move, mailboxes);
      return true;
    },

    crossAccountMoveEmails: async (emailIdsBySource, destAccountId, destMailboxId, destJmapAccountId, sourceJmapAccountId, options): Promise<boolean> => {
      // The answer is about this login: after an account switch it touches nothing.
      const setHere = setForThisLogin(set);
      if (emailIdsBySource.size === 0) return true;
      const keepOriginal = options?.keepOriginal === true;
      // A copy keeps the original, so there is nothing to take back.
      const receipts = keepOriginal ? undefined : options?.receipts;
      // A copy leaves the messages where they are, so only a move asks plugins.
      const hookMailboxes = [...mailboxesInView(get()), ...(get().accountMailboxes[destAccountId] ?? [])];
      const requestedIds = [...new Set([...emailIdsBySource.values()].flat())];
      const move = keepOriginal ? null : {
        emailIds: requestedIds,
        fromMailboxId: moveSourceMailboxId(get, get().emails.filter(e => requestedIds.includes(e.id)), hookMailboxes),
        toMailboxId: destMailboxId,
      };
      if (move && !(await allowEmailMove(move, hookMailboxes))) return false;
      setHere({ isLoading: true, error: null });
      try {
        const destClient = useAuthStore.getState().getClientForAccount(destAccountId);
        if (!destClient) {
          throw new Error('Destination account is not connected');
        }
        const transfer: AccountTransfer = { destAccountId, destClient, destMailboxId, destJmapAccountId, sourceJmapAccountId, keepOriginal, receipts };
        const outcome: TransferOutcome = { movedIds: [], movedRows: new Set(), failures: [] };
        for (const [sourceAccountId, emailIds] of emailIdsBySource.entries()) {
          await transferFromSource(transfer, sourceAccountId, emailIds, outcome);
        }
        // A copy leaves the view and the selection as they are.
        if (keepOriginal) setHere({ isLoading: false });
        else setHere((state) => withoutTransferredRows(state, outcome.movedRows));
        refreshTouchedLogins(keepOriginal ? [destAccountId] : [destAccountId, ...emailIdsBySource.keys()], get);
        if (move && outcome.movedIds.length > 0) emitEmailMove({ ...move, emailIds: outcome.movedIds }, hookMailboxes);
        if (outcome.failures.length > 0) throw transferError(outcome.failures, keepOriginal);
      } catch (error) {
        setHere({
          isLoading: false,
          error:
            error instanceof Error
              ? error.message
              : 'Failed to move emails between accounts',
        });
        throw error;
      }
      return true;
    },

    copyEmailsToAccount: async (emailIds, destAccountId, destMailboxId) => {
      const state = get();
      const auth = useAuthStore.getState();
      // One group per (login, JMAP account): crossAccountMoveEmails takes a
      // single source JMAP account per call.
      const groups = new Map<string, { login: string; jmapAccountId?: string; ids: string[] }>();
      for (const entry of emailIds) {
        const id = typeof entry === 'string' ? entry : entry.id;
        const email = typeof entry !== 'string' ? entry : state.emails.find((e) => e.id === id)
          ?? (state.selectedEmail?.id === id ? state.selectedEmail : undefined);
        const { login, accountId: jmapAccountId } = copySource(state, email);
        if (!login) continue;
        const key = `${login}|${jmapAccountId ?? ''}`;
        if (!groups.has(key)) groups.set(key, { login, jmapAccountId, ids: [] });
        groups.get(key)!.ids.push(id);
      }

      // Copying a message into its own account is not a cross-account copy.
      const destPrimary = auth.getClientForAccount(destAccountId)?.getAccountId();
      for (const { login, jmapAccountId } of groups.values()) {
        if (login === destAccountId && (!jmapAccountId || jmapAccountId === destPrimary)) {
          const error = new Error('The messages are already in that account');
          set({ error: error.message });
          throw error;
        }
      }

      for (const { login, jmapAccountId, ids } of groups.values()) {
        await get().crossAccountMoveEmails(
          new Map([[login, ids]]),
          destAccountId,
          destMailboxId,
          undefined,
          jmapAccountId,
          { keepOriginal: true },
        );
      }
    },

    copyToFolder: async (emails, destinationMailboxId) => {
      // The answer is about this login: after an account switch it touches nothing.
      const setHere = setForThisLogin(set);
      if (emails.length === 0) return;
      const state = get();
      const auth = useAuthStore.getState();
      // Looked up among the folders of the messages' login only: the same id
      // names another folder in any other login's list.
      const offered = moveFoldersFor(get, emails, state);
      if (offered.unavailable) throw new MoveFolderUnavailableError(offered.unavailable);
      const dest = offered.mailboxes.find((mb) => mb.id === destinationMailboxId);
      if (!dest) throw new MoveFolderUnavailableError('not_connected');
      const destJmapId = jmapIdOf(dest);

      const added: Email[] = [];
      let addLogin: string | null = null;
      for (const email of emails) {
        const { login, accountId: sourceJmap } = copySource(state, email);
        const client = login ? auth.getClientForAccount(login) ?? (login === auth.activeAccountId ? auth.client : null) : null;
        if (!login || !client) throw new MoveFolderUnavailableError('not_connected');
        const sourceAccount = sourceJmap ?? client.getAccountId();
        const destAccount = dest.accountId ?? client.getAccountId();
        if (sourceAccount === destAccount) {
          await client.addEmailToMailbox(email.id, destJmapId, sourceJmap);
          added.push(email);
          addLogin = login;
          continue;
        }
        const destLogin = resolveDestLocalAccountId(dest, offered.login ?? login);
        if (!destLogin) throw new MoveFolderUnavailableError('not_connected');
        await get().crossAccountMoveEmails(
          new Map([[login, [email.id]]]),
          destLogin,
          destJmapId,
          dest.isShared ? dest.accountId : undefined,
          sourceJmap,
          { keepOriginal: true },
        );
      }

      if (added.length === 0) return;
      // The rows now also say they are in that folder (Remove from this folder
      // goes by it), and its counters catch up in the background.
      const isCopied = messagesMatcher(added);
      const withFolder = (e: Email): Email => (isCopied(e) ? { ...e, mailboxIds: { ...e.mailboxIds, [dest.id]: true } } : e);
      setHere((s) => ({
        emails: s.emails.map(withFolder),
        selectedEmail: s.selectedEmail ? withFolder(s.selectedEmail) : s.selectedEmail,
      }));
      const refreshClient = addLogin ? auth.getClientForAccount(addLogin) : null;
      if (refreshClient && addLogin) {
        if (addLogin === auth.activeAccountId) void get().fetchMailboxes(refreshClient);
        else void get().fetchAccountMailboxes(refreshClient, addLogin);
      }
    },

    moveThreadToMailbox: async (client, emailId, destinationMailboxId, emailKey, onMoved, held): Promise<boolean> => {
      // The answer is about this login: after an account switch it touches nothing.
      const setHere = setForThisLogin(set);
      const isTarget = singleEmailMatcher(emailId, emailKey);
      try {
        const state = get();
        const email = held?.email ?? listedOrOpen(state, isTarget) ?? null;
        // The one message moves on its own: Undo puts back what the row says. Another
        // folder may be open by now (messageRef).
        const moveOne = async () => {
          const restore = email ? restoreBatchesFor(get, [email], client) : [];
          const source = email ? messageRef(get, email)[1] : undefined;
          const moved = await get().moveToMailbox(client, emailId, destinationMailboxId, emailKey, ...(source ? [source] : []));
          if (moved) onMoved?.(restore);
          return moved;
        };

        if (!email?.threadId) {
          return await moveOne();
        }

        // In unified view route to the email's own account (client + that
        // account's mailbox list); otherwise the active/viewing context. (#281)
        const { client: effectiveClient, mailboxes, accountId } = resolveEmailActionContext(get, email, client);
        const destMailbox = mailboxes.find(mb => mb.id === destinationMailboxId);
        const jmapDestId = destMailbox?.originalId || destinationMailboxId;

        const { sourceId, threadEmailIds, restorePoints } = await threadMembersInSource(get, effectiveClient, email, emailId, mailboxes, accountId);

        if (threadEmailIds.length <= 1) {
          return await moveOne();
        }

        const move = { emailIds: threadEmailIds, fromMailboxId: sourceId, toMailboxId: destinationMailboxId };
        if (!(await allowEmailMove(move, mailboxes))) return false;

        await effectiveClient.batchMoveEmails(threadEmailIds, jmapDestId, accountId);

        const { sourceClientAccountId, sourceAccountId } = email;
        const removedKeys = new Set(threadEmailIds.map((id) => emailKeyFor({ id, sourceClientAccountId, sourceAccountId })));
        setHere((currentState) => withoutMovedThread(currentState, removedKeys, email));
        emitEmailMove(move, mailboxes);
        if (onMoved) onMoved([movedThreadRestore(get, email, client, effectiveClient, accountId, restorePoints)]);
      } catch (error) {
        setHere({
          error: error instanceof Error ? error.message : "Failed to move email thread"
        });
        throw error;
      }
      return true;
    },

    restoreEmails: async (_client, batches): Promise<void> => {
      for (const batch of batches) {
        if (batch.points.length > 0) await batch.client.restoreEmails(batch.points, batch.accountId);
      }
      // Back in the list the user is looking at, and the folder counts with it.
      await refreshOnScreen(get, batches.map((batch) => batch.client));
    },

    undoMove: async (client, batches, receipts): Promise<void> => {
      if (receipts.length === 0) {
        await get().restoreEmails(client, batches);
        return;
      }
      // The messages that stayed in their account change folders back.
      const across = (batch: EmailRestoreBatch, id: string) => receipts.some((r) =>
        r.sourceEmailId === id && r.sourceJmapAccountId === (batch.accountId ?? batch.client.getAccountId()));
      const inPlace = batches
        .map((batch) => ({ ...batch, points: batch.points.filter((point) => !across(batch, point.id)) }))
        .filter((batch) => batch.points.length > 0);
      // What can't be put back is reported once the rest is back.
      const failures: unknown[] = [];
      for (const batch of inPlace) {
        try {
          await batch.client.restoreEmails(batch.points, batch.accountId);
        } catch (error) {
          failures.push(error);
        }
      }

      // The others move back the way they came, into their first folder, then
      // get all their folders and read state back. A message whose folders
      // are unknown can't be put back where it was.
      const groups = new Map<string, { receipt: CrossAccountMoveReceipt; folder: string; items: Array<{ receipt: CrossAccountMoveReceipt; point: EmailRestorePoint }> }>();
      let unknown = 0;
      for (const receipt of receipts) {
        const point = receiptPoint(receipt, batches);
        const folder = point && Object.keys(point.mailboxIds)[0];
        if (!point || !folder) {
          unknown += 1;
          continue;
        }
        const key = [receipt.destLogin, receipt.destJmapAccountId, receipt.sourceLogin, receipt.sourceJmapAccountId, folder].join('\u0000');
        if (!groups.has(key)) groups.set(key, { receipt, folder, items: [] });
        groups.get(key)!.items.push({ receipt, point });
      }
      const auth = useAuthStore.getState();
      for (const { receipt, folder, items } of groups.values()) {
        const back: CrossAccountMoveReceipt[] = [];
        const sourceClient = auth.getClientForAccount(receipt.sourceLogin);
        const destClient = auth.getClientForAccount(receipt.destLogin);
        if (!sourceClient || !destClient) {
          failures.push(new Error('Account is not connected'));
          continue;
        }
        const sourceJmapAccountId = receipt.sourceJmapAccountId === sourceClient.getAccountId() ? undefined : receipt.sourceJmapAccountId;
        try {
          await get().crossAccountMoveEmails(
            new Map([[receipt.destLogin, items.map((item) => item.receipt.destEmailId)]]),
            receipt.sourceLogin,
            folder,
            sourceJmapAccountId,
            receipt.destJmapAccountId === destClient.getAccountId() ? undefined : receipt.destJmapAccountId,
            { receipts: back },
          );
        } catch (error) {
          // `back` names those that did move.
          failures.push(error);
        }
        const points = back.flatMap((moved) => {
          const item = items.find((candidate) => candidate.receipt.destEmailId === moved.sourceEmailId);
          return item ? [{ ...item.point, id: moved.destEmailId }] : [];
        });
        if (points.length > 0) {
          try {
            await sourceClient.restoreEmails(points, sourceJmapAccountId);
          } catch (error) {
            failures.push(error);
          }
        }
      }
      await refreshOnScreen(get, [
        ...batches.map((batch) => batch.client),
        ...receipts.flatMap(({ sourceLogin, destLogin }) => [sourceLogin, destLogin]).map((login) => auth.getClientForAccount(login)),
      ]);
      if (failures.length > 0) throw failures[0];
      if (unknown > 0) throw new Error(`${unknown} message(s) could not be put back`);
    },

    batchMoveToMailbox: async (client, toMailboxId, target, receipts, named): Promise<boolean> => {
      // The ticks as the conversation rule lets Move take them.
      const keys = named ?? (target ? undefined : ruleKeys(get, client, 'move'));
      // The answer is about this login: after an account switch it touches nothing.
      const setHere = setForThisLogin(set);
      const { emails } = get();
      // `keys`: the messages to move (a conversation row's) in place of the
      // ticked rows, whose ticks it leaves alone.
      const selectedEmailKeys = keys ?? get().selectedEmailKeys;
      // Keyed selection as in batchMarkAsRead; a targeted call names its own.
      const selection = target ? null : resolveSelectionRows(get, keys);
      const selectedEmails = selection?.rows ?? [];
      const targetIds = target ? new Set(target.emailIds) : null;
      const emailIdsArray = targetIds ? Array.from(targetIds) : selectedEmails.map(e => e.id);
      if (emailIdsArray.length === 0 && !(selection && isAggregateListView(get) && selection.unknown.length > 0)) return true;
      // A plain folder view's "Move to" offers the folders of every account of
      // the browsed login. Folder ids repeat across accounts, so a folder of
      // another account is reached by the move across accounts (a copy into
      // it, then the originals go), never by its id in the selection's account.
      if (!target && !isAggregateListView(get)) {
        const across = otherAccountFolder(get, client, toMailboxId);
        if (across) {
          try {
            return await get().crossAccountMoveEmails(
              new Map([[across.login, emailIdsArray]]),
              across.login,
              across.mailboxId,
              across.destJmapAccountId,
              across.sourceJmapAccountId,
              ...(receipts ? [{ receipts }] : []),
            );
          } catch {
            // The move across accounts reported why (error).
            return false;
          }
        }
      }
      // A targeted call's messages can be of another login than the one on screen.
      const own = target?.client.getAccountId();
      const hookMailboxes = target ? accountFolders(get(), loginOf(target.client) ?? '', target.accountId ?? own ?? '', own) : mailboxesInView(get());
      const moving = target ? emails.filter(e => isNamedBy(get, target, e)) : selectedEmails;
      const move = {
        emailIds: [...new Set(emailIdsArray)],
        fromMailboxId: moving.length > 0 ? moveSourceMailboxId(get, moving, hookMailboxes) : null,
        toMailboxId,
      };
      // Where the messages are and go to is settled before a plugin is asked, and so is the
      // list the move started in: another folder may be open by the time it answers.
      const isSameList = captureEmailListView(get);
      let write: (() => Promise<void>) | undefined;
      try {
        if (target || !isAggregateListView(get)) write = folderMove(get, client, target, selectedEmails, emailIdsArray, toMailboxId);
      } catch (error) {
        setHere({ error: error instanceof Error ? error.message : 'Failed to move emails' });
        return false;
      }
      if (move.emailIds.length > 0 && !(await allowEmailMove(move, hookMailboxes))) return false;

      setHere({ isLoading: true, error: null });
      try {
        // Ids of an account group whose move failed.
        const notMoved = new Set<string>();

        if (!write) {
          const outcome = await moveAggregateSelection(get, client, selectedEmails, selection?.unknown ?? [], toMailboxId, receipts);
          outcome.notMoved.forEach(id => notMoved.add(id));
          setHere({ isLoading: false, error: outcome.error });
        } else {
          await write();

          // Update local state - remove from current view since they moved
          const moved = (e: Email) => (target ? isNamedBy(get, target, e) : selectedEmailKeys.has(emailKeyFor(e)));
          // The list as it is now, and only the list the move started in: a
          // refresh may have landed, or another folder opened, while the move was out.
          setHere({
            ...(isSameList() ? { emails: get().emails.filter(e => !moved(e)) } : {}),
            // A targeted or named call only drops the moved messages from the selection.
            selectedEmailKeys: target || keys ? dropFromSelection(get(), moved) : new Set(),
            isLoading: false
          });
        }

        const movedIds = move.emailIds.filter(id => !notMoved.has(id));
        if (movedIds.length > 0) emitEmailMove({ ...move, emailIds: movedIds }, hookMailboxes);
        // Refresh emails to get updated list (honors active search/filters)
        if (!get().isUnifiedView) {
          await get().refreshCurrentMailbox(client);
        }
      } catch (error) {
        setHere({
          error: error instanceof Error ? error.message : "Failed to move emails",
          isLoading: false
        });
        return false;
      }
      return true;
    },
  };
}
