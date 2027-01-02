import type { EmailStore, StoreGet, StoreSet } from "@/stores/email/types";
import { IncompleteDeleteError } from "@/lib/jmap/delete-error";
import type { Email, EmailPlace, Mailbox } from "@/lib/jmap/types";
import type { UnifiedMailboxRole } from "@/lib/jmap/types";
import type { IJMAPClient } from "@/lib/jmap/client-interface";
import { DEFAULT_SEARCH_FILTERS, isFilterEmpty } from "@/lib/jmap/search-utils";
import { isAllFoldersSearchScope } from "@/lib/search-scope-folders";
import { useSettingsStore } from "@/stores/settings-store";
import { emailHooks } from "@/lib/plugin-hooks";
import { noteDraftsDeleted } from "@/lib/compose/deleted-drafts";
import { emailKeyFor, threadKeyFor } from "@/lib/thread-utils";
import { useAuthStore } from "@/stores/auth-store";
import { currentStoreEpoch } from "@/lib/store-epoch";
import { useMessageListTabsStore } from "@/stores/message-list-tabs-store";
import { applyBatchMailboxCounterUpdate, countOut, knownMessages } from "@/stores/email/counters";
import { captureEmailListView } from "@/stores/email/list-requests";
import { inAccountFolder, mailboxesInView, namespacedFolder, resolveEmailActionContext, sourceMailboxesKey, withOwnSource } from "@/stores/email/routing";
import { withFolders } from "@/stores/email/row-patches";
import { batchFailureMessage, notFoundFailures, resolveSelectionRows, type BatchFailure } from "@/stores/email/source-batches";

/** The store's error when the server refused part of a delete without saying why. */
export const REFUSED_WITHOUT_REASON = 'The server refused some messages';
/** The store's error when part of a delete was in an account without a Trash folder. */
export const TRASH_MISSING = 'Some emails could not be moved: trash folder missing for one or more accounts';

/** Delete to Trash in an account that has no Trash folder; nothing was deleted. */
export class TrashMailboxNotFoundError extends Error {
  constructor() {
    super('Trash mailbox not found - cannot move email to trash');
    this.name = 'TrashMailboxNotFoundError';
  }
}

/**
 * A message the user was asked about deleting for good is no longer where the question found it,
 * or that folder no longer destroys: nothing was done to it. `mailboxIds`: where it is now.
 */
export class MessageMovedError extends Error {
  constructor(readonly mailboxIds: Record<string, boolean>) {
    super('The message is no longer where the question found it');
    this.name = 'MessageMovedError';
  }
}

// Find the trash mailbox for a given account scope. Prefers JMAP role, but
// falls back to name matching ("trash" / "deleted") so users with custom or
// pre-existing folders (e.g. "Deleted Items") aren't silently destroyed.
export function findTrashMailbox(
  mailboxes: Mailbox[],
  scope: { accountId?: string; isShared?: boolean }
): Mailbox | undefined {
  const matchesScope = (mb: Mailbox): boolean => {
    if (scope.accountId) return mb.accountId === scope.accountId;
    return !mb.isShared;
  };

  const byRole = mailboxes.find(mb => mb.role === 'trash' && matchesScope(mb));
  if (byRole) return byRole;

  return mailboxes.find(mb => {
    if (!matchesScope(mb)) return false;
    const lower = mb.name.toLowerCase();
    return lower.includes('trash') || lower.includes('deleted');
  });
}

/**
 * Options for `emptyMailbox` / `moveMailboxContents`: on an account with an
 * All Mail folder (role `all`), folders are labels, so emptying destroys or
 * moves every message in the folder directly without per-message reads.
 */
export function emptyFolderOptions(mailboxes: readonly Mailbox[], accountId?: string): [] | [{ keepOtherFolders: false }] {
  const hasAllMail = mailboxes.some((mb) => mb.role === 'all' && (accountId ? mb.accountId === accountId : !mb.isShared));
  return hasAllMail ? [{ keepOtherFolders: false }] : [];
}

/** The folders a delete destroys in, of one account: by role, never by name. */
export interface DestroyingFolders {
  /** The ids (and server ids) of the account's folders with the Trash role. */
  trash: readonly string[];
  /** The ids (and server ids) of the account's folders with the Junk role. */
  junk: readonly string[];
  /** The ids (and server ids) of the account's folders with the All Mail role (`all`). */
  all?: readonly string[];
}

