'use client';

import { answerInvitation, joinAddress, joinedInvitation } from '@/lib/calendar-rsvp';
import { uninvitedReplier } from '@/lib/calendar-forward';
import { createPortal } from 'react-dom';
import {
  ArrowRight,
  CalendarCheck,
  CalendarX,
  Clock,
  MapPin,
  Loader2,
  Check,
  HelpCircle,
  X,
  AlertCircle,
  ChevronDown,
  ChevronUp,
  Repeat,
  Forward,
  UserPlus, CalendarEvent as CalendarEventIcon, User, CalendarPlus,
} from '@/components/icons';
import { useTranslations, useLocale } from 'next-intl';
import { InvitationPrintSync } from '@/lib/print/invitation-print';
import { useRouter } from '@/i18n/navigation';
import { isDocumentRTL } from '@/i18n/direction';

import { useCalendarStore } from '@/stores/calendar-store';

import type { Email } from '@/lib/jmap/types';
import {
  getInvitationActorSummary,
  getInvitationTrustAssessment,
  invitationAnsweredAt,
  invitationAnsweredKey,
  findParticipantByEmails,
  isSeriesInvitation,
  isFromOrganizerOf,
  storedOrganizerEmail,
  seriesAnswers,
} from '@/lib/calendar-invitation';
import { formatEventSummary, formatInvitationSchedule, type EventSummary } from '@/lib/calendar-invitation-schedule';
import { participantsAskedAgain } from '@/lib/calendar-participants';
import { planCancellationRemoval, sameRecurrenceId } from '@/lib/calendar-cancellation';
import { cn } from '@/lib/cn';
import { getEventStartDate } from '@/lib/calendar-utils';

import { sanitizeColor } from '@/lib/calendar-event-color';
import { RecipientPopover } from './recipient-popover';
import { useCalendarErrorMessage } from '@/hooks/use-calendar-error-message';

import { useCollectionNames } from "@/hooks/use-collection-names";

import { buildRecurrenceSummary } from '@/components/calendar/recurrence-editor';
import { emailKeyFor } from '@/lib/thread-utils';
import { getActorMessage, getBannerInfo, getBannerTitle, getMethodIconTone, getParticipationLabel, getParticipationTone, getTrustMessage, getViewActionLabel } from './invitation-banner-labels';
import { loadOwnInvitationCopy, loadSharedInvitationCopy } from './invitation-copies';
import { buildInvitationChangeItems, buildProposalPatch, cancellationTargets, counterTarget } from './invitation-proposal';
import { useInvitationAccounts } from "./use-invitation-accounts";
import { useInvitationState } from "./use-invitation-state";

interface CalendarInvitationBannerProps {
  email: Email;
  /**
   * Forward the message (#1797): the composer keeps its invitation part, so
   * the person it goes to can answer the organiser.
   */
  onForward?: () => void;
}

export function CalendarInvitationBanner({ email, onForward }: CalendarInvitationBannerProps) {
  // The reader stays mounted when switching messages. Keep the banner's
  // local RSVP and UI state tied to its invitation message.
  return <MessageInvitationBanner key={emailKeyFor(email)} email={email} onForward={onForward} />;
}

