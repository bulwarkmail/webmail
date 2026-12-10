import { setForThisLogin } from "@/stores/email/list-requests";
import { withNewRows } from "@/stores/email/row-patches";
import type { StoreApi } from "zustand";
import { Email, isUnifiedMailboxId, isCrossViewId } from "@/lib/jmap/types";
import type { IJMAPClient } from "@/lib/jmap/client-interface";
import { useSettingsStore, getMessageListOrderFor } from "@/stores/settings-store";
import { buildJMAPFilter, isFilterEmpty, textFilter } from "@/lib/jmap/search-utils";
import { knownTagIds } from "@/lib/known-tag-ids";
import { emailKeyFor, threadKeyFor } from "@/lib/thread-utils";
import { positionsByAccount, fetchTagEmails, trashAndJunkIds, searchAcrossAccounts, advancedSearchAcrossAccounts } from "@/lib/unified-mailbox";
import { isAllFoldersSearchScope } from "@/lib/search-scope-folders";
import { useAuthStore } from "@/stores/auth-store";
import { currentStoreEpoch } from "@/lib/store-epoch";
import { folderListKey, forgetFolderLists, rememberFolderList, rememberedFolderList } from "@/lib/folder-list-cache";
import { openSectionRows, sectionFromUnreadRows, unreadSectionRowCount, withoutReached } from "@/lib/unread-first";
import { buildTagViewAccountClients, buildUnifiedAccountClients, tagViewAccounts, unifiedScopeOptions } from "@/stores/email/account-clients";
import { loadAggregatePage } from "@/stores/email/aggregate-pages";
import { applyEmailDeltaNow } from "@/stores/email/delta-sync";
import { applyUnreadSection, draftThreadsPatch, folderListFilter, folderListState, listRowKey, loadUnreadSection, threadCountsPatch, unreadFirstFor } from "@/stores/email/folder-list";
import { beginEmailListRequest, captureEmailListQuery } from "@/stores/email/list-requests";
import { mockEmailData } from "@/stores/email/mock-data";
import { coalesceRefresh } from "@/stores/email/refresh-coalescing";
import { resolveActionClient, resolveActionMailboxes, resolveEmailBlobContext } from "@/stores/email/routing";
import { VIRTUAL_SCHEDULED_MAILBOX_ID, annotateScheduledEmail, annotateScheduledEmails, prepareFetchedRows } from "@/stores/email/scheduled";
import { acrossAccountsSearchOptions } from "@/stores/email/search-helpers";
import { cancelEmailSearch } from "@/stores/email/search-results";
import { EmailListSync, EmailStore, StoreGet, StoreSet } from "@/stores/email/types";

// List requests can finish after navigation. Never apply an old folder/tag
// response (or error) to the view the user has since selected.
/**
 * The plain folder list on screen and the key it is remembered under (see
 * lib/folder-list-cache). Null while the rows showing belong to no folder
 * list - a search, a tag, a unified view, or a folder still loading.
 */
let shownFolderList: { key: string; mailboxId: string; pageSize: number } | null = null;

