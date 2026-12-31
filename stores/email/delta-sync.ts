import { trashIds as folderTrashIds } from '@/lib/folder-trash';
import { KEYWORD_DRAFT } from "@/lib/jmap/patch-pointer";
import type { Email, Mailbox } from "@/lib/jmap/types";
import type { IJMAPClient } from "@/lib/jmap/client-interface";
import { orderKeywords } from "@/lib/message-list-order";
import { isFilterEmpty } from "@/lib/jmap/search-utils";
import { emailHooks } from "@/lib/plugin-hooks";
import { emailSummary } from "@/lib/plugin-projection";
import { threadKeyFor } from "@/lib/thread-utils";
import { folderListFilter, noteDraftChanges, withDraftChanges } from "@/stores/email/folder-list";
import { captureEmailListQuery } from "@/stores/email/list-requests";
import { mailboxesInView, resolveActionClient } from "@/stores/email/routing";
import { prepareFetchedRows } from "@/stores/email/scheduled";
import type { EmailStore, StoreGet, StoreSet } from "@/stores/email/types";

// Upper bound on the ids one Email/changes delta may report before the list
// is re-queried instead: past this a first-page fetch is cheaper than
// resolving every id. Also passed as `maxChanges`, so the server signals
// `hasMoreChanges` rather than returning a huge delta.
const EMAIL_DELTA_MAX_CHANGES = 200;

// Ids outside the loaded list (created, or updated elsewhere) that are
// resolved to see whether they entered the folder; more than this and the
// refresh path is used directly.
const EMAIL_DELTA_MAX_CANDIDATES = 50;

/**
 * The folder list a delta can patch, or null: anything but the plain folder
 * list the baseline was taken for is refreshed the old way. A server-side
 * filter (search, tag, category tab) cannot be re-evaluated from a list of
 * changed ids, and the unified / cross-account views fan out over several
 * accounts; a client without Email/changes can't send one.
 */
function deltaTarget(get: StoreGet, s: EmailStore, client: IJMAPClient): { sync: NonNullable<EmailStore['emailListSync']>; mailboxes: Mailbox[]; mailbox: Mailbox | undefined; effectiveClient: IJMAPClient } | null {
  const sync = s.emailListSync;
  if (!sync) return null;
  if (
    s.isUnifiedView ||
    s.isScheduledView ||
    s.oldRows ||
    s.selectedKeyword ||
    s.searchQuery ||
    !isFilterEmpty(s.searchFilters) ||
    s.selectedMailbox !== sync.mailboxId
  ) {
    return null;
  }
  const mailboxes = mailboxesInView(get());
  const mailbox = mailboxes.find((mb) => mb.id === sync.mailboxId);
  if (folderListFilter(get, mailbox, s)) return null;
  const effectiveClient = resolveActionClient(get, client);
  if (!effectiveClient.hasClientFeature('emailChanges')) return null;
  // A baseline holds only for the account it was taken in. Folder ids repeat
  // across accounts (every Stalwart Inbox is "a"), so rows restored for the
  // wrong login passed the folder check above and were caught up against
  // this account's state, which kept them on screen (#2129).
  // The account as the list's loads record it (fetchFolderFirstPage).
  const accountId = (mailbox?.isShared ? mailbox.accountId : undefined) ?? effectiveClient.getAccountId();
  if (sync.accountId !== accountId) return null;
  return { sync, mailboxes, mailbox, effectiveClient };
}

/**
 * Whether another client changed the read/star/tag state a keyword order
 * (#718) sorts on: the row may now belong past the loaded part of the list
 * and an unloaded one in its place, which patching rows in place cannot show.
 */
function keywordOrderMoved(s: EmailStore, updatedEmails: Email[]): boolean {
  const sortKeywords = orderKeywords(s.listOrder);
  if (sortKeywords.length === 0) return false;
  const localById = new Map(s.emails.map((e) => [e.id, e]));
  return updatedEmails.some((fresh) => {
    const local = localById.get(fresh.id);
    return local && sortKeywords.some((k) => !!local.keywords?.[k] !== !!fresh.keywords?.[k]);
  });
}

