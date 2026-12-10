"use client";

import { hoverOpens } from "@/lib/open-on-hover";
import { standardRoleIcon } from "@/components/icons/mailbox-role-icon";
import { accountDisplayLabel } from "@/lib/account-utils";
import { useOutsidePress } from "@/hooks/use-dismiss";
import { stringSetFormat, usePersistedState } from "@/hooks/use-persisted-state";
import { memo, useState, useEffect, useLayoutEffect, useMemo, useCallback, useRef, useId } from "react";
import { useStableHandlers } from "@/hooks/use-stable-handlers";
import { useTranslations } from "next-intl";
import { useRouter } from "@/i18n/navigation";
import { PluginSlot } from "@/components/plugins/plugin-slot";
import { PluginSidebarSections } from "@/components/plugins/plugin-sidebar-sections";
import { Button } from "@/components/ui/button";
import {
  Star,
  Trash2,
  ChevronDown,
  ChevronUp,
  Folder,
  FolderSync,
  User,
  X,
  PenSquare,
  Plus,
  CalendarClock,
  MoreVertical,
  Search, PanelLeftOpen, PanelLeftClose, Mail, Stack2, CursorText,
} from "@/components/icons";
import { cn, buildMailboxTree, MailboxNode } from "@/lib/utils";
import { FolderRowsSkeleton } from "@/components/boot-skeleton/mail-skeleton";
import { localizeMailboxName } from "@/lib/mailbox-label";
import {
  buildKeywordTree,
  countKeywordNodes,
  filterKeywordTree,
  hasChildKeywords,
  type KeywordNode,
} from "@/lib/keyword-nesting";
import { isAppShortcutBlocked, isEventInside } from "@/lib/keyboard";
import { Mailbox } from "@/lib/jmap/types";
import { useContextMenu } from "@/hooks/use-context-menu";
import { useDeviceDetection } from "@/hooks/use-media-query";
import { IconButton } from "@/components/ui/icon-button";
import { ContextMenu, ContextMenuItem } from "@/components/ui/context-menu";
import type { SavedSearch } from "@/lib/jmap/search-utils";
import { MailboxContextMenu, type MailboxContextTarget, type MailboxNotificationActions } from "./mailbox-context-menu";
import { useAccountStore } from '@/stores/account-store';
import { useShallow } from "zustand/react/shallow";
import { UNIFIED_MAILBOX_IDS, CROSS_VIEW_IDS } from '@/lib/jmap/types';
import type { UnifiedMailboxRole } from '@/lib/jmap/types';
import type { UnifiedMailboxCounts } from '@/lib/unified-mailbox';
import { favoriteFolderIds, swapFavoriteFolders, toggleFavoriteFolder } from "@/lib/favorite-folders";
import { sidebarFolded, useUIStore } from "@/stores/ui-store";
import { useAuthStore } from "@/stores/auth-store";
import { unifiedLoadProgress } from "@/lib/unified-mailbox";
import { useSettingsStore, getKeywordVisibility } from "@/stores/settings-store";
import { usePolicyStore } from "@/stores/policy-store";
import { useEmailStore } from "@/stores/email-store";
import { unifiedRoleMailboxIds } from "@/lib/unified-mailbox";
import { toast } from "@/stores/toast-store";
import { debug } from "@/lib/debug";
import { AccountSwitcher } from "./account-switcher";
import { useIsEmbedded } from "@/hooks/use-is-embedded";
import { buildSettingsPath, SCHEDULED_MAILBOX_ID, scopedScheduledMailboxId } from "@/lib/deep-links";
import { toUnicodeEmail } from "@/lib/idn";
import { hiddenSharedMailIds, isSharedMailAccountVisible, setSharedMailAccountHidden } from "@/lib/shared-mail-visibility";
import { withoutUnsubscribed } from "@/lib/folder-subscriptions";
import { moveSharedMailAccount, sharedMailOrderIds, sortSharedMailAccounts, SHARED_ACCOUNT_DRAG_MIME } from "@/lib/shared-mail-order";
import { compactSharedMailbox } from "@/lib/compact-shared-mailbox";
import {
  isAccountMuted,
  isMailboxMuted,
  mailboxOverridesForAccount,
  resetMailboxMutes,
  setAccountMuted,
  setMailboxMuted,
  type NotificationMutes,
} from "@/lib/notification-mutes";
import { serverSupportsEmailPush } from "@/lib/web-push";
import { commonFolderCountMode } from "@/lib/folder-counts";
import { DemoBanner, VacationBanner } from "@/components/layout/sidebar/banners";
import { FavoriteFolderRow } from "@/components/layout/sidebar/favorite-folder-row";
import { MAX_AUTO_EXPANDED_MAILBOXES, MailboxTreeRows } from "@/components/layout/sidebar/mailbox-tree";
import { ROLE_ICON_COLOR, RailLabelsContext, SidebarRow, getIconClass } from "@/components/layout/sidebar/sidebar-row";
import { OWN_FOLDERS_KEY, SHARED_KEY_PREFIX, SidebarSectionHeader, isSystemFolder, subtreeHas, subtreeUnread } from "@/components/layout/sidebar/section-header";
import { SharedAccountTags, ShowAllTagsRow, TagItem } from "@/components/layout/sidebar/tags";

interface SidebarProps {
  mailboxes: Mailbox[];
  savedSearches?: SavedSearch[];
  onOpenSavedSearch?: (search: SavedSearch) => void;
  onManageSavedSearch?: (search: SavedSearch, action: "rename" | "delete") => void;
  selectedMailbox?: string;
  selectedKeyword?: string | null;
  onMailboxSelect?: (mailboxId: string) => void;
  onTagSelect?: (keywordId: string | null, accountId?: string | null) => void;
  onCompose?: () => void;
  /**
   * Mountain View, desktop only: the rail grows a Compose pill at the top and
   * drops its own header, because the global top bar already carries the
   * collapse control and the account switcher.
   */
  mvShell?: boolean;
  onSidebarClose?: () => void;
  onMarkFolderRead?: (mailboxId: string) => void;
  onMarkFolderTreeRead?: (mailboxId: string) => void;
  onMarkAllFoldersRead?: () => void;
  onEmptyFolder?: (mailboxId: string) => void;
  /** Empties a unified role's mailbox (e.g. trash/junk) across every account. */
  onEmptyUnifiedMailbox?: (role: UnifiedMailboxRole) => void;
  onCreateSubfolder?: (parentId: string) => void;
  onCreateFolder?: (accountId?: string) => void;
  onRenameFolder?: (mailboxId: string) => void;
  onDeleteFolder?: (mailboxId: string) => void;
  onShareFolder?: (mailboxId: string) => void;
  onImportEmail?: (mailboxId: string) => void;
  onRefreshMailboxes?: () => void;
  scheduledTotal?: number;
  /** Pending scheduled-send counts per JMAP account, for shared-account rows. */
  scheduledTotalByAccount?: Record<string, number>;
  /** JMAP account the scheduled view is currently narrowed to, if any. The
   *  store keeps one virtual scheduled mailbox id, so the active shared row is
   *  identified by this scope rather than by selectedMailbox alone. */
  scheduledAccountScope?: string | null;
  showScheduledMailbox?: boolean;
  /** True when the unified view spans multiple login accounts (cross-account).
   *  Drives the section header: "All accounts" when true, else "Unified Mailbox". */
  crossAccountActive?: boolean;
  /** Gated All mail / Unread / Starred entries in the "Unified Mailbox" section. */
  showCrossUnread?: boolean;
  showCrossStarred?: boolean;
  /** Mountain View: open Starred from its own row under the Inbox. */
  onOpenStarred?: () => void;
  showCrossAll?: boolean;
  /** Unread total across all cross-view folders (badge for unread/all). */
  crossUnreadCount?: number;
  className?: string;
  /**
   * Multi-account (Pro) mode props. When `multiAccountMode` is true, the
   * sidebar renders a per-connected-account group instead of a single
   * folders section - Thunderbird-style. `accountMailboxes` provides the
   * mailbox list for non-active accounts (the active account still flows
   * through the `mailboxes` prop). `viewingAccountId` highlights which
   * account's folder is currently selected (null = active account).
   * `onAccountMailboxSelect` fires with the owning accountId when the user
   * picks a folder; callers translate that into `selectAccountMailbox`.
   */
  multiAccountMode?: boolean;
  accountMailboxes?: Record<string, Mailbox[]>;
  viewingAccountId?: string | null;
  onAccountMailboxSelect?: (accountId: string | null, mailboxId: string) => void;
  /** Shared mailboxes of each non-active login, keyed by login (#1486). */
  accountSharedMailboxes?: Record<string, Mailbox[]>;
  /** A shared mailbox of a non-active login was picked: the caller switches
   *  to that login and opens it, since shared mail is reached through the
   *  active login. */
  onLoginSharedMailboxSelect?: (loginId: string, mailboxId: string) => void;
  /**
   * The folded column's tree is open over the page as a drawer (default
   * layout): called with a function that closes it, and with null once it is
   * closed. The caller dims the page behind it.
   */
  onDrawerChange?: (close: (() => void) | null) => void;
}

/** How long the pointer rests on the folded column before its names show. */
const RAIL_HOVER_DELAY_MS = 350;
/** How long the names stay after the pointer has left, so a slip off the edge doesn't fold them. */
const RAIL_LEAVE_GRACE_MS = 200;
// With its names shown the folded column is w-64 instead of w-12, 13rem
// wider. What sits in the folded column keeps its folded width there as the
// full width less those 13rem (`calc(100%-13rem)`, literal for Tailwind), so
// borders and scrollbar gutters cancel out and nothing moves by a subpixel.
/**
 * The header's collapse and close buttons: muted, with the grey hover of the
 * other icon buttons in the sidebar. The ghost button's accent hover is a
 * strong blue in the dark theme, and a drawer that opens under the pointer
 * showed it as if the button were switched on.
 */
const SIDEBAR_HEAD_BUTTON = "text-muted-foreground hover:bg-muted hover:text-foreground";

// Compose in the folder sidebar: pill corners for the main action, in a tint
// of the primary colour so it doesn't outshine the folders.
const SIDEBAR_COMPOSE = "min-w-0 h-9 justify-start gap-2 px-3 rounded-full bg-primary/10 text-primary hover:bg-primary/20 hover:text-primary";

/** Keeps Tab and Shift+Tab inside `root`, wrapping at either end. */
function trapTab(e: React.KeyboardEvent, root: HTMLElement | null) {
  if (!root) return;
  const focusable = Array.from(root.querySelectorAll<HTMLElement>(
    'button:not(:disabled), [href], input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]'
  )).filter((el) => el.getAttribute('tabindex') !== '-1' && !el.closest('[inert]'));
  if (focusable.length === 0) return;
  const first = focusable[0];
  const last = focusable[focusable.length - 1];
  const active = document.activeElement;
  if (e.shiftKey && (active === first || active === root)) {
    e.preventDefault();
    last.focus();
  } else if (!e.shiftKey && active === last) {
    e.preventDefault();
    first.focus();
  }
}

