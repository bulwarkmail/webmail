import type { StoreApi } from "zustand";
import { KEYWORD_DRAFT } from "@/lib/jmap/patch-pointer";
import { deferDraftThreads } from "@/lib/reply-drafts";
import type { Email, Mailbox } from "@/lib/jmap/types";
import type { IJMAPClient } from "@/lib/jmap/client-interface";
import { useSettingsStore } from "@/stores/settings-store";
import { isMailboxMuted } from "@/lib/notification-mutes";
import { DEFAULT_NOTIFICATION_FILTER, loginIdOfClient, notificationFilterFor } from "@/stores/login-notification-filters";
import { orderKeywords } from "@/lib/message-list-order";
import { isFilterEmpty } from "@/lib/jmap/search-utils";
import { threadKeyFor } from "@/lib/thread-utils";
import { jmapIdOf, type UnifiedExtraFilterFor } from "@/lib/unified-mailbox";
import { UNIFIED_TEAM_FILTER_KEY, activeTeamFilterCondition, teamFilterCondition, useTeamListFilter } from "@/lib/team-mailboxes/list-filter";
import { teamFor } from "@/lib/team-mailboxes/team";
import { usePolicyStore } from "@/stores/policy-store";
import { useAuthStore } from "@/stores/auth-store";
import { type FolderList } from "@/lib/folder-list-cache";
import { useMessageListTabsStore } from "@/stores/message-list-tabs-store";
import { activeListFilterCondition, activeListFilterKeywords, listFilters, type ListFilterFolder } from "@/lib/plugin-sandbox/list-filters";
import { mailAccountKind } from "@/lib/plugin-sandbox/account-kind";
import { isOnlyInMailboxes } from "@/lib/reply-drafts";
import { usesPagedList } from "@/lib/accessibility-settings";
import { READ_FILTER, UNREAD_FILTER, andFilters, unreadSectionSize, isUnreadFirstView, mergeUnreadSection, clampUnreadSectionPosition } from "@/lib/unread-first";
import { mailboxesInView, resolveActionClient, viewedClient } from "@/stores/email/routing";
import { prepareFetchedRows } from "@/stores/email/scheduled";
import type { EmailStore, StoreGet, StoreSet } from "@/stores/email/types";

/**
 * The list row an email is shown in: its thread, or the email itself when the
 * list is not threaded - the same key EmailList groups by.
 */
export function listRowKey(email: Email, isScheduledView: boolean): string {
  return useSettingsStore.getState().disableThreading || isScheduledView ? email.id : threadKeyFor(email);
}

/** Whether this folder view is Mountain View's "Unread first" inbox. */
export function unreadFirstFor(
  mailbox: Mailbox | undefined,
  s: Pick<EmailStore, 'selectedKeyword' | 'searchQuery' | 'searchFilters' | 'isUnifiedView'>,
): boolean {
  const settings = useSettingsStore.getState();
  const { interfaceLayout, mvInboxType } = settings;
  return isUnreadFirstView({
    interfaceLayout,
    mvInboxType,
    mailboxRole: mailbox?.role,
    otherView: !!s.selectedKeyword || !!s.searchQuery || !isFilterEmpty(s.searchFilters) || s.isUnifiedView,
    pagedList: usesPagedList(settings),
  });
}

/**
 * The keyword filters plugins offer for the list (api.ui.setListFilters)
 * that the user turned on and that apply to this folder.
 */
function pluginListFilter(get: StoreGet, mailbox: Mailbox | undefined): Record<string, unknown> | null {
  if (!mailbox || listFilters().length === 0) return null;
  return activeListFilterCondition(pluginFilterFolder(get, mailbox));
}

/**
 * The team mailbox filter (Open, Assigned to me, Mentions me, With notes,
 * lib/team-mailboxes/list-filter.ts) picked in this folder's team, if any.
 */
function teamListFilter(get: StoreGet, mailbox: Mailbox | undefined): Record<string, unknown> | null {
  if (!mailbox?.isShared || !mailbox.accountId || !useTeamListFilter.getState().active) return null;
  const auth = useAuthStore.getState();
  const loginId = get().viewingAccountId ?? auth.activeAccountId;
  // Ids repeat across logins: never fall back to another login's client.
  const client = loginId ? auth.getClientForAccount(loginId) ?? (loginId === auth.activeAccountId ? auth.client : null) : auth.client;
  const ref = teamFor(client, loginId, mailbox.accountId, usePolicyStore.getState().rawPolicy);
  return ref && client ? activeTeamFilterCondition(ref.key, client.getAccountId().toLowerCase()) : null;
}

/**
 * Per-account JMAP filter for the active unified team filter, if any.
 * Returns `undefined` when no unified team filter is active; otherwise yields
 * the filter's condition for team mailboxes and `false` to skip non-team
 * accounts so personal mail doesn't dilute team-only filters like Open.
 */