/**
 * The state without the loaded members and sizes of `threadKeys`: a
 * conversation whose size another folder's change moved has to be read again.
 */
function clearedThreadsPatch(state: EmailStore, threadKeys: Iterable<string>): Partial<EmailStore> {
  let threadEmailsCache: Map<string, Email[]> | null = null;
  let threadEmailCounts: Map<string, number> | null = null;
  for (const key of threadKeys) {
    if (state.threadEmailsCache.has(key)) {
      threadEmailsCache ??= new Map(state.threadEmailsCache);
      threadEmailsCache.delete(key);
    }
    if (state.threadEmailCounts.has(key)) {
      threadEmailCounts ??= new Map(state.threadEmailCounts);
      threadEmailCounts.delete(key);
    }
  }
  return {
    ...(threadEmailsCache ? { threadEmailsCache } : {}),
    ...(threadEmailCounts ? { threadEmailCounts } : {}),
  };
}

/**
 * The list after a delta: `next` rows (from `current`, which the patch
 * replaced), the totals, the loaded members of every changed thread dropped
 * to be read again, and the baseline advanced to `newState`.
 */
function deltaListPatch(
  state: EmailStore,
  current: Email[],
  next: Email[],
  changedThreadIds: Set<string>,
  clearedThreadIds: Set<string>,
  sync: NonNullable<EmailStore['emailListSync']>,
  newState: string,
): Partial<EmailStore> {
  const threadEmailsCache = new Map(state.threadEmailsCache);
  for (const tid of changedThreadIds) threadEmailsCache.delete(tid);
  let threadEmailCounts: Map<string, number> | null = null;
  for (const key of clearedThreadIds) {
    if (threadEmailsCache.has(key)) threadEmailsCache.delete(key);
    if (state.threadEmailCounts.has(key)) {
      threadEmailCounts ??= new Map(state.threadEmailCounts);
      threadEmailCounts.delete(key);
    }
  }
  const totalEmails = Math.max(state.totalEmails - (current.length - next.length), next.length);
  // A total below the rows shown is one the server did not give (#1364).
  const totalKnown = state.totalEmails >= current.length;
  return {
    emails: next,
    totalEmails,
    hasMoreEmails: state.hasMoreEmails && (!totalKnown || next.length < totalEmails),
    threadEmailsCache,
    ...(threadEmailCounts ? { threadEmailCounts } : {}),
    emailListSync: state.emailListSync?.mailboxId === sync.mailboxId ? { ...sync, state: newState } : state.emailListSync,
  };
}

