"use client";

import { trashIds, trashChildren } from '@/lib/folder-trash';
import { useOutsidePress } from "@/hooks/use-dismiss";
import { stringSetFormat, usePersistedState } from "@/hooks/use-persisted-state";
import { Fragment, memo, useCallback, useState, useEffect, useLayoutEffect, useMemo, useRef, useId } from "react";
import { useStableHandlers } from "@/hooks/use-stable-handlers";
import { useTranslations } from "next-intl";
import { useRouter } from "@/i18n/navigation";
import { PluginSlot } from "@/components/plugins/plugin-slot";
import { PluginSidebarSections } from "@/components/plugins/plugin-sidebar-sections";
import { Button } from "@/components/ui/button";
import { Star, Trash2, ChevronDown, ChevronUp, FolderSync, X, PenSquare, Plus, MoreVertical, Search, PanelLeftOpen, PanelLeftClose, CursorText, Settings } from "@/components/icons";
import { cn } from "@/lib/cn";
import { buildMailboxTree, MailboxNode } from "@/lib/mailbox-tree";
import { FolderRowsSkeleton } from "@/components/boot-skeleton/mail-skeleton";
import { localizeMailboxName } from "@/lib/mailbox-label";
import {
  buildKeywordTree,
  countKeywordNodes,
  filterTree,
  hasChildKeywords,
  type KeywordNode,
} from "@/lib/keyword-nesting";
import { Mailbox } from "@/lib/jmap/types";
import { useOwnTags, useOwnTagsReady } from "@/hooks/use-account-tags";
import { useContextMenu } from "@/hooks/use-context-menu";
import { SIDEBAR_HEAD_BUTTON, SIDEBAR_ROW_DROP, sidebarIconStart } from "@/components/layout/sidebar/sidebar-look";
import { SidebarHeading } from "@/components/layout/sidebar/sidebar-parts";
import { IconButton } from "@/components/ui/icon-button";
import { ContextMenu, ContextMenuItem, ContextMenuSeparator } from "@/components/ui/context-menu";
import type { SavedSearch } from "@/lib/jmap/search-utils";
import { MailboxContextMenu } from "./mailbox-context-menu";
import { useAccountStore } from '@/stores/account-store';
import { useMediaQuery } from '@/hooks/use-media-query';
import { canDropFolderOnTarget, FOLDER_DRAG_THRESHOLD_PX, FOLDER_MOVE_DRAG_MIME } from '@/lib/folder-tree-dnd';
import { carriesFolderMove, FolderDragContext, type FolderDragContextValue } from '@/components/layout/sidebar/folder-drag';
import { useShallow } from "zustand/react/shallow";
import { CROSS_VIEW_IDS } from '@/lib/jmap/types';
import type { UnifiedMailboxRole } from '@/lib/jmap/types';
import type { UnifiedMailboxCounts } from '@/lib/unified-mailbox';
import { favoriteFolderIds, favoriteFolderName, renameFavoriteFolder, swapFavoriteFolders, toggleFavoriteFolder } from "@/lib/favorite-folders";
import { InlineNameField } from "@/components/ui/inline-name-field";
import { FOLDERS_PLACE, favoritePlace, folderPlace, savedSearchPlace, useMailAsk } from "@/components/email/mail-ask";
import { useRowAsk } from "@/components/ui/ask-in-place";
import { FolderNamingContext, newRootFolderField, type FolderNaming } from "@/components/layout/sidebar/folder-naming";
import { useAuthStore } from "@/stores/auth-store";
import { unifiedLoadProgress } from "@/lib/unified-mailbox";
import { loadOwnTags } from "@/stores/own-tags";
import { useSettingsStore } from "@/stores/settings-store";
import { getKeywordVisibility } from "@/stores/settings-keywords";
import { usePolicyStore } from "@/stores/policy-store";
import { useEmailStore } from "@/stores/email-store";
import { toast } from "@/stores/toast-store";
import { AccountSwitcher } from "./account-switcher";
import { isAllAccountsMailbox, useAllAccountsReachable } from "@/hooks/use-all-accounts";
import { useIsEmbedded } from "@/hooks/use-is-embedded";
import { usePaneId } from "@/hooks/use-pane-context";
import { FolderTabMenuContext, openFolderInTab, type FolderRef } from "@/components/layout/sidebar/folder-tabs";
import { buildSettingsPath, SCHEDULED_MAILBOX_ID } from "@/lib/deep-links";
import { hiddenSharedMailIds, isSharedMailAccountVisible, setSharedMailAccountHidden } from "@/lib/shared-mail-visibility";
import { withoutUnsubscribed } from "@/lib/folder-subscriptions";
import { sharedMailOrderIds, sortSharedMailAccounts } from "@/lib/shared-mail-order";
import { useFolderArrowKeys } from "@/components/layout/sidebar/use-folder-arrow-keys";
import { SidebarTagsSection } from "@/components/layout/sidebar/tags-section";
import { SidebarUnifiedSection } from "@/components/layout/sidebar/unified-section";
import { useExpandedSet } from "@/components/layout/sidebar/use-expanded-set";
import { useSidebarShapeHint } from "@/components/layout/sidebar/use-sidebar-shape-hint";
import dynamic from "next/dynamic";
import { DemoBanner } from "@/components/layout/sidebar/banners";

const LazyVacationBanner = dynamic(
  () => import("@/components/layout/sidebar/vacation-banner").then((m) => m.VacationBanner),
  { ssr: false },
);
import { FavoriteFolderRow } from "@/components/layout/sidebar/favorite-folder-row";
import { MAX_AUTO_EXPANDED_MAILBOXES, MailboxTreeRows } from "@/components/layout/sidebar/mailbox-tree";
import { FolderIcon, RailLabelsContext, SidebarRow, getIconClass } from "@/components/layout/sidebar/sidebar-row";
import { OWN_FOLDERS_KEY, SHARED_KEY_PREFIX, SidebarSectionHeader, isSystemFolder } from "@/components/layout/sidebar/section-header";
import { renderScheduledRow, type ScheduledRowProps } from "./sidebar/scheduled-row";
import { renderCustomFolders, type CustomFoldersProps } from "./sidebar/custom-folders";
import { renderSharedSection, type SharedSectionProps } from "./sidebar/shared-section";
import { SharedAccountIconDialog, type SharedAccountIconTarget } from "./sidebar/shared-account-icon-dialog";
import { useMailboxNotificationActions } from "@/components/layout/sidebar/use-mailbox-notification-actions";
import { useSharedAccountOrder } from "@/components/layout/sidebar/use-shared-account-order";
import { useSidebarRail } from "@/components/layout/sidebar/use-sidebar-rail";
import { renderAccountGroup } from "@/components/layout/sidebar/account-group";
import { FolderHeader } from "@/components/layout/sidebar/folder-header";
import { FolderListSections, type FolderSource } from "@/components/layout/sidebar/folder-lists";
import { DEFAULT_FOLDER_MODES, FOLDER_MODES } from "@/lib/folder-modes";

