"use client";

import { cn } from "@/lib/cn";
import { MvListToolbar } from "@/components/email/mv-list-toolbar";
import { isFilterEmpty, activeFilterCount, type SearchFilters } from "@/lib/jmap/search-utils";
import { Button } from "@/components/ui/button";
import { ArrowLeft, CheckSquare, Square, Filter } from "@/components/icons";
import { ToolbarButton, ToolbarSearchAction } from "@/components/ui/toolbar";
import { SearchBox, type ContactSearchField } from "@/components/search/search-box";
import { MailFolderMenu } from "@/components/email/mail-list-menus";
import { PluginActions } from "@/components/plugins/plugin-actions";
import { FilterPanelHost } from "@/components/search/filter-panel-host";
import { MvSearchForm } from "@/components/search/mv-search-form";
import { SearchFilterPanel, SELECT_CLASS } from "@/components/search/search-filter-panel";
import { type Email, type Mailbox } from "@/lib/jmap/types";
import { type IJMAPClient } from "@/lib/jmap/client-interface";
import { type ContactSuggestion } from "@/lib/search-suggestions";
import { type useTranslations } from "next-intl";

/** Plugin buttons in the top bar are not about any one item. */
const TOP_BAR_CONTEXT: Record<string, unknown> = {};

export interface MailSearchBarProps {
  activeEmails: Email[];
  advancedSearch: (client: IJMAPClient, transformed?: { query: string; filters: SearchFilters; } | undefined) => Promise<void>;
  clearSearchFilters: () => void;
  clearSelection: () => void;
  client: IJMAPClient | null;
  conversationRole: string | undefined;
  filterAnchor: HTMLDivElement | null;
  flushAdvancedSearch: () => Promise<void>;
  folderIsEmptyable: boolean;
  folderMenuEmpty: () => void;
  folderMenuMarkAllRead: () => void;
  folderMenuMarkRead: () => void;
  handleAdvancedSearch: () => Promise<void>;
  handleAdvancedSearchDebounced: () => void;
  handleClearSearch: () => Promise<void>;
  handleCreateFolder: (accountId?: string | undefined) => void;
  handleEmptyFolder: (mailboxId: string) => Promise<void>;
  handleManualRefresh: () => Promise<void>;
  handleMarkAllFoldersRead: () => Promise<void>;
  handleMarkFolderRead: (mailboxId: string) => Promise<void>;
  handleSearch: (query: string) => Promise<void>;
  handleSelectContactSuggestion: (contact: ContactSuggestion, field: ContactSearchField) => Promise<void>;
  isAdvancedSearchOpen: boolean;
  isManualRefreshing: boolean;
  isMobile: boolean;
  isScheduledView: boolean;
  isUnifiedView: boolean;
  mailboxes: Mailbox[];
  mobileSearchOpen: boolean;
  mvShell: boolean;
  renderSearchFolderSelect: (className: string, rerun: boolean) => React.JSX.Element;
  runAdvancedSearchNow: () => Promise<void>;
  saveSearchButtons: React.JSX.Element | null;
  savedSearchHelp: string | undefined;
  savedSearchHelpId: string;
  searchFilters: SearchFilters;
  searchQuery: string;
  selectAllEmails: () => void;
  selectedEmailKeys: Set<string>;
  selectedFolderHasUnread: boolean;
  selectedMailbox: string;
  setMobileSearchOpen: (next: React.SetStateAction<boolean>) => void;
  setSearchFilters: (filters: Partial<SearchFilters>) => void;
  setSearchQuery: (query: string) => void;
  /** The store's own setter: unlike setSearchQuery it takes an emptied text as is. */
  setStoreSearchQuery: (query: string) => void;
  t: ReturnType<typeof useTranslations>;
  toggleAdvancedSearch: () => void;
}

