"use client";

import { useConversationDrag } from "@/hooks/use-email-file-drag";
import "./email-content.css";
import { useState, useEffect, useLayoutEffect, useMemo, useRef, useCallback, type ComponentProps, type CSSProperties, type ReactNode } from "react";
import { useReaderShapeHint } from "./use-reader-shape-hint";
import { stringSetFormat, usePersistedState } from "@/hooks/use-persisted-state";
import { spamApplicableIn } from "@/lib/spam-applicable";
import { displayText } from "@/lib/bidi";
import { useOutsidePress } from "@/hooks/use-dismiss";
import { Email, Mailbox } from "@/lib/jmap/types";
import { buildEmailFrameDocument } from "@/lib/email-frame-document";
import { emailIframeCsp, sanitizePlainTextRenderedHtml } from "@/lib/email-sanitization";
import { isExternalResourceUrl } from "@/lib/email-external-resources";
import { plainTextToSafeHtml } from "@/lib/email-text";
import { getRenderableHtmlBody } from "@/lib/email-body-selection";
import { mailLanguage } from "@/lib/mail-language";
import { mailFitOptions, plainReadingMeasure } from "@/lib/mail-reading";
import { useMailReading } from "@/hooks/use-mail-reading";
import { useReadAloud } from "@/hooks/use-read-aloud";
import { useRemoteContentProxyBase } from "@/hooks/use-remote-content-proxy";
import { ReadAloudBar } from "./read-aloud-bar";
import { EmailBodyFrame } from "./email-body-frame";
import { PluginDetailPanel, usePluginDetailPanel } from "./plugin-detail-panel";
import { useInAppBlobPreview } from "./in-app-blob-preview";
import { ReaderAttachments, type AttachmentDragProps } from "./reader-attachments";
import { ReaderMoreMenu } from "./reader-more-menu";
import { editAccountOf, useEditAttachment } from "@/hooks/use-edit-attachment";
import { ReaderViewDialog } from "./reader-view-dialog";
import { MessagePrint, type MessagePrintFields } from "./message-print";

import { conversationPrintSource, focusedConversationMessageId, printLabels } from "./conversation-print";
import { buildMessagePrintFields } from "./message-print-fields";
import { printMessageInWindow } from "./message-print-window";
import { prepareConversationPrint } from "./print-conversation";
import { canPrint, deviceSubjectOf } from "@/lib/device-policy";
import { DEVICE_ACCOUNT_ATTR } from "@/lib/device-frame";
import { useInvitationPrint } from "@/lib/print/invitation-print";
import { usePrintListener, usePrinting } from "@/components/print/print-root";
import { ReadingMask } from "./reading-mask";
import { getAttachmentDisplayName } from "@/lib/attachment-name";
import { addAddressToContacts } from "@/lib/contacts/add-from-address";
import { emailColorScheme, emailHasNativeDarkMode as htmlHasNativeDarkMode } from "@/lib/email-dark-mode";

import { buildContactsPath } from "@/lib/deep-links";
import { Button } from "@/components/ui/button";
import { IconButton } from "@/components/ui/icon-button";

import { useQuietState } from "@/hooks/use-quiet-state";
import { rememberedTrashOrigin } from "@/lib/trash-origin";
import { type MessageActionEntry, type MessageActionKey, type MessageActionOptions } from "./message-actions";
import { useMessageActionShortcut } from "./message-action-shortcuts";
import { PhishingMarkBanner } from "./phishing-mark-banner";
import { OwnResponseBanner, hasOwnResponse } from "./own-response-banner";
import { turnOffLinks } from "@/lib/phishing-links";
import { usePhishingMarked } from "@/hooks/use-phishing-report";
import { openEmailPrintWindow, useEmailExport, usePrintRequestStore, useSourceRequestStore } from "@/hooks/use-message-file-actions";
import { useBottomControls } from "@/hooks/use-bottom-controls";
import { ReaderSelectionMenu, useReaderSelectionMenu, watchElementSelection } from "./reader-selection-menu";
import { QuickReplyBox } from "./quick-reply-box";
import { ReplyDraftRow, type ReplyDraft } from "./reply-draft-row";
import { DraftBanner, PartlySignedNotice, RemoteContentNotice, ScheduledBanner } from "./reader-banners";
import { useQuickReply, type QuickReplyExtras } from "@/hooks/use-quick-reply";
import { deliveryAddresses, findReplyIdentityId } from "@/lib/reply-identity";
import { ownReplyAddresses, replyAllReachesMore } from "@/lib/reply-recipients";
import { useGroupReplyAddresses } from "@/hooks/use-group-reply-addresses";
import { ownIdentitiesFor, withoutOpenMailbox } from "@/lib/group-reply-addresses";
import { cn } from "@/lib/cn";
import { flagColorOf, flagStarClass } from "@/lib/flag-colors";
import { rememberBodyHeight, rememberedBodyHeight } from "@/lib/reader-body-height";
import { formatDateTime } from "@/lib/date-format";

import { emailInMailbox, resolveMoveOwnerAccountId } from "@/lib/move-targets";
import { emailListDate } from "@/lib/email-date";
import { TagBadge } from "./tag-badge";

import { useMeasuredTagDisplay } from "@/hooks/use-tag-display";
import { useKeywordFormat } from "@/hooks/use-keyword-format";
import { useAccountTags, useEmailTagScope } from "@/hooks/use-account-tags";
import { getEmailTagIds, emailKeyFor } from "@/lib/thread-utils";
import { actionKeyFor } from "@/lib/mail-origin";
import { singleEmailMatcher } from "@/stores/email/row-patches";
import { extractListHeaders } from "@/lib/email-headers";
import { emailToReadView, readViewWith } from "@/lib/plugin-projection";
import { EmailSourceView } from "./email-source-view";
import { SourceViewContext, useSourceViewState } from "@/hooks/use-source-view";
import { moveMenuIsEmpty, useMoveMenu } from "./move-target-list";
import { useChooseMoveFolder } from "./move-to-dialog";
import { readerPlace, useMailAsk } from "./mail-ask";
import { SaveToFilesDialog, type SaveableAttachment } from "./save-to-files-dialog";
import { RenameAttachmentDialog } from "./rename-attachment-dialog";
import { usePolicyStore } from "@/stores/policy-store";
import { ScheduleSendDialog } from "./schedule-send-dialog";
import {
  Star,
  Loader2,
  Printer,
  ExternalLink,
  FileText,
  StickyNote,
  Sun,
  Moon,
  Maximize2,
  Minimize2,
  Type,
  Volume2,
  BookOpen,
  ArrowLeft,
} from "@/components/icons";
import { MailMessageSkeleton, MailMessageToolbarSkeleton } from "@/components/boot-skeleton/mail-skeleton";
import { useTranslations } from "next-intl";

import { useShallow } from "zustand/react/shallow";
import { useDrawnMailLayout } from "@/hooks/use-effective-mail-layout";
import { bodyPictureParts, usePluginRenderedBody } from "@/hooks/use-plugin-rendered-body";
import { useCidBlobUrls } from "@/hooks/use-cid-blob-urls";
import { useEmailBodyHtml } from "@/hooks/use-email-body-html";
import { useDecodedEmailBody } from "@/hooks/use-decoded-email-body";
import { useReadReceipt } from "@/hooks/use-read-receipt";
import { useEffectiveAttachments, type EffectiveAttachment } from "@/hooks/use-effective-attachments";
import { useAttachmentActions } from "@/hooks/use-attachment-actions";
import { openCidPartLink } from "@/lib/cid-part-link";

import { useContactStore } from "@/stores/contact-store";
import { toast } from "@/stores/toast-store";
import { rescheduleFailureToast, sendFailureMessage } from "@/lib/send-failure-message";
import { senderCheckFailed } from "@/lib/sender-doubt";
import { domainToTrust } from "@/lib/trust-domain";
import { shownSender } from "@/lib/sender-name";
import { SubmissionQuotaError } from "@/lib/jmap/email-submission";
import { useDeviceDetection } from "@/hooks/use-media-query";
import { useIsPaneScoped, useOwnsKeyboard } from "@/hooks/use-pane-context";
import { useAuthStore } from "@/stores/auth-store";
import { useAccountStore } from "@/stores/account-store";
import { useEmailStore } from "@/stores/email-store";
import { isOfOpenFolder, resolveEmailBlobContext, sharedMailboxEmailOf } from "@/stores/email/routing";
import { useDeleteDestroys } from "@/hooks/use-delete-destroys";
import { type EmailBlobContext } from "@/stores/email/types";
import { trashRestoreTarget } from "@/lib/trash-restore-target";
import { useListSelection } from "@/lib/plugin-sandbox/assistant/b.list-selection";
import { readability } from "@/lib/plugin-sandbox/assistant/b.projection";
import { useThemeStore } from "@/stores/theme-store";

import { NotesAfter, NotesSummaryLine, TeamNoteArea, TeamNotesProvider } from "@/components/team-mailboxes/team-conversation";
import { ConversationFolderContext, useMixedFolders } from "./conversation-message-chips";
import { requestNoteField, useTeamOf, useTeamState } from "@/components/team-mailboxes/use-team";
import { TeamAssigneeLine, useTeamActions } from "@/components/team-mailboxes/team-actions";

import { CalendarInvitationBanner } from "./calendar-invitation-banner";
import { LicenseActivationBanner } from "./license-activation-banner";
import { ReadReceiptBanner } from "./read-receipt-banner";
import { IS_DESKTOP_BUILD } from "@/lib/desktop/flag";
import { findBulwarkLicenseAttachment } from "@/lib/license-mail";
import { IS_LITE } from "@/lib/lite";
import { PluginReaderNotices, useReaderNoticesWanted } from "./plugin-reader-notices";
import { useTour } from "@/components/tour/tour-provider";

import { findCalendarAttachment } from "@/lib/calendar-invitation";
import { RecipientCardPopover } from "./recipient-popover";

import { isFilePreviewable } from "@/lib/file-preview";
import { downloadAllowed } from "@/lib/download-guard";
import { getDesktopBridge } from "@/lib/desktop/bridge";
import { canPickFolder } from "@/lib/attachments/save-to-folder";
import { useDevicePolicy } from "@/hooks/use-device-policy";
import { Watermark, useWatermarkText } from "@/components/device/watermark";
import { useWopiStatus, canWopiOpen } from "@/hooks/use-wopi-status";
import { useDocumentPlaces, type DocumentPlaceEntry } from "@/hooks/use-document-places";
import { findVerificationCode, verificationCodeBodyText } from "@/lib/verification-code";
import { VerificationCodeChip } from "./verification-code-chip";
import { StructuredMailCards } from "./structured-mail/structured-mail-cards";
import { BookingCalendarActions } from "./structured-mail/booking-calendar-actions";
import { useStructuredMail } from "./structured-mail/use-structured-mail";
import { useMarkReadWhenShown } from "@/hooks/use-mark-read-when-shown";
import { PluginSlot } from "@/components/plugins/plugin-slot";
import { useMessageActionTarget } from "@/components/plugins/plugin-actions";
import { AttachmentPluginFrames, AttachmentPluginMenu, ReaderAboveQuoteSlot } from "./reader-plugin-surfaces";

import { usePluginSlotOffers } from "@/hooks/use-plugin-slot-offers";
import { emailHooks } from "@/lib/plugin-hooks";
import { emitThreadExpand } from "@/lib/plugin-thread-expand";
import { gateLinkClick } from "@/lib/plugin-hook-result";
import { gateAppLinkClick } from "@/lib/sidebar-app-links";
import { useGatedPageLinks } from "@/hooks/use-gated-page-links";

import { useArchiveActionEnabled } from "@/lib/archive-gate";
import { archiveInboxTarget } from "@/lib/archive-inbox";
import { useRemoteContentBlockedByOrg, useRemoteContentHeldBack } from "@/hooks/use-third-party-mode";
import { usePluginSender } from "@/hooks/use-plugin-sender";
import { useBrandDomain } from "@/hooks/use-brand-domain";

import { MessageDetailsPanel, senderCheckText } from "./message-details";
import { ContactSidebarPanel } from "./contact-sidebar-panel";
import { replyScrollTop, MvConversationCard, MvConversationRun, MvExpandedConversationCard } from "./mv-conversation";

import { readerBarActions, type ReaderBarAction } from "./reader-bar-actions";
import { renderReaderPhoneBar, renderReaderPhoneMorePanel } from "./reader-phone-actions";
import { renderReaderSenderHeaders } from "./reader-sender-header";
import { renderSenderCheckNotice } from "./sender-check-notice";
import { DraggableAttachmentChip } from "./draggable-attachment-chip";
import { useReaderSettings } from "./use-reader-settings";
import { renderDemoWelcome, renderEmptyReader } from "./reader-empty-pane";
import { useReaderContactCards } from "./use-reader-contact-cards";
import { useReaderMenus } from "./use-reader-menus";
import { useReaderConversationFolds } from "./use-reader-conversation-folds";
import { renderReaderHeaderActions, renderReaderToolbarItems, renderReaderTopToolbar, useReaderToolbarOverflow, type ReaderToolbarProps, type ToolbarCompact } from "./reader-toolbar";
import { noteMailContentPainted } from "@/lib/plugin-sandbox/start-gate";
import { useEmailStoreApi } from "@/hooks/use-email-store-api";
import type { ReplyAnswer } from "@/lib/outgoing/composer-send-options";

/** What a message from a file can't do: it is in no folder and has no address in the app. */
const SAVED_FILE_OMIT: readonly MessageActionKey[] = [
  'edit_draft', 'forward_as_attachment', 'restore', 'archive', 'delete', 'remove_from_folder',
  'read', 'star', 'pin', 'tag', 'spam', 'report_phishing', 'copy_message_link',
  'copy_conversation_link', 'create_event', 'open_window', 'export',
];

export interface EmailViewerProps {
  email: Email | null;
  /** Captured message routing supplied by the standard mail UI. */
  blobSource?: EmailBlobContext;
  isLoading?: boolean;
  onReply?: (draftText?: string) => void;
  onReplyAll?: () => void;
  onForward?: () => void;
  /** Reply, or Reply all, that starts with the message's attached files. */
  onReplyWithAttachments?: (all: boolean) => void;
  onForwardAsAttachment?: () => void;
  onDelete?: () => void;
  /** Delete every message of the open conversation the list holds; only while it has more than one (#1885). */
  onDeleteConversation?: () => void;
  /** Move every message of the open conversation the list holds, after asking where; only while it has more than one. */
  onMoveConversation?: () => void;
  onArchive?: () => void;
  onToggleStar?: () => void;
  /**
   * `automatic` is the mark-as-read on opening a message. A refusal of that
   * (a read-only shared folder) is not the user's doing and needs no notice.
   */
  onMarkAsRead?: (emailId: string, read: boolean, opts?: { automatic?: boolean }) => void;
  onSetTag?: (emailId: string, tagId: string | null) => void;
  onDownloadAttachment?: (blobId: string, name: string, type?: string, forceDownload?: boolean, source?: EmailBlobContext, place?: DocumentPlaceEntry['options']) => void | Promise<boolean>;
  /** The host opens a document, a PDF or an image where a menu says (`place` above). */
  attachmentPlaces?: boolean;
  /** Resolves false when nothing was sent (the user went back), so the text stays. */
  /** `composerId`: the id plugins know the quick reply by, for its send checks. */
  /** `identityId`: the identity a plugin picked for it (onSelectReplyIdentity). */
  onQuickReply?: (body: string, extra?: QuickReplyExtras) => Promise<boolean | void>;
  /** Keeps the typed quick reply as a draft before an automatic sign-out (lib/compose-flush-registry.ts). */
  onSaveQuickReplyDraft?: (body: string, extra?: { identityId?: string; email?: Email; login?: string; draftId?: string }) => Promise<string | void>;
  /** Hands the quick reply's text to another window as this one closes (useQuickReply). */
  onHandOverQuickReply?: (body: string, extra?: { identityId?: string; draftId?: string }) => boolean;
  /** Opens a reply draft saved from a quick reply that did not go out. */
  onOpenQuickReplyDraft?: (draftId: string, login: string, answers: ReplyAnswer) => void;
  onMarkAsSpam?: () => void;
  onUndoSpam?: () => void;
  onMoveToMailbox?: (mailboxId: string) => void;
  /**
   * Why the message can't be moved from here, when the host offers no Move
   * (its login's folders can't be had, see moveFoldersFor): Move shows,
   * unavailable, with this as its hint.
   */
  moveUnavailableHint?: string;
  /** Whose folders `mailboxes` are, when not the active login's: Move shows it above them (moveFoldersFor's `owner`). */
  moveHeading?: string;
  /**
   * Take the message out of the open folder only (#615). Passed only when
   * the message is also in another folder.
   */
  onRemoveFromFolder?: () => void;
  /** Pin or unpin the message; pinned mail floats to the top of the list. */
  onTogglePinned?: () => void;
  onBack?: () => void;
  onNavigateNext?: () => void;
  onNavigatePrev?: () => void;
  /** No list beside the message: the bar has buttons for those two. */
  listSteps?: boolean;
  /** Mountain View: where the open message sits in the list, for the "1 of N" pager. */
  mvPosition?: { index: number; total: number };
  /** Mountain View: the folder the message is in, shown as a chip by the subject. */
  mvFolderName?: string;
  /**
   * Mountain View: every message of the open conversation, oldest first,
   * including the open one. The others are drawn around it as cards that
   * fold and unfold in place, as Gmail does; unread ones start unfolded.
   */
  mvConversation?: Email[];
  /**
   * The default layout's reading pane shows `mvConversation` around the open
   * message too, in its own look (not on phones, which have their own view).
   */
  conversationPane?: boolean;
  /**
   * Mountain View: the open message's conversation is still on its way. The
   * viewer waits for it rather than showing the message alone first. (#1223)
   */
  mvConversationPending?: boolean;
  /** Mountain View: fetch the full message for a conversation card that was unfolded. */
  onLoadConversationEmail?: (email: Email) => void;
  /** Mountain View: an unfolded conversation message was read. */
  onMarkConversationEmailRead?: (email: Email) => void;
  /** Mountain View: reply to one message of the conversation. */
  onReplyConversationEmail?: (email: Email) => void;
  onReplyAllConversationEmail?: (email: Email) => void;
  /** Forward on a message of the conversation. */
  onForwardConversationEmail?: (email: Email) => void;
  /** Delete in a conversation message's ⋮, the open one's too: that message alone (#2124). */
  onDeleteConversationEmail?: (email: Email, source: EmailBlobContext) => void;
  /** Move in a conversation message's ⋮: that message alone, to a folder (#2703). */
  onMoveConversationEmail?: (email: Email, mailboxId: string, source: EmailBlobContext) => void;
  /** Tag in a conversation message's ⋮: assign or remove one tag on that message alone (#2703). */
  onTagConversationEmail?: (email: Email, tagId: string, source: EmailBlobContext) => void;
  /** Mountain View: a reply being written in place, shown under the conversation instead of the reply buttons. */
  mvInlineComposer?: React.ReactNode;
  /** A reply or forward to this message is open under it: no quick reply box as well. */
  replyComposerOpen?: boolean;
  /**
   * A reply to this message saved as a draft (compose-p2-6): shown under it,
   * marked Draft, with Edit and Discard, in place of the quick reply box.
   */
  replyDraft?: ReplyDraft | null;
  onEditDraft?: () => void;
  /** In Sent: a new message filled in as this one went out (#1781). */
  onEditAsNew?: () => void;
  onCancelScheduledForEdit?: () => void;
  /** Stop a scheduled message from going out; it goes back to Drafts. */
  onCancelScheduledSend?: () => void;
  onRescheduleScheduled?: (delayedUntil: string) => void | Promise<void>;
  /** Shown in the empty reading pane in place of "No conversation selected" (a selection's actions, mail-10). */
  emptyPaneContent?: React.ReactNode;
  /** Shown under the empty reading pane's text (the first-run tips, mail-15). */
  emptyPaneFooter?: React.ReactNode;
  /** Opens a new message from the empty reading pane's Compose button. */
  onCompose?: () => void;
  /**
   * Fullscreen reading toggle (standard interface only - Pro email tabs are
   * fullscreen by construction). When set, the toolbar shows a maximize /
   * minimize button; `isFullscreen` reflects the host's current state.
   */
  onToggleFullscreen?: () => void;
  /** Opens this message in its own window; left out where that isn't on offer. */
  onOpenInWindow?: () => void;
  /**
   * Opened by something outside the app (a bulwark:// link), not by the user in it.
   * It shows the message and does nothing on its own: no mark as read, no read receipt.
   */
  noAutomaticActions?: boolean;
  /**
   * A message opened from a file (an .eml from the desktop): it is in no folder, so the
   * reader offers what needs none (answer, print, view) and Move, which the host
   * carries out as an import. No archive, delete, read state, star, tags, spam or links.
   */
  savedFile?: boolean;
  isFullscreen?: boolean;
  currentUserEmail?: string;
  currentUserName?: string;
  currentMailboxRole?: string;
  mailboxes?: Mailbox[];
  selectedMailbox?: string;
  className?: string;
  /** The side panel hears of the messages ticked in the main list (false: a Pro tab, whose message isn't from that list). */
  withListSelection?: boolean;
  /** A reply stands under the message: the phone's bottom bar, which would lie over the message, stays away. */
  replyDocked?: boolean;
}

