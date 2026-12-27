'use client';

import { createPortal } from 'react-dom';
import { Fragment, useRef, type ReactNode, type RefObject } from 'react';
import type { useTranslations } from 'next-intl';
import type { Calendar, CalendarEvent } from '@/lib/jmap/types';
import { Button } from '@/components/ui/button';
import type { useInvitationUpdate } from './use-invitation-update';
import type { useGuestAnswer } from './use-guest-answer';
import type { getInvitationActorSummary, InvitationTrustAssessment } from '@/lib/calendar-invitation';
import type { EventSummary } from '@/lib/calendar-invitation-schedule';
import type { uninvitedReplier } from '@/lib/calendar-forward';
import type { useCollectionNames } from '@/hooks/use-collection-names';
import { useEscapeKey, useOutsidePress } from '@/hooks/use-dismiss';
import { isDocumentRTL } from '@/i18n/direction';
import { sanitizeColor } from '@/lib/calendar-event-color';
import { cn } from '@/lib/cn';
import {
  AlertCircle,
  ArrowRight,
  CalendarEvent as CalendarEventIcon,
  Check,
  ChevronDown,
  Clock,
  HelpCircle,
  Loader2,
  MapPin,
  Repeat,
  User,
  X,
} from '@/components/icons';
import { RecipientPopover } from './recipient-popover';
import { NOTICE_ICON_CLASS, ReaderNotice, ReaderNoticeAction } from './reader-banners';
import { getParticipationTone } from './invitation-banner-labels';
import type { InvitationChangeItem } from './invitation-proposal';

// The invitation banner's parts, drawn by functions rather than components:
// the reader draws the banner on every render, and a component of its own
// would be one more render each time.

type Translate = ReturnType<typeof useTranslations>;
type Replier = ReturnType<typeof uninvitedReplier>;
type Rsvp = 'accepted' | 'tentative' | 'declined';

/** The answers to an invitation, with how each looks when it is the user's and when it is offered. */
const RSVP_CHOICES: { status: Rsvp; icon: typeof Check; label: string; chosen: string; offered: string }[] = [
  {
    status: 'accepted', icon: Check, label: 'accept',
    chosen: "bg-success/15 text-foreground border-success/30",
    offered: "text-muted-foreground hover:text-foreground border-border hover:border-success/30 hover:bg-success/10",
  },
  {
    status: 'tentative', icon: HelpCircle, label: 'maybe',
    chosen: "bg-warning/15 text-foreground border-warning/30",
    offered: "text-muted-foreground hover:text-foreground border-border hover:border-warning/30 hover:bg-warning/10",
  },
  {
    status: 'declined', icon: X, label: 'decline',
    chosen: "bg-destructive/15 text-foreground border-destructive/30",
    offered: "text-muted-foreground hover:text-foreground border-border hover:border-destructive/30 hover:bg-destructive/10",
  },
];

/** The banner while the .ics is read. */
export function renderInvitationLoading(t: Translate) {
  return (
    <ReaderNotice icon={CalendarEventIcon}>
      <span className="inline-flex items-center gap-2">
        <Loader2 className="w-3.5 h-3.5 animate-spin" />
        {t('loading')}
      </span>
    </ReaderNotice>
  );
}

/** The banner when the .ics could not be read, with the reason under it. */
export function renderInvitationError(t: Translate, parseError: string | null) {
  return (
    <ReaderNotice icon={AlertCircle} tone="destructive">
      {t('parse_error')}
      {parseError && (
        <span className="block text-xs text-muted-foreground truncate" title={parseError}>{parseError}</span>
      )}
    </ReaderNotice>
  );
}

/**
 * What the invitation is and where the user stands: when and where, the
 * organizer, the status pills, what the sender and the method say, the
 * warnings about the sender, a proposal's changes and an action's error.
 */
