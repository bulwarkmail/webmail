import { captureListPlace } from "@/stores/email/asked-view";
import { listLoading, setForThisLogin } from "@/stores/email/list-requests";
import { isSharedOut } from '@/lib/mailbox-shared-out';
import { ArchiveEmailsError } from "@/lib/jmap/archive-error";
import type { Email, Mailbox } from "@/lib/jmap/types";
import type { IJMAPClient } from "@/lib/jmap/client-interface";
import { useSettingsStore } from "@/stores/settings-store";
import type { ArchiveMode } from "@/stores/settings-state";
import { isFilterEmpty } from "@/lib/jmap/search-utils";
import { allowEmailMove, createMailboxWithHooks, emitEmailMove } from "@/lib/plugin-mail-hooks";
import { emailKeyFor } from "@/lib/thread-utils";
import { jmapIdOf } from "@/lib/unified-mailbox";
import { isArchiveActionEnabled } from "@/lib/archive-gate";
import { moveSourceMailboxId } from "@/stores/email/moves";
import { isClientOnScreen, loginClient, mailboxesInView, resolveActionClient } from "@/stores/email/routing";
import { dropFromSelection } from "@/stores/email/row-patches";
import type { BatchFailure, SourceBatch } from "@/stores/email/source-batches";
import { batchFailureMessage, groupBySource, isOneOfRows, notFoundFailures, sourceBatchClient, sourceRowKey } from "@/stores/email/source-batches";
import { setEmailState } from "@/stores/email/store-handle";
import type { BatchActionTarget, EmailStore, StoreGet, StoreSet } from "@/stores/email/types";

/**
 * Thrown by archive actions when no archive folder exists in the target
 * account. Callers map it to the translated
 * `email_viewer.archive_mailbox_not_found` toast; a silent return left the
 * user with a shortcut/button that did nothing. (#578)
 */
export class ArchiveMailboxNotFoundError extends Error {
  constructor() {
    super('Archive mailbox not found - cannot archive email');
    this.name = 'ArchiveMailboxNotFoundError';
  }
}

/**
 * Archive folder for a single-email or batch archive.
 *
 * `accountId` pins the owning account (unified view). Otherwise the selected
 * mailbox decides: a shared/group folder scopes the lookup to its owner, an own
 * folder to non-shared mailboxes. The user's own Archive is listed first in the
 * merged own+shared list, so an unscoped `find` would pair the shared owner's
 * accountId with a foreign mailbox id and Stalwart rejects the move. (#889)
 *
 * The folder with the archive role; one merely named "Archive" only without it.
 */
export function findArchiveMailbox(
  mailboxes: Mailbox[],
  selectedMailboxId: string | null | undefined,
  accountId?: string,
): Mailbox | undefined {
  const viewMailbox = mailboxes.find(m => m.id === selectedMailboxId);
  const scopeId = accountId ?? (viewMailbox?.isShared ? viewMailbox.accountId : undefined);
  const inScope = mailboxes.filter(m => (scopeId ? m.accountId === scopeId : !m.isShared));
  return inScope.find(m => m.role === 'archive') ?? inScope.find(m => m.name.toLowerCase() === 'archive');
}

/**
 * Archive folder for the action, created when the account has none.
 *
 * Stalwart's default folder set has no archive-role mailbox, so on a fresh
 * account the Archive button and shortcut only raised the not-found toast.
 * The folder is created in the account the action targets (see
 * findArchiveMailbox) with the `archive` role, so the sidebar shows it under
 * its translated name and other clients recognise it. `refresh` reloads the
 * mailbox list so the caller gets the store's own object (namespaced id,
 * `originalId`) rather than the bare one Mailbox/set returned. (#578)
 */
