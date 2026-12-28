import { namespacedFolder } from "@/stores/email/routing";
import { ArchiveEmailsError } from "@/lib/jmap/archive-error";
import type { Email, Mailbox } from "@/lib/jmap/types";
import type { IJMAPClient } from "@/lib/jmap/client-interface";
import { useSettingsStore } from "@/stores/settings-store";
import { allowEmailMove, emitEmailMove } from "@/lib/plugin-mail-hooks";
import { emailKeyFor, threadKeyFor } from "@/lib/thread-utils";
import { jmapIdOf } from "@/lib/unified-mailbox";
import { useAuthStore } from "@/stores/auth-store";
import { currentStoreEpoch } from "@/lib/store-epoch";
import { isArchiveActionEnabled } from "@/lib/archive-gate";
import { ArchiveMailboxNotFoundError, archiveAggregateSelection, archiveTarget, ensureArchiveMailbox, findArchiveMailbox } from "@/stores/email/archive";
import { captureEmailListView } from "@/stores/email/list-requests";
import { moveSourceMailboxId } from "@/stores/email/moves";
import { isAggregateListView, resolveEmailActionContext } from "@/stores/email/routing";
import { ruleKeys } from "@/stores/email/row-where";
import { resolveSelectedEmails, resolveSelectionRows } from "@/stores/email/source-batches";
import type { EmailStore, StoreGet, StoreSet } from "@/stores/email/types";

/**
 * The messages of one owner a batch archive files together. A JMAP id is
 * only unique within its owning account, so a group is keyed by the reaching
 * client as well as the owner account, delegated owners included.
 */
type ArchiveGroup = ReturnType<typeof resolveEmailActionContext> & {
  emails: Email[];
  loginId: string | null;
  stamped: boolean;
  updatedIds: Set<string>;
  createdArchive: boolean;
  move?: Parameters<typeof allowEmailMove>[0];
  hookMailboxes?: Mailbox[];
};

/** How the user files archived mail (by year, by month, or flat). */
type ArchiveMode = ReturnType<typeof useSettingsStore.getState>['archiveMode'];

/** What a batch archive collects while its groups run. */
interface ArchiveRun {
  failures: Error[];
  stoppedByPlugin: boolean;
}

/** The selected messages by reaching client and owner; messages of a login gone are failures. */
function groupForArchive(selected: Email[], client: IJMAPClient, clientForSource: (loginId: string) => IJMAPClient | undefined, run: ArchiveRun, get: StoreGet): ArchiveGroup[] {
  const groups: ArchiveGroup[] = [];
  for (const email of selected) {
    const stamped = !!(email.sourceClientAccountId && email.sourceAccountId);
    if (stamped && !clientForSource(email.sourceClientAccountId!)) {
      run.failures.push(new Error('Email account is not connected - cannot archive email'));
      continue;
    }
    const context = resolveEmailActionContext(get, email, client);
    // Merge stamped and unstamped rows of the same primary account too.
    context.accountId ??= context.client.getAccountId()
      || context.mailboxes.find(m => !m.isShared)?.accountId;
    const group = groups.find(g => g.client === context.client && g.accountId === context.accountId);
    if (group) {
      group.emails.push(email);
      group.stamped ||= stamped;
    } else groups.push({
      ...context, emails: [email], stamped, updatedIds: new Set(), createdArchive: false,
      loginId: email.sourceClientAccountId ?? get().viewingAccountId ?? useAuthStore.getState().activeAccountId,
    });
  }
  return groups;
}

/**
 * The group's own folders. A primary-account action can start with the
 * merged sidebar list: only this owner's folders are kept. Older own-folder
 * objects may lack accountId, whereas delegated folders always name their
 * owner.
 */
function ownerFolders(group: ArchiveGroup, folders: Mailbox[]): Mailbox[] {
  const primaryOwner = !group.accountId || group.accountId === group.client.getAccountId();
  return folders
    .filter(m => group.accountId
      ? m.accountId === group.accountId || (primaryOwner && !m.accountId && !m.isShared)
      : !m.isShared)
    .map(m => m.isShared ? namespacedFolder(m) : m.accountId ? m : { ...m, accountId: group.accountId });
}

