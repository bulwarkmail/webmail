import { Email } from "@/lib/jmap/types";
import { useSettingsStore, getMessageListOrderFor } from "@/stores/settings-store";
import { orderKeywords, placeHeldRows } from "@/lib/message-list-order";
import { buildJMAPFilter, isFilterEmpty, textFilter } from "@/lib/jmap/search-utils";
import { knownTagIds } from "@/lib/known-tag-ids";
import { threadKeyFor } from "@/lib/thread-utils";
import { fetchTagEmails, advancedSearchAcrossAccounts } from "@/lib/unified-mailbox";
import { isAllFoldersSearchScope } from "@/lib/search-scope-folders";
import { unreadSectionSize, openSectionRows, withoutReached, unreadSectionStep } from "@/lib/unread-first";
import { buildUnifiedAccountClients, tagViewAccounts, unifiedScopeOptions } from "@/stores/email/account-clients";
import { loadAggregatePage } from "@/stores/email/aggregate-pages";
import { applyUnreadSection, draftThreadsPatch, folderListFilter, loadUnreadSection, notifyNewInboxMail, unreadFirstFor } from "@/stores/email/folder-list";
import { captureEmailListQuery } from "@/stores/email/list-requests";
import { coalesceRefresh } from "@/stores/email/refresh-coalescing";
import { mergeRetainedRows, retainingCrossView } from "@/stores/email/retained-rows";
import { resolveActionClient, resolveActionMailboxes } from "@/stores/email/routing";
import { VIRTUAL_SCHEDULED_MAILBOX_ID, prepareFetchedRows } from "@/stores/email/scheduled";
import { acrossAccountsSearchOptions } from "@/stores/email/search-helpers";
import { EmailListSync, EmailStore, StoreGet, StoreSet } from "@/stores/email/types";