function SidebarImpl({
  mailboxes = [],
  savedSearches,
  onOpenSavedSearch,
  onManageSavedSearch,
  selectedMailbox = "",
  selectedKeyword = null,
  onMailboxSelect,
  onTagSelect,
  onCompose,
  onSidebarClose,
  onMarkFolderRead,
  onMarkFolderTreeRead,
  onMarkAllFoldersRead,
  onEmptyFolder,
  onEmptyUnifiedMailbox,
  onCreateSubfolder,
  onCreateFolder,
  onRenameFolder,
  onDeleteFolder,
  onShareFolder,
  onImportEmail,
  onRefreshMailboxes,
  scheduledTotal = 0,
  scheduledTotalByAccount,
  scheduledAccountScope = null,
  showScheduledMailbox = false,
  crossAccountActive = false,
  showCrossUnread = false,
  showCrossStarred = false,
  onOpenStarred,
  showCrossAll = false,
  crossUnreadCount = 0,
  className,
  multiAccountMode = false,
  accountMailboxes,
  viewingAccountId = null,
  onAccountMailboxSelect,
  accountSharedMailboxes,
  onLoginSharedMailboxSelect,
  mvShell = false,
  onDrawerChange,
}: SidebarProps) {
  const router = useRouter();
  const tSaved = useTranslations("saved_searches");
  const savedSearchMenu = useContextMenu<SavedSearch>();
  const runSavedSearchAction = (action: "rename" | "delete") => {
    const search = savedSearchMenu.contextMenu.data;
    savedSearchMenu.closeContextMenu();
    if (search) onManageSavedSearch?.(search, action);
  };
  // The rail is a desktop thing. Below that the sidebar is a drawer, opened to
  // read the folder names, whatever the collapse button last said on a wider
  // window. A compact desktop (or Pro pane) starts with the rail.
  const { isMobile: isDrawer, isCompact } = useDeviceDetection();
  const { sidebarCollapsed, toggleSidebarCollapsed } = useUIStore(useShallow((state) => ({ sidebarCollapsed: sidebarFolded(state, isCompact), toggleSidebarCollapsed: state.toggleSidebarCollapsed })));
  // Mountain View's collapsed rail is a peek, not a commitment: putting the pointer on
  // it slides the full list back out over the message list and takes it away
  // again on leaving, so a folder two clicks deep costs no clicks at all. It
  // floats rather than widening the column, or every hover would reflow the
  // list behind it.
  const [railHovered, setRailHovered] = useState(false);
  // The default layout's folded column shows its names on a hover instead,
  // as VS Code's and Outlook's folded panes do: the column widens to the
  // right from its own edge, over the list, and every item stays where it
  // was, so the one under the pointer is still the one under the pointer.
  // The whole tree (account, section headings, subfolders) floated out on a
  // hover before, from the window's edge over the app rail, and pushed the
  // hovered rows down by the rows it added above them. The tree is "All
  // folders" now, by click, tap or keyboard. A hover waits a moment, so
  // passing over the column on the way to the list shows nothing, and the
  // keyboard in the column shows the names too.
  const [railFocused, setRailFocused] = useState(false);
  const [railOpen, setRailOpen] = useState(false);
  const railHoverTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const railLeaveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Escape hid the names: they stay hidden until the pointer and the focus have left.
  const railLabelsDismissed = useRef(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const allFoldersRef = useRef<HTMLButtonElement>(null);
  // Mountain View's peek floats its whole list out on a hover, as Gmail's
  // does; elsewhere only All folders opens the tree.
  const hoverExpanded = sidebarCollapsed && !isDrawer && (railOpen || (mvShell && railHovered));
  const isCollapsed = sidebarCollapsed && !hoverExpanded && !isDrawer;
  const railLabels = isCollapsed && !mvShell && (railHovered || railFocused);
  // The names come and go at once, without the width transition: while the
  // width moved, the folded items centred in the wider rows and the named
  // ones were padded from a width that wasn't final yet, so the icons slid.
  // Folding and unfolding with » keep their transition.
  const [railLabelsBefore, setRailLabelsBefore] = useState(railLabels);
  const [railSnap, setRailSnap] = useState(false);
  if (railLabelsBefore !== railLabels) {
    setRailLabelsBefore(railLabels);
    setRailSnap(true);
  }
  const [collapsedBefore, setCollapsedBefore] = useState(sidebarCollapsed);
  if (collapsedBefore !== sidebarCollapsed) {
    setCollapsedBefore(sidebarCollapsed);
    setRailSnap(false);
  }
  // Outside Mountain View the tree All folders opens is a drawer, as in
  // Outlook and Thunderbird: from the window's start edge, over the app rail
  // and the folded column, with the page dimmed behind it (the caller draws
  // that). Floating beside the rail with nothing behind it, it looked like a
  // second sidebar cut into the list. Mountain View keeps Gmail's peek beside
  // its rail.
  const isFolderDrawer = hoverExpanded && !mvShell;
  const closeRailPeek = useCallback(() => {
    if (railHoverTimer.current) clearTimeout(railHoverTimer.current);
    railHoverTimer.current = null;
    if (railLeaveTimer.current) clearTimeout(railLeaveTimer.current);
    railLeaveTimer.current = null;
    setRailHovered(false);
    setRailFocused(false);
    setRailOpen(false);
  }, []);
  useEffect(() => () => {
    if (railHoverTimer.current) clearTimeout(railHoverTimer.current);
    if (railLeaveTimer.current) clearTimeout(railLeaveTimer.current);
  }, []);
  const {
    contextMenu: mailboxContextMenu,
    openContextMenu: openMailboxContextMenu,
    closeContextMenu: closeMailboxContextMenu,
    menuRef: mailboxMenuRef,
  } = useContextMenu<MailboxContextTarget>();
  // A folder's menu opened from the folded column or the tree floated out of
  // it holds the column as it is until the menu closes. The pointer crossing
  // the page on its way into the menu or a submenu (Rules ›) closed the tree,
  // and the scroll that put the column back closed the menu with it; a hover
  // that floated the tree out under a menu opened on the column did the same.
  const menuOpen = mailboxContextMenu.isOpen;
  const menuOpenRef = useRef(false);
  useLayoutEffect(() => { menuOpenRef.current = menuOpen; }, [menuOpen]);
  // A subfolder's item to give the focus back to once the tree has folded.
  const refocusAfterFold = useRef<string | null>(null);
  // Mountain View's tree floated out by the hover alone: it folds when the
  // pointer has gone. The default layout's names fold too, but every item
  // stays, so the focus has nowhere to move.
  const foldsOnLeave = useRef(false);
  useLayoutEffect(() => { foldsOnLeave.current = railHovered && !railOpen && mvShell; }, [railHovered, railOpen, mvShell]);
  useEffect(() => {
    if (!menuOpen) return;
    if (railHoverTimer.current) clearTimeout(railHoverTimer.current);
    railHoverTimer.current = null;
    // Where the pointer went meanwhile: off the sidebar, a hovered tree folds
    // away once the menu has closed, as it would have when the pointer left.
    let pointerOutside = false;
    const root = rootRef.current;
    const onMove = (e: PointerEvent) => {
      const box = root?.getBoundingClientRect();
      pointerOutside = !box || e.clientX < box.left || e.clientX >= box.right || e.clientY < box.top || e.clientY >= box.bottom;
    };
    document.addEventListener('pointermove', onMove, true);
    return () => {
      document.removeEventListener('pointermove', onMove, true);
      if (!pointerOutside) return;
      // The menu has given the focus back to its folder (its cleanup ran
      // first). A subfolder isn't in the column: the focus then goes to the
      // item it sits under once the tree has folded.
      const active = document.activeElement;
      const row = foldsOnLeave.current && active instanceof HTMLElement && root?.contains(active)
        ? active.closest<HTMLElement>('[data-rail-key]')
        : null;
      refocusAfterFold.current = row?.dataset.railKey ?? null;
      setRailHovered(false);
    };
  }, [menuOpen]);
  // Unfolded or turned into the phone drawer meanwhile: nothing floats any more.
  useEffect(() => {
    if (!sidebarCollapsed || isDrawer) closeRailPeek();
  }, [sidebarCollapsed, isDrawer, closeRailPeek]);
  const onDrawerChangeRef = useRef(onDrawerChange);
  useEffect(() => { onDrawerChangeRef.current = onDrawerChange; });
  useEffect(() => {
    if (!isFolderDrawer) return;
    onDrawerChangeRef.current?.(closeRailPeek);
    return () => onDrawerChangeRef.current?.(null);
  }, [isFolderDrawer, closeRailPeek]);
  // Opened from All folders, the drawer gives the focus back there however it
  // closes: Escape, the collapse button, a pick, a press on the dimmed page.
  const railWasOpen = useRef(false);
  useEffect(() => {
    if (railOpen) { railWasOpen.current = true; return; }
    if (!railWasOpen.current) return;
    railWasOpen.current = false;
    // A frame later: a press on the scrim closes it on pointerdown, and the
    // press itself then drops the focus to the page.
    const frame = requestAnimationFrame(() => {
      const active = document.activeElement;
      if (active && active !== document.body && !rootRef.current?.contains(active)) return;
      allFoldersRef.current?.focus();
    });
    return () => cancelAnimationFrame(frame);
  }, [railOpen]);
  // The pointer resting on the folders floats the tree out; on the header
  // (expand, compose) it doesn't, so the expand button can still be clicked.
  const navRef = useRef<HTMLElement>(null);
  // The item the pointer rests on in the folded column, and where on screen.
  const hoveredRailItem = useRef<{ key: string; top: number } | null>(null);
  const lastPointer = useRef<{ x: number; y: number; target: EventTarget | null }>({ x: 0, y: 0, target: null });
  // Read when the tree floats out, not when the pointer arrived: the column
  // may have been scrolled under a resting pointer in between.
  const noteHoveredRailItem = useCallback(() => {
    const { x, y, target } = lastPointer.current;
    const under = typeof document.elementFromPoint === 'function' ? document.elementFromPoint(x, y) : null;
    const from = under ?? (target instanceof Element ? target : null);
    const item = from?.closest<HTMLElement>('[data-rail-key]');
    hoveredRailItem.current = item?.dataset.railKey && navRef.current?.contains(item)
      ? { key: item.dataset.railKey, top: item.getBoundingClientRect().top }
      : null;
  }, []);
  const armRailHover = useCallback((e: React.MouseEvent) => {
    // Back within the grace after leaving: the names stay.
    if (railLeaveTimer.current) clearTimeout(railLeaveTimer.current);
    railLeaveTimer.current = null;
    if (!hoverOpens() || menuOpenRef.current || railLabelsDismissed.current) return;
    const target = e.target;
    lastPointer.current = { x: e.clientX, y: e.clientY, target };
    if (mvShell) { noteHoveredRailItem(); setRailHovered(true); return; }
    if (target instanceof Element && target.closest('[data-sidebar-head]')) {
      if (railHoverTimer.current) clearTimeout(railHoverTimer.current);
      railHoverTimer.current = null;
      return;
    }
    if (railHoverTimer.current) return;
    railHoverTimer.current = setTimeout(() => {
      railHoverTimer.current = null;
      noteHoveredRailItem();
      setRailHovered(true);
    }, RAIL_HOVER_DELAY_MS);
  }, [mvShell, noteHoveredRailItem]);
  // The folded column and the tree floated out of it share one scrolling
  // list. Scrolled down the column, the tree opened at that same offset, which
  // in the longer tree was somewhere else: a hover now puts the hovered item
  // back under the pointer, All folders starts at the top (and the focus
  // brings the open folder into view), and folding back returns the column
  // to where it was.
  const railScrollTop = useRef<number | null>(null);
  useLayoutEffect(() => {
    const nav = navRef.current;
    if (!nav) return;
    if (hoverExpanded) {
      if (railScrollTop.current !== null) return;
      railScrollTop.current = nav.scrollTop;
      const hovered = railOpen ? null : hoveredRailItem.current;
      const item = hovered
        ? Array.from(nav.querySelectorAll<HTMLElement>('[data-rail-key]')).find((el) => el.dataset.railKey === hovered.key)
        : null;
      nav.scrollTop = item && hovered ? nav.scrollTop + item.getBoundingClientRect().top - hovered.top : 0;
      return;
    }
    if (railScrollTop.current === null) return;
    const railTop = railScrollTop.current;
    railScrollTop.current = null;
    // Unfolded meanwhile: the full list keeps its own place.
    if (!isCollapsed) return;
    nav.scrollTop = railTop;
    // A folder picked in the tree is shown in the column too.
    const current = nav.querySelector<HTMLElement>('[aria-current="page"]');
    if (!current) return;
    const view = nav.getBoundingClientRect();
    const box = current.getBoundingClientRect();
    if (box.top < view.top) nav.scrollTop += box.top - view.top;
    else if (box.bottom > view.bottom) nav.scrollTop += box.bottom - view.bottom;
  }, [hoverExpanded, railOpen, isCollapsed]);
  // Folded, the arrows, Home and End go from item to item, Enter opens.
  const moveInRail = useCallback((e: React.KeyboardEvent<HTMLElement>) => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp' && e.key !== 'Home' && e.key !== 'End') return;
    if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
    const items = Array.from(e.currentTarget.querySelectorAll<HTMLElement>('[data-testid="folder-row"] > button:not(:disabled)'));
    if (items.length === 0) return;
    const at = items.indexOf(document.activeElement as HTMLElement);
    const next = e.key === 'Home' ? 0
      : e.key === 'End' ? items.length - 1
      : at < 0 ? 0
      : e.key === 'ArrowDown' ? Math.min(at + 1, items.length - 1) : Math.max(at - 1, 0);
    e.preventDefault();
    e.stopPropagation();
    items[next].focus();
  }, []);
  const mailboxesRef = useRef(mailboxes);
  useEffect(() => { mailboxesRef.current = mailboxes; });
  useEffect(() => {
    const key = refocusAfterFold.current;
    if (!key || !isCollapsed) return;
    refocusAfterFold.current = null;
    const active = document.activeElement;
    if (active && active !== document.body) return;
    const nav = navRef.current;
    if (!nav) return;
    const items = Array.from(nav.querySelectorAll<HTMLElement>('[data-rail-key]'));
    for (let id: string | undefined = key, hops = 0; id && hops < 50; hops++) {
      const button = items.find((el) => el.dataset.railKey === id)?.querySelector<HTMLElement>(':scope > button');
      if (button) {
        button.focus();
        return;
      }
      id = mailboxesRef.current.find((m) => m.id === id)?.parentId ?? undefined;
    }
    nav.querySelector<HTMLElement>('[aria-current="page"]')?.focus();
  }, [isCollapsed]);
  const { primaryIdentity: _primaryIdentity, activeAccountId } = useAuthStore(useShallow((state) => ({ primaryIdentity: state.primaryIdentity, activeAccountId: state.activeAccountId })));
  const [expandedFolders, setExpandedFolders] = useState<Set<string>>(new Set());
  const [expandedTags, setExpandedTags] = useState<Set<string>>(new Set());
  const [showAllTags, setShowAllTags] = useState(false);
  const [moreExpanded, setMoreExpanded] = useState(false);
  const [foldersExpanded, setFoldersExpanded] = usePersistedState('sidebarFoldersExpanded', true);
  const [tagsExpanded, setTagsExpanded] = usePersistedState('sidebarTagsExpanded', true);
  const [unifiedExpanded, setUnifiedExpanded] = usePersistedState('sidebarUnifiedExpanded', true);
  const [sharedExpanded, setSharedExpanded] = usePersistedState('sidebarSharedExpanded', false);
  const [expandedSharedAccounts, setExpandedSharedAccounts] = usePersistedState('sidebarExpandedSharedAccounts', () => new Set<string>(), stringSetFormat);
  // Per-connected-account collapse state for Pro / Thunderbird-style mode.
  // Stored as the set of accountIds the user has explicitly collapsed -
  // anything not in the set is treated as expanded. Inverting the storage
  // model lets new accounts default to expanded automatically.
  const [collapsedAccountGroups, setCollapsedAccountGroups] = usePersistedState('sidebarCollapsedAccountGroups', () => new Set<string>(), stringSetFormat);
  // "Your folders" sections the user has collapsed: OWN_FOLDERS_KEY for the
  // single-account list, the accountId for each Pro account group.
  const [collapsedCustomFolders, setCollapsedCustomFolders] = usePersistedState('sidebarCollapsedCustomFolders', () => new Set<string>(), stringSetFormat);
  const emailKeywords = useSettingsStore(s => s.emailKeywords);
  const nestedTags = useSettingsStore(s => s.nestedTags);
  const tagsAboveShared = usePolicyStore(s => s.isFeatureEnabled('tagsAboveSharedEnabled'));
  // A tag picked in a group account's shared tags (see SharedAccountTags).
  const selectedKeywordAccountId = useEmailStore(s => s.selectedKeywordAccountId);
  const personalSelectedKeyword = selectedKeywordAccountId ? null : selectedKeyword;
  const isEmbedded = useIsEmbedded();
  const sidebarAccountSwitcher = useSettingsStore(s => s.sidebarAccountSwitcher);
  // Compose is in this column only when the setting puts it here; by default
  // it floats over the message list, or it heads the app rail.
  const composeHere = useSettingsStore(s => s.composePlacement === 'sidebar') && !isDrawer && !!onCompose;
  const enableUnifiedMailbox = useSettingsStore(s => s.enableUnifiedMailbox);
  const includeGroupInUnified = useSettingsStore(s => s.includeGroupInUnified);
  const showSharedMailAccounts = useSettingsStore(s => s.showSharedMailAccounts);
  const compactSharedMailboxes = useSettingsStore(s => s.compactSharedMailboxes);
  const hideUnsubscribedFolders = useSettingsStore(s => s.hideUnsubscribedFolders);
  const hiddenSharedMailAccounts = useSettingsStore(s => s.hiddenSharedMailAccounts);
  const sharedMailAccountOrder = useSettingsStore(s => s.sharedMailAccountOrder);
  // Mountain View draws its navigation icons in the text colour.
  const colorfulSidebarIcons = useSettingsStore(s => s.colorfulSidebarIcons) && !mvShell;
  const tagCounts = useEmailStore(s => s.tagCounts);
  const accounts = useAccountStore(s => s.accounts);
  const connectedAccounts = accounts.filter(a => a.isConnected);
  const activeAccountEntry = accounts.find((a) => a.id === activeAccountId);
  const accountLine = !isCollapsed && !sidebarAccountSwitcher && !mvShell && accounts.length > 1 && activeAccountEntry
    ? activeAccountEntry.email || activeAccountEntry.username
    : "";
  const hasGroupInboxes = useMemo(() => mailboxes.some(m => m.isShared), [mailboxes]);
  // Pro shell treats the unified mailbox as a core part of the multi-account
  // UI, so it ignores the user-facing `enableUnifiedMailbox` toggle. With a
  // single account we still surface unified when the user has opted into
  // merging group/shared inboxes — otherwise the counts would just duplicate
  // the one inbox.
  // Only show the section when mail-app will actually populate it: cross-account
  // needs the admin gate + user toggle (`crossAccountActive`, which already
  // implies 2+ connected accounts), otherwise a merged group inbox or one of
  // the cross views must exist. A bare "2+ accounts" left an empty header. (#843)
  const anyCrossViewEnabled = showCrossUnread || showCrossStarred || showCrossAll;
  const showUnified =
    (multiAccountMode || enableUnifiedMailbox) &&
    (crossAccountActive || (includeGroupInUnified && hasGroupInboxes) || anyCrossViewEnabled);
  const { unifiedCounts } = useEmailStore(useShallow((state) => ({ unifiedCounts: state.unifiedCounts })));
  // While the other logins are still reconnecting after a load, the unified
  // counts cover only the ones already back: say how many, so a partial total
  // is not read as the whole. Gone as soon as the restore finishes, whatever
  // became of the logins that did not make it.
  const unifiedScope = useEmailStore((s) => s.unifiedScope);
  // An "All …" row counts as its folders are set to: hidden when each is set
  // to "No counter" (#1691).
  const folderCountModes = useSettingsStore((s) => s.folderCountModes);
  const restoringAccounts = useAuthStore((s) => s.restoringAccounts);
  const unifiedProgress = useMemo(() => unifiedLoadProgress({
    crossAccountActive, restoring: restoringAccounts, scope: unifiedScope, accounts,
  }), [crossAccountActive, restoringAccounts, accounts, unifiedScope]);
  const t = useTranslations('sidebar');
  const tP2 = useTranslations('mail_p2_folders');

  // A pick in the tree "All folders" opened folds it away again. The names
  // a hover shows stay until the pointer leaves: folding them under the
  // pointer would only show them again a moment later.
  const pickedRef = useRef({ mailbox: selectedMailbox, keyword: selectedKeyword });
  useEffect(() => {
    const before = pickedRef.current;
    pickedRef.current = { mailbox: selectedMailbox, keyword: selectedKeyword };
    if (before.mailbox === selectedMailbox && before.keyword === selectedKeyword) return;
    if (railOpen) closeRailPeek();
  }, [selectedMailbox, selectedKeyword, railOpen, closeRailPeek]);
  // Opened from "All folders": the focus goes to the open folder in the tree,
  // and a press anywhere outside folds it away.
  useEffect(() => {
    if (!railOpen) return;
    const root = rootRef.current;
    const target = root?.querySelector<HTMLElement>('nav [aria-current="page"]')
      ?? root?.querySelector<HTMLElement>('nav button:not([disabled])');
    target?.focus();
  }, [railOpen]);
  useOutsidePress(railOpen, [rootRef], (e) => {
    // The scrim behind the drawer closes it on its own click: gone at the
    // press, it would let that click through to the message under it.
    if (e.target instanceof Element && e.target.closest('[data-drawer-scrim]')) return;
    // A folder's menu is open: the press closes the menu, not the drawer.
    if (menuOpenRef.current) return;
    closeRailPeek();
  }, { event: 'pointerdown', capture: true });

  useEffect(() => {
    const stored = localStorage.getItem('expandedMailboxes');
    if (stored) {
      try {
        const parsed = JSON.parse(stored);
        setExpandedFolders(new Set(parsed));
      } catch (e) {
        debug.error('Failed to parse expanded mailboxes:', e);
      }
    } else {
      const tree = buildMailboxTree(mailboxes);
      const collectExpandable = (nodes: MailboxNode[]): string[] => {
        const ids: string[] = [];
        for (const node of nodes) {
          if (node.children.length > 0) {
            ids.push(node.id);
            ids.push(...collectExpandable(node.children));
          }
        }
        return ids;
      };
      // Large imports should first show their top-level folders; saved
      // expansion choices above still take precedence.
      setExpandedFolders(new Set(mailboxes.length <= MAX_AUTO_EXPANDED_MAILBOXES ? collectExpandable(tree) : []));
    }
  }, [mailboxes]);

  const handleToggleExpand = (mailboxId: string) => {
    setExpandedFolders((prev) => {
      const next = new Set(prev);
      if (next.has(mailboxId)) {
        next.delete(mailboxId);
      } else {
        next.add(mailboxId);
      }
      try {
        localStorage.setItem('expandedMailboxes', JSON.stringify(Array.from(next)));
      } catch { /* storage full or unavailable */ }
      return next;
    });
  };

  useEffect(() => {
    const stored = localStorage.getItem('expandedTags');
    if (stored) {
      try {
        const parsed = JSON.parse(stored);
        setExpandedTags(new Set(parsed));
      } catch (e) {
        debug.error('Failed to parse expanded tags:', e);
      }
    } else {
      setExpandedTags(
        new Set(emailKeywords.filter((kw) => hasChildKeywords(kw.id, emailKeywords)).map((kw) => kw.id))
      );
    }
  }, [emailKeywords]);

  const handleToggleTagExpand = (keywordId: string) => {
    setExpandedTags((prev) => {
      const next = new Set(prev);
      if (next.has(keywordId)) {
        next.delete(keywordId);
      } else {
        next.add(keywordId);
      }
      try {
        localStorage.setItem('expandedTags', JSON.stringify(Array.from(next)));
      } catch { /* storage full or unavailable */ }
      return next;
    });
  };

  // When the app renders its own virtual "Scheduled" folder (for delayed
  // sends, driven by EmailSubmission), hide the server-provided scheduled
  // mailbox (e.g. Stalwart's auto-created Scheduled folder, role === 'scheduled')
  // so it does not appear twice. (#495)
  const isServerScheduledNode = (n: MailboxNode) => showScheduledMailbox && n.role === 'scheduled';

  // Kept while the folders are the same: the folder rows are memoised on their nodes.
  const mailboxTree = useMemo(() => buildMailboxTree(mailboxes), [mailboxes]);
  const ownFolders = mailboxTree.filter(n => !n.id.startsWith('shared-account-') && !isServerScheduledNode(n));
  const ownTree = hideUnsubscribedFolders ? withoutUnsubscribed(ownFolders) : ownFolders;
  const hiddenSharedIds = hiddenSharedMailIds(hiddenSharedMailAccounts, activeAccountId);
  // In the login's saved order, hidden ones included so that one hidden and
  // shown again comes back to its place.
  const allSharedAccounts = sortSharedMailAccounts(
    mailboxTree.filter(n => n.id.startsWith('shared-account-')),
    sharedMailOrderIds(sharedMailAccountOrder, activeAccountId),
  );
  const sharedAccounts = allSharedAccounts.filter(n =>
    isSharedMailAccountVisible(n.accountId, showSharedMailAccounts, hiddenSharedIds));

  // Favourite folders of the active login, own and shared, at any depth
  // (#1965). One whose folder is gone stays stored but isn't listed.
  const favoriteFolders = useSettingsStore(s => s.favoriteFolders);
  const nodesById = useMemo(() => {
    const byId = new Map<string, MailboxNode>();
    const walk = (nodes: MailboxNode[]) => nodes.forEach((n) => { byId.set(n.id, n); walk(n.children); });
    walk(mailboxTree);
    return byId;
  }, [mailboxTree]);
  const favoriteNodes = favoriteFolderIds(favoriteFolders, activeAccountId)
    .flatMap((id) => {
      const node = nodesById.get(id);
      return node && !node.id.startsWith('shared-') ? [node] : [];
    });
  const favoritesShown = favoriteNodes.length > 0;
  const favoritesHeadingId = useId();

  // Mountain View's navigation is one flat list of the few places mail
  // actually goes, with everything else - the folders you made, the shared
  // ones, the labels - behind a single "More". The "Folders" and "Tags"
  // headings say the same thing the icons already do, so the first heading
  // goes and the rest move below the expander. The collapsed rail is left as
  // it is: it shows icons only, and hiding half of them behind a word would
  // leave a control with no room to put it.
  const mvFlat = mvShell && !isCollapsed;
  // Under the collapsible unified section the folders need a heading of their
  // own; without one they read as part of that section, and collapsing it
  // seemed to leave half of it behind (#1470).
  const unifiedSectionShown = showUnified || anyCrossViewEnabled;
  const mvFoldersHeadless = mvFlat && !unifiedSectionShown && !favoritesShown;
  const isPrimaryFolder = (node: MailboxNode) =>
    node.role === 'inbox' || node.role === 'sent' || node.role === 'drafts';
  // Everywhere else the folders the user made sit in a "Your folders" section
  // of their own below the system folders (#1205). Folders nested under a
  // system folder stay with their parent. With no folders of your own there is
  // no section, so the list looks as it always did.
  const primaryTree = mvFlat ? ownTree.filter(isPrimaryFolder) : ownTree.filter(isSystemFolder);
  const customTree = mvFlat ? [] : ownTree.filter((node) => !isSystemFolder(node));
  const secondaryTree = mvFlat ? ownTree.filter((node) => !isPrimaryFolder(node)) : [];
  // Of those, the system folders (archive, spam, trash...) go behind "More",
  // and the folders the user made are listed with the tags under "Labels",
  // which is what they are to someone coming from Gmail.
  const moreTree = secondaryTree.filter((node) => !!node.role);
  const labelTree = secondaryTree.filter((node) => !node.role);
  // Everything under "More" is hidden together, so one flag covers the extra
  // folders, the shared accounts and the labels.
  const showSecondary = !mvFlat || moreExpanded;

  // With nesting off every tag is its own root, so the same rows render through
  // one path whether or not the ids describe a hierarchy.
  // Kept while the tags are the same: the tag rows are memoised on their nodes.
  const tagTree: KeywordNode[] = useMemo(() => (nestedTags
    ? buildKeywordTree(emailKeywords)
    : emailKeywords.map((kw) => ({ ...kw, children: [], depth: 0 }))), [nestedTags, emailKeywords]);

  // Counts arrive from a separate JMAP round trip, one batch per group of tags;
  // a tag with no count yet is treated as visible rather than blanking it and
  // filling it back in. A tag the server answered for with zero unread hides,
  // which is the point of the setting.
  const isTagVisible = (node: KeywordNode) => {
    if (showAllTags || node.id === personalSelectedKeyword) return true;
    const visibility = getKeywordVisibility(node);
    if (visibility === 'hide') return false;
    if (visibility === 'unread') {
      const count = tagCounts[node.id];
      return !count || count.unread > 0;
    }
    return true;
  };
  const visibleTagTree = filterKeywordTree(tagTree, isTagVisible);
  const hiddenTagCount = emailKeywords.length - countKeywordNodes(visibleTagTree);

  // Multi-account mode (Pro shell): render every connected account as its
  // own collapsible group. The active account's tree comes from the
  // `mailboxes` prop (which is the live email-store value); other accounts
  // come from the per-account cache populated by useProMultiAccountMailboxes.
  const useMultiAccount = multiAccountMode && connectedAccounts.length > 1;
  const accountGroups = useMultiAccount
    ? connectedAccounts.map((account) => {
        const isActive = account.id === activeAccountId;
        const accountMailboxList = isActive
          ? mailboxes
          : (accountMailboxes?.[account.id] ?? []);
        const folders = buildMailboxTree(accountMailboxList).filter(
          (n) => !n.id.startsWith('shared-account-') && !(isActive && isServerScheduledNode(n))
        );
        const tree = hideUnsubscribedFolders ? withoutUnsubscribed(folders) : folders;
        // The active login's shared mailboxes are in `mailboxes`; the others'
        // are kept beside their own folders (#1486).
        const hiddenIds = hiddenSharedMailIds(hiddenSharedMailAccounts, account.id);
        const shared = isActive
          ? sharedAccounts
          : sortSharedMailAccounts(
            buildMailboxTree(accountSharedMailboxes?.[account.id] ?? []).filter((n) =>
              n.id.startsWith('shared-account-')
              && isSharedMailAccountVisible(n.accountId, showSharedMailAccounts, hiddenIds)),
            sharedMailOrderIds(sharedMailAccountOrder, account.id),
          );
        return { account, isActive, tree, shared };
      })
    : [];

  // Scheduled row. Without an account it is the combined view (the user's own
  // tree); with one it scopes the list to that shared account's scheduled mail,
  // which lives in the shared JMAP account rather than the primary one (#874).
  const renderScheduledRow = (key: string, account?: { accountId?: string; depth?: number }) => {
    if (!showScheduledMailbox) return null;
    const accountId = account?.accountId;
    const mailboxId = accountId ? scopedScheduledMailboxId(accountId) : SCHEDULED_MAILBOX_ID;
    const count = accountId
      ? (scheduledTotalByAccount?.[accountId] ?? 0)
      : scheduledTotal;
    // selectedMailbox is always the plain virtual id, so the *scope* decides
    // which of these rows is the active one.
    const isScheduledSelected = selectedMailbox === SCHEDULED_MAILBOX_ID
      && (scheduledAccountScope ?? null) === (accountId ?? null);
    return (
      <SidebarRow
        key={key}
        icon={<CalendarClock className={cn("w-4 h-4 flex-shrink-0", mvShell ? "text-foreground/80" : ROLE_ICON_COLOR.scheduled)} />}
        label={t('scheduled')}
        depth={account?.depth ?? 0}
        isSelected={!selectedKeyword && isScheduledSelected}
        total={count}
        onClick={() => onMailboxSelect?.(mailboxId)}
        isCollapsed={isCollapsed}
        testRole="scheduled"
        testName="scheduled"
        testMailboxId={mailboxId}
        reserveMenuSpace
      />
    );
  };

  // The "Your folders" section: the user's own top-level folders, under a
  // heading of their own that collapses and offers to make a new one.
  const renderCustomFolders = (
    key: string,
    tree: MailboxNode[],
    {
      sub = false,
      selected,
      onSelect,
      active = true,
      dragAccountId,
    }: {
      sub?: boolean;
      selected: string;
      onSelect?: (mailboxId: string) => void;
      active?: boolean;
      dragAccountId?: string | null;
    },
  ) => {
    if (tree.length === 0) return null;
    const expanded = !collapsedCustomFolders.has(key);
    return (
      // A Pro account group already carries the folders menu for the whole group.
      <div data-testid="section-your-folders" onContextMenu={active && !sub ? handleFoldersHeaderContextMenu : undefined}>
        <SidebarSectionHeader
          label={t("your_folders")}
          expanded={expanded}
          onToggle={() => toggleCustomFolders(key)}
          onDragHoverOpen={() => toggleCustomFolders(key)}
          onAdd={active && onCreateFolder ? () => onCreateFolder() : undefined}
          addTitle={t("create_folder")}
          isCollapsed={isCollapsed}
          sub={sub}
          testId={`section-your-folders-header-${key}`}
        />
        {((expanded && !isCollapsed) || isCollapsed) && (
          <MailboxTreeRows
            nodes={tree}
            selectedMailbox={selected}
            expandedFolders={expandedFolders}
            onMailboxSelect={onSelect}
            onToggleExpand={treeHandlers.onToggleExpand}
            isCollapsed={isCollapsed}
            colorful={colorfulSidebarIcons}
            onContextMenu={active ? treeHandlers.onMailboxContextMenu : undefined}
            dragAccountId={dragAccountId}
            initials={tree.length > 1}
          />
        )}
      </div>
    );
  };

  // The Shared section: the group and delegated mailboxes a login can reach.
  // With several logins in the Pro sidebar each one gets its own, inside its
  // group (#1486). Only the active login's has menus, its Scheduled rows
  // and its shared tags, as with the folders of the other logins.
  const renderSharedSection = (
    accounts: MailboxNode[],
    {
      sub = false,
      expanded,
      onToggle,
      selected,
      onSelect,
      active = true,
    }: {
      sub?: boolean;
      expanded: boolean;
      onToggle: () => void;
      selected: string;
      onSelect?: (mailboxId: string) => void;
      active?: boolean;
    },
  ) => {
    if (accounts.length === 0) return null;
    // Only the active login's own section, unfolded, with something to swap.
    const reorderable = active && !isCollapsed && accounts.length > 1;
    const reorderIds = accounts.map((account) => sharedAccountMenuId(account.accountId));
    return (
      <div data-testid={sub ? "section-shared-in-account" : undefined}>
        <SidebarSectionHeader
          label={t("shared")}
          expanded={expanded}
          onToggle={onToggle}
          onDragHoverOpen={onToggle}
          isCollapsed={isCollapsed}
          sub={sub}
          testId="section-shared"
        />
        {((expanded && !isCollapsed) || isCollapsed) && (
          <>
            {accounts.map((sharedAccount, index) => {
              const menuAccountId = sharedAccountMenuId(sharedAccount.accountId);
              // Where the account gets the app's own Scheduled row, its server
              // Scheduled folder is left out, as in the user's own folders. A
              // compact row shows the app's one only while sends are pending. (#495)
              const goesCompact = compactSharedMailboxes && sharedAccount.children.some((child) => child.role === 'inbox');
              const showsOwnScheduled = active && !!menuAccountId
                && (!goesCompact || (scheduledTotalByAccount?.[menuAccountId] ?? 0) > 0);
              const account = showsOwnScheduled && sharedAccount.children.some(isServerScheduledNode)
                ? { ...sharedAccount, children: sharedAccount.children.filter((child) => !isServerScheduledNode(child)) }
                : sharedAccount;
              const accountExpanded = expandedSharedAccounts.has(account.id);
              const compact = compactSharedMailboxes ? compactSharedMailbox(account) : null;
              const reorderId = reorderable ? menuAccountId : undefined;
              const dropTarget = reorderId ? sharedAccountDropTarget(reorderId, index, reorderIds) : undefined;
              if (compact) {
                // A row without folders below it has no chevron, so what
                // else hangs below it (Scheduled, tags) stays shown.
                const compactExpanded = !isCollapsed
                  && (expandedFolders.has(compact.id) || compact.children.length === 0);
                const scheduledCount = active && menuAccountId ? (scheduledTotalByAccount?.[menuAccountId] ?? 0) : 0;
                const scheduledRow = () => scheduledCount > 0
                  && renderScheduledRow(`${account.id}-scheduled`, { accountId: menuAccountId, depth: 1 });
                // Scheduled goes after Drafts, as under a header row; with
                // Drafts left out (empty), after the other folders.
                const hasDrafts = compact.children.some((child) => child.role === 'drafts');
                // "Mark subfolders read" covers the inbox's own subfolders
                // only, not the account's folders listed below the row.
                const inboxHasSubfolders = (account.children.find((child) => child.id === compact.id)?.children.length ?? 0) > 0;
                return (
                  <div key={account.id} data-testid="compact-shared-mailbox" {...dropTarget?.handlers} className={dropTarget?.className}>
                    <MailboxTreeRows
                      nodes={[compact]}
                      sharedAccountName={account.name}
                      selectedMailbox={selected}
                      expandedFolders={expandedFolders}
                      onMailboxSelect={onSelect}
                      onToggleExpand={treeHandlers.onToggleExpand}
                      isCollapsed={isCollapsed}
                      colorful={colorfulSidebarIcons}
                      onContextMenu={active ? (e, node) => handleCompactSharedContextMenu(e, node, compact.id, menuAccountId, inboxHasSubfolders) : undefined}
                      pickOnly={!active}
                      renderAfterChild={(child) => child.role === 'drafts' && scheduledRow()}
                      onRowDragStart={reorderId ? (e) => startSharedAccountDrag(e, reorderId) : undefined}
                      onRowDragEnd={reorderId ? endSharedAccountDrag : undefined}
                    />
                    {compactExpanded && !hasDrafts && scheduledRow()}
                    {active && compactExpanded && menuAccountId && activeAccountId && (
                      <SharedAccountTags
                        loginId={activeAccountId}
                        accountId={menuAccountId}
                        selectedKeyword={selectedKeywordAccountId === menuAccountId ? selectedKeyword : null}
                        expandedTags={expandedTags}
                        onTagSelect={onTagSelect}
                        onToggleExpand={treeHandlers.onToggleTagExpand}
                        colorful={colorfulSidebarIcons}
                      />
                    )}
                  </div>
                );
              }
              if (isCollapsed) {
                // Folded, a shared account is one item: its inbox opens, or
                // without one the drawer with the account unfolded. It was
                // left out, and only its heading's rule stayed behind.
                const inbox = account.children.find((child) => child.role === 'inbox');
                const selectedHere = !!selected && subtreeHas(account, selected);
                return (
                  <SidebarRow
                    key={account.id}
                    icon={<User className={getIconClass(selectedHere, false, false)} />}
                    label={account.name}
                    isSelected={selectedHere}
                    unread={subtreeUnread(account)}
                    onClick={() => {
                      if (inbox) { onSelect?.(inbox.id); return; }
                      if (!expanded) onToggle();
                      if (!accountExpanded) toggleSharedAccount(account.id);
                      setRailOpen(true);
                    }}
                    isCollapsed
                    testShared
                    railKey={account.id}
                  />
                );
              }
              return (
                <div key={account.id} {...dropTarget?.handlers} className={dropTarget?.className}>
                  <SidebarSectionHeader
                    label={account.name}
                    expanded={accountExpanded}
                    onToggle={() => toggleSharedAccount(account.id)}
                    onDragHoverOpen={() => toggleSharedAccount(account.id)}
                    isCollapsed={isCollapsed}
                    sub
                    icon={<User className="w-3.5 h-3.5 text-muted-foreground" />}
                    testId="section-shared-account"
                    railKey={account.id}
                    onContextMenu={active && menuAccountId
                      ? (e) => handleSharedAccountContextMenu(e, menuAccountId)
                      : undefined}
                    dragProps={reorderId ? {
                      draggable: true,
                      onDragStart: (e) => startSharedAccountDrag(e, reorderId),
                      onDragEnd: endSharedAccountDrag,
                    } : undefined}
                  />
                  {accountExpanded && !isCollapsed && (
                    <>
                      <MailboxTreeRows
                        nodes={account.children}
                        selectedMailbox={selected}
                        expandedFolders={expandedFolders}
                        onMailboxSelect={onSelect}
                        onToggleExpand={treeHandlers.onToggleExpand}
                        isCollapsed={isCollapsed}
                        colorful={colorfulSidebarIcons}
                        onContextMenu={active ? treeHandlers.onMailboxContextMenu : undefined}
                        pickOnly={!active}
                        renderAfterNode={(child) => <>
                          {active && child.role === 'drafts' && menuAccountId
                            && renderScheduledRow(`${account.id}-scheduled`, { accountId: menuAccountId })}
                        </>}
                      />
                      {active && menuAccountId && !account.children.some((child) => child.role === 'drafts')
                        && renderScheduledRow(`${account.id}-scheduled`, { accountId: menuAccountId })}
                      {active && menuAccountId && activeAccountId && (
                        <SharedAccountTags
                          loginId={activeAccountId}
                          accountId={menuAccountId}
                          selectedKeyword={selectedKeywordAccountId === menuAccountId ? selectedKeyword : null}
                          expandedTags={expandedTags}
                          onTagSelect={onTagSelect}
                          onToggleExpand={treeHandlers.onToggleTagExpand}
                          colorful={colorfulSidebarIcons}
                        />
                      )}
                    </>
                  )}
                </div>
              );
            })}
          </>
        )}
      </div>
    );
  };

  // The Tags section. It follows the shared mailboxes unless the admin policy
  // lists it above them, so a long list of shared mailboxes does not push the
  // tags out of sight.
  const renderTags = () => {
    if (!(showSecondary || mvFlat) || emailKeywords.length === 0) return null;
    return (
      <div data-tour="keyword-tags">
        {/* Under Mountain View the tags continue the "Labels" list. */}
        {!mvFlat && (
          <SidebarSectionHeader
            label={t("tags")}
            expanded={tagsExpanded}
            onToggle={toggleTags}
            onSettings={openKeywordSettings}
            settingsTitle={t('settings')}
            isCollapsed={isCollapsed}
          />
        )}
        {((tagsExpanded && !isCollapsed) || isCollapsed || mvFlat) && (
          <>
            {visibleTagTree.map((node) => (
              <TagItem
                key={node.id}
                node={node}
                selectedKeyword={personalSelectedKeyword}
                expandedTags={expandedTags}
                isCollapsed={isCollapsed}
                onTagSelect={onTagSelect}
                onToggleExpand={treeHandlers.onToggleTagExpand}
                tagCounts={tagCounts}
                colorful={colorfulSidebarIcons}
              />
            ))}
            {(hiddenTagCount > 0 || showAllTags) && (
              <ShowAllTagsRow
                hiddenCount={hiddenTagCount}
                showAll={showAllTags}
                onToggle={() => setShowAllTags((prev) => !prev)}
                isCollapsed={isCollapsed}
              />
            )}
          </>
        )}
      </div>
    );
  };

  const getUnifiedIcon = (role: UnifiedMailboxRole) => standardRoleIcon(role) ?? Folder;

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      // Don't hijack Arrow keys while the user is typing. This is a global
      // window listener, so without this guard typing in a new email (the
      // contentEditable composer, the subject field, search, etc.) toggled the
      // selected mailbox's subfolders open/closed on ArrowLeft/ArrowRight.
      // composedPath-based so it also sees the QuotedHtml shadow island (#654).
      if (isAppShortcutBlocked(e)) return;
      // Only in the folder list: elsewhere the arrows belong to the message
      // list, the reading pane or whatever has the focus.
      if (!isEventInside(e, "[data-folder-nav]")) return;
      if (!selectedMailbox || isCollapsed) return;

      const findNode = (nodes: MailboxNode[]): MailboxNode | null => {
        for (const node of nodes) {
          if (node.id === selectedMailbox) return node;
          const found = findNode(node.children);
          if (found) return found;
        }
        return null;
      };

      const selectedNode = findNode(mailboxTree);
      if (!selectedNode) return;

      if (e.key === 'ArrowRight' && selectedNode.children.length > 0) {
        if (!expandedFolders.has(selectedMailbox)) {
          handleToggleExpand(selectedMailbox);
        }
      } else if (e.key === 'ArrowLeft' && selectedNode.children.length > 0) {
        if (expandedFolders.has(selectedMailbox)) {
          handleToggleExpand(selectedMailbox);
        }
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [selectedMailbox, isCollapsed, expandedFolders, mailboxTree]);

  const toggleUnified = () => {
    setUnifiedExpanded((prev) => !prev);
  };
  const toggleFolders = () => {
    setFoldersExpanded((prev) => !prev);
  };
  const toggleTags = () => {
    setTagsExpanded((prev) => !prev);
  };
  const toggleShared = () => {
    setSharedExpanded((prev) => !prev);
  };
  const toggleSharedAccount = (id: string) => {
    setExpandedSharedAccounts((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  };
  const toggleAccountGroup = (id: string) => {
    setCollapsedAccountGroups((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  };
  const toggleCustomFolders = (key: string) => {
    setCollapsedCustomFolders((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key); else next.add(key);
      return next;
    });
  };

  // The tab now travels in the URL (#733) rather than through sessionStorage,
  // so a gear click is a link the user can also bookmark or share. It still
  // steers only this one open - the persisted default is written on tab click.
  const openFolderSettings = () => { router.push(buildSettingsPath('organize', 'folders')); };
  const openKeywordSettings = () => { router.push(buildSettingsPath('organize', 'tags')); };

  const handleMailboxContextMenu = (e: React.MouseEvent, node: MailboxNode) => {
    const mailbox = mailboxes.find(mb => mb.id === node.id);
    if (!mailbox) return;
    openMailboxContextMenu(e, { kind: "mailbox", mailbox, hasChildren: node.children.length > 0 });
  };

  const handleFoldersHeaderContextMenu = (e: React.MouseEvent) => {
    openMailboxContextMenu(e, { kind: "folders-section" });
  };

  const handleUnifiedMailboxContextMenu = (e: React.MouseEvent, count: UnifiedMailboxCounts) => {
    openMailboxContextMenu(e, {
      kind: "unified-mailbox",
      role: count.role,
      label: t(`unified_${count.role}`),
      totalEmails: count.totalEmails,
    });
  };

  // `buildMailboxTree()` groups shared mailboxes that carry no accountId under
  // the placeholder id "unknown" (lib/utils.ts). Such a node cannot be a valid
  // JMAP mutation target, so it gets no folder-creation menu at all rather than
  // a menu that would create the folder in a non-existent account.
  const sharedAccountMenuId = (accountId?: string) =>
    accountId && accountId !== "unknown" ? accountId : undefined;

  const handleSharedAccountContextMenu = (e: React.MouseEvent, accountId: string) => {
    openMailboxContextMenu(e, { kind: "folders-section", accountId });
  };

  // A compact shared mailbox's row is its inbox and stands for the account, so
  // its menu is the inbox's plus what the account's header row offered.
  const handleCompactSharedContextMenu = (
    e: React.MouseEvent,
    node: MailboxNode,
    inboxId: string,
    accountId: string | undefined,
    inboxHasSubfolders: boolean,
  ) => {
    const mailbox = mailboxes.find(mb => mb.id === node.id);
    if (!mailbox) return;
    const isRow = node.id === inboxId;
    openMailboxContextMenu(e, {
      kind: "mailbox",
      mailbox,
      hasChildren: isRow ? inboxHasSubfolders : node.children.length > 0,
      sharedAccountId: isRow ? accountId : undefined,
    });
  };

  // Unsubscribes, so the folder leaves the sidebar here and in other apps that
  // show only subscribed folders (#1398).
  const hideFolder = hideUnsubscribedFolders
    ? (mailboxId: string) => {
        const client = useAuthStore.getState().client;
        if (!client) return;
        useEmailStore.getState().setMailboxSubscribed(client, mailboxId, false)
          .then(() => toast.info(t("folder_hidden")))
          .catch(() => toast.error(t("folder_hide_failed")));
      }
    : undefined;

  const hideSharedAccount = activeAccountId
    ? (accountId: string) => {
        const { hiddenSharedMailAccounts: hidden, updateSetting } = useSettingsStore.getState();
        updateSetting('hiddenSharedMailAccounts', setSharedMailAccountHidden(hidden, activeAccountId, accountId, true));
        toast.info(t("shared_account_hidden"));
      }
    : undefined;

  // Reordering the active login's shared accounts: dragging one onto another
  // in its Shared section, or Move up / Move down in its menu. The order
  // covers the hidden ones too, so they keep their place.
  const moveSharedAccount = (draggedId: string, targetId: string) => {
    if (!activeAccountId) return;
    const { sharedMailAccountOrder: order, updateSetting } = useSettingsStore.getState();
    const currentIds = allSharedAccounts.flatMap((n) => sharedAccountMenuId(n.accountId) ?? []);
    const next = moveSharedMailAccount(order, activeAccountId, currentIds, draggedId, targetId);
    if (next !== order) updateSetting('sharedMailAccountOrder', next);
  };
  const visibleSharedIds = sharedAccounts.flatMap((n) => sharedAccountMenuId(n.accountId) ?? []);
  const sharedNeighbour = (accountId: string, direction: 'up' | 'down') => {
    const index = visibleSharedIds.indexOf(accountId);
    return index < 0 ? undefined : visibleSharedIds[index + (direction === 'up' ? -1 : 1)];
  };
  const sharedAccountOrder = {
    canMove: (accountId: string, direction: 'up' | 'down') => !!sharedNeighbour(accountId, direction),
    move: (accountId: string, direction: 'up' | 'down') => {
      const other = sharedNeighbour(accountId, direction);
      if (other) moveSharedAccount(accountId, other);
    },
  };

  const favoriteNeighbour = (mailboxId: string, direction: 'up' | 'down') => {
    const index = favoriteNodes.findIndex((n) => n.id === mailboxId);
    return index < 0 ? undefined : favoriteNodes[index + (direction === 'up' ? -1 : 1)]?.id;
  };
  const favoriteActions = activeAccountId ? {
    has: (mailboxId: string) => favoriteFolderIds(favoriteFolders, activeAccountId).includes(mailboxId),
    toggle: (mailboxId: string) => {
      const { favoriteFolders: current, updateSetting } = useSettingsStore.getState();
      updateSetting('favoriteFolders', toggleFavoriteFolder(current, activeAccountId, mailboxId));
    },
    canMove: (mailboxId: string, direction: 'up' | 'down') => !!favoriteNeighbour(mailboxId, direction),
    move: (mailboxId: string, direction: 'up' | 'down') => {
      const other = favoriteNeighbour(mailboxId, direction);
      if (!other) return;
      const { favoriteFolders: current, updateSetting } = useSettingsStore.getState();
      updateSetting('favoriteFolders', swapFavoriteFolders(current, activeAccountId, mailboxId, other));
    },
  } : undefined;
  const handleFavoriteContextMenu = (e: React.MouseEvent, node: MailboxNode) => {
    const mailbox = mailboxes.find(mb => mb.id === node.id);
    if (!mailbox) return;
    openMailboxContextMenu(e, { kind: "mailbox", mailbox, hasChildren: node.children.length > 0, favorite: true });
  };
  const favoriteLabel = (node: MailboxNode) => {
    const name = localizeMailboxName(node.role, node.name, (k) => t(`mailboxes.${k}`));
    return node.isShared && node.accountName ? `${name} · ${node.accountName}` : name;
  };

  const [sharedDragId, setSharedDragId] = useState<string | null>(null);
  const [sharedDragOverId, setSharedDragOverId] = useState<string | null>(null);
  const endSharedAccountDrag = () => { setSharedDragId(null); setSharedDragOverId(null); };
  const startSharedAccountDrag = (e: React.DragEvent, accountId: string) => {
    e.dataTransfer.setData(SHARED_ACCOUNT_DRAG_MIME, accountId);
    // The compact row is also a folder-to-tab drag source ('copy').
    e.dataTransfer.effectAllowed = 'copyMove';
    setSharedDragId(accountId);
  };
  const carriesSharedAccount = (e: React.DragEvent) =>
    Array.from(e.dataTransfer?.types ?? []).includes(SHARED_ACCOUNT_DRAG_MIME);
  // The line goes on the side the account lands on: above when it moves up,
  // below when it moves down.
  const sharedAccountDropTarget = (accountId: string, index: number, ids: (string | undefined)[]) => {
    const fromIndex = sharedDragId ? ids.indexOf(sharedDragId) : -1;
    const over = sharedDragOverId === accountId && fromIndex >= 0 && sharedDragId !== accountId;
    return {
      className: cn(
        sharedDragId === accountId && "opacity-50",
        over && (fromIndex < index ? "border-b-2 border-primary" : "border-t-2 border-primary"),
      ) || undefined,
      handlers: {
        onDragOver: (e: React.DragEvent) => {
          if (!carriesSharedAccount(e) || !sharedDragId || !ids.includes(sharedDragId)) return;
          e.preventDefault();
          e.dataTransfer.dropEffect = 'move';
          if (sharedDragOverId !== accountId) setSharedDragOverId(accountId);
        },
        onDragLeave: (e: React.DragEvent) => {
          if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
          if (sharedDragOverId === accountId) setSharedDragOverId(null);
        },
        onDrop: (e: React.DragEvent) => {
          if (!carriesSharedAccount(e)) return;
          e.preventDefault();
          const draggedId = e.dataTransfer.getData(SHARED_ACCOUNT_DRAG_MIME);
          if (draggedId && draggedId !== accountId && ids.includes(draggedId)) moveSharedAccount(draggedId, accountId);
          endSharedAccountDrag();
        },
      },
    };
  };

  // Muting only takes effect through the server's emailPush filter, so the
  // menu offers it only where that exists, like the "Inbox only" setting.
  const authClient = useAuthStore((s) => s.client);
  const notificationMutes = useSettingsStore((s) => s.notificationMutes);
  const notificationActions = useMemo<MailboxNotificationActions | undefined>(() => {
    if (!authClient || !serverSupportsEmailPush(authClient)) return undefined;
    const accountOf = (accountId?: string) => accountId || authClient.getAccountId();
    const mailboxRef = (mailbox: Mailbox) => [accountOf(mailbox.accountId), mailbox.originalId || mailbox.id] as const;
    const save = (next: NotificationMutes) => useSettingsStore.getState().updateSetting('notificationMutes', next);
    return {
      isMailboxMuted: (mailbox) => isMailboxMuted(notificationMutes, ...mailboxRef(mailbox)),
      isAccountMuted: (accountId) => isAccountMuted(notificationMutes, accountOf(accountId)),
      hasFolderSettings: (accountId) => {
        const { muted, unmuted } = mailboxOverridesForAccount(notificationMutes, accountOf(accountId));
        return muted.length + unmuted.length > 0;
      },
      setMailboxMuted: (mailbox, muted) => save(setMailboxMuted(notificationMutes, ...mailboxRef(mailbox), muted)),
      setAccountMuted: (accountId, muted) => save(setAccountMuted(notificationMutes, accountOf(accountId), muted)),
      resetFolderSettings: (accountId) => save(resetMailboxMutes(notificationMutes, accountOf(accountId))),
    };
  }, [authClient, notificationMutes]);

  // The folder and tag rows are memoised (MailboxTreeItem, TagItem): they get
  // handlers that keep their identity.
  const treeHandlers = useStableHandlers({
    onToggleExpand: handleToggleExpand,
    onToggleTagExpand: handleToggleTagExpand,
    onMailboxContextMenu: handleMailboxContextMenu,
  });

  return (
    <div
      ref={rootRef}
      // The peek of the collapsed rail; not with hover opening turned off.
      onMouseEnter={sidebarCollapsed && !isDrawer ? armRailHover : undefined}
      onMouseMove={sidebarCollapsed && !isDrawer && !mvShell && !railHovered ? armRailHover : undefined}
      onMouseLeave={sidebarCollapsed && !isDrawer ? () => {
        if (railHoverTimer.current) clearTimeout(railHoverTimer.current);
        railHoverTimer.current = null;
        if (!railFocused) railLabelsDismissed.current = false;
        // On the way into its open menu or a submenu: it stays.
        if (menuOpenRef.current) return;
        if (mvShell) { setRailHovered(false); return; }
        // The names: after a short grace, so a pointer that slips past the
        // column's edge and comes straight back doesn't fold them.
        if (railLeaveTimer.current) clearTimeout(railLeaveTimer.current);
        railLeaveTimer.current = setTimeout(() => {
          railLeaveTimer.current = null;
          if (!menuOpenRef.current) setRailHovered(false);
        }, RAIL_LEAVE_GRACE_MS);
      } : undefined}
      // The keyboard in the folded column shows the names as a hover does;
      // a click's focus doesn't (the pointer is there already).
      onFocus={isCollapsed && !mvShell ? (e) => {
        if (railLabelsDismissed.current || !(e.target instanceof HTMLElement)) return;
        if (!e.target.closest('[data-folder-nav]')) return;
        let keyboard = false;
        try { keyboard = e.target.matches(':focus-visible'); } catch { /* an engine without the selector */ }
        if (keyboard) setRailFocused(true);
      } : undefined}
      onKeyDown={railOpen || railHovered || railFocused ? (e) => {
        // Opened from All folders, the drawer keeps the focus until it closes.
        if (e.key === 'Tab' && railOpen && !mvShell) {
          trapTab(e, rootRef.current);
          return;
        }
        if (e.key !== 'Escape' || e.defaultPrevented) return;
        e.preventDefault();
        if (railLabels) {
          // Only the names go; the focus stays on its item.
          railLabelsDismissed.current = true;
          closeRailPeek();
          return;
        }
        const hadFocus = rootRef.current?.contains(document.activeElement);
        closeRailPeek();
        if (hadFocus) requestAnimationFrame(() => allFoldersRef.current?.focus());
      } : undefined}
      onBlur={railOpen || (isCollapsed && !mvShell) ? (e) => {
        const next = e.relatedTarget as Node | null;
        // Into a folder's menu, which sits outside in a portal: it stays.
        if (next && e.currentTarget.contains(next)) return;
        if (menuOpenRef.current) return;
        if (railOpen) {
          if (next) closeRailPeek();
          return;
        }
        setRailFocused(false);
        if (!railHovered) railLabelsDismissed.current = false;
      } : undefined}
      data-folder-rail-labels={railLabels ? "" : undefined}
      data-mv-rail-peek={hoverExpanded && mvShell ? "" : undefined}
      data-folder-peek={isFolderDrawer ? "" : undefined}
      data-folder-drawer={isFolderDrawer ? "" : undefined}
      data-window-drawer={isFolderDrawer && !isEmbedded ? "" : undefined}
      className={cn(
        "relative flex flex-col h-full border-e transition-all duration-300 overflow-hidden",
        // Mountain View's navigation sits on the canvas, with no rule between
        // it and the content card.
        mvShell ? "bg-[var(--mv-canvas)] border-transparent" : "bg-secondary border-border",
        "max-desk:w-full",
        // Mountain View's collapsed column is 72px (--mv-rail-w), wide enough
        // for its round compose button; the default layout's rail is 48px.
        railLabels ? "desk:w-64" : isCollapsed && !mvShell ? "desk:w-12" : isFolderDrawer ? "desk:w-72" : "desk:w-full",
        // The names shown: over the list from the column's own start edge,
        // so the app rail beside it and the list under it don't move.
        railLabels && "desk:absolute desk:inset-y-0 desk:start-0 desk:z-40 desk:shadow-xl",
        railSnap && "transition-none",
        // Floats out of the rail's own column rather than widening it, so the
        // message list underneath never moves while the pointer passes over.
        // Width comes from --mv-rail-peek-w, keyed on data-mv-rail-peek.
        hoverExpanded && mvShell && "desk:absolute desk:inset-y-0 desk:start-0 desk:z-40 desk:shadow-xl",
        // The drawer: at the window's start edge, from under the top bar
        // (--drawer-top, and [data-window-drawer] for the window's controls)
        // to the bottom; in a Pro pane, at
        // the pane's. At its full width at once: grown from the folded
        // column's 48px at the edge, it would leave the pointer that opened it
        // outside, which closes it again.
        isFolderDrawer && "transition-none shadow-xl z-50",
        isFolderDrawer && (isEmbedded ? "absolute inset-y-0 start-0" : "fixed start-0 bottom-0 top-[var(--drawer-top)] h-auto"),
        className
      )}
    >
      {/* Header - hidden in the Pro shell, which owns its own chrome and
          would otherwise render an empty strip (no collapse, no switcher). */}
      {!isEmbedded && !mvShell && (
        // Border lives on the wrapper (outside the h-14 box) so the bar's total
        // height matches the search/reply toolbars, which border-b their wrapper too.
        <div className="border-b border-border" data-sidebar-head="">
          {/* Folded, the buttons keep to the column's folded width, also while it shows its names. */}
          <div className={cn("flex items-center h-14", isCollapsed ? "justify-center px-2" : "gap-1 px-2", railLabels && "w-[calc(100%-13rem)]")}>
            <Button
              variant="ghost"
              size="icon"
              onClick={onSidebarClose}
              className={cn("desk:hidden h-9 w-9 flex-shrink-0", SIDEBAR_HEAD_BUTTON)}
              aria-label={t("close")}
            >
              <X className="w-5 h-5" />
            </Button>

            <Button
              variant="ghost"
              size="icon"
              // In the drawer it closes the drawer, as the phone's X does;
              // docking the folders is the folded column's expand button.
              onClick={isFolderDrawer ? closeRailPeek : toggleSidebarCollapsed}
              className={cn("hidden desk:flex h-8 w-8 flex-shrink-0", SIDEBAR_HEAD_BUTTON)}
              data-testid="sidebar-collapse"
              title={isCollapsed ? t("expand_tooltip") : t("collapse_tooltip")}
            >
              {/* The arrows point the way the column goes; the app's global RTL mirror turns them in RTL. */}
              {isCollapsed ? <PanelLeftOpen className="w-4 h-4" /> : <PanelLeftClose className="w-4 h-4" />}
            </Button>

            {/* The account switcher heads the folders by default. With
                Compose set to the sidebar it sits under the switcher, or in
                its place with the switcher off, where the rail's avatar is
                the one account switcher (usability test 2026-11-04,
                mail-27). Phones keep the round button over the list, since
                this pane is a drawer there. */}
            {!isCollapsed && sidebarAccountSwitcher && (
              <AccountSwitcher variant="expanded" className="flex-1" />
            )}
            {!isCollapsed && !sidebarAccountSwitcher && composeHere && (
              <Button
                onClick={onCompose}
                variant="ghost"
                className={cn("flex-1", SIDEBAR_COMPOSE)}
                data-sidebar-compose=""
                data-tour="compose-button"
                title={t("compose_hint")}
              >
                <PenSquare className="w-4 h-4 flex-shrink-0" />
                <span className="truncate">{t("compose")}</span>
              </Button>
            )}
          </div>
          {!isCollapsed && sidebarAccountSwitcher && composeHere && (
            <div className="px-2 pb-2">
              <Button
                onClick={onCompose}
                variant="ghost"
                className={cn("w-full", SIDEBAR_COMPOSE)}
                data-sidebar-compose=""
                data-tour="compose-button"
                title={t("compose_hint")}
              >
                <PenSquare className="w-4 h-4 flex-shrink-0" />
                <span className="truncate">{t("compose")}</span>
              </Button>
            </div>
          )}
          {isCollapsed && composeHere && (
            <div className={cn("flex justify-center pb-2", railLabels && "w-[calc(100%-13rem)]")}>
              <IconButton
                onClick={onCompose}
                className="bg-primary/10 text-primary hover:bg-primary/20 hover:text-primary"
                data-sidebar-compose=""
                data-tour="compose-button"
                label={t("compose")}
                title={t("compose_hint")}
              >
                <PenSquare />
              </IconButton>
            </div>
          )}
        </div>
      )}

      {mvShell && onCompose && (
        <div className={cn("pt-2 pb-3", isCollapsed ? "px-2" : "px-3")}>
          <button
            type="button"
            onClick={onCompose}
            data-mv-compose=""
            data-tour="compose-button"
            className={cn(
              "flex items-center bg-[var(--mv-compose-bg)] text-[var(--mv-compose-fg)] hover:shadow-md transition-shadow",
              isCollapsed ? "w-14 justify-center" : "max-w-full gap-[min(0.75rem,12px)] ps-[min(1rem,16px)] pe-[min(1.5rem,24px)]"
            )}
            title={t("compose_hint")}
            aria-label={t("compose")}
          >
            <PenSquare className="w-6 h-6 flex-shrink-0" />
            {!isCollapsed && <span className="min-w-0 truncate text-sm font-medium">{t("compose")}</span>}
          </button>
        </div>
      )}

      {/* No rule under it on Mountain View's canvas, which has none. */}
      {!isCollapsed && <DemoBanner ruled={!mvShell} />}
      {!isCollapsed && <VacationBanner />}

      {/* With the switcher off and several accounts, which one the folders are (settings-p3-19). */}
      {accountLine && (
        <p data-testid="sidebar-account-line" className="px-4 pt-1 pb-1.5 text-xs text-muted-foreground truncate" title={accountLine}>
          {accountLine}
        </p>
      )}

      {/* Mailbox List */}
      <RailLabelsContext.Provider value={railLabels}>
      <nav
        ref={navRef}
        aria-label={t("folders")}
        // Folded, the column scrolls on its own, never sideways, with a thin
        // scrollbar (globals.css) and the same gutter on both sides so the
        // icons stay centred under the buttons above and below it.
        className={cn("flex-1 min-h-0 overflow-y-auto", isCollapsed && "overflow-x-hidden py-1 [scrollbar-gutter:stable_both-edges]")}
        data-tour="sidebar"
        data-folder-nav=""
        data-folder-rail={isCollapsed && !mvShell ? "" : undefined}
        data-pane="folders"
        onKeyDown={isCollapsed ? moveInRail : undefined}
      >
        {favoritesShown && (
          <div data-testid="section-favorites" role="group" aria-labelledby={favoritesHeadingId}>
            {isCollapsed ? (
              <span id={favoritesHeadingId} className="sr-only">{t("favorites")}</span>
            ) : (
              <div className="w-full flex items-center px-3 pt-3 pb-1 select-none">
                <Star className="w-3.5 h-3.5 text-muted-foreground flex-shrink-0" aria-hidden="true" />
                <span id={favoritesHeadingId} className="ms-1.5 text-sm font-semibold text-foreground truncate">
                  {t("favorites")}
                </span>
              </div>
            )}
            {favoriteNodes.map((node) => (
              <FavoriteFolderRow
                key={node.id}
                node={node}
                label={favoriteLabel(node)}
                selectedMailbox={selectedKeyword || (useMultiAccount && viewingAccountId !== null) ? "" : selectedMailbox}
                onSelect={useMultiAccount ? (mailboxId) => onAccountMailboxSelect?.(null, mailboxId) : onMailboxSelect}
                isCollapsed={isCollapsed}
                colorful={colorfulSidebarIcons}
                onContextMenu={handleFavoriteContextMenu}
              />
            ))}
          </div>
        )}
        {unifiedSectionShown && (
          <div>
            <SidebarSectionHeader
              label={t(crossAccountActive ? "all_accounts" : "unified_mailbox")}
              expanded={unifiedExpanded}
              onToggle={toggleUnified}
              isCollapsed={isCollapsed}
              first={!favoritesShown}
              status={unifiedProgress && (
                <span
                  className="ms-2 text-xs font-normal tabular-nums text-muted-foreground animate-pulse"
                  title={t("all_accounts_loading", unifiedProgress)}
                  data-testid="unified-accounts-loading"
                >
                  <span aria-hidden="true">{unifiedProgress.loaded}/{unifiedProgress.total}</span>
                  <span className="sr-only">{t("all_accounts_loading", unifiedProgress)}</span>
                </span>
              )}
            />
            {((unifiedExpanded && !isCollapsed) || isCollapsed) && (
              <>
                {showUnified && unifiedCounts.map((count) => {
                  const unifiedId = UNIFIED_MAILBOX_IDS[count.role];
                  const Icon = getUnifiedIcon(count.role);
                  const isSelected = !selectedKeyword && selectedMailbox === unifiedId;
                  return (
                    <SidebarRow
                      key={unifiedId}
                      icon={<Icon className={getIconClass(isSelected, false, colorfulSidebarIcons, count.role)} />}
                      label={t(`unified_${count.role}`)}
                      testRole={count.role}
                      testName={`unified-${count.role}`}
                      testMailboxId={unifiedId}
                      depth={0}
                      isSelected={isSelected}
                      unread={count.unreadEmails}
                      total={count.totalEmails}
                      countMode={commonFolderCountMode(folderCountModes, unifiedRoleMailboxIds(unifiedScope, count.role))}
                      onClick={() => onMailboxSelect?.(unifiedId)}
                      onContextMenu={(e) => handleUnifiedMailboxContextMenu(e, count)}
                      isCollapsed={isCollapsed}
                    />
                  );
                })}
                {[
                  { show: showCrossUnread, id: CROSS_VIEW_IDS.unread, Icon: Mail, label: t('unified_all_unread'), unread: crossUnreadCount },
                  { show: showCrossStarred, id: CROSS_VIEW_IDS.starred, Icon: Star, label: t('unified_all_starred'), unread: undefined as number | undefined },
                  { show: showCrossAll, id: CROSS_VIEW_IDS.all, Icon: Stack2, label: t('unified_all_mail'), unread: crossUnreadCount },
                ].map(({ show, id, Icon, label, unread }) => {
                  if (!show) return null;
                  const isSelected = !selectedKeyword && selectedMailbox === id;
                  return (
                    <SidebarRow
                      key={id}
                      icon={<Icon className={getIconClass(isSelected, false, colorfulSidebarIcons)} />}
                      label={label}
                      testName={id}
                      testMailboxId={id}
                      depth={0}
                      isSelected={isSelected}
                      unread={unread}
                      onClick={() => onMailboxSelect?.(id)}
                      isCollapsed={isCollapsed}
                    />
                  );
                })}
              </>
            )}
          </div>
        )}

        {useMultiAccount ? (
          accountGroups.map(({ account, isActive, tree, shared }) => {
            const expanded = !collapsedAccountGroups.has(account.id);
            const isViewing = isActive ? viewingAccountId === null : viewingAccountId === account.id;
            return (
              <div key={account.id} onContextMenu={isActive ? handleFoldersHeaderContextMenu : undefined}>
                <SidebarSectionHeader
                  label={toUnicodeEmail(accountDisplayLabel(account))}
                  expanded={expanded}
                  onToggle={() => toggleAccountGroup(account.id)}
                  onSettings={isActive ? openFolderSettings : undefined}
                  settingsTitle={isActive ? t('settings') : undefined}
                  isCollapsed={isCollapsed}
                  first={!showUnified && !favoritesShown && account.id === connectedAccounts[0]?.id}
                  icon={<User className="w-3.5 h-3.5 text-muted-foreground" />}
                />
                {((expanded && !isCollapsed) || isCollapsed) && (
                  <>
                    {tree.length === 0 ? (
                      // The page skeleton's folder rows, so nothing moves when the
                      // folders arrive (components/boot-skeleton).
                      <div data-testid="folders-loading">
                        <span className="sr-only">{t("loading_mailboxes")}</span>
                        {!isCollapsed && <FolderRowsSkeleton />}
                      </div>
                    ) : (
                      <>
                        <MailboxTreeRows
                          nodes={tree.filter(isSystemFolder)}
                          selectedMailbox={selectedKeyword || !isViewing ? "" : selectedMailbox}
                          expandedFolders={expandedFolders}
                          onMailboxSelect={(mailboxId) =>
                            onAccountMailboxSelect?.(isActive ? null : account.id, mailboxId)
                          }
                          onToggleExpand={treeHandlers.onToggleExpand}
                          isCollapsed={isCollapsed}
                          colorful={colorfulSidebarIcons}
                          onContextMenu={isActive ? treeHandlers.onMailboxContextMenu : undefined}
                          dragAccountId={isActive ? null : account.id}
                          renderAfterNode={(node) => <>
                            {isActive && node.role === 'drafts' && renderScheduledRow(`scheduled-${account.id}`)}
                          </>}
                        />
                        {isActive && !tree.some((node) => node.role === 'drafts') && renderScheduledRow(`scheduled-${account.id}`)}
                        {renderCustomFolders(account.id, tree.filter((node) => !isSystemFolder(node)), {
                          sub: true,
                          selected: selectedKeyword || !isViewing ? "" : selectedMailbox,
                          onSelect: (mailboxId) => onAccountMailboxSelect?.(isActive ? null : account.id, mailboxId),
                          active: isActive,
                          dragAccountId: isActive ? null : account.id,
                        })}
                        {renderSharedSection(shared, {
                          sub: true,
                          expanded: !collapsedCustomFolders.has(`${SHARED_KEY_PREFIX}${account.id}`),
                          onToggle: () => toggleCustomFolders(`${SHARED_KEY_PREFIX}${account.id}`),
                          // Another login's shared mailbox is opened by switching to that login.
                          selected: selectedKeyword || !isViewing || !isActive ? "" : selectedMailbox,
                          onSelect: isActive
                            ? (mailboxId) => onAccountMailboxSelect?.(null, mailboxId)
                            : (mailboxId) => onLoginSharedMailboxSelect?.(account.id, mailboxId),
                          active: isActive,
                        })}
                      </>
                    )}
                  </>
                )}
              </div>
            );
          })
        ) : (
          <div onContextMenu={handleFoldersHeaderContextMenu}>
            {!mvFoldersHeadless && (
              <SidebarSectionHeader
                label={t("folders")}
                expanded={foldersExpanded}
                onToggle={toggleFolders}
                onSettings={openFolderSettings}
                settingsTitle={t('settings')}
                isCollapsed={isCollapsed}
                first={!unifiedSectionShown && !favoritesShown}
              />
            )}
            {(mvFoldersHeadless || (foldersExpanded && !isCollapsed) || isCollapsed) && (
              <>
                {mailboxes.length === 0 ? (
                  // The page skeleton's folder rows, so nothing moves when the
                  // folders arrive (components/boot-skeleton).
                  <div data-testid="folders-loading">
                    <span className="sr-only">{t("loading_mailboxes")}</span>
                    {!isCollapsed && <FolderRowsSkeleton />}
                  </div>
                ) : (
                  <>
                    <MailboxTreeRows
                      nodes={primaryTree}
                      selectedMailbox={selectedKeyword ? "" : selectedMailbox}
                      expandedFolders={expandedFolders}
                      onMailboxSelect={onMailboxSelect}
                      onToggleExpand={treeHandlers.onToggleExpand}
                      isCollapsed={isCollapsed}
                      colorful={colorfulSidebarIcons}
                      onContextMenu={treeHandlers.onMailboxContextMenu}
                      renderAfterNode={(node) => <>
                        {node.role === 'drafts' && renderScheduledRow('scheduled')}
                        {/* Mountain View lists Starred right under the Inbox. */}
                        {mvFlat && node.role === 'inbox' && onOpenStarred && (
                          <SidebarRow
                            // Drawn like the "All starred" row it stands in for.
                            icon={<Star className={getIconClass(!selectedKeyword && selectedMailbox === CROSS_VIEW_IDS.starred, false, colorfulSidebarIcons)} />}
                            label={t("mailboxes.starred")}
                            testName="mv-starred"
                            depth={0}
                            isSelected={!selectedKeyword && selectedMailbox === CROSS_VIEW_IDS.starred}
                            onClick={onOpenStarred}
                            isCollapsed={false}
                          />
                        )}
                      </>}
                    />
                    {!primaryTree.some((node) => node.role === 'drafts') && renderScheduledRow('scheduled')}
                    {mvFlat && (
                      <SidebarRow
                        icon={moreExpanded
                          ? <ChevronUp className="w-4 h-4 text-muted-foreground" />
                          : <ChevronDown className="w-4 h-4 text-muted-foreground" />}
                        label={moreExpanded ? t("show_fewer") : t("show_more")}
                        testName="mv-more"
                        depth={0}
                        isSelected={false}
                        onClick={() => setMoreExpanded((prev) => !prev)}
                        isCollapsed={false}
                      />
                    )}
                    {mvFlat && moreExpanded && (
                      <MailboxTreeRows
                        nodes={moreTree}
                        selectedMailbox={selectedKeyword ? "" : selectedMailbox}
                        expandedFolders={expandedFolders}
                        onMailboxSelect={onMailboxSelect}
                        onToggleExpand={treeHandlers.onToggleExpand}
                        isCollapsed={isCollapsed}
                        colorful={colorfulSidebarIcons}
                        onContextMenu={treeHandlers.onMailboxContextMenu}
                      />
                    )}
                  </>
                )}
              </>
            )}
          </div>
        )}

        {!useMultiAccount && renderCustomFolders(OWN_FOLDERS_KEY, customTree, {
          selected: selectedKeyword ? "" : selectedMailbox,
          onSelect: onMailboxSelect,
        })}

        {mvFlat && !useMultiAccount && (
          <div data-mv-labels="">
            <div className="flex items-center justify-between ps-[26px] pe-3 pt-4 pb-1">
              <span className="text-base font-medium text-foreground">{t("labels")}</span>
              {onCreateFolder && (
                <button
                  type="button"
                  onClick={() => onCreateFolder()}
                  className="grid place-items-center w-8 h-8 rounded-full text-foreground hover:bg-[var(--mv-nav-hover)] transition-colors"
                  title={t("create_label")}
                  aria-label={t("create_label")}
                >
                  <Plus className="w-5 h-5" />
                </button>
              )}
            </div>
            <MailboxTreeRows
              nodes={labelTree}
              selectedMailbox={selectedKeyword ? "" : selectedMailbox}
              expandedFolders={expandedFolders}
              onMailboxSelect={onMailboxSelect}
              onToggleExpand={treeHandlers.onToggleExpand}
              isCollapsed={isCollapsed}
              colorful={colorfulSidebarIcons}
              onContextMenu={treeHandlers.onMailboxContextMenu}
            />
          </div>
        )}

        {tagsAboveShared && renderTags()}

        {!useMultiAccount && showSecondary && renderSharedSection(sharedAccounts, {
          expanded: sharedExpanded,
          onToggle: toggleShared,
          selected: selectedKeyword ? "" : selectedMailbox,
          onSelect: onMailboxSelect,
        })}

        {!tagsAboveShared && renderTags()}

        {!!savedSearches?.length && (
          <section aria-label={tSaved("title")}>
            {!isCollapsed && <h2 className="px-3 pt-3 pb-1 text-xs font-medium text-muted-foreground">{tSaved("title")}</h2>}
            {savedSearches.map((search) => (
              <div key={search.id} className="relative [&>div:first-child]:pe-8">
                <SidebarRow
                  icon={<Search className="size-4" />}
                  label={search.name}
                  onClick={() => onOpenSavedSearch?.(search)}
                  isCollapsed={isCollapsed}
                  railKey={`saved-search:${search.id}`}
                />
                {!isCollapsed && (
                  <IconButton
                    label={tSaved("actions", { name: search.name })}
                    aria-haspopup="menu"
                    aria-expanded={savedSearchMenu.contextMenu.isOpen && savedSearchMenu.contextMenu.data?.id === search.id}
                    className="absolute end-1 top-1/2 -translate-y-1/2"
                    onClick={(event) => savedSearchMenu.openContextMenuFrom(event.currentTarget, search, "end")}
                  >
                    <MoreVertical className="size-4" />
                  </IconButton>
                )}
              </div>
            ))}
            <ContextMenu
              ref={savedSearchMenu.menuRef}
              isOpen={savedSearchMenu.contextMenu.isOpen}
              position={savedSearchMenu.contextMenu.position}
              onClose={savedSearchMenu.closeContextMenu}
            >
              <ContextMenuItem icon={CursorText} label={tSaved("rename_item")} onClick={() => runSavedSearchAction("rename")} />
              <ContextMenuItem icon={Trash2} label={tSaved("delete")} destructive onClick={() => runSavedSearchAction("delete")} />
            </ContextMenu>
          </section>
        )}
        {!isCollapsed && <PluginSidebarSections mailboxId={selectedKeyword ? null : selectedMailbox || null} />}
        {!isCollapsed && <PluginSlot name="sidebar-widget" className="border-t border-border" />}
      </nav>
      </RailLabelsContext.Provider>

      {/* Folded: the whole tree, subfolders included, one click away (p2-9). */}
      {isCollapsed && !mvShell && (
        <div className="border-t border-border py-2">
          <div className={cn("flex justify-center", railLabels && "w-[calc(100%-13rem)]")}>
            <IconButton
              ref={allFoldersRef}
              label={tP2("all_folders")}
              data-testid="folded-all-folders"
              onClick={() => setRailOpen(true)}
            >
              <FolderSync />
            </IconButton>
          </div>
        </div>
      )}

      <MailboxContextMenu
        target={mailboxContextMenu.data}
        position={mailboxContextMenu.position}
        isOpen={mailboxContextMenu.isOpen}
        onClose={closeMailboxContextMenu}
        menuRef={mailboxMenuRef}
        mailboxes={mailboxes}
        onMarkFolderRead={onMarkFolderRead}
        onMarkFolderTreeRead={onMarkFolderTreeRead}
        onMarkAllFoldersRead={onMarkAllFoldersRead}
        onEmptyFolder={onEmptyFolder}
        onEmptyUnifiedMailbox={onEmptyUnifiedMailbox}
        onCreateSubfolder={onCreateSubfolder}
        onCreateFolder={onCreateFolder}
        onRenameFolder={onRenameFolder}
        onDeleteFolder={onDeleteFolder}
        onShareFolder={onShareFolder}
        onImportEmail={onImportEmail}
        onRefresh={onRefreshMailboxes}
        onHideSharedAccount={hideSharedAccount}
        onHideFolder={hideFolder}
        sharedAccountOrder={activeAccountId ? sharedAccountOrder : undefined}
        notifications={notificationActions}
        favorites={favoriteActions}
      />
    </div>
  );
}

/**
 * The mail sidebar, re-rendered only when one of its props changes. The mail
 * view renders on every open and every list update; without this each of
 * those rendered the whole folder tree again. Its handlers come from
 * useStableHandlers in the mail view, so they keep their identity.
 */
export const Sidebar = memo(SidebarImpl);