/** Files one group into its owner's Archive, asking and telling the move hooks. */
async function archiveGroup(get: StoreGet, group: ArchiveGroup, selectedMailbox: string, mode: ArchiveMode, run: ArchiveRun): Promise<void> {
  try {
    // The owner-only cache is ambiguous across servers/logins. Stamped
    // selections resolve folders through their authenticated client instead.
    let mailboxes = ownerFolders(group, group.stamped
      ? await group.client.getMailboxes(group.accountId)
      : group.mailboxes);
    const archive = await ensureArchiveMailbox({
      client: group.client, mailboxes, selectedMailboxId: selectedMailbox,
      accountId: group.accountId,
      refresh: async () => {
        mailboxes = ownerFolders(group, await group.client.getMailboxes(group.accountId));
        group.createdArchive = !!findArchiveMailbox(mailboxes, selectedMailbox, group.accountId);
        return mailboxes;
      },
    });
    if (!archive) {
      run.stoppedByPlugin = true;
      return;
    }
    if (archive.myRights?.mayReadItems === false || archive.myRights?.mayAddItems === false) {
      throw new ArchiveMailboxNotFoundError();
    }
    group.hookMailboxes = [...mailboxes, archive];
    group.move = {
      emailIds: [...new Set(group.emails.map(e => e.id))],
      fromMailboxId: moveSourceMailboxId(get, group.emails, group.hookMailboxes),
      toMailboxId: archive.id,
    };
    if (!(await allowEmailMove(group.move, group.hookMailboxes))) {
      run.stoppedByPlugin = true;
      return;
    }
    // Store-side shared folders may be namespaced; year/month lookup needs
    // the server's bare parent ids so existing subfolders can be reused.
    const jmapMailboxes = mailboxes.map(m => m.originalId ? {
      ...m, id: m.originalId,
      parentId: m.parentId?.startsWith(`${m.accountId}:`)
        ? m.parentId.slice(`${m.accountId}:`.length) : m.parentId,
    } : m);
    await group.client.batchArchiveEmails(
      group.emails.map(e => ({ id: e.id, receivedAt: e.receivedAt })),
      jmapIdOf(archive), mode, jmapMailboxes, group.accountId ?? archive.accountId,
    );
    group.emails.forEach(e => group.updatedIds.add(e.id));
  } catch (error) {
    if (error instanceof ArchiveEmailsError) {
      // Only accept confirmations belonging to this request's owner.
      group.emails.forEach(e => {
        if (error.updatedIds.includes(e.id)) group.updatedIds.add(e.id);
      });
    }
    run.failures.push(error instanceof Error ? error : new Error('Failed to archive emails'));
  }
  if (group.move && group.hookMailboxes && group.updatedIds.size > 0) {
    emitEmailMove({ ...group.move, emailIds: [...group.updatedIds] }, group.hookMailboxes);
  }
}

/** The list without the archived rows, their selection and the conversations they left. */
function withoutArchivedRows(state: EmailStore, wasArchived: (email: Email) => boolean, confirmedEmails: Email[]): Partial<EmailStore> {
  const remaining = state.emails.filter(e => !wasArchived(e));
  const remainingKeys = new Set(remaining.map(emailKeyFor));
  const selectedEmailKeys = new Set(state.selectedEmailKeys);
  for (const email of confirmedEmails) selectedEmailKeys.delete(emailKeyFor(email));
  const changedThreads = new Set(confirmedEmails.map(threadKeyFor));
  state.emails.filter(wasArchived).forEach(e => {
    changedThreads.add(threadKeyFor(e));
    selectedEmailKeys.delete(emailKeyFor(e));
  });
  const remainingThreads = new Set(remaining.map(threadKeyFor));
  const threadEmailsCache = new Map(state.threadEmailsCache);
  for (const [key, members] of threadEmailsCache) {
    const cached = members.filter(e => !wasArchived(e));
    if (cached.length === members.length) continue;
    changedThreads.add(key);
    members.filter(wasArchived).forEach(e => selectedEmailKeys.delete(emailKeyFor(e)));
    if (cached.length) threadEmailsCache.set(key, cached);
    else threadEmailsCache.delete(key);
  }
  return {
    emails: remaining,
    totalEmails: Math.max(remaining.length, state.totalEmails - (state.emails.length - remaining.length)),
    selectedEmailKeys,
    selectedEmail: state.selectedEmail && wasArchived(state.selectedEmail) ? null : state.selectedEmail,
    threadEmailsCache,
    expandedThreadIds: new Set([...state.expandedThreadIds].filter(key =>
      !changedThreads.has(key) || remainingThreads.has(key) || threadEmailsCache.has(key))),
    retainedInViewIds: new Set([...state.retainedInViewIds].filter(key =>
      !confirmedEmails.some(e => emailKeyFor(e) === key) || remainingKeys.has(key))),
  };
}