export async function ensureArchiveMailbox(opts: {
  client: IJMAPClient;
  mailboxes: Mailbox[];
  selectedMailboxId: string | null | undefined;
  accountId?: string;
  refresh: () => Promise<Mailbox[]>;
}): Promise<Mailbox | null> {
  // The admin turned the Archive action off (#1257): never archive, never create the folder.
  if (!isArchiveActionEnabled()) return null;
  const existing = findArchiveMailbox(opts.mailboxes, opts.selectedMailboxId, opts.accountId);
  if (existing) return existing;

  const viewMailbox = opts.mailboxes.find(m => m.id === opts.selectedMailboxId);
  const scopeId = opts.accountId ?? (viewMailbox?.isShared ? viewMailbox.accountId : undefined);
  const mailCapability = opts.client.getAccountCapability('urn:ietf:params:jmap:mail', scopeId) as
    { mayCreateTopLevelMailbox?: boolean } | undefined;
  // Only an explicit account-level denial prevents creating the root Archive.
  // Existing Archives (and their year/month child folders) are unaffected.
  if (mailCapability?.mayCreateTopLevelMailbox === false) throw new ArchiveMailboxNotFoundError();
  // null: a plugin refused the new folder (and said why).
  if (!(await createMailboxWithHooks(opts.client, 'Archive', undefined, scopeId, { role: 'archive' }))) return null;

  const created = findArchiveMailbox(await opts.refresh(), opts.selectedMailboxId, opts.accountId);
  if (!created) throw new ArchiveMailboxNotFoundError();
  return created;
}

/**
 * batchArchive for messages a caller names (a plugin's batch over search
 * results): one login and account, its folders read from the server, the
 * Archive found or made like for the selection, archiveMode honoured, the
 * move hooks asked and told. The moved rows leave the open list.
 */
export async function archiveTarget(get: StoreGet, client: IJMAPClient, target: BatchActionTarget): Promise<boolean> {
  // The answer is about this login: after an account switch it touches nothing.
  const write = setForThisLogin(setEmailState);
  const emails = target.emails ?? [];
  if (emails.length === 0) return true;
  const own = async () => (await target.client.getMailboxes(target.accountId)).filter(m => !m.isShared);
  let mailboxes = await own();
  const archive = await ensureArchiveMailbox({
    client: target.client, mailboxes, selectedMailboxId: null, accountId: target.accountId,
    refresh: async () => (mailboxes = await own()),
  });
  if (!archive) return false;
  // Never into an Archive someone else reads (or a year or month folder of
  // it): the share map isn't in the folder list, so the server is asked.
  if (!target.userArchive && await isSharedOut(target.client, [...mailboxes, archive], jmapIdOf(archive), target.accountId, { descendants: true })) {
    throw new Error('The Archive folder is shared with other people');
  }
  const hookMailboxes = [...mailboxes.filter(m => m.id !== archive.id), archive];
  const move = { emailIds: [...new Set(emails.map(e => e.id))], fromMailboxId: moveSourceMailboxId(get, emails, mailboxes), toMailboxId: archive.id };
  if (!(await allowEmailMove(move, hookMailboxes))) return false;
  await target.client.batchArchiveEmails(
    emails.map(e => ({ id: e.id, receivedAt: e.receivedAt })),
    jmapIdOf(archive), useSettingsStore.getState().archiveMode, mailboxes, target.accountId,
  );
  emitEmailMove(move, hookMailboxes);
  const moved = new Set(move.emailIds);
  // The rows leave the open list only where they no longer belong: not the
  // Archive itself (or a year or month folder in it), not a search, which
  // still finds them. Elsewhere the refresh below settles the rest.
  const state = get();
  const archiveTree = new Set([archive.id]);
  for (let grew = true; grew;) {
    grew = false;
    for (const m of [...state.mailboxes, ...mailboxes]) {
      if (m.parentId && archiveTree.has(m.parentId) && !archiveTree.has(m.id)) { archiveTree.add(m.id); grew = true; }
    }
  }
  const searching = !!state.searchQuery || !isFilterEmpty(state.searchFilters);
  const stillListed = searching || (!!state.selectedMailbox && archiveTree.has(state.selectedMailbox));
  if (!stillListed) {
    write(current => ({
      emails: current.emails.filter(e => !moved.has(e.id)),
      selectedEmailKeys: dropFromSelection(current, e => moved.has(e.id)),
    }));
  }
  if (!get().isUnifiedView) await get().refreshCurrentMailbox(client);
  // The folders' message and unread counts changed.
  await get().fetchMailboxes(client);
  return true;
}

