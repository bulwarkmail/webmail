"use client";

import { useEffect, useLayoutEffect, useState, useRef, useMemo, useCallback, useId } from "react";
import { useLocale, useTranslations } from "next-intl";
import { Sidebar } from "@/components/layout/sidebar";
import { EmailList } from "@/components/email/email-list";
import { MvComposeInline, MvComposeWindow } from "@/components/email/mv-compose-window";
import { usePinnedPerSession } from "@/hooks/use-pinned-per-session";
import { useConfig } from "@/hooks/use-config";
import { productName } from "@/lib/product-name";
import { MessageListTabs, useMessageListPanelProps } from "@/components/email/message-list-tabs";
import dynamic from "next/dynamic";
import type { ComposerDraftData } from "@/components/email/email-composer";
import { ReplyDock } from "@/components/mail/reply-dock";
import { addEcho, isUndoWindow, mergeEchoes, nextSendTime, raiseThreadCount, scheduledShownTotal, sentEcho, settleSent, withoutHeldSend } from "@/lib/held-send";
import { useQuickReplyRestoreStore } from "@/stores/quick-reply-restore-store";
import { planArchiveAfterReply, runArchiveAfterReply, type ArchiveAfterReply } from "@/lib/archive-after-reply";

/** What waits with a send in its Undo window (mail-p2-8). */
type HeldSendExtras = {
  emailId?: string;
  /** Marks the answered message; runs once the message really goes. */
  answer?: () => Promise<void>;
  origin?:
    | { kind: 'quick-reply'; emailId: string; text: string }
    | { kind: 'composer'; state: ComposerDraftData; sourceEmailId?: string };
};

// Neither the viewer (5k+ lines, postal-mime/dompurify) nor the composer (the
// entire TipTap/ProseMirror stack) is needed to paint the mail list, and both
// only ever render after client-side auth resolves — keep them out of the
// route's critical chunk. They are preloaded on idle once the list is up, so
// the first open/compose click doesn't wait on a chunk fetch.
const EmailViewer = dynamic(
  () => import("@/components/email/email-viewer").then((m) => m.EmailViewer),
  { ssr: false }
);
// The rail and the pane handles get new inline handlers on every render of
// this page; these draw again only when something else they get changes.
const StableNavigationRail = withStableHandlers(NavigationRail);
const StableResizeHandle = withStableHandlers(ResizeHandle);
const EmailComposer = dynamic(
  () => import("@/components/email/email-composer").then((m) => m.EmailComposer),
  { ssr: false }
);
// What only opens on request (a phone's conversation, an attachment preview,
// the dialogs below) stays out of the first script too, and is warmed with
// the viewer once the first rows are on screen.
const ThreadConversationView = lazyComponent(
  () => import("@/components/email/thread-conversation-view").then((m) => m.ThreadConversationView),
  // The shape a linked conversation shows while it loads.
  <div className="flex flex-col h-full bg-background" aria-busy="true">
    <MailConversationSkeleton />
  </div>,
);
const FilePreviewModal = lazyComponent(() => import("@/components/files/file-preview-modal").then((m) => m.FilePreviewModal));
const WopiEditor = lazyComponent(() => import("@/components/files/wopi-editor").then((m) => m.WopiEditor));
const SidebarAppsModal = lazyComponent(() => import("@/components/layout/sidebar-apps-modal").then((m) => m.SidebarAppsModal));
const ProtocolAccountPicker = lazyComponent(() => import("@/components/protocol/protocol-account-picker").then((m) => m.ProtocolAccountPicker));
const ScheduleSendDialog = lazyComponent(() => import("@/components/email/schedule-send-dialog").then((m) => m.ScheduleSendDialog));
const MailboxShareDialog = lazyComponent(() => import("@/components/layout/mailbox-share-dialog").then((m) => m.MailboxShareDialog));
import { MobileHeader } from "@/components/layout/mobile-header";
import { ThreadGroup, Email, Mailbox, type CrossView, isUnifiedMailboxId, UNIFIED_MAILBOX_IDS, UNIFIED_ROLE_BY_ID, CROSS_VIEW_BY_ID, CROSS_VIEW_IDS, isCrossViewId } from "@/lib/jmap/types";
import { useAccountStore, waitForConnectedAccount } from "@/stores/account-store";
import { severalLogins, soleLogin } from "@/lib/sole-login";
import { useShallow } from "zustand/react/shallow";
import { usePolicyStore, whenPolicySettled } from "@/stores/policy-store";
import { isArchiveActionEnabled, useArchiveActionEnabled } from "@/lib/archive-gate";
import type { UnifiedAccountClient } from "@/lib/unified-mailbox";
import { connectedAccountsGrew, unifiedEmptySummary } from "@/lib/unified-mailbox";
import { messagePriorityFromHeaders, type MessagePriority } from "@/lib/message-priority";
import { LazyKeyboardShortcutsModal } from "@/components/lazy-keyboard-shortcuts-modal";
import { lazyComponent } from "@/lib/lazy-component";
import { useEmailStore, captureFolder, deleteRequest, hasOldRows, newList, openPlace, mailboxesInView, sourceRowMatcher, annotateScheduledEmails, annotateScheduledEmail, pendingInitialData, buildUnifiedAccountClients, unifiedScopeOptions, invalidateUnifiedMailboxes, captureOpenFolder, type OpenFolder, captureViewToken, ArchiveMailboxNotFoundError, ensureArchiveMailbox, resolveSelectedEmails, resolveUnstampedEmailAccountId, resolveEmailBlobContext, resolveEmailActionContext, emailWriteSource, emailLinkSource, type EmailBlobContext, type EmailWriteSource, emptyFolderMovesToTrash, shouldConfirmBulkDelete, isAggregateListView, removalFolder, canRemoveFromFolder, restoreBatchesFor, restoreBatchesForSelection, TrashMailboxNotFoundError, MessageMovedError, type EmailRestoreBatch, type CrossAccountMoveReceipt, moveFoldersFor, type MoveFolderUnavailableError } from "@/stores/email-store";
import { useMoveFolders, useMoveUnavailableHint } from "@/hooks/use-move-folders";
import { findDraftIdentityIdForLogin, isSameMessage, listRowSource, resolveDraftSource, type DraftSource } from "@/lib/draft-source";
import { discardDraftVersion, draftVersionOf, removeDraftVersion } from "@/lib/draft-version";
import { useRemoveFromFolder } from "@/hooks/use-remove-from-folder";
import { groupSearchScopeFolders, SEARCH_SCOPE_ALL_FOLDERS } from "@/lib/search-scope-folders";
import { toast } from "@/stores/toast-store";
import { fileReplyWithOriginal, fileWithOriginalTargets } from "@/lib/outgoing/file-with-original";
import { currentStoreEpoch } from "@/lib/store-epoch";
import { discardWithUndo } from "@/lib/compose/draft-close-toast";
import { findReplyDraft, threadDrafts } from "@/lib/reply-drafts";
import { cancelFailureToast, partlyRefusedWarning, rescheduleFailureToast, rescheduledToast } from "@/lib/send-failure-message";
import { formatScheduledSendAt } from "@/lib/scheduled-send-label";
import { runUndoSendCountdown, startSendProgress, UNDO_TOAST_SLACK_MS, undoEndsAt } from "@/lib/outgoing/send-progress-toast";
import { formatRejectedRecipients, RescheduleRestoredError } from "@/lib/jmap/client";
import { subscribePushStateChanges } from "@/lib/push-events";
import { createMailPushListener } from "@/lib/mail-push-listener";
import { deleteForGood, keywordRestorePoints, markSelectionReadWithUndo, recordQuietUndo, runBatchEmailAction, setConversationTagsWithUndo, setSelectionStarredWithUndo, toastWithUndo, undoKeywordAction, undoLabels, undoMoveAction } from "@/lib/email-action-toast";
import { batchToastTitle, selectionRowCount } from "@/lib/selection-toast";
import { ShareNotificationToaster } from "@/components/layout/share-notification-toaster";
import { TeamAssignDialogHost } from "@/components/team-mailboxes/team-actions";
import { TeamMentionHost } from "@/components/team-mailboxes/team-mention-host";
import { requestNoteFocus } from "@/components/team-mailboxes/use-team";
import { CalendarEventNotificationToaster } from "@/components/layout/calendar-event-notification-toaster";
import { useAuthStore, redirectToLogin, saveRedirectAfterLogin, canEnterLoginInPlace } from '@/stores/auth-store';
import { useRouter } from '@/i18n/navigation';
import { useSettingsStore } from "@/stores/settings-store";
import { useDrawnMailLayout } from "@/hooks/use-effective-mail-layout";
import { isOfflineNow, useOfflineStore } from "@/lib/offline/state";
import { useConnectionState } from "@/hooks/use-connection-state";
import { StableEmailViewer } from "@/components/mail/stable-email-viewer";
import { useContactStore } from "@/stores/contact-store";
import { useIdentityStore } from "@/stores/identity-store";
import { useUIStore, sidebarFolded, listPaneCssSize, SIDEBAR_MIN, SIDEBAR_MAX, EMAIL_LIST_MIN, EMAIL_LIST_MAX, EMAIL_LIST_HEIGHT_MIN, EMAIL_LIST_HEIGHT_MAX, READING_PANE_MIN_WIDTH, READING_PANE_MIN_HEIGHT, COMPOSER_PANE_MIN_HEIGHT } from "@/stores/ui-store";
import { atLeast, PHONE_BELOW, useDeviceDetection } from "@/hooks/use-media-query";
import { useEdgeDrawer } from "@/hooks/use-edge-drawer";
import { DrawerScrim } from "@/components/layout/edge-drawer";
import { usePaneSize } from "@/hooks/use-pane-size";
import { useIsFocusedProTab, usePaneId } from "@/hooks/use-pane-context";
import { useKeyboardShortcuts, type GoToMailboxTarget } from "@/hooks/use-keyboard-shortcuts";
import { guardOfflineMailChanges } from "@/lib/offline-key-guard";
import { useDesktopCommands } from "@/lib/desktop/commands";
import { useDesktopPrefs } from "@/lib/desktop/preferences";
import { hasDesktopWindows, popoutsAvailable } from "@/lib/popout/support";
import { doubleClickOpensWindow } from "@/lib/popout/double-click";
import { getDesktopBridge } from "@/lib/desktop/bridge";
import { composerDataForEditAsNew, composerDataFromDraft, withReplyAllRecipients } from "@/lib/draft-composer-data";
import { ownReplyAddresses } from "@/lib/reply-recipients";
import { useUndoShortcut } from "@/hooks/use-undo-shortcut";
import { archiveInboxTarget } from "@/lib/archive-inbox";
import { confirmMailRemoval } from "@/lib/mail-removal-confirm";
import { findNextUnreadIndex } from "@/lib/next-unread-email";
import { useRefreshGesture } from "@/hooks/use-refresh-gesture";
import { useListConfirmDialog } from "@/hooks/use-list-confirm-dialog";
import { usePromptDialog } from "@/hooks/use-prompt-dialog";
import { useBrowserNavigation, type NavSnapshot } from "@/hooks/use-browser-navigation";
import { debug } from "@/lib/debug";
import { useNewMailAlerts } from "@/hooks/use-new-mail-alerts";
import { useMailStatusAnnouncements } from "@/hooks/use-mail-status-announcements";
import { cn, formatDateTime, generateUUID, getMailboxPath } from "@/lib/utils";
import { localizeMailboxName } from "@/lib/mailbox-label";
import { KEYWORD_PREFIX, KEYWORD_PREFIX_LEGACY, conversationInList, emailKeyFor, getThreadTagIds, groupEmailsByThread, threadKeyFor } from "@/lib/thread-utils";
import { shownListEmails, stepListEmail } from "@/lib/list-step";
import { listBesideReader, returnToListAfterAction } from "@/lib/return-to-list";
import { refreshRepliedThread } from "@/lib/replied-thread";
import { refreshMailView } from "@/lib/manual-mail-refresh";
import {
  ErrorBoundary,
  SidebarErrorFallback,
  EmailListErrorFallback,
  EmailViewerErrorFallback,
  ComposerErrorFallback,
} from "@/components/error";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { MailFolderMenu, MailFolderMenuItems } from "@/components/email/mail-list-menus";
import { emptyFolderPrompt } from "@/lib/empty-folder-text";
import { ContextMenuItem } from "@/components/ui/context-menu";
import { PromptDialog } from "@/components/ui/prompt-dialog";
import { DragDropProvider } from "@/contexts/drag-drop-context";
import { jmapErrorType } from "@/lib/jmap/jmap-error";
import { isFilterEmpty, isPluginMessageList, activeFilterCount, DEFAULT_SEARCH_FILTERS, type SavedSearch } from "@/lib/jmap/search-utils";
import { SearchBox, type ContactSearchField } from "@/components/search/search-box";
import { FilterPanelHost } from "@/components/search/filter-panel-host";
import { SearchFilterPanel, SELECT_CLASS } from "@/components/search/search-filter-panel";
import type { ContactSuggestion } from "@/lib/search-suggestions";
import type { Attachment, SendEmailResult, UnifiedMailboxRole } from "@/lib/jmap/types";
import type { IJMAPClient } from "@/lib/jmap/client-interface";
import { peekListAttachments, requestListAttachments, type ListAttachmentSource, type LoadListAttachments } from "@/lib/list-attachments";
import { useSearchHistoryStore } from "@/stores/search-history-store";
import { WelcomeBanner } from "@/components/ui/welcome-banner";
import { FirstStartNoticeBar } from "@/components/ui/first-start-notice";
import { NavigationRail } from "@/components/layout/navigation-rail";
import { FloatingComposeButton } from "@/components/mail/floating-compose-button";
import { AppMain } from "@/components/layout/app-landmarks";
import { MvTopBar } from "@/components/layout/mv-top-bar";
import { PluginActions } from "@/components/plugins/plugin-actions";
import { useAppCommands } from "@/lib/app-commands";
import { useMailSearchRequests } from "@/lib/mail-search-request";
import { MvSearchForm } from "@/components/search/mv-search-form";
import { MvSidePanel } from "@/components/layout/mv-side-panel";
import { PluginSidePanel } from "@/components/plugins/plugin-side-panels";
import { MvListToolbar } from "@/components/email/mv-list-toolbar";
import { InlineAppView } from "@/components/layout/inline-app-view";
import { getDraftComposerBody } from '@/lib/email-body-selection';
import { useSidebarApps } from "@/hooks/use-sidebar-apps";
import { useIdentitySync } from "@/hooks/use-identity-sync";
import { useIsEmbedded } from "@/hooks/use-is-embedded";
import { takeHandedOffComposeDraft, useProTabStore } from "@/stores/pro-tab-store";
import { useProMultiAccountMailboxes } from "@/hooks/use-pro-multi-account-mailboxes";
import { useWopiStatus, canWopiOpen } from "@/hooks/use-wopi-status";
import { isFilePreviewable } from "@/lib/file-preview";
import { prepareQuickReply, type QuickReplyQuestion } from "@/lib/outgoing/quick-reply";
import { undoDelayUntil } from "@/lib/outgoing/undo-delay";
import { composerSendOptions } from "@/lib/outgoing/composer-send-options";
import { isPhishingMarked } from "@/lib/phishing-links";
import { phishingMarkedNow } from "@/hooks/use-phishing-report";
import { automaticLabel, classifyOutgoing, labelSourceHeaders, reopenedLabelChoice } from "@/lib/outgoing/classification";
import { loadEnglishMessages } from "@/i18n/english-catalog";
import type { PlaceholderWords } from "@/lib/placeholder-check";
import { computeReplyThreadingHeaders } from "@/lib/email-threading";
import { openMailImport } from "@/stores/mail-transfer-store";
import { deliveryAddresses, resolveComposeAccountEmail } from "@/lib/reply-identity";
import { useProMultiAccountIdentities } from "@/hooks/use-pro-multi-account-identities";
import { Filter, X, Mail, MailOpen, PenSquare, CheckSquare, Square, AlertTriangle, ArrowLeft, RefreshCw, Reply, ReplyAll, Forward, Archive, Trash2, FolderInput, ShieldAlert, ShieldCheck, Folder, Upload, Star } from "@/components/icons";
import { useRegisterCommands } from "@/lib/command-registry";
import { MoveToDialog, MoveToDialogHost, useMoveDialogStore } from "@/components/email/move-to-dialog";
import { useDesktopWindowName } from "@/lib/desktop/window-name";
import { SearchResultCount } from "@/components/email/search-result-count";
import { ResizeHandle } from "@/components/layout/resize-handle";
import { withStableHandlers } from "@/components/ui/with-stable-handlers";
import { Button } from "@/components/ui/button";
import { ToolbarButton, ToolbarSearchAction } from "@/components/ui/toolbar";
import { useDocumentTitle } from "@/hooks/use-document-title";
import { useTitleBadgeCount } from "@/hooks/use-title-badge";
import { mailTitleContext, mailboxTitleLine } from "@/lib/tab-title";
import { useOtherAccountsUnread } from "@/hooks/use-all-inboxes-unread";
import { usePluginStore } from "@/stores/plugin-store";
import { AppTopBannerSlot } from "@/components/plugins/app-top-banner-slot";
import { canDownload, canExport } from "@/lib/device-policy";
import { useSaveEmails } from "@/hooks/use-message-file-actions";
import { consumePendingMailto, mailLinkAccountId, subscribeToPendingMailto } from "@/lib/protocol-handlers/session";
import { setNotificationReplyOpener } from "@/lib/pwa-notify/page-actions";
import { setMailLinkOpener } from "@/lib/desktop/mail-links";
import { requestTabReply } from "@/lib/pwa-notify/tab-reply";
import { consumePendingReplyText } from "@/lib/pwa-notify/worker-state";
import { pendingHandoffs, subscribeHandoff, takeHandoff, type Handoff } from "@/lib/launch-handoff";
import { INTERNAL_MAILTO_EVENT, type ParsedMailto } from "@/lib/protocol-handlers/mailto";
import { PLUGIN_REPLY_EVENT, type PluginReplyRequest } from "@/lib/plugin-sandbox/host-api-compose";
import { onOpenEmail, type OpenEmailHandler, type OpenEmailOutcome } from "@/lib/plugin-sandbox/open-email";
import { mailtoComposerDraft } from "./mailto-draft";
import { useOpenEmailInWindow, usePopoutsAvailable } from "@/hooks/use-popouts-available";
import { openComposerWindow } from "@/lib/popout/open";
import { openComposerInWindow } from "@/lib/popout/compose-in-window";
import { keepRescuedDraft, onRescuedDraft, takeRescuedDraft } from "@/lib/popout/rescued-drafts";
import { answerWhenComposerOpens, onReturnedComposer, takeReturnedComposer } from "@/lib/popout/return-to-main";
import { getQuoteBodies } from "@/lib/email-composer-utils";
import { emailHooks } from "@/lib/plugin-hooks";
import { afterRequestDispatch } from "@/lib/after-request-dispatch";
import { useStableHandlers } from "@/hooks/use-stable-handlers";
// Resets that run on every open, folder switch and search (cursorOnly, openFailure, the
// conversation and reply draft) used to draw the whole page once more for nothing.
import { useQuietState } from "@/hooks/use-quiet-state";
import { prefetchEmailContent, requestEmailContent } from "@/lib/email-prefetch";
import { createMailboxWithHooks } from "@/lib/plugin-mail-hooks";
import { emailToReadView } from "@/lib/plugin-projection";
import { emitThreadExpand } from "@/lib/plugin-thread-expand";
import { announceSent, cancelAnnouncedSend, releaseAnnouncedSend } from "@/lib/plugin-after-send";
import { composeOptionsFor, runBeforeCompose, type ComposePrefill, type ComposerOpenMode } from "@/lib/plugin-compose-gate";
import { formatMailto } from "@/lib/protocol-handlers/mailto";
import { buildQuoteHeader } from "@/lib/quote-header";
import { buildComposeTabTitle, buildReplySubject } from "@/lib/subject-prefix";
import { buildForwardAsAttachmentPayload, buildBatchForwardAsAttachmentPayload } from "@/lib/forward-as-attachment";
import { getEffectiveLocale } from '@/i18n/detect-locale';
import {
  SCHEDULED_MAILBOX_ID,
  parseScheduledMailboxId,
  appPath,
  buildMailPath,
  isFolderLinkOpen,
  parseMailPath,
  resolveFolderRef,
  type MailDeepLink,
} from "@/lib/deep-links";
import { consumePendingDeepLinkEntry, subscribePendingDeepLink } from "@/lib/deep-link-handoff";
import { useProInterfaceActive } from "@/components/pro/pro-interface-redirect";
import type { QuoteHeader } from "@/lib/plugin-types";
import { initialLinkSearch, useLiteLinkSegments } from "@/hooks/use-lite-link-segments";
import { useMinimisedComposerFlush } from "@/hooks/use-minimised-composer-flush";
import { useSharedSentRecipients } from "@/hooks/use-shared-sent-recipients";
import { quickReplyEnvelope, saveQuickReplyDraft } from "@/lib/outgoing/quick-reply-envelope";
import { MailConversationSkeleton, MailSkeleton } from "@/components/boot-skeleton/mail-skeleton";
import { useSkeletonLabels } from "@/components/boot-skeleton/use-skeleton-labels";

export interface MailAppProps {
  /**
   * Path segments after `/mail` (`['message', '<id>']`). Applied once, after
   * the JMAP session is up; see the deep-link effect below.
   */
  linkSegments?: string[];
}


/**
 * The folder list once it has been reloaded after an account switch. Until
 * then the store holds the previous mailbox's folders, or none, and resolving
 * a folder link against them reports a folder that is merely not loaded yet
 * as gone - or, worse, finds the previous mailbox's folder of that name.
 */
function freshMailboxes(previous: Mailbox[], timeoutMs = 10_000): Promise<Mailbox[]> {
  const ready = (mailboxes: Mailbox[]) => mailboxes !== previous && mailboxes.length > 0;
  const now = useEmailStore.getState().mailboxes;
  if (ready(now)) return Promise.resolve(now);
  return new Promise((resolve) => {
    const finish = (mailboxes: Mailbox[]) => {
      clearTimeout(timer);
      unsubscribe();
      resolve(mailboxes);
    };
    const timer = setTimeout(() => finish(useEmailStore.getState().mailboxes), timeoutMs);
    const unsubscribe = useEmailStore.subscribe((state) => {
      if (ready(state.mailboxes)) finish(state.mailboxes);
    });
  });
}

/**
 * How long opening a Mountain View message waits for its conversation once the
 * message itself has loaded, before showing it with a placeholder. (#1223)
 */
const MV_CONVERSATION_WAIT_MS = 800;
const NO_EMAILS: Email[] = [];

/** Plugin buttons in the top bar are not about any one item. */
const TOP_BAR_CONTEXT: Record<string, unknown> = {};

/** The unified views list every login's mail, so a background login's push reaches the list (#1350). */
const UNIFIED_LIST_PUSH = {
  isUnifiedView: () => useEmailStore.getState().isUnifiedView,
  refreshList: () => {
    const active = useAuthStore.getState().client;
    return active ? useEmailStore.getState().refreshCurrentMailbox(active) : undefined;
  },
};

/** A draft from outside: a mailto:, or a share with files. ParsedMailto stays JSON, for sessionStorage. */
type DraftRequest = ParsedMailto & { initialFiles?: File[]; unedited?: boolean };

/** No network, or this login's mail server can't be reached. */
function offlineNow(client: { getServerUrl?: () => string }): boolean {
  return (typeof navigator !== 'undefined' && navigator.onLine === false) || isOfflineNow(client.getServerUrl?.());
}

/**
 * The client of `login`, never another login's: ids name other messages and
 * folders there. Undefined while that login has none.
 */
function loginClientOf(login: string): IJMAPClient | undefined {
  const auth = useAuthStore.getState();
  return auth.getClientForAccount(login) ?? (login === auth.activeAccountId ? auth.client ?? undefined : undefined);
}

/**
 * The login a message in the reader is read and written through: its stamp,
 * else the login whose folder is browsed. Null when no login is named.
 */
function readerLoginOf(email: Pick<Email, 'sourceClientAccountId'> | null | undefined): string | null {
  return email?.sourceClientAccountId ?? useEmailStore.getState().viewingAccountId ?? useAuthStore.getState().activeAccountId ?? null;
}

/**
 * Whether the reader can show `email` as `login`'s message: it still reads
 * as that login's, and that login still has its client. A login that went
 * away takes its messages with it, since through any other login their ids
 * name other messages.
 */
function stillLoginsMessage(email: Pick<Email, 'sourceClientAccountId'> | null | undefined, login: string | null): boolean {
  if (readerLoginOf(email) !== login) return false;
  return login ? !!loginClientOf(login) : !!useAuthStore.getState().client;
}

export function MailApp({ linkSegments: routeSegments }: MailAppProps = {}) {
  // Static Lite build: the route params are empty, read the link from the URL.
  const linkSegments = useLiteLinkSegments('mail', routeSegments);
  const t = useTranslations();
  const tSaved = useTranslations("saved_searches");
  const locale = useLocale();
  // First-start notices wait until the welcome tips are closed: one thing at a time.
  // The page skeleton the gates below draw: the same one the server sent.
  const skeletonLabels = useSkeletonLabels();
  const tNotifications = useTranslations('notifications');
  // The toasts' Undo after a delete to Trash, archive, move or spam report.
  const undo = undoLabels(tNotifications);
  // "Confirm before deleting / archiving" (lib/mail-removal-confirm).
  const tRemove = useTranslations('email_list.confirm_remove');
  const tCommon = useTranslations('common');
  const tComposeUx = useTranslations('compose_ux');
  const tComposeWords = useTranslations('compose_words');
  const appName = productName(useConfig().appName);
  const tQuote = useTranslations('quote_header');
  const tComposer = useTranslations('email_composer');
  const tViewer = useTranslations('email_viewer');
  // The list is the category tabs' panel while the tabs are shown.
  const messageListPanelId = useId();
  const messageListPanelProps = useMessageListPanelProps(messageListPanelId);
  const mailLayout = useDrawnMailLayout();
  const interfaceLayout = useSettingsStore((state) => state.interfaceLayout);
  const replyUnderMessage = useSettingsStore((state) => state.replyUnderMessage);
  // Phones present search full-screen from the header field rather than
  // giving it a permanent second bar under the header.
  const [mobileSearchOpen, setMobileSearchOpen] = useQuietState(false);
  const [showComposer, setShowComposer] = useState(false);
  const [composerMode, setComposerMode] = useState<'compose' | 'reply' | 'replyAll' | 'forward'>('compose');
  const [composerDraftText, setComposerDraftText] = useState("");
  // A notification's Reply, waiting for its message to be the open one.
  const [pendingNotificationReply, setPendingNotificationReply] = useState<{ login: string | null; emailId: string; text: string } | null>(null);
  const [pendingDraft, setPendingDraft] = useState<ComposerDraftData | null>(null);
  const [composerSessionId, setComposerSessionId] = useState(0);
  // Mountain View draws the composer in a window, a card or the reading pane
  // depending on the width, and React mounts it anew in each. The composer hands
  // its edits over as it unmounts, too late for the one already mounting there,
  // so that one is mounted once more with them.
  const [composerRemount, setComposerRemount] = useState(0);
  // A draft carried over from a Pro compose tab answers the message that tab was
  // opened from, whatever is selected here. Holds for the session it arrived in.
  const [handedOffSource, setHandedOffSource] = useState<{ session: number; emailId?: string; source?: EmailWriteSource } | null>(null);
  const composerSessionRef = useRef(composerSessionId);
  composerSessionRef.current = composerSessionId;
  const composerRemountRef = useRef(composerRemount);
  composerRemountRef.current = composerRemount;
  const composerHostRef = useRef('pane');
  // The compose session docked under its message (dockedReply).
  const [dockedSession, setDockedSession] = useState<number | null>(null);
  // The reply session opened in the pane with Replies under the message off.
  const [paneSession, setPaneSession] = useState<number | null>(null);
  // A reply draft opened again from its message (compose-p2-6): it docks too.
  const [resumedReplySession, setResumedReplySession] = useState<number | null>(null);
  const showComposerRef = useRef(showComposer);
  showComposerRef.current = showComposer;
  // "Always write messages in a new window": the next composer opens here all the same
  // (it came back from its window, or opens to save before a sign-out), and the session
  // of the one that does.
  const composerStaysHereRef = useRef(false);
  const composerHereSessionRef = useRef<number | null>(null);
  // Fields a plugin filled in through onBeforeCompose for the composer about
  // to open. Dropped once the composer hands its own state back, so a
  // remount restores what the user wrote instead.
  const [composerPrefill, setComposerPrefill] = useState<ComposePrefill | null>(null);
  // Plugin-resolved quote header for the next reply/forward composer open.
  // Cleared on close so a subsequent "compose new" doesn't reuse stale state.
  const [composerQuoteHeader, setComposerQuoteHeader] = useState<QuoteHeader | null>(null);
  const suppressComposerStateSaveSessionRef = useRef<number | null>(null);
  // The inline composer publishes its dirty-aware close here (the Pro tab bar
  // already uses the same seam), so entry points that replace the session can
  // ask before discarding unsaved text.
  const composerRequestCloseRef = useRef<((afterClose?: () => void) => void) | null>(null);
  // One composer at a time (compose-p2-2). Whatever opens a composer closes
  // the one on screen first, the way its X does: it saves and says "Draft
  // saved" with Discard, then the new one opens. When that save fails the old
  // composer stays with its question, and this never settles: nothing opens.
  const closeOpenComposer = useCallback(() => new Promise<void>((resolve) => {
    const requestClose = composerRequestCloseRef.current;
    if (showComposerRef.current && requestClose) requestClose(resolve);
    else resolve();
  }), []);
  const { dialogProps: confirmDialogProps, confirm: confirmDialog } = useListConfirmDialog();
  const { dialogProps: promptDialogProps, prompt: promptDialog } = usePromptDialog();
  const { showAppsModal, inlineApp, handleManageApps, handleInlineApp, closeInlineApp, closeAppsModal } = useSidebarApps();
  const [initialCheckDone, setInitialCheckDone] = useState(() => useAuthStore.getState().isAuthenticated && !!useAuthStore.getState().client);
  const [showShortcutsModal, setShowShortcutsModal] = useState(false);
  // A message that couldn't be fetched: the reader says so, with Retry (mail-p2-7).
  const [openFailure, setOpenFailure] = useQuietState<{ target: { id: string } & Partial<Pick<Email, 'sourceClientAccountId' | 'sourceAccountId'>>; offline: boolean } | null>(null);
  const tP2Desk = useTranslations('mail_p2_desk');
  // The message the palette's "Move to…" was picked for.
  const [moveDialogEmail, setMoveDialogEmail] = useState<Email | null>(null);
  // The empty reading pane's slot for a selection; the list draws into it (mail-10).
  const [selectionPaneHost, setSelectionPaneHost] = useState<HTMLDivElement | null>(null);
  // The scheduled message Reschedule was picked for in the list's menu.
  const [rescheduleTarget, setRescheduleTarget] = useState<Email | null>(null);
  // Column resize state (disable transitions during drag)
  const [isResizing, setIsResizing] = useState(false);
  const dragStartWidth = useRef(0);
  const listPaneRef = useRef<HTMLElement>(null);
  // Mobile conversation view state
  const [conversationBlobSource, setConversationBlobSource] = useState<EmailBlobContext | undefined>();
  const conversationOpenSeqRef = useRef(0);
  const [conversationThread, setConversationThread] = useState<ThreadGroup | null>(null);
  // Mountain View writes replies in place under the conversation until the
  // user pops one out into the docked window.
  const [mvReplyPoppedOut, setMvReplyPoppedOut] = useState(false);
  useEffect(() => {
    if (!showComposer) setMvReplyPoppedOut(false);
  }, [showComposer]);
  const handleMvPopOut = useCallback(() => setMvReplyPoppedOut(true), []);
  // Mountain View: the open message's whole conversation, light properties only.
  const [mvConversationResult, setMvConversationResult] = useQuietState<{
    emails: Email[]; source: EmailBlobContext; threadId: string;
  } | null>(null);
  // The thread whose conversation is being fetched, so the viewer waits for it
  // instead of showing the message alone first. (#1223)
  const [mvConversationLoading, setMvConversationLoading] = useQuietState<string | null>(null);
  const mvConversationLoadRef = useRef<{
    client: NonNullable<EmailBlobContext['client']>; accountId?: string;
    threadId: string; emailId: string; startedAt: number; promise: Promise<Email[] | null>;
  } | null>(null);
  const mvConversationOpenSeqRef = useRef(0);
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
  const [replyDraft, setReplyDraft] = useQuietState<{ emailId: string; draft: Email; source: DraftSource } | null>(null);
  const [replyDraftScan, setReplyDraftScan] = useState<{ emailId: string; n: number } | null>(null);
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
  const conversationDraftsRef = useRef<{ threadId: string; emailId: string; drafts: Email[] } | null>(null);
  const [conversationEmails, setConversationEmails] = useState<Email[]>([]);
  const [isLoadingConversation, setIsLoadingConversation] = useState(false);
  // Its messages belong to the folder it was opened in: another one opened, or
  // a single message, takes its place. What it still asks for comes too late.
  const conversationFolderRef = useRef<OpenFolder | null>(null);
  const closePhoneConversation = useCallback(() => {
    ++conversationOpenSeqRef.current;
    setConversationBlobSource(undefined);
    setConversationThread(null);
    setConversationEmails([]);
    setIsLoadingConversation(false);
  }, []);
  const [rateLimitSecondsLeft, setRateLimitSecondsLeft] = useState<number | null>(null);
  // linksOff: the attachment of a message reported as phishing.
  const [previewAttachment, setPreviewAttachment] = useState<{ blobId: string; name: string; type?: string; accountId?: string; client: NonNullable<typeof client>; linksOff?: boolean; policyAccount?: string | null } | null>(null);
  // Office attachments open read-only in the configured WOPI editor (#1047).
  const [officeAttachment, setOfficeAttachment] = useState<{ blobId: string; name: string; type?: string; size?: number; accountId: string; slot: number | null } | null>(null);
  const wopiStatus = useWopiStatus(true);
  const [pendingMailtoAccountChoice, setPendingMailtoAccountChoice] = useState<DraftRequest | null>(null);
  // Files from a share or a launch, for the next composer. It attaches an
  // array once, so a stale one does nothing.
  const [composerInitialFiles, setComposerInitialFiles] = useState<File[] | null>(null);
  const [isProtocolAccountSwitching, setIsProtocolAccountSwitching] = useState(false);
  const markAsReadTimeoutRef = useRef<NodeJS.Timeout | null>(null);
  const lastUndoToastSubmissionRef = useRef<string | null>(null);
  const initialMailLoadClientRef = useRef<object | null>(null);
  // Whether the bootstrap fetch for the default mailbox has landed. Deep links
  // wait for it so their folder switch isn't overwritten (#733).
  const [initialMailLoadDone, setInitialMailLoadDone] = useState(false);
  // Counts opens, so a slow fetch can tell it was overtaken (handleEmailSelect).
  const emailOpenSeqRef = useRef(0);
  const { isAuthenticated, client, logout, checkAuth, switchAccount, activeAccountId, isLoading: authLoading, connectionLost, isRateLimited, rateLimitUntil } = useAuthStore(useShallow((state) => ({
    isAuthenticated: state.isAuthenticated,
    client: state.client,
    logout: state.logout,
    checkAuth: state.checkAuth,
    switchAccount: state.switchAccount,
    activeAccountId: state.activeAccountId,
    isLoading: state.isLoading,
    connectionLost: state.connectionLost,
    isRateLimited: state.isRateLimited,
    rateLimitUntil: state.rateLimitUntil,
  })));
  const { identities } = useIdentityStore(useShallow((state) => ({ identities: state.identities })));
  const multiAccountIdentities = useProMultiAccountIdentities();
  useIdentitySync();
  const trustedSendersAddressBook = useSettingsStore((state) => state.trustedSendersAddressBook);
  const sendDelaySeconds = useSettingsStore((state) => state.sendDelaySeconds);
  const { loadTrustedSendersBook, trustedSendersLoaded, loadRecentRecipients } = useContactStore(useShallow((state) => ({ loadTrustedSendersBook: state.loadTrustedSendersBook, trustedSendersLoaded: state.trustedSendersLoaded, loadRecentRecipients: state.loadRecentRecipients })));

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

  // Window, selection and navigation events for plugins are fired app-wide
  // by components/providers/plugin-app-events.tsx.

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
  const composePlacement = useSettingsStore((state) => state.composePlacement);
  // Mountain View reads a thread as one conversation in the viewer, on the
  // phone as on the desktop, so both show the same order and details. (#1224)
  const mvConversationView = mvShell || mvMobile;
  // Pane hosting (Pro shell). When this app renders inside a Pro pane, the
  // pane publishes its width and id; `isMobile` above is then pane-based,
  // and layout that would use viewport-fixed positioning must scope itself
  // to the pane instead (`paneMobile` below).
  const paneWidth = usePaneSize();
  const proPaneId = usePaneId();
  const isPaneScoped = paneWidth !== null;
  const paneMobile = isPaneScoped && isMobile;
  // Persisted column widths are viewport-sized; inside a (possibly split)
  // pane they must never exceed the pane, or the layout stays "squeezed"
  // after a split closes and reopens at a different size.
  const clampEmailListWidth = (width: number) =>
    paneWidth !== null ? Math.min(width, Math.max(220, Math.floor(paneWidth * 0.55))) : width;
  const { activeView, sidebarOpen, setSidebarOpen, setActiveView, sidebarWidth, emailListWidth, emailListHeight, setSidebarWidth, setEmailListWidth, setEmailListHeight, persistColumnWidths, sidebarCollapsed, resetSidebarWidth, resetEmailListWidth, resetEmailListHeight } = useUIStore(useShallow((state) => ({
    activeView: state.activeView,
    sidebarOpen: state.sidebarOpen,
    setSidebarOpen: state.setSidebarOpen,
    setActiveView: state.setActiveView,
    sidebarWidth: state.sidebarWidth,
    emailListWidth: state.emailListWidth,
    emailListHeight: state.emailListHeight,
    setSidebarWidth: state.setSidebarWidth,
    setEmailListWidth: state.setEmailListWidth,
    setEmailListHeight: state.setEmailListHeight,
    persistColumnWidths: state.persistColumnWidths,
    // On a compact desktop the folders show as icons until opened.
    sidebarCollapsed: sidebarFolded(state, isCompact),
    resetSidebarWidth: state.resetSidebarWidth,
    resetEmailListWidth: state.resetEmailListWidth,
    resetEmailListHeight: state.resetEmailListHeight,
  })));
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
    const hasContent = showComposer || (!!useEmailStore.getState().selectedEmail && !cursorOnly);
    const view = useUIStore.getState().activeView;
    if (view === "viewer" && !hasContent) setActiveView("list");
    else if (view === "list" && hasContent && narrowed) setActiveView("viewer");
    // Only when the device class changes; opening and closing set the view themselves.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isMobile, setActiveView]);
  // The conversation closes too when the folder changes some other way: a jump
  // in the history, a switch of logins. The list shows then, unless there is
  // something else to read.
  useEffect(() => {
    if (!conversationThread || conversationFolderRef.current?.stillOpen()) return;
    closePhoneConversation();
    if (isMobile && !showComposer && !useEmailStore.getState().selectedEmail) setActiveView("list");
  });
  const {
    emails,
    mailboxes,
    selectedEmail,
    selectedMailbox,
    quota,
    isPushConnected,
    selectEmail,
    selectMailbox,
    selectedEmailKeys,
    selectAllEmails,
    clearSelection,
    toggleEmailSelection,
    fetchMailboxes,
    fetchEmails,
    fetchQuota,
    sendEmail,
    deleteEmail,
    markAsRead,
    toggleStar,
    patchEmailKeywords,
    moveToMailboxCrossAware,
    moveThreadToMailbox,
    searchEmails,
    searchQuery,
    setSearchQuery,
    isLoading,
    isLoadingEmail,
    setLoadingEmail,
    beginOpenEmail,
    finishOpenEmail,
    abandonOpenEmail,
    handleStateChange,
    markAsSpam,
    undoSpam,
    searchFilters,
    searchMailboxId,
    isAdvancedSearchOpen,
    setSearchFilters,
    setSearchMailboxId,
    clearSearchFilters,
    toggleAdvancedSearch,
    advancedSearch,
    selectedKeyword,
    selectKeyword,
    hasMoreEmails,
    fetchTagCounts,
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
    cancelScheduledEmailForEdit,
    rescheduleScheduledEmail,
    refreshScheduledMetadata,
    cancelUndoSend,
    clearPendingUndoSend,
    pendingUndoSend,
    fetchUnifiedEmails: fetchUnifiedEmailsAction,
    fetchCrossView: fetchCrossViewAction,
    refreshUnifiedCounts,
    refreshCrossCounts,
    crossUnreadCount,
    exitUnifiedView,
    emptyMailbox,
    emptyUnifiedMailbox,
    markMailboxAsRead,
    createMailbox,
    renameMailbox,
    deleteMailbox,
    batchDelete,
    batchArchive,
    batchMarkAsSpam,
    batchUndoSpam,
    accountMailboxes,
    accountSharedMailboxes,
    viewingAccountId,
    selectAccountMailbox,
    setViewingAccount,
    refreshCurrentMailbox,
  } = useEmailStore(useShallow((state) => ({
    emails: state.emails,
    mailboxes: state.mailboxes,
    selectedEmail: state.selectedEmail,
    selectedMailbox: state.selectedMailbox,
    quota: state.quota,
    isPushConnected: state.isPushConnected,
    selectEmail: state.selectEmail,
    selectMailbox: state.selectMailbox,
    selectedEmailKeys: state.selectedEmailKeys,
    selectAllEmails: state.selectAllEmails,
    clearSelection: state.clearSelection,
    toggleEmailSelection: state.toggleEmailSelection,
    fetchMailboxes: state.fetchMailboxes,
    fetchEmails: state.fetchEmails,
    fetchQuota: state.fetchQuota,
    sendEmail: state.sendEmail,
    deleteEmail: state.deleteEmail,
    markAsRead: state.markAsRead,
    toggleStar: state.toggleStar,
    patchEmailKeywords: state.patchEmailKeywords,
    moveToMailboxCrossAware: state.moveToMailboxCrossAware,
    moveThreadToMailbox: state.moveThreadToMailbox,
    searchEmails: state.searchEmails,
    searchQuery: state.searchQuery,
    setSearchQuery: state.setSearchQuery,
    isLoading: state.isLoading,
    isLoadingEmail: state.isLoadingEmail,
    setLoadingEmail: state.setLoadingEmail,
    beginOpenEmail: state.beginOpenEmail,
    finishOpenEmail: state.finishOpenEmail,
    abandonOpenEmail: state.abandonOpenEmail,
    handleStateChange: state.handleStateChange,
    markAsSpam: state.markAsSpam,
    undoSpam: state.undoSpam,
    searchFilters: state.searchFilters,
    searchMailboxId: state.searchMailboxId,
    isAdvancedSearchOpen: state.isAdvancedSearchOpen,
    setSearchFilters: state.setSearchFilters,
    setSearchMailboxId: state.setSearchMailboxId,
    clearSearchFilters: state.clearSearchFilters,
    toggleAdvancedSearch: state.toggleAdvancedSearch,
    advancedSearch: state.advancedSearch,
    selectedKeyword: state.selectedKeyword,
    selectKeyword: state.selectKeyword,
    hasMoreEmails: state.hasMoreEmails,
    fetchTagCounts: state.fetchTagCounts,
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
    cancelScheduledEmailForEdit: state.cancelScheduledEmailForEdit,
    rescheduleScheduledEmail: state.rescheduleScheduledEmail,
    refreshScheduledMetadata: state.refreshScheduledMetadata,
    cancelUndoSend: state.cancelUndoSend,
    clearPendingUndoSend: state.clearPendingUndoSend,
    pendingUndoSend: state.pendingUndoSend,
    fetchUnifiedEmails: state.fetchUnifiedEmails,
    fetchCrossView: state.fetchCrossView,
    refreshUnifiedCounts: state.refreshUnifiedCounts,
    refreshCrossCounts: state.refreshCrossCounts,
    crossUnreadCount: state.crossUnreadCount,
    exitUnifiedView: state.exitUnifiedView,
    emptyMailbox: state.emptyMailbox,
    emptyUnifiedMailbox: state.emptyUnifiedMailbox,
    markMailboxAsRead: state.markMailboxAsRead,
    createMailbox: state.createMailbox,
    renameMailbox: state.renameMailbox,
    deleteMailbox: state.deleteMailbox,
    batchDelete: state.batchDelete,
    batchArchive: state.batchArchive,
    batchMarkAsSpam: state.batchMarkAsSpam,
    batchUndoSpam: state.batchUndoSpam,
    accountMailboxes: state.accountMailboxes,
    accountSharedMailboxes: state.accountSharedMailboxes,
    viewingAccountId: state.viewingAccountId,
    selectAccountMailbox: state.selectAccountMailbox,
    setViewingAccount: state.setViewingAccount,
    refreshCurrentMailbox: state.refreshCurrentMailbox,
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
  const savedSearches = useSettingsStore((state) => activeAccountId ? state.savedSearches?.[activeAccountId] : undefined);
  const [openedSavedSearch, setOpenedSavedSearch] = useState<{ id: string; accountId: string; viewToken: number } | null>(null);
  const isOpenedSavedSearchView = useEmailStore((state) =>
    openedSavedSearch !== null && state.viewToken === openedSavedSearch.viewToken);
  const savedSearchHelpId = useId();
  // "Move to" for the open message offers the folders of the login it is in
  // (moveFoldersFor); none, with the reason, while those can't be had.
  const readerMove = useMoveFolders(useMemo(() => (selectedEmail ? [selectedEmail] : []), [selectedEmail]));
  const moveUnavailableHint = useMoveUnavailableHint();
  // Move to… (the palette, the Move shortcut): the dialog for one message,
  // or why it can't be moved from here.
  const openMoveDialogFor = (email: Email) => {
    const offered = moveFoldersFor([email]);
    if (offered.unavailable) toast.error(t('notifications.move_failed'), moveUnavailableHint(offered.unavailable));
    else setMoveDialogEmail(email);
  };

  // A Move dialog asks about messages of the folder it was opened in. A folder
  // tab's own stays: it shows that folder still.
  const place = useEmailStore(openPlace);
  useEffect(() => {
    setMoveDialogEmail(null);
    const { request, close } = useMoveDialogStore.getState();
    if (request && !request.mailboxes) close();
    // On a phone the reader covers the list. With its message gone along with
    // the folder there is nothing to read, and no way back in it.
    const { selectedEmail: open, isLoadingEmail: opening } = useEmailStore.getState();
    if (isMobile && !open && !opening && !conversationThread && !showComposer && !deepLinkPane) setActiveView("list");
    // Only when the folder changes: what is opened or closed in it sets the view itself.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [place]);

  // Search panel's Folder dropdown: own folders flat, shared/group folders
  // under their owner account so a group's "Inbox" is not mistaken for the
  // user's own (#1082).
  const searchScopeFolders = useMemo(() => groupSearchScopeFolders(mailboxes), [mailboxes]);

  // Load recent recipients (from the Sent folder) for compose autocomplete.
  // Runs once when the Sent mailbox is known; the store guards against reloads.
  // Keyed on the folder's id, not the folder list, which changes with every
  // count; and started when the browser is idle, since it reads up to 300
  // messages that only the composer needs.
  const sentMailboxId = useMemo(() => {
    const sent = mailboxes.find((m) => m.role === 'sent');
    return sent ? sent.originalId || sent.id : null;
  }, [mailboxes]);
  useEffect(() => {
    if (!client || !sentMailboxId) return;
    const run = () => { void loadRecentRecipients(client, sentMailboxId); };
    if (typeof window.requestIdleCallback === 'function') {
      const handle = window.requestIdleCallback(run, { timeout: 5000 });
      return () => window.cancelIdleCallback(handle);
    }
    const timer = window.setTimeout(run, 1000);
    return () => window.clearTimeout(timer);
  }, [client, sentMailboxId, loadRecentRecipients]);

  // And the shared accounts' Sent folders, with the setting on.
  useSharedSentRecipients(client, mailboxes, sentMailboxId);

  // Pro shell: populate per-account mailbox cache so the sidebar can render
  // every connected account Thunderbird-style.
  useProMultiAccountMailboxes();

  const enableUnifiedMailbox = useSettingsStore((s) => s.enableUnifiedMailbox);
  const delayedSendSupported = client?.hasDelayedSend() ?? true;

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
  // while the rows are still those of the folder open before.
  const usableEmails = useEmailStore(hasOldRows) ? NO_EMAILS : activeEmails;
  // The default layout reads a thread as one conversation in the reading pane
  // too, as Mountain View does, on every width but a phone's (those keep their
  // own conversation view). The list then has one row per conversation.
  // "Show emails as individual messages" keeps the single message.
  const disableThreading = useSettingsStore((s) => s.disableThreading);
  const paneConversationView = interfaceLayout !== 'mountain-view' && !isMobile && !disableThreading && !isScheduledView;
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

  // Browser back / forward integration. The restore handler reads the
  // latest values from a ref so we don't have to recreate the callback on
  // every render (and so the popstate listener is never stale).
  const navRestoreStateRef = useRef({
    client,
    emails,
    mailboxes,
    selectedMailbox,
    selectedEmailId: selectedEmail?.id ?? null,
    selectedEmailKey: selectedEmail ? emailKeyFor(selectedEmail) : null,
    conversationThreadId: null as string | null,
  });
  navRestoreStateRef.current.client = client;
  navRestoreStateRef.current.emails = usableEmails;
  navRestoreStateRef.current.mailboxes = mailboxes;
  navRestoreStateRef.current.selectedMailbox = selectedMailbox;
  navRestoreStateRef.current.selectedEmailId = selectedEmail?.id ?? null;
  navRestoreStateRef.current.selectedEmailKey = selectedEmail ? emailKeyFor(selectedEmail) : null;
  navRestoreStateRef.current.conversationThreadId = conversationThread?.threadId ?? null;

  const navSeqRef = useRef(0);
  const handleNavRestore = useCallback(async (state: NavSnapshot) => {
    const ctx = navRestoreStateRef.current;
    let restoredEmails = ctx.emails;

    // Restore sidebar overlay state.
    setSidebarOpen(state.sidebarOpen);

    // Restore composer visibility.
    if (!state.composerOpen) {
      setShowComposer(false);
    }

    // An entry's folder, message and conversation belong to the login it was
    // taken in: through any other login the same ids are other things. One
    // taken in another login than the one on screen (the login was switched
    // since) brings back none of them, and one that names no login only
    // where a single login can own it.
    const shownLogin = useEmailStore.getState().viewingAccountId ?? useAuthStore.getState().activeAccountId ?? null;
    const entryIsShownLogins = state.login !== undefined
      ? (state.login ?? null) === shownLogin
      : !shownLogin || soleLogin() === shownLogin;
    if (!entryIsShownLogins) return;

    // The newest jump counts, until a message or another folder is opened. A
    // message it opens or closes takes the place of one still on its way.
    const navSeq = ++navSeqRef.current;
    const openSeq = emailOpenSeqRef.current;
    const overtaken = (folder: OpenFolder) => navSeq !== navSeqRef.current || openSeq !== emailOpenSeqRef.current || !folder.stillOpen();
    const restoreEmail = (email: Email | null) => {
      ++emailOpenSeqRef.current;
      setLoadingEmail(false);
      // The only row until the list is there, as beside a link (openFolderOfLinked).
      if (email && hasOldRows(useEmailStore.getState())) useEmailStore.setState(newList([email]));
      selectEmail(email);
      // A conversation that closed with its folder left the list there.
      if (email) setActiveView("viewer");
    };

    // Derive the mobile view from the saved snapshot. The view is a
    // function of which content the user is looking at: an email, a
    // thread, the composer, or the bare list.
    const derivedView: "list" | "viewer" =
      state.emailId || state.threadId || state.composerOpen ? "viewer" : "list";
    setActiveView(derivedView);

    // Restore mailbox selection. selectMailbox clears the current email,
    // which is fine because we re-apply the saved email below.
    if (state.mailboxId === SCHEDULED_MAILBOX_ID) {
      if (!ctx.client?.hasDelayedSend()) {
        setScheduledView(false);
        selectEmail(null);
        return;
      }
      setScheduledView(true);
      selectMailbox(SCHEDULED_MAILBOX_ID);
      selectEmail(null);
      if (ctx.client) {
        const folder = captureOpenFolder();
        try {
          await fetchScheduledEmails(ctx.client);
          restoredEmails = useEmailStore.getState().scheduledEmails;
        } catch (error) {
          debug.error('Failed to fetch scheduled emails on history restore:', error);
        }
        if (overtaken(folder)) return;
      }
    } else if (state.mailboxId && state.mailboxId !== ctx.selectedMailbox) {
      setScheduledView(false);
      selectMailbox(state.mailboxId);
      // That leaves any merged view. The entry's own has to be named before
      // its list is loaded, and the rows of the folder before are not its.
      const crossView = CROSS_VIEW_BY_ID[state.mailboxId] ?? null;
      const unifiedRole = UNIFIED_ROLE_BY_ID[state.mailboxId] ?? null;
      if (crossView || unifiedRole) {
        useEmailStore.setState({ isUnifiedView: true, crossView, unifiedRole, ...newList([]), totalEmails: 0, hasMoreEmails: false });
      }
      if (ctx.client) {
        const folder = captureOpenFolder();
        const before = useEmailStore.getState().emails;
        try {
          await fetchEmails(ctx.client, state.mailboxId);
        } catch (error) {
          debug.error('Failed to fetch emails on history restore:', error);
        }
        // What was opened meanwhile is what the user wants now.
        if (overtaken(folder)) return;
        // The rows of this folder only: another account's can have the same ids.
        const listed = useEmailStore.getState().emails;
        restoredEmails = listed === before ? [] : listed;
      }
    }

    // Restore conversation thread (mobile only). We can clear it directly,
    // but reopening requires the thread group; if the user pressed forward
    // to return to a thread, we silently skip - back navigation always works.
    if ((state.threadId ?? null) !== ctx.conversationThreadId) {
      if (state.threadId === null) {
        closePhoneConversation();
      }
    }

    // Restore email selection. By the row's key where the entry has one: in
    // a list that mixes accounts the id alone can be another account's row.
    const entryKey = state.emailKey ?? null;
    const alreadyOpen = entryKey !== null ? entryKey === ctx.selectedEmailKey : state.emailId === ctx.selectedEmailId;
    // With nothing open, a message clicked can still be on its way.
    if (!alreadyOpen || state.emailId === null) {
      if (state.emailId === null) {
        restoreEmail(null);
      } else {
        // Try the in-memory list first; the existing useEffect will fetch
        // body content if it's missing.
        const found = restoredEmails.find(e => (entryKey !== null ? emailKeyFor(e) === entryKey : e.id === state.emailId));
        if (found) {
          restoreEmail(found);
        } else if (ctx.client && !useEmailStore.getState().isUnifiedView && (entryKey === null || entryKey === state.emailId)) {
          // Email isn't in the current list (e.g. mailbox just changed).
          // Fetch it directly, where the list is read: through the login
          // browsed, in the account of the folder restored above. A row of
          // a list that mixes accounts is not asked for by its id alone.
          try {
            const { client: source, accountId } = resolveEmailBlobContext(null, ctx.client);
            const folder = captureOpenFolder();
            const fullEmail = source ? await source.getEmail(state.emailId, accountId) : null;
            if (fullEmail && !overtaken(folder)) restoreEmail(fullEmail);
          } catch (error) {
            debug.error('Failed to fetch email on history restore:', error);
          }
        }
      }
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Permalink for a nav snapshot (#733), so the address bar always points at
  // what the user is looking at. Suppressed inside the Pro shell: there the
  // route is /pro and the tab strip owns the URL.
  const proInterfaceActive = useProInterfaceActive();
  // Fullscreen reading (#733): a `?view=fullscreen` message permalink - what a
  // mail dragged out into a new browser tab opens as - shows the message
  // alone, with the folder sidebar and list panes hidden. Cleared when the
  // message is closed, which reveals the normal layout.
  const [fullscreenReading, setFullscreenReading] = useState(false);

  const buildMailUrl = useCallback((state: NavSnapshot) => {
    if (isEmbedded || proInterfaceActive) return null;
    const open = useEmailStore.getState().selectedEmail;
    const shown = open && (open.id === state.emailId || (!!state.threadId && open.threadId === state.threadId)) ? open : null;
    // The shared account of the open message, so a reload opens it again
    // (#1351). A message of another login is left out: a reload must not
    // switch the login, and through the active one its id names another
    // message.
    const source = shown ? emailLinkSource(shown) : null;
    const activeLogin = useAuthStore.getState().activeAccountId;
    // The login the message or conversation is read through: the open
    // message's, else the login browsed.
    const linkLogin = source?.loginId ?? useEmailStore.getState().viewingAccountId ?? activeLogin;
    const otherLogin = !!linkLogin && linkLogin !== activeLogin;
    // With several logins signed in the address says whose message it is, as
    // a reload opens nothing from one that does not. A single login's
    // address stays as short as it was.
    const namesLogin = severalLogins() && !otherLogin && !!(state.emailId || state.threadId);
    return appPath(
      buildMailPath(
        {
          mailboxId: state.mailboxId,
          emailId: otherLogin ? null : state.emailId,
          threadId: otherLogin ? null : state.threadId,
          loginId: namesLogin ? linkLogin : null,
          ownerAccountId: source && !otherLogin ? source.ownerAccountId : null,
          // Keep the marker while fullscreen is active, so reloading the dragged-out
          // tab reopens the message fullscreen instead of in the normal layout.
          fullscreen: fullscreenReading,
        },
        useEmailStore.getState().mailboxes,
      ),
    );
  }, [isEmbedded, proInterfaceActive, fullscreenReading]);

  useBrowserNavigation({
    mailboxId: selectedMailbox,
    emailId: mvShell && cursorOnly ? null : (selectedEmail?.id ?? null),
    threadId: conversationThread?.threadId ?? null,
    composerOpen: showComposer,
    sidebarOpen,
    // Whose folder and message the entry names (see handleNavRestore).
    login: viewingAccountId ?? activeAccountId ?? null,
    emailKey: selectedEmail && !(mvShell && cursorOnly) ? emailKeyFor(selectedEmail) : null,
    onRestore: handleNavRestore,
    enabled: isAuthenticated && mailboxes.length > 0,
    buildUrl: buildMailUrl,
  });

  // A read or star change the server refused (a read-only shared folder)
  // leaves the message as it was; say so rather than fail silently.
  const toastUpdateFailure = (error: unknown) => {
    console.error("Failed to update email:", error);
    toast.error(t('notifications.error_updating'));
  };

  // A message the user marks read or unread, or stars: no toast, but Ctrl+Z
  // puts it back and a screen reader hears what happened. Not for the
  // automatic mark-as-read on opening a message. A conversation row passes
  // all of its messages: it stays bold while any of them is unread (#1683).
  const markReadWithUndo = async (target: Email | Email[], read: boolean): Promise<void> => {
    if (!client) return;
    const emails = Array.isArray(target) ? target : [target];
    const changing = emails.filter((email) => (email.keywords?.$seen ?? false) !== read);
    // A single message already in that state still goes to the store, as before.
    const sent = changing.length > 0 ? changing : emails.slice(0, 1);
    const results = await Promise.all(sent.map((email) => markAsRead(client, email.id, read, emailKeyFor(email))));
    const done = sent.filter((_, i) => results[i]);
    if (done.length === 0) return;
    const points = keywordRestorePoints(done, ['$seen'], { $seen: read });
    recordQuietUndo(
      t(read ? 'notifications.email_marked_read' : 'notifications.email_marked_unread'),
      undoKeywordAction(client, points, undo),
    );
  };
  // What the list row of the open message stands for: with one row per
  // conversation, every message of that conversation the list holds.
  const selectedRowEmails = useMemo((): Email[] => {
    if (!selectedEmail) return [];
    if (!readerConversationView || disableThreading || isScheduledView) return [selectedEmail];
    return conversationInList(selectedEmail, usableEmails);
  }, [selectedEmail, readerConversationView, disableThreading, isScheduledView, usableEmails]);
  const toggleStarWithUndo = async (email: Email): Promise<void> => {
    if (!client) return;
    const wasStarred = email.keywords?.$flagged === true;
    const points = keywordRestorePoints([email], ['$flagged']);
    if (!(await toggleStar(client, email.id, emailKeyFor(email)))) return;
    recordQuietUndo(
      t(wasStarred ? 'notifications.email_unstarred' : 'notifications.email_starred'),
      undoKeywordAction(client, points, undo),
    );
  };

  // The open message's list key, kept after the reader closes.
  const lastOpenedKeyRef = useRef<string | null>(null);
  useEffect(() => {
    if (selectedEmail) lastOpenedKeyRef.current = emailKeyFor(selectedEmail);
  }, [selectedEmail]);
  // Keyboard shortcuts handlers
  // j / k go on from the open message, or from the last one opened once the
  // reader is closed (Escape), not from the top. With the conversation in the
  // reading pane (the default layout's, Mountain View's) they step by
  // conversation, in the order the list's rows are drawn (#1904). Rows
  // folded away under a list header (a date group) are passed by.
  const stepByRows = paneConversationView || (mvConversationView && !isScheduledView);
  const stepFrom = (direction: 1 | -1) => {
    const listRows = useEmailStore.getState().listRows;
    return stepListEmail(
      shownListEmails(usableEmails, listRows),
      selectedEmail ? emailKeyFor(selectedEmail) : lastOpenedKeyRef.current,
      direction,
      stepByRows ? listRows : null,
    );
  };
  // Delete on the ticked rows: the batch delete, asked first as the
  // settings say, with Undo. False when the user said no.
  const deleteSelectedRows = async (opts: { beforeDelete?: () => void; reopen?: () => void } = {}): Promise<boolean> => {
    if (!client) return false;
    const count = useEmailStore.getState().selectedEmailKeys.size;
    // Taken now: the yes is about these messages, whatever the list shows by then.
    const asked = deleteRequest(client);
    const { permanent } = asked;
    if (shouldConfirmBulkDelete(permanent)) {
      const confirmed = await confirmDialog({
        // One wording for a delete for good (mail-p3-5).
        title: permanent
          ? t('mail_p3_actions.delete_forever_batch_title', { count })
          : t('email_list.batch_actions.delete_confirm_title'),
        message: permanent
          ? t('mail_p3_actions.delete_forever_batch_message', { count })
          : t('email_list.batch_actions.delete_confirm_message', { count }),
        confirmText: permanent
          ? t('reader_actions.delete_forever')
          : t('email_list.batch_actions.delete'),
        variant: "destructive",
      });
      if (!confirmed) return false;
    } else if (!(await confirmMailRemoval('delete', count, confirmDialog, tRemove))) {
      return false;
    }
    opts.beforeDelete?.();
    if (asked.leaving) {
      await removeFromFolder(asked.emails, asked);
      return true;
    }
    const rows = selectionRowCount(asked.emails, count, disableThreading);
    if (permanent) {
      await deleteForGood(client, asked, t, batchToastTitle(t, 'delete', rows, disableThreading));
      return true;
    }
    await runBatchEmailAction(() => batchDelete(client, false, asked), {
      success: batchToastTitle(t, 'trash', rows, disableThreading),
      error: t('notifications.error_deleting'),
      undo: undoMoveAction(client, asked.restore, undo, undefined, opts.reopen),
    });
    return true;
  };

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
    const row = useEmailStore.getState().listRows?.find((r) => r.key === key || r.members.includes(key));
    return new Set(row ? [key, ...row.members] : [key]);
  })();
  const selectionTakesReader = !isMobile && !isFocusedMailLayout && !fullscreenReading && !mvShell && !isScheduledView
    && selectedEmailKeys.size > 0
    && !(openRowKeys && [...selectedEmailKeys].every((key) => openRowKeys.has(key)));
  const messageInReader = Boolean(conversationThread)
    || Boolean(selectedEmail && !(mvShell && cursorOnly) && !selectionTakesReader) || deepLinkPane !== null;
  // The reader is all there is to see (a phone, the focused layout, Mountain
  // View, full screen): the keys act on the message in it, as its toolbar
  // does, and leave the rows ticked behind it alone. Those count again back
  // in the list (#1231).
  const messageCoversList = isMobile ? activeView === 'viewer' : messageInReader && (isFocusedMailLayout || fullscreenReading);
  const shortcutsTargetSelection = selectedEmailKeys.size > 0 && !messageCoversList;

  const keyboardHandlers = useMemo(() => ({
    onNextEmail: () => {
      const next = stepFrom(1);
      if (next) {
        void handleEmailSelect(next, { cursor: mvShell });
        if (mvShell) setCursorOnly(true);
      }
    },
    onPreviousEmail: () => {
      const previous = stepFrom(-1);
      if (previous) {
        void handleEmailSelect(previous, { cursor: mvShell });
        if (mvShell) setCursorOnly(true);
      }
    },
    // `n`: open the next unread message below the current one, in the order
    // the list has loaded. Only the loaded rows count; say so when none is
    // left instead of wrapping to the top. (#514)
    onNextUnread: () => {
      const nextIndex = findNextUnreadIndex(usableEmails, selectedEmail?.id);
      if (nextIndex === -1) {
        toast.info(t('shortcuts.navigation.no_more_unread'));
        return;
      }
      void handleEmailSelect(usableEmails[nextIndex]);
    },
    onOpenEmail: () => {
      // Outside Mountain View the email is already open by virtue of being
      // selected; under it this is the step that promotes cursor to open.
      setCursorOnly(false);
    },
    onCloseEmail: () => {
      // Escape with nothing open or ticked leaves a search (mail-p3-3).
      const { selectedEmailKeys: ticked } = useEmailStore.getState();
      if (!selectedEmail && ticked.size === 0 && (searchQuery || !isFilterEmpty(searchFilters))) {
        void handleClearSearch();
        return;
      }
      setCursorOnly(false);
      selectEmail(null);
      if (isMobile) {
        setActiveView("list");
      }
    },
    onReply: () => {
      if (isScheduledView) return;
      if (selectedEmail) handleReply();
    },
    onReplyAll: () => {
      if (isScheduledView) return;
      if (selectedEmail) handleReplyAll();
    },
    onForward: () => {
      if (isScheduledView) return;
      if (selectedEmail) handleForward();
    },
    onToggleStar: () => {
      if (isScheduledView) return;
      if (selectedEmail) handleToggleStar();
    },
    onArchive: archiveActionEnabled ? async () => {
      if (isScheduledView) return;
      if (shortcutsTargetSelection && client) {
        const count = selectedEmailKeys.size;
        if (!(await confirmMailRemoval('archive', count, confirmDialog, tRemove))) return;
        // Counted as the selection bar counts: conversations (mail-18).
        const rows = selectionRowCount(resolveSelectedEmails(useEmailStore.getState()), count, disableThreading);
        const restore = restoreBatchesForSelection(client);
        await runBatchEmailAction(() => batchArchive(client), {
          success: batchToastTitle(t, 'archive', rows, disableThreading),
          undo: undoMoveAction(client, restore, undo),
          error: t('notifications.error_archiving'),
          describeError: (error) => error instanceof ArchiveMailboxNotFoundError
            ? t('email_viewer.archive_mailbox_not_found')
            : undefined,
        });
      } else if (selectedEmail) {
        handleArchive();
      }
    } : undefined,
    onDelete: async () => {
      // Delete on a scheduled message cancels the send, back into Drafts.
      if (isScheduledView) {
        if (selectedEmail) await handleCancelScheduledSend(selectedEmail);
        return;
      }
      if (shortcutsTargetSelection && client) {
        await deleteSelectedRows();
      } else if (selectedEmail) {
        handleDelete();
      }
    },
    onMarkAsUnread: async () => {
      if (isScheduledView) return;
      if (!client) return;
      if (shortcutsTargetSelection) {
        await markSelectionReadWithUndo(client, false, {
          success: t('notifications.emails_marked_unread', { count: selectedEmailKeys.size }),
          error: t('notifications.error_updating'),
          labels: undo,
        });
      } else if (selectedEmail) {
        await markReadWithUndo(selectedRowEmails, false).catch(toastUpdateFailure);
      }
    },
    onMarkAsRead: async () => {
      if (isScheduledView) return;
      if (!client) return;
      if (shortcutsTargetSelection) {
        await markSelectionReadWithUndo(client, true, {
          success: t('notifications.emails_marked_read', { count: selectedEmailKeys.size }),
          error: t('notifications.error_updating'),
          labels: undo,
        });
      } else if (selectedEmail) {
        await markReadWithUndo(selectedRowEmails, true).catch(toastUpdateFailure);
      }
    },
    onToggleSpam: async () => {
      if (isScheduledView) return;
      // An aggregate role view ("All Junk") selects a virtual folder: its
      // role decides, as for the list's batch actions.
      const currentRole = mailboxes.find(m => m.id === selectedMailbox)?.role
        ?? (isUnifiedView ? (unifiedRole ?? undefined) : undefined);
      // Marking your own outgoing mail as spam makes no sense - the toolbar
      // and menus hide the action in Sent/Drafts/Scheduled, so the shortcut
      // is a no-op there too.
      if (['sent', 'drafts', 'scheduled'].includes(currentRole || '')) return;
      const isInJunk = currentRole === 'junk';
      if (shortcutsTargetSelection && client) {
        // The spam actions take bare ids of the viewed account: resolve the
        // selection keys through the loaded rows and thread members.
        const ids = resolveSelectedEmails(useEmailStore.getState()).map(e => e.id);
        const restore = restoreBatchesForSelection(client);
        try {
          if (isInJunk) {
            if (await batchUndoSpam(client, ids)) toastWithUndo(t('email_viewer.spam.toast_not_spam_batch', { count: ids.length }), undoMoveAction(client, restore, undo));
          } else {
            if (await batchMarkAsSpam(client, ids)) toastWithUndo(t('email_viewer.spam.toast_batch', { count: ids.length }), undoMoveAction(client, restore, undo));
          }
        } catch (error) {
          console.error("Failed to batch toggle spam:", error);
          toast.error(t(isInJunk ? 'email_viewer.spam.error_not_spam' : 'email_viewer.spam.error'));
        }
      } else if (selectedEmail) {
        if (isInJunk) {
          handleUndoSpam();
        } else {
          handleMarkAsSpam();
        }
      }
    },
    onCompose: () => {
      void handleCompose();
    },
    onFocusSearch: () => {
      if (isScheduledView) return;
      const findSearchInput = () => document.querySelector<HTMLInputElement>('[data-search-input]');
      const focusSearch = () => {
        const searchInput = findSearchInput();
        if (searchInput) {
          searchInput.focus();
          searchInput.select();
        }
      };
      // The field can be in the list, which an open message has collapsed, and
      // that message has to close first. Mountain View's is in the top bar.
      if (findSearchInput()?.closest('[inert]')) {
        // A linked message still arriving holds the list collapsed: nothing to
        // go back to yet.
        if (deepLinkPane !== null) return;
        handleMobileBack();
        requestAnimationFrame(() => requestAnimationFrame(focusSearch));
      } else {
        focusSearch();
      }
    },
    onShowHelp: () => {
      setShowShortcutsModal(true);
    },
    onRefresh: async () => {
      if (client) await refreshMailView(client);
    },
    onSelectAll: () => {
      if (isScheduledView) return;
      selectAllEmails();
    },
    // Escape, which also closes the open message: the first one goes back to the list as it was.
    onDeselectAll: () => {
      if (!messageCoversList) clearSelection();
    },
    // Shift + ↓/↑ (and Shift + j/k): grow or shrink the ticked range from the
    // open message without opening each row on the way. (#992)
    onExtendSelection: (direction: 1 | -1) => {
      if (isScheduledView) return;
      useEmailStore.getState().extendSelection(direction);
    },
    // `x` under Mountain View: put the focused conversation in or out of the
    // selection. Only reachable there, where `x` is handed over from thread
    // expansion.
    onToggleSelection: () => {
      if (isScheduledView || !selectedEmail) return;
      toggleEmailSelection(selectedEmail);
    },
    // Mountain View's `g` sequences. `g s` goes to the "All starred" view when
    // the user has one - a list you arrive at and leave, like the other `g`
    // destinations. Without it there is no starred destination here, and the
    // fallback is the advanced-search star toggle: it shows the same messages,
    // but as a search you then have to clear. All mail uses the folder the
    // account nominated in Layout settings, falling back to its Archive.
    onGoToMailbox: (target: GoToMailboxTarget) => {
      if (isScheduledView && target !== 'inbox') return;
      if (target === 'starred') {
        goToStarred();
        return;
      }
      const roleFor = { inbox: 'inbox', sent: 'sent', drafts: 'drafts' } as const;
      if (target === 'all') {
        const configured = viewingAccountId
          ? useSettingsStore.getState().allMailFolderIds[viewingAccountId]
          : undefined;
        const allMailId = (typeof configured === 'string' ? configured : undefined)
          ?? mailboxes.find((mb) => mb.role === 'archive')?.id;
        if (allMailId) void handleMailboxSelect(allMailId);
        return;
      }
      const mailbox = mailboxes.find((mb) => mb.role === roleFor[target]);
      if (mailbox) void handleMailboxSelect(mailbox.id);
    },
    // `x` in the help modal: expand/collapse the selected email's thread. Same
    // steps as EmailList.handleToggleThreadExpansion - expanding pulls the
    // thread's messages and marks them read (following markAsReadDelay),
    // collapsing only toggles. (#683)
    onToggleThreadExpansion: () => {
      // The reading pane shows the conversation; the list never unfolds it.
      if (isScheduledView || !client || paneConversationView) return;
      if (!selectedEmail?.threadId) return;
      const threadKey = threadKeyFor(selectedEmail);
      const store = useEmailStore.getState();
      const wasExpanded = store.expandedThreadIds.has(threadKey);
      store.toggleThreadExpansion(threadKey);
      const members = () => useEmailStore.getState().threadEmailsCache.get(threadKey)
        ?? usableEmails.filter((e) => e.threadId && threadKeyFor(e) === threadKey);
      if (!wasExpanded) {
        void store.fetchThreadEmails(client, threadKey).then(() => {
          emitThreadExpand(threadKey, members(), true);
          useEmailStore.getState().autoMarkExpandedThreadAsRead(client, threadKey);
        });
      } else {
        emitThreadExpand(threadKey, members(), false);
      }
    },
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }), [usableEmails, selectedEmail, selectedRowEmails, client, selectedMailbox, isMobile, selectedEmailKeys, mailboxes, isScheduledView, mvShell, cursorOnly, showCrossStarred, isUnifiedView, unifiedRole, archiveActionEnabled, deepLinkPane, disableThreading, messageCoversList, shortcutsTargetSelection]);

  // Initialize keyboard shortcuts
  const openEmailInWindow = useOpenEmailInWindow();
  const singleKeyShortcuts = useSettingsStore((s) => s.singleKeyShortcuts);
  // Under Pro this page stays mounted behind other tabs. Its mail shortcuts
  // are only for when it is in front: e on the Calendar tab archived the mail
  // selected here, out of sight. The help opens from any tab, and so does a new
  // message, which touches nothing out of sight, except on the Calendar tab: its
  // c is New event.
  const isFocusedProTab = useIsFocusedProTab();
  const calendarTabInFront = useProTabStore((state) => {
    const id = state.focusedPaneId === 'split' ? state.activeSplitTabId : state.activeTabId;
    return state.tabs.find((tab) => tab.id === id)?.kind === 'calendar';
  });
  const mailShortcutsApply = !isEmbedded || isFocusedProTab;
  // Offline with no mail kept on this device, a key that changes mail can't
  // run: say so rather than do nothing (mail-p2-7).
  const connection = useConnectionState();
  const canChangeMailRef = useRef(connection.canChangeMail);
  canChangeMailRef.current = connection.canChangeMail;
  const shortcutHandlers = useMemo(
    () => guardOfflineMailChanges(keyboardHandlers, () => canChangeMailRef.current, () => toast.info(tP2Desk('action_offline'))),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- tP2Desk is stable per locale
    [keyboardHandlers],
  );
  // Another folder: the line about the message that didn't open goes.
  useEffect(() => setOpenFailure(null), [selectedMailbox, setOpenFailure]);
  useKeyboardShortcuts({
    enabled: isAuthenticated && !showComposer && mailShortcutsApply,
    singleKeyShortcuts,
    emails: usableEmails,
    // The message that didn't open is still what the keys are about.
    selectedEmailId: selectedEmail?.id ?? openFailure?.target.id,
    selectionCount: selectedEmailKeys.size,
    mountainViewKeys: mvShell,
    handlers: shortcutHandlers,
  });
  const anyTabHandlers = useMemo(() => ({
    onShowHelp: keyboardHandlers.onShowHelp,
    ...(calendarTabInFront ? {} : { onCompose: keyboardHandlers.onCompose }),
  }), [keyboardHandlers, calendarTabInFront]);
  useKeyboardShortcuts({
    enabled: isAuthenticated && !showComposer && !mailShortcutsApply,
    singleKeyShortcuts,
    emails: NO_EMAILS,
    handlers: anyTabHandlers,
  });
  // Ctrl+Z / z: undo the last mail actions, newest first.
  useUndoShortcut({ enabled: isAuthenticated && !showComposer, signedIn: isAuthenticated });

  // Compose and search from the command palette (components/command-palette);
  // the tour closes the phone's folder drawer and reader to point at the list
  // and the tab bar.
  useAppCommands({
    compose: keyboardHandlers.onCompose,
    search: () => {
      if (isMobile) setMobileSearchOpen(true);
      else keyboardHandlers.onFocusSearch?.();
    },
    'all-inboxes': () => handleMailboxSelect(UNIFIED_MAILBOX_IDS.inbox),
    'show-list': () => {
      if (!isMobile) return;
      if (sidebarOpen) setSidebarOpen(false);
      if (!showComposer && (activeView !== "list" || selectedEmail)) handleMobileBack();
    },
    // The tour is over (finished or skipped at any step): close what it
    // opened, so Mail is back at its list. A composer with text asks first.
    'tour-end': () => {
      const backToList = () => {
        if (!isMobile) return;
        if (sidebarOpen) setSidebarOpen(false);
        handleMobileBack();
      };
      const requestClose = composerRequestCloseRef.current;
      if (showComposer && requestClose) requestClose(backToList);
      else backToList();
    },
  }, isAuthenticated && !!client);
  // "Find emails from …" on an address in a message, and the desktop app's
  // "Search mail for …" on selected text.
  useMailSearchRequests((request) => {
    if ("from" in request) void handleSelectContactSuggestion({ name: "", email: request.from }, "from");
    else void handleSearch(request.text);
  }, isAuthenticated && !!client);

  // The desktop app's menu bar: the same handlers as the keys, and what's enabled
  // from what's on screen (lib/desktop/commands.ts).
  const desktopTarget = !showComposer && (!!selectedEmail || shortcutsTargetSelection);
  // With several selected, a menu line acts on all of them or isn't offered: Reply to one
  // of seven, or Move for the open one only, would act on mail nobody picked.
  const desktopMulti = selectedEmailKeys.size > 1 && shortcutsTargetSelection;
  const desktopSingle = !showComposer && !!selectedEmail && !desktopMulti;
  // Message > Star on a selection does what the selection view's Star does: stars all of
  // them, or takes the star off when every one has it, and says which (desktop-p3-14).
  const tSelectionView = useTranslations('selectionView');
  const starSelection = desktopMulti ? resolveSelectedEmails(useEmailStore.getState()) : [];
  const selectionAllStarred = starSelection.length > 0 && starSelection.every((email) => !!email.keywords?.$flagged);
  const starSelectionFromMenu = () => {
    if (!client || isScheduledView) return;
    const starred = !selectionAllStarred;
    void setSelectionStarredWithUndo(client, starred, {
      success: tSelectionView(starred ? 'starred' : 'unstarred'),
      error: tNotifications('error_updating'),
      labels: undo,
    });
  };
  const tListExtra = useTranslations('mail_list_extra');
  /** Message > Move to… on the selection, as the selection bar's Move does: one toast with the count. */
  const moveSelectionTo = async (mailboxId: string) => {
    if (!client) return;
    // Counted as the selection bar counts: conversations when it shows them (mail-p3-7).
    const rows = selectionRowCount(resolveSelectedEmails(useEmailStore.getState()), selectedEmailKeys.size, disableThreading);
    const restore = restoreBatchesForSelection(client);
    const receipts: CrossAccountMoveReceipt[] = [];
    // The folder is one of the selection's own login (moveFoldersFor).
    const offered = moveFoldersFor(resolveSelectedEmails(useEmailStore.getState()));
    const destination = offered.mailboxes.find((m) => m.id === mailboxId);
    await runBatchEmailAction(() => useEmailStore.getState().batchMoveToMailbox(client, mailboxId, undefined, receipts), {
      success: batchToastTitle(t, 'move', rows, disableThreading, destination ? getMailboxPath(destination, offered.mailboxes) : undefined),
      error: tNotifications('move_failed'),
      undo: undoMoveAction(client, restore, undo, receipts),
    });
  };
  const mailLayoutSetting = useSettingsStore((s) => s.mailLayout);
  const layoutFixed = interfaceLayout === 'mountain-view';
  // File > Save as…: the message on screen, or every one selected, as .eml files. One
  // message is then archived or deleted as "After export" says, as its ⋮ menu's Save as does.
  const saveEmails = useSaveEmails();
  const saveSelection = !desktopTarget ? [] : shortcutsTargetSelection
    ? (desktopMulti ? starSelection : resolveSelectedEmails(useEmailStore.getState()))
    : selectedEmail ? [selectedEmail] : [];
  const canSaveSelection = saveSelection.length > 0 && saveSelection.every((email) => !!email.blobId && canExport(email));
  const saveSelectionFromMenu = () => {
    if (!canSaveSelection) return;
    void saveEmails(saveSelection, saveSelection.length === 1 ? {
      onArchive: keyboardHandlers.onArchive ? () => void keyboardHandlers.onArchive?.() : undefined,
      onDelete: () => void keyboardHandlers.onDelete?.(),
      archiveEnabled: archiveActionEnabled,
    } : undefined);
  };
  // A shared folder you may only read from: nothing can leave it.
  const desktopMayRemove = mailboxes.find((m) => m.id === selectedMailbox)?.myRights?.mayRemoveItems !== false;
  useDesktopCommands({
    'file.newMessage': keyboardHandlers.onCompose,
    'file.saveAs': saveSelectionFromMenu,
    'edit.search': keyboardHandlers.onFocusSearch,
    'view.refresh': () => void handleManualRefresh(),
    'view.layout.split': () => useSettingsStore.getState().updateSetting('mailLayout', 'split'),
    'view.layout.horizontal': () => useSettingsStore.getState().updateSetting('mailLayout', 'horizontal'),
    'view.layout.focus': () => useSettingsStore.getState().updateSetting('mailLayout', 'focus'),
    'message.reply': keyboardHandlers.onReply,
    'message.replyAll': keyboardHandlers.onReplyAll,
    'message.forward': keyboardHandlers.onForward,
    'message.markRead': () => void keyboardHandlers.onMarkAsRead?.(),
    'message.markUnread': () => void keyboardHandlers.onMarkAsUnread?.(),
    'message.star': () => (desktopMulti ? starSelectionFromMenu() : void keyboardHandlers.onToggleStar?.()),
    'message.move': () => {
      if (shortcutsTargetSelection) {
        const state = useEmailStore.getState();
        const picked = resolveSelectedEmails({ emails: state.emails, threadEmailsCache: state.threadEmailsCache, selectedEmailKeys });
        if (picked.length > 0) useMoveDialogStore.getState().open({ emails: picked, onMove: (mailboxId) => void moveSelectionTo(mailboxId) });
      } else if (selectedEmail) {
        openMoveDialogFor(selectedEmail);
      }
    },
    'message.archive': keyboardHandlers.onArchive ? () => void keyboardHandlers.onArchive?.() : undefined,
    'message.spam': () => void keyboardHandlers.onToggleSpam?.(),
    'message.delete': () => void keyboardHandlers.onDelete?.(),
    'message.openWindow': () => { if (selectedEmail) openEmailInWindow?.(selectedEmail); },
    'go.inbox': () => keyboardHandlers.onGoToMailbox('inbox'),
    'go.sent': () => keyboardHandlers.onGoToMailbox('sent'),
    'go.drafts': () => keyboardHandlers.onGoToMailbox('drafts'),
    'go.nextMessage': keyboardHandlers.onNextEmail,
    'go.previousMessage': keyboardHandlers.onPreviousEmail,
    'go.nextUnread': keyboardHandlers.onNextUnread,
  }, {
    'view.refresh': true,
    'file.saveAs': canSaveSelection,
    // Ctrl+E in the composer belongs to its editor, not to search.
    'edit.search': !showComposer,
    'view.layout.split': { enabled: !layoutFixed, checked: mailLayoutSetting === 'split' },
    'view.layout.horizontal': { enabled: !layoutFixed, checked: mailLayoutSetting === 'horizontal' },
    'view.layout.focus': { enabled: !layoutFixed, checked: mailLayoutSetting === 'focus' },
    'message.reply': desktopSingle,
    'message.replyAll': desktopSingle,
    'message.forward': desktopSingle,
    'message.markRead': desktopTarget && !(selectedEmail && !shortcutsTargetSelection && selectedRowEmails.every((e) => e.keywords?.$seen)),
    'message.markUnread': desktopTarget && !(selectedEmail && !shortcutsTargetSelection && selectedRowEmails.every((e) => !e.keywords?.$seen)),
    // Checked: the shell says "Remove star".
    'message.star': desktopMulti
      ? { enabled: desktopTarget && !isScheduledView, checked: selectionAllStarred }
      : { enabled: desktopSingle, checked: desktopSingle && !!selectedEmail?.keywords?.$flagged },
    'message.move': desktopTarget && desktopMayRemove,
    'message.archive': desktopTarget && archiveActionEnabled && desktopMayRemove,
    'message.spam': desktopTarget && desktopMayRemove,
    'message.delete': desktopTarget && desktopMayRemove,
    'message.openWindow': desktopSingle && !!openEmailInWindow,
    'go.sent': true,
    'go.drafts': true,
    'go.nextMessage': !showComposer,
    'go.previousMessage': !showComposer,
    'go.nextUnread': !showComposer,
  }, isAuthenticated && !isEmbedded);

  // Shared mail refresh: re-fetch mailboxes (unread counts) + the active list
  // via JMAP. Used by both the browser refresh gestures and the toolbar button.
  const [isManualRefreshing, setIsManualRefreshing] = useState(false);
  const handleManualRefresh = useCallback(async () => {
    if (!client) return;
    setIsManualRefreshing(true);
    try {
      await refreshMailView(client);
    } finally {
      setIsManualRefreshing(false);
    }
  }, [client]);

  // Intercept browser refresh gestures (F5, Ctrl/Cmd+R, pull-to-refresh)
  // and refresh mail data via JMAP instead of reloading the page.
  const { indicator: refreshIndicator } = useRefreshGesture({
    enabled: isAuthenticated && !!client,
    onRefresh: handleManualRefresh,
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
    const subject = selectedEmail ? selectedEmail.subject || t('email_viewer.no_subject') : null;

    // Mailbox view
    let mailboxLine: string | null = null;
    const mailbox = selectedMailbox ? mailboxes.find(mb => mb.id === selectedMailbox) : undefined;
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
  }, [showComposer, composerMode, selectedEmail, selectedMailbox, mailboxes, t, subjectInTabTitle, otherAccountsUnread, isUnifiedView, badgeInTitle]);
  useDocumentTitle(titleContext);
  // The Window menu names this window by its folder, never by the open message (desktop-p2-5).
  const windowView = useMemo(() => {
    const mailbox = selectedMailbox ? mailboxes.find(mb => mb.id === selectedMailbox) : undefined;
    return mailbox ? localizeMailboxName(mailbox.role, mailbox.name, (k) => t(`sidebar.mailboxes.${k}`)) : t('sidebar.mail');
  }, [selectedMailbox, mailboxes, t]);
  useDesktopWindowName(windowView, { withAccount: true });

  // When this page is rendered inside the Pro shell as the Mail tab body,
  // we hoist every "show composer" intent into its own Pro tab and reset
  // the in-page state so the inline composer never appears in the Mail tab.
  // This makes the Pro composer behave like Thunderbird's pop-out window.
  useEffect(() => {
    if (!isEmbedded || !showComposer) return;
    const selectedSource = selectedEmail ? emailWriteSource(selectedEmail, client) : null;
    // pendingDraft.replyTo, when set, was built by the opener (e.g.
    // handleForwardAsAttachment) with intent that must survive the hop into
    // the Pro tab - mirrors the same precedence the non-embedded render path
    // uses just below (`replyTo={pendingDraft !== null ? pendingDraft.replyTo
    // : ...}`). Building fresh from selectedEmail unconditionally here would
    // silently drop that intent (e.g. the synthetic message/rfc822
    // attachment "Forward as attachment" stages), falling back to a normal
    // quoted forward instead.
    const replyTo = pendingDraft?.replyTo ?? (selectedEmail ? {
      from: selectedEmail.from,
      replyToAddresses: selectedEmail.replyTo,
      to: selectedEmail.to,
      cc: selectedEmail.cc,
      bcc: selectedEmail.bcc,
      deliveredTo: deliveryAddresses(selectedEmail.headers),
      subject: selectedEmail.subject,
      phishingMarked: phishingMarkedNow(selectedEmail),
      ...getQuoteBodies(selectedEmail),
      receivedAt: selectedEmail.receivedAt,
      // The login that holds the message, so the reply defaults to that
      // account's identity (#1104). Same resolution as the invitation banner.
      accountId: selectedEmail.sourceClientAccountId ?? viewingAccountId ?? undefined,
      ...(composerMode === 'forward' ? {
        sourceAccountId: selectedSource?.accountId,
        sourceClientAccountId: selectedSource?.clientAccountId,
      } : {}),
      attachments: selectedEmail.attachments,
      messageId: selectedEmail.messageId,
      inReplyTo: selectedEmail.inReplyTo,
      references: selectedEmail.references,
      // Its label, for the reply's or forward's classification label.
      headers: labelSourceHeaders(selectedEmail.headers),
      quoteHeaderHtml: composerQuoteHeader?.html,
      quoteHeaderText: composerQuoteHeader?.text,
      quoteWrapInBlockquote: composerQuoteHeader?.wrapInBlockquote,
    } : undefined);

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
    setShowComposer(false);
    setComposerDraftText("");
    setPendingDraft(null);
    setComposerPrefill(null);
    setComposerInitialFiles(null);
    setComposerQuoteHeader(null);
    // We only react to the rising edge of `showComposer` here; the other
    // variables read above are captured-but-stale-safe because the next
    // open will fire a fresh effect with new values.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isEmbedded, showComposer]);

  // The window narrowed below Pro's width with a compose tab in front: go on
  // with its draft here. And the way back further down, in onSaveState.
  useEffect(() => {
    if (isEmbedded) return;
    const handedOff = takeHandedOffComposeDraft();
    if (!handedOff) return;
    const { draft, sourceEmailId, sourceEmailSource } = handedOff;
    setComposerSessionId((id) => id + 1);
    setHandedOffSource({ session: composerSessionId + 1, emailId: sourceEmailId, source: sourceEmailSource });
    setPendingDraft(draft);
    setComposerMode(draft.mode);
    setShowComposer(true);
    if (isMobile) setActiveView('viewer');
    // Once, on arrival.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Check auth on mount – skip when already authenticated so that navigating
  // between routes doesn't retrigger checkAuth's transient `{ client: null,
  // isLoading: true }` reset, which was flashing the spinner on every nav.
  useEffect(() => {
    const state = useAuthStore.getState();
    if (state.isAuthenticated && state.client) {
      setInitialCheckDone(true);
      return;
    }
    checkAuth().finally(() => {
      setInitialCheckDone(true);
    });
  }, [checkAuth]);

  // Initialize plugins on mount (re-activates enabled plugins after refresh)
  // Also syncs server-managed plugins to the client; themes sync from
  // PluginAppEvents on every page.
  useEffect(() => {
    usePluginStore.getState().initializePlugins();
  }, []);

  // Hydrate persisted column widths from localStorage
  useEffect(() => {
    try {
      const stored = localStorage.getItem("column-widths");
      if (stored) {
        const parsed = JSON.parse(stored);
        if (parsed.sidebarWidth) setSidebarWidth(parsed.sidebarWidth);
        if (parsed.emailListWidth) setEmailListWidth(parsed.emailListWidth);
        if (parsed.emailListHeight) setEmailListHeight(parsed.emailListHeight);
      }
    } catch { /* ignore parse errors */ }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Redirect to login if not authenticated. Without a session so far this is
  // a client-side navigation: reloading would download and start the whole
  // app again just to show the form.
  const router = useRouter();
  useEffect(() => {
    if (initialCheckDone && !isAuthenticated && !authLoading) {
      saveRedirectAfterLogin();
      if (canEnterLoginInPlace()) router.replace('/login');
      else redirectToLogin();
    }
  }, [initialCheckDone, isAuthenticated, authLoading, router]);

  // onBeforeCompose, in front of every way the composer opens. `open` runs
  // once plugins agreed (straight away when none listens); a plugin's
  // prefill goes to the composer through `composerPrefill`.
  const withComposeGate = useCallback(async (
    mode: ComposerOpenMode,
    fields: Omit<NonNullable<Parameters<typeof composeOptionsFor>[1]>, 'ownEmails' | 'replyPrefix' | 'forwardPrefix'>,
    open: () => void,
  ): Promise<boolean> => {
    if (emailHooks.onBeforeCompose.size === 0) {
      setComposerPrefill(null);
      open();
      return true;
    }
    const prefill = await runBeforeCompose(composeOptionsFor(mode, {
      ...fields,
      ownEmails: identities.map((i) => i.email).filter((e): e is string => Boolean(e)),
      replyPrefix: t('email_composer.prefix.reply'),
      forwardPrefix: t('email_composer.prefix.forward'),
    }));
    if (!prefill) return false;
    setComposerPrefill(Object.keys(prefill).length > 0 ? prefill : null);
    open();
    return true;
  }, [identities, t]);

  const applyMailtoDraft = useCallback((pending: DraftRequest, suppressOutgoingStash: boolean) => {
    if (suppressOutgoingStash) {
      suppressComposerStateSaveSessionRef.current = composerSessionId;
    }
    setComposerSessionId((id) => id + 1);
    setPendingDraft({
      ...mailtoComposerDraft(pending, useSettingsStore.getState().plainTextMode),
      ...(pending.unedited ? { unedited: true } : {}),
    });
    setComposerInitialFiles(pending.initialFiles ?? null);
    setComposerMode("compose");
    setShowComposer(true);
    if (isMobile) setActiveView("viewer");
  }, [composerSessionId, isMobile, setActiveView]);

  // A mail link from another program, in the desktop app: a compose window of its own,
  // as Outlook and Thunderbird do, and the main window stays where it was. Plugins get
  // their say first. False when it has to open here instead.
  const openMailtoInWindow = useCallback(async (pending: DraftRequest, accountId?: string): Promise<boolean> => {
    if (!pending.fromOs || !hasDesktopWindows() || !popoutsAvailable()) return false;
    let prefill: ComposePrefill | null = null;
    if (emailHooks.onBeforeCompose.size > 0) {
      prefill = await runBeforeCompose(composeOptionsFor('compose', {
        to: pending.to, cc: pending.cc, subject: pending.subject, body: pending.body,
        ownEmails: identities.map((i) => i.email).filter((e): e is string => Boolean(e)),
        replyPrefix: t('email_composer.prefix.reply'),
        forwardPrefix: t('email_composer.prefix.forward'),
      }));
      // A plugin said no: nothing opens, here or there.
      if (!prefill) return true;
    }
    // The account the link goes out from, in its own window: the main window keeps the one it shows.
    // Quick compose's size and place: every new message from outside is that window (desktop-p3-12).
    const opened = openComposerWindow(accountId ?? useAuthStore.getState().activeAccountId, { quick: true });
    if (!opened) return false;
    void opened.handOver({
      mode: 'compose',
      initialData: mailtoComposerDraft(pending, useSettingsStore.getState().plainTextMode),
      prefill: prefill && Object.keys(prefill).length > 0 ? prefill : null,
      // Send to and Open with: the files go along (desktop-p2-6).
      ...(pending.initialFiles?.length ? { initialFiles: pending.initialFiles } : {}),
    });
    return true;
  }, [identities, t]);

  const openMailtoHere = useCallback((pending: DraftRequest) => withComposeGate('compose', {
    to: pending.to, cc: pending.cc, subject: pending.subject, body: pending.body,
  }, () => {
    // A live composer owns text the user has not sent. Replacing it outright
    // used to drop that text on the floor - the stash suppression below is an
    // ordering fix, not a decision anyone made. Route the request through the
    // composer's own "Save or discard draft?" guard instead and open the
    // mailto draft only once it has actually closed; cancelling leaves the
    // draft alone. No suppression on that path: when a save fails the composer
    // deliberately hands its text back to the continue-draft slot (#702), and
    // that rescue must win over this request.
    const requestClose = composerRequestCloseRef.current;
    if (showComposer && requestClose) {
      requestClose(() => applyMailtoDraft(pending, false));
      return;
    }
    applyMailtoDraft(pending, showComposer);
  }), [applyMailtoDraft, showComposer, withComposeGate]);

  const openMailtoDraft = useCallback(async (pending: DraftRequest): Promise<boolean> => {
    if (await openMailtoInWindow(pending)) return true;
    // Opening here after all: the shell left this window where it was.
    if (pending.fromOs) getDesktopBridge()?.windows?.focus?.();
    return openMailtoHere(pending);
  }, [openMailtoInWindow, openMailtoHere]);

  const openMailtoForAccount = useCallback(async (pending: DraftRequest, accountId: string) => {
    if (await openMailtoInWindow(pending, accountId)) {
      setPendingMailtoAccountChoice(null);
      return;
    }
    setIsProtocolAccountSwitching(true);
    try {
      if (useAuthStore.getState().activeAccountId !== accountId) {
        await switchAccount(accountId);
      }
      setPendingMailtoAccountChoice(null);
      openMailtoDraft(pending);
    } finally {
      setIsProtocolAccountSwitching(false);
    }
  }, [openMailtoDraft, openMailtoInWindow, switchAccount]);

  // onMailtoIntercept: a plugin may stop a mailto: from opening the composer.
  const mailtoAllowed = useCallback(async (pending: ParsedMailto & { href?: string }): Promise<boolean> => {
    if (emailHooks.onMailtoIntercept.size === 0) return true;
    return emailHooks.onMailtoIntercept.intercept({
      href: pending.href ?? formatMailto(pending),
      to: [...pending.to],
      ...(pending.subject ? { subject: pending.subject } : {}),
      ...(pending.body ? { body: pending.body } : {}),
    });
  }, []);

  // A draft that comes from outside goes out from the default account, as in Outlook and
  // Thunderbird, with no question: the composer's From changes it (desktop-p2-8).
  const routeOutsideDraft = useCallback(async (pending: DraftRequest): Promise<void> => {
    const accountId = mailLinkAccountId(getMailtoProtocolAccounts(), useAccountStore.getState().defaultAccountId, activeAccountId);
    if (accountId) {
      await openMailtoForAccount(pending, accountId);
      return;
    }

    await openMailtoDraft(pending);
  }, [activeAccountId, getMailtoProtocolAccounts, openMailtoDraft, openMailtoForAccount]);

  const handleMailtoProtocolRequest = useCallback(async (pending: ParsedMailto) => {
    if (!(await mailtoAllowed(pending))) return;
    // From another app of this webmail: the account in use, no question.
    if (pending.inApp) {
      openMailtoDraft(pending);
      return;
    }
    void routeOutsideDraft(pending);
  }, [mailtoAllowed, openMailtoDraft, routeOutsideDraft]);

  // A new draft from a shortcut, a share or the desktop app
  // (lib/launch-handoff.ts). Not a mailto:, so onMailtoIntercept stays out of
  // it; onBeforeCompose still runs. The standard page that renders while the
  // Pro shell takes over must leave it for the Pro one.
  const proTakingOver = proInterfaceActive && !isEmbedded;
  // One at a time. A composer that is open holds the user's text, so what comes
  // next stays queued until it closes, and a second one can't replace the
  // first. So does one set aside by reading a message, while the server hasn't
  // got what it holds. Under Pro a composer moves to its own tab, so nothing
  // waits long.
  const handoffOpeningRef = useRef(false);
  const returnOpeningRef = useRef(false);
  const handoffToldWaitingRef = useRef(new Set<string>());
  const composerInUseRef = useRef(false);
  const composerInUse = showComposer || pendingMailtoAccountChoice !== null
    || pendingDraft?.unsaved === true || pendingDraft?.unedited === true;
  composerInUseRef.current = composerInUse;
  const [handoffSettled, setHandoffSettled] = useState(0);
  useEffect(() => {
    if (!isAuthenticated || !client || proTakingOver) return;

    const open = async (handoff: Handoff) => {
      if (!handoff.subject && !handoff.body && handoff.files.length === 0 && !handoff.linkParams) {
        await withComposeGate('compose', {}, () => {
          startFreshComposerSession();
          setComposerMode('compose');
          setShowComposer(true);
          if (isMobile) setActiveView('viewer');
        });
        return;
      }
      await routeOutsideDraft({
        to: [],
        cc: [],
        bcc: [],
        subject: handoff.subject ?? '',
        body: handoff.body ?? '',
        initialFiles: handoff.files,
        unedited: true,
        ...(handoff.fromOs ? { fromOs: true } : {}),
        ...(handoff.linkParams ? { linkParams: handoff.linkParams } : {}),
      });
    };

    const openNext = () => {
      if (handoffOpeningRef.current || returnOpeningRef.current) return;
      if (composerInUseRef.current) {
        const waiting = pendingHandoffs().find((handoff) => handoff.kind === 'compose');
        if (waiting && !handoffToldWaitingRef.current.has(waiting.id)) {
          handoffToldWaitingRef.current.add(waiting.id);
          toast.info(t('pwaLaunch.compose_waiting'));
        }
        return;
      }
      const handoff = takeHandoff('compose');
      if (!handoff) return;
      handoffOpeningRef.current = true;
      void open(handoff).finally(() => {
        handoffOpeningRef.current = false;
        setHandoffSettled((n) => n + 1);
      });
    };

    openNext();
    return subscribeHandoff('compose', openNext);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isAuthenticated, client, proTakingOver, routeOutsideDraft, withComposeGate, isMobile, composerInUse, handoffSettled]);

  // A composer coming back from its own window. It has saved, and keeps its copy until
  // the composer is open here. One already open holds someone's text, and so may one on its
  // way behind a plugin's onBeforeCompose, so either says no.
  useEffect(() => {
    if (!isAuthenticated || !client || proTakingOver) return;
    const adopt = async () => {
      const returned = takeReturnedComposer();
      if (!returned) return;
      const busy = () => composerInUseRef.current || handoffOpeningRef.current;
      if (busy()) {
        returned.answer('busy');
        return;
      }
      // Holds back a handoff until this has gone one way or the other.
      returnOpeningRef.current = true;
      const go = await returned.claim().finally(() => {
        returnOpeningRef.current = false;
        setHandoffSettled((n) => n + 1);
      });
      if (!go) return;
      if (busy()) {
        returned.answer('busy');
        return;
      }
      const { payload } = returned;
      answerWhenComposerOpens(returned);
      composerStaysHereRef.current = true;
      setComposerSessionId((id) => id + 1);
      setHandedOffSource({ session: composerSessionId + 1, emailId: payload.sourceEmailId ?? undefined, source: payload.sourceEmailSource ?? undefined });
      setPendingDraft(payload.initialData ?? null);
      setComposerMode(payload.initialData?.mode ?? payload.mode);
      setShowComposer(true);
      if (isMobile) setActiveView('viewer');
    };
    void adopt();
    return onReturnedComposer(() => void adopt());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isAuthenticated, client, proTakingOver, isMobile, composerSessionId]);

  useEffect(() => {
    if (!isAuthenticated || !client) return;

    const openPendingMailto = () => {
      const pending = consumePendingMailto();
      if (pending) void handleMailtoProtocolRequest(pending);
    };

    openPendingMailto();
    return subscribeToPendingMailto(openPendingMailto);
  }, [isAuthenticated, client, handleMailtoProtocolRequest]);

  // Address links in the app's own chrome (contact cards, sidebars, contact
  // details) compose in place. Unlike a request arriving from the OS handler,
  // an in-app click carries its own context - the account being read - so this
  // goes straight to the composer instead of through the account picker.
  // Cancelling the event tells the link its click was taken.
  useEffect(() => {
    if (!isAuthenticated || !client) return;

    const onInternalMailto = (event: Event) => {
      const pending = (event as CustomEvent<ParsedMailto & { href?: string }>).detail;
      if (!pending) return;
      // Taken, whatever plugins say: the click must not fall through to the
      // OS mail handler.
      event.preventDefault();
      void mailtoAllowed(pending).then((allowed) => {
        if (allowed) void openMailtoDraft(pending);
      });
    };

    window.addEventListener(INTERNAL_MAILTO_EVENT, onInternalMailto);
    return () => window.removeEventListener(INTERNAL_MAILTO_EVENT, onInternalMailto);
  }, [isAuthenticated, client, mailtoAllowed, openMailtoDraft]);

  // Fallback fetch for paths that didn't go through login()'s prefetch
  // (notably checkAuth on page refresh). Settings pages can also prefill
  // mailboxes without emails, so bootstrap emails once per client when the
  // mail route mounts even if mailbox data is already present.
  useEffect(() => {
    if (!isAuthenticated || !client) {
      initialMailLoadClientRef.current = null;
      setInitialMailLoadDone(false);
      return;
    }

    if (initialMailLoadClientRef.current === client) return;
    initialMailLoadClientRef.current = client;

    let retryTimer: ReturnType<typeof setTimeout> | null = null;
    let cancelled = false;

    const loadData = async (attempt = 1) => {
      try {
        // login() is already loading mailboxes, quota, this folder's page and
        // the tag counts for this client: wait for that instead of asking for
        // all of it again.
        const inFlight = attempt === 1 ? pendingInitialData(client) : undefined;
        if (inFlight) {
          if (inFlight !== 'done') await inFlight.catch(() => {});
          if (cancelled) return;
          if (useEmailStore.getState().mailboxes.length > 0) {
            void refreshScheduledMetadata(client);
            setInitialMailLoadDone(true);
            return;
          }
        }
        const needsMailboxes = useEmailStore.getState().mailboxes.length === 0;
        // Quota only feeds the sidebar meter - never gate the list on it.
        void fetchQuota(client);
        if (needsMailboxes) {
          await fetchMailboxes(client);
        } else {
          // Mailboxes came from the boot snapshot (or a settings page
          // prefill): refresh names/counts in the background instead of
          // gating first paint on the round trip.
          void fetchMailboxes(client);
        }

        const state = useEmailStore.getState();
        const selectedMailboxId = state.selectedMailbox;

        if (state.mailboxes.length === 0 && attempt <= 5 && !cancelled) {
          const delay = Math.min(1000 * attempt, 5000);
          debug.log('jmap', `[Mailbox] No mailboxes returned (attempt ${attempt}), retrying in ${delay}ms`);
          retryTimer = setTimeout(() => loadData(attempt + 1), delay);
          return;
        }

        // Scheduled-send metadata only annotates rows and re-annotates the
        // live list when it lands, so it must not gate the first mail fetch
        // with its own serial round trips.
        void refreshScheduledMetadata(client);

        // Fetch emails for the selected mailbox. If the list is already
        // populated (an account switch
        // restored a cached snapshot, or login prefetched it), refresh in the
        // background so the visible mail doesn't flash a loading overlay; only
        // a genuine empty first load shows the skeleton.
        const background = state.emails.length > 0;
        if (selectedMailboxId) {
          await fetchEmails(client, selectedMailboxId, { background });
        } else {
          await fetchEmails(client, undefined, { background });
        }

        fetchTagCounts(client);
        // The list for the default mailbox has landed. A deep link that needs
        // to switch folders waits for this: fetchEmails replaces the list
        // wholesale, so a link applied mid-bootstrap would be overwritten by
        // this fetch a moment later (#733).
        setInitialMailLoadDone(true);
      } catch (error) {
        console.error('Error loading email data:', error);
        initialMailLoadClientRef.current = null;
        // Still release the deep link - it does its own fetching, and is the
        // user's actual destination.
        setInitialMailLoadDone(true);
      }
    };
    loadData();

    return () => {
      cancelled = true;
      if (retryTimer) clearTimeout(retryTimer);
    };
  }, [isAuthenticated, client, fetchMailboxes, fetchEmails, fetchQuota, fetchTagCounts, refreshScheduledMetadata]);

  // Warm the code-split viewer/composer chunks once the browser is idle so the
  // first message open or compose click doesn't wait on a chunk fetch. Only
  // once signed in: a visitor on the way to the login form would otherwise
  // download and run the whole editor while that form renders. And only once
  // the first rows are drawn: the wait for the list is idle too, and the
  // viewer's code landing then held the rows up. An empty folder warms later.
  const hasRows = emails.length > 0;
  useEffect(() => {
    if (!isAuthenticated) return;
    const warm = () => {
      void import("@/components/email/email-viewer");
      void import("@/components/email/email-composer");
      void import("@/components/email/thread-conversation-view");
      void import("@/components/files/file-preview-modal");
    };
    if (!hasRows) {
      const id = setTimeout(warm, 5000);
      return () => clearTimeout(id);
    }
    let idle = 0;
    // After the frame that shows the rows.
    const frame = requestAnimationFrame(() => {
      if (typeof window.requestIdleCallback === "function") idle = window.requestIdleCallback(warm);
      else idle = window.setTimeout(warm, 1500);
    });
    return () => {
      cancelAnimationFrame(frame);
      if (typeof window.cancelIdleCallback === "function") window.cancelIdleCallback(idle);
      else clearTimeout(idle);
    };
  }, [isAuthenticated, hasRows]);

  // Push notifications: the bindings live at the app level
  // (components/providers/push-bindings-host.tsx) so other pages get changes
  // too (#1349). The mail view handles them while it is mounted.
  // Handlers are read at event time, so the subscription never holds a stale
  // closure and never has to be re-created because a callback changed identity.
  const pushHandlersRef = useRef({ handleStateChange, invalidateUnifiedMailboxes, buildPopulatedUnifiedAccounts, refreshCrossCounts, refreshUnifiedCounts, ...UNIFIED_LIST_PUSH });
  pushHandlersRef.current = { handleStateChange, invalidateUnifiedMailboxes, buildPopulatedUnifiedAccounts, refreshCrossCounts, refreshUnifiedCounts, ...UNIFIED_LIST_PUSH };
  useEffect(() => subscribePushStateChanges(createMailPushListener(() => pushHandlersRef.current)), []);

  // Keep unified mailbox counts in sync when the feature is enabled and more
  // than one account is connected. Runs whenever the set of connected accounts
  // or the primary account's mailboxes change (a proxy for "something worth
  // recounting happened"). The Pro shell always renders the unified mailbox
  // regardless of the user setting, so refresh when embedded too.
  useEffect(() => {
    const anyCross = showCrossUnread || showCrossStarred || showCrossAll;
    if (!enableUnifiedMailbox && !isEmbedded && !anyCross) return;
    if (!isAuthenticated || !client) return;
    buildPopulatedUnifiedAccounts().then((built) => {
      const hasGroupEntry = built.some((b) => b.isShared);
      if (anyCross) refreshCrossCounts(built);
      if (built.length < 2 && !hasGroupEntry && !isEmbedded) return;
      refreshUnifiedCounts(built);
    });
  }, [enableUnifiedMailbox, includeGroupInUnified, unifiedExclusions, unifiedCrossAccount, activeAccountId, isEmbedded, isAuthenticated, client, mailboxes, connectedAccountsSignature, buildPopulatedUnifiedAccounts, refreshUnifiedCounts, refreshCrossCounts, showCrossUnread, showCrossStarred, showCrossAll]);

  // Refetch the open unified/cross list whenever an account joins the connected
  // set. Only growth matters - a shrink (sign-out, disconnect) is already
  // handled by the flows that cause it, and refetching there would fight them.
  // A shared account left out of the unified mailbox or taken back in reloads
  // the list too.
  const previousConnectedAccountsRef = useRef<string | null>(null);
  const previousExclusionsRef = useRef(unifiedExclusions);
  useEffect(() => {
    const previous = previousConnectedAccountsRef.current;
    previousConnectedAccountsRef.current = connectedAccountsSignature;
    const exclusionsChanged = previousExclusionsRef.current !== unifiedExclusions;
    previousExclusionsRef.current = unifiedExclusions;
    if (!connectedAccountsGrew(previous, connectedAccountsSignature) && !exclusionsChanged) return;
    if (!isAuthenticated || !client) return;

    // Read the view at fire time: this effect is keyed on the account set, not
    // on the view, so the deps stay free of fast-changing state.
    const state = useEmailStore.getState();
    if (!state.isUnifiedView) return;
    const { unifiedRole, crossView } = state;
    if (!unifiedRole && !crossView) return;
    // An active search owns the list; re-running a browse fetch under it would
    // replace the user's results with the folder contents.
    if (state.searchQuery || !isFilterEmpty(state.searchFilters)) return;

    const isSameView = captureViewToken();
    void buildPopulatedUnifiedAccounts()
      .then((populated) => {
        // The user left the view while the accounts loaded (#1102).
        if (!isSameView()) return;
        return unifiedRole
          ? fetchUnifiedEmailsAction(populated, unifiedRole)
          : fetchCrossViewAction(populated, crossView!);
      })
      .catch(() => { /* per-account failures surface through unifiedErrors */ });
  }, [connectedAccountsSignature, unifiedExclusions, isAuthenticated, client, buildPopulatedUnifiedAccounts, fetchUnifiedEmailsAction, fetchCrossViewAction]);

  // Deep links (#733). Applies `/mail/folder|message|thread/<id>` - and the
  // legacy `?email=<id>` the push service worker used to emit - once the JMAP
  // session and the mailbox list are up. Runs at most once per mount: after
  // this, the URL is an output of the view (see buildMailUrl), not an input.
  const deepLinkHandledRef = useRef(false);
  const mailAppMountedRef = useRef(false);
  useEffect(() => { mailAppMountedRef.current = true; return () => { mailAppMountedRef.current = false; }; }, []);
  // Whether the list shows this plain folder of the active login, and nothing else.
  const isPlainFolderOpen = (mailboxId: string) => {
    const state = useEmailStore.getState();
    return !state.viewingAccountId && isFolderLinkOpen(mailboxId, {
      selectedMailbox: state.selectedMailbox,
      isUnifiedView: state.isUnifiedView,
      isScheduledView: state.isScheduledView,
      selectedKeyword: state.selectedKeyword,
      hasSearch: !!state.searchQuery || !isFilterEmpty(state.searchFilters),
    });
  };
  // The folder a linked message opens beside, so the pane behind it shows real
  // context and "back" lands somewhere useful: the one that holds it, else its
  // account's Inbox. Only a folder of the message's own JMAP account
  // (`accountId`): folder ids repeat across accounts, and the open folder
  // decides the account of what is done to the open message. The list is
  // waited for after a switch of logins (`previous`: the one before), and read
  // again when it names none (yet).
  const folderForLinked = async (activeClient: Parameters<typeof fetchEmails>[0], email: Email, accountId: string, previous: Mailbox[] | null): Promise<Mailbox | undefined> => {
    const own = activeClient.getAccountId();
    const find = () => {
      const folders = useEmailStore.getState().mailboxes.filter((mb) => (mb.accountId ? mb.accountId === accountId : !mb.isShared && accountId === own));
      const holding = Object.keys(email.mailboxIds ?? {}).map((id) => folders.find((mb) => mb.id === id || mb.originalId === id));
      return holding.find(Boolean) ?? folders.find((mb) => mb.role === 'inbox');
    };
    if (previous) await freshMailboxes(previous);
    const listed = find();
    if (listed) return listed;
    await fetchMailboxes(activeClient);
    return find();
  };
  // Opens it in the same tick as the message, and its list loads after: the
  // message never stands beside another account's folder, nor beside a search
  // or a tag, which say something else about its account.
  const openFolderOfLinked = (activeClient: Parameters<typeof fetchEmails>[0], folder: Mailbox, email: Email) => {
    const opens = !isPlainFolderOpen(folder.id);
    if (opens) {
      setSearchQuery("");
      clearSearchFilters();
      selectAccountMailbox(null, folder.id);
      void fetchEmails(activeClient, folder.id);
    }
    // The rows of the folder before can be another account's, with the same
    // ids. Until its own come, the message is the only one. Not before the load
    // has begun: the change would be remembered as the list of the folder.
    // Also in a folder that was open already and is still loading.
    const state = useEmailStore.getState();
    if (hasOldRows(state) || (state.isLoading && (opens || state.emails.length === 0))) useEmailStore.setState(newList([email]));
  };
  // What a link names is on its way. Tells whether something else was opened
  // since, a folder, a tag, a login or another message: that one stays then.
  const beginLinkedOpen = () => {
    const folder = captureOpenFolder();
    const openSeq = ++emailOpenSeqRef.current;
    setLoadingEmail(true);
    return () => openSeq !== emailOpenSeqRef.current || !folder.ownsLoading();
  };
  const applyMailDeepLink = async (link: MailDeepLink, opts?: { onLoad?: boolean; replyText?: string; fromAddress?: boolean }) => {
    // The folder list before an account switch, if one happened: until the
    // new mailbox's folders arrive the store still holds these (or nothing).
    let switchedFrom: Mailbox[] | null = null;
    // A permalink can name the account it belongs to. Ids are only meaningful
    // within their account, so switch first - but only to a login that is
    // actually connected; we can't authenticate on someone's behalf. A push
    // notification names the login by its cookie slot.
    const linkAccountId = link.accountId ?? (link.slot !== undefined
      ? useAccountStore.getState().accounts.find((a) => a.cookieSlot === link.slot)?.id ?? `slot:${link.slot}`
      : undefined);
    // An address names the login of its message or conversation, and the
    // account it is in. One that names no login (written before addresses
    // did, copied from a single login's standard layout, or by hand) opens
    // nothing while several logins are signed in, in the Pro shell and in the
    // standard layout: through the active login its id can name another
    // message or conversation. With a single login it opens, as that login's.
    if (opts?.fromAddress && (link.kind === 'message' || link.kind === 'thread') && !linkAccountId
      && severalLogins()) {
      toast.error(t('account_routing.link_names_no_account'));
      return;
    }
    const switchesAccount = !!linkAccountId && linkAccountId !== useAuthStore.getState().activeAccountId;
    if (switchesAccount) {
      const startedOn = useAuthStore.getState().activeAccountId;
      const startedIn = useEmailStore.getState().selectedMailbox;
      const startedWith = useEmailStore.getState().selectedEmail?.id ?? null;
      // The login may still be reconnecting - a tapped notification reopens
      // the app and the logins come back one at a time - so wait for it
      // rather than calling a late mailbox unavailable.
      if (!(await waitForConnectedAccount(linkAccountId))) {
        toast.error(t('deep_link.account_unavailable'));
        return;
      }
      // The user moved on while the login reconnected: don't pull them away.
      if (!mailAppMountedRef.current
        || useAuthStore.getState().activeAccountId !== startedOn
        || useEmailStore.getState().selectedMailbox !== startedIn
        || (useEmailStore.getState().selectedEmail?.id ?? null) !== startedWith) return;
      switchedFrom = useEmailStore.getState().mailboxes;
      await switchAccount(linkAccountId);
      // Overtaken or failed: the folders on screen are not the link's account's.
      if (useAuthStore.getState().activeAccountId !== linkAccountId) return;
    }

    const activeClient = useAuthStore.getState().client;
    if (!activeClient) return;

    if (link.kind === 'folder') {
      const mailboxes = switchedFrom
        ? await freshMailboxes(switchedFrom)
        : useEmailStore.getState().mailboxes;
      const mailboxId = resolveFolderRef(
        link.ref,
        mailboxes,
        link.ownerAccountId === activeClient.getAccountId() ? undefined : link.ownerAccountId,
      );
      if (!mailboxId) {
        toast.error(t('deep_link.folder_not_found'));
        return;
      }
      // Reloading the page lands here with the folder the boot fetch has just
      // loaded; selecting it again re-fetched it under the loading overlay,
      // so the list flashed right after it appeared.
      if (opts?.onLoad && !switchesAccount && isPlainFolderOpen(mailboxId)) return;
      await handleMailboxSelect(mailboxId);
      return;
    }

    if (link.kind === 'message') {
      // In the Pro shell a message permalink opens as its own fullscreen
      // email tab - the tab body fetches the message and retitles itself.
      if (isEmbedded) {
        // Through the active login, from the account the link names (#1351),
        // else the login's own: the tab names the login, or it reads the id
        // through the mail list, which may hold another account's message
        // with that id.
        const loginId = useAuthStore.getState().activeAccountId ?? undefined;
        // A notification's Reply: the tab opens its composer once it has the message.
        if (link.reply) requestTabReply(loginId ?? null, link.id, opts?.replyText ?? await consumePendingReplyText(link.id));
        // A mention's notification: the conversation shows that note.
        if (link.note) requestNoteFocus(link.id, link.note);
        useProTabStore.getState().openEmailTab({
          accountId: link.ownerAccountId ?? '',
          ...(loginId ? { clientAccountId: loginId } : {}),
          emailId: link.id,
          mailboxId: null,
          title: t('common.loading'),
        });
        return;
      }
      const overtaken = beginLinkedOpen();
      try {
        // With the conversation in the reader, the message waits for it, as on
        // a click: shown alone first, it would move down once it came. Alone
        // too, it opens with its folder only.
        const withConversation = readerConversationView && !cursorOnly;
        // A link without an owner is to the login's own account: the store
        // is told so, or a listed row with the id from another account is
        // taken for it.
        const owner = link.ownerAccountId ?? activeClient.getAccountId();
        const email = await fetchEmailContent(activeClient, link.id, owner, { select: false });
        const folder = email ? await folderForLinked(activeClient, email, owner, switchedFrom) : undefined;
        if (overtaken()) return;
        if (!email || !folder) {
          toast.error(t('deep_link.message_not_found'));
          return;
        }
        if (withConversation) {
          // The conversation of the link's account, not of the folder on screen.
          const source: EmailBlobContext = {
            client: activeClient, clientAccountId: useAuthStore.getState().activeAccountId ?? undefined,
            accountId: owner === activeClient.getAccountId() ? undefined : owner,
          };
          const conversation = await Promise.race([
            loadMvConversation(email, activeClient, source),
            new Promise<undefined>((resolve) => setTimeout(() => resolve(undefined), MV_CONVERSATION_WAIT_MS)),
          ]);
          if (overtaken()) return;
          if (conversation !== undefined) {
            setMvConversationResult(conversation ? { emails: conversation, source, threadId: email.threadId } : null);
            mvConversationSettledRef.current = {
              emailId: email.id, threadId: email.threadId, client: source.client, accountId: source.accountId,
            };
          }
        }
        openFolderOfLinked(activeClient, folder, email);
        selectEmail(email);
        // A mention's notification: the conversation shows that note.
        if (link.note) requestNoteFocus(email.id, link.note);
        if (link.fullscreen && !isMobile) setFullscreenReading(true);
        if (isMobile) {
          closePhoneConversation();
          setActiveView('viewer');
        }
        if (link.reply) {
          // A notification's Reply.
          setPendingNotificationReply({ login: readerLoginOf(email), emailId: email.id, text: opts?.replyText ?? await consumePendingReplyText(email.id) });
        }
      } finally {
        if (!overtaken()) setLoadingEmail(false);
      }
      return;
    }

    // Conversation. One fetch serves both layouts: mobile opens the dedicated
    // conversation view, desktop opens the newest message of the thread (which
    // is what clicking a thread in the list does there).
    const openSeq = ++conversationOpenSeqRef.current;
    const source: EmailBlobContext = {
      client: activeClient, clientAccountId: useAuthStore.getState().activeAccountId ?? undefined,
      accountId: link.ownerAccountId,
    };
    // The own account when the link names none (as for a message).
    const owner = link.ownerAccountId ?? activeClient.getAccountId();
    const overtaken = beginLinkedOpen();
    try {
      const threadEmails = await activeClient.getThreadEmails(link.id, link.ownerAccountId);
      const [group] = groupEmailsByThread(threadEmails);
      const folder = group ? await folderForLinked(activeClient, group.latestEmail, owner, switchedFrom) : undefined;
      if (openSeq !== conversationOpenSeqRef.current || overtaken()) return;
      if (!group || !folder) {
        toast.error(t('deep_link.thread_not_found'));
        return;
      }
      if (isMobile) {
        openFolderOfLinked(activeClient, folder, group.latestEmail);
        conversationFolderRef.current = captureOpenFolder();
        setConversationThread(group);
        setConversationBlobSource(source);
        setConversationEmails(threadEmails);
        setActiveView('viewer');
      } else {
        const email = await fetchEmailContent(activeClient, group.latestEmail.id, owner, { select: false });
        if (!email || overtaken()) return;
        openFolderOfLinked(activeClient, folder, email);
        selectEmail(email);
      }
    } finally {
      if (!overtaken()) setLoadingEmail(false);
    }
  };

  // Held in a ref rather than memoised: the handlers it calls (notably
  // handleMailboxSelect) are rebuilt every render and close over the client and
  // mailbox list, so a memoised copy would still be holding the empty
  // first-render ones by the time the session is up and the link is applied.
  const applyMailDeepLinkRef = useRef(applyMailDeepLink);
  applyMailDeepLinkRef.current = applyMailDeepLink;

  // Pro shell only: this MailApp stays mounted for the whole session, so the
  // mount-time consume below never sees a link that arrives later (an in-app
  // navigation ProInterfaceRedirect intercepts). Subscribe for live delivery.
  // Embedded-only: during a cold-load redirect the standard instance renders
  // briefly and must not steal the link parked for the Pro one.
  useEffect(() => {
    if (!isEmbedded) return;
    return subscribePendingDeepLink('mail', (segments, search) => {
      const link = parseMailPath(segments, new URLSearchParams(search ?? window.location.search));
      if (link) void applyMailDeepLinkRef.current(link, { fromAddress: true });
    });
  }, [isEmbedded]);

  // Leaving fullscreen reading: once nothing is open in the viewer any more
  // (message closed, composer closed), fall back to the normal layout.
  useEffect(() => {
    if (fullscreenReading && !selectedEmail && !showComposer && !conversationThread) {
      setFullscreenReading(false);
    }
  }, [fullscreenReading, selectedEmail, showComposer, conversationThread]);

  // Keep the `?view=fullscreen` marker in step with the toggle. The history
  // keeper only rewrites the URL when the nav snapshot (mailbox/message)
  // changes, so toggling fullscreen on an open message would otherwise leave
  // the address bar - and any reload of it - on the normal view.
  useEffect(() => {
    if (typeof window === "undefined") return;
    if (isEmbedded || proInterfaceActive) return;
    const { pathname, search } = window.location;
    const params = new URLSearchParams(search);
    const has = params.get("view") === "fullscreen";
    const want = fullscreenReading && /\/mail\/message\//.test(pathname);
    if (want === has) return;
    if (want) params.set("view", "fullscreen");
    else params.delete("view");
    const qs = params.toString();
    window.history.replaceState(window.history.state, "", `${pathname}${qs ? `?${qs}` : ""}`);
  }, [fullscreenReading, isEmbedded, proInterfaceActive, selectedEmail]);

  // The URL keeper below (useBrowserNavigation) rewrites the address bar as
  // soon as the view initializes - long before the deep-link effect gets to
  // run (it waits for the session and mailbox list) - which strips one-shot
  // entry params like `?view=fullscreen`. Capture the query the page was
  // actually opened with on first client render.
  const initialSearchRef = useRef<string | null>(null);
  if (initialSearchRef.current === null && typeof window !== "undefined") {
    initialSearchRef.current = initialLinkSearch('mail');
  }
  // Opened from inside the app (router.push), the first render still sees the
  // address of the page left behind: the link's account would be lost. Next
  // writes the new one in an insertion effect of the same commit, so a layout
  // effect reads it, before the URL keeper's passive effect rewrites it.
  useLayoutEffect(() => {
    initialSearchRef.current = initialLinkSearch('mail');
  }, []);

  useEffect(() => {
    if (deepLinkHandledRef.current) return;
    // The standard page that renders while the Pro shell takes over leaves
    // the address to the shell's own mail surface, which gets it through the
    // handoff: opened here it would be read through the active login, opened
    // in the reader and marked read before the shell decides about it.
    if (proTakingOver) return;
    if (!isAuthenticated || !client) return;
    if (mailboxes.length === 0) {
      // The account has no folders to open the link in: stop holding the reader open for it.
      if (initialMailLoadDone) setDeepLinkPane(null);
      return;
    }
    if (!initialMailLoadDone) return;

    // Inside the Pro shell the route is /pro, so the link arrives through the
    // handoff the redirect parked it in rather than as route params. Its query
    // comes with it: the address bar may have none left by the first render.
    const parked = linkSegments ? null : consumePendingDeepLinkEntry('mail');
    if (parked?.search) initialSearchRef.current = parked.search;
    const params = new URLSearchParams(initialSearchRef.current ?? window.location.search);
    const segments = linkSegments ?? parked?.segments ?? [];
    const link = parseMailPath(segments, params);
    const openLatestUnread = params.get('openLatestUnread') === '1';

    if (!link && !openLatestUnread) {
      deepLinkHandledRef.current = true;
      setDeepLinkPane(null);
      return;
    }

    // The generic "New mail" toast (the preview API failed, so the worker
    // couldn't name a message) needs the inbox loaded before it can pick the
    // newest unread. Bail and let the effect re-run once `emails` arrives.
    if (!link && openLatestUnread && emails.length === 0) return;

    deepLinkHandledRef.current = true;

    if (link) {
      void applyMailDeepLinkRef.current(link, { onLoad: true, fromAddress: true }).finally(() => setDeepLinkPane(null));
      return;
    }

    // emails are sorted receivedAt-desc, so the first unread is the newest.
    const newestUnread = emails.find(e => !e.keywords?.$seen);
    if (newestUnread) {
      selectEmail(newestUnread);
    }
  }, [isAuthenticated, client, mailboxes.length, emails, linkSegments, initialMailLoadDone, selectEmail, proTakingOver]);

  // The cursor only exists in Mountain View's desktop list. Narrower, the row it
  // is on would open in the reading pane as if it had been picked.
  useEffect(() => {
    if (mvShell || !cursorOnly) return;
    setCursorOnly(false);
    selectEmail(null);
  }, [mvShell, cursorOnly, selectEmail, setCursorOnly]);

  // A message opens only while its folder is open. Another one opened has
  // emptied the reader: what is there now stays, and gets its body if it
  // still lacks it. One that went away by itself leaves the emptying to this.
  const folderLeft = (folder: OpenFolder) => {
    const { selectedEmail: shown, isLoadingEmail: loads } = useEmailStore.getState();
    if (folder.ownsLoading()) {
      abandonOpenEmail(null);
      setActiveView("list");
      return;
    }
    const nowClient = useAuthStore.getState().client;
    if (shown && !shown.bodyValues && !loads && nowClient) fetchShownBody(shown, nowClient);
  };
  // The body of a message the store put in the reader without one (the
  // neighbour after a delete, archive or move). The answer belongs to that
  // message only: one opened since owns the reader, one the store moved on to
  // is asked for in its place, and a reader closed meanwhile stays closed.
  // Asked for again (away and back), only the newest answer counts.
  const shownBodySeqRef = useRef(0);
  const fetchShownBody = (email: Email, fetchClient: NonNullable<typeof client>) => {
    const openSeq = emailOpenSeqRef.current;
    const bodySeq = ++shownBodySeqRef.current;
    const folder = captureOpenFolder();
    const key = emailKeyFor(email);
    setLoadingEmail(true);
    void fetchEmailContent(fetchClient, email.id, undefined, { select: false }).then((full) => {
      if (openSeq !== emailOpenSeqRef.current || bodySeq !== shownBodySeqRef.current) return;
      if (!folder.stillOpen()) return folderLeft(folder);
      const shown = useEmailStore.getState().selectedEmail;
      if (shown && emailKeyFor(shown) !== key && !shown.bodyValues) return fetchShownBody(shown, fetchClient);
      if (full && shown && emailKeyFor(shown) === key) useEmailStore.setState({ selectedEmail: full });
      setLoadingEmail(false);
    });
  };

  // Auto-fetch full email content when an email is auto-selected (e.g. after delete/archive)
  useEffect(() => {
    if (!selectedEmail || !client) return;
    // If the email lacks bodyValues, it was auto-selected from the list and needs full content.
    // Skip when handleEmailSelect already started a fetch (it sets isLoadingEmail before
    // calling selectEmail on the stub), to avoid a duplicate request.
    // Another login can show a message with the same id.
    if (!selectedEmail.bodyValues && !useEmailStore.getState().isLoadingEmail) fetchShownBody(selectedEmail, client);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedEmail?.id, selectedEmail?.sourceClientAccountId, selectedEmail?.sourceAccountId, client]);

  // The phone conversation's Report spam / Not spam, as in the list: not on
  // your own outgoing mail.
  const conversationRole = mailboxes.find(m => m.id === selectedMailbox)?.role ?? (isUnifiedView ? (unifiedRole ?? undefined) : undefined);
  const conversationInJunk = conversationRole === 'junk';
  const conversationSpamApplicable = !['sent', 'drafts', 'scheduled'].includes(conversationRole || '');
  // The folder ⋮ of the list is the open folder's, whichever login's it is.
  const openFolder = viewMailboxes.find(m => m.id === selectedMailbox);
  const openFolderRole = openFolder?.role ?? (isUnifiedView ? (unifiedRole ?? undefined) : undefined);
  // Emptying is offered where it is the usual thing to do: Spam and Trash.
  const folderIsEmptyable = openFolderRole === 'junk' || openFolderRole === 'trash';
  // Stable handlers for the list header's folder ⋮, so it (memoized) doesn't
  // re-render with every render of the mail app; they read the latest state.
  const folderMenuLatest = useRef({ markRead: () => {}, markAllRead: () => {}, empty: () => {} });
  folderMenuLatest.current = {
    markRead: () => { if (selectedMailbox) void handleMarkFolderRead(selectedMailbox); },
    markAllRead: () => { void handleMarkAllFoldersRead(); },
    empty: () => { if (selectedMailbox) void handleEmptyFolderFromContextMenu(selectedMailbox); },
  };
  const folderMenuMarkRead = useCallback(() => folderMenuLatest.current.markRead(), []);
  // "Mark folder as read" is greyed out with nothing unread in the open folder.
  const selectedFolderHasUnread = openFolder?.unreadEmails !== 0;
  const folderMenuMarkAllRead = useCallback(() => folderMenuLatest.current.markAllRead(), []);
  const folderMenuEmpty = useCallback(() => folderMenuLatest.current.empty(), []);

  // Handle mark-as-read with delay based on settings
  useEffect(() => {
    // Clear any existing timeout when email changes
    if (markAsReadTimeoutRef.current) {
      debug.log('email', '[Mark as Read] Clearing previous timeout');
      clearTimeout(markAsReadTimeoutRef.current);
      markAsReadTimeoutRef.current = null;
    }

    // Only set timeout if there's a selected email, it's unread, and we have a client
    if (!selectedEmail || !client || selectedEmail.keywords?.$seen || isScheduledView) {
      return;
    }

    // A Mountain View cursor is not a read receipt: the mail is only marked once it is
    // actually opened. Leaving Mountain View's width drops the cursor below, so it
    // still counts in the render that notices.
    if (cursorOnly) {
      return;
    }

    // Get current setting value
    const markAsReadDelay = useSettingsStore.getState().markAsReadDelay;
    debug.log('email', '[Mark as Read] Delay setting:', markAsReadDelay, 'ms for email:', selectedEmail.id);

    // The server may refuse (a shared folder without the right to set seen);
    // the message then just stays unread.
    const markRead = () => markAsRead(client, selectedEmail.id, true, emailKeyFor(selectedEmail)).catch((error) => {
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
  }, [selectedEmail?.id, isScheduledView, mvShell, cursorOnly]);

  // New mail: the sound, the screen reader count and the visual alert, all
  // silenced by Do not disturb.
  useNewMailAlerts();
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

  // Move focus into the sidebar when it opens as an overlay, and back to the
  // toggle when it closes, so keyboard and screen reader users end up where the
  // `aria-expanded` state says they should (#721).
  const appRootRef = useRef<HTMLDivElement>(null);
  // Pro can mount two mail panes at once, so the sidebar id must be per-instance.
  const sidebarId = useId();
  const listHeadingId = useId();
  // The phone drawer keeps Tab inside until it closes, Escape closes it, and
  // the focus goes back to the toggle however it closes (Escape, X, a pick,
  // the scrim), unless it has moved on to something outside the drawer. The
  // toggle lives in whichever MobileHeader the current view renders, so it is
  // looked up inside this app instance when the one that opened it is gone.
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
  const handleFolderDrawerChange = useCallback((close: (() => void) | null) => {
    setCloseFolderDrawer(() => close);
  }, []);

  // The message a composer session answers, pinned when the session starts.
  // Mountain View keeps its compose window open while other mail is read
  // (#1229), so the open message is no longer the one being replied to.
  const composerSourceEmail = usePinnedPerSession(composerSessionId, selectedEmail);
  // Its login and account, pinned too: the folder open at send time may hold
  // another account's message under the same id.
  const composerSource = usePinnedPerSession(composerSessionId, selectedEmail ? emailWriteSource(selectedEmail, client) : undefined);
  const handedOffToSession = handedOffSource?.session === composerSessionId ? handedOffSource : null;
  const answeredEmailId = handedOffToSession ? handedOffToSession.emailId : composerSourceEmail?.id;
  const answeredEmailSource = handedOffToSession ? handedOffToSession.source : composerSource;

  // "File in folder" (lib/outgoing/file-with-original.ts): the folders of
  // the answered message's account, offered in a reply or forward.
  const fileInOwnFolders = useEmailStore((state) => state.mailboxes);
  const fileInLoginFolders = useEmailStore((state) => state.accountMailboxes);
  const composerFileMode = pendingDraft?.mode ?? composerMode;
  const composerFileTargets = useMemo(() => {
    if (!answeredEmailId || !(composerFileMode === 'reply' || composerFileMode === 'replyAll' || composerFileMode === 'forward')) return undefined;
    const login = answeredEmailSource?.clientAccountId;
    const offered = moveFoldersFor([{ sourceClientAccountId: login }]);
    if (offered.unavailable) return undefined;
    const sourceClient = login ? loginClientOf(login) : client;
    if (!sourceClient) return undefined;
    return fileWithOriginalTargets(offered.mailboxes, answeredEmailSource?.accountId, sourceClient.getAccountId());
    // The folder lists are read through moveFoldersFor; listed so a change shows.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [answeredEmailId, answeredEmailSource, composerFileMode, client, fileInOwnFolders, fileInLoginFolders]);

  const popoutsOn = usePopoutsAvailable();

  // What the composer answers: the draft's own, or the message it was opened on.
  const inlineComposerReplyTo = pendingDraft !== null ? pendingDraft.replyTo : (composerSourceEmail ? {
    from: composerSourceEmail.from,
    replyToAddresses: composerSourceEmail.replyTo,
    to: composerSourceEmail.to,
    cc: composerSourceEmail.cc,
    bcc: composerSourceEmail.bcc,
    deliveredTo: deliveryAddresses(composerSourceEmail.headers),
    subject: composerSourceEmail.subject,
    phishingMarked: phishingMarkedNow(composerSourceEmail),
    ...getQuoteBodies(composerSourceEmail),
    receivedAt: composerSourceEmail.receivedAt,
    // The login that holds the message, so the reply
    // defaults to that account's identity (#1104).
    accountId: composerSourceEmail.sourceClientAccountId ?? viewingAccountId ?? undefined,
    sourceAccountId: composerSourceEmail.sourceAccountId ?? (composerMode === 'forward' ? composerSource?.accountId : undefined),
    sourceClientAccountId: composerSourceEmail.sourceClientAccountId ?? (composerMode === 'forward' ? composerSource?.clientAccountId : undefined),
    attachments: composerSourceEmail.attachments,
    messageId: composerSourceEmail.messageId,
    inReplyTo: composerSourceEmail.inReplyTo,
    references: composerSourceEmail.references,
    keywords: composerSourceEmail.keywords,
    // Its label, for the reply's or forward's classification label.
    headers: labelSourceHeaders(composerSourceEmail.headers),
    quoteHeaderHtml: composerQuoteHeader?.html,
    quoteHeaderText: composerQuoteHeader?.text,
    quoteWrapInBlockquote: composerQuoteHeader?.wrapInBlockquote,
  } : undefined);

  // "Always write messages in a new window" (desktop app): a composer opening here opens in
  // a window of its own instead. Before paint, so it never shows here first. Should the
  // window not show it, it opens here after all. Pro's tabs go through openComposeTab.
  useLayoutEffect(() => {
    if (!showComposer) {
      composerHereSessionRef.current = null;
      return;
    }
    if (isEmbedded) return;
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
        setPendingDraft(kept.draft);
        setComposerPrefill(kept.prefill);
        setComposerInitialFiles(kept.files);
        setComposerQuoteHeader(kept.quoteHeader);
        setShowComposer(true);
        if (isMobile) setActiveView('viewer');
        toast.error(t('pwaWindows.window_not_ready'));
      },
    });
    if (!opened) {
      composerHereSessionRef.current = session;
      return;
    }
    setShowComposer(false);
    setComposerMode('compose');
    setComposerDraftText('');
    setPendingDraft(null);
    setComposerPrefill(null);
    setComposerInitialFiles(null);
    setComposerQuoteHeader(null);
    if (isMobile && !useEmailStore.getState().selectedEmail) setActiveView('list');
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
  // Text from a closing pop-out that couldn't be saved: the "Continue draft"
  // slot, once it is free.
  useEffect(() => {
    const adopt = () => {
      if (pendingDraft || showComposer) return;
      const draft = takeRescuedDraft();
      if (draft) setPendingDraft(draft);
    };
    adopt();
    return onRescuedDraft(adopt);
  }, [pendingDraft, showComposer]);
  const composerPopOut = () => {
    const target = openComposerWindow(activeAccountId);
    if (!target) return null;
    return {
      cancel: target.cancel,
      handOver: (state: ComposerDraftData) => target.handOver({
        mode: state.mode,
        replyTo: state.replyTo,
        initialData: state,
        sourceEmailId: composerSourceEmail?.id,
        sourceEmailSource: composerSource,
        composeFromAccountEmail: resolveComposeAccountEmail(
          mailboxes,
          selectedMailbox,
          useAccountStore.getState().getAccountById(viewingAccountId ?? activeAccountId ?? '')?.email,
        ),
      }),
    };
  };

  const handleEmailSend = async (data: {
    to: string[];
    cc: string[];
    bcc: string[];
    subject: string;
    body: string;
    htmlBody?: string;
    draftId?: string;
    /** JMAP account `draftId` lives in, when not the own one. */
    draftAccountId?: string;
    fromEmail?: string;
    fromName?: string;
    identityId?: string;
    /** Local account owning the selected identity, when it came from the
     *  cross-account From dropdown (more than one connected account). */
    localAccountId?: string;
    envelopeMailFrom?: string;
    attachments?: Array<{ blobId: string; name: string; type: string; size: number; disposition?: 'attachment' | 'inline'; cid?: string }>;
    inReplyTo?: string[];
    references?: string[];
    delayedUntil?: string;
    requestReadReceipt?: boolean;
    requestDsn?: boolean;
    requireTls?: boolean;
    priority?: MessagePriority;
    headers?: Record<string, string>;
    labelHeaders?: Record<string, string>;
    composerId?: string;
    keywords?: string[];
    fileInMailboxId?: string;
  }, composerState?: ComposerDraftData) => {
    // Nothing is sent: the composer keeps what only goes once the mail is out.
    if (!client) return false;

    // Sending from an identity that belongs to another connected account has
    // to go through that account's own client: the identity id is only valid
    // on its own server, and an unknown id makes the server fall back to the
    // active account's primary identity - which then signs the message with
    // the wrong DKIM key (#461). The draft was saved against the same account.
    const sendClient = data.localAccountId ? loginClientOf(data.localAccountId) : client;
    // That login has no client: nothing leaves through another login, which
    // would send it as its own user. The composer keeps the message.
    if (!sendClient) {
      toast.error(t('notifications.error_sending'), t('notifications.not_connected'));
      return false;
    }

    // Separates "the submission failed" from "a follow-up step failed". Only the
    // former may propagate: the composer treats a resolved onSend as a delivered
    // message and wipes its fields, so swallowing a real send failure here lost
    // the user's message without so much as a toast (#702).
    let submitted = false;

    // The composer closes at once and "Sending…" shows meanwhile. A send that
    // fails comes back through onSendFailed, which opens the composer again.
    setShowComposer(false);
    setPendingDraft(null);
    if (isMobile && !useEmailStore.getState().selectedEmail) setActiveView('list');
    const progress = startSendProgress({
      sending: t('compose_send.sending'),
      sent: t('compose_send.sent'),
      view: t('compose_send.view'),
    });

    try {
      const effectiveMode = pendingDraft?.mode ?? composerMode;
      const originalEmailId = answeredEmailId;

      const result = await sendEmail(sendClient, data.to, data.subject, data.body, data.cc, data.bcc, data.identityId, data.fromEmail, data.draftId, data.fromName, data.htmlBody, data.attachments, data.inReplyTo, data.references, data.delayedUntil, data.envelopeMailFrom, composerSendOptions(data));
      submitted = true;
      announceSent(result, data);
      // "Sent" with View. A delayed or scheduled send gets the undo toast, and
      // a filing error, a refused recipient or the offline outbox say so themselves.
      if (result.scheduled || result.filingError || result.rejectedRecipients?.length || result.queued) {
        progress.dismiss();
      } else {
        const sentId = result.emailId;
        const ownerAccountId = result.emailAccountId && result.emailAccountId !== sendClient.getAccountId() ? result.emailAccountId : undefined;
        // "View" names the login the message went out through: by the time
        // it is clicked another login may be the active one, where the id is
        // another message.
        const sentLogin = data.localAccountId ?? useAuthStore.getState().activeAccountId ?? undefined;
        progress.sent(sentId && sendClient === client
          ? () => void applyMailDeepLinkRef.current({ kind: 'message', id: sentId, ownerAccountId, ...(sentLogin ? { accountId: sentLogin } : {}) })
          : undefined);
      }
      // Sending an edited draft destroys it server-side - and every autosave
      // before that already replaced it under a fresh id (createDraft is a
      // destroy+create). If the email on display is the draft this session
      // was opened from, or its latest autosaved successor, clear the
      // selection like a delete does.
      if (selectedEmail && (selectedEmail.id === data.draftId || selectedEmail.id === pendingDraft?.draftId)) {
        selectEmail(null);
      }
      // On a phone the composer takes over the reading pane. With no message
      // open behind it, that pane is empty and has no way back to the list.
      if (isMobile && !useEmailStore.getState().selectedEmail) setActiveView('list');
      if (result.filingError) {
        // The mail went out, but a post-send step (filing to Sent /
        // removing the old draft) was rejected - warn instead of staying
        // silent, so a stale draft row is not mistaken for a failed send
        // and re-sent (#592).
        toast.warning(t('email_composer.send_filing_warning'));
      }
      if (result.rejectedRecipients?.length) {
        // The server refused some recipients while accepting the rest; no
        // bounce will follow for these, so this is the only notice (#1123).
        toast.warning(t('email_composer.send_some_recipients_rejected'), {
          message: formatRejectedRecipients(result.rejectedRecipients),
          duration: 15000,
        });
      }
      // Mark the original email with $answered or $forwarded keyword. Route the
      // write to the email's own account so the flag lands on shared/group-mailbox
      // messages instead of being dropped against the reaching account. (#281)
      // This runs before the scheduled early-return: the undo-send delay is a
      // HOLDFOR submission, so `scheduled` is true for every delayed send and
      // the flag was never set. (#985)
      // In the Undo window the flag waits until the message really goes, and
      // Undo brings the composer back as it was, where it was (mail-p2-8).
      const answeredSource = answeredEmailSource;
      const markAnswered = async () => {
        if (!originalEmailId || !(effectiveMode === 'reply' || effectiveMode === 'replyAll' || effectiveMode === 'forward')) return;
        const keyword = effectiveMode === 'forward' ? '$forwarded' : '$answered';
        try {
          await useEmailStore.getState().markEmailKeyword(client, originalEmailId, keyword, answeredSource);
        } catch (e) {
          debug.error(`Failed to set ${keyword} keyword:`, e);
        }
      };
      // "File in folder": the reply goes into the folder too, and the
      // original moves there. Like the flag, only once the message has gone.
      const fileFolder = data.fileInMailboxId ? composerFileTargets?.find(m => m.id === data.fileInMailboxId) : undefined;
      const fileWithOriginal = async () => {
        if (!fileFolder || !originalEmailId) return;
        // The logins as they were at the send, as `client` is: once the Undo
        // time is over, another one may be the active one.
        const originalLogin = answeredSource?.clientAccountId ?? activeAccountId ?? undefined;
        const originalClient = answeredSource?.clientAccountId ? loginClientOf(answeredSource.clientAccountId) : client;
        if (!originalClient) return;
        const originalAccountId = answeredSource?.accountId && answeredSource.accountId !== originalClient.getAccountId()
          ? answeredSource.accountId : undefined;
        const sendLogin = data.localAccountId ?? activeAccountId ?? undefined;
        const filed = await fileReplyWithOriginal({
          folder: fileFolder,
          client: originalClient,
          accountId: originalAccountId,
          reply: result.emailId ? { id: result.emailId, accountId: result.emailAccountId, sameLogin: sendLogin === originalLogin } : undefined,
          moveOriginal: async () => {
            const store = useEmailStore.getState();
            // In the list on screen: moved like any other move, so the row goes
            // and plugins hear of it. Otherwise straight by its id. By login and
            // account: another folder may be listed by now, whose ids are the same.
            const row = originalLogin && store.emails.find(
              sourceRowMatcher(store, originalEmailId, originalLogin, originalAccountId ?? originalClient.getAccountId()));
            if (row) return store.moveToMailboxCrossAware(originalClient, originalEmailId, fileFolder.id, emailKeyFor(row));
            await originalClient.moveEmail(originalEmailId, fileFolder.originalId ?? fileFolder.id, originalAccountId);
            return true;
          },
        });
        const folderName = getMailboxPath(fileFolder, composerFileTargets ?? []);
        if (!filed.originalMoved || (result.emailId && !filed.replyFiled && !filed.replyElsewhere)) {
          toast.warning(t('email_composer.file_in_failed', { folder: folderName }));
        } else if (filed.replyElsewhere) {
          toast.info(t('email_composer.file_in_reply_elsewhere', { folder: folderName }));
        }
      };
      // "Archive after replying": bound now to the login the original was
      // read through, and run with the flag, so an undone send archives
      // nothing. Not with "File in folder", which already moves it.
      const archivePlan = fileFolder ? null : planArchiveAfterReply({
        mode: effectiveMode,
        email: composerSourceEmail,
        emailId: originalEmailId,
        client: answeredSource?.clientAccountId ? loginClientOf(answeredSource.clientAccountId) : client,
        accountId: answeredSource?.accountId,
      });
      // Kept in the offline outbox: the reply hasn't gone, so the original stays.
      if (archivePlan && result.queued) toast.info(t('email_composer.archive_after_reply_queued'));
      const answerAndFile = async () => {
        await markAnswered();
        await fileWithOriginal();
        if (archivePlan && !result.queued) await archiveAfterReply(archivePlan);
      };
      const held = holdSend(result, {
        answer: answerAndFile,
        origin: composerState ? { kind: 'composer', state: composerState, sourceEmailId: originalEmailId } : undefined,
      });
      if (!held) await answerAndFile();
      if (effectiveMode === 'reply' || effectiveMode === 'replyAll') {
        const replied = composerSourceEmail?.id === originalEmailId ? composerSourceEmail : null;
        echoSentReply(replied, {
          emailId: result.emailId, to: data.to, cc: data.cc, subject: data.subject, text: data.body,
          fromEmail: data.fromEmail, fromName: data.fromName,
        });
      }

      const refreshRepliedThreadAfterSend = async (emailId: string | undefined) => {
        if (!emailId || !client) return;
        try {
          // The answered message's own conversation, by the login and
          // account the reply was written to (refreshRepliedThread).
          await refreshRepliedThread(emailId, answeredSource, client);
        } catch (e) {
          debug.error('Failed to refresh replied thread after send:', e);
        }
      };

      if (result.scheduled) {
        await refreshScheduledMetadata(client);
        if (isScheduledView) {
          await fetchScheduledEmails(client);
        } else {
          await refreshCurrentMailbox(client);
        }
        await refreshRepliedThreadAfterSend(originalEmailId);
        return;
      }

      // Refresh the current mailbox to update the UI
      if (!isScheduledView) {
        await refreshCurrentMailbox(client);
        await refreshRepliedThreadAfterSend(originalEmailId);
      }
    } catch (error) {
      console.error("Failed to send email:", error);
      if (submitted) progress.sent();
      else progress.dismiss();
      // Post-send bookkeeping - refreshing Sent, flagging the original as
      // answered, re-reading the thread - is cosmetic once the mail is out.
      if (!submitted) throw error;
    }
  };

  // Build the quote header for a reply/forward open, running it through the
  // emailHooks.onBuildQuoteHeader transform so plugins can replace it. Stores
  // the result in composerQuoteHeader; the render site spreads it into
  // EmailComposer.replyTo. Errors fall back to the composer's built-in
  // header (state set to null).
  const prepareComposerQuoteHeader = useCallback(async (
    email: Email | null,
    mode: 'reply' | 'replyAll' | 'forward',
  ) => {
    if (!email) { setComposerQuoteHeader(null); return; }
    try {
      const replyTargets = (email.replyTo?.length
        ? email.replyTo
        : email.from ?? []).filter(r => r.email).map(r => r.email!);
      const newTo = mode === 'reply'
        ? replyTargets
        : mode === 'replyAll'
          ? [...replyTargets, ...(email.to ?? []).filter(r => r.email).map(r => r.email!)]
          : [];
      const newCc = mode === 'replyAll'
        ? (email.cc ?? []).filter(r => r.email).map(r => r.email!)
        : [];
      const header = await buildQuoteHeader({
        mode,
        email: {
          from: email.from,
          to: email.to,
          cc: email.cc,
          subject: email.subject,
          receivedAt: email.receivedAt,
        },
        newTo,
        newCc,
        locale: getEffectiveLocale(),
        timeFormat: useSettingsStore.getState().timeFormat,
        unknownLabel: tCommon('unknown'),
        labels: {
          formatReplyLine: (vars) => tQuote('reply_line', vars),
          forwardedSeparator: tQuote('forwarded_separator'),
          fromLabel: tQuote('from_label'),
          dateLabel: tQuote('date_label'),
          subjectLabel: tQuote('subject_label'),
          // A forward says who the message went to, as Gmail and Outlook do.
          toLabel: tComposeWords('forward_to_label'),
          ccLabel: tComposeWords('forward_cc_label'),
        },
      });
      setComposerQuoteHeader(header);
    } catch (err) {
      console.warn('[quote-header] plugin transform failed; using default', err);
      setComposerQuoteHeader(null);
    }
  }, [tCommon, tQuote, tComposeWords]);

  // Force a clean composer remount on every fresh entry point so prior
  // compose state can't bleed into the new session (#329 C). The composer is
  // keyed on composerSessionId, and pendingDraft would otherwise pin the
  // composer to a stale draft from a discarded reply.
  const startFreshComposerSession = useCallback(() => {
    setComposerSessionId(id => id + 1);
    setPendingDraft(null);
  }, []);

  // A new message, from every Compose and New message there is.
  const handleCompose = async (onOpen?: () => void) => {
    await closeOpenComposer();
    await withComposeGate('compose', {}, () => {
      startFreshComposerSession();
      setComposerMode('compose');
      setShowComposer(true);
      if (isMobile) setActiveView('viewer');
      onOpen?.();
    });
  };

  // A minimised composer's edits live only in pendingDraft. Before an
  // automatic sign-out it is opened again and saves them itself.
  useMinimisedComposerFlush(!showComposer && pendingDraft?.unsaved === true, () => {
    composerStaysHereRef.current = true;
    setShowComposer(true);
  });

  // The Trash of the folders on screen: a draft thrown away there keeps $draft (#1950).
  const viewTrashIds = () => new Set(mailboxesInView(useEmailStore.getState()).filter((mb) => mb.role === 'trash').map((mb) => mb.id));

  // Reply on a message with a reply draft opens that draft (compose-p2-6).
  // After a composer closed (it may have saved that very draft under a new
  // id) the drafts are read fresh.
  const resumeReplyDraft = async (open: Email | null, composerWasOpen: boolean, mode: 'reply' | 'replyAll' = 'reply'): Promise<boolean> => {
    if (!client || !open || open.keywords?.$draft || isScheduledView) return false;
    let found = replyDraft?.emailId === open.id ? replyDraft : null;
    // A phone's conversation holds its drafts in full.
    const phoneConversation = isMobile && conversationEmails.some((e) => e.id === open.id);
    if (composerWasOpen || phoneConversation) {
      const { client: threadClient, accountId, clientAccountId } = resolveEmailBlobContext(open, client);
      if (!threadClient) return false;
      const drafts = phoneConversation && !composerWasOpen
        ? conversationEmails
        : await threadDrafts(threadClient, open.threadId, accountId).catch(() => []);
      const draft = await findReplyDraft(drafts, open, (id) => threadClient.getEmail(id, accountId), viewTrashIds());
      found = draft ? {
        emailId: open.id, draft,
        source: { accountId, localAccountId: clientAccountId ?? activeAccountId ?? undefined },
      } : null;
    }
    if (!found || discardingDraftIdsRef.current.has(found.draft.id)) return false;
    await handleEditDraft(found.draft, found.source, { underMessage: true, replyAllTo: mode === 'replyAll' ? open : undefined });
    return true;
  };

  const handleReply = async (draftText?: string) => {
    const composerWasOpen = showComposer;
    await closeOpenComposer();
    // Only a string is text to start with: a click event handed on by a
    // button skipped the reply draft (compose-p3-3).
    if (typeof draftText !== 'string') draftText = undefined;
    if (!draftText && await resumeReplyDraft(selectedEmail, composerWasOpen)) return;
    if (selectedEmail) {
      const formerSelected = { ...selectedEmail };
      const enrichedEmail = await emailHooks.onBeforeComposeOpenToReply.transform(selectedEmail);
      selectEmail(enrichedEmail);
      const ok = await emailHooks.onBeforeReply.intercept({
        originalEmailId: selectedEmail.id,
        originalEmail: emailToReadView(selectedEmail),
        mode: 'reply' as const,
      });
      if (!ok){ 
        selectEmail(formerSelected);
        return;
      }
      await prepareComposerQuoteHeader(selectedEmail, 'reply');
    } else {
      setComposerQuoteHeader(null);
    }
    await withComposeGate('reply', { source: selectedEmail, body: draftText || '' }, () => {
      startFreshComposerSession();
      setComposerDraftText(draftText || "");
      setComposerMode('reply');
      setShowComposer(true);
      if (isMobile) setActiveView('viewer');
    });
  };

  /**
   * `source`: where the draft lives, given for a message whose send was just
   * undone or cancelled - the account it was sent from (a group or shared one
   * for mail sent from its identity) and the login that sent it.
   */
  // `underMessage`: a reply draft resumed from the message it answers docks
  // under that message, as a new reply does (compose-p2-6).
  const handleEditDraft = async (email?: Email, source?: DraftSource, { underMessage = false, replyAllTo }: { underMessage?: boolean; replyAllTo?: Email } = {}) => {
    if (!client) return;
    const draftCandidate = email && typeof email === 'object' && typeof email.id === 'string'
      ? email
      : selectedEmail;
    let draft = draftCandidate;
    if (!draft) return;
    await closeOpenComposer();

    // The login and account the draft lives in (resolveDraftSource). The
    // composer removes the old version there when it saves, sends or
    // discards: email ids repeat across accounts and servers, so another
    // account may hold an unrelated message under the same id.
    const place = resolveDraftSource(draft, {
      source,
      aggregate: isAggregateListView([draft]),
      mailbox: viewMailboxes.find(mb => mb.id === selectedMailbox),
      viewingAccountId,
      activeAccountId,
    });
    const { accountId } = place;
    const localAccountId = place.localAccountId ?? activeAccountId ?? undefined;
    const draftClient = place.localAccountId ? loginClientOf(place.localAccountId) : client;
    if (!draftClient) {
      toast.error(t('notifications.not_connected'));
      return;
    }

    // Read there every time, also with its body loaded: the list has no body
    // or Bcc, and only what is read there shows that the draft is in that place.
    const found = await draftClient.getEmail(draft.id, accountId);
    if (!found?.keywords?.$draft || !isSameMessage(draft, found)) {
      toast.error(t('deep_link.message_not_found'));
      return;
    }
    const version = draftVersionOf(found, { accountId, localAccountId });
    draft = await emailHooks.onBeforeEditDraft.transform({ ...found, sourceClientAccountId: draft.sourceClientAccountId, sourceAccountId: draft.sourceAccountId });

    const { bodyText } = getDraftComposerBody(draft);

    // The list the composer renders: the flat cross-account one when multi-account is on.
    const composerIdentities = multiAccountIdentities.enabled
      ? multiAccountIdentities.allIdentities
      : identities;

    const draftRecipients = (list: typeof draft.to) => (list ?? []).map(a => a.email).filter(Boolean);
    if (!(await withComposeGate('compose', {
      to: draftRecipients(draft.to),
      cc: draftRecipients(draft.cc),
      subject: draft.subject && draft.subject !== t('email_composer.no_subject') ? draft.subject : '',
      body: bodyText,
    }, () => {}))) return;

    // Increment session ID to force the composer to remount with fresh state,
    // even if it was already open (e.g. right-clicking a draft while composing).
    const nextSession = composerSessionRef.current + 1;
    setComposerSessionId(nextSession);
    setResumedReplySession(underMessage ? nextSession : null);
    const opened = composerDataFromDraft(draft, {
      accountId,
      localAccountId,
      version,
      identities: composerIdentities,
      noSubject: t('email_composer.no_subject'),
    });
    // Reply all on the message the draft answers: its other recipients join.
    setPendingDraft(replyAllTo
      ? withReplyAllRecipients(opened, {
          from: replyAllTo.from ?? undefined,
          replyToAddresses: replyAllTo.replyTo ?? undefined,
          to: replyAllTo.to ?? undefined,
          cc: replyAllTo.cc ?? undefined,
        }, ownReplyAddresses(composerIdentities.map((i) => i.email), [draftClient.getUsername?.()]))
      : opened);
    setComposerMode('compose');
    setShowComposer(true);
    if (isMobile) setActiveView('viewer');
  };

  // "Edit as new" on a sent message (#1781): a new composer filled in as the
  // message went out. The sent message stays as it is.
  const handleEditAsNew = async (email: Email) => {
    if (!client) return;
    await closeOpenComposer();
    const { localAccountId, accountId } = resolveDraftSource(email, {
      aggregate: isAggregateListView([email]),
      mailbox: viewMailboxes.find(mb => mb.id === selectedMailbox),
      viewingAccountId,
      activeAccountId,
    });
    const sentClient = localAccountId ? loginClientOf(localAccountId) : client;
    if (!sentClient) {
      toast.error(t('notifications.not_connected'));
      return;
    }
    // Read there every time, as a draft is: the list has no body, Bcc or attachment parts.
    const full = await sentClient.getEmail(email.id, accountId);
    if (!full || !isSameMessage(email, full)) {
      toast.error(t('deep_link.message_not_found'));
      return;
    }
    const sent: Email = { ...full, sourceClientAccountId: email.sourceClientAccountId, sourceAccountId: email.sourceAccountId };
    const composerIdentities = multiAccountIdentities.enabled
      ? multiAccountIdentities.allIdentities
      : identities;
    const opened = composerDataForEditAsNew(sent, {
      accountId,
      localAccountId,
      identities: composerIdentities,
      noSubject: t('email_composer.no_subject'),
    });
    const recipients = (list: typeof sent.to) => (list ?? []).map(a => a.email).filter(Boolean);
    if (!(await withComposeGate('compose', {
      to: recipients(sent.to),
      cc: recipients(sent.cc),
      subject: opened.subject,
      body: getDraftComposerBody(sent).bodyText,
    }, () => {}))) return;
    setComposerSessionId(composerSessionRef.current + 1);
    setResumedReplySession(null);
    setPendingDraft(opened);
    setComposerMode('compose');
    setShowComposer(true);
    if (isMobile) setActiveView('viewer');
  };

  const reportEditAsNewFailure = (error: unknown) => {
    console.error('Opening the sent message as a new one failed:', error);
  };

  /** When a scheduled message goes out, as the user reads times, if known. */
  // Reschedule from the list's menu, which does not wait for it: report here.
  const rescheduleListEmail = async (email: Email, delayedUntil: string) => {
    if (!client || !email.emailSubmissionId || !email.scheduledIdentityId) return;
    try {
      const result = await rescheduleScheduledEmail(client, email.emailSubmissionId, email.id, email.scheduledIdentityId, delayedUntil, email.scheduledAccountId);
      announceRescheduled(result, delayedUntil);
    } catch (error) {
      console.error('Failed to reschedule the scheduled send:', error);
      const { title, message } = rescheduleFailureToast(error, tViewer, tComposer, scheduledTime(email.scheduledSendAt));
      toast.error(title, message ? { message } : undefined);
    }
  };

  const scheduledTime = (sendAt: string | undefined) =>
    sendAt ? formatDateTime(sendAt, useSettingsStore.getState().timeFormat) : undefined;

  // R9: a reschedule says when the message goes out now.
  const announceRescheduled = (result: SendEmailResult, delayedUntil: string) => {
    const { kind, title, message } = rescheduledToast(result, tViewer, tComposer, formatScheduledSendAt(result.sendAt || delayedUntil, useSettingsStore.getState().timeFormat));
    toast[kind](title, message ? { message } : undefined);
  };

  const toastCancelFailure = (error: unknown, cancelFailedTitle: string) => {
    const { title, message } = cancelFailureToast(error, tViewer, cancelFailedTitle);
    toast.error(title, message ? { message } : undefined);
  };

  // The send is cancelled and the message back in Drafts by then.
  const reportDraftOpenFailure = (error: unknown) => {
    console.error('Cancelled the scheduled send, but opening the draft failed:', error);
  };

  // A draft that's only on this device, opened from the outbox: the server
  // doesn't list it, so nothing else can open it while online. Also the
  // "Draft saved" toast's Open (openKeptDraft); empty ids there mean the
  // login and account in use.
  const draftToOpen = useOfflineStore((s) => s.draftToOpen);
  useEffect(() => {
    if (!draftToOpen || !client) return;
    useOfflineStore.setState({ draftToOpen: null });
    const login = draftToOpen.account || undefined;
    const jmapAccount = draftToOpen.jmap || undefined;
    const draftClient = login ? loginClientOf(login) : client;
    if (!draftClient) {
      toast.error(t('notifications.not_connected'));
      return;
    }
    void draftClient.getEmail(draftToOpen.id, jmapAccount)
      .then((draft) => (draft ? handleEditDraft(draft, { accountId: jmapAccount, localAccountId: login }) : undefined))
      .catch((error) => console.error('Opening a draft kept on this device failed:', error));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- runs when the outbox asks, with the handler of that render
  }, [draftToOpen, client]);

  /**
   * "Cancel and edit" from the list or the viewer, neither of which waits for
   * it: the draft to open (null for S/MIME, which is composed again), or
   * undefined once a failure is reported.
   */
  const cancelScheduledForEdit = async (email: Email): Promise<Email | null | undefined> => {
    if (!client) return undefined;
    try {
      return await cancelScheduledEmailForEdit(client, email);
    } catch (error) {
      console.error('Failed to cancel the scheduled send for editing:', error);
      toastCancelFailure(error, tViewer('cancel_scheduled_failed'));
      return undefined;
    }
  };

  // "Cancel send": nothing goes out, and the message is back in Drafts. An
  // S/MIME message can't go back (it is encrypted) and only offers "Cancel
  // and compose again".
  const handleCancelScheduledSend = async (email: Email) => {
    if (email.isSmimeScheduled || email.scheduledUndoStatus !== 'pending') return;
    const wasOpen = useEmailStore.getState().selectedEmail?.id === email.id;
    const restored = await cancelScheduledForEdit(email);
    if (restored === undefined) return;
    // The store closed it in the reader; on a phone the list comes back.
    if (wasOpen && isMobile) handleMobileBack();
    // Where it went, with Open, as Gmail's "Send cancelled" (compose-p3-10).
    toast.success(t('notifications.moved_to_mailbox', { mailbox: t('sidebar.mailboxes.drafts') }), {
      message: tViewer('send_cancelled'),
      action: restored ? {
        label: t('offlineDrafts.open'),
        onClick: () => {
          void handleEditDraft(restored, {
            accountId: email.scheduledAccountId,
            localAccountId: email.sourceClientAccountId ?? activeAccountId ?? undefined,
          }).catch(reportDraftOpenFailure);
        },
      } : undefined,
    });
  };

  // A send in its Undo window (mail-p2-8): what waits until it really goes
  // (the answered flag), and where Undo puts it back. Keyed by submission.
  const heldSendsRef = useRef(new Map<string, HeldSendExtras>());
  const releaseHeldSend = (submissionId: string) => {
    const held = heldSendsRef.current.get(submissionId);
    if (!held) return;
    heldSendsRef.current.delete(submissionId);
    void held.answer?.();
  };
  // "Archive after replying", once the reply has gone, with Undo in its toast.
  // No "Confirm before archiving": the user asked for it with the setting,
  // and after an Undo window the dialog would come up in the middle of
  // whatever they do by then.
  const archiveAfterReply = async (plan: ArchiveAfterReply) => {
    try {
      const restore = await runArchiveAfterReply(plan, useAuthStore.getState().client);
      if (restore) toastWithUndo(t('mail_list_extra.archived'), undoMoveAction(plan.client, restore, undo));
    } catch (error) {
      debug.error('Archive after replying failed:', error);
      toast.error(t('notifications.error_archiving'), error instanceof Error ? error.message : undefined);
    }
  };
  /** True when the send waits in its Undo window; `extras` then wait with it. */
  const holdSend = (result: SendEmailResult, extras: Omit<HeldSendExtras, 'emailId'>): boolean => {
    if (!result.scheduled || !result.emailSubmissionId || !isUndoWindow(result.sendAt)) return false;
    const submissionId = result.emailSubmissionId;
    heldSendsRef.current.set(submissionId, { ...extras, emailId: result.emailId });
    const remainingMs = Math.max(Date.parse(result.sendAt!) - Date.now(), 0);
    setTimeout(() => releaseHeldSend(submissionId), remainingMs);
    return true;
  };
  // Undo: the message goes back where it was written, as it was.
  const restoreUndoneSend = async (
    held: HeldSendExtras | undefined,
    restored: Email | null | undefined,
    pending: { submissionAccountId?: string },
    undoLogin: string | undefined,
  ): Promise<boolean> => {
    const origin = held?.origin;
    if (!origin || !restored) return false;
    const openNow = useEmailStore.getState().selectedEmail;
    // After a switch another account's message can have the id of the one replied to.
    const isIt = (e: Email, emailId: string) => e.id === emailId && readerLoginOf(e) === (undoLogin ?? null);
    const reopen = async (emailId: string): Promise<boolean> => {
      if (openNow && isIt(openNow, emailId)) return true;
      const listed = useEmailStore.getState().emails.find((e) => isIt(e, emailId));
      if (!listed) return false;
      return (await handleEmailSelect(listed)) === 'opened';
    };
    if (origin.kind === 'quick-reply') {
      if (!(await reopen(origin.emailId))) return false;
      // Back in the quick reply box, so the draft the server made of it goes.
      await removeDraftVersion(draftVersionOf(restored, { accountId: pending.submissionAccountId, localAccountId: undoLogin }));
      useQuickReplyRestoreStore.getState().restore(origin.emailId, origin.text);
      return true;
    }
    const state: ComposerDraftData = {
      ...origin.state,
      draftId: restored.id,
      draftAccountId: pending.submissionAccountId,
      draftLocalAccountId: undoLogin,
      draftVersion: draftVersionOf(restored, { accountId: pending.submissionAccountId, localAccountId: undoLogin }),
    };
    // A reply docks under its message again; with that message gone from
    // view it opens in the pane, still as a reply.
    if (origin.sourceEmailId && state.mode !== 'compose' && !(await reopen(origin.sourceEmailId))) selectEmail(null);
    startFreshComposerSession();
    setPendingDraft(state);
    setComposerMode(state.mode);
    setShowComposer(true);
    if (isMobile) setActiveView('viewer');
    return true;
  };

  useEffect(() => {
    if (!pendingUndoSend || !client) return;
    if (lastUndoToastSubmissionRef.current === pendingUndoSend.submissionId) return;

    lastUndoToastSubmissionRef.current = pendingUndoSend.submissionId;
    const pending = pendingUndoSend;
    // The submission lives on the account that owns the sending identity,
    // which is not always the active one in the multi-account shell (#461).
    // Never another login, also not once that one is gone: the submission id
    // names another submission there.
    const undoClient = pending.localAccountId
      ? loginClientOf(pending.localAccountId)
      : client;
    const refuseSignedOut = () => toast.error(t('email_viewer.undo_send_signed_out'));
    // The login the draft is restored through. The classic shell leaves
    // `localAccountId` unset, and the user may switch logins before clicking
    // Undo: without this, the draft's next save would run through the new
    // active login and remove its old version by id in the wrong account.
    const undoLogin = pending.localAccountId ?? useAuthStore.getState().activeAccountId ?? undefined;
    // A send-delay window (seconds away) offers Undo for the whole delay from
    // now, and the server holds the message a moment longer, so Undo is never
    // offered once it is too late (undoEndsAt). A message scheduled for later
    // keeps the toast up a short while.
    const shownAt = Date.now();
    const remainingMs = Date.parse(pending.sendAt) - shownAt;
    const isUndoWindow = Number.isFinite(remainingMs) && remainingMs <= 120_000;
    const undoDurationMs = isUndoWindow
      ? Math.max(undoEndsAt(Date.parse(pending.sendAt), shownAt, sendDelaySeconds) - shownAt, 1000)
      : Math.max(sendDelaySeconds, 8) * 1000;

    // A message scheduled for later says when it goes, and offers Cancel
    // where a send-delay window offers Undo send.
    const undoToastId = toast.success(isUndoWindow
      ? t('email_viewer.sending_in', { seconds: Math.ceil(undoDurationMs / 1000) })
      : t('compose_send.scheduled_for', { when: formatScheduledSendAt(pending.sendAt, useSettingsStore.getState().timeFormat) }), {
      // An undo window turns into "Sent" as Undo ends (runUndoSendCountdown).
      duration: isUndoWindow ? undoDurationMs + UNDO_TOAST_SLACK_MS : undoDurationMs,
      pauseOnHover: false,
      secondaryAction: (pending.emailId && pending.identityId)
        ? {
            label: t('email_viewer.send_now'),
            onClick: () => {
              if (!undoClient) return refuseSignedOut();
              void (async () => {
                try {
                  const result = await undoClient.rescheduleEmailSubmission(
                    pending.submissionId,
                    pending.emailId!,
                    pending.identityId!,
                    new Date(Date.now() + 1000).toISOString(),
                    // Shared-identity sends live in the shared account (#874).
                    pending.submissionAccountId,
                  );
                  clearPendingUndoSend();
                  releaseHeldSend(pending.submissionId);
                  // The recipients are checked again for the release.
                  const refused = partlyRefusedWarning(result, tComposer);
                  if (refused) toast.warning(refused);
                  releaseAnnouncedSend(pending.submissionId);
                  if (isScheduledView) await fetchScheduledEmails(client);
                } catch (error) {
                  console.error('Failed to send now:', error);
                  // The original was put back under a new id: show the undo
                  // toast again for that one so Undo still cancels it.
                  if (error instanceof RescheduleRestoredError) {
                    const current = useEmailStore.getState().pendingUndoSend;
                    if (current?.submissionId === pending.submissionId) {
                      useEmailStore.setState({ pendingUndoSend: { ...current, submissionId: error.restoredSubmissionId, sendAt: error.restoredSendAt || current.sendAt } });
                    }
                  }
                  const { title, message } = rescheduleFailureToast(error, tViewer, tComposer, scheduledTime(pending.sendAt));
                  toast.error(title, message ? { message } : undefined);
                }
              })();
            },
          }
        : undefined,
      action: {
        label: isUndoWindow ? t('email_viewer.undo_send') : tCommon('cancel'),
        onClick: () => {
          if (!undoClient) return refuseSignedOut();
          void (async () => {
            let restored: Awaited<ReturnType<typeof cancelUndoSend>>;
            try {
              restored = await cancelUndoSend(undoClient, pending);
            } catch (error) {
              console.error('Failed to undo scheduled send:', error);
              toastCancelFailure(error, t('email_viewer.undo_send_failed'));
              return;
            }
            // The send is undone; opening the draft or refreshing the list
            // failing is no reason to say otherwise.
            const held = heldSendsRef.current.get(pending.submissionId);
            heldSendsRef.current.delete(pending.submissionId);
            dropEcho(pending.emailId);
            try {
              // Never left the server: plugins don't hear about it.
              cancelAnnouncedSend(pending.submissionId);
              if (!pending.isSmime && await restoreUndoneSend(held, restored, pending, undoLogin)) {
                // Back where it was written.
              } else if (restored && !pending.isSmime) {
                // Back in the Drafts of the account it was sent from, through
                // the login that sent it.
                await handleEditDraft(restored, { accountId: pending.submissionAccountId, localAccountId: undoLogin });
              }
              if (isScheduledView) await fetchScheduledEmails(client);
            } catch (error) {
              console.error('Undid the send, but reopening it failed:', error);
            }
          })();
        },
      },
    });

    // Counts down, then "Sent" with View (compose-p2-12).
    if (isUndoWindow) {
      const sentId = pending.emailId;
      const viewable = sentId && undoClient === client;
      const ownerAccountId = pending.submissionAccountId && pending.submissionAccountId !== client.getAccountId() ? pending.submissionAccountId : undefined;
      runUndoSendCountdown(undoToastId, {
        sendAt: Date.parse(pending.sendAt),
        undoEndsAt: shownAt + undoDurationMs,
        maxSeconds: sendDelaySeconds,
        sendingIn: (seconds) => t('email_viewer.sending_in', { seconds }),
        sent: t('compose_send.sent'),
        view: viewable
          ? { label: t('compose_send.view'), onClick: () => void applyMailDeepLinkRef.current({ kind: 'message', id: sentId, ownerAccountId, ...(undoLogin ? { accountId: undoLogin } : {}) }) }
          : undefined,
      });
    }

    const timer = setTimeout(() => {
      const current = useEmailStore.getState().pendingUndoSend;
      if (current?.submissionId === pending.submissionId) {
        clearPendingUndoSend();
      }
    }, undoDurationMs);
    // Not scheduled mail: Scheduled leaves it out, and asks again once the
    // server let it go (compose-p3-9). Not undone with the effect: clearing
    // the pending undo above re-runs this effect before the release.
    if (isUndoWindow) {
      useEmailStore.getState().noteUndoHold(client, pending.submissionId, pending.sendAt);
    }

    return () => clearTimeout(timer);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cancelUndoSend, clearPendingUndoSend, client, fetchScheduledEmails, isScheduledView, pendingUndoSend?.submissionId, sendDelaySeconds, t, tComposer, tViewer]);

  const handleReplyAll = async (draftText?: string) => {
    const composerWasOpen = showComposer;
    await closeOpenComposer();
    // Only a string is text to start with: the reader's Reply all handed on
    // its click event, which skipped the reply draft (compose-p3-3).
    if (typeof draftText !== 'string') draftText = undefined;
    if (!draftText && await resumeReplyDraft(selectedEmail, composerWasOpen, 'replyAll')) return;
    if (selectedEmail) {
      const formerSelected = { ...selectedEmail };
      const enrichedEmail = await emailHooks.onBeforeComposeOpenToReplyAll.transform(selectedEmail);
      selectEmail(enrichedEmail);
      const ok = await emailHooks.onBeforeReplyAll.intercept({
        originalEmailId: selectedEmail.id,
        originalEmail: emailToReadView(selectedEmail),
        mode: 'reply-all' as const,
      });
      if (!ok) {
        selectEmail(formerSelected);
        return;
      }
      await prepareComposerQuoteHeader(selectedEmail, 'replyAll');
    } else {
      setComposerQuoteHeader(null);
    }
    const text = typeof draftText === 'string' ? draftText : '';
    await withComposeGate('replyAll', { source: selectedEmail, ...(text ? { body: text } : {}) }, () => {
      startFreshComposerSession();
      setComposerDraftText(text);
      setComposerMode('replyAll');
      setShowComposer(true);
      if (isMobile) setActiveView('viewer');
    });
  };

  // A plugin's "reply with this" (api.compose.reply), for the open message only.
  const pluginReplyRef = useRef({ handleReply, handleReplyAll, openId: selectedEmail?.id ?? null });
  pluginReplyRef.current = { handleReply, handleReplyAll, openId: selectedEmail?.id ?? null };
  useEffect(() => {
    const onPluginReply = (event: Event) => {
      const req = (event as CustomEvent<PluginReplyRequest>).detail;
      const { openId, handleReply: reply, handleReplyAll: replyAll } = pluginReplyRef.current;
      if (!req || !openId || req.emailId !== openId) return;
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
    // The account changed meanwhile, and another one's message has the same id.
    if (readerLoginOf(useEmailStore.getState().selectedEmail) !== pendingNotificationReply.login) return;
    void pluginReplyRef.current.handleReply(pendingNotificationReply.text);
  }, [pendingNotificationReply, selectedEmail?.id]);
  const composerOpenRef = useRef(showComposer);
  composerOpenRef.current = showComposer;
  useEffect(() => {
    return setNotificationReplyOpener(({ emailId, accountId, slot, text }) => {
      const open = () => void applyMailDeepLinkRef.current(
        { kind: 'message', id: emailId, slot, ownerAccountId: accountId, reply: true },
        { replyText: text ?? '' },
      );
      // A live composer's text goes through its own "Save or discard?" first.
      const requestClose = composerRequestCloseRef.current;
      if (composerOpenRef.current && requestClose) requestClose(open);
      else open();
    });
  }, []);

  // The desktop app's tray, jump list and toasts, like any other permalink. A live
  // composer's text goes through its own "Save or discard?" first.
  useEffect(() => {
    return setMailLinkOpener((link, options) => {
      const open = () => void applyMailDeepLinkRef.current(link, options);
      const requestClose = composerRequestCloseRef.current;
      if (link.kind === 'message' && link.reply && composerOpenRef.current && requestClose) requestClose(open);
      else open();
    });
  }, []);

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

  const handleForward = async () => {
    await closeOpenComposer();
    if (selectedEmail) {
      const formerSelected = { ...selectedEmail };
      const enrichedEmail = await emailHooks.onBeforeComposeOpenToForward.transform(selectedEmail);
      selectEmail(enrichedEmail);
      const ok = await emailHooks.onBeforeForward.intercept({
        originalEmailId: selectedEmail.id,
        originalEmail: emailToReadView(selectedEmail),
        mode: 'forward' as const,
      });
      if (!ok) {
        selectEmail(formerSelected);
        return;
      }
      await prepareComposerQuoteHeader(selectedEmail, 'forward');
    } else {
      setComposerQuoteHeader(null);
    }
    await withComposeGate('forward', { source: selectedEmail }, () => {
      startFreshComposerSession();
      setComposerMode('forward');
      setShowComposer(true);
      if (isMobile) setActiveView('viewer');
    });
  };

  // Forward the original message as a message/rfc822 attachment instead of
  // inline-quoted text - e.g. for reporting spam to an upstream gateway
  // that expects the raw original as an attachment, or preserving exact
  // formatting/headers the recipient needs to see untouched. Reuses the
  // same attachment-carry-forward mechanism native Forward already uses
  // for a forwarded message's own attachments (see the `attachments`
  // useState initializer in email-composer.tsx) - we just add one more
  // synthetic entry representing the whole original message, referenced
  // by its existing blobId (no re-fetch/re-upload needed - JMAP blobs are
  // account-scoped, not per-email). Skips prepareComposerQuoteHeader
  // entirely, so the body starts blank instead of quoting the original.
  // Takes an explicit `email` (defaulting to selectedEmail), same pattern
  // handleDelete uses just below, rather than always reading selectedEmail
  // from this closure - callers that just called selectEmail(email) and
  // invoke this synchronously in the same tick would otherwise see the
  // PRE-update value (the Zustand store updates immediately, but this
  // render's selectedEmail closure doesn't until the next render),
  // forwarding the previously selected message or no-op'ing on an
  // unselected row. See the list context-menu wiring below.
  const handleForwardAsAttachment = async (email: Email | null = selectedEmail) => {
    if (!email) return;
    await closeOpenComposer();
    email = await emailHooks.onBeforeComposeOpenToForwardAsAttachment.transform(email);
    // Same filename options "Export as .eml" uses (see emailFilenameOptions
    // in email-viewer.tsx), so the two actions produce consistent filenames
    // for the same message rather than the synthetic attachment silently
    // ignoring the user's configured naming template.
    const {
      emailDownloadTemplate,
      filenameSpaceReplacement,
      filenameLowercase,
      filenameStripDiacritics,
      filenameCollapseSeparators,
    } = useSettingsStore.getState();
    const payload = buildForwardAsAttachmentPayload(email, t('email_composer.prefix.forward'), {
      template: emailDownloadTemplate,
      spaceReplacement: filenameSpaceReplacement,
      lowercase: filenameLowercase,
      stripDiacritics: filenameStripDiacritics,
      collapseSeparators: filenameCollapseSeparators,
    });
    if (!payload) return;

    const ok = await emailHooks.onBeforeForward.intercept({
      originalEmailId: email.id,
      originalEmail: emailToReadView(email),
      mode: 'forward' as const,
    });
    if (!ok) return;

    if (!(await withComposeGate('forward', { subject: payload.subject }, () => {}))) return;
    startFreshComposerSession();
    setPendingDraft({
      to: "",
      cc: "",
      bcc: "",
      subject: payload.subject,
      body: "",
      showCc: false,
      showBcc: false,
      selectedIdentityId: null,
      subAddressTag: "",
      mode: "forward",
      draftId: null,
      replyTo: {
        subject: email.subject,
        attachments: [payload.attachment],
        headers: labelSourceHeaders(email.headers),
        originalFrom: email.from,
        // The login holding the message, whose blob this attachment is.
        accountId: email.sourceClientAccountId ?? viewingAccountId ?? undefined,
      },
    });
    setComposerMode('forward');
    setShowComposer(true);
    if (isMobile) setActiveView('viewer');
  };

  // Batch sibling of handleForwardAsAttachment above: opens ONE composer with
  // every selected message attached as message/rfc822. Resolution goes through
  // useEmailStore.getState() - always fresh, immune to the closure-staleness
  // noted above - and matches the account-scoped selection keys against the
  // loaded rows and expanded thread members, so attachment order follows the
  // list, not checkbox-click order. Stale selection keys (folder switched under
  // the selection) simply drop out rather than forwarding something the user
  // can no longer see. Scheduled view offers no selection (its batch toolbar
  // and menu are gated off), so resolving the regular lists is enough.
  const handleBatchForwardAsAttachment = async () => {
    const selected = resolveSelectedEmails(useEmailStore.getState());
    if (selected.length < 2) return; // menu only offers this for >1; guards future wiring
    await closeOpenComposer();

    const {
      emailDownloadTemplate,
      filenameSpaceReplacement,
      filenameLowercase,
      filenameStripDiacritics,
      filenameCollapseSeparators,
    } = useSettingsStore.getState();

    const transformed: Email[] = [];
    for (const e of selected) {
      transformed.push(await emailHooks.onBeforeComposeOpenToForwardAsAttachment.transform(e));
    }
    const payload = buildBatchForwardAsAttachmentPayload(
      transformed,
      t('email_composer.prefix.forward'),
      (count) => t('email_composer.forward_batch_count', { count }),
      {
        template: emailDownloadTemplate,
        spaceReplacement: filenameSpaceReplacement,
        lowercase: filenameLowercase,
        stripDiacritics: filenameStripDiacritics,
        collapseSeparators: filenameCollapseSeparators,
      },
    );
    if (!payload) return; // nothing attachable - same silent no-op as the single flow

    // A veto on any one original cancels the whole batch compose: opening a
    // composer missing a message a plugin refused would forward a partial set
    // the user never chose. (ReplyContext is single-email; no batch variant.)
    for (const e of transformed) {
      const ok = await emailHooks.onBeforeForward.intercept({
        originalEmailId: e.id,
        originalEmail: emailToReadView(e),
        mode: 'forward' as const,
      });
      if (!ok) return;
    }

    if (!(await withComposeGate('forward', { subject: payload.subject }, () => {}))) return;

    // A selection in the Unified Inbox can span logins, and a blobId only
    // resolves on the login that holds the message. Tag each attachment with
    // its own login so the composer copies the foreign ones over before
    // saving; when they all share one, the composer also defaults to it.
    const owners = transformed
      .filter((e) => e.blobId)
      .map((e) => e.sourceClientAccountId ?? viewingAccountId ?? undefined);
    const attachments = payload.attachments.map((att, i) =>
      owners[i] ? { ...att, sourceAccountId: owners[i] } : att);
    const sharedOwner = owners.every((o) => o === owners[0]) ? owners[0] : undefined;

    startFreshComposerSession();
    setPendingDraft({
      to: "",
      cc: "",
      bcc: "",
      subject: payload.subject,
      body: "",
      showCc: false,
      showBcc: false,
      selectedIdentityId: null,
      subAddressTag: "",
      mode: "forward",
      draftId: null,
      // No single original subject to quote - the count-based subject above
      // is the whole story, and the composer seeds attachments from this array.
      replyTo: { attachments, ...(sharedOwner ? { accountId: sharedOwner } : {}) },
    });
    setComposerMode('forward');
    setShowComposer(true);
    if (isMobile) setActiveView('viewer');
    clearSelection(); // only on success - a vetoed/no-op attempt keeps the selection
  };

  // Taking the open message out of the folder (delete, archive, move, spam,
  // not spam, remove from folder) returns to the list (Gmail-style), not the
  // next email, unless the user turned the setting off. Called once
  // the action is confirmed and right before the store removes the row: with
  // nothing selected its remove-and-advance opens nothing, so the next message
  // is not loaded and marked read on the way. A Mountain View cursor is no
  // open message and moves on to the next row. A message the list no longer
  // holds (a quick filter dropped it) stays selected: the store finds it
  // through the selection (#695), and with no row to go on from it opens
  // nothing after it anyway. (#1458)
  //
  // Left alone, the setting follows the layout (lib/return-to-list): with the
  // list beside the reading pane the next message opens instead, as in
  // Outlook. With the conversation in the reading pane that is the next
  // conversation down the list (the one above at the end), as its row opens it.
  const returnsToList = () => returnToListAfterAction(
    !fullscreenReading && listBesideReader({ mailLayout, interfaceLayout, isMobile }),
  );
  const leaveIfOpen = (email: Email) => {
    const { selectedEmail: open, emails: rows, listRows } = useEmailStore.getState();
    const key = emailKeyFor(email);
    if (!open || emailKeyFor(open) !== key || (mvShell && cursorOnly)) return;
    if (!rows.some((row) => emailKeyFor(row) === key)) return;
    if (returnsToList()) {
      handleMobileBack();
      return;
    }
    if (!paneConversationView || !listRows) return;
    const below = stepListEmail(rows, key, 1, listRows);
    const next = below && emailKeyFor(below) !== key ? below : stepListEmail(rows, key, -1, listRows);
    if (!next || emailKeyFor(next) === key || threadKeyFor(next) === threadKeyFor(email)) return;
    handleMobileBack();
    void handleEmailSelect(next);
  };
  // Undo puts back the message that was open, and opens it again, where it
  // was open in the reading pane. Phones stay in the list.
  const reopenEmailRef = useRef<((email: Email) => Promise<unknown>) | null>(null);
  const reopenAfterUndo = (email: Email) => {
    const { selectedEmail: open, emails: rows } = useEmailStore.getState();
    if (isMobile || !open || emailKeyFor(open) !== emailKeyFor(email)) return undefined;
    const key = emailKeyFor(email);
    // What was unread before the action: the message opened in its place gets
    // marked read by opening, and Undo leaves it for the one put back, so it
    // gets its unread mark back (mail-p3-6).
    const unreadBefore = new Set(rows.filter((e) => !e.keywords?.$seen).map(emailKeyFor));
    const actionClient = client;
    // The message the action opens next; one the user picks after it keeps its mark.
    let opened: string | null = null;
    const stopWatching = useEmailStore.subscribe((state, prev) => {
      if (state.selectedEmail === prev.selectedEmail || !state.selectedEmail) return;
      const next = emailKeyFor(state.selectedEmail);
      if (next === key) return;
      opened = next;
      stopWatching();
    });
    setTimeout(stopWatching, 60_000);
    return () => {
      stopWatching();
      const state = useEmailStore.getState();
      const shown = state.selectedEmail;
      if (actionClient && shown && opened !== null && emailKeyFor(shown) === opened) {
        const thread = threadKeyFor(shown);
        for (const e of state.emails) {
          if (threadKeyFor(e) !== thread || !e.keywords?.$seen || !unreadBefore.has(emailKeyFor(e))) continue;
          void state.markAsRead(actionClient, e.id, false, emailKeyFor(e)).catch((error) => {
            debug.error('Failed to mark unread again after Undo:', error);
          });
        }
      }
      const restored = state.emails.find((e) => emailKeyFor(e) === key);
      if (restored) void reopenEmailRef.current?.(restored);
    };
  };

  const handleDelete = async (emailToDelete: Email | null = selectedEmail) => {
    if (!client || !emailToDelete) return;

    // Refused when the login of the message is gone.
    try {
      resolveEmailActionContext(emailToDelete, client);
    } catch (error) {
      toast.error(t('notifications.error_deleting'), error instanceof Error ? error.message : undefined);
      return;
    }

    // Trash, Junk with "permanently delete junk", or the "Delete permanently"
    // setting: the mail is destroyed, so ask first, as the batch delete does.
    // A move to Trash gets Undo instead.
    // Taken now: the yes is about this message, whatever the list shows by then.
    const asked = deleteRequest(client, [emailToDelete]);
    const { permanent } = asked;
    const restore = permanent ? null : asked.restore;
    const { clientAccountId, accountId } = emailWriteSource(emailToDelete, client);

    if (permanent) {
      const confirmed = await confirmDialog({
        title: t('mail_p3_actions.delete_forever_title'),
        message: t('mail_p3_actions.delete_forever_message'),
        confirmText: t('reader_actions.delete_forever'),
        variant: "destructive",
      });
      if (!confirmed) return;
    } else if (!(await confirmMailRemoval('delete', 1, confirmDialog, tRemove))) {
      return;
    }

    const reopen = reopenAfterUndo(emailToDelete);
    const leave = () => leaveIfOpen(emailToDelete);
    // Deleted for good, it leaves the screen once the store found it where it was.
    if (!permanent) leave();
    if (asked.leaving) {
      await removeFromFolder(asked.emails, asked);
      return;
    }

    // The store's delete reads the "Delete action" setting: move to the
    // email's own account's trash (marking it read when asked), or destroy
    // it. In Trash it always destroys. (#281 for the account routing)
    try {
      // false: a plugin stopped it and said why, so no "deleted" here.
      const source = clientAccountId ? { clientAccountId, accountId, email: emailToDelete } : undefined;
      if (await deleteEmail(client, emailToDelete.id, permanent, emailKeyFor(emailToDelete), source, permanent ? { leave } : undefined)) {
        toastWithUndo(permanent ? t('notifications.email_deleted') : t('mail_list_extra.moved_to_trash'), undoMoveAction(client, restore, undo, undefined, reopen));
      }
    } catch (error) {
      if (error instanceof MessageMovedError) {
        toast.info(t('pwaWindows.message_moved'));
        return;
      }
      console.error("Failed to delete email:", error);
      toast.error(
        t('notifications.error_deleting'),
        error instanceof TrashMailboxNotFoundError ? t('notifications.trash_not_found') : error instanceof Error ? error.message : undefined,
      );
    }
  };

  // "Delete conversation" in the reader (#1885): what ticking the
  // conversation's row in the list and Delete do, for the messages of it the
  // list holds (`members`), with the batch delete's question and Undo. Once
  // the user said yes, `leave` moves on as after Delete.
  const handleDeleteConversation = async (members: Email[], leave: () => void, reopen?: () => void) => {
    if (!client || members.length < 2) return;
    const before = useEmailStore.getState().selectedEmailKeys;
    useEmailStore.setState({ selectedEmailKeys: new Set(members.map(emailKeyFor)) });
    const done = await deleteSelectedRows({ beforeDelete: leave, reopen });
    if (!done) useEmailStore.setState({ selectedEmailKeys: before });
  };

  const handleArchive = async (emailToArchive: Email | null = selectedEmail) => {
    if (!client || !emailToArchive) return;
    // In Archive, E and Archive's place in the menus bring it back to the
    // Inbox instead (mail-p3-4). The folder on screen is one of the browsed
    // login's folders (viewMailboxes): the same id names another folder in
    // the active login's list.
    const archiveInbox = isUnifiedView ? undefined : archiveInboxTarget(viewMailboxes, selectedMailbox);
    if (archiveInbox) {
      await handleMoveToMailbox(emailToArchive.id, archiveInbox.id, emailKeyFor(emailToArchive));
      return;
    }
    if (!isArchiveActionEnabled()) return;
    if (!(await confirmMailRemoval('archive', 1, confirmDialog, tRemove))) return;

    // In a list that mixes accounts (the unified views, a tag view) the archive
    // folder (and any year/month subfolders we create) must live in the email's
    // own account, reached through the login it is reachable via
    // (`sourceClientAccountId`) and routed to its owning JMAP account
    // (`sourceAccountId`), with that source's own folder list. For personal
    // sources these resolve to the account itself, so behavior is unchanged. (#281)
    const archiveClientId = emailToArchive.sourceAccountId ? emailToArchive.sourceClientAccountId : undefined;
    const archiveAccountId = archiveClientId ? emailToArchive.sourceAccountId : undefined;
    // An unstamped row of another login's folder (browsed in the Pro sidebar)
    // is that login's message, and the move goes through that login (see
    // resolveEmailActionContext): its Archive is found, or made, in that
    // login's folders and through its client. Folder ids repeat across
    // logins, so the active login's Archive id names another folder there.
    const viewLogin = archiveClientId ? null : useEmailStore.getState().viewingAccountId;
    const otherLogin = viewLogin && viewLogin !== useAuthStore.getState().activeAccountId ? viewLogin : null;
    const archiveClient = archiveClientId
      ? useAuthStore.getState().getClientForAccount(archiveClientId)
      : otherLogin ? loginClientOf(otherLogin) : client;
    if (!archiveClient) {
      toast.error(t('notifications.error_archiving'), t('notifications.not_connected'));
      return;
    }
    // Read fresh mailboxes from the store – batch archive calls this in a loop,
    // and each iteration needs to see folders created by prior iterations.
    const readMailboxes = () => archiveAccountId || otherLogin
      ? resolveEmailActionContext(emailToArchive, client).mailboxes
      : useEmailStore.getState().mailboxes;
    const refreshMailboxes = () =>
      archiveAccountId
        ? useEmailStore.getState().fetchAccountMailboxes(archiveClient, archiveAccountId, archiveClientId)
        : otherLogin
          ? useEmailStore.getState().fetchAccountMailboxes(archiveClient, otherLogin)
          : fetchMailboxes(client);

    const currentMailboxes = readMailboxes();

    const { archiveMode } = useSettingsStore.getState();

    try {
      // Scope like batchArchive: the owning account in unified view, otherwise
      // the selected shared folder's owner, otherwise the user's own archive
      // (#889); created on first use when the account has none (#578).
      const archiveMailbox = await ensureArchiveMailbox({
        client: archiveClient,
        mailboxes: currentMailboxes,
        selectedMailboxId: selectedMailbox,
        accountId: archiveAccountId,
        refresh: async () => {
          await refreshMailboxes();
          return readMailboxes();
        },
      });
      if (!archiveMailbox) return; // a plugin refused the Archive folder

      let destination: Mailbox;
      if (archiveMode === 'single') {
        destination = archiveMailbox;
      } else {
        const emailDate = new Date(emailToArchive.receivedAt);
        const year = emailDate.getFullYear().toString();
        const month = (emailDate.getMonth() + 1).toString().padStart(2, '0');
        const archiveId = archiveMailbox.originalId || archiveMailbox.id;
        // By the server's ids: the list names a shared account's folders and
        // their parents `account:id`, so a group's year folder was never
        // found again. The folders go in the Archive's own account, and only
        // that account's are looked at: the own folders have server ids too.
        const parentOf = (m: Mailbox) => (m.parentId && m.accountId && m.parentId.startsWith(`${m.accountId}:`)
          ? m.parentId.slice(m.accountId.length + 1)
          : m.parentId);
        const folderAccountId = archiveMailbox.accountId ?? archiveAccountId;
        const isFolder = (m: Mailbox, name: string, parentId: string) =>
          m.name === name && parentOf(m) === parentId && (!folderAccountId || m.accountId === folderAccountId);

        let yearMailbox = currentMailboxes.find(m => isFolder(m, year, archiveId)) ?? null;
        if (!yearMailbox) {
          yearMailbox = await createMailboxWithHooks(archiveClient, year, archiveId, folderAccountId);
          if (!yearMailbox) return; // a plugin refused the folder
          await refreshMailboxes();
        }

        if (archiveMode === 'year') {
          destination = yearMailbox;
        } else {
          const yearId = yearMailbox.originalId || yearMailbox.id;
          const afterYear = readMailboxes();
          let monthMailbox = afterYear.find(m => isFolder(m, month, yearId)) ?? null;
          if (!monthMailbox) {
            monthMailbox = await createMailboxWithHooks(archiveClient, month, yearId, folderAccountId);
            if (!monthMailbox) return; // a plugin refused the folder
            await refreshMailboxes();
          }
          destination = monthMailbox;
        }
      }

      let restore: EmailRestoreBatch[] | null = null;
      const reopen = reopenAfterUndo(emailToArchive);
      leaveIfOpen(emailToArchive);
      const archived = await moveThreadToMailbox(client, emailToArchive.id, destination.id, emailKeyFor(emailToArchive), (batches) => { restore = batches; });
      if (!archived) return;

      if (conversationThread && conversationThread.threadKey === threadKeyFor(emailToArchive)) {
        closePhoneConversation();
      }

      toastWithUndo(t('mail_list_extra.archived'), undoMoveAction(client, restore, undo, undefined, reopen));
      void refreshMailboxes();
    } catch (error) {
      console.error("Failed to archive email:", error);
      if (error instanceof ArchiveMailboxNotFoundError) {
        toast.error(t('email_viewer.archive_mailbox_not_found'));
        return;
      }
      toast.error(t('notifications.error_archiving'), error instanceof Error ? error.message : undefined);
    }
  };

  // "Remove from this folder" for the open message (#615): only when it is
  // in the folder the list shows and in another one too.
  const removeFromFolder = useRemoveFromFolder();
  const folderToLeave = useEmailStore(removalFolder);
  const openEmailCanLeaveFolder = !!selectedEmail && canRemoveFromFolder(selectedEmail, folderToLeave);

  const handleMoveToMailbox = async (emailId: string, mailboxId: string, emailKey?: string) => {
    if (!client) return;
    // Undo: back to its folders; a move to another account moves back the
    // same way (the receipts).
    const email = useEmailStore.getState().emails.find(e => (emailKey ? emailKeyFor(e) === emailKey : e.id === emailId));
    // The folder is one of the message's own login (moveFoldersFor), the
    // list the move looks it up in: the toast names the folder it went to.
    const offered = moveFoldersFor(email ? [email] : []);
    if (offered.unavailable) {
      toast.error(t('notifications.move_failed'), moveUnavailableHint(offered.unavailable));
      return;
    }
    const destinationList = offered.mailboxes;
    const destination = destinationList.find(m => m.id === mailboxId);
    const restore = email ? restoreBatchesFor([email], client) : null;
    const receipts: CrossAccountMoveReceipt[] = [];
    if (email) leaveIfOpen(email);
    try {
      if (!(await moveToMailboxCrossAware(client, emailId, mailboxId, emailKey, receipts))) return;
      // One line: "Moved to Family", not "Email moved. Moved to Family." (mail-18)
      toastWithUndo(
        destination
          ? t('mail_list_extra.moved_to', { mailbox: getMailboxPath(destination, destinationList) })
          : t('notifications.email_moved'),
        undoMoveAction(client, restore, undo, receipts),
      );
    } catch (error) {
      console.error("Failed to move email:", error);
      const reason = error instanceof Error && error.name === 'MoveFolderUnavailableError'
        ? moveUnavailableHint((error as MoveFolderUnavailableError).reason)
        : undefined;
      toast.error(t('notifications.move_failed'), reason ?? t('notifications.move_error'));
    }
  };

  const handleToggleStar = async () => {
    if (!client || !selectedEmail) return;

    try {
      await toggleStarWithUndo(selectedEmail);
    } catch (error) {
      console.error("Failed to toggle star:", error);
      toast.error(t('notifications.error_updating'));
    }
  };

  const handleMarkAsSpam = async (emailToMark: Email | null = selectedEmail) => {
    if (!client || !emailToMark) return;

    // Undo puts it back in its own folders, read state included, as every
    // other Undo does.
    const restore = restoreBatchesFor([emailToMark], client);
    leaveIfOpen(emailToMark);
    try {
      if (!(await markAsSpam(client, emailToMark.id, emailKeyFor(emailToMark)))) return;
      toastWithUndo(t('email_viewer.spam.toast_success'), undoMoveAction(client, restore, undo));
    } catch (_error) {
      console.error("Failed to mark as spam:", _error);
      toast.error(t('email_viewer.spam.error'));
    }
  };

  const handleUndoSpam = async (emailToRestore: Email | null = selectedEmail) => {
    if (!client || !emailToRestore) return;

    const restore = restoreBatchesFor([emailToRestore], client);
    leaveIfOpen(emailToRestore);
    try {
      if (!(await undoSpam(client, emailToRestore.id, emailKeyFor(emailToRestore)))) return;
      toastWithUndo(t('email_viewer.spam.toast_not_spam_success'), undoMoveAction(client, restore, undo));
    } catch (_error) {
      console.error("Failed to restore email:", _error);
      toast.error(t('email_viewer.spam.error_not_spam'));
    }
  };

  const handleTogglePinned = async (emailToPin: Email) => {
    if (!client) return;

    try {
      const email = emails.find(e => emailKeyFor(e) === emailKeyFor(emailToPin)) ?? emailToPin;
      const isPinned = email.keywords?.['$pinned'] === true;

      // Same routing as tags: the write goes to the email's own account, and
      // the local patch flips the icon immediately. Then refetch the first page
      // so the mail floats/sinks per the server's pinned-first sort. Skip the
      // refetch where that sort does not apply (unified views) or where it
      // would replace a tag-filtered list (refreshCurrentMailbox fetches by
      // folder only). (#281)
      // Only $pinned changes; the row's other keywords may be stale.
      await patchEmailKeywords(client, email.id, { $pinned: !isPinned }, emailKeyFor(email));
      if (!isUnifiedView && !useEmailStore.getState().selectedKeyword) {
        void refreshCurrentMailbox(client);
      }
    } catch (error) {
      console.error("Failed to toggle pin:", error);
      toast.error(t('notifications.error_updating'));
    }
  };

  // `conversation`: every message of a collapsed conversation row, which the
  // change covers. The row shows a tag while any of them has it, so taking it
  // off takes it off all of them, and putting it on puts it on all. (#460)
  const handleSetTag = async (emailId: string, tagId: string | null, emailKey?: string, conversation?: Email[]) => {
    if (!client) return;

    if (conversation && conversation.length > 1) {
      try {
        const current = getThreadTagIds(conversation);
        const add = tagId !== null && !current.includes(tagId);
        const tagIds = tagId === null ? current : [tagId];
        await setConversationTagsWithUndo(client, conversation, tagIds, add, {
          describe: () => t(add ? 'notifications.email_tagged' : 'notifications.tag_removed'),
          labels: undo,
        });
      } catch (error) {
        console.error("Failed to set tag:", error);
        toast.error(t('notifications.tag_failed'));
      }
      return;
    }

    try {
      // Remove any existing tag keywords. By the row's key when given: the bare
      // id can also be another account's message in a merged view.
      const email = emailKey ? emails.find(e => emailKeyFor(e) === emailKey) : emails.find(e => e.id === emailId);
      if (!email) return;

      // Only the tag keywords change: writing the whole set from this row
      // would undo keywords another client set since ($seen, $answered).
      const keywords = email.keywords ?? {};
      const changes: Record<string, boolean> = {};

      if (tagId === null) {
        // Remove all tag keywords
        Object.keys(keywords).forEach(key => {
          if (keywords[key] && (key.startsWith(KEYWORD_PREFIX) || key.startsWith(KEYWORD_PREFIX_LEGACY))) {
            changes[key] = false;
          }
        });
      } else {
        // Both prefixes name the same tag when read, so taking one off has to
        // clear whichever spellings are actually set.
        const activeKeys = [KEYWORD_PREFIX + tagId, KEYWORD_PREFIX_LEGACY + tagId]
          .filter(key => keywords[key]);
        if (activeKeys.length > 0) {
          activeKeys.forEach(key => {
            changes[key] = false;
          });
        } else {
          // Add the tag without disturbing others
          changes[KEYWORD_PREFIX + tagId] = true;
        }
      }

      // Routes the write to the email's own account, then patches the email in
      // place so the list keeps its scroll/pagination state instead of being
      // reset to the first page by a full refetch. Resolving the account at the
      // call site covered only the unified view, so a tag set on a directly
      // selected shared folder was written to the reaching account and silently
      // dropped by the server. (#281)
      const names = Object.keys(changes);
      const points = keywordRestorePoints([email], names);
      if (await patchEmailKeywords(client, emailId, changes, emailKeyFor(email)) && names.length > 0) {
        // Ctrl+Z puts the tags back as they were.
        const added = Object.values(changes).some(Boolean);
        recordQuietUndo(t(added ? 'notifications.email_tagged' : 'notifications.tag_removed'), undoKeywordAction(client, points, undo));
      }

      // Refresh tag counts
      fetchTagCounts(client);
    } catch (error) {
      // The message keeps its old tags. Stalwart 1.0 refuses keywords over
      // 128 bytes and more than 100 on one message.
      console.error("Failed to set tag:", error);
      toast.error(t('notifications.tag_failed'));
    }
  };

  // Whenever the global active account changes, drop any non-active viewing
  // override so we don't leave the email list pointed at a now-stale id.
  useEffect(() => {
    if (viewingAccountId && viewingAccountId === activeAccountId) {
      setViewingAccount(null);
    }
  }, [activeAccountId, viewingAccountId, setViewingAccount]);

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
  const clearSearchIfFolderChangeResets = (sameFolder = false): boolean => {
    // A plugin's list of messages has no folder to follow: another folder ends it (#954).
    if (!sameFolder && !useSettingsStore.getState().clearSearchOnFolderChange && !isPluginMessageList(searchFilters)) return false;
    if (isFilterEmpty(searchFilters) && !searchQuery) return false;
    setSearchQuery("");
    clearSearchFilters();
    return true;
  };

  // `activeClient` stands in for `client` when the caller has just switched
  // logins and this render's `client` is still the previous one.
  const handleAccountMailboxSelect = async (accountId: string | null, mailboxId: string, activeClient?: IJMAPClient) => {
    // Only through that login: another login's folder with the same id is
    // another folder.
    const viewingClient = accountId
      ? loginClientOf(accountId)
      : activeClient ?? client;
    if (accountId && !viewingClient) {
      toast.error(t('notifications.not_connected'));
      return;
    }
    selectAccountMailbox(accountId, mailboxId);
    selectEmail(null);
    closePhoneConversation();
    if (isMobile) {
      setSidebarOpen(false);
      setActiveView("list");
    }
    if (viewingClient) {
      // Keep an active search applied when switching folders (#553), unless
      // the user opted to reset search on folder change. The store actions
      // resolve the viewing account's client internally.
      const searchCleared = clearSearchIfFolderChangeResets();
      if (!searchCleared && !isFilterEmpty(searchFilters)) {
        await advancedSearch(viewingClient);
      } else if (!searchCleared && searchQuery) {
        await searchEmails(viewingClient, searchQuery);
      } else {
        await fetchEmails(viewingClient, mailboxId);
      }
    }
  };

  // Pro sidebar: a shared mailbox listed under another login (#1486). Shared
  // mail is read through the active login - its folder list, actions and
  // tags all assume it - so switch to that login first, wait for its folders
  // and open the mailbox there, as a folder link to another login does.
  const handleLoginSharedMailboxSelect = async (loginId: string, mailboxId: string) => {
    if (useAuthStore.getState().activeAccountId !== loginId) {
      const before = useEmailStore.getState().mailboxes;
      await switchAccount(loginId);
      // Overtaken or failed: the folders on screen are not that login's.
      if (useAuthStore.getState().activeAccountId !== loginId) return;
      const fresh = await freshMailboxes(before);
      if (useAuthStore.getState().activeAccountId !== loginId) return;
      if (!fresh.some((mb) => mb.id === mailboxId)) return;
    }
    await handleAccountMailboxSelect(null, mailboxId, useAuthStore.getState().client ?? undefined);
  };

  // Its list waits for every login's folders first. The rows of the folder
  // before don't: nothing tells their account under a merged view.
  const nameMergedView = (view: { unifiedRole: UnifiedMailboxRole | null; crossView: CrossView | null }) => useEmailStore.setState((state) => ({
    isUnifiedView: true, ...view,
    ...(state.oldRows ? { ...newList([]), totalEmails: 0, hasMoreEmails: false, isLoading: true } : {}),
  }));

  const handleMailboxSelect = async (mailboxId: string) => {
    closePhoneConversation();
    const sameFolder = mailboxId === selectedMailbox;
    // A shared account's Scheduled row arrives as "__scheduled__:<accountId>";
    // the store only ever sees the plain virtual id plus the account scope.
    const scheduledSelection = parseScheduledMailboxId(mailboxId);
    if (scheduledSelection.isScheduled) {
      if (!delayedSendSupported) {
        setScheduledView(false);
        return;
      }
      if (isUnifiedView) exitUnifiedView();
      setScheduledView(true, scheduledSelection.accountId);
      selectMailbox(SCHEDULED_MAILBOX_ID);
      selectEmail(null);
      clearSelection();
      if (isMobile) {
        setSidebarOpen(false);
        setActiveView("list");
      }
      if (client) await fetchScheduledEmails(client);
      return;
    }

    if (isUnifiedMailboxId(mailboxId)) {
      setScheduledView(false);
      const role = UNIFIED_ROLE_BY_ID[mailboxId];
      if (!role) return;

      selectMailbox(mailboxId);
      nameMergedView({ unifiedRole: role, crossView: null });
      selectEmail(null);

      if (isMobile) {
        setSidebarOpen(false);
        setActiveView("list");
      }

      const isSameView = captureViewToken();
      const populated = await buildPopulatedUnifiedAccounts();
      // Another folder was picked while the accounts loaded; entering this
      // view now would put it over that folder (#1102).
      if (!isSameView()) return;
      const searchCleared = clearSearchIfFolderChangeResets(sameFolder);
      // Keep an active search across the switch and re-run it in this view
      // (mirrors normal mailboxes), preserving advanced filters; otherwise browse.
      if (client && !searchCleared && (!isFilterEmpty(searchFilters) || searchQuery)) {
        useEmailStore.setState({ isUnifiedView: true, unifiedRole: role, crossView: null });
        if (!isFilterEmpty(searchFilters)) {
          await advancedSearch(client);
        } else {
          await searchEmails(client, searchQuery);
        }
      } else {
        await fetchUnifiedEmailsAction(populated, role);
      }
      refreshUnifiedCounts(populated);
      return;
    }

    if (isCrossViewId(mailboxId)) {
      setScheduledView(false);
      const view = CROSS_VIEW_BY_ID[mailboxId];
      if (!view) return;

      selectMailbox(mailboxId);
      nameMergedView({ unifiedRole: null, crossView: view });
      selectEmail(null);

      if (isMobile) {
        setSidebarOpen(false);
        setActiveView("list");
      }

      const isSameView = captureViewToken();
      const populated = await buildPopulatedUnifiedAccounts();
      if (!isSameView()) return;
      const searchCleared = clearSearchIfFolderChangeResets(sameFolder);
      // Keep an active search across the switch and re-run it in this view
      // (mirrors normal mailboxes), preserving advanced filters; otherwise browse.
      if (client && !searchCleared && (!isFilterEmpty(searchFilters) || searchQuery)) {
        useEmailStore.setState({ isUnifiedView: true, crossView: view, unifiedRole: null });
        if (!isFilterEmpty(searchFilters)) {
          await advancedSearch(client);
        } else {
          await searchEmails(client, searchQuery);
        }
      } else {
        await fetchCrossViewAction(populated, view);
      }
      refreshCrossCounts(populated);
      return;
    }

    if (isUnifiedView) {
      exitUnifiedView();
    }
    setScheduledView(false);

    selectMailbox(mailboxId);
    selectEmail(null); // Clear selected email when switching mailboxes

    // On mobile, close sidebar and go to list view
    if (isMobile) {
      setSidebarOpen(false);
      setActiveView("list");
    }

    if (client) {
      // If there's an active search, re-run it in the new mailbox unless the
      // user opted to reset search on folder change. Advanced filters must go
      // through advancedSearch (which also includes the text query) — falling
      // back to fetchEmails would silently drop them while the UI still shows
      // them as active (#553).
      const searchCleared = clearSearchIfFolderChangeResets(sameFolder);
      if (!searchCleared && !isFilterEmpty(searchFilters)) {
        await advancedSearch(client);
      } else if (!searchCleared && searchQuery) {
        await searchEmails(client, searchQuery);
      } else {
        await fetchEmails(client, mailboxId);
      }
    }
  };

  const handleTagSelect = async (keywordId: string | null, accountId: string | null = null) => {
    // The tag left the merged view it was opened over: without it, that one opens again.
    if (!keywordId && (isUnifiedMailboxId(selectedMailbox) || isCrossViewId(selectedMailbox))) return handleMailboxSelect(selectedMailbox);
    setScheduledView(false);
    selectKeyword(keywordId, accountId);
    closePhoneConversation();

    // On mobile, close sidebar and go to list view
    if (isMobile) {
      setSidebarOpen(false);
      setActiveView("list");
    }

    if (client) {
      await fetchEmails(client);
    }
  };

  const tCtxMenu = t;

  /**
   * Before a change from the folder list's menu, which is the active login's: goes back to that
   * login. The store looks a folder up in the login whose folder is open, and the same id is
   * another folder there. False while that login has no folder to open.
   */
  const toActiveLogin = (mailboxId?: string): boolean => {
    const { viewingAccountId: viewing, mailboxes: own } = useEmailStore.getState();
    if (!viewing || viewing === useAuthStore.getState().activeAccountId) return true;
    const target = mailboxId ?? (own.find((mb) => mb.role === 'inbox' && !mb.isShared) ?? own.find((mb) => !mb.isShared))?.id;
    if (target) void handleAccountMailboxSelect(null, target);
    return !!target;
  };
  /** The folder a change is for: one of the login whose folder is open. */
  const folderToChange = (mailboxId: string) => mailboxesInView(useEmailStore.getState()).find((mb) => mb.id === mailboxId);

  const handleMarkFolderRead = async (mailboxId: string) => {
    if (!client) return;
    try {
      const count = await markMailboxAsRead(client, mailboxId);
      if (count === null) return; // a plugin stopped it and said why
      await fetchMailboxes(client);
      if (selectedMailbox === mailboxId) await fetchEmails(client, mailboxId);
      if (count > 0) {
        toast.success(tCtxMenu('mailbox_context_menu.toast_marked_read_count', { count }));
      } else {
        toast.success(tCtxMenu('mailbox_context_menu.toast_already_read'));
      }
    } catch {
      toast.error(tCtxMenu('mailbox_context_menu.toast_error_mark_read'));
    }
  };

  const handleMarkFolderTreeRead = async (mailboxId: string) => {
    if (!client) return;
    const collectIds = (rootId: string): string[] => {
      const ids: string[] = [rootId];
      const stack = [rootId];
      while (stack.length > 0) {
        const current = stack.pop()!;
        for (const mb of mailboxes) {
          if (mb.parentId === current) {
            ids.push(mb.id);
            stack.push(mb.id);
          }
        }
      }
      return ids;
    };

    toActiveLogin(mailboxId);
    try {
      const ids = collectIds(mailboxId);
      let total = 0;
      let stopped = false;
      for (const id of ids) {
        const count = await markMailboxAsRead(client, id);
        if (count === null) stopped = true;
        else total += count;
      }
      // Every folder a plugin stopped: it said why, nothing to report.
      if (stopped && total === 0) return;
      await fetchMailboxes(client);
      if (selectedMailbox && ids.includes(selectedMailbox)) await fetchEmails(client, selectedMailbox);
      if (total > 0) {
        toast.success(tCtxMenu('mailbox_context_menu.toast_marked_read_count', { count: total }));
      } else {
        toast.success(tCtxMenu('mailbox_context_menu.toast_already_read'));
      }
    } catch {
      toast.error(tCtxMenu('mailbox_context_menu.toast_error_mark_read'));
    }
  };

  /** Of the login whose folder is open. */
  const handleMarkAllFoldersRead = async () => {
    if (!client) return;

    const isSameLogin = captureFolder();
    const confirmed = await confirmDialog({
      title: tCtxMenu('mailbox_context_menu.mark_all_confirm_title'),
      message: tCtxMenu('mailbox_context_menu.mark_all_confirm_message'),
      confirmText: tCtxMenu('mailbox_context_menu.mark_all_folders_read'),
      variant: "default",
    });
    if (!confirmed || !isSameLogin()) return;

    const epoch = currentStoreEpoch();
    const { viewingAccountId: viewing } = useEmailStore.getState();
    const other = viewing && viewing !== useAuthStore.getState().activeAccountId ? viewing : null;
    try {
      const folderClient = other ? loginClientOf(other) : client;
      if (!folderClient) throw new Error('Not connected');
      const total = await useEmailStore.getState().markAllMailboxesAsRead(folderClient);
      if (total === null) return; // a plugin stopped it and said why
      // After a switch of logins the lists here are another one's.
      if (currentStoreEpoch() === epoch) {
        if (other) await useEmailStore.getState().fetchAccountMailboxes(folderClient, other);
        else await fetchMailboxes(client);
        const { selectedMailbox: open } = useEmailStore.getState();
        if (open && isSameLogin()) await fetchEmails(client, open);
      }
      if (total > 0) {
        toast.success(tCtxMenu('mailbox_context_menu.toast_marked_read_count', { count: total }));
      } else {
        toast.success(tCtxMenu('mailbox_context_menu.toast_already_read'));
      }
    } catch {
      toast.error(tCtxMenu('mailbox_context_menu.toast_error_mark_read'));
    }
  };

  const handleEmptyFolderFromContextMenu = async (mailboxId: string) => {
    if (!client) return;
    const mailbox = folderToChange(mailboxId);
    if (!mailbox) return;

    // "Empty Trash", with how many messages go (p2-14); any other folder
    // by its name too (#1785).
    const epoch = currentStoreEpoch();
    const isStillThere = captureFolder(mailboxId);
    const folderName = localizeMailboxName(mailbox.role, mailbox.name, (k) => t(`sidebar.mailboxes.${k}`));
    const prompt = emptyFolderPrompt(mailbox, emptyFolderMovesToTrash(mailbox), folderName);
    const confirmed = await confirmDialog({
      title: tCtxMenu(prompt.title),
      message: tCtxMenu(prompt.message, prompt.values),
      confirmText: tCtxMenu(prompt.confirm),
      variant: "destructive",
    });
    if (!confirmed || !isStillThere()) return;

    try {
      const emptied = await emptyMailbox(client, mailboxId);
      if (emptied && currentStoreEpoch() === epoch) toast.success(tCtxMenu('mailbox_context_menu.toast_emptied'));
    } catch {
      if (currentStoreEpoch() === epoch) toast.error(tCtxMenu('mailbox_context_menu.toast_error_empty'));
    }
  };

  const handleEmptyUnifiedMailboxFromContextMenu = async (role: UnifiedMailboxRole) => {
    let accounts: UnifiedAccountClient[];
    try {
      accounts = await buildPopulatedUnifiedAccounts();
    } catch {
      toast.error(tCtxMenu('mailbox_context_menu.toast_error_empty_all'));
      return;
    }
    // The user's own logins, and the group and delegated accounts whose Trash
    // they may delete from: the dialog names those, and the ones it keeps (#1738).
    const { count, shared, kept } = unifiedEmptySummary(accounts, role);
    const names = (list: string[]) => new Intl.ListFormat(locale, { type: 'conjunction' }).format(list);
    const message = [
      tCtxMenu('mailbox_context_menu.empty_all_confirm_message', { count }),
      shared.length > 0 ? tCtxMenu('mailbox_context_menu.empty_all_confirm_shared', { accounts: names(shared) }) : '',
      kept.length > 0 ? tCtxMenu('mailbox_context_menu.empty_all_confirm_kept', { accounts: names(kept) }) : '',
    ].filter(Boolean).join(' ');

    const confirmed = await confirmDialog({
      title: tCtxMenu('mailbox_context_menu.empty_all_confirm_title'),
      message,
      confirmText: tCtxMenu('mailbox_context_menu.empty_folder_all_accounts'),
      variant: "destructive",
    });
    if (!confirmed) return;

    try {
      const { errors, emptied } = await emptyUnifiedMailbox(accounts, role);
      if (errors.size > 0) {
        toast.error(tCtxMenu(emptied.length > 0
          ? 'mailbox_context_menu.toast_error_empty_all_partial'
          : 'mailbox_context_menu.toast_error_empty_all'));
      } else if (emptied.length > 0) {
        toast.success(tCtxMenu('mailbox_context_menu.toast_emptied_all'));
      }
      // The badge on All Trash comes from the cached folder lists, which
      // still hold the old totals. An account that failed may have lost part
      // of its Trash before the server refused the rest.
      if (emptied.length > 0 || errors.size > 0) {
        invalidateUnifiedMailboxes();
        void buildPopulatedUnifiedAccounts().then(refreshUnifiedCounts).catch(() => {});
      }
    } catch {
      toast.error(tCtxMenu('mailbox_context_menu.toast_error_empty_all'));
    }
  };

  const handleCreateSubfolderFromContextMenu = async (parentId: string) => {
    if (!client) return;
    toActiveLogin(parentId);
    const isStillThere = captureFolder(parentId);
    const name = await promptDialog({
      title: tCtxMenu('mail_list_extra.new_subfolder_title'),
      message: tCtxMenu('mailbox_context_menu.prompt_new_subfolder'),
      placeholder: tCtxMenu('mailbox_context_menu.placeholder_folder_name'),
      confirmText: tCtxMenu('mailbox_context_menu.create'),
    });
    if (!name || !isStillThere()) return;
    try {
      if (await createMailbox(client, name, parentId)) toast.success(tCtxMenu('mailbox_context_menu.toast_folder_created'));
    } catch {
      toast.error(tCtxMenu('mailbox_context_menu.toast_error_create'));
    }
  };

  const handleCreateFolderFromContextMenu = async (accountId?: string) => {
    if (!client) return;
    const isSameLogin = captureFolder();
    const name = await promptDialog({
      title: tCtxMenu('mail_list_extra.new_folder_title'),
      message: tCtxMenu('mailbox_context_menu.prompt_new_folder'),
      placeholder: tCtxMenu('mailbox_context_menu.placeholder_folder_name'),
      confirmText: tCtxMenu('mailbox_context_menu.create'),
    });
    if (!name || !isSameLogin()) return;
    try {
      if (await createMailbox(client, name, undefined, accountId)) toast.success(tCtxMenu('mailbox_context_menu.toast_folder_created'));
    } catch {
      toast.error(tCtxMenu('mailbox_context_menu.toast_error_create'));
    }
  };

  const handleRenameFolderFromContextMenu = async (mailboxId: string) => {
    if (!client) return;
    toActiveLogin(mailboxId);
    const mailbox = folderToChange(mailboxId);
    if (!mailbox) return;
    const isStillThere = captureFolder(mailboxId);
    const name = await promptDialog({
      title: tCtxMenu('mailbox_context_menu.rename'),
      message: tCtxMenu('mailbox_context_menu.prompt_rename'),
      placeholder: tCtxMenu('mailbox_context_menu.placeholder_folder_name'),
      defaultValue: mailbox.name,
      confirmText: tCtxMenu('mailbox_context_menu.rename_confirm'),
    });
    if (!name || name === mailbox.name || !isStillThere()) return;
    try {
      if (await renameMailbox(client, mailboxId, name)) toast.success(tCtxMenu('mailbox_context_menu.toast_folder_renamed'));
    } catch {
      toast.error(tCtxMenu('mailbox_context_menu.toast_error_rename'));
    }
  };

  // Folder sharing (mail:share): the dialog loads the folder's shareWith on
  // open, so only the id needs to be remembered here.
  const [sharingMailboxId, setSharingMailboxId] = useState<string | null>(null);
  const sharingMailbox = sharingMailboxId ? mailboxes.find(mb => mb.id === sharingMailboxId) ?? null : null;
  const supportsMailboxSharing = !!client?.supportsMailboxSharing?.();
  const handleShareFolderFromContextMenu = (mailboxId: string) => {
    if (!client) return;
    setSharingMailboxId(mailboxId);
  };

  const handleDeleteFolderFromContextMenu = async (mailboxId: string) => {
    if (!client) return;
    toActiveLogin(mailboxId);
    const mailbox = folderToChange(mailboxId);
    if (!mailbox) return;
    const isStillThere = captureFolder(mailboxId);

    const confirmed = await confirmDialog({
      title: tCtxMenu('mailbox_context_menu.delete_confirm_title'),
      message: tCtxMenu('mailbox_context_menu.delete_confirm_message', { name: mailbox.name }),
      confirmText: tCtxMenu('mailbox_context_menu.delete_folder'),
      variant: "destructive",
    });
    if (!confirmed || !isStillThere()) return;

    try {
      if (await deleteMailbox(client, mailboxId)) toast.success(tCtxMenu('mailbox_context_menu.toast_folder_deleted'));
    } catch (err: unknown) {
      const jmapType = jmapErrorType(err);
      if (jmapType === 'mailboxHasChild') {
        toast.error(tCtxMenu('mailbox_context_menu.toast_error_delete_has_children'));
      } else if (jmapType === 'mailboxHasEmail' && isStillThere()) {
        // The server refuses to drop a folder that still holds mail. Offer to
        // take the messages with it (onDestroyRemoveEmails) after a second,
        // explicit confirmation that names the count.
        const withContents = await confirmDialog({
          title: tCtxMenu('mailbox_context_menu.delete_with_contents_title'),
          message: tCtxMenu('mailbox_context_menu.delete_with_contents_message', { name: mailbox.name, count: mailbox.totalEmails }),
          confirmText: tCtxMenu('mailbox_context_menu.delete_with_contents_confirm'),
          variant: "destructive",
        });
        if (!withContents || !isStillThere()) return;
        try {
          if (await deleteMailbox(client, mailboxId, { removeEmails: true })) toast.success(tCtxMenu('mailbox_context_menu.toast_folder_deleted'));
        } catch {
          toast.error(tCtxMenu('mailbox_context_menu.toast_error_delete'));
        }
      } else {
        toast.error(tCtxMenu('mailbox_context_menu.toast_error_delete'));
      }
    }
  };

  // The import dialog (lib/mail-import) picks the files and runs the import.
  const handleImportEmailFromContextMenu = (mailboxId: string) => {
    openMailImport({ mailboxId });
  };

  const handleRefreshMailboxes = async () => {
    if (!client) return;
    try {
      await fetchMailboxes(client);
      if (selectedMailbox) await fetchEmails(client, selectedMailbox);
    } catch {
      // silent
    }
  };

  const handleLogout = logout;

  // Mountain View shows an open message in place of the list, so a search
  // started while reading would fill a list nobody can see. Close the
  // message first and show the results, as its back button would. (#1468)
  const showSearchResults = () => {
    if (!mvShell || cursorOnly || !useEmailStore.getState().selectedEmail) return;
    selectEmail(null);
  };

  const handleSearch = async (query: string) => {
    if (!client) return;
    showSearchResults();
    // Nothing the mail view renders from is written before the request has
    // left (see afterRequestDispatch): searchEmails records the query itself,
    // and the history entry only feeds the suggestion dropdown.
    afterRequestDispatch(() => useSearchHistoryStore.getState().addRecentSearch(query));
    if (!isFilterEmpty(searchFilters)) {
      // advancedSearch reads the query from the store.
      setSearchQuery(query);
      await advancedSearch(client);
    } else {
      await searchEmails(client, query);
    }
  };

  // A contact picked from the search-bar suggestions (#845) becomes a
  // from:/to: filter — the typed text was only ever the lookup key, so it is
  // dropped rather than ANDed into the query as a full-text term.
  const handleSelectContactSuggestion = async (contact: ContactSuggestion, field: ContactSearchField) => {
    if (!client) return;
    showSearchResults();
    setSearchQuery("");
    setSearchFilters({ [field]: contact.email });
    await advancedSearch(client);
  };

  const handleClearSearch = async () => {
    setOpenedSavedSearch(null);
    setSearchQuery("");
    clearSearchFilters();
    if (!client) return;
    // In unified view the active "mailbox" is a virtual role or cross view, so
    // refresh via the unified fan-out instead of fetchEmails.
    if (isUnifiedView) {
      const isSameView = captureViewToken();
      const populated = await buildPopulatedUnifiedAccounts();
      if (!isSameView()) return;
      const role = useEmailStore.getState().unifiedRole;
      const cross = useEmailStore.getState().crossView;
      if (role) {
        await fetchUnifiedEmailsAction(populated, role);
      } else if (cross) {
        await fetchCrossViewAction(populated, cross);
      }
      return;
    }
    if (selectedMailbox) {
      await fetchEmails(client, selectedMailbox);
    }
  };

  // Starred for Mountain View: the "All starred" view when the user has one, otherwise
  // the advanced-search star toggle, which shows the same messages as a
  // search. Used by `g s` and by Mountain View's Starred row.
  const goToStarred = () => {
    if (showCrossStarred) {
      void handleMailboxSelect(CROSS_VIEW_IDS.starred);
      return;
    }
    setSearchFilters({ ...DEFAULT_SEARCH_FILTERS, isStarred: true });
    void handleAdvancedSearch();
  };

  const handleAdvancedSearch = async () => {
    if (!client) return;
    showSearchResults();
    await advancedSearch(client);
  };

  const advancedSearchDebounceRef = useRef<NodeJS.Timeout | null>(null);
  const handleAdvancedSearchDebounced = useCallback(() => {
    if (advancedSearchDebounceRef.current) {
      clearTimeout(advancedSearchDebounceRef.current);
    }
    advancedSearchDebounceRef.current = setTimeout(() => {
      advancedSearchDebounceRef.current = null;
      if (client) advancedSearch(client);
    }, 300);
  }, [client, advancedSearch]);

  // Runs the search at once, dropping a run still waiting on the debounce.
  const runAdvancedSearchNow = async () => {
    if (advancedSearchDebounceRef.current) {
      clearTimeout(advancedSearchDebounceRef.current);
      advancedSearchDebounceRef.current = null;
    }
    await handleAdvancedSearch();
  };

  const selectedSavedSearch = openedSavedSearch && openedSavedSearch.accountId === activeAccountId
    && isOpenedSavedSearchView
    ? savedSearches?.find((search) => search.id === openedSavedSearch.id)
    : undefined;
  const savedSearchScopeAvailable = !!activeAccountId && !viewingAccountId && !isUnifiedView && !selectedKeyword;
  const savedSearchHelp = searchFilters.pluginFilter
    ? tSaved("plugin_filter")
    : !savedSearchScopeAvailable ? tSaved("account_scope") : undefined;
  const canSaveSearch = !!client && !savedSearchHelp && (!!searchQuery.trim() || !isFilterEmpty(searchFilters));

  const changeSavedSearches = (change: (searches: SavedSearch[]) => SavedSearch[]) => {
    if (!activeAccountId || useAuthStore.getState().activeAccountId !== activeAccountId) return;
    const { savedSearches, updateSetting } = useSettingsStore.getState();
    const current = savedSearches[activeAccountId] ?? [];
    updateSetting("savedSearches", { ...savedSearches, [activeAccountId]: change(current) }, { internal: true });
  };

  const saveSearch = async (existing?: SavedSearch) => {
    if (!canSaveSearch || !activeAccountId) return;
    const state = useEmailStore.getState();
    const { pluginFilter, ...filters } = state.searchFilters;
    if (pluginFilter || state.viewingAccountId || state.isUnifiedView || state.selectedKeyword
      || (!state.searchQuery.trim() && isFilterEmpty(filters))) return;
    const criteria = { query: state.searchQuery, mailboxId: state.searchMailboxId, filters };
    const name = existing?.name ?? await promptDialog({
      title: tSaved("save"),
      placeholder: tSaved("name"),
      confirmText: tSaved("save"),
    });
    const latest = useEmailStore.getState();
    if (!name || latest.viewToken !== state.viewToken || latest.searchFilters.pluginFilter
      || useAuthStore.getState().activeAccountId !== activeAccountId) return;
    const id = existing?.id ?? generateUUID();
    changeSavedSearches((searches) => existing
      ? searches.map((search) => search.id === id ? { ...search, ...criteria } : search)
      : [...searches, { id, name, ...criteria }]);
    setOpenedSavedSearch({ id, accountId: activeAccountId, viewToken: state.viewToken });
  };

  const openSavedSearch = async (search: SavedSearch) => {
    if (!client || !activeAccountId || viewingAccountId) return;
    const folder = mailboxes.find((mailbox) => mailbox.id === selectedMailbox)
      ?? mailboxes.find((mailbox) => mailbox.role === "inbox" && !mailbox.isShared);
    if (!folder) return;
    selectAccountMailbox(null, folder.id);
    closePhoneConversation();
    setScheduledView(false);
    setSearchMailboxId(search.mailboxId);
    setSearchQuery(search.query);
    setSearchFilters({ ...DEFAULT_SEARCH_FILTERS, ...search.filters });
    setOpenedSavedSearch({ id: search.id, accountId: activeAccountId, viewToken: useEmailStore.getState().viewToken });
    if (isMobile) {
      setSidebarOpen(false);
      setActiveView("list");
    }
    if (isFilterEmpty(search.filters)) {
      if (advancedSearchDebounceRef.current) clearTimeout(advancedSearchDebounceRef.current);
      advancedSearchDebounceRef.current = null;
      await searchEmails(client, search.query);
    } else {
      await runAdvancedSearchNow();
    }
  };

  const manageSavedSearch = async (search: SavedSearch, action: "rename" | "delete") => {
    if (action === "rename") {
      const name = await promptDialog({
        title: tSaved("rename"),
        placeholder: tSaved("name"),
        defaultValue: search.name,
        confirmText: tSaved("rename"),
      });
      if (name && name !== search.name) {
        changeSavedSearches((searches) => searches.map((item) => item.id === search.id ? { ...item, name } : item));
      }
    } else if (await confirmDialog({
      title: tSaved("delete"),
      message: tSaved("confirm_delete", { name: search.name }),
      confirmText: tSaved("delete"),
      variant: "destructive",
    })) {
      changeSavedSearches((searches) => searches.filter((item) => item.id !== search.id));
    }
  };

  useEffect(() => {
    return () => {
      if (advancedSearchDebounceRef.current) {
        clearTimeout(advancedSearchDebounceRef.current);
      }
    };
  }, []);

  // Resolve from the originating message, including direct shared folders.
  const resolveBlobSource = useCallback((email: typeof selectedEmail) => {
    const { client: blobClient, accountId, clientAccountId } = resolveEmailBlobContext(email, client);
    return { blobClient, accountId, clientAccountId };
  }, [client]);

  // Opens an attachment the built-in preview cannot render but the office
  // editor can (docx, odt, xlsx, ...). The launch route runs server-side with
  // one login's cookie, so it needs that login's slot and an explicit
  // accountId (the client's default one when the message is not delegated).
  const openOfficeAttachment = useCallback((
    blobClient: NonNullable<typeof client>,
    attachment: { blobId: string; name: string; type?: string; size?: number },
    accountId: string | undefined,
    clientAccountId: string | undefined,
  ): boolean => {
    if (isFilePreviewable(attachment.name, attachment.type) || !canWopiOpen(wopiStatus, attachment.name)) return false;
    const slot = clientAccountId
      ? (useAccountStore.getState().getAccountById(clientAccountId)?.cookieSlot ?? null)
      : null;
    setOfficeAttachment({ ...attachment, accountId: accountId || blobClient.getAccountId(), slot });
    return true;
  }, [wopiStatus]);

  // Opening an attachment straight from a list row. Deliberately resolves
  // the blob source from that row's own email rather than the selected one:
  // in the unified inbox each row can belong to a different account, and
  // the selected message may be from another one entirely — or none.
  const handleOpenListAttachment = useCallback(async (email: Email, attachment: Attachment) => {
    const { blobClient, accountId, clientAccountId } = resolveBlobSource(email);
    const name = attachment.name;
    if (!blobClient || !name) return;
    try {
      const { mailAttachmentAction } = useSettingsStore.getState();
      // The row's own account decides (Organisation > Devices): without
      // downloads, whatever can be previewed is, and nothing else opens.
      const downloadsOff = !canDownload(clientAccountId ?? email);
      if ((mailAttachmentAction === 'preview' || downloadsOff) && isFilePreviewable(name, attachment.type)) {
        setPreviewAttachment({ blobId: attachment.blobId, name, type: attachment.type, accountId, client: blobClient, linksOff: isPhishingMarked(email), policyAccount: clientAccountId ?? email.sourceClientAccountId ?? null });
        return;
      }
      if ((mailAttachmentAction === 'preview' || downloadsOff) && openOfficeAttachment(
        blobClient, { blobId: attachment.blobId, name, type: attachment.type, size: attachment.size }, accountId, clientAccountId,
      )) return;
      await blobClient.downloadBlob(attachment.blobId, name, attachment.type, accountId);
    } catch (error) {
      console.error("Failed to open attachment from the list:", error);
    }
  }, [resolveBlobSource, openOfficeAttachment]);

  // Where a list row's attachment parts are fetched from: the same routing
  // the viewer uses to open that row (source stamps first, then the account
  // being browsed, then a shared folder's owner). Read through a ref so the
  // loader stays stable and rows do not re-request on every folder count
  // change. A layout effect, because the rows ask from their own (passive)
  // effects in the same commit.
  const listRowSourceRef = useRef<(email: Email) => { source: ListAttachmentSource; accountId?: string } | null>(() => null);
  useLayoutEffect(() => {
    listRowSourceRef.current = (email) => {
      const auth = useAuthStore.getState();
      if (email.sourceClientAccountId) {
        const source = auth.getClientForAccount(email.sourceClientAccountId);
        return source ? { source, accountId: email.sourceAccountId } : null;
      }
      // The login browsed, else the active one; none while it has no client.
      const source = viewingAccountId ? loginClientOf(viewingAccountId) : client;
      if (!source) return null;
      const accountId = email.sourceAccountId
        ?? resolveUnstampedEmailAccountId({
            mailboxes: viewMailboxes,
            selectedMailbox,
            searchActive: !!searchQuery || !isFilterEmpty(searchFilters),
            searchMailboxId,
          });
      return { source, accountId };
    };
  }, [client, viewingAccountId, viewMailboxes, selectedMailbox, searchQuery, searchFilters, searchMailboxId]);

  const loadListAttachments = useMemo<LoadListAttachments>(() => {
    const load: LoadListAttachments = (email, onLoad) => {
      const target = listRowSourceRef.current(email);
      if (!target) return () => {};
      return requestListAttachments(target.source, target.accountId, email.id, onLoad);
    };
    load.peek = (email) => {
      const target = listRowSourceRef.current(email);
      return target ? peekListAttachments(target.source, target.accountId, email.id) : undefined;
    };
    return load;
  }, []);

  const handleDownloadAttachment = async (blobId: string, name: string, type?: string, forceDownload?: boolean, source?: EmailBlobContext) => {
    const { client: blobClient, accountId, clientAccountId } = source ?? resolveEmailBlobContext(selectedEmail, client);
    if (!blobClient) return;

    try {
      const { mailAttachmentAction } = useSettingsStore.getState();
      // The message's own account decides (Organisation > Devices).
      const downloadsOff = !canDownload(clientAccountId ?? { client: blobClient });
      const previews = mailAttachmentAction === 'preview' || downloadsOff;

      if (!forceDownload && previews && isFilePreviewable(name, type)) {
        setPreviewAttachment({ blobId, name, type, accountId, client: blobClient, linksOff: isPhishingMarked(selectedEmail), policyAccount: clientAccountId ?? null });
        return;
      }
      if (!forceDownload && previews && openOfficeAttachment(
        blobClient, { blobId, name, type }, accountId, clientAccountId,
      )) return;

      await blobClient.downloadBlob(blobId, name, type, accountId);
    } catch (error) {
      console.error("Failed to download attachment:", error);
      toast.error(t("files.download_error"));
    }
  };

  const handleDownloadConversationAttachment = (blobId: string, name: string, type: string | undefined, source: EmailBlobContext) =>
    handleDownloadAttachment(blobId, name, type, false, source);

  const handlePreviewAttachmentDownload = useCallback(async () => {
    const c = previewAttachment?.client;
    if (!c || !previewAttachment) return;

    await c.downloadBlob(previewAttachment.blobId, previewAttachment.name, previewAttachment.type, previewAttachment.accountId);
  }, [previewAttachment]);

  const getPreviewAttachmentContent = useCallback(async () => {
    const c = previewAttachment?.client;
    if (!c || !previewAttachment) {
      throw new Error('No attachment selected');
    }

    const blob = await c.fetchBlob(previewAttachment.blobId, previewAttachment.name, previewAttachment.type, previewAttachment.accountId);

    return {
      blob,
      contentType: previewAttachment.type || blob.type || 'application/octet-stream',
    };
  }, [previewAttachment]);

  // Before an automatic sign-out: the typed quick reply is kept as a draft.
  const handleSaveQuickReplyDraft = async (body: string, extra?: { identityId?: string }) => {
    if (!client || !selectedEmail) return;
    await saveQuickReplyDraft({
      client, email: selectedEmail, identities, body, replyPrefix: t('email_composer.prefix.reply'),
      pluginIdentityId: extra?.identityId,
    });
  };

  // Resolves true once the reply went out (or was scheduled), false when it
  // stopped before sending, so the quick-reply box keeps the text.
  const handleQuickReply = async (body: string, extra?: { composerId?: string; identityId?: string }): Promise<boolean> => {
    if (!client || !selectedEmail) return false;

    // The quick reply sends through the active login, from its identities.
    // A message of another login (a row of the unified inbox, that login's
    // folder in the Pro sidebar) is answered in the full composer with the
    // typed text, where the From address shows which login it leaves from;
    // a login without a connection sends nothing and the text stays here.
    const messageLogin = readerLoginOf(selectedEmail);
    if (messageLogin && messageLogin !== activeAccountId) {
      if (!loginClientOf(messageLogin)) {
        toast.error(t('notifications.error_sending'), t('notifications.not_connected'));
        return false;
      }
      await handleReply(body);
      return true;
    }

    // Quick reply follows the composer's addressing rules and sends from the
    // address the message was delivered to (lib/outgoing/quick-reply-envelope.ts),
    // or the one a plugin picked, which the box shows.
    const { recipients, sendingIdentity, primaryIdentity } = quickReplyEnvelope(selectedEmail, identities, extra?.identityId);
    if (recipients.length === 0) {
      throw new Error("No sender email found");
    }
    const headerFromEmail = sendingIdentity?.email;
    const headerFromName = sendingIdentity?.name || undefined;

    // Alias and shared identities frequently carry no signature of their own,
    // so fall back to the primary's - the composer does the same
    // (`signatureIdentity`). Without it, quick-replying from a shared mailbox
    // silently drops the user's signature.
    const signatureIdentity = (sendingIdentity?.htmlSignature || sendingIdentity?.textSignature)
      ? sendingIdentity
      : primaryIdentity;
    // The classification label (enterprise pack): the original's, else the
    // default. A required label with neither: the full composer, with the
    // typed text, to pick one. Nothing is asked or sent before that.
    await whenPolicySettled();
    const quickLabel = automaticLabel({ email: headerFromEmail }, {
      headers: selectedEmail.headers,
      from: selectedEmail.from,
      accountId: selectedEmail.sourceClientAccountId,
    });
    if (quickLabel.missing) {
      toast.info(t('classification.quick_reply_needs_label'));
      await handleReply(body);
      return true;
    }

    // The same warnings, checks and finalisers as the composer's send
    // (lib/outgoing/send-pipeline.ts): a quick reply is no way around them.
    const settings = useSettingsStore.getState();
    const askBeforeQuickReply = (question: QuickReplyQuestion) => {
      switch (question.kind) {
        case 'placeholders':
          return confirmDialog({
            title: t('email_composer.placeholder_warning.title'),
            message: `${t('email_composer.placeholder_warning.message')} ${t('email_composer.placeholder_warning.found')}: ${question.found.join(', ')}`,
            confirmText: t('email_composer.placeholder_warning.send_anyway'),
            cancelText: t('email_composer.placeholder_warning.back'),
          });
        case 'attachment':
          return confirmDialog({
            title: t('email_composer.forgot_attachment.title'),
            message: t('email_composer.forgot_attachment.message', { keyword: question.keyword }),
            confirmText: t('email_composer.forgot_attachment.send_anyway'),
            cancelText: t('email_composer.forgot_attachment.back'),
          });
        case 'send':
          return confirmDialog({
            title: t('email_composer.send_confirm.title'),
            message: t('email_composer.send_confirm.message', { count: recipients.length }),
            confirmText: t('email_composer.send'),
          });
      }
    };
    // RFC 5322 §3.6.4 threading - keep the conversation stitched together (#234).
    const threading = computeReplyThreadingHeaders({
      messageId: selectedEmail.messageId,
      references: selectedEmail.references,
    });
    const replySubject = buildReplySubject(selectedEmail.subject || t('email_viewer.no_subject'), t('email_composer.prefix.reply'));
    // English fill-in words besides the UI language's, as the composer: AI
    // drafts and templates are often English. Without the English catalog
    // (offline, never loaded) the UI language's words still count.
    const englishPlaceholderWords = settings.placeholderWarningEnabled
      ? await loadEnglishMessages()
        .then((en) => (en as { email_composer: { placeholder_words: PlaceholderWords } }).email_composer.placeholder_words)
        .catch(() => null)
      : null;
    const prepared = await prepareQuickReply({
      body,
      signatureIdentity,
      sendingIdentity,
      separator: settings.signatureSeparatorEnabled,
      // The user's reply/forward signature toggle: off sends the bare text.
      insertSignature: settings.signatureReplyForwardEnabled,
      to: recipients,
      fromEmail: headerFromEmail,
      identityId: sendingIdentity?.id,
      subject: replySubject,
      inReplyTo: threading?.inReplyTo?.[0],
      composerId: extra?.composerId,
      // A plugin that said no told the user; one that crashed didn't.
      onSendCheckStopped: (outcome) => {
        if (outcome === 'failed') toast.error(t('email_composer.send_guard_failed'));
        if (outcome === 'guard-loading') toast.error(t('send_guards.not_running'));
        if (outcome === 'guard-failed') toast.error(t('send_guards.stopped_working'));
      },
      questions: {
        // The fill-in words of the UI language and of English, as the composer.
        placeholderWords: settings.placeholderWarningEnabled
          ? [...(englishPlaceholderWords ? [englishPlaceholderWords] : []), t.raw('email_composer.placeholder_words')]
          : null,
        attachmentKeywords: settings.attachmentReminderEnabled ? settings.attachmentReminderKeywords : null,
        confirmSend: settings.sendConfirmation,
        ask: askBeforeQuickReply,
      },
    });
    if (!prepared) return false;
    const { html: finalHtmlBody, text: finalBody } = prepared;

    const originalEmailId = selectedEmail.id;
    const originalSource = emailWriteSource(selectedEmail, client);
    const sendDelaySeconds = useSettingsStore.getState().sendDelaySeconds;
    let delayedUntil: string | undefined;
    if (sendDelaySeconds > 0) {
      if (!client.hasDelayedSend()) {
        // As in the composer: only a delay the user picked asks.
        const confirmed = !useSettingsStore.getState().explicitSettings.includes('sendDelaySeconds') || await confirmDialog({
          title: t('email_composer.send_delay_unsupported_title'),
          message: t('email_composer.send_delay_unsupported_confirm'),
          confirmText: t('email_composer.send'),
        });
        if (!confirmed) return false;
      } else {
        delayedUntil = undoDelayUntil(sendDelaySeconds);
      }
    }

    // The label goes on last, as in the composer.
    const labelled = classifyOutgoing(quickLabel.policy, quickLabel.label, { subject: replySubject });

    // Send reply with just the body text
    const result = await sendEmail(
      client,
      recipients,
      labelled.subject,
      finalBody,
      undefined,
      undefined,
      sendingIdentity?.id,
      headerFromEmail,
      undefined,
      headerFromName,
      finalHtmlBody,
      undefined,
      threading?.inReplyTo,
      threading?.references,
      delayedUntil,
      undefined,
      // Every step ran, so offline mode may keep the reply in its outbox (#523).
      { ...(labelled.labelHeaders ? { labelHeaders: labelled.labelHeaders } : {}), outbox: true },
    );
    // As after the composer's send: the server refused some recipients, held
    // reply or not, and nothing else would say they never get it.
    const refused = partlyRefusedWarning(result, tComposer);
    if (refused) toast.warning(refused);

    // Mark the original email as answered. Route the write to the email's own
    // account so the flag lands on shared/group-mailbox messages instead of
    // being dropped against the reaching account. (#281) Runs before the
    // scheduled early-return so a delayed (undo-send) reply is flagged too. (#985)
    // In the Undo window it waits until the reply really goes (mail-p2-8).
    const markAnswered = async () => {
      try {
        await useEmailStore.getState().markEmailKeyword(client, originalEmailId, '$answered', originalSource);
      } catch (e) {
        debug.error('Failed to set $answered keyword:', e);
      }
    };
    // "Archive after replying", as after the composer's send.
    const archivePlan = planArchiveAfterReply({
      mode: 'reply',
      email: selectedEmail,
      emailId: originalEmailId,
      client: originalSource.clientAccountId ? loginClientOf(originalSource.clientAccountId) : client,
      accountId: originalSource.accountId,
    });
    if (archivePlan && result.queued) toast.info(t('email_composer.archive_after_reply_queued'));
    const answerAndArchive = async () => {
      await markAnswered();
      if (archivePlan && !result.queued) await archiveAfterReply(archivePlan);
    };
    const held = holdSend(result, {
      answer: answerAndArchive,
      origin: { kind: 'quick-reply', emailId: originalEmailId, text: body },
    });
    if (!held) await answerAndArchive();
    echoSentReply(selectedEmail, {
      emailId: result.emailId, to: recipients, subject: labelled.subject, text: finalBody,
      fromEmail: headerFromEmail, fromName: headerFromName,
    });

    const refreshInlineRepliedThread = async () => {
      try {
        // The answered message's own conversation (refreshRepliedThread).
        await refreshRepliedThread(originalEmailId, originalSource, client);
      } catch (e) {
        debug.error('Failed to refresh replied thread after send:', e);
      }
    };

    if (result.scheduled) {
      await refreshScheduledMetadata(client);
      // As below: a failed refresh must not reach the quick-reply box.
      try {
        await refreshCurrentMailbox(client);
        await refreshInlineRepliedThread();
      } catch (error) {
        console.error('Quick reply scheduled, but refreshing the view failed:', error);
      }
      return true;
    }

    if (!refused && !result.queued) toast.success(t('notifications.email_sent'));

    // The reply is out: a failed refresh from here on must not reach the
    // quick-reply box, which would report the send as failed and invite a
    // duplicate.
    try {
      // Refresh emails to show the sent reply
      await refreshCurrentMailbox(client);
      await refreshInlineRepliedThread();
    } catch (error) {
      console.error('Quick reply sent, but refreshing the view failed:', error);
    }
    return true;
  };

  // Mountain View reads a message inside its conversation, as Gmail does: load
  // the rest of the thread (list properties only) whenever another opens.
  const mvConversationThreadId = readerConversationView && !cursorOnly ? (selectedEmail?.threadId ?? null) : null;
  const mvConversationRef = readerConversationView && !cursorOnly ? selectedEmail : null;
  const mvConversationRoute = (ref: Email, fallback: NonNullable<typeof client>) => {
    const source = resolveEmailBlobContext(ref, fallback);
    return { threadClient: source.client, accountId: source.accountId };
  };
  const mvBlobSource = resolveEmailBlobContext(mvConversationRef, client);
  // Do not render the previous owner's cards while the replacement loads.
  const mvConversation = mvConversationResult?.source.client === mvBlobSource.client
    && mvConversationResult?.source.accountId === mvBlobSource.accountId
    && mvConversationResult?.threadId === mvConversationThreadId
    ? mvConversationResult.emails : null;
  // Fetches the conversation around `ref`, oldest first. Opening a message
  // starts this next to the message fetch, and the effect below picks up that
  // same request rather than sending a second one.
  // `source`: where `ref` is, when the caller knows it better than the view
  // on screen (a link names its account).
  const loadMvConversation = (ref: Email, fallback: NonNullable<typeof client>, source?: EmailBlobContext): Promise<Email[] | null> => {
    const { threadClient, accountId } = source ? { threadClient: source.client, accountId: source.accountId } : mvConversationRoute(ref, fallback);
    if (!threadClient) return Promise.resolve(null);
    const pending = mvConversationLoadRef.current;
    // Bare ids overlap across shared owners and across connected clients.
    if (pending?.client === threadClient && pending.accountId === accountId
      && pending.threadId === ref.threadId && pending.emailId === ref.id
      && Date.now() - pending.startedAt < 10_000) return pending.promise;
    const promise = (async () => {
      const thread = await threadClient.getThread(ref.threadId, accountId);
      const ids = thread?.emailIds ?? [];
      if (ids.length < 2) return null;
      const emails = await threadClient.getSomeEmails(ids, accountId);
      for (const e of emails) {
        // Carry the open message's source stamps, so opening one of these
        // in a merged view reaches the right account.
        e.accountId = ref.accountId;
        e.accountLabel = ref.accountLabel;
        e.sourceClientAccountId = ref.sourceClientAccountId;
        e.sourceAccountId = ref.sourceAccountId;
      }
      const scheduledSubmissionByEmailId = useEmailStore.getState().scheduledSubmissionByEmailId;
      const annotated = annotateScheduledEmails(emails, scheduledSubmissionByEmailId);
      conversationDraftsRef.current = {
        threadId: ref.threadId, emailId: ref.id,
        drafts: annotated.filter((e) => e.id !== ref.id && e.keywords?.$draft),
      };
      return annotated
        .filter((e) => e.id === ref.id || !e.keywords?.$draft)
        .sort((a, b) => a.receivedAt.localeCompare(b.receivedAt));
    })().catch(() => null);
    mvConversationLoadRef.current = { client: threadClient, accountId, threadId: ref.threadId, emailId: ref.id, startedAt: Date.now(), promise };
    return promise;
  };

  useEffect(() => {
    ++mvConversationOpenSeqRef.current;
    const settled = mvConversationSettledRef.current;
    mvConversationSettledRef.current = null;
    if (!mvConversationThreadId || !client || !mvConversationRef) {
      setMvConversationResult(null);
      setMvConversationLoading(null);
      return;
    }
    if (settled && settled.emailId === mvConversationRef.id && settled.threadId === mvConversationThreadId
      && settled.client === mvBlobSource.client && settled.accountId === mvBlobSource.accountId) {
      // The open already has the conversation on screen with the message.
      setMvConversationLoading(null);
      return () => { ++mvConversationOpenSeqRef.current; };
    }
    let cancelled = false;
    setMvConversationResult(null);
    setMvConversationLoading(mvConversationThreadId);
    void loadMvConversation(mvConversationRef, client).then((conversation) => {
      if (cancelled) return;
      setMvConversationResult(conversation ? {
        emails: conversation, source: mvBlobSource, threadId: mvConversationThreadId,
      } : null);
      setMvConversationLoading(null);
    });
    return () => { cancelled = true; ++mvConversationOpenSeqRef.current; };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- keyed on the open message, not on every list refresh
  }, [mvConversationThreadId, mvConversationRef?.id, mvBlobSource.client, mvBlobSource.accountId, client]);

  // mail-p2-1: a reply that went out shows at the end of the open
  // conversation at once, then the server's reading of the thread replaces
  // it (a moment later, and again after a few seconds for a server that
  // threads new mail late).
  const confirmConversation = async (ref: Email) => {
    if (!client || useEmailStore.getState().selectedEmail?.threadId !== ref.threadId) return;
    mvConversationLoadRef.current = null;
    const fresh = await loadMvConversation(ref, client);
    if (!fresh || useEmailStore.getState().selectedEmail?.threadId !== ref.threadId) return;
    // A reply read back in its Undo window carries its send time; once that
    // has passed it went out, whatever the scheduled list said then.
    const settled = settleSent(fresh);
    setMvConversationResult((prev) => prev && prev.threadId === ref.threadId
      ? { ...prev, emails: mergeEchoes(settled, prev.emails) }
      : prev);
    // The list row counts the reply too, once the server has it (mail-p3, p2-1).
    useEmailStore.setState((state) => {
      const counts = raiseThreadCount(state.threadEmailCounts, threadKeyFor(ref), fresh.length);
      return counts ? { threadEmailCounts: counts } : {};
    });
  };
  const echoSentReply = (replied: Email | null | undefined, sent: {
    emailId?: string; to: string[]; cc?: string[]; subject: string; text: string; fromEmail?: string; fromName?: string;
  }) => {
    if (!replied || !client || !readerConversationView) return;
    const open = useEmailStore.getState().selectedEmail;
    if (!open || open.threadId !== replied.threadId) return;
    const echo = sentEcho({ ...sent, threadId: replied.threadId });
    setMvConversationResult((prev) => {
      if (prev && prev.threadId === replied.threadId) return { ...prev, emails: addEcho(prev.emails, echo) };
      if (prev) return prev;
      // A message alone so far: it becomes a conversation of two.
      return { emails: [open, echo], source: resolveEmailBlobContext(open, client), threadId: replied.threadId };
    });
    for (const delay of [2000, 9000]) setTimeout(() => { void confirmConversation(open); }, delay);
  };
  const dropEcho = (emailId: string | undefined) => {
    if (!emailId) return;
    setMvConversationResult((prev) => {
      if (!prev || !prev.emails.some((e) => e.id === emailId)) return prev;
      const emails = prev.emails.filter((e) => e.id !== emailId);
      return emails.length > 1 ? { ...prev, emails } : null;
    });
  };

  // The open message's reply draft (compose-p2-6), also in Mountain View,
  // whose conversation leaves drafts out (#1937). Not on a phone, whose
  // conversation lists them.
  const replyDraftMessageIds = String(selectedEmail?.messageId ?? '');
  useEffect(() => {
    const open = selectedEmail;
    if (!client || !open || open.keywords?.$draft || isMobile || isScheduledView || !replyDraftMessageIds) {
      setReplyDraft(null);
      return;
    }
    const fresh = replyDraftScan?.emailId === open.id;
    const noted = conversationDraftsRef.current;
    const known = noted && noted.threadId === open.threadId && noted.emailId === open.id ? noted.drafts : null;
    if (!fresh && !known) {
      // The conversation isn't here yet: keep what this message had.
      setReplyDraft((prev) => (prev?.emailId === open.id ? prev : null));
      return;
    }
    if (!fresh && known?.length === 0) {
      setReplyDraft(null);
      return;
    }
    const { client: threadClient, accountId, clientAccountId } = resolveEmailBlobContext(open, client);
    if (!threadClient) return;
    let cancelled = false;
    void (async () => {
      const drafts = fresh ? await threadDrafts(threadClient, open.threadId, accountId).catch(() => []) : known ?? [];
      const found = await findReplyDraft(drafts, open, (id) => threadClient.getEmail(id, accountId), viewTrashIds());
      if (cancelled) return;
      setReplyDraft(found ? {
        emailId: open.id,
        draft: { ...found, sourceClientAccountId: open.sourceClientAccountId, sourceAccountId: open.sourceAccountId },
        source: { accountId, localAccountId: clientAccountId ?? activeAccountId ?? undefined },
      } : null);
    })();
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- keyed on the open message and what can change its drafts
  }, [selectedEmail?.id, replyDraftMessageIds, mvConversationResult, replyDraftScan, client, isMobile, isScheduledView]);
  // A composer closing may have saved, sent or discarded a reply draft.
  const scanReplyDrafts = () => {
    const open = useEmailStore.getState().selectedEmail;
    if (open) setReplyDraftScan((prev) => ({ emailId: open.id, n: (prev?.n ?? 0) + 1 }));
  };
  const composerWasOpenRef = useRef(showComposer);
  useEffect(() => {
    if (composerWasOpenRef.current && !showComposer) scanReplyDrafts();
    composerWasOpenRef.current = showComposer;
  }, [showComposer]);
  const discardReplyDraft = () => {
    const kept = replyDraft;
    if (!kept) return;
    setReplyDraft(null);
    discardWithUndo(() => {
      void discardDraftVersion(draftVersionOf(kept.draft, kept.source), t).then(scanReplyDrafts);
    }, { discarded: tComposeUx('draft_discarded'), undo: tComposeUx('undo') }, () => setReplyDraft(kept));
  };

  const patchMvConversation = (id: string, patch: (e: Email) => Email) =>
    setMvConversationResult(prev => prev ? {
      ...prev, emails: prev.emails.map(e => e.id === id ? patch(e) : e),
    } : null);

  // An unfolded conversation message needs its body: the thread fetch above
  // only carries list properties.
  const handleLoadConversationEmail = async (target: Email): Promise<Email | null> => {
    if (!client) return null;
    const { threadClient, accountId } = mvConversationRoute(target, client);
    if (!threadClient) return null;
    const openSeq = mvConversationOpenSeqRef.current;
    const fetched = await threadClient.getEmail(target.id, accountId);
    if (!fetched || openSeq !== mvConversationOpenSeqRef.current) return null;
    const full: Email = {
      ...fetched,
      accountId: target.accountId,
      accountLabel: target.accountLabel,
      sourceClientAccountId: target.sourceClientAccountId,
      sourceAccountId: target.sourceAccountId,
    };
    patchMvConversation(target.id, (e) => ({ ...full, keywords: e.keywords }));
    return full;
  };

  // Reading an unfolded message marks it read. Older messages of the thread
  // are often not in the loaded list (another folder, an older page), where
  // the store's markAsRead has nothing to update, so those go to the server
  // directly. (#1222)
  const handleMarkConversationEmailRead = async (target: Email) => {
    if (!client || target.keywords?.$seen) return;
    try {
      if (useEmailStore.getState().emails.some((e) => e.id === target.id)) {
        await markAsRead(client, target.id, true, emailKeyFor(target));
        // Still unread: a plugin stopped it, so the copy here stays unread too.
        if (!useEmailStore.getState().emails.find((e) => emailKeyFor(e) === emailKeyFor(target))?.keywords?.$seen) return;
      } else {
        // Not in the store's list, so the store action can't ask plugins.
        if (emailHooks.onBeforeEmailReadStateChange.size > 0
          && !(await emailHooks.onBeforeEmailReadStateChange.intercept({ emailIds: [target.id], read: true }))) {
          return;
        }
        const { threadClient, accountId } = mvConversationRoute(target, client);
        if (!threadClient) return;
        await threadClient.markAsRead(target.id, true, accountId);
        void emailHooks.onEmailReadStateChange.emit({ emailIds: [target.id], read: true });
      }
      patchMvConversation(target.id, (e) => ({ ...e, keywords: { ...e.keywords, $seen: true } }));
    } catch (error) {
      console.error('Failed to mark conversation message read:', error);
    }
  };

  // Show loading state while checking auth
  // The sidebar is memoised; handlers that keep their identity across renders
  // are what let it skip the mail view's renders (opening a message, a list
  // update), which change nothing it shows.
  const sidebarHandlers = useStableHandlers({
    onOpenStarred: mvShell ? goToStarred : undefined,
    onOpenSavedSearch: openSavedSearch,
    onManageSavedSearch: manageSavedSearch,
    onMailboxSelect: handleMailboxSelect,
    onTagSelect: handleTagSelect,
    // Mark as read, Empty, New folder and Mark all have other callers, for the folder that is open.
    onMarkFolderRead: (mailboxId: string) => { toActiveLogin(mailboxId); return handleMarkFolderRead(mailboxId); },
    onEmptyFolder: (mailboxId: string) => { toActiveLogin(mailboxId); return handleEmptyFolderFromContextMenu(mailboxId); },
    onCreateFolder: (accountId?: string) => {
      if (toActiveLogin()) return handleCreateFolderFromContextMenu(accountId);
      toast.error(tCtxMenu('mailbox_context_menu.toast_error_create'));
    },
    onMarkFolderTreeRead: handleMarkFolderTreeRead,
    onMarkAllFoldersRead: () => {
      if (toActiveLogin()) return handleMarkAllFoldersRead();
      toast.error(tCtxMenu('mailbox_context_menu.toast_error_mark_read'));
    },
    onEmptyUnifiedMailbox: handleEmptyUnifiedMailboxFromContextMenu,
    onCreateSubfolder: handleCreateSubfolderFromContextMenu,
    onRenameFolder: handleRenameFolderFromContextMenu,
    onDeleteFolder: handleDeleteFolderFromContextMenu,
    onShareFolder: supportsMailboxSharing ? handleShareFolderFromContextMenu : undefined,
    onImportEmail: handleImportEmailFromContextMenu,
    onRefreshMailboxes: handleRefreshMailboxes,
    onCompose: () => {
      void handleCompose(() => {
        if (isMobile) setSidebarOpen(false);
      });
    },
    onSidebarClose: () => setSidebarOpen(false),
    onAccountMailboxSelect: handleAccountMailboxSelect,
    onLoginSharedMailboxSelect: handleLoginSharedMailboxSelect,
  });

  // Mail's commands in the palette (Ctrl/⌘+K), on the open message, plus a
  // "Go to" for every folder. Compose is the palette's own.
  const paletteEmail = isScheduledView ? null : selectedEmail;
  const hasPaletteEmail = () => !!paletteEmail;
  const paletteMailboxesById = new Map(mailboxes.map((mb) => [mb.id, mb]));
  const paletteMailboxName = (mb: Mailbox) => localizeMailboxName(mb.role, mb.name, (k) => t(`sidebar.mailboxes.${k}`));
  useRegisterCommands(t('sidebar.mail'), [
    { id: 'reply', label: t('context_menu.reply'), icon: Reply, shortcut: 'r', when: hasPaletteEmail, run: () => void handleReply() },
    { id: 'reply-all', label: t('context_menu.reply_all'), icon: ReplyAll, shortcut: 'a', when: hasPaletteEmail, run: () => void handleReplyAll() },
    { id: 'forward', label: t('context_menu.forward'), icon: Forward, shortcut: 'f', when: hasPaletteEmail, run: () => void handleForward() },
    {
      id: 'archive', label: t('context_menu.archive'), icon: Archive, shortcut: 'e',
      when: () => !!paletteEmail && archiveActionEnabled && conversationRole !== 'archive',
      run: () => void handleArchive(paletteEmail),
    },
    { id: 'delete', label: t('context_menu.delete'), icon: Trash2, shortcut: '#', when: hasPaletteEmail, run: () => void handleDelete(paletteEmail) },
    {
      id: 'move', label: t('context_menu.move_to_dialog'), icon: FolderInput, keywords: [t('context_menu.move_to')],
      when: hasPaletteEmail, run: () => { if (paletteEmail) openMoveDialogFor(paletteEmail); },
    },
    {
      id: 'mark-unread', label: t('context_menu.mark_unread'), icon: Mail, shortcut: 'u',
      when: () => !!paletteEmail?.keywords?.$seen,
      run: () => { if (client && paletteEmail) void markReadWithUndo(paletteEmail, false).catch(toastUpdateFailure); },
    },
    {
      id: 'mark-read', label: t('context_menu.mark_read'), icon: MailOpen, shortcut: 'Shift + I',
      when: () => !!paletteEmail && !paletteEmail.keywords?.$seen,
      run: () => { if (client && paletteEmail) void markReadWithUndo(paletteEmail, true).catch(toastUpdateFailure); },
    },
    {
      id: 'star', label: paletteEmail?.keywords?.$flagged ? t('context_menu.unstar') : t('context_menu.star'), icon: Star, shortcut: 's',
      when: hasPaletteEmail, run: () => void handleToggleStar(),
    },
    {
      id: 'spam', label: conversationInJunk ? t('context_menu.not_spam') : t('context_menu.mark_as_spam'),
      icon: conversationInJunk ? ShieldCheck : ShieldAlert, shortcut: '!',
      when: () => !!paletteEmail && conversationSpamApplicable,
      run: () => void (conversationInJunk ? handleUndoSpam(paletteEmail) : handleMarkAsSpam(paletteEmail)),
    },
    // Into the open folder, as the folder's own menu does it.
    {
      id: 'import', label: t('mail_import.menu_import'), icon: Upload,
      run: () => openMailImport({ mailboxId: selectedMailbox || undefined }),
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
          label: t('context_menu.go_to_folder', { folder: where ? `${name} · ${where}` : name }),
          icon: Folder,
          keywords: where ? [name, where] : [name],
          run: () => void handleMailboxSelect(mb.id),
        };
      }),
  ], !isEmbedded);

  if (!initialCheckDone || authLoading || (!isAuthenticated || !client)) {
    return <MailSkeleton label={skeletonLabels.label} labels={skeletonLabels.labels} embedded={isEmbedded} />;
  }

  // Get current mailbox name for mobile header
  const currentMailboxName = isScheduledView
    ? t('sidebar.scheduled')
    : (() => {
        const mb = mailboxes.find(m => m.id === selectedMailbox);
        return mb
          ? localizeMailboxName(mb.role, mb.name, (k) => t(`sidebar.mailboxes.${k}`))
          : "Inbox";
      })();
  // A send in its Undo window isn't counted in Sent or Scheduled yet (mail-p2-8),
  // nor once its time has come and the server still lists it (mail-p3, p2-1).
  const heldSendView = withoutHeldSend(mailboxes, scheduledShownTotal(scheduledTotal, scheduledSends.values(), scheduledClock), pendingUndoSend);
  const isHorizontalMailLayout = mailLayout === 'horizontal' && !isMobile;
  // Under Mountain View on desktop the composer floats over the list in a
  // docked window instead of taking the reading pane. A reply, and a reply
  // draft resumed on its message (#1937), opens in the conversation.
  const mvInlineReply = mvShell && showComposer && !isEmbedded && !mvReplyPoppedOut
    && ((pendingDraft?.mode ?? composerMode) !== 'compose' || resumedReplySession === composerSessionId)
    && Boolean(selectedEmail);
  const floatingComposer = mvShell && showComposer && !isEmbedded && !mvInlineReply;
  // Elsewhere on a computer a reply or forward docks under the message it
  // answers, which stays readable above it, as in Gmail and Outlook. Not
  // for a draft being edited: that message is the draft itself, and not
  // with Replies under the message off: then it takes the pane, as a new
  // message does.
  // Decided as it opens and kept for the session: moving it would mount it
  // anew when the message goes away (another folder opened meanwhile) or
  // the setting changes while it is open.
  const dockCandidate = !mvShell && !isMobile && showComposer && !isEmbedded && !floatingComposer
    && ((pendingDraft?.mode ?? composerMode) !== 'compose' || resumedReplySession === composerSessionId);
  const dockWanted = dockCandidate && Boolean(selectedEmail) && !selectedEmail?.keywords?.$draft;
  if (dockWanted && !replyUnderMessage && dockedSession !== composerSessionId && paneSession !== composerSessionId) {
    setPaneSession(composerSessionId);
  }
  const dockOnOpen = dockWanted && replyUnderMessage && paneSession !== composerSessionId;
  if (dockOnOpen && dockedSession !== composerSessionId) setDockedSession(composerSessionId);
  const dockedReply = dockCandidate && (dockOnOpen || dockedSession === composerSessionId);
  const composerHost = floatingComposer ? 'window' : mvInlineReply ? 'inline' : dockedReply ? 'dock' : 'pane';
  composerHostRef.current = composerHost;
  const hasViewerContent = (showComposer && !floatingComposer) || messageInReader;
  // A linked message on a phone opens over the list, as one picked there does.
  const mobileView = deepLinkPane !== null && isMobile ? 'viewer' : activeView;
  const shouldCollapseListPane = !isMobile && isFocusedMailLayout && hasViewerContent;
  const shouldHideViewerPane = !isMobile && !hasViewerContent && isFocusedMailLayout;
  const shouldHideHorizontalViewerPane = isHorizontalMailLayout && !hasViewerContent;
  // Where the empty reading pane shows beside the list, it holds the
  // first-run tips (mail-15) and a selection's actions (mail-10).
  const emptyPaneBesideList = !isMobile && !isFocusedMailLayout && !isHorizontalMailLayout;

  // Handle email selection with mobile view switching
  // A mouse pressed on a row: the click that follows opens the message, so
  // its content is requested now (see lib/email-prefetch). Resolved the way
  // handleEmailSelect resolves it, so the open finds this very request.
  const handleEmailPrefetch = (email: Email) => {
    if (!client) return;
    const { client: fetchClient, accountId } = resolveEmailBlobContext(email, client);
    if (fetchClient) prefetchEmailContent(fetchClient, email.id, accountId);
  };

  const handleEmailSelect = async (
    email: { id: string } & Partial<Pick<Email, 'sourceClientAccountId' | 'sourceAccountId'>>,
    opts?: { cursor?: boolean },
  ): Promise<OpenEmailOutcome> => {
    if (!client || !email) return new Error('the mail page is not ready');
    if (hasOldRows(useEmailStore.getState())) return new Error('the list is still loading');
    setCursorOnly(false);
    setOpenFailure(null);

    // If composing, close the composer the way its X does: it keeps the
    // draft and says so. Mountain View's compose window stays open while
    // other mail is read, as Gmail's does. (#1229)
    if (showComposer && !floatingComposer) {
      const requestClose = composerRequestCloseRef.current;
      if (requestClose) requestClose();
      else setShowComposer(false);
    }

    // Find the list-level email for metadata (accountId, scheduled flags, etc.).
    //
    // JMAP email ids are only unique per account (RFC 8621 §1.3) and Stalwart
    // hands out overlapping id ranges, so in aggregate views one bare id can name
    // unrelated mails in different accounts. Prefer the clicked object itself (it
    // is the list row) and only fall back to an id lookup that also matches the
    // source stamps — never the first bare-id hit. (#847)
    const listEmail: Partial<Email> | undefined =
      activeEmails.find(e => e === email)
      ?? activeEmails.find(e =>
        e.id === email.id
        && (email.sourceClientAccountId === undefined || e.sourceClientAccountId === email.sourceClientAccountId)
        && (email.sourceAccountId === undefined || e.sourceAccountId === email.sourceAccountId))
      ?? (email.sourceClientAccountId ? email : undefined);

    // Expanding a conversation may have scheduled a delayed "mark read" for
    // it (markAsReadDelay). Moving on to a message outside that conversation
    // (j/k, a click) drops it, as the reading pane drops its own pending
    // mark; the conversation stays expanded.
    const openRef = (listEmail ?? email) as Partial<Email>;
    if (openRef.threadId) {
      const openThreadKey = threadKeyFor(openRef as Email);
      const emailStore = useEmailStore.getState();
      for (const key of emailStore.expandedThreadIds) {
        if (key !== openThreadKey) emailStore.cancelAutoMarkThreadAsRead(key);
      }
    }

    // Only the newest open may touch the viewer: a slow fetch for a message
    // the user has already clicked away from must neither replace the one
    // they are looking at nor end its loading state.
    const openSeq = ++emailOpenSeqRef.current;
    const previousEmail = useEmailStore.getState().selectedEmail;
    // The logins of the message on screen and of the one opening. A login
    // signed out (or dropped) while this open is on its way takes its
    // messages with it: the reader neither goes back to its message nor
    // shows the one arriving, and the browsed folder has moved on anyway.
    const previousLogin = readerLoginOf(previousEmail);
    const openingLogin = readerLoginOf(listEmail);
    const fallbackEmail = () => (previousEmail && stillLoginsMessage(previousEmail, previousLogin) ? previousEmail : null);
    const openStillHolds = () => stillLoginsMessage(listEmail, openingLogin);
    const folder = captureOpenFolder();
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
    if (rowEmail) {
      beginOpenEmail(rowEmail);
    } else {
      setLoadingEmail(true);
    }

    // On mobile, switch to viewer
    if (isMobile) {
      closePhoneConversation();
      setActiveView("viewer");
    }

    // Fetch the full content
    try {
      const source = resolveEmailBlobContext(listEmail ?? null, client);
      const { client: fetchClient, accountId } = source;
      if (!fetchClient) {
        console.warn('[mail-app] No connected client for email source');
        if (openSeq === emailOpenSeqRef.current) abandonOpenEmail(fallbackEmail());
        return new Error('no connected login reaches the account');
      }

      // Mountain View shows the message inside its conversation: fetch that
      // alongside the message, so the two appear together. (#1223)
      // A thread the list counts as one message has no conversation to fetch
      // (the counts come with the page, across folders, drafts included): the
      // open is one request instead of two.
      const conversationPrefetch = readerConversationView && listEmail?.id && listEmail.threadId
        ? (useEmailStore.getState().threadEmailCounts.get(threadKeyFor(listEmail as Email)) === 1
          ? Promise.resolve(null)
          : loadMvConversation(listEmail as Email, client))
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
        const scheduledSubmissionByEmailId = useEmailStore.getState().scheduledSubmissionByEmailId;
        const annotated = annotateScheduledEmail(fullEmail, scheduledSubmissionByEmailId);
        if (annotated.isScheduled) {
          fullEmail.scheduledSendAt = annotated.scheduledSendAt;
          fullEmail.emailSubmissionId = annotated.emailSubmissionId;
          fullEmail.scheduledIdentityId = annotated.scheduledIdentityId;
          fullEmail.scheduledUndoStatus = annotated.scheduledUndoStatus;
          fullEmail.scheduledAccountId = annotated.scheduledAccountId;
          fullEmail.isScheduled = true;
        } else if (listEmail?.isScheduled) {
          fullEmail.scheduledSendAt = listEmail.scheduledSendAt;
          fullEmail.emailSubmissionId = listEmail.emailSubmissionId;
          fullEmail.scheduledIdentityId = listEmail.scheduledIdentityId;
          fullEmail.scheduledUndoStatus = listEmail.scheduledUndoStatus;
          fullEmail.scheduledAccountId = listEmail.scheduledAccountId;
          fullEmail.isScheduled = true;
          fullEmail.isSmimeScheduled = listEmail.isSmimeScheduled;
        }
        // Re-stamp the source reference so later actions on the open email
        // resolve to the right account (the fetched object lacks these).
        if (listEmail?.sourceClientAccountId) {
          fullEmail.accountId = listEmail.accountId;
          fullEmail.accountLabel = listEmail.accountLabel;
          fullEmail.sourceFolder = listEmail.sourceFolder;
        }
        // Only stamped rows are re-stamped. A direct-folder row stays
        // unstamped, since threadKeyFor scopes keys by these stamps.
        fullEmail.sourceAccountId = listEmail?.sourceAccountId;
        fullEmail.sourceClientAccountId = listEmail?.sourceClientAccountId;
        if (conversationPrefetch) {
          // Wait a little for the conversation, never long: past that the
          // viewer shows a placeholder until it arrives.
          const conversation = await Promise.race([
            conversationPrefetch,
            new Promise<undefined>((resolve) => setTimeout(() => resolve(undefined), MV_CONVERSATION_WAIT_MS)),
          ]);
          if (openSeq !== emailOpenSeqRef.current) return 'opened';
          if (!folder.stillOpen()) return cameTooLate();
          if (!openStillHolds()) {
            abandonOpenEmail(fallbackEmail());
            return new Error('the login of the message went away');
          }
          if (conversation !== undefined) {
            setMvConversationResult(conversation ? {
              emails: conversation, source, threadId: fullEmail.threadId,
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
      // The client answers a failed fetch with no message. Offline that
      // says nothing about the message: the reader says it needs a connection.
      if (offlineNow(client)) {
        abandonOpenEmail(null);
        setOpenFailure({ target: email, offline: true });
        return new Error('offline');
      }
      abandonOpenEmail(fallbackEmail());
      return 'missing';
    } catch (error) {
      console.error('Failed to fetch email content:', error);
      if (openSeq === emailOpenSeqRef.current) {
        if (!folder.stillOpen()) return cameTooLate();
        // Offline the reader says why instead of going blank or back to the
        // last message; another failure says so too when there's nothing to go back to.
        const offline = offlineNow(client);
        const back = offline ? null : fallbackEmail();
        abandonOpenEmail(back);
        if (offline || !back) setOpenFailure({ target: email, offline });
      }
      return error instanceof Error ? error : new Error(String(error));
    }
  };

  pluginOpenEmailRef.current = handleEmailSelect;
  reopenEmailRef.current = handleEmailSelect;

  // Handle back navigation from viewer on mobile.
  // Reset to list state directly. We can't just call window.history.back()
  // because the nav hook pushes a new entry for every email the user opens,
  // so history.back() would pop to the previous email rather than the list.
  // The OS / hardware back button is still wired through popstate → handleNavRestore.
  const handleMobileBack = () => {
    if (conversationThread) {
      closePhoneConversation();
    }
    selectEmail(null);
    setActiveView("list");
  };

  // Navigate to next/previous email in the list
  const selectedEmailIndex = selectedEmail ? usableEmails.findIndex(e => emailKeyFor(e) === emailKeyFor(selectedEmail)) : -1;

  const handleNavigateNext = selectedEmailIndex >= 0 && selectedEmailIndex < usableEmails.length - 1
    ? () => handleEmailSelect(usableEmails[selectedEmailIndex + 1])
    : undefined;

  const handleNavigatePrev = selectedEmailIndex > 0
    ? () => handleEmailSelect(usableEmails[selectedEmailIndex - 1])
    : undefined;

  // Handle opening conversation view on mobile
  const handleOpenConversation = async (thread: ThreadGroup) => {
    if (!client) return;
    const source = resolveEmailBlobContext(thread.latestEmail, client);
    // Never fetch a stamped thread through an unrelated login.
    if (!source.client) return;
    const openSeq = ++conversationOpenSeqRef.current;

    useEmailStore.getState().holdListRow(thread.threadKey);
    conversationFolderRef.current = captureOpenFolder();
    setConversationThread(thread);
    setConversationBlobSource(source);
    setConversationEmails([]);
    setIsLoadingConversation(true);
    setActiveView("viewer");

    try {
      const emails = await source.client.getThreadEmails(thread.threadId, source.accountId);
      if (openSeq !== conversationOpenSeqRef.current) return;
      // Preserve UI identity stamps; direct-folder messages stay unstamped.
      const ref = thread.latestEmail;
      setConversationEmails(emails.map(e => ({
        ...e,
        accountId: ref.accountId,
        accountLabel: ref.accountLabel,
        sourceClientAccountId: ref.sourceClientAccountId,
        sourceAccountId: ref.sourceAccountId,
      })));
    } catch (error) {
      if (openSeq !== conversationOpenSeqRef.current) return;
      console.error('Failed to fetch thread emails:', error);
      setConversationEmails(thread.emails);
    } finally {
      if (openSeq === conversationOpenSeqRef.current) setIsLoadingConversation(false);
    }
  };

  // Handle reply from conversation view
  const handleConversationReply = async (email: Email) => {
    const composerWasOpen = showComposer;
    await closeOpenComposer();
    if (await resumeReplyDraft(email, composerWasOpen)) return;
    email = await emailHooks.onBeforeComposeOpenToReply.transform(email);
    selectEmail(email);
    await prepareComposerQuoteHeader(email, 'reply');
    await withComposeGate('reply', { source: email }, () => {
      startFreshComposerSession();
      setComposerMode('reply');
      setShowComposer(true);
      if (isMobile) setActiveView('viewer');
    });
  };

  const handleConversationReplyAll = async (email: Email) => {
    const composerWasOpen = showComposer;
    await closeOpenComposer();
    if (await resumeReplyDraft(email, composerWasOpen, 'replyAll')) return;
    email = await emailHooks.onBeforeComposeOpenToReplyAll.transform(email);
    selectEmail(email);
    await prepareComposerQuoteHeader(email, 'replyAll');
    await withComposeGate('replyAll', { source: email }, () => {
      startFreshComposerSession();
      setComposerMode('replyAll');
      setShowComposer(true);
      if (isMobile) setActiveView('viewer');
    });
  };

  const handleConversationForward = async (email: Email) => {
    await closeOpenComposer();
    email = await emailHooks.onBeforeComposeOpenToForward.transform(email);
    selectEmail(email);
    await prepareComposerQuoteHeader(email, 'forward');
    await withComposeGate('forward', { source: email }, () => {
      startFreshComposerSession();
      setComposerMode('forward');
      setShowComposer(true);
      if (isMobile) setActiveView('viewer');
    });
  };

  // The folder the advanced search runs in. Scopes the search only - it does
  // not navigate the mail list. `rerun` re-queries straight away when a search
  // is running; Mountain View's form waits for its Search button instead.
  const renderSearchFolderSelect = (className: string, rerun: boolean) => (
    <select
      aria-label={t('advanced_search.search_in')}
      value={searchMailboxId}
      onChange={(e) => {
        setSearchMailboxId(e.target.value);
        // Only re-query when a search is actually running;
        // otherwise just remember the scope for the next one.
        if (rerun && (searchQuery.trim() || !isFilterEmpty(searchFilters))) handleAdvancedSearch();
      }}
      className={className}
    >
      <option value="">{t("advanced_search.all_folders_except_spam_trash")}</option>
      <option value={SEARCH_SCOPE_ALL_FOLDERS}>{t("advanced_search.all_folders")}</option>
      {searchScopeFolders.own.map((mb) => (
        <option key={mb.id} value={mb.id}>
          {"\u00A0".repeat(mb.depth * 3)}{localizeMailboxName(mb.role, mb.name, (k) => t(`sidebar.mailboxes.${k}`))}
        </option>
      ))}
      {searchScopeFolders.shared.map((group) => (
        <optgroup key={group.ownerId} label={group.label}>
          {group.mailboxes.map((mb) => (
            <option key={mb.id} value={mb.id}>
              {"\u00A0".repeat(mb.depth * 3)}{localizeMailboxName(mb.role, mb.name, (k) => t(`sidebar.mailboxes.${k}`))}
            </option>
          ))}
        </optgroup>
      ))}
    </select>
  );

  // The composer, rendered in the reading pane - or, under Mountain View on
  // desktop, in a window docked over the list (see MvComposeWindow).
  const composerNode = (
    <ErrorBoundary
      fallback={ComposerErrorFallback}
      onReset={() => {
        setShowComposer(false);
        setComposerMode('compose');
        setComposerQuoteHeader(null);
      }}
    >
      <EmailComposer
        key={`${composerSessionId}:${composerRemount}`}
        mode={pendingDraft?.mode ?? composerMode}
        composeFromAccountEmail={resolveComposeAccountEmail(
          mailboxes,
          selectedMailbox,
          useAccountStore
            .getState()
            .getAccountById(viewingAccountId ?? activeAccountId ?? '')?.email,
        )}
        replyTo={inlineComposerReplyTo}
        initialDraftText={composerDraftText}
        initialData={pendingDraft}
        prefill={composerPrefill}
        initialFiles={composerInitialFiles}
        sessionKey={`inline-${composerSessionId}`}
        docked={composerHost === 'dock'}
        // The docked reply's kind menu: Forward opens a forward of the message it answers.
        onSwitchToForward={composerHost === 'dock' && composerSourceEmail ? () => {
          void (composerSourceEmail.id === selectedEmail?.id ? handleForward() : handleConversationForward(composerSourceEmail));
        } : undefined}
        sourceEmailId={answeredEmailId}
        fileTargets={composerFileTargets}
        onSaveState={(data) => {
          // A composer whose session another one has replaced: its state
          // belongs to no composer on screen. Taken as the new session's,
          // it turned a new message into the old reply and moved it between
          // the dock and the pane for ever (React error 185, compose-p2-1).
          // Whatever opens a composer closes the old one first, which saves it.
          if (composerSessionRef.current !== composerSessionId) return;
          // A recovery remount supersedes the stand-in in the new host.
          // Empty snapshots are still valid from the current owner.
          if (composerRemountRef.current !== composerRemount) return;
          setComposerPrefill(null);
          if (suppressComposerStateSaveSessionRef.current === composerSessionId) {
            suppressComposerStateSaveSessionRef.current = null;
            return;
          }
          // The window widened into Pro's width, which takes this page over:
          // the draft goes on in a compose tab.
          if (!isEmbedded && useSettingsStore.getState().proInterface && window.matchMedia(atLeast(PHONE_BELOW)).matches) {
            useProTabStore.getState().openComposeTab({
              sessionId: composerSessionId + 1,
              mode: data.mode,
              replyTo: data.replyTo,
              initialData: data,
              sourceEmailId: answeredEmailId ?? null,
              sourceEmailSource: answeredEmailSource ?? null,
              title: data.subject?.trim() || t('email_composer.new_message'),
            });
            return;
          }
          // Still open in another host: the one mounted there started before
          // these edits arrived. The composer calls the handler of its first
          // render, so composerHost is the host this instance lived in.
          if (showComposerRef.current && composerHostRef.current !== composerHost) {
            // Relinquish ownership now, before the stand-in's cleanup (including
            // Strict Mode's effect replay) can replace the snapshot below.
            composerRemountRef.current += 1;
            setComposerRemount(composerRemountRef.current);
          }
          setPendingDraft(data);
        }}
        onSend={async (data, state) => {
          const outcome = await handleEmailSend(data, state);
          // Refused: nothing went, and the composer keeps the message as it was.
          if (outcome === false) return outcome;
          setPendingDraft(null);
          setComposerPrefill(null);
          scanReplyDrafts();
          return outcome;
        }}
        onSendFailed={(state) => {
          setPendingDraft(state);
          setShowComposer(true);
          if (isMobile) setActiveView('viewer');
        }}
        onScheduledSendCreated={async () => {
          if (client) {
            await refreshScheduledMetadata(client);
            if (isScheduledView) await fetchScheduledEmails(client);
          }
          setShowComposer(false);
          setPendingDraft(null);
          if (isMobile && !useEmailStore.getState().selectedEmail) setActiveView('list');
        }}
        onClose={() => {
          setShowComposer(false);
          setComposerMode('compose');
          setComposerDraftText("");
          setPendingDraft(null);
          setComposerPrefill(null);
          setComposerQuoteHeader(null);
          if (isMobile) {
            setActiveView('list');
          }
        }}
        requestCloseRef={composerRequestCloseRef}
        onDiscardDraft={(draftId, draft) => {
          // Once it is gone, the card under its message goes too (compose-p3-2).
          void discardDraftVersion(draft?.version, t).finally(() => {
            forgetDiscardingDraft(draftId);
            scanReplyDrafts();
          });
          // The bin and the toasts' Discard delete once their Undo is over,
          // when another composer may be open: its draft stays.
          if (composerSessionRef.current === composerSessionId) setPendingDraft(null);
        }}
        onDiscardStarted={noteDiscardingDraft}
        onRestoreDiscarded={(data) => {
          if (data.draftId) forgetDiscardingDraft(data.draftId);
          void closeOpenComposer().then(() => {
            startFreshComposerSession();
            setPendingDraft(data);
            setComposerMode(data.mode);
            setShowComposer(true);
            if (isMobile) setActiveView('viewer');
          });
        }}
        popOut={popoutsOn && !isEmbedded ? composerPopOut : undefined}
      />
    </ErrorBoundary>
  );

  if (!isAuthenticated) {
    return <MailSkeleton label={skeletonLabels.label} labels={skeletonLabels.labels} embedded={isEmbedded} />;
  }

  return (
    <DragDropProvider>
      <div ref={appRootRef} className={cn("flex flex-col overflow-hidden pt-[var(--app-top-inset)]", mvShell ? "bg-[var(--mv-canvas)]" : "bg-background", isEmbedded ? "h-full" : "h-dvh")}>
        {/* Rail and folders are many Tab stops: jump past them (WCAG 2.4.1). */}
        <a
          href="#message-list"
          onClick={(e) => {
            e.preventDefault();
            document.getElementById('message-list')?.focus();
          }}
          className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:start-2 focus:z-[70] focus:rounded-md focus:bg-background focus:px-3 focus:py-2 focus:text-sm focus:font-medium focus:text-foreground focus:shadow-md focus:outline-hidden"
        >
          {t('email_list.skip_to_list')}
        </a>
        <AppTopBannerSlot />
        {refreshIndicator}
        {isRateLimited && rateLimitSecondsLeft !== null && (
          <div className="flex items-center justify-center gap-2 bg-amber-500/10 border-b border-amber-500/30 text-amber-700 dark:text-amber-300 text-sm py-1.5 px-4 flex-shrink-0">
            <AlertTriangle className="h-3.5 w-3.5" />
            <span>{tCommon('rate_limited_title')}</span>
            <span className="text-amber-700/80 dark:text-amber-300/80">{tCommon('rate_limited_detail', { seconds: rateLimitSecondsLeft, appName })}</span>
          </div>
        )}
        {connectionLost && (
          <div className="flex items-center justify-center gap-2 bg-destructive/10 border-b border-destructive/30 text-destructive text-sm py-1.5 px-4 flex-shrink-0">
            <RefreshCw className="h-3.5 w-3.5 animate-spin [animation-direction:reverse]" />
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
          />
        )}
        <div className="flex flex-1 overflow-hidden">
        {/* Desktop Navigation Rail (hidden when embedded inside Pro shell, and
            under Mountain View, whose header carries the app grid instead) */}
        {!isMobile && !isEmbedded && !mvShell && (
          <div className="w-14 bg-secondary flex flex-col flex-shrink-0" style={{ borderRight: '1px solid rgba(128, 128, 128, 0.3)' }}>
            <StableNavigationRail
              collapsed
              onCompose={composePlacement === 'rail' ? () => void handleCompose() : undefined}
              quota={quota}
              isPushConnected={isPushConnected}
              onLogout={handleLogout}
              onShowShortcuts={() => setShowShortcutsModal(true)}
              onManageApps={handleManageApps}
              onInlineApp={handleInlineApp}
              onCloseInlineApp={closeInlineApp}
              activeAppId={inlineApp?.id ?? null}
            />
          </div>
        )}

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
            "flex-shrink-0 h-full z-50",
            // The z-index is for the phone drawer. On a desktop under Mountain
            // View it only has to lift the hover peek over the list: at 40 the
            // compose window, drawn later at the same level, stays on top.
            mvShell && "desk:z-40",
            !isResizing && "transition-[width] duration-300",
            isEmbedded
              ? (isMobile
                  ? cn(
                      "absolute inset-y-0 start-0 w-72 pt-[var(--app-top-inset)]",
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
                  "max-desk:fixed max-desk:start-0 max-desk:top-[var(--drawer-top)] max-desk:bottom-0 max-desk:h-auto max-desk:w-72",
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
              mvShell={mvShell}
              multiAccountMode={isEmbedded}
              accountMailboxes={accountMailboxes}
              accountSharedMailboxes={accountSharedMailboxes}
              viewingAccountId={viewingAccountId}
              onDrawerChange={handleFolderDrawerChange}
            />
          </ErrorBoundary>
        </div>

        {/* Sidebar resize handle (desktop only, hidden when collapsed, and
            absent under Mountain View, whose navigation has a fixed width) */}
        {!isMobile && !sidebarCollapsed && !inlineApp && !fullscreenReading && !mvShell && (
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

        {/* Main Content Area. Under Mountain View it is the rounded card
            inset from the canvas. */}
        <AppMain
          embedded={isEmbedded}
          // The list and the reading pane inside take F6, not the whole.
          pane={false}
          heading={t('shell.heading', { place: currentMailboxName, app: t('sidebar.mail') })}
          data-mv-card={mvShell ? "" : undefined}
          className={cn("flex flex-col flex-1 min-w-0", mvShell ? "mb-4 me-4" : "h-full", inlineApp && "hidden")}
        >
          <div className={cn("relative flex flex-1 min-h-0", isHorizontalMailLayout && "desk:flex-col")}>
          {/* Email List - full width on mobile, fixed width/height on tablet/desktop */}
          <section
            ref={listPaneRef}
            aria-labelledby={listHeadingId}
            // Collapsed to no width under the reading pane: Tab must not walk
            // through its toolbar and rows, which nobody can see.
            inert={shouldCollapseListPane}
            className={cn(
              "relative flex flex-col bg-background min-w-0",
              isHorizontalMailLayout
                ? (shouldHideHorizontalViewerPane ? "desk:w-full desk:min-h-0" : "desk:w-full desk:h-auto")
                : "h-full border-e border-border",
              // Mobile: full width, hidden when viewing email
              "max-desk:flex-1 max-desk:border-e-0 max-desk:border-b-0",
              isMobile && mobileView !== "list" && "max-desk:hidden",
              // Pane-mobile (narrow Pro pane on a wide viewport): the
              // `max-desk:` viewport classes above never apply, so mirror
              // them with pane-scoped equivalents.
              paneMobile && "flex-1 border-e-0 border-b-0",
              paneMobile && activeView !== "list" && "hidden",
              // Tablet/Desktop: fixed width with collapse animation
              !isHorizontalMailLayout && (shouldHideViewerPane ? "desk:flex-1 desk:border-e-0" : "desk:flex-shrink-0"),
              isHorizontalMailLayout && (shouldHideHorizontalViewerPane ? "desk:flex-1" : "desk:flex-shrink-0"),
              isHorizontalMailLayout && !shouldHideHorizontalViewerPane && "desk:shadow-[0_8px_12px_-6px_rgba(0,0,0,0.18)] dark:desk:shadow-[0_8px_14px_-6px_rgba(0,0,0,0.55)]",
              !isHorizontalMailLayout && "desk:shadow-sm",
              !isResizing && "transition-all duration-200 ease-out",
              shouldCollapseListPane && "desk:w-0 desk:opacity-0 desk:overflow-hidden desk:border-e-0",
              fullscreenReading && "hidden"
            )}
            style={
              isMobile
                ? undefined
                : isHorizontalMailLayout
                  ? (!shouldHideHorizontalViewerPane ? { height: listPaneCssSize(emailListHeight, EMAIL_LIST_HEIGHT_MIN, showComposer ? COMPOSER_PANE_MIN_HEIGHT : READING_PANE_MIN_HEIGHT) } : undefined)
                  : (!shouldCollapseListPane && !shouldHideViewerPane ? { width: listPaneCssSize(clampEmailListWidth(emailListWidth), EMAIL_LIST_MIN, READING_PANE_MIN_WIDTH) } : undefined)
            }
          >
            <h2 id={listHeadingId} className="sr-only">{t('shell.message_list')}</h2>
            {/* Mobile Header for List View */}
            <MobileHeader
              title={currentMailboxName}
              sidebarId={sidebarId}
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
                    onMarkAllFoldersRead={handleMarkAllFoldersRead}
                    onEmptyFolder={folderIsEmptyable && selectedMailbox ? () => void handleEmptyFolderFromContextMenu(selectedMailbox) : undefined}
                    folderRole={openFolderRole}
                    onPicked={close}
                  />
                </>
              )}
            />

            {/* Search Bar + Inline Advanced Filters. On phones this is not a
                permanent second bar: the header carries a search field, and
                tapping it presents this panel full-screen. Select-all and
                refresh stay reachable there too, and long-press / pull-to-
                refresh already cover them on the list itself. */}
            {(!isMobile || mobileSearchOpen) && (
            <div className={cn(
              "border-b border-border bg-background",
              isMobile && mobileSearchOpen && "fixed inset-0 z-50 overflow-y-auto pt-[var(--app-top-inset)]"
            )}>
              {isMobile && mobileSearchOpen && (
                <div className="h-14 px-2 flex items-center border-b border-border">
                  <Button
                    variant="ghost"
                    size="icon"
                    className="h-11 w-11"
                    onClick={() => setMobileSearchOpen(false)}
                    aria-label={t('sidebar.mobile.go_back')}
                  >
                    <ArrowLeft className="h-5 w-5" />
                  </Button>
                  <span className="font-medium truncate">{t('sidebar.search_placeholder')}</span>
                </div>
              )}
              {mvShell ? (
                <MvListToolbar
                  loadedCount={activeEmails.length}
                  // A search's results are not the folder: count what came back.
                  totalCount={searchQuery || !isFilterEmpty(searchFilters) ? undefined : mailboxes.find((mb) => mb.id === selectedMailbox)?.totalEmails}
                  onRefresh={handleManualRefresh}
                  isRefreshing={isManualRefreshing}
                  onMarkFolderRead={selectedMailbox && selectedFolderHasUnread ? () => handleMarkFolderRead(selectedMailbox) : undefined}
                  onMarkAllFoldersRead={handleMarkAllFoldersRead}
                  onEmptyFolder={selectedMailbox ? () => void handleEmptyFolderFromContextMenu(selectedMailbox) : undefined}
                  onCreateFolder={() => handleCreateFolderFromContextMenu()}
                  disabled={isScheduledView}
                />
              ) : (
              <div className="px-3 h-14 flex items-center">
                <div className="flex items-center gap-1 w-full">
                  {/* Select / Select All toggle */}
                  <ToolbarButton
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
                  <SearchBox
                    value={searchQuery}
                    onChange={setSearchQuery}
                    autoFocus={isMobile && mobileSearchOpen}
                    onSubmit={(query) => { handleSearch(query); setMobileSearchOpen(false); }}
                    onClear={() => { handleClearSearch(); setMobileSearchOpen(false); }}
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
                    disabled={isScheduledView}
                    folderRole={openFolderRole}
                    onRefresh={handleManualRefresh}
                    refreshDisabled={!client || isManualRefreshing}
                    onMarkFolderRead={selectedMailbox && selectedFolderHasUnread ? folderMenuMarkRead : undefined}
                    onMarkAllFoldersRead={folderMenuMarkAllRead}
                    onEmptyFolder={folderIsEmptyable && selectedMailbox ? folderMenuEmpty : undefined}
                  />
                  {/* Plugin buttons (top-bar-actions). On phones they sit in
                      the header's overflow menu instead (MobileHeader). */}
                  {!isMobile && (
                    <PluginActions surface="top-bar-actions" context={TOP_BAR_CONTEXT} compact className="flex-shrink-0 flex-nowrap" />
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
                      onSearch={() => { handleAdvancedSearch(); toggleAdvancedSearch(); }}
                      onClear={() => { clearSearchFilters(); if (client) advancedSearch(client); }}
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
                      onClearAll={() => { clearSearchFilters(); void runAdvancedSearchNow(); }}
                      onDone={() => {
                        if (advancedSearchDebounceRef.current) void runAdvancedSearchNow();
                        toggleAdvancedSearch();
                        // On a phone the panel is full screen: the results are behind it.
                        setMobileSearchOpen(false);
                      }}
                      folderSelect={!isUnifiedView ? renderSearchFolderSelect(SELECT_CLASS, true) : undefined}
                    />
                  )}
                  {!isUnifiedView && (
                    <div className="flex flex-wrap items-center gap-2">
                      <Button type="button" size="sm" variant="outline" disabled={!canSaveSearch}
                        aria-describedby={savedSearchHelp ? savedSearchHelpId : undefined} onClick={() => void saveSearch()}>
                        {tSaved("save")}
                      </Button>
                      {selectedSavedSearch && (
                        <Button type="button" size="sm" variant="outline" disabled={!canSaveSearch}
                          aria-describedby={savedSearchHelp ? savedSearchHelpId : undefined}
                          onClick={() => void saveSearch(selectedSavedSearch)}>
                          {tSaved("update")}
                        </Button>
                      )}
                      {savedSearchHelp && <p id={savedSearchHelpId} className="text-xs text-muted-foreground">{savedSearchHelp}</p>}
                    </div>
                  )}
                </FilterPanelHost>
              )}
            </div>
            )}

            {(searchQuery || !isFilterEmpty(searchFilters)) && !activeIsLoading && !isScheduledView && (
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
            {!emptyPaneBesideList && <WelcomeBanner />}
            <FirstStartNoticeBar />

            <div {...messageListPanelProps} className="flex-1 min-h-0 flex flex-col overflow-hidden">
            <ErrorBoundary fallback={EmailListErrorFallback}>
              <EmailList
                onFindFromSender={(sender) => void handleSelectContactSuggestion(sender, 'from')}
                hideBatchToolbar={mvShell}
                selectionPaneHost={emptyPaneBesideList ? selectionPaneHost : null}
                emails={activeEmails}
                // Mountain View's cursor goes to the row ticked last, as Gmail's
                // does, so j / k go on from there (#1701). Not while a message
                // is open: ticking a row beside it doesn't close it.
                onRowTick={mvShell ? (email) => {
                  const open = useEmailStore.getState().selectedEmail;
                  if (open && (!cursorOnly || emailKeyFor(open) === emailKeyFor(email))) return;
                  void handleEmailSelect(email, { cursor: true });
                  setCursorOnly(true);
                } : undefined}
                selectedEmailKey={selectedEmail ? emailKeyFor(selectedEmail) : undefined}
                // Until the first page of the folder has arrived an empty list
                // is not an empty folder: it draws its skeleton rows, not "no
                // emails".
                isLoading={activeIsLoading || (!initialMailLoadDone && activeEmails.length === 0)}
                hasMore={activeHasMore}
                isLoadingMoreItems={isScheduledView ? isLoadingScheduled && activeEmails.length > 0 : undefined}
                isScheduledView={isScheduledView}
                onLoadMoreScheduled={() => client && loadMoreScheduledEmails(client)}
                onCancelScheduledForEdit={async (email) => {
                  if (!client) return;
                  // The context menu does not wait for this; report here.
                  const restored = await cancelScheduledForEdit(email);
                  if (restored === undefined) return;
                  if (email.isSmimeScheduled) {
                    setComposerMode('compose');
                    setPendingDraft(null);
                  } else if (restored) {
                    // Restored through the active login's client, the one
                    // Scheduled lists - not a login browsed before.
                    await handleEditDraft(restored, { accountId: email.scheduledAccountId, localAccountId: activeAccountId ?? undefined }).catch(reportDraftOpenFailure);
                    return;
                  }
                  setShowComposer(true);
                  if (isMobile) setActiveView('viewer');
                }}
                onRescheduleScheduled={(email) => setRescheduleTarget(email)}
                onCancelScheduledSend={handleCancelScheduledSend}
                // A click (or Enter) on a draft opens it in the composer, as
                // Gmail and Outlook do (compose-p2-8). j/k still read it.
                // Mountain View and Scheduled keep their own ways.
                onEmailSelect={!mvShell && !isScheduledView && !isEmbedded ? (email) => {
                  if (email.keywords?.$draft) void handleEditDraft(email).catch(reportDraftOpenFailure);
                  else void handleEmailSelect(email);
                } : handleEmailSelect}
                onOpenSearchResult={handleEmailSelect}
                onEmailPrefetch={handleEmailPrefetch}
                onEmailDoubleClick={!isEmbedded ? (windowDoubleClick ? (email) => {
                  // A draft goes back in the composer, as it does from a single click.
                  if (email.keywords?.$draft) void handleEditDraft(email);
                  else openEmailInWindow?.(email);
                } : undefined) : ((email) => {
                  const store = useProTabStore.getState();
                  const hasSplit = store.tabs.some((tab) => tab.paneId === 'split');
                  // In a split, open on the *other* side so this list stays
                  // visible; the shared reader tab keeps repeated
                  // double-clicks driving a single tab instead of piling up.
                  const sourcePane = proPaneId ?? 'main';
                  const targetPane = hasSplit
                    ? (sourcePane === 'main' ? 'split' : 'main')
                    : sourcePane;
                  // The tab reads the row again through the login and account
                  // it was listed from, and a draft reopened there is saved
                  // over and removed through them.
                  const source = listRowSource(email, {
                    isScheduledView,
                    viewingAccountId,
                    activeAccountId,
                    accountId: resolveUnstampedEmailAccountId({
                      mailboxes: viewMailboxes,
                      selectedMailbox,
                      searchActive: !!searchQuery || !isFilterEmpty(searchFilters),
                      searchMailboxId,
                    }),
                  });
                  store.openEmailTab({
                    accountId: source.accountId ?? '',
                    clientAccountId: source.localAccountId,
                    emailId: email.id,
                    mailboxId: selectedMailbox,
                    title: email.subject?.trim() || t('email_composer.new_message'),
                  }, { pane: targetPane, reuseReader: hasSplit });
                })}
                onOpenConversation={handleOpenConversation}
                conversationInReader={paneConversationView}
                // Context menu handlers
                onReply={(email) => {
                  selectEmail(email);
                  handleReply();
                }}
                onReplyAll={(email) => {
                  selectEmail(email);
                  handleReplyAll();
                }}
                onForward={(email) => {
                  selectEmail(email);
                  handleForward();
                }}
                onForwardAsAttachment={(email) => {
                  selectEmail(email);
                  handleForwardAsAttachment(email);
                }}
                onBatchForwardAsAttachment={() => {
                  void handleBatchForwardAsAttachment();
                }}
                onClearSearch={() => void handleClearSearch()}
                onCompose={() => {
                  void handleCompose();
                }}
                onMarkAsRead={async (email, read, conversation) => {
                  await markReadWithUndo(conversation ?? email, read).catch(toastUpdateFailure);
                }}
                onToggleStar={async (email) => {
                  await toggleStarWithUndo(email).catch(toastUpdateFailure);
                }}
                onTogglePinned={async (email) => {
                  await handleTogglePinned(email);
                }}
                onDelete={async (email) => {
                  await handleDelete(email);
                }}
                onArchive={archiveActionEnabled ? async (email) => {
                  await handleArchive(email);
                } : undefined}
                onSetTag={(emailId, color, emailKey) => {
                  handleSetTag(emailId, color, emailKey);
                }}
                onMoveToMailbox={handleMoveToMailbox}
                onMarkAsSpam={async (email) => {
                  await handleMarkAsSpam(email);
                }}
                onUndoSpam={async (email) => {
                  await handleUndoSpam(email);
                }}
                onOpenAttachment={handleOpenListAttachment}
                loadAttachments={loadListAttachments}
                onEditDraft={(email) => {
                  handleEditDraft(email);
                }}
                onEditAsNew={(email) => { void handleEditAsNew(email).catch(reportEditAsNewFailure); }}
                className="flex-1 min-h-0"
              />
            </ErrorBoundary>
            </div>
            </div>

            {/* Floating Compose Button: on phones, in a Pro pane, and on a
                desktop unless Compose is set to the folder sidebar or the app
                rail. Mountain View's desktop has it in its folder column. */}
            {!mvShell && (isMobile || isEmbedded || composePlacement === 'floating') && (
              <FloatingComposeButton
                kind={mvMobile ? 'mv-phone' : isMobile ? 'phone' : isEmbedded ? 'pane' : 'desktop'}
                onCompose={() => {
                  void handleCompose();
                }}
              />
            )}
          </section>

          {/* Email list resize handle (desktop only) */}
          {!isMobile && !isFocusedMailLayout && !isHorizontalMailLayout && !shouldHideViewerPane && !fullscreenReading && (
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
          {!isMobile && isHorizontalMailLayout && !shouldHideHorizontalViewerPane && !fullscreenReading && (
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
          )}

          {/* Email Viewer / Composer - full screen on mobile, flex on tablet/desktop */}
          <section
            aria-label={t('shell.reading_pane')}
            data-pane="reader"
            className={cn(
              "flex flex-col bg-background flex-1 min-w-0",
              isHorizontalMailLayout ? "min-h-0" : "h-full",
              // Mobile: full screen overlay when active
              "max-desk:fixed max-desk:inset-0 max-desk:z-30",
              "max-desk:h-full max-desk:pt-[var(--app-top-inset)]",
              isMobile && mobileView !== "viewer" && "max-desk:hidden",
              // Tablet/Desktop: relative. Pane-mobile instead overlays the
              // pane (absolute within the relative content row above) - the
              // viewport `max-desk:` classes never fire there, and `fixed`
              // would escape the pane.
              !paneMobile && "desk:relative",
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
            {/* Pending draft banner */}
            {pendingDraft && !dockedReply && (
              <div className="flex items-center bg-primary/10 border-b border-primary/20" data-testid="continue-draft-bar">
                <button
                  onClick={() => {
                    setShowComposer(true);
                    if (isMobile) setActiveView('viewer');
                  }}
                  className="flex flex-1 min-w-0 items-center gap-3 ps-4 pe-2 py-2.5 hover:bg-primary/15 transition-colors cursor-pointer text-start"
                >
                  <PenSquare className="w-4 h-4 text-primary shrink-0" />
                  <div className="flex-1 min-w-0">
                    <span className="text-sm font-medium text-primary">{t('email_composer.continue_draft')}</span>
                    {pendingDraft.subject && (
                      <span className="text-xs text-muted-foreground ms-2 truncate">{pendingDraft.subject}</span>
                    )}
                  </div>
                </button>
                {/* Its own button, so the keyboard reaches it. Deletes the saved
                    draft too, with Undo instead of a question. */}
                <button
                  type="button"
                  aria-label={tComposeUx('discard_draft')}
                  title={tComposeUx('discard_draft')}
                  data-testid="continue-draft-discard"
                  onClick={() => {
                    const draft = pendingDraft;
                    setPendingDraft(null);
                    discardWithUndo(() => {
                      if (draft.draftId) void discardDraftVersion(draft.draftVersion, t);
                    }, { discarded: tComposeUx('draft_discarded'), undo: tComposeUx('undo') }, () => setPendingDraft(draft));
                  }}
                  className="grid h-9 w-9 shrink-0 place-items-center me-2 rounded-md text-muted-foreground hover:text-foreground hover:bg-primary/15 transition-colors"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            )}
            {/* Mobile Conversation View - shown when thread is selected on mobile */}
            {isMobile && !conversationThread && deepLinkPane === 'thread' ? (
              // A linked conversation on a phone, still loading: the shape the
              // page skeleton gave it.
              <div className="flex flex-col h-full bg-background" aria-busy="true">
                <span role="status" className="sr-only">{t('threads.loading')}</span>
                <MailConversationSkeleton />
              </div>
            ) : isMobile && conversationThread ? (
              <ThreadConversationView
                thread={conversationThread}
                emails={conversationEmails}
                isLoading={isLoadingConversation}
                onBack={handleMobileBack}
                onReply={handleConversationReply}
                onReplyAll={handleConversationReplyAll}
                onForward={handleConversationForward}
                onEditDraft={(draft) => {
                  void handleEditDraft(draft, {
                    accountId: conversationBlobSource?.accountId,
                    localAccountId: conversationBlobSource?.clientAccountId ?? activeAccountId ?? undefined,
                  }).catch(reportDraftOpenFailure);
                }}
                onDiscardDraft={(draft) => {
                  const before = conversationEmails;
                  setConversationEmails(before.filter((e) => e.id !== draft.id));
                  discardWithUndo(() => {
                    void discardDraftVersion(draftVersionOf(draft, {
                      accountId: conversationBlobSource?.accountId,
                      localAccountId: conversationBlobSource?.clientAccountId ?? activeAccountId ?? undefined,
                    }), t);
                  }, { discarded: tComposeUx('draft_discarded'), undo: tComposeUx('undo') }, () => setConversationEmails(before));
                }}
                blobSource={conversationBlobSource}
                onDownloadAttachment={handleDownloadConversationAttachment}
                onMarkAsRead={async (emailId, read) => {
                  // Only ever the mark-as-read on expanding a message: a refusal
                  // (a read-only shared folder) just leaves it unread.
                  // In the conversation's own login and account, whatever the
                  // list shows: its older messages are not listed.
                  const login = conversationBlobSource?.clientAccountId ?? activeAccountId;
                  if (client && login) {
                    const target = conversationEmails.find((e) => e.id === emailId);
                    await markAsRead(client, emailId, read, target ? emailKeyFor(target) : undefined, {
                      clientAccountId: login, accountId: conversationBlobSource?.accountId, email: target,
                    }).catch((error) => {
                      debug.warn('email', '[Mark as Read] Failed:', error);
                    });
                  }
                }}
                mailboxRole={mailboxes.find(m => m.id === selectedMailbox)?.role ?? (isUnifiedView ? (unifiedRole ?? undefined) : undefined)}
                // What the list row does with the conversation's newest
                // message. What takes it out of the folder goes back to the
                // list first, which then shows what is left.
                actions={(() => {
                  const target = conversationThread.latestEmail;
                  const leaving = (run: () => unknown) => () => { handleMobileBack(); void run(); };
                  // The folders of the conversation's own login (moveFoldersFor).
                  const offered = moveFoldersFor([target]);
                  // What its row in the list stands for (#1885).
                  const members = disableThreading ? [] : conversationInList(target, usableEmails);
                  return {
                    mailboxes: offered.mailboxes,
                    moveHeading: offered.owner,
                    selectedMailbox,
                    currentMailboxRole: conversationRole,
                    onArchive: archiveActionEnabled ? leaving(() => handleArchive(target)) : undefined,
                    onDelete: leaving(() => handleDelete(target)),
                    onDeleteConversation: members.length > 1 ? () => void handleDeleteConversation(members, handleMobileBack) : undefined,
                    onMoveToMailbox: offered.unavailable
                      ? undefined
                      : (mailboxId: string) => leaving(() => handleMoveToMailbox(target.id, mailboxId, emailKeyFor(target)))(),
                    onForwardAsAttachment: () => void handleForwardAsAttachment(target),
                    onMarkAsRead: client ? (read: boolean) => {
                      const run = () => markReadWithUndo(target, read).catch(toastUpdateFailure);
                      // Marked unread, the conversation is done with for now.
                      if (read) void run(); else leaving(run)();
                    } : undefined,
                    onToggleStar: client ? () => void toggleStarWithUndo(target).catch(toastUpdateFailure) : undefined,
                    onTogglePinned: () => void handleTogglePinned(target),
                    onSetTag: (tagId: string | null) => void handleSetTag(target.id, tagId, emailKeyFor(target)),
                    onMarkAsSpam: conversationSpamApplicable && !conversationInJunk ? leaving(() => handleMarkAsSpam(target)) : undefined,
                    onUndoSpam: conversationInJunk ? leaving(() => handleUndoSpam(target)) : undefined,
                  };
                })()}
              />
            ) : (
              <>
                <ErrorBoundary fallback={EmailViewerErrorFallback}>
                  <StableEmailViewer
                    viewer={EmailViewer}
                    email={selectionTakesReader ? null : selectedEmail}
                    blobSource={resolveEmailBlobContext(selectedEmail, client)}
                    isLoading={!selectionTakesReader && (isLoadingEmail || deepLinkPane !== null)}
                    onReply={handleReply}
                    onReplyAll={handleReplyAll}
                    onForward={handleForward}
                    onForwardAsAttachment={handleForwardAsAttachment}
                    onDelete={() => handleDelete()}
                    onDeleteConversation={selectedEmail && selectedRowEmails.length > 1 ? () => {
                      const open = selectedEmail;
                      void handleDeleteConversation(selectedRowEmails, () => leaveIfOpen(open), reopenAfterUndo(open));
                    } : undefined}
                    onArchive={archiveActionEnabled ? () => handleArchive() : undefined}
                    onToggleStar={handleToggleStar}
                    onTogglePinned={() => { if (selectedEmail) void handleTogglePinned(selectedEmail); }}
                    onSetTag={handleSetTag}
                    onMarkAsSpam={() => handleMarkAsSpam()}
                    onUndoSpam={() => handleUndoSpam()}
                    onMarkAsRead={async (emailId, read, opts) => {
                      // The viewer stays mounted behind Mountain View's list and
                      // counts the row under the cursor as opened. It isn't yet.
                      if (opts?.automatic && cursorOnly) return;
                      if (client) {
                        const emailKey = selectedEmail?.id === emailId ? emailKeyFor(selectedEmail) : undefined;
                        // Asked for (not on opening): Ctrl+Z can put it back.
                        const points = !opts?.automatic && selectedEmail?.id === emailId
                          ? keywordRestorePoints([selectedEmail], ['$seen'], { $seen: read })
                          : [];
                        try {
                          await markAsRead(client, emailId, read, emailKey);
                        } catch (error) {
                          // Refused: the message stays as it was, and open.
                          // Opening it is no request to report back on.
                          if (opts?.automatic) debug.warn('email', '[Mark as Read] Failed:', error);
                          else toastUpdateFailure(error);
                          return;
                        }
                        const nowRead = !!useEmailStore.getState().emails
                          .find((e) => (emailKey ? emailKeyFor(e) === emailKey : e.id === emailId))?.keywords?.$seen;
                        if (nowRead !== read) return; // a plugin stopped it
                        if (!opts?.automatic) {
                          recordQuietUndo(
                            t(read ? 'notifications.email_marked_read' : 'notifications.email_marked_unread'),
                            undoKeywordAction(client, points, undo),
                          );
                        }
                        // Marking the open message unread returns to the list
                        // (Gmail-style, gated on returnToListAfterAction). Staying
                        // in the reading pane would just re-mark it read on view.
                        if (!read && returnsToList()) {
                          handleMobileBack();
                        }
                      }
                    }}
                    onDownloadAttachment={handleDownloadAttachment}
                    onQuickReply={handleQuickReply}
                    onSaveQuickReplyDraft={handleSaveQuickReplyDraft}
                    onBack={handleMobileBack}
                    onNavigateNext={handleNavigateNext}
                    onNavigatePrev={handleNavigatePrev}
                    mvPosition={mvShell && selectedEmailIndex >= 0 ? {
                      index: selectedEmailIndex + 1,
                      // A unified view has no folder count; its accounts' query totals stand in (#1471).
                      total: Math.max(activeEmails.length, mailboxes.find((mb) => mb.id === selectedMailbox)?.totalEmails ?? (isUnifiedView ? listQueryTotal : 0)),
                    } : undefined}
                    mvFolderName={mvShell && !isScheduledView && !isUnifiedView ? currentMailboxName : undefined}
                    mvConversation={readerConversationView ? mvConversation ?? undefined : undefined}
                    conversationPane={paneConversationView}
                    mvConversationPending={readerConversationView && !!selectedEmail && mvConversationLoading === selectedEmail.threadId}
                    onLoadConversationEmail={readerConversationView ? (e) => void handleLoadConversationEmail(e) : undefined}
                    onMarkConversationEmailRead={readerConversationView ? (e) => void handleMarkConversationEmailRead(e) : undefined}
                    onReplyConversationEmail={readerConversationView ? async (e) => {
                      // The reply quotes the message, so it needs the body.
                      const full = e.bodyValues ? e : await handleLoadConversationEmail(e);
                      await handleConversationReply(full ?? e);
                    } : undefined}
                    onReplyAllConversationEmail={readerConversationView ? async (e) => {
                      const full = e.bodyValues ? e : await handleLoadConversationEmail(e);
                      await handleConversationReplyAll(full ?? e);
                    } : undefined}
                    onForwardConversationEmail={readerConversationView ? async (e) => {
                      const full = e.bodyValues ? e : await handleLoadConversationEmail(e);
                      await handleConversationForward(full ?? e);
                    } : undefined}
                    mvInlineComposer={mvInlineReply ? <MvComposeInline onPopOut={handleMvPopOut}>{composerNode}</MvComposeInline> : undefined}
                    replyComposerOpen={dockedReply}
                    replyDraft={replyDraft && selectedEmail && replyDraft.emailId === selectedEmail.id && !discardingDraftIds.has(replyDraft.draft.id) ? {
                      preview: replyDraft.draft.preview,
                      onEdit: () => void handleEditDraft(replyDraft.draft, replyDraft.source, { underMessage: true }).catch(reportDraftOpenFailure),
                      onDiscard: discardReplyDraft,
                    } : null}
                    onToggleFullscreen={!isEmbedded && !isMobile ? () => setFullscreenReading((v) => !v) : undefined}
                    onOpenInWindow={!isEmbedded && !isMobile && openEmailInWindow && selectedEmail ? () => openEmailInWindow(selectedEmail) : undefined}
                    isFullscreen={fullscreenReading}
                    onEditDraft={handleEditDraft}
                    onEditAsNew={selectedEmail ? () => { void handleEditAsNew(selectedEmail).catch(reportEditAsNewFailure); } : undefined}
                    onCancelScheduledForEdit={async () => {
                      if (!client || !selectedEmail) return;
                      // The button does not wait for this; report here.
                      const restored = await cancelScheduledForEdit(selectedEmail);
                      if (restored === undefined) return;
                      if (selectedEmail.isSmimeScheduled) {
                        setComposerMode('compose');
                        setShowComposer(true);
                        return;
                      }
                      // Restored through the active login's client (see the list's Cancel and edit).
                      if (restored) await handleEditDraft(restored, { accountId: selectedEmail.scheduledAccountId, localAccountId: activeAccountId ?? undefined }).catch(reportDraftOpenFailure);
                    }}
                    onCancelScheduledSend={() => { if (selectedEmail) void handleCancelScheduledSend(selectedEmail); }}
                    onRescheduleScheduled={async (delayedUntil) => {
                      if (client && selectedEmail?.emailSubmissionId && selectedEmail.scheduledIdentityId) {
                        const result = await rescheduleScheduledEmail(client, selectedEmail.emailSubmissionId, selectedEmail.id, selectedEmail.scheduledIdentityId, delayedUntil, selectedEmail.scheduledAccountId);
                        announceRescheduled(result, delayedUntil);
                      }
                    }}
                    emptyPane={emptyPaneBesideList && selectedEmailKeys.size > 0 && !isScheduledView && !mvShell
                      ? { kind: 'selection', hostRef: setSelectionPaneHost }
                      : openFailure && !isLoadingEmail
                        ? { kind: 'failure', offline: openFailure.offline, onRetry: () => void handleEmailSelect(openFailure.target) }
                        : null}
                    welcomeFooter={emptyPaneBesideList}
                    currentUserEmail={client?.getUsername()}
                    currentUserName={client?.getUsername()?.split("@")[0]}
                    currentMailboxRole={mailboxes.find(m => m.id === selectedMailbox)?.role ?? (isUnifiedView ? (unifiedRole ?? undefined) : undefined)}
                    mailboxes={readerMove.mailboxes}
                    selectedMailbox={selectedMailbox}
                    onMoveToMailbox={readerMove.unavailable ? undefined : async (mailboxId) => {
                      if (selectedEmail) await handleMoveToMailbox(selectedEmail.id, mailboxId, emailKeyFor(selectedEmail));
                    }}
                    moveUnavailableHint={moveUnavailableHint(readerMove.unavailable)}
                    moveHeading={readerMove.owner}
                    onRemoveFromFolder={openEmailCanLeaveFolder ? () => {
                      if (!selectedEmail) return;
                      leaveIfOpen(selectedEmail);
                      void removeFromFolder([selectedEmail]);
                    } : undefined}
                    className={isMobile ? "flex-1" : undefined}
                  />
                </ErrorBoundary>
              </>
            )}
            {dockedReply && <ReplyDock>{composerNode}</ReplyDock>}
            </>
            )}
          </section>
          </div>

          {/* Bottom Navigation - phones (hidden when embedded) */}
          {isMobile && mobileView !== "viewer" && !isEmbedded && (
            <NavigationRail
              orientation="horizontal"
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
        {!mvShell && !isMobile && !isEmbedded && !inlineApp && !fullscreenReading && <PluginSidePanel />}
        </div>

        {/* Keyboard Shortcuts Modal */}
        <LazyKeyboardShortcutsModal
          isOpen={showShortcutsModal}
          onClose={() => setShowShortcutsModal(false)}
        />

        {previewAttachment && (
          <FilePreviewModal
            name={previewAttachment.name}
            onClose={() => setPreviewAttachment(null)}
            onDownload={handlePreviewAttachmentDownload}
            getFileContent={getPreviewAttachmentContent}
            linksOff={previewAttachment.linksOff}
            policyAccount={previewAttachment.policyAccount ?? null}
          />
        )}

        {officeAttachment && (
          <WopiEditor
            target={{ kind: "attachment", blobId: officeAttachment.blobId, name: officeAttachment.name, type: officeAttachment.type, size: officeAttachment.size }}
            accountId={officeAttachment.accountId}
            slot={officeAttachment.slot}
            onClose={() => setOfficeAttachment(null)}
          />
        )}

        {showAppsModal && <SidebarAppsModal isOpen onClose={closeAppsModal} />}
        {pendingMailtoAccountChoice && (
          <ProtocolAccountPicker
            kind="mailto"
            operation={pendingMailtoAccountChoice}
            accounts={getMailtoProtocolAccounts()}
            activeAccountId={activeAccountId}
            isSwitching={isProtocolAccountSwitching}
            onSelect={(accountId) => void openMailtoForAccount(pendingMailtoAccountChoice, accountId)}
            onCancel={() => setPendingMailtoAccountChoice(null)}
          />
        )}
        <ConfirmDialog {...confirmDialogProps} />
        <MoveToDialogHost selectedMailbox={selectedMailbox} />
        {moveDialogEmail && <MoveToDialog
          emails={[moveDialogEmail]}
          mailboxes={moveFoldersFor([moveDialogEmail]).mailboxes}
          heading={moveFoldersFor([moveDialogEmail]).owner}
          selectedMailbox={selectedMailbox}
          onClose={() => setMoveDialogEmail(null)}
          onMove={(mailboxId) => {
            if (moveDialogEmail) void handleMoveToMailbox(moveDialogEmail.id, mailboxId, emailKeyFor(moveDialogEmail));
          }}
        />}
        {rescheduleTarget && (
          <ScheduleSendDialog
            isOpen
            onClose={() => setRescheduleTarget(null)}
            title={t('email_viewer.reschedule_send')}
            supported={!!client?.hasDelayedSend()}
            maxDelayedSend={client?.getMaxDelayedSend() ?? 0}
            initialDate={rescheduleTarget.scheduledSendAt ? new Date(rescheduleTarget.scheduledSendAt) : undefined}
            onSchedule={(delayedUntil) => {
              const email = rescheduleTarget;
              setRescheduleTarget(null);
              void rescheduleListEmail(email, delayedUntil);
            }}
          />
        )}
        <PromptDialog {...promptDialogProps} />
        {client && sharingMailbox && (
          <MailboxShareDialog
            client={client}
            mailbox={sharingMailbox}
            onClose={() => setSharingMailboxId(null)}
          />
        )}
        <ShareNotificationToaster client={client} />
        <TeamAssignDialogHost />
        <TeamMentionHost />
        <CalendarEventNotificationToaster client={client} />
        {floatingComposer && <MvComposeWindow>{composerNode}</MvComposeWindow>}
      </div>
    </DragDropProvider>
  );
}