/**
 * Reads the folders of every owner that archived something (or got a new
 * Archive, as upstream's create-and-refresh path did) and puts them in the
 * owner's and the login's lists, even if another owner failed.
 */
async function refreshArchivedOwners(groups: ArchiveGroup[], epoch: number, run: ArchiveRun, set: StoreSet): Promise<void> {
  await Promise.all(groups.filter(g => g.updatedIds.size > 0 || g.createdArchive).map(async group => {
    try {
      const fresh = await group.client.getMailboxes(group.accountId);
      if (currentStoreEpoch() !== epoch || fresh.length === 0) return;
      const owner = group.accountId ?? fresh[0]?.accountId;
      const primary = group.client.getAccountId()
        ? group.client.getAccountId() === owner
        : !fresh[0]?.isShared;
      const normalized = fresh.filter(m => !owner || !m.accountId || m.accountId === owner).map(m => m.isShared ? namespacedFolder(m) : m);
      set(state => {
        const accountMailboxes = { ...state.accountMailboxes };
        if (owner) accountMailboxes[owner] = normalized;
        // Login caches may contain both personal and delegated folders.
        // Replace this owner only, preserving the rest of that folder tree.
        const mergeOwner = (folders: Mailbox[]) => [
          ...folders.filter(m => primary ? m.isShared : m.accountId !== owner), ...normalized,
        ];
        if (group.loginId) {
          accountMailboxes[group.loginId] = mergeOwner(state.accountMailboxes[group.loginId] ?? []);
        }
        const activeClient = useAuthStore.getState().getClientForAccount(useAuthStore.getState().activeAccountId ?? '');
        return {
          accountMailboxes,
          mailboxes: activeClient === group.client
            ? mergeOwner(state.mailboxes)
            : state.mailboxes,
        };
      });
    } catch (error) {
      console.error('Failed to refresh mailboxes after archive:', error);
      run.failures.push(error instanceof Error ? error : new Error('Failed to refresh mailboxes after archive'));
    }
  }));
}

/**
 * The list after a refresh with the rows that failed to archive back in it,
 * selected: a refreshed first page can omit a failed selected row (or return
 * an equal raw id from another owner). Failed objects and their account-aware
 * selection stay, selected expanded-thread members included.
 */
function withFailedRowsKept(state: EmailStore, failedEmails: Email[], failedRows: Email[], failedThreads: Array<[string, Email[]]>, tick = true): Partial<EmailStore> {
  const sameEmail = (a: Email, b: Email) => emailKeyFor(a) === emailKeyFor(b);
  const emails = state.emails.map(e => failedEmails.find(f => sameEmail(e, f)) ?? e);
  for (const failed of failedRows) {
    if (!emails.some(e => sameEmail(e, failed))) emails.push(failed);
  }
  const threadEmailsCache = new Map(state.threadEmailsCache);
  for (const [key, members] of failedThreads) {
    const merged = new Map(members.map(e => [emailKeyFor(e), e]));
    for (const e of threadEmailsCache.get(key) ?? []) merged.set(emailKeyFor(e), e);
    for (const e of failedEmails) {
      if (threadKeyFor(e) === key) merged.set(emailKeyFor(e), e);
    }
    threadEmailsCache.set(key, [...merged.values()]);
  }
  return {
    emails,
    totalEmails: Math.max(state.totalEmails, emails.length),
    // Ticked rows that failed stay ticked; named messages never were.
    selectedEmailKeys: tick ? new Set([...state.selectedEmailKeys, ...failedEmails.map(emailKeyFor)]) : state.selectedEmailKeys,
    threadEmailsCache,
  };
}

/**
 * Archives the selection of a list of one account (or the messages `keys` names), each owner
 * into its own Archive. `view`: the list the user was asked in, when another is on screen by now.
 */
