import type { Email, Mailbox } from "@/lib/jmap/types";
import type { IJMAPClient } from "@/lib/jmap/client-interface";
import { useSettingsStore, getMessageListOrderFor } from "@/stores/settings-store";
import { orderKeywords, placeHeldRows } from "@/lib/message-list-order";
import { buildJMAPFilter, isFilterEmpty, textFilter } from "@/lib/jmap/search-utils";
import { askedFilters } from "@/stores/email/asked-filters";
import { knownTagIds } from "@/lib/known-tag-ids";
import { emailKeyFor, threadKeyFor } from "@/lib/thread-utils";
import { fetchTagEmails, advancedSearchAcrossAccounts } from "@/lib/unified-mailbox";
import { isAllFoldersSearchScope } from "@/lib/search-scope-folders";
import { unreadSectionSize, openSectionRows, withoutReached, unreadSectionStep, type UnreadSection } from "@/lib/unread-first";
import { buildUnifiedAccountClients, tagViewAccounts, unifiedScopeOptions, withHitSource } from "@/stores/email/account-clients";
import { loadAggregatePage } from "@/stores/email/aggregate-pages";
import { deferDraftThreads } from "@/lib/reply-drafts";
import { applyUnreadSection, draftThreadsPatch, loadDraftThreads, folderListFilter, loadUnreadSection, notifyNewInboxMail, unreadFirstFor } from "@/stores/email/folder-list";
import { captureEmailListQuery, newList, readListInTurn } from "@/stores/email/list-requests";
import { coalesceRefresh } from "@/stores/email/refresh-coalescing";
import { mergeRetainedRows, retainingCrossView } from "@/stores/email/retained-rows";
import { isClientOnScreen, mailboxesInView, resolveActionClient } from "@/stores/email/routing";
import { VIRTUAL_SCHEDULED_MAILBOX_ID, prepareFetchedRows } from "@/stores/email/scheduled";
import { acrossAccountsSearchOptions, searchTimeFor } from "@/stores/email/search-helpers";
import { loadThreadEmails } from "@/stores/email/thread-emails";
import type { EmailListSync, EmailStore, StoreGet, StoreSet } from "@/stores/email/types";

/** A refreshed page: the rows and what the server said about the view. */
interface RefreshPage {
  emails: Email[];
  total: number;
  hasMore: boolean;
  draftThreads?: Record<string, string>;
}

/** The re-queried head of the view and what decides how it is merged. */
interface RefreshQuery {
  page: RefreshPage;
  draftLookup?: { client: IJMAPClient; accountId?: string };
  /** The real folder on screen; undefined for the unified and cross views. */
  mailbox: Mailbox | undefined;
  unifiedErrors: Map<string, string> | undefined;
  /** The page as the folder's new delta-sync baseline, when it can be one. */
  sync: EmailListSync | null;
  /** How many rows the refresh re-queries from the top of the view. */
  windowSize: number;
  /** Set when the whole loaded list was re-queried in a keyword order. */
  keepOpenThread: boolean;
}

/** The view on screen, as the refresh started. */
type RefreshView = Pick<EmailStore, 'selectedMailbox' | 'selectedKeyword' | 'searchQuery' | 'searchFilters' | 'isUnifiedView' | 'unifiedRole' | 'crossView'>;

/**
 * Re-queries the head of the view with what the view shows: its search, its
 * tag, its fan-out over accounts, its folder's category tab and order.
 *
 * The unified ("All Mail") and cross-account views hold a VIRTUAL
 * selectedMailbox id (e.g. __cross_all__ / __unified_inbox__) that no real
 * folder matches. Feeding it to getEmails as an inMailbox filter returns an
 * empty page, and the merge would then wipe the whole aggregated list on
 * every push - and any delete/star/read raises an Email state change. They
 * fan out via the same loaders the initial load and loadMore use so the
 * aggregated list survives a refresh. `mailbox` stays undefined for these
 * views; it only gates the inbox new-mail notification, which the unified
 * views don't raise.
 */
