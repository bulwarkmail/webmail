"use client";

import { useConversationDrag } from "@/hooks/use-email-file-drag";
import "./email-content.css";
import React, { useState, useEffect, useLayoutEffect, useMemo, useRef, useCallback } from "react";
import { Email, Mailbox, ThreadGroup } from "@/lib/jmap/types";
import { displayText } from "@/lib/bidi";
import { emailIframeCsp, sanitizePlainTextRenderedHtml } from "@/lib/email-sanitization";
import { gateLinkClick } from "@/lib/plugin-hook-result";
import { gateAppLinkClick } from "@/lib/sidebar-app-links";
import { useGatedPageLinks } from "@/hooks/use-gated-page-links";

import { emailListDate } from "@/lib/email-date";
import { bodyCids, getRenderableHtmlBody } from "@/lib/email-body-selection";
import { findVerificationCode, verificationCodeBodyText } from "@/lib/verification-code";
import { VerificationCodeChip } from "./verification-code-chip";
import { EmailBodyFrame } from "./email-body-frame";
import { useInAppBlobPreview } from "./in-app-blob-preview";
import { StructuredMailCards } from "./structured-mail/structured-mail-cards";
import { BookingCalendarActions } from "./structured-mail/booking-calendar-actions";
import { useStructuredMail } from "./structured-mail/use-structured-mail";

import { ExternalSenderChip } from "./external-sender-chip";
import { ReceivedLabelChip } from "./received-label-chip";
import { ConversationFolderProvider, ConversationMessageChips } from "./conversation-message-chips";
import { ImportanceChip } from "./importance-chip";
import { isEmbeddedInBody, isReportPart } from "@/lib/attachment-visibility";
import { mailLanguage } from "@/lib/mail-language";
import { mailFitOptions, plainReadingMeasure } from "@/lib/mail-reading";
import { useMailReading } from "@/hooks/use-mail-reading";
import { useRemoteContentProxyBase } from "@/hooks/use-remote-content-proxy";
import { emailColorScheme, emailHasNativeDarkMode } from "@/lib/email-dark-mode";
import { buildEmailFrameDocument } from "@/lib/email-frame-document";
import { useThemeStore } from "@/stores/theme-store";
import { useShallow } from "zustand/react/shallow";
import { Avatar } from "@/components/ui/avatar";
import { useSenderWarning } from "@/hooks/use-sender-warning";
import { shownSender } from "@/lib/sender-name";
import { BreakableAddress } from "@/components/ui/breakable-address";
import { SenderCheckNotice } from "./sender-check-notice";
import { useBrandDomain } from "@/hooks/use-brand-domain";
import { Button } from "@/components/ui/button";
import { formatDate } from "@/lib/date-format";

import { cn } from "@/lib/cn";
import { domainToTrust } from "@/lib/trust-domain";
import { flagColorOf, flagStarClass } from "@/lib/flag-colors";
import { cleanMailListPreview } from "@/lib/mail-list-preview";
import { IconButton } from "@/components/ui/icon-button";
import { MailConversationSkeleton } from "@/components/boot-skeleton/mail-skeleton";
import {
  ArrowLeft,
  ChevronDown,
  ChevronUp,
  Reply,
  ReplyAll,
  Forward,
  Paperclip,
  Star,
  CalendarClock,
  Pencil,
  Trash2,
} from "@/components/icons";
import { formatScheduledSendAt } from "@/lib/scheduled-send-label";
import { useTranslations } from "next-intl";
import { useInvitationPrint } from "@/lib/print/invitation-print";
import { buildMessagePrintFields } from "./message-print-fields";
import { CONVERSATION_MESSAGE_ATTR, conversationPrintSource, focusedConversationMessageId, printConversationMessage, printLabels, useConversationPrintSource } from "./conversation-print";
import { ConversationMessageMenu, useConversationMessageSource } from "./conversation-message-menu";
import { EmailSourceView } from "./email-source-view";
import { SourceViewContext, useSourceView, useSourceViewState } from "@/hooks/use-source-view";
import { MessagePrint } from "./message-print";
import { usePrintListener, usePrinting } from "@/components/print/print-root";

import { SaveToFilesDialog, type SaveableAttachment } from "./save-to-files-dialog";
import { usePolicyStore } from "@/stores/policy-store";
import { editAccountOf, useEditAttachment } from "@/hooks/use-edit-attachment";
import { useSettingsStore } from "@/stores/settings-store";
import { densityShowsAvatar } from "@/lib/density";

import { useEmailStore } from "@/stores/email-store";
import { resolveEmailBlobContext } from "@/stores/email/routing";
import { type EmailBlobContext } from "@/stores/email/types";
import { useAuthStore } from "@/stores/auth-store";
import { useIdentityStore } from "@/stores/identity-store";
import { useAccountStore } from "@/stores/account-store";
import { isSelfSent, ownReplyAddresses } from "@/lib/reply-recipients";

import { useWopiStatus } from "@/hooks/use-wopi-status";
import { useOwnDomainAddress } from "@/hooks/use-own-domain-address";
import { emitThreadExpand } from "@/lib/plugin-thread-expand";
import { PluginSlot } from "@/components/plugins/plugin-slot";
import { PluginReaderNotices, useReaderNoticesWanted } from "./plugin-reader-notices";
import { MessageDetailsPanel } from "./message-details";
import { extractListHeaders } from "@/lib/email-headers";
import { ReaderSelectionMenu, useReaderSelectionMenu } from "./reader-selection-menu";
import { PluginActions, targetFilter, useMessageActionTarget, usePluginActions } from "@/components/plugins/plugin-actions";
import { usePluginSlotOffers } from "@/hooks/use-plugin-slot-offers";
import { useDeviceDetection } from "@/hooks/use-media-query";
import { bodyPictureParts, usePluginRenderedBody } from "@/hooks/use-plugin-rendered-body";
import { useCidBlobUrls } from "@/hooks/use-cid-blob-urls";
import { useEmailBodyHtml } from "@/hooks/use-email-body-html";
import { useDecodedEmailBody } from "@/hooks/use-decoded-email-body";
import { useSeenOnScreen } from "@/hooks/use-seen-on-screen";
import { decodedAttachmentParts, decryptedAttachmentParts, tnefDecoded } from "@/hooks/use-effective-attachments";
import { useAttachmentActions } from "@/hooks/use-attachment-actions";
import { isTnefAttachment } from "@/lib/tnef";
import { useMarkReadWhenShown } from "@/hooks/use-mark-read-when-shown";
import { useConversationExternalContent } from "./use-conversation-external-content";
import { renderConversationAttachments, type ConversationAttachment } from "./conversation-attachments";
import { openCidPartLink } from "@/lib/cid-part-link";
import { emailToReadView } from "@/lib/plugin-projection";
import { ReaderAboveQuoteSlot } from "./reader-plugin-surfaces";
import { PluginIframeSlot } from "@/components/plugins/plugin-iframe-slot";
import { PluginPhoneView } from "@/components/plugins/plugin-phone-view";
import { PluginPanelOpenEntries, usePanelEntryPluginIds } from "@/components/plugins/plugin-panel-entries";
import { onPanelRequest } from "@/lib/plugin-sandbox/panel-requests";
import { useRemoteContentBlockedByOrg } from "@/hooks/use-third-party-mode";
import { AskPlace, readerPlace } from "./mail-ask";
import { ConversationHeaderActions, type ConversationActions } from "./conversation-header-actions";
import { PhishingMarkBanner } from "./phishing-mark-banner";
import { OwnResponseBanner, hasOwnResponse } from "./own-response-banner";
import { LicenseActivationBanner } from "./license-activation-banner";
import { IS_DESKTOP_BUILD } from "@/lib/desktop/flag";
import { findBulwarkLicenseAttachment } from "@/lib/license-mail";
import { IS_LITE } from "@/lib/lite";
import { emailKeyFor } from "@/lib/thread-utils";
import { useFirstRowLimit } from "@/hooks/use-first-row-limit";
import { usePhishingMarked } from "@/hooks/use-phishing-report";
import { useDevicePolicy } from "@/hooks/use-device-policy";
import { deviceSubjectOf } from "@/lib/device-policy";
import { DEVICE_ACCOUNT_ATTR } from "@/lib/device-frame";
import { Watermark, useWatermarkText } from "@/components/device/watermark";
import { NotesAfter, NotesSummaryLine, TeamNoteArea, TeamNotesProvider } from "@/components/team-mailboxes/team-conversation";
import { TeamAssigneeLine } from "@/components/team-mailboxes/team-actions";
import { useEmailStoreApi } from "@/hooks/use-email-store-api";