/**
 * Whether Delete destroys a message rather than moving it to the Trash, from
 * nothing but the message's own folders, its account's Trash and Junk (by
 * role) and the two settings; never the folder on screen.
 *
 * The "Delete permanently" setting destroys every message. Otherwise a
 * message is destroyed only when every folder it is in is that account's
 * Trash, or its Junk with "Permanently delete spam" on. A message that is
 * also in another folder (a copy made with "Copy to folder", or left by an
 * IMAP client's COPY without expunge) is never destroyed, nor one with no
 * folders. When the message itself is in an All Mail folder (role `all`, where
 * folders are labels), being in Trash (or Junk with "Permanently delete spam"
 * on) counts as being only in that folder. A folder named like a trash but
 * without the role is no Trash: a name is not a role.
 */
export function destroysOnDelete(
  folderIds: readonly string[],
  account: DestroyingFolders,
  settings: { deleteAction: string; permanentlyDeleteJunk: boolean },
): boolean {
  if (settings.deleteAction === 'permanent') return true;
  if (folderIds.length === 0) return false;
  const destroying = new Set([...account.trash, ...(settings.permanentlyDeleteJunk ? account.junk : [])]);
  const inAllMail = !!account.all?.length && folderIds.some((id) => account.all!.includes(id));
  return inAllMail
    ? folderIds.some((id) => destroying.has(id))
    : folderIds.every((id) => destroying.has(id));
}

/** The message's account's Trash and Junk, by role, as destroysOnDelete takes them. */
export function destroyingFoldersOf(get: StoreGet, email: Email, client: IJMAPClient): { folders: DestroyingFolders; mailboxes: Mailbox[]; accountId: string | undefined } | null {
  let mailboxes: Mailbox[];
  let accountId: string | undefined;
  try {
    ({ mailboxes, accountId } = resolveEmailActionContext(get, email, client));
  } catch {
    return null;
  }
  return { folders: destroyingFoldersIn(mailboxes, accountId), mailboxes, accountId };
}

/** The Trash and Junk, by role, of account `accountId` (the own one without it) among `mailboxes`. */
export function destroyingFoldersIn(mailboxes: readonly Mailbox[], accountId: string | undefined): DestroyingFolders {
  const own = mailboxes.filter((mb) => (accountId ? mb.accountId === accountId : !mb.isShared));
  const ids = (role: string) => own.filter((mb) => mb.role === role).flatMap((mb) => [mb.id, ...(mb.originalId ? [mb.originalId] : [])]);
  return { trash: ids('trash'), junk: ids('junk'), all: ids('all') };
}

/**
 * destroysOnDelete for a message read outside the list: its folders,
 * `folders` (its account's folders and no other's, as a source action
 * resolves them), the settings as they are.
 */
export function deleteDestroysIn(email: Pick<Email, 'mailboxIds'>, folders: readonly Mailbox[]): boolean {
  const ids = (role: string) => folders.filter((mb) => mb.role === role).flatMap((mb) => [mb.id, ...(mb.originalId ? [mb.originalId] : [])]);
  return destroysOnDelete(
    folderIdsOf(email),
    { trash: ids('trash'), junk: ids('junk'), all: ids('all') },
    useSettingsStore.getState(),
  );
}

/**
 * Whether deleting `asked` for good still holds by `place`, its folders as the server has them now:
 * the same ones as when the user was asked, and folders that destroy. A folder's role can change,
 * too, so the server's roles count and not the folder list here.
 */
export function stillDestroysWhereAsked(asked: Pick<Email, 'mailboxIds'>, place: EmailPlace, accountId: string | undefined): boolean {
  const bare = (id: string) => (accountId && id.startsWith(`${accountId}:`) ? id.slice(accountId.length + 1) : id);
  const now = Object.keys(place);
  const isSame = now.map(bare).sort().join('\n') === folderIdsOf(asked).map(bare).sort().join('\n');
  const withRole = (role: string) => now.filter((id) => place[id] === role);
  return isSame && destroysOnDelete(
    now,
    { trash: withRole('trash'), junk: withRole('junk'), all: withRole('all') },
    useSettingsStore.getState(),
  );
}

