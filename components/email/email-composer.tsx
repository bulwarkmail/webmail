"use client";

import React, { useState, useEffect, useLayoutEffect, useRef, useCallback, useMemo } from "react";
import { useCloseBesideControls } from "@/hooks/use-close-beside-controls";
import { useMvComposeWindow } from "@/components/email/mv-compose-context";
import { useLocale, useTranslations } from "next-intl";
import { isServerOutage } from "@/lib/jmap/offline-hooks";
import { Button, TOUCH_HIT_AREA } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Dialog } from "@/components/ui/dialog";
import { IconButton } from "@/components/ui/icon-button";
import { useDiscardChanges } from "@/components/settings/use-discard-changes";
import { useConfirmDialog } from "@/hooks/use-confirm-dialog";
import { useComposingSurface } from "@/hooks/use-composing-surface";
import { Input } from "@/components/ui/input";
import {
  X,
  Paperclip,
  Send,
  Save,
  Check,
  Loader2,
  AlertCircle,
  CalendarClock,
  ChevronDown,
  Search,
  Users, UsersGroup,
  SlidersHorizontal,
  LayoutTemplate,
  Upload,
  Type,
  Minus,
  Maximize2,
  Minimize2,
  Trash2,
  ExternalLink,
  ReplyAll,
  Reply,
  Forward,
  
  Lock,
  CloudOff,
  Pencil,
  Eye,
  ArrowLeftRight,
  UserPlus,
  Tag, WindowMinimize, CursorText, Folder, Signature,
} from "@/components/icons";
import { useRouter } from "@/i18n/navigation";
import { TagPicker } from "./tag-picker";
import { KEYWORD_PREFIX, getEmailTagIds } from "@/lib/thread-utils";
import { tagScopeOf } from "@/hooks/use-account-tags";
import { ComposerPluginFormatButtons, useFormatToolbarActions } from "@/components/email/composer-toolbar-menu";
import { ComposerPluginMenuItems, ComposerPluginToolbarButtons, ComposerToolbarButton, ComposerToolbarMenu, ComposerToolbarMenuItem, ComposerToolbarMenuCheckItem } from "@/components/email/composer-toolbar-menu";
import { ComposerHeaderPluginActions } from "@/components/email/composer-header-plugin-actions";
import { ComposerToolbarMenuRadioItem } from "@/components/email/composer-toolbar-menu";
import { ComposerFileInMenu } from "@/components/email/composer-file-in-menu";
import { ComposerBarCompactContext, ComposerBarLabelsFitContext, barLabelClasses, useBarLabelsFit } from "@/components/email/composer-bar-labels";
import { ReplyTypeMenu, type ReplyKind } from "@/components/email/reply-type-menu";
import type { MessagePriority } from "@/lib/message-priority";
import { registerComposer } from "@/lib/plugin-sandbox/composer-registry";
import { MAX_PLUGIN_FETCH_BYTES } from "@/lib/plugin-sandbox/host-api-input";
import { plainOwnRange, readOwnContent, readSelection as readEditorSelection, replaceOwnContent, replaceSelection as replaceEditorSelection, replaceInputText, replaceTextareaRange, textToEditorHtml, type OwnTextOptions } from "@/lib/plugin-sandbox/composer-edit";
import { actionsFor, runAction } from "@/lib/plugin-sandbox/actions";
import { matchesCombo } from "@/lib/plugin-sandbox/shortcuts";
import { cn, formatFileSize, formatDateTime, generateUUID } from "@/lib/utils";
import { forwardRecipientLines } from "@/lib/quote-header";
import { ScheduleSendDialog } from "./schedule-send-dialog";
import { SendWarningsDialog, type SendWarning } from "./send-warnings-dialog";
import { QuickSaveTemplateDialog } from "@/components/templates/quick-save-template-dialog";
import { debug } from "@/lib/debug";
import { toast } from "@/stores/toast-store";
import { useContextMenu, isContextMenuKey } from "@/hooks/use-context-menu";
import { ContextMenu, ContextMenuItem, ContextMenuSeparator } from "@/components/ui/context-menu";
import { formatShortcutCombo } from "@/lib/shortcut-keys";
import { sanitizeSignatureHtml, sanitizeSignatureHtmlForDisplay, sanitizeEmailHtml, escapeHtml, sanitizePluginBodyHtml } from "@/lib/email-sanitization";
import { buildReplySubject, buildForwardSubject } from "@/lib/subject-prefix";
import { isFilePreviewable } from "@/lib/file-preview";
import { saveBlobAs } from "@/lib/download-guard";
import { isEditableEventTarget } from "@/lib/keyboard";
import { isSingleKeyShortcutOff } from "@/lib/single-key-shortcuts";
import { markForwardHeader, markReplyQuoteHeader, userTextEnd } from "@/components/email/reply-quote-collapse";
import { attachmentIcon } from "@/components/email/attachment-chips";
import { attachmentsForDisplay } from "@/lib/compose/attachment-order";
import { RenameAttachmentDialog } from "@/components/email/rename-attachment-dialog";
import { discardWithUndo, openKeptDraft, showDraftSavedToast } from "@/lib/compose/draft-close-toast";
import { buildQuotedHtmlBlock, serializeEditorContent } from "@/components/email/quoted-html";
import { containsEmbeddedSignature } from "@/components/email/signature-markers";
import {
  buildEmbeddedSignatureHtml,
  htmlComposeBodyToPlainText,
  insertEmbeddedSignature,
  insertPlainTextSignature,
  plainComposeBodyHasSignature,
  plainComposeBodyToHtml,
  replaceEmbeddedSignature,
  replacePlainTextSignature,
  replacePlainTextSignatureAboveQuote,
} from "@/components/email/compose-format";
import { emailHooks, contactHooks, isExternalAttachmentResult } from "@/lib/plugin-hooks";
import { onUploadProgress } from "@/lib/upload-progress";
import type { AlmostSavedDraft, OutgoingEmail, PluginAttachmentUpload, RecipientSuggestion } from "@/lib/plugin-types";
import { useAuthStore } from "@/stores/auth-store";
import { useIdentityStore } from "@/stores/identity-store";
import { useProMultiAccountIdentities, stripCrossAccountIdentityPrefix } from "@/hooks/use-pro-multi-account-identities";
import { useAccountStore } from "@/stores/account-store";
import { useSettingsStore } from "@/stores/settings-store";
import { useCvdColor } from "@/hooks/use-cvd-color";
import { useThemeStore } from "@/stores/theme-store";
import { ComposerPanelButton, ComposerPanelHead, ComposerPanelToggle, ComposerPluginSidebar, isPanelOpen, useComposerSidebars } from "./composer-plugin-sidebars";
import { dragKindFromTypes } from "@/components/pro/pro-shell-drop";
import { attachmentDragPayloadFromDataTransfer, hasAttachmentDrag } from "@/lib/attachment-drag-payload";
import { useIsPaneScoped } from "@/hooks/use-pane-context";
import { ComposerSelectionMenu, useComposerSelectionMenu } from "./composer-selection-menu";
import { PluginSlot } from "@/components/plugins/plugin-slot";
import { usePluginSlotOffers } from "@/hooks/use-plugin-slot-offers";
import { usePluginActions } from "@/components/plugins/plugin-actions";
import { Avatar } from "@/components/ui/avatar";
import { FilePreviewModal } from "@/components/files/file-preview-modal";
import { FilePickerDialog } from "@/components/files/file-picker-dialog";
import { DirectoryPickerDialog } from "@/components/contacts/directory-picker-dialog";
import type { DirectoryEntry } from "@/stores/contact-store";
import type { IJMAPClient } from "@/lib/jmap/client-interface";
import { isStandInId } from "@/lib/jmap/stand-in-ids";
import { noteDraftReplacedElsewhere } from "@/lib/offline/queue";
import { offlineActive, offlineAllowed } from "@/lib/offline/offline-mode";
import { useBrowserOnline } from "@/hooks/use-browser-online";
import { appPath, buildSettingsPath } from "@/lib/deep-links";
import type { FileNode, Identity, Mailbox } from "@/lib/jmap/types";
import { replyAccountMismatch, resolveComposerFrom } from "@/lib/composer-identity";
import { accountRowText } from "@/lib/account-utils";
import { useContactStore } from "@/stores/contact-store";
import { renderTemplateWithPlugins, notifyTemplateApplied } from "@/stores/template-store";
import { useTemplateSources } from "@/hooks/use-template-sources";
import { personalTemplatesFor } from "@/lib/templates/personal-templates";
import { notifyIdentitySelected } from "@/stores/identity-store";
import { usePluginSignature } from "@/hooks/use-plugin-signature";
import { useOrgSignature, useOrgSignatureIdentity } from "@/hooks/use-org-signature";
import { remoteContentBlockedByOrg, remoteContentHeldBack } from "@/hooks/use-third-party-mode";
import { OrgDisclaimerPreview } from "@/components/email/org-disclaimer-preview";
// Registers the organisation signature check and the disclaimer on the send path.
import "@/lib/org/outgoing";
import { SubAddressHelper } from "@/components/identity/sub-address-helper";
import { generateSubAddress } from "@/lib/sub-addressing";
import { substitutePlaceholders, spliceTemplateAboveSignature, composeBodyHasUserContent, embedTemplateImages } from "@/lib/template-utils";
import { findUnfilledPlaceholders, stripEmbeddedSignatureHtml } from "@/lib/placeholder-check";
import enMessages from "@/locales/en/common.json";
import { TemplatePicker } from "@/components/templates/template-picker";
import { TemplateForm } from "@/components/templates/template-form";
import type { EmailTemplate } from "@/lib/template-types";
import { appendPlainTextSignature, getPlainTextSignature, plainTextBodyHasSignature, plainTextBodyWithoutSignature } from "@/lib/signature-utils";
import { wantsSignatureSeparator } from "@/lib/signature-delimiter";
import { finalizeOutgoing, runPreSendChecks, type OutgoingContext } from "@/lib/outgoing/send-pipeline";
import { classifyOutgoing, isLabelRequiredError, labelMissing, labelsPolicyFor, resolveLabel, type OriginalMessage } from "@/lib/outgoing/classification";
import { beginLabelTakeover, endLabelTakeover, encryptedSubmissionCompleted, rejectedEncryption } from "@/lib/outgoing/classification-raw";
import { undoDelayUntil } from "@/lib/outgoing/undo-delay";
import { beginComposeTakeover, endComposeTakeover } from "@/lib/outgoing/compose-takeover";
import { cleanOutgoingKeywords } from "@/lib/outgoing/outgoing-keywords";
import { recipientsChanged, runPluginSendCheck, sendGuardMessageKey } from "@/lib/outgoing/plugin-send-check";
import { externalRecipientsFor, inspectAttachments, sniffFile } from "@/lib/outgoing/send-check-payload";
import { whenPolicySettled } from "@/stores/policy-store";
import { ClassificationLabelPicker, type ClassificationPickerHandle } from "./classification-label-picker";
import { useComposerClassification } from "./use-composer-classification";
import { ComposerMailTips } from "./composer-mailtips";
import { checkProtection } from "@/lib/outgoing/data-protection";
import { findComposeIdentityId, findDraftIdentityId, findReplyIdentityId, resolveReplyFrom } from "@/lib/reply-identity";
import { isReplyOnlyIdentity } from "@/lib/reply-only-identities";
import { askReplyIdentity, hasReplyIdentityPlugins } from "@/lib/plugin-reply-identity";
import { buildReplyRecipients, isSelfSent, ownReplyAddresses } from "@/lib/reply-recipients";
import { computeReplyThreadingHeaders, type ReplyThreadingHeaders } from "@/lib/email-threading";
import { sendFailureMessage } from "@/lib/send-failure-message";
import { RecipientsRejectedError, RequestTimeoutError, ScheduleTooLateError, SendUnconfirmedError, SubmissionQuotaError, formatRejectedRecipients } from "@/lib/jmap/client";
import {
  rewriteCidImagesForEditor,
  replaceInlineImagePlaceholders,
  collectInlineImageCids,
  inlineImageDataUrl,
  formatRecipient,
  parseRecipient,
  parseRecipientList,
  formatRecipientList,
  expandRecipients,
  splitPastedRecipients,
  invalidRecipientAddresses,
  defaultSuggestionIndex,
  waitForPendingUploads,
  extractUserAuthoredText,
  type Recipient,
  enrichChipsWithColorsAndIcons,
  ICON_MAP,
  plainTextToComposerBody,
} from "@/lib/email-composer-utils";
import type { ComposePrefill } from "@/lib/plugin-compose-gate";
import { composerContextMode, composerMounted, composerUnmounted, deliverLinkParams, draftSaved } from "@/lib/plugin-composer-hooks";
import { whenPluginsStarted } from "@/stores/plugin-store";
import { isValidEmail } from "@/lib/validation";
import { composeTextStyle, composeTextStyleCss } from "@/components/email/font-size";
import { buildMentionCandidates, type MentionCandidate } from "@/lib/recipient-mentions";
import { describeRecipientChanges, recipientDisplayName, type RecipientChange, type RecipientFields } from "@/lib/recipient-announcements";
import { announce as announceStatus } from "@/lib/announce";
import { isReportPart, normalizeCid } from "@/lib/attachment-visibility";
import { unnamedAttachmentName } from "@/lib/attachment-name";
import { RichTextEditor } from "@/components/email/rich-text-editor";
import { useProofreading } from "@/components/email/proofreading/use-proofreading";
import { IssuePopup } from "@/components/email/proofreading/issue-popup";
import { ProofreadingStatus } from "@/components/email/proofreading/proofreading-status";
import { ProofreadingNotice } from "@/components/email/proofreading/proofreading-notice";
import { issueRect } from "@/components/email/proofreading/text-check-extension";
import { isRecipientMentionActive } from "@/components/email/recipient-mention";
import type { Editor } from "@tiptap/react";
import { htmlToPlainText as htmlToPlainTextShared } from "@/lib/html-to-text";
import { fileStorage } from "@/lib/plugin-storage";
import { usePolicyStore } from "@/stores/policy-store";
import { isAppLockedNow } from "@/lib/app-lock/state";
import { registerComposeFlush, registerComposeSnapshot } from "@/lib/compose-flush-registry";
import { getDesktopBridge, isDesktopApp } from "@/lib/desktop/bridge";
import { askInWindow } from "@/lib/desktop/dialog-window";
import { readRecentFile, RECENT_FILE_MAX_BYTES, useRecentFilesOffered } from "@/lib/desktop/recent-files";
import type { DesktopRecentFile } from "@/lib/desktop/types";
import { RecentFilesMenuSection } from "@/components/email/recent-files-menu-section";
import { useDesktopCommands } from "@/lib/desktop/commands";
import { noteComposerLanguage } from "@/lib/desktop/languages";
import { noteOpenDraft } from "@/lib/desktop/window-restore";
import type { RescuedDraft } from "@/lib/popout/channel";
import { toUnicodeEmail } from "@/lib/idn";
import { setComposerFileTarget } from "@/lib/desktop/window-files";
import { useComposerEdits } from "@/hooks/use-composer-edits";
import { useUploadRateLimitText } from "@/hooks/use-upload-rate-limit-text";

// A Pro tab, message or folder dragged across a composer tab is on its way to
// the pane or the split edge: those drags belong to the shell. There is no shell
// outside Pro, and the composer stops them like any other drag: a message row
// carries its subject as text, which To and Subject would take.
function useIsShellDrag() {
  const isPaneScoped = useIsPaneScoped();
  return useCallback((e: React.DragEvent) => isPaneScoped && dragKindFromTypes(e.dataTransfer.types) !== null, [isPaneScoped]);
}

/**
 * Derives the text/plain alternative from the composer's HTML body, preserving
 * line structure from block elements and <br> tags. Paragraph spacing is on so
 * <p> blocks are separated by a blank line, matching their visual rendering (#421).
 * Quotes get "> " and list items their markers, like any plain-text mail.
 */
/** How often an automatic sign-out looks whether a send in flight has finished. */
const SEND_WAIT_POLL_MS = 100;

function htmlToPlainText(html: string, imageAlt?: (alt: string) => string): string {
  return htmlToPlainTextShared(html, { paragraphSpacing: true, mailMarkup: true, imageAlt });
}

/**
 * Build a floating drag image showing the recipient's address, mirroring the
 * email-list drag preview so dragging a chip feels consistent. The element is
 * positioned off-screen; the browser snapshots it for the drag cursor.
 */
function createChipDragPreview(label: string): HTMLElement {
  const preview = document.createElement("div");
  preview.className = "drag-preview";
  preview.style.cssText = `
    position: fixed;
    top: -9999px;
    left: 0;
    padding: 4px 12px;
    background-color: var(--color-primary, #3b82f6);
    color: var(--color-primary-foreground, #ffffff);
    border-radius: 8px;
    box-shadow: 0 4px 12px rgba(0, 0, 0, 0.15);
    font-size: 13px;
    font-weight: 500;
    z-index: 9999;
    white-space: nowrap;
    pointer-events: none;
  `;
  preview.textContent = label;
  document.body.appendChild(preview);
  return preview;
}

// An autocomplete entry: a person, or a contact group (empty email) that
// inserts as a single chip and expands into its members on send.
type SuggestionItem = { name: string; email: string; group?: { id: string; memberCount: number } };

/** The From list's entries that aren't identities. */
const FROM_SUB_ADDRESS = '__sub_address';
const FROM_EDIT_SENDER = '__edit_sender';

// Which `initialFiles` arrays are attached: a remount gets the same array.
const attachedInitialFiles = new WeakSet<File[]>();

export interface ComposerDraftData {
  /**
   * Handed in from outside (a share, the desktop app) and not touched yet.
   * It is only where the composer starts: no draft on the server until the
   * user's first real edit.
   */
  unedited?: boolean;
  to: string;
  cc: string;
  bcc: string;
  subject: string;
  body: string;
  showCc: boolean;
  showBcc: boolean;
  selectedIdentityId: string | null;
  subAddressTag: string;
  mode: 'compose' | 'reply' | 'replyAll' | 'forward';
  /**
   * What a re-opened draft is, for its title: it re-opens in "compose" mode
   * (see inReplyTo below), and was titled "New message" even when it was a
   * reply (compose-p3-6). Absent, In-Reply-To makes it a reply.
   */
  kind?: 'reply' | 'replyAll' | 'forward';
  replyTo?: EmailComposerProps['replyTo'];
  draftId: string | null;
  /**
   * JMAP account `draftId` lives in, when it is not the composing login's
   * own: a group identity's drafts are saved in the group's Drafts (#1090),
   * and a send undone, or a scheduled send cancelled for editing, puts the
   * message back in the account it was sent from. Saving, sending and
   * discarding must remove it there - email ids repeat across accounts.
   */
  draftAccountId?: string;
  /**
   * The connected account (login) `draftId` was saved through or opened
   * from; absent, the composing one. Email and account ids repeat across
   * servers - the same user on two servers is account `e` on both - so the
   * old version is removed through that login only. Every save records the
   * login it went through.
   */
  draftLocalAccountId?: string;
  /**
   * Server-side attachments of a re-opened draft (blobId references, no local
   * File). Without these the composer starts with zero attachments and the
   * next save/send rebuilds the draft without them - silent data loss (#849).
   */
  attachments?: Array<{ blobId: string; name?: string; type?: string; size: number; cid?: string; disposition?: string; sourceAccountId?: string; sourceJmapAccountId?: string; editBlocked?: boolean }>;
  /** The send options picked so far; absent, the defaults. Carried to another window. */
  requestReadReceipt?: boolean;
  requestDsn?: boolean;
  requireTls?: boolean;
  /** "File in folder": the folder (an id from `fileTargets`) the reply and its original go to once sent. */
  fileInMailboxId?: string;
  /** When set, overrides the header From: and the envelope MAIL FROM, where the server allows it. */
  fromOverrideEmail?: string;
  fromOverrideName?: string;
  fromOverrideEnabled?: boolean;
  /**
   * Format the body is in. Absent, the "plain text only" setting decides -
   * set for a stashed compose or a re-opened draft so it comes back in the
   * format it was written in (#1022).
   */
  plainTextMode?: boolean;
  /**
   * Threading headers of a re-opened reply draft (RFC 5322 In-Reply-To /
   * References). A draft re-opens in "compose" mode, where nothing else
   * rebuilds them, so they ride along or the reply drops out of its thread.
   */
  inReplyTo?: string[];
  references?: string[];
  /** Priority of a re-opened draft, read back from its headers (#970). */
  priority?: MessagePriority;
  /**
   * The `x-<plugin id>-<name>` parameters of the link this message came
   * from (lib/plugin-link-params.ts): each plugin hears its own once the
   * composer is open. Not carried on to another window.
   */
  linkParams?: Record<string, string>;
  /**
   * Classification label of a re-opened draft (X-Bulwark-Label): an id,
   * null for "no label", absent when the draft says nothing.
   */
  classification?: string | null;
  /** Tags applied to the message (tag IDs). */
  tags?: string[];
  /**
   * Handed to the host when the composer went away with edits the server may
   * not have: the composer opened again with it counts them as unsaved, so
   * an automatic sign-out saves them (lib/compose-flush-registry.ts).
   */
  unsaved?: boolean;
}

/** The window a draft moves to; see EmailComposerProps.popOut. */
export interface ComposerPopOut {
  /** True once the composer is on screen there. Until then this one keeps the text. */
  handOver(data: ComposerDraftData): Promise<boolean>;
  cancel(): void;
  /** What to say when handOver answered false, if not that the new window was late. */
  notShownMessage?: () => string;
}

interface EmailComposerProps {
  /**
   * Submits the message. Resolves `false` when the host sent nothing (it has
   * no connection): a draft version that only goes once the message is out
   * stays then.
   */
  onSend?: (data: {
    to: string[];
    cc: string[];
    bcc: string[];
    subject: string;
    body: string;
    htmlBody?: string;
    draftId?: string;
    /** Account `draftId` lives in, when not the own one (see ComposerDraftData). */
    draftAccountId?: string;
    fromEmail?: string;
    fromName?: string;
    identityId?: string;
    envelopeMailFrom?: string;
    /** Local account ID owning the selected identity. Set when the user
     *  picked an identity from a non-active account in the Pro multi-
     *  account dropdown; parents should send through that account's
     *  client instead of the currently-active one. */
    localAccountId?: string;
    attachments?: Array<{ blobId: string; name: string; type: string; size: number; disposition?: 'attachment' | 'inline'; cid?: string }>;
    inReplyTo?: string[];
    references?: string[];
    delayedUntil?: string;
    requestReadReceipt?: boolean;
    /** Ask for SMTP delivery status notifications (RFC 3461). */
    requestDsn?: boolean;
    /** Refuse delivery over an unencrypted hop (RFC 8689 REQUIRETLS). */
    requireTls?: boolean;
    /** Importance / X-Priority; absent for normal (#970). */
    priority?: MessagePriority;
    /** Extra headers plugins added in onTransformOutgoingEmail. */
    headers?: Record<string, string>;
    /** The classification label's headers (lib/outgoing/classification.ts), written after `headers`. */
    labelHeaders?: Record<string, string>;
    /** The id plugins know this composer by, for onAfterEmailSend. */
    composerId?: string;
    /** Keywords plugins set for the Sent copy (lib/outgoing/outgoing-keywords.ts). */
    keywords?: string[];
    /** "File in folder": file the message and the original it answers in this folder (an id from `fileTargets`). */
    fileInMailboxId?: string;
  },
  /** The composer as it was at Send, to bring it back as it was after Undo send (mail-p2-8). */
  state?: ComposerDraftData,
  ) => void | false | Promise<void | false>;
  /**
   * onSend failed. A host that closes the composer as soon as onSend starts
   * gets the message back here, to open it again: it must never vanish.
   */
  onSendFailed?: (state: ComposerDraftData) => void;
  onScheduledSendCreated?: () => void | Promise<void>;
  onClose?: () => void;
  /**
   * When provided, the composer assigns its close handler to `current`. The
   * handler shows the unsaved-changes dialog when the draft is dirty, so a
   * host (e.g. the Pro tab bar's close button) can route an external close
   * request through the same guard instead of discarding silently.
   *
   * A host replacing this session with another one (e.g. a mailto: click)
   * can pass a follow-up that runs once the composer has actually closed.
   * Cancelling the dialog drops it, so the draft simply stays put.
   */
  requestCloseRef?: React.MutableRefObject<((afterClose?: () => void) => void) | null>;
  /**
   * `accountId`: the account the draft lives in, when not the own one (see
   * ComposerDraftData.draftAccountId). `localAccountId`: the login it was
   * saved through, as for onSend.
   */
  onDiscardDraft?: (draftId: string, draft?: { accountId?: string; localAccountId?: string }) => void;
  onSaveState?: (data: ComposerDraftData) => void;
  /**
   * Undo after the bin: opens a composer again with what this one held. The
   * draft on the server is still there then.
   */
  onRestoreDiscarded?: (data: ComposerDraftData) => void;
  /**
   * The bin took the draft `draftId` off screen; it is deleted once Undo
   * is over (onDiscardDraft) or comes back (onRestoreDiscarded). Until then
   * the host shows it nowhere else, such as the reply-draft card.
   */
  onDiscardStarted?: (draftId: string) => void;
  /**
   * Offers "Open in new window". Called in the click, since a browser only
   * opens a window for a user action: the host opens it and answers with what
   * takes the draft, or null when no window opened. The composer then saves,
   * hands the draft over under the same draft id, and closes here.
   */
  popOut?: () => ComposerPopOut | null;
  /** The move goes back to the main window: the button says that, and shows at any width. */
  popOutToMainLabel?: string;
  /**
   * Docked under the message it answers (mail-p2-2): the composer starts
   * compact, without the Subject line, the From line when there's nothing to
   * pick, and the formatting bar until asked for. Full screen shows them all.
   * Its title row goes too: the kind of reply, the window buttons and Close
   * share the To row (inline-reply).
   */
  docked?: boolean;
  /** A docked reply's kind menu offers Forward: the host opens a forward of the same message. */
  onSwitchToForward?: () => void;
  /**
   * This composer is all a window shows (lib/popout). It closes itself once a
   * message has gone. Closing the window with unsaved text hands the draft to
   * another window to save, or asks first when there is none.
   */
  ownWindow?: {
    /** The state as the window unloads, for a reload to start from. */
    onUnloadState?: (data: ComposerDraftData) => void;
    /**
     * A save reached the server, for other windows showing the Drafts folder and for a
     * reload to find it. `accountId`: the account it lives in, when not the own one.
     * `localAccountId`: the login it was saved through.
     */
    onDraftSaved?: (draftId: string, where: { accountId?: string; localAccountId?: string }) => void;
    /**
     * Hands a draft to another window to save as this one closes: a request
     * started now wouldn't survive. False when that can't be done safely.
     */
    rescueDraft?: (draft: RescuedDraft) => boolean;
    /**
     * The window closes with its draft kept: another window says so, as
     * this one is gone before a toast here could be read.
     */
    onDraftKept?: (draftId: string, where: { accountId?: string; localAccountId?: string }) => void;
    /**
     * The bin closed the window: another window says "Draft discarded" with Undo. `draftId` is
     * null before the first save; `state` is the composer as it was, for Undo to bring back.
     */
    onDraftDiscarded?: (draftId: string | null, where: { accountId?: string; localAccountId?: string }, state: ComposerDraftData) => void;
  };
  /** The subject as typed, for a host that shows it (a Pro compose tab's title). */
  onSubjectChange?: (subject: string) => void;
  className?: string;
  initialDraftText?: string;
  initialData?: ComposerDraftData | null;
  /**
   * Fields a plugin filled in through onBeforeCompose, over what the composer
   * would start with. The host passes it for the first mount of a session
   * only: a remount restores the user's own text from `initialData`.
   */
  prefill?: ComposePrefill | null;
  /**
   * Identifies the compose session across remounts (a pop-out, a layout
   * switch), so plugins hear onComposerOpen / onComposerClose once per
   * message rather than once per mount.
   */
  sessionKey?: string;
  /** Id of the message being replied to or forwarded, for onComposerOpen. */
  sourceEmailId?: string;
  /**
   * Folders the reply and the message it answers can be filed in once sent
   * (lib/outgoing/file-with-original.ts). Absent or empty: no "File in folder".
   */
  fileTargets?: Mailbox[];
  /**
   * Files to attach when the composer opens, from a share or a launch (see
   * lib/launch-handoff.ts). They go through the same checks as a picked file.
   * Attached once per array, also when the composer remounts with it.
   */
  initialFiles?: File[] | null;
  mode?: 'compose' | 'reply' | 'replyAll' | 'forward';
  /**
   * Email of the mailbox/account the user is viewing when they start a new
   * message. When set, a fresh compose preselects the identity matching this
   * address instead of the primary identity, so "New message" from info@
   * defaults its From to info@. Used only while `autoSelectReplyIdentity` is
   * on, and not when it is the composer account's own login address (the
   * primary identity stands for that). Ignored for reply/replyAll/forward
   * (those resolve from the original recipients).
   */
  composeFromAccountEmail?: string;
  replyTo?: {
    from?: { email?: string; name?: string }[];
    replyToAddresses?: { email?: string; name?: string }[];
    to?: { email?: string; name?: string }[];
    cc?: { email?: string; name?: string }[];
    bcc?: { email?: string; name?: string }[];
    /** Addresses the original was delivered to, from lib/reply-identity deliveryAddresses (#1353). */
    deliveredTo?: string[];
    subject?: string;
    body?: string;
    htmlBody?: string;
    receivedAt?: string;
    accountId?: string;
    sourceAccountId?: string;
    sourceClientAccountId?: string;
    // sourceAccountId: login holding this part, when it differs per part
    // (a batch forward across accounts); otherwise the original's login.
    attachments?: Array<{ blobId: string; name?: string; type: string; size: number; cid?: string; disposition?: string; sourceAccountId?: string }>;
    // Threading: parent's Message-ID and References, used to set RFC 5322
    // In-Reply-To and References on outgoing replies. See #234.
    messageId?: string;
    inReplyTo?: string[];
    references?: string[];
    // Pre-built quote header block. Supplied by the composer opener after it
    // runs emailHooks.onBuildQuoteHeader through plugin transforms. When set,
    // the composer uses these verbatim instead of building its own default
    // "On X, Y wrote:" / "---------- Forwarded message ----------" block.
    quoteHeaderHtml?: string;
    quoteHeaderText?: string;
    /** Mirror of QuoteHeader.wrapInBlockquote. Defaults to true. */
    quoteWrapInBlockquote?: boolean;
    /** The original's headers: a reply or forward starts with its classification label. */
    headers?: Record<string, string | string[]>;
    /** The original carries the phishing mark: its forwarded parts stay out of the desktop app's Edit. */
    phishingMarked?: boolean;
    /** The original's From, when `from` is left out (a forward as attachment): whether its label counts. */
    originalFrom?: { email?: string; name?: string }[];
    /** Keywords on the source email: replies/forwards inherit its tags. */
    keywords?: Record<string, boolean>;
    /** Explicit tag IDs on the source email. */
    tags?: string[];
  };
}

type ComposerAttachment = {
  file?: File;
  // The desktop app's Edit: which session's file this is. See useComposerEdits.
  editSessionId?: string;
  // Login whose server holds `blobId`, set for parts of the original message
  // on a forward - the message may go out through another account, which
  // cannot resolve them. See rehomeForeignBlobs.
  sourceAccountId?: string;
  // JMAP owner of a forwarded part within that login.
  sourceJmapAccountId?: string;
  // From a message marked as phishing: stays out of the desktop app's Edit.
  editBlocked?: boolean;
  name: string;
  type: string;
  size: number;
  blobId?: string;
  uploading?: boolean;
  /**
   * Transferred share of the upload, 0-100. Set while `uploading` when the
   * transport reports byte progress: the stock path via the JMAP client's
   * `onProgress`, a plugin offload via the staged-file-id registry
   * (`lib/upload-progress.ts`). Absent when nothing has reported yet, in
   * which case the chip falls back to its indeterminate bar.
   */
  progress?: number;
  error?: boolean;
  abortController?: AbortController;
  // Carried through for parts hydrated from an existing draft so inline
  // (cid-referenced) parts survive a save/send round-trip intact.
  cid?: string;
  disposition?: 'attachment' | 'inline';
  // blobId points at a MIME part of the current server draft rather than a
  // stable upload blob. Part blobs die with the draft version that owns them,
  // so these must be re-resolved against the new version after every save -
  // otherwise the next save references dead blobs and fails (#849).
  fromDraftPart?: boolean;
};

// Inline image uploads younger than this are sent as they are. RFC 8620 §6.1
// asks servers to keep an upload for an hour, but Stalwart's uploadTtl can be
// set much lower (a minute on the server in #1243).
const INLINE_UPLOAD_REFRESH_MS = 30 * 1000;

// Height the body area (formatting toolbar included) must keep below the
// pinned From/To/Cc/Bcc/Subject fields. Below it the fields scroll away with
// the body instead (#1114).
const PINNED_FIELDS_MIN_BODY_HEIGHT = 200;

/**
 * An attachment a plugin uploaded itself, as the composer stores it, or null
 * when the plugin sent something that isn't one.
 */
export function normalizePluginAttachment(raw: unknown): { name: string; type: string; size: number; blobId: string } | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.blobId !== 'string' || !/^[A-Za-z0-9_-]{1,255}$/.test(r.blobId)) return null;
  if (typeof r.size !== 'number' || !Number.isFinite(r.size) || r.size < 0) return null;
  // eslint-disable-next-line no-control-regex -- removing control characters is the point
  const name = typeof r.name === 'string' ? r.name.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 255) : '';
  if (!name) return null;
  const type = typeof r.type === 'string' && /^[\w.+-]+\/[\w.+-]+$/.test(r.type) ? r.type : 'application/octet-stream';
  return { name, type, size: Math.floor(r.size), blobId: r.blobId };
}

/** How long a plugin may take over onBeforeDraftAutoSave before the save goes on without it. */
const DRAFT_HOOK_TIMEOUT_MS = 5000;

/** Longest text a plugin may insert into the message at once. */
const MAX_PLUGIN_INSERT_LENGTH = 100_000;
/** How long after the last caret move the selection goes to the plugin frames. */
const PLUGIN_SELECTION_DELAY_MS = 150;
const EMPTY_SELECTION = { text: '', empty: true } as const;

/** Offline mode's refusals to keep a send (#523) and the text that explains each. */
const OFFLINE_SEND_ERRORS: Record<string, string> = {
  OfflinePluginsDownError: 'errors.plugins_down',
  OfflineFileMissingError: 'errors.file_missing',
  OfflineUnavailableError: 'errors.unavailable',
  SendNotStartedError: 'errors.unavailable',
};

// The formatting toolbar, opened once, stays open on this device.
const FORMATTING_BAR_KEY = 'composer-formatting-bar';
function readFormattingBarOpen(): boolean {
  try { return localStorage.getItem(FORMATTING_BAR_KEY) === '1'; } catch { return false; }
}
function rememberFormattingBarOpen(open: boolean): void {
  try {
    if (open) localStorage.setItem(FORMATTING_BAR_KEY, '1');
    else localStorage.removeItem(FORMATTING_BAR_KEY);
  } catch { /* private mode: for this composer only */ }
}

export function EmailComposer({
  onSend,
  onSendFailed,
  onScheduledSendCreated,
  onClose,
  requestCloseRef,
  onDiscardDraft,
  onSaveState,
  onRestoreDiscarded,
  onDiscardStarted,
  popOut,
  popOutToMainLabel,
  docked = false,
  onSwitchToForward,
  ownWindow,
  onSubjectChange,
  className,
  initialDraftText: initialDraftTextProp,
  initialData: initialDataProp,
  initialFiles,
  prefill,
  sessionKey,
  sourceEmailId,
  fileTargets,
  mode = 'compose',
  composeFromAccountEmail,
  replyTo
}: EmailComposerProps) {
  const t = useTranslations('email_composer');
  const tMenu = useTranslations('menuAudit');
  const tNotifications = useTranslations('notifications');
  const tCommon = useTranslations('common');
  const tWindows = useTranslations('pwaWindows');
  const tQuote = useTranslations('quote_header');
  const tViewer = useTranslations('email_viewer');
  const uploadRateLimitText = useUploadRateLimitText();
  const tClassification = useTranslations('classification');
  const tEdit = useTranslations('desktopEdit');
  const tFiles = useTranslations('files');
  const tRename = useTranslations('attachment_rename');
  const tOfflineDrafts = useTranslations('offlineDrafts');
  const tOffline = useTranslations('offline');
  const tRecent = useTranslations('desktopAttachRecent');
  const tOfflineNotes = useTranslations('offlineConflicts');
  const tSendGuards = useTranslations('send_guards');
  const tWords = useTranslations('compose_words');
  const tUx = useTranslations('compose_ux');
  const tDock = useTranslations('compose_dock');
  const router = useRouter();
  const showAdvancedSettings = useSettingsStore((state) => state.showAdvancedSettings);
  const timeFormat = useSettingsStore((state) => state.timeFormat);
  // "Always show emails in light mode" covers the writing area too: in a dark
  // theme the message is written on a light page, as most recipients see it.
  const emailAlwaysLightMode = useSettingsStore((state) => state.emailAlwaysLightMode);
  const resolvedTheme = useThemeStore((state) => state.resolvedTheme);
  const lightPaper = emailAlwaysLightMode && resolvedTheme === 'dark';
  const plainTextModeDefault = useSettingsStore((state) => state.plainTextMode);
  // Per-message format (#1022). Seeded from the "plain text only" setting -
  // or the format a re-opened / stashed draft was written in - and switchable
  // from the toolbar for just this message.
  const [plainTextMode, setPlainTextMode] = useState<boolean>(
    () => initialDataProp?.plainTextMode ?? plainTextModeDefault
  );
  // The format right now, for async work that writes into the body after an
  // await: the user may have switched it meanwhile.
  const plainTextModeRef = useRef(plainTextMode);
  plainTextModeRef.current = plainTextMode;
  // A plugin's onBeforeCompose prefill (plain text body) folded into what the
  // composer starts from: over `initialData` when the host hands one in (a
  // mailto:, a re-opened draft), otherwise over the fields built below.
  const [initialPlainTextMode] = useState(plainTextMode);
  const initialData = useMemo<ComposerDraftData | null | undefined>(() => {
    if (!initialDataProp || !prefill) return initialDataProp;
    const next = { ...initialDataProp };
    if (prefill.to) next.to = prefill.to.join(', ');
    if (prefill.cc) {
      next.cc = prefill.cc.join(', ');
      if (prefill.cc.length > 0) next.showCc = true;
    }
    if (prefill.subject !== undefined) next.subject = prefill.subject;
    if (prefill.body !== undefined) {
      next.body = initialPlainTextMode ? prefill.body : plainTextToComposerBody(prefill.body);
    }
    return next;
  }, [initialDataProp, prefill, initialPlainTextMode]);
  const initialDraftText = !initialDataProp && prefill?.body !== undefined ? prefill.body : initialDraftTextProp;
  const subAddressDelimiter = useSettingsStore((state) => state.subAddressDelimiter);
  const autoSelectReplyIdentity = useSettingsStore((state) => state.autoSelectReplyIdentity);
  const replyIdentityMatch = useSettingsStore((state) => state.replyIdentityMatch);
  const attachmentReminderEnabled = useSettingsStore((state) => state.attachmentReminderEnabled);
  const attachmentReminderKeywords = useSettingsStore((state) => state.attachmentReminderKeywords);
  const emptySubjectWarningEnabled = useSettingsStore((state) => state.emptySubjectWarningEnabled);
  const placeholderWarningEnabled = useSettingsStore((state) => state.placeholderWarningEnabled);
  // "Confirm before sending" (an admin can lock it; the store applies the lock).
  const sendConfirmation = useSettingsStore((state) => state.sendConfirmation);
  // The font and size messages start in (Settings > Accessibility); the
  // sent HTML carries them, so recipients see them too.
  const composeFontFamily = useSettingsStore((state) => state.composeFontFamily);
  const composeFontSize = useSettingsStore((state) => state.composeFontSize);
  const composeStyle = useMemo(() => composeTextStyle(composeFontFamily, composeFontSize), [composeFontFamily, composeFontSize]);
  const recipientMentionsEnabled = useSettingsStore((state) => state.recipientMentionsEnabled);
  const mentionAddsRecipientTo = useSettingsStore((state) => state.mentionAddsRecipientTo);
  const updateSetting = useSettingsStore((state) => state.updateSetting);
  const sendDelaySeconds = useSettingsStore((state) => state.sendDelaySeconds);
  const signaturePosition = useSettingsStore((state) => state.signaturePosition);
  const signatureNewMailEnabled = useSettingsStore((state) => state.signatureNewMailEnabled);
  const signatureReplyForwardEnabled = useSettingsStore((state) => state.signatureReplyForwardEnabled);
  // Whether automatic signature insertion is on for this composer mode: new
  // mail (and re-opened drafts, which open in compose mode) follow the
  // new-mail toggle, replies and forwards the reply/forward one. What the
  // body already carries is never stripped - only the insert/append is gated.
  const autoSignatureEnabled = mode === 'compose' ? signatureNewMailEnabled : signatureReplyForwardEnabled;
  const signatureSeparatorEnabled = useSettingsStore((state) => state.signatureSeparatorEnabled);
  const requestReadReceiptDefault = useSettingsStore((state) => state.requestReadReceiptDefault);
  const requestDsnDefault = useSettingsStore((state) => state.requestDsnDefault);
  // A draft belongs to the account the composer was opened in. Switching
  // accounts with the composer open must not move it: its saves would land in
  // the other account, and replacing the previous save would delete that
  // account's message with the same id. So the identities (and, below, the
  // client) stop following the active account once it changes.
  const activeAccountIdNow = useAuthStore((s) => s.activeAccountId);
  const composerAccountIdRef = useRef(activeAccountIdNow);
  if (composerAccountIdRef.current === null) composerAccountIdRef.current = activeAccountIdNow;
  const onComposerAccount = activeAccountIdNow === composerAccountIdRef.current;
  const liveIdentities = useIdentityStore((s) => s.identities);
  const composerIdentitiesRef = useRef(liveIdentities);
  if (onComposerAccount) composerIdentitiesRef.current = liveIdentities;
  const activeIdentities = composerIdentitiesRef.current;
  // More than one connected account: surface identities from every one,
  // grouped for the From dropdown's <optgroup>s. With a single account this
  // collapses to the active account's identities only.
  const multiAccountIdentities = useProMultiAccountIdentities();
  const identities = multiAccountIdentities.enabled
    ? multiAccountIdentities.allIdentities
    : activeIdentities;
  const identityGroups = multiAccountIdentities.enabled
    ? multiAccountIdentities.groups
    : [];
  // Addresses marked "replies only" (#1673) are not offered for new mail:
  // neither listed in From nor picked from the open mailbox. Replies and
  // forwards still match them, and list them.
  const replyOnlyIdentities = useSettingsStore((state) => state.replyOnlyIdentities);
  const offeredForNewMail = useCallback((identity: Identity) => {
    const { localAccountId, rawId } = stripCrossAccountIdentityPrefix(identity.id);
    return !isReplyOnlyIdentity(replyOnlyIdentities, localAccountId ?? composerAccountIdRef.current, rawId);
  }, [replyOnlyIdentities]);
  const primaryIdentity = activeIdentities[0] ?? null;
  // The account this composer belongs to (see composerAccountIdRef above).
  const activeAccountId = composerAccountIdRef.current;
  // Automatic selection stays on the account that holds the original message:
  // `composerClient` follows the chosen identity, and a reply/forward still
  // carries the original message's blobIds, which only that account's server
  // can resolve. That is the active account unless `replyTo.accountId` names
  // another connected login - a message opened from the Unified Inbox or from
  // a non-active account's folders (#1104). Anything else there (a shared
  // folder's owner id) stays on the active account. The From dropdown keeps
  // offering every account's identities to pick by hand.
  const replyAccountId = replyTo?.accountId;
  const sourceAccountId = multiAccountIdentities.enabled && replyAccountId
    && useAccountStore.getState().getAccountById(replyAccountId)?.isConnected
    ? replyAccountId
    : activeAccountId;
  const sourceAccountIdentities = useMemo(
    () => (multiAccountIdentities.enabled
      ? identities.filter(
          (identity) => stripCrossAccountIdentityPrefix(identity.id).localAccountId === sourceAccountId,
        )
      : identities),
    [multiAccountIdentities.enabled, identities, sourceAccountId],
  );

  const { isFeatureEnabled } = usePolicyStore();
  const templatesEnabled = isFeatureEnabled('templatesEnabled');
  const filesEnabled = isFeatureEnabled('filesEnabled');
  const customFromEnabled = isFeatureEnabled('customFromEnabled');

  // The signature identity used when embedding the signature into the initial
  // body for "above quote" mode. Mirrors the signatureIdentity derivation
  // below, but uses initialData (or primary) since selectedIdentityId state
  // does not exist yet at this point.
  const initialCurrentIdentityForSig = initialData?.selectedIdentityId
    ? identities.find((i) => i.id === initialData.selectedIdentityId) || primaryIdentity
    : primaryIdentity;
  // The organisation signature applies here as below (hooks/use-org-signature.ts).
  const initialSignatureIdentity = useOrgSignatureIdentity(
    (initialCurrentIdentityForSig?.htmlSignature || initialCurrentIdentityForSig?.textSignature)
      ? initialCurrentIdentityForSig
      : primaryIdentity,
    initialCurrentIdentityForSig,
    (initialCurrentIdentityForSig?.id && stripCrossAccountIdentityPrefix(initialCurrentIdentityForSig.id).localAccountId)
      || composerAccountIdRef.current,
  );
  const hasInitialSignature = !!(initialSignatureIdentity?.htmlSignature || initialSignatureIdentity?.textSignature);
  const shouldEmbedSignatureAboveQuote =
    (mode === 'reply' || mode === 'replyAll' || mode === 'forward') &&
    signaturePosition === 'above_quote' &&
    signatureReplyForwardEnabled &&
    hasInitialSignature;
  // New-mail composes always embed the signature into the editor body so it's
  // editable/removable (the previous read-only preview below the editor was
  // never spec-correct - see #329). Compose mode also ignores any leftover
  // `replyTo` from a still-selected email; getInitialBody short-circuits below.
  const shouldEmbedSignatureInNewMail = mode === 'compose' && signatureNewMailEnabled && hasInitialSignature;

  // Format a single EmailAddress for display in the composer input
  const toRecipient = (r: { name?: string; email?: string }): Recipient =>
    ({ name: r.name && r.name !== r.email ? r.name : undefined, email: r.email ?? "" });

  // Identities can still be loading when the composer opens (cold start, PWA
  // relaunch), so the account's own addresses stand in until they arrive (#803).
  const composerAccount = activeAccountId ? useAccountStore.getState().getAccountById(activeAccountId) : undefined;
  const replyAccount = sourceAccountId && sourceAccountId !== activeAccountId
    ? useAccountStore.getState().getAccountById(sourceAccountId)
    : undefined;
  const ownIdentityEmails = ownReplyAddresses(
    identities.map(i => i.email),
    [composerAccount?.email, composerAccount?.username, replyAccount?.email, replyAccount?.username],
  );
  // "Self-sent" means sent by the account holding the original. A message
  // another connected account sent to this one was received here, and its
  // reply must go back to that sender, not to this account's own address.
  const sourceAccount = replyAccount ?? composerAccount;
  const sourceAccountEmails = ownReplyAddresses(
    sourceAccountIdentities.map(i => i.email),
    [sourceAccount?.email, sourceAccount?.username],
  );
  const ownIdentityEmailsKey = [...ownIdentityEmails, '|', ...sourceAccountEmails].map((e) => e.toLowerCase()).join(',');

  // Initialize with reply/forward data if provided
  const getInitialTo = (): Recipient[] => {
    if (mode !== 'reply' && mode !== 'replyAll') return [];
    return buildReplyRecipients(replyTo, mode, ownIdentityEmails, sourceAccountEmails).to.map(toRecipient);
  };

  const getInitialCc = (): Recipient[] => {
    if (mode !== 'replyAll') return [];
    return buildReplyRecipients(replyTo, mode, ownIdentityEmails, sourceAccountEmails).cc.map(toRecipient);
  };

  const getInitialSubject = () => {
    if (!replyTo?.subject) return "";
    if (mode === 'forward') {
      return buildForwardSubject(replyTo.subject, t('prefix.forward'));
    } else if (mode === 'reply' || mode === 'replyAll') {
      return buildReplySubject(replyTo.subject, t('prefix.reply'));
    }
    return "";
  };

  // The first line of the quote header getInitialBody writes under the reply
  // area ("On ... wrote:", the forwarded-message line, or a plugin's header).
  // A signature that arrives after the body was built - From resolves to a
  // matching identity, or the identities load late - goes above it.
  const getQuoteHeaderLine = (): string => {
    if (mode !== 'reply' && mode !== 'replyAll' && mode !== 'forward') return '';
    if (!replyTo?.body && !replyTo?.htmlBody) return '';
    const pluginHeader = replyTo.quoteHeaderText
      ?? (replyTo.quoteHeaderHtml !== undefined ? htmlToPlainText(replyTo.quoteHeaderHtml) : undefined);
    if (pluginHeader !== undefined) {
      return pluginHeader.split('\n').map((line) => line.trim()).find(Boolean) ?? '';
    }
    if (mode === 'forward') return tQuote('forwarded_separator');
    const date = replyTo.receivedAt ? formatDateTime(replyTo.receivedAt, timeFormat, { weekday: 'short', year: 'numeric', month: 'short', day: 'numeric' }) : "";
    const from = replyTo.from?.[0];
    const fromStrFull = from
      ? (from.name && from.email && from.name !== from.email
          ? `${from.name} <${from.email}>`
          : (from.email || from.name || tCommon('unknown')))
      : tCommon('unknown');
    return tQuote('reply_line', { date, from: fromStrFull });
  };

  const getInitialBody = () => {
    if (plainTextMode) {
      // Plain text mode: produce plain text body with no HTML
      const prefix = initialDraftText || "";
      // Compose mode: ignore any leftover replyTo (e.g. a selected mail in the
      // viewer) and embed the signature directly into the body so it's
      // editable. Fixes #329 (A,B).
      if (mode === 'compose') {
        if (!shouldEmbedSignatureInNewMail) return prefix;
        const sep = wantsSignatureSeparator(signatureSeparatorEnabled, initialSignatureIdentity) ? '\n\n-- \n' : '\n\n';
        return `${prefix}${sep}${getPlainTextSignature(initialSignatureIdentity)}`;
      }
      if (!replyTo?.body && !replyTo?.htmlBody) return prefix;

      const date = replyTo.receivedAt ? formatDateTime(replyTo.receivedAt, timeFormat, { weekday: 'short', year: 'numeric', month: 'short', day: 'numeric' }) : "";
      const from = replyTo.from?.[0];
      // Forward "From:" and the reply "On … wrote:" line both show the full
      // sender incl. address ("Name <email>"), like Gmail/Outlook (#482).
      const fromStrFull = from
        ? (from.name && from.email && from.name !== from.email
            ? `${from.name} <${from.email}>`
            : (from.email || from.name || tCommon('unknown')))
        : tCommon('unknown');
      const forwardLines = forwardRecipientLines(replyTo, { toLabel: tWords('forward_to_label'), ccLabel: tWords('forward_cc_label') });

      const originalText = replyTo.body || (replyTo.htmlBody ? htmlToPlainText(replyTo.htmlBody) : '');
      const quotedText = originalText.split('\n').map(line => `> ${line}`).join('\n');

      // When "above quote" is configured, splice signature between the user's
      // drafting area and the quoted content so it reads naturally as a
      // closing for the reply body. Send-time append is skipped - see
      // shouldEmbedSignatureAboveQuote.
      const plainSep = wantsSignatureSeparator(signatureSeparatorEnabled, initialSignatureIdentity) ? '\n\n-- \n' : '\n\n';
      const signatureBlock = shouldEmbedSignatureAboveQuote
        ? `${plainSep}${getPlainTextSignature(initialSignatureIdentity)}`
        : '';

      // Plugin override (resolved at composer open via onBuildQuoteHeader).
      if (replyTo.quoteHeaderText !== undefined && (mode === 'reply' || mode === 'replyAll' || mode === 'forward')) {
        const body = mode === 'forward' ? originalText : quotedText;
        return `${prefix}${signatureBlock}\n\n${replyTo.quoteHeaderText}\n${body}`;
      }

      if (mode === 'forward') {
        return `${prefix}${signatureBlock}\n\n${tQuote('forwarded_separator')}\n${tQuote('from_label')}: ${fromStrFull}\n${tQuote('date_label')}: ${date}\n${tQuote('subject_label')}: ${replyTo.subject || ''}${forwardLines.map((line) => `\n${line.label}: ${line.value}`).join('')}\n\n${originalText}`;
      } else if (mode === 'reply' || mode === 'replyAll') {
        return `${prefix}${signatureBlock}\n\n${tQuote('reply_line', { date, from: fromStrFull })}\n${quotedText}`;
      }
      return prefix;
    }

    const prefix = initialDraftText ? `<p>${initialDraftText.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\n/g, '<br>')}</p>` : "";
    // Compose mode: ignore any leftover replyTo and embed the signature
    // directly into the body so the user can edit/delete it. The leading
    // empty paragraph gives the cursor a place to land above the signature.
    if (mode === 'compose') {
      if (!shouldEmbedSignatureInNewMail) return prefix;
      const composePrefix = prefix || '<p></p>';
      const embedded = buildEmbeddedSignatureHtml(initialSignatureIdentity, {
        embed: true,
        separator: signatureSeparatorEnabled,
      });
      return `${composePrefix}${embedded}`;
    }
    if (!replyTo?.body && !replyTo?.htmlBody) return prefix;

    const date = replyTo.receivedAt ? formatDateTime(replyTo.receivedAt, timeFormat, { weekday: 'short', year: 'numeric', month: 'short', day: 'numeric' }) : "";
    const from = replyTo.from?.[0];
    // Forward and reply quote lines both show the full "Name <email>" sender (#482).
    const fromStrFull = from
      ? (from.name && from.email && from.name !== from.email
          ? `${from.name} <${from.email}>`
          : (from.email || from.name || tCommon('unknown')))
      : tCommon('unknown');
    const forwardLinesHtml = forwardRecipientLines(replyTo, { toLabel: tWords('forward_to_label'), ccLabel: tWords('forward_cc_label') })
      .map((line) => `${line.label}: ${escapeHtml(line.value)}<br>`).join('');

    // Like a new mail, an empty line above the signature gives the cursor a
    // place for the reply. Without it the reply started on the "-- " line (#1503).
    const signatureBlock = buildEmbeddedSignatureHtml(initialSignatureIdentity, {
      embed: shouldEmbedSignatureAboveQuote,
      separator: signatureSeparatorEnabled,
    });
    const head = `${prefix || (signatureBlock ? '<p></p>' : '')}${signatureBlock}`;

    // Whether the quoted original may show its remote images in the editor:
    // the viewer's rule, minus the per-message "load" click it doesn't know.
    const { externalContentPolicy, isSenderTrusted } = useSettingsStore.getState();
    // The original's own account decides (replyTo.accountId), and the
    // active one, which the composer may send from.
    const quoteRemoteAllowed = !remoteContentHeldBack() && !remoteContentHeldBack(replyTo?.accountId)
      && (externalContentPolicy === 'allow' || (!!from?.email && isSenderTrusted(from.email)));

    // A reply's attribution folds with the quote (data-reply-quote-start); a
    // forward's header only gets a marker (data-forward-header) so whoever
    // reads the sent message can tell where the forwarded part starts.
    const replyHeader = (html: string) => mode === 'reply' || mode === 'replyAll'
      ? markReplyQuoteHeader(html)
      : mode === 'forward' ? markForwardHeader(html) : html;

    // Plugin override (resolved at composer open via onBuildQuoteHeader).
    if (replyTo.quoteHeaderHtml !== undefined && (mode === 'reply' || mode === 'replyAll' || mode === 'forward')) {
      if (replyTo.htmlBody) {
        // Layout-heavy original: embed verbatim as a QuotedHtml island so
        // nested tables / MJML survive 1:1 (sanitize strips scripts/styles
        // first; cid rewrite runs after so its data-cid markers survive).
        const island = buildQuotedHtmlBlock(
          rewriteCidImagesForEditor(sanitizeEmailHtml(replyTo.htmlBody)),
          { remoteAllowed: quoteRemoteAllowed, showQuoteBorder: replyTo.quoteWrapInBlockquote !== false },
        );
        return `${head}<br>${replyHeader(replyTo.quoteHeaderHtml)}${island}`;
      }
      const escaped = replyTo.body
        ? replyTo.body.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\n/g, '<br>')
        : '';
      const wrap = replyTo.quoteWrapInBlockquote !== false;
      const bodyHtml = wrap
        ? `<blockquote style="margin:0 0 0 0.8ex;border-left:2px solid #ccc;padding-left:1ex">${escaped}</blockquote>`
        : escaped;
      return `${head}<br>${replyHeader(replyTo.quoteHeaderHtml)}${bodyHtml}`;
    }

    // Build quoted content as HTML
    if (replyTo.htmlBody && (mode === 'reply' || mode === 'replyAll' || mode === 'forward')) {
      // HTML-escape user-controlled values: an unescaped sender "Name <email>"
      // has its "<email>" eaten as a bogus HTML tag by the rich-text editor (#482).
      const quoteHeader = mode === 'forward'
        ? `${tQuote('forwarded_separator')}<br>${tQuote('from_label')}: ${escapeHtml(fromStrFull)}<br>${tQuote('date_label')}: ${escapeHtml(date)}<br>${tQuote('subject_label')}: ${escapeHtml(replyTo.subject || '')}<br>${forwardLinesHtml}<br>`
        : `${tQuote('reply_line', { date: escapeHtml(date), from: escapeHtml(fromStrFull) })}<br>`;
      // Embed the original as a QuotedHtml island (verbatim, schema-free) so
      // its layout survives the editor round-trip. Sanitize first to strip
      // scripts/styles/head; cid rewrite afterwards so data-cid markers
      // aren't dropped by the sanitizer's ALLOW_DATA_ATTR:false.
      const island = buildQuotedHtmlBlock(
        rewriteCidImagesForEditor(sanitizeEmailHtml(replyTo.htmlBody)),
        { remoteAllowed: quoteRemoteAllowed },
      );
      return `${head}<br>${replyHeader(`<div>${quoteHeader}</div>`)}${island}`;
    }

    if (replyTo.body) {
      const escapedOriginal = replyTo.body.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\n/g, '<br>');
      if (mode === 'forward') {
        return `${head}<br><br>${replyHeader(`<p>${tQuote('forwarded_separator')}<br>${tQuote('from_label')}: ${escapeHtml(fromStrFull)}<br>${tQuote('date_label')}: ${escapeHtml(date)}<br>${tQuote('subject_label')}: ${escapeHtml(replyTo.subject || '')}<br>${forwardLinesHtml}</p>`)}${escapedOriginal}`;
      } else if (mode === 'reply' || mode === 'replyAll') {
        return `${head}<br><br>${replyHeader(`<p>${tQuote('reply_line', { date: escapeHtml(date), from: escapeHtml(fromStrFull) })}<br></p>`)}<blockquote style="margin:0 0 0 0.8ex;border-left:2px solid #ccc;padding-left:1ex">${escapedOriginal}</blockquote>`;
      }
    }
    return prefix;
  };

  // A body handed in through `initialData` - a re-opened draft, a mailto:
  // link, a restored composer stash - is mounted in `compose` mode like a new
  // mail, but unlike one it was never built by getInitialBody, so nothing
  // embedded the signature. The send/draft/preview paths still treated every
  // compose body as carrying it, so such a body went out without any
  // signature and without a hint in the UI (#848): every "below quote" reply
  // draft saved before #823, drafts written by other clients, mailto bodies.
  // Embed it here, where the body is actually built, so the assumption holds
  // and the signature stays editable/removable in the editor (#329). A body
  // that already carries it (a #823 draft, the stash of a compose in
  // progress) is left alone.
  const withSignatureEmbedded = (provided: string): string => {
    if (!shouldEmbedSignatureInNewMail) return provided;
    if (plainTextMode) {
      if (plainTextBodyHasSignature(provided, initialSignatureIdentity)) return provided;
      return appendPlainTextSignature(provided, initialSignatureIdentity, {
        separator: signatureSeparatorEnabled,
      });
    }
    if (containsEmbeddedSignature(provided)) return provided;
    const embedded = buildEmbeddedSignatureHtml(initialSignatureIdentity, {
      embed: true,
      separator: signatureSeparatorEnabled,
    });
    return `${provided || '<p></p>'}${embedded}`;
  };

  // Committed recipients are structured arrays; the in-progress text the user
  // is typing lives in a separate `*Input` string per field. This keeps a
  // display name containing a comma (e.g. "Doo, John") intact instead of
  // tearing it apart on a delimiter.
  const [to, setTo] = useState<Recipient[]>(() => initialData
    ? parseRecipientList(initialData.to)
    : prefill?.to ? parseRecipientList(prefill.to.join(', ')) : getInitialTo());
  const [cc, setCc] = useState<Recipient[]>(() => initialData
    ? parseRecipientList(initialData.cc)
    : prefill?.cc ? parseRecipientList(prefill.cc.join(', ')) : getInitialCc());
  const [bcc, setBcc] = useState<Recipient[]>(initialData ? parseRecipientList(initialData.bcc) : []);
  const [toInput, setToInput] = useState('');
  const [ccInput, setCcInput] = useState('');
  const [bccInput, setBccInput] = useState('');

  // The composer's polite live region: recipients added, removed or moved,
  // uploads that failed. `n` makes a repeated message a new node, so it is
  // read again.
  const [liveMessage, setLiveMessage] = useState<{ text: string; n: number } | null>(null);
  const announce = useCallback((text: string) => {
    setLiveMessage((prev) => ({ text, n: (prev?.n ?? 0) + 1 }));
  }, []);
  const fieldIdBase = React.useId();
  // How an image reads in the plain-text part: its alt text, never a file name.
  const imageAltText = useCallback((alt: string) => t('image_alt.plain_text', { alt }), [t]);
  const fieldLabelId = (field: 'to' | 'cc' | 'bcc') => `${fieldIdBase}-${field}-label`;
  const recipientFieldsRef = useRef<RecipientFields>({ to, cc, bcc });
  useEffect(() => {
    const changes = describeRecipientChanges(recipientFieldsRef.current, { to, cc, bcc });
    recipientFieldsRef.current = { to, cc, bcc };
    if (changes.length === 0) return;
    const fieldName = (field: 'to' | 'cc' | 'bcc') => t(field);
    const sentence = (change: RecipientChange) => {
      const field = fieldName(change.field);
      if (change.names.length > 3) {
        const key = change.kind === 'added' ? 'recipients_added_count' : change.kind === 'removed' ? 'recipients_removed_count' : 'recipients_moved_count';
        return t(key, { count: change.names.length, field });
      }
      const name = change.names.join(', ');
      const key = change.kind === 'added' ? 'recipient_added' : change.kind === 'removed' ? 'recipient_removed' : 'recipient_moved';
      return t(key, { name, field });
    };
    announce(changes.map(sentence).join('. '));
  }, [to, cc, bcc, t, announce]);
  const [subject, setSubject] = useState(() => initialData?.subject ?? prefill?.subject ?? getInitialSubject());
  const [body, setBody] = useState(() =>
    initialData?.body != null ? withSignatureEmbedded(initialData.body) : getInitialBody()
  );
  const [showCc, setShowCc] = useState(() => initialData?.showCc
    ?? (prefill?.cc ? prefill.cc.length > 0 : getInitialCc().length > 0));
  const [showBcc, setShowBcc] = useState(initialData?.showBcc ?? false);
  // The reply recipients worked out when the composer opened. When the
  // identities arrive later (#803) they're worked out again, but only while
  // To and Cc still hold exactly what was filled in, so nothing the user
  // changed is overwritten. Drafts and prefilled composes are left alone.
  const autoRecipientsRef = useRef<{ to: Recipient[]; cc: Recipient[] } | null>(
    !initialData && !prefill && (mode === 'reply' || mode === 'replyAll')
      ? { to, cc }
      : null,
  );
  useEffect(() => {
    const auto = autoRecipientsRef.current;
    if (!auto) return;
    const same = (a: Recipient[], b: Recipient[]) =>
      a.length === b.length && a.every((r, i) => r.email === b[i].email && r.name === b[i].name);
    if (!same(to, auto.to) || !same(cc, auto.cc)) {
      autoRecipientsRef.current = null;
      return;
    }
    const nextTo = getInitialTo();
    const nextCc = getInitialCc();
    if (same(nextTo, auto.to) && same(nextCc, auto.cc)) return;
    autoRecipientsRef.current = { to: nextTo, cc: nextCc };
    // Not the user's change: an untouched reply stays untouched.
    initialValuesRef.current = {
      ...initialValuesRef.current,
      to: formatRecipientList(withInput(nextTo, toInput)),
      cc: formatRecipientList(withInput(nextCc, ccInput)),
    };
    setTo(nextTo);
    setCc(nextCc);
    if (nextCc.length > 0) setShowCc(true);
    // Only a change in the user's own addresses should redo the recipients.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ownIdentityEmailsKey]);
  // Committed recipients plus any not-yet-committed text the user has typed.
  // Send/validation/draft paths treat a typed-but-uncommitted address as a
  // real recipient, matching the previous string-based behavior.
  const withInput = (chips: Recipient[], input: string): Recipient[] =>
    input.trim() ? [...chips, parseRecipient(input)] : chips;
  const [isDraggingChipOverCc, setIsDraggingChipOverCc] = useState(false);
  const [isDraggingChipOverBcc, setIsDraggingChipOverBcc] = useState(false);
  const [requestReadReceipt, setRequestReadReceipt] = useState(initialData?.requestReadReceipt ?? requestReadReceiptDefault);
  // SMTP submission options, offered only when the server advertises the
  // extension (RFC 8621 §1.3 submissionExtensions).
  const [requestDsn, setRequestDsn] = useState(initialData?.requestDsn ?? requestDsnDefault);
  const [requireTls, setRequireTls] = useState(initialData?.requireTls ?? false);
  // "File in folder": only a folder the host still offers counts.
  const [fileInPick, setFileInMailboxId] = useState<string | null>(initialData?.fileInMailboxId ?? null);
  const fileInFolder = fileInPick ? fileTargets?.find((m) => m.id === fileInPick) : undefined;
  const fileInMailboxId = fileInFolder?.id;
  // Message priority (#970): normal writes no header at all.
  const [priority, setPriority] = useState<MessagePriority>(initialData?.priority ?? 'normal');
  const priorityRef = useRef(priority);
  priorityRef.current = priority;
  const [draftId, setDraftId] = useState<string | null>(initialData?.draftId ?? null);
  // Mirror of draftId for synchronous reads inside chained saves; React's
  // setDraftId is async, so a queued saveDraft would otherwise see the old
  // value and try to destroy a draft that was just replaced.
  const draftIdRef = useRef<string | null>(initialData?.draftId ?? null);
  // Where draftId lives, when not in the own account; kept in step with it.
  const [draftAccountId, setDraftAccountId] = useState<string | undefined>(initialData?.draftAccountId);
  const draftAccountIdRef = useRef<string | undefined>(initialData?.draftAccountId);
  // The login draftId was saved through (see ComposerDraftData); kept in step with it.
  const [draftLocalAccountId, setDraftLocalAccountId] = useState<string | undefined>(initialData?.draftLocalAccountId);
  const draftLocalAccountIdRef = useRef<string | undefined>(initialData?.draftLocalAccountId);
  const [saveStatus, setSaveStatus] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle');
  // The last save stayed on this device: the server wasn't there.
  const [savedOnDevice, setSavedOnDevice] = useState(false);
  const saveTimeoutRef = useRef<NodeJS.Timeout | null>(null);
  const saveCloseAttemptRef = useRef<{ cancelled: boolean; saving: boolean } | null>(null);
  const [isSavingAndClosing, setIsSavingAndClosing] = useState(false);
  const [isWaitingToSave, setIsWaitingToSave] = useState(false);
  // Only the close attempt is cancelled here; uploads keep their existing
  // removal/teardown behavior. A replaced composer must not save or close later.
  useEffect(() => () => {
    if (saveCloseAttemptRef.current) saveCloseAttemptRef.current.cancelled = true;
  }, []);
  const lastSavedDataRef = useRef<string>("");
  // Tracks the currently-running saveDraft so concurrent callers (autosave
  // timer + send button) serialize instead of issuing parallel destroy/create
  // requests with the same draftId. See bug #303.
  const inflightSaveRef = useRef<Promise<string | null> | null>(null);
  // Whether the most recent save attempt failed. saveDraftOnce swallows its
  // errors and returns null - the same value it returns for an empty draft -
  // so this is the only way to distinguish the two.
  const saveFailedRef = useRef(false);
  // Where the original message's parts live: the login that holds it and,
  // within that login, the JMAP account that owns it (a shared mailbox's
  // owner). Forwarded attachments and quoted inline images both read from it.
  const quotedPartsSource = (): { login?: string; owner?: string } => {
    const login = replyTo?.sourceClientAccountId ?? sourceAccountId ?? undefined;
    if (replyTo?.sourceAccountId) return { login, owner: replyTo.sourceAccountId };
    if (!replyTo?.sourceClientAccountId) return { login };
    const auth = useAuthStore.getState();
    const loginClient = auth.getClientForAccount(replyTo.sourceClientAccountId)
      ?? (replyTo.sourceClientAccountId === activeAccountId ? auth.client : undefined);
    return { login, owner: loginClient?.getAccountId?.() };
  };
  const [attachments, setAttachments] = useState<ComposerAttachment[]>(() => {
    // A re-opened draft (or a compose tab restored from saved state) brings
    // its existing server-side attachments along as blobId references. They
    // are all treated as draft-part blobs and re-resolved after the first
    // save (see saveDraftOnce) - part blobs die with the draft version that
    // owns them. Inline (cid) parts are kept, cid and all, rather than
    // filtered: dropping them would strip the parts the body's cid: refs
    // point at on the next save (#849).
    if (initialData?.attachments?.length) {
      return initialData.attachments
        .filter(att => !!att.blobId)
        .map(att => ({
          name: att.name || unnamedAttachmentName(att.type),
          type: att.type || 'application/octet-stream',
          size: att.size,
          blobId: att.blobId,
          ...(att.cid ? { cid: att.cid } : {}),
          ...(att.disposition === 'inline' ? { disposition: 'inline' as const } : {}),
          // A forward stashed before its first save still holds the original
          // account's blobs: keep the tag so they are copied before saving.
          ...(att.sourceAccountId ? { sourceAccountId: att.sourceAccountId } : {}),
          ...(att.sourceJmapAccountId ? { sourceJmapAccountId: att.sourceJmapAccountId } : {}),
          ...(att.editBlocked ? { editBlocked: true } : {}),
          fromDraftPart: true,
        }));
    }
    if (mode === 'forward' && replyTo?.attachments?.length) {
      // cids the quoted body renders as <img>; those parts are re-attached
      // inline by the send path, so listing them here would duplicate them.
      // Covers parts the type/disposition test below misses - Foxmail embeds
      // inline images as octet-stream with no inline disposition (#543).
      const embeddedCids = collectInlineImageCids(body);
      const { login: sourceLogin, owner: sourceOwner } = quotedPartsSource();
      return replyTo.attachments
        // Skip inline cid-referenced images - they're embedded in the forwarded HTML body
        // (matches the viewer's hideInlineImageAttachments logic). att.cid may still
        // carry angle brackets while embeddedCids (parsed from the body) never does.
        .filter(att => !(att.cid && (
          embeddedCids.has(normalizeCid(att.cid)) ||
          (att.disposition === 'inline' && (att.type || '').startsWith('image/'))
        )))
        // A bounce's delivery status or a receipt's disposition is no file
        // anyone attached; the reader does not list it, so it stays behind.
        .filter(att => !isReportPart(att.type))
        // A part without a name goes out under the one the reader showed
        // ("Email.eml" for the original message of a bounce).
        .map(att => ({
          name: att.name || unnamedAttachmentName(att.type),
          type: att.type || 'application/octet-stream',
          size: att.size,
          blobId: att.blobId,
          sourceAccountId: att.sourceAccountId ?? sourceLogin,
          sourceJmapAccountId: !att.sourceAccountId || att.sourceAccountId === sourceLogin
            ? sourceOwner
            : undefined,
          ...(replyTo.phishingMarked ? { editBlocked: true } : {}),
        }));
    }
    return [];
  });
  // uploadedAt is set for images uploaded from this composer, whose blobId
  // expires (see refreshStaleInlineUploads).
  const inlineImagesRef = useRef<Array<{ cid: string; blobId: string; type: string; name: string; size: number; dataUrl: string; sourceAccountId?: string; sourceJmapAccountId?: string; uploadedAt?: number }>>([]);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [validationErrors, setValidationErrors] = useState<{ to?: boolean; body?: boolean }>({});
  const [shakeField, setShakeField] = useState<string | null>(null);
  const [selectedIdentityId, setSelectedIdentityId] = useState<string | null>(initialData?.selectedIdentityId ?? null);
  // Set once the user picks From by hand. Their pick then brings its own
  // signature, also when it has none (see ownSignatureIdentity).
  const [identityPickedByUser, setIdentityPickedByUser] = useState(false);
  const [subAddressTag, setSubAddressTag] = useState<string>(initialData?.subAddressTag ?? '');
  const [fromOverrideChosen, setFromOverrideEnabled] = useState<boolean>(initialData?.fromOverrideEnabled ?? false);
  // With the admin's customFromEnabled gate off, a draft saved with a custom
  // From opens, sends and saves again from its identity instead.
  const fromOverrideEnabled = customFromEnabled && fromOverrideChosen;
  const [fromOverrideEmail, setFromOverrideEmail] = useState<string>(initialData?.fromOverrideEmail ?? '');
  const [fromOverrideName, setFromOverrideName] = useState<string>(initialData?.fromOverrideName ?? '');
  // For a plugin's From pick (onSelectReplyIdentity), which comes back after
  // Bulwark settled on its own: it counts only while the From is still that
  // one and the user hasn't picked or edited it by hand.
  const replyIdentityAskedRef = useRef(false);
  const autoFromOverrideRef = useRef(false);
  const fromStateRef = useRef({ selectedIdentityId, identityPickedByUser, fromOverrideChosen });
  fromStateRef.current = { selectedIdentityId, identityPickedByUser, fromOverrideChosen };
  const replyToRef = useRef(replyTo);
  replyToRef.current = replyTo;
  const openedFromDraft = Boolean(initialData);
  const [showTemplatePicker, setShowTemplatePicker] = useState(false);
  // The Files account being browsed for attachments, fixed when the picker
  // opens so the picked blobs are tagged with the login that owns them.
  const [filesPicker, setFilesPicker] = useState<{ client: IJMAPClient; accountId?: string } | null>(null);
  const [showDirectoryPicker, setShowDirectoryPicker] = useState(false);
  const [showSaveAsTemplate, setShowSaveAsTemplate] = useState(false);
  // Save as template asks for a name only; "Edit details…" opens the full
  // editor with the name typed so far (null: the name dialog).
  const [saveTemplateDetails, setSaveTemplateDetails] = useState<string | null>(null);
  const [showCloseDialog, setShowCloseDialog] = useState(false);
  // The formatting toolbar is folded away behind Formatting, with a small bar
  // over selected text instead; opened, it stays open on this device.
  const [showFormatting, setShowFormatting] = useState(readFormattingBarOpen);
  const setFormattingBar = (open: boolean) => {
    setShowFormatting(open);
    rememberFormattingBarOpen(open);
  };
  // Inside Mountain View's compose window the composer draws Gmail's chrome:
  // the window's title bar, and a bottom bar led by Send with the formatting
  // bar folded away behind "Aa" until asked for.
  const mvWindow = useMvComposeWindow();
  const [mvShowFormatting, setMvShowFormatting] = useState(false);
  // A pop-out or quick compose window is narrower than a tablet, but it is a
  // window on a computer: it keeps the main window's layout, not the phone's.
  const phoneLayout = !ownWindow;
  // Full screen: the composer over the whole window, as Gmail has it. The same
  // button or Escape puts it back. Not in a window of its own, which is all composer.
  const [maximized, setMaximized] = useState(false);
  const canMaximize = !ownWindow && !mvWindow;
  const dockCompact = docked && !maximized;
  // Reply and Reply all switched in place from a docked reply's kind menu:
  // only the recipients differ, and the text stays (inline-reply).
  const [replyKindSwitched, setReplyKindSwitched] = useState<'reply' | 'replyAll' | null>(null);
  // A docked reply keeps From out of the way until asked for or it isn't the usual one.
  const [showDockFrom, setShowDockFrom] = useState(false);
  // "close" (X, Escape): save or discard. "discard" (the Discard button): the
  // user already chose, so only confirm it.
  const [closeDialogKind, setCloseDialogKind] = useState<'close' | 'discard'>('close');
  // The sub-address popover, opened from the From list.
  const [subAddressOpen, setSubAddressOpen] = useState(false);
  // Closing saves without asking; the question comes only when that save failed.
  const [closeSaveFailed, setCloseSaveFailed] = useState(false);
  const [previewAttachment, setPreviewAttachment] = useState<ComposerAttachment | null>(null);
  // The chip being renamed, and the right-click menu on a chip; both by index.
  const [renameIndex, setRenameIndex] = useState<number | null>(null);
  const attachmentMenu = useContextMenu<number>();
  // What the checks before sending found (no subject, no text, placeholders,
  // a missing attachment, open proofreading issues), asked about in one dialog.
  // `schedule`: asked before the schedule dialog, which opens on "Schedule anyway".
  const [sendWarnings, setSendWarnings] = useState<{ items: SendWarning[]; delayedUntil?: string; schedule?: boolean } | null>(null);
  const checkThenScheduleRef = useRef<() => void>(() => {});
  // Open proofreading issues, once a checker asked to warn about them.
  const proofreadingConfirmedRef = useRef(false);
  // The account a reply was confirmed to leave from, though the original came
  // to another one. Picking yet another account asks again.
  const accountConfirmedRef = useRef<string | null>(null);
  const fromSelectRef = useRef<HTMLSelectElement>(null);
  const [showScheduleDialog, setShowScheduleDialog] = useState(false);
  const [selectedTagIds, setSelectedTagIds] = useState<string[]>(() => {
    if (initialData?.tags !== undefined) return initialData.tags;
    if (replyTo) {
      if (replyTo.tags) return replyTo.tags;
      if (replyTo.keywords) return getEmailTagIds(replyTo.keywords);
    }
    return [];
  });
  const handleToggleTag = (tagId: string) => {
    markEdited();
    setSelectedTagIds((prev) =>
      prev.includes(tagId) ? prev.filter((id) => id !== tagId) : [...prev, tagId]
    );
  };
  // Asks before sending at once when the account can't hold a message back.
  const { dialogProps: noDelayDialogProps, confirm: confirmNoDelay } = useConfirmDialog();
  const { dialogProps: sendConfirmDialogProps, confirm: confirmSend } = useConfirmDialog();
  // Send's menu (schedule, plugins): the ContextMenu, as every menu (R6).
  const sendMenu = useContextMenu<null>();
  const showSendMenu = sendMenu.contextMenu.isOpen;
  const closeSendMenu = sendMenu.closeContextMenu;
  const toggleSendMenu = (e: React.MouseEvent<HTMLElement>) => {
    if (showSendMenu) closeSendMenu();
    else sendMenu.openContextMenuFrom(e.currentTarget, null, 'end');
  };

  // Save as template: changes made in its form are asked about before it closes (R5).
  const [saveTemplateDirty, setSaveTemplateDirty] = useState(false);
  const { confirmDiscard: confirmDiscardTemplate, discardDialog: discardTemplateDialog } = useDiscardChanges();
  const closeSaveAsTemplate = async () => {
    if (!(await confirmDiscardTemplate(saveTemplateDirty))) return;
    setSaveTemplateDirty(false);
    setShowSaveAsTemplate(false);
    setSaveTemplateDetails(null);
  };

  const { client: activeClient } = useAuthStore();
  const composerOwnClientRef = useRef(activeClient);
  if (onComposerAccount && activeClient) composerOwnClientRef.current = activeClient;
  const client = composerOwnClientRef.current;
  // The identity the chosen From stands for (resolveComposerFrom). One of
  // another login that left the list (that login was signed out) stays the
  // chosen one: the message is not moved to an address of this login.
  const lastListedIdentityRef = useRef<Identity | null>(null);
  const composerFrom = resolveComposerFrom(selectedIdentityId, identities, primaryIdentity, composerAccountIdRef.current, lastListedIdentityRef.current);
  if (composerFrom.identity && !composerFrom.unlisted) lastListedIdentityRef.current = composerFrom.identity;
  const currentIdentity = composerFrom.identity;

  // When the selected identity belongs to a non-active account (Pro
  // multi-account dropdown), `currentIdentity.id` carries a "<localId>::"
  // namespace and JMAP calls must be routed through that account's
  // client with the un-prefixed id. `composerClient` and
  // `currentIdentityRawId` are what save/send code should use. A login
  // without a client has none: the draft is not saved and nothing is
  // uploaded through another login, whose server is another one.
  const currentIdentityParts = currentIdentity?.id
    ? stripCrossAccountIdentityPrefix(currentIdentity.id)
    : { localAccountId: null, rawId: undefined };
  const identityLogin = currentIdentityParts.localAccountId;
  const composerClient = identityLogin
    ? (useAuthStore.getState().getClientForAccount(identityLogin) ?? (identityLogin === composerAccountIdRef.current ? client : null))
    : client;
  // A delivery notification only goes out where the sending account's
  // server takes DSN; the "always request" default must not send NOTIFY
  // to one that doesn't (#1883).
  const dsnOffered = !!composerClient?.supportsSubmissionExtension?.('DSN');
  const sendDsn = requestDsn && dsnOffered;
  // The From address belongs to a login that is not connected.
  const fromLoginGone = !!identityLogin && !composerClient;
  // The signed-in account the message goes out from, whose domain and group
  // scopes decide the organisation signature and disclaimer: the identity's
  // own account, else the one the composer was opened in.
  const composingAccountId = currentIdentityParts.localAccountId ?? composerAccountIdRef.current;
  // With several accounts, the From row names the account the message leaves
  // from, with the colour the unified views tell accounts apart by (#1666).
  // Two accounts with the same name are named by their address instead.
  const accountEntries = useAccountStore((s) => s.accounts);
  const accountNameOf = (accountId: string) => {
    const account = accountEntries.find((a) => a.id === accountId);
    return account ? toUnicodeEmail(accountRowText(account, accountEntries).title) : accountId;
  };
  const sameAddress = (a: string, b: string) => !!b && a.trim().toLowerCase() === b.trim().toLowerCase();
  const sendingAccount = multiAccountIdentities.enabled
    ? accountEntries.find((a) => a.id === composingAccountId)
    : undefined;
  // The account's dot, in the colour-blind-safe palette when that is on (#1968).
  const accountDotColor = useCvdColor();
  // What the header calls it. A re-opened draft is in "compose" mode; a reply
  // draft is still a reply (compose-p3-6).
  const titleMode: 'compose' | 'reply' | 'replyAll' | 'forward' = replyKindSwitched ?? (mode !== 'compose'
    ? mode
    : initialData?.kind ?? (initialData?.inReplyTo?.length ? 'reply' : 'compose'));
  // The From list of a new message leaves out reply-only addresses, but
  // never the one it is sent from (a re-opened draft keeps its sender).
  const listedInFrom = (identity: Identity) =>
    titleMode !== 'compose' || identity.id === currentIdentity?.id || offeredForNewMail(identity);
  // Classification label (enterprise pack): the labels of the account and
  // identity the message goes out from; replies and forwards start with
  // the original's label, re-opened drafts with theirs.
  const labelOriginal = useMemo<OriginalMessage | null>(
    () => (mode === 'compose' || !replyTo?.headers
      ? null
      : { headers: replyTo.headers, from: replyTo.from ?? replyTo.originalFrom, accountId: replyTo.accountId }),
    [mode, replyTo?.headers, replyTo?.from, replyTo?.originalFrom, replyTo?.accountId],
  );
  const classification = useComposerClassification({
    accountId: composingAccountId,
    senderEmail: currentIdentity?.email,
    original: labelOriginal,
    initialChoice: initialData?.classification,
  });
  const classificationRef = useRef(classification);
  classificationRef.current = classification;
  const classificationPickerRef = useRef<ClassificationPickerHandle>(null);
  const [labelInvalid, setLabelInvalid] = useState(false);
  // The upload callbacks below list only `client` as a dependency, so they read
  // the composing identity's client through a ref: uploads must land in the
  // account that owns the draft, and a direct substitution would capture a
  // stale client. (#943)
  const composerClientRef = useRef(composerClient);
  composerClientRef.current = composerClient;
  const currentIdentityRawId = currentIdentityParts.rawId ?? currentIdentity?.id;
  const tagScope = useMemo(
    () =>
      replyTo?.sourceAccountId
        ? tagScopeOf({
            sourceAccountId: replyTo.sourceAccountId,
            sourceClientAccountId: replyTo.sourceClientAccountId,
          })
        : null,
    [replyTo?.sourceAccountId, replyTo?.sourceClientAccountId],
  );

  // The login a save or send for an identity of `localAccountId` goes
  // through: the identity's own, connected or not, else the one the composer
  // was opened in. Never another one in its place.
  const loginFor = (localAccountId: string | null | undefined): string | undefined =>
    localAccountId ?? activeAccountId ?? undefined;

  // Removes a draft version through the login it was saved with (the
  // composing one when that is not known), never through another: the same
  // id names another message on another server. Best effort, as createDraft
  // removes the previous version: a leftover copy in Drafts is the worst case.
  const removeDraftVersion = async (id: string, localAccountId: string | undefined, accountId: string | undefined) => {
    const owner = localAccountId ? useAuthStore.getState().getClientForAccount(localAccountId) : composerClientRef.current;
    if (!owner) return;
    try {
      await owner.deleteEmail(id, accountId);
    } catch (err) {
      debug.warn('email', 'Failed to remove the replaced draft version:', err);
    }
  };
  // Login that owns the blobs uploaded through `composerClient`.
  const composerAccountId = currentIdentityParts.localAccountId ?? activeAccountId ?? undefined;

  const attachmentBlobKey = ({ sourceAccountId, sourceJmapAccountId, blobId }: ComposerAttachment) =>
    JSON.stringify([sourceAccountId, sourceJmapAccountId, blobId]);

  // The original message's blobs are scoped to its login and JMAP owner.
  // Copy into the destination before Email/set and remember where the copy lives.
  // Quoted inline images are only used at send time, so they are copied only
  // when `inlineCids` names the ones the body still shows.
  const rehomeForeignBlobs = async (
    targetAccountId?: string,
    inlineCids?: ReadonlySet<string>,
    copiedBlobIds?: Map<string, string>,
  ): Promise<void> => {
    const target = composerClient;
    if (!target || !composerAccountId) return;
    const isForeign = (login?: string) => !!login && login !== composerAccountId;
    const copyBlob = async (part: { blobId: string; name: string; type: string; sourceAccountId?: string; sourceJmapAccountId?: string }) => {
      const source = isForeign(part.sourceAccountId)
        ? useAuthStore.getState().getClientForAccount(part.sourceAccountId!)
        : target;
      if (!source) throw new Error(`No connected client for account ${part.sourceAccountId}`);
      const owner = part.sourceJmapAccountId;
      const buffer = owner
        ? await source.fetchBlobArrayBuffer(part.blobId, part.name, part.type, owner)
        : await source.fetchBlobArrayBuffer(part.blobId, part.name, part.type);
      const file = new File([buffer], part.name, { type: part.type });
      const { blobId } = owner && targetAccountId
        ? await target.uploadBlob(file, targetAccountId)
        : await target.uploadBlob(file);
      return blobId;
    };

    for (const att of [...attachmentsRef.current]) {
      if (!att.blobId || att.uploading) continue;
      const owner = att.sourceJmapAccountId;
      if (!isForeign(att.sourceAccountId) && (!owner || owner === targetAccountId)) continue;
      const blobId = await copyBlob({ ...att, blobId: att.blobId });
      const copied = { ...att, blobId, sourceAccountId: composerAccountId, sourceJmapAccountId: owner ? targetAccountId : undefined };
      copiedBlobIds?.set(attachmentBlobKey(att), blobId);
      // Recorded part by part, so a failure further on does not copy this one
      // again on the retry. Ref first, synchronously: callers read
      // attachmentsRef right after.
      const swap = (list: ComposerAttachment[]) => list.map(a => (a === att ? copied : a));
      attachmentsRef.current = swap(attachmentsRef.current);
      setAttachments(swap);
    }

    if (!inlineCids?.size) return;
    for (const entry of inlineImagesRef.current) {
      if (!inlineCids.has(entry.cid)) continue;
      const owner = entry.sourceJmapAccountId;
      if (!isForeign(entry.sourceAccountId) && (!owner || owner === targetAccountId)) continue;
      entry.blobId = await copyBlob(entry);
      entry.sourceAccountId = composerAccountId;
      entry.sourceJmapAccountId = owner ? targetAccountId : undefined;
    }
  };

  // An uploaded blob is only kept for a while when nothing references it
  // (RFC 8620 §6.1). Attachments are re-pointed at the saved draft's parts
  // after each save, but images dropped into the body are saved as data: URLs
  // and only go out as parts at send time, so unless they were uploaded just
  // now they are uploaded again from the copy in memory (#1243).
  const refreshStaleInlineUploads = async (inlineCids: ReadonlySet<string>): Promise<void> => {
    const target = composerClient;
    if (!target) return;
    for (const entry of inlineImagesRef.current) {
      if (!inlineCids.has(entry.cid) || !entry.uploadedAt || !entry.dataUrl) continue;
      if (Date.now() - entry.uploadedAt < INLINE_UPLOAD_REFRESH_MS) continue;
      const bytes = Uint8Array.from(atob(entry.dataUrl.slice(entry.dataUrl.indexOf(',') + 1)), c => c.charCodeAt(0));
      const { blobId } = await target.uploadBlob(new File([bytes], entry.name, { type: entry.type }));
      entry.blobId = blobId;
      entry.uploadedAt = Date.now();
    }
  };
  // RFC 5322 §3.6.4 threading for this message: computed from the original
  // on a reply (not a forward), carried over from a re-opened reply draft.
  // Drafts store it too, so a reply stays in its thread when re-opened or
  // re-sent after Undo.
  const replyThreadingHeaders = useMemo<ReplyThreadingHeaders | null>(() => {
    if (mode === 'reply' || mode === 'replyAll') return computeReplyThreadingHeaders(replyTo);
    if (initialData?.inReplyTo?.length) {
      return { inReplyTo: initialData.inReplyTo, references: initialData.references ?? [] };
    }
    return null;
  }, [mode, replyTo, initialData?.inReplyTo, initialData?.references]);
  // A From override is asked for as the envelope MAIL FROM too, but a server
  // may only accept the identity's own address there (Stalwart does), which
  // then shows in the Return-Path. Unless one of the account's identities owns
  // the override address - the send goes through that one - say so (#1009).
  const overrideAddress = fromOverrideEnabled ? fromOverrideEmail.trim().toLowerCase() : '';
  const overrideEnvelopeFallback = overrideAddress && currentIdentity?.email
    && !identities.some((identity) => identity.email.toLowerCase() === overrideAddress
      && stripCrossAccountIdentityPrefix(identity.id).localAccountId === currentIdentityParts.localAccountId)
    ? currentIdentity.email
    : null;
  // Alias identities often lack a configured signature - fall back to the primary
  // identity's signature so replies (which auto-select a matching alias) still
  // populate the user's signature. An identity the user picked by hand keeps
  // its own, also an empty one: switching to a team address without a
  // signature sent the team mail with the personal signature.
  const ownSignatureIdentity = identityPickedByUser || currentIdentity?.htmlSignature || currentIdentity?.textSignature
    ? currentIdentity
    : primaryIdentity;
  // Then the organisation signature: the default for an identity without
  // one, or in place of every signature when the admin locked it. Plugins
  // may rewrite the result (onSignatureRender), except a locked one.
  const orgSignature = useOrgSignature(ownSignatureIdentity, currentIdentity, composingAccountId);
  const { identity: signatureIdentity, revision: pluginSignatureRevision } = usePluginSignature(orgSignature.identity, {
    locked: orgSignature.enforced,
  });

  // Hold the TipTap editor instance so we can swap the embedded signature
  // when the user switches identity in "above quote" mode without rebuilding
  // the whole body (which would lose user edits to the surrounding draft).
  const editorRef = useRef<Editor | null>(null);
  // The white space under the text is the message too (compose-p2-9): a
  // click there puts the caret at the end of the user's text, above a folded
  // quote and the signature, instead of dropping the focus.
  const focusBodyFromEmptySpace = (event: React.MouseEvent<HTMLElement>) => {
    const editor = editorRef.current;
    const target = event.target as HTMLElement;
    if (event.button !== 0 || !editor || editor.isDestroyed || !editor.isEditable) return;
    if (target.closest('.ProseMirror, button, input, textarea, select, a, label, [role="toolbar"], [role="dialog"], [data-plugin-slot]')) return;
    event.preventDefault();
    const end = userTextEnd(editor.state);
    if (end === null) editor.commands.focus('end');
    else editor.chain().setTextSelection(end).focus().run();
  };
  // Set while the composer itself swaps the signature in the editor.
  const signatureSwapRef = useRef(false);
  // Set once a reply's body got its initial focus, so switching formats later
  // does not move the caret back to the start.
  const replyFocusedRef = useRef(false);
  const prevSignatureIdentityIdRef = useRef<string | null | undefined>(signatureIdentity?.id);
  const prevSignatureSeparatorRef = useRef<boolean>(signatureSeparatorEnabled);
  const prevPluginSignatureRevisionRef = useRef(pluginSignatureRevision);
  const prevSignatureIdentityRef = useRef(signatureIdentity);
  // The signature's text, for a change under the same identity: the
  // organisation policy arriving after the composer opened, or the user's
  // details changing.
  const signatureContent = JSON.stringify([signatureIdentity?.htmlSignature ?? "", signatureIdentity?.textSignature ?? ""]);
  const prevSignatureContentRef = useRef(signatureContent);

  useEffect(() => {
    const editor = editorRef.current;
    const identityChanged = prevSignatureIdentityIdRef.current !== signatureIdentity?.id;
    const separatorChanged = prevSignatureSeparatorRef.current !== signatureSeparatorEnabled;
    const pluginSignatureChanged = prevPluginSignatureRevisionRef.current !== pluginSignatureRevision;
    const contentChanged = prevSignatureContentRef.current !== signatureContent;
    const previousIdentity = prevSignatureIdentityRef.current;
    prevSignatureIdentityIdRef.current = signatureIdentity?.id;
    prevSignatureSeparatorRef.current = signatureSeparatorEnabled;
    prevPluginSignatureRevisionRef.current = pluginSignatureRevision;
    prevSignatureIdentityRef.current = signatureIdentity;
    prevSignatureContentRef.current = signatureContent;
    if (!identityChanged && !separatorChanged && !pluginSignatureChanged && !contentChanged) return;
    // A signature that arrives where there was none comes into the body like
    // a new identity's; one the user removed stays removed.
    const hadSignature = !!(previousIdentity?.htmlSignature || previousIdentity?.textSignature);
    const bringsSignature = identityChanged || (contentChanged && !hadSignature);
    // Replies/forwards only embed when configured for "above quote". Compose
    // always embeds (see getInitialBody), so swap on identity change there too.
    const isReplyLike = mode === 'reply' || mode === 'replyAll' || mode === 'forward';
    if (!isReplyLike && mode !== 'compose') return;
    if (isReplyLike && signaturePosition !== 'above_quote') return;
    // With automatic insertion off the body never got a signature spliced
    // in, so there is nothing to swap.
    if (!autoSignatureEnabled) return;

    if (plainTextMode) {
      // A new plain-text message carries the signature at the end of the
      // body, a reply or forward above its quote header.
      if (!identityChanged && !contentChanged) return;
      const options = { separator: signatureSeparatorEnabled };
      if (mode === 'compose') {
        setBody((prev) => replacePlainTextSignature(prev, previousIdentity, signatureIdentity, options));
        return;
      }
      // The signature identity of a reply is often only known after the body
      // was built: the reply's From resolves to the alias it was sent to, or
      // the identities load late. Swap it above the quote header like an
      // HTML body does; leaving it out lost it, since an above-quote reply
      // is never signed at send time (#842).
      const quoteHeader = getQuoteHeaderLine();
      setBody((prev) => replacePlainTextSignatureAboveQuote(prev, quoteHeader, previousIdentity, signatureIdentity, options));
      return;
    }
    if (!editor) return;

    // serializeEditorContent (not getHTML) so a QuotedHtml island's verbatim
    // body isn't lost during the signature splice + setContent round-trip.
    // The old range is replaced in place (bounded so it never eats into the
    // quoted body - see removeSignatureRange), or removed when the new
    // identity has no signature.
    const currentHtml = serializeEditorContent(editor);
    // Only a new identity (or a first signature) brings one into a body without one.
    if (!bringsSignature && !containsEmbeddedSignature(currentHtml)) return;
    const nextHtml = replaceEmbeddedSignature(currentHtml, buildEmbeddedSignatureHtml(signatureIdentity, {
      embed: true,
      separator: signatureSeparatorEnabled,
    }), { quoteHeader: getQuoteHeaderLine() });
    if (nextHtml !== currentHtml) {
      // The signature following From is no edit of the user's: an untouched
      // reply whose identity resolves late must stay untouched.
      signatureSwapRef.current = true;
      try {
        editor.commands.setContent(nextHtml, { emitUpdate: true });
      } finally {
        signatureSwapRef.current = false;
      }
    }
    // Intentionally keyed to the signature-relevant fields plus the internal
    // prev*Ref guards above; depending on the whole `signatureIdentity` object
    // would re-run on unrelated identity-field changes and re-splice the
    // signature into the live editor.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [signatureIdentity?.id, signatureContent, signatureSeparatorEnabled, signaturePosition, mode, plainTextMode, pluginSignatureRevision, autoSignatureEnabled]);

  // The send checks run first, so they don't open on top of the picked time
  // saying "Send anyway" when nothing is sent now (compose-p2-14).
  const openScheduleDialog = useCallback(() => {
    closeSendMenu();
    checkThenScheduleRef.current();
  }, [closeSendMenu]);

  // `autoSelectReplyIdentity` fused two behaviours: matching one of the user's
  // OWN identities, which never rewrites `From:`, and the domain catch-all,
  // which puts an address they have not configured into `From:`. Only the
  // first is safe for everyone, so it is unconditional here; the rewrite stays
  // behind the setting, which is what the setting's description promises.
  useEffect(() => {
    if (selectedIdentityId || initialData?.selectedIdentityId) return;

    // Once Bulwark picked (`hostId`, null for the default identity), plugins
    // may pick another, once per composer. Not for a draft, which keeps the
    // From it was saved with.
    const askPlugins = (hostId: string | null) => {
      if (replyIdentityAskedRef.current || openedFromDraft || !hasReplyIdentityPlugins()) return;
      if (mode !== 'reply' && mode !== 'replyAll' && mode !== 'forward') return;
      if (sourceAccountIdentities.length === 0) return;
      replyIdentityAskedRef.current = true;
      void askReplyIdentity({
        mode: mode === 'replyAll' ? 'reply-all' : mode,
        source: replyToRef.current ?? {},
        identities: sourceAccountIdentities,
        identityId: hostId,
      }).then((picked) => {
        const now = fromStateRef.current;
        if (!picked || now.identityPickedByUser || now.selectedIdentityId !== hostId) return;
        if (now.fromOverrideChosen && !autoFromOverrideRef.current) return;
        setSelectedIdentityId(picked);
        if (autoFromOverrideRef.current) {
          autoFromOverrideRef.current = false;
          setFromOverrideEnabled(false);
          setFromOverrideEmail('');
          setFromOverrideName('');
        }
      }).catch(() => {});
    };
    const settle = (id: string) => {
      setSelectedIdentityId(id);
      askPlugins(id);
    };

    // New message started from a specific mailbox/account: default the From to
    // that mailbox's identity instead of the primary one, so composing while
    // viewing info@ sends as info@. Reply/forward fall through to the
    // recipient-based resolution below.
    if (mode === 'compose') {
      if (!autoSelectReplyIdentity) return;
      // `composeFromAccountEmail` falls back to the composer account's login
      // address (`AccountEntry.email`) when the open folder is the account's
      // own. That folder's default is the primary identity, which the user may
      // have set to an alias (#507, #1711), so only another mailbox's address
      // (a shared folder's owner, another connected account) picks an identity.
      const loginEmail = activeAccountId
        ? useAccountStore.getState().getAccountById(activeAccountId)?.email?.trim().toLowerCase()
        : undefined;
      if (loginEmail && composeFromAccountEmail?.trim().toLowerCase() === loginEmail) return;
      const composeIdentityId = findComposeIdentityId(identities.filter(offeredForNewMail), composeFromAccountEmail);
      if (composeIdentityId) {
        setSelectedIdentityId(composeIdentityId);
      }
      return;
    }

    // `forward` resolves like a reply: the address the original was delivered to
    // is the one to send from. The comment above already promised it, and the
    // neighbouring inline-image effect groups all three modes together.
    if (mode !== 'reply' && mode !== 'replyAll' && mode !== 'forward') return;

    // The original lives on another connected account whose identities have
    // not loaded yet: wait for them instead of settling on one of the active
    // account's, which the selectedIdentityId guard above would then keep.
    const fromOtherAccount = Boolean(sourceAccountId) && sourceAccountId !== activeAccountId;
    if (fromOtherAccount && sourceAccountIdentities.length === 0) return;

    // Replying to our own message in a thread (#703): keep sending as the
    // identity that sent it. Resolving from the recipients here would pick the
    // *other* party's address - and on a catch-all domain it would even set a
    // From override to their address. An identity on the message's own account
    // wins when two accounts share the address. Only the message's own account
    // counts: mail another connected account sent here is a received message.
    if (isSelfSent({ from: replyTo?.from }, sourceAccountIdentities.map(i => i.email).filter(Boolean))) {
      const senderIdentityId = findDraftIdentityId(sourceAccountIdentities, replyTo?.from?.[0]);
      if (senderIdentityId) {
        settle(senderIdentityId);
        return;
      }
    }

    const recipients = {
      to: replyTo?.to,
      cc: replyTo?.cc,
      bcc: replyTo?.bcc,
    };
    // Where the message was delivered (Delivered-To and friends, #1353). Tried
    // after each To/Cc/Bcc step below, so a catch-all address in To still
    // beats the mailbox Stalwart delivered it to.
    const deliveredTo = replyTo?.deliveredTo;

    // Own-identity match: unconditional, since it only ever selects one of the
    // user's own configured addresses.
    const ownIdentityId = findReplyIdentityId(sourceAccountIdentities, recipients);
    if (ownIdentityId) {
      settle(ownIdentityId);
      return;
    }

    // Catch-all From rewrite: opt-in, and never on a forward. A reply continues
    // a thread whose participants already know the addressing; a forward
    // introduces the rewritten From to a recipient the user just typed, who has
    // no way to tell it is not really from that person. `replyIdentityMatch`
    // lets a user keep the setting on but limit it to configured identities,
    // for domains where the other addresses are distribution lists (#1000).
    if (autoSelectReplyIdentity && mode !== 'forward') {
      // Without custom From the catch-all rewrite has nothing to write into.
      const matchMode = customFromEnabled ? replyIdentityMatch : 'exact';
      const resolved = resolveReplyFrom(sourceAccountIdentities, { ...recipients, deliveredTo }, matchMode);
      if (resolved) {
        if (resolved.overrideEmail && !fromOverrideEnabled) {
          autoFromOverrideRef.current = true;
          setFromOverrideEnabled(true);
          setFromOverrideEmail(resolved.overrideEmail);
          if (resolved.overrideName) setFromOverrideName(resolved.overrideName);
        }
        settle(resolved.identityId);
        return;
      }
    }

    // A delivery address that is one of the user's identities: unconditional,
    // like the own-identity match above.
    const deliveredIdentityId = findReplyIdentityId(sourceAccountIdentities, { deliveredTo });
    if (deliveredIdentityId) {
      settle(deliveredIdentityId);
      return;
    }

    // Nothing on the message's account matched, but it is not the active one:
    // still send from it - the identity on its login address, else its first -
    // rather than from the active account's default (#1104). On the active
    // account the default already applies, and it is the user's choice (#507).
    if (fromOtherAccount && sourceAccountId) {
      const loginEmail = useAccountStore.getState().getAccountById(sourceAccountId)?.email?.trim().toLowerCase();
      const accountIdentity = sourceAccountIdentities.find(
        (identity) => identity.email.trim().toLowerCase() === loginEmail
      ) ?? sourceAccountIdentities[0];
      settle(accountIdentity.id);
      return;
    }

    // The active account's default identity.
    askPlugins(null);
  }, [
    autoSelectReplyIdentity,
    replyIdentityMatch,
    customFromEnabled,
    composeFromAccountEmail,
    fromOverrideEnabled,
    identities,
    offeredForNewMail,
    sourceAccountIdentities,
    sourceAccountId,
    activeAccountId,
    initialData?.selectedIdentityId,
    openedFromDraft,
    mode,
    replyTo?.bcc,
    replyTo?.cc,
    replyTo?.deliveredTo,
    replyTo?.from,
    replyTo?.to,
    selectedIdentityId,
  ]);

  // Hydrate inline images referenced by the quoted body (issue #163).
  // `getInitialBody` rewrites `<img src="cid:xxx">` to placeholder src +
  // data-cid; here we (1) register each inline attachment in inlineImagesRef
  // so the send path re-attaches the blob with the right cid, and (2) fetch
  // each blob as a data URL and swap it into the body so the editor actually
  // shows the image instead of a blank placeholder.
  useEffect(() => {
    if (plainTextMode) return;
    if (mode !== 'reply' && mode !== 'replyAll' && mode !== 'forward') return;
    // The quoted parts live on the account that holds the original message,
    // which is not necessarily the one this message goes out through.
    const { login: originLogin, owner: originOwner } = quotedPartsSource();
    const originClient = (originLogin && originLogin !== composerAccountId
      ? useAuthStore.getState().getClientForAccount(originLogin)
      : undefined) ?? composerClient;
    if (!originClient || !replyTo?.attachments?.length) return;

    // Hydrate every cid the quoted body actually renders as an <img>, rather
    // than only parts declared `image/*` + `inline`. Some clients (notably
    // Foxmail 7.2) embed inline images as application/octet-stream with no
    // inline disposition - the cid reference is the only signal they belong
    // in the body, and requiring the headers left those images as blank
    // placeholders in every reply/forward (#543). The viewer is equally
    // lenient (email-viewer.tsx: `att.cid && att.blobId`), so reading and
    // replying now agree. The real type is sniffed from the bytes below.
    const embeddedCids = collectInlineImageCids(body);
    // Attachment cids may still carry the RFC angle brackets (e.g.
    // `<logo123@sender>`) while `src="cid:logo123@sender"` in the body never
    // does - normalize here the same way email-viewer.tsx and
    // thread-conversation-view.tsx do, so the comparisons below actually
    // match (#912: inline images silently missing from every reply/forward).
    const inlineAtts = replyTo.attachments
      .filter((att) => att.cid && att.blobId)
      .map((att) => ({ ...att, cid: normalizeCid(att.cid!) }))
      .filter((att) => embeddedCids.has(att.cid));
    if (inlineAtts.length === 0) return;

    // Seed the ref synchronously so a fast Send still attaches the right blobs
    // even if the FileReader work below hasn't resolved yet.
    for (const att of inlineAtts) {
      if (inlineImagesRef.current.some((e) => e.cid === att.cid)) continue;
      inlineImagesRef.current.push({
        cid: att.cid,
        blobId: att.blobId,
        type: att.type,
        name: att.name || 'inline',
        size: att.size,
        dataUrl: '',
        sourceAccountId: originLogin,
        sourceJmapAccountId: originOwner,
      });
    }

    let cancelled = false;
    (async () => {
      const updates = new Map<string, string>();
      for (const att of inlineAtts) {
        try {
          const buffer = originOwner
            ? await originClient.fetchBlobArrayBuffer(att.blobId, att.name || 'inline', att.type, originOwner)
            : await originClient.fetchBlobArrayBuffer(att.blobId, att.name || 'inline', att.type);
          if (cancelled) return;
          // The sniffed type also goes out on send: stricter clients
          // (Thunderbird) only show an image/* part.
          const image = await inlineImageDataUrl(buffer, att.type);
          // Not an image at all - leave it alone rather than inlining it.
          if (!image) continue;
          const { dataUrl, type: imageType } = image;
          if (cancelled) return;
          const entry = inlineImagesRef.current.find((e) => e.cid === att.cid);
          if (entry) {
            entry.dataUrl = dataUrl;
            entry.type = imageType;
          }
          updates.set(att.cid, dataUrl);
        } catch (err) {
          debug.error('Failed to load inline image for compose', err);
        }
      }
      if (cancelled || updates.size === 0) return;
      setBody((prev) => replaceInlineImagePlaceholders(prev, updates));
    })();

    return () => {
      cancelled = true;
    };
    // We deliberately hydrate once per composer open - subsequent replyTo
    // object identity churn from parent renders shouldn't refetch.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [composerClient, plainTextMode, mode]);

    const processEnrichment = async (
      recipients: Recipient[],
      setRecipients: (items: Recipient[]) => void
    ) => {
      const hasUnenriched = recipients.some((r) => !r.extra?.enriched);
      if (!hasUnenriched) return;

        const newChips = await enrichChipsWithColorsAndIcons(recipients);
        const fullyEnriched = newChips.map((chip) => ({
          ...chip,
          extra: { ...chip.extra, enriched: true },
        }));
        setRecipients(fullyEnriched);
    };


    useEffect(() => { processEnrichment(to, setTo); }, [to]);
    useEffect(() => { processEnrichment(cc, setCc); }, [cc]);
    useEffect(() => { processEnrichment(bcc, setBcc); }, [bcc]);

  const composerSignatureHtml = signatureIdentity?.htmlSignature
    ? `<div>${sanitizeSignatureHtmlForDisplay(signatureIdentity.htmlSignature)}</div>`
    : signatureIdentity?.textSignature
      ? `<div>${getPlainTextSignature(signatureIdentity).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\n/g, '<br>')}</div>`
      : '';

  // Whether the body the user is editing already carries the signature, so the
  // send and draft-save paths must not append a second copy.
  //
  // Two ways it can be in there: the body was *built* with it embedded (compose
  // mode, above-quote replies - see getInitialBody), or the body itself carries
  // it. The latter is what a re-opened draft looks like: drafts are always
  // re-opened in `compose` mode, so mode alone says nothing about whether this
  // particular body has a signature (#823).
  // A plain-text reply can carry it above the quote too, where Signature in
  // the bar puts it with the signature set to go there.
  const quoteHeaderLine = getQuoteHeaderLine();
  const bodyCarriesSignature = useMemo(
    () => plainTextMode
      ? plainComposeBodyHasSignature(body, signatureIdentity, quoteHeaderLine)
      : containsEmbeddedSignature(body),
    // Keyed on the signature fields rather than the identity object so an
    // unrelated identity edit doesn't recompute the (sanitizing) plain-text path.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [body, plainTextMode, signatureIdentity?.htmlSignature, signatureIdentity?.textSignature, quoteHeaderLine],
  );

  const signatureAlreadyInBody =
    shouldEmbedSignatureInNewMail ||
    ((mode === 'reply' || mode === 'replyAll' || mode === 'forward') &&
      signaturePosition === 'above_quote') ||
    bodyCarriesSignature;

  // Signature in the bar puts the signature into a message that has none and
  // gets none when it is sent: automatic signatures are off, or it was
  // deleted from the text. It goes where the signature setting puts it.
  const canInsertSignature =
    !!(signatureIdentity?.htmlSignature || signatureIdentity?.textSignature)
    && !bodyCarriesSignature
    && (signatureAlreadyInBody || !autoSignatureEnabled);
  const insertSignature = () => {
    if (plainTextMode) {
      setBody((prev) => insertPlainTextSignature(prev, signatureIdentity, {
        separator: signatureSeparatorEnabled,
        position: signaturePosition,
        quoteHeader: quoteHeaderLine,
      }));
      return;
    }
    const editor = editorRef.current;
    if (!editor || editor.isDestroyed) return;
    // serializeEditorContent, as where the signature follows From: the
    // quoted message is kept as it is.
    const currentHtml = serializeEditorContent(editor);
    const nextHtml = insertEmbeddedSignature(currentHtml, buildEmbeddedSignatureHtml(signatureIdentity, {
      embed: true,
      separator: signatureSeparatorEnabled,
    }), { position: signaturePosition, quoteHeader: quoteHeaderLine });
    if (nextHtml === currentHtml) return;
    editor.commands.setContent(nextHtml, { emitUpdate: true });
    // Back to the end of the user's text, above the signature.
    const end = userTextEnd(editor.state);
    if (end === null) editor.commands.focus('end');
    else editor.chain().setTextSelection(end).focus().run();
  };

  const getAutocomplete = useContactStore((s) => s.getAutocomplete);
  const getGroupRecipients = useContactStore((s) => s.getGroupRecipients);
  const searchRecipients = useContactStore((s) => s.searchRecipients);
  // Whether a Sent mailbox is known so the on-demand server search is worth
  // offering (falls back to hiding the "search the server" row otherwise).
  const canSearchServer = useContactStore((s) => s.sentMailboxId != null);
  // The recipient picker: the user's contacts, and the server's directory.
  const hasContacts = useContactStore((s) => (s.contacts?.length ?? 0) > 0);
  const tSend = useTranslations('compose_send');
  const addToTrustedSendersBook = useContactStore((s) => s.addToTrustedSendersBook);
  const addTrustedSender = useSettingsStore((s) => s.addTrustedSender);
  const trustedSendersAddressBook = useSettingsStore((s) => s.trustedSendersAddressBook);
  // "Save as template" keeps it with the account the message is written from.
  // It says so: the dialog closing was the only sign before (compose-p2-15).
  const addTemplate = useCallback(
    (data: Parameters<ReturnType<typeof personalTemplatesFor>['add']>[0]) => {
      personalTemplatesFor(composingAccountId).add(data);
      toast.success(tSend('template_saved'));
    },
    [composingAccountId, tSend],
  );
  // The admin may leave users only organisation and team templates.
  const composingTemplates = useTemplateSources(composingAccountId);
  const personalTemplatesHidden = composingTemplates.personalHidden;
  const composingPersonalTemplates = composingTemplates.sources.find((source) => source.kind === 'personal')?.templates;
  // Sign/encrypt is provided by crypto plugins (S/MIME, PGP) via the
  // composer-toolbar slot + the onComposeSend hook — the host stays
  // crypto-agnostic.

  // Serialized recipient strings for ComposerDraftData (string-shaped) and for
  // by-value dirty comparison. Folds in any uncommitted typed text.
  const toStr = formatRecipientList(withInput(to, toInput));
  const ccStr = formatRecipientList(withInput(cc, ccInput));
  const bccStr = formatRecipientList(withInput(bcc, bccInput));

  // Who an "@" in the body offers. Never Bcc: naming a blind-copied
  // recipient in the text would disclose them to everyone else.
  const mentionCandidates = useMemo(() => buildMentionCandidates(to, cc), [to, cc]);

  // Contacts an "@" offers after the recipients; picking one adds them to
  // To or Cc. Anyone already on the message is left out, Bcc and the
  // identity's own Bcc included, so an "@" never names a blind copy.
  const onMessage = useMemo(() => new Set(
    expandRecipients([...to, ...cc, ...withInput(bcc, bccInput), ...(currentIdentity?.bcc ?? [])])
      .map((r) => r.email.trim().toLowerCase()),
  ), [to, cc, bcc, bccInput, currentIdentity]);
  const findMentionContacts = useCallback((query: string) =>
    getAutocomplete(query).filter((s) => !s.group && s.email && !onMessage.has(s.email.trim().toLowerCase())),
  [getAutocomplete, onMessage]);
  const addMentionedRecipient = useCallback((candidate: MentionCandidate) => {
    const field = candidate.addsTo === 'cc' ? 'cc' : 'to';
    const setter = field === 'cc' ? setCc : setTo;
    setter((prev) => {
      const key = candidate.email.toLowerCase();
      if (expandRecipients(prev).some((r) => r.email.trim().toLowerCase() === key)) return prev;
      return [...prev, { name: candidate.name, email: candidate.email }];
    });
    if (field === 'cc') setShowCc(true);
  }, [setTo, setCc, setShowCc]);

  // Uploaded/hydrated attachments in ComposerDraftData shape, so a state
  // snapshot (pro tab move, unmount save) carries them across a remount
  // instead of silently dropping them (#849). In-flight/failed uploads have
  // no server blob yet, so only their absence can be recorded.
  const snapshotAttachments = (list = attachments) => list
    .filter(att => att.blobId && !att.uploading && !att.error)
    .map(att => ({
      blobId: att.blobId!,
      name: att.name,
      type: att.type,
      size: att.size,
      ...(att.cid ? { cid: att.cid } : {}),
      ...(att.disposition ? { disposition: att.disposition } : {}),
      ...(att.sourceAccountId ? { sourceAccountId: att.sourceAccountId } : {}),
      ...(att.sourceJmapAccountId ? { sourceJmapAccountId: att.sourceJmapAccountId } : {}),
    }));

  // Keep a ref to current state for the unmount save
  const stateRef = useRef({ to: toStr, cc: ccStr, bcc: bccStr, subject, body, showCc, showBcc, selectedIdentityId, subAddressTag, draftId, draftAccountId, draftLocalAccountId, fromOverrideEnabled, fromOverrideEmail, fromOverrideName, attachments: snapshotAttachments(), plainTextMode, tags: selectedTagIds });
  stateRef.current = { to: toStr, cc: ccStr, bcc: bccStr, subject, body, showCc, showBcc, selectedIdentityId, subAddressTag, draftId, draftAccountId, draftLocalAccountId, fromOverrideEnabled, fromOverrideEmail, fromOverrideName, attachments: snapshotAttachments(), plainTextMode, tags: selectedTagIds };

  // Track initial values for dirty detection (captured once on first render)
  const initialValuesRef = useRef({ to: toStr, cc: ccStr, bcc: bccStr, subject, body, attachmentCount: attachments.length });
  // Bumped on every edit and compared with the edit the last successful save
  // covered. Closing a message autosave already stored asked about "unsaved
  // changes" that were not there.
  // Stashed edits handed back by the host start out unsaved.
  const changeVersionRef = useRef(initialData?.unsaved ? 1 : 0);
  const savedVersionRef = useRef(0);
  const firstChangeRunRef = useRef(true);
  useEffect(() => {
    if (firstChangeRunRef.current) {
      firstChangeRunRef.current = false;
      return;
    }
    changeVersionRef.current += 1;
  }, [toStr, ccStr, bccStr, subject, body, attachments.length, selectedTagIds]);
  // Handed-in text and files aren't the user's until they touch them. Nothing
  // counts as dirty until then, so autosave, the page-close save and the flush
  // before a sign-out all leave them alone.
  // So does a fresh composer, a reply or forward above all: the quote and the
  // signature it starts with are no reason to keep a draft. Closed before the
  // user changes anything, it leaves nothing behind.
  const uneditedRef = useRef(initialData?.unedited === true || (
    !initialDataProp && !prefill && !initialDraftTextProp && !(initialFiles && initialFiles.length > 0)
  ));
  const [firstEditSeen, setFirstEditSeen] = useState(false);
  const markEdited = useCallback(() => {
    if (!uneditedRef.current) return;
    uneditedRef.current = false;
    setFirstEditSeen(true);
  }, []);
  // A <select> fires input and then change, in two dispatches. A render after
  // input puts the controlled select's old value back before its onChange
  // reads it, so the first From pick was lost (#1942). Its change counts.
  const markEditedOnInput = useCallback((e: React.FormEvent<HTMLElement>) => {
    if ((e.target as HTMLElement).tagName === 'SELECT') return;
    markEdited();
  }, [markEdited]);
  // A renamed attachment changes no count: it is an edit of its own.
  const attachmentRenamedRef = useRef(false);
  const isDirtyRef = useRef(false);
  isDirtyRef.current = toStr !== initialValuesRef.current.to || ccStr !== initialValuesRef.current.cc ||
    bccStr !== initialValuesRef.current.bcc || subject !== initialValuesRef.current.subject ||
    // `!==`, not `>`: a re-opened draft starts with hydrated attachments, and
    // removing one must count as dirty or the removal never reaches the server.
    body !== initialValuesRef.current.body || attachments.length !== initialValuesRef.current.attachmentCount;
  // A priority change alone is an edit worth saving (#970), and so is a label pick.
  const initialPriorityRef = useRef(priority);
  if (priority !== initialPriorityRef.current) isDirtyRef.current = true;
  const initialLabelChoiceRef = useRef(classification.choice);
  if (classification.choice !== initialLabelChoiceRef.current) isDirtyRef.current = true;
  const initialTagsRef = useRef(selectedTagIds);
  if (selectedTagIds !== initialTagsRef.current) isDirtyRef.current = true;
  if (attachmentRenamedRef.current) isDirtyRef.current = true;
  // Text the host handed in is no edit to hand back: it has its own copy, and a
  // stand-in mounted before the edits arrived must not overwrite them.
  const hasEditsRef = useRef(false);
  hasEditsRef.current = isDirtyRef.current;
  // Text handed in that the server doesn't have yet is unsaved work, however
  // little it differs from what this composer started with.
  if (initialData?.unsaved && changeVersionRef.current !== savedVersionRef.current) isDirtyRef.current = true;
  if (uneditedRef.current) isDirtyRef.current = false;
  // Changes only the user makes, also without typing: a picked recipient, a
  // removed attachment, a priority. Handed-in files move the count they're
  // compared with (addFiles). The body isn't here, a signature can change it;
  // typing in it comes through the composer root's input events.
  useEffect(() => {
    if (!uneditedRef.current) return;
    const start = initialValuesRef.current;
    if (toStr !== start.to || ccStr !== start.cc || bccStr !== start.bcc || subject !== start.subject
      || attachments.length !== start.attachmentCount || priority !== initialPriorityRef.current
      || selectedTagIds !== initialTagsRef.current) {
      markEdited();
    }
  }, [toStr, ccStr, bccStr, subject, attachments.length, priority, selectedTagIds, markEdited]);
  const firstLabelRunRef = useRef(true);
  useEffect(() => {
    if (firstLabelRunRef.current) {
      firstLabelRunRef.current = false;
      return;
    }
    changeVersionRef.current += 1;
    setLabelInvalid(false);
  }, [classification.choice]);
  const firstPriorityRunRef = useRef(true);
  useEffect(() => {
    if (firstPriorityRunRef.current) {
      firstPriorityRunRef.current = false;
      return;
    }
    changeVersionRef.current += 1;
  }, [priority]);

  // Ref to latest saveDraft for use in event handlers with stale closures
  const saveDraftRef = useRef<(opts?: { auto?: boolean; announce?: boolean }) => Promise<string | null>>(() => Promise.resolve(null));

  // Set by the explicit close paths (clean close, save-and-close, discard) so
  // the unmount auto-save below doesn't fire and stash a stale pendingDraft
  // on the parent (#329 D). Without this, "Reply → Discard → New mail" would
  // open the next composer with the discarded reply's mode/replyTo.
  const explicitCloseRef = useRef(false);

  // onComposerOpen / onComposerClose, once per session (see
  // lib/plugin-composer-hooks.ts). Without a key from the host every mount is
  // its own session.
  const fallbackSessionKeyRef = useRef<string | null>(null);
  if (!sessionKey && fallbackSessionKeyRef.current === null) {
    fallbackSessionKeyRef.current = `composer-${Math.random().toString(36).slice(2)}`;
  }
  const effectiveSessionKey = sessionKey ?? fallbackSessionKeyRef.current ?? 'composer';
  // Whether this session ended in a send, and the draft it ended with.
  const sentRef = useRef(false);
  const lastDraftIdRef = useRef<string | null>(initialData?.draftId ?? null);
  useEffect(() => {
    composerMounted(effectiveSessionKey, {
      mode: composerContextMode(mode),
      ...(sourceEmailId && mode !== 'compose' ? { inReplyToId: sourceEmailId } : {}),
      ...(replyTo?.subject && mode !== 'compose' ? { originalSubject: replyTo.subject } : {}),
    });
    return () => composerUnmounted(effectiveSessionKey, () => ({
      draftId: draftIdRef.current ?? lastDraftIdRef.current,
      sent: sentRef.current,
    }));
  // The session is fixed for the life of this mount.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [effectiveSessionKey]);

  const rescueRequestRef = useRef<() => RescuedDraft | null>(() => null);
  const closedRef = useRef(false);

  // The composer as a host needs it to bring it back: after a remount, in
  // another window. Read through refs, so a handler set up once stays current.
  const snapshotStateRef = useRef<() => ComposerDraftData>(() => { throw new Error('Not mounted'); });
  snapshotStateRef.current = () => ({
    ...stateRef.current,
    attachments: snapshotAttachments(attachmentsRef.current),
    draftAccountId: draftAccountIdRef.current,
    mode,
    replyTo,
    priority: priorityRef.current,
    classification: classificationRef.current.draftChoice,
    tags: selectedTagIds,
    // Edits the last save didn't cover; a minimised composer with
    // none needs no save before an automatic sign-out.
    unsaved: !uneditedRef.current && (changeVersionRef.current !== savedVersionRef.current || saveFailedRef.current),
    ...(uneditedRef.current ? { unedited: true } : {}),
    requestReadReceipt,
    requestDsn,
    requireTls,
    ...(fileInMailboxId ? { fileInMailboxId } : {}),
  });

  useEffect(() => {
    onSubjectChange?.(subject);
  }, [onSubjectChange, subject]);

  // Auto-save state on unmount (when user navigates away without explicitly closing)
  useEffect(() => {
    return () => {
      if (explicitCloseRef.current) return;
      // Kept in the host's memory across a remount, handed-in or not. Only the
      // server stays out of it. Only what the host has no copy of: an edit, or a
      // draft saved under a new id.
      if (onSaveState && (hasEditsRef.current || uneditedRef.current || draftIdRef.current !== (initialData?.draftId ?? null))) {
        onSaveState(snapshotStateRef.current());
      }
    };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // A composer that comes back with the app: a draft it opened on counts from the start.
  // Gone with the composer: sent, discarded or closed.
  useEffect(() => {
    if (draftIdRef.current) noteOpenDraft(effectiveSessionKey, { draftId: draftIdRef.current, localAccountId: draftLocalAccountIdRef.current ?? useAuthStore.getState().activeAccountId, ownerAccountId: draftAccountIdRef.current });
    return () => noteOpenDraft(effectiveSessionKey, null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [effectiveSessionKey]);

  // The header's close goes to its start when the window's own close is at its end.
  const [composerHeader, setComposerHeader] = useState<HTMLDivElement | null>(null);
  const closeBesideControls = useCloseBesideControls(composerHeader);

  // Auto-save draft to server on page close (best-effort)
  const ownWindowRef = useRef(ownWindow);
  ownWindowRef.current = ownWindow;
  useEffect(() => {
    const handleBeforeUnload = (event: BeforeUnloadEvent) => {
      // The lock saved what it could and is on its way to the lock screen: no prompt, and no copy of the text.
      if (isAppLockedNow()) return;
      const own = ownWindowRef.current;
      if (!own) {
        if (isDirtyRef.current) {
          saveDraftRef.current();
        }
        return;
      }
      // This composer closed itself: nothing left to keep.
      if (closedRef.current) return;
      // Closing now could stop a send halfway.
      if (isSendingRef.current) {
        event.preventDefault();
        return;
      }
      // Sent, discarded or saved and closed.
      if (explicitCloseRef.current || sentRef.current) return;
      if (!isDirtyRef.current) return;
      const state = snapshotStateRef.current();
      own.onUnloadState?.(state);
      if (!state.unsaved) return;
      // A request started while a window closes is dropped, so another window
      // saves it, but not when:
      // - a plugin may change or stop what is saved, as it only runs here (and
      //   rescueDraft says no while plugins haven't started);
      // - the last save failed or the browser is offline, so that window's
      //   would likely fail too, with nobody looking;
      // - a save is running: its new id is unknown, and two saves make two drafts.
      const canHandOver = own.rescueDraft
        && emailHooks.onBeforeDraftAutoSave.size === 0
        && !saveFailedRef.current
        && navigator.onLine !== false
        && !inflightSaveRef.current;
      if (canHandOver) {
        const draft = rescueRequestRef.current();
        if (!draft || own.rescueDraft?.(draft)) return;
      }
      // Nobody can take it. The prompt keeps the window open: "stay" lets the
      // save run, and "leave" is the user's own choice.
      saveDraftRef.current();
      event.preventDefault();
    };
    window.addEventListener('beforeunload', handleBeforeUnload);
    return () => window.removeEventListener('beforeunload', handleBeforeUnload);
  }, []);

  // The first focus waits a moment for the fields to render. If the user has already
  // clicked somewhere in this composer by then (Attach, Subject, a menu), it stays there.
  const focusUnlessMoved = (target: HTMLElement | null): boolean => {
    if (!target) return false;
    const root = target.closest('[data-testid="email-composer"]');
    const active = document.activeElement;
    if (active && active !== document.body && active !== target) {
      // A menu this composer opened (Attach, a picker) is drawn outside it, in a portal.
      if ((root && root.contains(active)) || active.closest('[role="menu"], [role="listbox"]')) return false;
    }
    target.focus();
    return true;
  };

  // A new message that comes addressed (a mail link, a draft): the caret goes to the body,
  // as in Outlook and Thunderbird. Only the first render's To counts (desktop-p3-12).
  const addressedAtStartRef = useRef<boolean | null>(null);
  if (addressedAtStartRef.current === null) addressedAtStartRef.current = mode === 'compose' && to.length > 0;

  // Auto-focus the To field when composing a new email or forwarding
  useEffect(() => {
    if (mode === 'compose' && addressedAtStartRef.current) {
      // The rich text editor focuses itself once it is ready (onEditorReady below).
      if (!plainTextMode) return;
      const timer = setTimeout(() => {
        if (focusUnlessMoved(bodyRef.current)) bodyRef.current?.setSelectionRange(0, 0);
      }, 100);
      return () => clearTimeout(timer);
    }
    if (mode === 'forward' || mode === 'compose') {
      // Small delay to ensure the input is rendered
      const timer = setTimeout(() => focusUnlessMoved(toInputRef.current), 100);
      return () => clearTimeout(timer);
    }
    // A reply has its recipients already: put the caret at the start of the
    // body, above the quote. Nothing had focus, so typing went nowhere. The
    // rich text editor focuses itself once it is ready (onEditorReady below).
    if ((mode === 'reply' || mode === 'replyAll') && plainTextMode) {
      const timer = setTimeout(() => {
        if (focusUnlessMoved(bodyRef.current)) bodyRef.current?.setSelectionRange(0, 0);
      }, 100);
      return () => clearTimeout(timer);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode]);

  const [autocompleteResults, setAutocompleteResults] = useState<Array<SuggestionItem>>([]);
  const [activeAutoField, setActiveAutoField] = useState<'to' | 'cc' | 'bcc' | null>(null);
  const [autoSelectedIndex, setAutoSelectedIndex] = useState(-1);
  // Current trimmed query behind the open dropdown, plus the in-flight flag for
  // the on-demand Sent-folder lookup ("search the server" row).
  const [autoQuery, setAutoQuery] = useState('');
  // The query the current results were fetched for; they lag the input by the
  // debounce, so a default pick only happens while the two still match.
  const [autoResultsQuery, setAutoResultsQuery] = useState('');
  const [isSearchingServer, setIsSearchingServer] = useState(false);
  const autocompleteTimeoutRef = useRef<NodeJS.Timeout | null>(null);
  // Each edit owns a distinct lookup, including A -> B -> A. Dismissal and
  // unmount revoke that ownership even if a plugin is already awaiting I/O.
  const autocompleteRequestRef = useRef<{ query: string; field: 'to' | 'cc' | 'bcc' } | null>(null);
  const serverSearchRef = useRef<{ pending: boolean } | null>(null);
  // The From address sending would use (see draftSender), and the shared
  // account it would go out from, resolved as sendEmail does. Suggestions
  // then also offer the people that shared mailbox has written to;
  // undefined for the user's own account.
  const sendFromEmail = (fromOverrideEnabled && fromOverrideEmail.trim())
    ? fromOverrideEmail.trim()
    : currentIdentity?.email
      ? subAddressTag
        ? generateSubAddress(currentIdentity.email, subAddressTag, subAddressDelimiter)
        : currentIdentity.email
      : undefined;
  const [resolvedSendAccount, setResolvedSendAccount] = useState<{
    client: IJMAPClient; fromEmail: string | undefined; accountId: string | undefined;
  } | null>(null);
  useEffect(() => {
    const resolve = composerClient?.resolveSendAccountId;
    if (!composerClient || !resolve) return;
    // Only the answer for the current client and From counts.
    let current = true;
    const settle = (accountId: string | undefined) => {
      if (!current) return;
      const shared = typeof accountId === 'string' && accountId !== composerClient.getAccountId?.() ? accountId : undefined;
      setResolvedSendAccount({ client: composerClient, fromEmail: sendFromEmail, accountId: shared });
    };
    // A failed lookup leaves the suggestions as for the own account.
    Promise.resolve()
      .then(() => resolve.call(composerClient, sendFromEmail))
      .then(settle, () => settle(undefined));
    return () => { current = false; };
  }, [composerClient, sendFromEmail]);
  const sendingAccountId = resolvedSendAccount?.client === composerClient && resolvedSendAccount.fromEmail === sendFromEmail
    ? resolvedSendAccount.accountId
    : undefined;
  const serverSearchContextRef = useRef<object | null>(null);
  useLayoutEffect(() => {
    // A new context also distinguishes client A -> B -> A, and a From change,
    // which can move the search to another (shared) account's Sent folder.
    serverSearchContextRef.current = {};
    return () => { serverSearchContextRef.current = null; };
  }, [composerClient, sendFromEmail, sendingAccountId]);

  const invalidateAutocomplete = useCallback(() => {
    autocompleteRequestRef.current = null;
    if (autocompleteTimeoutRef.current) clearTimeout(autocompleteTimeoutRef.current);
  }, []);
  const toInputRef = useRef<HTMLInputElement>(null);
  const ccInputRef = useRef<HTMLInputElement>(null);
  const bccInputRef = useRef<HTMLInputElement>(null);
  const subjectInputRef = useRef<HTMLInputElement>(null);
  const bodyRef = useRef<HTMLTextAreaElement>(null);
  const editorContainerRef = useRef<HTMLDivElement>(null);
  const composerMainRef = useRef<HTMLDivElement>(null);
  const composerFieldsRef = useRef<HTMLDivElement>(null);
  // The tools row's tools, measured for whether their words fit (composer-bar-labels.ts).
  const footerToolsRef = useRef<HTMLDivElement>(null);
  const barLabelsFit = useBarLabelsFit(footerToolsRef, !dockCompact && !mvWindow);
  const toDropdownRef = useRef<HTMLDivElement>(null);
  const ccDropdownRef = useRef<HTMLDivElement>(null);
  const bccDropdownRef = useRef<HTMLDivElement>(null);

  const focusSubject = useCallback(() => {
    subjectInputRef.current?.focus();
  }, []);

  const focusBody = useCallback(() => {
    if (plainTextMode) {
      bodyRef.current?.focus();
    } else {
      const proseMirror = editorContainerRef.current?.querySelector('.ProseMirror') as HTMLElement | null;
      proseMirror?.focus();
    }
  }, [plainTextMode]);

  // Tab out of To, Cc or Bcc goes to the subject, or straight to the body
  // when the subject is already filled (a reply, a forward, or typed) (#1801).
  const subjectFilledRef = useRef(false);
  subjectFilledRef.current = subject.trim() !== '';
  const focusAfterRecipients = useCallback(() => {
    if (subjectFilledRef.current) focusBody();
    else focusSubject();
  }, [focusBody, focusSubject]);
  // Cc still steps to Bcc when that field is open.
  const focusAfterCc = useCallback(() => {
    if (showBcc && bccInputRef.current) bccInputRef.current.focus();
    else focusAfterRecipients();
  }, [showBcc, focusAfterRecipients]);

  // The fields sit pinned above the body's own scroll container only while
  // the pane leaves the body enough height under them. In a short pane
  // (reading pane at the bottom on a laptop, a phone in landscape) the body
  // scroller shrank to the height of its sticky formatting toolbar, which
  // then covered the text completely (#1114). Without the room, fields and
  // body scroll together and the toolbar pins to the top of that instead.
  const [pinFields, setPinFields] = useState(true);
  useEffect(() => {
    const main = composerMainRef.current;
    const fields = composerFieldsRef.current;
    if (!main || !fields || typeof ResizeObserver === 'undefined') return;
    const update = () => {
      // Hidden or not laid out yet: keep the current layout.
      if (main.clientHeight === 0) return;
      setPinFields(main.clientHeight - fields.offsetHeight >= PINNED_FIELDS_MIN_BODY_HEIGHT);
    };
    const observer = new ResizeObserver(update);
    observer.observe(main);
    observer.observe(fields);
    update();
    return () => observer.disconnect();
  }, []);

  // Switch this one message between rich text and plain text (#1022). The
  // body is converted in place and the embedded signature survives in the
  // target format (compose-format.ts). Formatting is dropped going to plain
  // text - that is what plain text means - and does not come back on a
  // second switch.
  const togglePlainTextMode = useCallback(() => {
    const separator = signatureSeparatorEnabled;
    if (plainTextMode) {
      setBody((prev) => plainComposeBodyToHtml(prev, signatureIdentity, { separator }));
      setPlainTextMode(false);
      return;
    }
    // serializeEditorContent (not the React `body` mirror) so a QuotedHtml
    // island's verbatim body is what gets converted. The editor unmounts with
    // the switch - drop the ref so nothing talks to a destroyed instance.
    const editor = editorRef.current;
    const html = editor && !editor.isDestroyed ? serializeEditorContent(editor) : body;
    editorRef.current = null;
    setBody(htmlComposeBodyToPlainText(html, signatureIdentity, { separator, imageAlt: imageAltText }));
    setPlainTextMode(true);
    // Keyed on the signature fields, not the identity object (see the
    // signature effects above for the same rationale).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [plainTextMode, body, signatureIdentity?.htmlSignature, signatureIdentity?.textSignature, signatureSeparatorEnabled, imageAltText]);

  // Move a chip from one recipient field to another. `toIndex`, when given,
  // inserts at that position in the destination (drag-and-drop reordering,
  // #593); omitted, it appends (e.g. dropping onto a hidden Cc/Bcc button).
  const handleMoveChip = useCallback((recipient: Recipient, fromField: 'to' | 'cc' | 'bcc', toField: 'to' | 'cc' | 'bcc', toIndex?: number) => {
    if (fromField === toField) return;
    const setters = { to: setTo, cc: setCc, bcc: setBcc };
    const groupKey = (r: Recipient) => r.group ? r.group.members.map(m => m.email.toLowerCase()).join(',') : '';
    const sameRecipient = (a: Recipient, b: Recipient) =>
      a.email === b.email && (a.name ?? '') === (b.name ?? '') && groupKey(a) === groupKey(b);
    setters[fromField](prev => {
      const idx = prev.findIndex(r => sameRecipient(r, recipient));
      return idx === -1 ? prev : prev.filter((_, i) => i !== idx);
    });
    setters[toField](prev => {
      if (prev.some(r => sameRecipient(r, recipient))) return prev;
      const at = toIndex == null ? prev.length : Math.max(0, Math.min(toIndex, prev.length));
      const next = [...prev];
      next.splice(at, 0, recipient);
      return next;
    });
    if (toField === 'cc') setShowCc(true);
    if (toField === 'bcc') setShowBcc(true);
  }, [setTo, setCc, setBcc, setShowCc, setShowBcc]);

  const handleAutocomplete = useCallback((inputText: string, field: 'to' | 'cc' | 'bcc') => {
    invalidateAutocomplete();
    const query = inputText.trim();
    if (query.length < 1) {
      setAutocompleteResults([]);
      setActiveAutoField(null);
      setAutoSelectedIndex(-1);
      setAutoQuery('');
      return;
    }
    const request = { query, field };
    autocompleteRequestRef.current = request;
    setAutoQuery(query);

    autocompleteTimeoutRef.current = setTimeout(async () => {
      const localResults = getAutocomplete(query, { sendingAccountId });
      // Let plugins contribute extra suggestions (Slack handles, GitHub, CRM, …).
      const initial: RecipientSuggestion[] = localResults.map(r => ({ name: r.name, email: r.email, group: r.group }));
      const merged = await contactHooks.onProvideRecipientSuggestions.transform(initial, { query });
      if (autocompleteRequestRef.current !== request) return;
      setAutocompleteResults(merged.map(s => ({ name: s.name, email: s.email, group: s.group })));
      setAutoResultsQuery(query);
      // Keep the dropdown open even without local hits when a server search is
      // available, so the "search the server" row stays reachable (OWA-style).
      setActiveAutoField(merged.length > 0 || canSearchServer ? field : null);
      setAutoSelectedIndex(-1);
    }, 200);
  }, [getAutocomplete, canSearchServer, invalidateAutocomplete, sendingAccountId]);

  // On-demand: search the Sent folder server-side for recipients matching the
  // current query and merge fresh hits into the open dropdown (deduped by email).
  const handleServerSearch = useCallback(async () => {
    const query = autoQuery.trim();
    const request = autocompleteRequestRef.current;
    const context = serverSearchContextRef.current;
    if (!composerClient || !query || !request || request.query !== query ||
        isSearchingServer || serverSearchRef.current?.pending) return;
    const search = { pending: true };
    serverSearchRef.current = search;
    const isCurrent = () => autocompleteRequestRef.current === request &&
      serverSearchContextRef.current === context && serverSearchRef.current === search;
    setIsSearchingServer(true);
    try {
      const serverResults = await searchRecipients(composerClient, query, sendingAccountId);
      if (!isCurrent()) return;
      setAutocompleteResults((prev) => {
        if (!isCurrent()) return prev;
        const seen = new Set(prev.map((r) => r.email.toLowerCase()));
        const merged = [...prev];
        for (const r of serverResults) {
          const key = r.email.toLowerCase();
          if (!seen.has(key)) {
            seen.add(key);
            merged.push(r);
          }
        }
        return merged;
      });
    } catch {
      // Best-effort: a failed lookup just leaves the local suggestions in place.
    } finally {
      // Input/client changes invalidate results, but keep the single-request
      // guard until this operation settles. An abandoned mount cannot clear
      // the pending state of a later operation.
      if (serverSearchRef.current === search) {
        search.pending = false;
        setIsSearchingServer(false);
      }
    }
  }, [autoQuery, composerClient, isSearchingServer, searchRecipients, sendingAccountId]);

  // Recipients picked in the directory dialog; addresses already in that
  // field are skipped.
  const addDirectoryRecipients = useCallback((field: 'to' | 'cc' | 'bcc', entries: DirectoryEntry[]) => {
    const setter = field === 'to' ? setTo : field === 'cc' ? setCc : setBcc;
    setter(prev => {
      const seen = new Set(prev.filter(r => !r.group).map(r => r.email.toLowerCase()));
      const next = [...prev];
      for (const e of entries) {
        const key = e.email.toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        next.push({ name: e.name !== e.email ? e.name : undefined, email: e.email });
      }
      return next;
    });
    if (field === 'to' && validationErrors.to) setValidationErrors(prev => ({ ...prev, to: false }));
    if (field === 'cc') setShowCc(true);
    if (field === 'bcc') setShowBcc(true);
  }, [validationErrors.to]);

  const insertAutocomplete = (suggestion: SuggestionItem, field: 'to' | 'cc' | 'bcc') => {
    invalidateAutocomplete();
    setAutoQuery('');
    const setter = field === 'to' ? setTo : field === 'cc' ? setCc : setBcc;
    const inputSetter = field === 'to' ? setToInput : field === 'cc' ? setCcInput : setBccInput;

    if (suggestion.group) {
      // Insert the group as a single chip carrying a snapshot of its members
      // (deduped, members without an address skipped). The chip is expanded
      // into the members when the message is sent or saved as a draft.
      const members = getGroupRecipients(suggestion.group.id);
      if (members.length > 0) {
        setter(prev => [...prev, { name: suggestion.name, email: '', group: { members } }]);
      }
    } else {
      setter(prev => [...prev, toRecipient(suggestion)]);
    }
    inputSetter('');
    setAutocompleteResults([]);
    setActiveAutoField(null);
    setAutoSelectedIndex(-1);

    const ref = field === 'to' ? toInputRef : field === 'cc' ? ccInputRef : bccInputRef;
    ref.current?.focus();
  };

  const handleAutoBlur = useCallback((e: React.FocusEvent, field: 'to' | 'cc' | 'bcc') => {
    const dropdownRef = field === 'to' ? toDropdownRef : field === 'cc' ? ccDropdownRef : bccDropdownRef;
    const relatedTarget = e.relatedTarget as Node | null;
    if (relatedTarget && dropdownRef.current?.contains(relatedTarget)) {
      return;
    }
    if (autocompleteRequestRef.current?.field === field) invalidateAutocomplete();
    if (activeAutoField === field) {
      setActiveAutoField(null);
      setAutoSelectedIndex(-1);
    }
  }, [activeAutoField, invalidateAutocomplete]);

  // `current` is the row shown highlighted, which before any arrow key is
  // the default pick (defaultSuggestionIndex) rather than autoSelectedIndex.
  const handleAutoKeyDown = (e: React.KeyboardEvent, field: 'to' | 'cc' | 'bcc', current = autoSelectedIndex) => {
    if (e.key === 'Escape') {
      invalidateAutocomplete();
      setAutocompleteResults([]);
      setActiveAutoField(null);
      setAutoSelectedIndex(-1);
      return;
    }
    if (!activeAutoField || autocompleteResults.length === 0) return;

    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setAutoSelectedIndex(Math.min(current + 1, autocompleteResults.length - 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setAutoSelectedIndex(Math.max(current - 1, current < 0 ? -1 : 0));
    } else if (e.key === 'Enter' && autoSelectedIndex >= 0) {
      e.preventDefault();
      insertAutocomplete(autocompleteResults[autoSelectedIndex], field);
    }
  };

  const handleImageUpload = useCallback(async (
    file: File,
  ): Promise<{ src: string; cid: string } | null> => {
    if (!client) return null;
    // Into the account the message is written from, or nowhere.
    const uploadClient = composerClientRef.current;
    if (!uploadClient) {
      toast.error(t('upload_failed', { filename: file.name }), { message: tNotifications('not_connected') });
      return null;
    }
    try {
      const readAsDataUrl = new Promise<string | null>((resolve) => {
        const reader = new FileReader();
        reader.onload = (e) => resolve((e.target?.result as string) ?? null);
        reader.onerror = () => resolve(null);
        reader.readAsDataURL(file);
      });
      const [{ blobId }, dataUrl] = await Promise.all([
        uploadClient.uploadBlob(file),
        readAsDataUrl,
      ]);
      if (!dataUrl) throw new Error('Failed to read image as data URL');
      const cid = `${generateUUID()}@webmail`;
      inlineImagesRef.current.push({
        cid,
        blobId,
        type: file.type || 'application/octet-stream',
        name: file.name,
        size: file.size,
        dataUrl,
        uploadedAt: Date.now(),
      });
      return { src: dataUrl, cid };
    } catch (error) {
      debug.error(`Failed to upload inline image ${file.name}:`, error);
      const reason = uploadRateLimitText(error);
      if (reason) toast.error(t('upload_failed', { filename: file.name }), reason);
      else toast.error(t('upload_failed', { filename: file.name }));
      return null;
    }
  }, [client, t, tNotifications, uploadRateLimitText]);

  const handleTemplateSelect = useCallback(async (template: EmailTemplate, filledValues: Record<string, string>) => {
    let filledSubject = Object.keys(filledValues).length > 0
      ? substitutePlaceholders(template.subject, filledValues)
      : template.subject;
    const filledBody = Object.keys(filledValues).length > 0
      ? substitutePlaceholders(template.body, filledValues, { html: !!template.isHTML })
      : template.body;

    // Match the template to the draft's format: an HTML template goes into a
    // plain-text draft as its text, not its markup (#1506).
    let bodyContent = plainTextMode
      ? (template.isHTML ? htmlToPlainText(filledBody) : filledBody)
      : template.isHTML
        ? filledBody
        : `<p>${filledBody.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\n/g, '<br>')}</p>`;
    // Plugins may rewrite the template before it goes in (onTemplateRender).
    const rendered = await renderTemplateWithPlugins(template.id, {
      subject: filledSubject,
      html: plainTextMode && !template.isHTML ? `<p>${escapeHtml(filledBody).replace(/\n/g, '<br>')}</p>` : bodyContent,
      text: template.isHTML ? htmlToPlainText(filledBody) : filledBody,
    });
    if (rendered) {
      filledSubject = rendered.subject;
      bodyContent = plainTextMode ? rendered.text : sanitizePluginBodyHtml(rendered.html);
    }
    // Its data: images go out as cid: parts, like pasted ones (#1490).
    if (!plainTextMode) bodyContent = await embedTemplateImages(bodyContent, handleImageUpload);

    if (mode === 'compose') {
      // An empty template subject must not wipe one the user typed (#540).
      if (filledSubject) {
        setSubject(filledSubject);
      }
      // Compose bodies carry the embedded signature (see
      // shouldEmbedSignatureInNewMail) and the send path assumes it stays
      // there, so replace only the message content, not the signature block.
      // Keyed on the previous body rather than the mode: a re-opened draft is
      // in compose mode too but carries its own signature (#823).
      // Once the user has written something, the template is inserted at the
      // caret instead of replacing that text, as in reply/forward mode (#540).
      if (plainTextMode) {
        const textarea = bodyRef.current;
        const hasUserText = !!textarea
          && plainTextBodyWithoutSignature(textarea.value, signatureIdentity).trim().length > 0;
        if (hasUserText && textarea) {
          const start = textarea.selectionStart ?? textarea.value.length;
          const end = textarea.selectionEnd ?? start;
          setBody((prev) => prev.slice(0, start) + bodyContent + prev.slice(end));
          requestAnimationFrame(() => {
            const caret = start + bodyContent.length;
            textarea.focus();
            textarea.setSelectionRange(caret, caret);
          });
        } else {
          setBody((prev) => plainTextBodyHasSignature(prev, signatureIdentity)
            ? appendPlainTextSignature(bodyContent, signatureIdentity, { separator: signatureSeparatorEnabled })
            : bodyContent);
        }
      } else {
        const editor = editorRef.current;
        // serializeEditorContent (not getHTML) so the check sees the same
        // markup the body state holds.
        if (editor && composeBodyHasUserContent(serializeEditorContent(editor))) {
          editor.chain().focus().insertContent(bodyContent).run();
        } else {
          setBody((prev) => spliceTemplateAboveSignature(prev, bodyContent));
        }
      }
      if (template.defaultRecipients?.to?.length) {
        setTo(template.defaultRecipients.to.map(parseRecipient));
      }
      if (template.defaultRecipients?.cc?.length) {
        setCc(template.defaultRecipients.cc.map(parseRecipient));
        setShowCc(true);
      }
      if (template.defaultRecipients?.bcc?.length) {
        setBcc(template.defaultRecipients.bcc.map(parseRecipient));
        setShowBcc(true);
      }
    } else {
      // Reply/forward: insert the template at the caret so it lands after any
      // text the user has already typed, instead of always prepending it (#539).
      if (plainTextMode) {
        const textarea = bodyRef.current;
        if (textarea) {
          const start = textarea.selectionStart ?? textarea.value.length;
          const end = textarea.selectionEnd ?? start;
          setBody((prev) => prev.slice(0, start) + bodyContent + prev.slice(end));
          // Restore the caret just past the inserted text once React re-renders.
          requestAnimationFrame(() => {
            const caret = start + bodyContent.length;
            textarea.focus();
            textarea.setSelectionRange(caret, caret);
          });
        } else {
          setBody((prev) => bodyContent + '\n' + prev);
        }
      } else if (editorRef.current) {
        // insertContent lands at the editor's current selection; onUpdate
        // propagates the resulting HTML back through onChange → setBody.
        editorRef.current.chain().focus().insertContent(bodyContent).run();
      } else {
        setBody((prev) => bodyContent + prev);
      }
    }

    if (template.identityId) {
      setSelectedIdentityId(template.identityId);
    }

    setShowTemplatePicker(false);
    notifyTemplateApplied(template);
  }, [mode, plainTextMode, signatureIdentity, signatureSeparatorEnabled, handleImageUpload]);

  useEffect(() => {
    const handleTemplateKey = (e: KeyboardEvent) => {
      // composedPath-based check so editing inside the QuotedHtml shadow
      // island doesn't trigger the picker (#654).
      if (isEditableEventTarget(e)) return;
      if (!templatesEnabled) return;
      if (isSingleKeyShortcutOff(e)) return;
      if (e.key === 't' && !e.ctrlKey && !e.metaKey && !e.altKey) {
        e.preventDefault();
        setShowTemplatePicker(true);
      }
    };
    window.addEventListener('keydown', handleTemplateKey);
    return () => window.removeEventListener('keydown', handleTemplateKey);
  }, [templatesEnabled]);

  const addFiles = useCallback(async (files: File[], opts?: { handedIn?: boolean }) => {
    if (!client || files.length === 0) return;
    // Files go to the account the message is written from. While its login
    // is not connected they go nowhere: another login's server is another one.
    if (!composerClientRef.current) {
      toast.error(tNotifications('not_connected'));
      return;
    }

    // Let plugins veto each upload before it's queued.
    const allowedFiles: File[] = [];
    for (const file of files) {
      const sniffed = emailHooks.onBeforeAttachmentUpload.size > 0 ? await sniffFile(file) : {};
      const ok = await emailHooks.onBeforeAttachmentUpload.intercept({
        name: file.name,
        type: file.type || 'application/octet-stream',
        size: file.size,
        ...sniffed,
      });
      if (ok) allowedFiles.push(file);
    }
    if (allowedFiles.length === 0) return;
    files = allowedFiles;

    // Refuse what the server would refuse after the upload (maxSizeUpload per
    // blob, maxSizeAttachmentsPerEmail per message) instead of failing late.
    const uploadClient = composerClientRef.current;
    const maxUpload = uploadClient.getMaxSizeUpload?.() ?? 0;
    const oversized = maxUpload > 0 ? files.find(f => f.size > maxUpload) : undefined;
    if (oversized) {
      toast.error(t('attachment_too_large', { name: oversized.name, max: formatFileSize(maxUpload) }));
      files = files.filter(f => f.size <= maxUpload);
    }
    const maxTotal = uploadClient.getMaxSizeAttachmentsPerEmail?.() ?? 0;
    if (maxTotal > 0) {
      let total = attachmentsRef.current.reduce((sum, att) => sum + (att.size || 0), 0);
      const fitting: File[] = [];
      for (const f of files) {
        if (total + f.size > maxTotal) continue;
        total += f.size;
        fitting.push(f);
      }
      if (fitting.length < files.length) {
        toast.error(t('attachments_total_too_large', { max: formatFileSize(maxTotal) }));
      }
      files = fitting;
    }
    if (files.length === 0) return;

    const newAttachments: ComposerAttachment[] = files.map(file => {
      const controller = new AbortController();
      return {
        file,
        name: file.name,
        type: file.type || 'application/octet-stream',
        size: file.size,
        uploading: true,
        abortController: controller,
      };
    });
    // Files handed in are where the composer starts, not an edit.
    if (opts?.handedIn) initialValuesRef.current.attachmentCount += newAttachments.length;
    setAttachments(prev => [...prev, ...newAttachments]);

    for (let i = 0; i < files.length; i++) {
      const file = files[i];
      const controller = newAttachments[i].abortController;
      try {
        if (controller?.signal.aborted) continue;
        
        const fileId = generateUUID();
        await fileStorage.saveFile(fileId, file);

        // Byte progress for the chip, from whichever transport moves the
        // bytes: the JMAP client below reports directly, a plugin offloading
        // via `api.http.post` reports through the staged-file-id registry
        // (it echoes `fileId` as `progressFileId`, see doHttpPost).
        const reportProgress = (loaded: number, total: number) => {
          if (total <= 0 || controller?.signal.aborted) return;
          const pct = Math.min(100, Math.floor((loaded / total) * 100));
          setAttachments(prev =>
            prev.map(att => (att.file === file ? { ...att, progress: pct } : att))
          );
        };
        const stopProgress = onUploadProgress(fileId, reportProgress);

        try {
          const transformed = await emailHooks.onBeforeBlobUpload.transform<unknown>(fileId);

          // A handler can offload the file elsewhere and hand back replacement
          // content instead of a file id. Drop the binary attachment and put the
          // replacement in the body.
          if (isExternalAttachmentResult(transformed)) {
            // `transformed.fileId` when the handler re-saved the staged file
            // under a new id; otherwise the id we handed it.
            await fileStorage.deleteFile(transformed.fileId ?? fileId);
            // The user may have removed the attachment while the handler was
            // offloading it - don't drop a link for a file they cancelled.
            if (controller?.signal.aborted) continue;
            setAttachments(prev => prev.filter(att => att.file !== file));
            // The ref, not the closure: the user may have switched format
            // while the handler was offloading the file.
            if (plainTextModeRef.current) {
              setBody(previous =>
                previous && !previous.endsWith('\n') ? `${previous}\n${transformed.text}` : previous + transformed.text
              );
            } else {
              // Never trust plugin markup in the document (or in the message the
              // user then sends); insert through the editor so it lands at the
              // caret rather than after the signature and quoted block.
              const html = sanitizePluginBodyHtml(transformed.html);
              if (!html) continue;
              if (editorRef.current) {
                editorRef.current.chain().focus().insertContent(html).run();
              } else {
                setBody(previous => previous + html);
              }
            }
            continue;
          }

          const newFileId = typeof transformed === 'string' ? transformed : fileId;

          const newFile = await fileStorage.getFile(newFileId) || file;

          // Passing the signal also makes cancel abort the transfer itself,
          // instead of only being checked once the upload has finished.
          // The staged copy is deleted only after the upload: in Firefox the
          // File read back from IndexedDB is backed by the stored record, and
          // deleting it first races the send - XHR then declares the full
          // Content-Length but sends 0 bytes, and nginx answers 400.
          let blobId: string;
          try {
            // The login may have gone since the files were added.
            const target = composerClientRef.current;
            if (!target) throw new Error('Not connected');
            ({ blobId } = await target.uploadBlob(newFile, {
              onProgress: reportProgress,
              signal: controller?.signal,
            }));
          } finally {
            await fileStorage.deleteFile(newFileId).catch(() => {});
          }

          if (controller?.signal.aborted) continue;
          setAttachments(prev =>
            prev.map(att =>
              att.file === file
                ? { ...att, blobId, uploading: false, abortController: undefined }
                : att
            )
          );
          emailHooks.onAfterAttachmentUpload.emit({
            name: file.name,
            type: file.type || 'application/octet-stream',
            size: file.size,
            blobId,
          });
        } finally {
          stopProgress();
        }
      } catch (error) {
        if (controller?.signal.aborted) continue;
        debug.error(`Failed to upload ${file.name}:`, error);
        // The error toast reads itself out (components/ui/toast.tsx).
        // Too many uploads says so, with when to try again.
        const reason = uploadRateLimitText(error);
        if (reason) toast.error(t('upload_failed', { filename: file.name }), reason);
        else toast.error(t('upload_failed', { filename: file.name }));

        setAttachments(prev =>
          prev.map(att =>
            att.file === file
              ? { ...att, uploading: false, error: true, abortController: undefined }
              : att
          )
        );
      }
    }
  }, [client, t, tNotifications, uploadRateLimitText]);

  useEffect(() => {
    if (!client || !initialFiles || initialFiles.length === 0 || attachedInitialFiles.has(initialFiles)) return;
    attachedInitialFiles.add(initialFiles);
    void addFiles(initialFiles, { handedIn: true });
  }, [client, initialFiles, addFiles]);

  // The Attach menu's recent files, in the desktop app (lib/desktop/recent-files.ts). The
  // shell reads the file; from there it's a file like one from the file dialog.
  const recentOffered = useRecentFilesOffered();
  // The largest recent file worth offering: what the server takes per file,
  // and what the app reads (compose-p3-18).
  const recentFileLimit = () => {
    const serverMax = composerClientRef.current?.getMaxSizeUpload?.() ?? 0;
    return serverMax > 0 ? Math.min(serverMax, RECENT_FILE_MAX_BYTES) : RECENT_FILE_MAX_BYTES;
  };
  const attachRecentFile = useCallback(async (file: DesktopRecentFile) => {
    const result = await readRecentFile(file.id);
    if (result.ok) {
      await addFiles([result.file]);
      return;
    }
    if (result.reason === 'missing') toast.error(tRecent('missing', { name: file.name }));
    else if (result.reason === 'too-large') toast.error(tRecent('too_large', { name: file.name, max: formatFileSize(RECENT_FILE_MAX_BYTES) }));
    else if (result.reason === 'failed') toast.error(tRecent('failed', { name: file.name }));
  }, [addFiles, tRecent]);

  const handleFileSelect = async (event: React.ChangeEvent<HTMLInputElement>) => {
    if (!event.target.files) return;
    await addFiles(Array.from(event.target.files));
    if (fileInputRef.current) {
      fileInputRef.current.value = '';
    }
  };

  const [isDraggingOver, setIsDraggingOver] = useState(false);
  const dragTimeoutRef = useRef<NodeJS.Timeout | null>(null);

  const clearDragState = useCallback(() => {
    if (dragTimeoutRef.current) clearTimeout(dragTimeoutRef.current);
    dragTimeoutRef.current = null;
    setIsDraggingOver(false);
  }, []);

  const resetDragTimeout = useCallback(() => {
    if (dragTimeoutRef.current) clearTimeout(dragTimeoutRef.current);
    dragTimeoutRef.current = setTimeout(clearDragState, 150);
  }, [clearDragState]);

  const isShellDrag = useIsShellDrag();
  const handleDragEnter = useCallback((e: React.DragEvent) => {
    if (isShellDrag(e)) return;
    e.preventDefault();
    e.stopPropagation();
    if (e.dataTransfer.types.includes('Files') || hasAttachmentDrag(Array.from(e.dataTransfer.types))) {
      setIsDraggingOver(true);
      resetDragTimeout();
    }
  }, [isShellDrag, resetDragTimeout]);

  const handleDragLeave = useCallback((e: React.DragEvent) => {
    if (isShellDrag(e)) return;
    e.preventDefault();
    e.stopPropagation();
    resetDragTimeout();
  }, [isShellDrag, resetDragTimeout]);

  const handleDragOver = useCallback((e: React.DragEvent) => {
    if (isShellDrag(e)) return;
    e.preventDefault();
    e.stopPropagation();
    resetDragTimeout();
  }, [isShellDrag, resetDragTimeout]);

  const removeAttachment = (index: number) => {
    const att = attachments[index];
    att?.abortController?.abort();
    setAttachments(prev => prev.filter((_, i) => i !== index));
  };

  // A chip opens a preview once it has content (local File or an uploaded
  // blob) and the type is previewable; never mid-upload.
  const canPreviewChip = (att: ComposerAttachment) => !att.uploading && !att.error
    && (!!att.file || !!att.blobId)
    && isFilePreviewable(att.name, att.type);
  // Renamed once it's there: not while it uploads, nor after it failed.
  const canRenameChip = (att: ComposerAttachment) => !att.uploading && !att.error;

  // The new name goes out with the message and into the draft; the content
  // and its type stay as they are.
  const renameAttachment = (index: number, name: string) => {
    const att = attachments[index];
    if (!att || !canRenameChip(att) || att.name === name) return;
    attachmentRenamedRef.current = true;
    changeVersionRef.current += 1;
    markEdited();
    setAttachments(prev => prev.map((a, i) => (i === index ? { ...a, name } : a)));
  };

  // Lets a plugin attach a file it has already uploaded to the JMAP server
  // (via api.jmap.uploadBlob) without going through the local file-picker /
  // drag-drop path - e.g. a plugin that browses an external WebDAV store and
  // offers "attach from there". No `file` is set, matching the existing
  // draft-part hydration path above (a blobId-only attachment is already a
  // supported shape, just never previously reachable from a plugin).
  // `sourceAccountId` (host only, api.files.attach): the login whose Files
  // hold the blob, so a draft sent from another login copies it over first.
  // `sourceJmapAccountId` comes with a drop from another Bulwark window,
  // where the blob may belong to a shared account of that login.
  const handlePluginAttachmentAdd = useCallback(async (raw: PluginAttachmentUpload, sourceAccountId?: string, sourceJmapAccountId?: string): Promise<boolean> => {
    // The values come from a plugin or another Bulwark window: check them,
    // and run the same intercept and size limit every other way of attaching
    // a file goes through.
    const upload = normalizePluginAttachment(raw);
    if (!upload) {
      debug.warn('email', 'Refused a malformed attachment', raw);
      return false;
    }
    const ok = await emailHooks.onBeforeAttachmentUpload.intercept({
      name: upload.name, type: upload.type, size: upload.size,
    });
    if (!ok) return false;
    const maxTotal = composerClient?.getMaxSizeAttachmentsPerEmail?.() ?? 0;
    const total = attachmentsRef.current.reduce((sum, att) => sum + (att.size || 0), 0);
    if (maxTotal > 0 && total + upload.size > maxTotal) {
      toast.error(t('attachments_total_too_large', { max: formatFileSize(maxTotal) }));
      return false;
    }
    setAttachments(prev => [...prev, {
      ...upload,
      ...(sourceAccountId ? { sourceAccountId } : {}),
      ...(sourceJmapAccountId ? { sourceJmapAccountId } : {}),
    }]);
    return true;
  }, [composerClient, t]);

  const handleDrop = useCallback((e: React.DragEvent) => {
    if (isShellDrag(e)) return;
    e.preventDefault();
    e.stopPropagation();
    clearDragState();
    const attachment = attachmentDragPayloadFromDataTransfer(e.dataTransfer);
    if (attachment) {
      void handlePluginAttachmentAdd(
        { blobId: attachment.blobId, name: attachment.name, type: attachment.type, size: attachment.size },
        attachment.sourceAccountId,
        attachment.sourceJmapAccountId,
      );
      return;
    }
    if (e.dataTransfer.files?.length) {
      addFiles(Array.from(e.dataTransfer.files));
    }
  }, [addFiles, clearDragState, handlePluginAttachmentAdd, isShellDrag]);
  // Stable props, so a re-render of the composer doesn't post them to the
  // plugin's iframe again.
  const pluginToolbarOffers = usePluginSlotOffers('composer-toolbar');
  // The plugin side panels fold when the composer gets too narrow for them.
  const [composerRootEl, setComposerRootEl] = useState<HTMLDivElement | null>(null);

  // The desktop app: files dropped or pasted anywhere on the window come here, if this one's on screen.
  const loadAttachmentForEdit = useCallback(async (att: ComposerAttachment): Promise<Blob> => {
    if (att.file) return att.file;
    // A forwarded part lives in its own login until the draft is saved through another.
    const owner = att.sourceAccountId && att.sourceAccountId !== composerAccountId
      ? useAuthStore.getState().getClientForAccount(att.sourceAccountId)
      : composerClient;
    if (!owner || !att.blobId) throw new Error('No content for this attachment');
    return owner.fetchBlob(att.blobId, att.name, att.type);
  }, [composerClient, composerAccountId]);
  const composerEdits = useComposerEdits<ComposerAttachment>({
    attachments,
    setAttachments,
    addFiles,
    load: loadAttachmentForEdit,
    account: composerAccountId ?? '',
    draftId,
    ownerAccountId: draftAccountId,
    repliesTo: mode === 'reply' || mode === 'replyAll' ? sourceEmailId : undefined,
    ready: !!client,
  });
  useEffect(() => setComposerFileTarget(
    (files) => void addFiles(files),
    () => !!composerRootEl?.isConnected && composerRootEl.getClientRects().length > 0,
    // The file drop overlay's "Insert into the message": the editor's own paste, so the
    // upload, the place and the question for a description are the same as pasting.
    {
      available: () => !!editorRef.current && !editorRef.current.isDestroyed,
      insert: (files) => {
        const editor = editorRef.current;
        if (!editor || editor.isDestroyed) return;
        const transfer = new DataTransfer();
        for (const file of files) transfer.items.add(file);
        editor.commands.focus();
        editor.view.dom.dispatchEvent(new ClipboardEvent('paste', { clipboardData: transfer, cancelable: true }));
      },
    },
  ), [addFiles, composerRootEl]);
  // The id plugins know this composer by (registered below, with the handle).
  const [pluginComposerId, setPluginComposerId] = useState<string | null>(null);
  // A reply under its message starts with its panels folded, and keeps what
  // the user does with them to itself (inline-reply).
  const pluginSidebars = useComposerSidebars(composerRootEl, pluginComposerId, { inline: docked || mvWindow?.variant === 'inline' });
  const pluginAttachmentSourceOffers = usePluginSlotOffers('composer-attachment-source');
  const hasAboveBodyOffers = usePluginSlotOffers('composer-above-body').length > 0;
  const hasBelowBodyOffers = usePluginSlotOffers('composer-below-body').length > 0;
  const hasLeftSidebarOffers = usePluginSlotOffers('composer-sidebar').length > 0;
  const hasRightSidebarOffers = usePluginSlotOffers('composer-sidebar-right').length > 0;
  const hasSidebarOffers = hasLeftSidebarOffers || hasRightSidebarOffers;
  // Plugin entries make the Send and Attach buttons menus even where the app
  // itself has nothing else to put there.
  const hasSendMenuActions = usePluginActions('composer-send-menu').length > 0;
  // With nothing but "Schedule send" in Send's menu, the arrow opens the
  // schedule dialog itself: a menu with one item was one click too many.
  const sendArrowSchedules = !hasSendMenuActions && !!composerClient?.hasDelayedSend();
  const handleSendArrow = (e: React.MouseEvent<HTMLElement>) => {
    if (sendArrowSchedules) openScheduleDialog();
    else toggleSendMenu(e);
  };
  const hasAttachMenuActions = usePluginActions('composer-attach-menu').length > 0;
  // Ticked plugin options count in the Options button's badge like the app's own.
  const pluginOptionsOn = usePluginActions('composer-options-menu').filter((a) => a.checked).length;

  // Files from the Files app are already blobs on the server, so they are
  // attached by blobId with no download or upload (#1179). Stalwart resolves a
  // FileNode's blob in Email/set for its owner and for anyone it is shared
  // with. The same checks as for a local file still apply.
  const handleFilesPicked = useCallback(async (nodes: FileNode[]) => {
    const picker = filesPicker;
    setFilesPicker(null);
    if (!picker) return;

    let picked: FileNode[] = [];
    for (const node of nodes) {
      const ok = await emailHooks.onBeforeAttachmentUpload.intercept({
        name: node.name,
        type: node.type || 'application/octet-stream',
        size: node.size,
      });
      if (ok && node.blobId) picked.push(node);
    }
    const maxTotal = picker.client.getMaxSizeAttachmentsPerEmail?.() ?? 0;
    if (maxTotal > 0) {
      let total = attachmentsRef.current.reduce((sum, att) => sum + (att.size || 0), 0);
      const fitting = picked.filter(node => {
        if (total + node.size > maxTotal) return false;
        total += node.size;
        return true;
      });
      if (fitting.length < picked.length) {
        toast.error(t('attachments_total_too_large', { max: formatFileSize(maxTotal) }));
      }
      picked = fitting;
    }
    if (picked.length === 0) return;

    setAttachments(prev => [
      ...prev,
      ...picked.map((node): ComposerAttachment => ({
        name: node.name,
        type: node.type || 'application/octet-stream',
        size: node.size,
        blobId: node.blobId!,
        sourceAccountId: picker.accountId,
      })),
    ]);
  }, [filesPicker, t]);

  // Inline preview for composer attachments, reusing the message viewer's
  // FilePreviewModal (so previewability and the open-in-new-tab safety gate are
  // handled there). Prefer the local File - no network - and fall back to the
  // uploaded blob (forwarded attachments, which carry only a blobId).
  const getPreviewAttachmentContent = useCallback(async () => {
    if (!previewAttachment) throw new Error('No attachment selected');
    if (previewAttachment.file) {
      return {
        blob: previewAttachment.file,
        contentType: previewAttachment.type || previewAttachment.file.type || 'application/octet-stream',
      };
    }
    if (composerClient && previewAttachment.blobId) {
      const blob = await composerClient.fetchBlob(previewAttachment.blobId, previewAttachment.name, previewAttachment.type);
      return { blob, contentType: previewAttachment.type || blob.type || 'application/octet-stream' };
    }
    throw new Error('No attachment content available');
  }, [previewAttachment, composerClient]);

  const handlePreviewAttachmentDownload = useCallback(async () => {
    if (!previewAttachment) return;
    if (previewAttachment.file) {
      // Asks the active account's device policy, as the preview's Download button does.
      saveBlobAs(previewAttachment.file, previewAttachment.name, { kind: 'attachment', subject: null });
      return;
    }
    if (composerClient && previewAttachment.blobId) {
      await composerClient.downloadBlob(previewAttachment.blobId, previewAttachment.name, previewAttachment.type);
    }
  }, [previewAttachment, composerClient]);

  // Auto-save draft functionality
  const draftRecipients = () => ({
    toAddresses: expandRecipients(withInput(to, toInput)).map(r => formatRecipient(r.name, r.email)),
    ccAddresses: expandRecipients(withInput(cc, ccInput)).map(r => formatRecipient(r.name, r.email)),
    bccAddresses: expandRecipients(withInput(bcc, bccInput)).map(r => formatRecipient(r.name, r.email)),
  });

  const draftHasContent = (toAddresses: string[]) =>
    !!toAddresses.length || !!subject || !!(plainTextMode ? body.trim() : htmlToPlainText(body).trim());

  const draftAttachmentSources = () => attachmentsRef.current
    .filter((att): att is ComposerAttachment & { blobId: string } => !!att.blobId && !att.uploading);

  // cid/disposition keep restored inline parts matched to the body's references.
  const draftAttachments = (sources = draftAttachmentSources()) => sources
    .map(att => ({
      blobId: att.blobId,
      name: att.name,
      type: att.type,
      size: att.size,
      ...(att.cid ? { cid: att.cid } : {}),
      ...(att.disposition ? { disposition: att.disposition } : {}),
    }));

  // What a saved draft holds, as of now. No awaits: a closing window has none to spare.
  const draftContent = (attachmentSources = draftAttachmentSources()) => {
    // A draft has to carry the signature just like a sent mail does. It is
    // otherwise only appended at send time, so every body the signature was
    // never embedded into - a reply/forward with the default "below quote"
    // position, or an identity whose signature the composer only previewed
    // below the editor - was saved without it (#823). Embed the *marked-up*
    // form so re-opening the draft round-trips the signature as one block and
    // signatureAlreadyInBody sees it instead of appending a second copy.
    const draftSignatureHtml = signatureAlreadyInBody || !autoSignatureEnabled
      ? ''
      : buildEmbeddedSignatureHtml(signatureIdentity, {
          embed: true,
          separator: signatureSeparatorEnabled,
        });
    const draftHtmlBody = plainTextMode ? undefined : `${body}${draftSignatureHtml}`;
    const draftTextBody = plainTextMode
      ? (signatureAlreadyInBody || !autoSignatureEnabled
          ? body
          : appendPlainTextSignature(body, signatureIdentity, { separator: signatureSeparatorEnabled }))
      : htmlToPlainText(draftHtmlBody!, imageAltText);

    return { uploadedAttachments: draftAttachments(attachmentSources), draftHtmlBody, draftTextBody };
  };

  // Get the selected identity or primary identity
  // Generate sub-addressed email if tag is set
  const draftSender = () => {
    const identityFromEmail = currentIdentity?.email
      ? subAddressTag
        ? generateSubAddress(currentIdentity.email, subAddressTag, subAddressDelimiter)
        : currentIdentity.email
      : undefined;
    const fromEmail = (fromOverrideEnabled && fromOverrideEmail.trim())
      ? fromOverrideEmail.trim()
      : identityFromEmail;
    const fromName = (fromOverrideEnabled && fromOverrideEmail.trim())
      ? (fromOverrideName.trim() || undefined)
      : (currentIdentity?.name || undefined);
    return { fromEmail, fromName };
  };

  // The save below, for another window to make as this one closes. Null with nothing to save.
  rescueRequestRef.current = () => {
    const { toAddresses, ccAddresses, bccAddresses } = draftRecipients();
    if (!draftHasContent(toAddresses)) return null;
    const { uploadedAttachments, draftHtmlBody, draftTextBody } = draftContent();
    const { fromEmail, fromName } = draftSender();
    const login = loginFor(currentIdentityParts.localAccountId);
    const previousLogin = draftLocalAccountIdRef.current;
    // A version saved through another login can't be replaced from this one.
    const replaces = !previousLogin || previousLogin === login;
    return {
      localAccountId: login,
      to: toAddresses,
      subject,
      body: draftTextBody,
      cc: ccAddresses,
      bcc: bccAddresses,
      identityId: currentIdentityRawId,
      fromEmail,
      draftId: replaces ? draftIdRef.current || undefined : undefined,
      attachments: uploadedAttachments,
      fromName,
      htmlBody: draftHtmlBody,
      inReplyTo: replyThreadingHeaders?.inReplyTo,
      references: replyThreadingHeaders?.references,
      options: {
        priority,
        previousDraftAccountId: replaces ? draftAccountIdRef.current : undefined,
        classification: classificationRef.current.draftChoice,
      },
      state: snapshotStateRef.current(),
    };
  };

  // `auto`: the debounced save while typing. Only that one may be skipped
  // by a plugin; saves on close and before send always run, or the text
  // would be lost.
  const saveDraftOnce = async (auto = false): Promise<string | null> => {
    if (!client || !composerClient) return null;
    const versionAtStart = changeVersionRef.current;

    const { toAddresses, ccAddresses, bccAddresses } = draftRecipients();

    if (!draftHasContent(toAddresses)) {
      return null;
    }

    const attachmentSources = draftAttachmentSources();
    const { uploadedAttachments, draftHtmlBody, draftTextBody } = draftContent(attachmentSources);
    const { fromEmail, fromName } = draftSender();

    // Create a hash of current data to compare with last saved. Hashing the
    // composed bodies (not the raw editor body) means a signature that changed
    // under an unchanged body - switching identity, toggling the separator -
    // still triggers a re-save.
    // blobIds are deliberately left out of the attachment hash: after every
    // save, draft-part blobIds are re-resolved against the newly created
    // draft version (below), and hashing them would mark each save dirty
    // again - an endless save loop. Name+type+size identifies an attachment
    // for change detection.
    const currentData = JSON.stringify({ to: toAddresses, cc: ccAddresses, bcc: bccAddresses, subject, body: draftHtmlBody ?? draftTextBody, attachments: uploadedAttachments.map(({ name, type, size, cid }) => ({ name, type, size, cid })), identityId: selectedIdentityId, fromEmail, subAddressTag, priority, tags: [...selectedTagIds].sort() });

    // Only save if data has changed
    if (currentData === lastSavedDataRef.current) {
      if (draftIdRef.current) savedVersionRef.current = versionAtStart;
      return draftIdRef.current;
    }

    setSaveStatus('saving');

    try {
      const previousDraftId = draftIdRef.current;
      const previousDraftAccountId = draftAccountIdRef.current;
      const previousDraftLogin = draftLocalAccountIdRef.current;
      const savingLogin = loginFor(currentIdentityParts.localAccountId);
      const hookAttachmentSources = emailHooks.onBeforeDraftAutoSave.size > 0
        ? new Map<string, ComposerAttachment>()
        : undefined;
      let savedDraft : AlmostSavedDraft = {
       to: toAddresses,
        // Save an empty subject as empty. A "(No Subject)" placeholder here
        // came back as a real subject on reopen, and Send then skipped the
        // empty-subject warning (#1189).
        subject,
        body: draftTextBody,
        cc: ccAddresses,
        bcc: bccAddresses,
        identityId: currentIdentityRawId,
        fromEmail,
        draftId: previousDraftId || undefined,
        attachments: hookAttachmentSources
          ? uploadedAttachments.map((att, index) => {
              const draftAttachmentId = generateUUID();
              hookAttachmentSources.set(draftAttachmentId, attachmentSources[index]);
              return { ...att, draftAttachmentId };
            })
          : uploadedAttachments,
        fromName,
        htmlBody: draftHtmlBody
      }
      if (hookAttachmentSources) {
        const outcome = await emailHooks.onBeforeDraftAutoSave.interceptWithValue(
          savedDraft,
          (result) => (result && typeof result === 'object' ? result as typeof savedDraft : undefined),
          { timeoutMs: DRAFT_HOOK_TIMEOUT_MS },
        );
        if (!outcome.allowed && auto) {
          // Skipped: leave lastSavedDataRef alone so the next save retries.
          setSaveStatus('idle');
          return draftIdRef.current;
        }
        if (outcome.allowed) savedDraft = outcome.value;
      }
      // The previous version was saved through another login - From has been
      // switched to another account's identity since. The saving login would
      // destroy whatever has its id on its own server, so that version goes
      // through its own login, once the new one exists.
      const replacedElsewhere = !!savedDraft.draftId && !!previousDraftLogin && previousDraftLogin !== savingLogin;

      // Use the JMAP client and raw identity id for the *owning* account
      // - falls back to active client for single-account / same-account
      // identities. See `composerClient` derivation above. Within that login
      // the draft goes to the account owning the From identity (a group's own
      // Drafts), and the replaced version is destroyed where it lives (#1090).
      const draftAccountId = composerClient.resolveSendAccountId
        ? await composerClient.resolveSendAccountId(savedDraft.fromEmail)
        : undefined;
      const copiedBlobIds = hookAttachmentSources ? new Map<string, string>() : undefined;
      try {
        await rehomeForeignBlobs(draftAccountId ?? composerClient.getAccountId?.(), undefined, copiedBlobIds);
      } catch (error) {
        // The save below then fails with blobNotFound and reports it.
        debug.warn('email', 'Failed to copy forwarded parts to the sending account:', error);
      }
      const savedAttachments = hookAttachmentSources && copiedBlobIds
        ? savedDraft.attachments?.map(({ draftAttachmentId, ...att }) => {
            if (!copiedBlobIds.size) return att;
            const source = draftAttachmentId ? hookAttachmentSources.get(draftAttachmentId) : undefined;
            if (source) {
              const copied = source.blobId === att.blobId ? copiedBlobIds.get(attachmentBlobKey(source)) : undefined;
              return copied ? { ...att, blobId: copied } : att;
            }

            // Older hooks may rebuild the attachment without its ID. Only
            // use the raw blob ID if the possible sources agree on the result.
            const resolvedBlobIds = new Set(attachmentSources
              .filter(part => part.blobId === att.blobId)
              .map(part => copiedBlobIds.get(attachmentBlobKey(part)) ?? part.blobId));
            if (resolvedBlobIds.size > 1) {
              throw new Error('Draft hooks must preserve draftAttachmentId for attachments with the same blob ID across accounts');
            }
            const [blobId = att.blobId] = resolvedBlobIds;
            return { ...att, blobId };
          })
        : draftAttachments();
      const savedDraftId = await composerClient.createDraft(
        savedDraft.to,
        savedDraft.subject,
        savedDraft.body,
        savedDraft.cc,
        savedDraft.bcc,
        savedDraft.identityId,
        savedDraft.fromEmail,
        replacedElsewhere ? undefined : savedDraft.draftId,
        savedAttachments,
        savedDraft.fromName,
        savedDraft.htmlBody,
        replyThreadingHeaders?.inReplyTo,
        replyThreadingHeaders?.references,
        { priority, accountId: draftAccountId, previousDraftAccountId: replacedElsewhere ? undefined : previousDraftAccountId, classification: classificationRef.current.draftChoice, ...(selectedTagIds.length > 0 ? { keywords: selectedTagIds.map((id) => KEYWORD_PREFIX + id) } : {}) },
      );
      if (replacedElsewhere) {
        if (isStandInId(savedDraftId) && savingLogin) {
          // The new version is only on this device: the old one stays until it's up.
          await noteDraftReplacedElsewhere(savingLogin, savedDraftId, { login: previousDraftLogin!, jmap: previousDraftAccountId, id: savedDraft.draftId! });
        } else {
          await removeDraftVersion(savedDraft.draftId!, previousDraftLogin, previousDraftAccountId);
        }
      }

      // Update the ref synchronously so a queued save sees the new id and
      // doesn't try to destroy the just-replaced draft. The new version is in
      // the account owning the From identity, through the saving login.
      draftIdRef.current = savedDraftId;
      draftAccountIdRef.current = draftAccountId;
      draftLocalAccountIdRef.current = savingLogin;
      // Before a save's promise settles: quitting waits for it, then keeps this list.
      noteOpenDraft(effectiveSessionKey, { draftId: savedDraftId, localAccountId: savingLogin ?? useAuthStore.getState().activeAccountId, ownerAccountId: draftAccountId });
      setDraftId(savedDraftId);
      setDraftAccountId(draftAccountId);
      setDraftLocalAccountId(savingLogin);
      lastSavedDataRef.current = currentData;
      savedVersionRef.current = versionAtStart;

      // Re-point every saved attachment at the matching part (by name+size)
      // of the version just created. Parts hydrated from a previous draft
      // version died when that version was destroyed (#849), and an upload's
      // own blobId expires after the server's upload TTL (RFC 8620 §6.1), so
      // a message written for longer failed to save or send with
      // blobNotFound (#1243).
      // A part lives as long as its draft version does.
      // The name each part was saved under: a chip renamed while the save ran
      // still matches its part.
      const savedNames = new Map(savedAttachments?.map(att => [att.blobId, att.name]));
      if (savedNames.size) {
        try {
          const freshDraft = await composerClient.getEmail(savedDraftId, draftAccountId);
          const freshParts = (freshDraft?.attachments ?? []).filter(p => !!p.blobId);
          if (freshParts.length) {
            const remap = (list: ComposerAttachment[]): ComposerAttachment[] => {
              const claimed = new Set<number>();
              return list.map(att => {
                // Uploads that finished during the save are not in this version.
                if (!att.blobId || att.uploading || !savedNames.has(att.blobId)) return att;
                const savedName = savedNames.get(att.blobId) ?? att.name;
                const idx = freshParts.findIndex((p, i) =>
                  !claimed.has(i) && (p.name || unnamedAttachmentName(p.type)) === savedName && p.size === att.size);
                if (idx === -1) return att;
                claimed.add(idx);
                return { ...att, blobId: freshParts[idx].blobId, fromDraftPart: true };
              });
            };
            // Ref first, synchronously: a send that awaited this save reads
            // attachmentsRef immediately, before React re-renders.
            attachmentsRef.current = remap(attachmentsRef.current);
            setAttachments(remap);
          }
        } catch (err) {
          // Keep the old blobIds: with create-before-destroy the next save
          // fails loudly instead of losing the draft.
          debug.warn('email', 'Failed to re-resolve draft attachment blobs:', err);
        }
      }

      setSavedOnDevice(isStandInId(savedDraftId));
      setSaveStatus('saved');
      saveFailedRef.current = false;
      lastDraftIdRef.current = savedDraftId;
      draftSaved(savedDraftId, savedDraft.subject);

      // Reset status after 2 seconds
      setTimeout(() => setSaveStatus('idle'), 2000);

      return savedDraftId;
    } catch (error) {
      console.error('Failed to save draft:', error);
      // A null return means both "nothing worth saving" and "the save broke",
      // so the outcome is recorded here for callers that have to tell them
      // apart - closing the composer on a failed save is worth a warning.
      saveFailedRef.current = true;
      setSaveStatus('error');
      setTimeout(() => setSaveStatus('idle'), 3000);
      return null;
    }
  };

  // Serialize saves: each call waits for the previous in-flight save before
  // running. This prevents the autosave timer and the send button from
  // racing two `Email/set { destroy, create }` requests against the same
  // draftId, which left orphan drafts and (when EmailSubmission failed)
  // looked like "send didn't happen" (#303).
  const saveDraft = (opts: { auto?: boolean; announce?: boolean } = {}): Promise<string | null> => {
    const previous = inflightSaveRef.current;
    const promise = (async (): Promise<string | null> => {
      if (previous) {
        try { await previous; } catch { /* prior failure already reported */ }
      }
      const id = await saveDraftOnce(!!opts.auto);
      // Only the save the user asked for is read out: autosave would say it
      // every minute, and the save before sending is followed by "Sent".
      if (opts.announce && id && !saveFailedRef.current) announceStatus(t('draft_saved'));
      if (id && !saveFailedRef.current) ownWindowRef.current?.onDraftSaved?.(id, { accountId: draftAccountIdRef.current, localAccountId: draftLocalAccountIdRef.current });
      return id;
    })();
    inflightSaveRef.current = promise;
    promise.finally(() => {
      if (inflightSaveRef.current === promise) {
        inflightSaveRef.current = null;
      }
    });
    return promise;
  };

  // Keep saveDraftRef pointing to latest saveDraft
  saveDraftRef.current = saveDraft;

  // An automatic sign-out saves what the server doesn't have yet, with the
  // same save the close and send paths use. A send in flight goes first:
  // the sign-out waits for it (within its own time limit), and a message
  // that went out needs no draft. A save the server refused throws, so the
  // login page can say a draft wasn't saved.
  useEffect(() => registerComposeFlush(async () => {
    while (isSendingRef.current) await new Promise((resolve) => setTimeout(resolve, SEND_WAIT_POLL_MS));
    if (sentRef.current || uneditedRef.current) return;
    const unsaved = changeVersionRef.current !== savedVersionRef.current || saveFailedRef.current;
    if (!unsaved) return;
    if (saveTimeoutRef.current) {
      clearTimeout(saveTimeoutRef.current);
      saveTimeoutRef.current = null;
    }
    await saveDraftRef.current();
    if (saveFailedRef.current) throw new Error('The draft was not saved');
  }), []);

  // Where this composer's text is, for the app lock.
  useEffect(() => registerComposeSnapshot({
    ownWindow: !!ownWindowRef.current,
    state: () => (sentRef.current || uneditedRef.current ? null : snapshotStateRef.current()),
    draft: () => (draftIdRef.current && !sentRef.current
      ? { draftId: draftIdRef.current, localAccountId: draftLocalAccountIdRef.current, ownerAccountId: draftAccountIdRef.current }
      : null),
  }), []);

  // The draft as plugins see it: onDraftChange, the frames above and below
  // the body, and clicks on plugin entries in the Send menu.
  const draftSnapshot = () => ({
    to: withInput(to, toInput).map(r => formatRecipient(r.name, r.email)),
    cc: withInput(cc, ccInput).map(r => formatRecipient(r.name, r.email)),
    bcc: withInput(bcc, bccInput).map(r => formatRecipient(r.name, r.email)),
    subject,
    htmlBody: plainTextMode ? '' : body,
    textBody: plainTextMode ? body : htmlToPlainText(body),
    identityId: selectedIdentityId || '',
    attachments: attachments
      .filter(a => a.blobId && !a.uploading && !a.error)
      .map(a => ({ name: a.name, type: a.type || 'application/octet-stream', size: a.size })),
  });
  const draftSnapshotRef = useRef(draftSnapshot);
  draftSnapshotRef.current = draftSnapshot;

  // composer-above-body / composer-below-body get the draft when they appear
  // and then 2 seconds after the last change, like onDraftChange: a new prop
  // object on every keystroke would post the whole body into their iframes.
  const wantsPluginDraft = hasAboveBodyOffers || hasBelowBodyOffers || hasSidebarOffers;
  const [pluginDraft, setPluginDraft] = useState<ReturnType<typeof draftSnapshot> | null>(null);
  const pluginDraftShownRef = useRef(false);
  useEffect(() => {
    if (!wantsPluginDraft) {
      pluginDraftShownRef.current = false;
      return;
    }
    if (!pluginDraftShownRef.current) {
      pluginDraftShownRef.current = true;
      setPluginDraft(draftSnapshotRef.current());
      return;
    }
    const timer = setTimeout(() => setPluginDraft(draftSnapshotRef.current()), 2000);
    return () => clearTimeout(timer);
  }, [wantsPluginDraft, toStr, ccStr, bccStr, subject, body, plainTextMode, selectedIdentityId, attachments]);
  // Plugins write into the message through these (slot props, gated by the
  // catalogue): plain text at the caret, replacing the selection, so a
  // rewrite of a selected paragraph is one call and Ctrl+Z takes it back in
  // the rich editor. Stable, so the slot iframes don't get new props.
  const pluginInsertText = useCallback((value: unknown) => {
    if (typeof value !== 'string' || value.length === 0 || value.length > MAX_PLUGIN_INSERT_LENGTH) return false;
    if (plainTextModeRef.current) {
      const textarea = bodyRef.current;
      if (!textarea) return false;
      const start = textarea.selectionStart ?? textarea.value.length;
      const end = textarea.selectionEnd ?? start;
      setBody((prev) => prev.slice(0, start) + value + prev.slice(end));
      requestAnimationFrame(() => {
        textarea.focus();
        textarea.setSelectionRange(start + value.length, start + value.length);
      });
      return true;
    }
    const editor = editorRef.current;
    if (!editor) return false;
    const html = value.split(/\r?\n\r?\n/).map((para) => `<p>${escapeHtml(para).replace(/\r?\n/g, '<br>')}</p>`).join('');
    editor.chain().focus().insertContent(html).run();
    return true;
  }, []);
  const pluginSelectedText = useCallback(() => {
    if (plainTextModeRef.current) {
      const textarea = bodyRef.current;
      if (!textarea) return '';
      return textarea.value.slice(textarea.selectionStart ?? 0, textarea.selectionEnd ?? 0);
    }
    const editor = editorRef.current;
    if (!editor) return '';
    const { from, to } = editor.state.selection;
    return editor.state.doc.textBetween(from, to, '\n\n');
  }, []);
  // Plugins read and change this message through api.composer, with the id
  // this composer hands out in its action clicks and slot props (see
  // composer-registry.ts). The rich editor is changed only through its own
  // transactions, so one Ctrl+Z takes an edit back; the user's own text ends
  // at the signature and the quote (composer-edit.ts).
  const pluginEditOptsRef = useRef<OwnTextOptions & { signature: string }>({ signature: '' });
  pluginEditOptsRef.current = {
    replyLike: mode === 'reply' || mode === 'replyAll' || mode === 'forward',
    forwardedSeparator: tQuote('forwarded_separator'),
    signature: getPlainTextSignature(signatureIdentity),
  };
  const pluginAttachRef = useRef(handlePluginAttachmentAdd);
  pluginAttachRef.current = handlePluginAttachmentAdd;
  const pluginAttachmentIdsRef = useRef(new WeakMap<ComposerAttachment, string>());
  // Read live draft data without re-registering the composer on every edit.
  const pluginData = {
    readMetadata: () => {
      const draft = draftSnapshotRef.current();
      return {
        subject: draft.subject, to: draft.to, cc: draft.cc, bcc: draft.bcc,
        accountKey: composerAccountId ?? '', identityId: draft.identityId,
        pending: attachmentsRef.current.some(att => att.uploading || att.error || !att.blobId),
        attachments: attachmentsRef.current.flatMap(att => {
          if (!att.blobId || att.uploading || att.error) return [];
          const id = pluginAttachmentIdsRef.current.get(att) ?? generateUUID();
          pluginAttachmentIdsRef.current.set(att, id);
          return [{ id, name: att.name, type: att.type || 'application/octet-stream', size: att.size }];
        }),
      };
    },
    readAttachment: async (attachmentId: string) => {
      const file = attachmentsRef.current.find(att => pluginAttachmentIdsRef.current.get(att) === attachmentId && !att.uploading && !att.error);
      if (!file?.blobId) throw new Error('attachment_unavailable');
      let owner = composerClient;
      if (file.sourceAccountId && file.sourceAccountId !== composerAccountId) owner = useAuthStore.getState().getClientForAccount(file.sourceAccountId) ?? null;
      if (!owner) throw new Error('attachment_unavailable');
      const blob = await owner.fetchBlob(file.blobId, file.name, file.type);
      if (blob.size > MAX_PLUGIN_FETCH_BYTES) throw new Error('composer.readAttachment: attachment exceeds 25 MiB');
      return { name: file.name, type: file.type || blob.type, size: blob.size, data: await blob.arrayBuffer() };
    },
  };
  const pluginDataRef = useRef(pluginData);
  pluginDataRef.current = pluginData;
  useEffect(() => {
    const plainRange = (value: string) => plainOwnRange(value, pluginEditOptsRef.current);
    const { id, unregister } = registerComposer({
      readMetadata: () => pluginDataRef.current.readMetadata(),
      readAttachment: (attachmentId) => pluginDataRef.current.readAttachment(attachmentId),
      readBody: () => {
        if (plainTextModeRef.current) {
          const value = bodyRef.current?.value ?? '';
          const { from, to } = plainRange(value);
          const text = value.slice(from, to);
          return { text, html: textToEditorHtml(text) };
        }
        const editor = editorRef.current;
        return editor ? readOwnContent(editor, pluginEditOptsRef.current) : { html: '', text: '' };
      },
      readSelection: () => {
        if (plainTextModeRef.current) {
          const textarea = bodyRef.current;
          const text = textarea ? textarea.value.slice(textarea.selectionStart ?? 0, textarea.selectionEnd ?? 0) : '';
          return { text, html: textToEditorHtml(text), empty: text.length === 0 };
        }
        const editor = editorRef.current;
        return editor ? readEditorSelection(editor) : { html: '', text: '', empty: true };
      },
      replaceBody: (html, text) => {
        if (plainTextModeRef.current) {
          const textarea = bodyRef.current;
          if (!textarea) return false;
          const { from, to } = plainRange(textarea.value);
          return replaceTextareaRange(textarea, from, to, text);
        }
        const editor = editorRef.current;
        return !!editor && replaceOwnContent(editor, html, pluginEditOptsRef.current);
      },
      replaceSelection: (html, text, { below }) => {
        if (plainTextModeRef.current) {
          const textarea = bodyRef.current;
          if (!textarea) return false;
          const start = textarea.selectionStart ?? textarea.value.length;
          const end = textarea.selectionEnd ?? start;
          return below
            ? replaceTextareaRange(textarea, end, end, `\n\n${text}`)
            : replaceTextareaRange(textarea, start, end, text);
        }
        const editor = editorRef.current;
        return !!editor && replaceEditorSelection(editor, html, { below });
      },
      setSubject: (text) => {
        // Typed into the field, so Ctrl+Z there takes it back; the subject
        // state follows through the field's input event, and the draft saves
        // as after typing. The body keeps focus and caret when it had them.
        const editor = editorRef.current;
        const editorFocused = !plainTextModeRef.current && !!editor && !editor.isDestroyed && editor.isFocused;
        const textarea = plainTextModeRef.current ? bodyRef.current : null;
        const textareaFocused = !!textarea && document.activeElement === textarea;
        const caret = textarea ? [textarea.selectionStart ?? 0, textarea.selectionEnd ?? 0] as const : null;
        const input = subjectInputRef.current;
        if (!input || !replaceInputText(input, text)) {
          // No subject line on screen (a docked reply): the value only.
          setSubject(text);
          return true;
        }
        if (editorFocused) editor.commands.focus();
        else if (textareaFocused && textarea && caret) {
          textarea.focus({ preventScroll: true });
          textarea.setSelectionRange(caret[0], caret[1]);
        }
        return true;
      },
      attach: (file) => pluginAttachRef.current(file as PluginAttachmentUpload),
      attachFile: ({ sourceAccountId, ...file }) => pluginAttachRef.current(file as PluginAttachmentUpload, sourceAccountId),
    });
    setPluginComposerId(id);
    return unregister;
  }, []);

  // Parameters for plugins from the link this message came from, once per
  // composer, when the plugins have started.
  const linkParamsRef = useRef(initialData?.linkParams);
  useEffect(() => {
    const params = linkParamsRef.current;
    if (!pluginComposerId || !params) return;
    linkParamsRef.current = undefined;
    void deliverLinkParams(pluginComposerId, params, whenPluginsStarted);
  }, [pluginComposerId]);

  // The selected text of the message, for the plugin frames around it and
  // the panels beside it (an assistant works on what the user highlights).
  // Read from the editor's own selection state, which stays put while the
  // user clicks into a panel, and sent only when it changed, a moment after
  // the last change: a prop object per caret move would flood the frames.
  const wantsPluginSelection = wantsPluginDraft;
  const [pluginSelection, setPluginSelection] = useState<{ text: string; empty: boolean }>(EMPTY_SELECTION);
  const [pluginEditor, setPluginEditor] = useState<Editor | null>(null);
  // One callback for the composer's life: the editor reports itself ready
  // whenever this changes, and every report now sets state, so a new arrow
  // per render would report, render and report again without end.
  const handleEditorReady = useCallback((ed: Editor) => {
    editorRef.current = ed;
    setPluginEditor(ed);
    if (!replyFocusedRef.current && (mode === 'reply' || mode === 'replyAll')) {
      replyFocusedRef.current = true;
      ed.commands.focus('start');
    } else if (!replyFocusedRef.current && mode === 'compose' && addressedAtStartRef.current) {
      replyFocusedRef.current = true;
      // Without a view yet there's nothing to check the user's own focus against.
      const dom = ed.view?.dom as HTMLElement | undefined;
      if (!dom || focusUnlessMoved(dom)) ed.commands.focus('start');
    }
  }, [mode]);
  useEffect(() => {
    if (!wantsPluginSelection) return;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const publish = () => {
      timer = null;
      let next: { text: string; empty: boolean } = EMPTY_SELECTION;
      if (plainTextModeRef.current) {
        const textarea = bodyRef.current;
        if (textarea) {
          const text = textarea.value.slice(textarea.selectionStart ?? 0, textarea.selectionEnd ?? 0);
          next = text ? { text, empty: false } : EMPTY_SELECTION;
        }
      } else if (pluginEditor) {
        const { text, empty } = readEditorSelection(pluginEditor);
        next = empty ? EMPTY_SELECTION : { text, empty: false };
      }
      setPluginSelection((prev) => (prev.empty === next.empty && prev.text === next.text ? prev : next));
    };
    const schedule = () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(publish, PLUGIN_SELECTION_DELAY_MS);
    };
    // The textarea has no selection event of its own that covers the
    // keyboard; the document's selectionchange fires for it.
    const onDocumentSelection = () => {
      if (plainTextModeRef.current && document.activeElement === bodyRef.current) schedule();
    };
    document.addEventListener('selectionchange', onDocumentSelection);
    pluginEditor?.on('selectionUpdate', schedule);
    publish();
    return () => {
      if (timer) clearTimeout(timer);
      document.removeEventListener('selectionchange', onDocumentSelection);
      pluginEditor?.off('selectionUpdate', schedule);
    };
  }, [wantsPluginSelection, pluginEditor, plainTextMode]);

  // Proofreading: checker plugins underline mistakes while the user types
  // (components/email/proofreading). The browser's own spell check steps
  // back while one checks spelling, and the text carries its language.
  const uiLocale = useLocale();
  const writingLanguage = useSettingsStore((s) => s.writingLanguage);
  const textLang = writingLanguage && writingLanguage !== 'auto' ? writingLanguage : uiLocale;
  // The desktop app's spellcheck follows what's being written.
  useEffect(() => {
    noteComposerLanguage(effectiveSessionKey, textLang);
    return () => noteComposerLanguage(effectiveSessionKey, null);
  }, [effectiveSessionKey, textLang]);
  const proofreading = useProofreading({
    composerId: pluginComposerId,
    sessionKey: effectiveSessionKey,
    editor: pluginEditor,
    textareaRef: bodyRef,
    plainTextMode,
    ownOptions: pluginEditOptsRef,
  });

  const pluginDraftProps = useMemo(
    () => ({ draft: pluginDraft, selection: pluginSelection, insertText: pluginInsertText, getSelectedText: pluginSelectedText, composerId: pluginComposerId }),
    [pluginDraft, pluginSelection, pluginInsertText, pluginSelectedText, pluginComposerId],
  );
  const pluginSidebarLeftProps = useMemo(
    () => ({ draft: pluginDraft, selection: pluginSelection, composerId: pluginComposerId, focusRequest: pluginSidebars.focusRequests.left }),
    [pluginDraft, pluginSelection, pluginComposerId, pluginSidebars.focusRequests.left],
  );
  const pluginSidebarRightProps = useMemo(
    () => ({ draft: pluginDraft, selection: pluginSelection, composerId: pluginComposerId, focusRequest: pluginSidebars.focusRequests.right }),
    [pluginDraft, pluginSelection, pluginComposerId, pluginSidebars.focusRequests.right],
  );

  // The plugin panels in the header row: a folded one's Show button, and an
  // open one's head with its Hide button (see composer-plugin-sidebars.tsx).
  const leftPanelToggle = pluginSidebars.modes.left === 'folded'
    ? <ComposerPanelToggle side="left" mode="folded" name={pluginSidebars.names.left} shortcut={pluginSidebars.shortcuts.left} onToggle={() => pluginSidebars.toggle('left')} />
    : null;
  const rightPanelToggle = pluginSidebars.modes.right === 'folded'
    ? <ComposerPanelToggle side="right" mode="folded" name={pluginSidebars.names.right} shortcut={pluginSidebars.shortcuts.right} onToggle={() => pluginSidebars.toggle('right')} />
    : null;
  const rightPanelOpen = isPanelOpen(pluginSidebars.modes.right);
  const panelHead = (side: 'left' | 'right', className: string, children?: React.ReactNode, childrenClassName?: string) => (
    <ComposerPanelHead
      side={side}
      mode={pluginSidebars.modes[side]}
      width={pluginSidebars.widths[side]}
      name={pluginSidebars.names[side]}
      shortcut={pluginSidebars.shortcuts[side]}
      onToggle={() => pluginSidebars.toggle(side)}
      className={className}
      childrenClassName={childrenClassName}
    >
      {children}
    </ComposerPanelHead>
  );

  // The right-click menu on selected text, when a plugin put entries in it.
  const selectionMenu = useComposerSelectionMenu();
  const readSelectedText = useCallback((): string => {
    if (plainTextModeRef.current) {
      const textarea = bodyRef.current;
      return textarea ? textarea.value.slice(textarea.selectionStart ?? 0, textarea.selectionEnd ?? 0) : '';
    }
    const editor = editorRef.current;
    return editor ? readEditorSelection(editor).text : '';
  }, []);
  const onBodyContextMenu = useCallback((e: React.MouseEvent) => {
    selectionMenu.onContextMenu(e, readSelectedText);
  }, [selectionMenu, readSelectedText]);
  // Cut and Copy from that menu: the browser's own command, run with the
  // selection active again, keeps formatting on the clipboard; when the
  // command is not available the plain text goes there.
  const clipboardFromMenu = useCallback((command: 'cut' | 'copy') => {
    const text = readSelectedText();
    const plain = plainTextModeRef.current;
    const textarea = bodyRef.current;
    const editor = editorRef.current;
    if (plain) textarea?.focus(); else editor?.commands.focus();
    let done = false;
    try { done = typeof document.execCommand === 'function' && document.execCommand(command); } catch { done = false; }
    if (done) return;
    void navigator.clipboard?.writeText(text).catch(() => {});
    if (command !== 'cut') return;
    if (plain) {
      if (textarea) replaceTextareaRange(textarea, textarea.selectionStart ?? 0, textarea.selectionEnd ?? 0, '');
    } else {
      editor?.commands.deleteSelection();
    }
  }, [readSelectedText]);
  const pluginToolbarProps = useMemo(
    () => ({ insertText: pluginInsertText, getSelectedText: pluginSelectedText, composerId: pluginComposerId }),
    [pluginInsertText, pluginSelectedText, pluginComposerId],
  );
  // A cloud picker attaches files, or puts share links in the text.
  const pluginAttachmentSourceProps = useMemo(
    // One argument only: the login of a blob is the host's to say (attachFile).
    () => ({ onAttach: (raw: PluginAttachmentUpload) => handlePluginAttachmentAdd(raw), insertText: pluginInsertText, composerId: pluginComposerId }),
    [handlePluginAttachmentAdd, pluginInsertText, pluginComposerId],
  );
  const pluginComposerIdRef = useRef(pluginComposerId);
  pluginComposerIdRef.current = pluginComposerId;
  const sendMenuContext = useCallback(() => ({ draft: draftSnapshotRef.current(), composerId: pluginComposerIdRef.current }), []);
  const composerActionContext = useCallback(() => ({ composerId: pluginComposerIdRef.current }), []);
  const formatToolbarActions = useFormatToolbarActions('composer-format-actions', composerActionContext);

  // Trigger auto-save when content changes (only if user modified something)
  useEffect(() => {
    // Clear existing timeout
    if (saveTimeoutRef.current) {
      clearTimeout(saveTimeoutRef.current);
    }

    // Save and close owns the final save while it waits for uploads.
    // Upload progress and completion must not schedule a competing autosave.
    if (saveCloseAttemptRef.current) return;

    // Don't auto-save if nothing has changed from initial state
    if (!isDirtyRef.current) {
      return;
    }

    // Set new timeout for auto-save (2 seconds after last change)
    saveTimeoutRef.current = setTimeout(() => {
      // Clear the ref so handleSend can distinguish "save scheduled" from
      // "save in flight" - the former still needs flushing, the latter is
      // tracked via inflightSaveRef.
      saveTimeoutRef.current = null;
      // Plugin observers (AI assist, grammar, …) get a debounced snapshot here.
      emailHooks.onDraftChange.emit(draftSnapshot());
      saveDraft({ auto: true });
    }, 2000);

    // Cleanup on unmount
    return () => {
      if (saveTimeoutRef.current) {
        clearTimeout(saveTimeoutRef.current);
      }
    };
  // eslint-disable-next-line react-hooks/exhaustive-deps -- saveDraft reads current state when called, not when effect is set up
  }, [toStr, ccStr, bccStr, subject, body, attachments, priority, firstEditSeen]);

  useEffect(() => {
    return () => {
      invalidateAutocomplete();
      serverSearchRef.current = null;
    };
  }, [invalidateAutocomplete]);

  // Groups expand here so validation and every outgoing payload see the
  // actual member addresses.
  const toAddresses = expandRecipients(withInput(to, toInput));
  // Read when Send is pressed. Worked out on every render, it turned the
  // whole body (a reply's quote with it) into text each time the composer
  // drew, three or four times while a reply opened.
  const hasContent = () => !!(plainTextMode ? body.trim() : htmlToPlainText(body).trim())
    || attachments.some(att => att.blobId && !att.uploading);
  // A missing subject no longer blocks Send (#684) - users hit the disabled
  // button without understanding why. It is confirmed in a dialog instead,
  // and so is a message with no text and no file.
  const canSend = toAddresses.length > 0;

  const getSendTooltip = (): string | undefined => {
    if (isWaitingForUploads) return t('validation.attachments_uploading');
    if (canSend) return undefined;
    if (toAddresses.length === 0) return t('validation.recipient_required');
    return undefined;
  };

  /**
   * Whether the send waits, asking "send without a delay?" when the server
   * can't. Returns what gives the time to send at: called only once every
   * question is answered, right before the message is handed on, so the
   * Undo time is never spent on reading a question (compose-p3-1). A time
   * picked in the schedule dialog stays as it is.
   */
  const decideSendDelay = async (requestedDelayedUntil?: string): Promise<() => string | undefined> => {
    if (requestedDelayedUntil) return () => requestedDelayedUntil;
    if (sendDelaySeconds === 0) return () => undefined;
    if (composerClient?.hasDelayedSend()) {
      const seconds = sendDelaySeconds;
      return () => undoDelayUntil(seconds);
    }
    // Undo send is on by default; a server without delayed sending just
    // sends. Only a delay the user picked is worth a question.
    if (!useSettingsStore.getState().explicitSettings.includes('sendDelaySeconds')) return () => undefined;
    const confirmed = await confirmNoDelay({
      title: t('send_delay_unsupported_title'),
      message: t('send_delay_unsupported_confirm'),
      confirmText: t('send'),
    });
    if (!confirmed) {
      throw new Error(t('send_delay_unsupported'));
    }
    return () => undefined;
  };

  // The cids of the inline images (tagged with data-cid) the body still shows.
  const bodyInlineCids = (html: string): Set<string> => {
    const doc = new DOMParser().parseFromString(`<body>${html}</body>`, 'text/html');
    return new Set(Array.from(doc.querySelectorAll('img[data-cid]'), (img) => img.getAttribute('data-cid') ?? ''));
  };

  // Rewrite data: URLs of dropped images (tagged with data-cid) into cid:
  // references so recipient clients that strip data URIs can still render them.
  const rewriteInlineImages = (html: string): {
    html: string;
    attachments: Array<{ blobId: string; name: string; type: string; size: number; disposition: 'inline'; cid: string }>;
  } => {
    const known = inlineImagesRef.current;
    const doc = new DOMParser().parseFromString(`<body>${html}</body>`, 'text/html');
    const used = new Map<string, typeof known[number]>();

    if (known.length > 0) {
      doc.querySelectorAll('img[data-cid]').forEach((img) => {
        const cid = img.getAttribute('data-cid');
        if (!cid) return;
        const entry = known.find((e) => e.cid === cid);
        if (!entry) return;
        img.setAttribute('src', `cid:${cid}`);
        img.removeAttribute('data-cid');
        used.set(cid, entry);
      });
    }

    // Recipient mail clients apply default <p> margins inside table cells,
    // inflating row height. Tiptap wraps cell text in <p>, so force margin:0
    // to match the composer's tight rows.
    doc.querySelectorAll('td > p, th > p').forEach((p) => {
      const existing = p.getAttribute('style') || '';
      p.setAttribute('style', `margin:0;${existing}`);
    });

    return {
      html: doc.body.innerHTML,
      attachments: Array.from(used.values()).map((e) => ({
        blobId: e.blobId,
        name: e.name,
        type: e.type,
        size: e.size,
        disposition: 'inline' as const,
        cid: e.cid,
      })),
    };
  };

  // Guard against double-submit. Rapid Send clicks (or a click racing the
  // keyboard shortcut) used to invoke handleSend once per click before the
  // first submission resolved, sending the message multiple times. The ref is
  // a synchronous re-entry guard - state updates are async and wouldn't block a
  // second click in the same tick - and isSending drives button disabling.
  const [isSending, setIsSending] = useState(false);
  const isSendingRef = useRef(false);
  // A pre-send check is waiting for the user (send-pipeline).
  const preSendCheckingRef = useRef(false);

  // Attachments still uploading when Send is clicked used to be silently
  // dropped from the outgoing message (the filters below exclude anything
  // with uploading:true). attachmentsRef gives handleSend a way to read the
  // freshest attachment state after waiting on in-flight uploads, since the
  // `attachments` closure captured at click time won't reflect uploads that
  // finish during that wait.
  const attachmentsRef = useRef<ComposerAttachment[]>(attachments);
  useEffect(() => {
    attachmentsRef.current = attachments;
  }, [attachments]);
  const [isWaitingForUploads, setIsWaitingForUploads] = useState(false);
  // Cancellation belongs to this attempt: resuming editing or starting a
  // later Send must never revive an older wait. Teardown cancels only Send,
  // leaving background uploads and the unmount recovery snapshot alone.
  const sendUploadWaitRef = useRef<{ cancelled: boolean } | null>(null);
  const cancelSendUploadWait = () => {
    if (sendUploadWaitRef.current) sendUploadWaitRef.current.cancelled = true;
  };
  useEffect(() => () => {
    if (sendUploadWaitRef.current) sendUploadWaitRef.current.cancelled = true;
  }, []);
  const confirmingSendRef = useRef(false);
  // The user confirmed sending without a subject for this message.
  const emptySubjectConfirmedRef = useRef(false);
  // ... and without text.
  const emptyTextConfirmedRef = useRef(false);
  // Placeholders the user chose to send as they are. The warning comes back
  // only for one that is not in here.
  const confirmedPlaceholdersRef = useRef<Set<string>>(new Set());

  // Toasts and the install/push cards sit in the bottom corner, right over
  // the composer's Send button. Toasts lift clear while a composer is open
  // (see toast.tsx), the cards hide.
  useComposingSurface();

  // "Back to editing" from the placeholder warning selects the first
  // placeholder, so the user can type over it.
  const selectPlaceholder = (placeholder: string) => {
    const subjectInput = subjectInputRef.current;
    const subjectIndex = subjectInput?.value.indexOf(placeholder) ?? -1;
    if (subjectInput && subjectIndex >= 0) {
      subjectInput.focus();
      subjectInput.setSelectionRange(subjectIndex, subjectIndex + placeholder.length);
      return;
    }
    if (plainTextModeRef.current) {
      const textarea = bodyRef.current;
      if (!textarea) return;
      const index = textarea.value.indexOf(placeholder);
      textarea.focus();
      if (index >= 0) textarea.setSelectionRange(index, index + placeholder.length);
      return;
    }
    const editor = editorRef.current;
    if (!editor) return;
    const range = { from: -1, to: -1 };
    editor.state.doc.descendants((node, pos) => {
      if (range.from >= 0) return false;
      const index = node.isText && node.text ? node.text.indexOf(placeholder) : -1;
      if (index >= 0) {
        range.from = pos + index;
        range.to = range.from + placeholder.length;
      }
    });
    // A placeholder split across formatting has no single text node; then
    // the caret just goes back into the body.
    if (range.from >= 0) editor.chain().focus().setTextSelection(range).scrollIntoView().run();
    else editor.commands.focus();
  };

  const handleSend = async ({ warningsConfirmed = false, delayedUntil, checkOnly = false }: {
    /** "Send anyway" in the warnings dialog: don't check those again. */
    warningsConfirmed?: boolean;
    delayedUntil?: string;
    /** Only the checks, then the schedule dialog instead of a send. */
    checkOnly?: boolean;
  } = {}) => {
    if (isSendingRef.current) return;

    // Saved in another program and not on this message yet: not silently the older one.
    // The wait lets a second click in, so that one goes no further.
    if (composerEdits.holdsEdits()) {
      if (confirmingSendRef.current) return;
      confirmingSendRef.current = true;
      try {
        if (!(await composerEdits.confirmSend())) return;
      } finally {
        confirmingSendRef.current = false;
      }
      if (isSendingRef.current) return;
    }

    if (attachmentsRef.current.some(att => att.uploading)) {
      const attempt = { cancelled: false };
      sendUploadWaitRef.current = attempt;
      isSendingRef.current = true;
      setIsSending(true);
      setIsWaitingForUploads(true);
      const uploadResult = await waitForPendingUploads(
        () => attachmentsRef.current,
        () => attempt.cancelled
      );
      setIsWaitingForUploads(false);
      isSendingRef.current = false;
      setIsSending(false);
      sendUploadWaitRef.current = null;
      // Teardown or close may follow the helper's last poll but precede this
      // continuation. Never submit the abandoned attempt in that gap.
      if (attempt.cancelled || uploadResult === 'cancelled') return;
      if (uploadResult === 'failed') {
        // An upload broke while we were waiting - the user may not be
        // looking at the composer, so auto-sending would silently drop
        // the failed attachment. Abort and let them decide.
        toast.error(t('validation.attachment_upload_failed'));
        return;
      }
    }

    const ccAddresses = expandRecipients(withInput(cc, ccInput));
    // RFC 8621 Identity.bcc: addresses to Bcc on every message sent with the
    // identity. The server does not add them; only the send carries them, so
    // a saved draft does not pick up a copy each time it is reopened.
    const bccAddresses = expandRecipients([...withInput(bcc, bccInput), ...(currentIdentity?.bcc ?? [])]);

    if (!canSend) {
      const errors: { to?: boolean; body?: boolean } = {};
      if (toAddresses.length === 0) errors.to = true;
      setValidationErrors(errors);

      if (errors.to) {
        setShakeField('to');
        setTimeout(() => setShakeField(null), 400);
        toInputRef.current?.focus();
      }
      return;
    }

    // A required classification label (enterprise pack), read from the
    // policy once it has loaded: no label, no send. Not a pre-send check,
    // which would be skipped when it throws.
    await whenPolicySettled();
    {
      const labelSender = { email: currentIdentity?.email, accountId: composingAccountId };
      const labelPolicy = labelsPolicyFor(labelSender);
      const label = resolveLabel(labelPolicy, classificationRef.current.choice, labelOriginal);
      if (labelMissing(labelPolicy, label)) {
        setLabelInvalid(true);
        toast.error(tClassification('required_toast'));
        classificationPickerRef.current?.open();
        return;
      }
    }

    // Catch addresses the server would reject before asking it. Its answer
    // ("No recipients found in email") does not say which one is wrong.
    const invalidRecipients = invalidRecipientAddresses([
      ...withInput(to, toInput),
      ...withInput(cc, ccInput),
      ...withInput(bcc, bccInput),
    ]);
    if (invalidRecipients.length > 0) {
      toast.error(t('validation.invalid_recipients', { addresses: invalidRecipients.join(', ') }));
      return;
    }

    // What the user may have missed, asked about in one dialog (two in a
    // row used to ask about each in turn). Answered with "Send anyway", the
    // subject, the text, the placeholders listed and the proofreading issues
    // aren't asked about again for this message.
    if (!warningsConfirmed) {
      const warnings: SendWarning[] = [];
      // Empty subject confirmation (#684).
      if (!emptySubjectConfirmedRef.current && emptySubjectWarningEnabled && !subject.trim()) {
        warnings.push({ kind: 'subject' });
      }
      // No text and no file: Send stays enabled and asks instead.
      if (!emptyTextConfirmedRef.current && !hasContent()) {
        warnings.push({ kind: 'text' });
      }

      const checkMissingAttachment = attachmentReminderEnabled
        && !attachmentsRef.current.some(att => att.blobId && !att.uploading && !att.error);
      // Both warnings look at the words the user wrote, without the signature
      // or quoted messages, which can contain keywords unrelated to this send.
      const bodyText = placeholderWarningEnabled || checkMissingAttachment
        ? extractUserAuthoredText(
            plainTextMode ? plainTextBodyWithoutSignature(body, signatureIdentity) : stripEmbeddedSignatureHtml(body),
            { plainTextMode, forwardedSeparator: tQuote('forwarded_separator') },
          )
        : '';

      // Unfilled placeholders: template fields left as {{name}}, fill-ins like
      // [TIME] from AI drafts, and markers like TODO.
      if (placeholderWarningEnabled) {
        // The fill-in words of the UI language, and of English: AI drafts and
        // templates are often English whatever the UI language is.
        const found = findUnfilledPlaceholders(subject, bodyText, [
          enMessages.email_composer.placeholder_words,
          t.raw('placeholder_words'),
        ]);
        if (found.some(p => !confirmedPlaceholdersRef.current.has(p))) {
          warnings.push({ kind: 'placeholders', matches: found });
        }
      }

      if (checkMissingAttachment) {
        const searchText = `${subject} ${bodyText}`.toLowerCase();
        const matched = attachmentReminderKeywords.find(kw => searchText.includes(kw.toLowerCase()));
        if (matched) warnings.push({ kind: 'attachment', keyword: matched });
      }

      // Open proofreading issues, when a checker asked for the warning (the
      // LanguageTool plugin's "warn before sending" option).
      if (!proofreadingConfirmedRef.current) {
        const open = proofreading.sendWarningIssues().length;
        if (open > 0) warnings.push({ kind: 'proofreading', count: open });
      }

      // A reply leaving from another account than the one the original came
      // to (#1666). The draft of a reply re-opened later is still a reply.
      const accountMismatch = replyAccountMismatch(
        titleMode,
        replyTo?.accountId ?? composerAccountIdRef.current,
        composingAccountId,
        useAccountStore.getState().accounts.map((a) => a.id),
      );
      if (accountMismatch && accountConfirmedRef.current !== accountMismatch.sending) {
        warnings.push({
          kind: 'account',
          login: accountMismatch.sending,
          received: accountNameOf(accountMismatch.received),
          sending: accountNameOf(accountMismatch.sending),
        });
      }

      if (warnings.length > 0) {
        setSendWarnings({ items: warnings, delayedUntil, ...(checkOnly ? { schedule: true } : {}) });
        return;
      }
    }
    if (checkOnly) {
      setShowScheduleDialog(true);
      return;
    }

    // Checks other features register (lib/outgoing/send-pipeline.ts), such
    // as the external-recipient confirm. They may ask the user, so a second
    // click meanwhile does nothing.
    if (preSendCheckingRef.current) return;
    const outgoingContext: OutgoingContext = {
      surface: 'composer',
      to: toAddresses.map(r => r.email),
      cc: ccAddresses.map(r => r.email),
      // The identity's automatic Bcc (Identity.bcc) is the user's own setup,
      // not a recipient they picked: checks see only the typed Bcc.
      bcc: expandRecipients(withInput(bcc, bccInput)).map(r => r.email),
      fromEmail: (fromOverrideEnabled && fromOverrideEmail.trim()) || currentIdentity?.email || undefined,
      identityId: currentIdentity?.id,
      mode,
      plainText: plainTextMode,
      forwardedSeparator: tQuote('forwarded_separator'),
      sender: currentIdentity
        ? { name: currentIdentity.name, email: currentIdentity.email, accountId: composingAccountId }
        : undefined,
    };
    preSendCheckingRef.current = true;
    let checksPassed = false;
    try {
      checksPassed = await runPreSendChecks(outgoingContext);
    } finally {
      preSendCheckingRef.current = false;
    }
    if (!checksPassed) return;

    // The last question before it goes: "Send this message?" when the user
    // (or the admin) turned that on. Asked after every other check, so a
    // warning answered first doesn't ask it twice. Clicks meanwhile do nothing.
    if (sendConfirmation) {
      preSendCheckingRef.current = true;
      let confirmed = false;
      try {
        confirmed = await confirmSend({
          title: t('send_confirm.title'),
          message: t('send_confirm.message', {
            count: toAddresses.length + ccAddresses.length + expandRecipients(withInput(bcc, bccInput)).length,
          }),
          confirmText: t('send'),
        });
      } finally {
        preSendCheckingRef.current = false;
      }
      if (!confirmed) return;
    }

    // Past every "don't send" early return - mark the send in flight so a
    // second click is a no-op until this resolves (reset in the finally below).
    isSendingRef.current = true;
    setIsSending(true);

    // Resolve the freshest draftId we can. A scheduled autosave is cancelled
    // before anything is awaited and flushed behind the save in flight
    // (saveDraft queues), so one wait covers both. Left armed, the timer
    // could fire while the send waits and save beside it: the send then
    // destroys a version that save already replaced, and the version it
    // created stays in Drafts. On a slow server - seconds per save - this
    // hit most sends typed up to the last moment.
    // Read draftIdRef (not the React state) afterwards: the saves update it
    // synchronously, before React re-renders.
    let finalDraftId = draftIdRef.current;
    let pendingSave = inflightSaveRef.current;
    if (saveTimeoutRef.current) {
      clearTimeout(saveTimeoutRef.current);
      saveTimeoutRef.current = null;
      pendingSave = saveDraft();
    }
    if (pendingSave) {
      try {
        await pendingSave;
      } catch (err) {
        debug.error('Failed to save draft before send:', err);
      }
      finalDraftId = draftIdRef.current;
    }

    const identityFromEmail = currentIdentity?.email
      ? subAddressTag
        ? generateSubAddress(currentIdentity.email, subAddressTag, subAddressDelimiter)
        : currentIdentity.email
      : undefined;
    // When the user has typed a From override, that becomes the header From
    // (and MIME-builder From in the S/MIME path) and is asked for as the SMTP
    // envelope MAIL FROM too, so the Return-Path doesn't reveal the identity's
    // address (#1009). A server that only accepts the identity's own address
    // there gets that instead; the From row says so before sending.
    const overrideActive = fromOverrideEnabled && fromOverrideEmail.trim().length > 0;
    const fromEmail = overrideActive ? fromOverrideEmail.trim() : identityFromEmail;
    const fromName = overrideActive
      ? (fromOverrideName.trim() || undefined)
      : (currentIdentity?.name || undefined);
    const envelopeMailFrom = overrideActive ? fromEmail : undefined;

    // Body is already HTML from the rich text editor (or plain text in plain
    // text mode). Where the signature is already part of it (compose mode,
    // above-quote replies, a re-opened draft) `signatureAlreadyInBody` is set
    // and the trailing append below is skipped so we don't duplicate it.

    // Whether automatic signature insertion is on for this composer mode
    // (component-level `autoSignatureEnabled` - see signatureAlreadyInBody).
    // What the body already carries is never stripped - only the append is
    // gated.

    // Build HTML signature block (used only in rich text mode)
    const buildSignatureHtml = (): string => {
      if (signatureAlreadyInBody || !autoSignatureEnabled) return '';
      const sep = wantsSignatureSeparator(signatureSeparatorEnabled, signatureIdentity) ? `<br><br>-- <br>` : `<br><br>`;
      if (signatureIdentity?.htmlSignature) {
        return `${sep}${sanitizeSignatureHtml(signatureIdentity.htmlSignature)}`;
      }
      if (signatureIdentity?.textSignature) {
        return `${sep}${signatureIdentity.textSignature.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\n/g, '<br>')}`;
      }
      return '';
    };

    // RFC 5322 §3.6.4 threading - only continues the chain on a reply, not a forward.
    const threadingHeaders = replyThreadingHeaders;

    // In plain text mode, send text/plain only (no HTML body)
    const signatureOpts = { separator: signatureSeparatorEnabled };
    const builtTextBody = plainTextMode
      ? (signatureAlreadyInBody || !autoSignatureEnabled ? body : appendPlainTextSignature(body, signatureIdentity, signatureOpts))
      : (signatureAlreadyInBody || !autoSignatureEnabled ? htmlToPlainText(body, imageAltText) : appendPlainTextSignature(htmlToPlainText(body, imageAltText), signatureIdentity, signatureOpts));

    // Before any blobId is read: forwarded parts may still sit on the account
    // that holds the original message.
    try {
      const inlineCids = plainTextMode ? undefined : bodyInlineCids(body);
      const targetAccountId = attachmentsRef.current.some(att => att.sourceJmapAccountId)
        || inlineImagesRef.current.some(entry => inlineCids?.has(entry.cid) && entry.sourceJmapAccountId)
        ? (await composerClient?.resolveSendAccountId?.(fromEmail)) ?? composerClient?.getAccountId?.()
        : undefined;
      await rehomeForeignBlobs(targetAccountId, inlineCids);
      if (inlineCids?.size) await refreshStaleInlineUploads(inlineCids);
    } catch (error) {
      // Nothing was sent; the composer and its draft stay as they are.
      debug.warn('email', 'Failed to copy forwarded parts to the sending account:', error);
      toast.error(t('validation.attachment_upload_failed'));
      isSendingRef.current = false;
      setIsSending(false);
      return;
    }

    const rewritten = plainTextMode ? null : rewriteInlineImages(body);
    const composeStyleCss = composeTextStyleCss(composeStyle);
    // What the send-pipeline finalisers add (organisation signature) goes in
    // here, on the send only: drafts never get it. The `last` stage (the
    // disclaimer) runs on what goes out once plugins had their say, below.
    const { html: finalHtmlBody, text: finalBody } = finalizeOutgoing({
      html: plainTextMode ? undefined : `${composeStyleCss ? `<div style="${composeStyleCss}">` : '<div>'}${rewritten!.html}</div>${buildSignatureHtml()}`,
      text: builtTextBody,
    }, outgoingContext);
    const lastStage = (html: string | undefined, text: string) =>
      finalizeOutgoing({ html: html || undefined, text }, outgoingContext, 'last');
    const inlineAttachments = rewritten?.attachments ?? [];
    // The message as it is now, once onSend has it: the host may close the
    // composer before the send is through.
    let handedToHost: ComposerDraftData | null = null;

    try {
      // Whether it waits is asked now; when it goes is worked out once
      // every question below is answered.
      const sendDelayTime = await decideSendDelay(delayedUntil);
      // Let plugins veto the send (external-mail warning, mistyped-domain
      // guards, send checks). Returning false from any handler aborts before
      // either the S/MIME or standard JMAP path runs. What a send check needs
      // beyond the bodies (lib/outgoing/send-check-payload.ts) is worked out
      // after waiting for required checks that are still starting, and only
      // while a plugin listens.
      const sendClient = composerClientRef.current;
      const readBlob = (blobId: string, name: string, type: string, bytes: number, accountId?: string) => (sendClient
        ? sendClient.fetchBlobArrayBuffer(blobId, name, type, accountId, bytes)
        : Promise.reject(new Error('No client')));
      // What is checked is what goes: a file added while the check waits or
      // asks isn't sent with this message.
      const sentAttachments = attachmentsRef.current.filter(att => att.blobId && !att.uploading && !att.error);
      const recipientsAtCheck = {
        to: toAddresses.map(r => formatRecipient(r.name, r.email)),
        cc: ccAddresses.map(r => formatRecipient(r.name, r.email)),
        bcc: bccAddresses.map(r => formatRecipient(r.name, r.email)),
      };
      const buildCheck = async (recipients: { to: string[]; cc: string[]; bcc: string[] }): Promise<OutgoingEmail> => ({
        ...recipients,
        subject,
        htmlBody: finalHtmlBody || '',
        textBody: finalBody,
        identityId: currentIdentity?.id || '',
        fromEmail,
        attachments: await inspectAttachments([
            ...sentAttachments.map(a => ({
              name: a.name, type: a.type, size: a.size, blobId: a.blobId, file: a.file,
              load: (bytes: number) => readBlob(a.blobId!, a.name, a.type, bytes, a.sourceJmapAccountId),
            })),
            ...inlineAttachments.map(a => ({
              name: a.name, type: a.type, size: a.size, blobId: a.blobId, inline: true,
              load: (bytes: number) => readBlob(a.blobId, a.name, a.type, bytes),
            })),
          ]),
        inReplyTo: threadingHeaders?.inReplyTo?.[0],
        surface: 'composer',
        mode,
        authoredText: extractUserAuthoredText(
          plainTextMode ? plainTextBodyWithoutSignature(body, signatureIdentity) : stripEmbeddedSignatureHtml(body),
          { plainTextMode, forwardedSeparator: tQuote('forwarded_separator') },
        ),
        externalRecipients: await externalRecipientsFor({ ...outgoingContext, ...recipients }),
        ...(pluginComposerIdRef.current ? { composerId: pluginComposerIdRef.current } : {}),
      });
      const sendCheck = await runPluginSendCheck(() => buildCheck(recipientsAtCheck));
      if (sendCheck !== 'allowed') {
        // A plugin vetoed the send (it is expected to show its own UI).
        // Leave a trace so a silent no-op send is diagnosable (#592).
        debug.log('email', `Send stopped by an onBeforeEmailSend plugin handler (${sendCheck})`);
        // A guard that crashed or never answered showed nothing; say why
        // the message is still here.
        if (sendCheck === 'failed') toast.error(t('send_guard_failed'));
        const guardKey = sendGuardMessageKey(sendCheck);
        if (guardKey) toast.error(tSendGuards(guardKey));
        return;
      }

      // Hand off to a crypto plugin (S/MIME, PGP, …) if one wants to take over
      // the send: it builds raw MIME, signs/encrypts, and submits via
      // api.jmap.sendRaw. A handler returning false means "I sent it" — the
      // host then skips its own plaintext submission, cleans up the draft and
      // closes (through the scheduled-send callback for a delayed send). An
      // aborted or failed handler sent nothing: keep the message and its
      // draft, and never fall back to sending it unsigned (#1207). It signs
      // or encrypts the message with the `last` finalisers' additions.
      const sealed = lastStage(finalHtmlBody, finalBody);
      // The label as it stands now, from the policy of the sending account.
      const labelPolicy = labelsPolicyFor({ email: currentIdentity?.email, accountId: composingAccountId });
      const sendLabel = resolveLabel(labelPolicy, classificationRef.current.choice, labelOriginal);
      // A crypto plugin builds the MIME itself: it gets the labelled
      // subject, and its raw send gets the label's headers, matched by the
      // token it can pass back (lib/outgoing/classification-raw.ts).
      const takeoverLabelled = classifyOutgoing(labelPolicy, sendLabel, { subject });
      const acknowledged = new Set<string>();
      const checkLocalPolicy = (addresses: typeof recipientsAtCheck, title: string, text: string) => checkProtection({
        accountId: composingAccountId, senderEmail: currentIdentity?.email, label: sendLabel?.id,
        recipients: [...addresses.to, ...addresses.cc, ...addresses.bcc],
        subject: title, text, files: [...sentAttachments, ...inlineAttachments],
      }, {
        block: message => toast.error(message),
        inform: message => toast.info(message),
        confirm: message => confirmSend({ title: t('send_confirm.title'), message, confirmText: t('send') }),
      }, acknowledged);
      if (!await checkLocalPolicy(recipientsAtCheck, subject, sealed.text)) return;
      // Start the undo window after the final confirmation.
      let effectiveDelayedUntil = sendDelayTime();
      const labelToken = beginLabelTakeover(labelPolicy, sendLabel, currentIdentity?.id ?? '');
      const composeSendRequest = {
        labelToken: labelToken ?? undefined,
        to: toAddresses.map(r => formatRecipient(r.name, r.email)),
        cc: ccAddresses.map(r => formatRecipient(r.name, r.email)),
        bcc: bccAddresses.map(r => formatRecipient(r.name, r.email)),
        subject: takeoverLabelled.subject,
        htmlBody: sealed.html || '',
        textBody: sealed.text,
        identityId: currentIdentity?.id || '',
        fromEmail,
        fromName,
        inReplyTo: threadingHeaders?.inReplyTo?.[0],
        references: threadingHeaders?.references,
        delayedUntil: effectiveDelayedUntil,
        attachments: [
          ...sentAttachments
            .map(a => ({ name: a.name, type: a.type || 'application/octet-stream', size: a.size, blobId: a.blobId, cid: a.cid })),
          ...inlineAttachments.map(a => ({ name: a.name, type: a.type, size: a.size, blobId: a.blobId, cid: a.cid })),
        ],
      };
      let pluginOutcome: Awaited<ReturnType<typeof emailHooks.onComposeSend.takeOver>>;
      // What this send would write into the header or ask of the server
      // itself; the plugin builds the MIME and isn't told
      // (lib/outgoing/takeover-headers.ts).
      const composeTakeover = beginComposeTakeover(currentIdentity?.id ?? '', {
        replyTo: currentIdentity?.replyTo,
        readReceiptTo: requestReadReceipt ? fromEmail || currentIdentity?.email : undefined,
        priority: priority !== 'normal' ? priority : undefined,
        requestDsn: sendDsn || undefined,
        requireTls: requireTls || undefined,
      });
      let encryptedSubmission = false;
      let rejected = false;
      try {
        pluginOutcome = await emailHooks.onComposeSend.takeOver(composeSendRequest);
        if (sendLabel?.requireEncryption) {
          encryptedSubmission = encryptedSubmissionCompleted(labelToken);
          rejected = rejectedEncryption(labelToken);
        }
      } finally {
        endLabelTakeover(labelToken);
        endComposeTakeover(composeTakeover);
      }
      if (sendLabel?.requireEncryption) {
        if (!encryptedSubmission && (rejected || !['failed', 'aborted'].includes(pluginOutcome))) {
          toast.error(tClassification('encryption_required'));
          return;
        }
        // An accepted submission must not be sent a second time.
        if (encryptedSubmission) pluginOutcome = 'handled';
      }
      if (pluginOutcome === 'aborted') {
        // The plugin shows its own error, or the user cancelled its prompt.
        debug.log('email', 'Send aborted by an onComposeSend plugin handler');
        return;
      }
      if (pluginOutcome === 'failed') {
        toast.error(t('send_plugin_failed'));
        return;
      }
      const sendHandledByPlugin = pluginOutcome === 'handled';
      if (sendHandledByPlugin) {
        sentRef.current = true;
        if (finalDraftId) {
          // Through the login the draft was saved with (see saveDraft) - not
          // the active account, where the id doesn't resolve (#461).
          void removeDraftVersion(finalDraftId, draftLocalAccountIdRef.current, draftAccountIdRef.current);
        }
        if (effectiveDelayedUntil) await onScheduledSendCreated?.();
      } else {
        // Standard JMAP send path
        // Collect uploaded attachment blobIds for the send request
        const uploadedAttachments: Array<{ blobId: string; name: string; type: string; size: number; disposition?: 'attachment' | 'inline'; cid?: string }> = sentAttachments
          .map(att => ({
            blobId: att.blobId!,
            name: att.name,
            type: att.type || 'application/octet-stream',
            size: att.size,
            // Inline parts of a re-opened draft keep their cid so the body's
            // cid: references still resolve in the sent mail (#849).
            ...(att.cid ? { cid: att.cid } : {}),
            ...(att.disposition ? { disposition: att.disposition } : {}),
          }));
        uploadedAttachments.push(...inlineAttachments);

        // Let plugins (signatures, link-rewriting, encryption, AI rewrite, …)
        // transform the outgoing message immediately before submission.
        const transformInput: OutgoingEmail = {
          to: toAddresses.map(r => formatRecipient(r.name, r.email)),
          cc: ccAddresses.map(r => formatRecipient(r.name, r.email)),
          bcc: bccAddresses.map(r => formatRecipient(r.name, r.email)),
          subject,
          htmlBody: finalHtmlBody || '',
          textBody: finalBody,
          identityId: currentIdentity?.id || '',
          fromEmail,
          attachments: uploadedAttachments.map(a => ({ name: a.name, type: a.type, size: a.size })),
          inReplyTo: threadingHeaders?.inReplyTo?.[0],
          ...(pluginComposerIdRef.current ? { composerId: pluginComposerIdRef.current } : {}),
          // Plugins with email:write add keywords for the Sent copy here.
          keywords: selectedTagIds.map((id) => KEYWORD_PREFIX + id),
        };
        const outgoing = await emailHooks.onTransformOutgoingEmail.transform(transformInput);
        const tagKeywords = selectedTagIds.map((id) => KEYWORD_PREFIX + id);
        const outgoingKeywords = cleanOutgoingKeywords([...tagKeywords, ...(outgoing.keywords ?? [])]);
        // A plugin that adds or changes recipients after the send checks
        // (an automatic Bcc) could take the message outside after an
        // "only outside the organisation" rule passed: check it again for
        // the recipients it really goes to.
        if (recipientsChanged(recipientsAtCheck, outgoing)) {
          const recheck = await runPluginSendCheck(() => buildCheck({ to: outgoing.to ?? [], cc: outgoing.cc ?? [], bcc: outgoing.bcc ?? [] }));
          if (recheck !== 'allowed') {
            debug.log('email', `Send stopped on the second check after a plugin changed the recipients (${recheck})`);
            if (recheck === 'failed') toast.error(t('send_guard_failed'));
            const recheckKey = sendGuardMessageKey(recheck);
            if (recheckKey) toast.error(tSendGuards(recheckKey));
            return;
          }
        }
        // Below whatever the plugins added (a footer), the `last` finalisers.
        const sealedOutgoing = lastStage(outgoing.htmlBody, outgoing.textBody);
        if (recipientsChanged(recipientsAtCheck, outgoing) || outgoing.subject !== subject || sealedOutgoing.text !== sealed.text) {
          if (!await checkLocalPolicy(outgoing, outgoing.subject, sealedOutgoing.text)) return;
        }
        // The label after the plugins had their say, so none can drop it.
        const labelled = classifyOutgoing(labelPolicy, sendLabel, { subject: outgoing.subject, headers: outgoing.headers });

        // Strip the cross-account namespace from the identity id before
        // handing it to the parent - the JMAP server only knows the raw
        // id. The owning local account travels alongside so the parent
        // can route the send through the right client.
        const rawIdentityId = outgoing.identityId || currentIdentity?.id;
        const { localAccountId: identityLocalAccountId, rawId } = rawIdentityId
          ? stripCrossAccountIdentityPrefix(rawIdentityId)
          : { localAccountId: null, rawId: undefined };

        // A draft saved through another login than the one sending (From was
        // switched to another account's identity after the last save) is not
        // handed to the send, which removes it on the sending server - where
        // its id names another message, if any. It is removed through its
        // own login once the message is out.
        const draftLogin = draftLocalAccountIdRef.current;
        const draftAccountAtSend = draftAccountIdRef.current;
        const draftElsewhere = !!finalDraftId && !!draftLogin && draftLogin !== loginFor(identityLocalAccountId);

        // The host closes the composer while onSend is still running. The
        // unmount auto-save must not hand it this message back as an unsent
        // draft ("Continue draft" flashed after every send). Reset below if
        // the send fails and the composer stays open.
        explicitCloseRef.current = true;
        // Read when the close is reported: the host tears the composer down
        // while onSend is still running. Reset below if the send fails.
        sentRef.current = true;
        handedToHost = {
          ...snapshotStateRef.current(),
          // The save before the send may have moved the draft to a new id.
          draftId: draftIdRef.current,
          draftAccountId: draftAccountIdRef.current,
          draftLocalAccountId: draftLocalAccountIdRef.current,
        };
        // A second check may have asked again: the Undo time starts now.
        effectiveDelayedUntil = sendDelayTime();
        const outcome = await onSend?.({
          to: outgoing.to,
          cc: outgoing.cc,
          bcc: outgoing.bcc,
          subject: labelled.subject,
          body: sealedOutgoing.text,
          htmlBody: sealedOutgoing.html || undefined,
          draftId: finalDraftId && !draftElsewhere ? finalDraftId : undefined,
          draftAccountId: finalDraftId && !draftElsewhere ? draftAccountAtSend : undefined,
          fromEmail,
          fromName,
          identityId: rawId,
          envelopeMailFrom,
          // Always the login the message is written from: the identity's,
          // else the one the composer was opened in. The host sends through
          // that login or not at all, also when another one is active by now.
          localAccountId: identityLocalAccountId ?? composerAccountIdRef.current ?? undefined,
          attachments: uploadedAttachments.length > 0 ? uploadedAttachments : undefined,
          inReplyTo: threadingHeaders?.inReplyTo,
          references: threadingHeaders?.references,
          requestReadReceipt,
          requestDsn: sendDsn || undefined,
          requireTls: requireTls || undefined,
          priority: priority !== 'normal' ? priority : undefined,
          headers: labelled.headers,
          labelHeaders: labelled.labelHeaders,
          delayedUntil: effectiveDelayedUntil,
          composerId: pluginComposerIdRef.current ?? undefined,
          ...(outgoingKeywords.length > 0 ? { keywords: outgoingKeywords } : {}),
          ...(fileInMailboxId ? { fileInMailboxId } : {}),
        }, handedToHost);
        if (outcome === false) {
          // The host sent nothing (no connection, or the login of the From
          // address has none) and said why. The message stays here as it
          // was, recipients, text and draft included, and the composer open.
          explicitCloseRef.current = false;
          sentRef.current = false;
          return;
        }
        // Not when nothing went: no host.
        if (draftElsewhere && onSend) await removeDraftVersion(finalDraftId!, draftLogin, draftAccountAtSend);

        // Replying trusts the recipients, but not while the organisation
        // blocks remote content: the list would take effect the moment the
        // block is lifted, with senders nobody chose to trust.
        if ((mode === 'reply' || mode === 'replyAll') && !remoteContentBlockedByOrg() && !remoteContentBlockedByOrg(composingAccountId)) {
          for (const recipient of [...outgoing.to, ...outgoing.cc].filter(Boolean)) {
            if (trustedSendersAddressBook && client) {
              addToTrustedSendersBook(client, recipient).catch(err => {
                debug.error('Failed to add trusted sender to address book:', err);
              });
            } else {
              addTrustedSender(recipient);
            }
          }
        }
      }

      composerEdits.finish();
      setTo([]);
      setCc([]);
      setBcc([]);
      setToInput("");
      setCcInput("");
      setBccInput("");
      setSubject("");
      setBody("");
      draftIdRef.current = null;
      draftAccountIdRef.current = undefined;
      draftLocalAccountIdRef.current = undefined;
      setDraftId(null);
      setDraftAccountId(undefined);
      setDraftLocalAccountId(undefined);
      setSubAddressTag("");
      setValidationErrors({});
      setShowScheduleDialog(false);
      setSelectedTagIds([]);
      // Clear ref so unmount effect doesn't re-save
      stateRef.current = { to: '', cc: '', bcc: '', subject: '', body: '', showCc: false, showBcc: false, selectedIdentityId: null, subAddressTag: '', draftId: null, draftAccountId: undefined, draftLocalAccountId: undefined, fromOverrideEnabled: false, fromOverrideEmail: '', fromOverrideName: '', attachments: [], plainTextMode, tags: [] };
      // The host closes the composer from onSend or onScheduledSendCreated;
      // a send the plugin made itself reaches neither (#1207). A window of
      // its own closes only now: closing it stops whatever is still running,
      // such as removing the draft's last version above.
      if (ownWindowRef.current || (sendHandledByPlugin && !effectiveDelayedUntil)) cleanClose();
    } catch (err) {
      // Not sent, so the composer stays open and is an unsent draft again.
      explicitCloseRef.current = false;
      sentRef.current = false;
      debug.error('Failed to send email:', err);
      // A host that closed the composer at Send opens it again with the text.
      if (handedToHost) onSendFailed?.(handedToHost);
      if (isLabelRequiredError(err)) {
        setLabelInvalid(true);
        toast.error(tClassification('required_toast'));
        return;
      }
      if (err instanceof RecipientsRejectedError) {
        // Nothing went out; the message stays open here so the addresses
        // can be fixed. The SMTP replies say why each one was refused (#1123).
        toast.error(t('send_recipients_rejected'), { message: formatRejectedRecipients(err.recipients) });
        return;
      }
      // A timeout is not a clean failure: the submission may have reached the
      // server and gone out, with only the answer lost. Saying "send failed"
      // would invite a re-send and a duplicate, so point at Sent instead (#702).
      // The same goes for a send the server answered without confirming it.
      if (err instanceof RequestTimeoutError || err instanceof SendUnconfirmedError) {
        toast.error(t('send_timeout'));
      } else if (err instanceof ScheduleTooLateError) {
        toast.error(t('schedule_send_too_late'));
      } else if (err instanceof SubmissionQuotaError) {
        // At a full submission quota only an administrator can help.
        toast.error(sendFailureMessage(err, t));
      } else if (isServerOutage(err)) {
        toast.error(t('send_failed'), { message: tOfflineNotes('server_not_answering') });
      } else if (err instanceof Error && OFFLINE_SEND_ERRORS[err.name]) {
        // Offline mode (#523) refused to keep it: says why, in the user's language.
        toast.error(t('send_failed'), { message: tOffline(OFFLINE_SEND_ERRORS[err.name]) });
      } else if (err instanceof TypeError || (typeof navigator !== 'undefined' && navigator.onLine === false)) {
        // fetch() rejects with a TypeError when the network is gone; its
        // "Failed to fetch" told the user nothing.
        toast.error(t('send_failed'), { message: t('send_offline') });
      } else {
        // The server's own words go under a plain title instead of on their own.
        toast.error(t('send_failed'), { message: err instanceof Error ? err.message : undefined });
      }
    } finally {
      isSendingRef.current = false;
      setIsSending(false);
    }
  };


  checkThenScheduleRef.current = () => void handleSend({ checkOnly: true });

  // A host can hand a follow-up to requestCloseRef - "close this session, then
  // do that". It runs only once the composer really closes, never when the
  // guard dialog is cancelled, and never before onClose has had its say.
  const afterCloseRef = useRef<(() => void) | null>(null);

  const emitClose = () => {
    closedRef.current = true;
    onClose?.();
    const afterClose = afterCloseRef.current;
    afterCloseRef.current = null;
    // A save that the server refused resets explicitCloseRef so the unmount
    // stash hands the text back to the host's continue-draft slot (#702). The
    // draft is still alive in that case, so a follow-up that would replace it
    // must not run - the rescue outranks the request that triggered it.
    if (explicitCloseRef.current) {
      afterClose?.();
    }
  };

  const dismissCloseDialog = () => {
    afterCloseRef.current = null;
    setShowCloseDialog(false);
  };

  const cleanClose = () => {
    cancelSendUploadWait();
    explicitCloseRef.current = true;
    if (saveTimeoutRef.current) {
      clearTimeout(saveTimeoutRef.current);
    }
    stateRef.current = { to: '', cc: '', bcc: '', subject: '', body: '', showCc: false, showBcc: false, selectedIdentityId: null, subAddressTag: '', draftId: null, draftAccountId: undefined, draftLocalAccountId: undefined, fromOverrideEnabled: false, fromOverrideEmail: '', fromOverrideName: '', attachments: [], plainTextMode, tags: [] };
    emitClose();
  };

  const cancelSaveAndClose = () => {
    const attempt = saveCloseAttemptRef.current;
    if (!attempt || attempt.saving) return;
    attempt.cancelled = true;
    saveCloseAttemptRef.current = null;
    setIsWaitingToSave(false);
    setIsSavingAndClosing(false);
  };

  // "Draft saved" with Open and Discard, once the composer closed and kept
  // its draft. Read before the close resets the refs; the Discard runs after
  // unmount, through the host's own discard, as the composer's Discard does.
  // Open goes the way of a draft opened from the list (openKeptDraft).
  const announceKeptDraft = () => {
    const draftId = draftIdRef.current;
    if (!draftId) return;
    const where = { accountId: draftAccountIdRef.current, localAccountId: draftLocalAccountIdRef.current };
    const ownWindowKept = ownWindowRef.current?.onDraftKept;
    if (ownWindowKept) {
      ownWindowKept(draftId, where);
      return;
    }
    const discard = onDiscardDraft;
    showDraftSavedToast(() => discard?.(draftId, where), {
      saved: t('draft_saved'),
      discard: t('discard'),
      open: tDock('open_draft'),
      discarded: tUx('draft_discarded'),
      undo: tUx('undo'),
    }, () => openKeptDraft(draftId, where));
  };

  const handleSaveDraftAndClose = async (opts: { fromClose?: boolean } = {}) => {
    if (saveCloseAttemptRef.current) return;
    const attempt = { cancelled: false, saving: false };
    saveCloseAttemptRef.current = attempt;
    cancelSendUploadWait();
    setIsSavingAndClosing(true);
    setShowCloseDialog(false);
    if (saveTimeoutRef.current) {
      clearTimeout(saveTimeoutRef.current);
      saveTimeoutRef.current = null;
    }
    try {
      setIsWaitingToSave(attachmentsRef.current.some(att => att.uploading));
      // Queued files also have uploading:true. Removed files leave the list,
      // so intentional cancellation does not become an upload failure.
      const result = await waitForPendingUploads(
        () => attachmentsRef.current,
        () => attempt.cancelled,
      );
      // The helper can finish its loop just as the user cancels the wait.
      if (attempt.cancelled) return;
      setIsWaitingToSave(false);
      if (result === 'failed') {
        toast.error(t('save_failed'));
        if (opts.fromClose) {
          setCloseSaveFailed(true);
          openCloseDialog('close');
        } else {
          afterCloseRef.current = null;
        }
        return;
      }

      attempt.saving = true;
      // Read the latest text/identity as well as the confirmed attachment IDs:
      // the user can keep editing or remove files while uploads are pending.
      const savedId = await saveDraftRef.current({ announce: true });
      if (attempt.cancelled) return;
      if (saveFailedRef.current || !savedId) {
        // Nothing to save (no recipient, subject, text or file) isn't a failure.
        if (!saveFailedRef.current && !draftIdRef.current && !draftHasContent(draftRecipients().toAddresses)) {
          cleanClose();
          return;
        }
        toast.error(t('save_failed'));
        if (opts.fromClose) {
          setCloseSaveFailed(true);
          openCloseDialog('close');
        } else {
          afterCloseRef.current = null;
        }
        return;
      }
      announceKeptDraft();
      explicitCloseRef.current = true;
      stateRef.current = { to: '', cc: '', bcc: '', subject: '', body: '', showCc: false, showBcc: false, selectedIdentityId: null, subAddressTag: '', draftId: null, draftAccountId: undefined, draftLocalAccountId: undefined, fromOverrideEnabled: false, fromOverrideEmail: '', fromOverrideName: '', attachments: [], plainTextMode, tags: [] };
      emitClose();
    } finally {
      if (saveCloseAttemptRef.current === attempt) {
        saveCloseAttemptRef.current = null;
        setIsWaitingToSave(false);
        setIsSavingAndClosing(false);
      }
    }
  };

  // Moves the draft to its own window. The window opens first, inside the
  // click, and waits; this window saves what the server doesn't have yet,
  // gives it the draft under the same id, and closes the composer here.
  const [isPoppingOut, setIsPoppingOut] = useState(false);
  const poppingOutRef = useRef(false);
  const handlePopOut = async () => {
    if (!popOut || poppingOutRef.current || isSendingRef.current || saveCloseAttemptRef.current) return;
    const target = popOut();
    if (!target) {
      toast.error(tWindows('popup_blocked'));
      return;
    }
    poppingOutRef.current = true;
    setIsPoppingOut(true);
    if (saveTimeoutRef.current) {
      clearTimeout(saveTimeoutRef.current);
      saveTimeoutRef.current = null;
    }
    try {
      const uploads = await waitForPendingUploads(() => attachmentsRef.current, () => false);
      if (uploads === 'failed') {
        target.cancel();
        toast.error(t('save_failed'));
        return;
      }
      if (isDirtyRef.current && (changeVersionRef.current !== savedVersionRef.current || saveFailedRef.current)) {
        // A failed save doesn't stop the move: the text goes along, marked
        // unsaved, and this composer lets go only once it is on screen there.
        await saveDraftRef.current().catch(() => null);
      }
      const data = snapshotStateRef.current();
      const shown = await target.handOver({
        ...data,
        draftId: draftIdRef.current ?? lastDraftIdRef.current,
        draftLocalAccountId: draftLocalAccountIdRef.current,
      });
      // Not on screen there, so this is still the only copy of the text.
      if (!shown) {
        target.cancel();
        toast.error(target.notShownMessage?.() ?? tWindows('window_not_ready'));
        return;
      }
      explicitCloseRef.current = true;
      cancelSendUploadWait();
      emitClose();
    } finally {
      poppingOutRef.current = false;
      setIsPoppingOut(false);
    }
  };

  // Close at the top end (R4). On a phone it moves to the start, as the phone's
  // mail apps have it, with Send at the end. Beside the window's own close it
  // goes to the start too.
  const composerCloseButton = (
    <IconButton
      onClick={() => handleClose()}
      className={cn(closeBesideControls ? "-ms-2" : "-me-2", phoneLayout && "max-md:order-first max-md:me-0 max-md:-ms-2 max-md:h-11 max-md:w-11")}
      label={tCommon('close')}
      data-testid="composer-close"
      data-own-window-close={ownWindow ? "" : undefined}
    >
      <X className="w-5 h-5 md:w-4 md:h-4" />
    </IconButton>
  );

  const popOutButton = (className: string, iconClassName: string) => popOut && (
    <button
      type="button"
      onClick={(event) => { event.stopPropagation(); void handlePopOut(); }}
      disabled={isPoppingOut || isSending}
      className={popOutToMainLabel ? className.replace("hidden md:grid", "grid") : className}
      aria-label={popOutToMainLabel ?? tWindows('open_in_window')}
      title={popOutToMainLabel ?? tWindows('open_in_window')}
      data-testid={popOutToMainLabel ? "composer-back-to-main" : "composer-open-in-window"}
    >
      {/* Into the main window: an arrow going in, not the inward arrows of leaving full screen. */}
      {popOutToMainLabel ? <WindowMinimize className={iconClassName} /> : <ExternalLink className={iconClassName} />}
    </button>
  );

  // What ends the header row: the window buttons, Close last. With the right
  // panel open they end its head instead, at the far end of the composer.
  const windowTools = (
    <>
      {canMaximize && (
        <button
          type="button"
          onClick={() => setMaximized((v) => !v)}
          className="hidden md:grid h-8 w-8 shrink-0 place-items-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground"
          aria-label={maximized ? t('restore') : t('maximize')}
          title={maximized ? t('restore') : t('maximize')}
          data-testid="composer-maximize"
        >
          {maximized ? <Minimize2 className="w-4 h-4" /> : <Maximize2 className="w-4 h-4" />}
        </button>
      )}
      {popOutButton(cn(phoneLayout ? "hidden md:grid" : "grid", "h-8 w-8 shrink-0 place-items-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground"), "w-4 h-4")}
    </>
  );
  const windowButtons = (
    <>
      {windowTools}
      {!closeBesideControls && composerCloseButton}
    </>
  );
  const mvInlineButtons = mvWindow && (
    <>
      {mvWindow.popOut && (
        <button
          type="button"
          onClick={mvWindow.popOut}
          className="grid h-8 w-8 shrink-0 place-items-center rounded-full text-muted-foreground hover:bg-muted hover:text-foreground"
          aria-label={t('pop_out')}
          title={t('pop_out')}
        >
          <ExternalLink className="h-4 w-4" />
        </button>
      )}
      {popOutButton("grid h-8 w-8 shrink-0 place-items-center rounded-full text-muted-foreground hover:bg-muted hover:text-foreground", "h-4 w-4")}
      <button
        type="button"
        onClick={() => handleClose()}
        className="grid h-8 w-8 shrink-0 place-items-center rounded-full text-muted-foreground hover:bg-muted hover:text-foreground"
        aria-label={tCommon('close')}
        title={tCommon('close')}
      >
        <X className="h-4 w-4" />
      </button>
    </>
  );
  const mvWindowButtons = mvWindow && (
    <>
      {mvWindow.state !== "minimized" && popOutButton("grid h-7 w-7 shrink-0 place-items-center rounded-full text-muted-foreground hover:bg-foreground/10 hover:text-foreground", "h-4 w-4")}
      <button
        type="button"
        onClick={(e) => { e.stopPropagation(); mvWindow.setState(mvWindow.state === "minimized" ? "normal" : "minimized"); }}
        className="grid h-7 w-7 shrink-0 place-items-center rounded-full text-muted-foreground hover:bg-foreground/10 hover:text-foreground"
        aria-label={mvWindow.state === "minimized" ? t("restore") : t("minimize")}
        title={mvWindow.state === "minimized" ? t("restore") : t("minimize")}
      >
        <Minus className="h-4 w-4" />
      </button>
      <button
        type="button"
        onClick={(e) => { e.stopPropagation(); mvWindow.setState(mvWindow.state === "maximized" ? "normal" : "maximized"); }}
        className="grid h-7 w-7 shrink-0 place-items-center rounded-full text-muted-foreground hover:bg-foreground/10 hover:text-foreground"
        aria-label={mvWindow.state === "maximized" ? t("restore") : t("maximize")}
        title={mvWindow.state === "maximized" ? t("restore") : t("maximize")}
      >
        {mvWindow.state === "maximized" ? <Minimize2 className="h-4 w-4" /> : <Maximize2 className="h-4 w-4" />}
      </button>
      <button
        type="button"
        onClick={(e) => { e.stopPropagation(); handleClose(); }}
        className="grid h-7 w-7 shrink-0 place-items-center rounded-full text-muted-foreground hover:bg-foreground/10 hover:text-foreground"
        aria-label={tCommon('close')}
        title={tCommon('close')}
      >
        <X className="h-4 w-4" />
      </button>
    </>
  );
  // Files dropped on the header attach, as on the rest of the message.
  const headerDropProps = { onDragEnter: handleDragEnter, onDragLeave: handleDragLeave, onDragOver: handleDragOver, onDrop: handleDrop };

  // Reply and Reply all in place, from a docked reply's kind menu. Reply all
  // adds the others; Reply takes away those Reply all added. What the user
  // added or took away themselves stays as it is.
  const switchReplyKind = (next: ReplyKind) => {
    if (next === 'forward') {
      onSwitchToForward?.();
      return;
    }
    if (!replyTo) return;
    const one = buildReplyRecipients(replyTo, 'reply', ownIdentityEmails, sourceAccountEmails);
    const all = buildReplyRecipients(replyTo, 'replyAll', ownIdentityEmails, sourceAccountEmails);
    const key = (email?: string) => (email ?? '').trim().toLowerCase();
    const have = new Set([...to, ...cc, ...bcc].map((r) => key(r.email)));
    if (next === 'replyAll') {
      const addTo = all.to.map(toRecipient).filter((r) => !have.has(key(r.email)));
      addTo.forEach((r) => have.add(key(r.email)));
      const addCc = all.cc.map(toRecipient).filter((r) => !have.has(key(r.email)));
      setTo([...to, ...addTo]);
      if (addCc.length > 0) {
        setCc([...cc, ...addCc]);
        setShowCc(true);
      }
    } else {
      const keep = new Set(one.to.map((r) => key(r.email)));
      const added = new Set([...all.to, ...all.cc].map((r) => key(r.email)).filter((e) => !keep.has(e)));
      setTo(to.filter((r) => !added.has(key(r.email))));
      setCc(cc.filter((r) => !added.has(key(r.email))));
    }
    autoRecipientsRef.current = null;
    setReplyKindSwitched(next);
    markEdited();
  };
  const replyKind: ReplyKind | null = titleMode === 'reply' || titleMode === 'replyAll' || titleMode === 'forward' ? titleMode : null;
  const canSwitchReplyKind = !!replyTo && (mode === 'reply' || mode === 'replyAll');
  const dockReplyType = dockCompact && replyKind ? (
    <ReplyTypeMenu
      kind={replyKind}
      kinds={canSwitchReplyKind ? (onSwitchToForward ? ['reply', 'replyAll', 'forward'] : ['reply', 'replyAll']) : [replyKind]}
      onSwitch={canSwitchReplyKind ? switchReplyKind : undefined}
    />
  ) : null;
  // From in a docked reply: folded until asked for, unless it isn't the usual sender.
  const dockFromShown = showDockFrom || fromOverrideEnabled
    || (identities.length > 1 && !!currentIdentity && !!primaryIdentity
      // By address: with several accounts the list's ids carry the account in front.
      && currentIdentity.email.toLowerCase() !== primaryIdentity.email.toLowerCase());
  const saveStatusText = saveStatus === 'saving' ? t('saving')
    : saveStatus === 'saved' ? (savedOnDevice ? tOfflineDrafts('saved_on_device') : t('draft_saved'))
    : saveStatus === 'error' ? t('save_failed') : '';
  // The end of a docked reply's To row: what the title row held (save state,
  // plugin buttons, the panels' Show and Hide, Full screen, Pop out, Close).
  const dockWindowCluster = dockCompact ? (
    <div className="flex shrink-0 items-center gap-0.5 ms-0.5 ps-1.5 border-s border-border/60" data-dock-window-buttons="">
      <span
        className={cn("grid place-items-center", saveStatus === 'idle' ? "w-0 overflow-hidden" : "h-7 w-6")}
        data-testid="composer-save-status"
        data-status={saveStatus}
        title={saveStatusText || undefined}
      >
        {saveStatus === 'saving' && <Save className="w-3.5 h-3.5 animate-pulse text-muted-foreground" aria-hidden="true" />}
        {saveStatus === 'saved' && <Check className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />}
        {saveStatus === 'error' && <X className="w-3.5 h-3.5 text-red-600 dark:text-red-400" aria-hidden="true" />}
        {saveStatusText && <span className="sr-only">{saveStatusText}</span>}
      </span>
      <ComposerHeaderPluginActions composerId={pluginComposerId} />
      {pluginSidebars.modes.left && (
        <ComposerPanelButton side="left" open={isPanelOpen(pluginSidebars.modes.left)} name={pluginSidebars.names.left} shortcut={pluginSidebars.shortcuts.left} onToggle={() => pluginSidebars.toggle('left')} />
      )}
      {pluginSidebars.modes.right && (
        <ComposerPanelButton side="right" open={isPanelOpen(pluginSidebars.modes.right)} name={pluginSidebars.names.right} shortcut={pluginSidebars.shortcuts.right} onToggle={() => pluginSidebars.toggle('right')} />
      )}
      {windowButtons}
    </div>
  ) : null;

  // `keepDraft`: the bin's discard, which deletes the draft once its Undo is
  // over, not here.
  const handleDiscardAndClose = ({ keepDraft = false }: { keepDraft?: boolean } = {}) => {
    cancelSaveAndClose();
    cancelSendUploadWait();
    explicitCloseRef.current = true;
    // Discard owns the whole pending batch. Abort queued controllers too so
    // the serial upload loop skips them after the active upload settles.
    for (const attachment of attachmentsRef.current) {
      attachment.abortController?.abort();
    }
    setShowCloseDialog(false);
    composerEdits.finish();
    if (saveTimeoutRef.current) {
      clearTimeout(saveTimeoutRef.current);
    }
    // Through the login the draft was saved with, not the one the current
    // From belongs to: switching From doesn't move the draft until it is
    // saved again, and the same id names another message on another server.
    const discardedDraftId = draftIdRef.current;
    if (discardedDraftId && onDiscardDraft && !keepDraft) {
      onDiscardDraft(discardedDraftId, {
        accountId: draftAccountIdRef.current,
        localAccountId: draftLocalAccountIdRef.current,
      });
    }
    stateRef.current = { to: '', cc: '', bcc: '', subject: '', body: '', showCc: false, showBcc: false, selectedIdentityId: null, subAddressTag: '', draftId: null, draftAccountId: undefined, draftLocalAccountId: undefined, fromOverrideEnabled: false, fromOverrideEmail: '', fromOverrideName: '', attachments: [], plainTextMode, tags: [] };
    emitClose();
  };

  /**
   * The question before closing or discarding. In the desktop app it is a window of its
   * own; an older shell asks with the OS's message box.
   */
  const openCloseDialog = (kind: 'discard' | 'close') => {
    const inPage = () => {
      setCloseDialogKind(kind);
      setShowCloseDialog(true);
    };
    const discarding = kind === 'discard';
    const asked = askInWindow({
      title: discarding ? t('discard_draft_title') : t('close_draft_title'),
      message: discarding ? t('discard_draft_message') : tUx('save_failed_close'),
      buttons: discarding
        ? [{ label: t('cancel'), variant: 'secondary' }, { label: t('discard'), variant: 'destructive' }]
        : [{ label: t('cancel'), variant: 'secondary' }, { label: t('discard'), variant: 'destructive' }, { label: tUx('try_again') }],
      defaultIndex: discarding ? 0 : 2,
    });
    if (asked) {
      void asked.answer.then((answer) => {
        const button = answer && answer !== 'failed' && 'button' in answer ? answer.button : -1;
        if (answer === 'failed') inPage();
        else if (button === 1) handleDiscardAndClose();
        else if (button === 2) void handleSaveDraftAndClose({ fromClose: true });
        else afterCloseRef.current = null;
      });
      return;
    }
    const dialogs = getDesktopBridge()?.dialogs;
    if (!dialogs) {
      inPage();
      return;
    }
    const buttons = discarding ? [t('discard'), t('cancel')] : [tUx('try_again'), t('discard'), t('cancel')];
    void dialogs.confirm({
      type: 'warning',
      message: discarding ? t('discard_draft_title') : t('close_draft_title'),
      detail: discarding ? t('discard_draft_message') : tUx('save_failed_close'),
      buttons,
      defaultId: discarding ? 1 : 0,
    }).then((choice) => {
      if (buttons[choice] === t('discard')) handleDiscardAndClose();
      else if (!discarding && choice === 0) void handleSaveDraftAndClose({ fromClose: true });
      else afterCloseRef.current = null;
    });
  };

  // Discard deletes the draft, also one that has no unsaved changes, such as
  // a scheduled message reopened with "Cancel and edit". It used to share the
  // X button's path, which closed such a composer and kept the draft.
  // It asks nothing (compose-p2-10): the composer goes at once with "Draft
  // discarded · Undo", as Discard on the "Draft saved" toast does, and the
  // draft is deleted once Undo is no longer offered. Undo brings the composer
  // back with its text where the host can; elsewhere the last saved draft
  // stays in Drafts. A window of its own has the main window say it.
  const handleDiscardClick = () => {
    if (saveCloseAttemptRef.current?.saving) return;
    cancelSaveAndClose();
    if (!isDirtyRef.current && !draftIdRef.current) {
      cleanClose();
      return;
    }
    afterCloseRef.current = null;
    const draftId = draftIdRef.current;
    const where = { accountId: draftAccountIdRef.current, localAccountId: draftLocalAccountIdRef.current };
    const snapshot = snapshotStateRef.current();
    const discard = onDiscardDraft;
    const restore = onRestoreDiscarded;
    const windowDiscarded = ownWindowRef.current?.onDraftDiscarded;
    if (draftId && !windowDiscarded) onDiscardStarted?.(draftId);
    handleDiscardAndClose({ keepDraft: true });
    // Also before the first save: the text must not go without an Undo (desktop-p3-1).
    if (windowDiscarded) {
      windowDiscarded(draftId, where, snapshot);
      return;
    }
    discardWithUndo(
      () => { if (draftId) discard?.(draftId, where); },
      { discarded: tUx('draft_discarded'), undo: tUx('undo') },
      restore ? () => restore(snapshot) : undefined,
    );
  };

  // X, Escape, another message, a host's tab: one rule, as drafts save
  // themselves. Closing keeps the draft and says so, with Discard on the
  // toast; it asks only when the save fails. A message the user hasn't
  // touched (a reply opened and closed again) leaves nothing behind.
  const handleClose = (afterClose?: () => void) => {
    if (saveCloseAttemptRef.current?.saving) return;
    cancelSaveAndClose();
    afterCloseRef.current = afterClose ?? null;
    setCloseSaveFailed(false);
    if (uneditedRef.current || (!isDirtyRef.current && !draftIdRef.current)) {
      cleanClose();
      return;
    }
    const savedAlready = draftIdRef.current !== null
      && changeVersionRef.current === savedVersionRef.current
      && !saveFailedRef.current
      && !attachmentsRef.current.some(att => att.uploading || att.error);
    if (!isDirtyRef.current || savedAlready) {
      announceKeptDraft();
      cleanClose();
      return;
    }
    void handleSaveDraftAndClose({ fromClose: true });
  };

  // Expose the dirty-aware close handler so external hosts (e.g. the Pro tab
  // bar) can trigger the same "Save or discard draft?" guard. Re-assigned on
  // every render to capture the latest closure over the live refs/state.
  useEffect(() => {
    if (!requestCloseRef) return;
    requestCloseRef.current = handleClose;
    return () => {
      requestCloseRef.current = null;
    };
  });

  // Offline. With "Keep mail on this device" on, a send waits in the outbox
  // and goes out once the server answers again. Without it there is nowhere
  // safe to keep a message for later: Send says so and the text stays here.
  const tComposeWindows = useTranslations('compose_windows');
  const browserOnline = useBrowserOnline();
  const [offlineSendNotice, setOfflineSendNotice] = useState<'saved' | 'unsaved' | null>(null);
  const sendOrSayOffline = () => {
    if (typeof navigator !== 'undefined' && navigator.onLine === false && !offlineActive(composingAccountId ?? null)) {
      const saved = !!draftIdRef.current && changeVersionRef.current === savedVersionRef.current && !saveFailedRef.current;
      setOfflineSendNotice(saved ? 'saved' : 'unsaved');
      announceStatus(tComposeWindows(saved ? 'offline_send_saved' : 'offline_send_unsaved'));
      return;
    }
    handleSend();
  };
  // Back online: the notice goes, and what couldn't be saved meanwhile is saved now.
  const wasOnlineRef = useRef(browserOnline);
  useEffect(() => {
    const cameBack = browserOnline && !wasOnlineRef.current;
    wasOnlineRef.current = browserOnline;
    if (!cameBack) return;
    setOfflineSendNotice(null);
    if (saveCloseAttemptRef.current || sentRef.current || isSendingRef.current || !isDirtyRef.current) return;
    if (changeVersionRef.current === savedVersionRef.current && !saveFailedRef.current) return;
    void saveDraftRef.current({ auto: true });
  }, [browserOnline]);
  // Only asked while offline: it reads the organisation's policy and the store's support.
  const offlineHint = browserOnline ? '' : tComposeWindows(offlineActive(composingAccountId ?? null) ? 'offline_hint_outbox' : 'offline_hint');

  // "Edit sender…": From becomes a name and an address to type, starting
  // from the identity's.
  const startFromOverride = () => {
    setFromOverrideEnabled(true);
    if (!fromOverrideEmail && currentIdentity?.email) setFromOverrideEmail(currentIdentity.email);
    if (!fromOverrideName && currentIdentity?.name) setFromOverrideName(currentIdentity.name);
  };

  const handleComposerKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.defaultPrevented) return;
    // Keys from a dialog the composer opened (Insert link, ...) reach here
    // through React's tree although the dialog portals to the body: they
    // belong to that dialog, and Escape must close only it.
    if (!(e.target instanceof Node) || !e.currentTarget.contains(e.target)) return;
    // Same for what is drawn inside the composer: the directory picker and the
    // formatting toolbar's menus, which close on Escape themselves. This
    // handler runs in the capture phase, so they would never see it.
    const targetDialog = e.target instanceof Element ? e.target.closest('[role="dialog"],[role="alertdialog"],[role="menu"]') : null;
    if (targetDialog && e.currentTarget.contains(targetDialog)) return;

    const isPlainEscape = e.key === 'Escape' && !e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey;
    const hasPrimaryModifier = e.ctrlKey || e.metaKey;
    const isSendShortcut = e.key === 'Enter' && hasPrimaryModifier && !e.altKey && !e.shiftKey;
    const isScheduleShortcut = e.key === 'Enter' && hasPrimaryModifier && !e.altKey && e.shiftKey;
    if (!isPlainEscape && !isSendShortcut && !isScheduleShortcut) {
      // Ctrl+S saves the draft (Outlook, Thunderbird, Apple Mail), not the
      // page; Ctrl+Shift+C and Ctrl+Shift+B show Cc and Bcc (Gmail).
      const key = e.key.toLowerCase();
      if (hasPrimaryModifier && !e.altKey && !e.shiftKey && key === 's') {
        e.preventDefault();
        // Says "Draft saved" also when autosave already had everything.
        if (!isSavingAndClosing) {
          void saveDraft({ announce: true }).then((id) => {
            if (!id || saveFailedRef.current) return;
            setSaveStatus('saved');
            setTimeout(() => setSaveStatus((status) => (status === 'saved' ? 'idle' : status)), 2000);
          });
        }
        return;
      }
      if (hasPrimaryModifier && !e.altKey && e.shiftKey && (key === 'c' || key === 'b')) {
        e.preventDefault();
        if (key === 'c') {
          setShowCc(true);
          setTimeout(() => ccInputRef.current?.focus(), 0);
        } else {
          setShowBcc(true);
          setTimeout(() => bccInputRef.current?.focus(), 0);
        }
        return;
      }
      // A plugin's composer button with a shortcut (composer-toolbar-actions)
      // works while the composer has focus, also while typing.
      if (!e.altKey && !hasPrimaryModifier) return;
      const action = actionsFor('composer-toolbar-actions').find((a) => a.shortcut && matchesCombo(a.shortcut, e.nativeEvent));
      if (!action) return;
      e.preventDefault();
      void runAction(action, 'composer-toolbar-actions', composerActionContext());
      return;
    }

    if (
      showTemplatePicker ||
      filesPicker ||
      showSaveAsTemplate ||
      showScheduleDialog ||
      sendWarnings ||
      showCloseDialog
    ) return;

    if (isPlainEscape) {
      if (activeAutoField) return;
      // A selected recipient: Escape only lets go of it (its own handler).
      if (e.target instanceof Element && e.target.closest('[data-recipient-chip]')) return;
      // Same for the "@" recipient list in the body: this handler runs in the
      // capture phase, before the editor could close the list itself.
      if (isRecipientMentionActive(editorRef.current)) return;
      // Same for an armed format painter: Escape puts it down (its own
      // handler), and only the next Escape closes the composer. The painter
      // is armed across renders, so the editor's element says whether it is
      // (the painter's state itself lives inside the editor component).
      if (editorRef.current && !editorRef.current.isDestroyed
        && editorRef.current.view.dom.hasAttribute("data-format-painter")) return;
      // And for proofreading's popup and panel: Escape closes only them.
      if (proofreading.popup || proofreading.panel) return;
      e.preventDefault();
      // Full screen first goes back to where the composer was.
      if (maximized) {
        setMaximized(false);
        return;
      }
      handleClose();
      return;
    }

    // Match the disabled Send controls while Save and close owns the draft.
    if (isSavingAndClosing) {
      e.preventDefault();
      return;
    }

    if (isSendShortcut) {
      if (e.repeat) {
        e.preventDefault();
        return;
      }

      e.preventDefault();
      sendOrSayOffline();
      return;
    }

    if (isScheduleShortcut) {
      e.preventDefault();
      if (!e.repeat && composerClient?.hasDelayedSend()) openScheduleDialog();
    }
  };

  // The desktop app's Message menu while this composer is open: the same handlers as
  // its buttons and keys (lib/desktop/commands.ts). Nothing in a browser.
  useDesktopCommands({
    'compose.send': () => { if (!isSavingAndClosing) void handleSend(); },
    'compose.saveDraft': () => { void saveDraft({ announce: true }); },
    'compose.attach': () => fileInputRef.current?.click(),
  }, {
    'compose.send': !!canSend && !isSending && !isSavingAndClosing,
    'compose.saveDraft': !isSavingAndClosing,
    'compose.attach': !isSavingAndClosing,
  });

  // One Send, one Discard and one Offline note per composer: in the title row,
  // or in the bar where there is no title row (a docked reply, Mountain View's window).
  const offlineLabel = !browserOnline ? (
    <span className="flex shrink-0 items-center gap-1 text-xs text-muted-foreground" title={offlineHint} data-testid="composer-offline">
      <CloudOff className="h-3.5 w-3.5" aria-hidden="true" />
      <span className="max-md:sr-only">{tComposeWindows('offline')}</span>
      <span className="sr-only">{offlineHint}</span>
    </span>
  ) : null;
  const discardControl = mvWindow ? (
    <button
      type="button"
      onClick={handleDiscardClick}
      data-mv-discard=""
      className="grid h-9 w-9 place-items-center rounded-full text-sm text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
      title={t('discard')}
      aria-label={t('discard')}
    >
      <Trash2 className="w-5 h-5" />
    </button>
  ) : (
    <Button
      type="button"
      variant="ghost"
      onClick={handleDiscardClick}
      data-testid="composer-discard"
      aria-label={t('discard')}
      title={t('discard')}
      className="shrink-0 px-2.5 text-muted-foreground hover:text-destructive hover:bg-destructive/10 max-md:h-11 max-md:w-11"
    >
      <Trash2 className="w-4 h-4" aria-hidden="true" />
      <span className="sr-only">{t('discard')}</span>
    </Button>
  );
  const sendControl = composerClient?.hasDelayedSend() || hasSendMenuActions ? (
    <div data-mv-send={mvWindow ? "" : undefined} className="relative inline-flex shrink-0">
      <Button
        onClick={() => sendOrSayOffline()}
        disabled={!canSend || isSending || isSavingAndClosing}
        title={getSendTooltip()}
        data-testid="composer-send"
        className="rounded-e-none border-e border-primary-foreground/20 max-md:h-11 max-md:px-3"
      >
        <Send className="w-4 h-4 me-2 max-md:me-1.5" />
        {t('send')}
      </Button>
      <Button
        type="button"
        onMouseDown={(e) => { if (showSendMenu) e.stopPropagation(); }}
        onClick={handleSendArrow}
        disabled={!canSend || isSending || isSavingAndClosing}
        title={composerClient?.hasDelayedSend() ? t('schedule_send') : tViewer('more_actions')}
        aria-label={composerClient?.hasDelayedSend() ? t('schedule_send') : tViewer('more_actions')}
        className="rounded-s-none px-2 max-md:h-11 max-md:min-w-11"
        aria-haspopup={sendArrowSchedules ? 'dialog' : 'menu'}
        aria-expanded={sendArrowSchedules ? undefined : showSendMenu}
      >
        <ChevronDown className="w-4 h-4" />
      </Button>
    </div>
  ) : (
    <Button
      onClick={() => sendOrSayOffline()}
      disabled={!canSend || isSending || isSavingAndClosing}
      title={getSendTooltip()}
      data-testid="composer-send"
      data-mv-send={mvWindow ? "" : undefined}
      className="shrink-0 max-md:h-11 max-md:px-4"
    >
      <Send className="w-4 h-4 me-2 max-md:me-1.5" />
      {t('send')}
    </Button>
  );
  const pluginRow = (pluginToolbarOffers.length > 0 || pluginAttachmentSourceOffers.length > 0) ? (
          <div className="flex flex-wrap items-center gap-1 border-t border-border px-4 py-1.5 bg-background shrink-0" data-composer-plugin-row="">
            <PluginSlot name="composer-toolbar" extraProps={pluginToolbarProps} />
            {/* Lets a plugin offer an alternative attachment source (an
                external file browser, cloud storage picker, etc). The plugin
                calls `onAttach` once it has uploaded the chosen file to JMAP
                itself (api.jmap.uploadBlob) and just wants it added to this
                draft. */}
            <PluginSlot
              name="composer-attachment-source"
              extraProps={pluginAttachmentSourceProps}
            />
          </div>
        ) : null;
  const offlineNotice = offlineSendNotice && !browserOnline ? (
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-t bg-muted px-4 py-2 text-sm text-foreground" data-testid="composer-offline-notice">
            <CloudOff className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span className="min-w-0">{tComposeWindows(offlineSendNotice === 'saved' ? 'offline_send_saved' : 'offline_send_unsaved')}</span>
            {offlineAllowed(composingAccountId ?? null) && (
              <a
                href={appPath(buildSettingsPath('backup', 'offline'))}
                target="_blank"
                rel="noopener"
                className="font-medium text-primary underline underline-offset-2"
              >
                {tOffline('settings.keep_label')}
              </a>
            )}
          </div>
        ) : null;
  const composerBar = (
        <div
          data-composer-footer={mvWindow ? "" : undefined}
          data-composer-bar={mvWindow ? undefined : ""}
          data-toast-avoid={mvWindow ? "bottom" : undefined}
          data-mv-compose-footer={mvWindow ? "" : undefined}
          className={cn(
            "@container/composer-bar flex items-center justify-between gap-2 px-4 bg-background shrink-0",
            mvWindow
              ? "gap-1 py-2.5 max-md:py-1.5 pb-[calc(0.625rem+env(safe-area-inset-bottom)/2)]"
              // Under the fields: the tools for what is written below.
              : "py-1 max-md:py-0.5",
            !mvWindow && !dockCompact && "border-t border-border/50",
            // One row with Send in a docked reply (labels by ComposerBarCompactContext).
            dockCompact && "px-3",
          )}
        >
          {/* Left side actions. Plugins add to them: past the room they wrap, not under Discard. */}
          <ComposerBarLabelsFitContext.Provider value={barLabelsFit}>
          <div ref={footerToolsRef} className="flex min-w-0 flex-1 flex-wrap items-center gap-1">
            <input
              ref={fileInputRef}
              type="file"
              multiple
              onChange={handleFileSelect}
              className="hidden"
              accept="*/*"
            />
            {recentOffered || (filesEnabled && composerClient?.supportsFiles?.()) || hasAttachMenuActions ? (
              <ComposerToolbarMenu icon={Paperclip} label={t('attach')} testId="composer-attach-menu">
                {(close) => <>
                  {/* As Outlook's: the recent files first, one click attaches one and closes. */}
                  {recentOffered && (
                    <RecentFilesMenuSection
                      onPick={(file) => { close(); void attachRecentFile(file); }}
                      maxBytes={recentFileLimit()}
                    />
                  )}
                  <ComposerToolbarMenuItem
                    icon={Upload}
                    onSelect={() => { close(); fileInputRef.current?.click(); }}
                    testId="composer-attach-from-device"
                  >
                    {isDesktopApp() ? tRecent('browse') : t('attach_from_device')}
                  </ComposerToolbarMenuItem>
                  {filesEnabled && composerClient?.supportsFiles?.() && (
                    <ComposerToolbarMenuItem
                      icon={Folder}
                      onSelect={() => { close(); setFilesPicker({ client: composerClient, accountId: composerAccountId }); }}
                      testId="composer-attach-from-files"
                    >
                      {isDesktopApp() ? tRecent('from_files') : t('attach_from_files')}
                    </ComposerToolbarMenuItem>
                  )}
                  <ComposerPluginMenuItems surface="composer-attach-menu" context={composerActionContext} onSelect={close} separator />
                </>}
              </ComposerToolbarMenu>
            ) : (
              <Button
                variant="ghost"
                onClick={() => fileInputRef.current?.click()}
                className="h-9 max-md:h-11 max-md:min-w-11 justify-center gap-1.5 px-2 sm:px-2.5"
                title={t('attach')}
                aria-label={t('attach')}
              >
                <Paperclip className="w-4 h-4" />
                <span className={cn(barLabelClasses(false, barLabelsFit).label, "text-sm")}>{t('attach')}</span>
              </Button>
            )}
            {!plainTextMode && mvWindow && (
              <Button
                variant="ghost"
                size="icon"
                onClick={() => setMvShowFormatting((v) => !v)}
                className={cn("h-9 w-9 max-md:h-11 max-md:w-11", mvShowFormatting && "bg-accent text-accent-foreground")}
                data-mv-formatting-toggle=""
                title={t('formatting')}
                aria-label={t('formatting')}
                aria-pressed={mvShowFormatting}
              >
                <Type className="w-4 h-4" />
              </Button>
            )}
            {/* Plugins' formatting buttons, here while the toolbar is folded away. */}
            {!plainTextMode && mvWindow && !mvShowFormatting && (
              <ComposerPluginFormatButtons surface="composer-format-actions" context={composerActionContext} />
            )}
            {templatesEnabled && (
              <ComposerToolbarMenu icon={LayoutTemplate} label={t('templates_menu')} testId="composer-templates-menu">
                {(close) => <>
                  <ComposerToolbarMenuItem icon={LayoutTemplate} onSelect={() => { close(); setShowTemplatePicker(true); }}>
                    {t('insert_template')}
                  </ComposerToolbarMenuItem>
                  {!personalTemplatesHidden && (
                    <ComposerToolbarMenuItem icon={Save} onSelect={() => { close(); setShowSaveAsTemplate(true); }}>
                      {t('save_as_template')}
                    </ComposerToolbarMenuItem>
                  )}
                </>}
              </ComposerToolbarMenu>
            )}
            {fileTargets && fileTargets.length > 0 && (
              <ComposerFileInMenu folders={fileTargets} value={fileInMailboxId} onChange={setFileInMailboxId} />
            )}
            {/* Sign/encrypt controls are contributed by crypto plugins via the
                composer-toolbar slot (rendered below). */}
            <ComposerToolbarMenu
              icon={SlidersHorizontal}
              label={t('options')}
              activeCount={[plainTextMode, requestReadReceipt, sendDsn, requireTls, priority !== 'normal'].filter(Boolean).length + pluginOptionsOn}
              testId="composer-options-menu"
            >
              {(close) => <>
                <ComposerToolbarMenuCheckItem
                  checked={plainTextMode}
                  onToggle={togglePlainTextMode}
                  description={t('option_plain_text_hint')}
                  testId="composer-format-toggle"
                >
                  {t('option_plain_text')}
                </ComposerToolbarMenuCheckItem>
                <ComposerToolbarMenuCheckItem
                  checked={requestReadReceipt}
                  onToggle={() => setRequestReadReceipt(v => !v)}
                  description={t('option_read_receipt_hint')}
                  testId="composer-read-receipt-toggle"
                >
                  {t('option_read_receipt')}
                </ComposerToolbarMenuCheckItem>
                {dsnOffered && (
                  <ComposerToolbarMenuCheckItem
                    checked={requestDsn}
                    onToggle={() => setRequestDsn(v => !v)}
                    description={t('option_dsn_hint')}
                    testId="composer-dsn-toggle"
                  >
                    {t('option_dsn')}
                  </ComposerToolbarMenuCheckItem>
                )}
                {/* REQUIRETLS only secures the way there, so it is an advanced
                    option; one already ticked stays visible to untick. */}
                {composerClient?.supportsSubmissionExtension?.('REQUIRETLS') && (showAdvancedSettings || requireTls) && (
                  <ComposerToolbarMenuCheckItem
                    checked={requireTls}
                    onToggle={() => setRequireTls(v => !v)}
                    description={tWords('require_tls_hint')}
                    testId="composer-require-tls-toggle"
                  >
                    {tWords('require_tls')}
                  </ComposerToolbarMenuCheckItem>
                )}
                {/* Encrypting is a crypto plugin's job (S/MIME, PGP). Without
                    one, say where to get it rather than offer nothing. */}
                {(emailHooks.onComposeSend?.size ?? 0) === 0 && isFeatureEnabled('pluginsEnabled') && !ownWindow && (
                  <ComposerToolbarMenuItem
                    icon={Lock}
                    muted
                    description={tWords('encrypt_hint')}
                    onSelect={() => { close(); router.push('/settings/addons'); }}
                    testId="composer-encrypt-setup"
                  >
                    {tWords('encrypt')}
                  </ComposerToolbarMenuItem>
                )}
                <div role="separator" className="my-1 h-px bg-border" />
                <div role="group" aria-label={t('option_priority')} data-testid="composer-priority">
                  <div className="px-3 pt-1 pb-0.5 text-xs font-medium text-muted-foreground" aria-hidden="true">{t('option_priority')}</div>
                  {(['high', 'normal', 'low'] as const).map((level) => (
                    <ComposerToolbarMenuRadioItem
                      key={level}
                      checked={priority === level}
                      onSelect={() => setPriority(level)}
                      testId={`composer-priority-${level}`}
                    >
                      {t(`option_priority_${level}`)}
                    </ComposerToolbarMenuRadioItem>
                  ))}
                </div>
                {classification.policy.list.length > 0 && (
                  <>
                    <div role="separator" className="my-1 h-px bg-border" />
                    <div role="group" aria-label={tClassification('picker_label')} data-testid="composer-options-classification">
                      <div className="px-3 pt-1 pb-0.5 text-xs font-medium text-muted-foreground" aria-hidden="true">{tClassification('picker_label')}</div>
                      {[...(classification.policy.required ? [] : [null]), ...classification.policy.list].map((option) => (
                        <ComposerToolbarMenuRadioItem
                          key={option?.id ?? 'none'}
                          checked={(classification.label?.id ?? null) === (option?.id ?? null)}
                          onSelect={() => classification.setChoice(option?.id ?? null)}
                          testId={`composer-options-label-${option?.id ?? 'none'}`}
                        >
                          {option?.name ?? tClassification('none')}
                        </ComposerToolbarMenuRadioItem>
                      ))}
                    </div>
                  </>
                )}
                <ComposerPluginMenuItems surface="composer-options-menu" context={composerActionContext} onSelect={close} separator />
                <ComposerPluginMenuItems surface="composer-toolbar-actions" context={composerActionContext} onSelect={close} separator onlyWhenNarrow />
              </>}
            </ComposerToolbarMenu>
            <ComposerToolbarMenu
              icon={Tag}
              label={t('tags')}
              activeCount={selectedTagIds.length}
              testId="composer-tags-menu"
            >
              {() => (
                <div className="w-56 max-w-[18rem]" data-testid="composer-tag-picker">
                  <TagPicker
                    selectedIds={selectedTagIds}
                    onToggle={handleToggleTag}
                    scope={tagScope}
                  />
                </div>
              )}
            </ComposerToolbarMenu>
            {/* Last of the bar's own tools: it goes away once used, and nothing
                of them slides under the pointer then. */}
            {canInsertSignature && (
              <ComposerToolbarButton
                icon={Signature}
                label={t('signature')}
                title={t('insert_signature')}
                onClick={insertSignature}
                testId="composer-insert-signature"
              />
            )}
            <ComposerPluginToolbarButtons surface="composer-toolbar-actions" context={composerActionContext} />
            <ProofreadingStatus proofreading={proofreading} plainTextMode={plainTextMode} />
          </div>
          </ComposerBarLabelsFitContext.Provider>

          {/* The end: Formatting, which opens the toolbar over the text. Without a
              title row (a docked reply, Mountain View's window) Discard and Send too. */}
          <div className="flex shrink-0 items-center gap-2">
            {/* Plugins' formatting buttons beside it, while the toolbar is folded away. */}
            {!plainTextMode && !mvWindow && !showFormatting && (
              <ComposerPluginFormatButtons surface="composer-format-actions" context={composerActionContext} />
            )}
            {!plainTextMode && !mvWindow && (
              <Button
                type="button"
                variant="ghost"
                onClick={() => setFormattingBar(!showFormatting)}
                className={cn("h-9 max-md:h-11 max-md:min-w-11 justify-center gap-1.5 px-2 sm:px-2.5", showFormatting && "bg-accent text-accent-foreground")}
                data-formatting-toggle=""
                title={t('formatting')}
                aria-label={t('formatting')}
                aria-pressed={showFormatting}
              >
                <Type className="w-4 h-4" aria-hidden="true" />
                <span className={cn(barLabelClasses(dockCompact, barLabelsFit).label, "text-sm")} aria-hidden="true">{t('formatting')}</span>
              </Button>
            )}
            {(mvWindow || dockCompact) && <>{offlineLabel}{discardControl}{sendControl}</>}
          </div>
        </div>
  );

  return (
    <ComposerBarCompactContext.Provider value={dockCompact}>
    <div
      ref={setComposerRootEl}
      data-testid="email-composer"
      // Edits made while the draft moves wouldn't move with it.
      inert={isPoppingOut || undefined}
      // The header row on top, across the plugin panels too, so the window
      // buttons and Close end the whole composer; panels and message below.
      data-tour="composer"
      className={cn(
        "flex flex-col h-full bg-background relative",
        className,
        // Over everything but dialogs (z-60) and toasts; below the desktop app's window controls.
        // At the folder sidebar's z-50 and after it in the page, so over it (compose-p2-5).
        // Its header is the window's top row, beside the controls, as the inline composer's
        // is: an empty band for the controls stood above it (compose-p3-16). Below the
        // desktop app's menu bar when that shows.
        maximized && "fixed inset-0 top-[var(--titlebar-inset)] z-50 h-auto",
      )}
      data-maximized={maximized || undefined}
      onKeyDownCapture={handleComposerKeyDown}
      // Bubble phase, in the same batch as the field's own onChange. A state
      // change in the capture phase renders first and puts the old value back.
      onInput={markEditedOnInput}
      onChange={markEdited}
      onPaste={markEdited}
      onCut={markEdited}
      onDrop={markEdited}
    >
      <div role="status" aria-live="polite" aria-atomic="true" className="sr-only" data-testid="composer-live-region">
        {liveMessage && <span key={liveMessage.n}>{liveMessage.text}</span>}
      </div>
      {/* Header - mobile: clean bar with close/send, desktop: title bar.
          In Mountain View's window it is the window's title bar instead. */}
      {mvWindow?.variant === "inline" ? (
        <div className="@container/composer-head flex items-stretch h-10 shrink-0 border-b border-border/50" data-mv-compose-inline-bar="" {...headerDropProps}>
          {panelHead('left', 'px-1.5')}
          <div className="flex-1 min-w-0 flex items-center gap-2 ps-4 pe-1.5">
            {titleMode === 'replyAll'
              ? <ReplyAll className="w-4 h-4 text-muted-foreground flex-shrink-0" />
              : titleMode === 'forward'
                ? <Forward className="w-4 h-4 text-muted-foreground flex-shrink-0" />
                : <Reply className="w-4 h-4 text-muted-foreground flex-shrink-0" />}
            <h3 className="flex-1 min-w-0 truncate text-sm" data-testid="composer-save-status" data-status={saveStatus}>
              {titleMode === 'reply' ? t('reply') : titleMode === 'replyAll' ? t('reply_all') : titleMode === 'forward' ? t('forward') : t('new_message')}
            </h3>
            {saveStatus === 'saving' && <Save className="w-3.5 h-3.5 animate-pulse text-muted-foreground flex-shrink-0" aria-label={t('saving')} />}
            <ComposerHeaderPluginActions composerId={pluginComposerId} />
            {leftPanelToggle}
            {rightPanelToggle}
            {!rightPanelOpen && mvInlineButtons}
          </div>
          {panelHead('right', 'ps-1.5 pe-1.5', mvInlineButtons, 'gap-2')}
        </div>
      ) : mvWindow ? (
        <div
          className={cn(
            "@container/composer-head flex items-stretch h-10 shrink-0 bg-[var(--mv-search-bg)]",
            mvWindow.state === "minimized" && "cursor-pointer",
          )}
          data-mv-compose-titlebar=""
          onClick={mvWindow.state === "minimized" ? () => mvWindow.setState("normal") : undefined}
          {...headerDropProps}
        >
          {mvWindow.state !== "minimized" && panelHead('left', 'px-1.5')}
          <div className="flex-1 min-w-0 flex items-center gap-1 ps-4 pe-1.5">
            <h3 className="flex-1 min-w-0 truncate text-sm font-medium" data-testid="composer-save-status" data-status={saveStatus}>
              {titleMode !== 'compose'
                ? (subject || t('new_message'))
                : t('new_message')}
            </h3>
            {saveStatus === 'saving' && <Save className="w-3.5 h-3.5 animate-pulse text-muted-foreground flex-shrink-0" aria-label={t('saving')} />}
            {mvWindow.state !== "minimized" && <ComposerHeaderPluginActions composerId={pluginComposerId} />}
            {mvWindow.state !== "minimized" && leftPanelToggle}
            {mvWindow.state !== "minimized" && rightPanelToggle}
            {(mvWindow.state === "minimized" || !rightPanelOpen) && mvWindowButtons}
          </div>
          {mvWindow.state !== "minimized" && panelHead('right', 'ps-1.5 pe-1.5', mvWindowButtons, 'gap-1')}
        </div>
      ) : dockCompact ? null : (
      <div ref={setComposerHeader} className="@container/composer-head flex items-stretch md:h-14 border-b bg-background shrink-0" data-composer-header="" {...headerDropProps}>
        {panelHead('left', 'px-2')}
        <div className="flex-1 min-w-0 flex items-center gap-3 px-4 py-2 md:py-0">
        {closeBesideControls && composerCloseButton}
        {/* A folded panel's Show button where the panel goes: the left one's at the start, the right one's before the window buttons. */}
        {leftPanelToggle && <div className="hidden md:flex -ms-2">{leftPanelToggle}</div>}
        <div className="flex-1 min-w-0 flex items-center gap-3">
          <div className="flex min-w-0 items-center gap-2" data-testid="composer-save-status" data-status={saveStatus}>
            <h3 className="min-w-0 truncate font-semibold text-base">
              {titleMode === 'reply' ? t('reply') : titleMode === 'replyAll' ? t('reply_all') : titleMode === 'forward' ? t('forward') : t('new_message')}
            </h3>
            {/* On a phone the title row is full with Discard and Send: only a failed save shows there. */}
            {saveStatus === 'saving' && (
              <div className={cn("flex items-center gap-1 text-xs text-muted-foreground", phoneLayout && "max-md:hidden")}>
                <Save className="w-3 h-3 animate-pulse" />
                <span className={phoneLayout ? "hidden md:inline" : undefined}>{t('saving')}</span>
              </div>
            )}
            {saveStatus === 'saved' && (
              <div className={cn("flex items-center gap-1 text-xs text-emerald-600 dark:text-emerald-400", phoneLayout && "max-md:hidden")}>
                <Check className="w-3 h-3" />
                <span className={phoneLayout ? "hidden md:inline" : undefined}>{savedOnDevice ? tOfflineDrafts('saved_on_device') : t('draft_saved')}</span>
              </div>
            )}
            {saveStatus === 'error' && (
              <div className="flex items-center gap-1 text-xs text-red-600 dark:text-red-400">
                <AlertCircle className="w-3 h-3" />
                <span className={phoneLayout ? "hidden md:inline" : undefined}>{t('save_failed')}</span>
              </div>
            )}
          </div>
        </div>
        <ComposerHeaderPluginActions composerId={pluginComposerId} />
        {rightPanelToggle}
        {offlineLabel}
        {discardControl}
        {!rightPanelOpen && windowTools}
        {sendControl}
        {!rightPanelOpen && !closeBesideControls && composerCloseButton}
        </div>
        {panelHead('right', 'ps-1.5 pe-4', windowButtons, 'gap-3')}
      </div>
      )}

      {/* The left panel, the message and the right panel, under the header. */}
      <div className="flex flex-1 min-h-0 relative" data-composer-panels="">
      <ComposerPluginSidebar side="left" mode={pluginSidebars.modes.left} extraProps={pluginSidebarLeftProps} width={pluginSidebars.widths.left} onWidthChange={(w) => pluginSidebars.setSideWidth('left', w)} />
    <div
      className="flex flex-col h-full bg-background relative flex-1 min-w-0"
      onDragEnter={handleDragEnter}
      onDragLeave={handleDragLeave}
      onDragOver={handleDragOver}
      onDrop={handleDrop}
    >
      {/* Drag overlay */}
      {isDraggingOver && (
        <div className="absolute inset-0 z-50 flex items-center justify-center bg-background/80 border-2 border-dashed border-primary rounded-lg pointer-events-none">
          <div className="flex flex-col items-center gap-2 text-primary">
            <Paperclip className="w-8 h-8" />
            <span className="text-sm font-medium">{t('drop_files')}</span>
          </div>
        </div>
      )}
      {/* Fields + body. While pinFields holds, the fields sit outside the
          body's scroll container so From/To/Cc/Bcc/Subject stay reachable
          while scrolling long bodies, matching the pinned formatting toolbar
          (see rich-text-editor.tsx). Otherwise this wrapper is the scroll
          container and the fields scroll away with the body. */}
      <div
        ref={composerMainRef}
        className={cn("flex-1 min-h-0 flex flex-col", !pinFields && "overflow-y-auto")}
      >
      <div ref={composerFieldsRef} className={cn("shrink-0 space-y-0 border-b", dockCompact && "@container/dock-fields")}>
          {/* From field */}
          <div className={cn("flex items-center gap-2 px-4 py-2.5 border-b border-border/50", dockCompact && "py-1", dockCompact && !dockFromShown && "hidden")} data-composer-from="">
            <span className="text-sm text-muted-foreground min-w-12 md:min-w-16 shrink-0 whitespace-nowrap">{t('from')}:</span>
            <div className={cn("flex-1 flex items-center gap-1 min-w-0", fromOverrideEnabled && "flex-wrap")}>
              {sendingAccount && (
                <span
                  data-composer-from-account={sendingAccount.id}
                  title={t('from_account', { name: accountNameOf(sendingAccount.id) })}
                  className="inline-flex items-center gap-1.5 shrink-0 max-w-[40%] md:max-w-[14rem] me-1 text-sm text-muted-foreground"
                >
                  <span
                    aria-hidden="true"
                    className="w-2.5 h-2.5 rounded-full shrink-0"
                    style={{ backgroundColor: accountDotColor(sendingAccount.avatarColor) }}
                  />
                  {/* An account named by its address would repeat the From
                      address next to it: then the colour alone says which. */}
                  {!sameAddress(accountNameOf(sendingAccount.id), currentIdentity?.email ? toUnicodeEmail(currentIdentity.email) : '') && (
                    <span aria-hidden="true" className="truncate" dir="auto">{accountNameOf(sendingAccount.id)}</span>
                  )}
                  <span className="sr-only">{t('from_account', { name: accountNameOf(sendingAccount.id) })}</span>
                </span>
              )}
              {fromOverrideEnabled ? (
                // Both fields need room to type in: on a narrow composer they take a
                // line of their own, or a line each, rather than squeeze to nothing.
                <div className="flex-1 flex flex-wrap items-center gap-1 min-w-52">
                  <Input
                    value={fromOverrideName}
                    onChange={(e) => setFromOverrideName(e.target.value)}
                    placeholder={t('from_override.name_placeholder')}
                    className="h-7 text-sm flex-1 min-w-32 md:flex-none md:w-40"
                    aria-label={t('from_override.name_label')}
                  />
                  <Input
                    value={fromOverrideEmail}
                    onChange={(e) => setFromOverrideEmail(e.target.value)}
                    placeholder={t('from_override.email_placeholder')}
                    type="email"
                    className="h-7 text-sm flex-[2] min-w-32 font-mono"
                    aria-label={t('from_override.email_label')}
                  />
                </div>
              ) : identities.length > 0 ? (
                <select
                  ref={fromSelectRef}
                  data-testid="composer-from"
                  aria-label={t('from')}
                  value={currentIdentity?.id || ''}
                  onChange={(e) => {
                    // The sender's rarer options sit at the end of the list.
                    if (e.target.value === FROM_SUB_ADDRESS) {
                      setSubAddressOpen(true);
                      return;
                    }
                    if (e.target.value === FROM_EDIT_SENDER) {
                      startFromOverride();
                      return;
                    }
                    setSelectedIdentityId(e.target.value);
                    setIdentityPickedByUser(true);
                    notifyIdentitySelected(identities, e.target.value);
                  }}
                  // As wide as the address, not the row: in a wide composer
                  // the arrow sat a screen away from what it changes.
                  className="flex-initial max-w-[40rem] bg-transparent text-sm text-foreground outline-none cursor-pointer hover:text-muted-foreground transition-colors min-w-0 truncate"
                >
                  {/* The chosen address of a login that left the list: still
                      shown as the sender, and not to be picked again. */}
                  {composerFrom.unlisted && currentIdentity && (
                    <option value={currentIdentity.id} disabled dir="ltr" data-composer-from-unlisted="">
                      {currentIdentity.email
                        ? (currentIdentity.name ? `${currentIdentity.name} <${toUnicodeEmail(currentIdentity.email)}>` : toUnicodeEmail(currentIdentity.email))
                        : toUnicodeEmail(useAccountStore.getState().getAccountById(identityLogin ?? '')?.email ?? identityLogin ?? '')}
                    </option>
                  )}
                  {identityGroups.length > 0
                    ? identityGroups.map((group) => ({ ...group, identities: group.identities.filter(listedInFrom) }))
                      .filter((group) => group.identities.length > 0)
                      .map((group) => (
                        <optgroup key={group.localAccountId} label={toUnicodeEmail(group.accountLabel)}>
                          {group.identities.map((identity) => {
                            const displayEmail = toUnicodeEmail(subAddressTag
                              ? generateSubAddress(identity.email, subAddressTag, subAddressDelimiter)
                              : identity.email);
                            return (
                              <option key={identity.id} value={identity.id} dir="ltr">
                                {identity.name ? `${identity.name} <${displayEmail}>` : displayEmail}
                              </option>
                            );
                          })}
                        </optgroup>
                      ))
                    : identities.filter(listedInFrom).map((identity) => {
                        const displayEmail = toUnicodeEmail(subAddressTag
                          ? generateSubAddress(identity.email, subAddressTag, subAddressDelimiter)
                          : identity.email);
                        return (
                          <option key={identity.id} value={identity.id} dir="ltr">
                            {identity.name ? `${identity.name} <${displayEmail}>` : displayEmail}
                          </option>
                        );
                      })}
                  <option value={FROM_SUB_ADDRESS}>{tUx('from_sub_address')}</option>
                  {customFromEnabled && <option value={FROM_EDIT_SENDER}>{tUx('from_edit_sender')}</option>}
                </select>
              ) : (
                <span data-testid="composer-from" className="text-sm text-foreground flex-1 truncate">
                  {subAddressTag ? (
                    <span className="font-mono">
                      {toUnicodeEmail(generateSubAddress(primaryIdentity?.email || '', subAddressTag, subAddressDelimiter))}
                    </span>
                  ) : (
                    <bdi>
                      {primaryIdentity?.name
                        ? `${primaryIdentity.name} <${toUnicodeEmail(primaryIdentity.email)}>`
                        : toUnicodeEmail(primaryIdentity?.email || '')}
                    </bdi>
                  )}
                </span>
              )}
              {!fromOverrideEnabled && (
                <SubAddressHelper
                  hideTrigger={identities.length > 0}
                  open={identities.length > 0 ? subAddressOpen : undefined}
                  onOpenChange={setSubAddressOpen}
                  baseEmail={
                    (selectedIdentityId
                      ? identities.find(id => id.id === selectedIdentityId)?.email
                      : primaryIdentity?.email) || ''
                  }
                  recipientEmails={withInput(to, toInput).map(r => r.email)}
                  onSelectTag={setSubAddressTag}
                />
              )}
              {!fromOverrideEnabled && subAddressTag && (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => setSubAddressTag('')}
                  className="h-6 px-2 text-xs"
                  title={t('remove_sub_address')}
                >
                  <X className="w-3 h-3" />
                </Button>
              )}
              {customFromEnabled && (fromOverrideEnabled || identities.length === 0) && (
                <Button
                  type="button"
                  variant={fromOverrideEnabled ? 'outline' : 'ghost'}
                  size="sm"
                  onClick={() => {
                    if (fromOverrideEnabled) {
                      setFromOverrideEnabled(false);
                    } else {
                      startFromOverride();
                    }
                  }}
                  className="h-6 px-2 text-xs shrink-0"
                  title={t('from_override.toggle_tooltip')}
                >
                  {fromOverrideEnabled ? t('from_override.toggle_on') : t('from_override.toggle_off')}
                </Button>
              )}
            </div>
          </div>
          {overrideEnvelopeFallback && (
            <p className="ps-[4.5rem] md:ps-[5.5rem] pe-4 py-1.5 text-xs text-muted-foreground border-b border-border/50">
              {t('from_override.envelope_notice', { identity: overrideEnvelopeFallback })}
            </p>
          )}
          {/* The account of the From address is not connected: the message
              can't be saved or sent until it is, or another address is picked. */}
          {fromLoginGone && (
            <p role="status" data-composer-from-not-connected="" className="ps-[4.5rem] md:ps-[5.5rem] pe-4 py-1.5 text-xs text-destructive border-b border-border/50">
              {tNotifications('not_connected')}
            </p>
          )}

          {/* To field */}
          <div
            data-testid="composer-to"
            data-composer-to-row=""
            // The label and buttons stay on the first line of addresses when
            // they wrap or a hint shows under them, not halfway down the row.
            className={cn("flex gap-2 px-4 py-2.5 border-b border-border/50 relative", dockCompact ? "items-center py-1 ps-3 pe-2" : "items-start", shakeField === 'to' && "animate-shake")}
            {...(dockCompact ? headerDropProps : {})}
            // The field stops short of a wide row (below): a click in the
            // space after its buttons still goes to the address input.
            onClick={(e) => { if (e.target === e.currentTarget) toInputRef.current?.focus(); }}
          >
            {dockReplyType}
            <span id={fieldLabelId('to')} className={cn("text-sm text-muted-foreground min-w-12 md:min-w-16 shrink-0 whitespace-nowrap", dockCompact ? "min-w-0 md:min-w-0" : "mt-1")}>{t('to')}:</span>
            <RecipientChipInput
              labelId={fieldLabelId('to')}
              chips={to}
              onChipsChange={(next) => {
                setTo(next);
                if (validationErrors.to) setValidationErrors(prev => ({ ...prev, to: false }));
              }}
              inputText={toInput}
              onInputChange={setToInput}
              inputRef={toInputRef}
              placeholder={t('to_placeholder')}
              field="to"
              onAutocomplete={handleAutocomplete}
              onAutoKeyDown={handleAutoKeyDown}
              onAutoBlur={handleAutoBlur}
              activeAutoField={activeAutoField}
              autocompleteResults={autocompleteResults}
              autoSelectedIndex={autoSelectedIndex}
              dropdownRef={toDropdownRef}
              onInsertAutocomplete={insertAutocomplete}
              canSearchServer={canSearchServer}
              onServerSearch={handleServerSearch}
              isSearchingServer={isSearchingServer}
              serverSearchQuery={autoQuery}
              autocompleteResultsQuery={autoResultsQuery}
              validationError={validationErrors.to}
              validationMessage={t('validation.recipient_required')}
              onTab={focusAfterRecipients}
              onMoveChip={handleMoveChip}
              // On a wide screen the field stops at a readable width, so
              // Contacts, Cc and Bcc stay next to the addresses instead of at
              // the far edge (#1758). A docked reply and Mountain View's
              // window keep their own To rows.
              className={!dockCompact && !mvWindow ? 'max-w-[40rem]' : undefined}
            />
            {/* A narrow docked reply: From, Cc, Bcc and the address book in one menu, so the addresses keep their room. */}
            {dockCompact && (
              <div className="shrink-0 @[34rem]/dock-fields:hidden" data-dock-fields-menu="">
                <ComposerToolbarMenu icon={UserPlus} label={tDock('fields_menu')} testId="composer-dock-fields">
                  {(close) => <>
                    <ComposerToolbarMenuCheckItem checked={showCc} onToggle={() => setShowCc(!showCc)}>Cc</ComposerToolbarMenuCheckItem>
                    <ComposerToolbarMenuCheckItem checked={showBcc} onToggle={() => setShowBcc(!showBcc)}>Bcc</ComposerToolbarMenuCheckItem>
                    {identities.length > 1 && (
                      <ComposerToolbarMenuCheckItem checked={dockFromShown} onToggle={() => setShowDockFrom((v) => !v)}>{t('from')}</ComposerToolbarMenuCheckItem>
                    )}
                    {(hasContacts || activeClient?.supportsPrincipals?.()) && (
                      <ComposerToolbarMenuItem icon={Users} onSelect={() => { close(); setShowDirectoryPicker(true); }}>
                        {tSend('picker_button')}
                      </ComposerToolbarMenuItem>
                    )}
                  </>}
                </ComposerToolbarMenu>
              </div>
            )}
            <div className={cn("flex gap-0.5 shrink-0", dockCompact && "hidden @[34rem]/dock-fields:flex")}>
              {dockCompact && identities.length > 1 && (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => setShowDockFrom((v) => !v)}
                  className={cn("text-xs h-7 px-2", dockFromShown && "bg-muted")}
                  aria-pressed={dockFromShown}
                  title={currentIdentity?.email ? `${t('from')}: ${currentIdentity.email}` : t('from')}
                  data-testid="composer-dock-from"
                >
                  {t('from')}
                </Button>
              )}
              {(hasContacts || activeClient?.supportsPrincipals?.()) && (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => setShowDirectoryPicker(true)}
                  className="h-7 w-7 p-0"
                  title={tSend('picker_button')}
                  aria-label={tSend('picker_button')}
                  data-testid="composer-directory-picker"
                >
                  <Users className="w-4 h-4" />
                </Button>
              )}
              <Button
                variant="ghost"
                size="sm"
                onClick={() => setShowCc(!showCc)}
                className={cn("text-xs h-7 px-2", isDraggingChipOverCc && "ring-2 ring-primary/50")}
                onDragOver={(e) => {
                  if (!e.dataTransfer.types.includes('application/x-recipient-chip')) return;
                  e.preventDefault();
                  e.dataTransfer.dropEffect = 'move';
                  setIsDraggingChipOverCc(true);
                }}
                onDragLeave={() => setIsDraggingChipOverCc(false)}
                onDrop={(e) => {
                  if (isShellDrag(e)) return;
                  e.preventDefault();
                  setIsDraggingChipOverCc(false);
                  const raw = e.dataTransfer.getData('application/x-recipient-chip');
                  if (!raw) return;
                  const { recipient, fromField } = JSON.parse(raw) as { recipient: Recipient; fromField: 'to' | 'cc' | 'bcc' };
                  if (fromField !== 'cc') handleMoveChip(recipient, fromField, 'cc');
                  setShowCc(true);
                }}
              >
                Cc
              </Button>
              <Button
                variant="ghost"
                size="sm"
                onClick={() => setShowBcc(!showBcc)}
                className={cn("text-xs h-7 px-2", isDraggingChipOverBcc && "ring-2 ring-primary/50")}
                onDragOver={(e) => {
                  if (!e.dataTransfer.types.includes('application/x-recipient-chip')) return;
                  e.preventDefault();
                  e.dataTransfer.dropEffect = 'move';
                  setIsDraggingChipOverBcc(true);
                }}
                onDragLeave={() => setIsDraggingChipOverBcc(false)}
                onDrop={(e) => {
                  if (isShellDrag(e)) return;
                  e.preventDefault();
                  setIsDraggingChipOverBcc(false);
                  const raw = e.dataTransfer.getData('application/x-recipient-chip');
                  if (!raw) return;
                  const { recipient, fromField } = JSON.parse(raw) as { recipient: Recipient; fromField: 'to' | 'cc' | 'bcc' };
                  if (fromField !== 'bcc') handleMoveChip(recipient, fromField, 'bcc');
                  setShowBcc(true);
                }}
              >
                Bcc
              </Button>
            </div>
            {dockWindowCluster}
          </div>

          {/* Cc field */}
          {showCc && (
            <div className={cn("flex gap-2 px-4 py-2.5 border-b border-border/50 relative", dockCompact ? "items-center py-1" : "items-start")} data-composer-to-row="">
              <span id={fieldLabelId('cc')} className={cn("text-sm text-muted-foreground min-w-12 md:min-w-16 shrink-0 whitespace-nowrap", !dockCompact && "mt-1")}>{t('cc_label')}</span>
              <RecipientChipInput
                labelId={fieldLabelId('cc')}
                chips={cc}
                onChipsChange={setCc}
                inputText={ccInput}
                onInputChange={setCcInput}
                inputRef={ccInputRef}
                placeholder={t('cc_placeholder')}
                field="cc"
                onAutocomplete={handleAutocomplete}
                onAutoKeyDown={handleAutoKeyDown}
                onAutoBlur={handleAutoBlur}
                activeAutoField={activeAutoField}
                autocompleteResults={autocompleteResults}
                autoSelectedIndex={autoSelectedIndex}
                dropdownRef={ccDropdownRef}
                onInsertAutocomplete={insertAutocomplete}
                canSearchServer={canSearchServer}
                onServerSearch={handleServerSearch}
                isSearchingServer={isSearchingServer}
                serverSearchQuery={autoQuery}
                autocompleteResultsQuery={autoResultsQuery}
                onTab={focusAfterCc}
                onMoveChip={handleMoveChip}
              />
            </div>
          )}

          {/* Bcc field */}
          {showBcc && (
            <div className={cn("flex gap-2 px-4 py-2.5 border-b border-border/50 relative", dockCompact ? "items-center py-1" : "items-start")} data-composer-to-row="">
              <span id={fieldLabelId('bcc')} className={cn("text-sm text-muted-foreground min-w-12 md:min-w-16 shrink-0 whitespace-nowrap", !dockCompact && "mt-1")}>{t('bcc_label')}</span>
              <RecipientChipInput
                labelId={fieldLabelId('bcc')}
                chips={bcc}
                onChipsChange={setBcc}
                inputText={bccInput}
                onInputChange={setBccInput}
                inputRef={bccInputRef}
                placeholder={t('bcc_placeholder')}
                field="bcc"
                onAutocomplete={handleAutocomplete}
                onAutoKeyDown={handleAutoKeyDown}
                onAutoBlur={handleAutoBlur}
                activeAutoField={activeAutoField}
                autocompleteResults={autocompleteResults}
                autoSelectedIndex={autoSelectedIndex}
                dropdownRef={bccDropdownRef}
                onInsertAutocomplete={insertAutocomplete}
                canSearchServer={canSearchServer}
                onServerSearch={handleServerSearch}
                isSearchingServer={isSearchingServer}
                serverSearchQuery={autoQuery}
                autocompleteResultsQuery={autoResultsQuery}
                onTab={focusAfterRecipients}
                onMoveChip={handleMoveChip}
              />
            </div>
          )}

          {/* Subject field */}
          <div className={cn("flex flex-wrap items-center gap-2 px-4 py-2.5", dockCompact && "hidden")} data-composer-subject="">
            <label htmlFor={`${fieldIdBase}-subject`} className="text-sm text-muted-foreground min-w-12 md:min-w-16 shrink-0 whitespace-nowrap">{t('subject_label')}</label>
            <Input
              id={`${fieldIdBase}-subject`}
              ref={subjectInputRef}
              data-testid="composer-subject"
              type="text"
              placeholder={t('subject_placeholder')}
              value={subject}
              onChange={(e) => setSubject(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Tab' && !e.shiftKey) {
                  e.preventDefault();
                  focusBody();
                }
              }}
              className="flex-1 border-0 h-8 px-0 text-sm"
            />
            {classification.policy.list.length > 0 && (
              // A chip at the end of the subject row; on a phone on its own line under it.
              <ClassificationLabelPicker
                ref={classificationPickerRef}
                labels={classification.policy.list}
                selected={classification.label}
                required={classification.policy.required}
                invalid={labelInvalid}
                onPick={classification.setChoice}
                className="shrink-0 max-md:order-last max-md:basis-full max-md:ps-14"
              />
            )}
          </div>
          {classification.label?.requireEncryption && (
            <p role="status" className="px-3 py-1 text-sm text-muted-foreground">{tClassification('encryption_required')}</p>
          )}
          <ComposerMailTips accountId={composingAccountId} senderEmail={currentIdentity?.email}
            to={to} cc={cc} bcc={bcc} missingLabel={classification.missing} />
          {!mvWindow && <>{composerBar}{pluginRow}{offlineNotice}</>}
      </div>

      {/* The writing area: text, signature and quote read as one page, with the focus shown on it (app/accessibility.css). */}
      <div className={cn("flex-1", pinFields && "min-h-0 overflow-auto")} onMouseDown={focusBodyFromEmptySpace} data-composer-writing="" data-light-paper={lightPaper ? "" : undefined}>
        {wantsPluginDraft && (
          <PluginSlot name="composer-above-body" className="w-full" extraProps={pluginDraftProps} />
        )}
        {/* Body */}
        <ProofreadingNotice status={proofreading.status} />
        {proofreading.popup && !plainTextMode && pluginEditor && (() => {
          const issue = proofreading.issues.find((i) => i.key === proofreading.popup!.key);
          return issue ? (
            <IssuePopup
              state={proofreading.popup}
              issue={issue}
              anchor={() => issueRect(pluginEditor, issue.key)}
              onApply={proofreading.apply}
              onDismiss={proofreading.dismiss}
              onClose={proofreading.closePopup}
              onNavigate={proofreading.navigate}
              textRoot={() => (pluginEditor.isDestroyed ? null : pluginEditor.view.dom)}
              container={(pluginEditor.isDestroyed ? null : pluginEditor.view.dom.closest<HTMLElement>('[aria-modal="true"]')) ?? document.body}
            />
          ) : null;
        })()}
        {plainTextMode ? (
          <>
          <label htmlFor={`${fieldIdBase}-body`} className="sr-only">{t('body_label')}</label>
          <textarea
            id={`${fieldIdBase}-body`}
            ref={bodyRef}
            value={body}
            onChange={(e) => {
              setBody(e.target.value);
              if (validationErrors.body) setValidationErrors(prev => ({ ...prev, body: false }));
            }}
            placeholder={t('body_placeholder')}
            className={cn(
              "w-full min-h-[300px] px-4 py-3 text-sm text-foreground bg-transparent resize-y focus:outline-none font-mono",
              validationErrors.body && "ring-2 ring-red-500 dark:ring-red-400 rounded"
            )}
            style={{ height: 'calc(100vh - 350px)' }}
            aria-invalid={validationErrors.body || undefined}
            aria-describedby={validationErrors.body ? `${fieldIdBase}-body-error` : undefined}
            onContextMenu={onBodyContextMenu}
            onMouseDown={selectionMenu.onMouseDown}
            spellCheck={proofreading.browserSpellcheck}
            lang={textLang}
          />
          </>
        ) : (
          <div ref={editorContainerRef} onContextMenu={onBodyContextMenu} onMouseDownCapture={selectionMenu.onMouseDown}>
            <RichTextEditor
              content={body}
              onChange={(html) => {
                setBody(html);
                // Only edits made in the editor get here: toolbar commands,
                // a pasted or dropped image, typing; and the signature swap.
                if (!signatureSwapRef.current) markEdited();
                if (validationErrors.body) setValidationErrors(prev => ({ ...prev, body: false }));
              }}
              onImageUpload={handleImageUpload}
              placeholder={t('body_placeholder')}
              hasError={validationErrors.body}
              ariaLabel={t('body_label')}
              ariaInvalid={validationErrors.body}
              ariaDescribedBy={`${fieldIdBase}-body-error`}
              defaultTextStyle={composeStyle}
              toolbarPlacement={mvWindow ? (mvShowFormatting ? 'bottom' : 'hidden') : showFormatting ? 'top' : 'hidden'}
              selectionToolbar={!mvWindow}
              onShowToolbar={mvWindow ? () => setMvShowFormatting(true) : () => setFormattingBar(true)}
              onEditorReady={handleEditorReady}
              mentionCandidates={recipientMentionsEnabled ? mentionCandidates : undefined}
              findMentionContacts={recipientMentionsEnabled && mentionAddsRecipientTo !== 'off' ? findMentionContacts : undefined}
              mentionAddsTo={mentionAddsRecipientTo === 'cc' ? 'cc' : 'to'}
              onMentionAdd={addMentionedRecipient}
              spellcheck={proofreading.browserSpellcheck}
              lang={textLang}
              textCheck={proofreading.editorHandlers}
              extraActions={formatToolbarActions}
            />
          </div>
        )}
        {validationErrors.body && (
          <p id={`${fieldIdBase}-body-error`} className="flex items-center gap-1 px-4 py-1 text-xs text-red-600 dark:text-red-400">
            <AlertCircle className="w-3.5 h-3.5 shrink-0" aria-hidden />
            {t('validation.body_required')}
          </p>
        )}

        {/* Hide the visual signature preview when the signature has already been
            embedded into the body (compose, above-quote replies, re-opened
            drafts) - it would otherwise read as a second signature. Also when
            automatic insertion is off: nothing will be appended at send time,
            so a preview would promise a signature that never goes out. */}
        {signatureAlreadyInBody || !autoSignatureEnabled ? null
          : plainTextMode ? (
          getPlainTextSignature(signatureIdentity) ? (
            <div className="px-4 pb-3 text-sm leading-6 text-muted-foreground break-words whitespace-pre-wrap font-mono">
              {wantsSignatureSeparator(signatureSeparatorEnabled, signatureIdentity) ? '-- \n' : ''}{getPlainTextSignature(signatureIdentity)}
            </div>
          ) : null
        ) : composerSignatureHtml ? (
          <div
            className="px-4 pb-3 text-sm leading-6 text-foreground break-words [&_a]:text-primary [&_a]:underline-offset-2 [&_a:hover]:underline"
            dangerouslySetInnerHTML={{ __html: `${wantsSignatureSeparator(signatureSeparatorEnabled, signatureIdentity) ? '<div>-- </div>' : ''}${composerSignatureHtml}` }}
          />
        ) : null}
        {/* The admin's disclaimer: added on send (lib/org/outgoing.ts), never part of the body. */}
        <OrgDisclaimerPreview sending={currentIdentity} accountId={composingAccountId} plainText={plainTextMode} body={body} />
        {wantsPluginDraft && (
          <PluginSlot name="composer-below-body" className="w-full" extraProps={pluginDraftProps} />
        )}
      </div>
      </div>

        {isWaitingToSave && (
          <div className="flex items-center justify-between gap-2 px-4 py-2 border-t shrink-0" data-testid="composer-save-upload-wait">
            <span role="status" className="text-sm text-muted-foreground">{t('attachment_uploading')}</span>
            <Button variant="outline" size="sm" onClick={() => {
              cancelSaveAndClose();
              afterCloseRef.current = null;
            }}>{t('cancel')}</Button>
          </div>
        )}
        {/* Attachments */}
        {attachments.length > 0 && (
          <div className="px-4 py-2 border-t shrink-0">
            {attachments.length > 1 && (
              <p className="mb-1.5 text-xs text-muted-foreground tabular-nums" data-testid="composer-attachments-summary">
                {tUx('attachments_summary', {
                  count: attachments.length,
                  size: formatFileSize(attachments.reduce((sum, att) => sum + (att.size || 0), 0)),
                })}
              </p>
            )}
            <div
              // Every file shows, wrapping. Past four rows (two in a short
              // window) the list scrolls by itself: it sits outside the
              // body's scroller and can't shrink, and a few dozen files pushed
              // Send off the bottom. The height is whole rows of 2rem chips
              // with 0.5rem gaps, so no chip is cut in half (compose-p2-11);
              // the line above says how many there are. Failed files first.
              className="flex flex-wrap gap-2 max-h-[4.5rem] [@media(min-height:700px)]:max-h-[9.5rem] overflow-y-auto overscroll-contain [scrollbar-gutter:stable]"
              data-testid="composer-attachments"
            >
              {attachmentsForDisplay(attachments).map(({ att, index }) => {
                const canPreview = canPreviewChip(att);
                const label = (
                  <>
                    <span className="max-w-[150px] md:max-w-[200px] truncate">{att.name}</span>
                    <span className="text-xs text-muted-foreground whitespace-nowrap">
                      ({formatFileSize(att.size)})
                    </span>
                    {/* State in words, not only a tint or a bar. */}
                    {att.error ? (
                      <span className="text-xs font-medium whitespace-nowrap">{t('attachment_upload_failed')}</span>
                    ) : att.uploading ? (
                      <span className="text-xs text-muted-foreground whitespace-nowrap tabular-nums" aria-hidden>
                        {typeof att.progress === 'number' ? `${att.progress}%` : t('attachment_uploading')}
                      </span>
                    ) : null}
                  </>
                );
                return (
                <div
                  key={index}
                  onContextMenu={(e) => attachmentMenu.openContextMenu(e, index)}
                  className={cn(
                    "relative flex items-center gap-2 px-3 py-1.5 rounded-md text-sm overflow-hidden",
                    att.error ? "bg-red-500/10 text-red-600 dark:text-red-400" : "bg-muted text-foreground"
                  )}
                >
                  {att.uploading && (
                    <div
                      className="absolute inset-0 pointer-events-none"
                      role="progressbar"
                      aria-label={att.name}
                      aria-valuemin={0}
                      aria-valuemax={100}
                      aria-valuenow={typeof att.progress === 'number' ? att.progress : undefined}
                      aria-valuetext={typeof att.progress === 'number'
                        ? t('attachment_progress', { percent: att.progress })
                        : t('attachment_uploading')}
                    >
                      <div className="h-full bg-primary/10 animate-pulse" />
                      {typeof att.progress === 'number' ? (
                        // Real byte progress from the transport; see
                        // ComposerAttachment.progress for who reports it.
                        <div
                          className="absolute bottom-0 start-0 h-0.5 bg-primary/60 transition-[width] duration-300 ease-out"
                          style={{ width: `${att.progress}%` }}
                        />
                      ) : (
                        <div className="absolute bottom-0 start-0 h-0.5 bg-primary/40 animate-[indeterminate_1.5s_ease-in-out_infinite]" style={{ width: '40%' }} />
                      )}
                    </div>
                  )}
                  <div className="relative flex items-center gap-2">
                    {att.uploading ? (
                      <Loader2 className="w-3 h-3 animate-spin flex-shrink-0" />
                    ) : att.error ? (
                      <AlertCircle className="w-3 h-3 flex-shrink-0" />
                    ) : (() => {
                      // The file's type, as the reader shows it.
                      const { icon: TypeIcon, className: typeIconClass } = attachmentIcon(att.type, att.name);
                      return <TypeIcon className={cn("w-3.5 h-3.5 flex-shrink-0", typeIconClass)} aria-hidden />;
                    })()}
                    {canPreview ? (
                      <button
                        type="button"
                        onClick={() => setPreviewAttachment(att)}
                        title={att.name}
                        className="flex items-center gap-2 min-w-0 hover:underline"
                      >
                        {label}
                      </button>
                    ) : (
                      <div className="flex items-center gap-2 min-w-0">{label}</div>
                    )}
                    {composerEdits.hasUpdate(att) && !att.uploading && (
                      <button
                        type="button"
                        onClick={() => void composerEdits.update(att)}
                        className="-my-0.5 whitespace-nowrap text-xs font-medium text-primary hover:underline"
                        data-testid="composer-edit-update"
                      >
                        {tEdit('update')}
                      </button>
                    )}
                    {canRenameChip(att) && (
                      <button
                        type="button"
                        onClick={() => setRenameIndex(index)}
                        className={cn("-my-0.5 hover:text-foreground text-muted-foreground min-w-6 min-h-6 flex items-center justify-center", TOUCH_HIT_AREA)}
                        title={tRename('rename')}
                        aria-label={tRename('rename_named', { name: att.name })}
                        data-testid="composer-rename"
                      >
                        <CursorText className="w-3 h-3" />
                      </button>
                    )}
                    {!att.uploading && !att.error && composerEdits.canEditChip(att) && (
                      <button
                        type="button"
                        onClick={() => void composerEdits.startEdit(att)}
                        className={cn("-my-0.5 hover:text-foreground text-muted-foreground min-w-6 min-h-6 flex items-center justify-center", TOUCH_HIT_AREA)}
                        title={tEdit('edit')}
                        aria-label={tEdit('edit_named', { name: att.name })}
                        data-testid="composer-edit"
                      >
                        <Pencil className="w-3 h-3" />
                      </button>
                    )}
                    <button
                      onClick={() => removeAttachment(index)}
                      className={cn("ms-0.5 -my-0.5 hover:text-destructive min-w-6 min-h-6 flex items-center justify-center", TOUCH_HIT_AREA)}
                      title={att.uploading ? t('upload_cancel') : t('recipient_remove')}
                      aria-label={att.uploading ? t('upload_cancel') : `${t('recipient_remove')} ${att.name}`}
                    >
                      <X className="w-3 h-3" />
                    </button>
                  </div>
                </div>
                );
              })}
            </div>
          </div>
        )}

        {/* Mountain View's window keeps its bar at the bottom, led by Send. */}
        {mvWindow && <>{pluginRow}{offlineNotice}{composerBar}</>}

      {showTemplatePicker && (
        <TemplatePicker
          isOpen={showTemplatePicker}
          onClose={() => setShowTemplatePicker(false)}
          onSelect={handleTemplateSelect}
          accountId={composingAccountId}
        />
      )}

      {showDirectoryPicker && (
        <DirectoryPickerDialog
          client={activeClient}
          onClose={() => setShowDirectoryPicker(false)}
          onAdd={addDirectoryRecipients}
        />
      )}

      {filesPicker && (
        <FilePickerDialog
          client={filesPicker.client}
          onClose={() => setFilesPicker(null)}
          onPick={handleFilesPicked}
        />
      )}

      {showSaveAsTemplate && saveTemplateDetails === null && (
        <QuickSaveTemplateDialog
          defaultName={subject.trim()}
          onClose={() => setShowSaveAsTemplate(false)}
          onEditDetails={(name) => setSaveTemplateDetails(name)}
          onSave={(name) => {
            addTemplate({ name, subject, body, isHTML: !plainTextMode, category: '', isFavorite: false });
            setShowSaveAsTemplate(false);
          }}
        />
      )}
      {showSaveAsTemplate && saveTemplateDetails !== null && (
        <Dialog
          isOpen
          onClose={() => void closeSaveAsTemplate()}
          title={t('save_as_template')}
          size="lg"
          dirty={saveTemplateDirty}
          testId="save-as-template"
        >
          <div className="pt-4">
            <TemplateForm
              categorySource={composingPersonalTemplates}
              initialData={{
                name: saveTemplateDetails,
                subject,
                body,
                isHTML: !plainTextMode,
                to: withInput(to, toInput).map(r => formatRecipient(r.name, r.email)),
                cc: withInput(cc, ccInput).map(r => formatRecipient(r.name, r.email)),
                bcc: withInput(bcc, bccInput).map(r => formatRecipient(r.name, r.email)),
              }}
              onSave={(data) => {
                addTemplate(data);
                setSaveTemplateDirty(false);
                setShowSaveAsTemplate(false);
                setSaveTemplateDetails(null);
              }}
              onCancel={() => void closeSaveAsTemplate()}
              onDirtyChange={setSaveTemplateDirty}
            />
          </div>
        </Dialog>
      )}
      {discardTemplateDialog}

      <ContextMenu ref={sendMenu.menuRef} isOpen={showSendMenu} position={sendMenu.contextMenu.position} onClose={closeSendMenu}>
        {composerClient?.hasDelayedSend() && (
          <ContextMenuItem icon={CalendarClock} label={tMenu('schedule_send')} shortcut={formatShortcutCombo('Mod + Shift + Enter')} onClick={openScheduleDialog} testId="composer-schedule-send" />
        )}
        <ComposerPluginMenuItems
          surface="composer-send-menu"
          context={sendMenuContext}
          onSelect={closeSendMenu}
          separator={!!composerClient?.hasDelayedSend()}
        />
      </ContextMenu>

      <ScheduleSendDialog
        isOpen={showScheduleDialog}
        onClose={() => setShowScheduleDialog(false)}
        // Checked before the dialog opened (openScheduleDialog).
        onSchedule={(delayedUntil) => handleSend({ delayedUntil, warningsConfirmed: true })}
        supported={!!composerClient?.hasDelayedSend()}
        maxDelayedSend={composerClient?.getMaxDelayedSend() ?? 0}
        disabled={!canSend || isSending || isSavingAndClosing}
      />

      <ConfirmDialog {...noDelayDialogProps} />
      <ConfirmDialog {...sendConfirmDialogProps} />

      <SendWarningsDialog
        warnings={sendWarnings?.items ?? null}
        scheduling={sendWarnings?.schedule === true}
        onBack={() => {
          const first = sendWarnings?.items[0];
          setSendWarnings(null);
          // The focus trap hands focus back to the Send button as it tears
          // down: go to what the first warning is about on the next tick.
          setTimeout(() => {
            if (first?.kind === 'subject') subjectInputRef.current?.focus();
            else if (first?.kind === 'placeholders') selectPlaceholder(first.matches[0]);
            else if (first?.kind === 'proofreading') proofreading.navigate(1);
            else if (first?.kind === 'account') fromSelectRef.current?.focus();
            else if (first?.kind === 'text') {
              if (plainTextModeRef.current) bodyRef.current?.focus();
              else editorRef.current?.commands.focus();
            }
          }, 0);
        }}
        onSendAnyway={(dontAskAgain) => {
          if (!sendWarnings) return;
          const { items, delayedUntil, schedule } = sendWarnings;
          for (const warning of items) {
            if (warning.kind === 'subject') {
              emptySubjectConfirmedRef.current = true;
              if (dontAskAgain) updateSetting('emptySubjectWarningEnabled', false);
            } else if (warning.kind === 'text') {
              emptyTextConfirmedRef.current = true;
            } else if (warning.kind === 'placeholders') {
              warning.matches.forEach((p) => confirmedPlaceholdersRef.current.add(p));
              if (dontAskAgain) updateSetting('placeholderWarningEnabled', false);
            } else if (warning.kind === 'proofreading') {
              proofreadingConfirmedRef.current = true;
            } else if (warning.kind === 'account') {
              accountConfirmedRef.current = warning.login;
            }
          }
          setSendWarnings(null);
          if (schedule) setShowScheduleDialog(true);
          else handleSend({ warningsConfirmed: true, delayedUntil });
        }}
      />

      <Dialog
        isOpen={showCloseDialog}
        onClose={() => dismissCloseDialog()}
        role="alertdialog"
        showClose={false}
        title={closeDialogKind === 'discard' ? t('discard_draft_title') : t('close_draft_title')}
        description={closeDialogKind === 'discard' ? t('discard_draft_message') : closeSaveFailed ? tUx('save_failed_close') : t('close_draft_message')}
        footer={
          <>
            <Button variant="outline" onClick={() => dismissCloseDialog()}>
              {t('cancel')}
            </Button>
            <Button variant="destructive" onClick={() => handleDiscardAndClose()}>
              {t('discard')}
            </Button>
            {closeDialogKind === 'close' && (
              <Button onClick={() => void handleSaveDraftAndClose({ fromClose: closeSaveFailed })}>
                <Save className="w-4 h-4 me-2" />
                {closeSaveFailed ? tUx('try_again') : tCommon('save')}
              </Button>
            )}
          </>
        }
      />

      {attachmentMenu.contextMenu.data !== null && attachments[attachmentMenu.contextMenu.data] && (() => {
        const index = attachmentMenu.contextMenu.data;
        const att = attachments[index];
        const pick = (action: () => void) => () => { attachmentMenu.closeContextMenu(); action(); };
        return (
          <ContextMenu ref={attachmentMenu.menuRef} isOpen={attachmentMenu.contextMenu.isOpen} position={attachmentMenu.contextMenu.position} onClose={attachmentMenu.closeContextMenu}>
            {canPreviewChip(att) && <ContextMenuItem icon={Eye} label={tFiles('preview')} onClick={pick(() => setPreviewAttachment(att))} />}
            {canRenameChip(att) && <ContextMenuItem icon={CursorText} label={tRename('rename_menu')} onClick={pick(() => setRenameIndex(index))} />}
            {canRenameChip(att) && composerEdits.canEditChip(att) && (
              <ContextMenuItem icon={Pencil} label={tEdit('edit')} onClick={pick(() => void composerEdits.startEdit(att))} />
            )}
            <ContextMenuItem icon={X} label={att.uploading ? t('upload_cancel') : t('recipient_remove')} onClick={pick(() => removeAttachment(index))} />
          </ContextMenu>
        );
      })()}
      <RenameAttachmentDialog
        isOpen={renameIndex !== null && !!attachments[renameIndex]}
        name={(renameIndex !== null && (attachments[renameIndex]?.name || unnamedAttachmentName(attachments[renameIndex]?.type))) || ''}
        onClose={() => setRenameIndex(null)}
        onRename={(name) => { if (renameIndex !== null) renameAttachment(renameIndex, name); }}
      />
      {previewAttachment && (
        <FilePreviewModal
          name={previewAttachment.name}
          onClose={() => setPreviewAttachment(null)}
          onDownload={handlePreviewAttachmentDownload}
          getFileContent={getPreviewAttachmentContent}
        />
      )}
    </div>
      <ComposerPluginSidebar side="right" mode={pluginSidebars.modes.right} extraProps={pluginSidebarRightProps} width={pluginSidebars.widths.right} onWidthChange={(w) => pluginSidebars.setSideWidth('right', w)} />
      </div>
      <ComposerSelectionMenu menu={selectionMenu} composerId={pluginComposerId} onClipboard={clipboardFromMenu} />
    </div>
    </ComposerBarCompactContext.Provider>
  );
}

const AutocompleteDropdown = React.forwardRef<HTMLDivElement, {
  id: string;
  results: Array<SuggestionItem>;
  selectedIndex: number;
  onSelect: (suggestion: SuggestionItem) => void;
  onSearchServer?: () => void;
  isSearchingServer?: boolean;
}>(function AutocompleteDropdown({ id, results, selectedIndex, onSelect, onSearchServer, isSearchingServer }, ref) {
  const t = useTranslations('email_composer');
  const tContacts = useTranslations('contacts');
  return (
    // The list spans the recipient row (see RecipientChipInput), shifted left
    // so that, past its 1px border, the 12px option padding and the 24px
    // avatar plus gap, each name starts under the typed text: 72px into the
    // row on a phone, 88px with the wider label on larger screens. It ends
    // where the Cc/Bcc buttons end.
    <div ref={ref} id={id} role="listbox" className="absolute top-full left-[27px] md:left-[43px] right-4 z-50 mt-1 bg-background border border-border rounded-md shadow-lg max-h-48 overflow-y-auto">
      {results.map((r, i) => (
        <button
          key={i}
          id={`autocomplete-option-${i}`}
          type="button"
          role="option"
          aria-selected={i === selectedIndex}
          className={cn(
            "w-full px-3 py-2 text-start text-sm flex items-center gap-2",
            i === selectedIndex ? "bg-accent text-accent-foreground" : "hover:bg-muted"
          )}
          onMouseDown={(e) => {
            e.preventDefault();
            onSelect(r);
          }}
        >
          {r.group ? (
            <span className="shrink-0 w-6 h-6 rounded-full bg-primary/10 flex items-center justify-center">
              <UsersGroup className="w-3.5 h-3.5 text-primary" aria-hidden />
            </span>
          ) : (
            <Avatar name={r.name} email={r.email} size="sm" className="shrink-0 w-6 h-6 text-[0.625rem]" />
          )}
          {/* Name above address on a phone: side by side, both were cut to
              a few letters in the narrow field ("Use… <userb@exa…"). */}
          <span className="min-w-0 flex-1 flex flex-col sm:flex-row sm:items-center sm:gap-2">
            <span className="font-medium truncate">{r.name || r.email}</span>
            {r.group ? (
              <span className="text-muted-foreground truncate">
                {tContacts('groups.member_count', { count: r.group.memberCount })}
              </span>
            ) : r.name && (
              <span className="text-muted-foreground truncate">&lt;{r.email}&gt;</span>
            )}
          </span>
        </button>
      ))}
      {onSearchServer && (
        <button
          type="button"
          disabled={isSearchingServer}
          className={cn(
            "w-full px-3 py-2 text-start text-sm flex items-center gap-2 text-muted-foreground hover:bg-muted disabled:opacity-60 disabled:cursor-default",
            results.length > 0 && "border-t border-border"
          )}
          onMouseDown={(e) => {
            e.preventDefault();
            if (!isSearchingServer) onSearchServer();
          }}
        >
          {isSearchingServer
            ? <Loader2 className="w-4 h-4 shrink-0 animate-spin" />
            : <Search className="w-4 h-4 shrink-0" />}
          <span className="truncate">
            {isSearchingServer ? t('autocomplete_searching') : t('autocomplete_search_server')}
          </span>
        </button>
      )}
    </div>
  );
});

export function RecipientChipInput({
  labelId,
  chips,
  onChipsChange,
  inputText,
  onInputChange,
  inputRef,
  placeholder,
  field,
  onAutocomplete,
  onAutoKeyDown,
  onAutoBlur,
  activeAutoField,
  autocompleteResults,
  autoSelectedIndex,
  dropdownRef,
  onInsertAutocomplete,
  canSearchServer,
  onServerSearch,
  isSearchingServer,
  serverSearchQuery,
  autocompleteResultsQuery,
  validationError,
  validationMessage,
  onTab,
  onMoveChip,
  className,
}: {
  /** The id of the field's visible label ("To:"), which names the input and the chip list. */
  labelId: string;
  chips: Recipient[];
  onChipsChange: (chips: Recipient[]) => void;
  inputText: string;
  onInputChange: (text: string) => void;
  inputRef: React.RefObject<HTMLInputElement | null>;
  placeholder: string;
  field: 'to' | 'cc' | 'bcc';
  onAutocomplete: (inputText: string, field: 'to' | 'cc' | 'bcc') => void;
  onAutoKeyDown: (e: React.KeyboardEvent, field: 'to' | 'cc' | 'bcc', current?: number) => void;
  onAutoBlur: (e: React.FocusEvent, field: 'to' | 'cc' | 'bcc') => void;
  activeAutoField: 'to' | 'cc' | 'bcc' | null;
  autocompleteResults: Array<SuggestionItem>;
  autoSelectedIndex: number;
  dropdownRef: React.RefObject<HTMLDivElement | null>;
  onInsertAutocomplete: (suggestion: SuggestionItem, field: 'to' | 'cc' | 'bcc') => void;
  canSearchServer: boolean;
  onServerSearch: () => void;
  isSearchingServer: boolean;
  serverSearchQuery: string;
  autocompleteResultsQuery: string;
  validationError?: boolean;
  validationMessage?: string;
  onTab?: () => void;
  onMoveChip: (recipient: Recipient, fromField: 'to' | 'cc' | 'bcc', toField: 'to' | 'cc' | 'bcc', toIndex?: number) => void;
  /** Extra classes for the field's outer box, such as a maximum width. */
  className?: string;
}) {
  const t = useTranslations('email_composer');
  const { contextMenu, openContextMenu, openContextMenuFrom, closeContextMenu, menuRef } = useContextMenu<{ index: number; recipient: Recipient }>();
  const [editingChip, setEditingChip] = useState<{ index: number; editType: 'email' | 'name' } | null>(null);
  // The chip that holds the list's one Tab stop (roving tabindex). The last
  // one by default: Shift+Tab from the input lands next to it.
  const [rovingChip, setRovingChip] = useState<number | null>(null);
  const chipRefs = useRef<Array<HTMLElement | null>>([]);
  // The chip a Backspace in the empty input selected: a second one removes it
  // and goes back to typing.
  const backspaceChipRef = useRef<number | null>(null);
  const errorId = `${labelId}-error`;
  const chipHintId = `${labelId}-chip-hint`;
  const fieldNames: Record<'to' | 'cc' | 'bcc', string> = { to: t('to'), cc: t('cc'), bcc: t('bcc') };
  const tabChip = chips.length === 0 ? -1 : Math.min(rovingChip ?? chips.length - 1, chips.length - 1);

  const focusChip = (index: number) => {
    if (index < 0 || index >= chips.length) return;
    setRovingChip(index);
    chipRefs.current[index]?.focus();
  };

  // A chip removed by keyboard hands the focus to the one that took its
  // place, else the one before it, else the input.
  const removeChipAndRefocus = (index: number) => {
    const remaining = chips.length - 1;
    onChipsChange(chips.filter((_, i) => i !== index));
    if (remaining <= 0) {
      setRovingChip(null);
      setTimeout(() => inputRef.current?.focus(), 0);
      return;
    }
    const next = Math.min(index, remaining - 1);
    setRovingChip(next);
    setTimeout(() => chipRefs.current[next]?.focus(), 0);
  };

  const openChipMenu = (index: number) => {
    const el = chipRefs.current[index];
    if (el) openContextMenuFrom(el, { index, recipient: chips[index] });
  };

  const handleChipKeyDown = (e: React.KeyboardEvent<HTMLElement>, index: number) => {
    if (e.target !== e.currentTarget) return;
    const fromInput = backspaceChipRef.current === index;
    backspaceChipRef.current = null;
    // Escape lets go of the chip (the composer stays open); typing goes on in the input.
    if (e.key === 'Escape') {
      e.preventDefault();
      inputRef.current?.focus();
      return;
    }
    if (fromInput && (e.key === 'Backspace' || e.key === 'Delete')) {
      e.preventDefault();
      onChipsChange(chips.filter((_, i) => i !== index));
      setRovingChip(null);
      inputRef.current?.focus();
      return;
    }
    if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey && e.key !== ' ') {
      inputRef.current?.focus();
      return;
    }
    const rtl = typeof window !== 'undefined' && getComputedStyle(e.currentTarget).direction === 'rtl';
    const back = rtl ? 'ArrowRight' : 'ArrowLeft';
    const forward = rtl ? 'ArrowLeft' : 'ArrowRight';
    if (e.key === back || e.key === 'ArrowUp') {
      e.preventDefault();
      focusChip(Math.max(0, index - 1));
    } else if (e.key === forward || e.key === 'ArrowDown') {
      e.preventDefault();
      if (index + 1 < chips.length) focusChip(index + 1);
      else inputRef.current?.focus();
    } else if (e.key === 'Home') {
      e.preventDefault();
      focusChip(0);
    } else if (e.key === 'End') {
      e.preventDefault();
      focusChip(chips.length - 1);
    } else if (e.key === 'Delete' || e.key === 'Backspace') {
      e.preventDefault();
      removeChipAndRefocus(index);
    } else if (e.key === 'Enter' || e.key === ' ' || e.key === 'F2' || isContextMenuKey(e)) {
      e.preventDefault();
      openChipMenu(index);
    }
  };
  const [editValue, setEditValue] = useState('');
  const [isDragOver, setIsDragOver] = useState(false);
  const [draggingIndex, setDraggingIndex] = useState<number | null>(null);
  // Gap (0..chips.length) a dragged chip would drop into; drives the insertion
  // caret and positional drop for reordering (#593). null when not dragging.
  const [dropIndex, setDropIndex] = useState<number | null>(null);
  const editInputRef = useRef<HTMLInputElement | null>(null);

  // Focus edit input when editing starts
  useEffect(() => {
    if (editingChip) {
      setTimeout(() => {
        if (editInputRef.current) {
          editInputRef.current.focus();
          editInputRef.current.select();
        }
      }, 0);
    }
  }, [editingChip]);

  // A chip shows the name only (the address when there is none); the full
  // "Name <address>" is in its tooltip and at the top of its menu.
  const formatChipDisplay = (r: Recipient): string =>
    r.group
      ? `${r.name || 'Group'} (${r.group.members.length})`
      : r.name && r.name !== r.email ? r.name : r.email;
  const formatChipFull = (r: Recipient): string =>
    r.group
      ? formatChipDisplay(r)
      : r.name && r.name !== r.email ? `${r.name} <${r.email}>` : r.email;

  // Handle saving an edited chip
  const handleSaveEdit = (newValue: string) => {
    if (!editingChip) return;
    const { index, editType } = editingChip;
    const chip = chips[index];
    if (!chip) {
      setEditingChip(null);
      return;
    }
    const trimmedNew = newValue.trim();

    let newChip: Recipient;
    if (editType === 'email') {
      // Update email, keep name. Empty email is a no-op (can't drop the email).
      if (!trimmedNew) {
        setEditingChip(null);
        return;
      }
      newChip = { ...chip, email: trimmedNew };
    } else {
      // Update name, keep email. Empty name clears the display name.
      newChip = { ...chip, name: trimmedNew || undefined };
    }

    const newChips = [...chips];
    newChips[index] = newChip;
    onChipsChange(newChips);
    setEditingChip(null);
  };

  const handleInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const newInputText = e.target.value;
    onInputChange(newInputText);
    onAutocomplete(newInputText, field);
  };

  const commitCurrentInput = () => {
    if (inputText.trim()) {
      // A typed list ("a@x.com, b@y.com") becomes one chip per entry, like a
      // paste. Entries that are not addresses still become chips so they show
      // up as invalid instead of vanishing.
      const { valid, invalid } = /[,;]/.test(inputText)
        ? splitPastedRecipients(inputText, chips.map(c => c.email))
        : { valid: [parseRecipient(inputText)], invalid: [] as string[] };
      onChipsChange([...chips, ...valid, ...invalid.map(parseRecipient)]);
      onInputChange('');
      // Also drops the debounced lookup for the text just committed, which
      // would otherwise reopen the dropdown over the next field.
      onAutocomplete('', field);
    }
  };

  // Pasting a list of addresses (comma/semicolon/whitespace separated) splits
  // into one chip per valid address; anything that isn't a valid address is
  // left in the input for the user to fix. A single address with no separator
  // falls through to the browser's normal paste so it stays editable.
  const handlePaste = (e: React.ClipboardEvent<HTMLInputElement>) => {
    const text = e.clipboardData.getData('text');
    if (!/[\s,;]/.test(text.trim())) return;
    const { valid, invalid } = splitPastedRecipients(text, chips.map(c => c.email));
    if (valid.length === 0) return;
    e.preventDefault();
    onChipsChange([...chips, ...valid]);
    const remaining = [inputText.trim(), invalid.join(' ')].filter(Boolean).join(' ');
    onInputChange(remaining);
    onAutocomplete(remaining, field);
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape' && activeAutoField === field) {
      onAutoKeyDown(e, field, highlightIndex);
      return;
    }
    if (dropdownOpen) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        onAutoKeyDown(e, field, highlightIndex);
        return;
      }
      // Enter and Tab take the highlighted suggestion; only a complete
      // address with no matching suggestion is added as typed, so "user" +
      // Enter no longer becomes a recipient called "user".
      if ((e.key === 'Enter' || (e.key === 'Tab' && !e.shiftKey)) && highlightIndex >= 0) {
        e.preventDefault();
        onInsertAutocomplete(autocompleteResults[highlightIndex], field);
        if (e.key === 'Tab' && onTab) setTimeout(() => onTab(), 0);
        return;
      }
    }

    // A comma or semicolon after a complete address adds it, as in other mail
    // clients. Inside a name ("Doe, John" <...>) it is typed normally.
    if ((e.key === ',' || e.key === ';') && isValidEmail(parseRecipient(inputText.trim()).email)) {
      e.preventDefault();
      if (highlightIndex >= 0) onInsertAutocomplete(autocompleteResults[highlightIndex], field);
      else commitCurrentInput();
      return;
    }

    // Enter / Tab commit whatever is typed. Space only commits when the input
    // is already a complete email address; otherwise Space is a normal
    // character so a name search like "John Doe" can continue past the space
    // instead of committing "John" as a bogus recipient (#571).
    const trimmedInput = inputText.trim();
    const commitOnKey =
      ((e.key === 'Enter' || e.key === 'Tab') && trimmedInput) ||
      (e.key === ' ' && isValidEmail(trimmedInput));
    if (commitOnKey) {
      if (e.key !== 'Tab') e.preventDefault();
      commitCurrentInput();
      if (e.key === 'Tab' && !e.shiftKey && onTab) {
        e.preventDefault();
        setTimeout(() => onTab(), 0);
      } else if (e.key === 'Tab' && e.shiftKey) {
        // Shift+Tab keeps the browser's move to the previous field.
      } else {
        setTimeout(() => inputRef.current?.focus(), 0);
      }
      return;
    }

    if (e.key === 'Tab' && !e.shiftKey && onTab) {
      e.preventDefault();
      onTab();
      return;
    }

    // ← at the start of the input steps onto the last chip (→ in RTL).
    const caretAtStart = e.target instanceof HTMLInputElement
      && e.target.selectionStart === 0 && e.target.selectionEnd === 0;
    const rtl = typeof window !== 'undefined' && e.target instanceof Element
      && getComputedStyle(e.target).direction === 'rtl';
    if (e.key === (rtl ? 'ArrowRight' : 'ArrowLeft') && caretAtStart && chips.length > 0) {
      e.preventDefault();
      focusChip(chips.length - 1);
      return;
    }

    // Backspace on an empty input selects the last chip; the next one removes
    // it whole. It used to put the address back as text, so a few presses
    // left half an address behind. Editing is a double-click, Enter or F2.
    if (e.key === 'Backspace' && !inputText && chips.length > 0) {
      e.preventDefault();
      backspaceChipRef.current = chips.length - 1;
      focusChip(chips.length - 1);
      return;
    }
  };

  const dropdownOpen = activeAutoField === field && autocompleteResults.length > 0;
  const highlightIndex = !dropdownOpen
    ? -1
    : autoSelectedIndex >= 0
      ? autoSelectedIndex
      : autocompleteResultsQuery === inputText.trim()
        ? defaultSuggestionIndex(inputText, autocompleteResults)
        : -1;

  const handleChipRemove = (index: number, e: React.MouseEvent) => {
    e.stopPropagation();
    onChipsChange(chips.filter((_, i) => i !== index));
  };

  const handleContextMenu = (e: React.MouseEvent, index: number, recipient: Recipient) => {
    openContextMenu(e, { index, recipient });
  };

  const handleEditEmail = () => {
    if (!contextMenu.data) return;
    const { index, recipient } = contextMenu.data;
    closeContextMenu();
    setEditValue(recipient.email);
    setEditingChip({ index, editType: 'email' });
  };

  const handleEditName = () => {
    if (!contextMenu.data) return;
    const { index, recipient } = contextMenu.data;
    closeContextMenu();
    setEditValue(recipient.name || '');
    setEditingChip({ index, editType: 'name' });
  };

  const handleBlur = (e: React.FocusEvent) => {
    const relatedTarget = e.relatedTarget as Node | null;
    if (relatedTarget && dropdownRef.current?.contains(relatedTarget)) {
      return;
    }
    commitCurrentInput();
    onAutoBlur(e, field);
  };

  const isChipDrag = (e: React.DragEvent) =>
    e.dataTransfer.types.includes('application/x-recipient-chip');

  // Dragging over empty container space (past the last chip / over the input)
  // targets the end of the list.
  const handleContainerDragOver = (e: React.DragEvent) => {
    if (!isChipDrag(e)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    setIsDragOver(true);
    setDropIndex(chips.length);
  };

  const handleContainerDragLeave = (e: React.DragEvent) => {
    if (!e.currentTarget.contains(e.relatedTarget as Node)) {
      setIsDragOver(false);
      setDropIndex(null);
    }
  };

  // Dragging over a chip picks the gap before or after it based on which half
  // the pointer is in (mirrored for RTL). stopPropagation keeps the container
  // handler from overriding this finer target.
  const handleChipDragOver = (e: React.DragEvent, index: number) => {
    if (!isChipDrag(e)) return;
    e.preventDefault();
    e.stopPropagation();
    e.dataTransfer.dropEffect = 'move';
    const rect = e.currentTarget.getBoundingClientRect();
    const rtl = typeof window !== 'undefined' &&
      getComputedStyle(e.currentTarget as Element).direction === 'rtl';
    const past = rtl
      ? e.clientX < rect.left + rect.width / 2
      : e.clientX > rect.left + rect.width / 2;
    setIsDragOver(true);
    setDropIndex(past ? index + 1 : index);
  };

  const isShellDrag = useIsShellDrag();
  // Insert the dragged chip at `target`. Same-field is a local reorder;
  // cross-field routes through onMoveChip with the destination index (#593).
  const performDrop = (e: React.DragEvent, target: number) => {
    if (isShellDrag(e)) return;
    e.preventDefault();
    setIsDragOver(false);
    setDropIndex(null);
    setDraggingIndex(null);
    const raw = e.dataTransfer.getData('application/x-recipient-chip');
    if (!raw) return;
    let payload: { recipient: Recipient; fromField: 'to' | 'cc' | 'bcc'; fromIndex?: number };
    try {
      payload = JSON.parse(raw);
    } catch {
      return;
    }
    const { recipient, fromField, fromIndex } = payload;
    const to = Math.max(0, Math.min(target, chips.length));

    if (fromField === field) {
      const from = typeof fromIndex === 'number'
        ? fromIndex
        : chips.findIndex(c => c.email === recipient.email && (c.name ?? '') === (recipient.name ?? ''));
      if (from < 0 || from >= chips.length) return;
      // Removing the source before `to` shifts the target left by one.
      const insertAt = to > from ? to - 1 : to;
      if (insertAt === from) return; // dropped onto its own position
      const next = [...chips];
      const [moved] = next.splice(from, 1);
      next.splice(insertAt, 0, moved);
      onChipsChange(next);
    } else {
      onMoveChip(recipient, fromField, field, to);
    }
  };

  const handleContainerDrop = (e: React.DragEvent) => {
    performDrop(e, dropIndex ?? chips.length);
  };
  const colorStyles: Record<'success' | 'destructive' | 'warning', string> = {
    success: "bg-success/15 text-secondary-foreground hover:bg-success/30 !border-success",
    destructive: "bg-destructive/15 text-secondary-foreground hover:bg-destructive/30 !border-destructive",
    warning: "bg-warning/15 text-secondary-foreground hover:bg-warning/30 !border-warning",
  };

  return (
    // Not positioned, so the suggestion list is placed against the whole
    // recipient row instead of the input.
    <div className={cn("flex-1 min-w-0", className)}>
      <div
        className={cn(
          // A long list scrolls by itself, or a reply-all to 80 people leaves no room for the text.
          "flex flex-wrap items-center gap-1 min-h-[32px] max-h-[min(30dvh,10rem)] overflow-y-auto p-0.5 -m-0.5 cursor-text rounded",
          // The focus outline (below) goes round the error ring, not over it.
          validationError && "ring-2 ring-red-500 dark:ring-red-400 outline-offset-2",
          isDragOver && "ring-2 ring-primary/50 bg-accent/20"
        )}
        // The chips and the input are one field: the focus outline goes round
        // all of it (app/accessibility.css). Round the input alone it sat on
        // the first letter typed, the input having no padding of its own.
        data-recipient-field=""
        onClick={() => inputRef.current?.focus()}
        onDragOver={handleContainerDragOver}
        onDragLeave={handleContainerDragLeave}
        onDrop={handleContainerDrop}
      >
        {/* The chips are a list with one Tab stop: arrows move between them,
            Delete removes one, Enter opens its menu. `contents` keeps them
            flowing with the input in the one wrapping row. */}
        {chips.length > 0 && <span id={chipHintId} hidden>{t('recipient_chip_hint')}</span>}
        {chips.length > 0 && (
        <div role="list" aria-labelledby={labelId} className="contents" data-testid={`recipient-chips-${field}`}>
        {chips.map((chip, i) => {
          const isEditing = editingChip?.index === i;
          const chipDisplay = formatChipDisplay(chip);
          let IconComponent = null;
          if(chip.extra?.icon){
             IconComponent = ICON_MAP[chip.extra?.icon];
          }
          const isInvalid = invalidRecipientAddresses([chip]).length > 0;
          const customColor = isInvalid ? 'destructive' : chip.extra?.color;

          return (
            <React.Fragment key={`${chip.email}-${i}`}>
            {dropIndex === i && (
              <span
                aria-hidden
                data-testid="recipient-drop-caret"
                className="w-0.5 self-stretch min-h-[20px] rounded-full bg-primary pointer-events-none"
              />
            )}
            <span
              draggable={!isEditing}
              onDragStart={(e) => {
                e.stopPropagation();
                e.dataTransfer.effectAllowed = 'move';
                e.dataTransfer.setData('application/x-recipient-chip', JSON.stringify({ recipient: chip, fromField: field, fromIndex: i }));
                // Show the address while dragging, matching the email-list drag preview.
                const dragPreview = createChipDragPreview(chip.group ? chipDisplay : chip.email);
                e.dataTransfer.setDragImage(dragPreview, 0, 0);
                requestAnimationFrame(() => dragPreview.remove());
                setDraggingIndex(i);
              }}
              onDragEnd={() => { setDraggingIndex(null); setDropIndex(null); }}
              onDragOver={(e) => handleChipDragOver(e, i)}
              onDrop={(e) => { e.stopPropagation(); performDrop(e, dropIndex ?? i); }}
              className={cn(
                "inline-flex items-center gap-1 max-w-full min-w-0 px-2 py-0.5 rounded-md text-sm border border-border transition-colors",
                isEditing
                  ? "bg-background ring-1 ring-ring"
                  : ( customColor && colorStyles[customColor]
                      ? `${colorStyles[customColor]} cursor-grab active:cursor-grabbing`
                      :  "bg-secondary text-secondary-foreground hover:bg-accent cursor-grab active:cursor-grabbing"),
                !isEditing && draggingIndex === i && "opacity-50",
                // Selected: by Backspace in the field, arrows or Tab.
                !isEditing && "focus:outline-none focus:ring-2 focus:ring-primary focus:border-primary"
              )}
              onContextMenu={isEditing ? undefined : (e) => handleContextMenu(e, i, chip)}
              // A click opens the chip's menu too (address, Edit, Move to,
              // Remove), as Gmail and Outlook do; it did nothing visible.
              onClick={isEditing ? undefined : (e) => {
                if (e.target instanceof Element && e.target.closest('button')) return;
                // Not on to the field, whose click puts the caret in the input.
                e.stopPropagation();
                openChipMenu(i);
              }}
              data-invalid={isInvalid || undefined}
              title={isInvalid ? t('invalid_recipient') : undefined}
              role="listitem"
              data-recipient-chip=""
              ref={(el) => { chipRefs.current[i] = el; }}
              tabIndex={isEditing ? undefined : i === tabChip ? 0 : -1}
              aria-describedby={isEditing ? undefined : chipHintId}
              onFocus={(e) => { if (e.target === e.currentTarget) setRovingChip(i); }}
              onKeyDown={isEditing ? undefined : (e) => handleChipKeyDown(e, i)}
            >
              {isInvalid && !IconComponent && (
                <AlertCircle className="w-3.5 h-3.5 shrink-0 text-destructive" aria-hidden />
              )}
              {IconComponent ? (
                                <IconComponent
                   className={cn(
                     "w-4 h-4",
                     customColor === "success"
                       ? "text-success"
                       : customColor === "warning"
                         ? "text-warning"
                         : "text-destructive"
                   )}
                 />
              ) : null}

              {isEditing ? (
                <input
                  ref={editInputRef}
                  type="search"
                  enterKeyHint="done"
                  autoComplete="off"
                  value={editValue}
                  onChange={(e) => setEditValue(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      handleSaveEdit(editValue);
                    } else if (e.key === 'Escape') {
                      setEditingChip(null);
                    } else if (e.key === 'Tab') {
                      e.preventDefault();
                      handleSaveEdit(editValue);
                    }
                  }}
                  onBlur={(e) => {
                    const relatedTarget = e.relatedTarget as Node | null;
                    if (relatedTarget && dropdownRef.current?.contains(relatedTarget)) {
                      return;
                    }
                    handleSaveEdit(editValue);
                  }}
                  className="flex-1 min-w-[80px] border-0 outline-none h-5 text-sm bg-transparent text-foreground placeholder:text-muted-foreground [&::-webkit-search-cancel-button]:appearance-none [&::-webkit-search-decoration]:appearance-none"
                  placeholder={editingChip?.editType === 'email' ? t('recipient_email_placeholder') : t('recipient_name_placeholder')}
                  data-bwignore="true"
                />
              ) : (
                <span
                  className="inline-flex items-center gap-1 min-w-0 max-w-[200px]"
                  title={chip.group ? chip.group.members.map(m => m.email).join(', ') : formatChipFull(chip)}
                >
                  {chip.group && <UsersGroup className="w-3 h-3 shrink-0" aria-hidden />}
                  <span className="truncate">{chipDisplay}</span>
                  {/* Screen readers still hear the address the chip no longer shows. */}
                  {!chip.group && chipDisplay !== chip.email && <span className="sr-only">{` (${chip.email})`}</span>}
                  {isInvalid && <span className="sr-only">{`, ${t('invalid_recipient')}`}</span>}
                </span>
              )}
              <button
                type="button"
                className={cn("flex items-center justify-center shrink-0 w-6 h-6 -m-1 rounded-full hover:bg-muted-foreground/20 transition-colors", TOUCH_HIT_AREA)}
                aria-label={isEditing ? t('recipient_remove') : t('recipient_remove_named', { name: recipientDisplayName(chip) })}
                onClick={(e) => {
                  e.stopPropagation();
                  if (isEditing) {
                    handleSaveEdit(editValue);
                  } else {
                    handleChipRemove(i, e);
                  }
                }}
                tabIndex={-1}
              >
                {isEditing ? (
                  <Check className="w-3 h-3" />
                ) : (
                  <X className="w-3 h-3" />
                )}
              </button>
            </span>
            </React.Fragment>
          );
        })}
        </div>
        )}
        {dropIndex === chips.length && chips.length > 0 && (
          <span
            aria-hidden
            data-testid="recipient-drop-caret"
            className="w-0.5 self-stretch min-h-[20px] rounded-full bg-primary pointer-events-none"
          />
        )}
        {!editingChip && (
          // type="search": Bitwarden skips search fields unconditionally, but
          // honours data-bwignore only when the user opted in, so its inline
          // menu offered logins for the "E-Mail" placeholder. The other
          // data-* attributes cover 1Password, LastPass and Dashlane.
          <input
            ref={inputRef}
            type="search"
            enterKeyHint="enter"
            autoComplete="off"
            placeholder={chips.length === 0 ? placeholder : ''}
            value={inputText}
            onChange={handleInputChange}
            onKeyDown={handleKeyDown}
            onPaste={handlePaste}
            onBlur={handleBlur}
            // Beside chips the input takes only the room it needs, or it
            // wrapped onto a line of its own under the chips and the row was
            // a line taller than its addresses (a minimum of 120px did that
            // under the first chip on a phone). Empty and not focused it needs
            // none, so it fits after a chip that fills the line (the negative
            // margin cancels the gap before it); focused, it keeps room for
            // the caret, and typed text takes the width it needs and wraps
            // under the chips when the line is full. The placeholder of an
            // empty field needs the room.
            className={cn(
              "flex-1 border-0 outline-none h-7 text-sm bg-transparent text-foreground placeholder:text-muted-foreground [&::-webkit-search-cancel-button]:appearance-none [&::-webkit-search-decoration]:appearance-none",
              chips.length === 0 ? "min-w-[120px]" : inputText ? "min-w-4" : "min-w-0 -ms-1 focus:min-w-4 focus:ms-0",
            )}
            style={chips.length > 0 && inputText ? { minWidth: `min(${inputText.length + 1}ch, 100%)` } : undefined}
            role="combobox"
            aria-expanded={activeAutoField === field && autocompleteResults.length > 0}
            aria-autocomplete="list"
            aria-controls={activeAutoField === field ? `autocomplete-${field}` : undefined}
            aria-activedescendant={highlightIndex >= 0 ? `autocomplete-option-${highlightIndex}` : undefined}
            aria-labelledby={labelId}
            aria-invalid={validationError || undefined}
            aria-describedby={validationError && validationMessage ? errorId : undefined}
            data-bwignore="true"
            data-1p-ignore
            data-op-ignore
            data-lpignore="true"
            data-form-type="other"
          />
        )}
      </div>
      {validationError && validationMessage && (
        <p id={errorId} className="flex items-center gap-1 text-xs text-red-600 dark:text-red-400 mt-0.5">
          <AlertCircle className="w-3.5 h-3.5 shrink-0" aria-hidden />
          {validationMessage}
        </p>
      )}
      {activeAutoField === field &&
        (autocompleteResults.length > 0 || (canSearchServer && serverSearchQuery.length > 0)) && (
        <AutocompleteDropdown
          ref={dropdownRef}
          id={`autocomplete-${field}`}
          results={autocompleteResults}
          selectedIndex={highlightIndex}
          onSelect={(suggestion) => onInsertAutocomplete(suggestion, field)}
          onSearchServer={canSearchServer && serverSearchQuery.length > 0 ? onServerSearch : undefined}
          isSearchingServer={isSearchingServer}
        />
      )}
      <ContextMenu
        isOpen={contextMenu.isOpen}
        position={contextMenu.position}
        onClose={closeContextMenu}
        ref={menuRef}
        label={contextMenu.data ? recipientDisplayName(contextMenu.data.recipient) : undefined}
      >
        {contextMenu.data && (
          <>
            <div className="px-3 py-1.5 text-xs font-medium text-muted-foreground break-all max-w-[260px]">
              {formatChipFull(contextMenu.data.recipient)}
            </div>
            <ContextMenuSeparator />
            {!contextMenu.data.recipient.group && (
              <ContextMenuItem icon={Pencil} label={t('recipient_edit_email')} onClick={handleEditEmail} />
            )}
            <ContextMenuItem icon={Pencil} label={t('recipient_edit_name')} onClick={handleEditName} />
            <ContextMenuSeparator />
            {/* Moving between fields without dragging (WCAG 2.5.7). */}
            {(['to', 'cc', 'bcc'] as const).filter((target) => target !== field).map((target) => (
              <ContextMenuItem
                key={target}
                icon={ArrowLeftRight}
                testId={`recipient-move-${target}`}
                label={t('recipient_move_to', { field: fieldNames[target] })}
                onClick={() => {
                  if (contextMenu.data) onMoveChip(contextMenu.data.recipient, field, target);
                  closeContextMenu();
                  setRovingChip(null);
                  setTimeout(() => inputRef.current?.focus(), 0);
                }}
              />
            ))}
            <ContextMenuSeparator />
            <ContextMenuItem icon={X} label={t('recipient_remove')} onClick={() => {
              if (contextMenu.data) {
                handleChipRemove(contextMenu.data.index, { stopPropagation: () => {} } as React.MouseEvent);
              }
              closeContextMenu();
              setRovingChip(null);
              setTimeout(() => inputRef.current?.focus(), 0);
            }} destructive />
          </>
        )}
      </ContextMenu>
    </div>
  );
}