export type ConversationAttachmentHandler = (
  blobId: string, name: string, type: string | undefined, source: EmailBlobContext,
) => void;

interface ThreadConversationViewProps {
  thread: ThreadGroup;
  emails: Email[];
  isLoading?: boolean;
  onBack: () => void;
  onReply?: (email: Email) => void;
  onReplyAll?: (email: Email) => void;
  onForward?: (email: Email) => void;
  /** A draft in the conversation (compose-p2-6): Edit and Discard take Reply's place. */
  onEditDraft?: (email: Email) => void;
  onDiscardDraft?: (email: Email) => void;
  /** Delete in a message's ⋮: that message alone (#2124). */
  onDeleteMessage?: (email: Email) => void;
  /** Move in a message's ⋮: that message alone, to a folder (#2703). */
  onMoveMessage?: (email: Email, mailboxId: string) => void;
  /** Tag in a message's ⋮: assign or remove one tag on that message alone (#2703). */
  onSetMessageTag?: (email: Email, tagId: string) => void;
  onDownloadAttachment?: ConversationAttachmentHandler;
  /** Routing captured when this conversation was opened. */
  blobSource?: EmailBlobContext;
  onMarkAsRead?: (emailId: string, read: boolean) => void;
  /** Role of the folder the conversation was opened from, for plugin actions limited to some folders. */
  mailboxRole?: string | null;
  /**
   * The conversation's actions in the header, on its newest message as the
   * list row offers them: Archive, Delete, Move and ⋮ with the rest.
   */
  actions?: ConversationActions;
}

export function ThreadConversationView({
  thread,
  emails,
  isLoading = false,
  onBack,
  onReply,
  onReplyAll,
  onForward,
  onEditDraft,
  onDiscardDraft,
  onDeleteMessage,
  onMoveMessage,
  onSetMessageTag,
  onDownloadAttachment,
  blobSource,
  onMarkAsRead,
  mailboxRole,
  actions,
}: ThreadConversationViewProps) {
  const t = useTranslations();
  const externalContent = useConversationExternalContent();
  // Oldest first, the newest at the bottom, as on every other layout and in
  // Gmail (mail-p2-6). The thread arrives newest first.
  const ordered = useMemo(() => oldestFirst(emails), [emails]);
  const newestId = newestReadable(ordered)?.id ?? null;
  const emailIdList = ordered.map((email) => email.id).join(',');
  // Your own messages say "me" while folded, as Gmail and Apple Mail do (mail-p3-15).
  const identities = useIdentityStore((s) => s.identities);
  const activeAccountId = useAuthStore((s) => s.activeAccountId);
  const account = useAccountStore((s) => (activeAccountId ? s.getAccountById(activeAccountId) : undefined));
  const ownEmails = useMemo(
    () => ownReplyAddresses(identities.map((i) => i.email), [account?.email, account?.username]),
    [identities, account?.email, account?.username],
  );
  const { isMobile: summaryOnPhone, isCompact: summaryOnTablet } = useDeviceDetection();
  const threadSummaryProps = useMemo(
    () => ({ threadId: thread.latestEmail.threadId ?? null, emailIds: emailIdList ? emailIdList.split(',') : [], deviceType: summaryOnPhone ? 'mobile' : summaryOnTablet ? 'tablet' : 'desktop' }),
    [thread.latestEmail.threadId, emailIdList, summaryOnPhone, summaryOnTablet],
  );

  // Track which emails are expanded (most recent by default)
  const [expandedIds, setExpandedIds] = useState<Set<string>>(new Set());
  const cardsRef = useRef<HTMLDivElement>(null);
  const scrolledThreadRef = useRef<string | null>(null);

  // Auto-expand the newest email (your own reply too) AND all unread emails
  // when the thread opens. With "Show the whole conversation" off only the
  // newest opens; the others stay rows to open one at a time.
  // A message that joins later opens by the same rule; the others stay as the
  // user left them when one is deleted or marked.
  const opensUnread = useSettingsStore((state) => state.showConversationInReader);
  const openedRef = useRef<{ key: string; known: Set<string>; newestId: string | null } | null>(null);
  useEffect(() => {
    if (ordered.length > 0) {
      const idsToExpand = new Set<string>();
      const key = `${thread.threadKey}|${opensUnread}`;
      const before = openedRef.current?.key === key ? openedRef.current : null;
      openedRef.current = { key, known: new Set([...(before?.known ?? []), ...ordered.map((email) => email.id)]), newestId };

      if (newestId && newestId !== before?.newestId) idsToExpand.add(newestId);

      // Also expand all unread emails
      if (opensUnread) {
        ordered.forEach(email => {
          if (!before?.known.has(email.id) && !email.keywords?.$seen && !email.keywords?.$draft) {
            idsToExpand.add(email.id);
          }
        });
      }

      if (!before) setExpandedIds(idsToExpand);
      else if (idsToExpand.size > 0) setExpandedIds((prev) => new Set([...prev, ...idsToExpand]));
    }
  }, [ordered, newestId, opensUnread, thread.threadKey]);

  // Once per conversation, show the newest message: it is at the bottom.
  useEffect(() => {
    const threadId = ordered[0]?.threadId ?? null;
    if (!newestId || !threadId || scrolledThreadRef.current === threadId) return;
    scrolledThreadRef.current = threadId;
    const frame = requestAnimationFrame(() => {
      cardsRef.current?.querySelector<HTMLElement>(`[data-thread-email-id="${CSS.escape(newestId)}"]`)?.scrollIntoView?.({ block: 'start' });
    });
    return () => cancelAnimationFrame(frame);
  }, [ordered, newestId]);

  // Ctrl+P while a message has the focus (a click in it) prints that
  // message alone, as its ⋮ > Print does. Otherwise the page prints as before.
  usePrintListener();
  const printing = usePrinting();
  const focusedPrintId = useMemo(
    () => (printing ? focusedConversationMessageId(cardsRef.current) : null),
    [printing],
  );
  const focusedPrint = focusedPrintId ? conversationPrintSource(focusedPrintId) : null;

  const toggleExpanded = (emailId: string) => {
    const target = ordered.find((e) => e.id === emailId);
    if (target) emitThreadExpand(target.threadId, [target], !expandedIds.has(emailId));
    setExpandedIds(prev => {
      const next = new Set(prev);
      if (next.has(emailId)) {
        next.delete(emailId);
      } else {
        next.add(emailId);
      }
      return next;
    });
  };

  // The source of one message, in the place of its body. It ends with the conversation.
  const sourceView = useSourceViewState();
  const { shownId: sourceId, close: closeSource } = sourceView;
  useEffect(() => closeSource, [thread.threadKey, closeSource]);
  // Asked for in the header, for a message that may be folded.
  useEffect(() => {
    if (sourceId) setExpandedIds((prev) => (prev.has(sourceId) ? prev : new Set(prev).add(sourceId)));
  }, [sourceId]);

  if (isLoading) {
    // The conversation's shape (the page skeleton's), with one status message.
    return (
      <div className="flex flex-col h-full bg-background" aria-busy="true">
        <span role="status" className="sr-only">{t("threads.loading")}</span>
        <MailConversationSkeleton />
      </div>
    );
  }

  return (
    <SourceViewContext.Provider value={sourceView}>
    <TeamNotesProvider email={thread.latestEmail} messages={ordered}>
    <ConversationFolderProvider emails={ordered}>
    <div data-reader-pane="" className="relative flex flex-col h-full bg-background">
      {/* Header */}
      <AskPlace at={readerPlace(thread.latestEmail)} className="border-b border-border px-4">
      <div data-plugin-list-avoid="" data-conversation-header="" className="flex items-center px-4 border-b border-border bg-background/95 backdrop-blur supports-[backdrop-filter]:bg-background/80 sticky top-0 z-10" style={{ gap: 'var(--density-item-gap)', paddingBlock: 'var(--density-header-py)' }}>
        <IconButton size="icon-lg" className="-ms-2 flex-shrink-0" onClick={onBack} label={t('email_viewer.back_to_list')}>
          <ArrowLeft />
        </IconButton>
        <div className="flex-1 min-w-0">
          {/* Two lines at most, so a long subject leaves the actions their room. */}
          <h2 className="font-semibold text-foreground break-words line-clamp-2" dir="auto" title={displayText(thread.latestEmail.subject) || undefined}>
            {displayText(thread.latestEmail.subject) || t("email_viewer.no_subject")}
          </h2>
          <p className="truncate text-xs sm:text-sm text-muted-foreground">
            {t("threads.messages_count", { count: emails.length })}
          </p>
          {/* Team mailboxes: who has the conversation's newest message, Assign and Done. */}
          <TeamAssigneeLine email={thread.latestEmail} className="mt-1" />
        </div>
        {actions && <ConversationHeaderActions email={thread.latestEmail} actions={actions} />}
      </div>
      </AskPlace>

      {/* Email Cards */}
      <div data-reader-scroll="" className="flex-1 overflow-y-auto">
        <PluginSlot name="thread-summary" className="w-full" extraProps={threadSummaryProps} />
        <NotesSummaryLine />
        {/* One row per message, split by lines as in the desktop reader. */}
        <div ref={cardsRef} className="divide-y divide-border">
          {ordered.map((email) => {
            const draft = !!email.keywords?.$draft;
            return (
            <div key={email.id} data-thread-email-id={email.id} className="scroll-mt-16">
            <EmailCard
              email={email}
              isExpanded={expandedIds.has(email.id)}
              isLatest={email.id === newestId}
              isOwn={isSelfSent(email, ownEmails)}
              allowExternal={externalContent.isAllowed(email)}
              allowDecodedExternal={externalContent.isAllowedUntrusted(email)}
              onToggleExpanded={() => toggleExpanded(email.id)}
              onAllowExternal={() => externalContent.allow(emailKeyFor(email))}
              onTrustSender={externalContent.trustSender(email)}
              onTrustDomain={externalContent.trustDomain(email)}
              trustHeldBack={externalContent.trustHeldBack(email)}
              isDraft={draft}
              onEditDraft={draft && onEditDraft ? () => onEditDraft(email) : undefined}
              onDiscardDraft={draft && onDiscardDraft ? () => onDiscardDraft(email) : undefined}
              onReply={!draft && onReply ? () => onReply(email) : undefined}
              onReplyAll={!draft && onReplyAll ? () => onReplyAll(email) : undefined}
              onForward={!draft && onForward ? () => onForward(email) : undefined}
              onDelete={!draft && !email.isScheduled && onDeleteMessage ? () => onDeleteMessage(email) : undefined}
              onMoveToMailbox={!draft && !email.isScheduled && onMoveMessage ? (mailboxId) => onMoveMessage(email, mailboxId) : undefined}
              onSetTag={!draft && !email.isScheduled && onSetMessageTag ? (tagId) => onSetMessageTag(email, tagId) : undefined}
              mailboxes={actions?.mailboxes}
              moveHeading={actions?.moveHeading}
              selectedMailbox={actions?.selectedMailbox}
              onDownloadAttachment={onDownloadAttachment}
            blobSource={blobSource}
              onMarkAsRead={onMarkAsRead}
              mailboxRole={mailboxRole}
            />
            <NotesAfter emailId={email.id} className="pt-3" />
            </div>
            );
          })}
          <TeamNoteArea messages={ordered} className="pb-2" />
        </div>
      </div>
      {focusedPrint && !focusedPrint.noPrint && <MessagePrint fields={focusedPrint.fields} />}
    </div>
    </ConversationFolderProvider>
    </TeamNotesProvider>
    </SourceViewContext.Provider>
  );
}

