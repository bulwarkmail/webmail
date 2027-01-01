"use client";

import { useShallow } from "zustand/react/shallow";
import { useTranslations } from "next-intl";
import { isUnifiedMailboxId, UNIFIED_ROLE_BY_ID, crossViewForId, isCrossViewId } from "@/lib/jmap/types";
import type { IJMAPClient } from "@/lib/jmap/client-interface";
import type { UnifiedAccountClient } from "@/lib/unified-mailbox";
import { isFilterEmpty, isPluginMessageList, isQuickFilterOn, type SearchFilters } from "@/lib/jmap/search-utils";
import { SCHEDULED_MAILBOX_ID, parseScheduledMailboxId } from "@/lib/deep-links";
import { loginClientOf } from "@/lib/login-client";
import { currentStoreEpoch } from "@/lib/store-epoch";
import type { ComposerCloseOutcome } from "@/components/email/email-composer";
import { useAuthStore } from "@/stores/auth-store";
import { useEmailStore } from "@/stores/email-store";
import { useSettingsStore } from "@/stores/settings-store";
import { beginFirstPage } from "@/stores/email/list-requests";
import type { EmailStore } from "@/stores/email/types";
import { toast } from "@/stores/toast-store";
import { freshMailboxes } from "@/components/mail/fresh-mailboxes";
import { useEmailStoreApi } from "@/hooks/use-email-store-api";

interface MailboxNavigationOptions {
  client: IJMAPClient | null;
  isMobile: boolean;
  setSidebarOpen: (open: boolean) => void;
  setActiveView: (view: 'list' | 'viewer') => void;
  closePhoneConversation?: () => void;
  selectedMailbox: string;
  isUnifiedView: boolean;
  searchQuery: string;
  searchFilters: SearchFilters;
  /** Whether the server can hold a send until later: without it there is no Scheduled. */
  delayedSendSupported: boolean;
  buildPopulatedUnifiedAccounts: () => Promise<UnifiedAccountClient[]>;
  /** Closes a non-floating composer before leaving the current list; skips `proceed` if saving fails or overtaken. */
  beforeLeaveList?: (proceed: () => void | Promise<void>) => Promise<ComposerCloseOutcome>;
}

const runDirectly = (proceed: () => void | Promise<void>): Promise<ComposerCloseOutcome> =>
  Promise.resolve(proceed()).then(() => 'closed');

/**
 * Moving between folders, tags and the virtual views (Scheduled, the unified
 * and the cross-account ones). On a phone each closes the folder drawer and
 * shows the list. An active search follows to the new place (#553) unless the
 * user chose otherwise.
 */
