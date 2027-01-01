import type { Mailbox , Email} from "@/lib/jmap/types";
import type { SortLevel } from "@/lib/message-list-order";
import type { FolderList } from "@/lib/folder-list-cache";
import { withNewRows } from "@/stores/email/row-patches";
import type { StoreApi } from "zustand";
import { isUnifiedMailboxId, isCrossViewId, mergedViewOf } from "@/lib/jmap/types";
import type { IJMAPClient } from "@/lib/jmap/client-interface";
import { ownTags } from "@/stores/own-tags";
import { useSettingsStore, getMessageListOrderFor } from "@/stores/settings-store";
import { buildJMAPFilter, isFilterEmpty, textFilter } from "@/lib/jmap/search-utils";
import { askedFilters } from "@/stores/email/asked-filters";
import { knownTagIds } from "@/lib/known-tag-ids";
import { emailKeyFor, threadKeyFor } from "@/lib/thread-utils";
import { positionsByAccount, fetchTagEmails, trashAndJunkIds, searchAcrossAccounts, advancedSearchAcrossAccounts } from "@/lib/unified-mailbox";
import { isAllFoldersSearchScope } from "@/lib/search-scope-folders";
import { useAuthStore } from "@/stores/auth-store";
import { currentStoreEpoch } from "@/lib/store-epoch";
import { folderListKey, rememberFolderList, rememberedFolderList } from "@/lib/folder-list-cache";
import { openSectionRows, sectionFromUnreadRows, unreadSectionRowCount, withoutReached } from "@/lib/unread-first";
import { buildTagViewAccountClients, buildUnifiedAccountClients, tagViewAccounts, unifiedScopeOptions, withHitSource } from "@/stores/email/account-clients";
import { loadAggregatePage } from "@/stores/email/aggregate-pages";
import { applyEmailDeltaNow, seedNewMailBaseline } from "@/stores/email/delta-sync";
import { countsGivenBefore, type TagCounts } from "@/lib/jmap/tag-counts";
import { deferDraftThreads } from "@/lib/reply-drafts";
import { applyUnreadSection, draftThreadsPatch, hasDraftBaseline, loadDraftThreads, folderListFilter, folderListState, listRowKey, loadUnreadSection, runInitialDataLoad, threadCountsPatch, unreadFirstFor } from "@/stores/email/folder-list";
import { beginFirstPage, captureEmailListQuery, newList, noList, setForThisLogin, withoutListLeft } from "@/stores/email/list-requests";
import { coalesceRefresh } from "@/stores/email/refresh-coalescing";
import { isClientOnScreen, mailboxesInView, noteStartingClient, resolveActionClient, resolveEmailBlobContext } from "@/stores/email/routing";
import { settleSavedRows } from "@/stores/email/snapshot";
import { VIRTUAL_SCHEDULED_MAILBOX_ID, annotateScheduledEmail, annotateScheduledEmails, prepareFetchedRows } from "@/stores/email/scheduled";
import { acrossAccountsSearchOptions, pinSearchTime, searchTimeFor } from "@/stores/email/search-helpers";
import { endFirstPage } from "@/stores/email/reload-list";
import { cancelEmailSearch } from "@/stores/email/search-results";
import type { EmailListSync, EmailStore, StoreGet, StoreSet } from "@/stores/email/types";

/**
 * The plain folder list on screen and the key it is remembered under (see
 * lib/folder-list-cache). Null while the rows showing belong to no folder
 * list - a search, a tag, a unified view, or a folder still loading.
 */
const shownFolderLists = new WeakMap<StoreGet, { key: string; mailboxId: string; pageSize: number } | null>();

/** A page of a list as the loaders get it from the server. */
interface ListPage {
  emails: Email[];
  total: number;
  hasMore: boolean;
  errors?: Map<string, string>;
  threadCounts?: Record<string, number>;
  draftThreads?: Record<string, string>;
}

/**
 * First page of a unified or cross-account view. Those views use client-only
 * virtual mailbox ids (`__cross_*`, `__unified_*`) that no JMAP server
 * accepts as `inMailbox`, so they go through the fan-out loaders (as
 * loadMoreEmails and refreshCurrentMailbox do) instead of sending the virtual
 * id to getEmails, which the server rejects and the caller's catch then
 * empties the list (#791).
 */
