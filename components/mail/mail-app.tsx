"use client";

import { useEffect, useLayoutEffect, useState, useRef, useMemo, useCallback, useId } from "react";
import { useTranslations } from "next-intl";
import { useAuthGate } from "@/hooks/use-auth-gate";
import { MvComposeWindow } from "@/components/email/mv-compose-window";
import { usePinnedPerSession } from "@/hooks/use-pinned-per-session";
import { useConfig } from "@/hooks/use-config";
import { productName } from "@/lib/product-name";
import { displayText } from "@/lib/bidi";
import { MessageListTabs, useMessageListPanelProps } from "@/components/email/message-list-tabs";
import type { ComposerDraftData } from "@/components/email/email-composer";
import { currentStoreEpoch } from "@/lib/store-epoch";
import { ReplyDock, type DockedMessage } from "@/components/mail/reply-dock";
import { toUnicodeEmail } from "@/lib/idn";
import { draftLoginIsHere, useComposerSession } from "@/components/mail/use-composer-session";
import { useComposeEntries, type DraftRequest } from "@/components/mail/use-compose-entries";
import { useMailDataSync } from "@/components/mail/use-mail-data-sync";
import { usePhoneConversation } from "@/components/mail/use-phone-conversation";
import { useEmailActions } from "@/components/mail/use-email-actions";
import { useOutgoingMail } from "@/components/mail/use-outgoing-mail";
import { useMailShortcuts } from "@/components/mail/use-mail-shortcuts";
import { readerLoginOf, stillLoginsMessage } from "@/components/mail/reader-login";
import { useMailboxNavigation } from "@/components/mail/use-mailbox-navigation";
import { useFolderActions } from "@/components/mail/use-folder-actions";
import { useMailAttachments } from "@/components/mail/use-mail-attachments";
import { useMailSearch } from "@/components/mail/use-mail-search";
import { SavedSearchButtons, SearchFolderSelect } from "@/components/mail/mail-search-controls";
import { nextSendTime, scheduledShownTotal, withoutHeldSend } from "@/lib/held-send";
import { resumeHeldAnswers } from "@/lib/outgoing/held-answers";

import { MobileHeader } from "@/components/layout/mobile-header";
import { ThreadGroup, Email, Mailbox, UNIFIED_MAILBOX_IDS, UNIFIED_ROLE_BY_ID, crossViewForId, customViewName, isCustomView, isUnifiedMailboxId } from "@/lib/jmap/types";
import { useAccountStore } from "@/stores/account-store";
import { useShallow } from "zustand/react/shallow";
import { usePolicyStore } from "@/stores/policy-store";
import { useArchiveActionEnabled } from "@/lib/archive-gate";
import type { UnifiedAccountClient } from "@/lib/unified-mailbox";
import { useEmailStore } from "@/stores/email-store";
import { captureOpenFolder, hasOldRows, type OpenFolder } from "@/stores/email/list-requests";
import { reloadCurrentEmailList } from "@/stores/email/reload-list";
import { messageMatcher, singleEmailMatcher } from "@/stores/email/row-patches";
import { resolveEmailBlobContext, emailWriteSource, moveFoldersFor } from "@/stores/email/routing";
import { buildUnifiedAccountClients, unifiedScopeOptions } from "@/stores/email/account-clients";
import { type EmailBlobContext, type ListRow } from "@/stores/email/types";
import { useMoveFolders, useMoveUnavailableHint } from "@/hooks/use-move-folders";
import { type DraftSource } from "@/lib/draft-source";
import { toast } from "@/stores/toast-store";
import { fileWithOriginalTargets } from "@/lib/outgoing/file-with-original";
import { undoLabels } from "@/lib/email-action-toast";
import { useAuthStore } from '@/stores/auth-store';
import { isAppLockedNow } from '@/lib/app-lock/state';
import { redirectToLogin, saveRedirectAfterLogin, canEnterLoginInPlace } from '@/stores/auth/login-redirect';
import { useRouter } from '@/i18n/navigation';
import { useSettingsStore } from "@/stores/settings-store";
import { useDrawnMailLayout, useEffectiveMailLayout } from "@/hooks/use-effective-mail-layout";
import { isOfflineNow } from "@/lib/offline/state";
import { useContactStore } from "@/stores/contact-store";
import { useIdentityStore } from "@/stores/identity-store";
import { useUIStore, sidebarFolded, listPaneCssSize, EMAIL_LIST_MIN, EMAIL_LIST_MAX, EMAIL_LIST_HEIGHT_MIN, EMAIL_LIST_HEIGHT_MAX, READING_PANE_MIN_WIDTH, READING_PANE_MIN_HEIGHT, COMPOSER_PANE_MIN_HEIGHT, type ActiveView } from "@/stores/ui-store";
import { atLeast, PHONE_BELOW, useDeviceDetection } from "@/hooks/use-media-query";
import { useCloseOnBack } from "@/hooks/use-close-on-back";
import { useCloseOnFolderChange } from "@/hooks/use-close-on-folder-change";
import { useEdgeDrawer } from "@/hooks/use-edge-drawer";
import { useCornerInUse } from "@/hooks/use-corner-in-use";
import { usePaneSize } from "@/hooks/use-pane-size";
import { useIsFocusedProTab, useIsTabInFront, useOwnsKeyboard, usePaneId } from "@/hooks/use-pane-context";
import type { MailLayout } from "@/stores/settings-state";
import { useDesktopPrefs } from "@/lib/desktop/preferences";
import { hasDesktopWindows } from "@/lib/popout/support";
import { doubleClickOpensWindow } from "@/lib/popout/double-click";
import { getDesktopBridge } from "@/lib/desktop/bridge";
import { mailKeyHint } from "@/lib/keyboard-shortcuts/key-table";
import { useRefreshGesture } from "@/hooks/use-refresh-gesture";
import { useConfirmDialog } from "@/hooks/use-confirm-dialog";
import { MailAskProvider, useMailAskOwner } from "@/components/email/mail-ask";
import { debug } from "@/lib/debug";
import { useNewMailAlerts } from "@/hooks/use-new-mail-alerts";
import { useMailStatusAnnouncements } from "@/hooks/use-mail-status-announcements";
import { cn } from "@/lib/cn";
import { localizeMailboxName } from "@/lib/mailbox-label";
import { conversationInList, emailKeyFor, threadKeyFor } from "@/lib/thread-utils";
import { actionKeyFor } from "@/lib/mail-origin";
import { shownListEmails, stepListEmail } from "@/lib/list-step";
import { clientForLogin } from "@/lib/login-client";
import { refreshMailView } from "@/lib/manual-mail-refresh";
import { MailFolderMenu, MailFolderMenuItems, MailListMenuEntries } from "@/components/email/mail-list-menus";
import { ListHeader } from "@/components/mail/list-header";
import { onLayoutCommand } from "@/lib/layout-commands";
import { ContextMenuItem } from "@/components/ui/context-menu";
import { DragDropProvider } from "@/contexts/drag-drop-context";
import { isFilterEmpty } from "@/lib/jmap/search-utils";
import { WelcomeBanner } from "@/components/ui/welcome-banner";
import { FirstStartNoticeBar } from "@/components/ui/first-start-notice";
import { NavigationRail } from "@/components/layout/navigation-rail";
import { FloatingComposeButton, floatingComposeShown } from "@/components/mail/floating-compose-button";
import { AppMain } from "@/components/layout/app-landmarks";
import { MvSidePanel } from "@/components/layout/mv-side-panel";
import { PluginSidePanel } from "@/components/plugins/plugin-side-panels";
import { useSidebarApps } from "@/hooks/use-sidebar-apps";
import { useIdentitySync } from "@/hooks/use-identity-sync";
import { useIsEmbedded } from "@/hooks/use-is-embedded";
import { handOffComposeTab, takeHandedOffComposeDraft, useProTabStore, type ProComposeTabData } from "@/stores/pro-tab-store";
import { useProMultiAccountMailboxes } from "@/hooks/use-pro-multi-account-mailboxes";
import { usePhishingReportStore } from "@/stores/phishing-report-store";
import { openMailImport } from "@/stores/mail-transfer-store";
import { resolveComposeAccountEmail } from "@/lib/reply-identity";
import { useProMultiAccountIdentities } from "@/hooks/use-pro-multi-account-identities";
import { Mail, MailOpen, CheckSquare, RefreshCw, Reply, ReplyAll, Forward, Archive, Trash2, FolderInput, ShieldAlert, ShieldCheck, SlidersHorizontal, Upload, Star } from "@/components/icons";
import { useRegisterCommands } from "@/lib/command-registry";
import { moveMailboxIcon } from "@/components/email/move-target-list";
import { useDesktopWindowName } from "@/lib/desktop/window-name";
import { SearchResultCount } from "@/components/email/search-result-count";
import { useDocumentTitle } from "@/hooks/use-document-title";
import { useTitleBadgeCount } from "@/hooks/use-title-badge";
import { mailTitleContext, mailboxTitleLine } from "@/lib/tab-title";
import { useOtherAccountsUnread } from "@/hooks/use-all-inboxes-unread";
import { usePluginStore } from "@/stores/plugin-store";
import { expectMailContent } from "@/lib/plugin-sandbox/start-gate";
import { AppTopBannerSlot } from "@/components/plugins/app-top-banner-slot";
import { setNotificationReplyOpener } from "@/lib/pwa-notify/page-actions";
import { setMailLinkOpener } from "@/lib/desktop/mail-links";
import { PLUGIN_REPLY_EVENT, type PluginReplyRequest } from "@/lib/plugin-sandbox/compose-events";
import { onOpenEmail, type OpenEmailHandler, type OpenEmailOutcome } from "@/lib/plugin-sandbox/open-email";
import { usePopoutsAvailable } from "@/hooks/use-popouts-available";
import { openComposerWindow } from "@/lib/popout/open";
import { openComposerInWindow } from "@/lib/popout/compose-in-window";
import { keepRescuedDraft, noteShownRescuedDraft, onRescuedDraft, returnShownRescuedDraft, showRescuedDraft } from "@/lib/popout/rescued-drafts";
import { mailPageReplyContext } from "@/components/mail/reply-context";
import { useStableHandlers } from "@/hooks/use-stable-handlers";
// Resets that run on every open, folder switch and search (cursorOnly, openFailure, the
// conversation and reply draft) used to draw the whole page once more for nothing.
import { useQuietState } from "@/hooks/use-quiet-state";
import { prefetchEmailContent, requestEmailContent } from "@/lib/email-prefetch";
import { buildComposeTabTitle } from "@/lib/subject-prefix";
import { parseMailPath } from "@/lib/deep-links";
import { initialLinkSearch, useLiteLinkSegments } from "@/hooks/use-lite-link-segments";
import { useMinimisedComposerFlush } from "@/hooks/use-minimised-composer-flush";
import { MailConversationSkeleton, MailSkeleton } from "@/components/boot-skeleton/mail-skeleton";
import { useSkeletonLabels } from "@/components/boot-skeleton/use-skeleton-labels";
import { useMailHistory } from "@/components/mail/use-mail-history";
import { useReplyDrafts, type DraftsChanged } from "@/components/mail/use-reply-drafts";
import { MV_CONVERSATION_WAIT_MS, useReaderConversation } from "@/components/mail/use-reader-conversation";
import { listEmailFor, stampOpenedEmail } from "@/components/mail/opened-email";
import { useMailLinkOnLoad } from "@/components/mail/use-mail-link-on-load";
import { useFullscreenAddress } from "@/components/mail/use-fullscreen-address";
import { useMailDeepLinks } from "@/components/mail/use-mail-deep-links";
import { renderAttachmentPreview, renderMailDialogs } from "@/components/mail/mail-dialogs";
import { PreviewArea } from "@/components/files/preview-area";
import { usePreviewInArea } from "@/components/mail/use-open-attachment";
import { preloadEmailViewer, renderMailReader } from "@/components/mail/mail-reader";
import { settleStartMailLink } from "@/stores/email/snapshot";
import { pickedEmail } from "@/stores/email/slices/selection";
import { HELD_CONVERSATION_WAIT_MS } from "@/lib/slow-load";
import { renderPhoneConversation } from "@/components/mail/mail-phone-conversation";
import { renderContinueDraftBanner } from "@/components/mail/mail-continue-draft-banner";
import { renderMailList } from "@/components/mail/mail-list";
import { renderMailSearchBar } from "@/components/mail/mail-search-bar";
import { StableResizeHandle, renderMailFolderColumn } from "@/components/mail/mail-folder-column";
import { renderMailTopBars, resolveMvTopBarScope } from "@/components/mail/mail-top-bars";
import { renderMailComposer } from "@/components/mail/mail-page-composer";
import { useColumnWidths } from "@/hooks/use-column-widths";
import { useEmailStoreApi, useIsFolderTab } from "@/hooks/use-email-store-api";
import { useMailDuty } from "@/hooks/use-mail-duty";
import { useSourceRequestStore } from "@/hooks/use-message-file-actions";
import { useDoubleClickHold } from "@/components/mail/use-double-click-hold";

/** The window is wide enough for Pro, which takes the standard pages over. */
const proTakesOver = () => useSettingsStore.getState().proInterface && window.matchMedia(atLeast(PHONE_BELOW)).matches;

const NO_ROWS: Email[] = [];

export interface MailAppProps {
  /**
   * Path segments after `/mail` (`['message', '<id>']`). Applied once, after
   * the JMAP session is up; see the deep-link effect below.
   */
  linkSegments?: string[];
  /** The folder was picked another way than by its tab: "Go to Sent" in a folder's own tab. */
  onFolderShown?: (mailboxId: string) => void;
}


/** No network, or this login's mail server can't be reached. */
function offlineNow(client: { getServerUrl?: () => string }): boolean {
  return (typeof navigator !== 'undefined' && navigator.onLine === false) || isOfflineNow(client.getServerUrl?.());
}

/**
 * The mail view: folders, list and reader. In Pro a folder has it in a tab of its own too
 * (ProFolderTabBody), over a store of its own (EmailStoreContext) and without the folder
 * column. What the page needs done once, one of the views on it does (useMailDuty).
 */