/** Whether the element takes up room on screen (not in a hidden tab or a display: none pane). */
function isShownOnScreen(el: HTMLElement): boolean {
  if (typeof el.checkVisibility === 'function') return el.checkVisibility();
  return el.getClientRects().length > 0;
}

const NO_BODY_SELECTION = { text: '' };

export function EmailViewer({
  email,
  blobSource,
  isLoading = false,
  onReply,
  onReplyAll,
  onForward,
  onReplyWithAttachments,
  onForwardAsAttachment,
  onDelete,
  onDeleteConversation,
  onMoveConversation,
  onArchive,
  onToggleStar,
  onMarkAsRead,
  onSetTag,
  onDownloadAttachment,
  attachmentPlaces = false,
  onQuickReply,
  onSaveQuickReplyDraft,
  onHandOverQuickReply,
  onOpenQuickReplyDraft,
  onMarkAsSpam,
  onUndoSpam,
  onMoveToMailbox,
  moveUnavailableHint,
  moveHeading,
  onRemoveFromFolder,
  onTogglePinned,
  onBack,
  onNavigateNext,
  onNavigatePrev,
  listSteps,
  mvPosition,
  mvFolderName,
  mvConversation,
  conversationPane,
  mvConversationPending,
  onLoadConversationEmail,
  onMarkConversationEmailRead,
  onReplyConversationEmail,
  onReplyAllConversationEmail,
  onForwardConversationEmail,
  onDeleteConversationEmail,
  onMoveConversationEmail,
  onTagConversationEmail,
  mvInlineComposer,
  replyComposerOpen,
  replyDraft,
  onEditDraft,
  onEditAsNew,
  onCancelScheduledForEdit,
  onCancelScheduledSend,
  onRescheduleScheduled,
  emptyPaneContent,
  emptyPaneFooter,
  onCompose,
  onToggleFullscreen,
  onOpenInWindow,
  noAutomaticActions = false,
  savedFile = false,
  isFullscreen = false,
  currentUserEmail,
  currentUserName,
  currentMailboxRole,
  mailboxes = [],
  selectedMailbox = "",
  className,
  withListSelection = true,
  replyDocked = false,
}: EmailViewerProps) {
  const emailStore = useEmailStoreApi();
  const t = useTranslations('email_viewer');
  const archiveActionEnabled = useArchiveActionEnabled();
  const tWindows = useTranslations('pwaWindows');
  const tSidebar = useTranslations('sidebar');
  const tComposer = useTranslations('email_composer');
  const tNotes = useTranslations('offlineConflicts');
  const tNotifications = useTranslations('notifications');
  const tCommon = useTranslations('common');
  const tDemoWelcome = useTranslations('demo_welcome');
  const tContextMenu = useTranslations('context_menu');
  const tWelcome = useTranslations('welcome');
  const {
    quickReplyEnabled, externalContentPolicy, messageSpacing, plainTextFont, mailAttachmentAction, addTrustedSender,
    isSenderTrusted, trustedSendersAddressBook, toolbarPositionSetting, showToolbarLabelsSetting, interfaceLayout,
    calendarInvitationParsingEnabled, hideInlineImageAttachments, showVerificationCodes, timeFormat, simpleMode,
    mailViewMode, readingMaskOn, emailAlwaysLightMode, attachmentActions, attachmentsBelowSetting,
  } = useReaderSettings();
  // No third-party traffic (#903), or the organisation locked "block": remote
  // content never loads, whatever trust says, and nothing offers to load it.
  // The policy of the message's own account: in the unified inbox or a Pro
  // tab that may be another signed-in account than the active one.
  const remoteBlockedByOrg = useRemoteContentBlockedByOrg(email?.sourceClientAccountId);
  // A plugin may show another sender than From (onSenderResolve, #633); the
  // header shows it, everything that acts on the sender keeps From.
  const pluginSender = usePluginSender(email);
  // A brand logo vouches for From's domain, not for a sender a plugin shows.
  const brandDomain = useBrandDomain(pluginSender ? undefined : email);
  // Also true while the policy is still loading: trust can't unblock yet.
  const remoteHeldBack = useRemoteContentHeldBack(email?.sourceClientAccountId);
  // The device policies of the message's own account (Organisation >
  // Devices): no downloads keeps previews and drops every way to save a
  // copy; no export and no print drop those actions; the watermark lies over
  // the body and the printout.
  const devices = useDevicePolicy(blobSource?.clientAccountId ?? email ?? undefined);
  const downloadsOff = devices.noDownloads;
  const downloadsOffRef = useRef(downloadsOff);
  downloadsOffRef.current = downloadsOff;
  const guardEmailRef = useRef(email);
  guardEmailRef.current = email;
  const watermark = useWatermarkText(email ?? undefined);
  // Office documents the built-in preview can't render still open in the
  // configured WOPI editor (#1047) - only blob-backed ones, the editor
  // fetches the content server-side.
  const wopiStatus = useWopiStatus(true);
  const isAttachmentPreviewable = useCallback(
    (attachment: EffectiveAttachment) =>
      isFilePreviewable(attachment.name || undefined, attachment.type)
      || (!!attachment.blobId && canWopiOpen(wopiStatus, attachment.name)),
    [wopiStatus],
  );
  const mailAttachmentActionRef = useRef(mailAttachmentAction);
  mailAttachmentActionRef.current = mailAttachmentAction;
  const isTrustedAddressBookSender = useContactStore((state) => state.isTrustedAddressBookSender);
  const addToTrustedSendersBook = useContactStore((state) => state.addToTrustedSendersBook);
  // A message in a group account is tagged with that account's shared tags.
  const tagScope = useEmailTagScope(email);
  const accountTags = useAccountTags(tagScope).definitions;
  const { sortTagIds } = useKeywordFormat(tagScope);
  const mailLayout = useDrawnMailLayout();
  // The one-time code of a sign-in mail, read from the body as shown here, so
  // it is found even where the list's preview stops short of it.
  const verificationCode = useMemo(
    () => (showVerificationCodes && email ? findVerificationCode(email.subject, verificationCodeBodyText(email)) : null),
    // A keyword change replaces the email object; only another body needs another look.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [showVerificationCodes, email?.id, email?.subject, email?.bodyValues],
  );
  const isFocusedMailLayout = mailLayout === 'focus';

  // Detect if current mailbox is Junk folder
  const isInJunkFolder = currentMailboxRole === 'junk';
  // Trash offers Restore in Archive's place; there and wherever a delete
  // destroys the mail, Delete says "Delete forever".
  const isInTrashFolder = currentMailboxRole === 'trash';
  const tActions = useTranslations('reader_actions');
  const tP3 = useTranslations('mail_p3_actions');
  // By where the message is, as the delete itself decides: one opened from a
  // search made in Trash may be in the Inbox.
  const deleteSubject = useMemo(() => (email ? [email] : null), [email]);
  const deleteIsPermanent = useDeleteDestroys(deleteSubject, currentMailboxRole);
  // Marking your own outgoing mail as spam makes no sense - hide the action
  // in Sent, Drafts and Scheduled.
  const spamApplicable = spamApplicableIn(currentMailboxRole);

  // Detect if the email is a draft
  const isDraft = email?.keywords?.['$draft'] === true;
  const isScheduled = email?.isScheduled === true;
  const canCancelScheduled = isScheduled && email?.scheduledUndoStatus === 'pending';

  const { isCompact, isMobile } = useDeviceDetection();
  // The top toolbar leaves the message column on desktops and tablets, so
  // it runs over the side panels to the right edge.
  const liftToolbar = !isMobile;
  // Mountain View's conversation view: an icon-only toolbar at the top, and Reply /
  // Reply all / Forward as buttons under the message rather than in the bar.
  const mvViewer = interfaceLayout === 'mountain-view' && !isMobile;
  // On the phone too Mountain View ends the message with Reply / Reply all / Forward
  // and has no bar fixed at the bottom; previous / next move to the top bar.
  const mvMobileViewer = interfaceLayout === 'mountain-view' && isMobile;
  const mvReplyRow = mvViewer || mvMobileViewer;
  // Buttons in the message's header and the attachment bar below it are for a desktop
  // window: phones and Mountain View keep their own toolbar.
  const toolbarPosition = toolbarPositionSetting === 'header' && (isMobile || mvViewer) ? 'top' : toolbarPositionSetting;
  const headerButtons = toolbarPosition === 'header';
  const attachmentsBelow = attachmentsBelowSetting && !isMobile;
  // Where the open message is read inside its conversation.
  const conversationViewer = mvViewer || mvMobileViewer || (!!conversationPane && !isMobile);
  // The phone's bottom action bar: toasts sit above it.
  const bottomBarRef = useBottomControls(isMobile && !mvMobileViewer);
  // The open conversation around the open message, split at it.
  const mvOpenIndex = conversationViewer && mvConversation && email ? mvConversation.findIndex((e) => e.id === email.id) : -1;
  const mixedFolders = useMixedFolders(mvOpenIndex >= 0 ? mvConversation : undefined);
  const mvBefore = mvOpenIndex > 0 ? mvConversation!.slice(0, mvOpenIndex) : [];
  const mvAfter = mvOpenIndex >= 0 ? mvConversation!.slice(mvOpenIndex + 1) : [];
  const mvConversationIds = mvOpenIndex >= 0 ? mvConversation!.map((e) => e.id).join(',') : '';
  // Team mailboxes: the notes of the conversation on screen (or of the single message).
  const teamOfEmail = useTeamOf(email);
  // A member who may only read gets no Note button anywhere (until the team
  // has loaded it counts as allowed).
  const teamOfEmailState = useTeamState(teamOfEmail?.ref.key);
  const teamNoteAllowed = !!teamOfEmail && teamOfEmailState?.canWrite !== false
    && teamOfEmail.client.getAccountInfo?.(teamOfEmail.ref.accountId)?.isReadOnly !== true;
  const teamActions = useTeamActions(email && !email.isScheduled && !email.keywords?.$draft ? email : null);
  const tTeam = useTranslations('team_mailboxes');
  const teamMessages = useMemo(
    () => (mvOpenIndex >= 0 ? mvConversation! : email ? [email] : []),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- by ids
    [mvConversationIds, email?.id, mvOpenIndex >= 0],
  );
  const threadSummaryProps = useMemo(
    () => ({ threadId: email?.threadId ?? null, emailIds: mvConversationIds ? mvConversationIds.split(',') : [], deviceType: isMobile ? 'mobile' : isCompact ? 'tablet' : 'desktop' }),
    [email?.threadId, mvConversationIds, isMobile, isCompact],
  );
  const { mvExpandedIds, mvOpenCollapsed, setMvOpenCollapsed, toggleMvExpanded } = useReaderConversationFolds({ mvConversation, email });
  const mvOpenFolded = mvOpenIndex >= 0 && mvOpenCollapsed;
  // The default layout's conversation (not Mountain View): the open message
  // gets the same header as the others, with its date and its reply actions
  // on the sender's line, and the subject line no date (mail-p2-4). A
  // conversation of one message (no thread came back) looks the same
  // (pass 3: p2-4 had left it the old header).
  const inConversation = !mvViewer && (mvOpenIndex >= 0 || (!!conversationPane && !isMobile));
  // Folding or unfolding the open message of a conversation, told to plugins
  // like any other conversation message (onThreadExpand).
  const setMvOpenFolded = (folded: boolean) => {
    if (email) emitThreadExpand(email.threadId, [email], !folded);
    setMvOpenCollapsed(folded);
  };
  // The conversation is not here yet (the one on hand is another thread's, or
  // none). Hold the message back instead of drawing it alone and then pushing
  // it down under the earlier messages.
  const mvAwaitingConversation = !!mvConversationPending && conversationViewer && mvOpenIndex < 0;
  // Folded, or held back for its conversation, the open message shows its
  // header only: its body and footer stay mounted but hidden.
  const openBodyHidden = mvOpenFolded || mvAwaitingConversation;
  const conversationSource = (target: Email) => (target.sourceClientAccountId || target.sourceAccountId
    ? resolveEmailBlobContext(emailStore.getState, target, client)
    : blobSource ?? resolveEmailBlobContext(emailStore.getState, target, client));
  const renderMvExpanded = (target: Email) => (
    <MvExpandedConversationCard
      email={target}
      timeFormat={timeFormat}
      onCollapse={toggleMvExpanded}
      onLoadBody={onLoadConversationEmail}
      onMarkRead={onMarkConversationEmailRead}
      onReply={onReplyConversationEmail}
      onReplyAll={onReplyAllConversationEmail}
      onForward={onForwardConversationEmail}
      onDelete={onDeleteConversationEmail ? (e) => onDeleteConversationEmail(e, conversationSource(e)) : undefined}
      onMoveToMailbox={onMoveConversationEmail ? (e, mailboxId) => onMoveConversationEmail(e, mailboxId, conversationSource(e)) : undefined}
      onSetTag={onTagConversationEmail ? (e, tagId) => onTagConversationEmail(e, tagId, conversationSource(e)) : undefined}
      mailboxes={mailboxes}
      moveHeading={moveHeading}
      selectedMailbox={selectedMailbox}
      shortDates={!mvViewer}
      blobSource={conversationSource(target)}
      onDownloadAttachment={(blobId, name, type, source) => onDownloadAttachment?.(blobId, name, type, false, source)}
      compact={mvMobileViewer}
      // Called by the conversation run while it renders, after `readingCard` is set.
      onCard={readingCard}
      currentUserEmail={currentUserEmail}
      onViewContact={viewContact}
    />
  );
  // Mountain View's toolbars are icon-only, on the phone as on the desktop.
  // Simple mode always names the toolbar's buttons in words.
  const showToolbarLabels = (showToolbarLabelsSetting || simpleMode) && interfaceLayout !== 'mountain-view';
  // Tooltips name the same key the message menus and the shortcut help do
  // (mail-p2-13), and none when single keys are off.
  const messageActionShortcut = useMessageActionShortcut();
  const withShortcut = (label: string, action: MessageActionKey) => {
    const key = messageActionShortcut(action);
    return key ? `${label} (${key})` : label;
  };
  // Inside a Pro pane, `isMobile` above is pane-width based: overlays that
  // would go viewport-fixed must instead cover just the pane (via
  // PaneOverlay + absolute positioning), and viewport CSS breakpoints like
  // `sm:hidden` must not be trusted - the viewport may be desktop-sized
  // while the pane is phone-sized.
  const isPaneScoped = useIsPaneScoped();
  const { identities, client, isDemoMode, activeAccountId } = useAuthStore(useShallow((state) => ({ identities: state.identities, client: state.client, isDemoMode: state.isDemoMode, activeAccountId: state.activeAccountId })));
  const activeAccount = useAccountStore((s) => s.accounts.find((a) => a.id === activeAccountId));
  // The standard mail UI supplies message routing for preview/download,
  // inline images, export and attachment drag-out. Other viewer hosts keep
  // their existing fallback routing.
  const isUnifiedView = useEmailStore((s) => s.isUnifiedView);
  // A stamped message's parts come through its own login only: the same blob
  // id is another file in any other login.
  const legacyBlobClient = useMemo(() => {
    const scid = isUnifiedView ? email?.sourceClientAccountId : undefined;
    if (!scid) return client;
    return useAuthStore.getState().getClientForAccount(scid) ?? (scid === activeAccountId ? client : null);
  }, [isUnifiedView, email?.sourceClientAccountId, client, activeAccountId]);
  // Reply all keeps a group identity of the user in To/Cc (#2514).
  const replyLogin = blobSource?.clientAccountId ?? email?.sourceClientAccountId;
  const replyOwnAddresses = ownReplyAddresses(ownIdentitiesFor(replyLogin, identities).map((identity) => identity.email), [currentUserEmail]);
  const replyGroupAddresses = useGroupReplyAddresses(client, activeAccountId, replyOwnAddresses);
  // Where the open message is: what the host says (a Pro tab, a message
  // window, the Mail tab's reader), else its stamps or the login browsed.
  // What the reader sends or notes for the message (a read receipt and its
  // flag, the unsubscribe mail) goes through that login. No client there
  // means the login is not connected, and nothing goes out.
  const messageSource = email ? blobSource ?? resolveEmailBlobContext(emailStore.getState, email, client) : null;
  const headerDrag = useConversationDrag(email, messageSource, mvOpenIndex >= 0 && !devices.noExport);
  const messageSourceRef = useRef(messageSource);
  messageSourceRef.current = messageSource;
  const legacyBlobAccountId = isUnifiedView ? email?.sourceAccountId : undefined;
  const blobClient = blobSource ? blobSource.client : legacyBlobClient;
  const blobAccountId = blobSource ? blobSource.accountId : legacyBlobAccountId;
  const filesFeatureEnabled = usePolicyStore((s) => s.isFeatureEnabled('filesEnabled'));
  // The blob must be reachable from the Files account's session: the
  // login's own mail, or a shared or group account of the same login, whose
  // blob is copied over (Blob/copy). Another login's mail can't be.
  const canSaveToFiles = filesFeatureEnabled && !!client && blobClient === client && !!client.supportsFiles?.();

  // List-Unsubscribe mailto: send the message ourselves - this is a webmail
  // client, handing a mailto: URL to the OS mail handler goes nowhere for
  // most users. Route to the email's own account in unified views and prefer
  // the identity that received the newsletter, looked up as for a reply, so
  // the list can match the subscriber: list mail has the list in To, and the
  // alias only in Delivered-To. Without a match sendEmail falls back to the
  // account default.
  const handleSendMailtoUnsubscribe = async (fields: { to: string[]; subject?: string; body?: string }) => {
    const sendClient = messageSourceRef.current?.client;
    if (!sendClient) throw new Error(tNotifications('not_connected'));

    try {
      // The store holds the active login's identities only.
      const own = sendClient === client ? identities : await sendClient.getIdentities();
      const identityId = findReplyIdentityId(own, {
        to: email?.to,
        cc: email?.cc,
        bcc: email?.bcc,
        deliveredTo: deliveryAddresses(email?.headers),
      });
      const fromIdentity = own.find((identity) => identity.id === identityId);
      await sendClient.sendEmail(fields.to, fields.subject ?? '', fields.body ?? '', undefined, undefined, fromIdentity?.id, fromIdentity?.email, undefined, fromIdentity?.name);
    } catch (error) {
      // The banner only says the unsubscribe did not work. A full submission
      // quota gets the same explanation as in the composer: retrying will
      // not help until records are freed or the limit is raised.
      if (error instanceof SubmissionQuotaError) toast.error(sendFailureMessage(error, tComposer));
      throw error;
    }
  };
  // "Send now" and "Reschedule" submit a replacement and cancel the original;
  // either can fail (a full submission quota, the mail already gone), and the
  // failure used to end up as an unhandled rejection nobody saw.
  const scheduledSendAt = email?.scheduledSendAt;
  const rescheduleScheduled = useCallback(async (delayedUntil: string) => {
    try {
      await onRescheduleScheduled?.(delayedUntil);
    } catch (error) {
      console.error('Failed to reschedule the scheduled send:', error);
      const { title, message } = rescheduleFailureToast(
        error, t, tComposer, scheduledSendAt ? formatDateTime(scheduledSendAt, timeFormat) : undefined, tNotes,
      );
      toast.error(title, message ? { message } : undefined);
    }
  }, [onRescheduleScheduled, t, tComposer, tNotes, scheduledSendAt, timeFormat]);
  const resolvedTheme = useThemeStore((state) => state.resolvedTheme);
  const activeThemeId = useThemeStore((state) => state.activeThemeId);
  const { startTour } = useTour();
  // The details panel belongs to the message it was opened on: the next
  // message opens without it (mail-7).
  const shownEmailId = email?.id ?? null;
  const [details, setDetails] = useState<{ emailId: string | null; open: boolean }>({ emailId: shownEmailId, open: false });
  if (details.open && details.emailId !== shownEmailId) setDetails({ emailId: shownEmailId, open: false });
  const showFullHeaders = details.open && details.emailId === shownEmailId;
  const setShowFullHeaders = (open: boolean) => setDetails({ emailId: shownEmailId, open });
  // The message the user loaded remote content for, as quickReply.key names it.
  const [externalLoadedFor, setExternalLoadedFor] = useQuietState<string | null>(null);
  // The quick reply under the message: its text, the identity it goes out
  // from, sending, and its draft when the user is signed out.
  const quickReplySharedEmail = useEmailStore((state) => (email
    ? sharedMailboxEmailOf(state, email, { clientAccountId: blobSource?.clientAccountId })
    : undefined));
  const quickReply = useQuickReply({ email, source: blobSource, identities, activeAccountId, sharedMailboxEmail: quickReplySharedEmail, onQuickReply,
    hasReplyDraft: !!replyDraft, onSaveQuickReplyDraft, onHandOverQuickReply, onOpenQuickReplyDraft,
  });
  const {
    boxRef: quickReplyBoxRef,
  } = quickReply;
  // 'allow' = always, 'block' = never, 'ask' = the user decides per message.
  // By the message and not by the reader, which stays mounted from one to the
  // next: also the first draw of another message is without what this one was allowed.
  const allowExternalContent = externalContentPolicy === 'allow' || (externalLoadedFor !== null && externalLoadedFor === quickReply.key);
  const loadExternalContent = () => setExternalLoadedFor(quickReply.key);
  // "View source": in the place of one message's body, the open one's or another of its conversation.
  const readerScrollRef = useRef<HTMLDivElement>(null);
  const scrolledTo = useRef(0);
  const sourceView = useSourceViewState(() => { scrolledTo.current = readerScrollRef.current?.scrollTop ?? 0; });
  const { shownId: sourceId, toggle: toggleSource, close: closeSource } = sourceView;
  const openSource = !!email && sourceId === email.id && !devices.noExport && !mvOpenFolded && !mvAwaitingConversation;
  // Alone in the reader it has the whole area below the header.
  const sourceFills = openSource && mvOpenIndex < 0;
  const sourceFilled = useRef(false);
  useLayoutEffect(() => {
    if (sourceFilled.current && !sourceFills && readerScrollRef.current) readerScrollRef.current.scrollTop = scrolledTo.current;
    sourceFilled.current = sourceFills;
  }, [sourceFills]);
  // The message, and where it was read.
  const messageKey = email ? actionKeyFor(email) : null;
  const isAskedFor = (key: string | null | undefined) => !!key && !!email && singleEmailMatcher(email.id, key)(email);
  // Opened for its source alone (useSourceRequestStore): nobody has read it yet.
  const sourceAsked = useSourceRequestStore((state) => isAskedFor(state.key));
  const openForSource = useSourceRequestStore((state) => isAskedFor(state.unread));
  const sourceShownFor = useRef<string | null>(null);
  useEffect(() => {
    // Back from its source: now the message itself is on screen.
    if (!openSource && openForSource && sourceShownFor.current === messageKey) useSourceRequestStore.setState({ unread: null });
    sourceShownFor.current = openSource ? messageKey : null;
  }, [openForSource, openSource, messageKey]);
  const [moreMenuOpen, setMoreMenuOpen] = useQuietState(false);
  // "Save to Files" for an attachment: where the Files app is on and the
  // message is in the login's own account, whose files hold the blob too.
  const [saveToFilesTarget, setSaveToFilesTarget] = useState<SaveableAttachment | null>(null);
  // Reschedule picks the new time in the composer's Schedule send dialog.
  const [rescheduleOpen, setRescheduleOpen] = useState(false);
  const { moreMenuSlideEnabled, setMoreMenuSlideEnabled, moreMenuSub, setMoreMenuSub, moveMenu, tagMenu, readerMenu, headMenu, headMenuTarget, moveMenuOpen, tagMenuOpen, readerMenuOmit, setReaderMenuOmit, menuBeforeBody, setMenuBeforeBody, readerMenuPluginKeys, setReaderMenuPluginKeys, moreMenuRef, moreButtonRef, moreEntryRefs, rulesAvailability, rulesTarget, mobileSubBackRef, mobileSubListRef, moreMenuId, toolbarRef, closeMoreMenu, mobileMoreRef, leaveMoreMenuSub, handleMobileMoreKeyDown } = useReaderMenus({ email, isMobile, moreMenuOpen, setMoreMenuOpen });
  const [hiddenPriorities, setHiddenPriorities] = useState<Set<number>>(new Set());
  // What the overflow measurement last applied. It mostly runs from observer
  // and animation-frame callbacks, where even an updater that returns the
  // previous state makes React call this component once more before bailing
  // out; comparing here means an unchanged result schedules nothing at all.
  const appliedHiddenPrioritiesRef = useRef<Set<number>>(hiddenPriorities);
  // The toolbar's overflow answers measured so far, by what the toolbar
  // looked like (see layoutKey), and the width it last had: an open that
  // brings back a toolbar already measured at this width needs no measuring.
  // A loading message and a loaded one can differ, so a few are kept.
  const measuredToolbarRef = useRef(new Map<string, { hidden: Set<number>; compact: ToolbarCompact }>());
  const toolbarWidthRef = useRef<number | undefined>(undefined);
  const currentTagIds = getEmailTagIds(email?.keywords);
  const sortedTagIds = sortTagIds(currentTagIds);
  // The header spans the reading pane, so it measures its own width rather than
  // inheriting the message list's answer.
  const [headerTagsRef, { variant: headerTagVariant }] = useMeasuredTagDisplay();
  const currentColor = currentTagIds[0] ?? null;

  // Crypto-plugin rendered body (S/MIME, PGP, …): the onRenderEmailBody hook.
  // Verification/decryption status UI is provided by the crypto plugin's own
  // email-banner slot, so the host keeps no S/MIME state.
  const pluginBody = usePluginRenderedBody(email);
  const { html: pluginRenderedHtml, text: pluginRenderedText, attachments: pluginRenderedAttachments, opened: pluginOpened, blockExternal: pluginBlocksExternal } = pluginBody;

  // A winmail.dat's or an attached message's body and parts, decoded here.
  const {
    tnefHtml, tnefText, tnefAttachments,
    embeddedHtml: embeddedEmailHtml, embeddedText: embeddedEmailText, embeddedAttachments: embeddedEmailAttachments,
  } = useDecodedEmailBody(email, blobClient, blobAccountId);

  // The reader's root: the side panel measures it, and the print copy checks it is on screen.
  // A callback ref: the root only exists once a message is open (the empty
  // and loading states render other markup), so the observer has to attach
  // when the element appears, not when the plugin offer does.
  const [viewerRootEl, setViewerRootEl] = useState<HTMLDivElement | null>(null);
  // The plugin side panel next to the message, and its button on the toolbar row.
  const detailPanel = usePluginDetailPanel({ isMobile, mvViewer, viewerRootEl });
  const { hasPanel: hasDetailSidebar, toggle: panelToggle } = detailPanel;
  // Whether any plugin offers a "more details" section, so we only render the
  // bottom plugin category wrapper when something will fill it.
  const hasDetailsSlotOffers = usePluginSlotOffers('email-details-section').length > 0;
  const hasBannerOffers = usePluginSlotOffers('email-banner').length > 0;
  const hasHeaderOffers = usePluginSlotOffers('reader-header').length > 0;
  const hasBelowSubjectOffers = usePluginSlotOffers('reader-below-subject').length > 0;
  const hasAboveQuoteOffers = usePluginSlotOffers('reader-above-quote').length > 0;
  // Plugins' host-drawn notices: mounted only while a plugin gives some.
  const readerNoticesWanted = useReaderNoticesWanted();
  // One projected view per message for all plugin slots on it, built only
  // when a plugin is there to see it. A fresh object on every render made
  // each slot post its props to the plugin again and re-run shouldShow.
  const wantsPluginEmailView = hasDetailSidebar || hasDetailsSlotOffers || hasBannerOffers
    || hasHeaderOffers || hasBelowSubjectOffers || hasAboveQuoteOffers;
  // A message of another connected login (unified view, Pro tab): the host
  // reads parts only through the signed-in login, so plugins hear they can't.
  const pluginEmailView = useMemo(
    () => (email && wantsPluginEmailView ? readViewWith(emailToReadView(email), readability(blobClient === client)) : null),
    [email, wantsPluginEmailView, blobClient, client],
  );
  // Reader frames learn the layout: the bar a plugin shows on phones has no
  // place next to a side panel on a desktop.
  const pluginDeviceType = isMobile ? 'mobile' : isCompact ? 'tablet' : 'desktop';
  const pluginEmailProps = useMemo(() => ({ email: pluginEmailView, deviceType: pluginDeviceType }), [pluginEmailView, pluginDeviceType]);
  // The text selected in the body, for the side panel (a plugin working on
  // what the user highlights) and the right-click menu on it. Reset per
  // message; the body documents report changes a moment after they happen.
  const [bodySelection, setBodySelection] = useQuietState<{ text: string }>(NO_BODY_SELECTION);
  useEffect(() => { setBodySelection(NO_BODY_SELECTION); }, [messageKey, setBodySelection]);
  // The next message starts at its top, whatever the last one was scrolled to.
  useLayoutEffect(() => {
    const pane = viewerRootEl?.querySelector('[data-reader-scroll]');
    if (pane && pane.scrollTop !== 0) pane.scrollTop = 0;
    // Only as the message changes: the root element is there by then.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [messageKey]);
  // A page opened on a message: the plugins start once it is drawn (start-gate.ts).
  useEffect(() => { if (email && !isLoading) noteMailContentPainted(); }, [email, isLoading]);
  const onBodySelection = useCallback((text: string) => {
    setBodySelection((prev) => (prev.text === text ? prev : (text ? { text } : NO_BODY_SELECTION)));
  }, [setBodySelection]);
  // The messages ticked in the list, for the AI assistant (lib/plugin-sandbox/assistant).
  const listSelection = useListSelection(withListSelection);
  const pluginDetailProps = useMemo(
    () => ({ email: pluginEmailView, selection: bodySelection, listSelection, focusRequest: detailPanel.focusRequest }),
    [pluginEmailView, bodySelection, listSelection, detailPanel.focusRequest],
  );
  const selectionMenu = useReaderSelectionMenu();
  const emailIdRef = useRef(email?.id);
  emailIdRef.current = email?.id;
  const readerActionContext = useMemo(() => ({ emailId: email?.id }), [email?.id]);
  const readerActionTarget = useMessageActionTarget(email);
  const pluginFooterProps = useMemo(() => ({ emailId: email?.id }), [email?.id]);

  // Move-to dropdown: the message's own account first (#1149)
  const moveOwnerAccountId = resolveMoveOwnerAccountId(email, mailboxes, selectedMailbox);
  const moveEmails = useMemo(() => (email ? [email] : []), [email]);
  const moveModel = useMoveMenu(mailboxes, {
    currentMailboxId: selectedMailbox,
    ownerAccountId: moveOwnerAccountId,
    emails: moveEmails,
    heading: moveHeading,
  });
  const canMoveAnywhere = !moveMenuIsEmpty(moveModel);
  const chooseMoveFolder = useChooseMoveFolder();
  const ask = useMailAsk();

  // Where this device saw it come from, else a guess by what the message is.
  const restoreTarget = isInTrashFolder && email
    ? rememberedTrashOrigin(emailStore.getState, email, mailboxes) ?? trashRestoreTarget(email, mailboxes, identities, moveOwnerAccountId)
    : undefined;
  // In Archive "Move to Inbox" takes Archive's place (mail-p3-4). A message
  // window browses no folder: there the message's own folder decides. A message that is
  // not of the folder shown goes to its own Archive.
  const archiveInbox = onMoveToMailbox && email && (!selectedMailbox || isOfOpenFolder(emailStore.getState(), email))
    ? archiveInboxTarget(mailboxes, selectedMailbox || mailboxes.find((m) => emailInMailbox(email, m))?.id)
    : undefined;

  // Close dropdown menus on click outside.
  // On mobile the More menu is an off-canvas panel rendered as a sibling of
  // the toolbar, so it is not inside `moreMenuRef`. Without counting it as
  // part of the menu every tap on one of its rows read as a click away and
  // tore the menu down before the row's own click could open its sub-view -
  // "tag" and "move" just dropped the user back on the trigger (#779).
  useOutsidePress(moreMenuOpen, [moreMenuRef, mobileMoreRef], () => {
    setMoreMenuOpen(false);
    setMoreMenuSub(null);
  });
  useEffect(() => {
    if (!moreMenuOpen) return;
    // A click into a frame (the message body, a plugin's side panel) never
    // reaches this document; the window losing focus to it is the click away.
    function handleWindowBlur() {
      setMoreMenuOpen(false);
      setMoreMenuSub(null);
    }
    window.addEventListener('blur', handleWindowBlur);
    return () => window.removeEventListener('blur', handleWindowBlur);
  }, [moreMenuOpen, setMoreMenuOpen, setMoreMenuSub]);

  // Close dropdowns when email changes
  const closeMoveMenu = moveMenu.closeContextMenu;
  const closeTagMenu = tagMenu.closeContextMenu;
  const closeReaderMenu = readerMenu.closeContextMenu;
  const closeHeadMenu = headMenu.closeContextMenu;
  useEffect(() => {
    setMoreMenuOpen(false);
    closeTagMenu();
    closeMoveMenu();
    closeReaderMenu();
    closeHeadMenu();
  }, [messageKey, closeTagMenu, closeMoveMenu, closeReaderMenu, closeHeadMenu, setMoreMenuOpen]);

  useReaderToolbarOverflow({
    toolbarRef,
    appliedHiddenPrioritiesRef,
    setHiddenPriorities,
    measuredToolbarRef,
    toolbarWidthRef,
    toolbarPosition,
    liftToolbar,
    email,
    showToolbarLabels,
    isLoading,
    canMoveAnywhere,
    accountTags,
    currentColor,
    isInJunkFolder,
    isFocusedMailLayout,
    place: headerButtons ? `${mvOpenFolded}|${mvAwaitingConversation}` : undefined,
    onBack,
    onMarkAsSpam,
    onUndoSpam,
  });

  const { contactSidebarEmail, setContactSidebarEmail, isMobileDevice, router, contactsEnabled, viewContact, sidebarContact, bodyMention, setBodyMention } = useReaderContactCards({ email });

  const [dismissedUnsubBanners, setDismissedUnsubBanners] = usePersistedState('dismissed-unsub-banners', () => new Set<string>(), stringSetFormat);
  // Without a Message-ID the message goes by its own key.
  const unsubBannerKey = email ? email.messageId || emailKeyFor(email) : '';
  const dismissUnsubBanner = () => setDismissedUnsubBanners((prev) => new Set(prev).add(unsubBannerKey));

  // Mark as read when the message is shown, respecting the delay setting.
  useMarkReadWhenShown(email, true, noAutomaticActions || openForSource ? undefined : onMarkAsRead);

  // Reset what belongs to one message when another opens.
  useEffect(() => {
    closeSource();
    setEmailViewDarkOverride(null);
    setPlainViewOverride(null);
    setReaderViewOpen(false);
    // The setters keep their identity (useQuietState); three are declared further down.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [messageKey, externalContentPolicy]);

  // A message left and opened again asks again.
  useEffect(() => {
    setExternalLoadedFor(null);
  }, [quickReply.key, externalContentPolicy, setExternalLoadedFor]);

  const { urls: cidBlobUrls, parts: cidBlobParts } = useCidBlobUrls(blobClient, blobAccountId, email?.id, bodyPictureParts(email, pluginBody), pluginRenderedAttachments);

  // HTML mail as plain text: Settings > Accessibility for every message, or
  // the reader's per-message switch.
  const [plainViewOverride, setPlainViewOverride] = useQuietState<boolean | null>(null);
  const plainView = plainViewOverride ?? mailViewMode === 'plain';

  // The attachments the reader lists, renamed ones under their new name, and
  // thumbnails of the pictures among them.
  const { effectiveAttachments, listedAttachments, renameAttachment, thumbUrls: imageThumbUrls } = useEffectiveAttachments({
    email,
    decrypted: pluginRenderedAttachments,
    decryptedHtml: pluginRenderedHtml,
    opened: pluginOpened,
    tnefHtml,
    tnefText,
    tnefAttachments,
    embeddedAttachments: embeddedEmailAttachments,
    plainView,
    blobClient,
    blobAccountId,
    cidUrls: cidBlobUrls,
  });
  const [renameTarget, setRenameTarget] = useState<EffectiveAttachment | null>(null);

  // Whether external resources must be blocked for the message on screen.
  // Shared by every body path - the message's own HTML, TNEF, unwrapped
  // message/rfc822, and plugin-rendered (decrypted) bodies - so the user's
  // preference is enforced no matter which one produces the HTML (#797).
  //   'allow' = never block, 'block' = always block (unless trusted),
  //   'ask'   = block until the user allows this message or trusts the sender.
  // Trust is in the address, and counts while no check speaks against it. When
  // one does, the message of a trusted sender asks, under 'block' too.
  const { shouldBlockExternal, trustHeldBack } = useMemo(() => {
    if (!email) return { shouldBlockExternal: false, trustHeldBack: false };
    if (remoteHeldBack || pluginBlocksExternal) return { shouldBlockExternal: true, trustHeldBack: false };
    const senderEmail = email.from?.[0]?.email?.toLowerCase();
    const trusted = !!senderEmail
      && (isSenderTrusted(senderEmail) || (trustedSendersAddressBook && isTrustedAddressBookSender(senderEmail)));
    const heldBack = trusted && senderCheckFailed(email);
    const loadedForMessage = allowExternalContent && (externalContentPolicy === 'ask' || heldBack);
    return {
      shouldBlockExternal: externalContentPolicy !== 'allow' && !(trusted && !heldBack) && !loadedForMessage,
      trustHeldBack: heldBack,
    };
    // Trust selectors are read inside and re-read whenever the message or the
    // permission changes, so they're deliberately omitted from deps (matches
    // the srcDoc rebuild contract described in useEmailBodyHtml).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [email, externalContentPolicy, allowExternalContent, remoteHeldBack, pluginBlocksExternal]);
  // A winmail.dat's or an attached message's body: its From line is text
  // the message brings along, unchecked, so no sender's trust covers it -
  // neither the outer sender's nor a trusted address it claims. Its remote
  // content stays blocked unless the policy allows everyone's or the user
  // loads it for this message.
  const decodedBlockExternal = !!email && (remoteHeldBack || pluginBlocksExternal
    || externalContentPolicy === 'block' || (externalContentPolicy === 'ask' && !allowExternalContent));
  // Allowed remote pictures load through this server when the admin turned
  // that on (#1021); the frame's CSP then names only that folder.
  const remoteProxyBase = useRemoteContentProxyBase();

  // Reported as phishing ($phishing): a banner, its links turned off and
  // no cards (a phishing mail's "booking" is the lure).
  const phishingMarked = usePhishingMarked(email);
  // A locally held attachment (TNEF, decrypted, cid: part) shown in the app
  // when an installed app can't open its blob: URL in a window (#865).
  const { show: setInAppPreview, preview: inAppPreview } = useInAppBlobPreview(email, phishingMarked);
  const tPhishing = useTranslations('phishing_report');

  // Booking, parcel and order cards of the message itself (never of an
  // unwrapped attached .eml); empty unless the sender is verified and the
  // admin gate is on.
  const structuredCards = useStructuredMail(phishingMarked ? null : email, blobSource);

  // The body, sanitized with the external-content policy: the message's
  // own, or a crypto plugin's, a winmail.dat's or an attached message's in
  // its place. HTML mail as plain text with the per-message switch or
  // Settings > Accessibility; its links off when reported as phishing.
  const { body: decodedEmailContent, shown: effectiveEmailContent, readableText, partlySigned } = useEmailBodyHtml({
    email,
    cidUrls: cidBlobUrls,
    blockExternal: shouldBlockExternal,
    decodedBlockExternal,
    proxyBase: remoteProxyBase,
    decoded: {
      pluginHtml: pluginRenderedHtml,
      pluginText: pluginRenderedText,
      tnefHtml,
      tnefText,
      embeddedHtml: embeddedEmailHtml,
      embeddedText: embeddedEmailText,
    },
    plainView,
    phishing: phishingMarked,
  });
  // The sanitizer held back external content of the body shown (the banner).
  const hasBlockedContent = decodedEmailContent.blockedContent === true;
  // A winmail.dat's or an attached message's body is shown in place of the message's own.
  const decodedBodyShown = !pluginRenderedHtml && !pluginRenderedText && !!(tnefHtml || tnefText || embeddedEmailHtml || embeddedEmailText);
  const hasHtmlBody = decodedEmailContent.isHtml;
  // Reader view: the message full screen in the app's own look.
  const [readerViewOpen, setReaderViewOpen] = useQuietState(false);
  const bodyWrapRef = useRef<HTMLDivElement>(null);
  const readerViewHtml = useMemo(() => {
    if (!readerViewOpen) return '';
    const html = decodedEmailContent.isHtml ? plainTextToSafeHtml(readableText()) : decodedEmailContent.html;
    return phishingMarked ? turnOffLinks(html, { title: tPhishing('link_off'), note: tPhishing('link_off_note') }) : html;
  }, [readerViewOpen, decodedEmailContent, readableText, phishingMarked, tPhishing]);

  // Opening, downloading and saving the attachments, under the names the
  // download settings give them.
  const {
    resolveName: resolveAttachmentName,
    open: handleEffectiveAttachmentOpen,
    download: handleEffectiveAttachmentDownload,
    downloadAll: handleDownloadAllAttachments,
    saveAllToFolder: handleSaveAllToFolder,
    downloadingAll: isDownloadingAll,
  } = useAttachmentActions({ email, attachments: listedAttachments, blobClient, blobAccountId, downloadsOff, onDownloadAttachment, showInApp: setInAppPreview });

  // What the attachment bar and the attachment cards share.
  const desktopClipboard = getDesktopBridge()?.clipboard;
  const tDesktopUi = useTranslations('desktopUi.attachment');
  const editAccount = editAccountOf(email, emailStore.getState);
  const { canEdit: canEditAttachment, edit: editAttachment } = useEditAttachment(editAccount);
  const placesOf = useDocumentPlaces();
  const readerAttachmentProps = {
    placesOf: attachmentPlaces ? (attachment: EffectiveAttachment) => {
      const name = attachment.name || '';
      return attachment.blobId ? placesOf({ name, type: attachment.type, inEditor: !isFilePreviewable(name, attachment.type) && canWopiOpen(wopiStatus, name), readOnly: true }) : [];
    } : undefined,
    onOpenAt: (attachment: EffectiveAttachment, options: DocumentPlaceEntry['options']) => {
      if (attachment.blobId) onDownloadAttachment?.(attachment.blobId, resolveAttachmentName(attachment), attachment.type, false, undefined, options);
    },
    attachments: listedAttachments,
    thumbUrls: imageThumbUrls,
    opensPreview: (attachment: EffectiveAttachment) => isAttachmentPreviewable(attachment) && (mailAttachmentAction === 'preview' || downloadsOff),
    onOpen: handleEffectiveAttachmentOpen,
    onDownload: handleEffectiveAttachmentDownload,
    onDownloadAll: handleDownloadAllAttachments,
    onSaveAllToFolder: canPickFolder() ? () => void handleSaveAllToFolder() : undefined,
    onEdit: (attachment: EffectiveAttachment) => {
      if (!attachment.blobId || !blobClient || !email) return;
      const { blobId } = attachment;
      void editAttachment({
        key: `mail:${editAccount}:${email.id}:${blobId}`,
        name: resolveAttachmentName(attachment),
        type: attachment.type,
        account: editAccount,
        source: { kind: 'mail', emailId: email.id, ownerAccountId: blobAccountId },
        load: () => blobClient.fetchBlobArrayBuffer(blobId, undefined, undefined, blobAccountId),
      });
    },
    // Decrypted parts have no blob: they never go on disk this way. A message marked as phishing doesn't get opened in other programs.
    canEdit: (attachment: EffectiveAttachment) => !!attachment.blobId && !!blobClient && !phishingMarked && canEditAttachment(resolveAttachmentName(attachment)),
    onCopyFile: desktopClipboard && blobClient ? (attachment: EffectiveAttachment) => {
      if (!attachment.blobId || !downloadAllowed('attachment', email)) return;
      void blobClient.fetchBlobArrayBuffer(attachment.blobId, undefined, undefined, blobAccountId)
        .then((data) => desktopClipboard.copyFile(resolveAttachmentName(attachment), data))
        .then((copied) => { if (!copied) toast.error(tDesktopUi('copy_failed')); })
        .catch(() => toast.error(tDesktopUi('copy_failed')));
    } : undefined,
    downloadingAll: isDownloadingAll,
    downloadsOff,
    // Save to Files would get around the policy: Files downloads are off too, but the copy would stay.
    onSaveToFiles: canSaveToFiles && !downloadsOff ? setSaveToFilesTarget : undefined,
    // The name only matters for a copy, and there are none to save.
    onRename: downloadsOff ? undefined : setRenameTarget,
    actions: attachmentActions,
    pluginMenu: (attachment: EffectiveAttachment) => <AttachmentPluginMenu emailId={email?.id} email={email} attachment={attachment} className="p-2 rounded-md" />,
    renderItem: (attachment: EffectiveAttachment, tile: (drag: AttachmentDragProps) => React.ReactNode) => (
      <DraggableAttachmentChip attachment={attachment} client={blobClient} accountId={blobAccountId} sourceAccountId={messageSource?.clientAccountId} sourceJmapAccountId={blobAccountId ?? messageSource?.accountId} enabled={!downloadsOff} downloadName={resolveAttachmentName(attachment)}>
        {(dragProps) => (<>
          {tile(dragProps)}
          <AttachmentPluginFrames emailId={email?.id} attachment={attachment} />
        </>)}
      </DraggableAttachmentChip>
    ),
  };

  // Iframe for rendering HTML emails true-to-life
  const iframeRef = useRef<HTMLIFrameElement>(null);

  // Detect if the email HTML has native dark mode support
  const emailHasNativeDarkMode = useMemo(() => {
    if (!effectiveEmailContent.isHtml) return false;
    return htmlHasNativeDarkMode(effectiveEmailContent.html);
  }, [effectiveEmailContent.html, effectiveEmailContent.isHtml]);

  // Text size, minimum size and the other reading settings for the body.
  const reading = useMailReading({ wide: !isMobile });
  // Scale-to-fit is a phone behaviour: on a desktop reading pane a wide mail is
  // legible at 1:1 and scrolls. Settings > Accessibility > "Fit wide mail" does
  // it on any screen.
  const fitBodyToWidth = { ...mailFitOptions(isMobile, reading.fitWidth), readingMeasure: reading.comfortableWidth };
  const [emailViewDarkOverride, setEmailViewDarkOverride] = useQuietState<boolean | null>(null);
  const isDark = emailViewDarkOverride !== null
    ? emailViewDarkOverride
    : (emailAlwaysLightMode ? false : resolvedTheme === 'dark');
  // Our dark recolouring stays out of a forced-colours mode (Windows contrast
  // themes): the browser maps the mail to the user's colours itself, and
  // inline colours written by our pass would only fight it. With the mail
  // shown in the app's own colours there is nothing left to recolour either.
  const recolorDark = isDark && !reading.forcedColors && !reading.overrideStyles;
  // With lines of about 80 characters the message reads as a card on the
  // pane, as wide as that column. Not on a phone: the column fills it anyway.
  const readingCard = reading.card;
  const appFontSources = reading.fontSources.join(' ');

  // The body's language (Content-Language or the HTML's own lang), so a
  // screen reader switches voice for it; none when the mail doesn't say.
  const bodyLanguage = useMemo(() => mailLanguage(email, email ? getRenderableHtmlBody(email) : null), [email]);
  const frameSender = shownSender(email?.from?.[0]);
  const frameTitle = displayText(email?.subject)
    ? t('frame_title', { subject: displayText(email?.subject) })
    : t('frame_title_from', { sender: frameSender?.name || frameSender?.email || t('unknown_sender') });

  const emailIframeSrcDoc = useMemo(() => {
    if (!effectiveEmailContent.isHtml) return '';
    // Defense-in-depth CSP inside srcDoc (see emailIframeCsp). When the user
    // loads/trusts the sender the srcDoc is rebuilt (see useEmailBodyHtml) with
    // the permissive variant so real images, web fonts and media load.
    const csp = emailIframeCsp(effectiveEmailContent.externalBlocked, appFontSources ? appFontSources.split(' ') : [], remoteProxyBase);
    return buildEmailFrameDocument({
      html: effectiveEmailContent.html,
      hasStyleTag: effectiveEmailContent.hasStyleTag,
      csp,
      lang: bodyLanguage,
      readingKey: reading.frameKey,
      readingCss: reading.frameCss,
      ownText: reading.ownText,
      recolorDark,
      ownDarkStyles: emailHasNativeDarkMode,
      surfaceId: activeThemeId,
      spacing: messageSpacing,
      noPrint: devices.noPrint,
      noDownloads: devices.noDownloads,
    });
  }, [effectiveEmailContent.html, effectiveEmailContent.isHtml, effectiveEmailContent.hasStyleTag, effectiveEmailContent.externalBlocked, recolorDark, activeThemeId, emailHasNativeDarkMode, messageSpacing, bodyLanguage, reading.frameKey, reading.frameCss, reading.ownText, appFontSources, remoteProxyBase, devices.noPrint, devices.noDownloads]);

  // Unblocking external content is handled by rebuilding the iframe srcDoc:
  // toggling allowExternalContent (both "Load images" and "Trust sender" set
  // it) recomputes the body without blocking and swaps the strict CSP for
  // the permissive one. In-place restore isn't possible because a document's
  // CSP is fixed at load — the strict blocking-mode CSP would keep refusing the
  // restored URLs.

  // Tracks the last rendered body height so the loading skeleton can hold
  // the same size - avoids the body shrink/expand flash when switching emails.
  // A message this tab showed before starts from its own height, kept across
  // reloads (lib/reader-body-height.ts).
  const lastBodyHeightRef = useRef<number>(300);
  // The login the open message is read through: what the reader remembers
  // about a message is kept per login.
  const loginScope =blobSource?.clientAccountId ?? email?.sourceClientAccountId ?? activeAccountId ?? '';
  const bodyHeightKey = email ? `${blobSource?.accountId ?? email.sourceAccountId ?? ''}/${email.id}` : '';
  const bodyHeightForRef = useRef({ scope: '', key: '' });
  if (bodyHeightKey && (bodyHeightForRef.current.key !== bodyHeightKey || bodyHeightForRef.current.scope !== loginScope)) {
    bodyHeightForRef.current = { scope: loginScope, key: bodyHeightKey };
    const kept = rememberedBodyHeight(loginScope, bodyHeightKey);
    if (kept) lastBodyHeightRef.current = kept;
  }

  // True while the new email's body is still being fetched. Catches the
  // window between selectedEmail changing and isLoading flipping true, so the
  // quick reply / body don't flicker through a partial render.
  // An empty bodyValues with no referenced parts means the email has no body
  // (e.g. calendar-only invites) - not "still loading".
  // Nor does one of pictures only wait for text.
  const hasBodyParts = [...(email?.textBody ?? []), ...(email?.htmlBody ?? [])].some((part) => !/^(?:image|audio|video)\//i.test(part.type || ''));
  const hasBody = !!email?.bodyValues && Object.keys(email.bodyValues).length > 0;
  // A message that is loaded stays on screen while the next one loads: the host hands that one
  // over once it is in.
  const isBodyLoading = (isLoading || hasBodyParts) && !hasBody;
  // The blocks' heights, for the skeleton of the next load of this address.
  useReaderShapeHint(viewerRootEl, !!email && !isBodyLoading && !mvAwaitingConversation, email?.id ?? null);

  // Gates the quick reply and body overlays on the iframe having loaded the
  // current srcDoc, stored outside React state so only the tiny bottom/mask
  // leaves re-render when the iframe finishes loading instead of EmailViewer.
  const [frameReadyStore] = useState<FrameReadyStore>(() => {
    let readyFor: string | null = null;
    const listeners = new Set<() => void>();
    return {
      subscribe: (cb) => {
        listeners.add(cb);
        return () => { listeners.delete(cb); };
      },
      getSnapshot: () => readyFor,
      setReady: (srcDoc) => {
        if (readyFor === srcDoc) return;
        readyFor = srcDoc;
        for (const cb of listeners) cb();
      },
    };
  });
  const onFrameHeight = useCallback((height: number) => {
    lastBodyHeightRef.current = height;
    const { scope, key } = bodyHeightForRef.current;
    if (key) rememberBodyHeight(scope, key, height);
  }, []);
  // Not on spam: a reply confirms the address to the sender.
  // A reply docks under the message it answers: keep that message in view
  // above it, its end just over the dock, or its start when it is taller
  // than what is left of the pane (mail-p2-2).
  useEffect(() => {
    if (!replyComposerOpen || !email) return;
    // The message answered is read while answering: unfold it.
    setMvOpenCollapsed(false);
    let frame = 0;
    const place = () => {
      const pane = document.querySelector<HTMLElement>('[data-reader-scroll]');
      const end = pane?.querySelector<HTMLElement>('[data-open-message-end]');
      if (!pane || !end) return;
      const start = pane.querySelector<HTMLElement>('[data-mv-open-header]') ?? pane.querySelector<HTMLElement>('[data-mv-open-folded]');
      pane.scrollTop = replyScrollTop(pane, end, start);
    };
    // Once the dock has taken its room, and again when its height settles.
    frame = requestAnimationFrame(() => { frame = requestAnimationFrame(place); });
    const timer = setTimeout(place, 250);
    return () => { cancelAnimationFrame(frame); clearTimeout(timer); };
  }, [replyComposerOpen, email?.id]); // eslint-disable-line react-hooks/exhaustive-deps -- once per reply opened

  // Mountain View shows it above Reply, until it opens in place (#1937).
  const showReplyDraft = !!email && !!replyDraft && !quickReply.started && !replyComposerOpen && !(mvViewer && mvInlineComposer) && !isDraft && !isScheduled;
  // Where the quick reply box will be once the body is in. The box is drawn
  // from the start, its reply row hidden until the body is ready, so neither
  // it nor the team note line docked in it moves when the body arrives.
  const quickReplyPlace = !!email && quickReplyEnabled && !mvReplyRow && !replyComposerOpen && !showReplyDraft && !isDraft && !isScheduled && !isInJunkFolder;
  // The plain-text body, kept in a ref so attaching the element never
  // forces a second full-tree commit of EmailViewer on plain-text open.
  const plainBodyElRef = useRef<HTMLDivElement | null>(null);
  // Read aloud (browser speech): the body as shown, HTML frame or plain text.
  const getReadAloudRoot = useCallback(
    () => (effectiveEmailContent.isHtml ? iframeRef.current?.contentDocument?.body ?? null : plainBodyElRef.current),
    [effectiveEmailContent.isHtml],
  );
  const readAloud = useReadAloud({ getRoot: getReadAloudRoot, lang: bodyLanguage, resetKey: effectiveEmailContent.isHtml ? emailIframeSrcDoc : effectiveEmailContent.html });
  // One object per body: React writes innerHTML again whenever this object
  // changes, which would drop what was mounted in the body and fold the quote
  // back up on every render. Only a plain-text body is drawn from it: an HTML
  // one goes to the frame, and sanitizing it a second time here cost a whole
  // DOMPurify pass over the mail (hundreds of KB for a newsletter) per open.
  const plainBodyIsShown = !effectiveEmailContent.isHtml;
  const plainBodyHtml = useMemo(
    () => ({ __html: plainBodyIsShown ? sanitizePlainTextRenderedHtml(effectiveEmailContent.html) : '' }),
    [effectiveEmailContent.html, plainBodyIsShown],
  );
  // onEmailContentRender: once per opened message, after its body is on
  // screen (the iframe has loaded an HTML body; a text body renders at once).
  const contentRenderedForRef = useRef<string | null>(null);
  const latestRenderContextRef = useRef<{
    email: Email | null;
    isBodyLoading: boolean;
    isHtml: boolean;
    emailIframeSrcDoc: string;
    hasBlockedContent: boolean;
  }>({ email: null, isBodyLoading: true, isHtml: false, emailIframeSrcDoc: '', hasBlockedContent: false });
  const maybeEmitContentRender = useCallback(() => {
    const ctx = latestRenderContextRef.current;
    if (!ctx.email || ctx.isBodyLoading) return;
    if (ctx.isHtml && frameReadyStore.getSnapshot() !== ctx.emailIframeSrcDoc) return;
    if (contentRenderedForRef.current === ctx.email.id) return;
    contentRenderedForRef.current = ctx.email.id;
    if (emailHooks.onEmailContentRender.size === 0) return;
    let hasExternalContent = ctx.hasBlockedContent;
    if (!hasExternalContent && ctx.isHtml) {
      // Loaded rather than blocked (allowed by the user or the policy): look
      // at what the rendered body actually references.
      const doc = iframeRef.current?.contentDocument;
      hasExternalContent = !!doc && Array.from(doc.querySelectorAll('[src], [srcset], [background], [poster]')).some((el) =>
        ['src', 'srcset', 'background', 'poster'].some((attr) => isExternalResourceUrl(el.getAttribute(attr))));
    }
    void emailHooks.onEmailContentRender.emit({
      emailId: ctx.email.id,
      hasHtml: ctx.isHtml,
      hasExternalContent,
    });
  }, [frameReadyStore]);
  useEffect(() => {
    latestRenderContextRef.current = {
      email,
      isBodyLoading,
      isHtml: effectiveEmailContent.isHtml,
      emailIframeSrcDoc,
      hasBlockedContent,
    };
    maybeEmitContentRender();
  }, [email, isBodyLoading, effectiveEmailContent.isHtml, emailIframeSrcDoc, hasBlockedContent, maybeEmitContentRender]);
  const onFrameReady = useCallback((_doc: Document, srcDoc: string) => {
    frameReadyStore.setReady(srcDoc);
    maybeEmitContentRender();
  }, [frameReadyStore, maybeEmitContentRender]);

  // A blob: link the rendered body points at a cid: part (lib/cid-part-link.ts).
  const openCidLink = useCallback((href: string) => {
    openCidPartLink(href, cidBlobParts.get(href), {
      preview: mailAttachmentActionRef.current === 'preview',
      downloadsOff: downloadsOffRef.current,
      subject: guardEmailRef.current,
      showInApp: (part) => setInAppPreview({ name: part.name, downloadName: part.name, blob: part.blob, contentType: part.type || part.blob.type }),
    });
  }, [cidBlobParts, setInAppPreview]);

  // Export email as .eml file; the row's menu exports the same way.
  const exportEmail = useEmailExport();
  const handleExportEmail = async () => {
    if (!email || devices.noExport) return;
    // With the Archive action off a stored 'archive' keeps the message.
    await exportEmail(email, { onArchive, onDelete, archiveEnabled: archiveActionEnabled }, blobSource ?? { client, accountId: undefined });
  };

  // What a printout of the message shows, for the Print action's window and
  // for the page's print copy (Ctrl+P). Text fields are unescaped.
  const printFieldOptions = () => ({ timeFormat, noSubject: t('no_subject'), unknownSender: t('unknown_sender'), partlySigned: t('partly_signed') });
  const messagePrintFields = (email: Email): MessagePrintFields => buildMessagePrintFields({
    email,
    html: effectiveEmailContent.html,
    isHtml: effectiveEmailContent.isHtml,
    attachments: effectiveAttachments,
    invitation: invitationPrint,
    remoteProxyBase,
    ...printFieldOptions(),
  });

  const printOptions = { externalBlocked: effectiveEmailContent.externalBlocked, remoteProxyBase, watermark };
  // Print only the email content in a new window. A print asked for from
  // the list's row menu brings its own window, opened in that click.
  const handlePrint = (openedWindow?: Window) => {
    if (!email) return;
    if (devices.noPrint) {
      openedWindow?.close();
      return;
    }
    printMessageInWindow(messagePrintFields(email), {
      ...printOptions,
      openedWindow,
      labels: printLabels(t),
    });
  };

  const conversationToPrint = mvViewer && mvOpenIndex >= 0 && mvConversation && mvConversation.length > 1
    ? mvConversation : null;
  const [preparingConversationPrint, setPreparingConversationPrint] = useQuietState(false);
  const conversationPrintWindow = useRef<Window | null>(null);
  // The print document has one CSP. A message's one-off allowance can't
  // enable remote content for the rest of the conversation.
  const conversationPrintPolicy = useRef(printOptions);
  conversationPrintPolicy.current = {
    ...printOptions,
    externalBlocked: printOptions.externalBlocked || remoteHeldBack || pluginBlocksExternal || externalContentPolicy !== 'allow',
  };
  const printEmailKey = email ? emailKeyFor(email) : null;
  useEffect(() => {
    setPreparingConversationPrint(false);
    return () => {
      conversationPrintWindow.current?.close();
      conversationPrintWindow.current = null;
    };
  }, [printEmailKey, messageSource?.client, messageSource?.accountId, setPreparingConversationPrint]);

  const handlePrintSubject = async () => {
    if (mvConversationPending || isLoading) return;
    if (!conversationToPrint) return handlePrint();
    if (!email || devices.noPrint || conversationPrintWindow.current) return;
    const subject = messageSource?.clientAccountId ?? deviceSubjectOf(email, emailStore.getState);
    const win = openEmailPrintWindow(subject);
    if (!win) return;
    conversationPrintWindow.current = win;
    setPreparingConversationPrint(true);
    try {
      const fields = messagePrintFields(email);
      const { externalBlocked, remoteProxyBase } = conversationPrintPolicy.current;
      const messages = await prepareConversationPrint({
        messages: conversationToPrint, openMessage: email, openFields: fields, source: messageSource,
        externalBlocked, remoteProxyBase, plainView, hideInlineImages: hideInlineImageAttachments,
        ...printFieldOptions(),
        linksOffText: { title: tPhishing('link_off'), note: tPhishing('link_off_note') },
        cutShortText: (size) => t('source_truncated', { size }),
      });
      if (conversationPrintWindow.current !== win || win.closed) return;
      if (!canPrint(subject)) {
        win.close();
        return;
      }
      const latestPolicy = conversationPrintPolicy.current;
      printMessageInWindow(messages, {
        ...latestPolicy,
        externalBlocked: externalBlocked || latestPolicy.externalBlocked || remoteProxyBase !== latestPolicy.remoteProxyBase,
        title: fields.subject,
        openedWindow: win,
        labels: printLabels(t),
      });
    } catch {
      if (conversationPrintWindow.current === win && !win.closed) {
        win.close();
        toast.error(tNotifications('error_loading'));
      }
    } finally {
      if (conversationPrintWindow.current === win) {
        conversationPrintWindow.current = null;
        setPreparingConversationPrint(false);
      }
    }
  };

  // Print from the list's row menu: the window waits for this message's body.
  const printRequest = usePrintRequestStore((state) => state.request);
  const printReady = !!email && !isLoading && !!email.bodyValues && isAskedFor(printRequest?.key);
  const handlePrintRef = useRef(handlePrint);
  handlePrintRef.current = handlePrint;
  useEffect(() => {
    if (!printReady || !printRequest) return;
    usePrintRequestStore.getState().setRequest(null);
    if (!printRequest.win.closed) handlePrintRef.current(printRequest.win);
  }, [printReady, printRequest]);

  const ownsKeyboard = useOwnsKeyboard();
  useEffect(() => {
    if (!sourceAsked || !ownsKeyboard || !email) return;
    useSourceRequestStore.setState({ key: null });
    if (devices.noExport) {
      useSourceRequestStore.setState({ unread: null });
      return;
    }
    setMvOpenCollapsed(false);
    toggleSource(email.id);
  }, [sourceAsked, ownsKeyboard, email, devices.noExport, setMvOpenCollapsed, toggleSource]);

  // Ctrl+P and the browser's Print menu print the message alone (app/print.css),
  // not the app around it with its plugin panels and fixed heights. Only a
  // reader on screen when printing starts: a Pro tab in the background keeps
  // its message off the paper. Checked once, as the app is hidden while printing.
  usePrintListener();
  const printing = usePrinting();
  const printShown = useMemo(
    () => printing && !!viewerRootEl && isShownOnScreen(viewerRootEl),
    [printing, viewerRootEl],
  );
  // An invitation's when and where, from its card.
  const invitationPrint = useInvitationPrint(email?.id);
  // In a conversation, another message that has the focus (a click in it)
  // when printing starts is printed alone instead, as its ⋮ > Print does.
  const focusedPrintId = useMemo(
    () => (printShown ? focusedConversationMessageId(viewerRootEl) : null),
    [printShown, viewerRootEl],
  );
  const focusedPrint = focusedPrintId && focusedPrintId !== email?.id ? conversationPrintSource(focusedPrintId) : null;
  const printCopyFields = focusedPrint
    ? (focusedPrint.noPrint ? null : focusedPrint.fields)
    : printShown && !devices.noPrint && !isLoading && !!email?.bodyValues
      ? messagePrintFields(email)
      : null;

  // Detect List-Unsubscribe header for newsletter banners
  const listHeaders = useMemo(() => {
    if (!email?.headers) return null;
    return extractListHeaders(email.headers);
  }, [email?.headers]);

  // Not for a reported message: its unsubscribe link is the phisher's.
  const shouldShowUnsubBanner = !phishingMarked &&
    listHeaders?.listUnsubscribe?.preferred &&
    !dismissedUnsubBanners.has(unsubBannerKey);

  const hasCalendarInvitation = email
    ? calendarInvitationParsingEnabled && !!findCalendarAttachment(email)
    : false;

  // Read receipt (MDN, RFC 8098): offered, sent automatically or ignored.
  const {
    requestedBy: readReceiptRequestedBy,
    shouldOffer: shouldOfferReadReceipt,
    ask: askForReadReceipt,
    send: sendReadReceiptNow,
    ignore: ignoreReadReceipt,
  } = useReadReceipt({ email, messageSource, client, identities, currentMailboxRole, isDraft, noAutomaticActions: noAutomaticActions || openForSource });

  // The toolbar row with only the panel button: over the empty or loading
  // reader, and on top when the user put the toolbar below the subject. Same
  // height and place as the full toolbar, so the button never moves.
  // With the buttons in the message's header, the panel's is there too.
  const toggleOnlyToolbar = panelToggle && liftToolbar && !headerButtons ? (
    <div
      data-viewer-top-toolbar="full-width"
      data-toolbar-toggle-only=""
      className={cn("bg-background flex-shrink-0", !mvViewer && "border-b border-border")}
    >
      <div className={cn("px-2 sm:px-4 lg:px-6 flex items-center justify-end", mvViewer ? "h-12 lg:ps-4" : "h-14")}>
        {panelToggle}
      </div>
    </div>
  ) : null;

  // The plugin side panel. One element in the same place whatever the viewer
  // shows (a message, the next one loading, none), so its frame lives on while
  // the user reads on instead of starting over with every message. Its button
  // is always at the end of the toolbar row above it. On a phone it is one
  // plugin's panel over the whole screen, opened from the More panel.
  const sidePanel = hasDetailSidebar
    ?<PluginDetailPanel panel={detailPanel} extraProps={pluginDetailProps} label={t('plugin_panel')} />
    : null;
  // `top` is the row above the message row; by default the one holding only
  // the panel button (none without a panel or on a phone).
  // In the same providers as the loaded reader below, so React keeps the row
  // (and the side panel's frame) from no message to a message and back.
  const shell = (content: React.ReactNode, top: React.ReactNode = toggleOnlyToolbar) => (
    <SourceViewContext.Provider value={sourceView}>
    <TeamNotesProvider email={null} messages={teamMessages}>
    <ConversationFolderContext.Provider value={null}>
    <div
      ref={setViewerRootEl}
      className={cn("flex-1 flex flex-col h-full bg-background overflow-hidden relative", className)}
    >
      {/* The loaded reader's print copy. Its place has to stay taken: with the
          row one child further along, React starts the row, and the side
          panel's frame in it, over with every message. */}
      {null}
      {top}
      <div className="flex-1 min-h-0 flex flex-row overflow-hidden relative">
        {content}
        {sidePanel}
        {null}
      </div>
    </div>
    </ConversationFolderContext.Provider>
    </TeamNotesProvider>
    </SourceViewContext.Provider>
  );

  // Show loading skeleton while email is being fetched: the page skeleton's
  // message pane, so a linked message keeps the shape it had before the app
  // started.
  // Its toolbar sits where the loaded reader puts its own: above the message
  // row when lifted, so the row doesn't move when the message arrives. The
  // panel button is real in it, at the end of the row as in the loaded one.
  if (isLoading && !email) {
    const lifted = toolbarPosition === 'top' && liftToolbar;
    return shell(
      <MailMessageSkeleton toolbar={!lifted && !headerButtons} />,
      lifted ? (
        <div data-viewer-top-toolbar="full-width" className="flex-shrink-0">
          <MailMessageToolbarSkeleton end={panelToggle} />
        </div>
      ) : toggleOnlyToolbar,
    );
  }

  if (!email) {
    if (isDemoMode) return shell(renderDemoWelcome({ tDemoWelcome, tWelcome, resolvedTheme, startTour }));
    return shell(renderEmptyReader({ t, emptyPaneContent, emptyPaneFooter, onCompose }));
  }

  const sender = shownSender(pluginSender ?? email.from?.[0]);
  // Under a sender a plugin shows, the message's own From is a hover away.
  const shownSenderTitle = pluginSender && email.from?.[0]?.email
    ? `${t('from')}: ${email.from[0].email}`
    : sender?.email || undefined;
  const senderCheck = senderCheckText(email, t);
  const { verification: senderVerification, label: senderVerificationLabel } = senderCheck;
  // Not an address the reader warns about, nor for a body the message carries in an attachment.
  const canTrustSender = !!email.from?.[0]?.email && !senderVerification && !decodedBodyShown;
  const senderDomain = canTrustSender ? domainToTrust(email.from?.[0]?.email) : undefined;
  const isStarred = email.keywords?.$flagged;
  const isUnread = !email.keywords?.$seen;
  const isImportant = email.keywords?.["$important"];

  const toggleViewMode = () => setEmailViewDarkOverride(!isDark);
  // How the reader shows the message, a group of the ⋮ menu of its own. Import
  // and the keyboard shortcuts are no message's: Import is in the folder's menu,
  // Settings and the command palette, the shortcuts behind ?, the rail and Help.
  const readerViews: MessageActionEntry[] = [
    ...(readAloud.supported
      ? [{ kind: 'item' as const, key: 'extra:read_aloud' as const, icon: Volume2, label: t('read_aloud'), run: readAloud.start, disabled: isBodyLoading }]
      : []),
    { kind: 'item' as const, key: 'extra:reader_view' as const, icon: BookOpen, label: t('reader_view'), run: () => { readAloud.stop(); setReaderViewOpen(true); }, disabled: isBodyLoading },
    ...(hasHtmlBody || isBodyLoading || menuBeforeBody
      ? [{ kind: 'item' as const, key: 'extra:plain_text' as const, icon: plainView ? Type : FileText, label: plainView ? t('show_formatted') : t('show_as_plain_text'), run: () => setPlainViewOverride(!plainView), disabled: !hasHtmlBody }]
      : []),
    ...(effectiveEmailContent.isHtml || isBodyLoading || menuBeforeBody
      ? [{ kind: 'item' as const, key: 'extra:view_mode' as const, icon: isDark ? Sun : Moon, label: isDark ? t('view_in_light_mode') : t('view_in_dark_mode'), run: toggleViewMode, disabled: !effectiveEmailContent.isHtml }]
      : []),
    // Only while the toolbar has no room for its button (see toolbarShownActions).
    ...(onToggleFullscreen && !isFullscreen && !mvViewer && !isMobile
      ? [{ kind: 'item' as const, key: 'extra:fullscreen' as const, icon: Maximize2, label: t('fullscreen'), run: onToggleFullscreen }]
      : []),
  ];
  const openReaderMenuWith = (omit: typeof readerMenuOmit) => { setReaderMenuOmit(omit); setMenuBeforeBody(isBodyLoading); };
  const readerActionOptions: MessageActionOptions = {
    email,
    currentMailboxRole,
    canMove: canMoveAnywhere && !!onMoveToMailbox,
    moveUnavailableHint: onMoveToMailbox ? undefined : moveUnavailableHint,
    canRemoveFromFolder: !!onRemoveFromFolder,
    onReply: onReply ? () => onReply() : undefined,
    // With no arguments: the mail page's handlers read an optional draft text first.
    onReplyAll: onReplyAll ? () => onReplyAll() : undefined,
    onForward: onForward ? () => onForward() : undefined,
    onReplyWithAttachments,
    onForwardAsAttachment: onForwardAsAttachment ? () => onForwardAsAttachment() : undefined,
    onEditDraft,
    onEditAsNew,
    onArchive,
    onDelete,
    onDeleteConversation,
    onMoveConversation,
    onMarkAsRead: (read) => onMarkAsRead?.(email.id, read),
    onToggleStar,
    onTogglePinned,
    onRemoveFromFolder,
    onMarkAsSpam,
    onUndoSpam,
    // Hidden by the device policies of the message's account.
    onExport: devices.noExport ? undefined : () => void handleExportEmail(),
    onPrint: devices.noPrint ? undefined : () => handlePrint(),
    onViewSource: devices.noExport ? undefined : () => {
      if (mvOpenFolded) setMvOpenFolded(false);
      if (!openSource) closeSource();
      toggleSource(email.id);
    },
    // Only while the toolbar has no room for its button (see toolbarShownActions).
    onOpenInWindow: onOpenInWindow && !mvViewer && !isMobile ? onOpenInWindow : undefined,
    // The phone panel's Restore; the ⋮ menu works it out from onMoveToMailbox.
    onRestore: currentMailboxRole === 'trash' && onMoveToMailbox
      ? () => { if (restoreTarget) onMoveToMailbox(restoreTarget.id); }
      : undefined,
    onMoveToInbox: !savedFile && archiveInbox && onMoveToMailbox ? () => onMoveToMailbox(archiveInbox.id) : undefined,
    omit: savedFile ? new Set([...readerMenuOmit, ...SAVED_FILE_OMIT]) : readerMenuOmit,
    ...(savedFile ? { rules: false } : {}),
    views: readerViews,
    // Team mailboxes: Note opens the field at the end of the conversation.
    ...(teamOfEmail
      ? { extras: [...(teamNoteAllowed ? [{ kind: 'item' as const, key: 'extra:team_note' as const, icon: StickyNote, label: tTeam('note'), run: () => requestNoteField(teamOfEmail!.ref.key, email.id) }] : []), ...teamActions] }
      : {}),
  };

  // Reply, Reply all, Forward, Note, Edit draft and paging: on the toolbar and on the phone's bottom bar.
  const barActions = readerBarActions({
    t,
    tTeam,
    withShortcut,
    onReply,
    onReplyAll,
    onForward,
    onEditDraft,
    onNavigatePrev,
    onNavigateNext,
    teamNote: teamNoteAllowed ? () => requestNoteField(teamOfEmail!.ref.key, email.id) : undefined,
  });
  // The buttons in the header are few: Reply all is one of them where it reaches somebody besides the sender.
  const replyAllReaches = headerButtons && !!email && replyAllReachesMore({ ...email, replyToAddresses: email.replyTo }, replyOwnAddresses, withoutOpenMailbox(replyGroupAddresses, quickReplySharedEmail));
  const toolbarProps: ReaderToolbarProps = {
    t, tActions, tP3, tWindows, tSidebar, email, barActions: headerButtons && !replyAllReaches ? { ...barActions, replies: barActions.replies.filter(({ key }) => key !== 'reply_all') } : barActions, withShortcut, toolbarRef, toolbarPosition, liftToolbar, showToolbarLabels,
    interfaceLayout, isMobile, isFocusedMailLayout, mvViewer, mvMobileViewer, mvPosition, onBack, onNavigatePrev, onNavigateNext, listSteps,
    isScheduled, canCancelScheduled, isDraft, savedFile, isUnread, isInJunkFolder, isInTrashFolder, isFullscreen,
    currentMailboxRole, rescheduleScheduled, setRescheduleOpen, onCancelScheduledForEdit, onCancelScheduledSend,
    readerActionContext, readerActionTarget, onUndoSpam, onMarkAsSpam, spamApplicable, restoreTarget, archiveInbox,
    archiveActionEnabled, onArchive, onDelete, deleteIsPermanent, onMoveToMailbox, moveUnavailableHint, canMoveAnywhere,
    moveMenu, moveMenuOpen, closeMoveMenu, moveModel, chooseMoveFolder, moveEmails, mailboxes, selectedMailbox, moveHeading,
    tagMenu, tagMenuOpen, closeTagMenu, currentTagIds, tagScope, onSetTag, onMarkAsRead, devices, handlePrint,
    effectiveEmailContent, isDark, toggleViewMode, onOpenInWindow,
    onToggleFullscreen, moreMenuRef, moreButtonRef, moreMenuOpen, moreMenuId, setMoreMenuOpen, setMoreMenuSlideEnabled,
    setMoreMenuSub, readerMenu, closeReaderMenu, readerActionOptions, readerMenuPluginKeys, setReaderMenuOmit: openReaderMenuWith,
    setReaderMenuPluginKeys, panelToggle,
  };
  // What is asked about the open message takes the toolbar's place, or a line above the message where the header has the buttons.
  const askInToolbar = (toolbar: ReactNode) => (ask ? ask.place(readerPlace(email), toolbar, "border-b border-border px-4 lg:px-6") : toolbar);
  const topToolbar = toolbarPosition === 'top' ? askInToolbar(renderReaderTopToolbar(toolbarProps)) : null;
  // With its buttons the header stands above the subject and stays while the message scrolls. A
  // conversation has a header per message, below the subject they share.
  const headerAboveSubject = headerButtons && !inConversation;
  const headerActions = headerButtons ? renderReaderHeaderActions(mvOpenFolded ? { ...toolbarProps, showToolbarLabels: false } : toolbarProps) : null;
  const senderHeaders = renderReaderSenderHeaders({
    t, email, sender, shownSenderTitle, senderVerification, senderVerificationLabel, brandDomain, brandExact: !shouldBlockExternal, identities, timeFormat,
    currentUserEmail, viewContact, barActions, onReplyAll, onForward, onToggleStar, isStarred, isDraft, isScheduled,
    savedFile, mvViewer, mvMobileViewer, inConversation, conversationPane, mvOpenIndex, mvBefore, mvAfter, setMvOpenFolded,
    showFullHeaders, setShowFullHeaders, listHeaders, shouldShowUnsubBanner, handleSendMailtoUnsubscribe,
    dismissUnsubBanner, blobSource, devices, handlePrint, headerDrag, headerActions, aboveSubject: headerAboveSubject,
    onDelete: onDeleteConversationEmail && !isDraft && !isScheduled
      ? () => onDeleteConversationEmail(email, conversationSource(email))
      : undefined,
    onMoveToMailbox: onMoveConversationEmail && !isDraft && !isScheduled
      ? (mailboxId) => onMoveConversationEmail(email, mailboxId, conversationSource(email))
      : undefined,
    onSetTag: onTagConversationEmail && !isDraft && !isScheduled
      ? (tagId) => onTagConversationEmail(email, tagId, conversationSource(email))
      : undefined,
    mailboxes, moveHeading, selectedMailbox,
  });
  const licenseAttachment = !IS_LITE && !IS_DESKTOP_BUILD && !isDemoMode && !savedFile && !phishingMarked && !isDraft && !isScheduled
    ? findBulwarkLicenseAttachment(email, effectiveAttachments)
    : null;

  return (
    <SourceViewContext.Provider value={sourceView}>
    <TeamNotesProvider email={email} messages={teamMessages}>
    <ConversationFolderContext.Provider value={mixedFolders}>
    <div
      ref={setViewerRootEl}
      data-tour="email-viewer"
      data-reader-pane=""
      // Its pictures follow the message's account's "No downloads" (DevicePolicyHost).
      {...{ [DEVICE_ACCOUNT_ATTR]: deviceSubjectOf(email, emailStore.getState) ?? '' }}
      className={cn("flex-1 flex flex-col h-full bg-background overflow-hidden relative", className)}
    >
    {printCopyFields && <MessagePrint fields={printCopyFields} />}
    {toolbarPosition === 'top' && liftToolbar ? topToolbar : toggleOnlyToolbar}
    {/* The message and the side panels, below the toolbar. Overlays anchor here. */}
    <div className="flex-1 min-h-0 flex flex-row overflow-hidden relative">
    <>
    {renderReaderPhoneMorePanel({
      t, tCommon, tContextMenu, email, isMobile, isPaneScoped, isScheduled, moreMenuOpen, setMoreMenuOpen,
      moreMenuSlideEnabled, moreMenuSub, setMoreMenuSub, leaveMoreMenuSub, closeMoreMenu, moreMenuId, mobileMoreRef,
      handleMobileMoreKeyDown, mobileSubBackRef, mobileSubListRef, moreEntryRefs, readerActionOptions, moveModel,
      onMoveToMailbox, currentTagIds, sortedTagIds, tagScope, onSetTag, rulesAvailability, rulesTarget,
      readerActionContext, readerActionTarget,
    })}
    {/* Main email content */}
    <div className="flex-1 flex flex-col h-full overflow-hidden min-w-0">
      {/* === TOOLBAR (top position) === */}
      {toolbarPosition === 'top' && !liftToolbar && topToolbar}
      {toolbarPosition === 'header' && askInToolbar(null)}

      <PluginSlot name="reader-header" className="w-full bg-background" extraProps={pluginEmailProps} />

      {/* === SUBJECT BLOCK === data-reader-subject: a reply that takes the pane covers it and shows the subject in its bar. */}
      <div data-reader-subject="" data-plugin-list-avoid="" className={cn(
        "bg-background",
        !mvViewer && "border-b border-border",
        toolbarPosition === 'below-subject' && "max-desk:sticky max-desk:top-0 max-desk:z-10"
      )}>
        {headerAboveSubject && senderHeaders}
        {/* Mountain View lines the subject up with the sender's name below it. */}
        <div className={cn("px-4 lg:px-6", mvViewer && "lg:ps-[80px] pt-3 pb-1")} style={mvViewer ? undefined : { paddingBlock: 'var(--density-header-py)' }}>
          {/* In a narrow pane the date takes its own line instead of squeezing the subject to a column. */}
          <div className="flex flex-wrap items-start justify-between gap-x-2 gap-y-1 lg:gap-x-4">
            {/* Back button (for below-subject mode on tablet) */}
            {toolbarPosition !== 'top' && (isMobile || isFocusedMailLayout) && onBack && (
              <Button
                variant="ghost"
                size="icon"
                onClick={onBack}
                className={cn("h-11 w-11 lg:h-10 lg:w-10 flex-shrink-0 -ms-2", headerAboveSubject && "-my-2 lg:-my-1.5")}
                aria-label={t('back_to_list')}
              >
                <ArrowLeft className="w-5 h-5" />
              </Button>
            )}
            <div className="flex-1 min-w-[min(100%,16rem)]">
              <div className="flex items-start gap-2">
                {/* h2 under the app's h1 ("Inbox – Mail"); the reader's
                    blocks below are h3 and h4, so no level is skipped. */}
                <h2 dir="auto" data-reader-subject-text="" {...headMenuTarget} className={cn(
                  // The header stays while the message scrolls: a very long subject scrolls by itself.
                  // The padding, taken back by the margin, holds the font's ascent and descent where
                  // they reach past the line height (Segoe UI at Mountain View's 22/28), which
                  // otherwise put a scroll bar beside every one-line subject (#1704).
                  "text-foreground break-words min-w-0 max-h-[35dvh] overflow-y-auto py-1 -my-1",
                  mvViewer ? "text-[1.375rem] leading-7 font-normal" : "text-lg lg:text-xl font-bold tracking-tight"
                )}>
                  {displayText(email.subject) || t('no_subject')}
                </h2>
                {headMenu.contextMenu.isOpen && (
                  <ReaderMoreMenu
                    asRow
                    menu={headMenu}
                    options={{ ...readerActionOptions, omit: savedFile ? new Set(SAVED_FILE_OMIT) : undefined }}
                    label={displayText(email.subject) || t('no_subject')}
                    mailboxes={mailboxes}
                    moveHeading={moveHeading}
                    selectedMailbox={selectedMailbox}
                    onMoveToMailbox={onMoveToMailbox}
                    onSetTag={onSetTag ? (tagId) => onSetTag(email.id, tagId) : undefined}
                  />
                )}
                {/* Mountain View: the folder the message sits in, as a chip on the subject line. */}
                {mvViewer && mvFolderName && (
                  <span className="self-center flex-shrink-0 rounded px-1.5 py-0.5 text-xs bg-muted text-muted-foreground" data-mv-folder-chip="">
                    {mvFolderName}
                  </span>
                )}
                {/* Star inline with subject (top toolbar mode). Mountain View
                    has it on the sender's line instead. */}
                {toolbarPosition !== 'below-subject' && !headerAboveSubject && !mvViewer && !savedFile && (
                  <IconButton
                    onClick={onToggleStar}
                    label={isStarred ? t('unstar') : t('star')}
                    title={isStarred ? t('tooltips.unstar') : t('tooltips.star')}
                    aria-pressed={!!isStarred}
                    data-testid="subject-star"
                    className="flex-shrink-0 -my-1"
                  >
                    <Star className={cn(
                      "w-4 h-4 lg:w-5 lg:h-5 transition-colors",
                      isStarred ? flagStarClass(flagColorOf(email.keywords)) : "text-muted-foreground/40"
                    )} />
                  </IconButton>
                )}
                {isImportant && (
                  <span className="px-1.5 lg:px-2 py-0.5 bg-warning/15 text-foreground rounded-full text-xs font-medium whitespace-nowrap flex-shrink-0 self-center">
                    {t('important')}
                  </span>
                )}
              </div>
              {verificationCode && (
                <div className="mt-1.5 flex">
                  <VerificationCodeChip code={verificationCode} className="py-1 text-sm" />
                </div>
              )}
              {/* Team mailboxes: who has the message, Assign and Done. */}
              {!isDraft && !isScheduled && <TeamAssigneeLine email={email} className="mt-1.5" />}
              {sortedTagIds.length > 0 && (
                <div ref={headerTagsRef} className="mt-1.5 flex flex-wrap items-center gap-1">
                  {sortedTagIds.map((tagId) => (
                    <TagBadge
                      key={tagId}
                      tagId={tagId}
                      variant={headerTagVariant}
                      scope={tagScope}
                      onRemove={onSetTag && email ? () => onSetTag(email.id, tagId) : undefined}
                    />
                  ))}
                </div>
              )}
            </div>
            {/* Mountain View: print and full screen at the end of the subject line. */}
            {mvViewer && (
              <div className="hidden desk:flex items-center flex-shrink-0 -me-2" data-mv-subject-actions="">
                {!devices.noPrint && (
                <button
                  type="button"
                  onClick={() => void handlePrintSubject()}
                  disabled={isLoading || mvConversationPending || preparingConversationPrint}
                  className="grid place-items-center w-10 h-10 rounded-full text-muted-foreground hover:bg-muted hover:text-foreground transition-colors disabled:opacity-50"
                  title={t(conversationToPrint ? 'print_all' : 'print')}
                  aria-label={t(conversationToPrint ? 'print_all' : 'print')}
                >
                  {preparingConversationPrint ? <Loader2 className="w-5 h-5 animate-spin" /> : <Printer className="w-5 h-5" />}
                </button>
                )}
                {onOpenInWindow && (
                  <button
                    type="button"
                    onClick={onOpenInWindow}
                    className="grid place-items-center w-10 h-10 rounded-full text-muted-foreground hover:bg-muted hover:text-foreground transition-colors"
                    title={tWindows('open_in_window')}
                    aria-label={tWindows('open_in_window')}
                    data-testid="viewer-open-in-window"
                  >
                    <ExternalLink className="w-5 h-5" />
                  </button>
                )}
                {onToggleFullscreen && (
                  <button
                    type="button"
                    onClick={onToggleFullscreen}
                    className="grid place-items-center w-10 h-10 rounded-full text-muted-foreground hover:bg-muted hover:text-foreground transition-colors"
                    title={isFullscreen ? t('exit_fullscreen') : t('fullscreen')}
                    aria-label={isFullscreen ? t('exit_fullscreen') : t('fullscreen')}
                  >
                    {isFullscreen ? <Minimize2 className="w-5 h-5" /> : <Maximize2 className="w-5 h-5" />}
                  </button>
                )}
              </div>
            )}
            {/* Date/time on the right of subject row - hidden on mobile, shown next to sender.
                Mountain View puts it on the sender's row instead. The size is
                in the details. */}
            <div className={cn("hidden flex-shrink-0 text-end", !mvViewer && !inConversation && !headerAboveSubject && "sm:block")}>
              <span className="text-xs lg:text-sm text-muted-foreground whitespace-nowrap">
                {formatDateTime(emailListDate(email), timeFormat, { weekday: 'short', year: 'numeric', month: 'short', day: 'numeric' })}
              </span>
            </div>
          </div>
        </div>
      </div>

      {/* === TOOLBAR (below-subject position) === */}
      {toolbarPosition === 'below-subject' && askInToolbar(
        <div className="bg-background border-b border-border">
          <div className="px-2 sm:px-4 lg:px-6 py-1 sm:py-1.5">
            <div ref={toolbarRef} data-plugin-list-avoid="" className="@container/reader-toolbar flex items-center justify-between gap-0.5 sm:gap-2">
              {renderReaderToolbarItems(toolbarProps, false)}
            </div>
          </div>
        </div>
      )}

      {/* Email Content Area. Mountain View reads the conversation on one plain
          sheet, so the reply buttons under the message sit on the page colour
          rather than on a tinted strip. */}
      <div ref={readerScrollRef} data-reader-scroll={sourceFills ? undefined : ""} className={cn("flex-1 overflow-auto overscroll-contain", mvViewer || mvMobileViewer ? "bg-background" : "bg-muted/30", isMobile && !isPaneScoped && !mvMobileViewer && "pb-[calc(3.25rem+env(safe-area-inset-bottom)/2)] sm:pb-0", readingCard && !sourceFills && "px-4")}>
      {/* The card takes its surface, border, corners and shadow from the
          theme. Inside it the page colour is the card colour, so the
          message's sections and the element hosting the mail body are
          painted in the card colour too: the colour a dark mail's canvas
          has to match. */}
      <div
        className={cn("min-h-full flex flex-col", sourceFills && "h-full", readingCard && !sourceFills && "min-h-0 max-w-(--reading-card-width) mx-auto my-4 overflow-clip rounded-xl border border-border bg-card shadow-sm [--color-background:var(--color-card)]")}
        // Mountain View indents the bodies under the sender's name (60px for
        // the open message, 80px for the others); the card makes room for it
        // so their lines still hold about 80 characters.
        style={readingCard ? { '--reading-card-width': mvViewer && reading.comfortableWidth ? `calc(${reading.cardWidth} + 4rem)` : reading.cardWidth } as CSSProperties : undefined}
        data-reading-card={readingCard && !sourceFills ? "" : undefined}
      >

      {/* Above the messages of the open conversation. */}
      {mvOpenIndex >= 0 && (
        <PluginSlot name="thread-summary" className="w-full" extraProps={threadSummaryProps} />
      )}
      {/* Team mailboxes: "3 notes · Mabel: …", once above the conversation or the message. */}
      <NotesSummaryLine />

      {/* Mountain View: the conversation's earlier messages, folded. */}
      {mvBefore.length > 0 && (
        <div className="bg-background" data-mv-conversation-before="">
          <MvConversationRun sourceFor={conversationSource} emails={mvBefore} onOpen={toggleMvExpanded} expandedIds={mvExpandedIds} renderExpanded={renderMvExpanded} timeFormat={timeFormat} compact={mvMobileViewer} shortDates={!mvViewer} collapseLongRun />
        </div>
      )}

      {/* Mountain View: the open message folded like the rest of the conversation. */}
      {mvOpenFolded && email ? (
        <div className={cn("bg-background", headerActions && "flex items-center border-t border-border pe-6 [&>button]:min-w-0 [&>button]:flex-1 [&>button]:border-t-0")} data-mv-open-folded="">
          <MvConversationCard email={email} blobSource={messageSource ?? undefined} onOpen={() => setMvOpenFolded(false)} timeFormat={timeFormat} compact={mvMobileViewer} shortDates={!mvViewer} showTags={false} />
          {/* Folded, the open message keeps its buttons: nothing else in the reader has them. */}
          {headerActions}
        </div>
      ) : mvAwaitingConversation ? (
        // The open message's own header, invisible and out of reach, gives
        // the placeholder the box the header will have; the pulse is drawn
        // over it with the header's paddings. The message itself waits:
        // the earlier messages come in above it.
        <div className="relative" data-mv-conversation-pending="">
          <div className="invisible" aria-hidden="true" inert>
            {senderHeaders}
          </div>
          <div
            className={cn("absolute inset-0 flex items-start animate-pulse bg-background", mvMobileViewer ? "px-4" : "px-4 desk:px-6")}
            style={{ paddingBlock: mvViewer ? '0.75rem 0.5rem' : 'var(--density-header-py)', gap: mvViewer ? '16px' : 'var(--density-item-gap)' }}
          >
            <div className="w-10 h-10 rounded-full bg-muted flex-shrink-0" />
            <div className="flex-1 space-y-2 pt-1">
              <div className="h-2.5 bg-muted rounded w-1/3" />
              <div className="h-2 bg-muted rounded w-2/3" />
            </div>
          </div>
        </div>
      ) : (<>
      {!headerAboveSubject && senderHeaders}

      {/* The body's banners and attachments step aside with it, and stay as they are. */}
      <div className={openSource ? "hidden" : "contents"}>
        <PluginSlot name="reader-below-subject" className="w-full bg-background" extraProps={pluginEmailProps} />

        {/* Expandable Details (shared across mobile/tablet/desktop) */}
        {showFullHeaders && (
          <MessageDetailsPanel
            email={email}
            timeFormat={timeFormat}
            currentUserEmail={currentUserEmail}
            onViewContact={viewContact}
            brandDomain={brandDomain}
            brandExact={!shouldBlockExternal}
            listHeaders={listHeaders}
            pluginEmailView={pluginEmailView}
            hasPluginSection={hasDetailsSlotOffers}
          />
        )}

        {/* === SECURITY WARNINGS: right under the header, before the
            attachments, so the warning is read before a file is opened: a
            sender the server's checks don't back, a message reported as
            phishing, and the plugins' banners (S/MIME and PGP verdicts). === */}
        {renderSenderCheckNotice(t, senderCheck)}

        {phishingMarked && <PhishingMarkBanner />}

        <PluginSlot name="email-banner" extraProps={pluginEmailProps} />
        {readerNoticesWanted && <PluginReaderNotices email={email} />}

        {/* === ATTACHMENTS: under the header and its security warnings,
            above the other notices (remote content, invitations, drafts)
            and the body, in every layout. Inline images stay in the body;
            a message with only those draws no strip. === */}
        {effectiveAttachments.length > 0 && !attachmentsBelow && (
          <div className={cn("bg-background border-b border-border px-4 lg:px-6 py-3", mvViewer && "lg:ps-[80px]")} data-reader-attachments-strip="">
            <ReaderAttachments {...readerAttachmentProps} />
          </div>
        )}

        {/* Scheduled Banner */}
        {isScheduled && (
          <ScheduledBanner
            email={email}
            timeFormat={timeFormat}
            canCancel={canCancelScheduled}
            onReschedule={() => setRescheduleOpen(true)}
            onCancelForEdit={onCancelScheduledForEdit}
            onCancelSend={onCancelScheduledSend}
          />
        )}

        {/* Draft Banner: a scheduled message has its own. */}
        {isDraft && !isScheduled && <DraftBanner />}

        {/* Mounted only for a message answered or forwarded: every other open costs nothing. */}
        {hasOwnResponse(email) && <OwnResponseBanner email={email} blobSource={blobSource} />}
        {licenseAttachment && (
          <LicenseActivationBanner
            key={emailKeyFor(email)}
            attachment={licenseAttachment}
            blobClient={blobClient}
            blobAccountId={blobAccountId}
            rememberAs={{ scope: loginScope, emailKey: emailKeyFor(email) }}
            className={mvViewer ? "lg:ps-[80px]" : undefined}
          />
        )}

        {/* Unified Notification Banner - External Content + Calendar Invitation + Read Receipt */}
        {((!plainView && !pluginBlocksExternal && hasBlockedContent && (remoteBlockedByOrg || !allowExternalContent)) ||
          (partlySigned && !isBodyLoading) ||
          hasCalendarInvitation ||
          (askForReadReceipt && shouldOfferReadReceipt) ||
          structuredCards.length > 0) && (
          <div className="border-b border-border bg-muted/30 isolate" data-notice-bar="" data-reader-notices="" data-plugin-list-avoid="">
            <div className="px-6 py-1.5">
              <div className="flex flex-col gap-3 isolate">
                {partlySigned && !isBodyLoading && <PartlySignedNotice onShowAll={partlySigned.showAll} />}

                {/* External Content Controls */}
                {/* externalBlocked: gone once trust applies (e.g. the
                    policy finished loading after the first paint). */}
                {/* A plugin's own banner says why it keeps external content off, and there's nothing to load. */}
                {!plainView && !pluginBlocksExternal && hasBlockedContent && decodedEmailContent.externalBlocked && (remoteBlockedByOrg || !allowExternalContent) && (
                  <RemoteContentNotice
                    blockedByOrg={remoteBlockedByOrg}
                    onLoad={externalContentPolicy === 'ask' || (trustHeldBack && !decodedBodyShown) ? loadExternalContent : undefined}
                    onTrustSender={canTrustSender ? () => {
                      const senderEmail = email.from?.[0]?.email;
                      if (senderEmail) {
                        if (trustedSendersAddressBook && client) {
                          addToTrustedSendersBook(client, senderEmail).catch(console.error);
                        } else {
                          addTrustedSender(senderEmail);
                        }
                        loadExternalContent();
                      }
                    } : undefined}
                    domain={senderDomain}
                    onTrustDomain={senderDomain ? () => {
                      addTrustedSender(`@${senderDomain}`);
                      loadExternalContent();
                    } : undefined}
                  />
                )}

                {/* Read-receipt (MDN) request banner — only in "ask" mode */}
                {askForReadReceipt && shouldOfferReadReceipt && readReceiptRequestedBy && (
                  <div className="py-1">
                    {/* The reader stays mounted from message to message: the
                        banner's sent/sending state belongs to this one. */}
                    <ReadReceiptBanner
                      key={emailKeyFor(email)}
                      requestedBy={readReceiptRequestedBy}
                      onSend={() => sendReadReceiptNow(false)}
                      onIgnore={ignoreReadReceipt}
                    />
                  </div>
                )}

                {/* Calendar Invitation Banner */}
                {hasCalendarInvitation && (
                  <div className="py-1">
                    <CalendarInvitationBanner email={email} onForward={onForward} />
                  </div>
                )}

                {/* Booking, parcel and order cards (structured mail) */}
                {structuredCards.length > 0 && (
                  <div className="py-1">
                    <StructuredMailCards
                      cards={structuredCards}
                      email={email}
                      // Product images load only when the body's remote content would.
                      allowRemoteImages={!shouldBlockExternal && !plainView}
                      calendarActions={(booking) => <BookingCalendarActions booking={booking} email={email} />}
                    />
                  </div>
                )}
              </div>
            </div>
          </div>
        )}

      </div>
      </>)}

        {openSource && messageSource && (
          <EmailSourceView email={email} source={messageSource} fill={sourceFills} onClose={closeSource} onExport={() => void handleExportEmail()} />
        )}
        <div className={cn("grow shrink-0 flex flex-col", sourceFills && "hidden")}>

          {/* Email Body. data-reader-body: a reply dock keeps some of it in view (compose-p3-7). */}
          <div ref={bodyWrapRef} data-reader-body="" data-reader-light={!isDark && resolvedTheme === 'dark' ? "" : undefined} className={cn(
            "email-content-wrapper overflow-x-auto relative",
            // Folded, the body stays mounted so unfolding does not reload it.
            (openBodyHidden || openSource) && "hidden",
            // Mountain View indents the body under the sender's name, as Gmail does.
            mvViewer && "lg:ps-[60px]",
            !isDark && resolvedTheme === 'dark' ? "bg-white email-content-light" : "bg-background",
            // Mail in the app's colours paints the card colour itself; painted
            // twice, a translucent card colour would show darker behind it.
            readingCard && reading.overrideStyles && effectiveEmailContent.isHtml && "bg-transparent",
            isDark && resolvedTheme !== 'dark' && "dark"
          )}>
            <ReadAloudBar state={readAloud.state} onPause={readAloud.pause} onResume={readAloud.resume} onStop={readAloud.stop} />
            <Watermark text={watermark} />
            {readingMaskOn && !isBodyLoading && (
              <ViewerReadingMask
                store={frameReadyStore}
                isHtml={effectiveEmailContent.isHtml}
                srcDoc={emailIframeSrcDoc}
                containerRef={bodyWrapRef}
                iframeRef={iframeRef}
                bandHeight={Math.round(14 * reading.textFactor * 1.7 * 3)}
              />
            )}
            {readerViewOpen && (
              <ReaderViewDialog
                isOpen
                onClose={() => setReaderViewOpen(false)}
                title={displayText(email?.subject) || t('no_subject')}
                description={frameSender ? (frameSender.name ? `${frameSender.name} <${frameSender.email}>` : frameSender.email) : undefined}
                html={readerViewHtml}
                lang={bodyLanguage}
              />
            )}
            {!isBodyLoading && plainView && hasHtmlBody && (
              <div className="flex flex-wrap items-center gap-x-2 px-6 pt-3 text-sm text-muted-foreground" data-testid="plain-view-note">
                <span>{t('shown_as_plain_text')}</span>
                <button type="button" className="text-primary underline underline-offset-2" onClick={() => setPlainViewOverride(false)}>
                  {t('show_formatted')}
                </button>
              </div>
            )}
            {isBodyLoading ? (
              <div
                className="space-y-3 px-6 py-4 animate-pulse"
                style={{ minHeight: `${lastBodyHeightRef.current}px` }}
              >
                <div className="h-2 bg-muted/15 rounded w-full"></div>
                <div className="h-2 bg-muted/15 rounded w-5/6"></div>
                <div className="h-2 bg-muted/15 rounded w-4/6"></div>
                <div className="h-2 bg-muted/15 rounded w-full"></div>
                <div className="h-2 bg-muted/15 rounded w-3/4"></div>
              </div>
            ) : effectiveEmailContent.isHtml ? (
              <EmailBodyFrame
                frameRef={iframeRef}
                srcDoc={emailIframeSrcDoc}
                title={frameTitle}
                emailId={email?.id}
                style={{ minHeight: '100px', colorScheme: emailColorScheme(recolorDark, emailHasNativeDarkMode) }}
                printable={!devices.noPrint}
                recolorDark={recolorDark}
                ownDarkStyles={emailHasNativeDarkMode}
                remoteContentAllowed={!effectiveEmailContent.externalBlocked}
                reading={reading}
                fit={fitBodyToWidth}
                downloadsOffRef={downloadsOffRef}
                selectionMenu={selectionMenu}
                onCidLink={openCidLink}
                cidParts={cidBlobParts}
                onSelection={onBodySelection}
                onMention={setBodyMention}
                onReady={onFrameReady}
                onHeight={onFrameHeight}
              />
            ) : (
              <PlainEmailBody
                plainBodyElRef={plainBodyElRef}
                plainBodyHtml={plainBodyHtml}
                bodyLanguage={bodyLanguage}
                emailId={email?.id}
                hasDetailSidebar={hasDetailSidebar}
                onBodySelection={onBodySelection}
                onElementContextMenu={selectionMenu.onElementContextMenu}
                style={{
                  ...(plainTextFont === 'mono' && { fontFamily: 'ui-monospace, "SF Mono", Consolas, monospace' }),
                  fontSize: reading.plainFontSize(14),
                  ...(reading.comfortableWidth && { maxWidth: plainReadingMeasure(plainTextFont === 'mono'), marginInline: 'auto' }),
                  lineHeight: '1.6',
                  wordBreak: 'break-word',
                  whiteSpace: 'pre-wrap',
                }}
                isBodyLoading={isBodyLoading}
                pluginEmailProps={pluginEmailProps}
                version={effectiveEmailContent.html}
              />
            )}
            {!isBodyLoading && effectiveEmailContent.isHtml && hasAboveQuoteOffers && (
              <ViewerReaderAboveQuote
                store={frameReadyStore}
                srcDoc={emailIframeSrcDoc}
                iframeRef={iframeRef}
                extraProps={pluginEmailProps}
                version={effectiveEmailContent.html}
              />
            )}
          </div>

          <PluginSlot name="email-footer" className={openBodyHidden ? "hidden" : undefined} extraProps={pluginFooterProps} />

          {/* Where the open message ends: a reply docked under it scrolls to here. */}
          <div data-open-message-end="" aria-hidden="true" />

          {/* Team notes written after the open message, before the next one. */}
          <NotesAfter emailId={email.id} />

          {/* Mountain View: the conversation's later messages, folded. Mountain
              View reads them on one plain sheet and the reading card on its
              card, and there they keep some air below an unfolded body. On the
              tinted pane of the default layout that air would show as a strip,
              so there they follow with their line, as the earlier messages lead
              to the open one. */}
          {mvAfter.length > 0 && (
            <div className={cn("border-b border-border bg-background", (mvViewer || mvMobileViewer || readingCard) && !openBodyHidden && "mt-4")} data-mv-conversation-after="">
              <MvConversationRun sourceFor={conversationSource} emails={mvAfter} onOpen={toggleMvExpanded} expandedIds={mvExpandedIds} renderExpanded={renderMvExpanded} timeFormat={timeFormat} compact={mvMobileViewer} shortDates={!mvViewer} />
            </div>
          )}

          {/* Team mailboxes: the note line at the conversation's newest end,
              where there is no reply box to sit above (with one, it is docked
              in the box). Outside a team mailbox it draws nothing (no
              TeamNotesContext), so it isn't mounted there. */}
          {!isDraft && !isScheduled && !!teamOfEmail && !quickReplyPlace && (
            <TeamNoteArea messages={teamMessages} />
          )}

          {/* Mountain View: a reply being written in place. */}
          {mvViewer && mvInlineComposer && (
            <div className="px-6 lg:ps-[80px] pt-6 pb-6" data-mv-inline-reply="" ref={(el) => el?.scrollIntoView({ block: 'nearest' })}>
              {mvInlineComposer}
            </div>
          )}

          {/* Mountain View: the reply already started, above Reply (#1937). */}
          {showReplyDraft && replyDraft && mvReplyRow && (
            <div data-testid="reply-draft">
              <ReplyDraftRow draft={replyDraft} />
            </div>
          )}

          {/* Mountain View: Reply / Reply all / Forward as buttons under the message. */}
          {Boolean(mvReplyRow && !mvAwaitingConversation && !(mvViewer && mvInlineComposer) && !isDraft && !isScheduled && !isBodyLoading) && (
            <ViewerMvReplyRow
              store={frameReadyStore}
              isHtml={effectiveEmailContent.isHtml}
              srcDoc={emailIframeSrcDoc}
              isMobile={isMobile}
              replies={barActions.replies}
            />
          )}

          {/* The reply already started on this message, as Gmail shows it. */}
          {showReplyDraft && replyDraft && !mvReplyRow && (
            <div ref={quickReplyBoxRef} data-quick-reply-box="" data-reply-started="" data-toast-avoid="bottom" data-testid="reply-draft">
              <ReplyDraftRow draft={replyDraft} />
            </div>
          )}

          {/* Quick Reply Section - hidden for drafts and while loading a new email */}
          {quickReplyPlace && (
            <ViewerQuickReplyBox
              store={frameReadyStore}
              isHtml={effectiveEmailContent.isHtml}
              srcDoc={emailIframeSrcDoc}
              bodyReady={!isBodyLoading}
              quickReply={quickReply}
              account={{
                name: activeAccount?.displayName || currentUserName || "You",
                email: activeAccount?.email || activeAccount?.username || currentUserEmail || "",
                color: activeAccount?.avatarColor,
              }}
              onOpenFullEditor={(text) => onReply?.(text)}
              showTeamNote={!isDraft && !isScheduled}
              teamMessages={teamMessages}
            />
          )}
        </div>
      </div>
      </div>

      {/* The same attachments as a bar at the foot of the pane. */}
      {attachmentsBelow && effectiveAttachments.length > 0 && !mvOpenFolded && !mvAwaitingConversation && !openSource && (
        <ReaderAttachments {...readerAttachmentProps} bar />
      )}

      {/* Mounted only while open: the reader renders on every message it opens. */}
      {isScheduled && rescheduleOpen && (
        <ScheduleSendDialog
          isOpen={rescheduleOpen}
          onClose={() => setRescheduleOpen(false)}
          title={t('reschedule_send')}
          supported={!!client?.hasDelayedSend(email?.scheduledAccountId)}
          maxDelayedSend={client?.getMaxDelayedSend(email?.scheduledAccountId) ?? 0}
          findMaxDelayedSend={client ? () => client.findMaxDelayedSend(email?.scheduledAccountId) : undefined}
          initialDate={email?.scheduledSendAt ? new Date(email.scheduledSendAt) : undefined}
          onSchedule={(delayedUntil) => {
            setRescheduleOpen(false);
            void rescheduleScheduled(delayedUntil);
          }}
        />
      )}

      <RenameAttachmentDialog
        isOpen={renameTarget !== null}
        name={renameTarget ? getAttachmentDisplayName(renameTarget.name, renameTarget.type) : ''}
        onClose={() => setRenameTarget(null)}
        onRename={(name) => { if (renameTarget) renameAttachment(renameTarget, name); }}
      />
      {canSaveToFiles && client && saveToFilesTarget && (
        <SaveToFilesDialog attachment={saveToFilesTarget} client={client} blobAccountId={blobAccountId} onClose={() => setSaveToFilesTarget(null)} />
      )}

      {isMobile && !mvMobileViewer && !replyDocked && renderReaderPhoneBar({ barActions, isDraft, isPaneScoped, bottomBarRef })}
    </div>

    <ReaderSelectionMenu menu={selectionMenu} />
    </>
    {sidePanel}
    <>
    {bodyMention && (
      <RecipientCardPopover
        anchor={bodyMention.anchor}
        email={bodyMention.email}
        name={[...(email?.from || []), ...(email?.to || []), ...(email?.cc || []), ...(email?.replyTo || [])]
          .find((r) => r.email.toLowerCase() === bodyMention.email.toLowerCase())?.name || undefined}
        onViewContact={viewContact}
        onClose={() => setBodyMention(null)}
      />
    )}

    {/* Contact Detail Sidebar - desktop only */}
    {contactSidebarEmail && contactsEnabled && !isMobileDevice && (
      <ContactSidebarPanel
        email={contactSidebarEmail}
        contact={sidebarContact}
        senderName={(() => {
          const allRecipients = [...(email?.from || []), ...(email?.to || []), ...(email?.cc || []), ...(email?.bcc || []), ...(email?.replyTo || [])];
          return allRecipients.find(r => r.email.toLowerCase() === contactSidebarEmail.toLowerCase())?.name;
        })()}
        onClose={() => setContactSidebarEmail(null)}
        onEditContact={sidebarContact ? () => {
          router.push(buildContactsPath({ contactId: sidebarContact.id, editing: true }));
          setContactSidebarEmail(null);
        } : undefined}
        onAddToContacts={(addr, name) => {
          void addAddressToContacts(addr, name).then((created) => { if (created) toast.success(t('contact_added')); });
        }}
      />
    )}

    {inAppPreview}
    </>
    </div>
    </div>
    </ConversationFolderContext.Provider>
    </TeamNotesProvider>
    </SourceViewContext.Provider>
  );
}

type FrameReadyStore = {
  subscribe: (cb: () => void) => () => void;
  getSnapshot: () => string | null;
  setReady: (srcDoc: string) => void;
};

function useIframeReady(store: FrameReadyStore, isHtml: boolean, srcDoc: string): boolean {
  const [readyFor, setReadyFor] = useState<string | null>(() => store.getSnapshot());
  const readyForRef = useRef(readyFor);
  readyForRef.current = readyFor;
  useEffect(() => {
    const sync = () => setReadyFor(store.getSnapshot());
    const unsub = store.subscribe(sync);
    if (store.getSnapshot() !== readyForRef.current) queueMicrotask(sync);
    return unsub;
  }, [store]);
  return !isHtml || (readyFor !== null && readyFor === srcDoc);
}

function ViewerReadingMask({ store, isHtml, srcDoc, containerRef, iframeRef, bandHeight }: {
  store: FrameReadyStore;
  isHtml: boolean;
  srcDoc: string;
  containerRef: React.RefObject<HTMLDivElement | null>;
  iframeRef: React.RefObject<HTMLIFrameElement | null>;
  bandHeight: number;
}) {
  const ready = useIframeReady(store, isHtml, srcDoc);
  return <ReadingMask containerRef={containerRef} frame={isHtml && ready ? iframeRef.current : null} bandHeight={bandHeight} />;
}

// Mounted only while a plugin offers reader-above-quote (the viewer already
// knows: hasAboveQuoteOffers), so it costs no render on every viewer render.
function ViewerReaderAboveQuote({ store, srcDoc, iframeRef, extraProps, version }: {
  store: FrameReadyStore;
  srcDoc: string;
  iframeRef: React.RefObject<HTMLIFrameElement | null>;
  extraProps: Record<string, unknown>;
  version: string;
}) {
  const ready = useIframeReady(store, true, srcDoc);
  return (
    <ReaderAboveQuoteSlot
      root={ready ? iframeRef.current?.contentDocument?.body ?? null : null}
      frame={iframeRef.current}
      extraProps={extraProps}
      version={version}
    />
  );
}

function ViewerMvReplyRow({ store, isHtml, srcDoc, isMobile, replies }: {
  store: FrameReadyStore;
  isHtml: boolean;
  srcDoc: string;
  isMobile: boolean;
  replies: ReaderBarAction[];
}) {
  const ready = useIframeReady(store, isHtml, srcDoc);
  if (!ready) return null;
  return (
    <div
      className={cn("pb-6 pt-2", isMobile ? "grid grid-cols-3 gap-2 px-4" : "flex flex-wrap items-center gap-3 px-6 lg:ps-[80px] pt-6")}
      data-mv-reply-row=""
    >
      {replies.filter(({ key }) => key !== 'extra:team_note').map(({ key, icon: Icon, label, run }) => (
        <Button key={key} variant="outline" size="sm" className={cn("rounded-full gap-2", isMobile ? "min-w-0 px-2 text-xs" : "px-5")} onClick={run}>
          <Icon className="w-4 h-4" />
          {label}
        </Button>
      ))}
    </div>
  );
}

// The box is there from the first render; until the body is ready its reply
// row keeps its space but is held back (QuickReplyBox `held`). The team note
// line above it stays usable.
function ViewerQuickReplyBox({ store, isHtml, srcDoc, bodyReady, quickReply, account, onOpenFullEditor, showTeamNote, teamMessages }: {
  store: FrameReadyStore;
  isHtml: boolean;
  srcDoc: string;
  bodyReady: boolean;
  quickReply: ComponentProps<typeof QuickReplyBox>['quickReply'];
  account: ComponentProps<typeof QuickReplyBox>['account'];
  onOpenFullEditor: (text: string) => void;
  showTeamNote: boolean;
  teamMessages: ComponentProps<typeof TeamNoteArea>['messages'];
}) {
  const ready = useIframeReady(store, isHtml, srcDoc) && bodyReady;
  return (
    <div className="contents" data-quick-reply-waiting={ready ? undefined : ""}>
      <QuickReplyBox
        held={!ready}
        quickReply={quickReply}
        account={account}
        onOpenFullEditor={onOpenFullEditor}
        above={showTeamNote ? <TeamNoteArea messages={teamMessages} docked /> : null}
      />
    </div>
  );
}

function PlainReaderAboveQuote({ bodyRef, extraProps, version }: {
  bodyRef: React.RefObject<HTMLDivElement | null>;
  extraProps: Record<string, unknown>;
  version: string;
}) {
  const [root, setRoot] = useState<HTMLDivElement | null>(null);
  const rootRef = useRef<HTMLDivElement | null>(root);
  rootRef.current = root;
  useEffect(() => {
    const el = bodyRef.current;
    if (el !== rootRef.current) queueMicrotask(() => setRoot((prev) => (prev === el ? prev : el)));
  }, [bodyRef, version]);
  return <ReaderAboveQuoteSlot root={root} frame={null} extraProps={extraProps} version={version} />;
}

function PlainEmailBody({
  plainBodyElRef,
  plainBodyHtml,
  bodyLanguage,
  emailId,
  hasDetailSidebar,
  onBodySelection,
  onElementContextMenu,
  style,
  isBodyLoading,
  pluginEmailProps,
  version,
}: {
  plainBodyElRef: React.RefObject<HTMLDivElement | null>;
  plainBodyHtml: { __html: string };
  bodyLanguage: string | null | undefined;
  emailId: string | undefined;
  hasDetailSidebar: boolean;
  onBodySelection: (text: string) => void;
  onElementContextMenu: (e: React.MouseEvent, id?: string) => void;
  style: CSSProperties;
  isBodyLoading: boolean;
  pluginEmailProps: Record<string, unknown>;
  version: string;
}) {
  const localRef = useRef<HTMLDivElement | null>(null);
  const attachRef = useCallback((el: HTMLDivElement | null) => {
    localRef.current = el;
    plainBodyElRef.current = el;
  }, [plainBodyElRef]);
  useGatedPageLinks(localRef, plainBodyHtml, emailId);
  useEffect(() => {
    const el = localRef.current;
    if (!el || !hasDetailSidebar) return;
    return watchElementSelection(el, { emailId, onSelection: onBodySelection });
  }, [hasDetailSidebar, emailId, onBodySelection]);
  const aboveQuoteOffered = usePluginSlotOffers("reader-above-quote").length > 0;
  return (
    <>
      <div
        ref={attachRef}
        data-reader-plain=""
        className="email-content-text text-foreground"
        dir="auto"
        lang={bodyLanguage ?? undefined}
        data-plugin-source="email-body"
        data-email-id={emailId}
        onContextMenu={(e) => onElementContextMenu(e, emailId)}
        // A plain-text body renders in the page, not the iframe: its
        // links go through the link check here.
        onClick={(e) => gateAppLinkClick(e, { emailId })}
        onAuxClick={(e) => gateLinkClick(e, { emailId })}
        dangerouslySetInnerHTML={plainBodyHtml}
        style={style}
      />
      {aboveQuoteOffered && !isBodyLoading && (
        <PlainReaderAboveQuote bodyRef={localRef} extraProps={pluginEmailProps} version={version} />
      )}
    </>
  );
}