export function unifiedTeamFilterFor(): UnifiedExtraFilterFor | undefined {
  const active = useTeamListFilter.getState().active;
  if (!active || active.teamKey !== UNIFIED_TEAM_FILTER_KEY) return undefined;
  const rawPolicy = usePolicyStore.getState().rawPolicy;
  return (account) => {
    if (!account.isShared || !account.jmapAccountId) return false;
    const ref = teamFor(account.client, account.clientAccountId, account.jmapAccountId, rawPolicy);
    if (!ref) return false;
    return teamFilterCondition(active.key, account.client.getAccountId().toLowerCase());
  };
}

/** A folder as the plugins' list filters see it: its role and its account's kind. */
function pluginFilterFolder(get: StoreGet, mailbox: Mailbox): ListFilterFolder {
  const auth = useAuthStore.getState();
  const viewing = get().viewingAccountId;
  const client = viewing ? auth.getClientForAccount(viewing) : auth.client;
  return {
    role: mailbox.role ?? null,
    accountKind: client ? mailAccountKind(client, mailbox.isShared ? mailbox.accountId : undefined) : null,
  };
}

/** The filters the user picked for the folder: the open category tab, the plugins' list filters and the team's. */
function viewListFilter(get: StoreGet, mailbox: Mailbox | undefined): Record<string, unknown> | null {
  const categoryFilter = useMessageListTabsStore.getState().getCategoryFilter(mailbox?.role);
  return andFilters(andFilters(categoryFilter, pluginListFilter(get, mailbox)), teamListFilter(get, mailbox));
}

/**
 * What a folder's query ANDs in: the open category tab's filter, the
 * plugins' list filters the user turned on, and read mail only in the
 * "Unread first" inbox, whose unread mail is the section's.
 */
export function folderListFilter(
  get: StoreGet, mailbox: Mailbox | undefined,
  s: Pick<EmailStore, 'selectedKeyword' | 'searchQuery' | 'searchFilters' | 'isUnifiedView'>,
): Record<string, unknown> | null {
  return andFilters(viewListFilter(get, mailbox), unreadFirstFor(mailbox, s) ? READ_FILTER : null);
}

interface LoadedUnreadSection { emails: Email[]; total: number; position: number }

/**
 * The folder's unread mail for the "Unread first" inbox: the newest page, or
 * the page from `position` on when the user paged to older unread mail.
 */
export async function loadUnreadSection(client: IJMAPClient, mailbox: Mailbox, get: StoreGet, position = 0): Promise<LoadedUnreadSection> {
  const effectiveClient = resolveActionClient(get, client);
  const accountId = mailbox.isShared ? mailbox.accountId : undefined;
  const viewFilter = viewListFilter(get, mailbox);
  const load = (from: number) => effectiveClient.getEmails(
    jmapIdOf(mailbox),
    accountId,
    unreadSectionSize(useSettingsStore.getState().mvUnreadSectionSize),
    from,
    undefined,
    true,
    andFilters(viewFilter, UNREAD_FILTER) ?? undefined,
    [],
  );
  let result = await load(position);
  // Read or moved mail can leave an older page empty: show the last one there is.
  if (position > 0 && result.emails.length === 0) {
    position = clampUnreadSectionPosition(position, result.total, unreadSectionSize(useSettingsStore.getState().mvUnreadSectionSize));
    result = await load(position);
  }
  return { emails: await prepareFetchedRows(result.emails, get), total: result.total, position };
}

export function notifyNewInboxMail(client: IJMAPClient, mailbox: Mailbox, email: Email, get: StoreGet) {
  // A muted Inbox (or account) stays quiet in the app too (#1169), muted by
  // the login whose mail it is: the Pro sidebar can show another one's.
  const accountId = mailbox.accountId || viewedClient(get, client)?.getAccountId();
  if (!accountId) return;
  const filter = notificationFilterFor(get().viewingAccountId ?? loginIdOfClient(client)) ?? DEFAULT_NOTIFICATION_FILTER;
  const muted = isMailboxMuted(filter.mutes, accountId, jmapIdOf(mailbox));
  if (!muted) get().handleNewEmailNotification(email);
}

export function applyUnreadSection(get: StoreGet, set: StoreSet, mailboxId: string, loaded: LoadedUnreadSection) {
  const { emails, unreadSection, selectedEmail } = get();
  const merged = mergeUnreadSection(emails, unreadSection, loaded.emails, selectedEmail ? threadKeyFor(selectedEmail) : null);
  set({ emails: merged.emails, unreadSection: { mailboxId, ids: merged.ids, total: loaded.total, position: loaded.position } });
}