async function archiveSelection(client: IJMAPClient, set: StoreSet, get: StoreGet, keys?: Set<string>, view?: EmailStore): Promise<boolean> {
  const list = view ?? get();
  const from: StoreGet = () => list;
  const { selectedMailbox } = list;
  const selected = resolveSelectedEmails({ ...list, selectedEmailKeys: keys ?? list.selectedEmailKeys });
  if (selected.length === 0) return true;
  const listKeys = new Set(list.emails.map(emailKeyFor));
  const run: ArchiveRun = { failures: [], stoppedByPlugin: false };
  const sourceClients = new Map<string, IJMAPClient | undefined>();
  const clientForSource = (loginId: string) => {
    if (!sourceClients.has(loginId)) {
      sourceClients.set(loginId, useAuthStore.getState().getClientForAccount(loginId));
    }
    return sourceClients.get(loginId);
  };
  const viewerLoginId = list.selectedEmail?.sourceClientAccountId;
  if (viewerLoginId) clientForSource(viewerLoginId);
  const groups = groupForArchive(selected, client, clientForSource, run, from);

  const isCurrentView = view ? () => false : captureEmailListView(get);
  const epoch = currentStoreEpoch();
  const unstampedContext = resolveEmailActionContext(from, {}, client);
  const unstampedOwner = unstampedContext.accountId ?? unstampedContext.client.getAccountId()
    ?? unstampedContext.mailboxes.find(m => !m.isShared)?.accountId;
  // Match the actual authenticated client and owner, including an unstamped
  // list row whose open viewer carries source stamps for that same account.
  const groupForEmail = (email: Email) => {
    const stamped = !!(email.sourceClientAccountId && email.sourceAccountId);
    const actionClient = stamped
      ? clientForSource(email.sourceClientAccountId!)
      : unstampedContext.client;
    const owner = stamped ? email.sourceAccountId : unstampedOwner;
    return groups.find(g => g.client === actionClient && g.accountId === owner);
  };
  const mode = useSettingsStore.getState().archiveMode;
  if (isCurrentView()) set({ isLoading: true, error: null });
  await Promise.all(groups.map(group => archiveGroup(from, group, selectedMailbox, mode, run)));

  const confirmedEmails = groups.flatMap(g => g.emails.filter(e => g.updatedIds.has(e.id)));
  const wasArchived = (email: Email) => groupForEmail(email)?.updatedIds.has(email.id) ?? false;
  const failedEmails = selected.filter(e => !wasArchived(e));
  if (isCurrentView() && confirmedEmails.length > 0) {
    set(state => withoutArchivedRows(state, wasArchived, confirmedEmails));
  }

  await refreshArchivedOwners(groups, epoch, run, set);
  if (confirmedEmails.length > 0 && isCurrentView()) {
    const failedKeys = new Set(failedEmails.map(emailKeyFor));
    const failedRows = failedEmails.filter(e => listKeys.has(emailKeyFor(e)));
    const failedThreads = [...get().threadEmailsCache].filter(([, members]) =>
      members.some(e => failedKeys.has(emailKeyFor(e))));
    try {
      await get().refreshCurrentMailbox(client);
    } catch (error) {
      run.failures.push(error instanceof Error ? error : new Error('Failed to refresh emails after archive'));
    }
    if (isCurrentView() && failedEmails.length > 0) {
      set(state => withFailedRowsKept(state, failedEmails, failedRows, failedThreads, !keys));
    }
  }

  // Publish after refresh so a successful refresh cannot erase the archive
  // failure, and reject so the existing bulk-action toast reports it.
  const { failures } = run;
  const error = failures.length === 1 ? failures[0]
    : failures.length > 1 ? new Error(failures.map(e => e.message).join('; ')) : null;
  if (isCurrentView()) set({ isLoading: false, error: error?.message ?? null });
  if (error) throw error;
  return !run.stoppedByPlugin;
}

export function createArchiveSlice(set: StoreSet, get: StoreGet): Pick<EmailStore, 'batchArchive'> {
  return {
    // `keys`: the messages to archive (a conversation row's) in place of the
    // ticked rows, whose ticks it leaves alone.
    batchArchive: async (client, target, named, view): Promise<boolean> => {
      if (!isArchiveActionEnabled()) return false;
      if (target) return archiveTarget(get, client, target);
      const from: StoreGet = view ? () => view : get;
      // The ticks as the conversation rule lets Archive take them.
      const keys = named ?? ruleKeys(from, client, 'archive');
      if ((keys ?? from().selectedEmailKeys).size === 0) return true;
      if (isAggregateListView(from)) {
        // The listed rows and the members of expanded threads the selection
        // names; a selected row found in neither is reported (resolveSelectionRows).
        const { rows, unknown } = resolveSelectionRows(from, keys);
        return archiveAggregateSelection(get, set, client, rows, unknown, view);
      }
      return archiveSelection(client, set, get, keys, view);
    },
  };
}