/** The folders of `place`, as `mailboxIds` has them. */
export function mailboxIdsOf(place: EmailPlace): Record<string, boolean> {
  return Object.fromEntries(Object.keys(place).map((id) => [id, true]));
}

/** The messages a question said are deleted for good, and what became of each: filled in while the delete runs. */
export interface ForeverDelete {
  /** As the question had them, by key (emailKeyFor). */
  readonly asked: ReadonlyMap<string, Email>;
  readonly destroyed: Email[];
  /** Not where the question found them: they stayed. */
  readonly moved: Email[];
  /** Not there any more. */
  readonly gone: Email[];
  /** Why not all that was to go went, in the login it was asked in; the store's error can be about a folder opened since. */
  failure?: string;
}

export function foreverDelete(messages: Email[]): ForeverDelete {
  return { asked: new Map(messages.map((email) => [emailKeyFor(email), email])), destroyed: [], moved: [], gone: [] };
}

/** The ids of the folders a message is in. */
export function folderIdsOf(email: Pick<Email, 'mailboxIds'>): string[] {
  return Object.keys(email.mailboxIds ?? {}).filter((id) => email.mailboxIds![id]);
}

/** destroysOnDelete for a message in the store: its account's folders, the settings as they are. */
export function deleteDestroys(get: StoreGet, email: Email, client: IJMAPClient): boolean {
  const settings = useSettingsStore.getState();
  if (settings.deleteAction === 'permanent') return true;
  const found = destroyingFoldersOf(get, email, client);
  if (!found) return false;
  return destroysOnDelete(folderIdsOf(email), found.folders, settings);
}

/** The view a delete runs in, as folderToLeave reads it. */
export interface LeaveView {
  /** The folder the list (or the browsed list behind a tab) shows. */
  selectedMailbox: string | null | undefined;
  /** In a view of every account's Trash or Junk: that role. */
  unifiedRole: string | null | undefined;
}

/** The view on screen now (LeaveView). */
export function currentLeaveView(
  get: StoreGet, state: Partial<Pick<EmailStore, 'selectedMailbox' | 'isUnifiedView' | 'unifiedRole' | 'searchQuery' | 'searchFilters' | 'searchMailboxId' | 'selectedKeyword' | 'crossView'>> = get(),
): LeaveView {
  // In a search across all folders (or a tag / cross-account view) no single
  // folder is on screen: whatever folder was browsed before the search must
  // not change how Delete behaves (#2175).
  const searching = !!state.searchQuery?.trim()
    || (!!state.searchFilters && !isFilterEmpty({ ...DEFAULT_SEARCH_FILTERS, ...state.searchFilters }));
  if (searching) {
    if (isAllFoldersSearchScope(state.searchMailboxId ?? '')) {
      return { selectedMailbox: null, unifiedRole: null };
    }
    return { selectedMailbox: state.searchMailboxId, unifiedRole: null };
  }
  if (state.selectedKeyword || state.crossView) {
    return { selectedMailbox: null, unifiedRole: null };
  }
  return { selectedMailbox: state.selectedMailbox, unifiedRole: state.isUnifiedView ? state.unifiedRole : null };
}

/**
 * The folder a delete takes the message out of, rather than destroying it or
 * moving it to the Trash: the Trash on screen (or the Junk, with "Permanently
 * delete spam" on) when the message is in it and in another folder too. The
 * user deleted what they see there; the copy in the other folder isn't
 * theirs to lose unasked, and moving it "to the Trash" would leave it in the
 * Trash they are looking at. Undefined otherwise: destroyed or moved.
 *
 * The folder on screen is one of the message's own folders: in a view of
 * every account's Trash or Junk, its own account's folder with that role;
 * otherwise the folder the list shows, among `folders`, when the message is
 * in it. When the folder shown isn't one of the message's (a tab opened from
 * a search), the delete is one from its other folder: a Trash move, whatever
 * the order of its folders. `folders`: where to look the folder up (the
 * list's folders, or the message's account's).
 */