export async function applyEmailDeltaNow(client: IJMAPClient, newState: string | null, get: StoreGet, set: StoreSet): Promise<boolean> {
  const isCurrentView = captureEmailListQuery(get);
  const s = get();
  const target = deltaTarget(get, s, client);
  if (!target) return false;
  const { sync, mailboxes, mailbox, effectiveClient } = target;
  // The push carries the state we already hold (our own Email/set raised it,
  // or a duplicate notification): nothing to do, and no request either. A
  // null newState (a folder repainted from memory) also skips the round trip
  // when this account's live push stream already holds the same Email state.
  if (newState !== null && sync.state === newState) return true;
  if (
    newState === null
    && !mailbox?.isShared
    && (!sync.accountId || sync.accountId === effectiveClient.getAccountId())
    && effectiveClient.isPushStreamLive()
    && effectiveClient.getKnownState('Email', sync.accountId || effectiveClient.getAccountId()) === sync.state
  ) {
    return true;
  }

  const accountArg = mailbox?.isShared ? mailbox.accountId : undefined;
  const delta = await effectiveClient.getEmailChanges(sync.state, accountArg, EMAIL_DELTA_MAX_CHANGES);
  if (!isCurrentView()) return true;
  if (!delta || delta.hasMoreChanges) return false;

  const listIds = new Set(s.emails.map((e) => e.id));
  const destroyedInList = delta.destroyed.filter((id) => listIds.has(id));
  const updatedInList = delta.updated.filter((id) => listIds.has(id));
  // Ids we don't show may have entered the folder (new mail, a move into it,
  // an undelete). Resolve them; if any lands here, the first page must be
  // re-queried so it is inserted at its sorted position and the new-mail
  // notification fires as before. Fetch changed list rows in the same call
  // when present so neither path takes two serial round trips.
  const candidates = [...delta.created, ...delta.updated.filter((id) => !listIds.has(id))];
  if (candidates.length > EMAIL_DELTA_MAX_CANDIDATES) return false;
  const fetchIds = [...candidates, ...updatedInList];
  let arrived: Email[] = [];
  let updatedEmails: Email[] = [];
  if (fetchIds.length > 0) {
    const fetched = await effectiveClient.getSomeEmails(fetchIds, accountArg);
    if (!isCurrentView()) return true;
    const candidateSet = new Set(candidates);
    const updatedSet = new Set(updatedInList);
    arrived = fetched.filter((e) => candidateSet.has(e.id));
    updatedEmails = fetched.filter((e) => updatedSet.has(e.id));
    if (arrived.some((e) => e.mailboxIds?.[sync.mailboxId])) return false;
  }

  const removed = new Set(destroyedInList);
  // A reply saved, sent or thrown away elsewhere in the account: the rows'
  // "Draft" markers follow (#1798).
  const trashIds = folderTrashIds(mailboxes);
  const seen = [...arrived, ...updatedEmails];
  noteDraftChanges(get, effectiveClient, sync.accountId, seen, delta.destroyed, trashIds);
  const draftThreads = withDraftChanges(get().draftThreads, seen, delta.destroyed, trashIds);
  if (draftThreads) set({ draftThreads });
  const updatedById = new Map(updatedEmails.map((e) => [e.id, e]));
  if (keywordOrderMoved(s, updatedEmails)) return false;
  for (const id of updatedInList) {
    const fresh = updatedById.get(id);
    // Gone from the folder (moved/deleted) or gone entirely since the delta.
    if (!fresh || !fresh.mailboxIds?.[sync.mailboxId]) removed.add(id);
  }
  const replacements = await prepareFetchedRows([...updatedById.values()].filter((e) => !removed.has(e.id)), get);
  if (!isCurrentView()) return true;
  const replacementById = new Map(replacements.map((e) => [e.id, e]));

  // Re-read the list: the requests above may have overlapped a user action.
  const current = get().emails;
  // Conversations of the rows on screen whose other-folder message changed,
  // or whose listed message left the folder: their cached count and members
  // are stale. A cross-folder destroy cannot even name its thread, so the
  // counts are read again from the server either way.
  const listedThreadKeys = new Map<string, Set<string>>();
  for (const e of current) {
    if (!e.threadId) continue;
    const key = threadKeyFor(e);
    const keys = listedThreadKeys.get(e.threadId);
    if (keys) keys.add(key);
    else listedThreadKeys.set(e.threadId, new Set([key]));
  }
  const clearedThreadIds = new Set<string>();
  for (const e of arrived) {
    if (!e.threadId) continue;
    for (const key of listedThreadKeys.get(e.threadId) ?? []) clearedThreadIds.add(key);
  }
  for (const e of current) {
    if (e.threadId && removed.has(e.id)) clearedThreadIds.add(threadKeyFor(e));
  }
  const refetchThreadCounts = clearedThreadIds.size > 0 || delta.destroyed.some((id) => !listIds.has(id));

  // Nothing on the page changed: advance the baseline and leave the list be,
  // rather than hand it a new array that renders the same rows again.
  if (removed.size === 0 && replacementById.size === 0) {
    const syncStale = get().emailListSync?.state !== delta.newState;
    const cleared = clearedThreadsPatch(get(), clearedThreadIds);
    if (syncStale || Object.keys(cleared).length > 0) {
      set((state) => ({
        ...(syncStale
          ? { emailListSync: state.emailListSync?.mailboxId === sync.mailboxId ? { ...sync, state: delta.newState } : state.emailListSync }
          : {}),
        ...clearedThreadsPatch(state, clearedThreadIds),
      }));
    }
    if (refetchThreadCounts) void get().fetchThreadEmailCounts(client);
    return true;
  }

  const next = current
    .filter((e) => !removed.has(e.id))
    .map((e) => replacementById.get(e.id) ?? e);
  const changedThreadIds = new Set<string>();
  for (const e of current) {
    if (removed.has(e.id) || replacementById.has(e.id)) changedThreadIds.add(threadKeyFor(e));
  }
  for (const e of replacementById.values()) changedThreadIds.add(threadKeyFor(e));

  set((state) => deltaListPatch(state, current, next, changedThreadIds, clearedThreadIds, sync, delta.newState));
  if (refetchThreadCounts) void get().fetchThreadEmailCounts(client);
  return true;
}

