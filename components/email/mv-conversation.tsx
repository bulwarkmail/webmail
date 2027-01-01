"use client";

import { useConversationDrag } from "@/hooks/use-email-file-drag";
import { Fragment, useState, useEffect, useMemo, useRef } from "react";
import { Email, ContactCard } from "@/lib/jmap/types";
import { ConversationMessageMenu, useConversationMessageSource } from "./conversation-message-menu";
import type { Mailbox } from "@/lib/jmap/types";
import { EmailSourceView } from "./email-source-view";
import { useSourceView } from "@/hooks/use-source-view";
import { CONVERSATION_MESSAGE_ATTR, printConversationMessage, printLabels } from "./conversation-print";
import { Avatar } from "@/components/ui/avatar";
import { type MessageActionKey } from "./message-actions";
import { useMessageActionShortcut } from "./message-action-shortcuts";
import { cn } from "@/lib/cn";
import { shownSender } from "@/lib/sender-name";
import { formatDate, formatDateTime, formatRelativeAgo } from "@/lib/date-format";
import { cleanMailListPreview } from "@/lib/mail-list-preview";
import { getEffectiveTimeZone, getWallClock } from "@/lib/timezone";
import { formatScheduledSendAt } from "@/lib/scheduled-send-label";
import { emailListDate } from "@/lib/email-date";
import { extractListHeaders } from "@/lib/email-headers";
import { emailToReadView, readViewWith } from "@/lib/plugin-projection";
import {
  Reply,
  ReplyAll,
  Forward,
  ChevronLeft,
  ChevronRight,
  CalendarClock,
} from "@/components/icons";
import { useTranslations } from "next-intl";
import { useAuthStore } from "@/stores/auth-store";
import { type EmailBlobContext } from "@/stores/email/types";
import { readability } from "@/lib/plugin-sandbox/assistant/b.projection";
import { ExternalSenderChip } from "./external-sender-chip";
import { NotesAfter, useHasNotesAfter } from "@/components/team-mailboxes/team-conversation";
import { ReceivedLabelChip } from "./received-label-chip";
import { ConversationMessageChips } from "./conversation-message-chips";
import { ImportanceChip } from "./importance-chip";
import { SenderCheckNotice } from "./sender-check-notice";
import { SenderNameLine } from "./sender-name-line";
import { useDevicePolicy } from "@/hooks/use-device-policy";
import { ConversationEmailBody, type ConversationAttachmentHandler } from "./thread-conversation-view";
import { PluginReaderNotices, useReaderNoticesWanted } from "./plugin-reader-notices";
import { useConversationExternalContent } from "./use-conversation-external-content";
import { useMarkReadWhenShown } from "@/hooks/use-mark-read-when-shown";
import { usePluginSlotOffers } from "@/hooks/use-plugin-slot-offers";
import { useSenderWarning } from "@/hooks/use-sender-warning";
import { usePluginSender } from "@/hooks/use-plugin-sender";
import { useBrandDomain, useBrandLogo } from "@/hooks/use-brand-domain";
import { emailKeyFor } from "@/lib/thread-utils";
import { BrandVerifiedBadge } from "@/components/email/brand-verified-badge";
import { MessageDetailsPanel, MessageRecipientsLine } from "./message-details";

/**
 * The time on a Mountain View sender line, followed by how long ago it was:
 * "12:16 (3 minutes ago)" today, "Oct 10, 2026, 20:33 (2 days ago)" before.
 */
function mvSenderDate(date: Date | string, timeFormat: '12h' | '24h'): string {
  const d = typeof date === 'string' ? new Date(date) : date;
  // "Today" in the time zone setting, the zone the time and the relative
  // part are shown in, not the browser's (#1259).
  const zone = getEffectiveTimeZone();
  const day = Number.isNaN(d.getTime()) ? null : getWallClock(d, zone);
  const now = getWallClock(new Date(), zone);
  const today = !!day && day.year === now.year && day.month === now.month && day.day === now.day;
  const when = today
    ? formatDateTime(d, timeFormat)
    : formatDateTime(d, timeFormat, { year: 'numeric', month: 'short', day: 'numeric' });
  const ago = formatRelativeAgo(d);
  return ago ? `${when} (${ago})` : when;
}

/**
 * The date on a conversation message in the default layout: the time today,
 * "Oct 21, 13:40" this year, "Oct 21, 2025" before. The full date is on hover.
 */