async function fetchAggregateFirstPage(isCurrentView: () => boolean, set: StoreSet, get: StoreGet): Promise<void> {
  const { crossView, unifiedRole, searchQuery } = get();
  const searchFilters = askedFilters(get, get().searchFilters);
  // View state not resolved yet: don't send a virtual id and don't wipe
  // the current list - just stop the loading state.
  if (!crossView && !unifiedRole) {
    set({ isLoading: false });
    return;
  }
  const emailsPerPage = useSettingsStore.getState().emailsPerPage;
  const built = await buildUnifiedAccountClients(unifiedScopeOptions());
  if (!isCurrentView()) return;
  const hasFilters = !isFilterEmpty(searchFilters);
  const searchTime = hasFilters ? pinSearchTime(get) : undefined;
  const result = await loadAggregatePage(built, { crossView, unifiedRole, searchQuery, searchFilters }, emailsPerPage, 0, searchTime);
  const enrichedEmails = await prepareFetchedRows(result.emails, get);
  if (!isCurrentView()) return;
  set({
    ...newList(enrichedEmails),
    hasMoreEmails: result.hasMore,
    totalEmails: result.total,
    listOrder: crossView || hasFilters || searchQuery ? [] : getMessageListOrderFor(unifiedRole),
    // Merged from several accounts with the client comparator.
    listKeepsServerTextOrder: false,
    emailListSync: null,
    threadEmailsCache: new Map(),
    expandedThreadIds: new Set(),
    isLoadingThread: null,
    isLoading: false,
    unifiedErrors: result.errors,
  });
}

/**
 * First page of a tag view. Tags span folders AND accounts: the same keyword
 * sits on messages in the user's own account and in the group/shared
 * accounts they can reach, so the view fans out over all of them instead of
 * querying only the account of the folder that happened to be selected
 * (#1038). A tag view has no role, so it only follows the list order under
 * the "all folders" scope (#718).
 */
async function fetchTagFirstPage(client: IJMAPClient, selectedKeyword: string, isCurrentView: () => boolean, set: StoreSet, get: StoreGet): Promise<void> {
  const emailsPerPage = useSettingsStore.getState().emailsPerPage;
  const order = getMessageListOrderFor(null);
  const built = tagViewAccounts(get, client);
  // Selecting a tag keeps an active search (`handleTagSelect` does not
  // clear it), and the search paths narrow the tag rather than replace
  // it — so honour the query here too, or the list would flip between
  // narrowed and whole depending on which path last ran.
  const { searchQuery: tagQuery } = get();
  const tagFilters = askedFilters(get, get().searchFilters);
  const tagTime = !isFilterEmpty(tagFilters) ? pinSearchTime(get) : undefined;
  const tagFilter = tagTime
    ? buildJMAPFilter(tagQuery, tagFilters, undefined, knownTagIds(get().viewingAccountId), tagTime.timeZone, tagTime.now)
    : tagQuery
      ? textFilter(tagQuery)
      : undefined;
  const result = await fetchTagEmails(built, `$label:${selectedKeyword}`, emailsPerPage, 0, order, tagFilter);
  const enrichedEmails = await prepareFetchedRows(result.emails, get);
  if (!isCurrentView()) return;
  set({
    ...newList(enrichedEmails),
    hasMoreEmails: result.hasMore,
    totalEmails: result.total,
    listOrder: order,
    // Merged from several accounts with the client comparator.
    listKeepsServerTextOrder: false,
    // A server-side keyword filter cannot be delta-synced.
    emailListSync: null,
    threadEmailsCache: new Map(),
    expandedThreadIds: new Set(),
    isLoadingThread: null,
    isLoading: false,
    unifiedErrors: result.errors,
  });
  void get().fetchThreadEmailCounts(client);
}

/** What loading one real folder's list works with. */
interface FolderLoad {
  client: IJMAPClient;
  /** The client of the login the folder is in. */
  effectiveClient: IJMAPClient;
  mailboxId: string;
  mailbox: Mailbox | undefined;
  /** JMAP account of a shared folder; undefined for the login's own. */
  accountId: string | undefined;
  jmapMailboxId: string;
  categoryFilter: Record<string, unknown> | null;
  unreadFirst: boolean;
  order: SortLevel[];
  /** What the folder's list is remembered under (lib/folder-list-cache). */
  listKey: string;
  emailsPerPage: number;
  isCurrentView: () => boolean;
  /** Puts the "Unread first" inbox's section on screen once it loaded. */
  showSection: () => Promise<void>;
}

/** The folder, its account, filter and order, and the Unread section's load started beside the list's. */
function startFolderLoad(client: IJMAPClient, mailboxId: string, isCurrentView: () => boolean, set: StoreSet, get: StoreGet): FolderLoad {
  const emailsPerPage = useSettingsStore.getState().emailsPerPage;
  const effectiveClient = resolveActionClient(get, client);

  // Find the mailbox to get its accountId (for shared folder support)
  const mailboxes = mailboxesInView(get());
  const mailbox = mailboxes.find(mb => mb.id === mailboxId);
  // Only pass accountId for shared mailboxes, not for primary account
  const accountId = mailbox?.isShared ? mailbox.accountId : undefined;
  // Use originalId for JMAP queries (shared mailboxes use namespaced IDs in the store)
  const jmapMailboxId = mailbox?.originalId || mailboxId;

  // Plugin-registered category tabs (Gmail-style) AND their resolved JMAP
  // filter fragment into the mailbox view, and the "Unread first" inbox
  // leaves its unread mail to the section above the list.
  const categoryFilter = folderListFilter(get, mailbox, get());
  const unreadFirst = unreadFirstFor(mailbox, get());
  const sectionLoad = unreadFirst && mailbox
    ? loadUnreadSection(client, mailbox, get).catch((error) => {
        console.error('Failed to fetch the unread section:', error);
        return null;
      })
    : null;
  const showSection = async () => {
    if (!sectionLoad) return;
    const loaded = await sectionLoad;
    if (loaded && isCurrentView()) applyUnreadSection(get, set, mailboxId, loaded);
  };

  // The configured list order (#718).
  const order = getMessageListOrderFor(mailbox?.role);
  const listKey = folderListKey({
    login: useAuthStore.getState().activeAccountId,
    viewingAccountId: get().viewingAccountId,
    // The login tells own accounts apart; a shared folder adds its owner.
    accountId: accountId ?? '',
    mailboxId,
    filter: categoryFilter,
    order,
  });
  return {
    client, effectiveClient, mailboxId, mailbox, accountId, jmapMailboxId, categoryFilter, unreadFirst, order,
    listKey, emailsPerPage, isCurrentView, showSection,
  };
}