// ─── New mail for plugins (onNewEmailReceived) ───────────────────────────────
//
// A message is new mail when Email/changes reports it as created and it sits
// in the Inbox. A move into the Inbox (undo spam, a drag, unarchive) keeps
// its id and shows up as updated, and the initial load is the baseline, so
// neither is reported. The check runs on its own baseline, independent of
// whichever folder or view is open.

/** Email state per login and JMAP account up to which new mail was reported. */
const newMailBaselines = new Map<string, string>();

/** Recently reported messages, so an overlapping delta never reports one twice. */
const reportedNewMail: string[] = [];

/** Account and message ids repeat between servers: they mean something only with their login. */
function newMailKey(client: IJMAPClient, accountId: string): string {
  return JSON.stringify([client.getServerUrl?.(), client.getUsername?.(), accountId]);
}

let newMailQueue: Promise<void> = Promise.resolve();

const NEW_MAIL_MAX_PAGES = 5;

/**
 * A list load's Email state as the new-mail baseline, while the account has
 * none yet. Also from the views the list itself can't delta-sync (a category
 * tab, Unread first, a plugin's list filter): without it the first mail after
 * the load only set the baseline and never reached the plugins.
 */
export function seedNewMailBaseline(client: IJMAPClient, accountId: string | undefined, state: string | undefined): void {
  if (!accountId || !state) return;
  const key = newMailKey(client, accountId);
  if (!newMailBaselines.has(key)) newMailBaselines.set(key, state);
}

export function reportNewInboxMail(client: IJMAPClient, accountId: string, pushedState: string, seedState: string | undefined, get: StoreGet): Promise<void> {
  const key = newMailKey(client, accountId);
  const run = async () => {
    const since = newMailBaselines.get(key) ?? seedState;
    // Nobody listens: keep the baseline current so a plugin that starts
    // listening later is not handed old mail.
    if (emailHooks.onNewEmailReceived.size === 0 || !client.hasClientFeature('emailChanges') || !since) {
      newMailBaselines.set(key, pushedState);
      return;
    }
    // Also when it came from the list, whose own state moves on before the next check.
    newMailBaselines.set(key, since);
    if (since === pushedState) return;
    const created: string[] = [];
    let state = since;
    for (let page = 0; page < NEW_MAIL_MAX_PAGES; page++) {
      const delta = await client.getEmailChanges(state, undefined, EMAIL_DELTA_MAX_CHANGES);
      if (!delta) {
        // The baseline is too old for the server; start over from here.
        newMailBaselines.set(key, pushedState);
        return;
      }
      created.push(...delta.created);
      state = delta.newState;
      if (!delta.hasMoreChanges) break;
    }
    const fresh = created.filter(id => !reportedNewMail.includes(`${key} ${id}`));
    const inbox = get().mailboxes.find(mb => mb.role === 'inbox' && !mb.isShared);
    // The baseline moves on only once the messages are read: when that fails,
    // the next check asks for the same changes again.
    const emails = inbox && fresh.length > 0 ? await client.getSomeEmails(fresh) : [];
    newMailBaselines.set(key, state);
    if (!inbox) return;
    const inboxIds = [inbox.id, inbox.originalId].filter((id): id is string => !!id);
    for (const email of emails) {
      if (email.keywords?.[KEYWORD_DRAFT] || !inboxIds.some(id => email.mailboxIds?.[id])) continue;
      reportedNewMail.push(`${key} ${email.id}`);
      if (reportedNewMail.length > 500) reportedNewMail.shift();
      void emailHooks.onNewEmailReceived.emit(emailSummary(email));
    }
  };
  const next = newMailQueue.then(run, run).catch((error) => {
    console.error('Failed to check for new mail:', error);
  });
  newMailQueue = next;
  return next;
}