async function queryRefreshPage(client: IJMAPClient, view: RefreshView, get: StoreGet): Promise<RefreshQuery> {
  const { selectedMailbox, selectedKeyword, searchQuery, isUnifiedView, unifiedRole, crossView } = view;
  const searchFilters = askedFilters(get, view.searchFilters);
  const emailsPerPage = useSettingsStore.getState().emailsPerPage;
  const hasFilters = !isFilterEmpty(searchFilters);
  const searchTime = hasFilters ? searchTimeFor(get) : undefined;
  const query: RefreshQuery = {
    page: { emails: [], total: 0, hasMore: false },
    mailbox: undefined,
    unifiedErrors: undefined,
    sync: null,
    windowSize: emailsPerPage,
    keepOpenThread: false,
  };
  if (!selectedKeyword && isUnifiedView && (crossView || unifiedRole)) {
    const built = await buildUnifiedAccountClients(unifiedScopeOptions());
    const result = await loadAggregatePage(built, { crossView, unifiedRole, searchQuery, searchFilters }, emailsPerPage, 0, searchTime);
    return { ...query, page: result, unifiedErrors: result.errors };
  }
  // Single real mailbox (own or shared): query by its JMAP id. Refresh the
  // list without clearing it first for a smoother update experience.
  const mailboxes = mailboxesInView(get());
  const effectiveClient = resolveActionClient(get, client);
  const mailbox = mailboxes.find(mb => mb.id === selectedMailbox);
  query.mailbox = mailbox;
  const accountId = mailbox?.isShared ? mailbox.accountId : undefined;
  const jmapMailboxId = mailbox?.originalId || selectedMailbox;
  if (selectedKeyword) {
    // Match fetchEmails: tag views take precedence and query the label
    // across all folders and across the own + group accounts (#1038).
    // They cannot establish a folder delta baseline.
    // An active search narrows the tag, so carry it or the refresh
    // would silently widen the list back to the whole tag.
    const built = tagViewAccounts(get, client);
    const result = await fetchTagEmails(
      built, `$label:${selectedKeyword}`, emailsPerPage, 0, getMessageListOrderFor(null),
      hasFilters
        ? buildJMAPFilter(searchQuery, searchFilters, undefined, knownTagIds(get().viewingAccountId), searchTime?.timeZone, searchTime?.now)
        : searchQuery
          ? textFilter(searchQuery)
          : undefined,
    );
    return { ...query, page: result, unifiedErrors: result.errors };
  }
  if (hasFilters || searchQuery) {
    // A refresh while a search is active must re-run it under the
    // search's own folder scope, which is independent of selectedMailbox.
    const { searchMailboxId } = get();
    if (isAllFoldersSearchScope(searchMailboxId)) {
      // Folder-less scope: the same own + group account fan-out the
      // search ran, so a change in a group account reaches the list (#1082).
      const built = tagViewAccounts(get, client);
      const result = await advancedSearchAcrossAccounts(
        built, buildJMAPFilter(searchQuery, searchFilters, undefined, knownTagIds(get().viewingAccountId), searchTime?.timeZone, searchTime?.now), emailsPerPage, 0,
        acrossAccountsSearchOptions(searchMailboxId),
      );
      return { ...query, page: result, unifiedErrors: result.errors };
    }
    const scopeMailbox = mailboxes.find(mb => mb.id === searchMailboxId);
    const filter = buildJMAPFilter(searchQuery, searchFilters, scopeMailbox?.originalId || searchMailboxId, knownTagIds(get().viewingAccountId), searchTime?.timeZone, searchTime?.now);
    const scopeAccountId = scopeMailbox?.isShared ? scopeMailbox.accountId : undefined;
    const page = await effectiveClient.advancedSearchEmails(filter, scopeAccountId, emailsPerPage, 0);
    return { ...query, page: { ...page, emails: withHitSource(get, client, scopeAccountId, page.emails) } };
  }
  const order = getMessageListOrderFor(mailbox?.role);
  // A keyword order (#718) moves rows whose read/star/tag state
  // changed - possibly past the end of what is loaded - and rows from
  // beyond it up. Re-query every loaded row, not only the first page,
  // so the list stays the head of the server order. The rows kept
  // out of that order below are not part of the head.
  if (orderKeywords(order).length > 0) {
    const { emails: loaded, retainedInViewIds, unreadSection } = get();
    const inOrder = loaded.filter(e => !retainedInViewIds.has(emailKeyFor(e)) && !unreadSection?.ids.has(e.id)).length;
    query.windowSize = Math.min(Math.max(emailsPerPage, inOrder), effectiveClient.getMaxObjectsInGet());
    query.keepOpenThread = true;
  }
  // The open category tab filters the refresh like the first load and
  // pagination, or other tabs' mail would merge into the list (#1264).
  const categoryFilter = folderListFilter(get, mailbox, get());
  const result = await effectiveClient.getEmails(jmapMailboxId, accountId, query.windowSize, 0, undefined, true, categoryFilter ?? undefined, order);
  // This page is the new delta-sync baseline for the folder; the
  // search / unified paths above cannot be delta-synced, and neither
  // can a category tab's page (see fetchEmails).
  query.sync = result.state && !categoryFilter
    ? { state: result.state, accountId: accountId ?? effectiveClient.getAccountId(), mailboxId: selectedMailbox }
    : null;
  if (deferDraftThreads(effectiveClient)) query.draftLookup = { client: effectiveClient, accountId };
  return { ...query, page: result };
}