interface SidebarProps {
  mailboxes: Mailbox[];
  savedSearches?: SavedSearch[];
  onOpenSavedSearch?: (search: SavedSearch) => void;
  onRenameSavedSearch?: (search: SavedSearch, name: string) => void;
  /** `at`: the place that asks first (components/email/mail-ask), here and below. */
  onDeleteSavedSearch?: (search: SavedSearch, at: string) => void;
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
  onMarkAllFoldersRead?: (at: string) => void;
  onEmptyFolder?: (mailboxId: string) => void;
  /** Empties a unified role's mailbox (e.g. trash/junk) across every account. */
  onEmptyUnifiedMailbox?: (role: UnifiedMailboxRole) => void;
  /** The folder being made or renamed, as onCreateFolder, onCreateSubfolder and onRenameFolder asked for. */
  folderNaming?: FolderNaming | null;
  onCreateSubfolder?: (parentId: string) => void;
  onCreateFolder?: (accountId?: string) => void;
  onRenameFolder?: (mailboxId: string) => void;
  onMoveFolder?: (mailboxId: string, newParentId: string | null) => void | Promise<boolean>;
  onDeleteFolder?: (mailboxId: string, at: string, login?: string) => void;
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
  onRenameSavedSearch,
  onDeleteSavedSearch,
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
  folderNaming = null,
  onCreateSubfolder,
  onCreateFolder,
  onRenameFolder,
  onMoveFolder,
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
    if (!search) return;
    unfoldRail();
    if (action === "rename") setShortcutNaming({ kind: "search", id: search.id, login: activeAccountId });
    else onDeleteSavedSearch?.(search, savedSearchPlace(search.id));
  };
  // A favourite or a saved search being renamed: a name of the user's own, no folder's.
  const [shortcutNaming, setShortcutNaming] = useState<{ kind: "favorite" | "search"; id: string; login: string | null } | null>(null);
  const stopShortcutNaming = () => setShortcutNaming(null);
  const {
    isDrawer, sidebarCollapsed, toggleSidebarCollapsed, railHovered, setRailHovered, railFocused,
    setRailFocused, railOpen, setRailOpen, railHoverTimer, railLeaveTimer, railLabelsDismissed, rootRef,
    allFoldersRef, hoverExpanded, isCollapsed, railLabels, railSnap, isFolderDrawer, closeRailPeek,
    mailboxContextMenu, openMailboxContextMenu, closeMailboxContextMenu, mailboxMenuRef, menuOpenRef, navRef,
    armRailHover, moveInRail,
  } = useSidebarRail({ mailboxes, mvShell, onDrawerChange });
  const { activeAccountId, client } = useAuthStore(useShallow((state) => ({
    activeAccountId: state.activeAccountId,
    client: state.client,
  })));
  const [showAllTags, setShowAllTags] = useState(false);
  const [moreExpanded, setMoreExpanded] = useState(false);
  const [iconPickerTarget, setIconPickerTarget] = useState<SharedAccountIconTarget | null>(null);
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
  const ownTags = useOwnTags();
  // The rest of OwnTagSync waits until the first mail is drawn; the tags are on screen before.
  const ownTagsReady = useOwnTagsReady(activeAccountId);
  useEffect(() => {
    if (activeAccountId && client && ownTagsReady) loadOwnTags(activeAccountId);
  }, [activeAccountId, client, ownTagsReady]);
  const nestedTags = useSettingsStore(s => s.nestedTags);
  const tagsAboveShared = usePolicyStore(s => s.isFeatureEnabled('tagsAboveSharedEnabled'));
  // A tag picked in a group account's shared tags (see SharedAccountTags).
  const selectedKeywordAccountId = useEmailStore(s => s.selectedKeywordAccountId);
  const personalSelectedKeyword = selectedKeywordAccountId ? null : selectedKeyword;
  const isEmbedded = useIsEmbedded();
  const paneId = usePaneId();
  const sidebarAccountSwitcher = useSettingsStore(s => s.sidebarAccountSwitcher);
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
  // Pro shell treats the merged folders of several logins as a core part of
  // its UI, so for those it ignores the user-facing `enableUnifiedMailbox`
  // toggle. With a single login the section needs the toggle and something to
  // merge, such as group inboxes. Otherwise the counts would just duplicate
  // the one inbox.
  // Only show the section when mail-app will actually populate it: cross-account
  // needs the admin gate + user toggle (`crossAccountActive`, which already
  // implies 2+ connected accounts), otherwise a merged group inbox or one of
  // the cross views must exist. A bare "2+ accounts" left an empty header. (#843)
  const unifiedDefinitions = useSettingsStore(s => s.customUnifiedFolders);
  const allowCustom = usePolicyStore(s => s.isFeatureEnabled('crossAllViewEnabled'));
  const customNames = enableUnifiedMailbox && allowCustom
    ? [...new Set(accounts.filter(a => a.isConnected && (crossAccountActive || a.id === activeAccountId))
        .flatMap(a => unifiedDefinitions?.[a.id]?.map(f => f.name) ?? []))].sort()
    : [];
  const anyCrossViewEnabled = showCrossUnread || showCrossStarred || showCrossAll || customNames.length > 0;
  const showUnified =
    (multiAccountMode && crossAccountActive) ||
    (enableUnifiedMailbox && (crossAccountActive || (includeGroupInUnified && hasGroupInboxes) || anyCrossViewEnabled));
  const { unifiedCounts } = useEmailStore(useShallow((state) => ({ unifiedCounts: state.unifiedCounts })));
  // The default layout's "All accounts", a choice of the account menu: while
  // one of its folders is open the sidebar lists the merged folders in place
  // of the account's own, and they are no longer a block above the account's.
  // Mountain View has its own merged inbox in its account popover, and the
  // Pro panes list every account side by side.
  const allAccountsChoice = useAllAccountsReachable() && !mvShell && !multiAccountMode;
  const allAccountsView = allAccountsChoice && !selectedKeyword && isAllAccountsMailbox(selectedMailbox);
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
  const tMenu = useTranslations('mailbox_context_menu');
  // What a row asks takes its place. Folded, the column has none for it (unfoldRail).
  const askInRow = useRowAsk(useMailAsk(), (at) => {
    const nav = navRef.current;
    const id = CSS.escape(at.slice(at.indexOf(":") + 1));
    return at === FOLDERS_PLACE ? nav?.querySelector<HTMLElement>("button")
      : nav?.querySelector<HTMLElement>(at.startsWith("favorite:") ? `[data-favorite-id="${id}"] button`
        : at.startsWith("folder:") ? `[data-mailbox-id="${id}"] > button` : at === savedSearchPlace(at.slice(13)) ? `[data-rail-key="${CSS.escape(at)}"] > button` : ":not(*)");
  });
  const inPlace = (at: string, row: React.ReactNode) => (isCollapsed ? row : askInRow(at, row));
  // The folded column has no room for a question or a name: All folders opens over it.
  const unfoldRail = () => { if (isCollapsed) setRailOpen(true); };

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
    // Opened for a question or a name, which has the focus already.
    if (root?.querySelector('[data-inline-question], [data-inline-name]')) return;
    const target = root?.querySelector<HTMLElement>('nav [aria-current="page"]')
      ?? root?.querySelector<HTMLElement>('nav button:not([disabled])');
    target?.focus();
  }, [railOpen, rootRef]);
  useOutsidePress(railOpen, [rootRef], (e) => {
    // The scrim behind the drawer closes it on its own click: gone at the
    // press, it would let that click through to the message under it.
    if (e.target instanceof Element && e.target.closest('[data-drawer-scrim]')) return;
    // A folder's menu is open: the press closes the menu, not the drawer.
    if (menuOpenRef.current) return;
    closeRailPeek();
  }, { event: 'pointerdown', capture: true });

  // The next page load's skeleton draws the column as it stands now
  // (lib/boot-skeleton/hints.ts): only the unfolded column of the standard
  // layout, which is the one a reload starts with.
  const density = useSettingsStore(s => s.density);
  useSidebarShapeHint(
    rootRef,
    navRef,
    !isCollapsed && !isDrawer && !isEmbedded && !mvShell && mailboxes.length > 0 ? `default|${density || 'regular'}` : null,
  );

  // Large imports first show their top-level folders; saved expansion
  // choices take precedence.
  const [expandedFolders, handleToggleExpand, expandFolder] = useExpandedSet('expandedMailboxes', mailboxes, () => {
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
    return mailboxes.length <= MAX_AUTO_EXPANDED_MAILBOXES ? collectExpandable(buildMailboxTree(mailboxes)) : [];
  });
  const [expandedTags, handleToggleTagExpand] = useExpandedSet('expandedTags', ownTags, () =>
    ownTags.filter((kw) => hasChildKeywords(kw.id, ownTags)).map((kw) => kw.id));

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
  // (#1965), and the login's own Scheduled view (#2027). One whose folder is
  // gone, or Scheduled where the app doesn't show it, stays stored but isn't
  // listed.
  const favoriteFolders = useSettingsStore(s => s.favoriteFolders);
  const favoriteFolderNames = useSettingsStore(s => s.favoriteFolderNames);
  const nodesById = useMemo(() => {
    const byId = new Map<string, MailboxNode>();
    const walk = (nodes: MailboxNode[]) => nodes.forEach((n) => { byId.set(n.id, n); walk(n.children); });
    walk(mailboxTree);
    return byId;
  }, [mailboxTree]);
  const trashed = useMemo(() => trashIds(mailboxes), [mailboxes]);
  const favoriteEntries: { id: string; node?: MailboxNode }[] = favoriteFolderIds(favoriteFolders, activeAccountId)
    .flatMap((id) => {
      if (id === SCHEDULED_MAILBOX_ID) return showScheduledMailbox ? [{ id }] : [];
      const node = nodesById.get(id);
      return node && (node.role === 'trash' || !trashed.has(id)) && !node.id.startsWith('shared-') ? [{ id, node }] : [];
    });
  // The bar above the folders and the sections it chooses. Without a choice the
  // pane keeps Bulwark's own arrangement.
  const folderHeader = useSettingsStore(s => s.folderHeader) && !isDrawer && !isCollapsed;
  const folderModes = useSettingsStore(s => s.folderModes) ?? DEFAULT_FOLDER_MODES;
  // Hidden by the user while the theme has it: the folders' menu brings it back.
  const headerHidden = useSettingsStore(s => s.themeLayerId !== null && s.themeOverrides[s.themeLayerId]?.folderHeader === false);
  const favoritesShown = favoriteEntries.length > 0 && !allAccountsView && folderModes.includes('favorites');
  const favoritesHeadingId = useId();

  // Mountain View's navigation is one flat list of the few places mail
  // actually goes, with the other system folders behind a single "More". The
  // folders you made and the tags follow under "Labels", then the shared
  // mailboxes, always in view: hidden behind "More" they looked missing
  // (#2275). The "Folders" and "Tags" headings say the same thing the icons
  // already do, so they go. The collapsed rail is left as
  // it is: it shows icons only, and hiding half of them behind a word would
  // leave a control with no room to put it.
  const mvFlat = mvShell && !isCollapsed;
  // Under the collapsible unified section the folders need a heading of their
  // own; without one they read as part of that section, and collapsing it
  // seemed to leave half of it behind (#1470).
  const unifiedOffered = (showUnified || anyCrossViewEnabled) && !allAccountsChoice;
  const unifiedSectionShown = unifiedOffered && folderModes.includes('unified');
  const unreadShown = folderModes.includes('unread') && !allAccountsView;
  const recentShown = folderModes.includes('recent') && !allAccountsView;
  const shortcutsShown = favoritesShown || unreadShown || recentShown;
  const tagsShown = folderModes.includes('tags') && !allAccountsView;
  // With nothing else to show (no favourites yet, no tags) the folders are there whatever was chosen.
  const allShown = folderModes.includes('all')
    || !(unifiedSectionShown || shortcutsShown || (tagsShown && ownTags.length > 0));
  const mvFoldersHeadless = mvFlat && !unifiedSectionShown && !shortcutsShown;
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

  // With nesting off every tag is its own root, so the same rows render through
  // one path whether or not the ids describe a hierarchy.
  // Kept while the tags are the same: the tag rows are memoised on their nodes.
  const tagTree: KeywordNode[] = useMemo(() => (nestedTags
    ? buildKeywordTree(ownTags)
    : ownTags.map((kw) => ({ ...kw, children: [], depth: 0 }))), [nestedTags, ownTags]);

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
  const visibleTagTree = filterTree(tagTree, isTagVisible);
  const hiddenTagCount = ownTags.length - countKeywordNodes(visibleTagTree);

  // Multi-account mode (Pro shell): render every connected account as its
  // own collapsible group. The active account's tree comes from the
  // `mailboxes` prop (which is the live email-store value); other accounts
  // come from the per-account cache populated by useProMultiAccountMailboxes.
  // With the bar above the folders each account is a row of the tree, also a single one.
  const useMultiAccount = multiAccountMode && connectedAccounts.length > (folderHeader ? 0 : 1);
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

  // The Tags section. It follows the shared mailboxes unless the admin policy
  // lists it above them, so a long list of shared mailboxes does not push the
  // tags out of sight. Mountain View's flat list has them without a heading
  // under "Labels", so there they always come first. Without tags to show it
  // is left out altogether.
  const tagsFirst = tagsAboveShared || mvFlat;
  const renderTags = () => ownTags.length > 0 ? (
    <SidebarTagsSection
      mvFlat={mvFlat}
      label={t("tags")}
      settingsTitle={t('settings')}
      expanded={tagsExpanded}
      onToggle={toggleTags}
      onSettings={openKeywordSettings}
      isCollapsed={isCollapsed}
      tree={visibleTagTree}
      selectedKeyword={personalSelectedKeyword}
      expandedTags={expandedTags}
      onTagSelect={onTagSelect}
      onToggleTagExpand={treeHandlers.onToggleTagExpand}
      tagCounts={tagCounts}
      colorful={colorfulSidebarIcons}
      hiddenTagCount={hiddenTagCount}
      showAllTags={showAllTags}
      onToggleShowAll={() => setShowAllTags((prev) => !prev)}
    />
  ) : null;

  // The logins whose folders the Unread and Recent sections list, and the folder on screen.
  const folderSources: FolderSource[] = !unreadShown && !recentShown ? []
    : useMultiAccount
      ? accountGroups.map((group) => ({ loginId: group.account.id, ...group }))
      : [{ loginId: activeAccountId ?? '', account: activeAccountEntry, isActive: true, tree: ownTree, shared: sharedAccounts }];
  const openLogin = (useMultiAccount ? viewingAccountId : null) ?? activeAccountId;
  const openFolder = !selectedKeyword && openLogin && (openLogin !== activeAccountId || nodesById.has(selectedMailbox))
    ? { loginId: openLogin, mailboxId: selectedMailbox }
    : null;

  useFolderArrowKeys({ selectedMailbox, isCollapsed, expandedFolders, mailboxTree, handleToggleExpand });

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
  const openOrganizeSettings = () => { router.push(buildSettingsPath('organize')); };

  const handleMailboxContextMenu = (e: React.MouseEvent, node: MailboxNode, favorite?: boolean) => {
    const mailbox = mailboxes.find(mb => mb.id === node.id);
    if (!mailbox) return;
    openMailboxContextMenu(e, { kind: "mailbox", mailbox, hasChildren: node.children.length > 0, favorite });
  };

  const openFolderTabMenu = useCallback((e: React.MouseEvent, folder: FolderRef, canDelete: boolean) => {
    openMailboxContextMenu(e, { kind: "account-folder", folder, canDelete });
  }, [openMailboxContextMenu]);

  const handleFoldersHeaderContextMenu = (e: React.MouseEvent) => {
    openMailboxContextMenu(e, { kind: "folders-section" });
  };

  const handleUnifiedMailboxContextMenu = (e: React.MouseEvent, count: UnifiedMailboxCounts) => {
    openMailboxContextMenu(e, {
      kind: "unified-mailbox",
      role: count.role,
      label: t(`unified_${count.role}`),
      totalEmails: count.totalEmails,
      hasChildren: count.role === 'trash' && unifiedScope.some(a =>
        a.mailboxes.some(m => m.role === 'trash' && trashChildren(m, a.mailboxes).length > 0)),
    });
  };

  // `buildMailboxTree()` groups shared mailboxes that carry no accountId under
  // the placeholder id "unknown" (lib/mailbox-tree.ts). Such a node cannot be a valid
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
        useEmailStore.getState().setMailboxSubscribed(client, mailboxId, false, { ofActiveLogin: true })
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

  const changeSharedAccountIcon = activeAccountId && client?.supportsContacts?.()
    ? (accountId: string) => {
        const node = allSharedAccounts.find((n) => sharedAccountMenuId(n.accountId) === accountId);
        if (!node) return;
        setIconPickerTarget({ accountId, accountName: node.name });
      }
    : undefined;

  const {
    sharedAccountOrder, endSharedAccountDrag, startSharedAccountDrag, sharedAccountDropTarget,
  } = useSharedAccountOrder({ activeAccountId, allSharedAccounts, sharedAccountMenuId, sharedAccounts });

  const favoriteNeighbour = (mailboxId: string, direction: 'up' | 'down') => {
    const index = favoriteEntries.findIndex((entry) => entry.id === mailboxId);
    return index < 0 ? undefined : favoriteEntries[index + (direction === 'up' ? -1 : 1)]?.id;
  };
  const favoriteActions = activeAccountId ? {
    has: (mailboxId: string) => favoriteFolderIds(favoriteFolders, activeAccountId).includes(mailboxId),
    toggle: (mailboxId: string) => {
      const { favoriteFolders: current, favoriteFolderNames: names, updateSetting } = useSettingsStore.getState();
      const wasFavorite = favoriteFolderIds(current, activeAccountId).includes(mailboxId);
      updateSetting('favoriteFolders', toggleFavoriteFolder(current, activeAccountId, mailboxId));
      // A favourite taken out forgets its own name: added again, it starts with the folder's.
      if (wasFavorite && favoriteFolderName(names, activeAccountId, mailboxId)) {
        updateSetting('favoriteFolderNames', renameFavoriteFolder(names, activeAccountId, mailboxId, ''));
      }
    },
    canMove: (mailboxId: string, direction: 'up' | 'down') => !!favoriteNeighbour(mailboxId, direction),
    move: (mailboxId: string, direction: 'up' | 'down') => {
      const other = favoriteNeighbour(mailboxId, direction);
      if (!other) return;
      const { favoriteFolders: current, updateSetting } = useSettingsStore.getState();
      updateSetting('favoriteFolders', swapFavoriteFolders(current, activeAccountId, mailboxId, other));
    },
    rename: (mailboxId: string) => {
      unfoldRail();
      setShortcutNaming({ kind: 'favorite', id: mailboxId, login: activeAccountId });
    },
    hasOwnName: (mailboxId: string) => !!favoriteFolderName(favoriteFolderNames, activeAccountId, mailboxId),
    resetName: (mailboxId: string) => {
      const { favoriteFolderNames: current, updateSetting } = useSettingsStore.getState();
      updateSetting('favoriteFolderNames', renameFavoriteFolder(current, activeAccountId, mailboxId, ''));
    },
  } : undefined;
  /** The folder's own label for its shortcut: its name, and the account for a shared one. */
  function folderLabel(node: MailboxNode) {
    const name = localizeMailboxName(node.role, node.name, (k) => t(`mailboxes.${k}`));
    return node.isShared && node.accountName ? `${name} · ${node.accountName}` : name;
  }
  const saveFavoriteName = (node: MailboxNode, name: string) => {
    if (!activeAccountId) return;
    const { favoriteFolderNames: current, updateSetting } = useSettingsStore.getState();
    // Its own name again: the favourite shows the folder's name.
    updateSetting('favoriteFolderNames', renameFavoriteFolder(current, activeAccountId, node.id, name === folderLabel(node) ? '' : name));
  };
  // The same id is another folder in the next login.
  const namedShortcut = shortcutNaming?.login === activeAccountId ? shortcutNaming : null;
  const favoriteLabel = (node: MailboxNode) => favoriteFolderName(favoriteFolderNames, activeAccountId, node.id) ?? folderLabel(node);

  const { notificationActions } = useMailboxNotificationActions();

  // Sidebar folder drag-and-drop (desktop fine-pointer only; phones stay as they are).
  const coarsePointer = useMediaQuery('(pointer: coarse)');
  const [draggedFolder, setDraggedFolder] = useState<Mailbox | null>(null);
  const [mvRootDropOver, setMvRootDropOver] = useState(false);
  const draggedFolderRef = useRef<Mailbox | null>(null);
  const dragPointerDownRef = useRef<{ x: number; y: number } | null>(null);
  const dragThresholdCrossedRef = useRef(false);
  const dragTouchGestureRef = useRef(false);
  const mailboxesRef = useRef(mailboxes);
  mailboxesRef.current = mailboxes;
  const folderDragEnabled = !!onMoveFolder && !isDrawer && !coarsePointer && !isCollapsed;

  const endFolderDrag = useCallback(() => {
    draggedFolderRef.current = null;
    dragPointerDownRef.current = null;
    dragThresholdCrossedRef.current = false;
    dragTouchGestureRef.current = false;
    setDraggedFolder(null);
    setMvRootDropOver(false);
  }, []);

  const movedPastThreshold = useCallback((e: Pick<React.DragEvent, "clientX" | "clientY">) => {
    if (dragThresholdCrossedRef.current) return true;
    const start = dragPointerDownRef.current;
    if (!start || !Number.isFinite(e.clientX) || !Number.isFinite(e.clientY)) return true;
    if (Math.hypot(e.clientX - start.x, e.clientY - start.y) >= FOLDER_DRAG_THRESHOLD_PX) {
      dragThresholdCrossedRef.current = true;
      return true;
    }
    return false;
  }, []);

  const folderDragValue = useMemo<FolderDragContextValue>(() => ({
    enabled: folderDragEnabled,
    draggedFolder,
    mailboxes,
    recordPointerDown: (e) => {
      if (e.pointerType === 'touch') {
        dragTouchGestureRef.current = true;
        dragPointerDownRef.current = null;
        dragThresholdCrossedRef.current = false;
        return;
      }
      if (e.pointerType) dragTouchGestureRef.current = false;
      if (dragTouchGestureRef.current) return;
      if (Number.isFinite(e.clientX) && Number.isFinite(e.clientY)) {
        dragPointerDownRef.current = { x: e.clientX, y: e.clientY };
        dragThresholdCrossedRef.current = false;
      }
    },
    clearPointerDown: (resetTouch = false) => {
      if (!draggedFolderRef.current) {
        dragPointerDownRef.current = null;
        dragThresholdCrossedRef.current = false;
        if (resetTouch) dragTouchGestureRef.current = false;
      }
    },
    isTouchGesture: () => dragTouchGestureRef.current,
    movedPastThreshold,
    startFolderDrag: (mailbox, e) => {
      if (dragTouchGestureRef.current) return;
      e.dataTransfer.setData(FOLDER_MOVE_DRAG_MIME, mailbox.id);
      e.dataTransfer.effectAllowed = 'copyMove';
      if (!dragPointerDownRef.current && Number.isFinite(e.clientX) && Number.isFinite(e.clientY) && (e.clientX !== 0 || e.clientY !== 0)) {
        dragPointerDownRef.current = { x: e.clientX, y: e.clientY };
      }
      dragThresholdCrossedRef.current = false;
      draggedFolderRef.current = mailbox;
      setDraggedFolder(mailbox);
    },
    endFolderDrag,
    dropOnParent: (newParentId) => {
      const source = draggedFolderRef.current;
      endFolderDrag();
      if (!source || !onMoveFolder) return;
      const result = onMoveFolder(source.id, newParentId);
      if (newParentId) {
        void Promise.resolve(result).then((moved) => {
          if (moved !== false) expandFolder(newParentId);
        });
      }
    },
  }), [folderDragEnabled, draggedFolder, mailboxes, movedPastThreshold, endFolderDrag, onMoveFolder, expandFolder]);

  const mvCanTakeRootDrop = !!draggedFolder && !draggedFolder.isShared && canDropFolderOnTarget(draggedFolder, null, mailboxes);

  // What is in the way of the field for a folder's name unfolds: the column, the sections,
  // the folders above it and the one it goes in.
  const namingRequest = folderNaming?.request ?? null;
  useLayoutEffect(() => {
    if (!namingRequest) return;
    if (isCollapsed) setRailOpen(true);
    if (namingRequest.kind === 'rename' && (namingRequest.section || namingRequest.targetLoginId)) return;
    setFoldersExpanded(true);
    const open = (ids: string[]) => (prev: Set<string>) => (ids.some((id) => prev.has(id)) ? new Set([...prev].filter((id) => !ids.includes(id))) : prev);
    if (useMultiAccount && activeAccountId) setCollapsedAccountGroups(open([activeAccountId]));
    const id = namingRequest.kind === 'rename' ? namingRequest.mailboxId : namingRequest.parentId;
    const node = id ? nodesById.get(id) : undefined;
    const sharedAccount = node ? (node.isShared ? node.accountId : undefined) : namingRequest.kind === 'create' ? namingRequest.accountId : undefined;
    if (sharedAccount) {
      setSharedExpanded(true);
      setCollapsedCustomFolders(open([`${SHARED_KEY_PREFIX}${activeAccountId ?? ''}`]));
      const accountNode = `shared-account-${sharedAccount}`;
      setExpandedSharedAccounts((prev) => (prev.has(accountNode) ? prev : new Set([...prev, accountNode])));
    } else {
      setCollapsedCustomFolders(open([OWN_FOLDERS_KEY, activeAccountId ?? '']));
      if (id) setMoreExpanded(true);
    }
    const above: string[] = namingRequest.kind === 'create' && id ? [id] : [];
    for (let at = node?.parentId; at && !above.includes(at); at = nodesById.get(at)?.parentId) above.push(at);
    for (const folder of above) if (!expandedFolders.has(folder)) handleToggleExpand(folder);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per name asked for
  }, [namingRequest]);

  // The folder and tag rows are memoised (MailboxTreeItem, TagItem): they get
  // handlers that keep their identity.
  const treeHandlers = useStableHandlers({
    onToggleExpand: handleToggleExpand,
    onToggleTagExpand: handleToggleTagExpand,
    onMailboxContextMenu: handleMailboxContextMenu,
  });

  const scheduledRows: ScheduledRowProps = {
    isCollapsed, mvShell, onMailboxSelect, scheduledAccountScope, scheduledTotal, scheduledTotalByAccount,
    selectedKeyword, selectedMailbox, showScheduledMailbox, t,
    onScheduledContextMenu: favoriteActions
      ? (e, favorite) => openMailboxContextMenu(e, { kind: "scheduled", favorite })
      : undefined,
  };
  const customFolders: CustomFoldersProps = {
    collapsedCustomFolders, colorfulSidebarIcons, expandedFolders, folderNaming, handleFoldersHeaderContextMenu, isCollapsed,
    onCreateFolder, t, toggleCustomFolders, treeHandlers,
  };
  const sharedSection: SharedSectionProps = {
    activeAccountId, colorfulSidebarIcons, compactSharedMailboxes, endSharedAccountDrag, expandedFolders,
    expandedSharedAccounts, expandedTags, folderNaming, handleCompactSharedContextMenu, handleSharedAccountContextMenu,
    isCollapsed, isServerScheduledNode, onTagSelect, scheduledRows, scheduledTotalByAccount, selectedKeyword,
    selectedKeywordAccountId, setRailOpen, sharedAccountDropTarget, sharedAccountMenuId,
    startSharedAccountDrag, t, toggleSharedAccount, treeHandlers,
  };
  return (
    <FolderTabMenuContext.Provider value={isEmbedded || onDeleteFolder ? openFolderTabMenu : null}>
    <FolderDragContext.Provider value={folderDragValue}>
    <FolderNamingContext.Provider value={folderNaming}>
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
      data-side-pane={mvShell ? undefined : ""}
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
        isFolderDrawer && (isEmbedded ? "absolute inset-y-0 start-0" : "fixed start-0 bottom-0 top-[var(--drawer-top)] h-auto")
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
              data-sidebar-fold=""
              title={isCollapsed ? t("expand_tooltip") : t("collapse_tooltip")}
            >
              {/* The arrows point the way the column goes; the app's global RTL mirror turns them in RTL. */}
              {isCollapsed ? <PanelLeftOpen className="w-4 h-4" /> : <PanelLeftClose className="w-4 h-4" />}
            </Button>

            {!isCollapsed && sidebarAccountSwitcher && (
              <AccountSwitcher variant="expanded" className="flex-1 hover:bg-pane-hover" />
            )}
          </div>
        </div>
      )}

      {folderHeader && (
        <FolderHeader
          modes={folderModes}
          offered={FOLDER_MODES.filter((mode) => mode !== 'unified' || unifiedOffered)}
          withShared={isEmbedded}
          open={openFolder}
          onCompose={onCompose}
        />
      )}

      {mvShell && onCompose && !folderHeader && (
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
      {!isCollapsed && client?.supportsVacationResponse?.() && <LazyVacationBanner />}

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
        onContextMenu={(e) => {
          // Another login's folders: the menu here acts on the active one's.
          if (!(e.target as Element).closest("[data-other-login]")) handleFoldersHeaderContextMenu(e);
        }}
      >
        {/* "Mark all folders as read" asks in the folders' heading, or here where they have none. */}
        {!isCollapsed && (allAccountsView || !allShown || (mvFoldersHeadless && !useMultiAccount)) && inPlace(FOLDERS_PLACE, null)}
        {favoritesShown && (
          <div data-testid="section-favorites" role="group" aria-labelledby={favoritesHeadingId}>
            {isCollapsed ? (
              <span id={favoritesHeadingId} className="sr-only">{t("favorites")}</span>
            ) : (
              <SidebarHeading label={t("favorites")} labelId={favoritesHeadingId} first />
            )}
            {favoriteEntries.map(({ id, node }) => !node ? (
              <div key={id} data-testid="favorite-folder" data-favorite-id={id}>
                {renderScheduledRow(scheduledRows, `favorite:${id}`, { favorite: true })}
              </div>
            ) : namedShortcut?.kind === "favorite" && namedShortcut.id === id && !isCollapsed ? (
              <InlineNameField
                key={node.id}
                label={tMenu("prompt_rename_favorite")}
                placeholder={folderLabel(node)}
                defaultValue={favoriteLabel(node)}
                onSave={(name) => saveFavoriteName(node, name)}
                onClose={stopShortcutNaming}
                icon={<FolderIcon id={node.id} role={node.role} isSelected={false} colorful={colorfulSidebarIcons} />}
                indent={sidebarIconStart()}
                returnFocusTo={() => rootRef.current?.querySelector<HTMLElement>(`[data-favorite-id="${CSS.escape(id)}"] button`)}
              />
            ) : (
              <Fragment key={node.id}>{inPlace(favoritePlace(node.id), <FavoriteFolderRow
                node={node}
                label={favoriteLabel(node)}
                selectedMailbox={selectedKeyword || (useMultiAccount && viewingAccountId !== null) ? "" : selectedMailbox}
                onSelect={useMultiAccount ? (mailboxId) => onAccountMailboxSelect?.(null, mailboxId) : onMailboxSelect}
                isCollapsed={isCollapsed}
                colorful={colorfulSidebarIcons}
                onContextMenu={(e, node) => handleMailboxContextMenu(e, node, true)}
              />)}</Fragment>
            ))}
          </div>
        )}
        {(unreadShown || recentShown) && (
          <FolderListSections
            sources={folderSources}
            unread={unreadShown}
            recent={recentShown}
            open={openFolder}
            first={!favoritesShown}
            isCollapsed={isCollapsed}
            colorful={colorfulSidebarIcons}
            folderCountModes={folderCountModes}
            onSelect={(source, node) => {
              if (!useMultiAccount) onMailboxSelect?.(node.id);
              else if (!source.isActive && node.isShared) onLoginSharedMailboxSelect?.(source.loginId, node.id);
              else onAccountMailboxSelect?.(source.isActive ? null : source.loginId, node.id);
            }}
            onContextMenu={treeHandlers.onMailboxContextMenu}
          />
        )}
        {unifiedSectionShown && (
          <SidebarUnifiedSection
            label={t(crossAccountActive ? "all_accounts" : "unified_mailbox")}
            expanded={unifiedExpanded}
            onToggle={toggleUnified}
            isCollapsed={isCollapsed}
            first={!shortcutsShown}
            progress={unifiedProgress}
            counts={showUnified ? unifiedCounts : []}
            selectedMailbox={selectedMailbox}
            selectedKeyword={selectedKeyword}
            colorful={colorfulSidebarIcons}
            folderCountModes={folderCountModes}
            unifiedScope={unifiedScope}
            onMailboxSelect={onMailboxSelect}
            onUnifiedContextMenu={handleUnifiedMailboxContextMenu}
            showCrossUnread={showCrossUnread}
            showCrossStarred={showCrossStarred}
            customNames={customNames}
            showCrossAll={showCrossAll}
            crossUnreadCount={crossUnreadCount}
          />
        )}

        {allAccountsView ? (
          // "All accounts" from the account menu: the merged folders, with the
          // plain folder names, in place of the account's.
          <SidebarUnifiedSection
            testId="all-accounts-folders"
            plain
            label={t("folders")}
            expanded={foldersExpanded}
            onToggle={toggleFolders}
            isCollapsed={isCollapsed}
            first
            progress={unifiedProgress}
            counts={showUnified ? unifiedCounts : []}
            selectedMailbox={selectedMailbox}
            selectedKeyword={selectedKeyword}
            colorful={colorfulSidebarIcons}
            folderCountModes={folderCountModes}
            unifiedScope={unifiedScope}
            onMailboxSelect={onMailboxSelect}
            onUnifiedContextMenu={handleUnifiedMailboxContextMenu}
            showCrossUnread={showCrossUnread}
            showCrossStarred={showCrossStarred}
            customNames={customNames}
            showCrossAll={showCrossAll}
            crossUnreadCount={crossUnreadCount}
          />
        ) : !allShown ? null : useMultiAccount ? (
          accountGroups.map(({ account, isActive, tree, shared }) => {
            const expanded = !collapsedAccountGroups.has(account.id);
            const isViewing = isActive ? viewingAccountId === null : viewingAccountId === account.id;
            return (
              renderAccountGroup({
                account, collapsedCustomFolders, colorfulSidebarIcons, connectedAccounts, customFolders,
                expanded, expandedFolders, favoritesShown: shortcutsShown, inPlace, handleFoldersHeaderContextMenu, isActive,
                isCollapsed, isViewing, onAccountMailboxSelect, onLoginSharedMailboxSelect, openFolderSettings,
                scheduledRows, selectedKeyword, selectedMailbox, shared, sharedSection,
                showUnified: showUnified && folderModes.includes('unified'), t,
                toggleAccountGroup, toggleCustomFolders, tree, treeHandlers, asRow: folderHeader,
              })
            );
          })
        ) : (
          <div onContextMenu={handleFoldersHeaderContextMenu}>
            {!mvFoldersHeadless && inPlace(FOLDERS_PLACE,
              <SidebarSectionHeader
                label={t("folders")}
                expanded={foldersExpanded}
                onToggle={toggleFolders}
                onDragHoverOpen={toggleFolders}
                rootDropAccountId={null}
                onSettings={openFolderSettings}
                settingsTitle={t('settings')}
                isCollapsed={isCollapsed}
                first={!unifiedSectionShown && !shortcutsShown}
              />,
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
                        {node.role === 'drafts' && renderScheduledRow(scheduledRows, 'scheduled')}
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
                    {!primaryTree.some((node) => node.role === 'drafts') && renderScheduledRow(scheduledRows, 'scheduled')}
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

        {allShown && !useMultiAccount && !allAccountsView && !mvFlat && renderCustomFolders(customFolders, OWN_FOLDERS_KEY, customTree, {
          selected: selectedKeyword ? "" : selectedMailbox,
          onSelect: onMailboxSelect,
        })}

        {allShown && mvFlat && !useMultiAccount && (
          <div data-mv-labels="">
            <div
              className={cn(
                "flex items-center justify-between ps-[26px] pe-3 pt-4 pb-1",
                mvRootDropOver && mvCanTakeRootDrop && cn("rounded-md", SIDEBAR_ROW_DROP),
              )}
              onDragEnter={mvCanTakeRootDrop ? (e) => {
                if (!carriesFolderMove(e)) return;
                e.preventDefault();
                e.stopPropagation();
                if (movedPastThreshold(e)) setMvRootDropOver(true);
              } : undefined}
              onDragOver={mvCanTakeRootDrop ? (e) => {
                if (!carriesFolderMove(e)) return;
                e.preventDefault();
                e.stopPropagation();
                const past = movedPastThreshold(e);
                e.dataTransfer.dropEffect = past ? "move" : "none";
                if (past !== mvRootDropOver) setMvRootDropOver(past);
              } : undefined}
              onDragLeave={mvCanTakeRootDrop ? (e) => {
                if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setMvRootDropOver(false);
              } : undefined}
              onDrop={mvCanTakeRootDrop ? (e) => {
                if (!carriesFolderMove(e)) return;
                e.preventDefault();
                e.stopPropagation();
                setMvRootDropOver(false);
                if (movedPastThreshold(e)) folderDragValue.dropOnParent(null);
                else endFolderDrag();
              } : undefined}
            >
              <span className="text-base font-medium text-foreground">{t("labels")}</span>
              <div className="flex items-center">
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
                <button
                  type="button"
                  onClick={openOrganizeSettings}
                  className="grid place-items-center w-8 h-8 rounded-full text-muted-foreground hover:text-foreground hover:bg-[var(--mv-nav-hover)] transition-colors"
                  title={t("settings")}
                  aria-label={t("settings")}
                  data-testid="mv-labels-settings"
                >
                  <Settings className="w-4 h-4" />
                </button>
              </div>
            </div>
            {newRootFolderField(folderNaming)}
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

        {tagsFirst && tagsShown && renderTags()}

        {allShown && !useMultiAccount && !allAccountsView && renderSharedSection(sharedSection, sharedAccounts, {
          expanded: sharedExpanded,
          onToggle: toggleShared,
          selected: selectedKeyword ? "" : selectedMailbox,
          onSelect: onMailboxSelect,
        })}

        {!tagsFirst && tagsShown && renderTags()}

        {!!savedSearches?.length && (
          <section aria-label={tSaved("title")}>
            {!isCollapsed && <SidebarHeading label={tSaved("title")} />}
            {savedSearches.map((search) => namedShortcut?.kind === "search" && namedShortcut.id === search.id && !isCollapsed ? (
              <InlineNameField
                key={search.id}
                label={tSaved("rename")}
                placeholder={tSaved("name")}
                defaultValue={search.name}
                onSave={(name) => onRenameSavedSearch?.(search, name)}
                onClose={stopShortcutNaming}
                icon={<Search className="size-4" />}
                indent={sidebarIconStart()}
                returnFocusTo={() => rootRef.current?.querySelector<HTMLElement>(`[data-rail-key="${CSS.escape(`saved-search:${search.id}`)}"] > button`)}
              />
            ) : (
              <Fragment key={search.id}>{inPlace(savedSearchPlace(search.id), <div className={cn("relative", !isCollapsed && "[&>div:first-child]:pe-8")}>
                <SidebarRow
                  icon={<Search className="size-4" />}
                  label={search.name}
                  onClick={() => onOpenSavedSearch?.(search)}
                  isCollapsed={isCollapsed}
                  railKey={`saved-search:${search.id}`}
                  onContextMenu={(event) => savedSearchMenu.openContextMenu(event, search)}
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
              </div>)}</Fragment>
            ))}
            <ContextMenu
              ref={savedSearchMenu.menuRef}
              isOpen={savedSearchMenu.contextMenu.isOpen}
              position={savedSearchMenu.contextMenu.position}
              onClose={savedSearchMenu.closeContextMenu}
            >
              <ContextMenuItem icon={CursorText} label={tSaved("rename_item")} onClick={() => runSavedSearchAction("rename")} />
              <ContextMenuSeparator />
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
        onOpenInTab={isEmbedded ? (folder, side) => openFolderInTab(folder, paneId, side ? "side" : "front") : undefined}
        onMarkFolderRead={onMarkFolderRead}
        onMarkFolderTreeRead={onMarkFolderTreeRead}
        onMarkAllFoldersRead={onMarkAllFoldersRead ? () => { unfoldRail(); onMarkAllFoldersRead(FOLDERS_PLACE); } : undefined}
        onEmptyFolder={onEmptyFolder}
        onEmptyUnifiedMailbox={onEmptyUnifiedMailbox}
        onCreateSubfolder={onCreateSubfolder}
        onCreateFolder={onCreateFolder}
        onRenameFolder={onRenameFolder}
        onMoveFolder={onMoveFolder ? (mailboxId, newParentId) => {
          const result = onMoveFolder(mailboxId, newParentId);
          if (newParentId) {
            void Promise.resolve(result).then((moved) => {
              if (moved !== false) expandFolder(newParentId);
            });
          }
        } : undefined}
        onDeleteFolder={onDeleteFolder ? (mailboxId) => {
          unfoldRail();
          const target = mailboxContextMenu.data;
          if (target?.kind === "account-folder" && target.folder.accountId) {
            onDeleteFolder(mailboxId, folderPlace(mailboxId, target.folder.accountId), target.folder.accountId);
            return;
          }
          onDeleteFolder(mailboxId, target?.kind === "mailbox" && target.favorite ? favoritePlace(mailboxId) : folderPlace(mailboxId));
        } : undefined}
        onShareFolder={onShareFolder}
        onImportEmail={onImportEmail}
        onRefresh={onRefreshMailboxes}
        onShowFolderHeader={headerHidden ? () => useSettingsStore.getState().updateSetting('folderHeader', true) : undefined}
        onHideSharedAccount={hideSharedAccount}
        onChangeSharedAccountIcon={changeSharedAccountIcon}
        onHideFolder={hideFolder}
        sharedAccountOrder={activeAccountId ? sharedAccountOrder : undefined}
        notifications={notificationActions}
        favorites={favoriteActions}
      />
      {iconPickerTarget && (
        <SharedAccountIconDialog
          target={iconPickerTarget}
          onClose={() => setIconPickerTarget(null)}
        />
      )}
    </div>
    </FolderNamingContext.Provider>
    </FolderDragContext.Provider>
    </FolderTabMenuContext.Provider>
  );
}

/**
 * The mail sidebar, re-rendered only when one of its props changes. The mail
 * view renders on every open and every list update; without this each of
 * those rendered the whole folder tree again. Its handlers come from
 * useStableHandlers in the mail view, so they keep their identity.
 */
export const Sidebar = memo(SidebarImpl);
