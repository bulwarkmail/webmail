"use client";

import { AlertTriangle, RefreshCw } from "@/components/icons";
import { MvTopBar } from "@/components/layout/mv-top-bar";
import { activeFilterCount, type SearchFilters } from "@/lib/jmap/search-utils";
import { UNIFIED_MAILBOX_IDS, isCrossViewId, isUnifiedMailboxId, type Mailbox } from "@/lib/jmap/types";
import { type ContactSuggestion } from "@/lib/search-suggestions";
import { type ContactSearchField } from "@/components/search/search-box";
import { type InlineAppState } from "@/hooks/use-sidebar-apps";
import { type useTranslations } from "next-intl";

/**
 * Resolves the Mountain View top bar's account scope for the currently viewed
 * mail list (#2182):
 * - Any unified mailbox or cross view (whether single-login or cross-login)
 *   spans accounts/folders, so the top bar keeps the app name.
 * - A shared/group mailbox shows that shared mailbox's address/name (or `null`
 *   to fall back to the app name), never the user's personal login address.
 * - Personal folders leave `browsedAccountLabel` undefined so the bar names
 *   the active login when multiple logins are signed in.
 */
export function resolveMvTopBarScope(
  selectedMailbox: string,
  selectedKeyword: string | null,
  mailboxes: readonly Pick<Mailbox, 'id' | 'isShared' | 'accountName'>[],
): { spansAccounts: boolean; browsedAccountLabel?: string | null } {
  if (!selectedKeyword && (isUnifiedMailboxId(selectedMailbox) || isCrossViewId(selectedMailbox))) {
    return { spansAccounts: true };
  }
  const current = selectedKeyword ? undefined : mailboxes.find((mb) => mb.id === selectedMailbox);
  if (current?.isShared) {
    return { spansAccounts: false, browsedAccountLabel: current.accountName?.trim() || null };
  }
  return { spansAccounts: false };
}

export interface MailTopBarsProps {
  allInboxesReachable: boolean;
  allInboxesSelected: boolean;
  appName: string;
  closeInlineApp: () => void;
  connectionLost: boolean;
  fullscreenReading: boolean;
  handleClearSearch: () => Promise<void>;
  handleInlineApp: (appId: string, url: string, name: string) => void;
  handleMailboxSelect: (mailboxId: string) => Promise<void>;
  handleManageApps: () => void;
  handleSearch: (query: string) => Promise<void>;
  handleSelectContactSuggestion: (contact: ContactSuggestion, field: ContactSearchField) => Promise<void>;
  inlineApp: InlineAppState | null;
  isAdvancedSearchOpen: boolean;
  isRateLimited: boolean;
  isScheduledView: boolean;
  mvShell: boolean;
  rateLimitSecondsLeft: number | null;
  searchFilters: SearchFilters;
  searchQuery: string;
  setFilterAnchor: React.Dispatch<React.SetStateAction<HTMLDivElement | null>>;
  setSearchQuery: (query: string) => void;
  setShowShortcutsModal: React.Dispatch<React.SetStateAction<boolean>>;
  /** The list merges mail from more than one account: the top bar keeps the app name. */
  spansAccounts: boolean;
  /** Shared/group mailbox label when viewing a shared folder (null falls back to app name). */
  browsedAccountLabel?: string | null;
  tCommon: ReturnType<typeof useTranslations<"common">>;
  toggleAdvancedSearch: () => void;
}

/**
 * The bars above the mail: the rate-limit and reconnecting notices, and
 * Mountain View's top bar.
 */
export function renderMailTopBars({
  allInboxesReachable, allInboxesSelected, appName, closeInlineApp, connectionLost, fullscreenReading,
  handleClearSearch, handleInlineApp, handleMailboxSelect, handleManageApps, handleSearch,
  handleSelectContactSuggestion, inlineApp, isAdvancedSearchOpen, isRateLimited, isScheduledView, mvShell,
  rateLimitSecondsLeft, searchFilters, searchQuery, setFilterAnchor, setSearchQuery, setShowShortcutsModal,
  spansAccounts, browsedAccountLabel, tCommon, toggleAdvancedSearch,
}: MailTopBarsProps) {
  return (
    <>
      {isRateLimited && rateLimitSecondsLeft !== null && (
        <div data-notice-bar="" className="flex items-center justify-center gap-2 bg-amber-500/10 border-b border-amber-500/30 text-amber-700 dark:text-amber-300 text-sm py-1.5 px-4 flex-shrink-0">
          <AlertTriangle className="h-3.5 w-3.5" />
          <span>{tCommon('rate_limited_title')}</span>
          <span className="text-amber-700/80 dark:text-amber-300/80">{tCommon('rate_limited_detail', { seconds: rateLimitSecondsLeft, appName })}</span>
        </div>
      )}
      {connectionLost && (
        <div data-notice-bar="" className="flex items-center justify-center gap-2 bg-destructive/10 border-b border-destructive/30 text-foreground text-sm py-1.5 px-4 flex-shrink-0">
          <RefreshCw className="h-3.5 w-3.5 text-destructive animate-spin [animation-direction:reverse]" />
          <span>{tCommon('reconnecting')}</span>
        </div>
      )}
      {mvShell && !fullscreenReading && (
        <MvTopBar
          search={{
            query: searchQuery,
            onQueryChange: setSearchQuery,
            onSubmit: handleSearch,
            onClear: handleClearSearch,
            onSelectContact: handleSelectContactSuggestion,
            onToggleFilters: toggleAdvancedSearch,
            filtersOpen: isAdvancedSearchOpen,
            activeFilterCount: activeFilterCount(searchFilters),
            disabled: isScheduledView,
            onFilterAnchorChange: setFilterAnchor,
          }}
          onShowShortcuts={() => setShowShortcutsModal(true)}
          onManageApps={handleManageApps}
          onInlineApp={handleInlineApp}
          onCloseInlineApp={closeInlineApp}
          activeAppId={inlineApp?.id ?? null}
          onSelectAllInboxes={
            allInboxesReachable ? () => handleMailboxSelect(UNIFIED_MAILBOX_IDS.inbox) : undefined
          }
          allInboxesSelected={allInboxesSelected}
          spansAccounts={spansAccounts}
          browsedAccountLabel={browsedAccountLabel}
        />
      )}
    </>
  );
}
