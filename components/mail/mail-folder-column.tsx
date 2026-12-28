"use client";

import { type AuthState } from "@/stores/auth/types";
import { InlineAppView } from "@/components/layout/inline-app-view";
import { DrawerScrim } from "@/components/layout/edge-drawer";
import { cn } from "@/lib/cn";
import { ErrorBoundary, SidebarErrorFallback } from "@/components/error";
import { Sidebar } from "@/components/layout/sidebar";
import type { FolderNaming } from "@/components/layout/sidebar/folder-naming";
import { SIDEBAR_MIN, SIDEBAR_MAX } from "@/stores/ui-store";
import { type Mailbox, type UnifiedMailboxRole } from "@/lib/jmap/types";
import { type InlineAppState } from "@/hooks/use-sidebar-apps";
import { type StorageQuota } from "@/lib/quota";
import { type SavedSearch } from "@/lib/jmap/search-utils";
import { type IJMAPClient } from "@/lib/jmap/client-interface";
import { withStableHandlers } from "@/components/ui/with-stable-handlers";
import { NavigationRail } from "@/components/layout/navigation-rail";
import { ResizeHandle } from "@/components/layout/resize-handle";

// The rail and the pane handles get new inline handlers on every render of
// this page; these draw again only when something else they get changes.
const StableNavigationRail = withStableHandlers(NavigationRail);
export const StableResizeHandle = withStableHandlers(ResizeHandle);

export interface MailFolderColumnProps {
  accountMailboxes: Record<string, Mailbox[]>;
  accountSharedMailboxes: Record<string, Mailbox[]>;
  closeFolderDrawer: (() => void) | null;
  closeInlineApp: () => void;
  closeSidebarDrawer: () => void;
  crossAccountActive: boolean;
  crossUnreadCount: number;
  delayedSendSupported: boolean;
  dragStartWidth: React.RefObject<number>;
  folderNaming: FolderNaming | null;
  fullscreenReading: boolean;
  handleCompose: (onOpen?: (() => void) | undefined) => Promise<void>;
  handleFolderDrawerChange: (close: (() => void) | null) => void;
  handleInlineApp: (appId: string, url: string, name: string) => void;
  handleLogout: AuthState['logout'];
  handleManageApps: () => void;
  heldSendView: { mailboxes: Mailbox[]; scheduledTotal: number; };
  inlineApp: InlineAppState | null;
  isEmbedded: boolean;
  isMobile: boolean;
  isResizing: boolean;
  /** The message is below the folders and the list: the parent is a grid, and the rail keeps its whole height. */
  isWideMailLayout: boolean;
  mvShell: boolean;
  persistColumnWidths: () => void;
  quota: StorageQuota | null;
  resetSidebarWidth: () => void;
  savedSearches: SavedSearch[] | undefined;
  scheduledAccountScope: string | null;
  scheduledTotalByAccount: Record<string, number>;
  selectedKeyword: string | null;
  selectedMailbox: string;
  setIsResizing: React.Dispatch<React.SetStateAction<boolean>>;
  setShowShortcutsModal: React.Dispatch<React.SetStateAction<boolean>>;
  setSidebarWidth: (width: number) => void;
  showCrossAll: boolean;
  showCrossStarred: boolean;
  showCrossUnread: boolean;
  sidebarCollapsed: boolean;
  sidebarContainerRef: React.RefCallback<HTMLDivElement> & { current: HTMLDivElement | null; };
  sidebarHandlers: { onOpenStarred: (() => void) | undefined; onOpenSavedSearch: (search: SavedSearch) => Promise<void>; onRenameSavedSearch: (search: SavedSearch, name: string) => void; onDeleteSavedSearch: (search: SavedSearch, at: string) => Promise<void>; onMailboxSelect: (mailboxId: string) => Promise<void>; onTagSelect: (keywordId: string | null, accountId?: string | null) => Promise<void>; onMarkFolderRead: (mailboxId: string) => Promise<void>; onMarkFolderTreeRead: (mailboxId: string) => Promise<void>; onMarkAllFoldersRead: (at?: string) => Promise<void>; onEmptyFolder: (mailboxId: string) => Promise<void>; onEmptyUnifiedMailbox: (role: UnifiedMailboxRole) => Promise<void>; onCreateSubfolder: (parentId: string) => void; onCreateFolder: (accountId?: string | undefined) => void; onRenameFolder: (mailboxId: string) => void; onMoveFolder: (mailboxId: string, newParentId: string | null) => Promise<boolean>; onDeleteFolder: (mailboxId: string, at?: string) => Promise<void>; onShareFolder: ((mailboxId: string) => void) | undefined; onImportEmail: (mailboxId: string) => void; onRefreshMailboxes: () => Promise<void>; onCompose: () => void; onSidebarClose: () => void; onAccountMailboxSelect: (accountId: string | null, mailboxId: string, activeClient?: IJMAPClient | undefined) => Promise<void>; onLoginSharedMailboxSelect: (loginId: string, mailboxId: string) => Promise<void>; };
  sidebarId: string;
  sidebarOpen: boolean;
  sidebarWidth: number;
  viewingAccountId: string | null;
}

