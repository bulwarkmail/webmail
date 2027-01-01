"use client";

import type { useConversationDrag } from "@/hooks/use-email-file-drag";
import type { MouseEvent, ReactNode } from "react";
import type { useTranslations } from "next-intl";
import type { ContactCard, Email, EmailAddress, Identity, Mailbox } from "@/lib/jmap/types";
import type { ResolvedSender } from "@/lib/plugin-sandbox/sender-resolve";
import type { EmailBlobContext } from "@/stores/email/types";
import type { extractListHeaders } from "@/lib/email-headers";
import { Avatar } from "@/components/ui/avatar";
import { IconButton } from "@/components/ui/icon-button";
import { breakableAddress } from "@/components/ui/breakable-address";
import { BrandVerifiedBadge } from "@/components/email/brand-verified-badge";
import { cn } from "@/lib/cn";
import { flagColorOf, flagStarClass } from "@/lib/flag-colors";
import { emailKeyFor } from "@/lib/thread-utils";
import { formatDate, formatDateTime } from "@/lib/date-format";
import { emailListDate } from "@/lib/email-date";
import { Star } from "@/components/icons";
import { AddressText } from "./address-context-menu";
import { ConversationMessageMenu } from "./conversation-message-menu";
import { EmailIdentityBadge } from "./email-identity-badge";
import { ExternalSenderChip } from "./external-sender-chip";
import { ImportanceChip } from "./importance-chip";
import { MessageRecipientsLine } from "./message-details";
import { ConversationDate, ignoreConversationHeaderClick } from "./mv-conversation";
import type { ReaderBarAction, ReaderBarActions } from "./reader-bar-actions";
import { ReceivedLabelChip } from "./received-label-chip";
import { ConversationMessageChips } from "./conversation-message-chips";
import { RecipientPopover } from "./recipient-popover";
import { SenderNameLine } from "./sender-name-line";
import { UnsubscribeBanner } from "./unsubscribe-banner";

type Translate = ReturnType<typeof useTranslations>;

export interface ReaderSenderHeaderProps {
  t: Translate;
  email: Email;
  /** The sender shown: a plugin's (onSenderResolve) or From. */
  sender: ResolvedSender | EmailAddress | undefined;
  /** The tooltip of the sender's picture. */
  shownSenderTitle: string | undefined;
  senderVerification: unknown;
  senderVerificationLabel: string | undefined;
  brandDomain: string | undefined;
  /** The message's remote content may load, so `brandDomain` itself may be looked up. */
  brandExact: boolean;
  identities: Identity[];
  timeFormat: '12h' | '24h';
  currentUserEmail?: string;
  viewContact?: (contact: ContactCard | null, email: string) => void;
  /** Reply, Reply all and Forward, as the toolbar has them. */
  barActions: ReaderBarActions;
  onReplyAll?: () => void;
  onForward?: () => void;
  onToggleStar?: () => void;
  isStarred: boolean | undefined;
  isDraft: boolean;
  isScheduled: boolean;
  savedFile: boolean;
  mvViewer: boolean;
  mvMobileViewer: boolean;
  /** Read inside a conversation (the default layout's conversation pane). */
  inConversation: boolean;
  conversationPane?: boolean;
  /** Where the open message sits in its conversation, -1 outside one. */
  mvOpenIndex: number;
  mvBefore: Email[];
  mvAfter: Email[];
  setMvOpenFolded: (folded: boolean) => void;
  showFullHeaders: boolean;
  setShowFullHeaders: (open: boolean) => void;
  listHeaders: ReturnType<typeof extractListHeaders> | null;
  shouldShowUnsubBanner: string | boolean | undefined;
  handleSendMailtoUnsubscribe: (fields: { to: string[]; subject?: string; body?: string }) => Promise<void>;
  dismissUnsubBanner: () => void;
  blobSource?: EmailBlobContext;
  headerDrag?: ReturnType<typeof useConversationDrag>;
  devices: { noPrint: boolean };
  handlePrint: () => void;
  /** Delete in the open message's ⋮ in a conversation: this message alone (#2124). */
  onDelete?: () => void;
  /** Move in that ⋮: this message alone, to a folder (#2703). */
  onMoveToMailbox?: (mailboxId: string) => void;
  /** Tag in that ⋮: assign or remove one tag on this message alone (#2703). */
  onSetTag?: (tagId: string) => void;
  /** The folders Move offers, and the folder the conversation was opened from. */
  mailboxes?: Mailbox[];
  moveHeading?: string;
  selectedMailbox?: string;
  /** The toolbar's buttons, when they sit at the end of the sender's line: in place of the line's own. */
  headerActions?: ReactNode;
  /** The header stands above the subject, with the date on the recipients' line and the star after the buttons. */
  aboveSubject?: boolean;
}

