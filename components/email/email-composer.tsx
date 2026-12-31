"use client";

import "./composer.css";
import { hasSignature, withSignatureContent } from "@/lib/compose/signature-content";
import React, { useState, useEffect, useRef, useCallback, useMemo, type Dispatch, type SetStateAction } from "react";
import { useCloseBesideControls } from "@/hooks/use-close-beside-controls";
import { useMvComposeWindow } from "@/components/email/mv-compose-context";
import { useLocale, useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Dialog } from "@/components/ui/dialog";
import { IconButton } from "@/components/ui/icon-button";
import { useDiscardChanges } from "@/components/settings/use-discard-changes";
import { useConfirmDialog } from "@/hooks/use-confirm-dialog";
import { useComposingSurface } from "@/hooks/use-composing-surface";
import { useIsTabInFront, useOwnsKeyboard } from "@/hooks/use-pane-context";
import { useTimeoutWhileMounted } from "@/hooks/use-timeout-while-mounted";
import { usePersistedState, type StoredFormat } from "@/hooks/use-persisted-state";
import { Input } from "@/components/ui/input";
import {
  X,
  Paperclip,
  Save,
  Check,
  CalendarClock,
  Users,
  SlidersHorizontal,
  LayoutTemplate,
  Upload,
  Type,
  Minus,
  Maximize2,
  Minimize2,
  ExternalLink,
  ReplyAll,
  Reply,
  Forward,
  
  Lock,
  CloudOff,
  UserPlus,
  Tag, WindowMinimize, AppWindow, Folder, Signature,
} from "@/components/icons";
import { useRouter } from "@/i18n/navigation";
import { TagPicker } from "./tag-picker";
import { useActivity } from "@/lib/activity";
import { getEmailTagIds } from "@/lib/thread-utils";
import { tagScopeOf } from "@/hooks/use-account-tags";
import { ComposerPluginFormatButtons, useFormatToolbarActions } from "@/components/email/composer-toolbar-menu";
import { ComposerPluginMenuItems, ComposerPluginToolbarButtons, ComposerToolbarButton, ComposerToolbarMenu, ComposerToolbarMenuItem, ComposerToolbarMenuCheckItem } from "@/components/email/composer-toolbar-menu";
import { ComposerHeaderPluginActions } from "@/components/email/composer-header-plugin-actions";
import { ComposerToolbarMenuRadioItem } from "@/components/email/composer-toolbar-menu";
import { ComposerFileInMenu } from "@/components/email/composer-file-in-menu";
import { ComposerBarCompactContext, ComposerBarLabelsFitContext, barLabelClasses, useBarLabelsFit } from "@/components/email/composer-bar-labels";
import { ReplyTypeMenu, type ReplyKind } from "@/components/email/reply-type-menu";
import { RecipientChipInput } from "@/components/email/recipient-chip-input";
import { useRecipientAutocomplete } from "@/components/email/use-recipient-autocomplete";
import type { MessagePriority } from "@/lib/message-priority";
import { readSelection as readEditorSelection, replaceTextareaRange } from "@/lib/plugin-sandbox/composer-edit";
import { useComposerPluginBridge } from "./use-composer-plugin-bridge";
import { actionsForComposer, runAction } from "@/lib/plugin-sandbox/actions";
import { matchesCombo } from "@/lib/plugin-sandbox/shortcuts";
import { noteUserAction } from "@/lib/plugin-sandbox/user-actions";
import { dialogsClosedByAccount } from "@/lib/plugin-sandbox/host-dialog";
import { cn } from "@/lib/cn";
import { formatFileSize } from "@/lib/file-size";
import { generateUUID } from "@/lib/uuid";
import { defaultQuoteHeader } from "@/lib/quote-header";
import { ScheduleSendDialog } from "./schedule-send-dialog";
import { captureVisibleAnchorRect, type PopoverAnchorRect } from "@/components/ui/anchored-popover";
import { SendWarningsDialog, type SendWarning } from "./send-warnings-dialog";
import { QuickSaveTemplateDialog } from "@/components/templates/quick-save-template-dialog";
import { debug } from "@/lib/debug";
import { toast } from "@/stores/toast-store";
import { useContextMenu } from "@/hooks/use-context-menu";
import { ContextMenu, ContextMenuItem } from "@/components/ui/context-menu";
import { formatShortcutCombo } from "@/lib/shortcut-keys";
import { sanitizeSignatureHtmlForDisplay, sanitizePluginBodyHtml } from "@/lib/email-sanitization";
import { textToHtmlLines } from "@/lib/html-escape";
import { buildReplySubject, buildForwardSubject } from "@/lib/subject-prefix";
import { isEditableEventTarget } from "@/lib/keyboard";
import { isSingleKeyShortcutOff } from "@/lib/single-key-shortcuts";
import { userTextEnd } from "@/components/email/reply-quote-collapse";
import { attachmentBlobKey, attachmentIdentity, attachmentsFromDraft, attachmentsFromForward, draftAttachmentRefs, fitWithinTotal, type ComposerAttachment, type DraftAttachmentRef } from "@/components/email/composer-attachments";
import { signatureSender } from "@/lib/identity-order";
import { announceSentToMainWindow, WARNING_READ_MS, type RescuedDraft } from "@/lib/popout/channel";
import { useDraftVersion, useDraftSession, useDraftSaving } from "./use-draft-saving";
import { prepareComposerDelivery } from "./prepare-composer-delivery";
import { pluginWriteRunning } from "@/lib/plugin-sandbox/composer-registry";
import { watchUserEdits } from "@/lib/compose/user-edits";
import { buildComposerBody, buildComposerMessage, outgoingParts } from "./build-composer-message";
import { embedSignatureImages, SIGNATURE_EMBED_CLASS, signatureImageLimits } from "@/lib/signature-inline-images";
import { reportSignatureLinks, deferSignatureImages, fetchSignatureImage } from "@/lib/signature-image-fetch";
import type { ComposerMessage } from "@/lib/outgoing/send-composer-message";
import { adoptEmbeddedImages, copyForeignBlobs, refreshInlineUploads, type InlineImage } from "@/components/email/composer-blobs";
import { ComposerDeliveryOptions } from "./composer-delivery-options";
import { ComposerTitle } from "./composer-title";
import { ComposerIdentityOptions } from "./composer-identity-options";
import { ComposerDiscardButton, ComposerSendButton } from "./composer-send-buttons";
import { canRenameChip, useComposerAttachmentActions } from "./use-composer-attachment-actions";
import { useComposerClose } from "./use-composer-close";
import { serializeEditorContent } from "@/components/email/quoted-html";
import { containsEmbeddedSignature } from "@/components/email/signature-markers";
import { buildInitialBody, withSignatureEmbedded } from "@/components/email/compose-initial-body";
import {
  buildEmbeddedSignatureHtml,
  htmlComposeBodyToPlainText,
  htmlReplyToPlainText,
  type ConvertedQuote,
  insertEmbeddedSignature,
  insertPlainTextSignature,
  plainComposeBodyHasSignature,
  plainSignatureGoesAtEnd,
  plainComposeBodyToHtml,
  stripEmbeddedSignature,
  replaceEmbeddedSignature,
  replacePlainTextSignature,
  replacePlainTextSignatureAboveQuote,
} from "@/components/email/compose-format";
import { emailHooks, isExternalAttachmentResult, type BlobUploadContext } from "@/lib/plugin-hooks";
import { hasFileLinks, readFileBlock, type FileBlock } from "@/lib/compose/file-links";
import { onUploadProgress } from "@/lib/upload-progress";
import type { PluginAttachmentUpload, QuoteHeader } from "@/lib/plugin-types";
import { useAuthStore } from "@/stores/auth-store";
import { useIdentityStore } from "@/stores/identity-store";
import { useProMultiAccountIdentities, stripCrossAccountIdentityPrefix } from "@/hooks/use-pro-multi-account-identities";
import { useAccountStore } from "@/stores/account-store";
import { useSettingsStore } from "@/stores/settings-store";
import { useCvdColor } from "@/hooks/use-cvd-color";
import { useThemeStore } from "@/stores/theme-store";
import { ComposerPanelButton, ComposerPanelHead, ComposerPanelPhoneEntries, ComposerPanelToggle, ComposerPluginSidebar, isPanelOpen, useComposerSidebars } from "./composer-plugin-sidebars";
import { useIsShellDrag } from "@/components/email/use-is-shell-drag";
import { attachmentDragPayloadFromDataTransfer, hasAttachmentDrag } from "@/lib/attachment-drag-payload";
import { dragOwner } from "@/lib/drag-origin";
import { droppedChip } from "./recipient-chip-drag";
import { ComposerSelectionMenu, useComposerSelectionMenu } from "./composer-selection-menu";
import { PluginSlot } from "@/components/plugins/plugin-slot";
import { usePluginSlotOffers } from "@/hooks/use-plugin-slot-offers";
import { usePluginActions } from "@/components/plugins/plugin-actions";
import { FilePickerDialog } from "@/components/files/file-picker-dialog";
import { DirectoryPickerDialog } from "@/components/contacts/directory-picker-dialog";
import type { DirectoryEntry } from "@/stores/contact-store";
import type { IJMAPClient } from "@/lib/jmap/client-interface";
import { keptCopyUsable, offlineAllowed } from "@/lib/offline/availability";
import { useBrowserOnline } from "@/hooks/use-browser-online";
import { appPath, buildSettingsPath } from "@/lib/deep-links";
import type { FileNode, Identity, Mailbox } from "@/lib/jmap/types";
import { listedFromId, replyAccountMismatch, resolveComposerFrom } from "@/lib/composer-identity";
import { accountRowText } from "@/lib/account-utils";
import { useContactStore } from "@/stores/contact-store";
import { notifyTemplateApplied } from "@/stores/template-store";
import { useTemplateSources } from "@/hooks/use-template-sources";
import { personalTemplatesFor } from "@/lib/templates/personal-templates";
import { notifyIdentitySelected } from "@/stores/identity-store";
import { usePluginSignature } from "@/hooks/use-plugin-signature";
import { useOrgSignature } from "@/hooks/use-org-signature";
import { remoteContentBlockedByOrg, remoteContentHeldBack } from "@/hooks/use-third-party-mode";
import { OrgDisclaimerPreview } from "@/components/email/org-disclaimer-preview";
// Registers the organisation signature check and the disclaimer on the send path.
import "@/lib/org/outgoing";
import { SubAddressHelper } from "@/components/identity/sub-address-helper";
import { generateSubAddress } from "@/lib/sub-addressing";
import { spliceTemplateAboveSignature, composeBodyHasUserContent } from "@/lib/template-utils";
import { templateContent } from "@/components/email/compose-template";
import { findUnfilledPlaceholders, stripEmbeddedSignatureHtml } from "@/lib/placeholder-check";
import enMessages from "@/locales/en/common.json";
import { TemplatePicker } from "@/components/templates/template-picker";
import { TemplateForm } from "@/components/templates/template-form";
import type { EmailTemplate } from "@/lib/template-types";
import { appendHtmlSignature, appendPlainTextSignature, getPlainTextSignature, plainTextBodyHasSignature, plainTextBodyWithoutSignature, signatureHtmlSource } from "@/lib/signature-utils";
import { wantsSignatureSeparator } from "@/lib/signature-delimiter";
import { finalizeOutgoing, runPreSendChecks, type OutgoingContext } from "@/lib/outgoing/send-pipeline";
import { isLabelRequiredError, labelMissing, labelsPolicyFor, resolveLabel, type OriginalMessage } from "@/lib/outgoing/classification";
import { undoDelayUntil } from "@/lib/outgoing/undo-delay";
import { sniffFile } from "@/lib/outgoing/send-check-payload";
import { whenPolicySettled } from "@/stores/policy-store";
import { ClassificationLabelPicker, type ClassificationPickerHandle } from "./classification-label-picker";
import { useComposerClassification } from "./use-composer-classification";
import { ComposerMailTips } from "./composer-mailtips";
import { findComposeIdentityId, pickAutoFrom } from "@/lib/reply-identity";
import { isReplyOnlyIdentity } from "@/lib/reply-only-identities";
import { askReplyIdentity, hasReplyIdentityPlugins } from "@/lib/plugin-reply-identity";
import { buildReplyRecipients, ownReplyAddresses, selfSentAddresses } from "@/lib/reply-recipients";
import { useGroupReplyAddresses } from "@/hooks/use-group-reply-addresses";
import { withoutOpenMailbox } from "@/lib/group-reply-addresses";
import { computeReplyThreadingHeaders, type ReplyThreadingHeaders } from "@/lib/email-threading";
import { composerSendErrorToast } from "@/components/email/composer-send-error";
import {
  replaceInlineImagePlaceholders,
  collectInlineImageCids,
  inlineImageDataUrl,
  formatRecipient,
  parseRecipient,
  parseRecipientList,
  formatRecipientList,
  expandRecipients,
  invalidRecipientAddresses,
  waitForPendingUploads,
  extractUserAuthoredText,
  type Recipient,
} from "@/lib/email-composer-utils";
import type { ComposePrefill } from "@/lib/plugin-compose-gate";
import { composerContextMode, composerMounted, composerUnmounted } from "@/lib/plugin-composer-hooks";
import { composeTextStyle, composeTextStyleCss } from "@/components/email/font-size";
import { buildMentionCandidates, type MentionCandidate } from "@/lib/recipient-mentions";
import { describeRecipientChanges, type RecipientChange, type RecipientFields } from "@/lib/recipient-announcements";
import { announce as announceStatus } from "@/lib/announce";
import { collectReferencedCids, normalizeCid } from "@/lib/attachment-visibility";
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
import { isDesktopApp } from "@/lib/desktop/bridge";
import { readRecentFile, RECENT_FILE_MAX_BYTES, useRecentFilesOffered } from "@/lib/desktop/recent-files";
import type { DesktopRecentFile } from "@/lib/desktop/types";
import { RecentFilesMenuSection } from "@/components/email/recent-files-menu-section";
import { useDesktopCommands } from "@/lib/desktop/commands";
import { noteComposerLanguage } from "@/lib/desktop/languages";
import { toUnicodeEmail } from "@/lib/idn";
import { setComposerFileTarget } from "@/lib/desktop/window-files";
import type { OpenDraft } from "@/lib/desktop/window-restore";
import { useComposerEdits } from "@/hooks/use-composer-edits";
import { useUploadRateLimitText } from "@/hooks/use-upload-rate-limit-text";
import { useEmailStoreApi } from "@/hooks/use-email-store-api";
import { plainTextToComposerBody } from "@/lib/text-to-paragraph-html";
import { blobToDataUri } from "@/lib/data-uri";
import type { ReplyAnswer } from "@/lib/outgoing/composer-send-options";

/**
 * Derives the text/plain alternative from the composer's HTML body, preserving
 * line structure from block elements and <br> tags. Paragraph spacing is on so
 * <p> blocks are separated by a blank line, matching their visual rendering (#421).
 * Quotes get "> " and list items their markers, like any plain-text mail.
 */
function htmlToPlainText(html: string, imageAlt?: (alt: string) => string): string {
  return htmlToPlainTextShared(html, { paragraphSpacing: true, mailMarkup: true, imageAlt });
}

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
  /** An untouched new message handed back to its host, with at most an automatic signature. */
  emptyComposer?: boolean;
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
   * The blob id `draftId` had when it was opened or saved: what is removed as
   * its old version has to be that draft (JMAPClient.isDraftVersion).
   */
  draftBlobId?: string;
  /**
   * The connected account (login) `draftId` was saved through or opened
   * from; absent, the composing one. Email and account ids repeat across
   * servers - the same user on two servers is account `e` on both - so the
   * old version is removed through that login only. Every save records the
   * login it went through.
   */
  draftLocalAccountId?: string;
  /**
   * The login the composer was opened in. A message that is brought back (another
   * window, a tab or page drawn again) stays there, whichever login is active by then.
   */
  composerLogin?: string;
  /**
   * Server-side attachments of a re-opened draft (blobId references, no local
   * File). Without these the composer starts with zero attachments and the
   * next save/send rebuilds the draft without them - silent data loss (#849).
   */
  attachments?: DraftAttachmentRef[];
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
   * Plain text: whether the body ends with the composer's own signature
   * (true), is known not to (false), or nobody said (undefined). Read from a
   * re-opened draft's X-Bulwark-Signature, kept with a stashed compose.
   */
  signatureAtEnd?: boolean;
  /**
   * Threading headers of a re-opened reply draft (RFC 5322 In-Reply-To /
   * References). A draft re-opens in "compose" mode, where nothing else
   * rebuilds them, so they ride along or the reply drops out of its thread.
   */
  inReplyTo?: string[];
  references?: string[];
  /** The message that draft answers, when who opens it knows; flagged once the reply is sent. */
  answers?: ReplyAnswer;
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