export function folderToLeave(email: Pick<Email, 'id' | 'mailboxIds'>, folders: readonly Mailbox[], view: LeaveView, destroys: () => boolean): Mailbox | undefined {
  const settings = useSettingsStore.getState();
  if (settings.deleteAction === 'permanent') return undefined;
  // A message in an All Mail folder (role `all`) lives in a label-based
  // mailbox: never "leave" Trash or Spam back into All Mail.
  if (folders.some((m) => m.role === 'all' && inAccountFolder(email as Email, m))) return undefined;
  const shown = view.unifiedRole
    ? folders.find((m) => m.role === view.unifiedRole && inAccountFolder(email as Email, m))
    : folders.find((m) => m.id === view.selectedMailbox && inAccountFolder(email as Email, m));
  if (!shown) return undefined;
  if (!(shown.role === 'trash' || (shown.role === 'junk' && settings.permanentlyDeleteJunk))) return undefined;
  if (folderIdsOf(email).length < 2) return undefined;
  return destroys() ? undefined : shown;
}

/**
 * folderToLeave for a listed message in the view on screen, among its own
 * account's folders: a folder id of another account (a group's, whose server
 * ids repeat the own ones) is never the one it leaves.
 */
export function folderToLeaveOnDelete(get: StoreGet, email: Email, client: IJMAPClient, view: LeaveView = currentLeaveView(get)): Mailbox | undefined {
  const own = destroyingFoldersOf(get, email, client);
  if (!own) return undefined;
  const folders = own.mailboxes.filter((mb) => (own.accountId ? mb.accountId === own.accountId : !mb.isShared));
  return folderToLeave(email, folders, view, () => deleteDestroys(get, email, client));
}

// Deleting in this folder destroys the mail rather than moving it to the
// trash: in Trash, in Junk when the user chose that, and everywhere when the
// "Delete action" setting says "Delete permanently". What one message's
// delete does is deleteDestroys; this is for questions about a folder as a
// whole (emptying it).
export function bulkDeleteIsPermanent(mailbox: { role?: string | null } | undefined): boolean {
  const settings = useSettingsStore.getState();
  if (mailbox?.role === 'trash' || settings.deleteAction === 'permanent') return true;
  return mailbox?.role === 'junk' && settings.permanentlyDeleteJunk;
}

// The folder the list shows, for deciding what a delete there does. A unified
// role view ("All Trash") selects a virtual id that names no real folder, so
// its role stands in: without it a delete in the unified Trash moved the mail
// to the Trash it was already in. (#1738)
export function viewedFolder(
  mailboxes: readonly Mailbox[],
  view: { selectedMailbox: string; isUnifiedView: boolean; unifiedRole: UnifiedMailboxRole | null },
): { role?: string | null } | undefined {
  return mailboxes.find(m => m.id === view.selectedMailbox)
    ?? (view.isUnifiedView && view.unifiedRole ? { role: view.unifiedRole } : undefined);
}

// Emptying Trash or Junk destroys their mail. Any other folder follows
// "When emptying a folder": the delete action, always the Trash, or always
// gone for good.
export function emptyFolderMovesToTrash(mailbox: Pick<Mailbox, 'role'>): boolean {
  if (mailbox.role === 'trash' || mailbox.role === 'junk') return false;
  const { deleteAction, emptyFolderAction } = useSettingsStore.getState();
  if (emptyFolderAction === 'permanent') return false;
  if (emptyFolderAction === 'trash') return true;
  return deleteAction !== 'permanent';
}

/** The messages of one login and owner a permanent delete destroys together. */
interface DeleteGroup {
  client?: IJMAPClient;
  login?: string | null;
  accountId?: string;
  owner?: string;
  /** In the folders the question found them in. */
  messages: Email[];
  confirmed: Set<string>;
  /** Those that are elsewhere now, and stay: their folders by id. */
  moved: Map<string, Record<string, boolean>>;
  /** Those that are gone already. */
  gone: Set<string>;
  stamped: boolean;
}

/** Where the rows of the list on screen are reached when they carry no source stamps. */
interface DeleteView {
  viewingLogin: string | null;
  viewClient: IJMAPClient | undefined;
  viewOwner: string | undefined;
  clientFor: (login: string) => IJMAPClient | undefined;
}