/**
 * Archives one source group of an aggregate selection into its account's own
 * Archive, read through its own login (created when the account has none, as
 * the folder view does: Stalwart makes no Archive) and asking the plugins
 * about that Archive. Resolves with the messages archived, the failure (an
 * archive that failed part way names the messages it did move) and whether
 * a plugin stopped it.
 */
async function archiveBatch(get: StoreGet, set: StoreSet, batch: SourceBatch<Email>, passedClient: IJMAPClient, selectedMailbox: string | null, mode: ArchiveMode): Promise<{ archived: Email[]; failure: BatchFailure | null; stopped: boolean }> {
  const client = sourceBatchClient(get, batch, passedClient);
  let move: Parameters<typeof allowEmailMove>[0] | null = null;
  let hookMailboxes: Mailbox[] = [];
  try {
    if (!client) throw new Error('Not connected');
    // The source's folders as its login reads them now, by the server's own
    // ids: batchArchiveEmails finds year/month folders by their parent's id
    // there, not by the store's namespaced one.
    const folders = async (refresh: boolean): Promise<Mailbox[]> => {
      if (!batch.accountId) {
        if (refresh) await refreshMailboxesForViewingAccount(get, set, passedClient);
        return mailboxesInView(get());
      }
      return (await client.getMailboxes(batch.accountId)).map((m) => (m.originalId && m.accountId ? {
        ...m, id: m.originalId,
        parentId: m.parentId?.startsWith(`${m.accountId}:`) ? m.parentId.slice(m.accountId.length + 1) : m.parentId,
      } : m));
    };
    let mailboxes = await folders(false);
    const archive = await ensureArchiveMailbox({
      client, mailboxes, selectedMailboxId: selectedMailbox, accountId: batch.accountId,
      refresh: async () => (mailboxes = await folders(true)),
    });
    if (!archive) return { archived: [], failure: null, stopped: true };
    if (archive.myRights?.mayAddItems === false) throw new ArchiveMailboxNotFoundError();
    hookMailboxes = [...mailboxes, archive];
    move = {
      emailIds: [...new Set(batch.ids)],
      fromMailboxId: moveSourceMailboxId(get, batch.messages, hookMailboxes),
      toMailboxId: archive.id,
    };
    if (!(await allowEmailMove(move, hookMailboxes))) return { archived: [], failure: null, stopped: true };
    await client.batchArchiveEmails(
      batch.messages.map(e => ({ id: e.id, receivedAt: e.receivedAt })),
      jmapIdOf(archive),
      mode,
      mailboxes,
      archive.accountId,
    );
    emitEmailMove(move, hookMailboxes);
    return { archived: batch.messages, failure: null, stopped: false };
  } catch (error) {
    const moved = new Set(error instanceof ArchiveEmailsError ? error.updatedIds : []);
    if (move && moved.size > 0) emitEmailMove({ ...move, emailIds: move.emailIds.filter(id => moved.has(id)) }, hookMailboxes);
    return {
      archived: batch.messages.filter(e => moved.has(e.id)),
      failure: { ids: batch.ids.filter(id => !moved.has(id)), error },
      stopped: false,
    };
  }
}

/**
 * The list without `rows` (by source row key, `keys`): out of the list, the
 * selection, the viewer and expanded threads; a thread with no member left
 * folds.
 */
function withoutSourceRows(state: EmailStore, rows: Email[], keys: Set<string>): Partial<EmailStore> {
  const selectedEmailKeys = new Set(state.selectedEmailKeys);
  for (const email of rows) selectedEmailKeys.delete(emailKeyFor(email));
  const threadEmailsCache = new Map(state.threadEmailsCache);
  const expandedThreadIds = new Set(state.expandedThreadIds);
  for (const [key, members] of threadEmailsCache) {
    const kept = members.filter(e => !keys.has(sourceRowKey(e)));
    if (kept.length === members.length) continue;
    if (kept.length > 0) threadEmailsCache.set(key, kept);
    else {
      threadEmailsCache.delete(key);
      expandedThreadIds.delete(key);
    }
  }
  return {
    emails: state.emails.filter(e => !keys.has(sourceRowKey(e))),
    selectedEmail: isOneOfRows(state.selectedEmail, keys) ? null : state.selectedEmail,
    selectedEmailKeys,
    threadEmailsCache,
    expandedThreadIds,
  };
}