export interface EmailComposerProps {
  /**
   * Submits the message. Resolves `false` when the host sent nothing (it has
   * no connection): a draft version that only goes once the message is out
   * stays then.
   */
  onSend?: (
    data: ComposerMessage,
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
  onDiscardDraft?: (draftId: string, draft?: { accountId?: string; localAccountId?: string; blobId?: string }) => void;
  onSaveState?: (data: ComposerDraftData) => void;
  /**
   * Whether the host is going away together with this composer, so what
   * onSaveState hands it is kept by nobody. Asked on unmount, after
   * onSaveState: the composer then saves the draft itself.
   */
  hostGone?: () => boolean;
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
  popOut?: (login: string | null, composeFromAccountEmail?: string) => ComposerPopOut | null;
  /** Moves the message to a tab of its own (a reply docked in Pro's Mail tab), as `popOut` does to a window. */
  openInTab?: () => ComposerPopOut | null;
  /** Set to what the "Open in new window" button does, for a host that offers it elsewhere too (a tab's menu). */
  popOutRef?: React.MutableRefObject<(() => void) | null>;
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
    onDraftKept?: (draftId: string, where: { accountId?: string; localAccountId?: string; blobId?: string }) => void;
    /**
     * The bin closed the window: another window says "Draft discarded" with Undo. `draftId` is
     * null before the first save; `state` is the composer as it was, for Undo to bring back.
     */
    onDraftDiscarded?: (draftId: string | null, where: { accountId?: string; localAccountId?: string }, state: ComposerDraftData) => void;
  };
  /**
   * The draft this composer was opened on or saved as, each time it changes. A host that
   * takes it brings the composer back itself after a reload or a restart (a Pro tab), so
   * the desktop app doesn't open a window on the same draft as well.
   */
  onOpenDraft?: (draft: OpenDraft) => void;
  /** The login the message is saved and sent through, first and whenever another From changes it. */
  onLogin?: (login: string | null) => void;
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
    /** Owner email address of the shared/group mailbox holding the original (#2194). */
    sharedMailboxEmail?: string;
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
    /** Reply with attachments: the reply starts with the original's files, as a forward does. */
    attachOriginals?: boolean;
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
    /** A check speaks against the original's From address (lib/sender-doubt.ts): trust in it doesn't count. */
    senderCheckFailed?: boolean;
    signedTextOnly?: boolean;
    /** The original's From, when `from` is left out (a forward as attachment): whether its label counts. */
    originalFrom?: { email?: string; name?: string }[];
    /** Keywords on the source email: replies/forwards inherit its tags. */
    keywords?: Record<string, boolean>;
    /** Explicit tag IDs on the source email. */
    tags?: string[];
  };
}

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

/** How long after the last caret move the selection goes to the plugin frames. */
const PLUGIN_SELECTION_DELAY_MS = 150;
/** How often one Send checks the message again after the user changed it during the checks. */
const SEND_CHECK_ROUNDS = 5;

const EMPTY_SELECTION = { text: '', empty: true } as const;

// The formatting toolbar, opened once, stays open on this device: "1"
// while it is, nothing stored once it is closed again.
const FORMATTING_BAR_KEY = 'composer-formatting-bar';
const formattingBarFormat: StoredFormat<boolean> = {
  parse: (raw) => raw === '1',
  serialize: (open) => (open ? '1' : null),
};

export function EmailComposer(props: EmailComposerProps) {
  // Start fresh so the client, sender, signature and draft state all change
  // together. A tab can still carry the mailbox address it opened on.
  const [generation, restart] = React.useReducer(n => n + 1, 0);
  return <ComposerSession key={generation} {...props} restart={restart}
    initialData={generation && props.initialData?.emptyComposer ? null : props.initialData}
    composeFromAccountEmail={generation ? undefined : props.composeFromAccountEmail} />;
}