/**
 * Paints what this folder showed last time, if it is remembered: the rows are
 * there at once, the fresh page replaces them when it lands, and a failed
 * load leaves them in place instead of emptying the folder.
 */
function paintRememberedList(load: FolderLoad, background: boolean, set: StoreSet, get: StoreGet): FolderList | undefined {
  const { listKey, mailboxId, order, unreadFirst, emailsPerPage } = load;
  const remembered = background ? undefined : rememberedFolderList(listKey);
  if (remembered) {
    set({
      ...newList(annotateScheduledEmails(get, remembered.emails, get().scheduledSubmissionByEmailId)),
      hasMoreEmails: remembered.hasMoreEmails,
      totalEmails: remembered.totalEmails,
      listOrder: order,
      // The state the page was current at, if it was a plain folder list:
      // a push delta, and the catch-up below, start from it.
      emailListSync: remembered.sync?.mailboxId === mailboxId ? remembered.sync : null,
      threadEmailCounts: remembered.threadEmailCounts ?? new Map(),
      draftThreads: remembered.draftThreads ?? new Map(),
      threadEmailsCache: new Map(),
      expandedThreadIds: new Set(),
      isLoadingThread: null,
      isLoading: false,
      // The remembered page holds the section's rows too; they are its unread ones.
      unreadSection: unreadFirst ? sectionFromUnreadRows(remembered.emails, mailboxId) : null,
    });
  } else if (!unreadFirst) {
    set({ unreadSection: null });
  }
  // Until this folder's rows are on screen, edits to the list belong to
  // whatever was showing before and must not be remembered under this key.
  shownFolderLists.set(get, remembered ? { key: listKey, mailboxId, pageSize: emailsPerPage } : null);
  return remembered;
}

/**
 * Whether rows already on screen for this folder can be brought up to date
 * from their baseline instead of reloading the page: a remembered page, or
 * the background refresh of rows shown for this folder in this order (an
 * account switch or boot restoring its snapshot), with a baseline and no
 * category tab, which a delta cannot re-evaluate.
 */
function canCatchUp(load: FolderLoad, background: boolean, remembered: FolderList | undefined, get: StoreGet): boolean {
  const { mailboxId, order, categoryFilter, listKey, emailsPerPage } = load;
  // Not while the rows are another folder's, or none came in: the baseline isn't theirs.
  const shownSync = get().oldRows ? null : get().emailListSync;
  const refreshesShownRows = background && !remembered && !!shownSync
    && shownSync.mailboxId === mailboxId
    && JSON.stringify(get().listOrder) === JSON.stringify(order);
  if (refreshesShownRows) shownFolderLists.set(get, { key: listKey, mailboxId, pageSize: emailsPerPage });
  return (!!remembered || refreshesShownRows) && !!shownSync && !categoryFilter;
}

/**
 * Brings the rows on screen up to date with what changed since their
 * baseline (Email/changes): usually nothing, and then the rows stay as they
 * are instead of being re-read and rendered again. True when that settled
 * the list; false when the full page has to be loaded (more changed than the
 * delta can settle). Undefined when the user left the view meanwhile.
 */
async function catchUpShownRows(load: FolderLoad, remembered: FolderList | undefined, set: StoreSet, get: StoreGet): Promise<boolean | undefined> {
  const { client, effectiveClient, listKey, emailsPerPage, accountId, isCurrentView } = load;
  const upToDate = await applyEmailDeltaNow(client, null, get, set);
  if (!isCurrentView()) return undefined;
  if (!upToDate) return false;
  await load.showSection();
  if (!isCurrentView()) return undefined;
  rememberFolderList(listKey, folderListState(get()), emailsPerPage);
  // Any listed conversation whose size the remembered page lacks (a boot
  // snapshot carries none).
  const counts = get().threadEmailCounts;
  if (get().emails.some((e) => e.threadId && !counts.has(threadKeyFor(e)))) {
    void get().fetchThreadEmailCounts(client);
  }
  // Nor the drafts' conversations (#1798).
  if (!remembered?.draftThreads || (deferDraftThreads(effectiveClient) && !hasDraftBaseline(remembered.draftThreads))) {
    loadDraftThreads(effectiveClient, accountId, isCurrentView, set, get);
  }
  return true;
}