export function useMailboxNavigation({
  client, isMobile, setSidebarOpen, setActiveView, closePhoneConversation, selectedMailbox, isUnifiedView, searchQuery, searchFilters,
  delayedSendSupported, buildPopulatedUnifiedAccounts, beforeLeaveList = runDirectly,
}: MailboxNavigationOptions) {
  const emailStore = useEmailStoreApi();
  const t = useTranslations();
  const { switchAccount } = useAuthStore(useShallow((state) => ({ switchAccount: state.switchAccount })));
  const {
    selectAccountMailbox, selectEmail, selectMailbox, selectKeyword, clearSelection, setScheduledView, setViewingAccount, exitUnifiedView,
    setSearchQuery, clearSearchFilters, advancedSearch, searchEmails, fetchEmails, fetchScheduledEmails,
    fetchUnifiedEmails: fetchUnifiedEmailsAction, fetchCrossView: fetchCrossViewAction, refreshUnifiedCounts,
    refreshCrossCounts,
  } = useEmailStore(useShallow((state) => ({
    selectAccountMailbox: state.selectAccountMailbox, selectEmail: state.selectEmail,
    selectMailbox: state.selectMailbox, selectKeyword: state.selectKeyword, clearSelection: state.clearSelection,
    setScheduledView: state.setScheduledView, setViewingAccount: state.setViewingAccount, exitUnifiedView: state.exitUnifiedView,
    setSearchQuery: state.setSearchQuery, clearSearchFilters: state.clearSearchFilters,
    advancedSearch: state.advancedSearch, searchEmails: state.searchEmails, fetchEmails: state.fetchEmails,
    fetchScheduledEmails: state.fetchScheduledEmails, fetchUnifiedEmails: state.fetchUnifiedEmails,
    fetchCrossView: state.fetchCrossView, refreshUnifiedCounts: state.refreshUnifiedCounts,
    refreshCrossCounts: state.refreshCrossCounts,
  })));

  // On a phone the folder drawer closes over the list it opened.
  const showListOnPhone = () => {
    if (!isMobile) return;
    closePhoneConversation?.();
    setSidebarOpen(false);
    setActiveView("list");
  };

  // Pro sidebar: user clicked a folder under a specific account group.
  // accountId === null means the active account; non-null means a viewing
  // override that fetches via that account's JMAP client.
  // When "Clear search when switching folders" is on, a folder click drops
  // any active text query + advanced filters and browses the folder instead
  // of re-running the search there (#553 is the default: search follows you
  // across folders). Returns true when it cleared, so the caller browses
  // rather than re-searching. Reads the current query/filters from the
  // closure to decide whether there was anything to clear.
  // A click on the folder already open always leaves the search and shows
  // the folder, as in Gmail, Outlook and Thunderbird (mail-p3-3); another
  // folder keeps the search unless the user chose to reset it.
  // A link shows its folder: what was searched for before isn't what it names.
  const clearSearchIfFolderChangeResets = (sameFolder = false, linked = false): boolean => {
    const { searchQuery: activeQuery, searchFilters: activeFilters } = emailStore.getState();
    // The quick filter is about the folder it was set in, unless it is pinned.
    const { quick, ...others } = activeFilters;
    if (isQuickFilterOn(quick) && !activeQuery && isFilterEmpty(others)) {
      if (quick.pinned) return false;
      clearSearchFilters();
      return true;
    }
    // A plugin's list of messages has no folder to follow: another folder ends it (#954).
    if (!sameFolder && !linked && !useSettingsStore.getState().clearSearchOnFolderChange && !isPluginMessageList(activeFilters)) return false;
    if (isFilterEmpty(activeFilters) && !activeQuery) return false;
    setSearchQuery("");
    clearSearchFilters();
    return true;
  };

  // `activeClient` stands in for `client` when the caller has just switched
  // logins and this render's `client` is still the previous one.
  const openAccountMailbox = async (accountId: string | null, mailboxId: string, activeClient?: IJMAPClient, epoch?: number) => {
    if (epoch !== undefined && currentStoreEpoch() !== epoch) return;
    // Only through that login: another login's folder with the same id is
    // another folder.
    const viewingClient = accountId
      ? loginClientOf(accountId)
      : activeClient ?? useAuthStore.getState().client ?? client;
    if (accountId && !viewingClient) {
      toast.error(t('notifications.not_connected'));
      return;
    }
    const { searchQuery: currentQuery, searchFilters: currentFilters } = emailStore.getState();
    selectAccountMailbox(accountId, mailboxId);
    selectEmail(null);
    showListOnPhone();
    if (viewingClient) {
      // Keep an active search applied when switching folders (#553), unless
      // the user opted to reset search on folder change. The store actions
      // resolve the viewing account's client internally.
      const searchCleared = clearSearchIfFolderChangeResets();
      if (!searchCleared && !isFilterEmpty(currentFilters)) {
        await advancedSearch(viewingClient);
      } else if (!searchCleared && currentQuery) {
        await searchEmails(viewingClient, currentQuery);
      } else {
        await fetchEmails(viewingClient, mailboxId);
      }
    }
  };

  const handleAccountMailboxSelect = async (accountId: string | null, mailboxId: string, activeClient?: IJMAPClient) => {
    if (accountId && !loginClientOf(accountId)) {
      toast.error(t('notifications.not_connected'));
      return;
    }
    const epoch = currentStoreEpoch();
    await beforeLeaveList(() => openAccountMailbox(accountId, mailboxId, activeClient, epoch));
  };

  // Pro sidebar: a shared mailbox listed under another login (#1486). Shared
  // mail is read through the active login - its folder list, actions and
  // tags all assume it - so switch to that login first, wait for its folders
  // and open the mailbox there, as a folder link to another login does.
  // Any open non-floating composer closes and saves in its own login before
  // switching logins.
  const handleLoginSharedMailboxSelect = async (loginId: string, mailboxId: string) => {
    const epoch = currentStoreEpoch();
    await beforeLeaveList(async () => {
      if (currentStoreEpoch() !== epoch) return;
      if (!loginClientOf(loginId)) {
        toast.error(t('notifications.not_connected'));
        return;
      }
      if (useAuthStore.getState().activeAccountId !== loginId) {
        const before = emailStore.getState().mailboxes;
        await switchAccount(loginId);
        // Overtaken or failed: the folders on screen are not that login's.
        if (useAuthStore.getState().activeAccountId !== loginId) return;
        const fresh = await freshMailboxes(before);
        if (useAuthStore.getState().activeAccountId !== loginId) return;
        if (!fresh.some((mb) => mb.id === mailboxId)) return;
      }
      await openAccountMailbox(null, mailboxId, useAuthStore.getState().client ?? undefined);
    });
  };

  /**
   * Opens a merged view: asks every login for its folders, which can take a
   * while, then runs `load`. The asking is part of the view's first page: the
   * list says that it loads, and the rows still in it can't be used. Nothing is
   * loaded when another folder, search or login took over meanwhile: this view
   * would be put over it (#1102).
   */
  const openMergedView = async (view: Pick<EmailStore, 'unifiedRole' | 'crossView'>, load: (accounts: UnifiedAccountClient[]) => Promise<void>) => {
    emailStore.setState({ isUnifiedView: true, ...view, isLoading: true });
    const { isCurrentView, end } = beginFirstPage(emailStore.getState);
    try {
      const accounts = await buildPopulatedUnifiedAccounts();
      if (isCurrentView()) await load(accounts);
    } catch (error) {
      if (isCurrentView()) emailStore.setState({ isLoading: false, listError: error instanceof Error ? error.message : String(error) });
      throw error;
    } finally {
      end();
    }
  };

  const openFolder = async (mailboxId: string, linked: boolean, activeClient?: IJMAPClient) => {
    const currentDelayedSendSupported = activeClient
      ? (activeClient.hasScheduledMailbox?.() ?? activeClient.hasDelayedSend() ?? true)
      : delayedSendSupported;
    // A shared account's Scheduled row arrives as "__scheduled__:<accountId>";
    // the store only ever sees the plain virtual id plus the account scope.
    const scheduledSelection = parseScheduledMailboxId(mailboxId);
    if (scheduledSelection.isScheduled && !currentDelayedSendSupported) {
      setScheduledView(false);
      return;
    }
    if (isUnifiedMailboxId(mailboxId) && !UNIFIED_ROLE_BY_ID[mailboxId]) return;
    if (isCrossViewId(mailboxId) && !crossViewForId(mailboxId)) return;

    const epoch = currentStoreEpoch();
    await beforeLeaveList(async () => {
      if (currentStoreEpoch() !== epoch) return;
      const liveClient = activeClient ?? useAuthStore.getState().client ?? client;
      const liveState = emailStore.getState();
      const currentMailbox = liveState.selectedMailbox ?? selectedMailbox;
      const currentUnified = liveState.isUnifiedView ?? isUnifiedView;
      const currentQuery = liveState.searchQuery ?? searchQuery;
      const currentFilters = liveState.searchFilters ?? searchFilters;
      const sameFolder = mailboxId === currentMailbox;
      if (linked && (isUnifiedMailboxId(mailboxId) || isCrossViewId(mailboxId))) setViewingAccount(null);
      if (scheduledSelection.isScheduled) {
        if (currentUnified) exitUnifiedView();
        // Scheduled is the active login's.
        setViewingAccount(null);
        setScheduledView(true, scheduledSelection.accountId);
        selectMailbox(SCHEDULED_MAILBOX_ID);
        selectEmail(null);
        clearSelection();
        showListOnPhone();
        if (liveClient) await fetchScheduledEmails(liveClient);
        return;
      }

      if (isUnifiedMailboxId(mailboxId)) {
        setScheduledView(false);
        const role = UNIFIED_ROLE_BY_ID[mailboxId];
        if (!role) return;

        selectMailbox(mailboxId);
        selectEmail(null);

        showListOnPhone();

        await openMergedView({ unifiedRole: role, crossView: null }, async (populated) => {
          const searchCleared = clearSearchIfFolderChangeResets(sameFolder, linked);
          // Keep an active search across the switch and re-run it in this view
          // (mirrors normal mailboxes), preserving advanced filters; otherwise browse.
          if (liveClient && !searchCleared && (!isFilterEmpty(currentFilters) || currentQuery)) {
            if (!isFilterEmpty(currentFilters)) {
              await advancedSearch(liveClient);
            } else {
              await searchEmails(liveClient, currentQuery);
            }
          } else {
            await fetchUnifiedEmailsAction(populated, role);
          }
          refreshUnifiedCounts(populated);
        });
        return;
      }

      if (isCrossViewId(mailboxId)) {
        setScheduledView(false);
        const view = crossViewForId(mailboxId);
        if (!view) return;

        selectMailbox(mailboxId);
        selectEmail(null);

        showListOnPhone();

        await openMergedView({ crossView: view, unifiedRole: null }, async (populated) => {
          const searchCleared = clearSearchIfFolderChangeResets(sameFolder, linked);
          // Keep an active search across the switch and re-run it in this view
          // (mirrors normal mailboxes), preserving advanced filters; otherwise browse.
          if (liveClient && !searchCleared && (!isFilterEmpty(currentFilters) || currentQuery)) {
            if (!isFilterEmpty(currentFilters)) {
              await advancedSearch(liveClient);
            } else {
              await searchEmails(liveClient, currentQuery);
            }
          } else {
            await fetchCrossViewAction(populated, view);
          }
          refreshCrossCounts(populated);
        });
        return;
      }

      if (liveState.mailboxes.length > 0 && !liveState.mailboxes.some((mb) => mb.id === mailboxId)) return;

      if (currentUnified) {
        exitUnifiedView();
      }
      setScheduledView(false);

      // In one step out of another login's folder: the rows on screen are that one's until the new list is in.
      if (linked) selectAccountMailbox(null, mailboxId);
      else selectMailbox(mailboxId);
      selectEmail(null); // Clear selected email when switching mailboxes

      // On mobile, close sidebar and go to list view
      showListOnPhone();

      if (liveClient) {
        // If there's an active search, re-run it in the new mailbox unless the
        // user opted to reset search on folder change. Advanced filters must go
        // through advancedSearch (which also includes the text query) — falling
        // back to fetchEmails would silently drop them while the UI still shows
        // them as active (#553).
        const searchCleared = clearSearchIfFolderChangeResets(sameFolder, linked);
        if (!searchCleared && !isFilterEmpty(currentFilters)) {
          await advancedSearch(liveClient);
        } else if (!searchCleared && currentQuery) {
          await searchEmails(liveClient, currentQuery);
        } else {
          await fetchEmails(liveClient, mailboxId);
        }
      }
    });
  };

  const handleMailboxSelect = (mailboxId: string) => openFolder(mailboxId, false);
  /** A link names a folder of the active login. A folder browsed of another one, and a search, are left for it. */
  const handleLinkedFolderSelect = (mailboxId: string, activeClient?: IJMAPClient) => openFolder(mailboxId, true, activeClient);

  const handleTagSelect = async (keywordId: string | null, accountId: string | null = null) => {
    const epoch = currentStoreEpoch();
    await beforeLeaveList(async () => {
      if (currentStoreEpoch() !== epoch) return;
      const liveClient = useAuthStore.getState().client ?? client;
      setScheduledView(false);
      selectKeyword(keywordId, accountId);

      // On mobile, close sidebar and go to list view
      showListOnPhone();

      if (liveClient) {
        await fetchEmails(liveClient);
      }
    });
  };

  return { handleMailboxSelect, handleLinkedFolderSelect, handleAccountMailboxSelect, handleLoginSharedMailboxSelect, handleTagSelect, showListOnPhone };
}