/** A round icon button on the sender's line: answering from the top of the message. */
function senderLineButton({ icon: Icon, label, title, run }: ReaderBarAction) {
  return (
    <button
      type="button"
      onClick={run}
      className="grid place-items-center w-10 h-10 rounded-full text-muted-foreground hover:bg-muted hover:text-foreground transition-colors"
      title={title}
      aria-label={label}
    >
      <Icon className="w-5 h-5" />
    </button>
  );
}

/**
 * The open message's sender, recipients and the chips about them: one header
 * for desktops, one for phones and tablets, CSS showing the one that fits. In
 * a conversation a click on either folds the message. A function rather than
 * a component: the reader draws it on every render, and a component of its
 * own would be one more render each time.
 */
export function renderReaderSenderHeaders(p: ReaderSenderHeaderProps): ReactNode {
  const {
    t, email, sender, shownSenderTitle, senderVerification, senderVerificationLabel, brandDomain, brandExact, identities, timeFormat,
    currentUserEmail, viewContact, barActions, onReplyAll, onForward, onToggleStar, isStarred, isDraft, isScheduled,
    savedFile, mvViewer, mvMobileViewer, inConversation, conversationPane, mvOpenIndex, mvBefore, mvAfter, setMvOpenFolded,
    showFullHeaders, setShowFullHeaders, listHeaders, shouldShowUnsubBanner, handleSendMailtoUnsubscribe,
    dismissUnsubBanner, blobSource, devices, handlePrint, onDelete, onMoveToMailbox, onSetTag,
    mailboxes, moveHeading, selectedMailbox, headerActions, aboveSubject,
  } = p;
  const [reply, replyAll, forward] = barActions.replies;
  // In a conversation, a click on the sender line folds the open
  // message, as Gmail does; its buttons and links keep their own job.
  const foldOnClick = mvOpenIndex >= 0 ? (e: MouseEvent<HTMLDivElement>) => {
    if (ignoreConversationHeaderClick(e.target, e.currentTarget)) return;
    if (window.getSelection()?.toString()) return;
    setMvOpenFolded(true);
  } : undefined;
  const avatar = (
    <button
      onClick={() => sender?.email && viewContact?.(null, sender.email)}
      className="cursor-pointer group flex-shrink-0"
      title={shownSenderTitle}
    >
      <Avatar
        name={sender?.name}
        email={sender?.email}
        size="lg"
        className="shadow-sm w-10 h-10 group-hover:ring-2 group-hover:ring-primary/30 transition-all"
        senderWarning={senderVerification ? senderVerificationLabel : undefined}
        brandDomain={brandDomain}
        brandExact={brandExact}
      />
    </button>
  );
  const chips = (
    <>
      <ExternalSenderChip from={email.from} accountId={email.sourceClientAccountId} />
      <ReceivedLabelChip email={email} />
      <ImportanceChip email={email} />
      <EmailIdentityBadge email={email} identities={identities} />
      {mvBefore.length + mvAfter.length > 0 && <ConversationMessageChips email={email} showTags={false} />}
    </>
  );
  const unsubscribe = (phone?: true) => shouldShowUnsubBanner && listHeaders?.listUnsubscribe && (
    // Keyed by the message: the reader stays mounted from one to the next,
    // and the banner's "unsubscribed" state belongs to this one.
    <UnsubscribeBanner
      key={emailKeyFor(email)}
      phone={phone}
      listUnsubscribe={listHeaders.listUnsubscribe}
      onSendMailtoUnsubscribe={handleSendMailtoUnsubscribe}
      onDismiss={dismissUnsubBanner}
    />
  );
  const recipients = (phone?: true) => (
    <MessageRecipientsLine
      email={email}
      currentUserEmail={currentUserEmail}
      onViewContact={viewContact}
      expanded={showFullHeaders}
      onToggle={() => setShowFullHeaders(!showFullHeaders)}
      phone={phone}
      className={phone && "mt-1"}
    />
  );

  const recipientsAndDate = (
    <div className="flex items-baseline gap-2">
      <div className="min-w-0 flex-1">{recipients()}</div>
      <ConversationDate date={emailListDate(email)} timeFormat={timeFormat} variant={aboveSubject ? 'list' : 'short'} className="shrink-0" />
    </div>
  );

  if (aboveSubject) {
    return (
      <div
        className="hidden desk:block bg-background px-6"
        style={{ paddingTop: 'var(--density-header-py)' }}
        {...p.headerDrag}
        data-reader-header=""
      >
        <div className="flex items-start" style={{ gap: 'var(--density-item-gap)' }}>
          {avatar}
          <div className="@container/reader-toolbar flex min-w-0 flex-1 flex-wrap items-start gap-2">
            <div className="min-w-0" data-reader-sender="">
              <div className="flex flex-wrap items-center gap-2">
                {sender?.email ? (
                  <RecipientPopover name={sender.name} email={sender.email} onViewContact={viewContact} className="font-semibold text-start" />
                ) : (
                  <span className="font-semibold text-foreground">{t('unknown_sender')}</span>
                )}
                <BrandVerifiedBadge domain={brandDomain} exact={brandExact} />
                {chips}
                {unsubscribe()}
              </div>
              {sender?.email && sender.name && sender.name !== sender.email && (
                <div className="text-sm text-muted-foreground break-words" data-sender-address=""><AddressText name={sender.name} email={sender.email} onViewContact={viewContact} /></div>
              )}
            </div>
            {/* One group, so the star never wraps to a line of its own. */}
            <div className="ms-auto flex min-w-0 max-w-full items-start gap-2">
              {headerActions}
              {!savedFile && (
                <IconButton
                  onClick={onToggleStar}
                  label={isStarred ? t('unstar') : t('star')}
                  title={isStarred ? t('tooltips.unstar') : t('tooltips.star')}
                  aria-pressed={!!isStarred}
                  data-testid="subject-star"
                  data-reader-star=""
                  className="shrink-0"
                >
                  <Star className={cn("w-4 h-4", isStarred ? flagStarClass(flagColorOf(email.keywords)) : "text-muted-foreground")} />
                </IconButton>
              )}
            </div>
          </div>
        </div>
        {recipientsAndDate}
      </div>
    );
  }

  return (
    <>
      {/* === SENDER INFO (Desktop) === */}
      <div
        className={cn("hidden desk:block bg-background px-6", !mvViewer && "border-b border-border", (mvViewer || conversationPane) && mvBefore.length > 0 && "border-t border-border", mvOpenIndex >= 0 && "cursor-pointer")}
        style={mvViewer ? { paddingBlock: '0.75rem 0.5rem' } : { paddingBlock: 'var(--density-header-py)' }}
        {...p.headerDrag}
        data-mv-open-header={mvOpenIndex >= 0 ? "" : undefined}
        data-reader-header=""
        data-plugin-list-avoid=""
        onClick={foldOnClick}
      >
          <div className="flex items-start" style={{ gap: mvViewer ? '16px' : 'var(--density-item-gap)' }}>
            {avatar}

            <div className="flex-1 min-w-0 flex gap-4">
              <div className={cn("flex-1 min-w-0", headerActions && "@container/reader-toolbar")}>
              {/* Row 1: Sender name + badges */}
              <div>
                <div className="min-w-0">
                  {/* In a conversation one line, as the other messages'
                      headers: the address beside the name, and the date and
                      actions at its end. */}
                  <div className={cn("flex items-center gap-2", mvViewer || inConversation
                    ? headerActions ? "flex-wrap min-w-0" : "flex-wrap min-w-0 [&>*:not([data-sender-line])]:shrink-0"
                    : "flex-wrap")}>
                    {sender?.email && (mvViewer || inConversation) ? (
                      <SenderNameLine
                        name={sender.name || sender.email}
                        address={sender.email}
                        nameNode={(
                          <RecipientPopover
                            name={sender.name}
                            email={sender.email}
                            onViewContact={viewContact}
                            className="font-semibold text-start block max-w-full truncate"
                          />
                        )}
                        addressNode={inConversation && sender.name
                          ? <AddressText name={sender.name} email={sender.email} onViewContact={viewContact} />
                          : undefined}
                        badge={<BrandVerifiedBadge domain={brandDomain} exact={brandExact} />}
                      />
                    ) : sender?.email ? (
                      <>
                        <RecipientPopover
                          name={sender?.name}
                          email={sender.email}
                          onViewContact={viewContact}
                          className="font-semibold text-start"
                        />
                        <BrandVerifiedBadge domain={brandDomain} exact={brandExact} />
                      </>
                    ) : (
                      <span className="font-semibold text-foreground">{t('unknown_sender')}</span>
                    )}
                    {chips}
                    {unsubscribe()}
                    {(mvViewer || inConversation) && !headerActions && (
                      <span className="ms-auto ps-2 flex items-center gap-1 -my-2 -me-2" data-mv-sender-actions="">
                        <span className="me-1" data-mv-sender-date="">
                          <ConversationDate date={emailListDate(email)} timeFormat={timeFormat} variant={mvViewer ? 'mv' : 'short'} className="" />
                        </span>
                        {mvViewer && !savedFile && (<button
                          type="button"
                          onClick={onToggleStar}
                          className="grid place-items-center w-10 h-10 rounded-full text-muted-foreground hover:bg-muted hover:text-foreground transition-colors"
                          title={isStarred ? t('tooltips.unstar') : t('tooltips.star')}
                          aria-label={isStarred ? t('unstar') : t('star')}
                          aria-pressed={!!isStarred}
                        >
                          <Star className={cn("w-5 h-5", isStarred && flagStarClass(flagColorOf(email.keywords)))} />
                        </button>)}
                        {!isDraft && !isScheduled && senderLineButton(reply)}
                        {!isDraft && !isScheduled && onReplyAll && senderLineButton(replyAll)}
                        {inConversation && !isDraft && !isScheduled && onForward && senderLineButton(forward)}
                        {/* This message's own ⋮, as each message of the conversation has. */}
                        {mvBefore.length + mvAfter.length > 0 && (
                          <ConversationMessageMenu
                            email={email}
                            blobSource={blobSource}
                            onPrint={devices.noPrint ? undefined : () => handlePrint()}
                            onDelete={onDelete}
                            onMoveToMailbox={onMoveToMailbox}
                            onSetTag={onSetTag}
                            mailboxes={mailboxes}
                            moveHeading={moveHeading}
                            selectedMailbox={selectedMailbox}
                          />
                        )}
                      </span>
                    )}
                    {headerActions}
                  </div>
                  {/* Email address under name (on the name's line under Mountain View and in a conversation) */}
                  {!mvViewer && !inConversation && sender?.email && sender?.name && sender.name !== sender.email && (
                    <div className="text-sm text-muted-foreground mt-0.5 break-words" data-sender-address=""><AddressText name={sender.name} email={sender.email} onViewContact={viewContact} /></div>
                  )}
                </div>
              </div>

              {/* Row 2: Recipients + Show details */}
              {/* The buttons have the end of the sender's line, so the date goes to the end of this one. */}
              {headerActions && inConversation ? recipientsAndDate : recipients()}

              </div>
            </div>
          </div>
      </div>

      {/* Mobile/Tablet Sender Info - scrolls with content */}
      <div
        className={cn("desk:hidden bg-background border-b border-border px-4", mvOpenIndex >= 0 && "cursor-pointer", mvOpenIndex >= 0 && mvBefore.length > 0 && "border-t")}
        style={{ paddingBlock: 'var(--density-header-py)' }}
        data-mv-open-header-mobile={mvOpenIndex >= 0 ? "" : undefined}
        data-mobile-sender-header=""
        data-plugin-list-avoid=""
        onClick={foldOnClick}
      >
        <div className="flex items-start" style={{ gap: 'var(--density-item-gap)' }}>
          {avatar}
          <div className="flex-1 min-w-0">
            {/* Row 1: Sender name + badges, the date at the end. The date
                sits inside this column so the recipient lines below get
                the full width. */}
            <div className="flex items-start gap-2">
              <div className="flex items-center gap-1.5 flex-wrap flex-1 min-w-0">
                {sender?.email ? (
                  <RecipientPopover
                    name={sender?.name}
                    email={sender.email}
                    onViewContact={viewContact}
                    className="text-sm font-semibold text-start"
                  />
                ) : (
                  <span className="text-sm font-semibold text-foreground">{t('unknown_sender')}</span>
                )}
                <BrandVerifiedBadge domain={brandDomain} exact={brandExact} />
                {chips}
              </div>
              {/* The time today, the weekday this week, the date before:
                  short enough to share the top row with the name. The
                  full date is on hover. From sm up the subject row
                  shows the date. */}
              <time
                dateTime={emailListDate(email)}
                title={formatDateTime(emailListDate(email), timeFormat, { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric', second: '2-digit', timeZoneName: 'short' })}
                className="sm:hidden flex-shrink-0 text-xs text-muted-foreground whitespace-nowrap"
                data-mobile-sender-date=""
              >
                {formatDate(emailListDate(email))}
              </time>
              {/* Mountain View phone: reply from the top of the message,
                  not only from the row under a long body (#1475). It
                  shares the name row, so the recipient lines keep the
                  full width. */}
              {mvMobileViewer && !isDraft && !isScheduled && (
                <span className="flex items-center -my-2 -me-2 flex-shrink-0" data-mv-mobile-sender-actions="">
                  {senderLineButton(reply)}
                  {onReplyAll && senderLineButton(replyAll)}
                </span>
              )}
            </div>
            {/* The address under the name, so a familiar name on a stranger's
                address stands out. */}
            {sender?.email && sender?.name && sender.name !== sender.email && (
              <div className="text-xs text-muted-foreground mt-0.5 break-words" data-mobile-sender-address="">{breakableAddress(sender.email)}</div>
            )}
            {/* To and CC: a line each, never wrapped, with the full list
                behind the chevron. */}
            {recipients(true)}
            {/* The unsubscribe offer sits on its own quiet line, where it
                can't push the sender's name or the date around. */}
            {shouldShowUnsubBanner && listHeaders?.listUnsubscribe && (
              <div className="mt-1 text-xs text-muted-foreground" data-mobile-unsubscribe="">
                {unsubscribe(true)}
              </div>
            )}
          </div>
        </div>
      </div>
    </>
  );
}