/** Loads the folder's first page and puts it on screen in place of what showed. */
async function fetchFolderFirstPage(load: FolderLoad, set: StoreSet, get: StoreGet): Promise<void> {
  const { client, effectiveClient, mailboxId, accountId, jmapMailboxId, categoryFilter, order, listKey, emailsPerPage, isCurrentView } = load;
  const result = await effectiveClient.getEmails(
    jmapMailboxId,
    accountId,
    emailsPerPage,
    0,
    undefined,
    true,
    categoryFilter ?? undefined,
    order,
  );
  seedNewMailBaseline(effectiveClient, accountId ?? effectiveClient.getAccountId(), result.state);
  const enrichedEmails = await prepareFetchedRows(result.emails, get);
  if (!isCurrentView()) return;
  // Only a plain folder list can be delta-synced; category views filter
  // server-side, and a delta cannot tell which changed rows would match
  // that filter.
  const emailListSync: EmailListSync | null =
    result.state && !categoryFilter
      ? {
          state: result.state,
          accountId: accountId ?? effectiveClient.getAccountId(),
          mailboxId,
        }
      : null;
  const threadCounts = threadCountsPatch(enrichedEmails, result.threadCounts, get().threadEmailCounts);
  set({
    ...draftThreadsPatch(result.draftThreads),
    ...newList(enrichedEmails),
    hasMoreEmails: result.hasMore,
    totalEmails: result.total,
    listOrder: order,
    listKeepsServerTextOrder: effectiveClient.keepsServerTextOrder(accountId),
    emailListSync,
    // Clear thread caches since the email list was fully replaced
    threadEmailsCache: new Map(),
    expandedThreadIds: new Set(),
    isLoadingThread: null,
    ...threadCounts,
    isLoading: false
  });
  shownFolderLists.set(get, { key: listKey, mailboxId, pageSize: emailsPerPage });
  if (deferDraftThreads(effectiveClient)) loadDraftThreads(effectiveClient, accountId, isCurrentView, set, get);
  await load.showSection();
  if (!isCurrentView()) return;
  rememberFolderList(listKey, folderListState(get()), emailsPerPage);
  // Only a server that did not answer the chained Thread/get needs a
  // request of its own for the conversation sizes.
  if (!('threadEmailCounts' in threadCounts)) void get().fetchThreadEmailCounts(client);
}

/**
 * A real folder's list: what it showed last time at once, then brought up to
 * date from its baseline, or else its first page. `progress.background` turns
 * true once rows are on screen, so a failure leaves them there.
 */
async function fetchFolderList(client: IJMAPClient, mailboxId: string, progress: { background: boolean }, isCurrentView: () => boolean, set: StoreSet, get: StoreGet): Promise<void> {
  const load = startFolderLoad(client, mailboxId, isCurrentView, set, get);
  const remembered = paintRememberedList(load, progress.background, set, get);
  if (remembered) progress.background = true;
  if (canCatchUp(load, progress.background, remembered, get)) {
    const settled = await catchUpShownRows(load, remembered, set, get);
    if (settled !== false) return;
  }
  await fetchFolderFirstPage(load, set, get);
}

/**
 * The tag counts last shown per login and account ('' for the login's own),
 * so a count the server refuses keeps its badge instead of dropping it.
 */
const lastTagCounts = new WeakMap<IJMAPClient, Map<string, TagCounts>>();

/** What loadMoreEmails knew about the list when it was asked for. */
type ListSnapshot = Pick<EmailStore, 'emails' | 'selectedMailbox' | 'searchQuery' | 'selectedKeyword' | 'isUnifiedView' | 'unifiedRole' | 'crossView'>;

/**
 * The next page of the unified and cross-account views, which fan out over
 * every account's folders. When a search query or advanced filter is active
 * the search is paginated instead of the browse, so "load more" matches what
 * is on screen.
 */
async function loadMoreAggregate(view: ListSnapshot, isCurrentView: () => boolean, set: StoreSet, get: StoreGet): Promise<void> {
  const { emails, searchQuery, unifiedRole, crossView } = view;
  set({ isLoadingMore: true, error: null });
  try {
    const emailsPerPage = useSettingsStore.getState().emailsPerPage;
    const position = positionsByAccount(emails);
    const built = await buildUnifiedAccountClients(unifiedScopeOptions());
    const searchFilters = askedFilters(get, get().searchFilters);
    const searchTime = !isFilterEmpty(searchFilters) ? searchTimeFor(get) : undefined;
    const result = await loadAggregatePage(built, { crossView, unifiedRole, searchQuery, searchFilters }, emailsPerPage, position, searchTime);
    const currentEmails = get().emails;
    // By row key: ids repeat across the accounts of the view.
    const existingKeys = new Set(currentEmails.map(emailKeyFor));
    const newEmails = result.emails.filter(e => !existingKeys.has(emailKeyFor(e)));
    const enrichedNewEmails = await prepareFetchedRows(newEmails, get);
    if (!isCurrentView()) return;
    set({
      // Against the list as it is now: a refresh or a delete may have landed meanwhile.
      emails: withNewRows(get().emails, enrichedNewEmails),
      hasMoreEmails: result.hasMore,
      totalEmails: result.total,
      isLoadingMore: false,
      unifiedErrors: result.errors,
    });
  } catch (error) {
    if (!isCurrentView()) return;
    console.error(`Failed to load more ${crossView ? 'cross-account' : 'unified'} emails:`, error);
    set({
      error: error instanceof Error ? error.message : "Failed to load more emails",
      isLoadingMore: false,
    });
  }
}