/**
 * The column left of the mail: the navigation rail, an app opened inline, the
 * folder sidebar with its phone drawer, and its resize handle.
 */
export function renderMailFolderColumn({
  accountMailboxes, accountSharedMailboxes, closeFolderDrawer, closeInlineApp, closeSidebarDrawer,
  crossAccountActive, crossUnreadCount, delayedSendSupported, dragStartWidth, folderNaming, fullscreenReading, handleCompose,
  handleFolderDrawerChange, handleInlineApp, handleLogout, handleManageApps, heldSendView, inlineApp,
  isEmbedded, isMobile, isResizing, isWideMailLayout, mvShell, persistColumnWidths, quota, resetSidebarWidth,
  savedSearches, scheduledAccountScope, scheduledTotalByAccount, selectedKeyword, selectedMailbox,
  setIsResizing, setShowShortcutsModal, setSidebarWidth, showCrossAll, showCrossStarred, showCrossUnread,
  sidebarCollapsed, sidebarContainerRef, sidebarHandlers, sidebarId, sidebarOpen, sidebarWidth,
  viewingAccountId,
}: MailFolderColumnProps) {
  return (
    <>
      {/* Desktop Navigation Rail (hidden when embedded inside Pro shell, and
          under Mountain View, whose header carries the app grid instead) */}
      {!isMobile && !isEmbedded && !mvShell && (
        <div className={cn("w-14 bg-secondary flex flex-col flex-shrink-0", isWideMailLayout && "col-start-1 row-start-1 row-end-[-1] min-h-0")} style={{ borderRight: '1px solid rgba(128, 128, 128, 0.3)' }}>
          <StableNavigationRail
            collapsed
            onCompose={() => void handleCompose()}
            quota={quota}
            onLogout={handleLogout}
            onShowShortcuts={() => setShowShortcutsModal(true)}
            onManageApps={handleManageApps}
            onInlineApp={handleInlineApp}
            onCloseInlineApp={closeInlineApp}
            activeAppId={inlineApp?.id ?? null}
          />
        </div>
      )}

      {/* With the message below folders and list, these share the first row with the list. */}
      <div className={isWideMailLayout ? cn("col-start-2 row-start-1 flex min-h-0", fullscreenReading && "hidden") : "contents"}>
      {inlineApp && (
        <InlineAppView app={inlineApp} onClose={closeInlineApp} className="flex-1" />
      )}

      {/* Mobile/Tablet Sidebar Overlay Backdrop.
          When embedded in a Pro pane the viewport is desktop-wide, so the
          `desk:hidden` viewport-variant alone wouldn't gate this overlay;
          scope to the pane via `absolute` so the backdrop stays inside
          the pane instead of covering the whole window. */}
      {((isMobile && sidebarOpen) || closeFolderDrawer) && !inlineApp && (
        <DrawerScrim
          data-testid="folder-drawer-scrim"
          contained={isEmbedded}
          // The folded column's drawer opens on a desktop, so only the
          // phone's scrim goes with the phone layout.
          className={!isEmbedded && !closeFolderDrawer ? "desk:hidden" : undefined}
          onClose={closeFolderDrawer ?? closeSidebarDrawer}
        />
      )}

      {/* Sidebar - overlay on mobile/tablet, in-flow on desktop.
          When embedded, overlay-mode is driven by pane-aware JS rather
          than viewport-variants (which still see the full window). */}
      <div
        id={sidebarId}
        ref={sidebarContainerRef}
        /* On mobile/tablet the sidebar is only slid off-screen, so without
           `inert` it stays in the accessibility tree and screen readers can
           reach a menu the Toggle menu button reports as collapsed (#721). */
        inert={isMobile && !sidebarOpen}
        data-window-drawer={!isEmbedded && isMobile ? "" : undefined}
        className={cn(
          // Lifted only as a drawer (lib/layers.ts). In the page's flow the
          // column has no layer: what floats out of it brings its own
          // (sidebar.tsx), and it would lie over the bar above the tabs and
          // over what the other pane of a split opens.
          "flex-shrink-0 h-full",
          !isResizing && "transition-[width] duration-300",
          isEmbedded
            ? (isMobile
                ? cn(
                    "absolute inset-y-0 start-0 z-50 w-72 pt-[var(--app-top-inset)]",
                    "transform transition-transform duration-300 ease-in-out",
                    // translate-x is physical, so RTL needs the opposite
                    // sign or the drawer slides off the wrong edge.
                    !sidebarOpen && "-translate-x-full rtl:translate-x-full"
                  )
                // No translate here: it would make this column the box the
                // folded column's drawer is placed in.
                : "relative")
            : cn(
                // Phone: a drawer from the window's start edge, from under
                // the top bar (--drawer-top, and [data-window-drawer] for
                // the window's controls).
                // start-0 rather than left-0: in RTL the drawer belongs on
                // the right, matching the hamburger that opens it.
                "max-desk:fixed max-desk:z-50 max-desk:start-0 max-desk:top-[var(--drawer-top)] max-desk:bottom-0 max-desk:h-auto max-desk:w-72",
                "max-desk:transform max-desk:transition-transform max-desk:duration-300 max-desk:ease-in-out",
                !sidebarOpen && "max-desk:-translate-x-full max-desk:rtl:translate-x-full",
                // Desktop: normal flow. translate-none, not translate-x-0:
                // any translate makes this column the containing block of
                // the folded column's fixed drawer, which then opens beside
                // the app rail instead of at the window's edge.
                "desk:relative desk:translate-none"
              ),
          inlineApp && "hidden",
          fullscreenReading && "hidden"
        )}
        style={!isMobile ? { width: sidebarCollapsed ? (mvShell ? 72 : 48) : sidebarWidth } : undefined}
      >
        <ErrorBoundary fallback={SidebarErrorFallback}>
          <Sidebar
            mailboxes={heldSendView.mailboxes}
            savedSearches={viewingAccountId ? undefined : savedSearches}
            selectedMailbox={selectedMailbox}
            selectedKeyword={selectedKeyword}
            scheduledTotal={heldSendView.scheduledTotal}
            scheduledTotalByAccount={scheduledTotalByAccount}
            scheduledAccountScope={scheduledAccountScope}
            showScheduledMailbox={delayedSendSupported}
            crossAccountActive={crossAccountActive}
            showCrossUnread={showCrossUnread}
            showCrossStarred={showCrossStarred}
            showCrossAll={showCrossAll}
            crossUnreadCount={crossUnreadCount}
            {...sidebarHandlers}
            folderNaming={folderNaming}
            mvShell={mvShell}
            multiAccountMode={isEmbedded}
            accountMailboxes={accountMailboxes}
            accountSharedMailboxes={accountSharedMailboxes}
            viewingAccountId={viewingAccountId}
            onDrawerChange={handleFolderDrawerChange}
          />
        </ErrorBoundary>
      </div>

      {/* Sidebar resize handle (desktop only, hidden when collapsed). Mountain
          View's navigation takes the same saved width, so it resizes the
          same way (#2007). */}
      {!isMobile && !sidebarCollapsed && !inlineApp && !fullscreenReading && (
        <StableResizeHandle
          pane="sidebar"
          value={sidebarWidth}
          min={SIDEBAR_MIN}
          max={SIDEBAR_MAX}
          onResizeStart={() => { dragStartWidth.current = sidebarWidth; setIsResizing(true); }}
          onResize={(delta) => setSidebarWidth(dragStartWidth.current + delta)}
          onResizeEnd={() => { setIsResizing(false); persistColumnWidths(); }}
          onDoubleClick={resetSidebarWidth}
        />
      )}
      </div>
    </>
  );
}