/** A conversation's messages from the oldest to the newest. */
export function oldestFirst(emails: Email[]): Email[] {
  return [...emails].sort((a, b) => (Date.parse(a.receivedAt) || 0) - (Date.parse(b.receivedAt) || 0));
}

/** The newest message that isn't a draft or waiting to be sent. */
export function newestReadable(ordered: Email[]): Email | undefined {
  for (let i = ordered.length - 1; i >= 0; i--) {
    const e = ordered[i];
    if (!e.keywords?.$draft && !e.isScheduled) return e;
  }
  return ordered[ordered.length - 1];
}

// Individual email card component
interface EmailCardProps {
  email: Email;
  isExpanded: boolean;
  isLatest: boolean;
  /** Sent by the user: "me" on the folded card. */
  isOwn?: boolean;
  allowExternal: boolean;
  /** Remote content of a body the message carries in an attachment (useConversationExternalContent). */
  allowDecodedExternal: boolean;
  onToggleExpanded: () => void;
  onAllowExternal: () => void;
  onTrustSender?: () => void;
  onTrustDomain?: () => void;
  trustHeldBack?: boolean;
  onReply?: () => void;
  onReplyAll?: () => void;
  onForward?: () => void;
  isDraft?: boolean;
  onEditDraft?: () => void;
  onDiscardDraft?: () => void;
  onDelete?: () => void;
  /** Move in its ⋮: this message alone (#2703). */
  onMoveToMailbox?: (mailboxId: string) => void;
  /** Tag in its ⋮: this message alone (#2703). */
  onSetTag?: (tagId: string) => void;
  mailboxes?: Mailbox[];
  moveHeading?: string;
  selectedMailbox?: string;
  onDownloadAttachment?: ConversationAttachmentHandler;
  /** Routing captured when this conversation was opened. */
  blobSource?: EmailBlobContext;
  onMarkAsRead?: (emailId: string, read: boolean) => void;
  mailboxRole?: string | null;
}

/**
 * The single reader's plugin surfaces for one message of the phone
 * conversation, mounted only while the message is unfolded: reader-header
 * on top, reader-below-subject and email-banner under the sender,
 * email-footer under the body. The props are the same as in the single
 * reader and stay stable across re-renders.
 */
function useConversationPluginProps(email: Email) {
  const headerOffers = usePluginSlotOffers('reader-header').length;
  const belowSubjectOffers = usePluginSlotOffers('reader-below-subject').length;
  const bannerOffers = usePluginSlotOffers('email-banner').length;
  const wantsView = headerOffers + belowSubjectOffers + bannerOffers > 0;
  const { isMobile, isCompact } = useDeviceDetection();
  const deviceType = isMobile ? 'mobile' : isCompact ? 'tablet' : 'desktop';
  const emailProps = useMemo(() => ({ email: wantsView ? emailToReadView(email) : null, deviceType }), [email, wantsView, deviceType]);
  const idProps = useMemo(() => ({ emailId: email.id }), [email.id]);
  const actionTarget = useMessageActionTarget(email);
  const noticesWanted = useReaderNoticesWanted();
  return { emailProps, idProps, actionTarget, noticesWanted };
}

/**
 * A message's plugin panel (email-detail-sidebar) on a phone: one plugin's
 * panel over the whole screen, opened from the message's ⋮, or by the
 * plugin (api.ui.openPanel) for the newest message.
 */
