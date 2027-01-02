"use client";

import { FolderTreeChanged, trashChildren } from '@/lib/folder-trash';
import { spamApplicableIn } from "@/lib/spam-applicable";
import { useSelectionBatchActions } from "@/components/email/use-selection-batch-actions";
import { Email, ThreadGroup } from "@/lib/jmap/types";
import { MemoizedThreadListItem, type ListFolder } from "./thread-list-item";
import { useRowSlots } from "./list-row-slots";
import { TableHeader, gridStyle } from "./list-rows/table-header";
import { useListboxFocus, ROW_KEY_ATTR } from "./list-a11y";
import { useListHeadHint } from "./use-list-head-hint";
import { isAllFoldersSearchScope } from "@/lib/search-scope-folders";
import { foldersInView, isInAccountOf, sourceMailboxes } from "@/stores/email/routing";
import { MissingAccountsNotice } from "./missing-accounts-notice";
import { useStableHandlers } from "@/hooks/use-stable-handlers";
import type { Attachment } from "@/lib/jmap/types";
import type { LoadListAttachments } from "@/lib/list-attachments";
import { listRowShowsChips } from "./attachment-chips";
import { listVerificationCode } from "@/lib/verification-code";
import { EmailContextMenu } from "./email-context-menu";
import { SelectionView } from "./selection-view";
import { SelectionSummary } from "./selection-summary";
import { restoreTargetForAll } from "@/lib/trash-origin";
import { useSelectionActionList } from "./message-actions";
import { useMessageActionShortcut } from "./message-action-shortcuts";
import { useCopyToAccount, useEmailExport, requestPrint } from "@/hooks/use-message-file-actions";
import { BatchTagButton } from "./batch-tag-button";
import { cn } from "@/lib/cn";
import { cleanMailListPreview } from "@/lib/mail-list-preview";
import { Trash2, Mail, MailX, MailOpen, Loader2, SearchX, AlertTriangle, CalendarClock, CheckSquare, ShieldCheck, ShieldAlert, Archive, MoreVertical, X, FolderX, FolderInput, FishHook } from "@/components/icons";
import { createPortal } from "react-dom";
import { ContextMenu, ContextMenuItem, ContextMenuSeparator } from "@/components/ui/context-menu";
import { MoveFolderList, moveMenuIsEmpty, useMoveMenu } from "./move-target-list";
import { useChooseMoveFolder } from "./move-to-dialog";
import { pointAnchorRect } from "@/components/ui/anchored-popover";
import { resolveMoveOwnerAccountId } from "@/lib/move-targets";
import { emptyFolderLabelKey, emptyFolderPrompt, emptyTrashTreeMessage } from "@/lib/empty-folder-text";
import { currentStoreEpoch } from "@/lib/store-epoch";
import { usePluginSlotOffers } from "@/hooks/use-plugin-slot-offers";
import { useAccountStore } from "@/stores/account-store";
import { usePhishingReport } from "@/hooks/use-phishing-report";
import { memo, useState, useEffect, useLayoutEffect, useRef, useCallback, useMemo, type MouseEvent as ReactMouseEvent, type ReactElement, type SyntheticEvent } from "react";
import { Button } from "@/components/ui/button";
import { IconButton } from "@/components/ui/icon-button";
import { selectionRowCount } from "@/lib/selection-toast";
import { Spinner } from "@/components/ui/spinner";
import { EmptyState } from "@/components/ui/empty-state";
import { useArchiveActionEnabled } from "@/lib/archive-gate";
import { AskPlace, listPlace, rowPlace, selectionPlace, useMailAskHere } from "./mail-ask";
import { useRowAsk } from "@/components/ui/ask-in-place";
import { useEmailStore } from "@/stores/email-store";
import type { EmailStore } from "@/stores/email/types";
import { reloadCurrentEmailList } from "@/stores/email/reload-list";
import { resolveSelectedEmails } from "@/stores/email/source-batches";
import { removalFolder, canRemoveFromFolder } from "@/stores/email/moves";
import { type ListRow } from "@/stores/email/types";
import { useRemoveFromFolder } from "@/hooks/use-remove-from-folder";
import { useShallow } from "zustand/react/shallow";
import { useAuthStore } from "@/stores/auth-store";
import { useOpenEmailInWindow } from "@/hooks/use-popouts-available";
import { useIsEmbedded } from "@/hooks/use-is-embedded";
import { formatFileSize } from "@/lib/file-size";
import { useSettingsStore } from "@/stores/settings-store";
import { useListRowShape } from "@/hooks/use-list-row-shape";
import { MailListRowsSkeleton, type MailRowShape } from "@/components/boot-skeleton/mail-skeleton";
import { DEFAULT_DENSITY, densityShowsAttachmentChips, type Density } from "@/lib/density";
import type { SortLevel } from "@/lib/message-list-order";
import { useUIStore } from "@/stores/ui-store";
import { useMessageListTabsStore } from "@/stores/message-list-tabs-store";
import { emailKeyFor, groupEmailsByThread, sortThreadGroups, threadKeyFor, getThreadTagIds } from "@/lib/thread-utils";
import { actionKeyFor } from "@/lib/mail-origin";
import { messageMatcher, singleEmailMatcher } from "@/stores/email/row-patches";
import { listRowWhere } from "@/stores/email/row-where";
import { captureOpenFolder, hasOldRows } from "@/stores/email/list-requests";
import { rowMessages } from "@/lib/conversation-row";
import { useContextMenu } from "@/hooks/use-context-menu";
import { useMenuTarget } from "@/hooks/use-menu-target";
import { isFullCatalogReady, waitForFullCatalog } from "@/i18n/catalog-ready";
import { useTranslations } from "next-intl";
import { RowTranslatorsProvider } from "./row-translators";
import { localizeMailboxName } from "@/lib/mailbox-label";
import { toast } from "@/stores/toast-store";
import { useVirtualizer } from "@tanstack/react-virtual";
import { measureVisibleRow } from "@/lib/virtual-row-measure";
import { TagDisplaySourceContext, useMeasuredTagDisplaySource } from "@/hooks/use-tag-display";
import { SearchChips } from "@/components/search/search-chips";
import { isFilterEmpty, DEFAULT_SEARCH_FILTERS } from "@/lib/jmap/search-utils";
import { getRuleAccountAddresses, resolveQuickRuleTarget } from "@/lib/filters/quick-rule-target";
import { emitThreadExpand } from "@/lib/plugin-thread-expand";
import { comparableAddress } from "@/lib/rfc5322-mailbox";
import { PluginSlot } from "@/components/plugins/plugin-slot";
import { PluginListFilters, useFolderListFiltered } from "./plugin-list-filters";
import { TeamListFilters } from "@/components/team-mailboxes/team-list-filters";
import { UNIFIED_TEAM_FILTER_KEY, useTeamListFilter } from "@/lib/team-mailboxes/list-filter";
import { PluginActions, PluginMenuSection, useFolderAccountKind } from "@/components/plugins/plugin-actions";
import { useUnreadFirstSection } from "@/hooks/use-unread-first-section";
import { useTimeoutWhileMounted } from "@/hooks/use-timeout-while-mounted";
import { usesPagedList } from "@/lib/accessibility-settings";
import { unreadSectionRowCount, unreadSectionSize, unreadSectionStep } from "@/lib/unread-first";
import type { OpenableEmail } from "@/lib/plugin-sandbox/open-email";
import { MvListSectionHeader } from "./mv-list-section-header";
import { ListDateGroupHeader, LIST_DATE_GROUP_HEADER_HEIGHT } from "./list-date-group-header";
import { applyListOrder, useListSortable } from "./mail-list-menus";
import { listGroupLabel, sectionThreads, type ListSection } from "@/lib/list-date-groups";
import { getEffectiveTimeZone, getWallClock } from "@/lib/timezone";
import { getEffectiveLocale } from "@/i18n/detect-locale";
import { resolveDateLocale } from "@/lib/date-format";
import { PluginSearchResults } from "./plugin-search-results";
import { FolderRetentionLine } from "./retention-notice";
import { useMoveFolders, useMoveUnavailableHint } from "@/hooks/use-move-folders";
import { canExport, canPrint, deviceSubjectOf } from "@/lib/device-policy";
import "@/lib/mail-list-motion";
import { noteMailContentPainted } from "@/lib/plugin-sandbox/start-gate";
import { useEmailStoreApi, useIsFolderTab } from "@/hooks/use-email-store-api";

interface EmailListProps {
  /** What a right-click on the space below the rows offers, after Select all: the list's own menu (MailListMenuEntries). */
  spaceMenu?: (close: () => void) => React.ReactNode;
  emails: Email[];
  /** emailKeyFor of the open message: ids repeat across accounts. */
  selectedEmailKey?: string;
  onEmailSelect?: (email: Email) => void;
  /** Opens a message a plugin's search result names (PluginSearchResults). */
  onOpenSearchResult?: (email: OpenableEmail) => void;
  /** Opens the message on its source. */
  onViewSource?: (email: Email) => void;
  /** A mouse was pressed on a row: the click that follows will open it. */
  onEmailPrefetch?: (email: Email) => void;
  onEmailDoubleClick?: (email: Email) => void;
  /**
   * Tabs only: opens a message in a tab of its own, behind this one for a middle click, or
   * in the pane beside. The list and its selection stay as they are.
   */
  onOpenInTab?: (email: Email, where: "background" | "front" | "side") => void;
  /** Mountain View: search for the mail a sender has sent, from the row menu. */
  onFindFromSender?: (sender: { name: string; email: string }) => void;
  className?: string;
  isLoading?: boolean;
  hasMore?: boolean;
  isLoadingMoreItems?: boolean;
  onOpenConversation?: (thread: ThreadGroup) => void;
  /**
   * The reading pane shows the whole conversation: a row opens its newest
   * message there instead of unfolding the thread in the list.
   */
  conversationInReader?: boolean;
  onReply?: (email: Email) => void;
  onReplyAll?: (email: Email) => void;
  onForward?: (email: Email) => void;
  onReplyWithAttachments?: (email: Email, all: boolean) => void;
  onForwardAsAttachment?: (email: Email) => void;
  onBatchForwardAsAttachment?: () => void;
  /** The empty search state's "Clear search". */
  onClearSearch?: () => void;
  /** The empty Drafts folder's "Compose". */
  onCompose?: () => void;
  /** Retries loading the message list after a load error. */
  onRetry?: () => void;
  /** A row was ticked or unticked by hand (checkbox, Ctrl/Shift+click, a click in selection mode). */
  onRowTick?: (email: Email) => void;
  /** `conversation`: every message of a conversation row, which the change covers. */
  onMarkAsRead?: (email: Email, read: boolean, conversation?: Email[]) => void;
  /** `conversation`: every message of a conversation row; a starred row unstars them all (#1985). */
  onToggleStar?: (email: Email, conversation?: Email[]) => void;
  onTogglePinned?: (email: Email, conversation?: Email[]) => void;
  onDelete?: (email: Email, conversation?: Email[]) => void;
  onArchive?: (email: Email, conversation?: Email[]) => void;
  /**
   * `emailKey` (emailKeyFor of the row) tells namesakes in other accounts apart.
   * `conversation`: every message of a conversation row, which the change covers.
   */
  onSetTag?: (emailId: string, tagId: string | null, emailKey?: string, conversation?: Email[]) => void;
  onMoveToMailbox?: (emailId: string, mailboxId: string, emailKey?: string, conversation?: Email[]) => void;
  onMarkAsSpam?: (email: Email, conversation?: Email[]) => void;
  onUndoSpam?: (email: Email, conversation?: Email[]) => void;
  onOpenAttachment?: (email: Email, attachment: Attachment) => void;
  loadAttachments?: LoadListAttachments;
  onEditDraft?: (email: Email) => void;
  /** In Sent: a new message filled in as this one went out (#1781). */
  onEditAsNew?: (email: Email) => void;
  isScheduledView?: boolean;
  onLoadMoreScheduled?: () => void;
  onCancelScheduledForEdit?: (email: Email) => void | Promise<void>;
  /** Stop a scheduled message from going out; it goes back to Drafts. */
  onCancelScheduledSend?: (email: Email) => void | Promise<void>;
  onRescheduleScheduled?: (email: Email) => void | Promise<void>;
  /**
   * Mountain View folds the batch verbs into the single toolbar above the
   * list, so the separate bar that would otherwise slide in here is redundant.
   */
  hideBatchToolbar?: boolean;
  /**
   * The empty reading pane's slot for the selection: the list draws the
   * selection's count and buttons there too (mail-10).
   */
  selectionPaneHost?: HTMLElement | null;
}

/**
 * What the virtual list draws: a row, in the "Unread first" inbox a
 * section's header and the line an empty Unread section shows, or with
 * "Group by date" a date group's header.
 */
type ListItem =
  | { kind: 'row'; thread: ThreadGroup }
  | { kind: 'header'; section: 'unread' | 'rest' }
  // `id` tells apart two runs of the same group, should the order ever split one.
  | { kind: 'date-header'; group: ListSection['key']; label?: string; id: string }
  | { kind: 'unread-empty' };

/** The most messages "Select all N conversations" loads to tick them (mail-p2-11). */
const SELECT_ALL_LIMIT = 5000;

/** Below this width the batch toolbar drops its labels (see batchNarrow). */
const BATCH_TOOLBAR_WIDE = 640;

/** Rows drawn beyond each edge of the screen, so scrolling never shows a gap. */
const LIST_OVERSCAN = 5;
/** The same for the list's first draw, which waits for every row it draws. */
const FIRST_DRAW_OVERSCAN = 1;