/** The rows by reaching client and owner, pinned before plugin approval can yield to navigation. */
function groupForDelete(rows: Email[], view: DeleteView): DeleteGroup[] {
  const groups: DeleteGroup[] = [];
  for (const email of rows) {
    const stamped = !!email.sourceAccountId;
    const login = stamped ? email.sourceClientAccountId : view.viewingLogin;
    const client = stamped ? (login ? view.clientFor(login) : undefined) : view.viewClient;
    const accountId = stamped ? email.sourceAccountId : view.viewOwner;
    const owner = accountId ?? client?.getAccountId();
    const group = groups.find(g => g.client === client && g.owner === owner && (client !== undefined || g.login === login));
    if (group) {
      if (!group.messages.some(e => e.id === email.id)) group.messages.push(email);
      group.stamped ||= stamped;
    } else groups.push({ client, login, accountId, owner, messages: [email], confirmed: new Set(), moved: new Map(), gone: new Set(), stamped });
  }
  return groups;
}

/** The messages of a group that are still where the question found them, by the server; the others are moved or gone. */
async function stillThere(group: DeleteGroup, client: IJMAPClient): Promise<Email[]> {
  const places = await client.getEmailPlaces(group.messages.map(e => e.id), group.messages.flatMap(folderIdsOf), group.accountId);
  return group.messages.filter((email, index) => {
    const place = places[index];
    if (!place) group.gone.add(email.id);
    else if (stillDestroysWhereAsked(email, place, group.accountId)) return true;
    else group.moved.set(email.id, mailboxIdsOf(place));
    return false;
  });
}

/**
 * Destroys one group's messages; what the server destroyed is confirmed, the rest is a failure.
 * Unless they go wherever they are (`anywhere`), the server says first where they are, all of
 * them before the first one goes: without that answer none does.
 */
async function destroyGroup(group: DeleteGroup, browsing: boolean, anywhere: boolean, failures: BatchFailure[]): Promise<void> {
  try {
    if (!group.client || ((group.stamped || browsing) && group.login
      && useAuthStore.getState().getClientForAccount(group.login) !== group.client)) throw new Error('Not connected');
    const going = anywhere ? group.messages : await stillThere(group, group.client);
    if (going.length > 0) await group.client.batchDeleteEmails(going.map(e => e.id), group.accountId);
    going.forEach(e => group.confirmed.add(e.id));
  } catch (error) {
    if (error instanceof IncompleteDeleteError) {
      group.messages.forEach(e => { if (error.destroyedIds.includes(e.id)) group.confirmed.add(e.id); });
    }
    failures.push({ ids: group.messages.filter(e => !group.confirmed.has(e.id)).map(e => e.id), error });
  }
}

/**
 * The list without the destroyed rows, their selection and their loaded
 * conversation members; with `updateCounts`, the conversations' sizes too.
 */
function withoutDestroyedRows(state: EmailStore, wasDeleted: (email: Email) => boolean, confirmed: Email[], updateCounts: boolean): Partial<EmailStore> {
  const remaining = state.emails.filter(e => !wasDeleted(e));
  const selectedEmailKeys = new Set(state.selectedEmailKeys);
  const removed = new Map<string, Email>();
  const remember = (e: Email) => { removed.set(emailKeyFor(e), e); selectedEmailKeys.delete(emailKeyFor(e)); };
  confirmed.forEach(e => selectedEmailKeys.delete(emailKeyFor(e)));
  state.emails.filter(wasDeleted).forEach(remember);
  const threadEmailsCache = new Map(state.threadEmailsCache);
  const expandedThreadIds = new Set(state.expandedThreadIds);
  for (const [key, members] of threadEmailsCache) {
    const kept = members.filter(e => !wasDeleted(e));
    if (kept.length === members.length) continue;
    members.filter(wasDeleted).forEach(remember);
    if (kept.length) threadEmailsCache.set(key, kept);
    else { threadEmailsCache.delete(key); expandedThreadIds.delete(key); }
  }
  const threadEmailCounts = new Map(state.threadEmailCounts);
  if (updateCounts) {
    const byThread = new Map<string, number>();
    for (const email of removed.values()) byThread.set(threadKeyFor(email), (byThread.get(threadKeyFor(email)) ?? 0) + 1);
    for (const [key, count] of byThread) {
      if (threadEmailCounts.has(key)) threadEmailCounts.set(key, Math.max(0, threadEmailCounts.get(key)! - count));
      if (!remaining.some(e => threadKeyFor(e) === key) && !threadEmailsCache.has(key)) {
        threadEmailCounts.delete(key); expandedThreadIds.delete(key);
      }
    }
  }
  return {
    emails: remaining, selectedEmailKeys,
    selectedEmail: state.selectedEmail && wasDeleted(state.selectedEmail) ? null : state.selectedEmail,
    totalEmails: Math.max(remaining.length, state.totalEmails - (state.emails.length - remaining.length)),
    threadEmailsCache, expandedThreadIds, threadEmailCounts,
  };
}

