'use client';

import { createPortal } from 'react-dom';
import type { RefObject } from 'react';
import type { useTranslations } from 'next-intl';
import type { Calendar, CalendarEvent } from '@/lib/jmap/types';
import type { getInvitationActorSummary, InvitationTrustAssessment } from '@/lib/calendar-invitation';
import type { EventSummary } from '@/lib/calendar-invitation-schedule';
import type { uninvitedReplier } from '@/lib/calendar-forward';
import type { useCollectionNames } from '@/hooks/use-collection-names';
import { isDocumentRTL } from '@/i18n/direction';
import { sanitizeColor } from '@/lib/calendar-event-color';
import { cn } from '@/lib/cn';
import {
  AlertCircle,
  ArrowRight,
  CalendarCheck,
  CalendarEvent as CalendarEventIcon,
  CalendarPlus,
  CalendarX,
  Check,
  ChevronDown,
  Clock,
  Forward,
  HelpCircle,
  Loader2,
  MapPin,
  Repeat,
  User,
  UserPlus,
  X,
} from '@/components/icons';
import { RecipientPopover } from './recipient-popover';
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
    chosen: "bg-success/15 text-success border-success/30",
    offered: "text-muted-foreground hover:text-success border-border hover:border-success/30 hover:bg-success/10",
  },
  {
    status: 'tentative', icon: HelpCircle, label: 'maybe',
    chosen: "bg-warning/15 text-warning border-warning/30",
    offered: "text-muted-foreground hover:text-warning border-border hover:border-warning/30 hover:bg-warning/10",
  },
  {
    status: 'declined', icon: X, label: 'decline',
    chosen: "bg-destructive/15 text-destructive border-destructive/30",
    offered: "text-muted-foreground hover:text-destructive border-border hover:border-destructive/30 hover:bg-destructive/10",
  },
];

/** The banner while the .ics is read. */
export function renderInvitationLoading(t: Translate) {
  return (
    <div className="flex items-center gap-3">
      <div className="w-10 h-10 rounded-full bg-muted text-muted-foreground flex items-center justify-center flex-shrink-0 shadow-sm">
        <CalendarEventIcon className="w-5 h-5" />
      </div>
      <div className="flex items-center gap-2 text-sm text-muted-foreground">
        <Loader2 className="w-3.5 h-3.5 animate-spin" />
        <span>{t('loading')}</span>
      </div>
    </div>
  );
}