export function MailApp({ linkSegments: routeSegments, onFolderShown }: MailAppProps = {}) {
  const isFolderTab = useIsFolderTab();
  const onDuty = useMailDuty(!isFolderTab);
  const emailStore = useEmailStoreApi();
  // Static Lite build: the route params are empty, read the link from the URL.
  const linkSegments = useLiteLinkSegments('mail', routeSegments);
  const t = useTranslations();
  // First-start notices wait until the welcome tips are closed: one thing at a time.
  // The page skeleton the gates below draw: the same one the server sent.
  const skeletonLabels = useSkeletonLabels();
  const tNotifications = useTranslations('notifications');
  // The toasts' Undo after a delete to Trash, archive, move or spam report.
  const undo = undoLabels(tNotifications);
  const tCommon = useTranslations('common');
  const tComposeUx = useTranslations('compose_ux');
  const appName = productName(useConfig().appName);
  // The list is the category tabs' panel while the tabs are shown.
  const messageListPanelId = useId();
  const messageListPanelProps = useMessageListPanelProps(messageListPanelId);
  const mailLayout = useDrawnMailLayout();
  const chosenMailLayout = useEffectiveMailLayout();
  const interfaceLayout = useSettingsStore((state) => state.interfaceLayout);
  const replyUnderMessage = useSettingsStore((state) => state.replyUnderMessage);
  // Phones present search full-screen from the header field rather than
  // giving it a permanent second bar under the header.
  const [mobileSearchOpen, setMobileSearchOpen] = useQuietState(false);
  // A notification's Reply, waiting for its message to be the open one.
  const [pendingNotificationReply, setPendingNotificationReply] = useState<{ emailId: string; text: string } | null>(null);
  const { dialogProps: confirmDialogProps, confirm: confirmDialog } = useConfirmDialog();
  // Everything but the questions before sending is asked in the page, where it was started.
  const { ask, fallback: askFallback } = useMailAskOwner();
  const { showAppsModal, inlineApp, handleManageApps, handleInlineApp, closeInlineApp, closeAppsModal } = useSidebarApps();
  const [showShortcutsModal, setShowShortcutsModal] = useState(false);
  // A message that couldn't be fetched: the reader says so, with Retry (mail-p2-7).
  const [openFailure, setOpenFailure] = useQuietState<{ target: { id: string } & Partial<Pick<Email, 'sourceClientAccountId' | 'sourceAccountId'>>; offline: boolean } | null>(null);
  // The message the palette's "Move to…" was picked for.
  const [moveDialogEmail, setMoveDialogEmail] = useState<Email | null>(null);
  useCloseOnFolderChange(emailStore, !!moveDialogEmail, useCallback(() => setMoveDialogEmail(null), []));
  // The empty reading pane's slot for a selection; the list draws into it (mail-10).
  const [selectionPaneHost, setSelectionPaneHost] = useState<HTMLDivElement | null>(null);
  // The scheduled message Reschedule was picked for in the list's menu.
  const [rescheduleTarget, setRescheduleTarget] = useState<Email | null>(null);
  // Column resize state (disable transitions during drag)
  const [isResizing, setIsResizing] = useState(false);
  const dragStartWidth = useRef(0);
  const listPaneRef = useRef<HTMLElement>(null);
  const listHold = useDoubleClickHold(listPaneRef);
  const appRootRef = useRef<HTMLDivElement>(null);
  // Mountain View: the open message's whole conversation, light properties only.
  const [mvConversationResult, setMvConversationResult] = useQuietState<{
    emails: Email[]; source: EmailBlobContext; threadId: string;
  } | null>(null);
  // The thread whose conversation is being fetched, so the viewer waits for it
  // instead of showing the message alone first. (#1223)
  const [mvConversationLoading, setMvConversationLoading] = useQuietState<string | null>(null);
  const mvConversationLoadRef = useRef<{
    client: NonNullable<EmailBlobContext['client']>; accountId?: string;
    threadId: string; emailId: string; startedAt: number; order: number; promise: Promise<Email[] | null>;
  } | null>(null);
  // The open that put a message on screen together with its conversation (or
  // with none, a message alone in its thread). The effect below then has
  // nothing to fetch, and resetting and setting it again would draw the whole
  // mail view twice more for each message opened.
  const mvConversationSettledRef = useRef<{
    emailId: string; threadId: string; client: EmailBlobContext['client']; accountId?: string;
  } | null>(null);
  // compose-p2-6: a reply to the open message saved as a draft. The reader
  // shows it under the message, and Reply opens it again. The conversation
  // fetch notes the thread's drafts; a scan reads them fresh after a composer
  // closed or a draft went.
  const [replyDraft, setReplyDraft] = useQuietState<{ emailKey: string; draft: Email; source: DraftSource } | null>(null);
  const [replyDraftScan, setReplyDraftScan] = useState<{ emailKey: string; n: number } | null>(null);
  // Drafts the composer's bin discarded while their Undo is offered. They are
  // still on the server, but neither the card nor Reply offers them; the card
  // used to come back as the composer closed and stay after the delete
  // (compose-p3-2).
  const [discardingDraftIds, setDiscardingDraftIds] = useState<ReadonlySet<string>>(() => new Set());
  const discardingDraftIdsRef = useRef(discardingDraftIds);
  discardingDraftIdsRef.current = discardingDraftIds;
  const noteDiscardingDraft = (draftId: string) => setDiscardingDraftIds((prev) => new Set(prev).add(draftId));
  const forgetDiscardingDraft = (draftId: string) => setDiscardingDraftIds((prev) => {
    if (!prev.has(draftId)) return prev;
    const next = new Set(prev);
    next.delete(draftId);
    return next;
  });
  const conversationDraftsRef = useRef<{ threadId: string; emailKey: string; order: number; drafts: Email[] } | null>(null);
  const replyDraftLookedRef = useRef<string | null>(null);
  const draftsChangedRef = useRef<DraftsChanged>({ order: 0, messages: new Map() });
  const [rateLimitSecondsLeft, setRateLimitSecondsLeft] = useState<number | null>(null);
  const [pendingMailtoAccountChoice, setPendingMailtoAccountChoice] = useState<DraftRequest | null>(null);
  const [isProtocolAccountSwitching, setIsProtocolAccountSwitching] = useState(false);
  const markAsReadTimeoutRef = useRef<NodeJS.Timeout | null>(null);
  // Counts opens, so a slow fetch can tell it was overtaken (handleEmailSelect).
  const emailOpenSeqRef = useRef(0);
  const { isAuthenticated, client, logout, switchAccount, activeAccountId, isLoading: authLoading, connectionLost, isRateLimited, rateLimitUntil } = useAuthStore(useShallow((state) => ({
    isAuthenticated: state.isAuthenticated,
    client: state.client,
    logout: state.logout,
    switchAccount: state.switchAccount,
    activeAccountId: state.activeAccountId,
    isLoading: state.isLoading,
    connectionLost: state.connectionLost,
    isRateLimited: state.isRateLimited,
    rateLimitUntil: state.rateLimitUntil,
  })));
  const { identities } = useIdentityStore(useShallow((state) => ({ identities: state.identities })));
  const multiAccountIdentities = useProMultiAccountIdentities();
  useIdentitySync(onDuty);
  const trustedSendersAddressBook = useSettingsStore((state) => state.trustedSendersAddressBook);
  const sendDelaySeconds = useSettingsStore((state) => state.sendDelaySeconds);
  const selectionSummary = useSettingsStore((state) => state.selectionSummary);
  const { loadTrustedSendersBook, trustedSendersLoaded } = useContactStore(useShallow((state) => ({ loadTrustedSendersBook: state.loadTrustedSendersBook, trustedSendersLoaded: state.trustedSendersLoaded })));

  // Load trusted senders address book when feature is enabled
  useEffect(() => {
    if (trustedSendersAddressBook && client && !trustedSendersLoaded) {
      loadTrustedSendersBook(client);
    }
  }, [trustedSendersAddressBook, client, trustedSendersLoaded, loadTrustedSendersBook]);

  useEffect(() => {
    if (!isRateLimited || !rateLimitUntil) {
      setRateLimitSecondsLeft(null);
      return;
    }

    const updateCountdown = () => {
      const seconds = Math.max(1, Math.ceil((rateLimitUntil - Date.now()) / 1000));
      setRateLimitSecondsLeft(seconds);
    };

    updateCountdown();
    const timer = setInterval(updateCountdown, 1000);
    return () => clearInterval(timer);
  }, [isRateLimited, rateLimitUntil]);

  const reloadCurrentList = useCallback((opts?: { background?: boolean }) => {
    if (client) reloadCurrentEmailList(emailStore.getState, client, opts);
  }, [emailStore, client]);

  const rateLimitStateRef = useRef<{ client: typeof client; isRateLimited: boolean }>({
    client,
    isRateLimited,
  });

  // When a 429 cooldown finishes on the active client, reload the open folder
  // so a list that failed to load during the pause recovers automatically (#2104).
  useEffect(() => {
    const prev = rateLimitStateRef.current;
    rateLimitStateRef.current = { client, isRateLimited };
    if (!isAuthenticated || !client) return;
    if (prev.client !== client || !prev.isRateLimited || isRateLimited) return;
    const state = emailStore.getState();
    const hasVisibleEmails = (state.isScheduledView ? state.scheduledEmails : state.emails).length > 0;
    reloadCurrentList(hasVisibleEmails ? { background: true } : undefined);
  }, [emailStore, client, isAuthenticated, isRateLimited, reloadCurrentList]);

  // Phone, compact desktop or desktop (classifyWidth). A phone on its side is
  // a compact desktop: the rail at the side costs no height.
  const { isMobile, isCompact } = useDeviceDetection();
  const isEmbedded = useIsEmbedded();
  // A message or conversation link shows the reader from the first frame, as
  // the page skeleton draws it, in its loading state until the link has been
  // applied. Otherwise the focused layout and phones showed the list alone
  // while the session came up and only then opened the reader.
  const [deepLinkPane, setDeepLinkPane] = useState<'message' | 'thread' | null>(() => {
    if (isEmbedded || typeof window === 'undefined') return null;
    const link = parseMailPath(linkSegments ?? [], new URLSearchParams(initialLinkSearch('mail')));
    return link?.kind === 'message' || link?.kind === 'thread' ? link.kind : null;
  });
  // Whether the page is still applying the link it was loaded on. The
  // address is left as it was loaded until then (useMailHistory), so a
  // reload never shows another folder's address in between.
  const [startLinkPending, setStartLinkPending] = useState(() => {
    if (isEmbedded || typeof window === 'undefined') return false;
    return parseMailPath(linkSegments ?? [], new URLSearchParams(initialLinkSearch('mail'))) !== null;
  });
  const settleStartLink = useCallback(() => {
    settleStartMailLink();
    setDeepLinkPane(null);
    setStartLinkPending(false);
  }, []);
  // A linked message needs the reader's code: fetched while the session is
  // still being restored, not after.
  useEffect(() => {
    if (deepLinkPane !== null) preloadEmailViewer().catch(() => { /* tried again when the reader mounts */ });
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  /**
   * Mountain View's list cursor. `j` / `k` there move a highlight without
   * opening the conversation, marking it read or changing the URL - only
   * Enter / `o` / a click do that. The app otherwise treats "selected" and
   * "open" as the same thing, so Mountain View keeps the selection (every
   * action already targets it) and records that it is only a cursor.
   */
  const [cursorOnly, setCursorOnly] = useQuietState(false);
  // Desktop lifts search into a global header. Mobile keeps its native
  // one-pane flow, with Mountain View's own app chrome.
  const mvShell = interfaceLayout === 'mountain-view' && !isMobile && !isEmbedded;
  const mvMobile = interfaceLayout === 'mountain-view' && isMobile && !isEmbedded;
  const { desktopClicks, emptyPane, listHeader, listHeaderActions, topBar, composeFullArea } = useSettingsStore(useShallow((state) => ({
    desktopClicks: state.desktopClicks, emptyPane: state.emptyPane, listHeader: state.listHeader, listHeaderActions: state.listHeaderActions, topBar: state.topBar, composeFullArea: state.composeFullArea,
  })));
  const mailLayoutKeys = useOwnsKeyboard();
  // Without a reading pane beside it, a list in a tab has that cursor too: the row of the
  // message it was left from, and where Thunderbird's keys move to.
  const paneCursor = isEmbedded && !isMobile && mailLayout === 'focus';
  const cursorList = mvShell || paneCursor;
  // Mountain View reads a thread as one conversation in the viewer, on the
  // phone as on the desktop, so both show the same order and details. (#1224)
  // With "Show the whole conversation" off the reader shows the opened
  // message alone, in every layout.
  const showConversationInReader = useSettingsStore((state) => state.showConversationInReader);
  const mvConversationView = (mvShell || mvMobile) && showConversationInReader;
  // Pane hosting (Pro shell). When this app renders inside a Pro pane, the
  // pane publishes its width and id; `isMobile` above is then pane-based,
  // and layout that would use viewport-fixed positioning must scope itself
  // to the pane instead (`paneMobile` below).
  const paneWidth = usePaneSize();
  const proPaneId = usePaneId();
  const tabInFront = useIsTabInFront();
  const isFocusedProTab = useIsFocusedProTab();
  // The apps that refresh themselves; F5 on any other Pro tab refreshes the mail.
  const refreshIsMails = useProTabStore((state) => {
    const id = state.focusedPaneId === "split" ? state.activeSplitTabId : state.activeTabId;
    const kind = state.tabs.find((tab) => tab.id === id)?.kind;
    return kind !== "calendar" && kind !== "tasks" && kind !== "contacts" && kind !== "files";
  });
  const isPaneScoped = paneWidth !== null;
  const paneMobile = isPaneScoped && isMobile;
  // Persisted column widths are viewport-sized; inside a (possibly split)
  // pane they must never exceed the pane, or the layout stays "squeezed"
  // after a split closes and reopens at a different size.
  const clampEmailListWidth = (width: number) =>
    paneWidth !== null ? Math.min(width, Math.max(220, Math.floor(paneWidth * 0.55))) : width;
  const { activeView: pageView, sidebarOpen: pageSidebarOpen, setSidebarOpen, setActiveView: setPageView, sidebarCollapsed } = useUIStore(useShallow((state) => ({
    activeView: state.activeView,
    sidebarOpen: state.sidebarOpen,
    setSidebarOpen: state.setSidebarOpen,
    setActiveView: state.setActiveView,
    // On a compact desktop the folders show as icons until opened.
    sidebarCollapsed: sidebarFolded(state, isCompact),
  })));
  const {
    sidebarWidth, emailListWidth, emailListHeight, setSidebarWidth, setEmailListWidth, setEmailListHeight,
    persistColumnWidths, resetSidebarWidth, resetEmailListWidth, resetEmailListHeight,
  } = useColumnWidths();
  // List or reader, where only one has room: a folder's own tab decides for itself. It
  // has no folder column to open.
  const [tabView, setTabView] = useState<ActiveView>('list');
  const activeView = isFolderTab ? tabView : pageView;
  const setActiveView = isFolderTab ? setTabView : setPageView;
  const sidebarOpen = pageSidebarOpen && !isFolderTab;
  const {
    showComposer, setShowComposer, composerMode, setComposerMode, composerDraftText, setComposerDraftText, composerAttachOriginals, setComposerAttachOriginals,
    pendingDraft, setPendingDraft, composerSessionId, setComposerSessionId, composerSessionRef,
    composerRemount, setComposerRemount, composerRemountRef, handedOffSource, setHandedOffSource,
    composerHostRef, dockedSession, setDockedSession, paneSession, setPaneSession,
    resumedReplySession, setResumedReplySession, showComposerRef, composerStaysHereRef, composerHereSessionRef,
    composerPrefill, setComposerPrefill, composerQuoteHeader, setComposerQuoteHeader,
    suppressComposerStateSaveSessionRef, composerInitialFiles, setComposerInitialFiles, composerRequestCloseRef,
    mvReplyPoppedOut, handleMvPopOut, closeOpenComposer, keepWaitingDraft, takeWaitingDraft, offerDraft,
    revealComposer, openFreshComposer, clearComposer,
  } = useComposerSession(isMobile, setActiveView);
  const {
    conversationThread, conversationEmails, setConversationEmails, conversationBlobSource, isLoadingConversation, patchPhoneConversation,
    conversationOpenSeqRef, closePhoneConversation, showPhoneConversation, openPhoneConversation, reloadPhoneConversation,
  } = usePhoneConversation(setActiveView);
  // On a phone the reading pane covers the list, the header and the tab bar.
  // The view outlives this component, but the composer and the conversation
  // in that pane don't: coming back to Mail after the tour opened the
  // composer (or after leaving any open composer) showed only the empty
  // welcome pane, with no way back. With nothing to read, show the list.
  // A window narrowed to phone size with a message or the composer open keeps
  // showing it: on the list, the composer would be open with no way to reach it.
  // Only as it narrows: a phone's list can sit on a message kept selected behind
  // it, and coming back to Mail is no reason to open that again. A Mountain View
  // cursor is not an open message either.
  const wasMobileRef = useRef(isMobile);
  useEffect(() => {
    const narrowed = isMobile && !wasMobileRef.current;
    wasMobileRef.current = isMobile;
    if (!isMobile) return;
    const hasContent = showComposer || (!!emailStore.getState().selectedEmail && !cursorOnly);
    const view = isFolderTab ? tabView : useUIStore.getState().activeView;
    if (view === "viewer" && !hasContent) setActiveView("list");
    else if (view === "list" && hasContent && narrowed) setActiveView("viewer");
    // Only when the device class changes; opening and closing set the view themselves.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isMobile, setActiveView]);
  const {
    emails,
    mailboxes,
    selectedEmail,
    selectedMailbox,
    quota,
    selectEmail,
    selectMailbox,
    selectedEmailKeys,
    selectAllEmails,
    clearSelection,
    fetchEmails,
    markAsRead,
    searchQuery,
    isLoading,
    isLoadingEmail,
    picked,
    setLoadingEmail,
    beginOpenEmail,
    holdForOpenEmail,
    finishOpenEmail,
    abandonOpenEmail,
    searchFilters,
    searchMailboxId,
    isAdvancedSearchOpen,
    setSearchQuery,
    setSearchFilters,
    setSearchMailboxId,
    clearSearchFilters,
    toggleAdvancedSearch,
    advancedSearch,
    selectedKeyword,
    hasMoreEmails,
    fetchEmailContent,
    isUnifiedView,
    unifiedRole,
    listQueryTotal,
    scheduledEmails,
    scheduledTotal,
    scheduledTotalByAccount,
    scheduledHasMore,
    isLoadingScheduled,
    isScheduledView,
    scheduledAccountScope,
    setScheduledView,
    fetchScheduledEmails,
    loadMoreScheduledEmails,
    rescheduleScheduledEmail,
    refreshScheduledMetadata,
    clearPendingUndoSend,
    pendingUndoSend,
    crossUnreadCount,
    accountMailboxes,
    accountSharedMailboxes,
    viewingAccountId,
    setViewingAccount,
  } = useEmailStore(useShallow((state) => ({
    emails: state.emails,
    mailboxes: state.mailboxes,
    selectedEmail: state.selectedEmail,
    selectedMailbox: state.selectedMailbox,
    quota: state.quota,
    selectEmail: state.selectEmail,
    selectMailbox: state.selectMailbox,
    selectedEmailKeys: state.selectedEmailKeys,
    selectAllEmails: state.selectAllEmails,
    clearSelection: state.clearSelection,
    fetchEmails: state.fetchEmails,
    markAsRead: state.markAsRead,
    searchQuery: state.searchQuery,
    isLoading: state.isLoading,
    isLoadingEmail: state.isLoadingEmail,
    setLoadingEmail: state.setLoadingEmail,
    beginOpenEmail: state.beginOpenEmail,
    holdForOpenEmail: state.holdForOpenEmail,
    picked: pickedEmail(state),
    finishOpenEmail: state.finishOpenEmail,
    abandonOpenEmail: state.abandonOpenEmail,
    searchFilters: state.searchFilters,
    searchMailboxId: state.searchMailboxId,
    isAdvancedSearchOpen: state.isAdvancedSearchOpen,
    setSearchQuery: state.setSearchQuery,
    setSearchFilters: state.setSearchFilters,
    setSearchMailboxId: state.setSearchMailboxId,
    clearSearchFilters: state.clearSearchFilters,
    toggleAdvancedSearch: state.toggleAdvancedSearch,
    advancedSearch: state.advancedSearch,
    selectedKeyword: state.selectedKeyword,
    hasMoreEmails: state.hasMoreEmails,
    fetchEmailContent: state.fetchEmailContent,
    isUnifiedView: state.isUnifiedView,
    unifiedRole: state.unifiedRole,
    listQueryTotal: state.totalEmails,
    scheduledEmails: state.scheduledEmails,
    scheduledTotal: state.scheduledTotal,
    scheduledTotalByAccount: state.scheduledTotalByAccount,
    scheduledHasMore: state.scheduledHasMore,
    isLoadingScheduled: state.isLoadingScheduled,
    isScheduledView: state.isScheduledView,
    scheduledAccountScope: state.scheduledAccountScope,
    setScheduledView: state.setScheduledView,
    fetchScheduledEmails: state.fetchScheduledEmails,
    loadMoreScheduledEmails: state.loadMoreScheduledEmails,
    rescheduleScheduledEmail: state.rescheduleScheduledEmail,
    refreshScheduledMetadata: state.refreshScheduledMetadata,
    clearPendingUndoSend: state.clearPendingUndoSend,
    pendingUndoSend: state.pendingUndoSend,
    crossUnreadCount: state.crossUnreadCount,
    accountMailboxes: state.accountMailboxes,
    accountSharedMailboxes: state.accountSharedMailboxes,
    viewingAccountId: state.viewingAccountId,
    setViewingAccount: state.setViewingAccount,
  })));

  // Mailboxes of the account currently being browsed. Mirrors the store's
  // action-mailbox resolution so a lookup by `selectedMailbox` hits the same
  // list the email fetch used.
  // While another login's list isn't loaded there are none: folder ids
  // repeat across logins, and the active login's list names other folders.
  const viewMailboxes = useMemo(
    () => (viewingAccountId
      ? (accountMailboxes[viewingAccountId] ?? (viewingAccountId === activeAccountId ? mailboxes : []))
      : mailboxes),
    [viewingAccountId, accountMailboxes, mailboxes, activeAccountId],
  );
  // "Move to" for the open message offers the folders of the login it is in
  // (moveFoldersFor); none, with the reason, while those can't be had.
  const readerMove = useMoveFolders(useMemo(() => (selectedEmail ? [selectedEmail] : []), [selectedEmail]));
  const moveUnavailableHint = useMoveUnavailableHint();
  // Move to… (the palette, the Move shortcut): the dialog for one message,
  // or why it can't be moved from here.
  const openMoveDialogFor = (email: Email) => {
    const offered = moveFoldersFor(emailStore.getState, [email]);
    if (offered.unavailable) toast.error(t('notifications.move_failed'), moveUnavailableHint(offered.unavailable));
    else setMoveDialogEmail(email);
  };


  // Pro shell: populate per-account mailbox cache so the sidebar can render
  // every connected account Thunderbird-style.
  useProMultiAccountMailboxes(onDuty);

  const enableUnifiedMailbox = useSettingsStore((s) => s.enableUnifiedMailbox);
  const delayedSendSupported = client?.hasScheduledMailbox?.() ?? client?.hasDelayedSend() ?? true;

  // Cross-account "All accounts" views: a sub-feature of the unified mailbox, so
  // they require Unified Mailbox to be enabled, plus the admin gate and the
  // per-user setting. Hooks are called unconditionally.
  const crossUnreadGate = usePolicyStore((s) => s.isFeatureEnabled('crossUnreadViewEnabled'));
  const crossStarredGate = usePolicyStore((s) => s.isFeatureEnabled('crossStarredViewEnabled'));
  const crossAllGate = usePolicyStore((s) => s.isFeatureEnabled('crossAllViewEnabled'));
  const enableCrossUnreadView = useSettingsStore((s) => s.enableCrossUnreadView);
  const enableCrossStarredView = useSettingsStore((s) => s.enableCrossStarredView);
  const enableCrossAllView = useSettingsStore((s) => s.enableCrossAllView);
  const showCrossUnread = enableUnifiedMailbox && crossUnreadGate && enableCrossUnreadView;
  const showCrossStarred = enableUnifiedMailbox && crossStarredGate && enableCrossStarredView;
  const showCrossAll = enableUnifiedMailbox && crossAllGate && enableCrossAllView;
  // A shared account's "Scheduled" row narrows the (account-aggregated)
  // scheduled list to that account; the own row shows everything.
  const scopedScheduledEmails = useMemo(
    () => scheduledAccountScope
      ? scheduledEmails.filter(email => email.scheduledAccountId === scheduledAccountScope)
      : scheduledEmails,
    [scheduledEmails, scheduledAccountScope],
  );
  const activeEmails = isScheduledView ? scopedScheduledEmails : emails;
  // What the keys, Next and Previous and a conversation's actions go by: none
  // while the rows in sight are still those of the folder open before.
  const usableEmails = useEmailStore(hasOldRows) ? NO_ROWS : activeEmails;
  // The default layout reads a thread as one conversation in the reading pane
  // too, as Mountain View does, on every width but a phone's (those keep their
  // own conversation view). The list then has one row per conversation.
  // "Show emails as individual messages" keeps the single message, and so
  // does "Show the whole conversation" off: the list then unfolds a
  // conversation into its messages.
  const disableThreading = useSettingsStore((s) => s.disableThreading);
  const paneConversationView = interfaceLayout !== 'mountain-view' && !isMobile && !disableThreading && !isScheduledView && showConversationInReader;
  const readerConversationView = mvConversationView || paneConversationView;
  // In an account-scoped scheduled view the visible rows are a filtered subset
  // of the loaded page, so "has more" must reflect that account's own total
  // rather than the combined one — otherwise the list looks complete while
  // later pages still hold mail for this account (or vice versa).
  const scopedScheduledHasMore = scheduledAccountScope
    ? scopedScheduledEmails.length < (scheduledTotalByAccount?.[scheduledAccountScope] ?? 0)
    : scheduledHasMore;
  const activeHasMore = isScheduledView ? scopedScheduledHasMore : hasMoreEmails;
  const activeIsLoading = isScheduledView ? isLoadingScheduled : isLoading;
  const includeGroupInUnified = useSettingsStore((s) => s.includeGroupInUnified);
  // A shared account left out of the unified mailbox (or taken back in)
  // recounts it and reloads its open list (#962).
  const unifiedExclusions = useSettingsStore((s) => JSON.stringify(s.unifiedExcludedSharedAccounts ?? {}));
  const unifiedCrossAccount = useSettingsStore((s) => s.unifiedCrossAccount);
  const unifiedCrossAccountGate = usePolicyStore((s) => s.isFeatureEnabled('unifiedCrossAccountEnabled'));
  const archiveActionEnabled = useArchiveActionEnabled();
  const accounts = useAccountStore((s) => s.accounts);
  const connectedAccountsSignature = useMemo(
    () => accounts.filter((a) => a.isConnected).map((a) => a.id).sort().join(","),
    [accounts],
  );
  // Cross-account is "active" when the user opted in, the admin allows it, and
  // more than one account is connected. Drives the sidebar header label: the
  // old "All accounts" when spanning accounts, else "Unified Mailbox".
  const crossAccountActive =
    unifiedCrossAccount &&
    unifiedCrossAccountGate &&
    accounts.filter((a) => a.isConnected).length > 1;

  // Mountain View's account popover offers the merged inbox above the addresses it
  // merges. Offering it when it cannot be built would give a row that selects
  // an empty list, so it appears on exactly the terms the sidebar's own
  // unified section does.
  const allInboxesReachable = enableUnifiedMailbox && crossAccountActive;
  const allInboxesSelected = selectedMailbox === UNIFIED_MAILBOX_IDS.inbox;
  const { spansAccounts: listSpansAccounts, browsedAccountLabel } = useMemo(
    () => resolveMvTopBarScope(selectedMailbox, selectedKeyword, viewMailboxes),
    [selectedMailbox, selectedKeyword, viewMailboxes],
  );

  // The node the Mountain View top bar renders under its search field; the filter
  // panel is portalled into it so it hangs off the control that opens it.
  const [filterAnchor, setFilterAnchor] = useState<HTMLDivElement | null>(null);

  // Builds the populated UnifiedAccountClient[] used by the unified-view
  // effects and one-shot actions in this page. Reads the settings at call time
  // so the latest toggle values are always honored. When the cross-account
  // sub-option is off, the unified mailbox stays within the active account
  // boundary (its own + shared folders); when on, it spans every login account.
  const buildPopulatedUnifiedAccounts = useCallback(
    (): Promise<UnifiedAccountClient[]> => buildUnifiedAccountClients(unifiedScopeOptions()),
    [],
  );

  const getMailtoProtocolAccounts = useCallback(() => {
    const connectedClients = useAuthStore.getState().getAllConnectedClients();
    return useAccountStore.getState().accounts.filter((account) =>
      account.isConnected && connectedClients.has(account.id)
    );
  }, []);

  const { proInterfaceActive, fullscreenReading, setFullscreenReading } = useMailHistory({
    activeAccountId, activeEmails: usableEmails, client, closePhoneConversation, conversationThread, cursorOnly, delayedSendSupported, emails,
    fetchEmails, fetchScheduledEmails, isAuthenticated, isEmbedded, keepsRow: paneCursor, mailboxes, selectEmail, setCursorOnly,
    // A double click opens a tab: the message it showed for a moment is no place to come back to.
    settling: listHold.held,
    selectMailbox, selectedEmail, selectedMailbox, setActiveView, setScheduledView, setShowComposer,
    composerRequestCloseRef, setSidebarOpen, showComposer, sidebarOpen, startLinkPending, viewingAccountId,
  });

  // What the list row of the open message stands for: with one row per
  // conversation, every message of that conversation the list holds.
  const selectedRowEmails = useMemo((): Email[] => {
    if (!selectedEmail) return [];
    if (!readerConversationView || disableThreading || isScheduledView) return [selectedEmail];
    return conversationInList(selectedEmail, usableEmails);
  }, [selectedEmail, readerConversationView, disableThreading, isScheduledView, usableEmails]);
  // The open message's list key, kept after the reader closes.
  const lastOpenedKeyRef = useRef<string | null>(null);
  useEffect(() => {
    if (picked) lastOpenedKeyRef.current = emailKeyFor(picked);
  }, [picked]);
  // Keyboard shortcuts handlers
  // j / k go on from the open message, or from the last one opened once the
  // reader is closed (Escape), not from the top. With the conversation in the
  // reading pane (the default layout's, Mountain View's) they step by
  // conversation, in the order the list's rows are drawn (#1904). Rows
  // folded away under a list header (a date group) are passed by.
  // So they do with Thunderbird's keys: folded, a conversation is one row there.
  const thunderbirdKeys = useSettingsStore((s) => s.keySet === 'thunderbird');
  const stepByRows = paneConversationView || (mvConversationView && !isScheduledView) || (thunderbirdKeys && !isScheduledView);
  const stepFrom = (direction: 1 | -1) => {
    const listRows = emailStore.getState().listRows;
    return stepListEmail(
      shownListEmails(usableEmails, listRows),
      picked ? emailKeyFor(picked) : lastOpenedKeyRef.current,
      direction,
      stepByRows ? listRows : null,
    );
  };
  // The reader's Next and Previous: the messages j and k open from the open
  // message, left out at either end of the list. The list publishes its rows
  // after it draws, and the page doesn't subscribe to them, or every list
  // update would draw the page again. A press works its target out from the
  // rows of that moment, as j and k do, so the selector keeps only whether
  // each neighbour exists: the page draws again when Next or Previous comes
  // or goes, not when the message it would open changes (a search's results
  // or a cleared search arriving, new mail, a date group folded).
  const selectedEmailIndex = selectedEmail ? usableEmails.findIndex(messageMatcher(selectedEmail)) : -1;
  const readerStep = (direction: 1 | -1, listRows: ListRow[] | null): Email | null => {
    // From the one on its way: a second press goes on from there.
    if (!picked || (picked === selectedEmail ? selectedEmailIndex < 0 : !usableEmails.includes(picked))) return null;
    const key = emailKeyFor(picked);
    const target = stepListEmail(shownListEmails(usableEmails, listRows), key, direction, stepByRows ? listRows : null);
    return target && emailKeyFor(target) !== key ? target : null;
  };
  // Until the list has published the rows of the messages on screen, its
  // rows still describe the list before (a search's results, a cleared
  // search): the messages' own order stands in, so Next and Previous don't
  // go and come back, drawing the page twice, before the list catches up.
  const rowsOnScreen = (state: { listRows: ListRow[] | null; listRowsEmails: readonly Email[] | null }) =>
    state.listRowsEmails === usableEmails ? state.listRows : null;
  const hasPreviousNeighbour = useEmailStore((state) => readerStep(-1, rowsOnScreen(state)) !== null);
  const hasNextNeighbour = useEmailStore((state) => readerStep(1, rowsOnScreen(state)) !== null);
  const stepReader = (direction: 1 | -1) => {
    const target = readerStep(direction, emailStore.getState().listRows);
    return target ? handleEmailSelect(target) : undefined;
  };
  const handleNavigateNext = hasNextNeighbour ? () => stepReader(1) : undefined;
  const handleNavigatePrev = hasPreviousNeighbour ? () => stepReader(-1) : undefined;
  // Defined further down, with the reader's open and back. Through the ref, an
  // answer that takes a while finds the layout and the list as they are then.
  const leaveAfterUnreadRef = useRef<(email: Email) => void>(() => {});
  const leaveAfterLatestUnread = (email: Email) => leaveAfterUnreadRef.current(email);
  const isFocusedMailLayout = mailLayout === 'focus';
  // Rows ticked beyond the open message take the reading pane (mail-p2-3):
  // the selection bar and the keys act on the ticked rows, so a reader
  // toolbar acting on the one open message would be a second, different set.
  // Unticking brings the message back. Mountain View keeps the message while
  // rows are ticked (#1231), and so does full screen, where there is no list;
  // the focus layout can't tick rows while reading.
  const openRowKeys = (() => {
    if (!selectedEmail) return null;
    const key = emailKeyFor(selectedEmail);
    // A conversation row ticks all its messages: the open one's whole row.
    const row = emailStore.getState().listRows?.find((r) => r.key === key || r.members.includes(key));
    return new Set(row ? [key, ...row.members] : [key]);
  })();
  const selectionTakesReader = !isMobile && !isFocusedMailLayout && !fullscreenReading && !mvShell && !isScheduledView
    && selectedEmailKeys.size > 0
    && !(openRowKeys && [...selectedEmailKeys].every((key) => openRowKeys.has(key)));
  const messageInReader = Boolean(conversationThread)
    || Boolean(selectedEmail && !(cursorList && cursorOnly) && !selectionTakesReader) || deepLinkPane !== null
    // The message that didn't open says so where it would have opened.
    || (isFocusedMailLayout && openFailure !== null && !cursorOnly && !isLoadingEmail);
  // The reader is all there is to see: the keys leave the rows ticked behind it alone.
  const messageCoversList = isMobile ? activeView === 'viewer' : messageInReader && (isFocusedMailLayout || fullscreenReading);
  const { replyHandlersRef, openInTabRef, openEmailInWindow } = useMailShortcuts({
    activeEmails: usableEmails, activeView, archiveActionEnabled, client, composerRequestCloseRef, conversationThread, ask,
    cursorList, cursorOnly, deepLinkPane, disableThreading, interfaceLayout, isAuthenticated, isEmbedded,
    isMobile, isScheduledView, isUnifiedView, messageCoversList, onDuty, rootRef: appRootRef, mailboxes, viewMailboxes, mvShell, openFailure,
    openMoveDialogFor, paneConversationView, searchFilters, searchQuery, selectedEmail, selectedEmailKeys,
    selectedMailbox, selectedRowEmails, setCursorOnly, setMobileSearchOpen, setOpenFailure,
    setShowShortcutsModal, setSidebarOpen, showComposer, showCrossStarred, sidebarOpen, stepFrom,
    unifiedRole, viewingAccountId,
    // Defined further down; called once the page has rendered, each as that render's.
    later: {
      handleEmailSelect: (email, opts) => handleEmailSelect(email, opts),
      handleMobileBack: () => handleMobileBack(),
      showSource: (email) => showSource(email),
      leaveAfterUnread: leaveAfterLatestUnread,
      handleClearSearch: () => handleClearSearch(),
      handleCompose: () => handleCompose(),
      handleForward: (email) => handleForward(email),
      handleToggleStar: () => handleToggleStar(),
      handleArchive: (email, from) => handleArchive(email, from),
      handleDelete: (forGood, email, from) => handleDelete(email, forGood, from),
      handleDeleteConversation: (members, leave, reopen, opts) => handleDeleteConversation(members, leave, reopen, opts),
      handleCancelScheduledSend: (email) => handleCancelScheduledSend(email),
      handleMarkAsSpam: (email) => handleMarkAsSpam(email),
      handleUndoSpam: (email) => handleUndoSpam(email),
      goToStarred: () => goToStarred(),
      handleMailboxSelect: (mailboxId) => handleMailboxSelect(mailboxId),
      handleSelectContactSuggestion: (contact, field) => handleSelectContactSuggestion(contact, field),
      handleSearch: (query) => handleSearch(query),
      markReadWithUndo: (target, read) => markReadWithUndo(target, read),
      toastUpdateFailure: (error) => toastUpdateFailure(error),
      deleteSelectedRows: (forGood) => deleteSelectedRows({ forGood }),
      handleManualRefresh: () => handleManualRefresh(),
      handleDeleteRow: (email, conversation, forGood) => handleDeleteRow(email, conversation, forGood),
      setTagRow: (emailId, tagId, emailKey, conversation) => setTagRow(emailId, tagId, emailKey, conversation),
      handleEditAsNew: (email) => handleEditAsNew(email).catch(reportEditAsNewFailure),
      handleMarkFolderRead: (mailboxId) => handleMarkFolderRead(mailboxId),
      handleDeleteFolder: (id, at, login) => handleDeleteFolder(id, at, login),
      handleRenameFolder: async (mailboxId, fromFolderList, options) => handleRenameFolder(mailboxId, fromFolderList, options),
      handleArchiveRow: (email, conversation) => handleArchiveRow(email, conversation),
      handleSpamRow: (email, conversation) => handleSpamRow(email, conversation),
      handleUndoSpamRow: (email, conversation) => handleUndoSpamRow(email, conversation),
      handleMoveRow: (emailId, mailboxId, emailKey, conversation) => handleMoveRow(emailId, mailboxId, emailKey, conversation),
      toggleStarWithUndo: (email, conversation) => toggleStarRow(email, conversation),
      markReadRow: (target, read) => markReadRow(target, read),
    },
  });

  // Shared mail refresh: re-fetch mailboxes (unread counts) + the active list
  // via JMAP. Used by both the browser refresh gestures and the toolbar button.
  const [isManualRefreshing, setIsManualRefreshing] = useState(false);
  const handleManualRefresh = useCallback(async () => {
    if (!client) return;
    setIsManualRefreshing(true);
    try {
      await refreshMailView(emailStore.getState, client);
    } finally {
      setIsManualRefreshing(false);
    }
  }, [emailStore, client]);

  // Intercept browser refresh gestures (F5, Ctrl/Cmd+R, pull-to-refresh)
  // and refresh mail data via JMAP instead of reloading the page.
  const { indicator: refreshIndicator } = useRefreshGesture({
    enabled: isAuthenticated && !!client,
    onRefresh: handleManualRefresh,
    // A message, folder, search or compose tab has none of its own.
    forTabsWithout: isEmbedded && onDuty && refreshIsMails,
  });

  useEffect(() => {
    if (!delayedSendSupported && isScheduledView) {
      setScheduledView(false);
    }
  }, [delayedSendSupported, isScheduledView, setScheduledView]);

  // Scheduled's count drops a send once its time has come: re-read then.
  const scheduledSends = useEmailStore((s) => s.scheduledSubmissionByEmailId);
  const [scheduledClock, setScheduledClock] = useState(() => Date.now());
  useEffect(() => {
    const next = nextSendTime(scheduledSends.values(), scheduledClock);
    // Only sends due soon; a timer days out is pointless.
    if (next === null || next - Date.now() > 10 * 60_000) return;
    const timer = setTimeout(() => setScheduledClock(Date.now()), Math.max(0, next - Date.now()) + 50);
    return () => clearTimeout(timer);
  }, [scheduledSends, scheduledClock]);

  // A send in its Undo window isn't counted in Sent or Scheduled yet (mail-p2-8),
  // nor once its time has come and the server still lists it (mail-p3, p2-1).
  const heldSendView = useMemo(
    () => withoutHeldSend(mailboxes, scheduledShownTotal(scheduledTotal, scheduledSends.values(), scheduledClock), pendingUndoSend),
    [mailboxes, scheduledTotal, scheduledSends, scheduledClock, pendingUndoSend],
  );

  // A reload during a reply's Undo window: its answered flag is still set
  // once the reply has gone (#2130).
  const hasClient = !!client;
  useEffect(() => {
    if (!hasClient || !onDuty) return;
    return resumeHeldAnswers({
      clientFor: (login) => clientForLogin(login, useAuthStore.getState().client),
      mark: async (answer) => {
        const reading = clientForLogin(answer.login, useAuthStore.getState().client);
        if (!reading) return;
        await emailStore.getState().markEmailKeyword(reading, answer.emailId, answer.keyword, {
          clientAccountId: answer.login, accountId: answer.accountId,
        });
      },
    });
  }, [emailStore, hasClient, onDuty]);

  useEffect(() => {
    if (!pendingUndoSend) return;
    const pendingSendTime = new Date(pendingUndoSend.sendAt).getTime();
    if (!Number.isFinite(pendingSendTime) || pendingSendTime <= Date.now()) {
      clearPendingUndoSend();
      return;
    }
    const timer = setTimeout(clearPendingUndoSend, pendingSendTime - Date.now());
    return () => clearTimeout(timer);
  }, [clearPendingUndoSend, pendingUndoSend]);

  // Page title: "<context> - <account> - <app>" (see useDocumentTitle)
  // The subject is kept out until the policy has loaded: a gate that keeps
  // subjects out of browser history must not let one through while unknown.
  const subjectInTabTitle = usePolicyStore((s) => s.loaded && s.isFeatureEnabled('tabTitleSubjectEnabled'));
  const otherAccountsUnread = useOtherAccountsUnread();
  const badgeInTitle = (useTitleBadgeCount() ?? 0) > 0;
  const titleContext = useMemo(() => {
    // Composing email
    const composer = showComposer
      ? {
          compose: t('email_composer.new_message'),
          reply: t('email_composer.reply'),
          replyAll: t('email_composer.reply_all'),
          forward: t('email_composer.forward'),
        }[composerMode] || t('email_composer.new_message')
      : null;

    // Reading email
    const subject = selectedEmail ? displayText(selectedEmail.subject) || t('email_viewer.no_subject') : null;

    // Mailbox view
    let mailboxLine: string | null = null;
    const mailbox = selectedMailbox ? viewMailboxes.find(mb => mb.id === selectedMailbox) : undefined;
    if (mailbox) {
      const mailboxName = localizeMailboxName(mailbox.role, mailbox.name, (k) => t(`sidebar.mailboxes.${k}`));
      // The open account's own Inbox also counts the other accounts' (mail-6).
      mailboxLine = mailboxTitleLine({
        name: mailboxName,
        unread: mailbox.unreadEmails || 0,
        otherUnread: otherAccountsUnread,
        inbox: mailbox.role === 'inbox',
        ownInbox: mailbox.role === 'inbox' && !mailbox.isShared && !isUnifiedView,
        badgeInTitle,
      }, t);
    }

    const inDesktopApp = !!getDesktopBridge()?.windows;
    return mailTitleContext({ composer, subject, mailbox: mailboxLine }, { showSubject: subjectInTabTitle, desktopWindow: inDesktopApp })
      ?? (inDesktopApp ? t('sidebar.mail') : null);
  }, [showComposer, composerMode, selectedEmail, selectedMailbox, viewMailboxes, t, subjectInTabTitle, otherAccountsUnread, isUnifiedView, badgeInTitle]);
  useDocumentTitle(titleContext);
  // The Window menu names this window by its folder, never by the open message (desktop-p2-5).
  const windowView = useMemo(() => {
    const mailbox = selectedMailbox ? viewMailboxes.find(mb => mb.id === selectedMailbox) : undefined;
    return mailbox ? localizeMailboxName(mailbox.role, mailbox.name, (k) => t(`sidebar.mailboxes.${k}`)) : t('sidebar.mail');
  }, [selectedMailbox, viewMailboxes, t]);
  useDesktopWindowName(isFolderTab ? null : windowView, { withAccount: true });

  // When this page is rendered inside the Pro shell as the Mail tab body,
  // we hoist every "show composer" intent into its own Pro tab and reset
  // the in-page state so the inline composer never appears in the Mail tab.
  // This makes the Pro composer behave like Thunderbird's pop-out window.
  // A reply docks under its message there as it does in the standard layout, and
  // "Open in tab" moves it out.
  const opensDocked = !isMobile && replyUnderMessage && Boolean(selectedEmail && !cursorOnly) && !selectedEmail?.keywords?.$draft
    && ((pendingDraft?.mode ?? composerMode) !== 'compose' || resumedReplySession === composerSessionId);
  useEffect(() => {
    if (!isEmbedded || !showComposer || opensDocked) return;
    const selectedSource = selectedEmail ? emailWriteSource(emailStore.getState, selectedEmail, client) : null;
    // pendingDraft.replyTo, when set, was built by the opener (e.g.
    // handleForwardAsAttachment) with intent that must survive the hop into
    // the Pro tab - mirrors the same precedence the non-embedded render path
    // uses just below (`replyTo={pendingDraft !== null ? pendingDraft.replyTo
    // : ...}`). Building fresh from selectedEmail unconditionally here would
    // silently drop that intent (e.g. the synthetic message/rfc822
    // attachment "Forward as attachment" stages), falling back to a normal
    // quoted forward instead.
    const replyTo = pendingDraft?.replyTo ?? (selectedEmail ? mailPageReplyContext(selectedEmail, {
      state: emailStore.getState(), source: selectedSource,
      mode: composerMode, attachOriginals: composerAttachOriginals, quoteHeader: composerQuoteHeader,
    }) : undefined);

    const handedOff = handedOffSource?.session === composerSessionId ? handedOffSource : null;
    const effectiveMode = pendingDraft?.mode ?? composerMode;
    const title = buildComposeTabTitle({
      mode: effectiveMode,
      draftSubject: pendingDraft?.subject,
      sourceSubject: selectedEmail?.subject,
      replyPrefix: t('email_composer.prefix.reply'),
      forwardPrefix: t('email_composer.prefix.forward'),
      fallback: t('email_composer.new_message'),
    });

    useProTabStore.getState().openComposeTab({
      sessionId: composerSessionId + 1,
      mode: effectiveMode,
      replyTo,
      initialDraftText: composerDraftText,
      initialData: pendingDraft,
      prefill: composerPrefill,
      initialFiles: composerInitialFiles,
      // A composer handed over answers its own message, not the one selected in the list.
      sourceEmailId: handedOff ? handedOff.emailId ?? null : selectedEmail?.id ?? null,
      sourceEmailSource: handedOff ? handedOff.source ?? null : selectedSource,
      title,
    });

    setComposerSessionId((s) => s + 1);
    clearComposer();
    // We only react to the rising edge of `showComposer` here; the other
    // variables read above are captured-but-stale-safe because the next
    // open will fire a fresh effect with new values.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isEmbedded, showComposer, composerSessionId]);

  // The window narrowed below Pro's width with a compose tab in front: go on
  // with its draft here. And the way back further down (carryToTab).
  useEffect(() => {
    if (isEmbedded) return;
    const handedOff = takeHandedOffComposeDraft();
    if (!handedOff) return;
    const { draft, sourceEmailId, sourceEmailSource } = handedOff;
    setComposerSessionId((id) => id + 1);
    setHandedOffSource({ session: composerSessionId + 1, emailId: sourceEmailId, source: sourceEmailSource });
    setPendingDraft(draft);
    revealComposer(draft.mode);
    // Once, on arrival.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // This page goes away with a message open on it, which goes on in a compose tab: the
  // window widened into Pro's width; or this is Pro's Mail tab with a reply docked in it,
  // and the standard page coming next takes it over from there (above).
  // React says goodbye to the page before the composer in it. That one reports only what
  // it has not reported before, so the page opens the tab and the composer adds to it.
  const pageGoneRef = useRef(false);
  const carriedTabRef = useRef<string | null>(null);
  const openMessageRef = useRef<((state?: ComposerDraftData) => string | null) | null>(null);
  const carryToTab = (state: ComposerDraftData): boolean => {
    if (isEmbedded ? !pageGoneRef.current || !useAuthStore.getState().isAuthenticated : !proTakesOver()) return false;
    if (carriedTabRef.current) useProTabStore.getState().updateComposeDraft(carriedTabRef.current, state);
    else carriedTabRef.current = openMessageRef.current?.(state) ?? null;
    return true;
  };
  const hostGone = () => pageGoneRef.current && !carriedTabRef.current;
  // A message set aside here, with text the server doesn't have. One still in its composer
  // is saved by that (hostGone).
  const setAsideRef = useRef<() => ComposerDraftData | null>(() => null);
  setAsideRef.current = () => (pendingDraft?.unsaved && !composerRequestCloseRef.current ? pendingDraft : null);
  useEffect(() => {
    pageGoneRef.current = false;
    return () => {
      pageGoneRef.current = true;
      const open = openMessageRef.current;
      if (open && (isEmbedded ? useAuthStore.getState().isAuthenticated : proTakesOver())) carriedTabRef.current = open();
      // What was set aside waits for the next mail page.
      const setAside = carriedTabRef.current ? null : setAsideRef.current();
      if (setAside && useAuthStore.getState().isAuthenticated && !isAppLockedNow()) keepRescuedDraft(setAside);
      // Also before the sign-in is known, when this page only gives way to another. The
      // lock has sealed the list by then: nothing readable is written again.
      if (!isFolderTab && !isAppLockedNow()) returnShownRescuedDraft();
    };
  }, [isEmbedded, isFolderTab]);

  // Without a session so far, going to the login is a client-side
  // navigation: reloading would download and start the whole app again just
  // to show the form.
  const router = useRouter();
  const initialCheckDone = useAuthGate(() => {
    saveRedirectAfterLogin();
    if (canEnterLoginInPlace()) router.replace('/login');
    else redirectToLogin();
  });

  // Initialize plugins on mount (re-activates enabled plugins after refresh)
  // Also syncs server-managed plugins to the client; themes sync from
  // PluginAppEvents on every page.
  // They start once the list (or the message opened) has been drawn.
  useEffect(() => {
    if (!onDuty) return;
    expectMailContent();
    usePluginStore.getState().initializePlugins();
  }, [onDuty]);

  // Hydrate persisted column widths from localStorage
  useEffect(() => {
    try {
      const stored = localStorage.getItem("column-widths");
      if (stored) {
        const parsed = JSON.parse(stored);
        const { setSidebarWidth, setEmailListWidth, setEmailListHeight } = useUIStore.getState();
        if (parsed.sidebarWidth) setSidebarWidth(parsed.sidebarWidth);
        if (parsed.emailListWidth) setEmailListWidth(parsed.emailListWidth);
        if (parsed.emailListHeight) setEmailListHeight(parsed.emailListHeight);
      }
    } catch { /* ignore parse errors */ }
  }, []);


  const {
    composeAgain, handleBatchForwardAsAttachment, handleCompose, handleEditAsNew, handleEditDraft, handleForward, handleForwardAsAttachment, handleReply, handleReplyAll, handleReplyWithAttachments, openMailtoForAccount, proTakingOver, reportEditAsNewFailure, viewTrashIds,
  } = useComposeEntries({
    activeAccountId, client, closeOpenComposer, composerRequestCloseRef, composerSessionId, composerSessionRef, composerStaysHereRef, conversationDraftsRef, conversationEmails, discardingDraftIdsRef, getMailtoProtocolAccounts, identities, isAuthenticated, isEmbedded, isMobile, isScheduledView, keepWaitingDraft, multiAccountIdentities, openFreshComposer, pendingDraft, pendingMailtoAccountChoice, proInterfaceActive, replyDraft, replyDraftLookedRef, revealComposer, selectedEmail, selectedMailbox, setComposerInitialFiles, setComposerPrefill, setComposerQuoteHeader, setComposerSessionId, setHandedOffSource, setIsProtocolAccountSwitching, setPendingDraft, setPendingMailtoAccountChoice, setResumedReplySession, showComposer, suppressComposerStateSaveSessionRef, takeWaitingDraft, viewMailboxes, viewingAccountId,
  });

  const {
    initialMailLoadDone,
  } = useMailDataSync({
    activeAccountId, buildPopulatedUnifiedAccounts, client, connectedAccountsSignature, emails, enableUnifiedMailbox, includeGroupInUnified, isAuthenticated, isEmbedded, mailboxes, onDuty, showCrossAll, showCrossStarred, showCrossUnread, unifiedCrossAccount, unifiedExclusions,
  });

  const { deepLinkHandledRef, applyMailDeepLinkRef } = useMailDeepLinks({
    conversationOpenSeqRef, cursorOnly, fetchEmailContent, isEmbedded, isMobile,
    mvConversationSettledRef, readerConversationView, selectEmail, setActiveView,
    setFullscreenReading, setLoadingEmail, setMvConversationResult, setPendingNotificationReply,
    showPhoneConversation, switchAccount, t,
    later: {
      beforeLeaveList: (proceed) => leaveListAfterComposer(proceed),
      closeComposerThen: (proceed) => closeComposerThen(proceed),
      handleLinkedFolderSelect: (...args) => handleLinkedFolderSelect(...args),
      loadMvConversation: (...args) => loadMvConversation(...args),
      showListOnPhone: () => showListOnPhone(),
      withLoadedBodies: (...args) => withLoadedBodies(...args),
    },
  });

  useCloseOnBack({
    active: isEmbedded && fullscreenReading,
    onBack: () => setFullscreenReading(false),
    onForward: () => setFullscreenReading(true),
  });
  useFullscreenAddress({
    addressHeld: startLinkPending, conversationThread, fullscreenReading, isEmbedded, proInterfaceActive, selectedEmail,
    setFullscreenReading, showComposer,
  });

  useMailLinkOnLoad({
    applyMailDeepLinkRef, client, deepLinkHandledRef, emails, initialMailLoadDone, isAuthenticated,
    // A link is for the Mail tab.
    linkSegments, mailboxes, proTakingOver: proTakingOver || isFolderTab, selectEmail, settleStartLink,
  });

  // The key that shows or hides the reading pane: it comes back where it was.
  const paneBefore = useRef<MailLayout>('split');
  useEffect(() => {
    if (!mailLayoutKeys || isMobile || mvShell) return;
    return onLayoutCommand('reading-pane', () => {
      const { mailLayout: now, updateSetting } = useSettingsStore.getState();
      if (usePolicyStore.getState().isSettingLocked('mailLayout')) return;
      if (now !== 'focus') paneBefore.current = now;
      updateSetting('mailLayout', now === 'focus' ? paneBefore.current : 'focus');
    });
  }, [mailLayoutKeys, isMobile, mvShell]);

  // The cursor only exists in Mountain View's desktop list and in a tab's without a reading
  // pane. Elsewhere the row it is on would open in the pane as if it had been picked.
  useEffect(() => {
    if (cursorList || !cursorOnly) return;
    setCursorOnly(false);
    selectEmail(null);
  }, [cursorList, cursorOnly, selectEmail, setCursorOnly]);
  // Its message left the list or the folder changed: the next one picked is open.
  useEffect(() => {
    if (paneCursor && !selectedEmail) setCursorOnly(false);
  }, [paneCursor, selectedEmail, setCursorOnly]);
  // The pane is turned off: its message stays the picked row, rather than opening over the
  // list. A pane that only got too narrow keeps showing what is being read.
  const paneTurnedOff = paneCursor && desktopClicks && chosenMailLayout === 'focus';
  useEffect(() => {
    if (paneTurnedOff && emailStore.getState().selectedEmail) setCursorOnly(true);
  }, [paneTurnedOff, emailStore, setCursorOnly]);

  // Back in the list a message covered, the arrow keys go on from its row.
  const messageOverList = paneCursor && !!selectedEmail && !cursorOnly;
  const wasOverList = useRef(false);
  useEffect(() => {
    const uncovered = wasOverList.current && !messageOverList;
    wasOverList.current = messageOverList;
    if (!uncovered || !paneCursor || !isFocusedProTab) return;
    const active = document.activeElement;
    if (active && active !== document.body && !active.closest('[data-pane="reader"]')) return;
    listPaneRef.current?.querySelector<HTMLElement>('[data-message-list]')?.focus({ preventScroll: true });
  }, [messageOverList, paneCursor, isFocusedProTab]);
  // The shell's history knows the Mail tab's messages (useMailHistory), not a folder tab's.
  useCloseOnBack({
    active: isFolderTab && isFocusedProTab && messageOverList && !showComposer && !listHold.held,
    onBack: () => setCursorOnly(true),
  });

  // What the reader does when a message's body did not come, for a click and
  // for a message the store put in the reader alike (getEmail's throwOnError
  // tells the two cases apart):
  // - offline, whichever: the reader says the message needs a connection;
  // - the request failed: back to `back`, the message shown before, or, with
  //   nothing to go back to, "could not be loaded" with Retry;
  // - the account has no such message: back to `back`, or an empty reader.
  const bodyDidNotCome = (
    target: { id: string } & Partial<Pick<Email, 'sourceClientAccountId' | 'sourceAccountId'>>,
    outcome: 'missing' | 'failed',
    back: Email | null,
  ): 'offline' | 'failed' | 'missing' => {
    const offline = !!client && offlineNow(client);
    if (outcome === 'missing' && !offline) {
      abandonOpenEmail(back);
      return 'missing';
    }
    const shownBack = offline ? null : back;
    abandonOpenEmail(shownBack);
    if (offline || !shownBack) setOpenFailure({ target, offline });
    // The one before is still there to read, so the pane doesn't say it.
    else toast.error(t('mail_p2_desk.reader_failed'));
    return offline ? 'offline' : 'failed';
  };

  // A message opens only while its folder is open. Another one opened has
  // emptied the reader: what is there now stays, and gets its body if it
  // still lacks it. One that went away by itself leaves the emptying to this.
  const folderLeft = (folder: OpenFolder) => {
    if (folder.ownsLoading()) {
      abandonOpenEmail(null);
      setActiveView("list");
      return;
    }
    const shown = emailStore.getState().selectedEmail;
    const nowClient = useAuthStore.getState().client;
    if (shown && !shown.bodyValues && nowClient) fetchShownBody(shown, nowClient);
  };

  // The body of a message the store put in the reader without one (the
  // neighbour after a delete, archive or move). The answer belongs to that
  // message only: an open started while it was on its way (a click, j/k)
  // owns the reader, and a late answer must neither bring this message back
  // nor end that open's loading state. When the store moved the reader on by
  // itself meanwhile (a second delete), the message shown now is fetched in
  // its place: the effect below skipped it while this fetch held the loading
  // flag. A failed fetch of the message shown ends there, without a retry.
  // The body is taken only for a message of the login it was read through:
  // ids repeat across logins, so after a switch a row with the same key is
  // another message.
  // Only the newest of these fetches answers: one started later (by the
  // effect after a login switch reset the loading flag, or by an earlier
  // answer) supersedes it, and a message already being fetched is not asked
  // for a second time while its folder is open.
  const shownFetchRef = useRef<{ token: number; key: string; login: string | null; openSeq: number; pending: boolean; folder: OpenFolder | null }>({ token: 0, key: '', login: null, openSeq: -1, pending: false, folder: null });
  const fetchShownBody = (email: Email, fetchClient: NonNullable<typeof client>) => {
    const openSeq = emailOpenSeqRef.current;
    const key = emailKeyFor(email);
    const login = readerLoginOf(emailStore.getState, email);
    const last = shownFetchRef.current;
    // Its answer would be dropped once an open has started since, so only a
    // fetch of the same open is a duplicate.
    if (last.pending && last.key === key && last.login === login && last.openSeq === openSeq && last.folder?.stillOpen()) {
      setLoadingEmail(true);
      return;
    }
    const mine = last.token + 1;
    const folder = captureOpenFolder(emailStore.getState);
    shownFetchRef.current = { token: mine, key, login, openSeq, pending: true, folder };
    setLoadingEmail(true);
    // A request that failed is told from a message the server doesn't have
    // (null), as a click tells them apart.
    const answered = (full: Email | null, failed: boolean) => {
      if (mine !== shownFetchRef.current.token) return;
      shownFetchRef.current = { ...shownFetchRef.current, pending: false };
      if (openSeq !== emailOpenSeqRef.current) return;
      if (!folder.stillOpen()) return folderLeft(folder);
      const shown = emailStore.getState().selectedEmail;
      if (shown && emailKeyFor(shown) === key && stillLoginsMessage(emailStore.getState, shown, login)) {
        if (full) {
          finishOpenEmail(full);
          return;
        }
        // As after a click, with nothing to go back to: the store moved the
        // reader here because the message before left the list.
        bodyDidNotCome(shown, failed ? 'failed' : 'missing', null);
        return;
      }
      // Only another message is fetched in its place: the same one whose login
      // has no client now (signed out meanwhile) stays as it is, so this
      // never asks again for the message it just asked for.
      const another = !!shown && (emailKeyFor(shown) !== key || readerLoginOf(emailStore.getState, shown) !== login);
      const nowClient = useAuthStore.getState().client;
      if (shown && another && !shown.bodyValues && nowClient) fetchShownBody(shown, nowClient);
      else setLoadingEmail(false);
    };
    void fetchEmailContent(fetchClient, email.id, undefined, { select: false, rethrow: true })
      .then((full) => answered(full, false), () => answered(null, true));
  };

  // Auto-fetch full email content when an email is auto-selected (e.g. after delete/archive)
  useEffect(() => {
    if (!selectedEmail || !client) return;
    // If the email lacks bodyValues, it was auto-selected from the list and needs full content.
    // Skip when handleEmailSelect already started a fetch (it sets isLoadingEmail before
    // calling selectEmail on the stub), to avoid a duplicate request.
    if (!selectedEmail.bodyValues && !isLoadingEmail) fetchShownBody(selectedEmail, client);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedEmail?.id, selectedEmail?.sourceClientAccountId, selectedEmail?.sourceAccountId]);

  // The phone conversation's Report spam / Not spam, as in the list: not on
  // your own outgoing mail.
  const conversationRole = viewMailboxes.find(m => m.id === selectedMailbox)?.role ?? (isUnifiedView ? (unifiedRole ?? undefined) : undefined);
  const conversationInJunk = conversationRole === 'junk';
  const conversationSpamApplicable = !['sent', 'drafts', 'scheduled'].includes(conversationRole || '');
  // Emptying is offered where it is the usual thing to do: Spam and Trash.
  const folderIsEmptyable = conversationRole === 'junk' || conversationRole === 'trash';
  // Stable handlers for the list header's folder ⋮, so it (memoized) doesn't
  // re-render with every render of the mail app; they read the latest state.
  const folderMenuLatest = useRef({ markRead: () => {}, markAllRead: () => {}, empty: () => {} });
  folderMenuLatest.current = {
    markRead: () => { if (selectedMailbox) void handleMarkFolderRead(selectedMailbox); },
    markAllRead: () => { void handleMarkAllFoldersRead(); },
    empty: () => { if (selectedMailbox) void handleEmptyFolder(selectedMailbox); },
  };
  const folderMenuMarkRead = useCallback(() => folderMenuLatest.current.markRead(), []);
  // "Mark folder as read" is greyed out with nothing unread in the open folder.
  const selectedFolderHasUnread = viewMailboxes.find((m) => m.id === selectedMailbox)?.unreadEmails !== 0;
  const folderMenuMarkAllRead = useCallback(() => folderMenuLatest.current.markAllRead(), []);
  const folderMenuEmpty = useCallback(() => folderMenuLatest.current.empty(), []);

  const shownKey = selectedEmail ? actionKeyFor(selectedEmail) : null;
  // Only its source is on screen: the message itself was not shown yet.
  const openForSource = useSourceRequestStore((state) => state.unread !== null && !!selectedEmail && singleEmailMatcher(selectedEmail.id, state.unread)(selectedEmail));
  const messageShown = !!selectedEmail?.bodyValues && !(readerConversationView && mvConversationLoading === selectedEmail.threadId);
  // Handle mark-as-read with delay based on settings
  useEffect(() => {
    // Only set timeout if there's a selected email, it's unread, and we have a client
    // Nor before the message itself is on screen, with its conversation: its row alone is not read.
    if (!selectedEmail || !client || selectedEmail.keywords?.$seen || isScheduledView || !messageShown) {
      return;
    }
    // Behind another Pro tab nobody sees it: the delay starts when Mail is back in front.
    if (!tabInFront) return;

    // A Mountain View cursor is not a read receipt: the mail is only marked once it is
    // actually opened. Leaving Mountain View's width drops the cursor below, so it
    // still counts in the render that notices.
    if (cursorOnly) {
      return;
    }
    if (openForSource) return;

    // Get current setting value
    const markAsReadDelay = useSettingsStore.getState().markAsReadDelay;
    debug.log('email', '[Mark as Read] Delay setting:', markAsReadDelay, 'ms for email:', selectedEmail.id);

    // The server may refuse (a shared folder without the right to set seen);
    // the message then just stays unread.
    const markRead = () => markAsRead(client, selectedEmail.id, true, actionKeyFor(selectedEmail)).catch((error) => {
      debug.warn('email', '[Mark as Read] Failed:', error);
    });

    if (markAsReadDelay === -1) {
      // Never mark as read automatically
      debug.log('email', '[Mark as Read] Never mode - email will stay unread');
    } else if (markAsReadDelay === 0) {
      // Mark as read instantly
      debug.log('email', '[Mark as Read] Instant mode - marking as read now');
      void markRead();
    } else {
      // Mark as read after delay
      debug.log('email', '[Mark as Read] Delayed mode - will mark as read in', markAsReadDelay, 'ms');
      markAsReadTimeoutRef.current = setTimeout(() => {
        debug.log('email', '[Mark as Read] Timeout fired - marking as read now');
        void markRead();
        markAsReadTimeoutRef.current = null;
      }, markAsReadDelay);
    }

    // Cleanup on unmount or when dependencies change
    return () => {
      if (markAsReadTimeoutRef.current) {
        debug.log('email', '[Mark as Read] Cleanup - clearing timeout');
        clearTimeout(markAsReadTimeoutRef.current);
        markAsReadTimeoutRef.current = null;
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shownKey, messageShown, isScheduledView, mvShell, cursorOnly, openForSource, tabInFront]);

  // New mail: the sound, the screen reader count and the visual alert, all
  // silenced by Do not disturb.
  useNewMailAlerts(onDuty);
  // Folder loaded, search results, the reconnecting and rate-limit banners.
  useMailStatusAnnouncements();

  // A composer opened from the drawer (a plugin's birthday greeting, a contact)
  // must not stay under it.
  useEffect(() => {
    if (showComposer && isMobile) setSidebarOpen(false);
    // Only when a composer opens: the drawer may be opened over one later.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [showComposer]);

  // Lock body scroll when sidebar is open on a phone
  useEffect(() => {
    if (isMobile && sidebarOpen) {
      document.body.style.overflow = 'hidden';
    } else {
      document.body.style.overflow = '';
    }
    return () => {
      document.body.style.overflow = '';
    };
  }, [isMobile, sidebarOpen]);

  // Pro can mount two mail panes at once, so the sidebar id must be per-instance.
  const sidebarId = useId();
  const listHeadingId = useId();
  // The phone drawer keeps Tab inside until it closes, Escape closes it, and
  // the focus goes back to the toggle however it closes (Escape, X, a pick,
  // the scrim), unless it has moved on to something outside the drawer. The
  // toggle lives in whichever MobileHeader the current view renders, so it is
  // looked up inside this app instance when the one that opened it is gone (#721).
  const phoneDrawerOpen = isMobile && sidebarOpen;
  const closeSidebarDrawer = useCallback(() => setSidebarOpen(false), [setSidebarOpen]);
  const sidebarContainerRef = useEdgeDrawer({
    open: phoneDrawerOpen,
    onClose: closeSidebarDrawer,
    returnFocus: () => appRootRef.current?.querySelector<HTMLElement>('[data-sidebar-toggle]'),
  });
  // The folded column's tree open over the page as a drawer (Sidebar's
  // onDrawerChange): the function that closes it, for the scrim.
  const [closeFolderDrawer, setCloseFolderDrawer] = useState<(() => void) | null>(null);
  useCornerInUse(!!closeFolderDrawer);
  const handleFolderDrawerChange = useCallback((close: (() => void) | null) => {
    setCloseFolderDrawer(() => close);
  }, []);

  // The message a composer session answers, pinned when the session starts.
  // Mountain View keeps its compose window open while other mail is read
  // (#1229), so the open message is no longer the one being replied to.
  const handedOffToSession = handedOffSource?.session === composerSessionId ? handedOffSource : null;
  const openedOnEmail = usePinnedPerSession(composerSessionId, selectedEmail);
  const composerSourceEmail = handedOffToSession ? handedOffToSession.email ?? null : openedOnEmail;
  // Its login and account, pinned too: the folder open at send time may hold
  // another account's message under the same id.
  const composerSource = usePinnedPerSession(composerSessionId, selectedEmail ? emailWriteSource(emailStore.getState, selectedEmail, client) : undefined);
  const answeredEmailId = handedOffToSession ? handedOffToSession.emailId : composerSourceEmail?.id;
  const answeredEmailSource = handedOffToSession ? handedOffToSession.source : composerSource;
  const composeTabOf = (state: ComposerDraftData): ProComposeTabData => ({
    sessionId: composerSessionId + 1,
    mode: state.mode,
    replyTo: state.replyTo,
    initialData: state,
    sourceEmailId: answeredEmailId ?? null,
    sourceEmailSource: answeredEmailSource ?? null,
    title: state.subject?.trim() || t('email_composer.new_message'),
  });
  openMessageRef.current = showComposer ? (state = pendingDraft ?? undefined) => {
    if (!state) return null;
    const { openComposeTab, openComposeTabHere } = useProTabStore.getState();
    if (!isEmbedded) return openComposeTab(composeTabOf(state));
    // In front of what comes next only when the Mail tab was in front here.
    const { focusedPaneId, activeTabId, activeSplitTabId, tabs } = useProTabStore.getState();
    const front = tabs.find((tab) => tab.id === (focusedPaneId === 'split' ? activeSplitTabId : activeTabId));
    const id = openComposeTabHere(composeTabOf(state));
    if (front?.kind === 'mail') handOffComposeTab(id);
    return id;
  } : null;
  const openInTab = () => ({
    cancel: () => {},
    handOver: async (state: ComposerDraftData) => {
      useProTabStore.getState().openComposeTabHere(composeTabOf(state));
      return true;
    },
  });

  // "File in folder" (lib/outgoing/file-with-original.ts): the folders of
  // the answered message's account, offered in a reply or forward.
  const fileInOwnFolders = useEmailStore((state) => state.mailboxes);
  const fileInLoginFolders = useEmailStore((state) => state.accountMailboxes);
  const composerFileMode = pendingDraft?.mode ?? composerMode;
  const composerFileTargets = useMemo(() => {
    if (!answeredEmailId || !(composerFileMode === 'reply' || composerFileMode === 'replyAll' || composerFileMode === 'forward')) return undefined;
    const login = answeredEmailSource?.clientAccountId;
    const offered = moveFoldersFor(emailStore.getState, [{ sourceClientAccountId: login }]);
    if (offered.unavailable) return undefined;
    const sourceClient = clientForLogin(login, client);
    if (!sourceClient) return undefined;
    return fileWithOriginalTargets(offered.mailboxes, answeredEmailSource?.accountId, sourceClient.getAccountId());
    // The folder lists are read through moveFoldersFor; listed so a change shows.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [answeredEmailId, answeredEmailSource, composerFileMode, client, fileInOwnFolders, fileInLoginFolders]);

  const popoutsOn = usePopoutsAvailable();

  // What the composer answers: the draft's own, or the message it was opened on.
  const inlineComposerReplyTo = pendingDraft !== null ? pendingDraft.replyTo : (composerSourceEmail ? mailPageReplyContext(composerSourceEmail, {
    state: emailStore.getState(), source: composerSource,
    mode: composerMode, attachOriginals: composerAttachOriginals, quoteHeader: composerQuoteHeader,
  }) : undefined);

  // "Always write messages in a new window" (desktop app): a composer opening here opens in
  // a window of its own instead. Before paint, so it never shows here first. Should the
  // window not show it, it opens here after all. Pro's tabs go through openComposeTab.
  useLayoutEffect(() => {
    if (!showComposer) {
      composerHereSessionRef.current = null;
      return;
    }
    if (isEmbedded && !opensDocked) return;
    const session = composerSessionId;
    if (composerStaysHereRef.current) {
      composerStaysHereRef.current = false;
      composerHereSessionRef.current = session;
      return;
    }
    if (composerHereSessionRef.current === session) return;
    const kept = {
      mode: composerMode,
      draftText: composerDraftText,
      attachOriginals: composerAttachOriginals,
      draft: pendingDraft,
      prefill: composerPrefill,
      files: composerInitialFiles,
      quoteHeader: composerQuoteHeader,
    };
    const opened = openComposerInWindow({
      mode: pendingDraft?.mode ?? composerMode,
      replyTo: inlineComposerReplyTo,
      initialDraftText: composerDraftText,
      initialData: pendingDraft,
      prefill: composerPrefill,
      ...(composerInitialFiles?.length ? { initialFiles: composerInitialFiles } : {}),
      sourceEmailId: answeredEmailId ?? null,
      sourceEmailSource: answeredEmailSource ?? null,
      composeFromAccountEmail: resolveComposeAccountEmail(
        mailboxes,
        selectedMailbox,
        useAccountStore.getState().getAccountById(viewingAccountId ?? activeAccountId ?? '')?.email,
      ),
    }, {
      localAccountId: activeAccountId,
      notShown: () => {
        // Another composer opened here meanwhile: it keeps its place, and unsaved text
        // waits in the "Continue draft" slot.
        if (composerSessionRef.current !== session || showComposerRef.current) {
          if (kept.draft?.unsaved) keepRescuedDraft(kept.draft);
          toast.error(t('pwaWindows.window_not_ready'));
          return;
        }
        composerHereSessionRef.current = session;
        setComposerMode(kept.mode);
        setComposerDraftText(kept.draftText);
        setComposerAttachOriginals(kept.attachOriginals);
        keepWaitingDraft();
        setPendingDraft(kept.draft);
        setComposerPrefill(kept.prefill);
        setComposerInitialFiles(kept.files);
        setComposerQuoteHeader(kept.quoteHeader);
        revealComposer();
        toast.error(t('pwaWindows.window_not_ready'));
      },
    });
    if (!opened) {
      composerHereSessionRef.current = session;
      return;
    }
    clearComposer();
    if (isMobile && !emailStore.getState().selectedEmail && !conversationThread) setActiveView('list');
    // Only the rising edge and a new session: what it reads is the state they opened with.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [showComposer, composerSessionId, isEmbedded]);

  // The desktop app has its own switch; elsewhere it is the Reading setting (#1814).
  const desktopOpenOnDoubleClick = useDesktopPrefs().openOnDoubleClick;
  const messageDoubleClick = useSettingsStore((state) => state.messageDoubleClick);
  const windowDoubleClick = doubleClickOpensWindow({
    canOpenWindow: !!openEmailInWindow, isMobile, desktopApp: hasDesktopWindows(),
    desktopOpenOnDoubleClick, messageDoubleClick,
  });
  // The text in the slot stays on the list a reload reads until it is opened or thrown
  // away. Before the next one is taken, below.
  const shownWaiting = !isFolderTab && !showComposer && pendingDraft?.unsaved ? pendingDraft : null;
  const slotUsedRef = useRef(false);
  useEffect(() => {
    if (isFolderTab) return;
    if (shownWaiting || slotUsedRef.current) noteShownRescuedDraft(shownWaiting);
    // Taken, but a message was opened before it got to the slot.
    else returnShownRescuedDraft();
    slotUsedRef.current = !!shownWaiting;
  }, [isFolderTab, shownWaiting, showComposer]);
  // Text that couldn't be saved: the "Continue draft" slot, once it is free. Not
  // while its login is gone, when it would go on as a message of this one.
  useEffect(() => {
    if (isFolderTab) return;
    const adopt = () => {
      if (pendingDraft || showComposerRef.current) return;
      const draft = showRescuedDraft(draftLoginIsHere);
      if (draft) setPendingDraft(draft);
    };
    adopt();
    return onRescuedDraft(adopt);
  }, [isFolderTab, pendingDraft, showComposer, showComposerRef, setPendingDraft, accounts, activeAccountId]);
  // The login of the text in the slot was signed out: back in line until it is here again.
  const waitingLoginGone = !showComposer && !!pendingDraft && !draftLoginIsHere(pendingDraft);
  useEffect(() => {
    if (!waitingLoginGone || !pendingDraft || !useAuthStore.getState().isAuthenticated) return;
    setPendingDraft(null);
    if (pendingDraft.unsaved) keepRescuedDraft(pendingDraft);
  }, [waitingLoginGone, pendingDraft, setPendingDraft]);
  const composerPopOut = (login: string | null, composeFromAccountEmail?: string) => {
    const target = openComposerWindow(login ?? activeAccountId);
    if (!target) return null;
    return {
      cancel: target.cancel,
      handOver: (state: ComposerDraftData) => target.handOver({
        mode: state.mode,
        replyTo: state.replyTo,
        initialData: state,
        sourceEmailId: answeredEmailId ?? null,
        sourceEmailSource: answeredEmailSource ?? null,
        composeFromAccountEmail,
      }),
    };
  };

  // A minimised composer's edits live only in pendingDraft. Before an
  // automatic sign-out it is opened again and saves them itself.
  useMinimisedComposerFlush(!showComposer && pendingDraft?.unsaved === true && !waitingLoginGone, () => {
    composerStaysHereRef.current = true;
    setShowComposer(true);
  });

  const {
    handleEmailSend, handleDiscardDraft, handleSaveQuickReplyDraft, handleQuickReply, rescheduleListEmail,
    announceRescheduled, cancelScheduledForEdit, handleCancelScheduledSend, reportDraftOpenFailure,
  } = useOutgoingMail({
    client, isMobile, hasConversation: !!conversationThread, selectedEmail, identities, isScheduledView, sendDelaySeconds, pendingUndoSend, activeAccountId,
    pendingDraft, composerMode, setShowComposer, setPendingDraft, openFreshComposer, answeredEmailId,
    answeredEmailSource, composerSourceEmail, composerFileTargets, confirmDialog, handleEditDraft, handleReply,
    applyMailDeepLinkRef, setActiveView,
    // Defined further down, with the reader and its conversation.
    openEmail: (email) => handleEmailSelect(email),
    backToList: () => handleMobileBack(),
    echoSentReply: (replied, sent) => echoSentReply(replied, sent),
    dropEcho: (emailId) => dropEcho(emailId),
  });

  // A plugin's "reply with this" (api.compose.reply), for the open message only.
  const pluginReplyRef = useRef({ handleReply, handleReplyAll, openId: selectedEmail?.id ?? null });
  pluginReplyRef.current = { handleReply, handleReplyAll, openId: selectedEmail?.id ?? null };
  useEffect(() => {
    const onPluginReply = (event: Event) => {
      const req = (event as CustomEvent<PluginReplyRequest>).detail;
      const { openId, handleReply: reply, handleReplyAll: replyAll } = pluginReplyRef.current;
      // Open in two views at once: the first one answers.
      if (event.defaultPrevented || !req || !openId || req.emailId !== openId) return;
      event.preventDefault();
      void (req.all ? replyAll(req.text) : reply(req.text));
    };
    window.addEventListener(PLUGIN_REPLY_EVENT, onPluginReply);
    return () => window.removeEventListener(PLUGIN_REPLY_EVENT, onPluginReply);
  }, []);

  // A notification's Reply, from a `?reply=1` link or from the service worker
  // when this tab is open. Both come through applyMailDeepLink and end here,
  // once the message is the open one.
  useEffect(() => {
    if (!pendingNotificationReply || selectedEmail?.id !== pendingNotificationReply.emailId) return;
    setPendingNotificationReply(null);
    void pluginReplyRef.current.handleReply(pendingNotificationReply.text);
  }, [pendingNotificationReply, selectedEmail?.id]);
  const composerOpenRef = useRef(showComposer);
  composerOpenRef.current = showComposer;
  useEffect(() => {
    if (isFolderTab) return;
    return setNotificationReplyOpener(({ emailId, accountId, slot, text }) => {
      const open = () => void applyMailDeepLinkRef.current(
        { kind: 'message', id: emailId, slot, ownerAccountId: accountId, reply: true },
        { replyText: text ?? '' },
      );
      // In Pro, a message notification opens in its own tab without touching this tab's composer.
      const requestClose = composerRequestCloseRef.current;
      if (!isEmbedded && composerOpenRef.current && requestClose) requestClose(open, { waitForSend: true });
      else open();
    });
  }, [isEmbedded, isFolderTab, composerRequestCloseRef, applyMailDeepLinkRef]);

  // The desktop app's tray, jump list and toasts, like any other permalink. A live
  // composer's text goes through its own "Save or discard?" first.
  useEffect(() => {
    if (isFolderTab) return;
    return setMailLinkOpener((link, options) => {
      const open = () => void applyMailDeepLinkRef.current(link, options);
      const opensTab = isEmbedded && link.kind === 'message' && !link.folderRef;
      const requestClose = composerRequestCloseRef.current;
      if (link.kind === 'message' && link.reply && !opensTab && composerOpenRef.current && requestClose) {
        requestClose(open, { waitForSend: true });
      } else {
        open();
      }
    });
  }, [isEmbedded, isFolderTab, composerRequestCloseRef, applyMailDeepLinkRef]);

  // A plugin opening a message (api.ui.openEmail), as a click on a search
  // result entry naming one does: handleEmailSelect, set once it is defined.
  // Not inside the Pro shell, which keeps this tab mounted while hidden and
  // opens the message in an email tab instead (pro/page.tsx).
  const pluginOpenEmailRef = useRef<OpenEmailHandler | null>(null);
  useEffect(() => {
    if (isEmbedded) return;
    return onOpenEmail(async (email) => (
      pluginOpenEmailRef.current ? pluginOpenEmailRef.current(email) : new Error('the mail page is not ready')
    ));
  }, [isEmbedded]);

  replyHandlersRef.current = {
    reply: (email) => void handleReply(undefined, email),
    replyAll: (email) => void handleReplyAll(undefined, email),
    editDraft: (email) => void handleEditDraft(email).catch(reportDraftOpenFailure),
  };

  const {
    toastUpdateFailure, markReadWithUndo, toggleStarWithUndo, deleteSelectedRows, returnsToList, leaveIfOpen,
    reopenAfterUndo, reopenEmailRef, handleDelete, handleDeleteConversation, handleDeleteConversationMessage,
    handleMoveConversation, handleDeleteRow, handleMoveRow, handleArchiveRow, handleSpamRow, handleUndoSpamRow,
    handleTogglePinnedRow, markReadRow, toggleStarRow, setTagRow, handleArchive, removeFromFolder, openEmailCanLeaveFolder,
    handleMoveToMailbox, handleToggleStar,
    handleMarkAsSpam, handleUndoSpam, handleTogglePinned, handleSetTag,
  } = useEmailActions({
    client, selectedEmail, emails, viewMailboxes, selectedMailbox, isUnifiedView,
    disableThreading, isMobile, cursorOnly, paneConversationView, fullscreenReading, mailLayout,
    interfaceLayout, conversationThread, closePhoneConversation, ask, moveUnavailableHint,
    // Defined further down, with the reader's open and back.
    backToList: () => closeMessage(),
    openEmail: (email) => handleEmailSelect(email),
    showFolders: (email, mailboxIds) => {
      patchMvConversation(email, (e) => ({ ...e, mailboxIds }));
      patchPhoneConversation(email, (e) => ({ ...e, mailboxIds }));
    },
  });

  // The open message was marked unread: staying on it would mark it read again
  // the next time it is shown. Back to the list or on to the next message, as
  // the setting says; the message itself stays in the list. Runs once the
  // server has answered, so not when another message is open or on its way by
  // then, or a message is being written in the reader's place.
  const leaveAfterUnread = (email: Email) => {
    const state = emailStore.getState();
    const { selectedEmail: open, emails: rows, selectedEmailKeys: checked, listRows } = state;
    const key = emailKeyFor(email);
    const onIt = pickedEmail(state);
    const isIt = messageMatcher(email);
    if (!open || !isIt(open) || !onIt || !isIt(onIt) || cursorOnly) return;
    if (showComposer && composerHost === "pane") return;
    // A plugin or the server kept it read.
    if ((rows.find(isIt) ?? open).keywords?.$seen) return;
    // A ticked conversation would take the reading pane from the next message.
    const openRow = listRows?.find((r) => r.key === key || r.members.includes(key));
    const rowKeys = new Set(openRow ? [key, ...openRow.members] : [key]);
    if ([...checked].some((k) => rowKeys.has(k))) {
      emailStore.setState({ selectedEmailKeys: new Set([...checked].filter((k) => !rowKeys.has(k))) });
    }
    const target = returnsToList() ? null : readerStep(1, listRows) ?? readerStep(-1, listRows);
    if (target) void handleEmailSelect(target);
    else handleMobileBack();
  };
  leaveAfterUnreadRef.current = leaveAfterUnread;

  // A phishing report takes the open message to Junk without going through
  // handleMarkAsSpam. It is marked as reported right before the move, the
  // moment leaveIfOpen has to run.
  const leaveIfOpenRef = useRef(leaveIfOpen);
  leaveIfOpenRef.current = leaveIfOpen;
  const readerShownRef = useRef(true);
  useEffect(() => usePhishingReportStore.subscribe((state, prev) => {
    if (state.reported === prev.reported || !readerShownRef.current) return;
    const open = emailStore.getState().selectedEmail;
    if (!open) return;
    const key = emailKeyFor(open);
    if (state.reported[key] && !prev.reported[key]) leaveIfOpenRef.current(open);
  }), [emailStore]);

  // Whenever the global active account changes, drop any non-active viewing
  // override so we don't leave the email list pointed at a now-stale id.
  useEffect(() => {
    if (viewingAccountId && viewingAccountId === activeAccountId) {
      setViewingAccount(null);
    }
  }, [activeAccountId, viewingAccountId, setViewingAccount]);

  // Under Mountain View on desktop the composer floats over the list in a
  // docked window instead of taking the reading pane. A reply, and a reply
  // draft resumed on its message (#1937), opens in the conversation.
  const mvInlineReply = mvShell && showComposer && !isEmbedded && !mvReplyPoppedOut
    && ((pendingDraft?.mode ?? composerMode) !== 'compose' || resumedReplySession === composerSessionId)
    && Boolean(selectedEmail && !cursorOnly);
  const floatingComposer = mvShell && showComposer && !isEmbedded && !mvInlineReply;

  // Closes a non-floating composer through its own close (keeping the draft,
  // asking when saving fails) before running `proceed`. Resolves true once
  // `proceed` ran, or false when the composer stayed open or a newer click
  // took its place. Mountain View's floating window stays open across
  // navigation (#1229); with `keepInline`, an inline reply there also stays
  // open so folder navigation moves it into the floating window.
  const closeComposerThen = (
    proceed: () => void | Promise<void>,
    opts?: { keepInline?: boolean },
  ): Promise<boolean> => {
    const staysOpen = floatingComposer || (opts?.keepInline && mvInlineReply);
    if (!showComposerRef.current || staysOpen) {
      return Promise.resolve(proceed()).then(() => true);
    }
    const requestClose = composerRequestCloseRef.current;
    if (!requestClose) {
      clearComposer();
      return Promise.resolve(proceed()).then(() => true);
    }
    return new Promise<boolean>((resolve, reject) => {
      requestClose(
        () => {
          Promise.resolve(proceed()).then(() => resolve(true), reject);
        },
        {
          waitForSend: true,
          onAbort: () => resolve(false),
        },
      );
    });
  };
  const leaveListAfterComposer = (proceed: () => void | Promise<void>) =>
    closeComposerThen(proceed, { keepInline: true });

  const { handleMailboxSelect, handleLinkedFolderSelect, handleAccountMailboxSelect, handleLoginSharedMailboxSelect, handleTagSelect, showListOnPhone } = useMailboxNavigation({
    client, isMobile, setSidebarOpen, setActiveView, closePhoneConversation, selectedMailbox, isUnifiedView, searchQuery, searchFilters,
    delayedSendSupported, buildPopulatedUnifiedAccounts, beforeLeaveList: leaveListAfterComposer,
  });

  const {
    handleMarkFolderRead, handleMarkFolderTreeRead, handleMarkAllFoldersRead, handleEmptyFolder,
    handleEmptyUnifiedMailbox, handleCreateSubfolder, handleCreateFolder, folderNaming,
    handleRenameFolder, handleMoveFolder, handleShareFolderFromContextMenu, handleDeleteFolder,
    handleImportEmailFromContextMenu, handleRefreshMailboxes,
    sharingMailbox, setSharingMailboxId, supportsMailboxSharing,
  } = useFolderActions({
    client, mailboxes: viewMailboxes, selectedMailbox, ask, buildPopulatedUnifiedAccounts, showListOnPhone,
    openFolder: (mailboxId) => (isEmbedded && !isUnifiedMailboxId(mailboxId) ? handleAccountMailboxSelect(null, mailboxId) : handleMailboxSelect(mailboxId)),
    beforeLeaveList: leaveListAfterComposer,
  });

  const handleLogout = logout;

  // "Go to Sent" and the like take a folder's own tab to that folder: the tab follows.
  useEffect(() => {
    if (isFolderTab && viewMailboxes.some((mb) => mb.id === selectedMailbox)) onFolderShown?.(selectedMailbox);
  }, [isFolderTab, viewMailboxes, selectedMailbox, onFolderShown]);

  const {
    savedSearches, selectedSavedSearch, canSaveSearch, savedSearchHelp, savedSearchHelpId, saveSearch, searchNaming,
    openSavedSearch, renameSavedSearch, deleteSavedSearch, handleSearch, handleSelectContactSuggestion, handleClearSearch,
    handleSearchQueryChange, goToStarred,
    handleAdvancedSearch, handleAdvancedSearchDebounced, runAdvancedSearchNow, flushAdvancedSearch,
  } = useMailSearch({
    client, activeAccountId, viewingAccountId, mailboxes, selectedMailbox, selectedKeyword, isUnifiedView,
    searchQuery, searchFilters, mvShell, cursorOnly, showCrossStarred, showListOnPhone, handleMailboxSelect,
    buildPopulatedUnifiedAccounts, ask, beforeLeaveList: leaveListAfterComposer,
  });
  // Save and Update. Not in the unified view, whose results span several logins.
  const saveSearchButtons = isUnifiedView ? null : (
    <SavedSearchButtons
      canSave={canSaveSearch}
      helpId={savedSearchHelp ? savedSearchHelpId : undefined}
      selected={selectedSavedSearch}
      onSave={saveSearch}
      naming={searchNaming}
    />
  );

  const {
    handleOpenListAttachment, loadListAttachments, handleDownloadAttachment, handleDownloadConversationAttachment,
    previewAttachment, setPreviewAttachment, handlePreviewAttachmentDownload, getPreviewAttachmentContent,
  } = useMailAttachments({ client, selectedEmail });

  const {
    mvConversation, loadMvConversation, reloadMvConversation, echoSentReply, dropEcho, hideConversationEmail, restoreConversationEmail,
    withLoadedBodies, handleLoadConversationEmail, handleMarkConversationEmailRead, patchMvConversation,
  } = useReaderConversation({
    client, conversationDraftsRef, cursorOnly, draftsChangedRef, markAsRead, mvConversationLoadRef, mvConversationResult,
    mvConversationSettledRef, readerConversationView, selectedEmail, setMvConversationLoading,
    setMvConversationResult,
  });

  const { scanReplyDrafts, discardReplyDraft } = useReplyDrafts({
    activeAccountId, answeredEmailKey: handedOffToSession && answeredEmailId
      ? emailKeyFor({ id: answeredEmailId, sourceClientAccountId: answeredEmailSource?.clientAccountId, sourceAccountId: answeredEmailSource?.accountId })
      : composerSourceEmail ? emailKeyFor(composerSourceEmail) : undefined,
    client, composerSessionId, conversationDraftsRef, cursorOnly, draftsChangedRef,
    forgetDiscardingDraft, handleDiscardDraft, isScheduledView, mvConversationResult, noteDiscardingDraft,
    phoneConversationOpen: isMobile && !!conversationThread, readerConversationView, replyDraft, replyDraftLookedRef, replyDraftScan, selectedEmail, setReplyDraft, setReplyDraftScan,
    showComposer, tComposeUx, viewTrashIds,
  });

  const previewInArea = usePreviewInArea(!!previewAttachment, !isMobile || isPaneScoped);
  const previewPlace = JSON.stringify([
    activeAccountId, selectedMailbox, selectedKeyword, viewingAccountId, isUnifiedView, unifiedRole, isScheduledView,
    searchQuery, searchFilters, searchMailboxId, picked && !cursorOnly ? emailKeyFor(picked) : null,
    showComposer && !floatingComposer ? composerSessionId : null, inlineApp?.id ?? null,
  ]);
  const previewPlaceRef = useRef(previewPlace);
  useEffect(() => {
    if (previewPlaceRef.current === previewPlace) return;
    previewPlaceRef.current = previewPlace;
    if (previewInArea) setPreviewAttachment(null);
  }, [previewPlace, previewInArea, setPreviewAttachment]);
  const leavingPreview = <Args extends unknown[], Result>(go: (...args: Args) => Result) => (...args: Args): Result => {
    if (previewInArea) setPreviewAttachment(null);
    return go(...args);
  };

  // Show loading state while checking auth
  // The sidebar is memoised; handlers that keep their identity across renders
  // are what let it skip the mail view's renders (opening a message, a list
  // update), which change nothing it shows.
  const sidebarHandlers = useStableHandlers({
    onOpenStarred: mvShell ? leavingPreview(goToStarred) : undefined,
    onOpenSavedSearch: leavingPreview(openSavedSearch),
    onRenameSavedSearch: renameSavedSearch,
    onDeleteSavedSearch: deleteSavedSearch,
    onMailboxSelect: leavingPreview(handleMailboxSelect),
    onTagSelect: leavingPreview(handleTagSelect),
    onMarkFolderRead: (mailboxId: string) => handleMarkFolderRead(mailboxId, { ofActiveLogin: true }),
    onMarkFolderTreeRead: (mailboxId: string) => handleMarkFolderTreeRead(mailboxId),
    onMarkAllFoldersRead: (at?: string) => handleMarkAllFoldersRead(at, { ofActiveLogin: true }),
    onEmptyFolder: (mailboxId: string) => handleEmptyFolder(mailboxId, true),
    onEmptyUnifiedMailbox: handleEmptyUnifiedMailbox,
    onCreateSubfolder: handleCreateSubfolder,
    onCreateFolder: handleCreateFolder,
    onRenameFolder: (mailboxId: string) => handleRenameFolder(mailboxId, true),
    onMoveFolder: (mailboxId: string, newParentId: string | null) => handleMoveFolder(mailboxId, newParentId, true),
    onDeleteFolder: handleDeleteFolder,
    onShareFolder: supportsMailboxSharing ? handleShareFolderFromContextMenu : undefined,
    onImportEmail: handleImportEmailFromContextMenu,
    onRefreshMailboxes: handleRefreshMailboxes,
    onCompose: () => {
      void handleCompose(() => {
        if (isMobile) setSidebarOpen(false);
      });
    },
    onSidebarClose: () => setSidebarOpen(false),
    onAccountMailboxSelect: leavingPreview(handleAccountMailboxSelect),
    onLoginSharedMailboxSelect: leavingPreview(handleLoginSharedMailboxSelect),
  });

  // Mail's commands in the palette (Ctrl/⌘+K), on the open message, plus a
  // "Go to" for every folder. Compose is the palette's own.
  const keySet = useSettingsStore((state) => state.keySet);
  const paletteEmail = isScheduledView ? null : selectedEmail;
  const hasPaletteEmail = () => !!paletteEmail;
  const paletteMailboxesById = new Map(mailboxes.map((mb) => [mb.id, mb]));
  const paletteMailboxName = (mb: Mailbox) => localizeMailboxName(mb.role, mb.name, (k) => t(`sidebar.mailboxes.${k}`));
  useRegisterCommands(t('sidebar.mail'), [
    { id: 'reply', label: t('context_menu.reply'), icon: Reply, shortcut: mailKeyHint('reply', keySet), when: hasPaletteEmail, run: () => void handleReply() },
    { id: 'reply-all', label: t('context_menu.reply_all'), icon: ReplyAll, shortcut: mailKeyHint('reply-all', keySet), when: hasPaletteEmail, run: () => void handleReplyAll() },
    { id: 'forward', label: t('context_menu.forward'), icon: Forward, shortcut: mailKeyHint('forward', keySet), when: hasPaletteEmail, run: () => void handleForward() },
    {
      id: 'archive', label: t('context_menu.archive'), icon: Archive, shortcut: mailKeyHint('archive', keySet),
      when: () => !!paletteEmail && archiveActionEnabled && conversationRole !== 'archive',
      run: () => void handleArchive(paletteEmail),
    },
    { id: 'delete', label: t('context_menu.delete'), icon: Trash2, shortcut: mailKeyHint('delete', keySet), when: hasPaletteEmail, run: () => void handleDelete(paletteEmail) },
    {
      id: 'move', label: t('context_menu.move_to_dialog'), icon: FolderInput, keywords: [t('context_menu.move_to')],
      when: hasPaletteEmail, run: () => { if (paletteEmail) openMoveDialogFor(paletteEmail); },
    },
    {
      id: 'mark-unread', label: t('context_menu.mark_unread'), icon: Mail, shortcut: mailKeyHint('mark-as-unread', keySet) ?? mailKeyHint('toggle-read', keySet),
      when: () => !!paletteEmail?.keywords?.$seen,
      run: () => { if (client && paletteEmail) { const open = paletteEmail; void markReadWithUndo(paletteEmail, false).then(() => leaveAfterLatestUnread(open), toastUpdateFailure); } },
    },
    {
      id: 'mark-read', label: t('context_menu.mark_read'), icon: MailOpen, shortcut: mailKeyHint('mark-as-read', keySet) ?? mailKeyHint('toggle-read', keySet),
      when: () => !!paletteEmail && !paletteEmail.keywords?.$seen,
      run: () => { if (client && paletteEmail) void markReadWithUndo(paletteEmail, true).catch(toastUpdateFailure); },
    },
    {
      id: 'star', label: paletteEmail?.keywords?.$flagged ? t('context_menu.unstar') : t('context_menu.star'), icon: Star, shortcut: mailKeyHint('toggle-star', keySet),
      when: hasPaletteEmail, run: () => void handleToggleStar(),
    },
    {
      id: 'spam', label: conversationInJunk ? t('context_menu.not_spam') : t('context_menu.mark_as_spam'),
      icon: conversationInJunk ? ShieldCheck : ShieldAlert, shortcut: mailKeyHint('toggle-spam', keySet) ?? mailKeyHint(conversationInJunk ? 'mark-not-spam' : 'mark-spam', keySet),
      when: () => !!paletteEmail && conversationSpamApplicable,
      run: () => void (conversationInJunk
        ? (paletteEmail && selectedEmail && paletteEmail.id === selectedEmail.id && selectedRowEmails.length > 1
          ? handleUndoSpamRow(paletteEmail, selectedRowEmails)
          : handleUndoSpam(paletteEmail))
        : (paletteEmail && selectedEmail && paletteEmail.id === selectedEmail.id && selectedRowEmails.length > 1
          ? handleSpamRow(paletteEmail, selectedRowEmails)
          : handleMarkAsSpam(paletteEmail))),
    },
    // Into the open folder, as the folder's own menu does it. An import goes to the active login:
    // another login's folder with that id is not offered.
    {
      id: 'import', label: t('mail_import.menu_import'), icon: Upload,
      run: () => openMailImport({ mailboxId: viewingAccountId && viewingAccountId !== activeAccountId ? undefined : selectedMailbox || undefined }),
    },
    ...mailboxes
      .filter((mb) => !mb.id.startsWith('shared-') && mb.id !== selectedMailbox)
      .map((mb) => {
        const name = paletteMailboxName(mb);
        // Two Inboxes (yours and a shared Support account's), or "2025" in
        // Archive and in Receipts: say whose, or where, it is.
        const parent = mb.parentId ? paletteMailboxesById.get(mb.parentId) : undefined;
        const where = [mb.isShared ? mb.accountName : undefined, parent ? paletteMailboxName(parent) : undefined]
          .filter(Boolean).join(' / ');
        return {
          id: `go-${mb.id}`,
          kind: 'place' as const,
          label: name,
          detail: where ? t('command_palette.in_place', { name: where }) : undefined,
          icon: moveMailboxIcon(mb.role),
          keywords: [t('context_menu.go_to_folder', { folder: name }), ...(where ? [where] : [])],
          run: () => void handleMailboxSelect(mb.id),
        };
      }),
  ], !isEmbedded, t('sidebar.folders'));

  if (!initialCheckDone || authLoading || (!isAuthenticated || !client)) {
    return <MailSkeleton label={skeletonLabels.label} labels={skeletonLabels.labels} embedded={isEmbedded} />;
  }

  // Get current mailbox name for mobile header
  const currentMailboxName = isScheduledView
    ? t('sidebar.scheduled')
    : (() => {
        const mb = viewMailboxes.find(m => m.id === selectedMailbox);
        if (mb) return localizeMailboxName(mb.role, mb.name, (k) => t(`sidebar.mailboxes.${k}`));
        // The merged folders and the views across accounts, named as the sidebar
        // names them: under "All accounts" (the account menu's choice, as the
        // sidebar decides it) a merged folder has its plain name.
        const unified = UNIFIED_ROLE_BY_ID[selectedMailbox];
        if (unified && allInboxesReachable && !mvShell && !isEmbedded) {
          return t(`sidebar.mailboxes.${unified === 'junk' ? 'spam' : unified}`);
        }
        if (unified) return t(`sidebar.unified_${unified}`);
        const cross = crossViewForId(selectedMailbox);
        if (cross && isCustomView(cross)) return customViewName(cross);
        if (cross) return t(cross === 'all' ? 'sidebar.unified_all_mail' : `sidebar.unified_all_${cross}`);
        return t('sidebar.mailboxes.inbox');
      })();
  // Below the list; in the wide one below the folders too. An app opened inline takes the whole width.
  const isWideMailLayout = mailLayout === 'wide' && !isMobile && !isFolderTab && !inlineApp;
  const isHorizontalMailLayout = (mailLayout === 'horizontal' || mailLayout === 'wide') && !isMobile;
  // Elsewhere on a computer a reply or forward docks under the message it
  // answers, which stays readable above it, as in Gmail and Outlook. Not
  // for a draft being edited: that message is the draft itself, and not
  // with Replies under the message off: then it takes the pane, as a new
  // message does.
  // Decided as it opens and kept for the session: moving it would mount it
  // anew when the message goes away (another folder opened meanwhile) or
  // the setting changes while it is open.
  const dockCandidate = !mvShell && !isMobile && showComposer && !floatingComposer
    && ((pendingDraft?.mode ?? composerMode) !== 'compose' || resumedReplySession === composerSessionId);
  const dockWanted = dockCandidate && Boolean(selectedEmail && !cursorOnly) && !selectedEmail?.keywords?.$draft;
  if (dockWanted && !replyUnderMessage && dockedSession !== composerSessionId && paneSession !== composerSessionId) {
    setPaneSession(composerSessionId);
  }
  const dockOnOpen = dockWanted && replyUnderMessage && paneSession !== composerSessionId;
  if (dockOnOpen && dockedSession !== composerSessionId) setDockedSession(composerSessionId);
  const dockedReply = dockCandidate && (dockOnOpen || dockedSession === composerSessionId);
  const composerHost = floatingComposer ? 'window' : mvInlineReply ? 'inline' : dockedReply ? 'dock' : 'pane';
  // The message a docked reply answers, as the line it folds to shows it:
  // who wrote it, its first words (or its subject), when.
  const dockSender = (composerSourceEmail?.from ?? inlineComposerReplyTo?.from)?.[0];
  const dockMessage: DockedMessage = {
    sender: dockSender ? toUnicodeEmail(dockSender.name || dockSender.email || '') : '',
    text: composerSourceEmail?.preview?.trim() || composerSourceEmail?.subject || inlineComposerReplyTo?.subject || '',
    receivedAt: composerSourceEmail?.receivedAt ?? inlineComposerReplyTo?.receivedAt,
  };
  composerHostRef.current = composerHost;
  readerShownRef.current = !selectionTakesReader && !(showComposer && composerHost === "pane");
  // Below the list the reading pane only opens for a selection that is listed in it.
  const selectionListedBelow = selectionSummary
    && selectionTakesReader && isHorizontalMailLayout && selectedEmailKeys.size > 1;
  const hasViewerContent = (showComposer && !floatingComposer) || selectionListedBelow || messageInReader;
  // A linked message on a phone opens over the list, as one picked there does.
  const mobileView = deepLinkPane !== null && isMobile ? 'viewer' : activeView;
  const composerTakesMainArea = !isMobile && !isEmbedded && composeFullArea && showComposer && !floatingComposer && !mvInlineReply && !dockedReply;
  const shouldCollapseListPane = !isMobile && ((isFocusedMailLayout && hasViewerContent) || composerTakesMainArea);
  // A message takes the list's place, on a phone's width as in the focused layout.
  const opensOverList = isMobile || isFocusedMailLayout;
  const listHeldOver = listHold.held && (shouldCollapseListPane || (isMobile && mobileView !== 'list'));
  const previewOverWide = previewInArea && isWideMailLayout;
  const showListHeader = listHeader && !isMobile && !mvShell;
  const shouldHideViewerPane = !isMobile && !hasViewerContent && isFocusedMailLayout;
  const shouldHideHorizontalViewerPane = isHorizontalMailLayout && !hasViewerContent && !emptyPane;
  // "Continue draft" is over the message, or over the list where that pane is hidden.
  const readerHidden = isMobile ? (paneMobile ? activeView : mobileView) !== 'viewer' : shouldHideViewerPane || shouldHideHorizontalViewerPane;
  const continueDraftBanner = renderContinueDraftBanner({
    handleDiscardDraft, offerDraft, pendingDraft: waitingLoginGone ? null : pendingDraft, revealComposer, setPendingDraft, showComposer, t, tComposeUx,
  });
  // Where the empty reading pane shows beside the list, it holds the
  // first-run tips (mail-15) and a selection's actions (mail-10).
  const emptyPaneBesideList = !isMobile && !isFocusedMailLayout && (!isHorizontalMailLayout || emptyPane);

  // Handle email selection with mobile view switching
  // A mouse pressed on a row: the click that follows opens the message, so
  // its content is requested now (see lib/email-prefetch). Resolved the way
  // handleEmailSelect resolves it, so the open finds this very request.
  const handleEmailPrefetch = (email: Email) => {
    if (!client) return;
    const { client: fetchClient, accountId } = resolveEmailBlobContext(emailStore.getState, email, client);
    if (fetchClient) prefetchEmailContent(fetchClient, email.id, accountId);
  };

  const openSelectedEmail = async (
    email: { id: string } & Partial<Pick<Email, 'sourceClientAccountId' | 'sourceAccountId'>>,
    opts?: { cursor?: boolean; source?: boolean },
  ): Promise<OpenEmailOutcome> => {
    const activeClient = useAuthStore.getState().client ?? client;
    if (!activeClient || !email) return new Error('the mail page is not ready');
    setCursorOnly(!!opts?.cursor);
    setOpenFailure(null);
    if (!opts?.cursor) closePhoneConversation();

    // The list-level email, for metadata (accountId, scheduled flags, etc.).
    const liveState = emailStore.getState();
    const liveEmails = hasOldRows(liveState) ? [] : (liveState.isScheduledView ? liveState.scheduledEmails : liveState.emails);
    const listEmail = listEmailFor(liveEmails, email);

    // Opened for its source, it shows that first and is not read by it.
    const sourceKey = opts?.source ? actionKeyFor((listEmail ?? email) as Email) : null;
    useSourceRequestStore.setState({ key: sourceKey, unread: sourceKey });

    // Expanding a conversation may have scheduled a delayed "mark read" for
    // it (markAsReadDelay). Moving on to a message outside that conversation
    // (j/k, a click) drops it, as the reading pane drops its own pending
    // mark; the conversation stays expanded.
    const openRef = (listEmail ?? email) as Partial<Email>;
    if (openRef.threadId) {
      const openThreadKey = threadKeyFor(openRef as Email);
      const { expandedThreadIds, cancelAutoMarkThreadAsRead } = emailStore.getState();
      for (const key of expandedThreadIds) {
        if (key !== openThreadKey) cancelAutoMarkThreadAsRead(key);
      }
    }

    // Only the newest open may touch the viewer: a slow fetch for a message
    // the user has already clicked away from must neither replace the one
    // they are looking at nor end its loading state.
    const openSeq = ++emailOpenSeqRef.current;
    const previousEmail = emailStore.getState().selectedEmail;
    // The logins of the message on screen and of the one opening. A login
    // signed out (or dropped) while this open is on its way takes its
    // messages with it: the reader neither goes back to its message nor
    // shows the one arriving, and the browsed folder has moved on anyway.
    const previousLogin = readerLoginOf(emailStore.getState, previousEmail);
    const openingLogin = readerLoginOf(emailStore.getState, listEmail);
    const fallbackEmail = () => (previousEmail && stillLoginsMessage(emailStore.getState, previousEmail, previousLogin) ? previousEmail : null);
    const openStillHolds = () => stillLoginsMessage(emailStore.getState, listEmail, openingLogin);
    const folder = captureOpenFolder(emailStore.getState);
    const cameTooLate = (): OpenEmailOutcome => {
      folderLeft(folder);
      return new Error('another folder was opened');
    };
    // Paint the header from the row at once (subject, sender and date are in
    // hand) and let the body follow; the viewer shows a row without body
    // values as loading. Mountain View shows the message inside its
    // conversation, which is fetched alongside, so it waits for both. Its
    // list cursor shows no message, so it moves at once: otherwise a ticked
    // row showed the tick colour until the fetch came back (#1847).
    const rowEmail = (!readerConversationView || opts?.cursor) && listEmail && 'receivedAt' in listEmail ? listEmail as Email : null;
    // The cursor's row was never opened: it must not show while this one is on its way.
    const cursorOn = cursorOnly && !rowEmail ? emailStore.getState().selectedEmail : null;
    if (cursorOn && emailKeyFor(cursorOn) !== emailKeyFor(openRef as Email)) selectEmail(null);
    // Over a message on screen nothing is painted ahead: that one stays, and is the one every
    // action is on, until this one is in. The row is marked at once.
    const readerOnScreen = !cursorOnly && !selectionTakesReader && (!isMobile || activeView === "viewer")
      && !(showComposerRef.current && composerHost === "pane");
    const held = readerOnScreen && !opts?.cursor && !!previousEmail?.bodyValues && !!listEmail && 'receivedAt' in listEmail;
    if (held) {
      holdForOpenEmail(listEmail as Email);
    } else if (rowEmail) {
      beginOpenEmail(rowEmail);
    } else {
      setLoadingEmail(true);
    }

    // The cursor shows no message, so nothing failed to show: the row stays picked.
    const cursorStays = (): OpenEmailOutcome => {
      setLoadingEmail(false);
      return 'missing';
    };

    // On mobile, switch to viewer
    if (isMobile) {
      setActiveView("viewer");
    }

    // Fetch the full content
    try {
      const source = resolveEmailBlobContext(emailStore.getState, listEmail ?? null, activeClient);
      const { client: fetchClient, accountId } = source;
      if (!fetchClient) {
        console.warn('[mail-app] No connected client for email source');
        if (openSeq === emailOpenSeqRef.current) abandonOpenEmail(fallbackEmail());
        return new Error('no connected login reaches the account');
      }

      // Mountain View shows the message inside its conversation: fetch that
      // alongside the message, so the two appear together. (#1223)
      // On phones the inbox can still count one message after a reply was
      // saved. Check the thread on open, as the single-message reader does.
      // Desktop keeps its one-request shortcut for single messages.
      const conversationPrefetch = readerConversationView && listEmail?.id && listEmail.threadId
        ? (!isMobile && emailStore.getState().threadEmailCounts.get(threadKeyFor(listEmail as Email)) === 1
          ? Promise.resolve(null)
          : loadMvConversation(listEmail as Email, activeClient))
        : null;
      // The request a mouse press on the row already started, if any.
      const fullEmail = await requestEmailContent(fetchClient, email.id, accountId);
      if (openSeq !== emailOpenSeqRef.current) return fullEmail ? 'opened' : 'missing';
      if (!folder.stillOpen()) return cameTooLate();
      if (!openStillHolds()) {
        abandonOpenEmail(fallbackEmail());
        return new Error('the login of the message went away');
      }
      if (fullEmail) {
        stampOpenedEmail(emailStore.getState, fullEmail, listEmail, emailStore.getState().scheduledSubmissionByEmailId);
        if (conversationPrefetch) {
          // Wait a little for the conversation, never long: past that the
          // viewer shows a placeholder until it arrives.
          const conversation = await Promise.race([
            conversationPrefetch,
            new Promise<undefined>((resolve) => setTimeout(() => resolve(undefined), held ? HELD_CONVERSATION_WAIT_MS : MV_CONVERSATION_WAIT_MS)),
          ]);
          if (openSeq !== emailOpenSeqRef.current) return 'opened';
          if (!folder.stillOpen()) return cameTooLate();
          if (!openStillHolds()) {
            abandonOpenEmail(fallbackEmail());
            return new Error('the login of the message went away');
          }
          if (conversation !== undefined) {
            setMvConversationResult((prev) => conversation ? {
              emails: withLoadedBodies(conversation, fullEmail.threadId)(prev), source, threadId: fullEmail.threadId,
            } : null);
            mvConversationSettledRef.current = {
              emailId: fullEmail.id, threadId: fullEmail.threadId, client: source.client, accountId: source.accountId,
            };
          }
        }
        // One write: the message, and the end of its loading state.
        finishOpenEmail(fullEmail);
        // Mark-as-read logic is now handled by useEffect
        return 'opened';
      }
      if (opts?.cursor && paneCursor) return cursorStays();
      return bodyDidNotCome(email, 'missing', fallbackEmail()) === 'offline' ? new Error('offline') : 'missing';
    } catch (error) {
      console.error('Failed to fetch email content:', error);
      if (openSeq === emailOpenSeqRef.current) {
        if (!folder.stillOpen()) return cameTooLate();
        if (opts?.cursor && paneCursor) cursorStays();
        else bodyDidNotCome(email, 'failed', fallbackEmail());
      }
      return error instanceof Error ? error : new Error(String(error));
    }
  };

  const handleEmailSelect = async (
    email: { id: string } & Partial<Pick<Email, 'sourceClientAccountId' | 'sourceAccountId'>>,
    opts?: { cursor?: boolean; source?: boolean },
  ): Promise<OpenEmailOutcome> => {
    if (!(useAuthStore.getState().client ?? client) || !email) return new Error('the mail page is not ready');
    // A row of the folder open before, still there while this one loads.
    if (hasOldRows(emailStore.getState()) && emailStore.getState().emails.some((row) => row === email)) return new Error('the list is still loading');
    const epoch = currentStoreEpoch();
    let outcome: OpenEmailOutcome = new Error('another folder was opened');
    const closed = await closeComposerThen(async () => {
      if (currentStoreEpoch() !== epoch) return;
      outcome = await openSelectedEmail(email, opts);
    });
    if (!closed) return new Error('composer stayed open');
    return outcome;
  };

  // "View source" from the list or a key. The open message only turns to its source.
  const showSource = (email: Email) => {
    const open = emailStore.getState().selectedEmail;
    if (open && !cursorOnly && messageMatcher(email)(open)) useSourceRequestStore.setState({ key: actionKeyFor(email) });
    else void handleEmailSelect(email, { source: true });
  };

  pluginOpenEmailRef.current = handleEmailSelect;
  reopenEmailRef.current = handleEmailSelect;

  // Delete in a message's ⋮ in the reader's conversation (#2124): that
  // message leaves the conversation, which stays open. Deleting the open one
  // opens its neighbour in the conversation instead; Undo opens it again.
  const deleteReaderConversationEmail = (target: Email, source: EmailBlobContext) => {
    const conversation = mvConversation ?? [];
    const at = conversation.findIndex((e) => e.id === target.id);
    const isOpen = selectedEmail?.id === target.id;
    const neighbour = isOpen ? (conversation[at + 1] ?? conversation[at - 1]) : undefined;
    if (isOpen && !neighbour) {
      void handleDelete(target);
      return;
    }
    void handleDeleteConversationMessage(target, source, {
      leave: async () => {
        hideConversationEmail(target);
        if (neighbour) await handleEmailSelect(neighbour);
      },
      restore: () => {
        restoreConversationEmail(target);
        if (isOpen && emailStore.getState().selectedEmail?.threadId === target.threadId) void handleEmailSelect(target);
      },
    });
  };

  // Move or a tag in one message's ⋮ (#2703): the same action as the list's
  // menu for this one message, then reload the conversation from the server.
  // Moving the open message switches to its neighbour like Delete (#2124).
  const moveReaderConversationEmail = (target: Email, mailboxId: string, source: EmailBlobContext) => {
    const conversation = mvConversation ?? [];
    const at = conversation.findIndex((e) => e.id === target.id);
    const isOpen = selectedEmail?.id === target.id;
    const neighbour = isOpen ? (conversation[at + 1] ?? conversation[at - 1]) : undefined;
    if (isOpen && !neighbour) {
      void handleMoveToMailbox(target.id, mailboxId, actionKeyFor(target), target);
      return;
    }
    const otherIds = new Set(conversation.filter((e) => e.id !== target.id).map((e) => e.id));
    void (async () => {
      const reload = () => reloadMvConversation(target.threadId, source);
      const onUndone = () => {
        void reload().then((fresh) => {
          if (!isOpen) return;
          const open = emailStore.getState().selectedEmail;
          if (open?.threadId !== target.threadId) return;
          const openSource = resolveEmailBlobContext(emailStore.getState, open, client);
          if (openSource.client !== source.client || openSource.accountId !== source.accountId) return;
          const restored = fresh?.find((e) => e.id === target.id)
            ?? fresh?.find((e) => !otherIds.has(e.id) && e.receivedAt === target.receivedAt)
            ?? fresh?.find((e) => !otherIds.has(e.id));
          if (restored) void handleEmailSelect(restored);
        });
      };
      if (neighbour) {
        const switched = await handleEmailSelect(neighbour);
        if (switched instanceof Error && (switched.message === 'composer stayed open' || switched.message === 'another folder was opened')) return;
      }
      const moved = await handleMoveToMailbox(target.id, mailboxId, actionKeyFor(target), target, onUndone);
      if (moved) {
        void reload();
      } else if (neighbour) {
        const open = emailStore.getState().selectedEmail;
        if (open?.id === neighbour.id && open.threadId === target.threadId) void handleEmailSelect(target);
      }
    })();
  };
  const tagReaderConversationEmail = (target: Email, tagId: string, source: EmailBlobContext) => {
    const reload = () => void reloadMvConversation(target.threadId, source);
    void handleSetTag(target.id, tagId, actionKeyFor(target), undefined, target, reload).then((tagged) => {
      if (tagged) reload();
    });
  };

  // The message goes, and no row is left marked: it was deleted, moved or filed away.
  const closeMessage = () => {
    if (conversationThread) closePhoneConversation();
    setOpenFailure(null);
    selectEmail(null);
    setActiveView("list");
  };

  // Handle back navigation from the viewer to the list it covers.
  // Reset to list state directly. We can't just call window.history.back()
  // because the nav hook pushes a new entry for every email the user opens,
  // so history.back() would pop to the previous email rather than the list.
  // The OS / hardware back button is still wired through popstate → handleNavRestore.
  // Where the list has a cursor it stays on the message's row.
  // A reply or forward docked under the message closes first, as its own X
  // does (keeping the draft; asking when that fails), and Back goes on once
  // it has closed; a floating Mountain View compose window stays open (#2621).
  const leaveToList = () => {
    if (paneCursor && emailStore.getState().selectedEmail) setCursorOnly(true);
    else closeMessage();
  };

  const handleMobileBack = () => {
    void closeComposerThen(leaveToList);
  };

  // A double click opened the message elsewhere: the list its first click covered is back.
  const uncoverList = (email: Email) => {
    listHold.release();
    if (!opensOverList) return;
    const open = emailStore.getState().selectedEmail;
    if (isMobile || !open || emailKeyFor(open) !== emailKeyFor(email)) {
      // Still on its way: it must not arrive over the list.
      emailOpenSeqRef.current += 1;
      setLoadingEmail(false);
    }
    handleMobileBack();
  };


  // A conversation row on a phone opens the phone's conversation view, clearing
  // any open single message or in-flight single-message fetch behind it.
  const handleOpenConversation = (thread: ThreadGroup) => {
    emailOpenSeqRef.current += 1;
    setLoadingEmail(false);
    setOpenFailure(null);
    selectEmail(null);
    return openPhoneConversation(thread, client);
  };

  // The folder the advanced search runs in. `rerun` re-queries straight away
  // when a search is running; Mountain View's form waits for its Search button.
  const renderSearchFolderSelect = (className: string, rerun: boolean) => (
    <SearchFolderSelect
      className={className}
      mailboxes={mailboxes}
      value={searchMailboxId}
      onChange={(mailboxId) => {
        setSearchMailboxId(mailboxId);
        // Only re-query when a search is actually running;
        // otherwise just remember the scope for the next one.
        if (rerun && (searchQuery.trim() || !isFilterEmpty(searchFilters))) handleAdvancedSearch();
      }}
    />
  );

  // The composer, rendered in the reading pane - or, under Mountain View on
  // desktop, in a window docked over the list (see MvComposeWindow).
  const composerNode = renderMailComposer(emailStore.getState, {
    activeAccountId, answeredEmailId, clearComposer, closeMessage, client, closeOpenComposer,
    composerDraftText, composerFileTargets, composerHost, composerHostRef, composerInitialFiles, composerMode,
    composerPopOut, composerPrefill, composerRemount, composerRemountRef, composerRequestCloseRef,
    composerSessionId, composerSessionRef, composerSourceEmail, fetchScheduledEmails, forgetDiscardingDraft,
    handleDiscardDraft, handleEmailSend, handleForward, hasConversation: !!conversationThread, inlineComposerReplyTo, isEmbedded, isMobile,
    isScheduledView, mailboxes, noteDiscardingDraft, openFreshComposer, pendingDraft, popoutsOn,
    refreshScheduledMetadata, revealComposer, scanReplyDrafts, selectedEmail, selectedMailbox,
    setComposerMode, setComposerPrefill, setComposerQuoteHeader, setComposerRemount, setPendingDraft,
    setShowComposer, showComposerRef, suppressComposerStateSaveSessionRef, viewingAccountId, carryToTab, hostGone, keepWaitingDraft, openInTab,
  });

  return (
    <MailAskProvider value={ask}>
    <DragDropProvider>
      <div ref={appRootRef} className={cn("flex flex-col overflow-hidden", mvShell ? "bg-[var(--mv-canvas)]" : "bg-background", isEmbedded ? "h-full" : "h-dvh pt-[var(--app-top-inset)]")}>
        {/* Rail and folders are many Tab stops: jump past them (WCAG 2.4.1). */}
        <a
          href="#message-list"
          onClick={(e) => {
            e.preventDefault();
            appRootRef.current?.querySelector<HTMLElement>('[data-message-list]')?.focus();
          }}
          className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:start-2 focus:z-[70] focus:rounded-md focus:bg-background focus:px-3 focus:py-2 focus:text-sm focus:font-medium focus:text-foreground focus:shadow-md focus:outline-hidden"
        >
          {t('email_list.skip_to_list')}
        </a>
        {!isFolderTab && <AppTopBannerSlot />}
        {refreshIndicator}
        {renderMailTopBars({
          allInboxesReachable, allInboxesSelected, appName, closeInlineApp, connectionLost, fullscreenReading,
          handleClearSearch, handleInlineApp, handleMailboxSelect: leavingPreview(handleMailboxSelect), handleManageApps, handleSearch: leavingPreview(handleSearch),
          handleSelectContactSuggestion: leavingPreview(handleSelectContactSuggestion), inlineApp, isAdvancedSearchOpen, isRateLimited, isScheduledView,
          mvShell, rateLimitSecondsLeft, searchFilters, searchQuery, setFilterAnchor, setSearchQuery: handleSearchQueryChange,
          setShowShortcutsModal, spansAccounts: listSpansAccounts, browsedAccountLabel, tCommon, toggleAdvancedSearch,
        })}
        <div
          // Wide: a grid with the app rail and the plugins' panel at its sides from top to
          // bottom, and between them the folders and the list in the first row and the message
          // in the last. What stands between them in the page gives way (`contents`), so
          // changing the layout draws nothing anew.
          className={cn("flex-1 overflow-hidden", isWideMailLayout ? "grid grid-cols-[auto_auto_minmax(0,1fr)_auto]" : "flex", previewOverWide && "relative")}
          data-mail-layout={isMobile ? undefined : mailLayout}
          style={isWideMailLayout ? { gridTemplateRows: shouldHideHorizontalViewerPane || fullscreenReading || previewOverWide ? "minmax(0,1fr)" : `${listPaneCssSize(emailListHeight, EMAIL_LIST_HEIGHT_MIN, showComposer ? COMPOSER_PANE_MIN_HEIGHT : READING_PANE_MIN_HEIGHT)} auto minmax(0,1fr)` } : undefined}
        >
        {!isFolderTab && renderMailFolderColumn({
          accountMailboxes, accountSharedMailboxes, closeFolderDrawer, closeInlineApp, closeSidebarDrawer,
          crossAccountActive, crossUnreadCount, delayedSendSupported, dragStartWidth, fullscreenReading,
          handleCompose, handleFolderDrawerChange, handleInlineApp, handleLogout, handleManageApps,
          heldSendView, inlineApp, isEmbedded, isMobile, isResizing, isWideMailLayout, mvShell,
          persistColumnWidths, quota, resetSidebarWidth, savedSearches, scheduledAccountScope,
          scheduledTotalByAccount, selectedKeyword, selectedMailbox, setIsResizing, setShowShortcutsModal,
          setSidebarWidth, showCrossAll, showCrossStarred, showCrossUnread, sidebarCollapsed,
          sidebarContainerRef, sidebarHandlers, folderNaming, sidebarId, sidebarOpen, sidebarWidth, viewingAccountId,
        })}

        {/* Main Content Area. Under Mountain View it is the rounded card
            inset from the canvas. */}
        <AppMain
          embedded={isEmbedded}
          // The list and the reading pane inside take F6, not the whole.
          pane={false}
          heading={t('shell.heading', { place: currentMailboxName, app: t('sidebar.mail') })}
          data-mv-card={mvShell ? "" : undefined}
          className={cn("flex-col flex-1 min-w-0", mvShell ? "mb-4 me-4" : "h-full", inlineApp ? "hidden" : isWideMailLayout ? "contents" : "flex")}
        >
          <div className={cn("relative flex-1 min-h-0", isWideMailLayout ? "contents" : "flex", isHorizontalMailLayout && "desk:flex-col")}>
          {/* Email List - full width on mobile, fixed width/height on tablet/desktop */}
          <section
            ref={listPaneRef}
            aria-labelledby={listHeadingId}
            // Invisible under the reading pane: Tab must not walk through its
            // toolbar and rows, which nobody can see.
            inert={(shouldCollapseListPane && !listHeldOver) || previewInArea}
            onClickCapture={opensOverList && (isEmbedded || windowDoubleClick) ? listHold.onClickCapture : undefined}
            className={cn(
              "relative flex flex-col bg-background min-w-0",
              previewInArea && "isolate",
              isWideMailLayout && "col-start-3 row-start-1",
              isHorizontalMailLayout
                ? (shouldHideHorizontalViewerPane ? "desk:w-full desk:min-h-0" : "desk:w-full desk:h-auto")
                : "h-full border-e border-border",
              // Mobile: full width, hidden when viewing email
              "max-desk:flex-1 max-desk:border-e-0 max-desk:border-b-0",
              isMobile && mobileView !== "list" && !listHeldOver && "max-desk:hidden",
              // Pane-mobile (narrow Pro pane on a wide viewport): the
              // `max-desk:` viewport classes above never apply, so mirror
              // them with pane-scoped equivalents.
              paneMobile && "flex-1 border-e-0 border-b-0",
              paneMobile && activeView !== "list" && !listHeldOver && "hidden",
              // Tablet/Desktop: fixed width with collapse animation
              !isHorizontalMailLayout && (shouldHideViewerPane ? "desk:flex-1 desk:border-e-0" : "desk:flex-shrink-0"),
              isHorizontalMailLayout && (shouldHideHorizontalViewerPane ? "desk:flex-1" : "desk:flex-shrink-0"),
              isHorizontalMailLayout && !shouldHideHorizontalViewerPane && "desk:shadow-[0_8px_12px_-6px_rgba(0,0,0,0.18)] dark:desk:shadow-[0_8px_14px_-6px_rgba(0,0,0,0.55)]",
              !isHorizontalMailLayout && "desk:shadow-sm",
              !isResizing && !isFocusedMailLayout && !listHeldOver && "transition-all duration-200 ease-out",
              // The focused layout shows the list or the message. Behind the
              // message the list keeps its size: squeezed to no width it lost
              // its scroll position and measured every row anew (#2259).
              shouldCollapseListPane && "desk:absolute desk:inset-0 desk:border-e-0",
              shouldCollapseListPane && !listHeldOver && "desk:invisible",
              listHeldOver && "absolute inset-0 z-40 opacity-0",
              fullscreenReading && "hidden"
            )}
            style={
              isMobile
                ? undefined
                : isHorizontalMailLayout
                  ? (isWideMailLayout ? undefined : !shouldHideHorizontalViewerPane ? { height: listPaneCssSize(emailListHeight, EMAIL_LIST_HEIGHT_MIN, showComposer ? COMPOSER_PANE_MIN_HEIGHT : READING_PANE_MIN_HEIGHT) } : undefined)
                  : (!shouldCollapseListPane && !shouldHideViewerPane ? { width: listPaneCssSize(clampEmailListWidth(emailListWidth), EMAIL_LIST_MIN, READING_PANE_MIN_WIDTH) } : undefined)
            }
          >
            <h2 id={listHeadingId} className="sr-only">{t('shell.message_list')}</h2>
            {/* Mobile Header for List View */}
            <MobileHeader
              title={currentMailboxName}
              sidebarId={sidebarId}
              noSidebar={isFolderTab}
              onOpenSearch={isMobile ? () => setMobileSearchOpen(true) : undefined}
              // No "(press /)" on a phone: there is no key to press (R8).
              searchPlaceholder={searchQuery || t('sidebar.search_placeholder')}
              searchActive={!!searchQuery}
              onClearSearch={handleClearSearch}
              onSelectAllInboxes={
                allInboxesReachable ? () => handleMailboxSelect(UNIFIED_MAILBOX_IDS.inbox) : undefined
              }
              allInboxesSelected={allInboxesSelected}
              // The list's own actions, which have no room in the phone bar:
              // the list header's select-all, refresh and folder ⋮.
              menuItems={isScheduledView ? undefined : (close) => (
                <>
                  <ContextMenuItem
                    icon={CheckSquare}
                    label={t('email_list.batch_actions.select_all')}
                    disabled={activeEmails.length === 0}
                    onClick={() => { close(); selectAllEmails(); }}
                  />
                  <ContextMenuItem
                    icon={RefreshCw}
                    label={tCommon('refresh')}
                    disabled={!client || isManualRefreshing}
                    onClick={() => { close(); void handleManualRefresh(); }}
                  />
                  <MailFolderMenuItems
                    onMarkFolderRead={selectedMailbox && selectedFolderHasUnread ? () => handleMarkFolderRead(selectedMailbox) : undefined}
                    onMarkAllFoldersRead={() => void handleMarkAllFoldersRead()}
                    onEmptyFolder={folderIsEmptyable && selectedMailbox ? () => void handleEmptyFolder(selectedMailbox) : undefined}
                    folderRole={conversationRole}
                    onPicked={close}
                  />
                </>
              )}
            />

            {readerHidden && continueDraftBanner}

            {showListHeader && (
              <ListHeader
                name={currentMailboxName}
                total={isUnifiedView || isScheduledView || selectedKeyword ? undefined : viewMailboxes.find((mb) => mb.id === selectedMailbox)?.totalEmails}
                onSelectToggle={isScheduledView ? undefined : () => {
                  if (selectedEmailKeys.size > 0) clearSelection();
                  else if (activeEmails.length > 0) selectAllEmails();
                }}
                hasEmails={activeEmails.length > 0}
                onRefresh={() => void handleManualRefresh()}
                isRefreshing={isManualRefreshing}
                disabled={isScheduledView}
                menu={(
                  <MailFolderMenu
                    viewItems
                    showLabel={listHeaderActions}
                    icon={SlidersHorizontal}
                    label={listHeaderActions ? t('email_composer.options') : t('mail_list.display')}
                    disabled={isScheduledView}
                    folderRole={conversationRole}
                    onRefresh={() => void handleManualRefresh()}
                    refreshDisabled={!client || isManualRefreshing}
                    onMarkFolderRead={selectedMailbox && selectedFolderHasUnread ? folderMenuMarkRead : undefined}
                    onMarkAllFoldersRead={folderMenuMarkAllRead}
                    onEmptyFolder={folderIsEmptyable && selectedMailbox ? folderMenuEmpty : undefined}
                  />
                )}
              />
            )}
            {/* With search in the bar above the tabs, the list has the quick filter instead. */}
            {!(showListHeader && topBar && !isAdvancedSearchOpen) && renderMailSearchBar({
              activeEmails, advancedSearch, clearSearchFilters, clearSelection,
              client, conversationRole, filterAnchor, flushAdvancedSearch, folderIsEmptyable, folderMenuEmpty,
              folderMenuMarkAllRead, folderMenuMarkRead, handleAdvancedSearch: leavingPreview(handleAdvancedSearch), handleAdvancedSearchDebounced,
              handleClearSearch, handleCreateFolder, handleEmptyFolder,
              handleManualRefresh, handleMarkAllFoldersRead, handleMarkFolderRead, handleSearch,
              handleSelectContactSuggestion, isAdvancedSearchOpen, isManualRefreshing, isMobile,
              isScheduledView, isUnifiedView, mailboxes: viewMailboxes, mobileSearchOpen, mvShell, renderSearchFolderSelect,
              runAdvancedSearchNow, saveSearchButtons, savedSearchHelp, savedSearchHelpId, searchFilters,
              searchQuery, selectAllEmails, selectedEmailKeys, selectedFolderHasUnread, selectedMailbox,
              setMobileSearchOpen, setSearchFilters, setSearchQuery: handleSearchQueryChange,
              setStoreSearchQuery: setSearchQuery, t, toggleAdvancedSearch,
            })}

            {/* No hits: the list's empty state already says so. The quick filter counts in its own bar. */}
            {(searchQuery || !isFilterEmpty({ ...searchFilters, quick: null })) && !activeIsLoading && !isScheduledView && activeEmails.length > 0 && (
              <div className="px-4 py-1.5 text-xs text-muted-foreground border-b border-border bg-muted/20">
                <SearchResultCount emails={activeEmails} hasMore={activeHasMore} />
              </div>
            )}

            {isScheduledView && !activeIsLoading && (
              <div className="px-4 py-1.5 text-xs text-muted-foreground border-b border-border bg-muted/20">
                {t('email_list.scheduled_count', { count: scheduledTotal })}
              </div>
            )}

            <div className="flex-1 min-h-0 flex flex-col">
            {/* Plugin-registered category tabs (Gmail-style). Renders nothing
                unless an enabled plugin registered tabs via api.tabs.set. */}
            {!isScheduledView && <MessageListTabs panelId={messageListPanelId} />}
            {!emptyPaneBesideList && !isFolderTab && <WelcomeBanner />}
            {!isFolderTab && <FirstStartNoticeBar />}

            <div {...messageListPanelProps} className="flex-1 min-h-0 flex flex-col overflow-hidden">
            {renderMailList(emailStore.getState, {
              spaceMenu: isMobile || isScheduledView ? undefined : (close) => (
                <MailListMenuEntries
                  viewItems={!mvShell}
                  folderRole={conversationRole}
                  onRefresh={() => void handleManualRefresh()}
                  refreshDisabled={!client || isManualRefreshing}
                  onMarkFolderRead={selectedMailbox && selectedFolderHasUnread ? folderMenuMarkRead : undefined}
                  onMarkAllFoldersRead={folderMenuMarkAllRead}
                  onEmptyFolder={folderIsEmptyable && selectedMailbox ? folderMenuEmpty : undefined}
                  onPicked={close}
                />
              ),
              activeAccountId, activeEmails, activeHasMore, activeIsLoading, archiveActionEnabled,
              cancelScheduledForEdit, client, composeAgain, cursorOnly, emptyPaneBesideList: emptyPaneBesideList || selectionListedBelow, handleArchive: handleArchiveRow,
              handleBatchForwardAsAttachment, handleCancelScheduledSend, handleClearSearch, handleCompose,
              handleDelete: handleDeleteRow, handleEditAsNew, handleEditDraft, handleEmailPrefetch, handleEmailSelect,
              handleForward, handleForwardAsAttachment, handleMarkAsSpam: handleSpamRow, handleMoveToMailbox: handleMoveRow,
              handleOpenConversation, handleOpenListAttachment, handleReply, handleReplyAll, handleReplyWithAttachments,
              handleSelectContactSuggestion, handleSetTag: setTagRow, handleTogglePinned: handleTogglePinnedRow,
              handleUndoSpam: handleUndoSpamRow,
              initialMailLoadDone, isEmbedded, isLoadingScheduled, isScheduledView, loadListAttachments,
              loadMoreScheduledEmails, markReadWithUndo: markReadRow, mvShell, openEmailInWindow, openInTabRef, paneConversationView,
              proPaneId, reportDraftOpenFailure, reportEditAsNewFailure, searchFilters,
              searchMailboxId, searchQuery, selectEmail, selectedEmail: picked, selectedMailbox, selectionPaneHost,
              setRescheduleTarget, t, toastUpdateFailure,
              toggleStarWithUndo: toggleStarRow, viewMailboxes, viewingAccountId, windowDoubleClick,
              onRetry: () => reloadCurrentList(), onOpenedElsewhere: uncoverList, showSource,
            })}
            </div>
            </div>

            {/* Floating Compose Button (see floatingComposeShown; hides itself when the folder header is visible). */}
            {floatingComposeShown({ mvShell, phone: isMobile && !isEmbedded, composerOpen: showComposer, isEmbedded }) && (
              <FloatingComposeButton
                kind={isMobile && !isEmbedded ? 'phone' : 'pane'}
                onCompose={() => {
                  void handleCompose();
                }}
              />
            )}
          </section>

          {/* Email list resize handle (desktop only) */}
          {!isMobile && !isFocusedMailLayout && !isHorizontalMailLayout && !shouldHideViewerPane && !fullscreenReading && !composerTakesMainArea && !previewInArea && (
            <StableResizeHandle
              pane="messageList"
              value={emailListWidth}
              min={EMAIL_LIST_MIN}
              max={EMAIL_LIST_MAX}
              onResizeStart={() => { dragStartWidth.current = listPaneRef.current?.getBoundingClientRect().width ?? emailListWidth; setIsResizing(true); }}
              onResize={(delta) => setEmailListWidth(dragStartWidth.current + delta)}
              onResizeEnd={() => { setIsResizing(false); persistColumnWidths(); }}
              onDoubleClick={resetEmailListWidth}
            />
          )}
          {!isMobile && isHorizontalMailLayout && !shouldHideHorizontalViewerPane && !fullscreenReading && !previewInArea && (
            <div className={isWideMailLayout ? "col-start-2 col-span-2" : "contents"}>
            <StableResizeHandle
              orientation="horizontal"
              pane="messageList"
              value={emailListHeight}
              min={EMAIL_LIST_HEIGHT_MIN}
              max={EMAIL_LIST_HEIGHT_MAX}
              onResizeStart={() => { dragStartWidth.current = listPaneRef.current?.getBoundingClientRect().height ?? emailListHeight; setIsResizing(true); }}
              onResize={(delta) => setEmailListHeight(dragStartWidth.current + delta)}
              onResizeEnd={() => { setIsResizing(false); persistColumnWidths(); }}
              onDoubleClick={resetEmailListHeight}
            />
            </div>
          )}

          {/* Email Viewer / Composer - full screen on mobile, flex on tablet/desktop */}
          <section
            aria-label={t('shell.reading_pane')}
            data-pane="reader"
            inert={previewInArea}
            className={cn(
              "flex flex-col bg-background flex-1 min-w-0",
              previewInArea && "isolate",
              isHorizontalMailLayout ? "min-h-0" : "h-full",
              isWideMailLayout && "col-start-2 col-span-2",
              // Mobile: full screen overlay when active
              "max-desk:fixed max-desk:inset-0 max-desk:z-30",
              "max-desk:h-full max-desk:pt-[var(--app-top-inset)]",
              isMobile && mobileView !== "viewer" && "max-desk:hidden",
              // Tablet/Desktop: relative. Pane-mobile instead overlays the
              // pane (absolute within the relative content row above) - the
              // viewport `max-desk:` classes never fire there, and `fixed`
              // would escape the pane.
              !paneMobile && !previewOverWide && "desk:relative",
              previewOverWide && "absolute inset-0 invisible",
              paneMobile && (activeView === "viewer" ? "absolute inset-0 z-30 h-full" : "hidden"),
              shouldHideViewerPane && "desk:hidden",
              shouldHideHorizontalViewerPane && "desk:hidden"
            )}
          >
            {/* Inline Composer - shown in viewer pane.
                In Pro/embedded mode the composer is hoisted into its own
                Pro tab (see the effect below), so we never render it inline. */}
            {(showComposer && !isEmbedded && !floatingComposer && !mvInlineReply && !dockedReply) ? composerNode : (
            <>
            {!readerHidden && continueDraftBanner}
            {/* Mobile Conversation View - shown when thread is selected on mobile */}
            {isMobile && !conversationThread && deepLinkPane === 'thread' ? (
              // A linked conversation on a phone, still loading: the shape the
              // page skeleton gave it.
              <div className="flex flex-col h-full bg-background" aria-busy="true">
                <span role="status" className="sr-only">{t('threads.loading')}</span>
                <MailConversationSkeleton />
              </div>
            ) : isMobile && conversationThread ? (
              renderPhoneConversation(emailStore.getState, {
                activeAccountId, activeEmails: usableEmails, archiveActionEnabled, client, conversationBlobSource,
                conversationEmails, conversationInJunk, conversationOpenSeqRef, conversationRole, conversationSpamApplicable,
                conversationThread, disableThreading, handleArchive, handleDelete, handleDeleteConversation,
                handleDeleteConversationMessage, handleMoveConversation,
                handleDiscardDraft, handleDownloadConversationAttachment, handleEditDraft, handleForward,
                handleForwardAsAttachment, handleMarkAsSpam, handleSpamRow, handleUndoSpamRow, handleMobileBack, handleMoveToMailbox,
                handleReply, handleReplyAll, handleReplyWithAttachments, handleSetTag, handleTogglePinned, handleUndoSpam,
                isLoadingConversation, isUnifiedView, mailboxes: viewMailboxes, markAsRead, markReadWithUndo, reloadPhoneConversation,
                reportDraftOpenFailure, selectedMailbox, setConversationEmails, tComposeUx, toastUpdateFailure,
                toggleStarWithUndo, unifiedRole,
              })
            ) : (
              <>
                {renderMailReader(emailStore.getState, {
                  activeAccountId, activeEmails, announceRescheduled, archiveActionEnabled,
                  cancelScheduledForEdit, client, composeAgain, composerNode, currentMailboxName, cursorOnly, deepLinkPane,
                  discardReplyDraft, discardingDraftIds, dockedReply, emptyPaneBesideList: emptyPaneBesideList || selectionListedBelow, fullscreenReading, isFocusedMailLayout,
                  handleArchive, handleCancelScheduledSend, handleCompose, handleDelete, handleDeleteConversation, handleMoveConversation,
                  deleteReaderConversationEmail, moveReaderConversationEmail, tagReaderConversationEmail,
                  handleDownloadAttachment, handleEditAsNew, handleEditDraft, handleEmailSelect, handleForward,
                  handleForwardAsAttachment, handleLoadConversationEmail, handleMarkAsSpam, handleSpamRow, handleUndoSpamRow,
                  handleMarkConversationEmailRead, handleMobileBack, handleMoveToMailbox, handleMvPopOut,
                  handleNavigateNext, handleNavigatePrev, handleQuickReply, handleReply, handleReplyAll, handleReplyWithAttachments,
                  handleSaveQuickReplyDraft, handleSetTag, handleTogglePinned, handleToggleStar,
                  handleUndoSpam, isLoadingEmail, isMobile, isScheduledView, isUnifiedView,
                  leaveAfterUnread: leaveAfterLatestUnread, leaveIfOpen, listQueryTotal, mailboxes: viewMailboxes, markAsRead, moveUnavailableHint, mvConversation,
                  mvConversationLoading, mvInlineReply, mvShell, openEmailCanLeaveFolder, openEmailInWindow,
                  openFailure, paneConversationView, readerConversationView, readerMove, removeFromFolder,
                  reopenAfterUndo, replyDraft, reportDraftOpenFailure, reportEditAsNewFailure,
                  rescheduleScheduledEmail, selectedEmail, selectedEmailIndex,
                  selectedEmailKeys, selectedMailbox, selectedRowEmails, selectionTakesReader,
                  setFullscreenReading, setSelectionPaneHost, t, toastUpdateFailure, undo,
                  unifiedRole,
                })}
              </>
            )}
            {dockedReply && <ReplyDock message={dockMessage}>{composerNode}</ReplyDock>}
            </>
            )}
          </section>
          {previewInArea && (
            <PreviewArea className={isWideMailLayout ? "relative inset-auto col-start-3 row-start-1 min-h-0 min-w-0" : undefined}>
              {renderAttachmentPreview({ previewAttachment, setPreviewAttachment, handlePreviewAttachmentDownload, getPreviewAttachmentContent }, "area")}
            </PreviewArea>
          )}
          </div>

          {/* Bottom Navigation - phones (hidden when embedded) */}
          {isMobile && mobileView !== "viewer" && !isEmbedded && (
            <NavigationRail
              orientation="horizontal"
              onCompose={() => void handleCompose()}
              onManageApps={handleManageApps}
              onInlineApp={handleInlineApp}
              onCloseInlineApp={closeInlineApp}
              activeAppId={inlineApp?.id ?? null}
            />
          )}
        </AppMain>
        {/* Mountain View: Gmail's side panel - calendar, tasks and contacts
            next to the mail, with their icons down the right edge. */}
        {mvShell && !inlineApp && !fullscreenReading && <MvSidePanel />}
        {/* The default layout: plugins' panels beside the mail (the
            side-panel slot), with their buttons in a rail at the right edge.
            Desktop only; Mountain View has them in its side panel. */}
        <div className={isWideMailLayout ? "col-start-4 row-start-1 row-end-[-1] flex min-h-0" : "contents"}>
          {!mvShell && !isMobile && !isEmbedded && !inlineApp && !fullscreenReading && <PluginSidePanel />}
        </div>
        </div>

        {renderMailDialogs(emailStore.getState, {
          activeAccountId, askFallback, client, closeAppsModal, confirmDialogProps, folderNaming, getMailtoProtocolAccounts,
          getPreviewAttachmentContent, handleMoveToMailbox, handlePreviewAttachmentDownload,
          isProtocolAccountSwitching, moveDialogEmail, openMailtoForAccount,
          pendingMailtoAccountChoice, previewAttachment, previewInArea, rescheduleListEmail,
          rescheduleTarget, selectedMailbox, setMoveDialogEmail,
          setPendingMailtoAccountChoice, setPreviewAttachment, setRescheduleTarget, setSharingMailboxId,
          setShowShortcutsModal, sharingMailbox, showAppsModal, showShortcutsModal, t,
        })}
        {floatingComposer && <MvComposeWindow>{composerNode}</MvComposeWindow>}
      </div>
    </DragDropProvider>
    </MailAskProvider>
  );
}