/**
 * Reads the owners' authoritative counters without switching the current
 * mailbox or using a bare owner cache that can belong to a different
 * authenticated client.
 */
async function refreshDeletedOwners(set: StoreSet, groups: DeleteGroup[], epoch: number): Promise<void> {
  await Promise.all(groups.filter(g => g.confirmed.size + g.gone.size > 0).map(async group => {
    try {
      if (!group.client) return;
      const fresh = await group.client.getMailboxes(group.accountId);
      if (currentStoreEpoch() !== epoch || fresh.length === 0) return;
      if (group.login && useAuthStore.getState().getClientForAccount(group.login) !== group.client) return;
      const owner = group.owner ?? fresh[0]?.accountId;
      const primary = group.client.getAccountId() ? owner === group.client.getAccountId() : !fresh[0]?.isShared;
      const normalized = fresh.filter(m => !owner || m.accountId === owner || (primary && !m.accountId && !m.isShared))
        .map(m => m.isShared ? namespacedFolder(m) : m);
      const merge = (folders: Mailbox[]) => [...folders.filter(m => primary ? m.isShared : m.accountId !== owner), ...normalized];
      set(state => {
        const accountMailboxes = { ...state.accountMailboxes };
        if (group.login) {
          accountMailboxes[group.login] = merge(state.accountMailboxes[group.login] ?? []);
          if (owner) accountMailboxes[sourceMailboxesKey(group.login, owner)] = normalized;
        }
        return { accountMailboxes, mailboxes: useAuthStore.getState().client === group.client ? merge(state.mailboxes) : state.mailboxes };
      });
    } catch (error) {
      // The messages are gone all the same, and counted out already.
      console.error('Failed to read the folders after a delete:', error);
    }
  }));
}

export interface PermanentDeletePlan {
  passedClient: IJMAPClient;
  initial: EmailStore;
  epoch: number;
  isCurrentView: () => boolean;
  failures: BatchFailure[];
  viewClient: IJMAPClient | undefined;
  viewOwner: string | undefined;
  clientFor: (login: string) => IJMAPClient | undefined;
  groups: DeleteGroup[];
  forever: ForeverDelete;
  /** Destroyed in whatever folder they are (Shift+Delete). */
  anywhere: boolean;
}

/** Captures the routing/view snapshot for permanent deletion before plugin approval can yield to navigation. */
export function capturePermanentDeletePlan(get: StoreGet, passedClient: IJMAPClient, keys: Set<string>, forever: ForeverDelete, anywhere: boolean): PermanentDeletePlan {
  const initial = get();
  const epoch = currentStoreEpoch();
  const isSameList = captureEmailListView(get);
  const tabId = useMessageListTabsStore.getState().activeTabId;
  const isCurrentView = () => currentStoreEpoch() === epoch && isSameList()
    && get().viewToken === initial.viewToken && get().searchQuery === initial.searchQuery
    && get().searchFilters === initial.searchFilters && get().searchMailboxId === initial.searchMailboxId
    && useMessageListTabsStore.getState().activeTabId === tabId;
  const { rows: selection, unknown } = resolveSelectionRows(get, keys);
  const foldersOf = (email: Email) => (anywhere ? email : forever.asked.get(emailKeyFor(email)) ?? email).mailboxIds;
  const rows = selection.map(email => withOwnSource(initial, { ...email, mailboxIds: { ...foldersOf(email) }, keywords: { ...email.keywords } }));
  const failures = notFoundFailures(unknown);
  const viewClient = initial.viewingAccountId
    ? useAuthStore.getState().getClientForAccount(initial.viewingAccountId) : passedClient;
  const viewMailbox = mailboxesInView(get()).find(m => m.id === initial.selectedMailbox);
  const viewOwner = viewMailbox?.isShared ? viewMailbox.accountId : undefined;
  const clients = new Map<string, IJMAPClient | undefined>();
  const clientFor = (login: string) => {
    if (!clients.has(login)) clients.set(login, useAuthStore.getState().getClientForAccount(login));
    return clients.get(login);
  };
  const groups = groupForDelete(rows, {
    viewingLogin: initial.viewingAccountId ?? useAuthStore.getState().activeAccountId, viewClient, viewOwner, clientFor,
  });
  const viewerLogin = initial.selectedEmail?.sourceClientAccountId;
  if (viewerLogin) clientFor(viewerLogin);
  return { passedClient, initial, epoch, isCurrentView, failures, viewClient, viewOwner, clientFor, groups, forever, anywhere };
}