/**
 * The next page of a search: with the same scope the search itself ran
 * under, not the folder that happens to be open in the list. Inside a tag
 * view the search narrows the tag (see searchEmails), so the page carries the
 * same keyword AND the same query, or it would append unrelated all-folders
 * hits to a tag list. Undefined when the user left the view meanwhile.
 */
async function nextSearchPage(client: IJMAPClient, effectiveClient: IJMAPClient, view: ListSnapshot, emailsPerPage: number, isCurrentView: () => boolean, set: StoreSet, get: StoreGet): Promise<ListPage | undefined> {
  const { emails, searchQuery, selectedKeyword } = view;
  const searchFilters = askedFilters(get, get().searchFilters);
  const hasFilters = !isFilterEmpty(searchFilters);
  const searchTime = hasFilters ? searchTimeFor(get) : undefined;
  if (selectedKeyword) {
    const result = await fetchTagEmails(
      tagViewAccounts(get, client), `$label:${selectedKeyword}`, emailsPerPage, positionsByAccount(emails), getMessageListOrderFor(null),
      hasFilters
        ? buildJMAPFilter(searchQuery, searchFilters, undefined, knownTagIds(get().viewingAccountId), searchTime?.timeZone, searchTime?.now)
        : textFilter(searchQuery),
    );
    if (!isCurrentView()) return undefined;
    set({ unifiedErrors: result.errors });
    return result;
  }
  const { searchMailboxId } = get();
  if (isAllFoldersSearchScope(searchMailboxId)) {
    // Folder-less scope: the next page of the same own + group account
    // fan-out the search ran (#1082).
    const built = tagViewAccounts(get, client);
    const scope = acrossAccountsSearchOptions(searchMailboxId);
    const result = hasFilters
      ? await advancedSearchAcrossAccounts(built, buildJMAPFilter(searchQuery, searchFilters, undefined, knownTagIds(get().viewingAccountId), searchTime?.timeZone, searchTime?.now), emailsPerPage, positionsByAccount(emails), scope)
      : await searchAcrossAccounts(built, searchQuery, emailsPerPage, positionsByAccount(emails), scope);
    if (!isCurrentView()) return undefined;
    set({ unifiedErrors: result.errors });
    return result;
  }
  const mailbox = mailboxesInView(get()).find(mb => mb.id === searchMailboxId);
  const jmapMailboxId = mailbox?.originalId || searchMailboxId;
  const accountId = mailbox?.isShared ? mailbox.accountId : undefined;
  const page = hasFilters
    ? await effectiveClient.advancedSearchEmails(
        buildJMAPFilter(searchQuery, searchFilters, jmapMailboxId, knownTagIds(get().viewingAccountId), searchTime?.timeZone, searchTime?.now), accountId, emailsPerPage, emails.length)
    : await effectiveClient.searchEmails(searchQuery, jmapMailboxId, accountId, emailsPerPage, emails.length);
  return { ...page, emails: withHitSource(get, client, accountId, page.emails) };
}

/**
 * The next page of a folder, filtered like its first page (the category tab)
 * and in the same order. Rows kept out of a keyword order (the open
 * conversation, see refreshCurrentMailbox) are not part of the loaded head of
 * the server order, and neither are the rows of the Unread section: counting
 * them would skip as many rows. Undefined when the user left the view.
 */