function MessageInvitationBanner({ email, onForward }: CalendarInvitationBannerProps) {
  const shownName = useCollectionNames();
  const t = useTranslations('email_viewer.calendar_invitation');
  const tEvent = useTranslations('ux_pim_event');
  const tCalendar = useTranslations('calendar');
  const tSeries = useTranslations('ux_p2_pim_calx');
  const tTrust = useTranslations('sender_trust');
  const tForward = useTranslations('calendar_forward');
  const describeError = useCalendarErrorMessage();
  const locale = useLocale();
  const router = useRouter();
  const tRouting = useTranslations('account_routing');
  const {
    actingEmails, activeLocalAccountId, allCalendars, answerOptions, blobAccountId, calendarInvitationParsingEnabled,
    client, deleteEvent, identityEmails, importEvents, internalMailDomains, loadSharedCopyRef, otherLogin,
    ownIdentities, parseClient, primaryIdentity, rsvpEvent, setSelectedDate, sharedCalendar, sharedMailAccount,
    storeEvents, storeSupportsCalendar, timeFormat, updateEvent, userTimeZone,
  } = useInvitationAccounts({ email });

  const {
    supportsCalendar, calendars, state, setState, parsedEvent, rsvpStatus, setRsvpStatus, answeredAt, setAnsweredAt,
    actionNotice, setActionNotice, replierAdded, setReplierAdded, actionError, setActionError, isProcessing,
    setIsProcessing, showCalendarPicker, setShowCalendarPicker, pickerPosition, setPickerPosition, pickerTriggerRef,
    selectedCalendarId, isCollapsed, setIsCollapsed, parseError, cancelRemoval, setCancelRemoval, cancelTargets,
    setCancelTargets, seriesMaster, attachment, method, isCancellation,
  } = useInvitationState({
    email, activeLocalAccountId, allCalendars, blobAccountId, calendarInvitationParsingEnabled, client,
    loadSharedCopyRef, otherLogin, parseClient, sharedMailAccount, storeSupportsCalendar,
  });

  if (!attachment || !calendarInvitationParsingEnabled) return null;

  const summary = parsedEvent ? formatEventSummary(parsedEvent) : null;
  const isResponseOnly = method === 'reply' || method === 'refresh' || method === 'counter' || method === 'declinecounter';
  const showDetails = !isCollapsed;
  const allowsRsvp = method === 'request';
  const allowsImport = method === 'request' || method === 'publish' || method === 'add' || method === 'unknown';

  const loadSharedCopy = (uid: string) => loadSharedInvitationCopy(client, sharedMailAccount, uid);
  loadSharedCopyRef.current = loadSharedCopy;
  const loadOwnCopy = (uid: string) => loadOwnInvitationCopy(client, uid);

  // The copy in the account the message belongs to. For the user's own
  // mailbox that is their own calendar: a calendar shared with them by
  // someone invited too holds that person's copy under the same uid, and
  // answering there would answer for them (or, on Stalwart 0.16, for
  // whichever address it picks; the duplicate attendees and wrong senders of
  // #634). None for a message of another login: the store's copy with that
  // uid is the active login's.
  const storedCopy = parsedEvent?.uid && !otherLogin
    ? storeEvents.find((e) => e.uid === parsedEvent.uid && (sharedMailAccount ? e.accountId === sharedMailAccount : !e.isShared))
    : null;
  const existingEvent = seriesMaster ?? storedCopy;
  const isSeries = isSeriesInvitation(parsedEvent);
  const seriesRule = isSeries && parsedEvent?.recurrenceRules?.[0]
    ? buildRecurrenceSummary(parsedEvent.recurrenceRules[0], tCalendar, locale)
    : null;

  const currentUserParticipant = existingEvent
    ? findParticipantByEmails(existingEvent, actingEmails)
    : null;

  const fallbackParsedParticipant = !currentUserParticipant && parsedEvent
    ? findParticipantByEmails(parsedEvent, actingEmails)
    : null;

  const participantForUser = currentUserParticipant || fallbackParsedParticipant;
  // Accept participant if they have attendee role OR if they are not exclusively an organizer
  // Some JMAP servers may not set roles.attendee explicitly in CalendarEvent/parse results
  const isOnlyOrganizer = participantForUser?.participant.roles
    ? (participantForUser.participant.roles.owner || participantForUser.participant.roles.chair)
      && !participantForUser.participant.roles.attendee
    : false;
  const myParticipant = participantForUser && !isOnlyOrganizer ? participantForUser : null;
  // The organizer marked the user as not required (ROLE=OPT-PARTICIPANT).
  const userIsOptional = !!myParticipant?.participant.roles?.optional;

  const currentRsvp = rsvpStatus
    || myParticipant?.participant.participationStatus
    || null;
  const userIsOrganizer = Boolean(isOnlyOrganizer);
  const senderAddress = email.from?.[0]?.email?.toLowerCase();
  const userIsSender = Boolean(senderAddress && identityEmails.includes(senderAddress));
  const bannerTitle = getBannerTitle(t, method);
  // Once answered, the banner says so instead of asking (pim-23).
  const answeredDate = myParticipant
    ? invitationAnsweredAt(
      rsvpStatus ? answeredAt : null,
      myParticipant.participant,
      currentUserParticipant ? existingEvent?.updated : null,
    )
    : null;
  const answeredKey = myParticipant && supportsCalendar ? invitationAnsweredKey(method, currentRsvp, !!answeredDate) : null;
  const answeredInfo = answeredKey
    ? tEvent(answeredKey, {
      date: answeredDate
        ? new Intl.DateTimeFormat(locale, { weekday: 'short', month: 'short', day: 'numeric', timeZone: userTimeZone }).format(answeredDate)
        : '',
    })
    : null;
  // A message of another login: what the invitation is, as usual; the actions
  // row says why there are none.
  const bannerInfo = answeredInfo ?? getBannerInfo(t, method, userIsOrganizer, supportsCalendar || otherLogin);
  // "You declined Nov 3": the weeks answered no on their own, by their date.
  const declinedOccurrences = seriesMaster && method === 'request' && !rsvpStatus
    ? seriesAnswers(seriesMaster, actingEmails).declined
    : [];
  const occurrenceDate = (recurrenceId: string) => {
    const at = new Date(`${recurrenceId.slice(0, 19)}Z`);
    return isNaN(at.getTime()) ? recurrenceId : new Intl.DateTimeFormat(locale, { month: 'short', day: 'numeric', timeZone: 'UTC' }).format(at);
  };
  const declinedInfo = declinedOccurrences.length === 0
    ? null
    : declinedOccurrences.length > 3
      ? tSeries('declined_many', { count: declinedOccurrences.length })
      : tSeries('declined_dates', {
        dates: new Intl.ListFormat(locale, { type: 'conjunction' }).format(declinedOccurrences.map(occurrenceDate)),
      });
  const trustAssessment = parsedEvent && !userIsSender ? getInvitationTrustAssessment(parsedEvent, email, method, identityEmails, internalMailDomains) : null;
  const trustMessage = trustAssessment ? getTrustMessage(t, trustAssessment) : null;
  const participationLabel = getParticipationLabel(t, currentRsvp);
  const actorSummary = parsedEvent ? getInvitationActorSummary(parsedEvent, method) : null;
  const actorName = actorSummary?.name || actorSummary?.email || t('actor_unknown');
  const actorStatus = getParticipationLabel(t, actorSummary?.participationStatus ?? null);
  // "Sent by Ben" two lines under "Organized by Ben" says nothing new (pim-p3-17).
  const actorIsOrganizer = !!actorSummary && !!summary?.organizer && (
    actorSummary.email && summary.organizerEmail
      ? actorSummary.email.toLowerCase() === summary.organizerEmail.toLowerCase()
      : !!actorSummary.name && actorSummary.name === summary.organizer
  );
  const sentByOrganizer = actorIsOrganizer && (method === 'request' || method === 'publish' || method === 'add' || method === 'cancel');
  const actorMessage = actorSummary && !sentByOrganizer ? getActorMessage(t, method, actorName, actorStatus) : null;
  // For REQUEST method, allow RSVP even if we can't find the user in participants:
  // the email was sent TO the user, so they are an attendee. handleRsvp handles
  // the import-then-find-participant flow for this case.
  const canRespond = supportsCalendar && allowsRsvp && !isResponseOnly && !userIsOrganizer
    && (Boolean(myParticipant) || method === 'request');
  // A counter proposal applies to the occurrence it names, or to the meeting itself.
  const proposalTarget = method === 'counter' && parsedEvent ? counterTarget(storeEvents, parsedEvent) : existingEvent;
  const proposalPatch = proposalTarget && parsedEvent ? buildProposalPatch(proposalTarget, parsedEvent) : null;
  // Applying a proposal sends it to every attendee. It has to come from one
  // of the meeting's participants: anyone who learned the uid can write one,
  // naming any attendee as the one proposing.
  const proposalFromParticipant = Boolean(
    proposalTarget && senderAddress && findParticipantByEmails(proposalTarget, [senderAddress]),
  );
  // Only the organizer cancels a meeting: the removal is offered when the
  // sender is the organizer of the stored events it removes and the message
  // is verified as theirs (or was handed in on this server). Anyone else,
  // authenticated or not, gets the notice without the button.
  const cancelRemovable = Boolean(
    client
    && supportsCalendar
    && isCancellation
    && !userIsSender
    && (cancelRemoval?.kind === 'delete' || cancelRemoval?.kind === 'exclude')
  );
  const cancelFromOrganizer = isFromOrganizerOf(cancelTargets, email);
  const canRemoveCancelled = cancelRemovable && cancelFromOrganizer && trustAssessment?.level === 'trusted';
  const cancelOrganizer = storedOrganizerEmail(cancelTargets);
  const cancelNotice = !cancelRemovable || canRemoveCancelled
    ? null
    : !cancelFromOrganizer && cancelOrganizer
      ? tTrust('cancel_not_organizer', { sender: senderAddress ?? '', organizer: cancelOrganizer })
      : tTrust('cancel_unverified');
  const cancellationOutdated = isCancellation && cancelRemoval?.kind === 'outdated';

  const resolveExistingEventForRsvp = async () => {
    if (sharedMailAccount) return existingEvent;
    if (!client || !existingEvent) {
      return existingEvent;
    }

    if (existingEvent.participants && Object.keys(existingEvent.participants).length > 0) {
      return existingEvent;
    }

    const hydratedEvent = await client.getCalendarEvent(existingEvent.id);
    if (!hydratedEvent) {
      return existingEvent;
    }

    useCalendarStore.setState((state) => ({
      events: state.events.map((event) => event.id === hydratedEvent.id ? hydratedEvent : event),
    }));

    return hydratedEvent;
  };

  const handleRsvp = async (status: 'accepted' | 'tentative' | 'declined') => {
    if (!client || !parsedEvent || isProcessing) return;
    // An invitation of a shared or group mailbox goes into that account's calendar.
    const calId = sharedMailAccount
      ? sharedCalendar?.id
      : selectedCalendarId || calendars.find((c) => c.isDefault)?.id || calendars[0]?.id;
    setActionNotice(null);
    setActionError(null);
    setIsProcessing(true);
    try {
      const outcome = await answerInvitation({
        client,
        store: { rsvpEvent, updateEvent, importEvents, events: () => useCalendarStore.getState().events },
        parsedEvent,
        existingEvent,
        myParticipant,
        actingEmails,
        calendarId: calId,
        sharedMailAccount,
        answerOptions,
        // Not listed (a forwarded invitation): join with the address it came to.
        joinAs: otherLogin ? undefined : joinAddress(email, [primaryIdentity, ...ownIdentities].filter((i) => i != null)),
        resolveExisting: () => (existingEvent
          ? resolveExistingEventForRsvp()
          : parsedEvent.uid ? loadSharedCopy(parsedEvent.uid) : Promise.resolve(null)),
        // The copy just added, when the calendar hasn't loaded its dates.
        findImported: (uid) => (sharedMailAccount ? loadSharedCopy(uid) : loadOwnCopy(uid)),
      }, status);
      // 'stopped': a plugin stopped it and said why; keep the old answer.
      if (outcome === 'answered') {
        setRsvpStatus(status);
        setAnsweredAt(new Date());
        setActionNotice(t('rsvp_sent'));
        setState('parsed');
      } else if (outcome === 'added') {
        setActionNotice(t('added'));
        setState('parsed');
      } else if (outcome === 'failed') {
        setActionError(t('action_failed'));
      }
    } catch (err) {
      console.error('[CalendarInvitation] RSVP failed:', err);
      setActionError(describeError(err, t('action_failed')));
    } finally {
      setIsProcessing(false);
    }
  };

  const handleViewInCalendar = () => {
    const target = existingEvent?.start ? existingEvent : parsedEvent;
    if (target?.start) {
      const parsedDate = getEventStartDate({
        start: target.start,
        utcStart: target.utcStart ?? null,
        showWithoutTime: target.showWithoutTime ?? false,
        timeZone: target.timeZone,
      });
      if (!Number.isNaN(parsedDate.getTime())) {
        setSelectedDate(parsedDate);
      }
    }

    setShowCalendarPicker(false);
    router.push('/calendar');
  };

  const handleImport = async (calendarId?: string) => {
    const calId = calendarId || selectedCalendarId || calendars.find((c) => c.isDefault)?.id || calendars[0]?.id;
    if (!client || !parsedEvent || !calId || isProcessing) {
      if (!calId) setActionError(t('action_failed'));
      return;
    }
    setActionNotice(null);
    setActionError(null);
    setIsProcessing(true);
    try {
      const count = await importEvents(client, [parsedEvent], calId, { throwIfNoneImported: true });
      if (count === null) return;
      if (count > 0) {
        setActionNotice(t('added'));
        setState('parsed');
      } else {
        setActionError(t('action_failed'));
      }
    } catch (err) {
      setActionError(describeError(err, t('action_failed')));
    } finally {
      setIsProcessing(false);
    }
  };

  const formatSchedule = (eventSummary: EventSummary) => formatInvitationSchedule(eventSummary, {
    locale,
    timeZone: userTimeZone,
    hour12: timeFormat === '12h',
  });

  const proposedChanges = method === 'counter' && proposalTarget && parsedEvent
    ? buildInvitationChangeItems(t, proposalTarget, parsedEvent, formatSchedule)
    : [];
  const canApplyProposal = Boolean(
    client
    && proposalTarget?.id
    && userIsOrganizer
    && method === 'counter'
    && proposalPatch
    && proposalFromParticipant
  );
  const viewActionLabel = getViewActionLabel(t, method, userIsOrganizer);

  const handleApplyProposal = async () => {
    if (!client || !proposalTarget?.id || !proposalPatch || isProcessing) {
      return;
    }

    setActionNotice(null);
    setActionError(null);
    setIsProcessing(true);

    try {
      // A proposal for another time moves the event: its attendees are asked
      // again, as the editor and a drag ask them (participantsAskedAgain).
      const moves = (['start', 'duration', 'timeZone', 'showWithoutTime'] as const).some((key) => key in proposalPatch);
      const participants = moves ? participantsAskedAgain(proposalTarget) : null;
      if (!(await updateEvent(client, proposalTarget.id, participants ? { ...proposalPatch, participants } : proposalPatch, true))) return;
      setActionNotice(t('proposal_applied'));
      setState('parsed');
      setRsvpStatus(null);
    } catch (err) {
      setActionError(describeError(err, t('action_failed')));
    } finally {
      setIsProcessing(false);
    }
  };

  const handleRemoveCancelled = async () => {
    const cancel = parsedEvent;
    if (!client || !cancel?.uid || isProcessing) return;
    setActionNotice(null);
    setActionError(null);
    setIsProcessing(true);
    try {
      // Planned again on the events as they are now: the calendar may have
      // changed since the mail was opened.
      const stored = await client.queryCalendarEvents({ uid: cancel.uid });
      const removal = planCancellationRemoval(stored, cancel);
      const targets = cancellationTargets(stored, removal);
      setCancelRemoval(removal);
      setCancelTargets(targets);
      if (!isFromOrganizerOf(targets, email)) return;
      // No scheduling messages: the organizer cancelled it, there is no one
      // to tell.
      if (removal.kind === 'delete') {
        for (const id of removal.ids) {
          if (!(await deleteEvent(client, id, false))) return;
        }
      } else if (removal.kind === 'exclude') {
        if (!(await updateEvent(client, removal.id, removal.patch, false))) return;
      } else {
        return;
      }
      // Occurrences of it in view go as well.
      useCalendarStore.setState((s) => ({
        events: s.events.filter((event) => event.uid !== cancel.uid
          || (Boolean(cancel.recurrenceId) && !sameRecurrenceId(event, cancel))),
      }));
      setCancelRemoval({ kind: 'none' });
      setActionNotice(t('removed_from_calendar'));
    } catch (err) {
      setActionError(describeError(err, t('action_failed')));
    } finally {
      setIsProcessing(false);
    }
  };

  if (state === 'loading') {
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

  if (state === 'error') {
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

  const iconTone = getMethodIconTone(method, actorSummary?.participationStatus);

  const hasStatusPills = Boolean(
    existingEvent
    || userIsOrganizer
    || (participationLabel && myParticipant)
    || userIsOptional
    || actionNotice
    || (parsedEvent?.status && parsedEvent.status !== 'confirmed')
  );

  // Someone the invitation was forwarded to answered: the organiser may add
  // them. Only for an answer that is theirs, checked like any reply.
  const replier = client && supportsCalendar && !sharedMailAccount && !otherLogin
    && trustAssessment?.level === 'trusted' && !existingEvent?.recurrenceId && !replierAdded
    ? uninvitedReplier(existingEvent, parsedEvent, method, identityEmails)
    : null;

  const handleAddReplier = async () => {
    if (!client || !replier || isProcessing) return;
    setActionNotice(null);
    setActionError(null);
    setIsProcessing(true);
    try {
      const target = await resolveExistingEventForRsvp();
      if (!target) {
        setActionError(t('action_failed'));
        return;
      }
      const { participants } = joinedInvitation(target, replier, replier.status);
      if (await updateEvent(client, target.id, { participants }, true)) {
        setReplierAdded(true);
        setActionNotice(tForward('added'));
      }
    } catch (err) {
      setActionError(describeError(err, t('action_failed')));
    } finally {
      setIsProcessing(false);
    }
  };

  // A meeting the user is invited to, or organises, goes on as it came.
  const canForward = Boolean(onForward) && method === 'request' && !isCancellation && !email.keywords?.$draft;

  const showActionsRow = showDetails && (
    canForward
    || replier
    || canRespond
    || (supportsCalendar && !existingEvent && allowsImport && !isResponseOnly && !isCancellation)
    || canApplyProposal
    || (supportsCalendar && (existingEvent || parsedEvent))
    || !supportsCalendar
  );

  return (
    <div
      className={cn(
        "flex items-start gap-3 rounded-md transition-colors",
        isCollapsed && "cursor-pointer hover:bg-muted/50",
      )}
      onClick={isCollapsed ? () => setIsCollapsed(false) : undefined}
      onKeyDown={isCollapsed ? (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          setIsCollapsed(false);
        }
      } : undefined}
      role={isCollapsed ? 'button' : undefined}
      tabIndex={isCollapsed ? 0 : undefined}
      aria-expanded={isCollapsed ? false : undefined}
    >
      {/* When and where, for the printout of this message: its print copy has no card. */}
      {summary && (
        <InvitationPrintSync
          emailId={email.id}
          print={{
            heading: bannerTitle,
            rows: ([
              [t('change_title'), summary.title ?? ''],
              [t('change_time'), summary.start ? formatSchedule(summary) : ''],
              [t('change_location'), summary.location ?? ''],
              [t('organizer_label'), summary.organizer ? (summary.organizerEmail && summary.organizerEmail !== summary.organizer ? `${summary.organizer} <${summary.organizerEmail}>` : summary.organizer) : ''],
            ] as Array<[string, string]>).filter(([, value]) => value),
          }}
        />
      )}
      {/* Avatar-style icon */}
      <div className={cn(
        "w-10 h-10 rounded-full flex items-center justify-center flex-shrink-0 shadow-sm",
        iconTone,
      )}>
        {isCancellation ? (
          <CalendarX className="w-5 h-5" />
        ) : (
          <CalendarEventIcon className="w-5 h-5" />
        )}
      </div>

      {/* Content column */}
      <div className="flex-1 min-w-0 space-y-2">
        {/* Eyebrow + title + collapse */}
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0 flex-1">
            <div className="text-[0.6875rem] font-semibold text-muted-foreground">
              {bannerTitle}
            </div>
            {summary?.title && (
              <h3 className={cn(
                "text-sm font-semibold leading-snug break-words",
                isCancellation ? "line-through text-muted-foreground" : "text-foreground",
              )}>
                {summary.title}
              </h3>
            )}
          </div>

          <div className="flex items-center gap-1.5 flex-shrink-0">
            {/* A reply or proposal carries the event's sequence too: it is no update (#1755). */}
            {!isResponseOnly && parsedEvent?.sequence != null && parsedEvent.sequence > 0 && (
              <span className="rounded-full bg-muted px-2 py-0.5 text-[0.625rem] font-medium text-muted-foreground whitespace-nowrap">
                {t('event_updated', { sequence: parsedEvent.sequence })}
              </span>
            )}
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                setIsCollapsed((prev) => !prev);
              }}
              aria-expanded={!isCollapsed}
              className="text-xs text-muted-foreground hover:text-foreground flex items-center gap-0.5 transition-colors"
            >
              {isCollapsed ? <ChevronDown className="w-3 h-3" /> : <ChevronUp className="w-3 h-3" />}
              {isCollapsed ? t('expand') : t('collapse')}
            </button>
          </div>
        </div>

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

        {/* Actions */}
        {showActionsRow && (
          <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
          {canRespond && (
            <>
              <button
                onClick={() => handleRsvp('accepted')}
                disabled={isProcessing}
                aria-pressed={currentRsvp === 'accepted'}
                className={cn(
                  "inline-flex items-center gap-1.5 text-sm font-medium px-3 py-1.5 rounded-md transition-colors min-h-[36px] disabled:opacity-50 border",
                  currentRsvp === 'accepted'
                    ? "bg-success/15 text-success border-success/30"
                    : "text-muted-foreground hover:text-success border-border hover:border-success/30 hover:bg-success/10",
                )}
              >
                <Check className="w-3.5 h-3.5" />
                {t('accept')}
              </button>
              <button
                onClick={() => handleRsvp('tentative')}
                disabled={isProcessing}
                aria-pressed={currentRsvp === 'tentative'}
                className={cn(
                  "inline-flex items-center gap-1.5 text-sm font-medium px-3 py-1.5 rounded-md transition-colors min-h-[36px] disabled:opacity-50 border",
                  currentRsvp === 'tentative'
                    ? "bg-warning/15 text-warning border-warning/30"
                    : "text-muted-foreground hover:text-warning border-border hover:border-warning/30 hover:bg-warning/10",
                )}
              >
                <HelpCircle className="w-3.5 h-3.5" />
                {t('maybe')}
              </button>
              <button
                onClick={() => handleRsvp('declined')}
                disabled={isProcessing}
                aria-pressed={currentRsvp === 'declined'}
                className={cn(
                  "inline-flex items-center gap-1.5 text-sm font-medium px-3 py-1.5 rounded-md transition-colors min-h-[36px] disabled:opacity-50 border",
                  currentRsvp === 'declined'
                    ? "bg-destructive/15 text-destructive border-destructive/30"
                    : "text-muted-foreground hover:text-destructive border-border hover:border-destructive/30 hover:bg-destructive/10",
                )}
              >
                <X className="w-3.5 h-3.5" />
                {t('decline')}
              </button>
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
      </div>
    </div>
  );
}