/** The banner when the .ics could not be read, with the reason under it. */
export function renderInvitationError(t: Translate, parseError: string | null) {
  return (
    <div className="flex items-center gap-3">
      <div className="w-10 h-10 rounded-full bg-destructive/15 text-destructive flex items-center justify-center flex-shrink-0 shadow-sm">
        <AlertCircle className="w-5 h-5" />
      </div>
      <div className="flex flex-col min-w-0">
        <span className="text-sm text-destructive">{t('parse_error')}</span>
        {parseError && (
          <span className="text-xs text-muted-foreground truncate" title={parseError}>{parseError}</span>
        )}
      </div>
    </div>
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
   proposedChanges, replier, seriesRule, showDetails, summary, t, tForward, tSeries, trustAssessment, trustMessage,
   userIsOptional, userIsOrganizer,
}: {
  t: Translate;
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
            "rounded-full px-2 py-0.5 text-[0.6875rem] font-medium",
            parsedEvent.status === 'cancelled'
              ? "bg-destructive/15 text-destructive"
              : "bg-warning/15 text-warning",
          )}>
            {t(`event_status_${parsedEvent.status}`)}
          </span>
        )}
        {existingEvent && (
          <span className="rounded-full bg-success/15 px-2 py-0.5 text-[0.6875rem] font-medium text-success">
            {t('already_in_calendar')}
          </span>
        )}
        {userIsOrganizer && (
          <span className="rounded-full bg-info/15 px-2 py-0.5 text-[0.6875rem] font-medium text-info">
            {t('organizer_role')}
          </span>
        )}
        {participationLabel && myParticipant && (
          <span className={cn(
            'rounded-full px-2 py-0.5 text-[0.6875rem] font-medium',
            getParticipationTone(currentRsvp),
          )}>
            {t('your_response', { status: participationLabel })}
          </span>
        )}
        {userIsOptional && (
          <span className="rounded-full bg-muted px-2 py-0.5 text-[0.6875rem] font-medium text-muted-foreground" data-testid="invitation-optional">
            {t('optional_role')}
          </span>
        )}
        {actionNotice && (
          <span className="rounded-full bg-success/15 px-2 py-0.5 text-[0.6875rem] font-medium text-success">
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
        {actorMessage && <p>{actorMessage}</p>}
        {replier && <p data-testid="invitation-replier-not-invited">{tForward('not_invited', { name: replier.name || replier.email })}</p>}
        {actorSummary?.participationComment && (
          <p className="italic">{t('actor_note', { comment: actorSummary.participationComment })}</p>
        )}
      </div>
    )}

    {/* Trust warning */}
    {showDetails && trustMessage && trustAssessment && (
      <div className={cn(
        'flex items-start gap-2 text-sm rounded-md px-3 py-2 border',
        trustAssessment.level === 'warning'
          ? 'bg-destructive/10 text-destructive border-destructive/30'
          : 'bg-warning/10 text-warning border-warning/30',
      )}>
        <AlertCircle className="w-4 h-4 mt-0.5 flex-shrink-0" />
        <span className="flex-1">{trustMessage}</span>
      </div>
    )}

    {/* A cancellation that may not remove the meeting */}
    {showDetails && cancelNotice && (
      <div className="flex items-start gap-2 text-sm rounded-md px-3 py-2 border bg-warning/10 text-warning border-warning/30">
        <AlertCircle className="w-4 h-4 mt-0.5 flex-shrink-0" />
        <span className="flex-1">{cancelNotice}</span>
      </div>
    )}

    {/* Proposed changes */}
    {showDetails && proposedChanges.length > 0 && (
      <div className="rounded-md border border-border bg-muted/30 px-3 py-2.5 text-xs">
        <div className="font-medium text-foreground mb-1.5">{t('proposed_changes')}</div>
        <div className="space-y-1.5">
          {proposedChanges.map((change) => (
            <div key={change.label}>
              <span className="font-medium text-foreground">{change.label}: </span>
              <span className="text-muted-foreground">{t('change_from_to', { before: change.before, after: change.after })}</span>
            </div>
          ))}
        </div>
      </div>
    )}

    {/* Action error */}
    {showDetails && actionError && (
      <div className="flex items-start gap-2 text-sm rounded-md px-3 py-2 bg-destructive/10 text-destructive border border-destructive/30">
        <AlertCircle className="w-4 h-4 mt-0.5 flex-shrink-0" />
        <span className="flex-1">{actionError}</span>
      </div>
    )}

    </>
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
   supportsCalendar, t, tForward, tRouting, tSeries, viewActionLabel,
}: {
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
      <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
      {canRespond && (
        <>
          {RSVP_CHOICES.map(({ status, icon: Icon, label, chosen, offered }) => (
            <button
              key={status}
              onClick={() => handleRsvp(status)}
              disabled={isProcessing}
              aria-pressed={currentRsvp === status}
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
          <div className="w-px h-5 bg-border mx-1" />
        </>
      )}

      {supportsCalendar && !existingEvent && allowsImport && !isResponseOnly && !isCancellation && (
        <>
          <button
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
            className="inline-flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground px-3 py-1.5 rounded-md border border-border hover:bg-muted transition-colors min-h-[36px] disabled:opacity-50"
          >
            <CalendarPlus className="w-3.5 h-3.5" />
            {t('add_to_calendar')}
            {calendars.length > 1 && <ChevronDown className="w-3 h-3" />}
          </button>

          {showCalendarPicker && calendars.length > 1 && pickerPosition && typeof document !== 'undefined' && createPortal(
            <div
              className="fixed w-52 bg-background rounded-lg shadow-lg border border-border z-50 py-1"
              style={{ top: pickerPosition.top, left: pickerPosition.left, right: pickerPosition.right }}
            >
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
            </div>,
            document.body,
          )}
        </>
      )}

      {canRemoveCancelled && (
        <button
          onClick={handleRemoveCancelled}
          disabled={isProcessing}
          className="inline-flex items-center gap-1.5 text-sm text-muted-foreground hover:text-destructive px-3 py-1.5 rounded-md border border-border hover:border-destructive/30 hover:bg-destructive/10 transition-colors min-h-[36px] disabled:opacity-50"
        >
          <CalendarX className="w-3.5 h-3.5" />
          {t('remove_from_calendar')}
        </button>
      )}

      {canApplyProposal && (
        <button
          onClick={handleApplyProposal}
          disabled={isProcessing}
          className="inline-flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground px-3 py-1.5 rounded-md border border-border hover:bg-muted transition-colors min-h-[36px] disabled:opacity-50"
        >
          <CalendarCheck className="w-3.5 h-3.5" />
          {t('apply_proposal')}
        </button>
      )}

      {replier && (
        <button
          onClick={handleAddReplier}
          disabled={isProcessing}
          data-testid="invitation-add-replier"
          className="inline-flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground px-3 py-1.5 rounded-md border border-border hover:bg-muted transition-colors min-h-[36px] disabled:opacity-50"
        >
          <UserPlus className="w-3.5 h-3.5" />
          {tForward('add_replier', { name: replier.name || replier.email })}
        </button>
      )}

      {canForward && (
        <button
          onClick={() => onForward?.()}
          data-testid="invitation-forward"
          className="inline-flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground px-3 py-1.5 rounded-md border border-border hover:bg-muted transition-colors min-h-[36px]"
        >
          <Forward className="w-3.5 h-3.5" />
          {tForward('menu')}
        </button>
      )}

      {supportsCalendar && (existingEvent || parsedEvent) && (
        <button
          onClick={handleViewInCalendar}
          className="inline-flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground px-3 py-1.5 rounded-md hover:bg-muted transition-colors min-h-[36px]"
        >
          <CalendarEventIcon className="w-3.5 h-3.5" />
          {viewActionLabel}
          <ArrowRight className="w-3 h-3" />
        </button>
      )}

      {!supportsCalendar && (
        <span className="text-xs text-muted-foreground italic" data-invitation-other-account={otherLogin ? '' : undefined}>
          {otherLogin ? tRouting('invitation_other_account') : t('no_calendar')}
        </span>
      )}

      {isProcessing && (
        <Loader2 className="w-4 h-4 animate-spin text-muted-foreground ms-auto" />
      )}
    </div>
    )}
    </>
  );
}