/**
 * The page without the rows that left the list while the query was out:
 * deleted, moved or filed away meanwhile, while the server may have answered
 * before that change landed. Merging them back made a mail deleted in quick
 * succession reappear until the next push (#966).
 */
function withoutRowsRemovedMeanwhile(page: RefreshPage, listedBeforeQuery: string[], listed: Email[]): RefreshPage {
  const removedWhileQuerying = new Set(listedBeforeQuery);
  for (const email of listed) removedWhileQuerying.delete(emailKeyFor(email));
  if (removedWhileQuerying.size === 0) return page;
  const emails = page.emails.filter(e => !removedWhileQuerying.has(emailKeyFor(e)));
  const dropped = page.emails.length - emails.length;
  return { ...page, emails, total: Math.max(0, (page.total || 0) - dropped) };
}

/**
 * The mail a refreshed page announces as new in the Inbox, if any.
 *
 * Only genuinely new incoming mail: without these guards the toast/sound also
 * fires when sending, saving drafts, or moving/deleting the top message in
 * any mailbox, because all of those change the first-email id of the current
 * view. Pinned mails sit above the date order, and a configured list order
 * (#718, e.g. starred first) can put older mail on top too, so the candidate
 * is the newest non-pinned mail on the page rather than its first entry (a
 * just-arrived mail cannot be pinned yet). Deleting the top message shifts in
 * an OLDER one, which never becomes the newest. Re-querying a keyword order
 * can also move up a newer mail that was not loaded yet (e.g. unread first,
 * the newest read mail); that is only new mail when the folder grew.
 */
function newInboxMail(page: RefreshPage, listed: Email[], query: RefreshQuery, insertedCount: number): Email | undefined {
  const newFirst = page.emails
    .filter(e => !e.keywords?.['$pinned'])
    .reduce<Email | undefined>(
      (newest, e) => (!newest || new Date(e.receivedAt).getTime() > new Date(newest.receivedAt).getTime() ? e : newest),
      undefined,
    ) ?? page.emails[0];
  if (
    newFirst &&
    query.mailbox?.role === 'inbox' &&
    !listed.some(e => e.id === newFirst.id) &&
    !newFirst.foundLocally &&
    (!query.keepOpenThread || insertedCount > 0)
  ) {
    return newFirst;
  }
  return undefined;
}