/**
 * After a local read/star/tag change: re-query a folder list sorted on one of
 * the changed keywords (#718). The change moves the row at once, possibly past
 * the end of what is loaded, but nothing moves the rows from beyond it up -
 * reading the top unread mail over and over ran out of unread mail after the
 * first page while more waited on the server. The same for a keyword a
 * plugin's list filter tests: a message marked done leaves an "Open" list.
 */
export function refillAfterKeywordChange(get: StoreGet, client: IJMAPClient, changed: Iterable<string>): void {
  const s = get();
  if (s.isUnifiedView || s.isScheduledView || s.selectedKeyword || s.searchQuery || !isFilterEmpty(s.searchFilters)) return;
  const sortKeywords = orderKeywords(s.listOrder);
  const mailbox = listFilters().length > 0 ? mailboxesInView(get()).find((mb) => mb.id === s.selectedMailbox) : undefined;
  const filtered = mailbox ? activeListFilterKeywords(pluginFilterFolder(get, mailbox)) : null;
  if (![...changed].some((keyword) => sortKeywords.includes(keyword) || !!filtered?.has(keyword.toLowerCase()))) return;
  void s.refreshCurrentMailbox(client);
}

/**
 * The initial data load login() started for this client (prefetchInitialData):
 * the promise while it runs, 'done' (once) after it loaded the mailboxes and a page.
 * The mail view's own bootstrap joins or skips it rather than sending the
 * same Mailbox/get, folder page and tag counts a second time.
 */
export function pendingInitialData(client: IJMAPClient): Promise<void> | 'done' | undefined {
  const running = runningInitialLoads.get(client);
  if (running) return running;
  // Good for the one bootstrap that follows the login; any later one (an
  // account switch back to this client) refreshes as before.
  if (!loadedInitialData.delete(client)) return undefined;
  return 'done';
}

/** The initial data load of this client while it runs, without taking it from the mail view's bootstrap. */
export const initialDataUnderWay = (client: IJMAPClient): Promise<void> | undefined => runningInitialLoads.get(client);

/** The initial data load running for each client (prefetchInitialData). */
const runningInitialLoads = new WeakMap<IJMAPClient, Promise<void>>();

/** The clients whose initial load brought folders, until the bootstrap after it asks (pendingInitialData). */
const loadedInitialData = new WeakSet<IJMAPClient>();

/**
 * Runs `load`, the initial data load of `client`, unless one is running:
 * then its promise is handed out, so overlapping callers (login() and a slow
 * page effect) share one. `load` resolves with whether it brought folders.
 * Keyed by the client, so nothing outlives it.
 */
export function runInitialDataLoad(client: IJMAPClient, load: () => Promise<boolean>): Promise<void> {
  const running = runningInitialLoads.get(client);
  if (running) return running;
  const promise = (async () => {
    try {
      if (await load()) loadedInitialData.add(client);
      else loadedInitialData.delete(client);
    } finally {
      runningInitialLoads.delete(client);
    }
  })();
  runningInitialLoads.set(client, promise);
  return promise;
}

/** What a folder's list is remembered as (see lib/folder-list-cache). */
export function folderListState(s: EmailStore): FolderList {
  return {
    emails: s.emails,
    totalEmails: s.totalEmails,
    hasMoreEmails: s.hasMoreEmails,
    sync: s.emailListSync,
    threadEmailCounts: s.threadEmailCounts,
    draftThreads: s.draftThreads,
  };
}

/**
 * The per-thread message counts to store once a page arrived: the counts that
 * page brought along (Thread/get chained onto its query) under the keys the
 * list groups threads by, merged over `current`. Empty when it brought none,
 * so the caller knows to ask for them separately.
 */
export function threadCountsPatch(
  emails: Email[],
  counts: Record<string, number> | undefined,
  current: Map<string, number>,
): { threadEmailCounts: Map<string, number> } | Record<string, never> {
  if (!counts) return {};
  const merged = new Map(current);
  for (const email of emails) {
    if (!email.threadId) continue;
    const count = counts[email.threadId];
    if (count !== undefined) merged.set(threadKeyFor(email), count);
  }
  return { threadEmailCounts: merged };
}

// A delta can populate a cold list before the account-wide scan finishes.
// Remember which maps include that baseline, even across a folder switch.
const scannedDrafts = new WeakSet<ReadonlyMap<string, string>>();

export function hasDraftBaseline(markers: ReadonlyMap<string, string>): boolean {
  return scannedDrafts.has(markers);
}

// Only the list knows if a delta has replaced its draft markers. A save can
// also advance the account's Email state before the delta reaches the list.
const pendingDraftReads = new WeakMap<StoreGet, {
  client: IJMAPClient;
  owner: string;
  state: string | undefined;
  markers: ReadonlyMap<string, string>;
  changes: Map<string, string | null>;
  promise: ReturnType<IJMAPClient['getDraftThreads']>;
}>();