export function conversationShortDate(date: Date | string, timeFormat: '12h' | '24h', now: Date = new Date()): string {
  const d = typeof date === 'string' ? new Date(date) : date;
  const zone = getEffectiveTimeZone();
  const day = Number.isNaN(d.getTime()) ? null : getWallClock(d, zone);
  const today = getWallClock(now, zone);
  if (day && day.year === today.year && day.month === today.month && day.day === today.day) return formatDateTime(d, timeFormat);
  if (day && day.year === today.year) return formatDateTime(d, timeFormat, { month: 'short', day: 'numeric' });
  return formatDateTime(d, timeFormat, { year: 'numeric', month: 'short', day: 'numeric', dateOnly: true });
}

function conversationFullDate(date: Date | string, timeFormat: '12h' | '24h'): string {
  return formatDateTime(date, timeFormat, { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' });
}

/**
 * How a conversation opens around the open message (mail-p2-4): its unread
 * messages unfolded, as Gmail does, and the newest one too, also when it is
 * your own reply. The open message folds when a newer one is shown and it had
 * been read already. Drafts and messages still waiting to be sent are never
 * "the newest".
 */
export function conversationOpenPlan(conversation: Email[], openId: string): { expanded: string[]; foldOpen: boolean; newestId: string | null } {
  const expanded = conversation.filter((e) => e.id !== openId && !e.keywords?.$seen).map((e) => e.id);
  const open = conversation.find((e) => e.id === openId);
  const candidates = conversation.filter((e) => !e.keywords?.$draft && !e.isScheduled && !e.sentEcho);
  const newest = candidates[candidates.length - 1];
  if (!open || !newest || newest.id === openId) return { expanded, foldOpen: false, newestId: null };
  if (!expanded.includes(newest.id)) expanded.push(newest.id);
  return { expanded, foldOpen: !!open.keywords?.$seen, newestId: newest.id };
}

/**
 * The reading pane's scroll position that shows the message being answered
 * above a docked reply: its end at the pane's bottom edge, or its start at
 * the top when the whole message doesn't fit.
 */
export function replyScrollTop(pane: HTMLElement, end: HTMLElement, start: HTMLElement | null): number {
  const paneTop = pane.getBoundingClientRect().top;
  const endY = end.getBoundingClientRect().top - paneTop + pane.scrollTop;
  const startY = start ? start.getBoundingClientRect().top - paneTop + pane.scrollTop : 0;
  const toEnd = endY - pane.clientHeight;
  return Math.max(0, startY > toEnd ? toEnd : startY);
}

/** A button's tooltip with the key the menus and the shortcut help show (mail-p2-13). */
function useKeyTip() {
  const shortcut = useMessageActionShortcut();
  return (label: string, action: MessageActionKey) => {
    const key = shortcut(action);
    return key ? `${label} (${key})` : label;
  };
}

export function ConversationDate({ date, timeFormat, variant, className }: { date: string; timeFormat: '12h' | '24h'; variant: 'mv' | 'list' | 'short'; className?: string }) {
  const shown = variant === 'mv' ? mvSenderDate(date, timeFormat) : variant === 'list' ? formatDate(date) : conversationShortDate(date, timeFormat);
  return (
    <time dateTime={date} title={conversationFullDate(date, timeFormat)} className={cn("text-xs text-muted-foreground whitespace-nowrap", className ?? "ms-auto ps-2")} data-conversation-date="">
      {/* In the browser's language, which can run the other way than the interface's. */}
      <bdi>{shown}</bdi>
    </time>
  );
}

/**
 * One message of a Mountain View conversation, folded to its sender, date and
 * snippet. Clicking it unfolds the message in place.
 */
export function MvConversationCard({ email, onOpen, timeFormat, compact, shortDates, blobSource, showTags = true }: { email: Email; blobSource?: EmailBlobContext; onOpen?: (email: Email) => void; timeFormat: '12h' | '24h'; compact?: boolean; shortDates?: boolean; showTags?: boolean }) {
  const tSidebar = useTranslations('sidebar');
  // A plugin may show another sender than From (onSenderResolve, #633).
  const pluginSender = usePluginSender(email);
  const sender = shownSender(pluginSender ?? email.from?.[0]);
  const senderWarning = useSenderWarning(email);
  // A brand logo vouches for From's domain, not for a sender a plugin shows.
  const { brandDomain, brandExact } = useBrandLogo(pluginSender ? undefined : email);
  const unread = !email.keywords?.$seen;
  const { source, canViewSource } = useConversationMessageSource(email, blobSource);
  const drag = useConversationDrag(email, source, canViewSource);
  return (
    <button
      type="button"
      onClick={() => onOpen?.(email)}
      {...drag}
      data-mv-conversation-card=""
      data-plugin-list-avoid=""
      data-email-id={email.id}
      className={cn("w-full flex items-start py-3 border-t border-border text-start hover:bg-muted/40 transition-colors", compact ? "gap-3 px-4" : "gap-4 px-6")}
    >
      <Avatar name={sender?.name} email={sender?.email} size="md" className="w-10 h-10 flex-shrink-0" senderWarning={senderWarning} brandDomain={brandDomain} brandExact={brandExact} />
      <span className="flex-1 min-w-0">
        <span className="flex items-baseline gap-2">
          <span dir="auto" className={cn("text-sm truncate", unread ? "font-bold" : "font-semibold")}>
            {sender?.name || sender?.email || ''}
          </span>
          {email.isScheduled && (
            <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-2xs font-medium bg-primary/10 text-primary shrink-0">
              <CalendarClock className="w-3 h-3" />
              {email.scheduledSendAt ? formatScheduledSendAt(email.scheduledSendAt, timeFormat) : tSidebar('scheduled')}
            </span>
          )}
          <ConversationDate date={emailListDate(email)} timeFormat={timeFormat} variant={compact ? 'list' : shortDates ? 'short' : 'mv'} />
        </span>
        <ConversationMessageChips email={email} showTags={showTags} className="mt-0.5" />
        <span dir="auto" className="block text-sm text-muted-foreground truncate text-start">{cleanMailListPreview(email.preview)}</span>
      </span>
    </button>
  );
}

/** Ignore action controls and clicks that bubble from a portalled menu or dialog. */
export function ignoreConversationHeaderClick(target: EventTarget | null, container: HTMLElement): boolean {
  if (!(target instanceof Node) || !container.contains(target)) return true;
  const el = target instanceof Element ? target.closest('button, a, input, textarea, select, [role="button"], [role="menuitem"]') : null;
  return !!el && el !== container && container.contains(el);
}

/**
 * A message of a Mountain View conversation unfolded in place: its sender line,
 * which folds it again when clicked, and its body. The list fetch carries no
 * body, so the first unfold asks for the full message.
 */
export function MvExpandedConversationCard({
  email,
  timeFormat,
  onCollapse,
  onLoadBody,
  onMarkRead,
  onReply,
  onReplyAll,
  onForward,
  onDelete,
  onMoveToMailbox,
  onSetTag,
  mailboxes,
  moveHeading,
  selectedMailbox,
  onDownloadAttachment,
  blobSource,
  compact,
  shortDates,
  onCard,
  currentUserEmail,
  onViewContact,
}: {
  email: Email;
  timeFormat: '12h' | '24h';
  currentUserEmail?: string;
  onViewContact?: (contact: ContactCard | null, email: string) => void;
  compact?: boolean;
  /** Inside the reader's message card (reading width about 80 characters). */
  onCard?: boolean;
  /** The default layout's short date instead of Gmail's long one. */
  shortDates?: boolean;
  onCollapse: (email: Email) => void;
  onLoadBody?: (email: Email) => void;
  onMarkRead?: (email: Email) => void;
  onReply?: (email: Email) => void;
  onReplyAll?: (email: Email) => void;
  onForward?: (email: Email) => void;
  /** Delete in its ⋮: this message alone (#2124). */
  onDelete?: (email: Email) => void;
  /** Move in its ⋮: this message alone, to a folder (#2703). */
  onMoveToMailbox?: (email: Email, mailboxId: string) => void;
  /** Tag in its ⋮: assign or remove one tag on this message alone (#2703). */
  onSetTag?: (email: Email, tagId: string) => void;
  /** The folders Move offers, and the folder the conversation was opened from. */
  mailboxes?: Mailbox[];
  moveHeading?: string;
  selectedMailbox?: string;
  onDownloadAttachment?: ConversationAttachmentHandler;
  blobSource?: EmailBlobContext;
}) {
  const t = useTranslations('email_viewer');
  const keyTip = useKeyTip();
  const tSidebar = useTranslations('sidebar');
  const externalContent = useConversationExternalContent();
  // A plugin may show another sender than From (onSenderResolve, #633).
  const pluginSender = usePluginSender(email);
  const sender = shownSender(pluginSender ?? email.from?.[0]);
  const senderWarning = useSenderWarning(email);
  // A brand logo vouches for From's domain, not for a sender a plugin shows.
  const brandDomain = useBrandDomain(pluginSender ? undefined : email);
  const brandExact = externalContent.isAllowed(email);
  const hasBody = !!email.bodyValues;
  const [showDetails, setShowDetails] = useState(false);
  const client = useAuthStore((state) => state.client);
  const hasDetailsSlotOffers = usePluginSlotOffers('email-details-section').length > 0;
  const noticesWanted = useReaderNoticesWanted();
  const pluginEmailView = useMemo(
    () => (showDetails && hasDetailsSlotOffers
      ? readViewWith(emailToReadView(email), readability(!blobSource || blobSource.client === client))
      : null),
    [showDetails, hasDetailsSlotOffers, email, blobSource, client],
  );
  const loadRequested = useRef(false);
  useEffect(() => {
    if (hasBody || loadRequested.current || !onLoadBody) return;
    loadRequested.current = true;
    onLoadBody(email);
  }, [hasBody, email, onLoadBody]);
  // Unfolding an unread message reads it, as opening it does.
  useMarkReadWhenShown(email, true, onMarkRead ? () => onMarkRead(email) : undefined);
  // Print in its own ⋮: this message alone, once its body is here.
  const devices = useDevicePolicy(email);
  const { source, canViewSource } = useConversationMessageSource(email, blobSource);
  const drag = useConversationDrag(email, source, canViewSource);
  const sourceView = useSourceView();
  const sourceShown = canViewSource && sourceView.shownId === email.id;
  const onPrint = devices.noPrint || !hasBody
    ? undefined
    : () => { printConversationMessage(email.id, printLabels(t)); };
  const showReplies = !!(onReply || onReplyAll || onForward) && !email.keywords?.$draft && !email.isScheduled;
  const deleteThis = onDelete && !email.keywords?.$draft && !email.isScheduled ? () => onDelete(email) : undefined;
  const moveThis = onMoveToMailbox && !email.keywords?.$draft && !email.isScheduled
    ? (mailboxId: string) => onMoveToMailbox(email, mailboxId) : undefined;
  const tagThis = onSetTag && !email.keywords?.$draft && !email.isScheduled
    ? (tagId: string) => onSetTag(email, tagId) : undefined;

  return (
    // Focusable by a click (tabIndex -1), so Ctrl+P and File > Print know
    // which message of the conversation the user is in.
    <div className="border-t border-border outline-none" data-mv-conversation-expanded="" data-email-id={email.id} {...{ [CONVERSATION_MESSAGE_ATTR]: email.id }} tabIndex={-1}>
      <div
        role="button"
        tabIndex={0}
        aria-expanded
        onClick={(e) => {
          if (ignoreConversationHeaderClick(e.target, e.currentTarget)) return;
          if (window.getSelection()?.toString()) return;
          onCollapse(email);
        }}
        onKeyDown={(e) => {
          if (e.target !== e.currentTarget) return;
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            onCollapse(email);
          }
        }}
        {...drag}
        data-mv-conversation-header=""
        data-plugin-list-avoid=""
        className={cn("flex flex-wrap items-start pt-3 pb-2 cursor-pointer", compact ? "gap-3 px-4" : "gap-4 px-6")}
      >
        <Avatar name={sender?.name} email={sender?.email} size="md" className="w-10 h-10 flex-shrink-0" senderWarning={senderWarning} brandDomain={brandDomain} brandExact={brandExact} />
        {/* In a narrow pane the buttons go under the sender and recipients rather than squeezing them. */}
        <span className="flex-[1_1_12rem] min-w-0">
          <span className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
            <SenderNameLine
              className="text-sm font-semibold"
              name={sender?.name || sender?.email || ''}
              address={sender?.email}
              badge={<BrandVerifiedBadge domain={brandDomain} exact={brandExact} />}
            />
            {email.isScheduled && (
              <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-2xs font-medium bg-primary/10 text-primary shrink-0">
                <CalendarClock className="w-3 h-3" />
                {email.scheduledSendAt ? formatScheduledSendAt(email.scheduledSendAt, timeFormat) : tSidebar('scheduled')}
              </span>
            )}
            <ExternalSenderChip from={email.from} accountId={email.sourceClientAccountId} className="self-center" />
            <ReceivedLabelChip email={email} className="self-center" />
            <ImportanceChip email={email} className="self-center" />
            <ConversationMessageChips email={email} className="self-center" />
            <ConversationDate date={emailListDate(email)} timeFormat={timeFormat} variant={compact ? 'list' : shortDates ? 'short' : 'mv'} />
          </span>
          <MessageRecipientsLine
            email={email}
            currentUserEmail={currentUserEmail}
            onViewContact={onViewContact}
            expanded={showDetails}
            onToggle={() => setShowDetails((v) => !v)}
            phone={compact}
          />
        </span>
        {(showReplies || onPrint || canViewSource || deleteThis || moveThis || tagThis) && (
          <span className="flex items-center gap-1 ms-auto -my-2 -me-2 flex-shrink-0" data-mv-conversation-actions="">
            {showReplies && onReply && (
              <button
                type="button"
                onClick={() => onReply(email)}
                className="grid place-items-center w-10 h-10 rounded-full text-muted-foreground hover:bg-muted hover:text-foreground transition-colors"
                title={keyTip(t('reply'), 'reply')}
                aria-label={t('reply')}
              >
                <Reply className="w-5 h-5" />
              </button>
            )}
            {showReplies && onReplyAll && (
              <button
                type="button"
                onClick={() => onReplyAll(email)}
                className="grid place-items-center w-10 h-10 rounded-full text-muted-foreground hover:bg-muted hover:text-foreground transition-colors"
                title={keyTip(t('reply_all'), 'reply_all')}
                aria-label={t('reply_all')}
              >
                <ReplyAll className="w-5 h-5" />
              </button>
            )}
            {showReplies && onForward && (
              <button
                type="button"
                onClick={() => onForward(email)}
                className="grid place-items-center w-10 h-10 rounded-full text-muted-foreground hover:bg-muted hover:text-foreground transition-colors"
                title={keyTip(t('forward'), 'forward')}
                aria-label={t('forward')}
              >
                <Forward className="w-5 h-5" />
              </button>
            )}
            <ConversationMessageMenu
              email={email}
              blobSource={blobSource}
              onPrint={onPrint}
              onDelete={deleteThis}
              onMoveToMailbox={moveThis}
              onSetTag={tagThis}
              mailboxes={mailboxes}
              moveHeading={moveHeading}
              selectedMailbox={selectedMailbox}
            />
          </span>
        )}
      </div>
      {email.isScheduled && (
        <div className={cn("border-b border-border bg-primary/10 py-2 flex items-center gap-2 text-primary text-xs font-medium", compact ? "px-4" : "ps-[80px] pe-6")}>
          <CalendarClock className="w-3.5 h-3.5 shrink-0" />
          <span>
            {t('scheduled_banner', { date: email.scheduledSendAt ? formatScheduledSendAt(email.scheduledSendAt, timeFormat) : '' })}
          </span>
        </div>
      )}
      {showDetails && (
        <div data-mv-conversation-details="">
          <MessageDetailsPanel
            email={email}
            timeFormat={timeFormat}
            currentUserEmail={currentUserEmail}
            onViewContact={onViewContact}
            brandDomain={brandDomain}
            brandExact={brandExact}
            listHeaders={email.headers ? extractListHeaders(email.headers) : null}
            pluginEmailView={pluginEmailView}
            hasPluginSection={hasDetailsSlotOffers}
            className={compact ? "px-4" : "ps-[80px] pe-6"}
          />
        </div>
      )}
      <SenderCheckNotice email={email} padding={compact ? "px-4" : "ps-[80px] pe-6"} />
      {noticesWanted && <PluginReaderNotices email={email} padding={compact ? "px-4" : "ps-[80px] pe-6"} />}
      {sourceShown ? (
        <EmailSourceView email={email} source={source} onClose={sourceView.close} />
      ) : hasBody ? (
        <ConversationEmailBody
          email={email}
          allowExternal={externalContent.isAllowed(email)}
          allowDecodedExternal={externalContent.isAllowedUntrusted(email)}
          onAllowExternal={() => externalContent.allow(emailKeyFor(email))}
          onTrustSender={externalContent.trustSender(email)}
          onTrustDomain={externalContent.trustDomain(email)}
          trustHeldBack={externalContent.trustHeldBack(email)}
          onDownloadAttachment={onDownloadAttachment}
          blobSource={blobSource}
          className={cn("pb-4", compact ? "px-4" : "ps-[80px] pe-6")}
          bodyStyle={{ paddingBlock: '0.25rem 0.5rem' }}
          onCard={onCard}
        />
      ) : (
        <div className={cn("pb-4 pt-1 space-y-2 animate-pulse", compact ? "px-4" : "ps-[80px] pe-6")} data-mv-conversation-loading="">
          <div className="h-2 bg-muted rounded w-full" />
          <div className="h-2 bg-muted rounded w-5/6" />
          <div className="h-2 bg-muted rounded w-4/6" />
        </div>
      )}
    </div>
  );
}

/**
 * The messages before or after the open one, each folded or unfolded. A long
 * run of folded messages before it shows only its first and last message
 * around a count, as Gmail does, and the count unfolds the rest.
 */
export function MvConversationRun({ emails, onOpen, timeFormat, collapseLongRun, expandedIds, renderExpanded, compact, shortDates, sourceFor }: {
  sourceFor?: (email: Email) => EmailBlobContext;
  emails: Email[];
  compact?: boolean;
  shortDates?: boolean;
  /** A folded message was clicked. */
  onOpen?: (email: Email) => void;
  timeFormat: '12h' | '24h';
  collapseLongRun?: boolean;
  expandedIds?: ReadonlySet<string>;
  renderExpanded?: (email: Email) => React.ReactNode;
}) {
  const tPane = useTranslations('conversation_pane');
  const [showAll, setShowAll] = useState(false);
  // Team notes sit after the message they follow, and never fold away.
  const hasNotesAfter = useHasNotesAfter();
  if (emails.length === 0) return null;
  const isExpanded = (e: Email) => !!renderExpanded && !!expandedIds?.has(e.id);
  const renderOne = (e: Email) => (
    <Fragment key={e.id}>
      {isExpanded(e)
        ? renderExpanded!(e)
        : <MvConversationCard email={e} blobSource={sourceFor?.(e)} onOpen={onOpen} timeFormat={timeFormat} compact={compact} shortDates={shortDates} />}
      <NotesAfter emailId={e.id} />
    </Fragment>
  );
  const middle = emails.slice(1, -1);
  if (!collapseLongRun || showAll || emails.length <= 3 || middle.some(isExpanded) || middle.some((e) => hasNotesAfter(e.id))) {
    return <>{emails.map(renderOne)}</>;
  }
  return (
    <>
      {renderOne(emails[0])}
      <div className="relative border-t border-border h-4">
        <button
          type="button"
          onClick={() => setShowAll(true)}
          aria-label={tPane('show_older', { count: middle.length })}
          title={tPane('show_older', { count: middle.length })}
          data-mv-conversation-more=""
          className="absolute start-6 top-1/2 -translate-y-1/2 grid place-items-center w-10 h-10 rounded-full border border-border bg-background text-sm text-muted-foreground hover:bg-muted transition-colors"
        >
          {middle.length}
        </button>
      </div>
      {renderOne(emails[emails.length - 1])}
    </>
  );
}

/** Mountain View's "1 of 23" with newer / older arrows, at the end of the message toolbar. */
export function MvPager({
  position,
  onPrev,
  onNext,
}: {
  position: { index: number; total: number };
  onPrev?: () => void;
  onNext?: () => void;
}) {
  const t = useTranslations('email_viewer');
  return (
    <div className="ms-auto flex items-center gap-0.5 flex-shrink-0" data-mv-pager="">
      <span className="text-xs text-muted-foreground tabular-nums me-2 whitespace-nowrap">
        {t('mv_position', { index: position.index.toLocaleString(), total: position.total.toLocaleString() })}
      </span>
      <button
        type="button"
        onClick={onPrev}
        disabled={!onPrev}
        className="grid place-items-center w-9 h-9 rounded-full text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-40 disabled:hover:bg-transparent transition-colors"
        title={t('tooltips.previous')}
        aria-label={t('tooltips.previous')}
      >
        <ChevronLeft className="w-5 h-5" />
      </button>
      <button
        type="button"
        onClick={onNext}
        disabled={!onNext}
        className="grid place-items-center w-9 h-9 rounded-full text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-40 disabled:hover:bg-transparent transition-colors"
        title={t('tooltips.next')}
        aria-label={t('tooltips.next')}
      >
        <ChevronRight className="w-5 h-5" />
      </button>
    </div>
  );
}