export function renderInvitationDetails({
   actionError, actionNotice, actorMessage, actorSummary, bannerInfo, cancelNotice, cancellationOutdated, currentRsvp,

   declinedInfo, existingEvent, formatSchedule, hasStatusPills, myParticipant, parsedEvent, participationLabel,

   proposedChanges, replier, seriesRule, showDetails, summary, t, tForward, tSeries, tUpdate, trustAssessment, trustMessage,

   updateState, userIsOptional, userIsOrganizer, guestAnswer, guestAnswers, saysMoreOnAnswer,
}: {
  /** What a guest's answer is to the user's event (useGuestAnswer), said in `guestAnswers`, one per day. */
  guestAnswer: ReturnType<typeof useGuestAnswer>['answer'];
  guestAnswers: { said: string | null; comment: string | null; text: string | null }[];
  /** These say what the calendar has. */
  saysMoreOnAnswer: boolean;
  t: Translate;
  /** What the invitation is to the copy in the calendar (useInvitationUpdate). */
  updateState: ReturnType<typeof useInvitationUpdate>['update'];
  tUpdate: Translate;
  tForward: Translate;
  tSeries: Translate;
  showDetails: boolean;
  summary: EventSummary | null;
  formatSchedule: (summary: EventSummary) => string;
  seriesRule: string | null;
  parsedEvent: Partial<CalendarEvent> | null;
  existingEvent: CalendarEvent | null | undefined;
  hasStatusPills: boolean;
  userIsOrganizer: boolean;
  userIsOptional: boolean;
  participationLabel: string | null;
  myParticipant: object | null;
  currentRsvp: string | null;
  actionNotice: string | null;
  bannerInfo: string | null;
  declinedInfo: string | null;
  cancellationOutdated: boolean;
  actorMessage: string | null;
  actorSummary: ReturnType<typeof getInvitationActorSummary>;
  replier: Replier;
  trustMessage: string | null;
  trustAssessment: InvitationTrustAssessment | null;
  cancelNotice: string | null;
  proposedChanges: InvitationChangeItem[];
  actionError: string | null;
}) {
  return (
    <>
    {/* Meta rows */}
    {showDetails && summary && (summary.start || summary.location || summary.attendeeCount > 0) && (
      <div className="flex flex-col gap-1 text-sm text-muted-foreground sm:flex-row sm:flex-wrap sm:items-center sm:gap-x-4 sm:gap-y-1">
        {summary.start && (
          <span className="flex items-center gap-1.5 min-w-0">
            <Clock className="w-3.5 h-3.5 flex-shrink-0" />
            <span className="truncate" data-testid="invitation-when">
              {formatSchedule(summary)}
            </span>
          </span>
        )}
        {seriesRule && (
          <span className="flex items-center gap-1.5 min-w-0" data-testid="invitation-repeats">
            <Repeat className="w-3.5 h-3.5 flex-shrink-0" />
            <span className="truncate">{tSeries('repeats', { rule: seriesRule })}</span>
          </span>
        )}
        {summary.location && (
          <span className="flex items-center gap-1.5 min-w-0">
            <MapPin className="w-3.5 h-3.5 flex-shrink-0" />
            <span className="truncate">{summary.location}</span>
          </span>
        )}
        {summary.attendeeCount > 0 && (
          <span className="text-muted-foreground">{t('attendees', { count: summary.attendeeCount })}</span>
        )}
      </div>
    )}

    {/* Organizer row (clickable, left-aligned) */}
    {showDetails && summary?.organizer && (
      <div className="flex items-center gap-1.5 text-sm text-muted-foreground min-w-0">
        <User className="w-3.5 h-3.5 flex-shrink-0" />
        <span className="flex-shrink-0">{t('organizer_label')}</span>
        {summary.organizerEmail ? (
          <RecipientPopover
            name={summary.organizer}
            email={summary.organizerEmail}
            className="text-sm truncate"
          />
        ) : (
          <span className="truncate text-foreground">{summary.organizer}</span>
        )}
      </div>
    )}

    {/* Status pills */}
    {showDetails && hasStatusPills && (
      <div className="flex flex-wrap items-center gap-1.5">
        {parsedEvent?.status && parsedEvent.status !== 'confirmed' && (
          <span className={cn(
            "rounded-full px-2 py-0.5 text-2xs font-medium",
            parsedEvent.status === 'cancelled'
              ? "bg-destructive/15 text-foreground"
              : "bg-warning/15 text-foreground",
          )}>
            {t(`event_status_${parsedEvent.status}`)}
          </span>
        )}
        {existingEvent && !saysMoreOnAnswer && updateState !== 'newer' && updateState !== 'otherDays' && updateState !== 'checking' && (
          <span className="rounded-full bg-success/15 px-2 py-0.5 text-2xs font-medium text-foreground">
            {t('already_in_calendar')}
          </span>
        )}
        {userIsOrganizer && (
          <span className="rounded-full bg-info/15 px-2 py-0.5 text-2xs font-medium text-foreground">
            {t('organizer_role')}
          </span>
        )}
        {participationLabel && myParticipant && !saysMoreOnAnswer && updateState !== 'newer' && updateState !== 'otherDays' && (
          <span className={cn(
            'rounded-full px-2 py-0.5 text-2xs font-medium',
            getParticipationTone(currentRsvp),
          )}>
            {t('your_response', { status: participationLabel })}
          </span>
        )}
        {userIsOptional && (
          <span className="rounded-full bg-muted px-2 py-0.5 text-2xs font-medium text-muted-foreground" data-testid="invitation-optional">
            {t('optional_role')}
          </span>
        )}
        {actionNotice && (
          <span className="rounded-full bg-success/15 px-2 py-0.5 text-2xs font-medium text-foreground">
            {actionNotice}
          </span>
        )}
      </div>
    )}

    {/* Info / actor messages */}
    {showDetails && (bannerInfo || declinedInfo || actorMessage || replier || actorSummary?.participationComment) && (
      <div className="space-y-0.5 text-xs text-muted-foreground">
        {bannerInfo && <p className="leading-relaxed">{bannerInfo}</p>}
        {declinedInfo && <p className="leading-relaxed" data-testid="invitation-declined-occurrences">{declinedInfo}</p>}
        {cancellationOutdated && <p className="leading-relaxed">{t('cancel_outdated')}</p>}
        {guestAnswers.map(({ said, comment, text }, index) => (
          <Fragment key={index}>
            {said && <p>{said}</p>}
            {comment && comment !== guestAnswers[index - 1]?.comment && <p className="italic whitespace-pre-line line-clamp-6 [overflow-wrap:anywhere]">{t('actor_note', { comment })}</p>}
            {/* Someone the invitation was forwarded to: said below, with the offer to add them. */}
            {text && !replier && <p className="leading-relaxed" data-testid="invitation-answer">{text}</p>}
          </Fragment>
        ))}
        {(guestAnswer === 'failed' || guestAnswer === 'gone') && <p className="leading-relaxed" data-testid="invitation-answer">{tUpdate(guestAnswer === 'gone' ? 'mail_gone' : 'answer_failed')}</p>}
        {actorMessage && guestAnswers.length === 0 && <p>{actorMessage}</p>}
        {replier && <p data-testid="invitation-replier-not-invited">{tForward('not_invited', { name: replier.name || replier.email })}</p>}
        {actorSummary?.participationComment && guestAnswers.length === 0 && (
          <p className="italic">{t('actor_note', { comment: actorSummary.participationComment })}</p>
        )}
      </div>
    )}

    {/* Trust warning: a line of its own, its icon plain, no box. */}
    {showDetails && trustMessage && trustAssessment && (
      <div className="flex items-start gap-2 text-sm text-foreground">
        <AlertCircle aria-hidden className={cn(NOTICE_ICON_CLASS, trustAssessment.level === 'warning' ? 'text-destructive' : 'text-warning')} />
        <span className="flex-1">{trustMessage}</span>
      </div>
    )}

    {/* A cancellation that may not remove the meeting */}
    {showDetails && cancelNotice && (
      <div className="flex items-start gap-2 text-sm text-foreground">
        <AlertCircle aria-hidden className={cn(NOTICE_ICON_CLASS, 'text-warning')} />
        <span className="flex-1">{cancelNotice}</span>
      </div>
    )}

    {/* Proposed changes */}
    {showDetails && proposedChanges.length > 0 && (
      <div className="text-xs">
        <div className="font-medium text-foreground mb-1.5">{updateState === 'newer' ? tUpdate('newer_changes') : t('proposed_changes')}</div>
        <div className="space-y-1.5">
          {proposedChanges.map((change) => (
            <div key={change.label}>
              <span className="font-medium text-foreground">{change.label}: </span>
              <span className="text-muted-foreground">
                <bdi>{change.before}</bdi>{' '}
                <ArrowRight aria-hidden className="inline w-3.5 h-3.5 align-text-bottom" /><span className="sr-only">→</span>{' '}
                <bdi>{change.after}</bdi>
              </span>
            </div>
          ))}
        </div>
      </div>
    )}

    {/* Action error */}
    {showDetails && actionError && (
      <div className="flex items-start gap-2 text-sm rounded-md px-3 py-2 bg-destructive/10 text-foreground border border-destructive/30">
        <AlertCircle className="w-4 h-4 mt-0.5 flex-shrink-0 text-destructive" />
        <span className="flex-1">{actionError}</span>
      </div>
    )}

    </>
  );
}