async function nextFolderPage(effectiveClient: IJMAPClient, view: ListSnapshot, emailsPerPage: number, isCurrentView: () => boolean, set: StoreSet, get: StoreGet): Promise<ListPage | undefined> {
  const { emails, selectedMailbox } = view;
  const mailbox = mailboxesInView(get()).find(mb => mb.id === selectedMailbox);
  // Only pass accountId for shared mailboxes, not for primary account
  const accountId = mailbox?.isShared ? mailbox.accountId : undefined;
  // Use originalId for JMAP queries (shared mailboxes use namespaced IDs in the store)
  const jmapMailboxId = mailbox?.originalId || selectedMailbox;
  const categoryFilter = folderListFilter(get, mailbox, get());
  const retained = get().retainedInViewIds;
  const outOfOrder = emails.filter(e => retained.has(emailKeyFor(e))).length
    + unreadSectionRowCount(emails, get().unreadSection);
  const result = await effectiveClient.getEmails(
    jmapMailboxId,
    accountId,
    emailsPerPage,
    emails.length - outOfOrder,
    undefined,
    true,
    categoryFilter ?? undefined,
    getMessageListOrderFor(mailbox?.role),
  );
  if (!isCurrentView()) return undefined;
  // A kept row this page reached is back in order, and so is a row
  // of the Unread section that was read since, but for the open
  // conversation's (openSectionRows).
  const reached = new Set(result.emails.map(e => e.id));
  const reachedKeys = new Set(result.emails.map(emailKeyFor));
  if (outOfOrder > 0 && [...retained].some(key => reachedKeys.has(key))) {
    set({ retainedInViewIds: new Set([...get().retainedInViewIds].filter(key => !reachedKeys.has(key))) });
  }
  const open = get().selectedEmail;
  const unreadSection = withoutReached(
    get().unreadSection,
    reached,
    openSectionRows(get().emails, get().unreadSection, open ? threadKeyFor(open) : null),
  );
  if (unreadSection !== get().unreadSection) set({ unreadSection });
  return result;
}

/**
 * The next page of the list on screen: of its search, of its tag (the same
 * cross-account fan-out the first page ran, same keyword, no folder
 * constraint, same order, #1038), or of its folder.
 */
async function nextListPage(client: IJMAPClient, effectiveClient: IJMAPClient, view: ListSnapshot, emailsPerPage: number, isCurrentView: () => boolean, set: StoreSet, get: StoreGet): Promise<ListPage | undefined> {
  if (view.searchQuery || !isFilterEmpty(get().searchFilters)) {
    return nextSearchPage(client, effectiveClient, view, emailsPerPage, isCurrentView, set, get);
  }
  if (view.selectedKeyword) {
    const result = await fetchTagEmails(
      tagViewAccounts(get, client), `$label:${view.selectedKeyword}`, emailsPerPage, positionsByAccount(view.emails), getMessageListOrderFor(null),
    );
    if (!isCurrentView()) return undefined;
    set({ unifiedErrors: result.errors });
    return result;
  }
  return nextFolderPage(effectiveClient, view, emailsPerPage, isCurrentView, set, get);
}

/** Adds the next page to the list as it is once plugins are done with the new rows. */
async function appendNextPage(client: IJMAPClient, result: ListPage, isCurrentView: () => boolean, set: StoreSet, get: StoreGet): Promise<void> {
  // Deduplicate: the server may return overlapping results if new emails
  // arrived between paginated requests and shifted positions. By row
  // key: a tag view or a search across folders lists several accounts,
  // whose ids repeat.
  const existingKeys = new Set(get().emails.map(emailKeyFor));
  const newEmails = result.emails.filter((e: Email) => !existingKeys.has(emailKeyFor(e)));

  const enrichedNewEmails = await prepareFetchedRows(newEmails, get);
  if (!isCurrentView()) return;
  const threadCounts = threadCountsPatch(enrichedNewEmails, result.threadCounts, get().threadEmailCounts);
  set({
    // Merged into the list as it is now, not as it was before the
    // plugins ran: a refresh or a delete may have landed meanwhile.
    emails: withNewRows(get().emails, enrichedNewEmails),
    hasMoreEmails: result.hasMore,
    totalEmails: result.total,
    ...threadCounts,
    ...draftThreadsPatch(result.draftThreads),
    isLoadingMore: false
  });
  // Thread counts for the new rows, unless the page brought them along.
  if (enrichedNewEmails.length > 0 && !('threadEmailCounts' in threadCounts)) {
    void get().fetchThreadEmailCounts(client);
  }
}