/** The search bar above the list, with its advanced filters and saved searches. */
export function renderMailSearchBar({
  activeEmails, advancedSearch, clearSearchFilters, clearSelection, client,
  conversationRole, filterAnchor, flushAdvancedSearch, folderIsEmptyable, folderMenuEmpty, folderMenuMarkAllRead,
  folderMenuMarkRead, handleAdvancedSearch, handleAdvancedSearchDebounced, handleClearSearch,
  handleCreateFolder, handleEmptyFolder, handleManualRefresh,
  handleMarkAllFoldersRead, handleMarkFolderRead, handleSearch, handleSelectContactSuggestion,
  isAdvancedSearchOpen, isManualRefreshing, isMobile, isScheduledView, isUnifiedView, mailboxes,
  mobileSearchOpen, mvShell, renderSearchFolderSelect, runAdvancedSearchNow, saveSearchButtons,
  savedSearchHelp, savedSearchHelpId, searchFilters, searchQuery, selectAllEmails, selectedEmailKeys,
  selectedFolderHasUnread, selectedMailbox, setMobileSearchOpen, setSearchFilters, setSearchQuery,
  setStoreSearchQuery, t, toggleAdvancedSearch,
}: MailSearchBarProps) {
  return (
    <>
      {/* Search Bar + Inline Advanced Filters. On phones this is not a
          permanent second bar: the header carries a search field, and
          tapping it presents this panel full-screen, as one row: back,
          the field, the folder menu. Long-press and pull-to-refresh
          cover select and refresh on the list itself. */}
      {(!isMobile || mobileSearchOpen) && (
      <div data-mail-search-bar="" className={cn(
        "border-b border-border bg-background",
        isMobile && mobileSearchOpen && "fixed inset-0 z-50 overflow-y-auto pt-[var(--app-top-inset)]"
      )}>
        {mvShell ? (
          <MvListToolbar
            loadedCount={activeEmails.length}
            // A search's results are not the folder: count what came back.
            totalCount={searchQuery || !isFilterEmpty(searchFilters) ? undefined : mailboxes.find((mb) => mb.id === selectedMailbox)?.totalEmails}
            onRefresh={handleManualRefresh}
            isRefreshing={isManualRefreshing}
            onMarkFolderRead={selectedMailbox && selectedFolderHasUnread ? () => handleMarkFolderRead(selectedMailbox) : undefined}
            onMarkAllFoldersRead={() => void handleMarkAllFoldersRead()}
            onEmptyFolder={folderIsEmptyable && selectedMailbox ? () => void handleEmptyFolder(selectedMailbox) : undefined}
            onCreateFolder={() => handleCreateFolder()}
            disabled={isScheduledView}
          />
        ) : (
        <div className={cn("h-14 flex items-center", isMobile && mobileSearchOpen ? "px-1" : "px-3")}>
          <div className="flex items-center gap-1 w-full">
            {isMobile && mobileSearchOpen ? (
              <Button
                variant="ghost"
                size="icon"
                className="h-11 w-11 flex-shrink-0"
                onClick={() => setMobileSearchOpen(false)}
                aria-label={t('sidebar.mobile.go_back')}
              >
                <ArrowLeft className="h-5 w-5" />
              </Button>
            ) : (
            /* Select / Select All toggle */
            <ToolbarButton
              data-search-select=""
              onClick={() => {
                // One click ticks every loaded row, a second clears
                // them, as Gmail's box does (mail-p2-11). The bar then
                // offers the rest of the folder.
                if (selectedEmailKeys.size > 0) clearSelection();
                else if (activeEmails.length > 0) selectAllEmails();
              }}
              disabled={isScheduledView}
              active={selectedEmailKeys.size > 0}
              label={selectedEmailKeys.size > 0 ? t('email_list.batch_actions.clear_selection') : t('email_list.batch_actions.select_all')}
              title={isScheduledView ? t('email_viewer.scheduled_actions_only') : undefined}
            >
              {selectedEmailKeys.size > 0 ? <CheckSquare /> : <Square />}
            </ToolbarButton>
            )}
            <SearchBox
              value={searchQuery}
              onChange={setSearchQuery}
              autoFocus={isMobile && mobileSearchOpen}
              onSubmit={(query) => { handleSearch(query); setMobileSearchOpen(false); }}
              onClear={() => { handleClearSearch(); setMobileSearchOpen(false); }}
              onEscape={() => {
                if (!isAdvancedSearchOpen) return false;
                toggleAdvancedSearch();
                return true;
              }}
              onSelectContact={(contact, field) => {
                handleSelectContactSuggestion(contact, field);
                setMobileSearchOpen(false);
              }}
              disabled={isScheduledView}
              title={isScheduledView ? t('email_viewer.scheduled_actions_only') : undefined}
              trailing={
                <ToolbarSearchAction
                  onClick={toggleAdvancedSearch}
                  disabled={isScheduledView}
                  active={isAdvancedSearchOpen || activeFilterCount(searchFilters) > 0}
                  title={isScheduledView ? t('email_viewer.scheduled_actions_only') : t("advanced_search.toggle_filters")}
                  aria-label={t("advanced_search.toggle_filters")}
                  aria-pressed={isAdvancedSearchOpen}
                >
                  <Filter className="w-4 h-4" />
                  {!isAdvancedSearchOpen && activeFilterCount(searchFilters) > 0 && (
                    <span className="absolute -top-1 -end-1 flex items-center justify-center w-4 h-4 text-[0.625rem] font-bold rounded-full bg-primary text-primary-foreground">
                      {activeFilterCount(searchFilters)}
                    </span>
                  )}
                </ToolbarSearchAction>
              }
            />
            {/* The folder's actions, as the Mountain View list ⋮ has them. */}
            <MailFolderMenu
              searchBar
              pluginActions={!isMobile}
              viewItems={!isMobile}
              disabled={isScheduledView}
              folderRole={conversationRole}
              onRefresh={handleManualRefresh}
              refreshDisabled={!client || isManualRefreshing}
              onMarkFolderRead={selectedMailbox && selectedFolderHasUnread ? folderMenuMarkRead : undefined}
              onMarkAllFoldersRead={folderMenuMarkAllRead}
              onEmptyFolder={folderIsEmptyable && selectedMailbox ? folderMenuEmpty : undefined}
            />
            {/* Plugin buttons (top-bar-actions), in the room the search
                field leaves above its minimum; those that don't fit are in
                the ⋮ before them. On phones they sit in the header's
                overflow menu instead (MobileHeader). */}
            {!isMobile && (
              <PluginActions surface="top-bar-actions" context={TOP_BAR_CONTEXT} compact fold="shrink" />
            )}
          </div>
        </div>
        )}

        {/* Filter Area. Under Mountain View the button that opens this
            lives in the global top bar, so the panel drops from the
            search field there rather than from the list header. */}
        {isAdvancedSearchOpen && (
          <FilterPanelHost anchor={mvShell ? filterAnchor : null}>
            {mvShell ? (
              <MvSearchForm
                filters={searchFilters}
                onChange={setSearchFilters}
                query={searchQuery}
                onQueryChange={setStoreSearchQuery}
                onSearch={() => { handleAdvancedSearch(); toggleAdvancedSearch(); }}
                // advancedSearch reads the text from the store: empty it first.
                onClear={() => { setStoreSearchQuery(""); clearSearchFilters(); if (client) advancedSearch(client); }}
                folderSelect={!isUnifiedView ? renderSearchFolderSelect(
                  "w-full h-8 bg-transparent border-0 border-b border-border px-0 text-sm text-foreground focus:outline-none focus:border-b-2 focus:border-primary",
                  false,
                ) : undefined}
              />
            ) : (
              <SearchFilterPanel
                filters={searchFilters}
                onChange={(patch, mode) => {
                  setSearchFilters(patch);
                  if (mode === "debounced") handleAdvancedSearchDebounced();
                  else void runAdvancedSearchNow();
                }}
                query={searchQuery}
                onQueryChange={(query, mode) => {
                  setStoreSearchQuery(query);
                  if (mode === "debounced") handleAdvancedSearchDebounced();
                  else void runAdvancedSearchNow();
                }}
                // advancedSearch reads the text from the store: empty it first.
                onClearAll={() => { setStoreSearchQuery(""); clearSearchFilters(); void runAdvancedSearchNow(); }}
                onDone={() => {
                  void flushAdvancedSearch();
                  toggleAdvancedSearch();
                  // On a phone the panel is full screen: the results are behind it.
                  setMobileSearchOpen(false);
                }}
                folderSelect={!isUnifiedView ? renderSearchFolderSelect(SELECT_CLASS, true) : undefined}
                footerStart={saveSearchButtons}
              />
            )}
            {!isUnifiedView && (mvShell || savedSearchHelp) && (
              <div className="flex flex-wrap items-center gap-2">
                {mvShell && saveSearchButtons}
                {savedSearchHelp && <p id={savedSearchHelpId} className="text-xs text-muted-foreground">{savedSearchHelp}</p>}
              </div>
            )}
          </FilterPanelHost>
        )}
      </div>
      )}
    </>
  );
}