function useConversationDetailPanel(email: Email, isLatest: boolean) {
  const offers = usePluginSlotOffers('email-detail-sidebar');
  const has = offers.length > 0;
  const props = useMemo(() => (has ? { email: emailToReadView(email), selection: null, listSelection: null } : NO_DETAIL_PROPS), [email, has]);
  const entryIds = usePanelEntryPluginIds('email-detail-sidebar', props);
  const [open, setOpen] = useState<{ pluginId: string; focusRequest: number } | null>(null);
  const latest = useRef({ offers, open });
  latest.current = { offers, open };
  useEffect(() => {
    if (!isLatest) return;
    return onPanelRequest((request) => {
      if (request.slot !== 'email-detail-sidebar') return null;
      const now = latest.current;
      if (!now.offers.some((o) => o.pluginId === request.pluginId)) return null;
      const isOpen = now.open?.pluginId === request.pluginId;
      const want = request.mode === 'open' ? true : request.mode === 'close' ? false : !isOpen;
      if (want) setOpen((prev) => ({ pluginId: request.pluginId, focusRequest: (prev?.focusRequest ?? 0) + 1 }));
      else if (isOpen) setOpen(null);
      return want;
    });
  }, [isLatest]);
  const shown = open && offers.some((o) => o.pluginId === open.pluginId) ? open : null;
  const frameProps = useMemo(() => ({ ...props, focusRequest: shown?.focusRequest ?? 0 }), [props, shown?.focusRequest]);
  const view = shown ? (
    <PluginPhoneView pluginId={shown.pluginId} slot="email-detail-sidebar" onClose={() => setOpen(null)}>
      <PluginIframeSlot
        key={shown.pluginId}
        pluginId={shown.pluginId}
        slot="email-detail-sidebar"
        extraProps={frameProps}
        fill={!!offers.find((o) => o.pluginId === shown.pluginId)?.fill}
        hostShowsTitle
      />
    </PluginPhoneView>
  ) : null;
  const openFor = (pluginId: string) => setOpen((prev) => ({ pluginId, focusRequest: (prev?.focusRequest ?? 0) + 1 }));
  return { props, hasEntries: entryIds.length > 0, view, openFor };
}

const NO_DETAIL_PROPS: Record<string, unknown> = {};

function EmailCard({
  email,
  isExpanded,
  isLatest,
  isOwn = false,
  allowExternal,
  allowDecodedExternal,
  onToggleExpanded,
  onAllowExternal,
  onTrustSender,
  onTrustDomain,
  trustHeldBack,
  onReply,
  onReplyAll,
  onForward,
  isDraft = false,
  onEditDraft,
  onDiscardDraft,
  onDelete,
  onMoveToMailbox,
  onSetTag,
  mailboxes,
  moveHeading,
  selectedMailbox,
  onDownloadAttachment,
  blobSource,
  onMarkAsRead,
  mailboxRole,
}: EmailCardProps) {
  const t = useTranslations();
  const density = useSettingsStore((state) => state.density);
  const timeFormat = useSettingsStore((state) => state.timeFormat);
  const plugin = useConversationPluginProps(email);
  // The same filter PluginActions uses, so the ⋮ shows only when its menu has a plugin item.
  const readerActions = usePluginActions("reader-actions", { mailboxRole: mailboxRole ?? null, ...targetFilter(plugin.actionTarget, undefined) });
  const detailPanel = useConversationDetailPanel(email, isLatest);
  const sender = shownSender(email.from?.[0]);
  const senderWarning = useSenderWarning(email);
  const brandDomain = useBrandDomain(email);
  const formatAddress = useOwnDomainAddress();
  const isUnread = !email.keywords?.$seen;
  const isStarred = email.keywords?.$flagged;
  // The details the single reader shows behind "Show details", from the ⋮.
  const [detailsShown, setDetailsShown] = useState(false);

  const emailStore = useEmailStoreApi();
  // Mark as read when email is expanded
  useMarkReadWhenShown(email, isExpanded, onMarkAsRead);
  const { source, canViewSource } = useConversationMessageSource(email, blobSource);
  const drag = useConversationDrag(email, source, canViewSource);
  const sourceView = useSourceView();
  // Print in its own ⋮: this message alone.
  const devices = useDevicePolicy(email);
  const onPrint = devices.noPrint
    ? undefined
    : () => { printConversationMessage(email.id, printLabels((key) => t(`email_viewer.${key}`))); };

  return (
    // Unfolded, focusable by a click (tabIndex -1), so Ctrl+P knows which
    // message the user is in.
    // Its pictures follow its account's "No downloads" (DevicePolicyHost).
    <div {...(isExpanded ? { [CONVERSATION_MESSAGE_ATTR]: email.id, tabIndex: -1 } : {})} {...{ [DEVICE_ACCOUNT_ATTR]: deviceSubjectOf(email, emailStore.getState) ?? '' }} className={cn(
      "overflow-hidden bg-background outline-none",
      isUnread && !isExpanded && "start-bar [--start-bar-width:2px] [--start-bar:var(--color-primary)]"
    )}>
      {isExpanded && <PluginSlot name="reader-header" className="w-full" extraProps={plugin.emailProps} />}
      {/* Card Header - Always visible */}
      <button
        {...drag}
        onClick={onToggleExpanded}
        aria-expanded={isExpanded}
        data-plugin-list-avoid=""
        className={cn(
          "w-full flex items-start text-start transition-colors",
          !isExpanded && "hover:bg-muted/50"
        )}
        style={{ gap: 'var(--density-item-gap)', padding: 'var(--density-card-p)' }}
      >
        {densityShowsAvatar(density) && (
          <Avatar
            name={sender?.name}
            email={sender?.email}
            size="md"
            className="flex-shrink-0"
            senderWarning={senderWarning}
            brandDomain={brandDomain}
            brandExact={allowExternal}
          />
        )}
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-2 mb-0.5">
            <span dir="auto" data-conversation-sender="" className={cn(
              "font-medium truncate",
              isUnread ? "text-foreground" : "text-muted-foreground"
            )} title={isOwn && !isExpanded ? (sender?.name || sender?.email) : undefined}>
              {isOwn && !isExpanded
                ? t('email_viewer.recipient_me')
                : sender?.name || (sender?.email && formatAddress(sender.email)) || t('email_viewer.unknown_sender')}
            </span>
            <ExternalSenderChip from={email.from} accountId={email.sourceClientAccountId} interactive={false} />
            <ReceivedLabelChip email={email} />
            <ImportanceChip email={email} />
            {isDraft && (
              <span data-testid="conversation-draft-label" className="text-xs font-medium text-destructive shrink-0">
                {t('email_list.draft')}
              </span>
            )}
            {email.isScheduled && (
              <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-xs font-medium bg-primary/10 text-primary shrink-0">
                <CalendarClock className="w-3.5 h-3.5" />
                {t('sidebar.scheduled')}
              </span>
            )}
            {isStarred && (
              <Star className={cn("w-4 h-4 flex-shrink-0", flagStarClass(flagColorOf(email.keywords)))} />
            )}
            {email.hasAttachment && (
              <Paperclip className="w-4 h-4 text-muted-foreground flex-shrink-0" />
            )}
          </div>
          <ConversationMessageChips email={email} className="mb-0.5" />
          {/* The address under the name, as the reader has it. */}
          {isExpanded && sender?.email && sender.name && sender.name !== sender.email && (
            <div className="text-xs text-muted-foreground mb-0.5 break-words" data-conversation-sender-address=""><BreakableAddress text={formatAddress(sender.email)} /></div>
          )}
          <div className="text-sm text-muted-foreground">
            {email.isScheduled && email.scheduledSendAt ? (
              <span className="text-primary font-medium inline-flex items-center gap-1">
                <CalendarClock className="w-3.5 h-3.5" />
                {formatScheduledSendAt(email.scheduledSendAt, timeFormat)}
              </span>
            ) : (
              formatDate(emailListDate(email))
            )}
          </div>
          {!isExpanded && density !== 'extra-compact' && (
            <p dir="auto" className="text-sm text-muted-foreground mt-1 line-clamp-2">
              {cleanMailListPreview(email.preview) || t('email_viewer.no_preview_available')}
            </p>
          )}
        </div>
        <div className="flex-shrink-0 p-1">
          {isExpanded ? (
            <ChevronUp className="w-5 h-5 text-muted-foreground" />
          ) : (
            <ChevronDown className="w-5 h-5 text-muted-foreground" />
          )}
        </div>
      </button>

      {/* Expanded Content */}
      {isExpanded && (
        <div className="border-t border-border animate-in slide-in-from-top-2 duration-200">
          {email.isScheduled && (
            <div className="px-4 py-2 bg-primary/10 border-b border-border flex items-center gap-2 text-primary text-xs font-medium">
              <CalendarClock className="w-3.5 h-3.5 shrink-0" />
              <span>
                {t('email_viewer.scheduled_banner', { date: email.scheduledSendAt ? formatScheduledSendAt(email.scheduledSendAt, timeFormat) : '' })}
              </span>
            </div>
          )}
          {detailsShown && <ConversationMessageDetails email={email} brandDomain={brandDomain} brandExact={allowExternal} />}
          <SenderCheckNotice email={email} padding="px-4" />
          <PluginSlot name="reader-below-subject" className="w-full" extraProps={plugin.emailProps} />
          <PluginSlot name="email-banner" className="w-full" extraProps={plugin.emailProps} />
          {plugin.noticesWanted && <PluginReaderNotices email={email} padding="px-4" />}
          {canViewSource && sourceView.shownId === email.id ? (
            <EmailSourceView email={email} source={source} onClose={sourceView.close} />
          ) : (
          <ConversationEmailBody
            email={email}
            allowExternal={allowExternal}
            allowDecodedExternal={allowDecodedExternal}
            onAllowExternal={onAllowExternal}
            onTrustSender={onTrustSender}
            onTrustDomain={onTrustDomain}
            trustHeldBack={trustHeldBack}
            onDownloadAttachment={onDownloadAttachment}
            blobSource={blobSource}
          />
          )}
          <PluginSlot name="email-footer" className="w-full" extraProps={plugin.idProps} />

          {/* Action Buttons; plugin reader actions behind a "more" button, as
              in the single reader's More panel on phones. One row of equal
              buttons; where it is narrow (a phone, German "Allen antworten")
              each puts its icon over its name instead of wrapping Forward
              onto a line of its own. */}
          <div className="@container/actions px-4 pb-4 flex flex-wrap gap-2" data-conversation-message-actions="" data-plugin-list-avoid="">
            {([
              [onEditDraft, Pencil, "email_viewer.edit_draft"],
              [onDiscardDraft, Trash2, "email_composer.discard"],
              [onReply, Reply, "email_viewer.reply"],
              [onReplyAll, ReplyAll, "email_viewer.reply_all"],
              [onForward, Forward, "email_viewer.forward"],
            ] as const).map(([run, Icon, label]) => run && (
              <Button
                key={label}
                variant="outline"
                size="sm"
                onClick={(e) => {
                  e.stopPropagation();
                  run();
                }}
                className={MESSAGE_ACTION_CLASS}
              >
                <Icon className={MESSAGE_ACTION_ICON_CLASS} />
                {t(label)}
              </Button>
            ))}
            {/* One ⋮ per message: message and plugin actions share it. */}
            <ConversationMessageMenu
              email={email}
              blobSource={blobSource}
              onPrint={onPrint}
              onDelete={onDelete}
              onMoveToMailbox={onMoveToMailbox}
              onSetTag={onSetTag}
              mailboxes={mailboxes}
              moveHeading={moveHeading}
              selectedMailbox={selectedMailbox}
              onToggleDetails={() => setDetailsShown((shown) => !shown)}
              detailsShown={detailsShown}
              className="w-auto h-8 @max-md/actions:h-auto px-2 flex-shrink-0 rounded-md border border-border"
              iconClassName="w-4 h-4"
              renderExtraActions={readerActions.length > 0 || detailPanel.hasEntries ? (closeMenu) => (
                <>
                  <PluginActions
                    surface="reader-actions"
                    variant="menu"
                    context={plugin.idProps}
                    target={plugin.actionTarget}
                    mailboxRole={mailboxRole ?? null}
                    onRan={closeMenu}
                  />
                  {/* Plugins' panels beside the message: over the screen on a phone. */}
                  <PluginPanelOpenEntries
                    slot="email-detail-sidebar"
                    props={detailPanel.props}
                    variant="menu"
                    onRan={closeMenu}
                    onOpen={detailPanel.openFor}
                  />
                </>
              ) : undefined}
            />
            {detailPanel.view}
          </div>
        </div>
      )}
    </div>
  );
}

