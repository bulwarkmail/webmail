import { KEYWORD_SEEN } from "@/lib/jmap/patch-pointer";
import { setForThisLogin } from "@/stores/email/list-requests";
import type { Email, Mailbox } from "@/lib/jmap/types";
import type { IJMAPClient } from "@/lib/jmap/client-interface";
import { jmapErrorFailedIds } from "@/lib/jmap/core/errors";
import { isFilterEmpty } from "@/lib/jmap/search-utils";
import { emailInMailbox } from "@/lib/move-targets";
import { emailKeyFor } from "@/lib/thread-utils";
import { jmapIdOf } from "@/lib/unified-mailbox";
import { isAllFoldersSearchScope } from "@/lib/search-scope-folders";
import { useAuthStore } from "@/stores/auth-store";
import { applyBatchMailboxCounterUpdate, applyMailboxCounterUpdate, arrivalCounts, countOut, knownMessages, movedCounts, shiftCounts } from "@/stores/email/counters";
import { captureEmailListView } from "@/stores/email/list-requests";
import { mailboxesInView, resolveActionClient, resolveActionMailboxes, resolveEmailActionContext, resolveViewAccountId } from "@/stores/email/routing";
import { withoutRows } from "@/stores/email/row-patches";
import type { BatchFailure, SourceBatch, SourceStamped} from "@/stores/email/source-batches";
import { groupBySource, isOneOfRows, sourceBatchClient, sourceRowKey } from "@/stores/email/source-batches";
import { setEmailState } from "@/stores/email/store-handle";
import type { CrossAccountMoveReceipt, EmailStore, StoreGet, StoreSet } from "@/stores/email/types";

/** A folder that messages of an aggregate list are moved to (resolveMoveDestination). */
interface MoveDestination {
  /** The login whose folder list the folder was picked from. */
  localAccountId: string | null;
  /** The store id the folder was picked by. */
  storeId: string;
  /** The account that owns the folder, and the folder's id there. */
  accountId: string | undefined;
  mailboxId: string;
  isShared: boolean;
}

/**
 * The folder `storeId` names in the folder list of `localAccountId` - the
 * login a drop target is listed under - or, by default, of the active login:
 * the "Move to" menus offer its folders (`mailboxes`), whichever login was
 * browsed before the list that mixes accounts was opened.
 */
export function resolveMoveDestination(get: StoreGet, passedClient: IJMAPClient, storeId: string, localAccountId?: string | null): MoveDestination {
  const state = get();
  const auth = useAuthStore.getState();
  const login = localAccountId ?? auth.activeAccountId;
  const isActive = login === auth.activeAccountId;
  const mailboxes = (isActive ? state.mailboxes : (login ? state.accountMailboxes[login] : undefined)) ?? [];
  const mailbox = mailboxes.find((mb) => mb.id === storeId);
  const client = (login ? auth.getClientForAccount(login) : undefined) ?? (isActive ? passedClient : undefined);
  return {
    localAccountId: login,
    storeId,
    accountId: mailbox?.accountId ?? client?.getAccountId(),
    mailboxId: mailbox?.originalId || storeId,
    isShared: !!mailbox?.isShared,
  };
}

/**
 * The folder `toMailboxId` of a plain folder view when it is in another
 * account of the browsed login than the folder on screen (the team's from
 * the own Inbox, or the own one from the team's), with what the move across
 * accounts needs. Null when both folders are in one account, or the folder
 * is not one of the view's.
 */
export function otherAccountFolder(get: StoreGet, passedClient: IJMAPClient, toMailboxId: string): {
  login: string; mailboxId: string; destJmapAccountId?: string; sourceJmapAccountId?: string;
} | null {
  const destination = resolveActionMailboxes(get).find((mb) => mb.id === toMailboxId);
  if (!destination) return null;
  let own: string;
  try {
    own = resolveActionClient(get, passedClient).getAccountId();
  } catch {
    // No client for the browsed login: the move is refused where it is made.
    return null;
  }
  const viewAccount = resolveViewAccountId(get);
  if ((viewAccount ?? own) === (destination.accountId ?? own)) return null;
  const login = get().viewingAccountId ?? useAuthStore.getState().activeAccountId;
  if (!login) return null;
  return {
    login,
    mailboxId: jmapIdOf(destination),
    destJmapAccountId: destination.isShared ? destination.accountId : undefined,
    sourceJmapAccountId: viewAccount,
  };
}

/**
 * Moves the messages of an aggregate list into one folder. Only the messages
 * of the login and account that own the folder change folders in place: a
 * mailbox id means nothing in another account, where the same id - Stalwart
 * numbers the folders of every account alike - names that account's own
 * folder, or another one. The others go through the cross-account move
 * (crossAccountMoveEmails): Email/copy within one login, a download and an
 * import across logins. Messages whose login is gone stay where they are.
 *
 * Returns the rows moved in place (the cross-account move takes the rows it
 * moved off the list itself) and what failed.
 */