/** The list a refresh writes, and the rows it holds beyond the server's page. */
interface MergedRefresh {
  merged: Email[];
  /** Rows kept out of a keyword order: set only when the order was re-queried. */
  retainedInViewIds: Set<string> | undefined;
  /** Rows kept in the unread/starred cross view, beyond the server's count. */
  retainedAddedCount: number;
  unreadSection: UnreadSection | null;
  /** The Unread section's rows, put back in front. */
  sectionRows: Email[];
}

/**
 * The refreshed head merged with the rows loaded beyond it, the rows kept
 * where the user left them, and the Unread section in front.
 */
function mergeRefreshedPage(page: RefreshPage, listed: Email[], query: RefreshQuery, insertedCount: number, view: RefreshView, get: StoreGet): MergedRefresh {
  const { searchQuery, searchFilters, isUnifiedView, crossView } = view;
  const { keepOpenThread, windowSize } = query;
  // Build the merged list: start with the fresh first page, then append
  // existing emails beyond that page (if any), skipping duplicates. Do not
  // append the whole previous list: drafts are saved as destroy+create, so
  // the old draft can disappear from the refreshed first page and must not
  // be reintroduced from stale local state. This avoids discarding
  // already-loaded pages, which would cause the virtual list to shrink and
  // then rapidly re-load (scroll bounce).
  let merged: Email[] = [...page.emails];
  const mergedKeys = new Set(page.emails.map(emailKeyFor));
  // Derive the cutoff from the page size, not from the refreshed list's
  // length: when the folder shrank (a deletion - e.g. the draft of a just
  // sent mail), the fresh page is shorter than the stale list and a
  // length-based cutoff re-appends the deleted rows from stale local
  // state. That ghost row is how "sent mail still shows as draft"
  // reports happen (#592) - and re-sending the ghost delivers the mail
  // again.
  const appendFromIndex = Math.max(windowSize - insertedCount, 0);
  // Rows kept out of a keyword order are not part of the re-queried head
  // and are decided on below.
  const previouslyRetained = get().retainedInViewIds;
  // Nor are the Unread section's; they go back in front below, until
  // the section is loaded again. A row of it the fresh page has (read
  // since) is the page's now.
  const unreadSection = withoutReached(get().unreadSection, page.emails.map(e => e.id));
  const sectionRows = unreadSection ? listed.filter(e => unreadSection.ids.has(e.id)) : [];
  const inOrderEmails = (keepOpenThread || sectionRows.length > 0)
    ? listed.filter(e => !(keepOpenThread && previouslyRetained.has(emailKeyFor(e))) && !unreadSection?.ids.has(e.id))
    : listed;

  for (const email of inOrderEmails.slice(appendFromIndex)) {
    const key = emailKeyFor(email);
    if (!mergedKeys.has(key)) {
      merged.push(email);
      mergedKeys.add(key);
    }
  }

  // Rows that left the re-queried head of a keyword order are dropped;
  // load-more brings them back where they now belong. Not the open
  // conversation's, though: every action on an email looks it up in this
  // list, so "mark as unread" on the mail just read must still find it.
  // Nor the held row, which stays where it was clicked. They stay until
  // something else is opened, and load-more does not count them.
  const held = get().listHold?.keywords;
  let retainedInViewIds: Set<string> | undefined;
  if (keepOpenThread) {
    const open = get().selectedEmail;
    const openThread = open ? threadKeyFor(open) : null;
    retainedInViewIds = new Set();
    for (const email of listed) {
      const key = emailKeyFor(email);
      if (mergedKeys.has(key)) continue;
      if (threadKeyFor(email) !== openThread && !held?.has(email.id)) continue;
      merged.push(email);
      mergedKeys.add(key);
      retainedInViewIds.add(key);
    }
  }

  // Keep rows the user just read/unstarred in the unread/starred cross view:
  // the fresh keyword-filtered page dropped them, but they should stay put
  // (their status + the counters already updated in the action) until the
  // view is re-opened. Only applies to those two views; the retain set is
  // empty otherwise.
  let retainedAddedCount = 0;
  if (retainingCrossView({ isUnifiedView, crossView })) {
    const beforeLen = merged.length;
    merged = mergeRetainedRows(listed, merged, get().retainedInViewIds);
    retainedAddedCount = merged.length - beforeLen;
  }

  // The fresh order has the held row where its new read/star/tag state
  // sorts; put it back where the list shows it (the order EmailList uses).
  merged = placeHeldRows(merged, searchQuery || crossView || !isFilterEmpty(searchFilters) ? [] : get().listOrder, held);
  if (sectionRows.length > 0) merged = [...sectionRows, ...merged];
  return { merged, retainedInViewIds, retainedAddedCount, unreadSection, sectionRows };
}