export function createListSlice(set: StoreSet, get: StoreGet): Pick<EmailStore, 'setLoadingEmail' | 'holdListRow' | 'selectKeyword' | 'fetchTagCounts' | 'prefetchInitialData' | 'fetchEmails' | 'loadMoreEmails' | 'fetchEmailContent'> {
  return {
    setLoadingEmail: (loading) => set({ isLoadingEmail: loading }),

    holdListRow: (rowKey) => {
      const { listHold, emails, isScheduledView } = get();
      if (listHold?.rowKey === rowKey) return;
      const keywords = new Map<string, Email['keywords']>();
      for (const email of emails) {
        if (listRowKey(email, isScheduledView) === rowKey) keywords.set(email.id, email.keywords);
      }
      set({ listHold: { rowKey, keywords } });
    },

    selectKeyword: (keyword, accountId = null) => set(state => ({
      ...cancelEmailSearch(get, state),
      selectedKeyword: keyword,
      selectedKeywordAccountId: keyword ? accountId : null,
      ...withoutListLeft(state, { selectedKeyword: keyword, selectedKeywordAccountId: keyword ? accountId : null }),
      ...(keyword ? undefined : mergedViewOf(state.selectedMailbox)),
    })),

    fetchTagCounts: (client) => coalesceRefresh(client, 'tagCounts', async () => {
      // A fetch through a login not on screen has nothing to show here (isClientOnScreen).
      if (!isClientOnScreen(get, client)) return;
      const epoch = currentStoreEpoch();
      try {
        const keywords = ownTags();
        if (keywords.length === 0) {
          set({ tagCounts: {} });
          return;
        }
        const tagIds = keywords.map(k => k.id);
        // The badge counts what the tag view lists: messages in the own account
        // AND in the group/shared accounts this login reaches (#1038). Sum the
        // per-account counts. A count an account refused keeps its last value,
        // and the counts it did give are used.
        // Trash and Junk are left out of both, see fetchTagEmails (#1156).
        const built = buildTagViewAccountClients(get, client);
        const perAccount = await Promise.allSettled(
          built.map((a) => a.client.getTagCounts(tagIds, a.isShared ? a.accountId : undefined, trashAndJunkIds(a))),
        );
        const last = lastTagCounts.get(client) ?? new Map<string, TagCounts>();
        const kept = new Map<string, TagCounts>();
        const counts: TagCounts = {};
        perAccount.forEach((outcome, i) => {
          const key = built[i].isShared ? built[i].accountId : '';
          const given = outcome.status === 'fulfilled' ? outcome.value : countsGivenBefore(outcome.reason);
          const accountCounts: TagCounts = outcome.status === 'fulfilled' ? given : {};
          if (outcome.status !== 'fulfilled') {
            for (const id of tagIds) {
              const value = given[id] ?? last.get(key)?.[id];
              if (value) accountCounts[id] = value;
            }
          }
          kept.set(key, accountCounts);
          for (const [id, c] of Object.entries(accountCounts)) {
            const cur = counts[id] ?? { total: 0, unread: 0 };
            counts[id] = { total: cur.total + c.total, unread: cur.unread + c.unread };
          }
        });
        // Counted in an account that is no longer on screen.
        if (currentStoreEpoch() !== epoch) return;
        lastTagCounts.set(client, kept);
        set({ tagCounts: counts });
      } catch (error) {
        console.error('Failed to fetch tag counts:', error);
      }
    }),

    // Overlapping callers (login() and a slow page effect) share one load (runInitialDataLoad).
    prefetchInitialData: async (client, options) => runInitialDataLoad(client, async () => {
      if (options?.becomesActive) noteStartingClient(client);
      let quotaFetched = false;
      await get().fetchMailboxes(client, {
        includeQuota: true,
        onQuotaResolved: () => { quotaFetched = true; },
      });
      if (!quotaFetched) {
        void get().fetchQuota(client);
      }
      await get().fetchEmails(client);
      const loaded = get().mailboxes.length > 0;
      // Tag counts can finish whenever; don't block the prefetch on them.
      void get().fetchTagCounts(client);
      return loaded;
    }),

    fetchEmails: async (client, mailboxId, opts) => {
      settleSavedRows();
      // A fetch through a login not on screen has nothing to show here (isClientOnScreen).
      if (!isClientOnScreen(get, client)) return;
      const cancelledSearch = cancelEmailSearch(get, get());
      const { isCurrentView, end } = beginFirstPage(get);
      // A background refresh (e.g. after an account switch restored a cached list)
      // repopulates the list without showing the loading overlay, so switching to
      // an already-visited account doesn't flash a spinner over the visible mail.
      const progress = { background: opts?.background ?? false };
      try {
        // Loading a real mailbox is a fresh navigation (leaving any cross view), so
        // drop the unread/starred retain set and the held row.
        set({
          ...cancelledSearch, isLoading: !progress.background, isLoadingMore: false,
          error: null, listError: null, retainedInViewIds: new Set(), listHold: null,
        }); // Keep previous emails visible during transition
        const targetMailboxId = mailboxId || get().selectedMailbox;
        if (targetMailboxId === VIRTUAL_SCHEDULED_MAILBOX_ID) {
          set({ isLoading: false, ...newList([]), hasMoreEmails: false, totalEmails: 0 });
          await get().fetchScheduledEmails(client);
          return;
        }
        // A tag view takes precedence over the selected folder or merged view.
        const { selectedKeyword } = get();
        if (selectedKeyword) {
          await fetchTagFirstPage(client, selectedKeyword, isCurrentView, set, get);
          return;
        }
        if (isCrossViewId(targetMailboxId) || isUnifiedMailboxId(targetMailboxId)) {
          await fetchAggregateFirstPage(isCurrentView, set, get);
          return;
        }
        await fetchFolderList(client, targetMailboxId, progress, isCurrentView, set, get);
      } catch (error) {
        if (!isCurrentView()) return;
        console.error('Failed to fetch emails:', error);
        // A failed background refresh must not wipe the list it was refreshing -
        // keep the restored/prefetched emails visible and just surface the error.
        const message = error instanceof Error ? error.message : "Failed to fetch emails";
        if (progress.background) {
          set({ error: message, listError: message });
        } else {
          set({
            error: message,
            listError: message,
            isLoading: false,
            ...noList(),
          });
        }
      } finally {
        endFirstPage(end, isCurrentView, get, client);
      }
    },

    loadMoreEmails: async (client) => {
      // A fetch through a login not on screen has nothing to show here (isClientOnScreen).
      if (!isClientOnScreen(get, client)) return;
      const view = get();
      const isCurrentView = captureEmailListQuery(get);

      // Don't load if already loading or no more emails
      if (view.isLoadingMore || !view.hasMoreEmails || view.oldRows) return;

      if (view.isUnifiedView && (view.crossView || view.unifiedRole)) {
        await loadMoreAggregate(view, isCurrentView, set, get);
        return;
      }

      set({ isLoadingMore: true, error: null });
      try {
        if (view.selectedMailbox === VIRTUAL_SCHEDULED_MAILBOX_ID) {
          set({ isLoadingMore: false });
          await get().loadMoreScheduledEmails(client);
          return;
        }
        const effectiveClient = resolveActionClient(get, client);
        const emailsPerPage = useSettingsStore.getState().emailsPerPage;
        const page = await nextListPage(client, effectiveClient, view, emailsPerPage, isCurrentView, set, get);
        if (!page) return;
        await appendNextPage(client, page, isCurrentView, set, get);
      } catch (error) {
        if (!isCurrentView()) return;
        console.error('Failed to load more emails:', error);
        set({
          error: error instanceof Error ? error.message : "Failed to load more emails",
          isLoadingMore: false
        });
      }
    },

    fetchEmailContent: async (client, emailId, ownerAccountId, options) => {
      // The answer is about this login: after an account switch it touches nothing.
      const setHere = setForThisLogin(set);
      try {
        // Route to the owning account. In aggregate views (All Mail, unified,
        // cross-account) the selected mailbox is virtual, so derive the client +
        // accountId from the email itself (handles shared/group accounts); fall
        // back to the selected-mailbox shared-folder logic for normal views.
        const selected = get().selectedEmail;
        let listEmail = selected?.id === emailId ? selected : get().emails.find(e => e.id === emailId);
        let { client: actionClient, accountId } = resolveEmailBlobContext(get, listEmail ?? null, client);
        // A link names the account of its message, the login's own one too; a
        // listed row with its id is that message only when it is in that
        // account through this client.
        if (ownerAccountId && (actionClient !== client || (accountId ?? client.getAccountId()) !== ownerAccountId)) {
          listEmail = undefined;
          actionClient = client;
          accountId = ownerAccountId;
        }
        if (!actionClient) throw new Error('No connected client for email source');

        // With rethrow the caller tells a failed request from a missing message.
        const email = options?.rethrow
          ? await actionClient.getEmail(emailId, accountId, { throwOnError: true })
          : await actionClient.getEmail(emailId, accountId);

        if (email) {
          // Email/get does not return client-only source metadata. Keep the source
          // captured before the await, including automatic selection after actions.
          // Only carry stamps the list row has. A direct-folder row stays
          // unstamped, since threadKeyFor scopes keys by these stamps.
          const annotatedEmail = annotateScheduledEmail(get, {
            ...email,
            sourceClientAccountId: listEmail?.sourceClientAccountId,
            sourceAccountId: listEmail?.sourceAccountId,
          }, get().scheduledSubmissionByEmailId);
          annotatedEmail.accountId = listEmail?.accountId;
          annotatedEmail.accountLabel = listEmail?.accountLabel;
          annotatedEmail.sourceFolder = listEmail?.sourceFolder;
          if (options?.select !== false) setHere({ selectedEmail: annotatedEmail });
          return annotatedEmail;
        }
        return email;
      } catch (error) {
        setHere({
          error: error instanceof Error ? error.message : "Failed to fetch email content"
        });
        if (options?.rethrow) throw error;
        return null;
      }
    },
  };
}

/**
 * A folder's remembered list follows what happens to it on screen - a message
 * read, archived or deleted here is shown that way when the folder is opened
 * again, rather than as it was when the folder was loaded.
 */
export function followShownFolderList(store: StoreApi<EmailStore>): void {
  store.subscribe((state, prev) => {
    if (state.mailboxes.length === 0 && state.emails.length === 0) {
      shownFolderLists.delete(store.getState);
      return;
    }
    const shownFolderList = shownFolderLists.get(store.getState);
    if (
      (state.emails === prev.emails && state.threadEmailCounts === prev.threadEmailCounts && state.draftThreads === prev.draftThreads) ||
      !shownFolderList
    )
      return;
    if (
      // Not this folder's list: another one's rows, or none that came in.
      state.oldRows ||
      state.selectedMailbox !== shownFolderList.mailboxId ||
      state.searchQuery ||
      !isFilterEmpty(state.searchFilters) ||
      state.selectedKeyword ||
      state.isUnifiedView ||
      state.isScheduledView
    ) {
      shownFolderLists.delete(store.getState);
      return;
    }
    rememberFolderList(shownFolderList.key, folderListState(state), shownFolderList.pageSize);
  });
}