async function moveSourceBatches<T extends SourceStamped>(
  get: StoreGet, batches: SourceBatch<T>[],
  destination: MoveDestination,
  passedClient: IJMAPClient,
  receipts?: CrossAccountMoveReceipt[],
): Promise<{ moved: T[]; failures: BatchFailure[] }> {
  const callerLogin = get().viewingAccountId ?? useAuthStore.getState().activeAccountId;
  const moved: T[] = [];
  const failures: BatchFailure[] = [];
  const inPlace: Array<{ batch: SourceBatch<T>; client: IJMAPClient }> = [];
  const across: Array<{ batch: SourceBatch<T>; login: string }> = [];
  for (const batch of batches) {
    const client = sourceBatchClient(get, batch, passedClient);
    const login = batch.accountId ? batch.clientAccountId : callerLogin;
    if (!client || !login) {
      failures.push({ ids: batch.ids, error: new Error('Not connected') });
    } else if (login === destination.localAccountId && (batch.accountId ?? client.getAccountId()) === destination.accountId) {
      inPlace.push({ batch, client });
    } else {
      across.push({ batch, login });
    }
  }

  const outcomes = await Promise.allSettled(
    inPlace.map(({ batch, client }) => client.batchMoveEmails(batch.ids, destination.mailboxId, batch.accountId)),
  );
  outcomes.forEach((outcome, i) => {
    const { batch } = inPlace[i];
    if (outcome.status === 'fulfilled') {
      moved.push(...batch.messages);
      return;
    }
    // A refusal names the messages the server left alone; the rest moved.
    const refused = new Set(jmapErrorFailedIds(outcome.reason) ?? batch.ids);
    moved.push(...batch.messages.filter((message) => !refused.has(message.id)));
    failures.push({ ids: batch.ids.filter((id) => refused.has(id)), error: outcome.reason });
  });

  // One at a time: each run reports through the store's loading state.
  for (const { batch, login } of across) {
    try {
      if (!destination.localAccountId) throw new Error('Destination account is not connected');
      await get().crossAccountMoveEmails(
        new Map([[login, batch.ids]]),
        destination.localAccountId,
        destination.mailboxId,
        destination.isShared ? destination.accountId : undefined,
        batch.accountId,
        // Only when asked: a move nobody undoes passes no options.
        ...(receipts ? [{ receipts }] : []),
      );
    } catch (error) {
      const listed = new Set(get().emails.map((email) => email.id));
      failures.push({ ids: batch.ids.filter((id) => listed.has(id)), error });
    }
  }
  return { moved, failures };
}

/**
 * Moves rows of an aggregate list into one folder (moveSourceBatches). The
 * rows that moved leave the list and the selection, with their folders'
 * counters; the others stay. Returns what failed.
 */
export async function moveRowsToMailbox(get: StoreGet, rows: Email[], destination: MoveDestination, passedClient: IJMAPClient, receipts?: CrossAccountMoveReceipt[]): Promise<BatchFailure[]> {
  // The answer is about this login: after an account switch it touches nothing.
  const write = setForThisLogin(setEmailState);
  const { moved, failures } = await moveSourceBatches(get, groupBySource(rows), destination, passedClient, receipts);
  if (moved.length === 0) return failures;
  const movedKeys = new Set(moved.map(sourceRowKey));
  write((state) => {
    // Out of each message's own account list, into the folder's login's list.
    const known = knownMessages(state);
    const arrive = (mailbox: Mailbox) => (mailbox.id === destination.storeId
      ? shiftCounts(mailbox, arrivalCounts(moved, mailbox, known))
      : mailbox);
    const patch = applyBatchMailboxCounterUpdate(state, moved, (mb, group) => countOut(mb, group, known));
    const activeId = useAuthStore.getState().activeAccountId;
    if (!destination.localAccountId || destination.localAccountId === activeId) {
      patch.mailboxes = patch.mailboxes.map(arrive);
    } else if (patch.accountMailboxes[destination.localAccountId]) {
      patch.accountMailboxes[destination.localAccountId] = patch.accountMailboxes[destination.localAccountId].map(arrive);
    }
    const selectedEmailKeys = new Set(state.selectedEmailKeys);
    for (const email of moved) selectedEmailKeys.delete(emailKeyFor(email));
    return {
      emails: state.emails.filter((email) => !movedKeys.has(sourceRowKey(email))),
      selectedEmail: isOneOfRows(state.selectedEmail, movedKeys) ? null : state.selectedEmail,
      selectedEmailKeys,
      ...patch,
    };
  });
  return failures;
}

/**
 * The folder messages are moved out of, for the move hooks: the open folder,
 * or in an aggregate view (unified, tag, search across folders) the one
 * folder they all share, else null.
 */
export function moveSourceMailboxId(get: StoreGet, emails: Array<Pick<Email, 'mailboxIds' | 'sourceAccountId'>>, mailboxes: Mailbox[]): string | null {
  const open = removalFolder(get());
  if (open && mailboxes.some(mb => mb.id === open.id)) return open.id;
  const sources = new Set<string>();
  for (const email of emails) {
    const mailbox = mailboxes.find(mb => emailInMailbox(email, mb));
    if (!mailbox) return null;
    sources.add(mailbox.id);
  }
  return sources.size === 1 ? [...sources][0] : null;
}