/**
 * Records draft changes from an Email/changes delta on any in-flight scan for
 * the same account, including removals of ids the list doesn't know yet.
 */
export function noteDraftChanges(
  get: StoreGet,
  client: IJMAPClient,
  owner: string,
  seen: readonly Pick<Email, 'id' | 'threadId' | 'keywords' | 'mailboxIds'>[],
  destroyed: readonly string[],
  trashIds: ReadonlySet<string> = new Set(),
): void {
  const pending = pendingDraftReads.get(get);
  if (!pending || pending.client !== client || pending.owner !== owner) return;
  for (const id of destroyed) pending.changes.set(id, null);
  for (const email of seen) {
    if (email.keywords?.[KEYWORD_DRAFT] && email.threadId && !isOnlyInMailboxes(email.mailboxIds, trashIds)) {
      pending.changes.set(email.id, email.threadId);
    } else {
      pending.changes.set(email.id, null);
    }
  }
}

/** Share a pending scan only while it describes the same list and draft state. */
export function loadDraftThreads(client: IJMAPClient, accountId: string | undefined, isCurrentView: () => boolean, set: StoreSet, get: StoreGet): void {
  const owner = accountId || client.getAccountId();
  const state = client.getKnownState?.('Email', owner);
  const markers = get().draftThreads;
  const pending = pendingDraftReads.get(get);
  const promise = pending?.client === client && pending.owner === owner
    && pending.state === state && pending.markers === markers && pending.changes.size === 0
    ? pending.promise
    : client.getDraftThreads(accountId);
  // Even when sharing a scan, only the latest caller owns the result and cleanup.
  const read = { client, owner, state, markers, changes: new Map<string, string | null>(), promise };
  pendingDraftReads.set(get, read);
  function finish(drafts?: Record<string, string>) {
    if (pendingDraftReads.get(get) !== read) return;
    pendingDraftReads.delete(get);
    if (!isCurrentView()) return;
    if (get().draftThreads !== markers) {
      // Keep the delta visible. One fresh scan covers all changes since this one started.
      if (deferDraftThreads(client)) loadDraftThreads(client, accountId, isCurrentView, set, get);
      return;
    }
    if (drafts) {
      const merged = new Map(Object.entries(drafts));
      for (const [id, threadId] of read.changes) {
        if (threadId === null) merged.delete(id);
        else merged.set(id, threadId);
      }
      scannedDrafts.add(merged);
      set({ draftThreads: merged });
    }
  }
  void promise.then(finish, () => finish());
}

/** The drafts' conversations a page brought along (#1798); nothing when it brought none. */
export function draftThreadsPatch(
  draftThreads: Record<string, string> | undefined,
): { draftThreads: Map<string, string> } | Record<string, never> {
  if (!draftThreads) return {};
  const markers = new Map(Object.entries(draftThreads));
  scannedDrafts.add(markers);
  return { draftThreads: markers };
}

/**
 * `current` after an Email/changes delta (#1798): `seen` are the changed
 * messages as read now, `destroyed` the ids gone. Null when no draft came,
 * went or moved to another conversation. A draft moved to Trash (`trashIds`)
 * keeps $draft there, and is gone as a draft (#1950).
 */
export function withDraftChanges(
  current: ReadonlyMap<string, string>,
  seen: readonly Pick<Email, 'id' | 'threadId' | 'keywords' | 'mailboxIds'>[],
  destroyed: readonly string[],
  trashIds: ReadonlySet<string> = new Set(),
): Map<string, string> | null {
  let next: Map<string, string> | null = null;
  const edit = () => (next ??= new Map(current));
  for (const id of destroyed) if (current.has(id)) edit().delete(id);
  for (const email of seen) {
    if (email.keywords?.[KEYWORD_DRAFT] && email.threadId && !isOnlyInMailboxes(email.mailboxIds, trashIds)) {
      if (current.get(email.id) !== email.threadId) edit().set(email.id, email.threadId);
    } else if (current.has(email.id)) {
      edit().delete(email.id);
    }
  }
  if (next && scannedDrafts.has(current)) scannedDrafts.add(next);
  return next;
}

/**
 * Opening a message holds its list row (see listHold), however it was opened: a click,
 * next/previous, or the pick after a delete. This runs before the message is marked read,
 * so the hold records it unread.
 */
export function holdOpenedRows(store: StoreApi<EmailStore>): void {
  store.subscribe((state, prev) => {
    const email = state.selectedEmail;
    if (!email || email.id === prev.selectedEmail?.id) return;
    state.holdListRow(listRowKey(email, state.isScheduledView));
  });
}