/** The calendars under "Add to calendar". A press elsewhere or Escape closes them. */
function CalendarPickerPanel({ place, triggerRef, onClose, children }: {
  place: { top: number; left?: number; right?: number };
  triggerRef: RefObject<HTMLButtonElement | null>;
  onClose: () => void;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useOutsidePress(true, [ref, triggerRef], onClose);
  useEscapeKey(true, onClose);
  return (
    <div
      ref={ref}
      className="fixed w-52 bg-background rounded-lg shadow-lg border border-border z-50 py-1"
      style={{ top: place.top, left: place.left, right: place.right }}
    >
      {children}
    </div>
  );
}

/**
 * What the user can do with the invitation: answer it, add it to a calendar
 * (with a picker when there are several), remove a cancelled meeting, apply
 * a proposal, add someone who answered a forwarded invitation, forward it,
 * and open it in the calendar.
 */
export function renderInvitationActions({
   allowsImport, calendars, canApplyProposal, canForward, canRemoveCancelled, canRespond, currentRsvp, existingEvent,

   handleAddReplier, handleApplyProposal, handleImport, handleRemoveCancelled, handleRsvp, handleViewInCalendar,

   isCancellation, isProcessing, isResponseOnly, isSeries, onForward, otherLogin, parsedEvent, pickerPosition,

   pickerTriggerRef, replier, setPickerPosition, setShowCalendarPicker, showActionsRow, showCalendarPicker, shownName,

   supportsCalendar, t, tForward, tRouting, tSeries, tUpdate, viewActionLabel, canUpdate, handleUpdate, isChecking, checkAnswerAgain,
}: {
  /** The check of a guest's answer failed: makes it again. */
  checkAnswerAgain: (() => void) | null;
  /** The message brings a newer version of the event in the calendar, and it may be taken over. */
  canUpdate: boolean;
  handleUpdate: () => void;
  /** It isn't known yet what the message is to the calendar: nothing to press before that. */
  isChecking: boolean;
  tUpdate: Translate;
  t: Translate;
  tForward: Translate;
  tRouting: Translate;
  tSeries: Translate;
  shownName: ReturnType<typeof useCollectionNames>;
  showActionsRow: boolean | object | null | undefined;
  canRespond: boolean;
  currentRsvp: string | null;
  handleRsvp: (status: Rsvp) => void;
  isProcessing: boolean;
  isSeries: boolean;
  supportsCalendar: boolean;
  existingEvent: CalendarEvent | null | undefined;
  parsedEvent: Partial<CalendarEvent> | null;
  allowsImport: boolean;
  isResponseOnly: boolean;
  isCancellation: boolean;
  calendars: Calendar[];
  handleImport: (calendarId?: string) => void;
  showCalendarPicker: boolean;
  setShowCalendarPicker: (open: boolean) => void;
  pickerPosition: { top: number; left?: number; right?: number } | null;
  setPickerPosition: (position: { top: number; left?: number; right?: number }) => void;
  pickerTriggerRef: RefObject<HTMLButtonElement | null>;
  canRemoveCancelled: boolean;
  handleRemoveCancelled: () => void;
  canApplyProposal: boolean;
  handleApplyProposal: () => void;
  replier: Replier;
  handleAddReplier: () => void;
  canForward: boolean;
  onForward?: () => void;
  handleViewInCalendar: () => void;
  viewActionLabel: string;
  otherLogin: boolean;
}) {
  return (
    <>
    {/* Actions */}
    {showActionsRow && (
      <div className="flex flex-wrap items-center gap-x-6 gap-y-1.5 pt-0.5">
      {(canUpdate || canRespond || isChecking) && (
      // Hidden while checking, and the plain ones after them: an update that comes first would push them away under the pointer.
      <div className={cn("flex flex-wrap items-center gap-1.5", isChecking && "relative invisible")}>
      {isChecking && (
        <span role="status" className="absolute inset-y-0 start-0 inline-flex items-center gap-2 whitespace-nowrap text-xs text-muted-foreground appears-late">
          <Loader2 className="w-3.5 h-3.5 animate-spin" />
          {tUpdate('checking')}
        </span>
      )}
      {canUpdate && (
        <Button size="sm" onClick={handleUpdate} disabled={isProcessing || isChecking} data-testid="invitation-update">
          {tUpdate('update_event')}
        </Button>
      )}
      {canRespond && (
        <>
          {RSVP_CHOICES.map(({ status, icon: Icon, label, chosen, offered }) => (
            <button
              key={status}
              onClick={() => handleRsvp(status)}
              disabled={isProcessing || isChecking}
              aria-pressed={currentRsvp === status}
              data-button="outline"
              data-button-size="sm"
              className={cn(
                "inline-flex items-center gap-1.5 text-sm font-medium px-3 py-1.5 rounded-md transition-colors min-h-[36px] disabled:opacity-50 border",
                currentRsvp === status ? chosen : offered,
              )}
            >
              <Icon className="w-3.5 h-3.5" />
              {t(label)}
            </button>
          ))}
          {isSeries && (
            <span className="text-xs text-muted-foreground" data-testid="invitation-answers-series">{tSeries('answers_series')}</span>
          )}
        </>
      )}
      </div>
      )}

      {/* The plain ones go to the next line together, their words in line with the first button. */}
      <div className={cn("flex flex-wrap items-center gap-1.5 -ms-3", isChecking && "invisible")}>
      {supportsCalendar && !existingEvent && allowsImport && !isResponseOnly && !isCancellation && (
        <>
          <ReaderNoticeAction
            ref={pickerTriggerRef}
            onClick={() => {
              if (calendars.length <= 1) {
                handleImport();
                return;
              }
              if (showCalendarPicker) {
                setShowCalendarPicker(false);
                return;
              }
              if (pickerTriggerRef.current) {
                const rect = pickerTriggerRef.current.getBoundingClientRect();
                setPickerPosition(
                  isDocumentRTL()
                    ? { top: rect.bottom + 4, right: window.innerWidth - rect.right }
                    : { top: rect.bottom + 4, left: rect.left }
                );
              }
              setShowCalendarPicker(true);
            }}
            disabled={isProcessing}
            aria-haspopup={calendars.length > 1 ? 'dialog' : undefined}
            aria-expanded={calendars.length > 1 ? showCalendarPicker : undefined}
          >
            {t('add_to_calendar')}
            {calendars.length > 1 && <ChevronDown className="w-3 h-3" />}
          </ReaderNoticeAction>

          {showCalendarPicker && calendars.length > 1 && pickerPosition && typeof document !== 'undefined' && createPortal(
            <CalendarPickerPanel place={pickerPosition} triggerRef={pickerTriggerRef} onClose={() => setShowCalendarPicker(false)}>
              <div className="px-3 py-1.5 text-xs font-medium text-muted-foreground">
                {t('select_calendar')}
              </div>
              {calendars.map((cal) => (
                <button
                  key={cal.id}
                  onClick={() => {
                    setShowCalendarPicker(false);
                    handleImport(cal.id);
                  }}
                  className="w-full px-3 py-1.5 text-sm text-start hover:bg-muted flex items-center gap-2"
                >
                  <span
                    className="w-3 h-3 rounded-full flex-shrink-0"
                    style={{ backgroundColor: sanitizeColor(cal.color) }}
                  />
                  <span className="truncate text-foreground">{shownName.calendar(cal)}</span>
                </button>
              ))}
            </CalendarPickerPanel>,
            document.body,
          )}
        </>
      )}

      {canRemoveCancelled && (
        <ReaderNoticeAction
          onClick={handleRemoveCancelled}
          disabled={isProcessing}
          className="hover:text-destructive hover:bg-destructive/10"
        >
          {t('remove_from_calendar')}
        </ReaderNoticeAction>
      )}

      {canApplyProposal && (
        <ReaderNoticeAction onClick={handleApplyProposal} disabled={isProcessing}>
          {t('apply_proposal')}
        </ReaderNoticeAction>
      )}

      {replier && (
        <ReaderNoticeAction onClick={handleAddReplier} disabled={isProcessing} data-testid="invitation-add-replier">
          {tForward('add_replier', { name: replier.name || replier.email })}
        </ReaderNoticeAction>
      )}

      {checkAnswerAgain && (
        <ReaderNoticeAction onClick={checkAnswerAgain}>{tUpdate('check_again')}</ReaderNoticeAction>
      )}

      {canForward && (
        <ReaderNoticeAction onClick={() => onForward?.()} data-testid="invitation-forward">
          {tForward('menu')}
        </ReaderNoticeAction>
      )}

      {supportsCalendar && (existingEvent || parsedEvent) && (
        <ReaderNoticeAction onClick={handleViewInCalendar}>
          {viewActionLabel}
          <ArrowRight className="w-3 h-3" />
        </ReaderNoticeAction>
      )}

      {!supportsCalendar && (
        <span className="ps-3 text-xs text-muted-foreground italic" data-invitation-other-account={otherLogin ? '' : undefined}>
          {otherLogin ? tRouting('invitation_other_account') : t('no_calendar')}
        </span>
      )}

      {isProcessing && (
        <Loader2 className="w-4 h-4 animate-spin text-muted-foreground ms-auto" />
      )}
      </div>
    </div>
    )}
    </>
  );
}