// Declared out here so re-renders of the list keep the same element. Inside
// EmailList every render made a new component, which remounted the skeleton
// each time the store changed while a list loaded.
function LoadingSkeleton({ shape, density, preview }: { shape: MailRowShape; density: Density; preview: boolean }) {
  // The page skeleton's rows (components/boot-skeleton), so the list the app
  // draws while it loads is the one the server painted before it started.
  return <MailListRowsSkeleton shape={shape} density={density} preview={preview} className="contents" />;
}

/** The reading pane's selection view asks where no bar above the list does (`at`). */
function SelectionPanePlace({ at, children }: { at: string | null; children: ReactElement }) {
  return at === null ? children : <AskPlace at={at} className="border-b border-border px-4">{children}</AskPlace>;
}

/** Newest first. */
const NO_ORDER: SortLevel[] = [];

/** No folded date groups. */
const NO_GROUPS: ReadonlySet<string> = new Set();

/**
 * How long the last folder's rows stay on screen while the next folder loads
 * before the skeleton rows replace them.
 */
const SWITCH_SKELETON_DELAY_MS = 300;

/** Rows per page in simple mode's paged list. */
const LIST_PAGE_SIZE = 50;
/** The stores whose list was shown paged, so without the Unread section: it is loaded again when paging ends. */
const shownPaged = new WeakSet<object>();