/**
 * Permanent deletion has its own confirmation contract; Trash keeps its move path. What is no
 * longer where the question found it stays, and shows the folders it is in now.
 */
export async function permanentlyDeleteSelection(get: StoreGet, set: StoreSet, plan: PermanentDeletePlan): Promise<boolean> {
  const { passedClient, initial, epoch, isCurrentView, failures, viewClient, viewOwner, clientFor, groups, forever, anywhere } = plan;
  if (isCurrentView()) set({ isLoading: true, error: null });
  await Promise.all(groups.map(group => destroyGroup(group, !!initial.viewingAccountId, anywhere, failures)));
  for (const { messages, confirmed, moved, gone } of groups) {
    forever.destroyed.push(...messages.filter(e => confirmed.has(e.id)));
    forever.gone.push(...messages.filter(e => gone.has(e.id)));
    forever.moved.push(...messages.filter(e => moved.has(e.id)));
  }
  const { destroyed } = forever;
  const left = [...destroyed, ...forever.gone];
  const groupOf = (listed: Email) => {
    const email = withOwnSource(initial, listed);
    const stamped = !!email.sourceAccountId;
    const client = stamped ? (email.sourceClientAccountId ? clientFor(email.sourceClientAccountId) : undefined) : viewClient;
    const owner = stamped ? email.sourceAccountId : viewOwner ?? viewClient?.getAccountId();
    return groups.find(g => g.client === client && g.owner === owner);
  };
  const wasDeleted = (listed: Email) => {
    const group = groupOf(listed);
    return !!group && (group.confirmed.has(listed.id) || group.gone.has(listed.id));
  };
  const reconcileList = (updateCounts: boolean) => {
    if (!isCurrentView() || left.length === 0) return;
    set(state => withoutDestroyedRows(state, wasDeleted, left, updateCounts));
  };
  if (isCurrentView() && forever.moved.length > 0) set(state => withFolders(state, listed => groupOf(listed)?.moved.get(listed.id)));
  if (currentStoreEpoch() === epoch && destroyed.length > 0) {
    // Attribute undecorated rows to their captured login even if another login is now active.
    const counterRows = groups.flatMap(g => g.messages.filter(e => g.confirmed.has(e.id))
      .map(e => ({ ...e, sourceClientAccountId: g.login ?? undefined })));
    set(state => applyBatchMailboxCounterUpdate(state, counterRows, (mb, group) => countOut(mb, group, knownMessages(state))));
  }
  reconcileList(true);
  if (left.length > 0) {
    void emailHooks.onAfterEmailDelete.emit({ emailIds: [...new Set(left.map(e => e.id))], permanent: true });
    noteDraftsDeleted({ ids: [...new Set(left.map(e => e.id))] });
  }

  await refreshDeletedOwners(set, groups, epoch);
  // Only refill a fully deleted page. A partial page must keep its unresolved
  // rows for retry; neither a refresh nor reconciliation restores cleared selections.
  if (left.length > 0 && failures.length === 0 && isCurrentView() && get().hasMoreEmails) {
    try { await get().refreshCurrentMailbox(viewClient ?? passedClient); }
    catch (error) { console.error('Failed to refill the list after a delete:', error); }
    reconcileList(false);
  }
  const error = failures.length > 0 ? batchFailureMessage(failures, 'delete') : null;
  if (isCurrentView()) set({ isLoading: false, error });
  if (error && currentStoreEpoch() === epoch) forever.failure = error;
  return failures.length === 0;
}