/**
 * Batch archive in a list that mixes accounts: each login and account
 * archives into its own Archive. One Archive for the whole selection moved
 * every message by its id in that Archive's account, where the ids of the
 * other accounts' messages name unrelated messages - or none. The rows that
 * were archived leave the list, the selection, the viewer and expanded
 * threads; the others stay and the failure is reported through `error`,
 * `notFound` selection keys (resolveSelectionRows) included. Throws when
 * nothing was archived; resolves false when a plugin stopped a group.
 *
 * Each group reads its folders through its own login and creates its Archive
 * when the account has none, as the folder view does (Stalwart makes no
 * Archive). Plugins are asked per group, each about its own Archive.
 * `view`: the list the user was asked in, when another is on screen by now.
 */
export async function archiveAggregateSelection(get: StoreGet, set: StoreSet, passedClient: IJMAPClient, selected: Email[], notFound: string[] = [], view?: EmailStore): Promise<boolean> {
  // The answer is about this login: after an account switch it touches nothing.
  const write = setForThisLogin(setEmailState);
  if (selected.length === 0 && notFound.length === 0) return true;
  const mode = useSettingsStore.getState().archiveMode;
  const from: StoreGet = view ? () => view : get;
  const { selectedMailbox } = from();
  const isShown = view ? () => false : captureListPlace(get);
  const loading = listLoading(get, isShown());
  set({ ...loading(true), error: null });

  const archived: Email[] = [];
  const failures: BatchFailure[] = [];
  let stoppedByPlugin = false;
  await Promise.all(groupBySource(selected).map(async (batch) => {
    const outcome = await archiveBatch(from, set, batch, passedClient, selectedMailbox, mode);
    archived.push(...outcome.archived);
    if (outcome.failure) failures.push(outcome.failure);
    if (outcome.stopped) stoppedByPlugin = true;
  }));
  failures.push(...notFoundFailures(notFound));

  const error = failures.length > 0 ? batchFailureMessage(failures, 'archive') : null;
  if (archived.length === 0) {
    write({ error, ...loading(false) });
    if (failures.length > 0) throw failures[0].error;
    return false;
  }
  const archivedKeys = new Set(archived.map(sourceRowKey));
  write((state) => ({ ...(isShown() ? withoutSourceRows(state, archived, archivedKeys) : {}), ...loading(false), error }));

  // A year/month archive can create new sub-folders.
  await refreshMailboxesForViewingAccount(get, set, passedClient);
  await get().refreshCurrentMailbox(passedClient);
  return !stoppedByPlugin;
}

/**
 * After a mailbox-list mutation (create/rename/delete/etc.), refresh the
 * cache for whichever account we're operating on. Writes the result to the
 * standard `mailboxes` slot for the active account, or the per-account
 * cache for non-active accounts so the Pro sidebar stays in sync.
 */
export async function refreshMailboxesForViewingAccount(get: StoreGet, set: StoreSet, fallbackClient: IJMAPClient): Promise<void> {
  // A fetch through a login not on screen has nothing to show here (isClientOnScreen).
  if (!isClientOnScreen(get, fallbackClient)) return;
  // The answer is about this login: after an account switch it touches nothing.
  const write = setForThisLogin(setEmailState);
  const viewingId = get().viewingAccountId;
  try {
    // Never another login's folders under the browsed login's name.
    const client = resolveActionClient(get, fallbackClient);
    const mailboxes = await client.getMailboxes();
    if (viewingId) {
      // Kept per login, so it is written under that login also after an
      // account switch, as long as that login is still signed in.
      if (loginClient(viewingId) !== client) return;
      set((state) => ({
        accountMailboxes: { ...state.accountMailboxes, [viewingId]: mailboxes },
      }));
    } else {
      write({ mailboxes });
    }
  } catch (error) {
    console.error('Failed to refresh mailboxes after mutation:', error);
  }
}