export const EmailList = memo(function EmailList({
  emails,
  spaceMenu,
  selectedEmailKey,
  onEmailSelect,
  onOpenSearchResult,
  onViewSource,
  onEmailPrefetch,
  onEmailDoubleClick,
  onOpenInTab,
  onFindFromSender,
  className,
  isLoading: isLoadingList = false,
  hasMore,
  isLoadingMoreItems,
  onOpenConversation,
  conversationInReader = false,
  onReply,
  onReplyAll,
  onForward,
  onReplyWithAttachments,
  onForwardAsAttachment,
  onBatchForwardAsAttachment,
  onClearSearch,
  onCompose,
  onRetry,
  onRowTick,
  onMarkAsRead,
  onToggleStar,
  onTogglePinned,
  onDelete,
  onArchive,
  onSetTag,
  onMarkAsSpam,
  onUndoSpam,
  onOpenAttachment,
  loadAttachments,
  onMoveToMailbox,
  onEditDraft,
  onEditAsNew,
  isScheduledView = false,
  hideBatchToolbar = false,
  onLoadMoreScheduled,
  onCancelScheduledForEdit,
  onCancelScheduledSend,
  onRescheduleScheduled,
  selectionPaneHost = null,
}: EmailListProps) {
  const emailStore = useEmailStoreApi();
  // Rows of the folder before, in sight for a moment while this one's list loads, but not to be used.
  const hasRowsLeft = useEmailStore(hasOldRows);
  // It loads then, whatever a delete or a mark that ends meanwhile says of the store.
  const listOnItsWay = useEmailStore((state) => state.oldRows === 'loading' && !state.isScheduledView);
  const isLoading = isLoadingList || listOnItsWay;
  const isFolderTab = useIsFolderTab();
  const t = useTranslations('email_list');
  const tContextMenu = useTranslations('context_menu');
  const openInWindow = useOpenEmailInWindow();
  const tSidebar = useTranslations('sidebar');
  const tListExtra = useTranslations('mail_list_extra');
  const tRoot = useTranslations();
  const tNotifications = useTranslations('notifications');
  const tUnread = useTranslations('account_unread');
  const mountainViewList = useSettingsStore((state) => state.interfaceLayout === 'mountain-view');
  const isEmbeddedList = useIsEmbedded();

  const { client, activeAccountId } = useAuthStore(useShallow((state) => ({
    client: state.client,
    activeAccountId: state.activeAccountId,
  })));
  const {
    selectedEmailKeys,
    clearSelection,
    loadMoreEmails,
    hasMoreEmails,
    isLoadingMore,
    mailboxes,
    accountMailboxes,
    accountSharedMailboxes,
    viewingAccountId,
    selectedMailbox,
    emptyMailbox,
    expandedThreadIds,
    threadEmailsCache,
    isLoadingThread,
    toggleThreadExpansion,
    fetchThreadEmails,
    autoMarkExpandedThreadAsRead,
    collapseAllThreads,
    threadEmailCounts,
    draftThreads,
    searchFilters,
    setSearchFilters,
    clearSearchFilters,
    advancedSearch,
    searchQuery,
    isUnifiedView,
    unifiedRole,
    listError,
    unifiedErrors,
  } = useEmailStore(useShallow((state) => ({
    selectedEmailKeys: state.selectedEmailKeys,
    clearSelection: state.clearSelection,
    loadMoreEmails: state.loadMoreEmails,
    hasMoreEmails: state.hasMoreEmails,
    isLoadingMore: state.isLoadingMore,
    mailboxes: state.mailboxes,
    accountMailboxes: state.accountMailboxes,
    accountSharedMailboxes: state.accountSharedMailboxes,
    viewingAccountId: state.viewingAccountId,
    selectedMailbox: state.selectedMailbox,
    emptyMailbox: state.emptyMailbox,
    expandedThreadIds: state.expandedThreadIds,
    threadEmailsCache: state.threadEmailsCache,
    isLoadingThread: state.isLoadingThread,
    toggleThreadExpansion: state.toggleThreadExpansion,
    fetchThreadEmails: state.fetchThreadEmails,
    autoMarkExpandedThreadAsRead: state.autoMarkExpandedThreadAsRead,
    collapseAllThreads: state.collapseAllThreads,
    threadEmailCounts: state.threadEmailCounts,
    draftThreads: state.draftThreads,
    searchFilters: state.searchFilters,
    setSearchFilters: state.setSearchFilters,
    clearSearchFilters: state.clearSearchFilters,
    advancedSearch: state.advancedSearch,
    searchQuery: state.searchQuery,
    isUnifiedView: state.isUnifiedView,
    unifiedRole: state.unifiedRole,
    listError: state.listError,
    unifiedErrors: state.unifiedErrors,
  })));

  // Folders of the account currently being browsed: folder ids repeat across
  // logins (e.g. every Stalwart account has Trash id "d"), so looking up
  // `selectedMailbox` in `state.mailboxes` would read the primary account's
  // folder count when viewing a secondary account (#2214).
  const viewMailboxes = useMemo(
    () => foldersInView({ viewingAccountId, accountMailboxes, accountSharedMailboxes, mailboxes }),
    [viewingAccountId, accountMailboxes, accountSharedMailboxes, mailboxes],
  );

  const handleRetry = useCallback(() => {
    if (onRetry) {
      onRetry();
      return;
    }
    if (client) reloadCurrentEmailList(emailStore.getState, client, { isScheduledView });
  }, [emailStore, onRetry, client, isScheduledView]);

  // In aggregate role-views (e.g. "All Junk") the selected mailbox is virtual, so
  // there is no concrete mailbox to read the role from. Fall back to the unified
  // role so contextual actions (e.g. mark-as-spam ↔ not-spam) behave as if inside
  // that role's folder.
  const effectiveMailboxRole =
    viewMailboxes.find(m => m.id === selectedMailbox)?.role
    ?? (isUnifiedView ? (unifiedRole ?? undefined) : undefined);
  // Spam is pointless on your own outgoing mail, as in the context menu.
  const spamApplicable = spamApplicableIn(effectiveMailboxRole);
  // Conversations with a reply saved as a draft (#1798). Not in Drafts,
  // whose rows are the drafts.
  const replyDraftThreadIds = useMemo(
    () => (effectiveMailboxRole === 'drafts' ? new Set<string>() : new Set(draftThreads.values())),
    [draftThreads, effectiveMailboxRole],
  );
  // They are the open folder's account's; a search over several lists rows of the others too.
  const hasReplyDraft = (email: Email): boolean => {
    if (!replyDraftThreadIds.has(email.threadId) || email.keywords?.$draft) return false;
    const folder = viewMailboxes.find((m) => m.id === selectedMailbox);
    return !folder || isInAccountOf(emailStore.getState(), email, folder);
  };

  // The folder the rows on screen were fetched for, taken when the rows
  // change. A click on another folder changes the selection at once while
  // the old rows stay until the new ones come: with the selected folder the
  // rows re-rendered then, in the click's own render pass, and drew their
  // senders as the new folder's recipients (or the other way round).
  // eslint-disable-next-line react-hooks/exhaustive-deps -- taken with the rows, on purpose
  const rowsView = useMemo(() => ({ mailboxId: selectedMailbox, isUnifiedView, unifiedRole }), [emails]);
  const rowsRole = viewMailboxes.find((m) => m.id === rowsView.mailboxId)?.role
    ?? (rowsView.isUnifiedView ? (rowsView.unifiedRole ?? undefined) : undefined);
  // By value: rowsView is a new object with every page of rows, and a new
  // folder object drew every row on screen again for each page loaded while
  // scrolling a large folder.
  const listFolder = useMemo<ListFolder>(() => ({ mailboxId: rowsView.mailboxId, role: rowsRole }), [rowsView.mailboxId, rowsRole]);

  const disableThreading = useSettingsStore((state) => state.disableThreading);
  // The order the current folder view was fetched in (#718), so thread
  // grouping mirrors the server order instead of re-sorting the page by date.
  // Search results and cross-account views are always chronological.
  const fetchedListOrder = useEmailStore((state) => state.listOrder);
  const keepServerTextOrder = useEmailStore((state) => state.listKeepsServerTextOrder);
  const crossView = useEmailStore((state) => state.crossView);
  // The row opened last stays where it was clicked while that order would
  // move it (e.g. read in "unread first").
  const listHold = useEmailStore((state) => state.listHold);
  const selectedKeyword = useEmailStore((state) => state.selectedKeyword);
  const selectedKeywordAccountId = useEmailStore((state) => state.selectedKeywordAccountId);
  const searchMailboxId = useEmailStore((state) => state.searchMailboxId);
  const activeTabId = useMessageListTabsStore((state) => state.activeTabId);

  const allThreadGroups = useMemo(() => {
    const listOrder = searchQuery || crossView || !isFilterEmpty(searchFilters) ? [] : fetchedListOrder;
    const groups = groupEmailsByThread(emails, disableThreading || isScheduledView, threadEmailCounts);
    return sortThreadGroups(groups, listOrder, { keepServerTextOrder, held: listHold?.keywords });
  }, [emails, disableThreading, isScheduledView, threadEmailCounts, fetchedListOrder, keepServerTextOrder, searchQuery, crossView, searchFilters, listHold]);

  // Mountain View's "Unread first" inbox: the Unread section's conversations
  // go first, under a header each section has, and a folded section's rows
  // leave the list. A conversation with a message in the section is the
  // section's.
  const unreadSection = useUnreadFirstSection();
  const unreadCollapsed = useSettingsStore((state) => state.mvUnreadSectionCollapsed);
  const restCollapsed = useSettingsStore((state) => state.mvEverythingElseCollapsed);
  const updateSetting = useSettingsStore((state) => state.updateSetting);
  // Paging through the Unread section (#1791): the arrows next to its count.
  const unreadPageSize = useSettingsStore((state) => unreadSectionSize(state.mvUnreadSectionSize));
  const pageUnreadSection = useEmailStore((state) => state.pageUnreadSection);
  const unreadPaging = useMemo(() => {
    if (!unreadSection || !client) return null;
    const newer = unreadSectionStep(unreadSection, unreadPageSize, 'newer') !== null;
    const older = unreadSectionStep(unreadSection, unreadPageSize, 'older') !== null;
    if (!newer && !older) return null;
    return {
      onNewer: newer ? () => pageUnreadSection(client, 'newer') : undefined,
      onOlder: older ? () => pageUnreadSection(client, 'older') : undefined,
    };
  }, [unreadSection, unreadPageSize, client, pageUnreadSection]);
  const sections = useMemo(() => {
    if (!unreadSection) return null;
    const unread: ThreadGroup[] = [];
    const rest: ThreadGroup[] = [];
    for (const group of allThreadGroups) {
      (group.emails.some((email) => unreadSection.ids.has(email.id)) ? unread : rest).push(group);
    }
    return { unread, rest };
  }, [allThreadGroups, unreadSection]);

  // What the list shows: another folder, tag, account, unified view or
  // plugin tab, or another search, is another view.
  const searching = !!searchQuery.trim() || !isFilterEmpty(searchFilters);
  const placeKey = JSON.stringify([
    activeAccountId,
    viewingAccountId,
    selectedMailbox,
    selectedKeyword,
    selectedKeywordAccountId,
    isUnifiedView && (crossView ?? unifiedRole),
    isScheduledView,
    activeTabId,
  ]);
  const viewKey = JSON.stringify([
    placeKey,
    // The scope only matters while a search runs; the dropdown alone does not
    // change the list.
    searching && [searchQuery, searchFilters, searchMailboxId],
  ]);

  // Rows loaded for the folder (tag, account, view) that was open before
  // belong to that folder. While the next one loads they stay as they are
  // for a moment, so a quick switch shows no spinner, and then give way to
  // the skeleton rows. A reload of the open folder (after a delete or move)
  // keeps its rows under the loading overlay. A new search in the same
  // folder counts as a reload: its results replace the old ones in place.
  // Rows belong to the folder that was open when they arrived; the folder
  // changes a moment before its load starts, with the old rows still shown.
  const [shownRows, setShownRows] = useState({ emails, placeKey });
  if (!isLoading && emails !== shownRows.emails) setShownRows({ emails, placeKey });
  const switchingPlace = isLoading && emails.length > 0 && placeKey !== shownRows.placeKey;
  const [skeletonPlaceKey, setSkeletonPlaceKey] = useState<string | null>(null);
  useEffect(() => {
    if (!switchingPlace) {
      setSkeletonPlaceKey(null);
      return;
    }
    const timer = setTimeout(() => setSkeletonPlaceKey(placeKey), SWITCH_SKELETON_DELAY_MS);
    return () => clearTimeout(timer);
  }, [switchingPlace, placeKey]);
  // The first list drawn (rows, or the empty folder) lets the plugins start (start-gate.ts).
  useEffect(() => { if (!isLoading) noteMailContentPainted(); }, [isLoading]);
  const showSkeleton = isLoading && (emails.length === 0 || (switchingPlace && skeletonPlaceKey === placeKey));
  const showLoadingOverlay = isLoading && emails.length > 0 && !switchingPlace;
  // The mouse passes through the rows left, and a press by key ends here.
  const refuse = hasRowsLeft ? (event: SyntheticEvent) => { event.preventDefault(); event.stopPropagation(); } : undefined;

  // "Group by sort order": headers for Today, Yesterday, the weekdays, Last week,
  // Last month and Older while the list runs by date, else for each sender, subject,
  // size or state it is sorted by. Search, filter and cross-account lists are always
  // newest first. The "Unread first" sections, the Scheduled view and simple mode's
  // paged list keep their rows.
  const groupListByDate = useSettingsStore((state) => state.groupListByDate);
  const paged = useSettingsStore(usesPagedList);
  // A list loaded with the Unread section holds only part of the unread mail:
  // load it again without the section once the list is paged.
  const plainList = useEmailStore((state) => !state.searchQuery && isFilterEmpty(state.searchFilters) && !state.selectedKeyword && !state.isUnifiedView && !state.isScheduledView);
  const loadedWithSection = useEmailStore((state) => !!state.unreadSection && state.unreadSection.mailboxId === state.selectedMailbox);
  // And with it again once the list is no longer paged, which can be a visit to Settings later.
  useEffect(() => {
    if (paged) shownPaged.add(emailStore);
    if (!plainList || !client) return;
    if (paged ? loadedWithSection : shownPaged.delete(emailStore)) void emailStore.getState().fetchEmails(client, selectedMailbox, { background: true });
  }, [paged, plainList, loadedWithSection, client, emailStore, selectedMailbox]);
  const timeZoneSetting = useSettingsStore((state) => state.timeZone);
  const dateLocale = useSettingsStore((state) => state.dateLocale);
  const listOrder = searchQuery || crossView || !isFilterEmpty(searchFilters) ? NO_ORDER : fetchedListOrder;
  const dateGrouped = groupListByDate && !unreadSection && !isScheduledView && !paged;
  // eslint-disable-next-line react-hooks/exhaustive-deps -- follows the setting
  const dateTimeZone = useMemo(() => getEffectiveTimeZone(), [timeZoneSetting]);
  // Weekday names follow the date locale setting, else the UI language.
  const uiLocale = getEffectiveLocale();
  const dateGroupLocale = resolveDateLocale(dateLocale, uiLocale === 'en' ? 'en-US' : uiLocale);
  // The groups move on at midnight, with the first render after it.
  const today = dateGrouped ? Object.values(getWallClock(new Date(), dateTimeZone)).slice(0, 3).join('-') : '';
  const dateSections = useMemo(
    () => (dateGrouped
      ? sectionThreads(allThreadGroups, { now: new Date(), timeZone: dateTimeZone, order: listOrder })
      : null),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `today` stands for the date taken inside
    [dateGrouped, allThreadGroups, dateTimeZone, listOrder, today],
  );
  // Folded date groups, for the view they were folded in: another folder,
  // search or tab opens with every group open.
  const [foldedDates, setFoldedDates] = useState<{ view: string; groups: ReadonlySet<string> }>({ view: '', groups: NO_GROUPS });
  const collapsedDateGroups = foldedDates.view === viewKey ? foldedDates.groups : NO_GROUPS;
  const toggleDateGroup = useCallback((group: string) => {
    setFoldedDates((prev) => {
      const groups = new Set(prev.view === viewKey ? prev.groups : []);
      if (!groups.delete(group)) groups.add(group);
      return { view: viewKey, groups };
    });
  }, [viewKey]);
  const threadGroups = useMemo(() => {
    if (sections) return [...(unreadCollapsed ? [] : sections.unread), ...(restCollapsed ? [] : sections.rest)];
    if (dateSections) return dateSections.flatMap((section) => (collapsedDateGroups.has(section.key) ? [] : section.threads));
    return allThreadGroups;
  }, [sections, unreadCollapsed, restCollapsed, dateSections, collapsedDateGroups, allThreadGroups]);
  const { items, itemOfThread } = useMemo(() => {
    const items: ListItem[] = [];
    const itemOfThread: number[] = [];
    const addRows = (groups: ThreadGroup[]) => {
      for (const thread of groups) {
        itemOfThread.push(items.length);
        items.push({ kind: 'row', thread });
      }
    };
    if (dateSections) {
      const runs = new Map<string, number>();
      for (const section of dateSections) {
        const run = runs.get(section.key) ?? 0;
        runs.set(section.key, run + 1);
        items.push({ kind: 'date-header', group: section.key, label: section.label, id: run ? `${section.key}:${run}` : section.key });
        if (!collapsedDateGroups.has(section.key)) addRows(section.threads);
      }
      return { items, itemOfThread };
    }
    if (!sections) {
      addRows(threadGroups);
      return { items, itemOfThread };
    }
    items.push({ kind: 'header', section: 'unread' });
    if (!unreadCollapsed) {
      if (sections.unread.length === 0) items.push({ kind: 'unread-empty' });
      addRows(sections.unread);
    }
    items.push({ kind: 'header', section: 'rest' });
    if (!restCollapsed) addRows(sections.rest);
    return { items, itemOfThread };
  }, [sections, dateSections, collapsedDateGroups, threadGroups, unreadCollapsed, restCollapsed]);
  const sectionRowCount = useMemo(() => unreadSectionRowCount(emails, unreadSection), [emails, unreadSection]);
  const totalEmails = useEmailStore((state) => state.totalEmails);

  const { contextMenu, openContextMenu, openContextMenuFrom, closeContextMenu, menuRef } = useContextMenu<Email>();
  const archiveActionEnabled = useArchiveActionEnabled();
  /**
   * The row the menu was opened on, as the list currently has it. The menu holds
   * the message it was handed when it opened, but tags can be applied from
   * inside it without dismissing it, so what it draws has to keep up.
   */
  // The live copy of the row the menu was opened on, by its key: in a merged
  // view the bare id is also another account's message, and every action of
  // the menu would go to that namesake instead.
  // The message of the row an element is in: of a conversation its newest, as a double click opens.
  const tickedBeforeShift = useRef<Pick<EmailStore, "selectedEmailKeys" | "lastSelectedEmailKey" | "selectionFocus"> | null>(null);
  const emailOfRowAt = (target: EventTarget): Email | undefined => {
    const key = target instanceof Element ? target.closest(`[${ROW_KEY_ATTR}]`)?.getAttribute(ROW_KEY_ATTR) : null;
    if (!key || hasOldRows(emailStore.getState())) return undefined;
    const isRow = (email: Email) => emailKeyFor(email) === key;
    return threadGroups.map((group) => group.latestEmail).find(isRow)
      ?? emails.find(isRow)
      ?? [...threadEmailsCache.values()].flat().find(isRow);
  };
  // The message is one of the folder left, also when the next one's rows are there at once.
  useEffect(() => { closeContextMenu(); }, [placeKey, closeContextMenu]);
  const contextMenuEmail = contextMenu.data
    ? emails.find(singleEmailMatcher(contextMenu.data.id, actionKeyFor(contextMenu.data))) ?? contextMenu.data
    : null;
  // A conversation row's menu marks the whole conversation read or unread, and
  // offers what its bold type says: unread while any message is (#1683).
  const [menuConversationKey, setMenuConversationKey] = useState<string | null>(null);
  const listSpace = useContextMenu<null>();
  const tShortcuts = useTranslations('shortcuts.global');
  const listSpaceTarget = useMenuTarget(listSpace);
  const openRowContextMenu = useCallback((e: ReactMouseEvent, email: Email, conversationKey?: string) => {
    // By the menu key, on a row that has the focus.
    if (hasOldRows(emailStore.getState())) return;
    setMenuConversationKey(conversationKey ?? null);
    openContextMenu(e, email);
  }, [openContextMenu, emailStore]);
  const openMenuFrom: typeof openContextMenuFrom = (...args) => {
    setMenuConversationKey(null);
    openContextMenuFrom(...args);
  };
  const contextMenuConversation = menuConversationKey && contextMenuEmail
    ? allThreadGroups.find((group) => group.threadKey === menuConversationKey
      && group.emails.some(messageMatcher(contextMenuEmail))) ?? null
    : null;
  // The conversation rule for what the menu's own row actions take (lib/conversation-row.ts).
  const rowWhere = () => listRowWhere(emailStore.getState, client);
  /**
   * Whose sender the menu's Rules entry uses: every selected message, or the
   * row's own message. A thread row whose newest message is the user's own
   * reply takes the newest one someone else sent, when the thread has it
   * loaded; otherwise the entry offers no sender rules.
   */
  const ruleEmails = useMemo(() => {
    if (!contextMenuEmail) return undefined;
    if (selectedEmailKeys.has(emailKeyFor(contextMenuEmail)) && selectedEmailKeys.size > 1) {
      return emails.filter((email) => selectedEmailKeys.has(emailKeyFor(email)));
    }
    // The account's own addresses only: another signed-in account's mail is a sender here.
    const own = getRuleAccountAddresses(resolveQuickRuleTarget(emailStore.getState, contextMenuEmail)).own;
    const isOwn = (email: Email) =>
      (email.from ?? []).length > 0 && (email.from ?? []).every((f) => own.has(comparableAddress(f.email)));
    if (!isOwn(contextMenuEmail)) return undefined;
    const thread = threadGroups.find((group) => emailKeyFor(group.latestEmail) === emailKeyFor(contextMenuEmail));
    if (!thread) return undefined;
    const newestOther = [...(threadEmailsCache.get(thread.threadKey) ?? []), ...thread.emails]
      .filter((email) => !isOwn(email))
      .sort((a, b) => Date.parse(b.receivedAt) - Date.parse(a.receivedAt))[0];
    return newestOther ? [newestOther] : undefined;
  }, [emailStore, contextMenuEmail, selectedEmailKeys, emails, threadGroups, threadEmailsCache]);
  const { ask, around } = useMailAskHere();

  // "Copy to" lists the folders of the other connected accounts. Only with
  // more than one account connected; the menu's own account is left out.
  const { ownTarget, copyTargets, copyToAccount } = useCopyToAccount(contextMenuEmail, contextMenu.isOpen);
  // Export, Print and View source from the row (R6), as the reader has them.
  const exportEmail = useEmailExport();

  const [isProcessing, setIsProcessing] = useState(false);
  // The selection view's More actions opens only that part of the selection's menu.
  const [menuSection, setMenuSection] = useState<'all' | 'more' | 'rules'>('all');
  // The selection bar's ⋮ lists the bar's plugin buttons that didn't fit, at its end.
  const [menuFromBatchBar, setMenuFromBatchBar] = useState(false);
  const batchBarRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!contextMenu.isOpen) { setMenuSection('all'); setMenuFromBatchBar(false); }
  }, [contextMenu.isOpen]);
  const later = useTimeoutWhileMounted();
  const parentRef = useRef<HTMLDivElement>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const inRow = useRowAsk(ask, (at) => (at.startsWith('row:')
    ? parentRef.current?.querySelector<HTMLElement>(`[${ROW_KEY_ATTR}="${CSS.escape(at.slice(4))}"]`)
    : at.startsWith('list:') ? parentRef.current : null));
  const sortableColumn = useListSortable(effectiveMailboxRole);
  const batchToolbarRef = useRef<HTMLDivElement>(null);
  // The batch toolbar sits above the scroll container, so as it animates
  // open it shrinks the list and would shove every row downwards. Feed each
  // height change back into scrollTop so the rows stay put on screen (and
  // slide back when the toolbar collapses again).
  //
  // Except at the very top: there are no rows above to hold steady, so the
  // compensation just scrolls the first message underneath the toolbar and
  // reads as the toolbar covering the message you selected. Let the list
  // move down there instead.
  useEffect(() => {
    const toolbar = batchToolbarRef.current;
    if (!toolbar || typeof ResizeObserver === 'undefined') return;
    let lastHeight = toolbar.getBoundingClientRect().height;
    const observer = new ResizeObserver((entries) => {
      const { width, height } = entries[0]?.contentRect ?? toolbar.getBoundingClientRect();
      // Behind another tab nothing has a size: the bar didn't close, and the list keeps its place.
      if (width === 0) return;
      const delta = height - lastHeight;
      lastHeight = height;
      const list = parentRef.current;
      if (!list || delta === 0) return;
      if (delta > 0 && list.scrollTop <= 0) return;
      list.scrollTop = Math.max(0, list.scrollTop + delta);
    });
    observer.observe(toolbar);
    return () => observer.disconnect();
  }, []);
  // A narrow list (folder sidebar open, phones) has no room for the batch
  // toolbar's labels: "Clear selection" becomes an icon, instead of wrapping
  // into the other buttons. Plugin buttons fold by the room left (PluginActions `fold`).
  const [batchNarrow, setBatchNarrow] = useState(false);
  useEffect(() => {
    const toolbar = batchToolbarRef.current;
    if (!toolbar || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver((entries) => {
      const width = entries[0]?.contentRect.width ?? toolbar.getBoundingClientRect().width;
      if (width > 0) setBatchNarrow(width < BATCH_TOOLBAR_WIDE);
    });
    observer.observe(toolbar);
    return () => observer.disconnect();
  }, []);
  // One tag treatment for the whole list, measured from the scroll container.
  const tagDisplay = useMeasuredTagDisplaySource(parentRef);
  const density = useSettingsStore((state) => state.density);
  // Row heights follow the font size too (see measuredRowHeights).
  const fontSize = useSettingsStore((state) => state.fontSize);
  const showPreview = useSettingsStore((state) => state.showPreview);
  const showVerificationCodes = useSettingsStore((state) => state.showVerificationCodes);
  const showAttachmentChips = useSettingsStore((state) => state.showAttachmentChips);
  const { oneLine: isFocusedMailLayout, table, cardLines } = useListRowShape();
  const rowShape = table ? 'table' : cardLines ? `card-${cardLines}` : isFocusedMailLayout ? 'line' : 'stacked';
  const tableColumns = useSettingsStore((state) => state.tableColumns);
  const showRecipientColumn = listFolder.role === 'sent' || listFolder.role === 'drafts';
  const footerHasMore = hasMore ?? hasMoreEmails;
  const footerIsLoadingMore = isLoadingMoreItems ?? isLoadingMore;
  const isMobile = useUIStore((state) => state.isMobile);
  // Hand the rows, in screen order, to the store for shift-click ranges: a
  // thread row selects all its messages, and an expanded thread's messages
  // are rows of their own under it. (#1230)
  const setListRows = useEmailStore((state) => state.setListRows);
  useEffect(() => {
    const rows: ListRow[] = [];
    for (const thread of threadGroups) {
      rows.push({ key: emailKeyFor(thread.latestEmail), members: thread.emails.map(emailKeyFor) });
      if (thread.emails.length > 1 && expandedThreadIds.has(thread.threadKey) && !isMobile && !conversationInReader) {
        for (const email of threadEmailsCache.get(thread.threadKey) ?? thread.emails) {
          rows.push({ key: emailKeyFor(email), members: [emailKeyFor(email)] });
        }
      }
    }
    setListRows(rows, emails);
  }, [emails, threadGroups, expandedThreadIds, threadEmailsCache, isMobile, conversationInReader, setListRows]);
  useEffect(() => () => setListRows(null, null), [setListRows]);

  // What kind of row an item is, as far as its height goes; null for the
  // section headers and notes.
  const rowShapeOf = useCallback((index: number): { key: string; emptyPreview: boolean; chips: boolean } | null => {
    const item = items[index];
    if (item?.kind !== 'row') return null;
    const latest = item.thread.latestEmail;
    const emptyPreview = !cleanMailListPreview(latest.preview) && !latest.searchSnippet?.preview;
    // A compact one-line Mountain View row shows its code before the subject,
    // not on a chip line (#2031).
    const codeOnChipLine = !(mountainViewList && isFocusedMailLayout && !densityShowsAttachmentChips(density));
    const hasCode = codeOnChipLine && showVerificationCodes && !!listVerificationCode(latest);
    const chips = hasCode || (showAttachmentChips && densityShowsAttachmentChips(density) && !!onOpenAttachment && listRowShowsChips(latest, loadAttachments));
    return { key: `${rowShape}|${density}|${fontSize}|${showPreview}|${emptyPreview}|${chips}`, emptyPreview, chips };
  }, [density, fontSize, rowShape, isFocusedMailLayout, mountainViewList, showPreview, showVerificationCodes, showAttachmentChips, items, onOpenAttachment, loadAttachments]);
  // The height rows of each kind measured at last. A new list (another
  // folder, a search) is placed with them, so its rows need no correction
  // when they are measured: a guess a pixel off moved every row and drew
  // the list a second time after each folder switch.
  const measuredRowHeights = useRef(new Map<string, number>());

  const estimateSize = useCallback((index: number) => {
    const item = items[index];
    if (item?.kind === 'header' || item?.kind === 'unread-empty') return 48;
    if (item?.kind === 'date-header') return LIST_DATE_GROUP_HEADER_HEIGHT;
    const shape = rowShapeOf(index);
    const measured = shape ? measuredRowHeights.current.get(shape.key) : undefined;
    if (measured !== undefined) return measured;
    // With the line below the row.
    if (table) return Number.parseInt(DEFAULT_DENSITY[density]['--list-table-row'], 10) + 1;
    if (cardLines) return Number.parseInt(DEFAULT_DENSITY[density]['--list-card-row'], 10) + 1;
    if (isFocusedMailLayout) {
      return { 'extra-compact': 28, compact: 40, regular: 56, 'regular-no-avatars': 56, comfortable: 64 }[density];
    }
    // Rows the list has not measured yet are placed by this guess, and each
    // one it gets wrong shifts the list when it is measured on the way back
    // up after a jump down (scrollbar drag, End). So guess per row.
    // The rows' heights as Chromium lays them out (line heights, so the same
    // at any zoom): a guess off by a pixel moved every row when it was measured
    // and drew the first list a second time.
    let size = { 'extra-compact': 53, compact: 57, regular: 73, 'regular-no-avatars': 73, comfortable: 81 }[density];
    if (showPreview && (density === 'regular' || density === 'regular-no-avatars' || density === 'comfortable')) {
      // A preview line; comfortable rows show a second one (mail-15). A mail
      // without a preview draws one line, "No preview available".
      size += density === 'comfortable' && !shape?.emptyPreview ? 45.5 : 22.75;
    }
    // The chip row (attachments, verification code).
    if (shape?.chips) size += 24;
    return size;
  }, [density, isFocusedMailLayout, table, cardLines, showPreview, items, rowShapeOf]);

  const measureRow = useCallback((element: HTMLDivElement, entry: ResizeObserverEntry | undefined, instance: Parameters<typeof measureVisibleRow<HTMLDivElement>>[2]) => {
    const size = measureVisibleRow(element, entry, instance);
    // A row that asks something is as high as its question, which says nothing about the others.
    if (size > 0 && !element.querySelector("[data-inline-question]")) {
      const shape = rowShapeOf(instance.indexFromElement(element));
      if (shape) measuredRowHeights.current.set(shape.key, size);
    }
    return size;
  }, [rowShapeOf]);

  // Stable per list, so the virtualizer does not rebuild every row's
  // measurement on each scroll render.
  const getItemKey = useCallback(
    (index: number) => {
      const item = items[index];
      if (item?.kind === 'row') return item.thread.threadKey;
      if (item?.kind === 'header') return `section:${item.section}`;
      if (item?.kind === 'date-header') return `date:${item.id}`;
      return item ? 'section:unread-empty' : String(index);
    },
    [items],
  );

  // Each row's place among the rows (headers and notes don't count).
  const rowPosOfItem = useMemo(() => new Map(itemOfThread.map((item, i) => [item, i + 1])), [itemOfThread]);
  // The rows below the screen come right after the first rows are drawn: the
  // first screen after sign-in waits only for the rows it shows. Scrolling
  // never sees the difference, the five extra rows are there by then.
  const [overscanFull, setOverscanFull] = useState(false);
  const hasItems = items.length > 0;
  useEffect(() => {
    if (overscanFull || !hasItems) return;
    let timer = 0;
    // After the frame that shows them.
    const frame = requestAnimationFrame(() => { timer = window.setTimeout(() => setOverscanFull(true), 0); });
    return () => {
      cancelAnimationFrame(frame);
      clearTimeout(timer);
    };
  }, [overscanFull, hasItems]);
  const virtualizer = useVirtualizer({
    count: items.length,
    getScrollElement: () => parentRef.current,
    estimateSize,
    overscan: overscanFull ? LIST_OVERSCAN : FIRST_DRAW_OVERSCAN,
    getItemKey,
    // Keep sub-pixel row heights. The default measurer rounds them, so a
    // row could start up to half a pixel inside the one above it and paint
    // over that row's divider (at 125% or 150% display scaling).
    measureElement: measureRow,
  });


  // Another folder, tag, account, unified view or plugin tab - or another
  // search - opens at the top (viewKey). The scroll container outlives the
  // switch, so the new list would otherwise open wherever the last one was
  // scrolled to. Refreshes, new mail and loading more keep the view and so
  // the position.
  const shownViewKey = useRef(viewKey);
  useLayoutEffect(() => {
    if (shownViewKey.current === viewKey) return;
    shownViewKey.current = viewKey;
    virtualizer.scrollToOffset(0);
  }, [viewKey, virtualizer]);

  const hasSelection = selectedEmailKeys.size > 0;
  // What plugin buttons in the selection toolbar act on: the JMAP ids of the
  // selected messages, thread members included.
  const selectedEmailIds = useMemo(
    () => resolveSelectedEmails({ emails, threadEmailsCache, selectedEmailKeys }).map((email) => email.id),
    [emails, threadEmailsCache, selectedEmailKeys],
  );
  const bulkActionContext = useMemo(() => ({ emailIds: selectedEmailIds }), [selectedEmailIds]);
  const folderAccountKind = useFolderAccountKind();
  // A filter chip or a category tab on: the folder itself may well have mail.
  const pluginFilterOn = useFolderListFiltered(effectiveMailboxRole ?? null, folderAccountKind);
  const activeTeamFilter = useTeamListFilter((s) => s.active);
  const selectedIsShared = !!viewMailboxes.find((m) => m.id === selectedMailbox)?.isShared;
  const teamFilterOn = activeTeamFilter !== null && (
    isUnifiedView
      ? activeTeamFilter.teamKey === UNIFIED_TEAM_FILTER_KEY
      : selectedIsShared && activeTeamFilter.teamKey !== UNIFIED_TEAM_FILTER_KEY
  );
  const listNarrowed = pluginFilterOn || teamFilterOn || useMessageListTabsStore.getState().getCategoryFilter(effectiveMailboxRole) !== null;
  // "Remove from this folder" (#615): offered for a selection only when every
  // selected message is also in another folder.
  const removeFromFolder = useRemoveFromFolder();
  const folderToLeave = useEmailStore(removalFolder);
  const selectedEmailsForRemoval = useMemo(
    () => (hasSelection ? resolveSelectedEmails({ emails, threadEmailsCache, selectedEmailKeys }) : []),
    [hasSelection, emails, threadEmailsCache, selectedEmailKeys],
  );
  // The rows the selection covers: what the bar, the pane and the toasts
  // count (mail-18). A conversation row ticks all its loaded messages.
  const selectionRows = selectionRowCount(selectedEmailsForRemoval, selectedEmailKeys.size, disableThreading);
  // "Move to" offers the folders of the login the messages are in
  // (moveFoldersFor): for a selection only while every message is in one.
  const selectionFolders = useMoveFolders(selectedEmailsForRemoval);
  const contextMoveEmails = useMemo(
    () => (contextMenuEmail && selectedEmailKeys.has(emailKeyFor(contextMenuEmail)) && selectedEmailsForRemoval.length > 0
      ? selectedEmailsForRemoval
      : contextMenuEmail ? [contextMenuEmail] : []),
    [contextMenuEmail, selectedEmailKeys, selectedEmailsForRemoval],
  );
  const contextFolders = useMoveFolders(contextMoveEmails);
  const moveUnavailableHint = useMoveUnavailableHint();
  // Report phishing for the selection, one report per message (enterprise pack).
  const selectionPhishing = usePhishingReport(selectedEmailsForRemoval, effectiveMailboxRole);
  const tPhishing = useTranslations('phishing_report');
  const selectionCanLeaveFolder = selectedEmailsForRemoval.length > 0
    && selectedEmailsForRemoval.every((email) => canRemoveFromFolder(email, folderToLeave));
  const handleBatchRemoveFromFolder = async () => {
    if (isProcessing) return;
    setIsProcessing(true);
    try {
      await removeFromFolder(resolveSelectedEmails(emailStore.getState()));
    } finally {
      later(() => setIsProcessing(false), 500);
    }
  };
  const listSlotProps = useMemo(
    () => ({ mailboxId: selectedMailbox || null, mailboxRole: effectiveMailboxRole ?? null }),
    [selectedMailbox, effectiveMailboxRole],
  );
  const isSearching = !!searchQuery || !isFilterEmpty(searchFilters);
  // Only a list merged from several accounts can lack one of them.
  const missesAccounts = unifiedErrors.size > 0 && !listError && !isLoading && !isScheduledView
    && (isUnifiedView || !!selectedKeyword || (isSearching && isAllFoldersSearchScope(searchMailboxId)));
  // What stands above the rows, for the skeleton of the next load of this address.
  useListHeadHint(parentRef, !hasSelection && !isSearching);
  const emptySlotProps = useMemo(() => ({ ...listSlotProps, searching: isSearching }), [listSlotProps, isSearching]);

  const {
    handleBatchArchive, handleBatchDelete, handleBatchMarkAsRead, handleBatchMarkAsSpam, handleBatchMoveToMailbox, handleBatchSetStarred, handleBatchToggleTag, handleBatchUndoSpam, markSelectionRead, selectionTags,
  } = useSelectionBatchActions({
    client, ask, disableThreading, emails, isProcessing, later, selectedEmailKeys, selectionFolders, selectionRows, setIsProcessing,
  });

  // Move on the selection bar (mail-10): the folders the selection's own
  // context menu offers, with the selection's account first (#1149).
  const moveMenu = useContextMenu<null>();
  const selectionMoveModel = useMoveMenu(selectionFolders.mailboxes, {
    currentMailboxId: selectedMailbox,
    ownerAccountId: resolveMoveOwnerAccountId(selectedEmailsForRemoval[0], selectionFolders.mailboxes, selectedMailbox),
    emails: selectedEmailsForRemoval,
    heading: selectionFolders.owner,
  });
  const chooseMoveFolder = useChooseMoveFolder();
  // One read/unread button: "Mark as read" while any selected message is unread.
  const selectionHasUnread = selectedEmailsForRemoval.some((email) => !email.keywords?.$seen);

  // The selection view's buttons: the selection menu's top level (useSelectionActionList).
  const shortcutOf = useMessageActionShortcut();
  const selectionUnread = selectedEmailsForRemoval.filter((email) => !email.keywords?.$seen).length;
  const selectionRestoreTo = effectiveMailboxRole === 'trash' && hasSelection
    ? restoreTargetForAll(emailStore.getState, selectedEmailsForRemoval, selectionFolders.mailboxes, selectedMailbox)
    : undefined;
  const selectionActions = useSelectionActionList({
    emails: selectedEmailsForRemoval,
    currentMailboxRole: effectiveMailboxRole,
    canMove: !moveMenuIsEmpty(selectionMoveModel),
    moveUnavailableHint: hasSelection ? moveUnavailableHint(selectionFolders.unavailable) : undefined,
    canRemoveFromFolder: selectionCanLeaveFolder,
    canTag: !isScheduledView,
    onRestore: selectionRestoreTo ? () => void handleBatchMoveToMailbox(selectionRestoreTo) : undefined,
    onArchive: () => void handleBatchArchive(),
    onDelete: () => void handleBatchDelete(),
    onMarkAsRead: (read) => void handleBatchMarkAsRead(read),
    onSetStarred: (starred) => void handleBatchSetStarred(starred),
    onMarkAsSpam: () => void handleBatchMarkAsSpam(),
    onUndoSpam: () => void handleBatchUndoSpam(),
    onRemoveFromFolder: () => void handleBatchRemoveFromFolder(),
    onForwardAsAttachment: onBatchForwardAsAttachment,
  });
  // What "More actions" holds, as the pane's own buttons when that's two
  // things or fewer (mail-p3-8). Another signed-in account adds Copy to
  // account, and plugins can add entries: then More stays.
  const otherAccounts = useAccountStore((state) => state.accounts.filter((account) => account.isConnected).length > 1);
  const menuPlugins = usePluginSlotOffers('context-menu-email').length > 0;
  const selectionMoreInline = !otherAccounts && !menuPlugins ? selectionActions.more : null;

  // Archive, Delete, Move, Mark read/unread and Tag, as icons on the bar beside the
  // list. The reading pane has the selection view.
  const selectionButtons = () => (
      <>
        {archiveActionEnabled && effectiveMailboxRole !== 'archive' && (
          <IconButton label={tContextMenu('archive')} onClick={() => void handleBatchArchive()} disabled={isProcessing} data-testid="batch-archive">
            <Archive />
          </IconButton>
        )}
        <IconButton
          label={t('batch_actions.delete')}
          onClick={handleBatchDelete}
          disabled={isProcessing}
          data-testid="batch-delete"
          className="text-destructive hover:text-destructive hover:bg-destructive/10"
        >
          <Trash2 />
        </IconButton>
        {!moveMenuIsEmpty(selectionMoveModel) && (
          <IconButton
            label={tContextMenu('move_to')}
            aria-haspopup="menu"
            aria-expanded={moveMenu.contextMenu.isOpen}
            onClick={(e) => moveMenu.openContextMenuFrom(e.currentTarget, null, 'end')}
            disabled={isProcessing}
            data-testid="batch-move"
          >
            <FolderInput />
          </IconButton>
        )}
        <IconButton
          label={selectionHasUnread ? t('batch_actions.mark_read') : t('batch_actions.mark_unread')}
          onClick={() => handleBatchMarkAsRead(selectionHasUnread)}
          disabled={isProcessing}
          data-testid="batch-mark-read"
        >
          {selectionHasUnread ? <MailOpen /> : <Mail />}
        </IconButton>
        <BatchTagButton
          key={hasSelection ? 'selection' : 'none'}
          title={tContextMenu('tag')}
          selectedIds={selectionTags.all}
          partialIds={selectionTags.some}
          scope={selectionTags.scope}
          onToggle={handleBatchToggleTag}
          active={hasSelection && !isScheduledView}
          disabled={isProcessing}
        />
      </>
  );

  // What the bar and the pane call the selection: conversations, as the list
  // shows them, or emails when conversations are off.
  const selectionTitle = disableThreading
    ? t('batch_actions.selected_messages', { count: selectedEmailKeys.size })
    : tListExtra('selected_conversations', { count: selectionRows });

  // With several messages selected, the reading pane lists them under the actions.
  const selectionListed = useSettingsStore((state) => state.selectionSummary) && selectedEmailsForRemoval.length > 1;
  const withSelectionSummary = (view: React.ReactElement) => (selectionListed ? (
    <SelectionSummary
      emails={selectedEmailsForRemoval}
      disableThreading={disableThreading}
      recipients={showRecipientColumn}
      onOpen={(email) => { clearSelection(); rowHandlers.onEmailSelect(email); }}
    >
      {view}
    </SelectionSummary>
  ) : view);

  const currentMailbox = viewMailboxes.find(m => m.id === selectedMailbox);
  const childrenInTrash = currentMailbox ? trashChildren(currentMailbox, viewMailboxes) : [];
  const isEmptyableFolder = currentMailbox?.role === 'trash' || currentMailbox?.role === 'junk';

  // Every loaded row ticked and more on the server: offer the rest, as Gmail
  // does (mail-p2-11). Taking it loads the remaining pages and ticks them,
  // so the batch actions, their Undo and their counts work as for any
  // selection. At most SELECT_ALL_LIMIT messages are loaded for it.
  const [selectingAll, setSelectingAll] = useState(false);
  const allLoadedSelected = hasSelection && emails.length > 0 && emails.every((e) => selectedEmailKeys.has(emailKeyFor(e)));
  const offerSelectAll = allLoadedSelected && footerHasMore && !isScheduledView && !hideBatchToolbar && !!client
    && emails.length < SELECT_ALL_LIMIT;
  const inPlainFolder = !!currentMailbox && !searchQuery.trim() && isFilterEmpty(searchFilters) && !isUnifiedView;
  const viewTotal = Math.max(
    inPlainFolder
      ? (disableThreading ? currentMailbox.totalEmails : (currentMailbox.totalThreads || currentMailbox.totalEmails))
      : totalEmails,
    selectionRows + 1,
  );
  const selectAllLabel = inPlainFolder
    ? tRoot(disableThreading ? 'mail_p2_list.select_all_emails_in_folder' : 'mail_p2_list.select_all_in_folder', {
        count: viewTotal,
        folder: localizeMailboxName(currentMailbox.role, currentMailbox.name, (k) => tSidebar(`mailboxes.${k}`)),
      })
    : tRoot(disableThreading ? 'mail_p2_list.select_all_emails' : 'mail_p2_list.select_all_conversations', { count: viewTotal });
  const handleSelectAllInView = async () => {
    if (!client || selectingAll) return;
    const view = () => {
      const state = emailStore.getState();
      return `${state.selectedMailbox}|${state.searchQuery}|${state.isUnifiedView}|${state.unifiedRole}`;
    };
    const startedIn = view();
    setSelectingAll(true);
    try {
      for (let pages = 0; pages < 1000; pages++) {
        const state = emailStore.getState();
        if (view() !== startedIn || state.selectedEmailKeys.size === 0) return;
        if (!state.hasMoreEmails || state.emails.length >= SELECT_ALL_LIMIT) break;
        if (state.isLoadingMore) {
          await new Promise((resolve) => setTimeout(resolve, 50));
          continue;
        }
        const before = state.emails.length;
        await state.loadMoreEmails(client);
        const after = emailStore.getState();
        if (after.emails.length === before && !after.isLoadingMore) break;
      }
      // Another folder opened or the selection was cleared meanwhile: leave it.
      if (view() !== startedIn || emailStore.getState().selectedEmailKeys.size === 0) return;
      emailStore.getState().selectAllEmails();
    } finally {
      setSelectingAll(false);
    }
  };

  const handleEmptyFolder = async () => {
    if (!client || isProcessing || !currentMailbox) return;

    // "Empty Trash" / "Empty Spam" with the count, as the folder menu asks (mail-p3-5).
    const epoch = currentStoreEpoch();
    const emptyCount = Math.max(
      currentMailbox.totalEmails ?? 0,
      inPlainFolder ? totalEmails : 0,
      inPlainFolder ? emails.length : 0,
    );
    const prompt = emptyFolderPrompt({ ...currentMailbox, totalEmails: emptyCount }, false);
    // Whose folder it is, and what is in it: as it is at the click, before anything is waited for.
    const asked = { login: viewingAccountId, activeLogin: useAuthStore.getState().activeAccountId, folder: currentMailbox, children: childrenInTrash, count: emptyCount, toTrash: false };
    const { stillOpen } = captureOpenFolder(emailStore.getState);
    if (!isFullCatalogReady()) await waitForFullCatalog();
    // Another folder was opened meanwhile, maybe another login's with this id: the question went with this one.
    if (currentStoreEpoch() !== epoch || !stillOpen()) return;
    const confirmed = await ask.confirm({
      at: listPlace(selectedMailbox),
      title: tRoot(prompt.title, prompt.values),
      message: childrenInTrash.length
        ? emptyTrashTreeMessage(tRoot, childrenInTrash.length, childrenInTrash.reduce((sum, m) => sum + m.totalEmails, emptyCount))
        : tRoot(prompt.message, prompt.values),
      messageOnly: true,
      confirmText: tRoot(prompt.confirm),
      variant: "destructive",
    });
    if (!confirmed) return;

    setIsProcessing(true);
    try {
      await emptyMailbox(client, asked.folder.id, asked);
    } catch (error) {
      if (error instanceof FolderTreeChanged) toast.error(tRoot('mailbox_context_menu.tree_changed'));
      else if (currentStoreEpoch() === epoch) toast.error(tRoot('mailbox_context_menu.toast_error_empty'));
    } finally {
      later(() => setIsProcessing(false), 500);
    }
  };

  // The parent may pass a new onLoadMoreScheduled on every render (MailApp
  // passes an inline one), and each new handleLoadMore restarts the wait for
  // the next page below: renders for unrelated changes, a folder count pushed
  // by the server say, would put the next page off for as long as they kept
  // coming.
  const { onLoadMoreScheduled: loadMoreScheduled } = useStableHandlers({ onLoadMoreScheduled });
  const handleLoadMore = useCallback(() => {
    if (isScheduledView) {
      loadMoreScheduled?.();
      return;
    }
    if (client && hasMoreEmails && !isLoadingMore && !isLoading) {
      loadMoreEmails(client);
    }
  }, [client, hasMoreEmails, isLoadingMore, isLoading, isScheduledView, loadMoreEmails, loadMoreScheduled]);

  // The messages of a thread as the list knows them, for onThreadExpand.
  const threadMembers = useCallback((threadKey: string): Email[] => (
    emailStore.getState().threadEmailsCache.get(threadKey)
      ?? threadGroups.find((g) => g.threadKey === threadKey)?.emails
      ?? []
  ), [emailStore, threadGroups]);

  const handleToggleThreadExpansion = useCallback(async (threadKey: string) => {
    const isExpanded = expandedThreadIds.has(threadKey);

    if (!isExpanded && client) {
      toggleThreadExpansion(threadKey);
      await fetchThreadEmails(client, threadKey);
      emitThreadExpand(threadKey, threadMembers(threadKey), true);
      // Mark the thread's unread emails read, following markAsReadDelay.
      autoMarkExpandedThreadAsRead(client, threadKey);
    } else {
      toggleThreadExpansion(threadKey);
      emitThreadExpand(threadKey, threadMembers(threadKey), !isExpanded);
    }
  }, [client, expandedThreadIds, toggleThreadExpansion, fetchThreadEmails, autoMarkExpandedThreadAsRead, threadMembers]);

  const collapseAllThreadsAndNotify = useCallback(() => {
    const wereExpanded = [...emailStore.getState().expandedThreadIds];
    const members = wereExpanded.map((key) => [key, threadMembers(key)] as const);
    collapseAllThreads();
    for (const [key, emails] of members) emitThreadExpand(key, emails, false);
  }, [emailStore, collapseAllThreads, threadMembers]);

  // Rows are memoised (MemoizedThreadListItem), which only pays off if what
  // they are handed keeps its identity from one render to the next.
  const rowHandlers = useStableHandlers({
    onToggleExpandKey: handleToggleThreadExpansion,
    onCollapseAllThreads: collapseAllThreadsAndNotify,
    onEmailSelect: (email: Email) => {
      // Collapse expanded threads when selecting an email outside the expanded thread
      const currentExpanded = emailStore.getState().expandedThreadIds;
      if (currentExpanded.size > 0) {
        // Check if the selected email belongs to any expanded thread via its threadId
        if (!email.threadId || !currentExpanded.has(threadKeyFor(email))) {
          collapseAllThreadsAndNotify();
        }
      }
      onEmailSelect?.(email);
    },
    onTick: onRowTick,
    onEmailDoubleClick,
    onPrefetch: onEmailPrefetch,
    onContextMenu: openRowContextMenu,
    onOpenConversation,
    onToggleStar,
    onMarkAsRead,
    onDelete,
    onArchive,
    onSetTag,
    onMarkAsSpam,
    onUndoSpam,
    onOpenAttachment,
  });
  // One expand toggle per thread, kept for as long as the list lives.
  const toggleExpandByThread = useRef(new Map<string, () => void>());
  const toggleExpandFor = (threadKey: string) => {
    let toggle = toggleExpandByThread.current.get(threadKey);
    if (!toggle) {
      toggle = () => rowHandlers.onToggleExpandKey(threadKey);
      toggleExpandByThread.current.set(threadKey, toggle);
    }
    return toggle;
  };

  // Range-based load more: trigger when last visible item is near the end.
  // Debounce to prevent rapid cascade when thread grouping reduces item
  // count below the viewport size (e.g. 2400 emails → fewer thread groups).
  const virtualItems = virtualizer.getVirtualItems();
  // See useRowSlots: new messages update the rows on screen instead of replacing them.
  const rowSlots = useRowSlots(virtualItems.map((item) => ({ index: item.index, key: String(item.key) })));
  // A ref per row key: a kept row that now shows another message gets a new
  // ref, so the virtualizer measures it for that message. With one shared
  // ref React never called it again, and a row that came out taller than
  // the guess (no preview line, a larger font, another browser) kept the
  // old height while the rows below overlapped it.
  const measureRefs = useRef(new Map<string, (node: HTMLDivElement | null) => void>());
  const measureRefFor = (key: string) => {
    const refs = measureRefs.current;
    let ref = refs.get(key);
    if (!ref) {
      ref = (node) => {
        // The virtualizer still files a kept row under the message it showed
        // before. Drawn again in another row, that message would make it stop
        // watching this one, which then kept its height while its content
        // grew (a code chip) and the row below covered it.
        const filed = virtualizer.elementsCache;
        if (node && filed) {
          filed.forEach((el, k) => { if (el === node && String(k) !== key) filed.delete(k); });
        }
        virtualizer.measureElement(node);
      };
      refs.set(key, ref);
      if (refs.size > 4 * virtualItems.length + 200) {
        const shown = new Set(virtualItems.map((item) => String(item.key)));
        for (const k of refs.keys()) if (!shown.has(k) && k !== key) refs.delete(k);
      }
    }
    return ref;
  };
  const lastVirtualItemIndex = virtualItems[virtualItems.length - 1]?.index;
  const loadMoreTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // An empty list has no last row to reach. Rows deleted, moved or filed
  // away one at a time, here or on another device, can empty it while the
  // server still holds more, so it then asks for the next page itself. Once
  // each time it runs empty: a page whose rows a plugin hides all would leave
  // it empty, and it would ask for that page again and again.
  const loadWhenEmptiedRef = useRef(false);

  // A folded "Everything else", or a folded last date group, has nothing
  // below to load into.
  const lastDateSection = dateSections?.[dateSections.length - 1];
  const loadsMore = !(sections && restCollapsed) && !(lastDateSection && collapsedDateGroups.has(lastDateSection.key));
  useEffect(() => {
    if (items.length > 0) loadWhenEmptiedRef.current = true;
    if (!loadsMore) return;
    const emptied = items.length === 0 && loadWhenEmptiedRef.current;
    if (emptied || (lastVirtualItemIndex !== undefined && lastVirtualItemIndex >= items.length - 5)) {
      // Clear any pending timer so we don't stack calls
      if (loadMoreTimerRef.current) clearTimeout(loadMoreTimerRef.current);
      loadMoreTimerRef.current = setTimeout(() => {
        if (emptied) loadWhenEmptiedRef.current = false;
        handleLoadMore();
        loadMoreTimerRef.current = null;
      }, 150);
    }
    return () => {
      if (loadMoreTimerRef.current) clearTimeout(loadMoreTimerRef.current);
    };
  }, [lastVirtualItemIndex, items.length, handleLoadMore, loadsMore]);

  // Scroll to the thread group containing the selected email
  useEffect(() => {
    if (!selectedEmailKey) return;
    const index = threadGroups.findIndex(thread =>
      emailKeyFor(thread.latestEmail) === selectedEmailKey ||
      thread.emails.some(e => emailKeyFor(e) === selectedEmailKey)
    );
    if (index < 0) return;
    // A row clicked in the list is already on screen; scrollToIndex would
    // still measure and schedule a scroll. Judge from the virtualizer's own
    // numbers, which cost no layout read.
    const itemIndex = itemOfThread[index];
    const item = virtualizer.measurementsCache[itemIndex];
    const top = virtualizer.scrollOffset;
    const height = virtualizer.scrollRect?.height;
    if (item && top !== null && height !== undefined && item.start >= top && item.end <= top + height) return;
    virtualizer.scrollToIndex(itemIndex, { align: 'auto' });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedEmailKey]);

  // Keep the moving end of a Shift+Arrow range on screen (#992).
  const selectionFocusKey = useEmailStore((state) => state.selectionFocus?.focus ?? null);
  useEffect(() => {
    if (!selectionFocusKey) return;
    const index = threadGroups.findIndex((thread) => thread.emails.some((e) => emailKeyFor(e) === selectionFocusKey));
    if (index >= 0) virtualizer.scrollToIndex(itemOfThread[index], { align: 'auto' });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectionFocusKey]);

  // Re-measure all items when density or preview settings change
  useEffect(() => {
    virtualizer.measure();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [density, rowShape, showPreview]);

  // One list item's content, for the virtual list and the paged one.
  const renderItemContent = (index: number) => {
    const listItem = items[index];
    const thread = listItem?.kind === 'row' ? listItem.thread : null;
    return (
      <>
        {listItem?.kind === 'header' && unreadSection && (
          listItem.section === 'unread' ? (
            <MvListSectionHeader
              title={t('sections.unread')}
              collapsed={unreadCollapsed}
              onToggle={() => updateSetting('mvUnreadSectionCollapsed', !unreadCollapsed)}
              shown={sectionRowCount}
              total={unreadSection.total}
              position={unreadSection.position ?? 0}
              paged={!!unreadPaging}
              onNewer={unreadPaging?.onNewer}
              onOlder={unreadPaging?.onOlder}
            />
          ) : (
            <MvListSectionHeader
              title={t('sections.everything_else')}
              collapsed={restCollapsed}
              onToggle={() => updateSetting('mvEverythingElseCollapsed', !restCollapsed)}
              shown={emails.length - sectionRowCount}
              total={totalEmails}
            />
          )
        )}
        {listItem?.kind === 'date-header' && (
          <ListDateGroupHeader
            title={listItem.label || listGroupLabel(listItem.group, t, dateGroupLocale)}
            collapsed={collapsedDateGroups.has(listItem.group)}
            onToggle={() => toggleDateGroup(listItem.group)}
          />
        )}
        {listItem?.kind === 'unread-empty' && (
          <p className="flex h-12 items-center border-b border-border px-6 text-sm text-muted-foreground">
            {t('sections.unread_empty')}
          </p>
        )}
        {thread && inRow(rowPlace(thread.latestEmail), <MemoizedThreadListItem
          thread={thread}
          isExpanded={!conversationInReader && expandedThreadIds.has(thread.threadKey)}
          conversationInReader={conversationInReader}
          selectedEmailKey={selectedEmailKey}
          isLoading={isLoadingThread === thread.threadKey}
          expandedEmails={threadEmailsCache.get(thread.threadKey)}
          onToggleExpand={toggleExpandFor(thread.threadKey)}
          onCollapseAllThreads={rowHandlers.onCollapseAllThreads}
          onEmailSelect={rowHandlers.onEmailSelect}
          onTick={rowHandlers.onTick}
          onEmailDoubleClick={rowHandlers.onEmailDoubleClick}
          onPrefetch={rowHandlers.onPrefetch}
          onContextMenu={rowHandlers.onContextMenu}
          onOpenConversation={rowHandlers.onOpenConversation}
          onToggleStar={rowHandlers.onToggleStar}
          onMarkAsRead={rowHandlers.onMarkAsRead}
          onDelete={rowHandlers.onDelete}
          onArchive={rowHandlers.onArchive}
          onSetTag={rowHandlers.onSetTag}
          onMarkAsSpam={rowHandlers.onMarkAsSpam}
          onUndoSpam={rowHandlers.onUndoSpam}
          onOpenAttachment={rowHandlers.onOpenAttachment}
          loadAttachments={loadAttachments}
          listFolder={listFolder}
          hasReplyDraft={hasReplyDraft(thread.latestEmail)}
        />, "border-b border-border")}
      </>
    );
  };

  // Simple mode's paged list (SR-21): pages of 50 rows with Previous and
  // Next instead of endless scrolling, which a screen reader handles better.
  // (`paged` is read above, with the date groups.)
  const [page, setPage] = useState(0);
  const pageCount = Math.max(1, Math.ceil(itemOfThread.length / LIST_PAGE_SIZE));
  const pageItems = useMemo(
    () => (paged ? itemOfThread.slice(page * LIST_PAGE_SIZE, (page + 1) * LIST_PAGE_SIZE) : []),
    [paged, page, itemOfThread],
  );
  const canGoNext = (page + 1) * LIST_PAGE_SIZE < itemOfThread.length || footerHasMore;
  const pendingNextPage = useRef(false);
  const goToNextPage = useCallback(() => {
    if ((page + 1) * LIST_PAGE_SIZE < itemOfThread.length) setPage(page + 1);
    else if (footerHasMore) { pendingNextPage.current = true; handleLoadMore(); }
  }, [page, itemOfThread.length, footerHasMore, handleLoadMore]);
  // The next page arrives from the server: show it.
  useEffect(() => {
    if (!pendingNextPage.current || (page + 1) * LIST_PAGE_SIZE >= itemOfThread.length) return;
    pendingNextPage.current = false;
    setPage(page + 1);
  }, [itemOfThread.length, page]);
  // Another folder or search starts on its first page.
  useEffect(() => { setPage(0); }, [viewKey]);
  // j/k past the end of a page turn the page.
  useEffect(() => {
    if (!paged || !selectedEmailKey) return;
    const index = threadGroups.findIndex((thread) => thread.emails.some((e) => emailKeyFor(e) === selectedEmailKey));
    if (index < 0) return;
    const target = Math.floor(index / LIST_PAGE_SIZE);
    if (target !== page) setPage(target);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [paged, selectedEmailKey]);

  // One Tab stop in the list, and the focus going along with j/k (SR-01/02).
  const renderedRows = virtualizer.getVirtualItems();
  useListboxFocus(
    parentRef,
    selectedEmailKey,
    `${items.length}:${renderedRows[0]?.index ?? -1}-${renderedRows[renderedRows.length - 1]?.index ?? -1}:${expandedThreadIds.size}:${paged ? page : -1}`,
  );

  // Room under the last row for the floating Compose button of a Pro pane or
  // a phone, which would otherwise sit on that row's actions. On a desktop
  // Compose heads the app rail. A spacer and not padding on the list: padding
  // is a minimum height the list can't go under.
  // The reading pane that lists the selection has the same actions above it: no second set over the list.
  const selectionAt = selectionPlace(selectedEmailKeys);
  const actionsInPane = selectionListed && !!selectionPaneHost && !offerSelectAll && !selectingAll;
  const batchBarShown = hasSelection && !isScheduledView && !hideBatchToolbar && !actionsInPane;
  const composeButtonRoom = isMobile || (!mountainViewList && isEmbeddedList)
    ? <div aria-hidden="true" className="h-20" /> : null;

  return around(
    <RowTranslatorsProvider>
    <TagDisplaySourceContext.Provider value={tagDisplay}>
    <div ref={rootRef} className={cn("flex flex-col min-h-0", className)} style={table ? gridStyle(tableColumns) : undefined}>
      {/* Batch Actions Toolbar */}
      <div
        ref={batchToolbarRef}
        // Collapsed it is still in the page: keep its buttons out of the Tab
        // order and away from screen readers.
        inert={!batchBarShown}
        className={cn(
          "transition-all duration-300 ease-in-out overflow-hidden",
          batchBarShown ? (ask.askingAt === selectionAt ? "max-h-72 opacity-100" : offerSelectAll || selectingAll ? "max-h-28 opacity-100" : "max-h-16 opacity-100") : "max-h-0 opacity-0"
        )}
      >
        {/* Only drawn while shown: collapsed it would still render every button. */}
        {batchBarShown && (
        <AskPlace at={selectionAt} className={cn("border-b border-border", !batchNarrow && "px-4")}>
        <div ref={batchBarRef} data-batch-bar="" className={cn("py-2 border-b bg-accent/30 border-border flex items-center justify-between gap-2", batchNarrow ? "px-2" : "px-4")} data-batch-narrow={batchNarrow ? "" : undefined}>
          <div className="flex items-center gap-2 min-w-0 animate-in fade-in slide-in-from-left-3 duration-300">
            {/* "5 conversations": the bar is narrow beside its buttons. */}
            <span className="text-sm font-medium text-foreground whitespace-nowrap truncate" title={selectionTitle}>
              {disableThreading ? selectionTitle : tListExtra('conversation_count', { count: selectionRows })}
            </span>
          </div>
          {/* Plugin buttons in the room the bar's own leave; what doesn't fit is in its ⋮. */}
          <PluginActions
            surface="message-bulk-actions"
            context={bulkActionContext}
            accountKind={folderAccountKind}
            mailboxRole={effectiveMailboxRole ?? null}
            compact
            fold
            className={cn("justify-end", batchNarrow ? "gap-0" : "gap-0.5")}
          />
          <div className={cn("flex items-center flex-shrink-0 animate-in fade-in slide-in-from-right-3 duration-300", batchNarrow ? "gap-0" : "gap-0.5")}>
            {/* Archive, Delete, Move, Mark read/unread, Tag, then what
                fits a wide bar. The rest is in its ⋮, the selection's
                context menu (R6). */}
            {selectionButtons()}
            {selectionCanLeaveFolder && !batchNarrow && (
              <IconButton
                label={tContextMenu('remove_from_folder')}
                onClick={handleBatchRemoveFromFolder}
                disabled={isProcessing}
                data-testid="batch-remove-from-folder"
              >
                <FolderX />
              </IconButton>
            )}
            {spamApplicable && !batchNarrow && (
              <IconButton
                label={effectiveMailboxRole === 'junk' ? tContextMenu('not_spam') : tContextMenu('mark_as_spam')}
                onClick={effectiveMailboxRole === 'junk' ? handleBatchUndoSpam : handleBatchMarkAsSpam}
                disabled={isProcessing}
                data-testid={effectiveMailboxRole === 'junk' ? 'batch-not-spam' : 'batch-spam'}
              >
                {effectiveMailboxRole === 'junk' ? <ShieldCheck /> : <ShieldAlert />}
              </IconButton>
            )}
            {selectionPhishing.available && !batchNarrow && (
              <IconButton
                label={tPhishing('action')}
                onClick={selectionPhishing.report}
                disabled={isProcessing}
                data-testid="batch-report-phishing"
              >
                <FishHook />
              </IconButton>
            )}
            <IconButton
              label={t('batch_actions.more')}
              aria-haspopup="menu"
              data-testid="batch-more"
              disabled={isProcessing || selectedEmailsForRemoval.length === 0}
              onClick={(e) => {
                const anchor = selectedEmailsForRemoval[0];
                if (!anchor) return;
                setMenuFromBatchBar(true);
                openMenuFrom(e.currentTarget, anchor, 'end');
              }}
            >
              {isProcessing ? <Spinner size="sm" /> : <MoreVertical />}
            </IconButton>
            <div className={cn("w-px h-6 bg-border", batchNarrow ? "mx-0.5" : "mx-1")} />
            {/* The bar's buttons share one height (R1): 32px icons, and the
                text button at xs when there is room for it. */}
            {batchNarrow ? (
              <IconButton
                label={t('batch_actions.clear_selection')}
                onClick={clearSelection}
                disabled={isProcessing}
                className="text-muted-foreground hover:text-foreground"
              >
                <X />
              </IconButton>
            ) : (
              <Button
                variant="ghost"
                size="xs"
                onClick={clearSelection}
                disabled={isProcessing}
                className="text-muted-foreground hover:text-foreground whitespace-nowrap"
              >
                {t('batch_actions.clear_selection')}
              </Button>
            )}
          </div>
        </div>
        </AskPlace>
        )}
        {batchBarShown && (offerSelectAll || selectingAll) && (
          <div className="px-4 py-1.5 border-b border-border bg-accent/20 text-center text-sm" data-testid="select-all-in-view">
            <button
              type="button"
              onClick={() => void handleSelectAllInView()}
              disabled={selectingAll}
              aria-busy={selectingAll || undefined}
              className="text-primary font-medium hover:underline disabled:no-underline disabled:opacity-70"
            >
              {selectingAll ? tRoot('mail_p2_list.selecting_all') : selectAllLabel}
            </button>
          </div>
        )}
      </div>

      {/* Advanced Search Filter Chips */}
      {!isFilterEmpty(searchFilters) && (
        <SearchChips
          filters={searchFilters}
          onRemoveFilter={(key) => {
            const resetValue = DEFAULT_SEARCH_FILTERS[key];
            setSearchFilters({ [key]: resetValue });
            if (client) advancedSearch(client);
          }}
          onClearAll={() => {
            clearSearchFilters();
            if (client) advancedSearch(client);
          }}
        />
      )}

      {/* How long Trash and Junk keep mail, and Recover deleted items from the account's own Trash, on one line */}
      {(currentMailbox?.role === 'trash' || currentMailbox?.role === 'junk') && <FolderRetentionLine mailbox={currentMailbox} />}

      {/* Empty Folder Banner for Junk/Trash. What the folder's menu asks, it asks here for any folder. */}
      {inRow(listPlace(selectedMailbox), isEmptyableFolder && (emails.length > 0 || childrenInTrash.length > 0) && !hasSelection && (
        <div className="px-4 py-2 border-b border-border bg-muted/30 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0 text-sm text-muted-foreground">
            <AlertTriangle className="w-4 h-4 shrink-0" />
            {/* Named as in the sidebar ("Spam"), not by the server ("Junk"). */}
            <span>{tUnread('empty_hint', { folder: localizeMailboxName(currentMailbox?.role, currentMailbox?.name ?? '', (k) => tSidebar(`mailboxes.${k}`)) })}</span>
          </div>
          <Button
            variant="outline"
            size="sm"
            onClick={handleEmptyFolder}
            disabled={isProcessing}
            className="shrink-0 whitespace-nowrap text-destructive border-destructive/30 hover:bg-destructive/10 text-xs"
          >
            {isProcessing ? (
              <Loader2 className="w-3 h-3 animate-spin me-1" />
            ) : (
              <Trash2 className="w-3 h-3 me-1" />
            )}
            {tRoot(emptyFolderLabelKey(currentMailbox?.role) ?? 'email_list.empty_folder.button')}
          </Button>
        </div>
      ), "border-b border-border px-4")}

      {/* Plugins' keyword filters, in a folder's own list (not search, tags or merged views). */}
      {!isSearching && !selectedKeyword && !isUnifiedView && !isScheduledView && selectedMailbox && (
        <PluginListFilters
          mailboxRole={effectiveMailboxRole ?? null}
          accountKind={folderAccountKind}
          onChange={() => { clearSelection(); if (client) void emailStore.getState().fetchEmails(client); }}
        />
      )}
      {/* Team mailboxes: Open, Assigned to me, Mentions me, With notes (team folder or unified view with a team). */}
      {!isSearching && !selectedKeyword && !isScheduledView && (isUnifiedView || selectedMailbox) && (
        <TeamListFilters
          unified={isUnifiedView}
          loginId={viewingAccountId ?? activeAccountId}
          accountId={currentMailbox?.isShared ? currentMailbox.accountId : undefined}
          onChange={() => { clearSelection(); if (client) void emailStore.getState().fetchEmails(client); }}
        />
      )}

      <PluginSlot name="message-list-header" className="w-full" extraProps={listSlotProps} />

      <PluginSearchResults onOpenEmail={onOpenSearchResult} />

      {table && (
        <TableHeader
          columns={tableColumns}
          order={listOrder}
          sortable={sortableColumn}
          onSort={(level) => applyListOrder(emailStore.getState, [level], effectiveMailboxRole)}
          threaded={!disableThreading}
          onToggleThreads={() => updateSetting('disableThreading', !disableThreading)}
          listRef={rootRef}
        />
      )}

      {listError && emails.length > 0 && !isLoading && (
        <div
          role="alert"
          data-testid="email-list-error-banner"
          className="px-4 py-2 border-b border-border bg-muted/30 flex items-center justify-between gap-2"
        >
          <div className="flex items-center gap-2 min-w-0 text-sm text-muted-foreground">
            <AlertTriangle className="w-4 h-4 shrink-0 text-destructive" />
            <span className="truncate">{tNotifications('error_loading')}</span>
          </div>
          <Button
            variant="outline"
            size="sm"
            onClick={handleRetry}
            className="shrink-0 whitespace-nowrap text-xs"
          >
            {tRoot('errors.retry')}
          </Button>
        </div>
      )}

      {missesAccounts && (
        <MissingAccountsNotice errors={unifiedErrors} mailboxes={[mailboxes, ...Object.values(accountMailboxes)]} foldersOf={(login, owner) => { const s = emailStore.getState(); return [...sourceMailboxes(s, login, owner), ...(s.accountSharedMailboxes[login] ?? [])]; }} onRetry={handleRetry} />
      )}

      {/* Email List */}
      <div
        ref={parentRef}
        // The mail shell's "Skip to message list" lands here.
        id={isFolderTab ? undefined : "message-list"}
        data-message-list=""
        tabIndex={-1}
        data-pane="list"
        // Where the focus goes when the message it was on is deleted,
        // archived or moved (components/layout/focus-rescue).
        data-focus-fallback=""
        className="flex-1 min-h-0 overflow-y-auto bg-background relative outline-none"
        data-tour="email-list"
        {...(spaceMenu ? listSpaceTarget.area(null) : {})}
        // A middle click opens the row in a tab behind this one and changes nothing here.
        // Its press would start the browser's autoscroll.
        onMouseDown={onOpenInTab ? (e) => { if (e.button === 1 && emailOfRowAt(e.target)) e.preventDefault(); } : undefined}
        onAuxClick={onOpenInTab ? (e) => {
          const email = e.button === 1 ? emailOfRowAt(e.target) : undefined;
          if (!email) return;
          e.preventDefault();
          onOpenInTab(email, e.shiftKey ? "front" : "background");
        } : undefined}
        // Before the row, whose Enter is a click. The message is in the reading pane already.
        onKeyDownCapture={onOpenInTab ? (e) => {
          if (e.key !== "Enter" || e.ctrlKey || e.metaKey || e.altKey || !(e.target as Element).hasAttribute(ROW_KEY_ATTR)) return;
          const email = emailOfRowAt(e.target);
          if (!email) return;
          e.preventDefault();
          e.stopPropagation();
          onOpenInTab(email, e.shiftKey ? "background" : "front");
        } : undefined}
        // Shift and a double click open the row behind this tab. The clicks of it picked rows
        // as Shift does: what was ticked before is ticked again.
        onClickCapture={onOpenInTab ? (e) => {
          if (!e.shiftKey || e.detail !== 1) return;
          const { selectedEmailKeys: keys, lastSelectedEmailKey, selectionFocus } = emailStore.getState();
          tickedBeforeShift.current = { selectedEmailKeys: keys, lastSelectedEmailKey, selectionFocus };
        } : undefined}
        onDoubleClickCapture={onOpenInTab ? (e) => {
          const email = e.shiftKey ? emailOfRowAt(e.target) : undefined;
          if (!email) return;
          e.preventDefault();
          e.stopPropagation();
          if (tickedBeforeShift.current) emailStore.setState(tickedBeforeShift.current);
          onOpenInTab(email, "background");
        } : undefined}
        // The titles above end where the rows do.
        style={table ? { scrollbarGutter: 'stable' } : undefined}
      >
        {/* Loading overlay */}
        {showLoadingOverlay && (
          <div data-testid="email-list-loading" className="absolute inset-0 bg-background/50 z-10 flex items-center justify-center animate-in fade-in duration-150">
            <div className="flex items-center gap-2 text-sm text-muted-foreground bg-background/90 px-4 py-2 rounded-full shadow-sm border border-border">
              <Loader2 className="w-4 h-4 animate-spin" />
              <span>{t('loading')}</span>
            </div>
          </div>
        )}

        {showSkeleton ? (
          <div data-testid="email-list-skeleton">
            <LoadingSkeleton
              shape={isFocusedMailLayout ? (mountainViewList ? 'mv' : 'one-line') : 'stacked'}
              density={density}
              preview={showPreview}
            />
          </div>
        ) : emails.length === 0 && !isLoading ? (
          listError ? (
            <div className="flex flex-col items-center justify-center h-full" role="alert" data-testid="email-list-error">
              <EmptyState
                icon={AlertTriangle}
                title={tNotifications('error_loading')}
                description={listError}
                actions={(
                  <Button size="sm" variant="outline" onClick={handleRetry}>{tRoot('errors.retry')}</Button>
                )}
              />
            </div>
          ) : (
            <div className="flex flex-col items-center justify-center h-full">
              {/* R9: an empty search offers Clear search; Drafts, which the
                  user fills, offers Compose. An empty folder says so once,
                  not as "No messages found" over "This mailbox is empty". */}
              <EmptyState
                icon={isScheduledView ? CalendarClock : isSearching ? SearchX : MailX}
                title={isScheduledView ? t('no_scheduled_emails') : isSearching ? t('no_search_results') : listNarrowed ? t('no_emails') : t('no_emails_description')}
                description={isScheduledView ? t('no_scheduled_emails_description') : isSearching ? t('no_search_results_description') : undefined}
                actions={!isScheduledView && isSearching && onClearSearch ? (
                  <Button size="sm" variant="outline" onClick={onClearSearch}>{tSidebar('clear_search')}</Button>
                ) : !isScheduledView && !isSearching && effectiveMailboxRole === 'drafts' && onCompose ? (
                  <Button size="sm" onClick={onCompose}>{tSidebar('compose')}</Button>
                ) : undefined}
              />
              <PluginSlot name="message-list-empty" className="mt-4 w-full max-w-md px-4" extraProps={emptySlotProps} />
            </div>
          )
        ) : (
          paged ? (
            <>
              <div
                role="treegrid"
                aria-label={t('listbox_label')}
                aria-multiselectable
                aria-busy={isLoading || undefined}
                data-setsize={footerHasMore ? -1 : itemOfThread.length}
                className={cn(hasRowsLeft && "pointer-events-none")}
                onClickCapture={refuse}
                onContextMenuCapture={refuse}
                onDragStartCapture={refuse}
              >
                {pageItems.map((index) => (
                  <div key={items[index]?.kind === 'row' ? (items[index] as { thread: ThreadGroup }).thread.threadKey : `item-${index}`} role="presentation" data-pos={rowPosOfItem.get(index)}>
                    {renderItemContent(index)}
                  </div>
                ))}
              </div>
              <nav aria-label={t('pages.label')} className="flex items-center justify-between gap-3 border-t border-border px-4 py-3 text-sm">
                <Button variant="outline" size="sm" onClick={() => setPage((p) => Math.max(0, p - 1))} disabled={page === 0}>
                  {t('pages.previous')}
                </Button>
                <span aria-live="polite">{t('pages.position', { page: page + 1, pages: pageCount, more: footerHasMore ? 'yes' : 'no' })}</span>
                <Button variant="outline" size="sm" onClick={goToNextPage} disabled={!canGoNext}>
                  {footerIsLoadingMore ? t('loading_more') : t('pages.next')}
                </Button>
              </nav>
              {composeButtonRoom}
            </>
          ) : (
          <>
            <div
              role="treegrid"
              aria-label={t('listbox_label')}
              aria-multiselectable
              aria-busy={isLoading || undefined}
              // Rows report where they are in the whole list (useListboxFocus);
              // -1 while more can still load.
              data-setsize={footerHasMore ? -1 : itemOfThread.length}
              className={cn("transition-opacity duration-200", showLoadingOverlay && "opacity-50", hasRowsLeft && "pointer-events-none")}
              onClickCapture={refuse}
              onContextMenuCapture={refuse}
              onDragStartCapture={refuse}
              style={{
                height: `${virtualizer.getTotalSize()}px`,
                width: '100%',
                position: 'relative',
              }}
            >
              {virtualizer.getVirtualItems().map((virtualItem) => {
                const listItem = items[virtualItem.index];
                const thread = listItem?.kind === 'row' ? listItem.thread : null;
                return (
                  <div
                    key={rowSlots.get(String(virtualItem.key)) ?? virtualItem.key}
                    data-index={virtualItem.index}
                    role="presentation"
                    data-pos={thread ? rowPosOfItem.get(virtualItem.index) : undefined}
                    ref={measureRefFor(String(virtualItem.key))}
                    style={{
                      position: 'absolute',
                      // `top`, not translateY: layout snaps it to device
                      // pixels, so the fractional offsets stay crisp.
                      top: virtualItem.start,
                      left: 0,
                      width: '100%',
                    }}
                  >
                    {renderItemContent(virtualItem.index)}
                  </div>
                );
              })}
            </div>

            {/* The list's end needs no caption: the rows stop. */}
            {loadsMore && footerIsLoadingMore && footerHasMore && (
              <div className="py-4 flex justify-center">
                <div className="flex items-center gap-2 text-sm text-muted-foreground">
                  <Loader2 className="w-4 h-4 animate-spin" />
                  <span>{t('loading_more')}</span>
                </div>
              </div>
            )}
            {composeButtonRoom}
          </>
          )
        )}
      </div>

      {spaceMenu && (
        <ContextMenu ref={listSpace.menuRef} isOpen={listSpace.contextMenu.isOpen} position={listSpace.contextMenu.position} onClose={listSpace.closeContextMenu}>
          {emails.length > 0 && (
            <>
              <ContextMenuItem icon={CheckSquare} label={tShortcuts('select_all')} shortcut="Mod + A" onClick={() => { listSpace.closeContextMenu(); emailStore.getState().selectAllEmails(); }} testId="list-select-all" />
              <ContextMenuSeparator />
            </>
          )}
          {spaceMenu(listSpace.closeContextMenu)}
        </ContextMenu>
      )}

      {/* The selection's Move menu, from the bar or the reading pane. */}
      {hasSelection && (
        <ContextMenu
          ref={moveMenu.menuRef}
          isOpen={moveMenu.contextMenu.isOpen}
          position={moveMenu.contextMenu.position}
          onClose={moveMenu.closeContextMenu}
          label={tContextMenu('move_to')}
        >
          <div className="w-64 max-w-full">
            <MoveFolderList
              model={selectionMoveModel}
              onPick={(mailboxId) => { moveMenu.closeContextMenu(); void handleBatchMoveToMailbox(mailboxId); }}
              onChooseFolder={chooseMoveFolder
                ? () => { const anchorRect = pointAnchorRect(moveMenu.contextMenu.position.x, moveMenu.contextMenu.position.y); moveMenu.closeContextMenu(); chooseMoveFolder({ emails: selectedEmailsForRemoval, onMove: (mailboxId) => void handleBatchMoveToMailbox(mailboxId), anchorRect }); }
                : undefined}
            />
          </div>
        </ContextMenu>
      )}

      {/* The reading pane for a selection: the selection menu's actions as buttons. */}
      {selectionPaneHost && hasSelection && !isScheduledView && createPortal(
        withSelectionSummary(<SelectionPanePlace at={batchBarShown || hideBatchToolbar ? null : selectionAt}><SelectionView
          title={selectionTitle}
          size={selectionListed ? formatFileSize(selectedEmailsForRemoval.reduce((sum, email) => sum + (email.size || 0), 0)) : undefined}
          unread={selectionUnread}
          entries={selectionActions.top}
          more={selectionMoreInline}
          onOpenRules={(button) => {
            const anchor = selectedEmailsForRemoval[0];
            if (!anchor) return;
            setMenuSection('rules');
            openMenuFrom(button, anchor, 'start');
          }}
          shortcutOf={(entry) => (entry.key === 'star' ? undefined : shortcutOf(entry.key, entry.testId === 'ctx-mark-read', entry.testId === 'ctx-not-spam'))}
          onMove={(button) => moveMenu.openContextMenuFrom(button, null, 'start')}
          onMore={(button) => {
            const anchor = selectedEmailsForRemoval[0];
            if (!anchor) return;
            setMenuSection('more');
            openMenuFrom(button, anchor, 'start');
          }}
          onClear={clearSelection}
          tags={{ selectedIds: selectionTags.all, partialIds: selectionTags.some, scope: selectionTags.scope, onToggle: handleBatchToggleTag }}
          disabled={isProcessing || selectedEmailsForRemoval.length === 0}
        /></SelectionPanePlace>),
        selectionPaneHost,
      )}

      {/* Context Menu */}
      {contextMenuEmail && (
        <EmailContextMenu
          rowMenu
          email={contextMenuEmail}
          position={contextMenu.position}
          isOpen={contextMenu.isOpen}
          onClose={closeContextMenu}
          menuRef={menuRef}
          mailboxes={contextFolders.mailboxes}
          moveHeading={contextFolders.owner}
          moveUnavailableHint={moveUnavailableHint(contextFolders.unavailable)}
          selectedMailbox={selectedMailbox}
          currentMailboxRole={effectiveMailboxRole}
          isMultiSelect={selectedEmailKeys.has(emailKeyFor(contextMenuEmail))}
          selectedCount={selectedEmailKeys.size}
          ruleEmails={ruleEmails}
          onReply={() => onReply?.(contextMenuEmail!)}
          onReplyAll={() => onReplyAll?.(contextMenuEmail!)}
          onForward={() => onForward?.(contextMenuEmail!)}
          onReplyWithAttachments={onReplyWithAttachments ? (all) => onReplyWithAttachments(contextMenuEmail!, all) : undefined}
          onForwardAsAttachment={() => onForwardAsAttachment?.(contextMenuEmail!)}
          onFindFromSender={onFindFromSender && contextMenuEmail.from?.[0]?.email
            ? () => onFindFromSender({ name: contextMenuEmail!.from![0].name || '', email: contextMenuEmail!.from![0].email })
            : undefined}
          onBatchForwardAsAttachment={onBatchForwardAsAttachment}
          unread={contextMenuConversation ? contextMenuConversation.hasUnread : undefined}
          onMarkAsRead={(read) => onMarkAsRead?.(contextMenuEmail!, read, contextMenuConversation?.emails)}
          starred={contextMenuConversation ? contextMenuConversation.hasStarred : undefined}
          onToggleStar={() => onToggleStar?.(contextMenuEmail!, contextMenuConversation?.emails)}
          onTogglePinned={onTogglePinned ? () => onTogglePinned(contextMenuEmail!, contextMenuConversation?.emails) : undefined}
          onDelete={() => onDelete?.(contextMenuEmail!, contextMenuConversation?.emails)}
          onArchive={() => onArchive?.(contextMenuEmail!, contextMenuConversation?.emails)}
          tagIds={contextMenuConversation ? getThreadTagIds(contextMenuConversation.emails) : undefined}
          onSetTag={(color) => onSetTag?.(contextMenuEmail!.id, color, emailKeyFor(contextMenuEmail!), contextMenuConversation?.emails ?? [contextMenuEmail!])}
          onMoveToMailbox={(mailboxId) => onMoveToMailbox?.(contextMenuEmail!.id, mailboxId, emailKeyFor(contextMenuEmail!), contextMenuConversation?.emails ?? [contextMenuEmail!])}
          onRemoveFromFolder={() => void removeFromFolder(contextMenuConversation ? rowMessages(contextMenuConversation.emails, 'removeFromFolder', rowWhere()) : [contextMenuEmail!])}
          onMarkAsSpam={() => onMarkAsSpam?.(contextMenuEmail!, contextMenuConversation?.emails)}
          onUndoSpam={() => onUndoSpam?.(contextMenuEmail!, contextMenuConversation?.emails)}
          onEditDraft={() => onEditDraft?.(contextMenuEmail!)}
          onEditAsNew={onEditAsNew ? () => onEditAsNew(contextMenuEmail!) : undefined}
          onCancelScheduledForEdit={onCancelScheduledForEdit ? () => onCancelScheduledForEdit(contextMenuEmail!) : undefined}
          onCancelScheduledSend={onCancelScheduledSend ? () => void onCancelScheduledSend(contextMenuEmail!) : undefined}
          onRescheduleScheduled={onRescheduleScheduled ? () => onRescheduleScheduled(contextMenuEmail!) : undefined}
          copyTargets={copyTargets}
          copyOwn={ownTarget}
          onCopyToAccount={async (accountId, mailboxId) => {
            const emails = selectedEmailKeys.has(emailKeyFor(contextMenuEmail!)) && selectedEmailKeys.size > 1
              ? resolveSelectedEmails(emailStore.getState())
              : contextMenuConversation ? rowMessages(contextMenuConversation.emails, 'copy', rowWhere()) : [contextMenuEmail!];
            await copyToAccount(emails, accountId, mailboxId);
          }}
          onOpenInTab={onOpenInTab && contextMenuEmail ? (side) => onOpenInTab(contextMenuEmail, side ? "side" : "front") : undefined}
          onOpenInWindow={openInWindow && contextMenuEmail ? () => openInWindow(contextMenuEmail) : undefined}
          // Export, print and View source follow the device policy of the row's own account.
          onExport={contextMenuEmail && !canExport(deviceSubjectOf(contextMenuEmail, emailStore.getState)) ? undefined : () => {
            const target = contextMenuEmail!;
            void exportEmail(target, {
              onArchive: onArchive ? () => onArchive(target) : undefined,
              onDelete: onDelete ? () => onDelete(target) : undefined,
              archiveEnabled: archiveActionEnabled,
            });
          }}
          onPrint={onEmailSelect && !(contextMenuEmail && !canPrint(deviceSubjectOf(contextMenuEmail, emailStore.getState))) ? () => {
            // The print window opens in the click; the reader fills it once
            // the message is open.
            const target = contextMenuEmail!;
            if (requestPrint(actionKeyFor(target), deviceSubjectOf(target, emailStore.getState))) onEmailSelect(target);
          } : undefined}
          onViewSource={contextMenuEmail && !canExport(deviceSubjectOf(contextMenuEmail, emailStore.getState)) ? undefined : onViewSource && (() => onViewSource(contextMenuEmail!))}
          onBatchMarkAsRead={(read) => markSelectionRead(read)}
          onBatchSetStarred={(starred) => void handleBatchSetStarred(starred)}
          section={menuSection}
          extraEntries={menuFromBatchBar ? (
            <PluginMenuSection
              surface="message-bulk-actions"
              context={bulkActionContext}
              accountKind={folderAccountKind}
              mailboxRole={effectiveMailboxRole ?? null}
              root={batchBarRef}
              onRan={closeContextMenu}
            />
          ) : undefined}
          batchTagIds={selectionTags.all}
          batchPartialTagIds={selectionTags.some}
          batchTagScope={selectionTags.scope}
          onBatchToggleTag={handleBatchToggleTag}
          onBatchDelete={() => void handleBatchDelete()}
          onBatchArchive={() => void handleBatchArchive()}
          batchEmails={selectedEmailsForRemoval}
          onBatchRemoveFromFolder={() => void handleBatchRemoveFromFolder()}
          onBatchMoveToMailbox={(mailboxId) => void handleBatchMoveToMailbox(mailboxId)}
          onBatchMarkAsSpam={() => void handleBatchMarkAsSpam()}
          onBatchUndoSpam={() => void handleBatchUndoSpam()}
        />
      )}

    </div>
    </TagDisplaySourceContext.Provider>
    </RowTranslatorsProvider>,
  );
});