export function createListSlice(set: StoreSet, get: StoreGet): Pick<EmailStore, 'setEmails' | 'setLoading' | 'setLoadingEmail' | 'setError' | 'holdListRow' | 'selectKeyword' | 'fetchTagCounts' | 'prefetchInitialData' | 'fetchEmails' | 'loadMoreEmails' | 'fetchEmailContent' | 'loadMockData'> {
  return {
    setEmails: (emails) => set({ emails }),

    setLoading: (loading) => set({ isLoading: loading }),

    setLoadingEmail: (loading) => set({ isLoadingEmail: loading }),

    setError: (error) => set({ error }),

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
      ...cancelEmailSearch(state),
      selectedKeyword: keyword,
      selectedKeywordAccountId: keyword ? accountId : null,
      isLoadingMore: false,
      selectedEmail: null,
      selectedEmailKeys: new Set(),
      expandedThreadIds: new Set(),
      threadEmailsCache: new Map(),
      threadEmailCounts: new Map(),
      draftThreads: new Map(),
      viewToken: state.viewToken + 1,
      isUnifiedView: false,
      unifiedRole: null,
      crossView: null,
    })),

    fetchTagCounts: (client) => coalesceRefresh(client, 'tagCounts', async () => {
      const epoch = currentStoreEpoch();
      try {
        const keywords = useSettingsStore.getState().emailKeywords;
        if (keywords.length === 0) {
          set({ tagCounts: {} });
          return;
        }
        const tagIds = keywords.map(k => k.id);
        // The badge counts what the tag view lists: messages in the own account
        // AND in the group/shared accounts this login reaches (#1038). Sum the
        // per-account counts; an account that fails just contributes nothing.
        // Trash and Junk are left out of both, see fetchTagEmails (#1156).
        const built = buildTagViewAccountClients(client);
        const perAccount = await Promise.allSettled(
          built.map((a) => a.client.getTagCounts(tagIds, a.isShared ? a.accountId : undefined, trashAndJunkIds(a))),
        );
        const counts: Record<string, { total: number; unread: number }> = {};
        for (const outcome of perAccount) {
          if (outcome.status !== 'fulfilled') continue;
          for (const [id, c] of Object.entries(outcome.value)) {
            const cur = counts[id] ?? { total: 0, unread: 0 };
            counts[id] = { total: cur.total + c.total, unread: cur.unread + c.unread };
          }
        }
        // Counted in an account that is no longer on screen.
        if (currentStoreEpoch() !== epoch) return;
        set({ tagCounts: counts });
      } catch (error) {
        console.error('Failed to fetch tag counts:', error);
      }
    }),

    prefetchInitialData: async (client) => {
      // Coalesce overlapping callers (e.g. login() and a slow home-page useEffect
      // racing for the same fetch). The promise is stashed on the client so we
      // don't need a separate keyed map and stale entries can't outlive the client.
      const target = client as IJMAPClient & { __prefetchPromise?: Promise<void>; __initialDataLoaded?: boolean };
      if (target.__prefetchPromise) return target.__prefetchPromise;
      target.__prefetchPromise = (async () => {
        try {
          await Promise.all([
            get().fetchMailboxes(client),
            get().fetchQuota(client),
          ]);
          const { selectedMailbox } = get();
          if (selectedMailbox) {
            await get().fetchEmails(client, selectedMailbox);
          } else {
            await get().fetchEmails(client);
          }
          target.__initialDataLoaded = get().mailboxes.length > 0;
          // Tag counts can finish whenever; don't block the prefetch on them.
          void get().fetchTagCounts(client);
        } finally {
          delete target.__prefetchPromise;
        }
      })();
      return target.__prefetchPromise;
    },

    fetchEmails: async (client, mailboxId, opts) => {
      const cancelledSearch = cancelEmailSearch(get());
      const isCurrentView = beginEmailListRequest();
      // A background refresh (e.g. after an account switch restored a cached list)
      // repopulates the list without showing the loading overlay, so switching to
      // an already-visited account doesn't flash a spinner over the visible mail.
      let background = opts?.background ?? false;
      // Loading a real mailbox is a fresh navigation (leaving any cross view), so
      // drop the unread/starred retain set and the held row.
      set({
        ...cancelledSearch, isLoading: !background, isLoadingMore: false,
        error: null, retainedInViewIds: new Set(), listHold: null,
      }); // Keep previous emails visible during transition
      try {
        const targetMailboxId = mailboxId || get().selectedMailbox;
        if (targetMailboxId === VIRTUAL_SCHEDULED_MAILBOX_ID) {
          set({ isLoading: false, emails: [], hasMoreEmails: false, totalEmails: 0 });
          await get().fetchScheduledEmails(client);
          return;
        }

        // Unified / cross-account views use client-only virtual mailbox ids
        // (`__cross_*`, `__unified_*`) that no JMAP server accepts as `inMailbox`.
        // Route them through the fan-out loaders (mirrors loadMoreEmails /
        // refreshCurrentMailbox) instead of sending the virtual id to getEmails,
        // which the server rejects and the catch below then empties the list (#791).
        if (isCrossViewId(targetMailboxId) || isUnifiedMailboxId(targetMailboxId)) {
          const { crossView, unifiedRole, searchQuery, searchFilters } = get();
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
          const result = await loadAggregatePage(built, { crossView, unifiedRole, searchQuery, searchFilters }, emailsPerPage, 0);
          const enrichedEmails = await prepareFetchedRows(result.emails, get);
          if (!isCurrentView()) return;
          set({
            emails: enrichedEmails,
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
          return;
        }

        // Get emails per page from settings
        const emailsPerPage = useSettingsStore.getState().emailsPerPage;

        // A tag view takes precedence over the selected folder. Tags span
        // folders AND accounts: the same keyword sits on messages in the user's
        // own account and in the group/shared accounts they can reach, so fan
        // out over all of them instead of querying only the account of the
        // folder that happened to be selected (#1038). A tag view has no role,
        // so it only follows the list order under the "all folders" scope (#718).
        const { selectedKeyword } = get();
        if (selectedKeyword) {
          const order = getMessageListOrderFor(null);
          const built = tagViewAccounts(client);
          // Selecting a tag keeps an active search (`handleTagSelect` does not
          // clear it), and the search paths narrow the tag rather than replace
          // it — so honour the query here too, or the list would flip between
          // narrowed and whole depending on which path last ran.
          const { searchQuery: tagQuery, searchFilters: tagFilters } = get();
          const tagFilter = !isFilterEmpty(tagFilters)
            ? buildJMAPFilter(tagQuery, tagFilters, undefined, knownTagIds())
            : tagQuery
              ? textFilter(tagQuery)
              : undefined;
          const result = await fetchTagEmails(built, `$label:${selectedKeyword}`, emailsPerPage, 0, order, tagFilter);
          const enrichedEmails = await prepareFetchedRows(result.emails, get);
          if (!isCurrentView()) return;
          set({
            emails: enrichedEmails,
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
          return;
        }

        const effectiveClient = resolveActionClient(client);

        // Find the mailbox to get its accountId (for shared folder support)
        const mailboxes = resolveActionMailboxes();
        const mailbox = mailboxes.find(mb => mb.id === targetMailboxId);
        // Only pass accountId for shared mailboxes, not for primary account
        const accountId = mailbox?.isShared ? mailbox.accountId : undefined;
        // Use originalId for JMAP queries (shared mailboxes use namespaced IDs in the store)
        const jmapMailboxId = mailbox?.originalId || targetMailboxId;

        // Plugin-registered category tabs (Gmail-style) AND their resolved JMAP
        // filter fragment into the mailbox view, and the "Unread first" inbox
        // leaves its unread mail to the section above the list.
        const categoryFilter = folderListFilter(mailbox, get());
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
          if (loaded && isCurrentView()) applyUnreadSection(get, set, targetMailboxId, loaded);
        };

        // The configured list order (#718).
        const order = getMessageListOrderFor(mailbox?.role);

        // Paint what this folder showed last time and load behind it: the rows
        // are there at once, the fresh page replaces them when it lands, and a
        // failed load leaves them in place instead of emptying the folder.
        const listKey = folderListKey({
          login: useAuthStore.getState().activeAccountId,
          viewingAccountId: get().viewingAccountId,
          // The login tells own accounts apart; a shared folder adds its owner.
          accountId: accountId ?? '',
          mailboxId: targetMailboxId,
          filter: categoryFilter,
          order,
        });
        const remembered = background ? undefined : rememberedFolderList(listKey);
        if (remembered) {
          background = true;
          set({
            emails: annotateScheduledEmails(remembered.emails, get().scheduledSubmissionByEmailId),
            hasMoreEmails: remembered.hasMoreEmails,
            totalEmails: remembered.totalEmails,
            listOrder: order,
            // The state the page was current at, if it was a plain folder list:
            // a push delta, and the catch-up below, start from it.
            emailListSync: remembered.sync?.mailboxId === targetMailboxId ? remembered.sync : null,
            threadEmailCounts: remembered.threadEmailCounts ?? new Map(),
            draftThreads: remembered.draftThreads ?? new Map(),
            threadEmailsCache: new Map(),
            expandedThreadIds: new Set(),
            isLoadingThread: null,
            isLoading: false,
            // The remembered page holds the section's rows too; they are its unread ones.
            unreadSection: unreadFirst ? sectionFromUnreadRows(remembered.emails, targetMailboxId) : null,
          });
        } else if (!unreadFirst) {
          set({ unreadSection: null });
        }
        // Until this folder's rows are on screen, edits to the list belong to
        // whatever was showing before and must not be remembered under this key.
        shownFolderList = remembered ? { key: listKey, mailboxId: targetMailboxId, pageSize: emailsPerPage } : null;

        // A background refresh of rows already on screen for this folder, in
        // this order (an account switch or boot restoring its snapshot), can
        // start from their baseline too instead of replacing every row.
        const shownSync = get().emailListSync;
        const refreshesShownRows = background && !remembered && !!shownSync
          && shownSync.mailboxId === targetMailboxId
          && JSON.stringify(get().listOrder) === JSON.stringify(order);
        if (refreshesShownRows) shownFolderList = { key: listKey, mailboxId: targetMailboxId, pageSize: emailsPerPage };

        // A remembered page with a baseline only needs what changed since
        // (Email/changes): usually nothing, and then the rows stay as they are
        // instead of being re-read and rendered again. Anything the delta
        // cannot settle falls through to the full page below.
        if ((remembered || refreshesShownRows) && get().emailListSync && !categoryFilter) {
          const upToDate = await applyEmailDeltaNow(client, null, get, set);
          if (!isCurrentView()) return;
          if (upToDate) {
            await showSection();
            if (!isCurrentView()) return;
            rememberFolderList(listKey, folderListState(get()), emailsPerPage);
            // The boot snapshot carries no conversation sizes.
            if (get().threadEmailCounts.size === 0) void get().fetchThreadEmailCounts(client);
            // Nor the drafts' conversations (#1798).
            if (!remembered?.draftThreads && effectiveClient.getDraftThreads) {
              void effectiveClient.getDraftThreads(accountId).then((drafts) => {
                if (drafts && isCurrentView()) set(draftThreadsPatch(drafts));
              }).catch(() => {});
            }
            return;
          }
        }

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
                mailboxId: targetMailboxId,
              }
            : null;
        const threadCounts = threadCountsPatch(enrichedEmails, result.threadCounts, get().threadEmailCounts);
        set({
          ...draftThreadsPatch(result.draftThreads),
          emails: enrichedEmails,
          hasMoreEmails: result.hasMore,
          totalEmails: result.total,
          listOrder: order,
          listKeepsServerTextOrder: effectiveClient.keepsServerTextOrder?.(accountId) ?? false,
          emailListSync,
          // Clear thread caches since the email list was fully replaced
          threadEmailsCache: new Map(),
          expandedThreadIds: new Set(),
          isLoadingThread: null,
          ...threadCounts,
          isLoading: false
        });
        shownFolderList = { key: listKey, mailboxId: targetMailboxId, pageSize: emailsPerPage };
        await showSection();
        if (!isCurrentView()) return;
        rememberFolderList(listKey, folderListState(get()), emailsPerPage);
        // Only a server that did not answer the chained Thread/get needs a
        // request of its own for the conversation sizes.
        if (!('threadEmailCounts' in threadCounts)) void get().fetchThreadEmailCounts(client);
      } catch (error) {
        if (!isCurrentView()) return;
        console.error('Failed to fetch emails:', error);
        // A failed background refresh must not wipe the list it was refreshing -
        // keep the restored/prefetched emails visible and just surface the error.
        if (background) {
          set({ error: error instanceof Error ? error.message : "Failed to fetch emails" });
        } else {
          set({
            error: error instanceof Error ? error.message : "Failed to fetch emails",
            isLoading: false,
            emails: [],
            hasMoreEmails: false,
            totalEmails: 0
          });
        }
      }
    },

    loadMoreEmails: async (client) => {
      const { isLoadingMore, hasMoreEmails, emails, selectedMailbox, searchQuery, selectedKeyword, isUnifiedView, unifiedRole, crossView } = get();
      const isCurrentView = captureEmailListQuery();

      // Don't load if already loading or no more emails
      if (isLoadingMore || !hasMoreEmails) return;

      // The unified and cross-account views fan out over every account's
      // folders. When a search query or advanced filter is active we paginate
      // the search instead of the browse, so "load more" matches what's on screen.
      if (isUnifiedView && (crossView || unifiedRole)) {
        set({ isLoadingMore: true, error: null });
        try {
          const emailsPerPage = useSettingsStore.getState().emailsPerPage;
          const position = positionsByAccount(emails);
          const built = await buildUnifiedAccountClients(unifiedScopeOptions());
          const { searchFilters } = get();
          const result = await loadAggregatePage(built, { crossView, unifiedRole, searchQuery, searchFilters }, emailsPerPage, position);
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
        return;
      }

      set({ isLoadingMore: true, error: null });
      try {
        if (selectedMailbox === VIRTUAL_SCHEDULED_MAILBOX_ID) {
          set({ isLoadingMore: false });
          await get().loadMoreScheduledEmails(client);
          return;
        }

        const effectiveClient = resolveActionClient(client);
        // Get emails per page from settings
        const emailsPerPage = useSettingsStore.getState().emailsPerPage;

        // Capture position from current email count before the async call
        const position = emails.length;

        let result;

        const { searchFilters } = get();
        const hasFilters = !isFilterEmpty(searchFilters);

        if ((searchQuery || hasFilters) && selectedKeyword) {
          // Searching inside a tag view narrows the tag (see searchEmails), so
          // page 2 must carry the same keyword AND the same query — otherwise it
          // appends unrelated all-folders hits to a tag list.
          const built = tagViewAccounts(client);
          result = await fetchTagEmails(
            built, `$label:${selectedKeyword}`, emailsPerPage, positionsByAccount(emails), getMessageListOrderFor(null),
            hasFilters
              ? buildJMAPFilter(searchQuery, searchFilters, undefined, knownTagIds())
              : textFilter(searchQuery),
          );
          if (!isCurrentView()) return;
          set({ unifiedErrors: result.errors });
        } else if (searchQuery || hasFilters) {
          // Paginate with the same scope the search itself ran under, not the
          // folder that happens to be open in the list.
          const { searchMailboxId } = get();
          if (isAllFoldersSearchScope(searchMailboxId)) {
            // Folder-less scope: the next page of the same own + group account
            // fan-out the search ran (#1082).
            const built = tagViewAccounts(client);
            const scope = acrossAccountsSearchOptions(searchMailboxId);
            result = hasFilters
              ? await advancedSearchAcrossAccounts(built, buildJMAPFilter(searchQuery, searchFilters, undefined, knownTagIds()), emailsPerPage, positionsByAccount(emails), scope)
              : await searchAcrossAccounts(built, searchQuery, emailsPerPage, positionsByAccount(emails), scope);
            if (!isCurrentView()) return;
            set({ unifiedErrors: result.errors });
          } else {
            const mailboxes = resolveActionMailboxes();
            const mailbox = mailboxes.find(mb => mb.id === searchMailboxId);
            const jmapMailboxId = mailbox?.originalId || searchMailboxId;
            const accountId = mailbox?.isShared ? mailbox.accountId : undefined;

            if (hasFilters) {
              const filter = buildJMAPFilter(searchQuery, searchFilters, jmapMailboxId, knownTagIds());
              result = await effectiveClient.advancedSearchEmails(filter, accountId, emailsPerPage, position);
            } else {
              result = await effectiveClient.searchEmails(searchQuery, jmapMailboxId, accountId, emailsPerPage, position);
            }
          }
        } else if (selectedKeyword) {
          // Tag view: the next page of the same cross-account fan-out the
          // initial fetch ran (same keyword, no folder constraint, same order),
          // so pagination spans the own and group accounts alike (#1038).
          const built = tagViewAccounts(client);
          result = await fetchTagEmails(
            built, `$label:${selectedKeyword}`, emailsPerPage, positionsByAccount(emails), getMessageListOrderFor(null),
          );
          if (!isCurrentView()) return;
          set({ unifiedErrors: result.errors });
        } else {
          // Load more from mailbox
          // Find the mailbox to get its accountId (for shared folder support)
          const mailboxes = resolveActionMailboxes();
          const mailbox = mailboxes.find(mb => mb.id === selectedMailbox);
          // Only pass accountId for shared mailboxes, not for primary account
          const accountId = mailbox?.isShared ? mailbox.accountId : undefined;
          // Use originalId for JMAP queries (shared mailboxes use namespaced IDs in the store)
          const jmapMailboxId = mailbox?.originalId || selectedMailbox;

          // Category tabs (plugin-registered) must filter pagination the same
          // way as the initial fetch or pages would mix categories.
          const categoryFilter = folderListFilter(mailbox, get());
          // Rows kept out of a keyword order (the open conversation, see
          // refreshCurrentMailbox) are not part of the loaded head of the
          // server order; counting them would skip as many rows. Neither are
          // the rows of the Unread section.
          const retained = get().retainedInViewIds;
          const outOfOrder = emails.filter(e => retained.has(e.id)).length
            + unreadSectionRowCount(emails, get().unreadSection);
          result = await effectiveClient.getEmails(
            jmapMailboxId,
            accountId,
            emailsPerPage,
            position - outOfOrder,
            undefined,
            true,
            categoryFilter ?? undefined,
            getMessageListOrderFor(mailbox?.role),
          );
          // A kept row this page reached is back in order, and so is a row
          // of the Unread section that was read since, but for the open
          // conversation's (openSectionRows).
          if (!isCurrentView()) return;
          const reached = new Set(result.emails.map(e => e.id));
          if (outOfOrder > 0 && [...retained].some(id => reached.has(id))) {
            set({ retainedInViewIds: new Set([...get().retainedInViewIds].filter(id => !reached.has(id))) });
          }
          const open = get().selectedEmail;
          const unreadSection = withoutReached(
            get().unreadSection,
            reached,
            openSectionRows(get().emails, get().unreadSection, open ? threadKeyFor(open) : null),
          );
          if (unreadSection !== get().unreadSection) set({ unreadSection });
        }

        // Deduplicate: the server may return overlapping results if new emails
        // arrived between paginated requests and shifted positions. By row
        // key: a tag view or a search across folders lists several accounts,
        // whose ids repeat.
        const existingKeys = new Set(get().emails.map(emailKeyFor));
        const newEmails = result.emails.filter((e: Email) => !existingKeys.has(emailKeyFor(e)));

        const enrichedNewEmails = await prepareFetchedRows(newEmails, get);
        if (!isCurrentView()) return;
        const threadCounts = threadCountsPatch(
          enrichedNewEmails, 'threadCounts' in result ? result.threadCounts : undefined, get().threadEmailCounts,
        );
        set({
          // Merged into the list as it is now, not as it was before the
          // plugins ran: a refresh or a delete may have landed meanwhile.
          emails: withNewRows(get().emails, enrichedNewEmails),
          hasMoreEmails: result.hasMore,
          totalEmails: result.total,
          ...threadCounts,
          ...draftThreadsPatch('draftThreads' in result ? result.draftThreads : undefined),
          isLoadingMore: false
        });
        // Thread counts for the new rows, unless the page brought them along.
        if (enrichedNewEmails.length > 0 && !('threadEmailCounts' in threadCounts)) {
          void get().fetchThreadEmailCounts(client);
        }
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
        let { client: actionClient, accountId } = resolveEmailBlobContext(listEmail ?? null, client);
        // A link names the account of its message, the login's own one too; a
        // listed row with its id is that message only when it is in that
        // account through this client.
        if (ownerAccountId && (actionClient !== client || (accountId ?? client.getAccountId()) !== ownerAccountId)) {
          listEmail = undefined;
          actionClient = client;
          accountId = ownerAccountId;
        }
        if (!actionClient) throw new Error('No connected client for email source');

        const email = await actionClient.getEmail(emailId, accountId);

        if (email) {
          // Email/get does not return client-only source metadata. Keep the source
          // captured before the await, including automatic selection after actions.
          // Only carry stamps the list row has. A direct-folder row stays
          // unstamped, since threadKeyFor scopes keys by these stamps.
          const annotatedEmail = annotateScheduledEmail({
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
        return null;
      }
    },

    loadMockData: () => set(mockEmailData()),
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
      shownFolderList = null;
      forgetFolderLists();
      return;
    }
    if (state.emails === prev.emails || !shownFolderList) return;
    if (
      state.selectedMailbox !== shownFolderList.mailboxId ||
      state.searchQuery ||
      !isFilterEmpty(state.searchFilters) ||
      state.selectedKeyword ||
      state.isUnifiedView ||
      state.isScheduledView
    ) {
      shownFolderList = null;
      return;
    }
    rememberFolderList(shownFolderList.key, folderListState(state), shownFolderList.pageSize);
  });
}