/**
 * One conversation message's details, opened from its ⋮: the panel the
 * single reader shows, scrolled into view since the ⋮ is under the body.
 */
function ConversationMessageDetails({ email, brandDomain, brandExact }: { email: Email; brandDomain?: string; brandExact?: boolean }) {
  const timeFormat = useSettingsStore((state) => state.timeFormat);
  const username = useAuthStore((state) => state.client?.getUsername());
  const hasPluginSection = usePluginSlotOffers('email-details-section').length > 0;
  const pluginEmailView = useMemo(() => (hasPluginSection ? emailToReadView(email) : null), [email, hasPluginSection]);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => { ref.current?.scrollIntoView?.({ block: "nearest" }); }, []);
  return (
    <div ref={ref} data-conversation-details="">
      <MessageDetailsPanel
        email={email}
        timeFormat={timeFormat}
        currentUserEmail={username}
        brandDomain={brandDomain}
        brandExact={brandExact}
        listHeaders={email.headers ? extractListHeaders(email.headers) : null}
        pluginEmailView={pluginEmailView}
        hasPluginSection={hasPluginSection}
        className="px-4"
      />
    </div>
  );
}

/** A conversation message's Reply, Reply all, Forward (and draft) buttons. */
const MESSAGE_ACTION_CLASS = "flex-auto px-2 whitespace-nowrap @max-md/actions:flex-1 @max-md/actions:basis-0 @max-md/actions:min-w-0 @max-md/actions:h-auto @max-md/actions:flex-col @max-md/actions:justify-start @max-md/actions:gap-1 @max-md/actions:px-1 @max-md/actions:py-2 @max-md/actions:text-2xs @max-md/actions:whitespace-normal @max-md/actions:text-center";
const MESSAGE_ACTION_ICON_CLASS = "w-4 h-4 me-1.5 shrink-0 @max-md/actions:me-0";

interface ConversationEmailBodyProps {
  email: Email;
  allowExternal: boolean;
  /**
   * The user loaded remote content for this message. Unlike a sender's
   * trust, that covers a winmail.dat's or an attached message's body shown
   * in place of the message's own (useConversationExternalContent's
   * isAllowedUntrusted); the "allow" policy covers it too.
   */
  allowDecodedExternal?: boolean;
  onAllowExternal: () => void;
  onTrustSender?: () => void;
  onTrustDomain?: () => void;
  /** A check speaks against the address of a sender the user trusts: this message asks, under "block" too. */
  trustHeldBack?: boolean;
  onDownloadAttachment?: ConversationAttachmentHandler;
  /** Routing captured when this conversation was opened. */
  blobSource?: EmailBlobContext;
  /** Padding around the body; the phone card's density padding by default. */
  bodyStyle?: React.CSSProperties;
  className?: string;
  /** Shown inside the reader's message card, whose colour mail in the app's colours takes. */
  onCard?: boolean;
}

/**
 * The attachments a conversation message shows under its body. Parts the
 * body embeds via cid: stay out while the user hides inline images, and the
 * report parts of a bounce or read receipt never show. Shown as plain text,
 * the body embeds nothing, not even the images declared inline.
 */