/**
 * The folder "Remove from this folder" takes messages out of (#615): the
 * folder the list shows, when it shows exactly one. A search scoped to one
 * folder counts as that folder. Null in the unified, cross-account, tag and
 * scheduled views and in a search across folders, where no single folder is
 * open.
 */
export function removalFolder(
  state: Pick<EmailStore,
    | 'isUnifiedView' | 'crossView' | 'selectedKeyword' | 'isScheduledView'
    | 'selectedMailbox' | 'searchMailboxId' | 'searchQuery' | 'searchFilters'
    | 'viewingAccountId' | 'accountMailboxes' | 'mailboxes'>,
): Mailbox | null {
  if (state.isUnifiedView || state.crossView || state.selectedKeyword || state.isScheduledView) return null;
  const searching = !!state.searchQuery || !isFilterEmpty(state.searchFilters);
  if (searching && isAllFoldersSearchScope(state.searchMailboxId)) return null;
  const folderId = searching ? state.searchMailboxId : state.selectedMailbox;
  if (!folderId) return null;
  return mailboxesInView(state).find(mb => mb.id === folderId) ?? null;
}

/**
 * Whether a message can leave `folder` and still be somewhere: it is in that
 * folder and in at least one other. JMAP lets a message sit in several
 * mailboxes at once, but never in none.
 */
export function canRemoveFromFolder(
  email: Pick<Email, 'mailboxIds' | 'sourceAccountId'>,
  folder: Mailbox | null,
): boolean {
  if (!folder || !emailInMailbox(email, folder)) return false;
  return Object.values(email.mailboxIds ?? {}).filter(Boolean).length > 1;
}

/** The existing listed-row completion, shared by Move and Pro folder Archive. */
export function movedEmailState(
  state: EmailStore,
  email: Email,
  destinationMailboxId: string,
  isTarget: (email: Email) => boolean,
  arrivesRead = false,
): Partial<EmailStore> {
  // Marked read in the same request (Trash and mark as read).
  const arrivesUnread = !email.keywords?.[KEYWORD_SEEN] && !arrivesRead;
  // Counter changes go to the email's own account list; source and
  // destination live in the same account. (#281)
  const mailboxPatch = applyMailboxCounterUpdate(state, email, movedCounts([email], () => destinationMailboxId, () => arrivesUnread, undefined, knownMessages(state)));

  return { ...withoutRows(state, isTarget), ...mailboxPatch };
}

/**
 * Preserve the existing global-list move completion only for a message
 * already listed in this login and owner account. This never dispatches a
 * mutation or hooks; the folder owns those, and its Undo, exactly once.
 */
export function captureListedMove(
  get: StoreGet, set: StoreSet, emailId: string,
  source: { client: IJMAPClient; clientAccountId?: string; accountId: string },
  destinationMailboxId: string,
  arrivesRead = false,
): () => void {
  const isCurrentView = captureEmailListView(get);
  const matchesSource = (email: Email) => {
    if (email.id !== emailId || !source.clientAccountId) return false;
    const state = get();
    const login = email.sourceClientAccountId ?? state.viewingAccountId ?? useAuthStore.getState().activeAccountId;
    if (login !== source.clientAccountId) return false;
    try {
      const context = resolveEmailActionContext(get, email, source.client);
      return context.client === source.client
        && (!email.sourceAccountId || email.sourceAccountId === source.accountId)
        && (context.accountId ?? context.client.getAccountId()) === source.accountId;
    } catch {
      return false;
    }
  };
  const listed = get().emails.find(matchesSource);
  if (!listed) return () => {};
  const key = emailKeyFor(listed);
  const isTarget = (email: Email) => emailKeyFor(email) === key && matchesSource(email);
  return () => {
    if (!isCurrentView()) return;
    set((state) => {
      const current = state.emails.find(isTarget);
      if (!current) return state;
      // Use current fields/counters after any same-view refresh or read.
      return movedEmailState(state, { ...current, sourceClientAccountId: source.clientAccountId }, destinationMailboxId, isTarget, arrivesRead);
    });
  };
}

/**
 * The folder with `role` in one account's mailbox list. `accountId` scopes it
 * to a shared/group owner; without it, own folders only. Own folders may or
 * may not carry their account id, so a missing one counts as own - but not
 * for an account the list holds shared folders of: the merged own+shared
 * list of a shared-folder view lists the own Inbox first, without an id.
 */
export function findRoleMailbox(mailboxes: Mailbox[], role: string, accountId: string | undefined): Mailbox | undefined {
  const own = (m: Mailbox) => m.role === role && !m.isShared && !m.accountId;
  if (!accountId) return mailboxes.find(m => m.role === role && !m.isShared);
  const scoped = mailboxes.find(m => m.role === role && m.accountId === accountId);
  if (scoped || mailboxes.some(m => m.isShared && m.accountId === accountId)) return scoped;
  return mailboxes.find(own);
}