/** Whether the merged list shows anything else than the list does, so nothing re-renders for nothing. */
function listChanged(listed: Email[], merged: Email[]): boolean {
  return listed.length !== merged.length ||
    merged.some((email, i) => {
      const curr = listed[i];
      if (!curr) return true;
      return (
        emailKeyFor(curr) !== emailKeyFor(email) ||
        curr.threadId !== email.threadId ||
        JSON.stringify(curr.keywords) !== JSON.stringify(email.keywords)
      );
    });
}

/** The messages of each conversation in a list, by thread key. */
function emailsByThread(emails: Email[]): Map<string, Set<string>> {
  const byThread = new Map<string, Set<string>>();
  for (const e of emails) {
    const key = threadKeyFor(e);
    if (!byThread.has(key)) byThread.set(key, new Set());
    byThread.get(key)!.add(e.id);
  }
  return byThread;
}

/**
 * The conversations whose rows differ between the two lists: added, gone, or
 * with other messages. Their cached members are dropped so expanded threads
 * pick up new and removed emails.
 */
function changedThreadKeys(listed: Email[], merged: Email[]): Set<string> {
  const prevEmailsByThread = emailsByThread(listed);
  const nextEmailsByThread = emailsByThread(merged);
  const changedThreadIds = new Set<string>();
  for (const tid of prevEmailsByThread.keys()) {
    if (!nextEmailsByThread.has(tid)) changedThreadIds.add(tid);
  }
  for (const [tid, nextIds] of nextEmailsByThread) {
    const prevIds = prevEmailsByThread.get(tid);
    if (!prevIds || prevIds.size !== nextIds.size) {
      changedThreadIds.add(tid);
    } else {
      for (const id of nextIds) {
        if (!prevIds.has(id)) { changedThreadIds.add(tid); break; }
      }
    }
  }
  return changedThreadIds;
}

/**
 * Re-fetches cross-folder thread data for any currently expanded threads so
 * they show the complete conversation (not just current-folder emails).
 */
function refetchExpandedThreads(client: IJMAPClient, isCurrentView: () => boolean, set: StoreSet, get: StoreGet): void {
  const listedKeys = new Set(get().emails.map(threadKeyFor));
  for (const tid of get().expandedThreadIds) {
    // No row left that names its account.
    if (!listedKeys.has(tid)) continue;
    void loadThreadEmails(get, client, tid).then((fullEmails) => {
      if (isCurrentView() && fullEmails.length > 0) {
        set((state) => {
          const c = new Map(state.threadEmailsCache);
          c.set(tid, fullEmails);
          return { threadEmailsCache: c };
        });
      }
    }).catch((error: unknown) => console.error('Failed to refresh an expanded conversation:', error));
  }
}