function ComposerSession({
  restart,
  onSend,
  onSendFailed,
  onScheduledSendCreated,
  onClose,
  requestCloseRef,
  onDiscardDraft,
  onSaveState,
  hostGone,
  onOpenDraft,
  onLogin,
  onRestoreDiscarded,
  onDiscardStarted,
  popOut,
  openInTab,
  popOutRef,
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
}: EmailComposerProps & { restart: () => void }) {
  const emailStore = useEmailStoreApi();
  const t = useTranslations('email_composer');
  const tMenu = useTranslations('menuAudit');
  const tNotifications = useTranslations('notifications');
  const tCommon = useTranslations('common');
  const tWindows = useTranslations('pwaWindows');
  const tTabs = useTranslations('pro_tabs');
  const tQuote = useTranslations('quote_header');
  const tViewer = useTranslations('email_viewer');
  const uploadRateLimitText = useUploadRateLimitText();
  const tClassification = useTranslations('classification');
  const tOfflineDrafts = useTranslations('offlineDrafts');
  const tOffline = useTranslations('offline');
  const tRecent = useTranslations('desktopAttachRecent');
  const tDeviceStorage = useTranslations('offlineStorage');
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
  const requireTlsDefault = useSettingsStore((state) => state.requireTlsDefault);
  // A draft belongs to the account the composer was opened in. Switching
  // accounts with the composer open must not move it: its saves would land in
  // the other account, and replacing the previous save would delete that
  // account's message with the same id. So the identities (and, below, the
  // client) stop following the active account once it changes.
  const activeAccountIdNow = useAuthStore((s) => s.activeAccountId);
  // A message that is brought back keeps its login, also one that was signed out:
  // then it has no addresses and no client, and is never the active login's.
  const composerAccountIdRef = useRef(initialData?.composerLogin ?? activeAccountIdNow);
  if (composerAccountIdRef.current === null) composerAccountIdRef.current = activeAccountIdNow;
  const onComposerAccount = activeAccountIdNow === composerAccountIdRef.current;
  // More than one connected account: surface identities from every one,
  // grouped for the From dropdown's <optgroup>s. With a single account this
  // collapses to the active account's identities only.
  const multiAccountIdentities = useProMultiAccountIdentities();
  const liveIdentities = useIdentityStore((s) => s.identities);
  const composerIdentitiesRef = useRef(onComposerAccount ? liveIdentities : []);
  if (onComposerAccount) {
    composerIdentitiesRef.current = liveIdentities;
  } else if (composerIdentitiesRef.current.length === 0) {
    // Brought back while another login is active: its own identities, once they are read.
    const own = multiAccountIdentities.groups.find((group) => group.localAccountId === composerAccountIdRef.current)?.identities;
    if (own) composerIdentitiesRef.current = own.map((identity) => ({ ...identity, id: stripCrossAccountIdentityPrefix(identity.id).rawId }));
  }
  const activeIdentities = composerIdentitiesRef.current;
  // The mailbox on screen says where a message was started only while its login is the active one.
  const startedFromRef = useRef(onComposerAccount ? composeFromAccountEmail : undefined);
  if (onComposerAccount) startedFromRef.current = composeFromAccountEmail;
  const startedFromEmail = startedFromRef.current;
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
  const subAddressingEnabled = isFeatureEnabled('subAddressingEnabled');
  const customFromEnabled = isFeatureEnabled('customFromEnabled');

  // The signature identity used when embedding the signature into the initial
  // body for "above quote" mode. Mirrors the signatureIdentity derivation
  // below, but uses initialData (or primary) since selectedIdentityId state
  // does not exist yet at this point.
  const initialCurrentIdentityForSig = initialData?.selectedIdentityId
    ? identities.find((i) => i.id === initialData.selectedIdentityId) || primaryIdentity
    : primaryIdentity;
  // The organisation signature applies here as below (hooks/use-org-signature.ts).
  const { identity: initialOrgSignature } = useOrgSignature(
    hasSignature(initialCurrentIdentityForSig)
      ? initialCurrentIdentityForSig
      : primaryIdentity,
    initialCurrentIdentityForSig,
    (initialCurrentIdentityForSig?.id && stripCrossAccountIdentityPrefix(initialCurrentIdentityForSig.id).localAccountId)
      || composerAccountIdRef.current,
  );
  const initialSignatureIdentity = useMemo(() => withSignatureContent(initialOrgSignature), [initialOrgSignature]);
  const hasInitialSignature = !!(initialSignatureIdentity?.htmlSignature || initialSignatureIdentity?.textSignature?.trim());
  const shouldEmbedSignatureAboveQuote =
    (mode === 'reply' || mode === 'replyAll' || mode === 'forward') &&
    signaturePosition === 'above_quote' &&
    signatureReplyForwardEnabled &&
    hasInitialSignature;
  // New-mail composes always embed the signature into the editor body so it's
  // editable/removable (the previous read-only preview below the editor was
  // never spec-correct - see #329). Compose mode also ignores any leftover
  // `replyTo` from a still-selected email; buildInitialBody short-circuits.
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
  const sharedMailboxEmail = replyTo?.sharedMailboxEmail;
  // A group identity stays in To/Cc on Reply all (#2514), but not in the group's own mailbox.
  const activeAuthClient = useAuthStore((s) => s.client);
  const groupReplyEmails = withoutOpenMailbox(useGroupReplyAddresses(activeAuthClient, composerAccountIdRef.current, ownIdentityEmails), sharedMailboxEmail);
  // "Self-sent" means sent by the mailbox/account holding the original. A
  // message another connected account sent here, a message the user's
  // personal address sent into a shared/group mailbox (#2194), or a message a
  // delegated group identity sent to the personal mailbox (#2699), was
  // received there and its reply goes back to the sender from that mailbox's
  // address.
  const sourceAccount = replyAccount ?? composerAccount;
  const sourceAccountEmails = ownReplyAddresses(
    sourceAccountIdentities.map(i => i.email),
    [sourceAccount?.email, sourceAccount?.username],
  );
  const sourceAccountEmailsKey = sourceAccountEmails.join('\n').toLowerCase();
  const groupReplyEmailsKey = groupReplyEmails.join('\n').toLowerCase();
  const selfSentEmails = useMemo(
    () => selfSentAddresses(sourceAccountEmails, { sharedMailboxEmail, groupEmails: groupReplyEmails }),
    // Keyed by the joined addresses: the arrays are rebuilt on every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [sharedMailboxEmail, sourceAccountEmailsKey, groupReplyEmailsKey],
  );
  const ownIdentityEmailsKey = [...ownIdentityEmails, '|', ...selfSentEmails, '|', ...groupReplyEmails].map((e) => e.toLowerCase()).join(',');

  // Initialize with reply/forward data if provided
  const getInitialTo = (): Recipient[] => {
    if (mode !== 'reply' && mode !== 'replyAll') return [];
    return buildReplyRecipients(replyTo, mode, ownIdentityEmails, selfSentEmails, groupReplyEmails).to.map(toRecipient);
  };

  const getInitialCc = (): Recipient[] => {
    if (mode !== 'replyAll') return [];
    return buildReplyRecipients(replyTo, mode, ownIdentityEmails, selfSentEmails, groupReplyEmails).cc.map(toRecipient);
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

  // The header above the quoted original of a reply or forward: the one the
  // host built (the mail page runs plugins' onBuildQuoteHeader over it), else
  // the default lib/quote-header.ts builds for the mail page too.
  const getQuoteHeader = (): QuoteHeader | null => {
    if (mode !== 'reply' && mode !== 'replyAll' && mode !== 'forward') return null;
    if (!replyTo?.body && !replyTo?.htmlBody) return null;
    if (replyTo.quoteHeaderHtml !== undefined) {
      return {
        html: replyTo.quoteHeaderHtml,
        text: replyTo.quoteHeaderText ?? htmlToPlainText(replyTo.quoteHeaderHtml),
        wrapInBlockquote: replyTo.quoteWrapInBlockquote !== false,
      };
    }
    return defaultQuoteHeader({
      mode,
      email: replyTo,
      timeFormat,
      unknownLabel: tCommon('unknown'),
      labels: {
        formatReplyLine: (vars) => tQuote('reply_line', vars),
        forwardedSeparator: tQuote('forwarded_separator'),
        fromLabel: tQuote('from_label'),
        dateLabel: tQuote('date_label'),
        subjectLabel: tQuote('subject_label'),
        toLabel: tWords('forward_to_label'),
        ccLabel: tWords('forward_cc_label'),
      },
    });
  };

  // The first line of that header, under the reply area. A signature that
  // arrives after the body was built - From resolves to a matching identity,
  // or the identities load late - goes above it.
  const [convertedQuote, setConvertedQuote] = useState<ConvertedQuote>();
  const getQuoteHeaderLine = (): string =>
    convertedQuote?.header ?? getQuoteHeader()?.text.split('\n').map((line) => line.trim()).find(Boolean) ?? '';

  const getInitialBody = () => {
    // Whether the quoted original may show its remote images in the editor:
    // the viewer's rule, minus the per-message "load" click it doesn't know.
    // The original's own account decides (replyTo.accountId), and the
    // active one, which the composer may send from.
    const quoteRemoteAllowed = () => {
      const from = replyTo?.from?.[0];
      const { externalContentPolicy, isSenderTrusted } = useSettingsStore.getState();
      return !remoteContentHeldBack() && !remoteContentHeldBack(replyTo?.accountId)
        && (externalContentPolicy === 'allow' || (!!from?.email && !replyTo?.senderCheckFailed && isSenderTrusted(from.email)));
    };
    return buildInitialBody({
      mode,
      plainTextMode,
      draftText: initialDraftText,
      replyTo,
      quoteHeader: getQuoteHeader(),
      quoteRemoteAllowed,
      signature: { identity: initialSignatureIdentity, separator: signatureSeparatorEnabled, inNewMail: shouldEmbedSignatureInNewMail, aboveQuote: shouldEmbedSignatureAboveQuote },
    });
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
    initialData?.body != null
      ? withSignatureEmbedded(initialData.body, { plainTextMode, identity: initialSignatureIdentity, separator: signatureSeparatorEnabled, inNewMail: shouldEmbedSignatureInNewMail, forwardedSeparator: tQuote('forwarded_separator'), signatureAtEnd: initialData.signatureAtEnd })
      : getInitialBody()
  );
  // Plain text: whether the end of the body is the composer's own signature
  // (ComposerDraftData.signatureAtEnd). The same closing at the end of a
  // forwarded or quoted mail is not (#2130).
  const [plainSignatureAtEnd, setPlainSignatureAtEnd] = useState<boolean | undefined>(() => {
    // Built here: at the end only in a new message that got one.
    if (initialData?.body == null) return mode === 'compose' && shouldEmbedSignatureInNewMail;
    // Added just now.
    if (plainTextMode && body !== initialData.body) return true;
    return initialData.signatureAtEnd;
  });
  const plainSignatureAtEndRef = useRef(plainSignatureAtEnd);
  plainSignatureAtEndRef.current = plainSignatureAtEnd;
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
    // A group confirmed while Send waits changes who must pass the checks.
    if (sendAttemptRef.current) sendAttemptRef.current.userEdits += 1;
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
  // Unset until the user switches it for this message: the setting decides.
  const [requireTlsChoice, setRequireTls] = useState(initialData?.requireTls);
  // "File in folder": only a folder the host still offers counts.
  const [fileInPick, setFileInMailboxId] = useState<string | null>(initialData?.fileInMailboxId ?? null);
  const fileInFolder = fileInPick ? fileTargets?.find((m) => m.id === fileInPick) : undefined;
  const fileInMailboxId = fileInFolder?.id;
  // Message priority (#970): normal writes no header at all.
  const [priority, setPriority] = useState<MessagePriority>(initialData?.priority ?? 'normal');
  const priorityRef = useRef(priority);
  priorityRef.current = priority;
  const draftVersion = useDraftVersion(initialData);
  const {
    draftIdRef, draftAccountIdRef, draftBlobIdRef, draftLocalAccountIdRef, saveTimeoutRef, saveFailedRef,
    saveDraftRef, lastDraftIdRef, isSendingRef, saveCloseAttemptRef, draftId, setDraftId,
    draftAccountId, setDraftAccountId, saveStatus,
    setSaveStatus, savedOnDevice,
  } = draftVersion;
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
    // An empty list is one the user emptied: a remount doesn't bring the original's files back.
    if (initialData?.attachments) return attachmentsFromDraft(initialData.attachments);
    if ((mode === 'forward' || replyTo?.attachOriginals) && replyTo?.attachments?.length) {
      const { login, owner } = quotedPartsSource();
      const embeddedCids = collectInlineImageCids(body);
      // A reply's quote leaves its pictures out in plain text; they are no files to send back.
      const originalCids = collectReferencedCids(replyTo.htmlBody);
      if (mode !== 'forward') originalCids.forEach((cid) => embeddedCids.add(cid));
      return attachmentsFromForward(replyTo.attachments, {
        embeddedCids,
        originalCids,
        login,
        owner,
        phishingMarked: !!replyTo.phishingMarked,
      });
    }
    return [];
  });
  // uploadedAt is set for images uploaded from this composer, whose blobId
  // expires (see refreshStaleInlineUploads).
  const inlineImagesRef = useRef<InlineImage[]>([]);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [validationErrors, setValidationErrors] = useState<{ to?: boolean }>({});
  const [shakeField, setShakeField] = useState<string | null>(null);
  const attachmentsRef = useRef<ComposerAttachment[]>(attachments);
  const [selectedIdentityId, setSelectedIdentityId] = useState<string | null>(initialData?.selectedIdentityId ?? null);
  // Set once the user picks From by hand. Their pick then brings its own
  // signature, also when it has none (see ownSignatureIdentity).
  const [identityPickedByUser, setIdentityPickedByUser] = useState(false);
  const [draftTag, setSubAddressTag] = useState(initialData?.subAddressTag ?? '');
  const subAddressTag = subAddressingEnabled ? draftTag : '';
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
  // The From the automatic pick below chose (undefined: it has not chosen
  // yet). Lets the pick follow its inputs when they change while From is
  // still its own choice - a group mailbox confirmed after the composer
  // opened changes what counts as self-sent (#2699).
  const autoPickedIdentityRef = useRef<string | null | undefined>(undefined);
  // Set once the user or a plugin touches From or the From override. The
  // automatic pick stops following its inputs then, so a catch-all override
  // the user turned off - or a manual override a late group confirmation
  // re-evaluates under - is left alone (#2699 review).
  const autoPickStoppedRef = useRef(false);
  const fromStateRef = useRef({ selectedIdentityId, identityPickedByUser, fromOverrideChosen });
  fromStateRef.current = { selectedIdentityId, identityPickedByUser, fromOverrideChosen };
  const replyToRef = useRef(replyTo);
  replyToRef.current = replyTo;
  const openedFromDraft = Boolean(initialData);
  const [showTemplatePicker, setShowTemplatePicker] = useState(false);
  const [templateAnchor, setTemplateAnchor] = useState<PopoverAnchorRect | null>(null);
  const templateButtonRef = useRef<HTMLElement | null>(null);
  // The Files account being browsed for attachments, fixed when the picker
  // opens so the picked blobs are tagged with the login that owns them.
  const [filesPicker, setFilesPicker] = useState<{ client: IJMAPClient; accountId?: string } | null>(null);
  const [showDirectoryPicker, setShowDirectoryPicker] = useState(false);
  const [showSaveAsTemplate, setShowSaveAsTemplate] = useState(false);
  // Save as template asks for a name only; "Edit details…" opens the full
  // editor with the name typed so far (null: the name dialog).
  const [saveTemplateDetails, setSaveTemplateDetails] = useState<string | null>(null);

  // The formatting toolbar is folded away behind Formatting, with a small bar
  // over selected text instead; opened, it stays open on this device.
  const [showFormatting, setFormattingBar] = usePersistedState(FORMATTING_BAR_KEY, false, formattingBarFormat);
  const composerSendFooter = useSettingsStore((s) => s.composerSendFooter);
  // With composerSendFooter on, the formatting toolbar starts open inside the
  // editor frame without writing to the user's own persisted toggle.
  const [footerFormattingOpen, setFooterFormattingOpen] = useState(true);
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
  const sendInFooter = composerSendFooter && !mvWindow && !dockCompact;
  const formattingVisible = sendInFooter ? footerFormattingOpen : showFormatting;
  const setFormattingVisible = (next: boolean) => {
    if (sendInFooter) setFooterFormattingOpen(next);
    else setFormattingBar(next);
  };
  // Reply and Reply all switched in place from a docked reply's kind menu:
  // only the recipients differ, and the text stays (inline-reply).
  const [replyKindSwitched, setReplyKindSwitched] = useState<'reply' | 'replyAll' | null>(null);
  // A docked reply keeps From out of the way until asked for or it isn't the usual one.
  const [showDockFrom, setShowDockFrom] = useState(false);
  // The sub-address popover, opened from the From list.
  const [subAddressOpen, setSubAddressOpen] = useState(false);

  // What the checks before sending found (no subject, no text, placeholders,
  // a missing attachment, open proofreading issues), asked about in one dialog.
  // `schedule`: asked before the schedule dialog, which opens on "Schedule anyway".
  // `accepted`: what "Send anyway" accepts, as sendWarningsNow keys it.
  const [sendWarnings, setSendWarnings] = useState<{ items: SendWarning[]; accepted: string[]; delayedUntil?: string; schedule?: boolean } | null>(null);
  const checkThenScheduleRef = useRef<() => void>(() => {});
  const fromSelectRef = useRef<HTMLSelectElement>(null);
  const [showScheduleDialog, setShowScheduleDialog] = useState(false);
  const [scheduleAnchor, setScheduleAnchor] = useState<PopoverAnchorRect | null>(null);
  const sendArrowButtonRef = useRef<HTMLElement | null>(null);
  const [selectedTagIds, setSelectedTagIds] = useState<string[]>(() => {
    if (initialData?.tags !== undefined) return initialData.tags;
    if (replyTo && mode !== 'compose') {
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
  const { confirmDiscard: confirmDiscardTemplate, buttonRow: templateButtonRow } = useDiscardChanges();
  const closeSaveAsTemplate = async () => {
    if (!(await confirmDiscardTemplate(saveTemplateDirty))) return;
    setSaveTemplateDirty(false);
    setShowSaveAsTemplate(false);
    setSaveTemplateDetails(null);
  };

  const { client: activeClient } = useAuthStore();
  const composerOwnClientRef = useRef(onComposerAccount ? activeClient : null);
  if (onComposerAccount) {
    if (activeClient) composerOwnClientRef.current = activeClient;
  } else if (!composerOwnClientRef.current && composerAccountIdRef.current) {
    composerOwnClientRef.current = useAuthStore.getState().getClientForAccount(composerAccountIdRef.current) ?? null;
  }
  const client = composerOwnClientRef.current;
  // The identity the chosen From stands for (resolveComposerFrom). One of
  // another login that left the list (that login was signed out) stays the
  // chosen one: the message is not moved to an address of this login.
  const lastListedIdentityRef = useRef<Identity | null>(null);
  const composerFrom = resolveComposerFrom(selectedIdentityId, identities, primaryIdentity, composerAccountIdRef.current, lastListedIdentityRef.current);
  if (composerFrom.identity && !composerFrom.unlisted) lastListedIdentityRef.current = composerFrom.identity;
  const currentIdentity = composerFrom.identity;
  const fromFieldId = listedFromId(currentIdentity, identities, composerAccountIdRef.current);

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
  // The same for "Require secure delivery by default" (#2265). What the user
  // picked for this message stays, whatever account it leaves from.
  const tlsOffered = !!composerClient?.supportsSubmissionExtension?.('REQUIRETLS');
  const requireTls = requireTlsChoice ?? (!!requireTlsDefault && tlsOffered);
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
    titleMode !== 'compose' || identity.id === fromFieldId || offeredForNewMail(identity);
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
        ? tagScopeOf(emailStore.getState, {
            sourceAccountId: replyTo.sourceAccountId,
            sourceClientAccountId: replyTo.sourceClientAccountId,
          })
        : null,
    [emailStore, replyTo?.sourceAccountId, replyTo?.sourceClientAccountId],
  );

  // The login a save or send for an identity of `localAccountId` goes
  // through: the identity's own, connected or not, else the one the composer
  // was opened in. Never another one in its place.
  const loginFor = (localAccountId: string | null | undefined): string | undefined =>
    localAccountId ?? activeAccountId ?? undefined;

  // Removes a draft version through the login it was saved with, never
  // through another, and not at all when that is not known. Best effort, as createDraft
  // removes the previous version: a leftover copy in Drafts is the worst case.
  const removeDraftVersion = async (id: string, localAccountId: string | undefined, accountId: string | undefined, blobId: string | undefined) => {
    const owner = localAccountId ? useAuthStore.getState().getClientForAccount(localAccountId) : undefined;
    if (!owner) return;
    try {
      await owner.removeDraftVersion(id, accountId, blobId);
    } catch (err) {
      debug.warn('email', 'Failed to remove the replaced draft version:', err);
    }
  };
  // Login that owns the blobs uploaded through `composerClient`.
  const composerAccountId = currentIdentityParts.localAccountId ?? activeAccountId ?? undefined;
  const composerLoginRef = useRef(composerAccountId);
  composerLoginRef.current = composerAccountId;
  const onLoginRef = useRef(onLogin);
  onLoginRef.current = onLogin;
  useEffect(() => {
    onLoginRef.current?.(composerAccountId ?? null);
  }, [composerAccountId]);

  // Forwarded parts and quoted inline images still on the account that holds
  // the original are copied to the sending one before Email/set
  // (copyForeignBlobs). Quoted images only when `inlineCids` names the ones
  // the body still shows. Each copied attachment is recorded at once, ref
  // first: callers read attachmentsRef right after.
  const rehomeForeignBlobs = async (
    targetAccountId?: string,
    inlineCids?: ReadonlySet<string>,
    copiedBlobIds?: Map<string, string>,
  ): Promise<void> => {
    if (!composerClient || !composerAccountId) return;
    await copyForeignBlobs({
      target: composerClient,
      login: composerAccountId,
      targetAccountId,
      attachments: [...attachmentsRef.current],
      inlineImages: inlineImagesRef.current,
      inlineCids,
      onCopied: (att, copied) => {
        copiedBlobIds?.set(attachmentBlobKey(att), copied.blobId!);
        const swap = (list: ComposerAttachment[]) => list.map(a => (a === att ? copied : a));
        attachmentsRef.current = swap(attachmentsRef.current);
        setAttachments(swap);
      },
    });
  };
  const refreshStaleInlineUploads = (inlineCids: ReadonlySet<string>): Promise<void> =>
    composerClient ? refreshInlineUploads(composerClient, inlineImagesRef.current, inlineCids) : Promise.resolve();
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
  const ownSignatureIdentity = identityPickedByUser || hasSignature(currentIdentity)
    ? currentIdentity
    : primaryIdentity;
  // Then the organisation signature: the default for an identity without
  // one, or in place of every signature when the admin locked it. Plugins
  // may rewrite the result (onSignatureRender), except a locked one.
  const orgSignature = useOrgSignature(ownSignatureIdentity, currentIdentity, composingAccountId);
  const { identity: renderedSignature, revision: pluginSignatureRevision } = usePluginSignature(orgSignature.identity, {
    locked: orgSignature.enforced,
  });

  const signatureIdentity = useMemo(() => withSignatureContent(renderedSignature), [renderedSignature]);

  // Hold the TipTap editor instance so we can swap the embedded signature
  // when the user switches identity in "above quote" mode without rebuilding
  // the whole body (which would lose user edits to the surrounding draft).
  const editorRef = useRef<Editor | null>(null);
  const [pluginEditor, setPluginEditor] = useState<Editor | null>(null);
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
  // One of the composer's own login is the same identity with and without that
  // login in its id, which another login coming or going changes.
  const signatureIdParts = signatureIdentity?.id ? stripCrossAccountIdentityPrefix(signatureIdentity.id) : null;
  const signatureIdentityId = signatureIdParts?.localAccountId === composerAccountIdRef.current ? signatureIdParts?.rawId : signatureIdentity?.id;
  const prevSignatureIdentityIdRef = useRef<string | null | undefined>(signatureIdentityId);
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
    // A login can load its identities before the editor mounts. Keep the
    // pending change until the editor reports that it can apply it.
    if (!plainTextMode && !editor) return;
    const identityChanged = prevSignatureIdentityIdRef.current !== signatureIdentityId;
    const separatorChanged = prevSignatureSeparatorRef.current !== signatureSeparatorEnabled;
    const pluginSignatureChanged = prevPluginSignatureRevisionRef.current !== pluginSignatureRevision;
    const contentChanged = prevSignatureContentRef.current !== signatureContent;
    const previousIdentity = prevSignatureIdentityRef.current;
    prevSignatureIdentityIdRef.current = signatureIdentityId;
    prevSignatureSeparatorRef.current = signatureSeparatorEnabled;
    prevPluginSignatureRevisionRef.current = pluginSignatureRevision;
    prevSignatureIdentityRef.current = signatureIdentity;
    prevSignatureContentRef.current = signatureContent;
    // A signature that loads while Send waits goes out with the message: the
    // checks start again on it, as after an edit (#2130).
    if (contentChanged && sendAttemptRef.current) sendAttemptRef.current.userEdits += 1;
    if (!identityChanged && !separatorChanged && !pluginSignatureChanged && !contentChanged) return;
    // A signature that arrives where there was none comes into the body like
    // a new identity's; one the user removed stays removed.
    const hadSignature = hasSignature(previousIdentity);
    const bringsSignature = identityChanged || (contentChanged && !hadSignature);
    // Replies/forwards only embed when configured for "above quote". Compose
    // always embeds (see buildInitialBody), so swap on identity change there too.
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
      const options = { separator: signatureSeparatorEnabled, quote: convertedQuote, atEnd: plainSignatureAtEndRef.current };
      if (mode === 'compose') {
        setBody((prev) => replacePlainTextSignature(prev, previousIdentity, signatureIdentity, options));
        // One where there was none goes at the end.
        if (plainSignatureAtEndRef.current === false && !hadSignature) setPlainSignatureAtEnd(true);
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
  }, [signatureIdentityId, signatureContent, signatureSeparatorEnabled, signaturePosition, mode, plainTextMode, pluginSignatureRevision, autoSignatureEnabled, pluginEditor]);

  // The send checks run first, so they don't open on top of the picked time
  // saying "Send anyway" when nothing is sent now (compose-p2-14).
  const openScheduleDialog = useCallback((anchorEl?: HTMLElement | null) => {
    const el = anchorEl ?? sendArrowButtonRef.current;
    if (el) sendArrowButtonRef.current = el;
    setScheduleAnchor(captureVisibleAnchorRect(el));
    closeSendMenu();
    checkThenScheduleRef.current();
  }, [closeSendMenu]);

  const openTemplatePicker = useCallback((anchorEl?: HTMLElement | null) => {
    const el = anchorEl ?? footerToolsRef.current?.querySelector<HTMLElement>('[data-testid="composer-templates-menu"]') ?? null;
    templateButtonRef.current = el;
    setTemplateAnchor(captureVisibleAnchorRect(el));
    setShowTemplatePicker(true);
  }, []);

  // The From the composer picks by itself (pickAutoFrom), until one is picked.
  useEffect(() => {
    if (initialData?.selectedIdentityId || identityPickedByUser || autoPickStoppedRef.current) return;
    // Keep following the composer's own pick while its inputs change (e.g. a
    // group mailbox confirmed after opening, #2699). A From someone else set -
    // the user, a plugin, a template - stays.
    if (selectedIdentityId && selectedIdentityId !== autoPickedIdentityRef.current) return;
    // The override state belongs to the automatic pick only while both agree;
    // a user toggle leaves them out of step and stops the pick here too.
    if (fromOverrideChosen !== autoFromOverrideRef.current) return;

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
        if (now.fromOverrideChosen && (!autoFromOverrideRef.current || autoPickStoppedRef.current)) return;
        autoPickStoppedRef.current = true;
        setSelectedIdentityId(picked);
        if (autoFromOverrideRef.current) {
          autoFromOverrideRef.current = false;
          setFromOverrideEnabled(false);
          setFromOverrideEmail('');
          setFromOverrideName('');
        }
      }).catch(() => {});
    };
    const apply = (id: string | null) => {
      autoPickedIdentityRef.current = id;
      setSelectedIdentityId(id);
    };
    const settle = (id: string) => {
      apply(id);
      askPlugins(id);
    };
    const clearAutoOverride = () => {
      if (!autoFromOverrideRef.current) return;
      autoFromOverrideRef.current = false;
      setFromOverrideEnabled(false);
      setFromOverrideEmail('');
      setFromOverrideName('');
    };

    const loginEmailOf = (accountId: string | null | undefined) => accountId
      ? useAccountStore.getState().getAccountById(accountId)?.email
      : undefined;
    const pick = pickAutoFrom({
      mode,
      composeIdentities: identities.filter(offeredForNewMail),
      sourceIdentities: sourceAccountIdentities,
      composeFromAccountEmail: startedFromEmail,
      composerLoginEmail: loginEmailOf(activeAccountId),
      sourceLoginEmail: sourceAccountId && sourceAccountId !== activeAccountId ? loginEmailOf(sourceAccountId) : undefined,
      fromOtherAccount: Boolean(sourceAccountId) && sourceAccountId !== activeAccountId,
      original: { from: replyTo?.from, to: replyTo?.to, cc: replyTo?.cc, bcc: replyTo?.bcc, deliveredTo: replyTo?.deliveredTo },
      autoSelectReplyIdentity,
      matchMode: customFromEnabled ? replyIdentityMatch : 'exact',
      selfSentEmails,
      sharedMailboxEmail,
    });
    if (pick.kind === 'none') return;
    if (pick.kind === 'compose') {
      clearAutoOverride();
      apply(pick.identityId);
      return;
    }
    if (pick.kind === 'identity') {
      if (pick.override) {
        if (!fromOverrideEnabled) {
          autoFromOverrideRef.current = true;
          setFromOverrideEnabled(true);
          setFromOverrideEmail(pick.override.email);
          if (pick.override.name) setFromOverrideName(pick.override.name);
        } else if (autoFromOverrideRef.current) {
          setFromOverrideEmail(pick.override.email);
          setFromOverrideName(pick.override.name ?? '');
        }
      } else {
        clearAutoOverride();
      }
      settle(pick.identityId);
      return;
    }

    // The active account's default identity.
    clearAutoOverride();
    apply(null);
    askPlugins(null);
  }, [
    autoSelectReplyIdentity,
    replyIdentityMatch,
    customFromEnabled,
    startedFromEmail,
    sharedMailboxEmail,
    selfSentEmails,
    fromOverrideChosen,
    fromOverrideEnabled,
    identities,
    offeredForNewMail,
    sourceAccountIdentities,
    sourceAccountId,
    activeAccountId,
    identityPickedByUser,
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
  // `buildInitialBody` rewrites `<img src="cid:xxx">` to placeholder src +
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
      const names = new Map(inlineAtts.map((att) => [att.cid, att.name || ""]));
      setBody((prev) => replaceInlineImagePlaceholders(prev, updates, names));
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
      setRecipients: Dispatch<SetStateAction<Recipient[]>>
    ) => {
      const hasUnenriched = recipients.some((r) => !r.extra?.enriched);
      if (!hasUnenriched) return;

        const newChips = await emailHooks.onRecipientChipsChange.transform(recipients);
        const fullyEnriched = newChips.map((chip) => ({
          ...chip,
          extra: { ...chip.extra, enriched: true },
        }));
        // Only onto the list it was asked for: a chip added or removed while
        // plugins answered starts its own round, and this answer would bring
        // a removed chip back or drop the added one.
        setRecipients((now) => (now === recipients ? fullyEnriched : now));
    };


    useEffect(() => { processEnrichment(to, setTo); }, [to]);
    useEffect(() => { processEnrichment(cc, setCc); }, [cc]);
    useEffect(() => { processEnrichment(bcc, setBcc); }, [bcc]);

  // The signature send will append, as the preview below the editor shows it.
  const signatureKind = signatureHtmlSource(signatureIdentity)?.kind;
  const composerSignatureHtml = signatureKind === 'html'
    ? `<div>${sanitizeSignatureHtmlForDisplay(signatureIdentity!.htmlSignature!)}</div>`
    : signatureKind === 'text'
      ? `<div>${textToHtmlLines(getPlainTextSignature(signatureIdentity))}</div>`
      : '';

  // Whether the body the user is editing already carries the signature, so the
  // send and draft-save paths must not append a second copy.
  //
  // Two ways it can be in there: the body was *built* with it embedded (compose
  // mode, above-quote replies - see buildInitialBody), or the body itself carries
  // it. The latter is what a re-opened draft looks like: drafts are always
  // re-opened in `compose` mode, so mode alone says nothing about whether this
  // particular body has a signature (#823).
  // A plain-text reply can carry it above the quote too, where Signature in
  // the bar puts it with the signature set to go there.
  const quoteHeaderLine = getQuoteHeaderLine();
  const bodyCarriesSignature = useMemo(
    () => plainTextMode
      ? plainComposeBodyHasSignature(body, signatureIdentity, quoteHeaderLine, convertedQuote, { atEnd: plainSignatureAtEnd, forwardedSeparator: tQuote('forwarded_separator') })
      : containsEmbeddedSignature(body),
    // Keyed on the signature fields rather than the identity object so an
    // unrelated identity edit doesn't recompute the (sanitizing) plain-text path.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [body, plainTextMode, signatureIdentity?.htmlSignature, signatureIdentity?.textSignature, quoteHeaderLine, convertedQuote, plainSignatureAtEnd],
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
    !!signatureKind
    && !bodyCarriesSignature
    && (signatureAlreadyInBody || !autoSignatureEnabled);
  const insertSignature = () => {
    pickedRef.current = true;
    if (plainTextMode) {
      const where = { position: signaturePosition, quoteHeader: quoteHeaderLine, quote: convertedQuote };
      const next = insertPlainTextSignature(body, signatureIdentity, {
        ...where,
        separator: signatureSeparatorEnabled,
        atEnd: plainSignatureAtEnd,
        forwardedSeparator: tQuote('forwarded_separator'),
      });
      if (next === body) return;
      if (plainSignatureGoesAtEnd(body, where)) setPlainSignatureAtEnd(true);
      setBody(next);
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
  // The recipient picker: the user's contacts, and the server's directory.
  const hasContacts = useContactStore((s) => (s.contacts?.length ?? 0) > 0);
  const tSend = useTranslations('compose_send');
  const addToTrustedSendersBook = useContactStore((s) => s.addToTrustedSendersBook);
  const collectSentRecipients = useContactStore((s) => s.collectSentRecipients);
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

  // Keep a ref to current state for the unmount save
  const stateRef = useRef({ to: toStr, cc: ccStr, bcc: bccStr, subject, body, showCc, showBcc, selectedIdentityId, subAddressTag, fromOverrideEnabled, fromOverrideEmail, fromOverrideName, plainTextMode });
  stateRef.current = { to: toStr, cc: ccStr, bcc: bccStr, subject, body, showCc, showBcc, selectedIdentityId, subAddressTag, fromOverrideEnabled, fromOverrideEmail, fromOverrideName, plainTextMode };

  // An empty snapshot: what the unmount save finds once the message was sent,
  // discarded or saved and closed.
  const clearStateSnapshot = () => {
    stateRef.current = { to: '', cc: '', bcc: '', subject: '', body: '', showCc: false, showBcc: false, selectedIdentityId: null, subAddressTag: '', fromOverrideEnabled: false, fromOverrideEmail: '', fromOverrideName: '', plainTextMode };
  };

  // Track initial values for dirty detection (captured once on first render)
  const initialValuesRef = useRef({ to: toStr, cc: ccStr, bcc: bccStr, subject, body, attachmentCount: attachments.length });
  // Bumped on every edit and compared with the edit the last successful save
  // covered. Closing a message autosave already stored asked about "unsaved
  // changes" that were not there.
  // Stashed edits handed back by the host start out unsaved.
  const changeVersionRef = useRef(initialData?.unsaved ? 1 : 0);
  const savedVersionRef = useRef(0);
  // An autosave can cover a pending file's name before there is a blob
  // to save. Count completion too, without counting progress or new part
  // blob ids returned by the draft replacement.
  const uploadedCount = attachments.filter(att => att.blobId && !att.uploading).length;
  const firstChangeRunRef = useRef(true);
  useEffect(() => {
    if (firstChangeRunRef.current) {
      firstChangeRunRef.current = false;
      return;
    }
    changeVersionRef.current += 1;
  }, [toStr, ccStr, bccStr, subject, body, attachments.length, uploadedCount, selectedTagIds]);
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
  // Automatic From selection when opening a reply is not a user edit.
  // Remember an explicit choice even if the user later switches back to
  // the opening identity after saving with another one.
  const senderEditedRef = useRef(false);
  // The sender as the user found it, taken at their first change of it.
  // Picking it again before anything was saved leaves nothing to save.
  const senderKey = JSON.stringify([
    currentIdentity?.id ?? null, fromOverrideEnabled,
    fromOverrideEnabled ? fromOverrideEmail : '', fromOverrideEnabled ? fromOverrideName : '', subAddressTag,
  ]);
  const senderKeyRef = useRef(senderKey);
  senderKeyRef.current = senderKey;
  const openingSenderRef = useRef<string | null>(null);
  const markSenderEdited = useCallback(() => {
    if (!senderEditedRef.current) openingSenderRef.current = senderKeyRef.current;
    senderEditedRef.current = true;
    changeVersionRef.current += 1;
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
  if ((senderEditedRef.current && senderKey !== openingSenderRef.current) || attachmentRenamedRef.current) isDirtyRef.current = true;
  // After a replacement starts, even the opening values can be a new edit.
  // Compare with the last saved content in saveDraftOnce from then on.
  if (draftVersion.lastSavedDataRef.current || draftVersion.inflightSaveRef.current) isDirtyRef.current = true;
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
      || classification.choice !== initialLabelChoiceRef.current || selectedTagIds !== initialTagsRef.current) {
      markEdited();
    }
  }, [toStr, ccStr, bccStr, subject, attachments.length, priority, classification.choice, selectedTagIds, markEdited]);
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

  // Set by the explicit close paths (clean close, save-and-close, discard) so
  // the unmount auto-save below doesn't fire and stash a stale pendingDraft
  // on the parent (#329 D). Without this, "Reply → Discard → New mail" would
  // open the next composer with the discarded reply's mode/replyTo.
  const explicitCloseRef = useRef(false);
  // A choice can belong to the message without making it worth saving
  // (delivery options), or before its contents arrive (a picked file).
  const pickedRef = useRef(false);
  // A host can hand an empty snapshot back to us. Other unedited messages
  // (for example a file shared from the desktop) still have an owner.
  const startedEmpty = useRef(mode === 'compose' && (!initialData || initialData.emptyComposer)
    && !prefill && !initialDraftText && !initialFiles?.length);
  const stillEmpty = () => startedEmpty.current && uneditedRef.current && !pickedRef.current
    && priority === initialPriorityRef.current && classification.choice === initialLabelChoiceRef.current
    && !toStr && !ccStr && !bccStr && !subject && !attachmentsRef.current.length && !draftIdRef.current;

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
  // "Draft saved" from closing while a plugin sends: wrong once it has sent.
  const keptDraftToastRef = useRef<string | null>(null);
  useEffect(() => {
    composerMounted(effectiveSessionKey, {
      mode: composerContextMode(mode),
      ...(sourceEmailId && mode !== 'compose' ? { inReplyToId: sourceEmailId } : {}),
      ...(replyTo?.subject && mode !== 'compose' ? { originalSubject: replyTo.subject } : {}),
    });
    const finalState = () => ({
      draftId: draftIdRef.current ?? lastDraftIdRef.current,
      sent: sentRef.current,
    });
    return () => composerUnmounted(effectiveSessionKey, finalState);
  // The session is fixed for the life of this mount.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [effectiveSessionKey]);

  const closedRef = useRef(false);

  // The composer as a host needs it to bring it back: after a remount, in
  // another window. Read through refs, so a handler set up once stays current.
  const snapshotStateRef = useRef<() => ComposerDraftData>(() => { throw new Error('Not mounted'); });
  snapshotStateRef.current = () => ({
    ...stateRef.current,
    attachments: draftAttachmentRefs(attachmentsRef.current),
    // A replacement may have finished before React rendered its new id.
    draftId: draftIdRef.current,
    draftAccountId: draftAccountIdRef.current,
    ...(draftBlobIdRef.current ? { draftBlobId: draftBlobIdRef.current } : {}),
    draftLocalAccountId: draftLocalAccountIdRef.current,
    composerLogin: composerAccountIdRef.current ?? undefined,
    mode,
    replyTo,
    priority: priorityRef.current,
    classification: classificationRef.current.draftChoice,
    tags: selectedTagIds,
    ...(stateRef.current.plainTextMode && plainSignatureAtEnd !== undefined ? { signatureAtEnd: plainSignatureAtEnd } : {}),
    // Edits the last save didn't cover; a minimised composer with
    // none needs no save before an automatic sign-out.
    unsaved: !uneditedRef.current && (changeVersionRef.current !== savedVersionRef.current || saveFailedRef.current),
    ...(uneditedRef.current ? { unedited: true } : {}),
    ...(stillEmpty() ? { emptyComposer: true } : {}),
    requestReadReceipt,
    requestDsn,
    requireTls: requireTlsChoice,
    ...(fileInMailboxId ? { fileInMailboxId } : {}),
    // A re-opened reply draft has no original to work the thread out from:
    // its In-Reply-To and References travel with it.
    ...(mode === 'compose' && replyThreadingHeaders?.inReplyTo?.length
      ? { inReplyTo: replyThreadingHeaders.inReplyTo, references: replyThreadingHeaders.references }
      : {}),
    ...(mode === 'compose' && initialData?.answers ? { answers: initialData.answers } : {}),
  });

  useEffect(() => {
    onSubjectChange?.(subject);
  }, [onSubjectChange, subject]);

  const draftSession = useDraftSession(draftVersion, {
    effectiveSessionKey, ownWindow, onSaveState, hostGone, onOpenDraft, initialData, explicitCloseRef, hasEditsRef,
    uneditedRef, sentRef, closedRef, isDirtyRef, snapshotStateRef, changeVersionRef, savedVersionRef, attachmentsRef,
    onClose, login: composerAccountIdRef.current,
  });
  const { ownWindowRef } = draftSession;

  // The header's close goes to its start when the window's own close is at its end.
  const [composerHeader, setComposerHeader] = useState<HTMLDivElement | null>(null);
  const closeBesideControls = useCloseBesideControls(composerHeader);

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

  // The From a save or a send writes. A From override the user typed becomes
  // the header From (and the MIME builder's From in the S/MIME path) and is
  // asked for as the SMTP envelope MAIL FROM too, so the Return-Path doesn't
  // reveal the identity's address (#1009); a server that only accepts the
  // identity's own address there gets that instead, and the From row says so
  // before sending. Else the identity's address, with its sub-address tag.
  const overrideActive = fromOverrideEnabled && fromOverrideEmail.trim().length > 0;
  const sender: { fromEmail?: string; fromName?: string; envelopeMailFrom?: string } = overrideActive
    ? { fromEmail: fromOverrideEmail.trim(), fromName: fromOverrideName.trim() || undefined, envelopeMailFrom: fromOverrideEmail.trim() }
    : {
        fromEmail: currentIdentity?.email
          ? subAddressTag
            ? generateSubAddress(currentIdentity.email, subAddressTag, subAddressDelimiter)
            : currentIdentity.email
          : undefined,
        fromName: currentIdentity?.name || undefined,
      };
  // The shared account that From would go out from, resolved as sendEmail
  // does. Suggestions then also offer the people that shared mailbox has
  // written to; undefined for the user's own account.
  const sendFromEmail = sender.fromEmail;
  const toInputRef = useRef<HTMLInputElement>(null);
  const ccInputRef = useRef<HTMLInputElement>(null);
  const bccInputRef = useRef<HTMLInputElement>(null);
  const subjectInputRef = useRef<HTMLInputElement>(null);
  // The hint under the fields corrects a recipient at a misspelt provider domain (gmial.com).
  // A plugin's colour or icon was for the misspelt address: plugins see the corrected one afresh.
  // The hint goes away with the click, so the focus goes to the field the address is in.
  const fixRecipientAddress = useCallback((address: string, fixed: string) => {
    const holds = (list: Recipient[]) => list.some((r) => !r.group && r.email === address);
    const field = holds(to) ? toInputRef : holds(cc) ? ccInputRef : holds(bcc) ? bccInputRef : toInputRef;
    const fix = (list: Recipient[]) => list.map((r) => (!r.group && r.email === address ? { ...r, email: fixed, extra: undefined } : r));
    setTo(fix);
    setCc(fix);
    setBcc(fix);
    field.current?.focus();
  }, [to, cc, bcc]);
  const bodyRef = useRef<HTMLTextAreaElement>(null);
  const editorContainerRef = useRef<HTMLDivElement>(null);
  const composerMainRef = useRef<HTMLDivElement>(null);
  const composerFieldsRef = useRef<HTMLDivElement>(null);
  // The tools row's tools, measured for whether their words fit (composer-bar-labels.ts).
  const footerToolsRef = useRef<HTMLDivElement>(null);
  const barLabelsFit = useBarLabelsFit(footerToolsRef, !dockCompact && !mvWindow);

  // Suggestions under To, Cc and Bcc while the user types.
  const autocomplete = useRecipientAutocomplete({
    client: composerClient,
    sendFromEmail,
    fields: {
      to: { setChips: setTo, setInput: setToInput, inputRef: toInputRef },
      cc: { setChips: setCc, setInput: setCcInput, inputRef: ccInputRef },
      bcc: { setChips: setBcc, setInput: setBccInput, inputRef: bccInputRef },
    },
  });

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
    const quoteHeader = mode !== "compose" && signaturePosition === "above_quote" ? quoteHeaderLine : undefined;
    const separator = signatureSeparatorEnabled;
    if (plainTextMode) {
      setBody((prev) => plainComposeBodyToHtml(prev, signatureIdentity, { separator, quoteHeader, quote: convertedQuote, forward: mode === 'forward' }));
      setConvertedQuote(undefined);
      setPlainTextMode(false);
      return;
    }
    // serializeEditorContent (not the React `body` mirror) so a QuotedHtml
    // island's verbatim body is what gets converted. The editor unmounts with
    // the switch - drop the ref so nothing talks to a destroyed instance.
    const editor = editorRef.current;
    const html = editor && !editor.isDestroyed ? serializeEditorContent(editor) : body;
    editorRef.current = null;
    const options = { separator, imageAlt: imageAltText };
    const { text, quote } = quoteHeader !== undefined
      ? htmlReplyToPlainText(html, signatureIdentity, options)
      : { text: htmlComposeBodyToPlainText(html, signatureIdentity, options), quote: undefined };
    // The signature's marked range comes back at the end of a message, and
    // above the quote of a reply that has one there.
    setPlainSignatureAtEnd(quoteHeader !== undefined
      ? (quote ? false : undefined)
      : containsEmbeddedSignature(html));
    setConvertedQuote(quote);
    setBody(text);
    setPlainTextMode(true);
    // Keyed on the signature fields, not the identity object (see the
    // signature effects above for the same rationale).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [plainTextMode, body, signatureIdentity?.htmlSignature, signatureIdentity?.textSignature, signatureSeparatorEnabled, imageAltText, mode, signaturePosition, quoteHeaderLine, convertedQuote]);

  // Move a chip from one recipient field to another. `toIndex`, when given,
  // inserts at that position in the destination (drag-and-drop reordering,
  // #593); omitted, it appends (e.g. dropping onto a hidden Cc/Bcc button).
  const handleMoveChip = useCallback((recipient: Recipient, fromField: 'to' | 'cc' | 'bcc' | null, toField: 'to' | 'cc' | 'bcc', toIndex?: number) => {
    if (fromField === toField) return;
    const setters = { to: setTo, cc: setCc, bcc: setBcc };
    const groupKey = (r: Recipient) => r.group ? r.group.members.map(m => m.email.toLowerCase()).join(',') : '';
    const sameRecipient = (a: Recipient, b: Recipient) =>
      a.email === b.email && (a.name ?? '') === (b.name ?? '') && groupKey(a) === groupKey(b);
    if (fromField) setters[fromField](prev => {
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

  const handleImageUpload = useCallback(async (
    file: File,
  ): Promise<{ src: string; cid: string } | null> => {
    if (!client) return null;
    pickedRef.current = true;
    // Into the account the message is written from, or nowhere.
    const uploadClient = composerClientRef.current;
    if (!uploadClient) {
      toast.error(t('upload_failed', { filename: file.name }), { message: tNotifications('not_connected') });
      return null;
    }
    try {
      const [{ blobId }, dataUrl] = await Promise.all([uploadClient.uploadBlob(file), blobToDataUri(file)]);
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

  // Text into the plain-text body at the caret, over the selection, with the
  // caret just past it once React has rendered the new body.
  const insertIntoTextarea = (textarea: HTMLTextAreaElement, value: string) => {
    const start = textarea.selectionStart ?? textarea.value.length;
    const end = textarea.selectionEnd ?? start;
    pickedRef.current = true;
    setBody((prev) => prev.slice(0, start) + value + prev.slice(end));
    requestAnimationFrame(() => {
      const caret = start + value.length;
      textarea.focus();
      textarea.setSelectionRange(caret, caret);
    });
  };

  const handleTemplateSelect = useCallback(async (template: EmailTemplate, filledValues: Record<string, string>) => {
    pickedRef.current = true;
    const { subject: filledSubject, body: bodyContent } = await templateContent(template, filledValues, {
      plainTextMode,
      uploadImage: handleImageUpload,
    });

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
          insertIntoTextarea(textarea, bodyContent);
        } else {
          // The field holds the text as it is now; the template was being filled in meanwhile.
          const signed = plainSignatureAtEndRef.current !== false && plainTextBodyHasSignature(textarea?.value ?? '', signatureIdentity);
          setBody(signed
            ? appendPlainTextSignature(bodyContent, signatureIdentity, { separator: signatureSeparatorEnabled })
            : bodyContent);
          setPlainSignatureAtEnd(signed);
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
          insertIntoTextarea(textarea, bodyContent);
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
      markSenderEdited();
      setSelectedIdentityId(template.identityId);
    } else if (template.sender?.email) {
      // A shared template names an address, not an identity id: resolve it
      // against this member's own identities.
      const senderId = findComposeIdentityId(identities, template.sender.email);
      if (senderId) {
        markSenderEdited();
        setSelectedIdentityId(senderId);
      }
    }

    setShowTemplatePicker(false);
    notifyTemplateApplied(template);
  }, [mode, plainTextMode, signatureIdentity, signatureSeparatorEnabled, handleImageUpload, markSenderEdited, identities]);

  const ownsKeyboard = useOwnsKeyboard();
  useEffect(() => {
    if (!ownsKeyboard) return;
    const handleTemplateKey = (e: KeyboardEvent) => {
      // composedPath-based check so editing inside the QuotedHtml shadow
      // island doesn't trigger the picker (#654).
      if (isEditableEventTarget(e)) return;
      if (!templatesEnabled) return;
      if (isSingleKeyShortcutOff(e)) return;
      if (e.key === 't' && !e.ctrlKey && !e.metaKey && !e.altKey) {
        e.preventDefault();
        openTemplatePicker();
      }
    };
    window.addEventListener('keydown', handleTemplateKey);
    return () => window.removeEventListener('keydown', handleTemplateKey);
  }, [ownsKeyboard, templatesEnabled, openTemplatePicker]);

  // Set by the plugin bridge below.
  const addFileLinksRef = useRef<(block: FileBlock) => boolean>(() => false);
  // Tells a waiting Send that a plugin left a file out (SendAttempt.fileLeftOut).
  const noteFileLeftOutRef = useRef<() => void>(() => {});
  const addFiles = useCallback(async (files: File[], opts?: { handedIn?: boolean }) => {
    if (!client || files.length === 0) return;
    // Files go to the account the message is written from. While its login
    // is not connected they go nowhere: another login's server is another one.
    if (!composerClientRef.current) {
      toast.error(tNotifications('not_connected'));
      return;
    }

    if (!opts?.handedIn) pickedRef.current = true;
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

    // What the server would refuse after the upload (maxSizeUpload per blob,
    // maxSizeAttachmentsPerEmail per message) is refused here instead of
    // failing late, unless a plugin puts it somewhere else (Nextcloud).
    const uploadClient = composerClientRef.current;
    const uploadLogin = composerLoginRef.current ?? null;
    const maxUpload = uploadClient.getMaxSizeUpload?.() ?? 0;
    const maxTotal = uploadClient.getMaxSizeAttachmentsPerEmail?.() ?? 0;
    const tooLarge = new Map<File, 'file' | 'total'>();
    for (const file of files) if (maxUpload > 0 && file.size > maxUpload) tooLarge.set(file, 'file');
    const mailable = files.filter(file => !tooLarge.has(file));
    const fitting = new Set(fitWithinTotal(mailable, attachmentsRef.current, maxTotal));
    for (const file of mailable) if (!fitting.has(file)) tooLarge.set(file, 'total');
    const refuse = (refused: File[]) => {
      const oversized = refused.find(file => tooLarge.get(file) === 'file');
      if (oversized) toast.error(t('attachment_too_large', { name: oversized.name, max: formatFileSize(maxUpload) }));
      if (refused.some(file => tooLarge.get(file) === 'total')) {
        toast.error(t('attachments_total_too_large', { max: formatFileSize(maxTotal) }));
      }
    };
    if (tooLarge.size > 0 && !(emailHooks.onBeforeBlobUpload.size > 0)) {
      refuse([...tooLarge.keys()]);
      files = files.filter(file => !tooLarge.has(file));
    }
    if (files.length === 0) return;
    const batch = {
      id: generateUUID(),
      files: files.map(file => ({ name: file.name, size: file.size, tooLarge: tooLarge.get(file) ?? null })),
    };
    const unclaimed: File[] = [];
    // A change of account closes a plugin's dialog, which plugins take as "leave the file out",
    // for all files of the batch. The user didn't say so: the file stays, marked as failed,
    // and a waiting Send stops.
    const closedBefore = dialogsClosedByAccount();
    const keepIfUnanswered = () => {
      if (dialogsClosedByAccount() !== closedBefore) throw new Error('The question about the file was closed by a change of account');
    };

    const newAttachments: ComposerAttachment[] = files.map(file => {
      const controller = new AbortController();
      return {
        key: generateUUID(),
        file,
        name: file.name,
        type: file.type || 'application/octet-stream',
        size: file.size,
        uploading: true,
        abortController: controller,
        ...(tooLarge.has(file) ? { tooLarge: tooLarge.get(file) } : {}),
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
        // A copy for plugins to work on. WebKit keeps no files in a private
        // window: the file then goes up as it is, but never past a plugin.
        const overLimit = tooLarge.get(file) ?? null;
        if (overLimit) fileStorage.holdFile(fileId, file);
        const staged = overLimit !== null || await fileStorage.saveFile(fileId, file).then(() => true, (error: unknown) => {
          if (emailHooks.onBeforeBlobUpload.size > 0) throw error;
          debug.warn('email', 'Could not keep a copy of the file for plugins:', error);
          return false;
        });

        // Byte progress for the chip, from whichever transport moves the
        // bytes: the JMAP client below reports directly, a plugin offloading
        // via `api.http.post` (it echoes `fileId` as `progressFileId`, see
        // doHttpPost) or `api.upfiles.progress` reports through the
        // staged-file-id registry. False once the user removed the file.
        let shownPercent = -1;
        const reportProgress = (loaded: number, total: number): boolean => {
          if (controller?.signal.aborted) return false;
          const pct = total > 0 ? Math.min(100, Math.floor((loaded / total) * 100)) : shownPercent;
          if (pct === shownPercent) return true;
          shownPercent = pct;
          setAttachments(prev =>
            prev.map(att => (att.file === file ? { ...att, progress: pct } : att))
          );
          return true;
        };
        const stopProgress = onUploadProgress(fileId, reportProgress);

        try {
          // The user just attached this file: a plugin that asks about it
          // (Nextcloud's offer for a large file) may open its dialog, which
          // covers the whole screen on a phone. Not for files handed in.
          if (staged && !opts?.handedIn) for (const id of emailHooks.onBeforeBlobUpload.pluginIds?.() ?? []) noteUserAction(id);
          const context: BlobUploadContext = {
            name: file.name,
            type: file.type || 'application/octet-stream',
            size: file.size,
            tooLarge: overLimit,
            limit: overLimit === 'file' ? maxUpload : overLimit === 'total' ? maxTotal : 0,
            accountId: uploadLogin,
            batch,
          };
          const transformed = staged ? await emailHooks.onBeforeBlobUpload.transform<unknown>(fileId, context) : fileId;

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
            if (!transformed.links?.length && !transformed.html.trim() && !transformed.text.trim()) keepIfUnanswered();
            // Before the chip goes: a Send waiting for it takes the message
            // as it is then.
            if (transformed.links && !addFileLinksRef.current(readFileBlock(transformed.links, transformed.service, 'onBeforeBlobUpload'))) {
              throw new Error('The composer took no link');
            }
            setAttachments(prev => prev.filter(att => att.file !== file));
            if (!transformed.links?.length && !transformed.html.trim() && !transformed.text.trim()) noteFileLeftOutRef.current();
            if (transformed.links) continue;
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

          // No plugin took it, and the mail server won't.
          if (overLimit) {
            if (controller?.signal.aborted) continue;
            keepIfUnanswered();
            setAttachments(prev => prev.filter(att => att.file !== file));
            unclaimed.push(file);
            noteFileLeftOutRef.current();
            continue;
          }

          const newFileId = typeof transformed === 'string' ? transformed : fileId;

          const newFile = staged ? await fileStorage.getFile(newFileId) || file : file;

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
            if (staged) await fileStorage.deleteFile(newFileId).catch(() => {});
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
          if (overLimit) await fileStorage.deleteFile(fileId);
        }
      } catch (error) {
        if (controller?.signal.aborted) continue;
        debug.error(`Failed to upload ${file.name}:`, error);
        // The error toast reads itself out (components/ui/toast.tsx).
        // Too many uploads says so, with when to try again; so does a disk
        // too full for the copy kept for plugins.
        const reason = uploadRateLimitText(error)
          ?? ((error as { name?: unknown } | null)?.name === 'QuotaExceededError' ? tDeviceStorage('storage_full_title') : null);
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
    refuse(unclaimed);
  }, [client, t, tNotifications, tDeviceStorage, uploadRateLimitText]);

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
    pickedRef.current = true;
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
    pickedRef.current = true;
    const ok = await emailHooks.onBeforeAttachmentUpload.intercept({
      name: upload.name, type: upload.type, size: upload.size,
    });
    if (!ok) return false;
    const maxTotal = composerClient?.getMaxSizeAttachmentsPerEmail?.() ?? 0;
    if (fitWithinTotal([upload], attachmentsRef.current, maxTotal).length === 0) {
      toast.error(t('attachments_total_too_large', { max: formatFileSize(maxTotal) }));
      return false;
    }
    const added: ComposerAttachment = {
      ...upload,
      key: generateUUID(),
      ...(sourceAccountId ? { sourceAccountId } : {}),
      ...(sourceJmapAccountId ? { sourceJmapAccountId } : {}),
    };
    setAttachments(prev => [...prev, added]);
    return true;
  }, [composerClient, t]);

  const handleDrop = useCallback((e: React.DragEvent) => {
    if (isShellDrag(e)) return;
    e.preventDefault();
    e.stopPropagation();
    clearDragState();
    // The login the attachment is read through; none for a drag from outside this app.
    const owner = dragOwner(e.dataTransfer);
    const attachment = owner === null ? null : attachmentDragPayloadFromDataTransfer(e.dataTransfer);
    if (attachment) {
      void handlePluginAttachmentAdd(
        { blobId: attachment.blobId, name: attachment.name, type: attachment.type, size: attachment.size },
        attachment.sourceAccountId ?? (owner !== composerAccountId ? owner || undefined : undefined),
        attachment.sourceJmapAccountId,
      );
      return;
    }
    if (e.dataTransfer.files?.length) {
      addFiles(Array.from(e.dataTransfer.files));
    }
  }, [addFiles, clearDragState, composerAccountId, handlePluginAttachmentAdd, isShellDrag]);
  // Stable props, so a re-render of the composer doesn't post them to the
  // plugin's iframe again.
  const pluginToolbarOffers = usePluginSlotOffers('composer-toolbar');
  // The plugin side panels fold when the composer gets too narrow for them.
  const [composerRootEl, setComposerRootEl] = useState<HTMLDivElement | null>(null);
  // The plugin buttons of the header, the tools row and the format row that
  // didn't fit are listed at the end of the Options menu.
  const composerRootRef = useMemo(() => ({ current: composerRootEl as HTMLElement | null }), [composerRootEl]);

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
    () => composerRootEl,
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
  const scheduleAccountId = autocomplete.sendingAccountId;
  const canScheduleSend = !!composerClient?.hasDelayedSend(scheduleAccountId);
  // With nothing but "Schedule send" in Send's menu, the arrow opens the
  // schedule dialog itself: a menu with one item was one click too many.
  const sendArrowSchedules = !hasSendMenuActions && canScheduleSend;
  const handleSendArrow = (e: React.MouseEvent<HTMLElement>) => {
    sendArrowButtonRef.current = e.currentTarget;
    if (sendArrowSchedules) {
      if (showScheduleDialog) {
        setShowScheduleDialog(false);
        return;
      }
      openScheduleDialog(e.currentTarget);
    } else {
      toggleSendMenu(e);
    }
  };
  const hasAttachMenuActions = usePluginActions('composer-attach-menu').length > 0;
  // Ticked plugin options count in the Options button's badge like the app's own.
  const pluginOptionsOn = usePluginActions('composer-options-menu', { composerId: pluginComposerId }).filter((a) => a.checked).length;

  // Files from the Files app are already blobs on the server, so they are
  // attached by blobId with no download or upload (#1179). Stalwart resolves a
  // FileNode's blob in Email/set for its owner and for anyone it is shared
  // with. The same checks as for a local file still apply.
  const handleFilesPicked = useCallback(async (nodes: FileNode[]) => {
    const picker = filesPicker;
    setFilesPicker(null);
    if (!picker) return;

    pickedRef.current = true;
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
    const fitting = fitWithinTotal(picked, attachmentsRef.current, maxTotal);
    if (fitting.length < picked.length) {
      toast.error(t('attachments_total_too_large', { max: formatFileSize(maxTotal) }));
    }
    picked = fitting;
    if (picked.length === 0) return;

    setAttachments(prev => [
      ...prev,
      ...picked.map((node): ComposerAttachment => ({
        key: generateUUID(),
        name: node.name,
        type: node.type || 'application/octet-stream',
        size: node.size,
        blobId: node.blobId!,
        sourceAccountId: picker.accountId,
      })),
    ]);
  }, [filesPicker, t]);

  const attachmentActions = useComposerAttachmentActions(
    attachments, composerClient, composerEdits, removeAttachment, renameAttachment,
  );

  // Auto-save draft functionality
  const draftRecipients = () => ({
    toAddresses: expandRecipients(withInput(to, toInput)).map(r => formatRecipient(r.name, r.email)),
    ccAddresses: expandRecipients(withInput(cc, ccInput)).map(r => formatRecipient(r.name, r.email)),
    bccAddresses: expandRecipients(withInput(bcc, bccInput)).map(r => formatRecipient(r.name, r.email)),
  });

  const draftHasContent = (toAddresses: string[]) =>
    !!toAddresses.length || !!subject || !!(plainTextMode ? body.trim() : htmlToPlainText(body).trim());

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
  // A plugin sending the message itself (S/MIME, PGP) has it, often
  // behind a prompt of its own: it sends what it was handed, so the message
  // takes no edits until it is done (#2130).
  const [sendLocked, setSendLocked] = useState(false);
  const sendLockedRef = useRef(false);
  const lockedFocusRef = useRef<HTMLElement | null>(null);
  const lockForTakeover = useCallback((running: boolean) => {
    if (sendLockedRef.current === running) return;
    sendLockedRef.current = running;
    if (running) {
      lockedFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    }
    setSendLocked(running);
  }, []);
  useEffect(() => {
    if (sendLocked) return;
    // Back where the user was, unless the prompt left the focus elsewhere.
    const previous = lockedFocusRef.current;
    lockedFocusRef.current = null;
    const active = document.activeElement;
    if (previous?.isConnected && (!active || active === document.body)) previous.focus({ preventScroll: true });
  }, [sendLocked]);
  const { pluginInsertText, pluginSelectedText, pluginEditOptsRef, addFileLinks, plainFileLinksRef } = useComposerPluginBridge({
    mode, initialData, composerClient, composerAccountId, signatureIdentity, pluginComposerId,
    setPluginComposerId, plainTextModeRef, bodyRef, editorRef, subjectInputRef, attachmentsRef,
    draftSnapshotRef, insertIntoTextarea, handlePluginAttachmentAdd, setSubject, lockedRef: sendLockedRef,
    setBody: change => { pickedRef.current = true; setBody(change); },
  });
  addFileLinksRef.current = addFileLinks;

  // The selected text of the message, for the plugin frames around it and
  // the panels beside it (an assistant works on what the user highlights).
  // Read from the editor's own selection state, which stays put while the
  // user clicks into a panel, and sent only when it changed, a moment after
  // the last change: a prop object per caret move would flood the frames.
  const wantsPluginSelection = wantsPluginDraft;
  const [pluginSelection, setPluginSelection] = useState<{ text: string; empty: boolean }>(EMPTY_SELECTION);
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

  const notifyDraftChange = useCallback(() => emailHooks.onDraftChange.emit(draftSnapshotRef.current()), []);
  const { saveDraft, flushDraftBeforeSend } = useDraftSaving(draftVersion, draftSession, {
    client: client ? composerClient : null,
    sender, draftRecipients, draftHasContent, login: loginFor(currentIdentityParts.localAccountId),
    currentIdentityRawId, selectedIdentityId, subAddressTag, subject, body, plainTextMode,
    signature: !signatureAlreadyInBody && autoSignatureEnabled ? signatureIdentity : null,
    signatureAtEnd: plainSignatureAtEnd,
    signatureSeparatorEnabled, imageAltText, priority, selectedTagIds, replyThreadingHeaders,
    classification: classification.draftChoice,
    attachments, attachmentsRef, setAttachments, rehomeForeignBlobs, removeDraftVersion,
    toStr, ccStr, bccStr, firstEditSeen, onDraftChange: notifyDraftChange, composerId: pluginComposerId,
  });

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
    return canSend ? undefined : t('validation.recipient_required');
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
    // The From field's background lookup may still be pending when Send is clicked.
    const sendingAccountId = await composerClient?.resolveSendAccountId?.(sendFromEmail);
    if (composerClient?.hasDelayedSend(sendingAccountId)) {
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

  // Guard against double-submit. Rapid Send clicks (or a click racing the
  // keyboard shortcut) used to invoke handleSend once per click before the
  // first submission resolved, sending the message multiple times. The ref is
  // a synchronous re-entry guard - state updates are async and wouldn't block a
  // second click in the same tick - and isSending drives button disabling.
  const [isSending, setIsSending] = useState(false);
  useActivity("sending", isSending);
  useActivity("saving", saveStatus === "saving");
  // A pre-send check is waiting for the user (send-pipeline).
  const preSendCheckingRef = useRef(false);

  // Attachments still uploading when Send is clicked used to be silently
  // dropped from the outgoing message (the filters below exclude anything
  // with uploading:true). attachmentsRef gives handleSend a way to read the
  // freshest attachment state after waiting on in-flight uploads, since the
  // `attachments` closure captured at click time won't reflect uploads that
  // finish during that wait.
  useEffect(() => {
    attachmentsRef.current = attachments;
  }, [attachments]);
  const [isWaitingForUploads, setIsWaitingForUploads] = useState(false);
  // One token per Send click, alive until every wait and question before the
  // send is over (uploads, the policy fetch, the checks). Close, discard, a
  // pop-out and teardown cancel it, so a wait that ends afterwards sends
  // nothing, and a later Send never revives an older one. Teardown cancels
  // only Send, leaving background uploads and the unmount recovery snapshot
  // alone.
  const sendAttemptRef = useRef<SendAttempt | null>(null);
  const poppingOutRef = useRef(false);
  React.useLayoutEffect(() => {
    if (onComposerAccount || !activeAccountIdNow || !activeClient || !activeAccountId) return;
    if (poppingOutRef.current || !stillEmpty() || (initialData && !initialData.emptyComposer) || pluginOptionsOn || sendAttemptRef.current
      || draftVersion.inflightSaveRef.current || isSendingRef.current || explicitCloseRef.current) return;
    // Do not hand the old empty snapshot back to the host on unmount.
    explicitCloseRef.current = true;
    restart();
  });

  noteFileLeftOutRef.current = () => {
    if (sendAttemptRef.current) sendAttemptRef.current.fileLeftOut = true;
  };
  const cancelSendAttempt = useCallback(() => {
    sendAttemptRef.current?.controller.abort();
  }, []);
  useEffect(() => cancelSendAttempt, [cancelSendAttempt]);
  const confirmingSendRef = useRef(false);
  // Warnings answered with "Send anyway", each keyed with what it looked at:
  // the subject, the text, the words a missing file was found in, the
  // account a reply leaves from. An edit to that makes it a new warning.
  const acceptedWarningsRef = useRef<Set<string>>(new Set());
  // Placeholders the user chose to send as they are. The warning comes back
  // only for one that is not in here.
  const confirmedPlaceholdersRef = useRef<Set<string>>(new Set());

  // Toasts and the install/push cards sit in the bottom corner, right over
  // the composer's Send button. Toasts lift clear while a composer is open
  // (see toast.tsx), the cards hide. A composer behind another Pro tab is not on
  // screen, and doesn't hold Alt+1 to 9 back either (#2021).
  useComposingSurface(useIsTabInFront());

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

  // The words the user wrote, without the signature or quoted messages,
  // which can contain keywords unrelated to this send.
  const authoredText = () => extractUserAuthoredText(
    plainTextMode ? plainTextBodyWithoutSignature(body, signatureIdentity) : stripEmbeddedSignatureHtml(body),
    { plainTextMode, forwardedSeparator: tQuote('forwarded_separator') },
  );

  // What the user may have missed, asked about in one dialog before sending.
  // A warning answered with "Send anyway" isn't asked about again while
  // what it is about stays as it was (acceptedWarningsRef); the placeholders
  // listed aren't asked about again at all.
  const sendWarningsNow = (): { items: SendWarning[]; accepted: string[] } => {
    const warnings: SendWarning[] = [];
    const accepted: string[] = [];
    const warn = (warning: SendWarning, key?: string) => {
      if (key !== undefined && acceptedWarningsRef.current.has(key)) return;
      warnings.push(warning);
      if (key !== undefined) accepted.push(key);
    };
    // Empty subject confirmation (#684).
    if (emptySubjectWarningEnabled && !subject.trim()) {
      warn({ kind: 'subject' }, JSON.stringify(['subject', subject]));
    }
    // No text and no file: Send stays enabled and asks instead.
    if (!hasContent()) {
      warn({ kind: 'text' }, JSON.stringify(['text', body]));
    }

    const checkMissingAttachment = attachmentReminderEnabled
      && !attachmentsRef.current.some(att => att.blobId && !att.uploading && !att.error)
      && !(plainTextMode ? plainFileLinksRef.current : hasFileLinks(body));
    const bodyText = placeholderWarningEnabled || checkMissingAttachment ? authoredText() : '';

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
        warn({ kind: 'placeholders', matches: found });
      }
    }

    if (checkMissingAttachment) {
      const searchText = `${subject} ${bodyText}`.toLowerCase();
      const matched = attachmentReminderKeywords.find(kw => searchText.includes(kw.toLowerCase()));
      if (matched) warn({ kind: 'attachment', keyword: matched }, JSON.stringify(['attachment', searchText]));
    }

    // Open proofreading issues, when a checker asked for the warning (the
    // LanguageTool plugin's "warn before sending" option).
    const open = proofreading.sendWarningIssues().length;
    if (open > 0) warn({ kind: 'proofreading', count: open }, JSON.stringify(['proofreading', subject, body]));

    // A reply leaving from another account than the one the original came
    // to (#1666). The draft of a reply re-opened later is still a reply.
    const accountMismatch = replyAccountMismatch(
      titleMode,
      replyTo?.accountId ?? composerAccountIdRef.current,
      composingAccountId,
      useAccountStore.getState().accounts.map((a) => a.id),
    );
    if (accountMismatch) {
      // Picking yet another account asks again.
      warn({
        kind: 'account',
        login: accountMismatch.sending,
        received: accountNameOf(accountMismatch.received),
        sending: accountNameOf(accountMismatch.sending),
      }, JSON.stringify(['account', accountMismatch.sending]));
    }
    return { items: warnings, accepted };
  };

  // A sent message leaves an empty composer behind: no recipients, text or
  // draft, and nothing for the unmount save to hand back.
  const resetAfterSend = () => {
    composerEdits.finish();
    setTo([]);
    setCc([]);
    setBcc([]);
    setToInput("");
    setCcInput("");
    setBccInput("");
    setSubject("");
    setBody("");
    setPlainSignatureAtEnd(false);
    draftIdRef.current = null;
    draftAccountIdRef.current = undefined;
    draftBlobIdRef.current = undefined;
    draftLocalAccountIdRef.current = undefined;
    setDraftId(null);
    setDraftAccountId(undefined);
    setSubAddressTag("");
    setValidationErrors({});
    setShowScheduleDialog(false);
    setSelectedTagIds([]);
    // So the unmount save hands nothing back.
    clearStateSnapshot();
  };

  const waitForSendUploads = async (attempt: SendAttempt) => {
    isSendingRef.current = true;
    setIsSending(true);
    setIsWaitingForUploads(true);
    const uploadResult = await waitForPendingUploads(
      () => attachmentsRef.current,
      () => attempt.cancelled || !!attempt.fileLeftOut
    );
    setIsWaitingForUploads(false);
    isSendingRef.current = false;
    setIsSending(false);
    // Teardown or close may follow the helper's last poll but precede this
    // continuation. Never submit the abandoned attempt in that gap.
    if (attempt.cancelled) return false;
    if (attempt.fileLeftOut) {
      toast.error(t('send_changed_while_sending'));
      return false;
    }
    if (uploadResult === 'cancelled') return false;
    if (uploadResult === 'failed') {
      // An upload broke while we were waiting - the user may not be
      // looking at the composer, so auto-sending would silently drop
      // the failed attachment. Abort and let them decide.
      toast.error(t('validation.attachment_upload_failed'));
      return false;
    }
    return true;
  };

  const confirmDelivery = async (ccAddresses: Recipient[], attempt: SendAttempt) => {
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
      checksPassed = await runPreSendChecks(outgoingContext, attempt.checksAnswered);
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

    return outgoingContext;
  };

  const prepareSendBlobs = async () => {
    // Before any blobId is read: forwarded parts may still sit on the account
    // that holds the original message.
    try {
      const inlineCids = plainTextMode ? undefined : collectInlineImageCids(body);
      const targetAccountId = attachmentsRef.current.some(att => att.sourceJmapAccountId)
        || inlineImagesRef.current.some(entry => inlineCids?.has(entry.cid) && entry.sourceJmapAccountId)
        ? (await composerClient?.resolveSendAccountId?.(sender.fromEmail)) ?? composerClient?.getAccountId?.()
        : undefined;
      await rehomeForeignBlobs(targetAccountId, inlineCids);
      if (inlineCids?.size) {
        await refreshStaleInlineUploads(inlineCids);
        if (composerClient) await adoptEmbeddedImages(composerClient, body, inlineImagesRef.current);
      }
    } catch (error) {
      // Nothing was sent; the composer and its draft stay as they are.
      debug.warn('email', 'Failed to copy forwarded parts to the sending account:', error);
      // No file to take off when the server only had too much to do.
      const reason = uploadRateLimitText(error);
      if (reason) toast.error(t('send_failed'), reason);
      else toast.error(t('validation.attachment_upload_failed'));
      return false;
    }

    return true;
  };

  const trustReplyRecipients = (outgoing: Pick<ComposerMessage, 'to' | 'cc'>) => {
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
  };

  type StandardDelivery = Extract<Awaited<ReturnType<typeof prepareComposerDelivery>>, { handled: false }>;
  const submitToHost = async (
    delivery: StandardDelivery,
    finalDraftId: string | null,
    sendDelayTime: () => string | undefined,
    remember: (state: ComposerDraftData) => void,
    linkedSignatureImages?: string[],
  ) => {
    const { fromEmail, fromName, envelopeMailFrom } = sender;
    const threadingHeaders = replyThreadingHeaders;
    const { outgoing, outgoingKeywords, uploadedAttachments, sealedOutgoing, labelled } = delivery;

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
    // own login once the message is out; where that isn't known, it stays.
    const draftLogin = draftLocalAccountIdRef.current;
    const draftAccountAtSend = draftAccountIdRef.current;
    const draftBlobAtSend = draftBlobIdRef.current;
    const draftElsewhere = !!finalDraftId && draftLogin !== loginFor(identityLocalAccountId);

    // The host closes the composer while onSend is still running. The
    // unmount auto-save must not hand it this message back as an unsent
    // draft ("Continue draft" flashed after every send). Reset below if
    // the send fails and the composer stays open.
    explicitCloseRef.current = true;
    // Read when the close is reported: the host tears the composer down
    // while onSend is still running. Reset below if the send fails.
    sentRef.current = true;
    const handedToHost = snapshotStateRef.current();
    remember(handedToHost);
    // A second check may have asked again: the Undo time starts now.
    const effectiveDelayedUntil = sendDelayTime();
    const outcome = await onSend?.(buildComposerMessage(outgoing, labelled, sealedOutgoing, {
      draftId: finalDraftId && !draftElsewhere ? finalDraftId : undefined,
      draftAccountId: finalDraftId && !draftElsewhere ? draftAccountAtSend : undefined,
      ...(finalDraftId && !draftElsewhere && draftBlobAtSend ? { draftBlobId: draftBlobAtSend } : {}),
      fromEmail, fromName, identityId: rawId, envelopeMailFrom,
      // Always the login the message is written from, even after switching login.
      localAccountId: identityLocalAccountId ?? composerAccountIdRef.current ?? undefined,
      attachments: uploadedAttachments,
      ...(linkedSignatureImages && { linkedSignatureImages }),
      inReplyTo: threadingHeaders?.inReplyTo,
      references: threadingHeaders?.references,
      ...(mode === 'compose' && initialData?.answers ? { answers: initialData.answers } : {}),
      requestReadReceipt, requestDsn: sendDsn || undefined, requireTls: requireTls || undefined,
      priority, delayedUntil: effectiveDelayedUntil, composerId: pluginComposerIdRef.current ?? undefined,
      keywords: outgoingKeywords, fileInMailboxId: fileInMailboxId || undefined,
    }), handedToHost);
    if (outcome === false) {
      // The host sent nothing (no connection, or the login of the From
      // address has none) and said why. The message stays here as it
      // was, recipients, text and draft included, and the composer open.
      explicitCloseRef.current = false;
      sentRef.current = false;
      return false;
    }
    // Not when nothing went: no host.
    if (draftElsewhere && onSend) await removeDraftVersion(finalDraftId!, draftLogin, draftAccountAtSend, draftBlobAtSend);

    trustReplyRecipients(outgoing);
    return true;
  };

  // Saves what the server doesn't have yet, also a save queued behind the
  // one running, and gives the id of the draft they left.
  const settleDraftBeforeSend = async () => {
    // A save re-renders the composer, which can arm one more autosave; that
    // one finds nothing new to write.
    for (let pass = 0; pass < 3; pass++) {
      const pendingSave = flushDraftBeforeSend();
      if (!pendingSave) break;
      try {
        await pendingSave;
      } catch (err) {
        debug.error('Failed to save draft before send:', err);
      }
    }
    return draftIdRef.current;
  };

  const sendCheckedMessage = async (
    outgoingContext: OutgoingContext, ccAddresses: Recipient[], bccAddresses: Recipient[],
    delayedUntil: string | undefined, changed: () => boolean, attempt: SendAttempt,
  ): Promise<SendOutcome> => {
    // Past every "don't send" early return - mark the send in flight so a
    // second click is a no-op until this resolves (reset in the finally below).
    isSendingRef.current = true;
    setIsSending(true);

    let handedToHost: ComposerDraftData | null = null;
    // The files of this round's message, each as it is now: a draft save
    // re-points a part at the new version, a copy at the sending account.
    const roundFiles = attachments.filter(att => att.blobId && !att.uploading && !att.error);
    const currentFiles = () => {
      const latest = [...attachmentsRef.current];
      return roundFiles.map(att => {
        const identity = JSON.stringify(attachmentIdentity(att));
        const at = latest.findIndex(other => JSON.stringify(attachmentIdentity(other)) === identity);
        return at < 0 ? att : latest.splice(at, 1)[0];
      });
    };
    try {
      // The composer stays editable while the draft saves and the checks
      // below wait. An edit meanwhile makes this another message: the
      // checks start again on it instead of mixing the two.
      // Closed, discarded or torn down during any wait below: nothing goes.
      let finalDraftId = await settleDraftBeforeSend();
      if (attempt.cancelled) return;
      if (changed()) return 'changed';
      // Saves what a wait left unsaved, so the draft handed over is the
      // last one. False after an edit, and once the attempt was cancelled,
      // so a crypto plugin gets nothing to submit.
      const unchanged = async () => {
        finalDraftId = await settleDraftBeforeSend();
        return !attempt.cancelled && !changed();
      };
      if (!await prepareSendBlobs()) return;
      if (attempt.cancelled) return;
      if (changed()) return 'changed';

      const appendedSignature = !signatureAlreadyInBody && autoSignatureEnabled ? signatureIdentity : null;
      const { inlineAttachments, ...bodies } = buildComposerBody({
        body, plainTextMode, inlineImages: inlineImagesRef.current, imageAlt: imageAltText,
        style: composeTextStyleCss(composeStyle), separator: signatureSeparatorEnabled,
        signature: appendedSignature,
      });
      let linkedSignatureImages: string[] | undefined;
      if (bodies.html?.includes(SIGNATURE_EMBED_CLASS)) {
        const own = multiAccountIdentities.enabled
          ? identityGroups.find(group => group.localAccountId === composingAccountId)?.identities ?? []
          : activeIdentities;
        const from = signatureSender(own, composerClient?.getUsername?.() ?? '', sendFromEmail, currentIdentity?.id);
        const embedded = await embedSignatureImages(bodies.html, url => fetchSignatureImage(url, attempt.controller.signal), {
          scope: 'body', signature: from?.htmlSignature,
          appended: appendHtmlSignature('', appendedSignature, { separator: signatureSeparatorEnabled }),
          defer: deferSignatureImages(composerClient),
          ...signatureImageLimits(composerClient, outgoingParts(currentFiles(), inlineAttachments)),
        });
        if (attempt.cancelled) return;
        if (changed()) return 'changed';
        if (embedded.failed.length && reportSignatureLinks()) {
          linkedSignatureImages = embedded.failed;
        }
        bodies.html = embedded.html;
      }
      // Organisation signatures are added only at send. The disclaimer runs
      // on the final message after plugins have had their say.
      const finalized = finalizeOutgoing(bodies, outgoingContext);
      // Whether it waits is asked now; when it goes is worked out once
      // every question below is answered.
      const sendDelayTime = await decideSendDelay(delayedUntil);
      if (attempt.cancelled) return;
      // A file added while a check waits isn't sent with this message.
      const delivery = await prepareComposerDelivery({
        context: outgoingContext, subject, finalized, authoredText, sender,
        recipients: {
          to: toAddresses.map(r => formatRecipient(r.name, r.email)),
          cc: ccAddresses.map(r => formatRecipient(r.name, r.email)),
          bcc: bccAddresses.map(r => formatRecipient(r.name, r.email)),
        },
        client: composerClientRef.current,
        attachments: currentFiles,
        inlineAttachments, threading: replyThreadingHeaders, tags: selectedTagIds,
        identity: currentIdentity, accountId: composingAccountId, labelOriginal,
        composerId: () => pluginComposerIdRef.current,
        labelChoice: () => classification.choice,
        requestReadReceipt, sendDsn, requireTls, priority, sendDelayTime,
        t, tSendGuards, tClassification,
        confirmProtection: message => confirmSend({ title: t('send_confirm.title'), message, confirmText: t('send') }),
        unchanged,
        onTakeover: lockForTakeover,
      });
      if (!delivery) return;
      // A plugin that sent it has sent it, closed or not: its draft goes.
      if (attempt.cancelled && (delivery === 'changed' || !delivery.handled)) return;
      if (delivery === 'changed') return 'changed';
      if (!delivery.handled && !await unchanged()) return attempt.cancelled ? undefined : 'changed';
      if (delivery.handled) {
        sentRef.current = true;
        if (keptDraftToastRef.current) {
          toast.dismiss(keptDraftToastRef.current);
          keptDraftToastRef.current = null;
        }
        if (finalDraftId) {
          // Through the login the draft was saved with (see saveDraft) - not
          // the active account, where the id doesn't resolve (#461).
          void removeDraftVersion(finalDraftId, draftLocalAccountIdRef.current, draftAccountIdRef.current, draftBlobIdRef.current);
        }
      }
      const offlineSignedImages = delivery.handled && delivery.offlineSignedImages;
      if ((!ownWindow || delivery.handled) && (linkedSignatureImages || offlineSignedImages)) {
        const taken = ownWindow && (await announceSentToMainWindow({
          accountId: composingAccountId, linkedSignatureImages, offlineSignedImages,
        })).taken;
        if (!taken) {
          if (offlineSignedImages) toast.warning(t('signature_images_offline_signed'), { duration: WARNING_READ_MS });
          if (linkedSignatureImages) toast.warning(t('signature_images_not_embedded', { count: linkedSignatureImages.length }),
            { message: linkedSignatureImages.join('\n'), duration: WARNING_READ_MS });
          if (ownWindow) await new Promise(resolve => setTimeout(resolve, WARNING_READ_MS));
        }
      }
      if (delivery.handled) {
        if (delivery.delayedUntil) await onScheduledSendCreated?.();
      } else if (!await submitToHost(
        { ...delivery, uploadedAttachments: outgoingParts(currentFiles(), inlineAttachments) },
        finalDraftId, sendDelayTime, state => { handedToHost = state; }, ownWindow ? linkedSignatureImages : undefined,
      )) {
        return;
      }
      // Into the book of the login the message went out through. Not the
      // identity's automatic Bcc: the user did not write to it.
      const sentThrough = composerClientRef.current;
      if (sentThrough) {
        collectSentRecipients(sentThrough, [...toAddresses, ...ccAddresses, ...expandRecipients(withInput(bcc, bccInput))]).catch(err => {
          debug.error('Failed to collect the recipients of a sent message:', err);
        });
      }
      // Closed or discarded meanwhile: there is no composer left to reset.
      if (attempt.cancelled) return;

      resetAfterSend();
      // The host closes the composer from onSend or onScheduledSendCreated;
      // a send the plugin made itself reaches neither (#1207). A window of
      // its own closes only now: closing it stops whatever is still running,
      // such as removing the draft's last version above.
      if (ownWindowRef.current || (delivery.handled && !delivery.delayedUntil)) cleanClose();
    } catch (err) {
      // Not sent, so the composer stays open and is an unsent draft again.
      explicitCloseRef.current = false;
      sentRef.current = false;
      debug.error('Failed to send email:', err);
      // A host that closed the composer at Send opens it again with the text.
      if (handedToHost) onSendFailed?.(handedToHost);
      // Closed before anything went, as a question was open (its dialog
      // answers no as it goes): nothing was sent and there is nothing to say.
      else if (attempt.cancelled) return;
      if (isLabelRequiredError(err)) {
        setLabelInvalid(true);
        toast.error(tClassification('required_toast'));
        return;
      }
      const { title, options } = composerSendErrorToast(err, { t, tViewer, tOffline, tOfflineNotes });
      if (options) toast.error(title, options);
      else toast.error(title);
    } finally {
      isSendingRef.current = false;
      setIsSending(false);
    }
  };

  // What one Send checks and delivers, as the user set it: recipients,
  // subject, body, files, label, sender and options. Not blob ids, which
  // a draft save or a copy to the sending account re-points, nor upload
  // progress.
  // Recipients by what goes out: contact details added to a chip are not an edit.
  const revisionAddresses = (chips: Recipient[], input: string) => withInput(chips, input).map(r => [r.name ?? '', r.email]);
  const messageRevision = () => JSON.stringify([
    revisionAddresses(to, toInput), revisionAddresses(cc, ccInput), revisionAddresses(bcc, bccInput),
    subject, body, plainTextMode,
    attachments.map(att => [attachmentIdentity(att), att.error === true]),
    classification.choice ?? null, currentIdentity?.id ?? null, sender.fromEmail ?? null, sender.fromName ?? null,
    subAddressTag, priority, selectedTagIds, requestReadReceipt, sendDsn, requireTls, fileInMailboxId ?? null,
    autoSignatureEnabled, signatureSeparatorEnabled, signatureContent,
  ]);
  const messageRevisionRef = useRef(messageRevision);
  messageRevisionRef.current = messageRevision;

  // `userEdits`: what the user did in the composer while it ran. A change
  // nobody made there (a plugin's pre-send check rewriting the subject)
  // doesn't start the checks again: the message they checked goes.
  // `checksAnswered`: what each pre-send check said yes to in this Send.
  // `fileLeftOut`: a plugin took a file off the message meanwhile, and put
  // nothing in its place: the user sees that before it goes.
  type SendAttempt = { controller: AbortController; readonly cancelled: boolean; userEdits: number; checksAnswered: Map<string, string>; fileLeftOut?: boolean };
  // The user changed the message while Send waited: the checks start again
  // on the message as it is now.
  type SendOutcome = 'changed' | void;
  type SendOptions = {
    delayedUntil?: string;
    /** Only the checks, then the schedule dialog instead of a send. */
    checkOnly?: boolean;
  };

  const checkAndSend = async (
    { delayedUntil, checkOnly = false }: SendOptions, attempt: SendAttempt,
  ): Promise<SendOutcome> => {
    // Everything below reads this render: the message as it is now.
    const revision = messageRevision();
    const editsAtStart = attempt.userEdits;
    const changed = () => attempt.userEdits !== editsAtStart && messageRevisionRef.current() !== revision;
    const ccAddresses = expandRecipients(withInput(cc, ccInput));
    // RFC 8621 Identity.bcc: addresses to Bcc on every message sent with the
    // identity. The server does not add them; only the send carries them, so
    // a saved draft does not pick up a copy each time it is reopened.
    const bccAddresses = expandRecipients([...withInput(bcc, bccInput), ...(currentIdentity?.bcc ?? [])]);

    if (!canSend) {
      const errors: { to?: boolean } = {};
      if (toAddresses.length === 0) errors.to = true;
      setValidationErrors(errors);

      if (errors.to) {
        setShakeField('to');
        later(() => setShakeField(null), 400);
        toInputRef.current?.focus();
      }
      return;
    }

    // A required classification label (enterprise pack), read from the
    // policy once it has loaded: no label, no send. Not a pre-send check,
    // which would be skipped when it throws.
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
    // row used to ask about each in turn). Also after "Send anyway" and on
    // a scheduled send: only what was answered for the message as it is
    // now is left out.
    const warnings = sendWarningsNow();
    if (warnings.items.length > 0) {
      setSendWarnings({ ...warnings, delayedUntil, ...(checkOnly ? { schedule: true } : {}) });
      return;
    }
    if (checkOnly) {
      setShowScheduleDialog(true);
      return;
    }

    const context = await confirmDelivery(ccAddresses, attempt);
    // Closed or discarded while a check asked: nothing goes.
    if (!context || attempt.cancelled || isSendingRef.current) return;
    if (changed()) return 'changed';
    return sendCheckedMessage(context, ccAddresses, bccAddresses, delayedUntil, changed, attempt);
  };

  // The composer stays editable while uploads and policy loading finish.
  // Read the latest message here, then check and submit the same recipients,
  // body and delivery options.
  const checkAndSendRef = useRef(checkAndSend);
  checkAndSendRef.current = checkAndSend;
  const handleSend = async (options: SendOptions = {}) => {
    if (isSendingRef.current) return;
    // A click while an earlier one still waits or asks does nothing.
    if (sendAttemptRef.current && !sendAttemptRef.current.cancelled) return;
    const attempt: SendAttempt = {
      controller: new AbortController(), get cancelled() { return this.controller.signal.aborted; },
      userEdits: 0, checksAnswered: new Map(),
    };
    sendAttemptRef.current = attempt;
    const stopWatching = watchUserEdits(composerRootEl, () => { attempt.userEdits += 1; });
    try {
      // Saved in another program and not on this message yet: not silently the older one.
      // After a cancelled attempt a second click gets in, so that one goes no further.
      if (composerEdits.holdsEdits()) {
        if (confirmingSendRef.current) return;
        confirmingSendRef.current = true;
        try {
          if (!(await composerEdits.confirmSend())) return;
        } finally {
          confirmingSendRef.current = false;
        }
        if (isSendingRef.current || attempt.cancelled) return;
      }

      if (attachmentsRef.current.some(att => att.uploading)) {
        if (!await waitForSendUploads(attempt)) return;
      }

      // An edit while the checks wait starts them again on the new message,
      // a file added meanwhile included. Edits are the user's, so this ends
      // when they stop; the limit guards against a change nobody made.
      for (let round = 0; round < SEND_CHECK_ROUNDS; round++) {
        await whenPolicySettled();
        // The composer can have been closed or discarded during the policy
        // fetch, and a file can have been added.
        if (isSendingRef.current || attempt.cancelled) return;
        // Not without a file that stands on the message as failed, however
        // often Send is pressed: the user takes it off first.
        if (attachmentsRef.current.some(att => att.error)) {
          toast.error(t('validation.attachment_upload_failed'));
          return;
        }
        if (attempt.fileLeftOut) {
          toast.error(t('send_changed_while_sending'));
          return;
        }
        if (attachmentsRef.current.some(att => att.uploading) && !await waitForSendUploads(attempt)) return;
        if (await checkAndSendRef.current(options, attempt) !== 'changed') return;
      }
      debug.warn('email', 'Send stopped: the message kept changing while it was checked');
      toast.error(t('send_changed_while_sending'));
    } finally {
      stopWatching();
      if (sendAttemptRef.current === attempt) sendAttemptRef.current = null;
    }
  };

  checkThenScheduleRef.current = () => void handleSend({ checkOnly: true });

  const {
    cleanClose, emitClose, handleClose, handleDiscardClick, showCloseDialog,
    isSavingAndClosing, saveFailureDialog, uploadWait,
  } = useComposerClose(draftVersion, draftSession, {
    onClose, onDiscardDraft, onRestoreDiscarded, onDiscardStarted, requestCloseRef,
    attachmentsRef, cancelSendAttempt, clearStateSnapshot, finishEdits: () => composerEdits.finish(),
    hasDraftContent: () => draftHasContent(draftRecipients().toAddresses),
    keptDraftToastRef,
  });

  // Moves the draft to its own window. The window opens first, inside the
  // click, and waits; this window saves what the server doesn't have yet,
  // gives it the draft under the same id, and closes the composer here.
  const [isPoppingOut, setIsPoppingOut] = useState(false);
  const handlePopOut = async (open = popOut) => {
    if (!open || poppingOutRef.current || isSendingRef.current || saveCloseAttemptRef.current) return;
    // Only this session knows which mailbox it started from. The tab may
    // predate an account switch, and the mail page may show another login.
    const target = open(composerAccountId ?? null, startedFromEmail);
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
      cancelSendAttempt();
      emitClose();
    } finally {
      poppingOutRef.current = false;
      setIsPoppingOut(false);
    }
  };

  useEffect(() => {
    if (!popOutRef) return;
    popOutRef.current = popOut ? () => void handlePopOut() : null;
    return () => { popOutRef.current = null; };
  });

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

  const popOutButton = (className: string, iconClassName: string) => (<>
    {openInTab && (
      <button
        type="button"
        onClick={(event) => { event.stopPropagation(); void handlePopOut(openInTab); }}
        disabled={isPoppingOut || isSending}
        className={className}
        aria-label={tTabs('open_in_tab')}
        title={tTabs('open_in_tab')}
        data-testid="composer-open-in-tab"
      >
        <AppWindow className={iconClassName} />
      </button>
    )}
    {popOut && (<button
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
    </button>)}
  </>);

  // The window buttons, before Discard and Send in the header row. With the right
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
    const one = buildReplyRecipients(replyTo, 'reply', ownIdentityEmails, selfSentEmails, groupReplyEmails);
    const all = buildReplyRecipients(replyTo, 'replyAll', ownIdentityEmails, selfSentEmails, groupReplyEmails);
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
  const composerTitle = titleMode === 'reply' ? t('reply') : titleMode === 'replyAll' ? t('reply_all') : titleMode === 'forward' ? t('forward') : t('new_message');
  const saveStatusText = saveStatus === 'saving' ? t('saving')
    : saveStatus === 'saved' ? (savedOnDevice ? tOfflineDrafts('saved_on_device') : t('draft_saved'))
    : saveStatus === 'error' ? t('save_failed') : '';
  // The end of a docked reply's To row: what the title row held (save state,
  // plugin buttons, the panels' Show and Hide, Full screen, Pop out, Close).
  const dockWindowCluster = dockCompact ? (
    <div className="flex min-w-0 shrink items-center gap-0.5 ms-0.5 ps-1.5 border-s border-border/60" data-dock-window-buttons="">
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
      <ComposerHeaderPluginActions composerId={pluginComposerId} shrink />
      {pluginSidebars.modes.left && (
        <ComposerPanelButton side="left" open={isPanelOpen(pluginSidebars.modes.left)} name={pluginSidebars.names.left} shortcut={pluginSidebars.shortcuts.left} onToggle={() => pluginSidebars.toggle('left')} />
      )}
      {pluginSidebars.modes.right && (
        <ComposerPanelButton side="right" open={isPanelOpen(pluginSidebars.modes.right)} name={pluginSidebars.names.right} shortcut={pluginSidebars.shortcuts.right} onToggle={() => pluginSidebars.toggle('right')} />
      )}
      {windowButtons}
    </div>
  ) : null;

  // Offline. With "Keep mail on this device" on, a send waits in the outbox
  // and goes out once the server answers again. Without it there is nowhere
  // safe to keep a message for later: Send says so and the text stays here.
  const tComposeWindows = useTranslations('compose_windows');
  const browserOnline = useBrowserOnline();
  const [offlineSendNotice, setOfflineSendNotice] = useState<'saved' | 'unsaved' | null>(null);
  const sendOrSayOffline = () => {
    if (typeof navigator !== 'undefined' && navigator.onLine === false && !keptCopyUsable(composingAccountId ?? null)) {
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
  }, [browserOnline, isSendingRef, saveCloseAttemptRef, saveDraftRef, saveFailedRef]);
  // Only asked while offline: it reads the organisation's policy and the store's support.
  const offlineHint = browserOnline ? '' : tComposeWindows(keptCopyUsable(composingAccountId ?? null) ? 'offline_hint_outbox' : 'offline_hint');

  // "Edit sender…": From becomes a name and an address to type, starting
  // from the identity's.
  const startFromOverride = () => {
    // A chosen sender is no longer the automatic pick's to change.
    autoPickStoppedRef.current = true;
    // Turned on again, the fields still hold the earlier address: a new sender.
    if (!fromOverrideEnabled) markSenderEdited();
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
            later(() => setSaveStatus((status) => (status === 'saved' ? 'idle' : status)), 2000);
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
      const action = actionsForComposer('composer-toolbar-actions', pluginComposerIdRef.current).find((a) => a.shortcut && matchesCombo(a.shortcut, e.nativeEvent));
      if (!action || action.disabled) return;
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
      if (autocomplete.activeField) return;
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
      if (!e.repeat && canScheduleSend) openScheduleDialog();
    }
  };

  // The desktop app's Message menu while this composer is open: the same handlers as
  // its buttons and keys (lib/desktop/commands.ts). Nothing in a browser.
  useDesktopCommands({
    'compose.send': () => { if (!isSavingAndClosing) sendOrSayOffline(); },
    'compose.saveDraft': () => { void saveDraft({ announce: true }); },
    'compose.attach': () => fileInputRef.current?.click(),
  }, {
    'compose.send': !!canSend && !isSending && !isSavingAndClosing,
    'compose.saveDraft': !isSavingAndClosing,
    'compose.attach': !isSavingAndClosing,
  });
  const later = useTimeoutWhileMounted();

  // One Send, one Discard and one Offline note per composer: in the title row,
  // or in the bar where there is no title row (a docked reply, Mountain View's window).
  const offlineLabel = !browserOnline ? (
    <span className="flex shrink-0 items-center gap-1 text-xs text-muted-foreground" title={offlineHint} data-testid="composer-offline">
      <CloudOff className="h-3.5 w-3.5" aria-hidden="true" />
      <span className="max-md:sr-only">{tComposeWindows('offline')}</span>
      <span className="sr-only">{offlineHint}</span>
    </span>
  ) : null;
  const discardControl = <ComposerDiscardButton mvWindow={!!mvWindow} handleDiscardClick={handleDiscardClick} />;
  const sendControl = (
    <ComposerSendButton
      mvWindow={!!mvWindow}
      disabled={!canSend || isSending || isSavingAndClosing}
      tooltip={getSendTooltip()}
      onSend={sendOrSayOffline}
      arrow={canScheduleSend || hasSendMenuActions ? {
        label: canScheduleSend ? t('schedule_send') : tViewer('more_actions'),
        schedules: sendArrowSchedules, open: sendArrowSchedules ? showScheduleDialog : showSendMenu, onClick: handleSendArrow,
      } : undefined}
    />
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
          {/* Left side actions. Plugin buttons take the room the row's own leave; the rest are in Options. */}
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
                  <ComposerToolbarMenuItem icon={LayoutTemplate} onSelect={() => { close(); openTemplatePicker(); }}>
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
              <ComposerFileInMenu folders={fileTargets} value={fileInMailboxId} onChange={id => { pickedRef.current = true; setFileInMailboxId(id); }} />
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
                <ComposerDeliveryOptions
                  plain={{ checked: plainTextMode, toggle: () => { pickedRef.current = true; togglePlainTextMode(); } }}
                  receipt={{ checked: requestReadReceipt, toggle: () => { pickedRef.current = true; setRequestReadReceipt(v => !v); } }}
                  dsn={dsnOffered ? { checked: requestDsn, toggle: () => { pickedRef.current = true; setRequestDsn(v => !v); } } : undefined}
                  tls={tlsOffered && (showAdvancedSettings || requireTlsDefault || requireTls)
                    ? { checked: requireTls, toggle: () => { pickedRef.current = true; setRequireTls(!requireTls); } } : undefined}
                />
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
                <ComposerPluginMenuItems surface="composer-toolbar-actions" context={composerActionContext} onSelect={close} separator foldRoot={composerRootRef} />
                <ComposerPluginMenuItems surface="composer-format-actions" context={composerActionContext} onSelect={close} separator foldRoot={composerRootRef} />
                <ComposerPluginMenuItems surface="composer-header-actions" context={composerActionContext} onSelect={close} separator foldRoot={composerRootRef} />
                <ComposerPanelPhoneEntries sidebars={pluginSidebars} leftProps={pluginSidebarLeftProps} rightProps={pluginSidebarRightProps} onSelect={close} />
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
            <ProofreadingStatus proofreading={proofreading} plainTextMode={plainTextMode} />
            <ComposerPluginToolbarButtons surface="composer-toolbar-actions" context={composerActionContext} />
            {/* Plugins' formatting buttons, while the toolbar is folded away: at the row's end, next to Formatting. */}
            {!plainTextMode && !mvWindow && !formattingVisible && (
              <ComposerPluginFormatButtons surface="composer-format-actions" context={composerActionContext} />
            )}
          </div>
          </ComposerBarLabelsFitContext.Provider>

          {/* The end: Formatting, which opens the toolbar over the text. Without a
              title row (a docked reply, Mountain View's window) Discard and Send too. */}
          <div className="flex shrink-0 items-center gap-2">
            {!plainTextMode && !mvWindow && (
              <Button
                type="button"
                variant="ghost"
                onClick={() => setFormattingVisible(!formattingVisible)}
                className={cn("h-9 max-md:h-11 max-md:min-w-11 justify-center gap-1.5 px-2 sm:px-2.5", formattingVisible && "bg-accent text-accent-foreground")}
                data-formatting-toggle=""
                title={t('formatting')}
                aria-label={t('formatting')}
                aria-pressed={formattingVisible}
              >
                <Type className="w-4 h-4" aria-hidden="true" />
                <span className={cn(barLabelClasses(dockCompact, barLabelsFit).label, "text-sm")} aria-hidden="true">{t('formatting')}</span>
              </Button>
            )}
            {(mvWindow || dockCompact) && <>{offlineLabel}{discardControl}{sendControl}</>}
          </div>
        </div>
  );

  const templateBody = () => {
    if (!plainTextMode) return stripEmbeddedSignature(body).html;
    if (!bodyCarriesSignature) return body;
    // Deleting the quote leaves an above-quote signature at the end.
    // The same closing in a quoted or forwarded original belongs to it.
    const ownEnding = plainSignatureAtEnd !== false || extractUserAuthoredText(body, {
      plainTextMode: true, forwardedSeparator: tQuote('forwarded_separator'),
    }) === body;
    if (ownEnding && plainTextBodyHasSignature(body, signatureIdentity)) {
      return plainTextBodyWithoutSignature(body, signatureIdentity);
    }
    return replacePlainTextSignatureAboveQuote(body, quoteHeaderLine, signatureIdentity, null, {
      separator: signatureSeparatorEnabled, quote: convertedQuote, atEnd: plainSignatureAtEnd,
    });
  };

  return (
    <ComposerBarCompactContext.Provider value={dockCompact}>
    <div
      ref={setComposerRootEl}
      data-testid="email-composer"
      // Which composer a plugin's shortcut or command means (app-context.ts).
      data-plugin-composer-id={pluginComposerId ?? undefined}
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
            <h3 className="flex-auto min-w-0 truncate text-sm" data-testid="composer-save-status" data-status={saveStatus}>
              {composerTitle}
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
            <h3 className="flex-auto min-w-0 truncate text-sm font-medium" data-testid="composer-save-status" data-status={saveStatus}>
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
        {leftPanelToggle && !pluginSidebars.phone && <div className="flex -ms-2">{leftPanelToggle}</div>}
        <div className="flex-auto min-w-0 flex items-center gap-3">

          <ComposerTitle title={composerTitle} saveStatus={saveStatus} phoneLayout={phoneLayout} savedOnDevice={savedOnDevice} />
        </div>
        {sendInFooter && composerBar}
        <ComposerHeaderPluginActions composerId={pluginComposerId} />
        {rightPanelToggle}
        {!sendInFooter && offlineLabel}
        {!rightPanelOpen && windowTools}
        {discardControl}
        {!sendInFooter && sendControl}
        {!rightPanelOpen && !closeBesideControls && composerCloseButton}
        </div>
        {panelHead('right', 'ps-1.5 pe-4', windowButtons, 'gap-3')}
      </div>
      )}

      {/* The left panel, the message and the right panel, under the header. */}
      <div className="flex flex-1 min-h-0 relative" data-composer-panels="">
      <ComposerPluginSidebar side="left" mode={pluginSidebars.modes.left} extraProps={pluginSidebarLeftProps} width={pluginSidebars.widths.left} onWidthChange={(w) => pluginSidebars.setSideWidth('left', w)} onClose={() => pluginSidebars.close('left')} phoneView={pluginSidebars.phoneView('left')} onPhoneClose={pluginSidebars.closePhone} />
    <div
      className="flex flex-col h-full bg-background relative flex-1 min-w-0"
      inert={sendLocked || undefined}
      aria-busy={sendLocked || undefined}
      data-testid="composer-message"
      data-send-locked={sendLocked || undefined}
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
      <div ref={composerFieldsRef} data-composer-fields="" className={cn("shrink-0 space-y-0 border-b", dockCompact && "@container/dock-fields")}>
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
                    onChange={(e) => { autoPickStoppedRef.current = true; markSenderEdited(); setFromOverrideName(e.target.value); }}
                    placeholder={t('from_override.name_placeholder')}
                    className="h-7 text-sm flex-1 min-w-32 md:flex-none md:w-40"
                    aria-label={t('from_override.name_label')}
                  />
                  <Input
                    value={fromOverrideEmail}
                    onChange={(e) => { autoPickStoppedRef.current = true; markSenderEdited(); setFromOverrideEmail(e.target.value); }}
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
                  value={fromFieldId || ''}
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
                    markSenderEdited();
                    setSelectedIdentityId(e.target.value);
                    setIdentityPickedByUser(true);
                    notifyIdentitySelected(identities, e.target.value);
                  }}
                  // As wide as the address, not the row: in a wide composer
                  // the arrow sat a screen away from what it changes.
                  className="flex-initial max-w-[40rem] bg-transparent text-sm text-foreground outline-none cursor-pointer hover:text-muted-foreground transition-colors min-w-0 truncate"
                >
                  {/* The chosen address of a login that left the list: still
                      shown as the sender, and not to be picked again. And the
                      sender while its login's addresses are still read. */}
                  {!currentIdentity && composerAccountIdRef.current && (
                    <option value="" disabled dir="ltr">
                      {toUnicodeEmail(accountEntries.find((a) => a.id === composerAccountIdRef.current)?.email ?? composerAccountIdRef.current)}
                    </option>
                  )}
                  {currentIdentity && !identities.some((identity) => identity.id === fromFieldId) && (
                    <option value={currentIdentity.id} disabled={composerFrom.unlisted} dir="ltr" data-composer-from-unlisted="">
                      {currentIdentity.email
                        ? (currentIdentity.name ? `${currentIdentity.name} <${toUnicodeEmail(currentIdentity.email)}>` : toUnicodeEmail(currentIdentity.email))
                        : toUnicodeEmail(useAccountStore.getState().getAccountById(identityLogin ?? '')?.email ?? identityLogin ?? '')}
                    </option>
                  )}
                  <ComposerIdentityOptions
                    groups={identityGroups}
                    identities={identities}
                    listedInFrom={listedInFrom}
                    subAddressTag={subAddressTag}
                    subAddressDelimiter={subAddressDelimiter}
                  />
                  {subAddressingEnabled && <option value={FROM_SUB_ADDRESS}>{tUx('from_sub_address')}</option>}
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
              {subAddressingEnabled && !fromOverrideEnabled && (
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
                  onSelectTag={(tag) => { markSenderEdited(); setSubAddressTag(tag); }}
                />
              )}
              {!fromOverrideEnabled && subAddressTag && (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => { markSenderEdited(); setSubAddressTag(''); }}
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
                      autoPickStoppedRef.current = true;
                      markSenderEdited();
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
              autocomplete={autocomplete}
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
                  const dropped = droppedChip(e.dataTransfer, handleMoveChip);
                  if (!dropped) return;
                  const { recipient, fromField } = dropped;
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
                  const dropped = droppedChip(e.dataTransfer, handleMoveChip);
                  if (!dropped) return;
                  const { recipient, fromField } = dropped;
                  if (fromField !== 'bcc') handleMoveChip(recipient, fromField, 'bcc');
                  setShowBcc(true);
                }}
              >
                Bcc
              </Button>
            </div>
            {dockWindowCluster}
          </div>

          {([
            { field: 'cc', show: showCc, chips: cc, onChipsChange: setCc, inputText: ccInput, onInputChange: setCcInput, inputRef: ccInputRef, onTab: focusAfterCc },
            { field: 'bcc', show: showBcc, chips: bcc, onChipsChange: setBcc, inputText: bccInput, onInputChange: setBccInput, inputRef: bccInputRef, onTab: focusAfterRecipients },
          ] as const).map(({ show, field, ...input }) => show && (
            <div key={field} className={cn("flex gap-2 px-4 py-2.5 border-b border-border/50 relative", dockCompact ? "items-center py-1" : "items-start")} data-composer-to-row="">
              <span id={fieldLabelId(field)} className={cn("text-sm text-muted-foreground min-w-12 md:min-w-16 shrink-0 whitespace-nowrap", !dockCompact && "mt-1")}>{t(`${field}_label`)}</span>
              <RecipientChipInput
                {...input}
                labelId={fieldLabelId(field)}
                placeholder={t(`${field}_placeholder`)}
                field={field}
                autocomplete={autocomplete}
                onMoveChip={handleMoveChip}
              />
            </div>
          ))}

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
          {replyTo?.signedTextOnly && (mode === 'reply' || mode === 'replyAll') && (
            <p role="status" className="px-3 py-1 text-sm text-muted-foreground">{t('signed_text_only')}</p>
          )}
          <ComposerMailTips accountId={composingAccountId} senderEmail={currentIdentity?.email}
            to={to} cc={cc} bcc={bcc} missingLabel={classification.missing} onFixAddress={fixRecipientAddress} />
          {!mvWindow && <>{!sendInFooter && composerBar}{pluginRow}{offlineNotice}</>}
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
            onChange={(e) => setBody(e.target.value)}
            placeholder={t('body_placeholder')}
            className="w-full min-h-[300px] px-4 py-3 text-sm text-foreground bg-transparent resize-y focus:outline-none font-mono"
            style={{ height: 'calc(100vh - 350px)' }}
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
                // An image goes in when its upload ends, with no event in
                // the page: a Send that waits has to see it all the same.
                if (!signatureSwapRef.current && !pluginWriteRunning() && sendAttemptRef.current) {
                  sendAttemptRef.current.userEdits += 1;
                }
              }}
              onImageUpload={handleImageUpload}
              placeholder={t('body_placeholder')}
              ariaLabel={t('body_label')}
              defaultTextStyle={composeStyle}
              toolbarPlacement={mvWindow ? (mvShowFormatting ? 'bottom' : 'hidden') : formattingVisible ? 'top' : 'hidden'}
              selectionToolbar={!mvWindow}
              onShowToolbar={mvWindow ? () => setMvShowFormatting(true) : () => setFormattingVisible(true)}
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

        {uploadWait}
        {attachmentActions.list}

        {/* Bottom footer bar for Send when composerSendFooter is active. */}
        {sendInFooter && (
          <div data-composer-footer="" data-toast-avoid="bottom" className="flex items-center gap-2 border-t border-border bg-background px-4 py-2 shrink-0">
            {sendControl}
            {offlineLabel}
          </div>
        )}

        {/* Mountain View's window keeps its bar at the bottom, led by Send. */}
        {mvWindow && <>{pluginRow}{offlineNotice}{composerBar}</>}

      {showTemplatePicker && (
        <TemplatePicker
          isOpen={showTemplatePicker}
          onClose={() => { setShowTemplatePicker(false); setTemplateAnchor(null); }}
          onSelect={handleTemplateSelect}
          accountId={composingAccountId}
          senderName={sender.fromName}
          anchorRect={templateAnchor}
          anchorRef={templateButtonRef}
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
            addTemplate({ name, subject, body: templateBody(), isHTML: !plainTextMode, category: '', isFavorite: false });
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
          testId="save-as-template"
        >
          <div className="pt-4">
            <TemplateForm
              categorySource={composingPersonalTemplates}
              initialData={{
                name: saveTemplateDetails,
                subject,
                body: templateBody(),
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
              buttonRow={templateButtonRow}
            />
          </div>
        </Dialog>
      )}

      <ContextMenu ref={sendMenu.menuRef} isOpen={showSendMenu} position={sendMenu.contextMenu.position} onClose={closeSendMenu}>
        {canScheduleSend && (
          <ContextMenuItem icon={CalendarClock} label={tMenu('schedule_send')} shortcut={formatShortcutCombo('Mod + Shift + Enter')} onClick={() => openScheduleDialog()} testId="composer-schedule-send" />
        )}
        <ComposerPluginMenuItems
          surface="composer-send-menu"
          context={sendMenuContext}
          onSelect={closeSendMenu}
          separator={canScheduleSend}
        />
      </ContextMenu>

      <ScheduleSendDialog
        isOpen={showScheduleDialog}
        onClose={() => { setShowScheduleDialog(false); setScheduleAnchor(null); }}
        // Checked before the dialog opened (openScheduleDialog); a warning
        // answered then is asked about again only after an edit.
        onSchedule={(delayedUntil) => handleSend({ delayedUntil })}
        supported={canScheduleSend}
        maxDelayedSend={composerClient?.getMaxDelayedSend(scheduleAccountId) ?? 0}
        findMaxDelayedSend={composerClient ? async () => {
          const resolved = await composerClient.resolveSendAccountId?.(sendFromEmail).catch(() => undefined);
          return composerClient.findMaxDelayedSend(resolved ?? scheduleAccountId);
        } : undefined}
        disabled={!canSend || isSending || isSavingAndClosing}
        anchorRect={scheduleAnchor}
        anchorRef={sendArrowButtonRef}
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
          const { items, accepted, delayedUntil, schedule } = sendWarnings;
          for (const key of accepted) acceptedWarningsRef.current.add(key);
          for (const warning of items) {
            if (warning.kind === 'subject') {
              if (dontAskAgain) updateSetting('emptySubjectWarningEnabled', false);
            } else if (warning.kind === 'placeholders') {
              warning.matches.forEach((p) => confirmedPlaceholdersRef.current.add(p));
              if (dontAskAgain) updateSetting('placeholderWarningEnabled', false);
            }
          }
          setSendWarnings(null);
          if (schedule) setShowScheduleDialog(true);
          else handleSend({ delayedUntil });
        }}
      />

      {saveFailureDialog}

      {attachmentActions.dialogs}
    </div>
      <ComposerPluginSidebar side="right" mode={pluginSidebars.modes.right} extraProps={pluginSidebarRightProps} width={pluginSidebars.widths.right} onWidthChange={(w) => pluginSidebars.setSideWidth('right', w)} onClose={() => pluginSidebars.close('right')} phoneView={pluginSidebars.phoneView('right')} onPhoneClose={pluginSidebars.closePhone} />
      </div>
      <ComposerSelectionMenu menu={selectionMenu} composerId={pluginComposerId} onClipboard={clipboardFromMenu} />
    </div>
    </ComposerBarCompactContext.Provider>
  );
}