export function createRefreshSlice(set: StoreSet, get: StoreGet): Pick<EmailStore, 'refreshCurrentMailbox' | 'pageUnreadSection'> {
  return {
    refreshCurrentMailbox: (client) => coalesceRefresh(client, 'currentMailbox', async () => {
      const { selectedMailbox, selectedKeyword } = get();
      const isCurrentView = captureEmailListQuery();

      // Labels span folders and can be selected without a mailbox.
      if (!selectedMailbox && !selectedKeyword) return;

      if (!selectedKeyword && selectedMailbox === VIRTUAL_SCHEDULED_MAILBOX_ID) {
        await get().fetchScheduledEmails(client);
        return;
      }

      // The rows shown before the query goes out; see removedWhileQuerying.
      const listedBeforeQuery = get().emails.map(e => e.id);

      try {
        // Get emails per page from settings
        const emailsPerPage = useSettingsStore.getState().emailsPerPage;

        // Respect active search filters / query so that a push-triggered refresh
        // does not silently replace a filtered list with an unfiltered one.
        const { searchQuery, searchFilters, isUnifiedView, unifiedRole, crossView } = get();
        const hasFilters = !isFilterEmpty(searchFilters);

        // The unified ("All Mail") and cross-account views hold a VIRTUAL
        // selectedMailbox id (e.g. __cross_all__ / __unified_inbox__) that no real
        // folder matches. Feeding it to getEmails as an inMailbox filter returns an
        // empty page, and the merge below would then wipe the whole aggregated list
        // on every push - and any delete/star/read raises an Email state change.
        // Fan out via the same loaders the initial load and loadMore use so the
        // aggregated list survives a refresh. `mailbox` stays undefined for these
        // views; it only gates the inbox new-mail notification, which the unified
        // views don't raise.
        let result;
        let mailbox;
        let unifiedErrors: Map<string, string> | undefined;
        let syncAfterRefresh: EmailListSync | null = null;
        // How many rows the refresh re-queries from the top of the view.
        let windowSize = emailsPerPage;
        // Set when the whole loaded list was re-queried in a keyword order.
        let keepOpenThread = false;
        if (!selectedKeyword && isUnifiedView && (crossView || unifiedRole)) {
          const built = await buildUnifiedAccountClients(unifiedScopeOptions());
          result = await loadAggregatePage(built, { crossView, unifiedRole, searchQuery, searchFilters }, emailsPerPage, 0);
          unifiedErrors = result.errors;
        } else {
          // Single real mailbox (own or shared): query by its JMAP id. Refresh the
          // list without clearing it first for a smoother update experience.
          const mailboxes = resolveActionMailboxes();
          const effectiveClient = resolveActionClient(client);
          mailbox = mailboxes.find(mb => mb.id === selectedMailbox);
          const accountId = mailbox?.isShared ? mailbox.accountId : undefined;
          const jmapMailboxId = mailbox?.originalId || selectedMailbox;
          if (selectedKeyword) {
            // Match fetchEmails: tag views take precedence and query the label
            // across all folders and across the own + group accounts (#1038).
            // They cannot establish a folder delta baseline.
            // An active search narrows the tag, so carry it or the refresh
            // would silently widen the list back to the whole tag.
            const built = tagViewAccounts(client);
            result = await fetchTagEmails(
              built, `$label:${selectedKeyword}`, emailsPerPage, 0, getMessageListOrderFor(null),
              hasFilters
                ? buildJMAPFilter(searchQuery, searchFilters, undefined, knownTagIds())
                : searchQuery
                  ? textFilter(searchQuery)
                  : undefined,
            );
            unifiedErrors = result.errors;
          } else if (hasFilters || searchQuery) {
            // A refresh while a search is active must re-run it under the
            // search's own folder scope, which is independent of selectedMailbox.
            const { searchMailboxId } = get();
            if (isAllFoldersSearchScope(searchMailboxId)) {
              // Folder-less scope: the same own + group account fan-out the
              // search ran, so a change in a group account reaches the list (#1082).
              const built = tagViewAccounts(client);
              result = await advancedSearchAcrossAccounts(
                built, buildJMAPFilter(searchQuery, searchFilters, undefined, knownTagIds()), emailsPerPage, 0,
                acrossAccountsSearchOptions(searchMailboxId),
              );
              unifiedErrors = result.errors;
            } else {
              const scopeMailbox = mailboxes.find(mb => mb.id === searchMailboxId);
              const filter = buildJMAPFilter(searchQuery, searchFilters, scopeMailbox?.originalId || searchMailboxId, knownTagIds());
              const scopeAccountId = scopeMailbox?.isShared ? scopeMailbox.accountId : undefined;
              result = await effectiveClient.advancedSearchEmails(filter, scopeAccountId, emailsPerPage, 0);
            }
          } else {
            const order = getMessageListOrderFor(mailbox?.role);
            // A keyword order (#718) moves rows whose read/star/tag state
            // changed - possibly past the end of what is loaded - and rows from
            // beyond it up. Re-query every loaded row, not only the first page,
            // so the list stays the head of the server order. The rows kept
            // out of that order below are not part of the head.
            if (orderKeywords(order).length > 0) {
              const { emails: loaded, retainedInViewIds, unreadSection } = get();
              const inOrder = loaded.filter(e => !retainedInViewIds.has(e.id) && !unreadSection?.ids.has(e.id)).length;
              windowSize = Math.min(Math.max(emailsPerPage, inOrder), effectiveClient.getMaxObjectsInGet());
              keepOpenThread = true;
            }
            // The open category tab filters the refresh like the first load and
            // pagination, or other tabs' mail would merge into the list (#1264).
            const categoryFilter = folderListFilter(mailbox, get());
            result = await effectiveClient.getEmails(jmapMailboxId, accountId, windowSize, 0, undefined, true, categoryFilter ?? undefined, order);
            // This page is the new delta-sync baseline for the folder; the
            // search / unified paths above cannot be delta-synced, and neither
            // can a category tab's page (see fetchEmails).
            syncAfterRefresh = result.state && !categoryFilter
              ? { state: result.state, accountId: accountId ?? effectiveClient.getAccountId(), mailboxId: selectedMailbox }
              : null;
          }
        }
        // The rows as the first load shows them: through the plugins' onEmailsFetched, with their scheduled sends.
        result = { ...result, emails: await prepareFetchedRows(result.emails, get) };
        if (!isCurrentView()) return;
        set({ emailListSync: syncAfterRefresh, ...draftThreadsPatch('draftThreads' in result ? result.draftThreads : undefined) });

        // Rows that left the list while the query was out were deleted, moved
        // or filed away meanwhile, and the server may have answered before that
        // change landed. Merging them back made a mail deleted in quick
        // succession reappear until the next push (#966).
        const removedWhileQuerying = new Set(listedBeforeQuery);
        for (const email of get().emails) removedWhileQuerying.delete(email.id);
        if (removedWhileQuerying.size > 0) {
          const page = result.emails.filter(e => !removedWhileQuerying.has(e.id));
          const dropped = result.emails.length - page.length;
          result = { ...result, emails: page, total: Math.max(0, (result.total || 0) - dropped) };
        }

        const currentEmails = get().emails;
        const previousTotal = get().totalEmails;
        const insertedCount = Math.max((result.total || 0) - previousTotal, 0);

        // The open conversation's rows of the Unread section stay there, read
        // since or not (openSectionRows), so the read mail's page leaves them out.
        const openEmail = get().selectedEmail;
        const openInSection = openSectionRows(currentEmails, get().unreadSection, openEmail ? threadKeyFor(openEmail) : null);
        const openInPage = openInSection.size > 0 ? result.emails.filter(e => openInSection.has(e.id)).length : 0;
        if (openInPage > 0) result = { ...result, emails: result.emails.filter(e => !openInSection.has(e.id)) };

        // Only notify for genuinely new incoming mail in the Inbox.
        // Without these guards the toast/sound also fires when sending,
        // saving drafts, or moving/deleting the top message in any mailbox,
        // because all of those change the first-email id of the current view.
        // Pinned mails sit above the date order, and a configured list order
        // (#718, e.g. starred first) can put older mail on top too, so the
        // candidate is the newest non-pinned mail on the page rather than its
        // first entry (a just-arrived mail cannot be pinned yet). Deleting the
        // top message shifts in an OLDER one, which never becomes the newest.
        // Re-querying a keyword order can also move up a newer mail that was not
        // loaded yet (e.g. unread first, the newest read mail); that is only
        // new mail when the folder grew.
        const newFirst = result.emails
          .filter(e => !e.keywords?.['$pinned'])
          .reduce<Email | undefined>(
            (newest, e) => (!newest || new Date(e.receivedAt).getTime() > new Date(newest.receivedAt).getTime() ? e : newest),
            undefined,
          ) ?? result.emails[0];
        if (
          newFirst &&
          !selectedKeyword &&
          mailbox?.role === 'inbox' &&
          !currentEmails.some(e => e.id === newFirst.id) &&
          !newFirst.foundLocally &&
          (!keepOpenThread || insertedCount > 0)
        ) {
          notifyNewInboxMail(client, mailbox, newFirst, get);
        }

        // Merge the refreshed first page with the existing loaded emails.
        // This avoids discarding already-loaded pages which would cause the
        // virtual list to shrink and then rapidly re-load (scroll bounce).
        const refreshedEmails = result.emails;

        // Build the merged list: start with the fresh first page, then append
        // existing emails beyond that page (if any), skipping duplicates. Do not
        // append the whole previous list: drafts are saved as destroy+create, so
        // the old draft can disappear from the refreshed first page and must not
        // be reintroduced from stale local state.
        let merged: Email[] = [...refreshedEmails];
        const mergedIds = new Set(refreshedEmails.map((e: Email) => e.id));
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
        const unreadSection = withoutReached(get().unreadSection, mergedIds);
        const sectionRows = unreadSection ? currentEmails.filter(e => unreadSection.ids.has(e.id)) : [];
        const inOrderEmails = (keepOpenThread || sectionRows.length > 0)
          ? currentEmails.filter(e => !(keepOpenThread && previouslyRetained.has(e.id)) && !unreadSection?.ids.has(e.id))
          : currentEmails;

        for (const email of inOrderEmails.slice(appendFromIndex)) {
          if (!mergedIds.has(email.id)) {
            merged.push(email);
            mergedIds.add(email.id);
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
          for (const email of currentEmails) {
            if (mergedIds.has(email.id)) continue;
            if (threadKeyFor(email) !== openThread && !held?.has(email.id)) continue;
            merged.push(email);
            mergedIds.add(email.id);
            retainedInViewIds.add(email.id);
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
          merged = mergeRetainedRows(currentEmails, merged, get().retainedInViewIds);
          retainedAddedCount = merged.length - beforeLen;
        }

        // The fresh order has the held row where its new read/star/tag state
        // sorts; put it back where the list shows it (the order EmailList uses).
        merged = placeHeldRows(merged, searchQuery || crossView || hasFilters ? [] : get().listOrder, held);
        if (sectionRows.length > 0) merged = [...sectionRows, ...merged];

        // Check if anything actually changed to avoid unnecessary re-renders
        const hasChanged =
          currentEmails.length !== merged.length ||
          merged.some((email, i) => {
            const curr = currentEmails[i];
            if (!curr) return true;
            return (
              curr.id !== email.id ||
              curr.threadId !== email.threadId ||
              JSON.stringify(curr.keywords) !== JSON.stringify(email.keywords)
            );
          });

        if (hasChanged) {
          // Retained rows sit beyond the server's keyword-filtered count, so add
          // them to the total; otherwise the list would claim fewer items than it
          // shows and mis-compute hasMore.
          const effectiveTotal = (result.total || 0) + retainedAddedCount;
          // hasMore should reflect whether there are still more emails beyond
          // what we have loaded, using the fresh total from the server. The
          // Unread section's rows are not part of that total, but for the open
          // conversation's the page had (openInPage).
          // A total below the page it came with is one the server did not give:
          // then only a full page tells that more may follow (#1364).
          const hasMore = (result.total || 0) >= result.emails.length + openInPage
            ? merged.length - sectionRows.length + openInPage < effectiveTotal
            : result.hasMore;

          // Invalidate thread email caches for threads whose composition changed
          // so expanded threads pick up new/removed emails.
          const prevThreadIds = new Set(currentEmails.map(e => threadKeyFor(e)));
          const nextThreadIds = new Set(merged.map(e => threadKeyFor(e)));
          const changedThreadIds = new Set<string>();
          for (const tid of prevThreadIds) {
            if (!nextThreadIds.has(tid)) changedThreadIds.add(tid);
          }
          for (const tid of nextThreadIds) {
            if (!prevThreadIds.has(tid)) changedThreadIds.add(tid);
          }
          // Also check threads where the set of email IDs changed
          const prevEmailsByThread = new Map<string, Set<string>>();
          for (const e of currentEmails) {
            const key = threadKeyFor(e);
            if (!prevEmailsByThread.has(key)) prevEmailsByThread.set(key, new Set());
            prevEmailsByThread.get(key)!.add(e.id);
          }
          const nextEmailsByThread = new Map<string, Set<string>>();
          for (const e of merged) {
            const key = threadKeyFor(e);
            if (!nextEmailsByThread.has(key)) nextEmailsByThread.set(key, new Set());
            nextEmailsByThread.get(key)!.add(e.id);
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

          set((state) => {
            const newCache = new Map(state.threadEmailsCache);
            for (const tid of changedThreadIds) {
              newCache.delete(tid);
            }
            return {
              emails: merged,
              hasMoreEmails: hasMore,
              totalEmails: effectiveTotal,
              threadEmailsCache: newCache,
              ...(unifiedErrors !== undefined ? { unifiedErrors } : {}),
              ...(retainedInViewIds ? { retainedInViewIds } : {}),
              unreadSection,
            };
          });

          // Re-fetch cross-folder thread data for any currently expanded threads
          // so they show the complete conversation (not just current-folder emails).
          const expandedNow = get().expandedThreadIds;
          if (expandedNow.size > 0) {
            const effectiveClient2 = resolveActionClient(client);
            const accountId = effectiveClient2.getAccountId();
            for (const tid of expandedNow) {
              void effectiveClient2.getThreadEmails(tid, accountId).then((fullEmails) => {
                if (isCurrentView() && fullEmails.length > 0) {
                  set((state) => {
                    const c = new Map(state.threadEmailsCache);
                    c.set(tid, fullEmails);
                    return { threadEmailsCache: c };
                  });
                }
              });
            }
          }

          // Fetch full thread counts in the background (non-blocking)
          void get().fetchThreadEmailCounts(client);
        } else if (retainedInViewIds) {
          set({ retainedInViewIds });
        }

        // The Unread section is loaded again too; new mail lands there.
        if (mailbox && !selectedKeyword && unreadFirstFor(mailbox, get())) {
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
      } catch (error) {
        console.error('Failed to refresh current mailbox:', error);
        // Don't set error state for background refreshes to avoid disrupting the UI
      }
    }),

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