/** Writes the merged list, with its total and what else changed with it. */
function applyRefreshedList(
  listed: Email[],
  page: RefreshPage,
  query: RefreshQuery,
  merge: MergedRefresh,
  openInPage: number,
  set: StoreSet,
): void {
  const { merged, retainedInViewIds, retainedAddedCount, unreadSection, sectionRows } = merge;
  // Retained rows sit beyond the server's keyword-filtered count, so add
  // them to the total; otherwise the list would claim fewer items than it
  // shows and mis-compute hasMore.
  const effectiveTotal = (page.total || 0) + retainedAddedCount;
  // hasMore should reflect whether there are still more emails beyond
  // what we have loaded, using the fresh total from the server. The
  // Unread section's rows are not part of that total, but for the open
  // conversation's the page had (openInPage).
  // A total below the page it came with is one the server did not give:
  // then only a full page tells that more may follow (#1364).
  const hasMore = (page.total || 0) >= page.emails.length + openInPage
    ? merged.length - sectionRows.length + openInPage < effectiveTotal
    : page.hasMore;
  const changedThreadIds = changedThreadKeys(listed, merged);
  set((state) => {
    const newCache = new Map(state.threadEmailsCache);
    for (const tid of changedThreadIds) {
      newCache.delete(tid);
    }
    return {
      ...newList(merged),
      hasMoreEmails: hasMore,
      totalEmails: effectiveTotal,
      threadEmailsCache: newCache,
      ...(retainedInViewIds ? { retainedInViewIds } : {}),
      unreadSection,
    };
  });
}

/** Loads the "Unread first" inbox's section again; new mail lands there. */
async function refreshUnreadSection(
  client: IJMAPClient,
  mailbox: Mailbox,
  selectedMailbox: string,
  isCurrentView: () => boolean,
  set: StoreSet,
  get: StoreGet,
): Promise<void> {
  // The page of unread mail the user went to stays (#1791).
  const shown = get().unreadSection;
  const loaded = await loadUnreadSection(client, mailbox, get, shown?.mailboxId === selectedMailbox ? shown.position ?? 0 : 0);
  if (!isCurrentView()) return;
  const listed = new Set(get().emails.map(e => e.id));
  // Only the first page holds the newest mail.
  const newest = loaded.position === 0 ? loaded.emails.find(e => !e.keywords?.['$pinned']) : undefined;
  if (newest && !listed.has(newest.id) && loaded.total > (get().unreadSection?.total ?? 0)) {
    notifyNewInboxMail(client, mailbox, newest, get);
  }
  applyUnreadSection(get, set, selectedMailbox, loaded);
}