export function conversationVisibleAttachments(email: Email, hideInlineImageAttachments: boolean, plainText: boolean) {
  const attachments = (email.attachments ?? []).filter(att => !isReportPart(att.type));
  if (!hideInlineImageAttachments) return attachments;
  const cids = bodyCids(email);
  return attachments.filter(att => !isEmbeddedInBody(att, cids, attachments, { plainText }));
}

/**
 * One conversation message's body: the remote-content banner, the sanitized
 * body in a sandboxed iframe and its attachments. Shared by the phone thread
 * view and Mountain View's expanded conversation messages.
 */
export function ConversationEmailBody({
  email,
  allowExternal: externalAllowed,
  allowDecodedExternal = false,
  onAllowExternal,
  onTrustSender,
  onTrustDomain,
  trustHeldBack = false,
  onDownloadAttachment,
  blobSource,
  bodyStyle,
  className,
  onCard = false,
}: ConversationEmailBodyProps) {
  const emailStore = useEmailStoreApi();
  const remoteBlockedByOrg = useRemoteContentBlockedByOrg(email.sourceClientAccountId);
  const t = useTranslations();
  const resolvedTheme = useThemeStore((state) => state.resolvedTheme);
  const activeThemeId = useThemeStore((state) => state.activeThemeId);
  const mailAttachmentAction = useSettingsStore((state) => state.mailAttachmentAction);
  // The device policies of the message's own account (Organisation > Devices).
  const devices = useDevicePolicy(email);
  const downloadsOffRef = useRef(devices.noDownloads);
  downloadsOffRef.current = devices.noDownloads;
  // The message for the download policy, read when a link in its body is clicked.
  const emailRef = useRef(email);
  emailRef.current = email;
  const watermark = useWatermarkText(email);
  const wopiStatus = useWopiStatus(true);
  const hideInlineImageAttachments = useSettingsStore((state) => state.hideInlineImageAttachments);
  const emailAlwaysLightMode = useSettingsStore((state) => state.emailAlwaysLightMode);
  const plainTextFont = useSettingsStore((state) => state.plainTextFont);
  const attachmentActions = useSettingsStore((state) => state.attachmentActions);
  const reading = useMailReading({ wide: onCard });
  // No dark recolouring in a forced-colours mode: the browser maps the mail
  // to the user's colours itself.
  const isDark = resolvedTheme === 'dark' && !emailAlwaysLightMode && !reading.forcedColors && !reading.overrideStyles;
  const appFontSources = reading.fontSources.join(' ');
  // Allowed remote pictures load through this server when the admin turned
  // that on (#1021); the frame's CSP then names only that folder.
  const remoteProxyBase = useRemoteContentProxyBase();
  const showVerificationCodes = useSettingsStore((state) => state.showVerificationCodes);
  const verificationCode = useMemo(
    () => (showVerificationCodes ? findVerificationCode(email.subject, verificationCodeBodyText(email)) : null),
    // A keyword change replaces the email object; only another body needs another look.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [showVerificationCodes, email.id, email.subject, email.bodyValues],
  );
  const { client, isDemoMode } = useAuthStore(useShallow((state) => ({
    client: state.client, revision: state.connectedAccountsRevision, isDemoMode: state.isDemoMode,
  })));
  const fallbackSource = useEmailStore(useShallow(() => resolveEmailBlobContext(emailStore.getState, email, client)));
  const source = blobSource ?? fallbackSource;
  const { client: blobClient, accountId } = source;
  const editAccount = source.clientAccountId ?? editAccountOf(email, emailStore.getState);
  const { canEdit: canEditAttachment, edit: editAttachment } = useEditAttachment(editAccount);
  // Save to Files, as in the reader (email-viewer): the login's own mail or a
  // shared or group account of it, whose blob is copied over. Not with
  // downloads off: the copy in Files would get around the policy.
  const filesFeatureEnabled = usePolicyStore((s) => s.isFeatureEnabled('filesEnabled'));
  const canSaveToFiles = filesFeatureEnabled && !!client && blobClient === client && !!client.supportsFiles?.() && !devices.noDownloads;
  const [saveToFilesTarget, setSaveToFilesTarget] = useState<SaveableAttachment | null>(null);
  // Reported as phishing: a banner, links off, no cards (as in the reader).
  const phishingMarked = usePhishingMarked(email);
  // A part held as a Blob, shown in the app where no window of its own opens (#865).
  const { show: showInApp, preview: inAppPreview } = useInAppBlobPreview(email, phishingMarked);
  // Booking, parcel and order cards; only an expanded message mounts this body.
  const structuredCards = useStructuredMail(phishingMarked ? null : email, source);
  const pluginBody = usePluginRenderedBody(email);
  // Inline cid: images as blob: URLs, the decrypted parts in place of the message's.
  const { urls: cidBlobUrls, parts: cidParts } = useCidBlobUrls(blobClient, accountId, email.id, bodyPictureParts(email, pluginBody), pluginBody.attachments);
  // The plugin can't vouch for its body: external content stays off, whatever was allowed.
  const allowExternal = externalAllowed && !pluginBody.blockExternal;
  // A winmail.dat's or an attached message's body and parts, decoded as the
  // reader does, once this message is on screen: a conversation opens with
  // all its unread messages unfolded, and a sender decides how many of them
  // carry such a part, and how big.
  const bodyRootRef = useRef<HTMLDivElement>(null);
  const carriesDecodable = !!email.attachments?.some((att) => isTnefAttachment(att.name, att.type) || (att.type === 'message/rfc822' && !!att.blobId));
  const bodyOnScreen = useSeenOnScreen(bodyRootRef, carriesDecodable);
  const decoded = useDecodedEmailBody(email, blobClient, accountId, bodyOnScreen);
  // Its From line is text the message brings along: no sender's trust covers its remote content.
  const externalContentPolicy = useSettingsStore((state) => state.externalContentPolicy);
  const decodedExternalAllowed = allowExternal && (externalContentPolicy === 'allow' || allowDecodedExternal);
  // Shown in place of the message's own body.
  const decodedBodyShown = !pluginBody.html && !pluginBody.text
    && !!(decoded.tnefHtml || decoded.tnefText || decoded.embeddedHtml || decoded.embeddedText);
  // What the user allowed for this message, as it applies to the body shown.
  const bodyExternalAllowed = decodedBodyShown ? decodedExternalAllowed : allowExternal;
  // reader-above-quote: the body the quote was collapsed in, once it is on screen.
  const [htmlBodyEl, setHtmlBodyEl] = useState<HTMLElement | null>(null);
  const [plainBodyEl, setPlainBodyEl] = useState<HTMLDivElement | null>(null);
  const selectionMenu = useReaderSelectionMenu();
  const wantsQuoteSlot = usePluginSlotOffers('reader-above-quote').length > 0;
  const quoteSlotProps = useMemo(
    () => ({ email: wantsQuoteSlot ? emailToReadView(email) : null }),
    [email, wantsQuoteSlot],
  );

  // The body as the reader turns it into HTML: its sanitizer and remote-content
  // blocking, a crypto plugin's body in place of the message's own (#797).
  // "Show mail as plain text" (Settings > Accessibility): the message's own
  // text/plain part, or a readable conversion of the HTML.
  const mailViewMode = useSettingsStore((state) => state.mailViewMode);
  const { body, shown: emailContent, partlySigned } = useEmailBodyHtml({
    email,
    cidUrls: cidBlobUrls,
    blockExternal: !allowExternal,
    decodedBlockExternal: !decodedExternalAllowed,
    proxyBase: remoteProxyBase,
    decoded: {
      pluginHtml: pluginBody.html,
      pluginText: pluginBody.text,
      tnefHtml: decoded.tnefHtml,
      tnefText: decoded.tnefText,
      embeddedHtml: decoded.embeddedHtml,
      embeddedText: decoded.embeddedText,
    },
    plainView: mailViewMode === 'plain',
    phishing: phishingMarked,
  });
  const hasBlockedContent = body.blockedContent === true;

  // The desktop viewer's rule, shared through lib/attachment-visibility.ts so
  // the two views cannot drift apart.
  // A winmail.dat that gave up its content is replaced by its parts; those
  // and an attached message's parts open from their bytes, under the same
  // attachment setting and device policy as in the reader.
  const tnefShownApart = tnefDecoded(decoded.tnefHtml, decoded.tnefText, decoded.tnefAttachments);
  // The decrypted parts of an encrypted message take the place of its packaging.
  const decryptedShown = pluginBody.opened;
  const decryptedParts = useMemo(
    () => decryptedAttachmentParts(pluginBody.attachments, pluginBody.html, hideInlineImageAttachments && mailViewMode !== 'plain'),
    [pluginBody.attachments, pluginBody.html, hideInlineImageAttachments, mailViewMode],
  );
  const decodedParts = useMemo(
    () => (decryptedShown
      ? decryptedParts
      : [...decodedAttachmentParts(decoded.tnefAttachments, decoded.embeddedAttachments), ...decryptedParts]),
    [decryptedShown, decryptedParts, decoded.tnefAttachments, decoded.embeddedAttachments],
  );
  const visibleAttachments = useMemo<ConversationAttachment[]>(
    () => [
      ...(decryptedShown ? [] : conversationVisibleAttachments(email, hideInlineImageAttachments, mailViewMode === 'plain'))
        .filter((att) => !tnefShownApart || !isTnefAttachment(att.name, att.type)),
      ...decodedParts.map((part) => ({ name: part.name ?? undefined, type: part.type, size: part.size, decoded: part })),
    ],
    [email, hideInlineImageAttachments, mailViewMode, tnefShownApart, decryptedShown, decodedParts],
  );
  const openDecodedPart = useAttachmentActions({
    email, attachments: decodedParts, blobClient, blobAccountId: accountId, downloadsOff: devices.noDownloads, showInApp,
  }).open;
  const [attachmentsExpanded, setAttachmentsExpanded] = useState(false);
  const attachmentRow = useFirstRowLimit(visibleAttachments.length, !attachmentsExpanded);
  const attachmentLimit = attachmentsExpanded ? null : attachmentRow.limit;
  const shownAttachments = attachmentLimit === null ? visibleAttachments : visibleAttachments.slice(0, attachmentLimit);
  const hiddenAttachments = attachmentLimit === null ? [] : visibleAttachments.slice(attachmentLimit);

  // Render the sanitized HTML body inside a sandboxed iframe so a malicious
  // (or accidentally-bypassed) email cannot inject styles/scripts/forms into
  // the host page. CSP <meta> is defense-in-depth in case the sanitizer ever
  // emits a <script> tag through a parser quirk.
  const iframeRef = useRef<HTMLIFrameElement>(null);
  // The body's language for screen readers (see mailLanguage), and a frame
  // title that tells this message from the others in the conversation.
  const bodyLanguage = useMemo(() => mailLanguage(email, getRenderableHtmlBody(email)), [email]);
  const frameSender = shownSender(email.from?.[0]);
  const frameTitle = displayText(email.subject)
    ? t('email_viewer.frame_title', { subject: displayText(email.subject) })
    : t('email_viewer.frame_title_from', { sender: frameSender?.name || frameSender?.email || t('email_viewer.unknown_sender') });
  // A mail with its own dark styles gets them in the dark theme (emailColorScheme).
  const ownDarkStyles = useMemo(() => emailContent.isHtml && emailHasNativeDarkMode(emailContent.html), [emailContent.isHtml, emailContent.html]);
  const emailIframeSrcDoc = useMemo(() => {
    if (!emailContent.isHtml || !emailContent.html) return '';
    // Strict while external content is blocked: the network-level backstop
    // for whatever the DOM walk above cannot see.
    const csp = emailIframeCsp(emailContent.externalBlocked, appFontSources ? appFontSources.split(' ') : [], remoteProxyBase);
    // Colours are rewritten after load (applyEmailDarkMode in handleIframeLoad).
    return buildEmailFrameDocument({
      html: emailContent.html,
      hasStyleTag: false,
      csp,
      lang: bodyLanguage,
      readingKey: reading.frameKey,
      readingCss: reading.frameCss,
      ownText: reading.ownText,
      recolorDark: isDark,
      ownDarkStyles,
      surfaceId: activeThemeId,
      // The card around the frame gives the body its gutter.
      spacing: 'edge',
      noPrint: devices.noPrint,
      noDownloads: devices.noDownloads,
    });
  }, [emailContent.isHtml, emailContent.html, emailContent.externalBlocked, isDark, ownDarkStyles, activeThemeId, bodyLanguage, reading.frameKey, reading.frameCss, reading.ownText, appFontSources, remoteProxyBase, devices.noPrint, devices.noDownloads]);
  useLayoutEffect(() => { setHtmlBodyEl(null); }, [emailIframeSrcDoc]);
  // One object per body: React writes innerHTML again whenever this object
  // changes, dropping whatever was mounted in the body.
  const plainBodyHtml = useMemo(
    () => ({ __html: sanitizePlainTextRenderedHtml(emailContent.html) }),
    [emailContent.html],
  );
  // Its links meet the link check also from the browser's menu and a drag.
  useGatedPageLinks(emailContent.isHtml ? null : plainBodyEl, plainBodyHtml, email.id);

  // A cid: part's link goes through the attachment gate, and the download policy with it.
  const openCidLink = useCallback((href: string) => {
    openCidPartLink(href, cidParts.get(href), {
      preview: useSettingsStore.getState().mailAttachmentAction === 'preview',
      downloadsOff: downloadsOffRef.current,
      subject: emailRef.current,
      showInApp: (part) => showInApp({ name: part.name, downloadName: part.name, blob: part.blob, contentType: part.type || part.blob.type }),
    });
  }, [cidParts, showInApp]);
  const onFrameReady = useCallback((doc: Document) => setHtmlBodyEl(doc.body), []);
  // Phones always fit wide mail; any screen with "Fit wide mail" on.
  const fit = useMemo(
    () => ({ ...(reading.fitWidth ? mailFitOptions(true, true) : {}), readingMeasure: reading.comfortableWidth }),
    [reading.fitWidth, reading.comfortableWidth],
  );

  // Print in the message's ⋮, and Ctrl+P while it has the focus, print this
  // message alone, as it shows here, in the reader's single-message layout.
  const printTimeFormat = useSettingsStore((state) => state.timeFormat);
  const invitationPrint = useInvitationPrint(email.id);
  useConversationPrintSource(email.id, () => ({
    fields: buildMessagePrintFields({
      email,
      html: emailContent.html,
      isHtml: emailContent.isHtml,
      attachments: visibleAttachments,
      invitation: invitationPrint,
      remoteProxyBase,
      timeFormat: printTimeFormat,
      noSubject: t('email_viewer.no_subject'),
      unknownSender: t('email_viewer.unknown_sender'),
      partlySigned: t('email_viewer.partly_signed'),
    }),
    externalBlocked: !bodyExternalAllowed,
    remoteProxyBase,
    watermark,
    noPrint: devices.noPrint,
    // For printing the whole conversation, which sanitizes every body again
    // under one remote-content rule: the body shown in place of an empty one.
    decoded: decodedBodyShown
      ? {
        html: decoded.tnefHtml || (decoded.tnefText ? null : decoded.embeddedHtml),
        text: decoded.tnefHtml ? null : decoded.tnefText || (decoded.embeddedHtml ? null : decoded.embeddedText),
        attachments: visibleAttachments,
      }
      : null,
  }));

  const licenseAttachment = !IS_LITE && !IS_DESKTOP_BUILD && !isDemoMode && !phishingMarked && !email.keywords?.$draft && !email.isScheduled
    ? findBulwarkLicenseAttachment(email, visibleAttachments)
    : null;

  return (
    <div ref={bodyRootRef} className={className}>
      {/* A security warning first, so it is read before a file is opened. */}
      {phishingMarked && <PhishingMarkBanner className="px-4" />}
      {/* Attachments: right under the message's header and its security
          warning, above the other notices and the body, on one line; the
          rest behind "Show N more". Inline images stay in the body, so a
          message with only those has none. */}
      {renderConversationAttachments({
         accountId, attachmentRow, attachmentsExpanded, blobClient, bodyStyle, canEditAttachment,
         // Its button can be turned off on Settings > Reading, as on the reader's tiles.
         canSaveToFiles: canSaveToFiles && attachmentActions.includes('saveToFiles'),
         devices, editAccount, editAttachment, email, hiddenAttachments, mailAttachmentAction, onDownloadAttachment,
         openDecodedPart, phishingMarked, setAttachmentsExpanded, setSaveToFilesTarget, shownAttachments, source, t,
         visibleAttachments, wopiStatus,
      })}
      {partlySigned && (
        <div className="px-4 py-2 bg-muted/50 flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-sm" data-testid="partly-signed-notice">
          <span className="text-muted-foreground min-w-0 flex-1 basis-48">{t("email_viewer.partly_signed")}</span>
          {partlySigned.showAll && (
            <Button
              variant="ghost"
              size="sm"
              className="h-auto min-h-9 py-1.5 text-start"
              onClick={(e) => {
                e.stopPropagation();
                partlySigned.showAll?.();
              }}
            >
              {t("email_viewer.partly_signed_show_all")}
            </Button>
          )}
        </div>
      )}
      {/* External content warning */}
      {hasBlockedContent && !bodyExternalAllowed && !pluginBody.blockExternal && emailContent.isHtml && (
        // The actions go under the text, and the second one under the
        // first, where they don't fit beside it (a phone, long languages):
        // squeezed into the row, their labels broke into narrow columns.
        <div className="px-4 py-2 bg-muted/50 flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-sm" data-testid="external-content-notice">
          <span className="text-muted-foreground min-w-0 flex-1 basis-48">
            {remoteBlockedByOrg ? t("third_party.remote_content_blocked") : t("email_viewer.external_content_warning")}
          </span>
          {!remoteBlockedByOrg && (
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            {/* As in the reader: "block" means no load per message, except where the user's trust in the sender didn't count. */}
            {(externalContentPolicy === 'ask' || (trustHeldBack && !decodedBodyShown)) && (
            <Button
              variant="ghost"
              size="sm"
              className="h-auto min-h-9 py-1.5 text-start"
              onClick={(e) => {
                e.stopPropagation();
                onAllowExternal();
              }}
            >
              {t("email_viewer.load_external_content")}
            </Button>
            )}
            {onTrustSender && !decodedBodyShown && (
              <Button
                variant="ghost"
                size="sm"
                className="h-auto min-h-9 py-1.5 text-start"
                onClick={(e) => {
                  e.stopPropagation();
                  onTrustSender();
                }}
              >
                {t("email_viewer.trust_sender")}
              </Button>
            )}
            {onTrustDomain && !decodedBodyShown && (
              <Button
                variant="ghost"
                size="sm"
                className="h-auto min-h-9 py-1.5 text-start"
                onClick={(e) => {
                  e.stopPropagation();
                  onTrustDomain();
                }}
              >
                {t("email_viewer.trust_domain", { domain: domainToTrust(email.from?.[0]?.email) ?? '' })}
              </Button>
            )}
          </div>
          )}
        </div>
      )}
      {hasOwnResponse(email) && <OwnResponseBanner email={email} blobSource={source} className="border-b-0 bg-muted/50 px-4 sm:px-4" />}
      {licenseAttachment && (
        <LicenseActivationBanner
          key={emailKeyFor(email)}
          attachment={licenseAttachment}
          blobClient={blobClient}
          blobAccountId={accountId}
          wrapperClassName="border-b-0 bg-muted/50"
          className="px-4 lg:px-4"
        />
      )}

      {verificationCode && (
        <div className="flex" style={{ paddingInline: 'var(--density-card-p)', paddingTop: 'var(--density-card-p)' }}>
          <VerificationCodeChip code={verificationCode} className="py-1 text-sm" />
        </div>
      )}

      {structuredCards.length > 0 && (
        // Aligned with the body: its own padding on the phone card, the
        // caller's (className) in Mountain View.
        <div style={bodyStyle ? { paddingTop: '0.5rem', paddingBottom: '0.25rem' } : { paddingInline: 'var(--density-card-p)', paddingTop: 'var(--density-card-p)' }}>
          {/* No product images when the mail is shown as plain text. */}
          <StructuredMailCards
            cards={structuredCards}
            email={email}
            allowRemoteImages={bodyExternalAllowed && mailViewMode !== 'plain'}
            calendarActions={(booking) => <BookingCalendarActions booking={booking} email={email} />}
          />
        </div>
      )}

      {/* Email Body */}
      <div className="relative" style={bodyStyle ?? { padding: 'var(--density-card-p)' }}>
        <Watermark text={watermark} />
        {emailContent.isHtml ? (
          <EmailBodyFrame
            frameRef={iframeRef}
            srcDoc={emailIframeSrcDoc}
            title={frameTitle}
            emailId={email.id}
            style={{ minHeight: '60px', colorScheme: emailColorScheme(isDark, ownDarkStyles) }}
            printable={!devices.noPrint}
            recolorDark={isDark}
            ownDarkStyles={ownDarkStyles}
            remoteContentAllowed={!emailContent.externalBlocked}
            reading={reading}
            fit={fit}
            downloadsOffRef={downloadsOffRef}
            selectionMenu={selectionMenu}
            onCidLink={openCidLink}
            cidParts={cidParts}
            onReady={onFrameReady}
          />
        ) : (
          <div
            ref={setPlainBodyEl}
            // Its own direction, as in the reader: English text in an Arabic
            // UI read "1+" and ".change".
            dir="auto"
            lang={bodyLanguage ?? undefined}
            className={cn(
              "prose prose-sm max-w-none",
              !emailAlwaysLightMode && "dark:prose-invert",
              "prose-p:my-2 prose-headings:my-3",
              "prose-a:text-primary prose-a:no-underline hover:prose-a:underline",
              "[&_table]:border-collapse [&_td]:p-2 [&_th]:p-2",
              "[&_img]:max-w-full [&_img]:h-auto"
            )}
            style={{ whiteSpace: 'pre-wrap', ...(plainTextFont === 'mono' && { fontFamily: 'ui-monospace, "SF Mono", Consolas, monospace' }), fontSize: reading.plainFontSize(13), ...(reading.comfortableWidth && { maxWidth: plainReadingMeasure(plainTextFont === 'mono'), marginInline: 'auto' }) }}
            data-plugin-source="email-body"
            data-email-id={email.id}
            onContextMenu={(e) => selectionMenu.onElementContextMenu(e, email.id)}
            // A plain-text body renders in the page, not the iframe: its
            // links go through the link check here.
            onClick={(e) => gateAppLinkClick(e, { emailId: email.id })}
            onAuxClick={(e) => gateLinkClick(e, { emailId: email.id })}
            dangerouslySetInnerHTML={plainBodyHtml}
          />
        )}
        <ReaderSelectionMenu menu={selectionMenu} />
        <ReaderAboveQuoteSlot
          root={emailContent.isHtml ? htmlBodyEl : plainBodyEl}
          frame={emailContent.isHtml ? iframeRef.current : null}
          extraProps={quoteSlotProps}
          version={emailContent.html}
        />
      </div>

      {canSaveToFiles && client && saveToFilesTarget && (
        <SaveToFilesDialog attachment={saveToFilesTarget} client={client} blobAccountId={accountId} onClose={() => setSaveToFilesTarget(null)} />
      )}
      {inAppPreview}
    </div>
  );
}