/** Re-queries the head of the view on screen and merges it into the list (refreshCurrentMailbox). */
async function refreshView(client: IJMAPClient, set: StoreSet, get: StoreGet): Promise<void> {
  // A fetch through a login not on screen has nothing to show here (isClientOnScreen).
  if (!isClientOnScreen(get, client)) return;
  const { selectedMailbox, selectedKeyword } = get();
  const isCurrentView = captureEmailListQuery(get);

  // Labels span folders and can be selected without a mailbox.
  if (!selectedMailbox && !selectedKeyword) return;

  if (!selectedKeyword && selectedMailbox === VIRTUAL_SCHEDULED_MAILBOX_ID) {
    await get().fetchScheduledEmails(client);
    return;
  }

  // The rows shown before the query goes out; see withoutRowsRemovedMeanwhile.
  // Not the folder's before, still there: this page replaces them.
  const replacesOld = !!get().oldRows;
  const shownRows = () => (replacesOld ? [] : get().emails);
  const listedBeforeQuery = shownRows().map(emailKeyFor);

  try {
    // Respect active search filters / query so that a push-triggered refresh
    // does not silently replace a filtered list with an unfiltered one.
    const { searchQuery, searchFilters, isUnifiedView, unifiedRole, crossView } = get();
    const view: RefreshView = { selectedMailbox, selectedKeyword, searchQuery, searchFilters, isUnifiedView, unifiedRole, crossView };
    const query = await queryRefreshPage(client, view, get);
    // The rows as the first load shows them: through the plugins' onEmailsFetched, with their scheduled sends.
    let page: RefreshPage = { ...query.page, emails: await prepareFetchedRows(query.page.emails, get) };
    if (!isCurrentView()) return;
    set({ emailListSync: query.sync, ...draftThreadsPatch(page.draftThreads), ...(get().listError ? { listError: null } : {}),
      // Also when no row changed: an account may have failed, or be back.
      ...(query.unifiedErrors && (query.unifiedErrors.size > 0 || get().unifiedErrors.size > 0) ? { unifiedErrors: query.unifiedErrors } : {}) });

    if (query.draftLookup) {
      loadDraftThreads(query.draftLookup.client, query.draftLookup.accountId, isCurrentView, set, get);
    }

    const listed = shownRows();
    page = withoutRowsRemovedMeanwhile(page, listedBeforeQuery, listed);
    const insertedCount = Math.max((page.total || 0) - get().totalEmails, 0);

    // The open conversation's rows of the Unread section stay there, read
    // since or not (openSectionRows), so the read mail's page leaves them out.
    const openEmail = get().selectedEmail;
    const openInSection = openSectionRows(listed, get().unreadSection, openEmail ? threadKeyFor(openEmail) : null);
    const openInPage = openInSection.size > 0 ? page.emails.filter(e => openInSection.has(e.id)).length : 0;
    if (openInPage > 0) page = { ...page, emails: page.emails.filter(e => !openInSection.has(e.id)) };

    const arrived = selectedKeyword || replacesOld ? undefined : newInboxMail(page, listed, query, insertedCount);
    if (arrived && query.mailbox) notifyNewInboxMail(client, query.mailbox, arrived, get);

    const merge = mergeRefreshedPage(page, listed, query, insertedCount, view, get);
    if (replacesOld || listChanged(listed, merge.merged)) {
      applyRefreshedList(listed, page, query, merge, openInPage, set);
      refetchExpandedThreads(client, isCurrentView, set, get);
      // Fetch full thread counts in the background (non-blocking)
      void get().fetchThreadEmailCounts(client);
    } else if (merge.retainedInViewIds) {
      set({ retainedInViewIds: merge.retainedInViewIds });
    }

    if (query.mailbox && !selectedKeyword && unreadFirstFor(query.mailbox, get())) {
      await refreshUnreadSection(client, query.mailbox, selectedMailbox, isCurrentView, set, get);
    }
  } catch (error) {
    console.error('Failed to refresh current mailbox:', error);
    // Don't set error state for background refreshes to avoid disrupting the UI
  }
}

export function createRefreshSlice(set: StoreSet, get: StoreGet): Pick<EmailStore, 'refreshCurrentMailbox' | 'pageUnreadSection'> {
  return {
    refreshCurrentMailbox: (client) => coalesceRefresh(client, 'currentMailbox', (starts) => readListInTurn(get, () => {
      starts();
      return refreshView(client, set, get);
    }), { list: get }),

    pageUnreadSection: async (client, direction) => {
      const { unreadSection, selectedMailbox, mailboxes } = get();
      const mailbox = mailboxes.find((mb) => mb.id === selectedMailbox);
      if (!unreadSection || !mailbox || unreadSection.mailboxId !== selectedMailbox) return;
      const position = unreadSectionStep(unreadSection, unreadSectionSize(useSettingsStore.getState().mvUnreadSectionSize), direction);
      if (position === null) return;
      const loaded = await loadUnreadSection(client, mailbox, get, position);
      // Gone to another folder or view meanwhile.
      if (get().selectedMailbox !== selectedMailbox || get().unreadSection?.mailboxId !== selectedMailbox) return;
      applyUnreadSection(get, set, selectedMailbox, loaded);
    },
  };
}
