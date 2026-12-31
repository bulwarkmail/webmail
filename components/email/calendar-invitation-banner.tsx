'use client';

import { answerInvitation, attendeeOf, joinAddress, joinedInvitation } from '@/lib/calendar-rsvp';
import { uninvitedReplier } from '@/lib/calendar-forward';

import {
  CalendarX,
  ChevronDown,
  ChevronUp,
  CalendarEvent as CalendarEventIcon,
} from '@/components/icons';
import { useTranslations, useLocale } from 'next-intl';
import { InvitationPrintSync } from '@/lib/print/invitation-print';
import { useRouter } from '@/i18n/navigation';

import { useCalendarStore } from '@/stores/calendar-store';

import type { CalendarEvent, Email } from '@/lib/jmap/types';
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
import { calendarAddressKey } from '@/lib/calendar-address';
import { participantsAskedAgain } from '@/lib/calendar-participants';
import { planCancellationRemoval, sameRecurrenceId } from '@/lib/calendar-cancellation';
import { cn } from '@/lib/cn';
import { getEventStartDate } from '@/lib/calendar-utils';

import { useCalendarErrorMessage } from '@/hooks/use-calendar-error-message';

import { useCollectionNames } from "@/hooks/use-collection-names";

import { buildRecurrenceSummary } from '@/components/calendar/recurrence-editor';
import { actionKeyFor, originOf } from '@/lib/mail-origin';
import { useAuthStore } from '@/stores/auth-store';
import { useEmailStore } from '@/stores/email-store';
import { getActorMessage, getBannerInfo, getBannerTitle, getParticipationLabel, getTrustMessage, getViewActionLabel } from './invitation-banner-labels';
import { ReaderNotice } from './reader-banners';
import { onNotTold } from '@/lib/jmap/not-told';
import { loadOwnInvitationCopy, loadSharedInvitationCopy } from './invitation-copies';
import { renderInvitationActions, renderInvitationDetails, renderInvitationError, renderInvitationLoading } from './invitation-banner-parts';
import { buildInvitationChangeItems, buildProposalPatch, cancellationTargets, counterTarget } from './invitation-proposal';
import { useInvitationAccounts } from "./use-invitation-accounts";
import { useInvitationState } from "./use-invitation-state";
import { useStoredVersion } from './use-stored-version';
import { useInvitationUpdate } from "./use-invitation-update";
import { useGuestAnswer } from './use-guest-answer';
import { answerLines, takeOverGuestAnswer } from '@/lib/guest-answer';
import { applyInvitationUpdate, copyOf, inInvitationAccount, isMailGone } from '@/lib/invitation-update';
import { INVITATION_UPDATES_CAPABILITY } from '@/lib/jmap/core/protocol';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { useConfirmDialog } from '@/hooks/use-confirm-dialog';

interface CalendarInvitationBannerProps {
  email: Email;
  /**
   * Forward the message (#1797): the composer keeps its invitation part, so
   * the person it goes to can answer the organiser.
   */
  onForward?: () => void;
}

export function CalendarInvitationBanner({ email, onForward }: CalendarInvitationBannerProps) {
  const activeAccountId = useAuthStore((s) => s.activeAccountId);
  const viewingAccountId = useEmailStore((s) => s.viewingAccountId);
  const viewedOwnerAccountId = useEmailStore((s) => {
    const folders = s.viewingAccountId
      ? (s.accountMailboxes?.[s.viewingAccountId] ?? (s.viewingAccountId === activeAccountId ? s.mailboxes : []))
      : s.mailboxes;
    const mb = folders?.find((m) => m.id === s.selectedMailbox)
      ?? (s.viewingAccountId ? s.accountSharedMailboxes?.[s.viewingAccountId]?.find((m) => m.id === s.selectedMailbox) : undefined);
    return mb?.isShared ? mb.accountId : undefined;
  });
  // The reader stays mounted when switching messages. Key on actionKeyFor(email)
  // (carrying source stamps or mailOrigin when present) and, for unstamped rows
  // without origin, the viewed login and shared owner so switching between two
  // accounts' invitations with the same email id resets all RSVP and UI state.
  const baseKey = actionKeyFor(email);
  const scopedKey = email.sourceAccountId || originOf(email)
    ? baseKey
    : `${viewingAccountId ?? activeAccountId ?? ''}|${viewedOwnerAccountId ?? ''}|${baseKey}`;
  return <MessageInvitationBanner key={scopedKey} email={email} onForward={onForward} />;
}

function MessageInvitationBanner({ email, onForward }: CalendarInvitationBannerProps) {
  const shownName = useCollectionNames();
  const t = useTranslations('email_viewer.calendar_invitation');
  const tUpdate = useTranslations('invitation_update');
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
    supportsCalendar, calendars, state, setState, isLookingUp, parsedEvent, rsvpStatus, setRsvpStatus, answeredAt, setAnsweredAt,
    actionNotice, setActionNotice, replierAdded, setReplierAdded, actionError, setActionError, isProcessing,
    setIsProcessing, showCalendarPicker, setShowCalendarPicker, pickerPosition, setPickerPosition, pickerTriggerRef,
    selectedCalendarId, isCollapsed, setIsCollapsed, parseError, cancelRemoval, setCancelRemoval, cancelTargets,
    setCancelTargets, seriesMaster, setSeriesMaster, attachment, method, isCancellation,
  } = useInvitationState({
    email, activeLocalAccountId, allCalendars, blobAccountId, calendarInvitationParsingEnabled, client,
    loadSharedCopyRef, otherLogin, parseClient, sharedMailAccount, storeSupportsCalendar,
  });

  // The copy in the account the message belongs to. For the user's own
  // mailbox that is their own calendar: a calendar shared with them by
  // someone invited too holds that person's copy under the same uid, and
  // answering there would answer for them (or, on Stalwart 0.16, for
  // whichever address it picks; the duplicate attendees and wrong senders of
  // #634). None for a message of another login: the store's copy with that
  // uid is the active login's.
  const storedCopies = parsedEvent?.uid && !otherLogin
    ? storeEvents.filter((e) => inInvitationAccount(e, activeLocalAccountId, sharedMailAccount) && e.uid === parsedEvent.uid)
    : [];
  // Where single days of a series are kept on their own, the day this is about.
  const takesUpdates = !!client?.hasCapability(INVITATION_UPDATES_CAPABILITY);
  const storedCopy = parsedEvent && takesUpdates
    ? copyOf(storedCopies, parsedEvent)
    : storedCopies[0] ?? null;
  // The day an invitation to one day of a series is about, and the event itself
  // where the calendar lists only days of it. Undefined until it is known.
  const { storedVersion, noSuchDay } = useStoredVersion(
    client, storedCopies, method === 'request' && (parsedEvent?.recurrenceId || takesUpdates) ? parsedEvent : null,
  );
  const existingEvent = seriesMaster ?? storedVersion ?? storedCopy;
  const { update, markTaken, checkAgain } = useInvitationUpdate({
    client,
    blobId: attachment?.blobId,
    stored: method === 'request' && !sharedMailAccount ? existingEvent : null,
  });
  // A guest's answer to an event of the user's own.
  const { answer: guestAnswer, setReport: setAnswerReport, checkAgain: checkAnswerAgain } = useGuestAnswer(
    client, method === 'reply' && !sharedMailAccount && !otherLogin ? attachment?.blobId : undefined,
  );
  const isNewer = update === 'newer';
  const allowsImport = method === 'request' || method === 'publish' || method === 'add' || method === 'unknown';
  // Until it is known what the message is to the calendar, an answer could go
  // to the old version or to another day.
  const isChecking = (isLookingUp && allowsImport) || update === 'checking' || guestAnswer === 'checking' || (method === 'request' && !!parsedEvent && storedVersion === undefined);
  // The calendar has an older version, or only other days of the series. One
  // more day can't go next to those: the server shows one day of a series at
  // most when the series isn't there.
  const otherDayOnly = update === 'otherDays' && !!parsedEvent?.recurrenceId;
  const takesOver = isNewer || (update === 'otherDays' && !otherDayOnly);
  // The series is in the calendar without this day, and the message doesn't
  // bring it back. After a check that failed it might: then an answer asks again.
  const isDayGone = noSuchDay && !takesOver && !isChecking && update !== 'failed';
  const { dialogProps: updateDialogProps, confirm: confirmUpdate } = useConfirmDialog();

  if (!attachment || !calendarInvitationParsingEnabled) return null;

  const summary = parsedEvent ? formatEventSummary(parsedEvent) : null;
  const isResponseOnly = method === 'reply' || method === 'refresh' || method === 'counter' || method === 'declinecounter';
  const showDetails = !isCollapsed;
  const allowsRsvp = method === 'request';

  const loadSharedCopy = (uid: string) => loadSharedInvitationCopy(client, sharedMailAccount, uid, activeLocalAccountId);
  loadSharedCopyRef.current = loadSharedCopy;
  const loadOwnCopy = () => loadOwnInvitationCopy(client, parsedEvent ?? {});

  const isSeries = isSeriesInvitation(parsedEvent);
  const seriesRule = isSeries && parsedEvent?.recurrenceRules?.[0]
    ? buildRecurrenceSummary(parsedEvent.recurrenceRules[0], tCalendar, locale)
    : null;

  // The answer to one day is that day's own: the series' says nothing about it.
  const answeredCopy = parsedEvent?.recurrenceId && method === 'request' ? storedVersion ?? null : existingEvent;
  const currentUserParticipant = answeredCopy
    ? findParticipantByEmails(answeredCopy, actingEmails)
    : null;

  const fallbackParsedParticipant = !currentUserParticipant && parsedEvent
    ? findParticipantByEmails(parsedEvent, actingEmails)
    : null;

  const participantForUser = currentUserParticipant || fallbackParsedParticipant;
  const { participant: myParticipant, isOrganizer: userIsOrganizer } = attendeeOf(participantForUser, parsedEvent);
  // The organizer marked the user as not required (ROLE=OPT-PARTICIPANT).
  const userIsOptional = !!myParticipant?.participant.roles?.optional;

  const currentRsvp = rsvpStatus
    || myParticipant?.participant.participationStatus
    || null;
  const senderAddress = calendarAddressKey(email.from?.[0]?.email) || undefined;
  const userIsSender = Boolean(senderAddress && identityEmails.includes(senderAddress));
  const bannerTitle = getBannerTitle(t, method);
  // Once answered, the banner says so instead of asking (pim-23).
  const answeredDate = myParticipant
    ? invitationAnsweredAt(
      rsvpStatus ? answeredAt : null,
      myParticipant.participant,
      currentUserParticipant ? answeredCopy?.updated : null,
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
  const answerReport = guestAnswer && typeof guestAnswer === 'object' ? guestAnswer : null;
  const saysMoreOnAnswer = guestAnswer === 'checking' || guestAnswer === 'failed' || guestAnswer === 'gone'
    || (!!answerReport && answerLines(answerReport).some(({ text }) => text));
  const bannerInfo = saysMoreOnAnswer ? null : isDayGone ? tUpdate('day_gone') : isNewer ? tUpdate('newer_info')
    : update === 'otherDays' ? tUpdate(otherDayOnly ? 'other_day_info' : 'other_days_info')
      : answeredInfo ?? getBannerInfo(t, method, userIsOrganizer, supportsCalendar || otherLogin, !!client?.hasAccountCapability('urn:stalwart:jmap'));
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
  const actorSummary = parsedEvent ? getInvitationActorSummary(parsedEvent, method, senderAddress) : null;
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
  // Answering takes over what the message brings first, so it needs what that
  // needs: the answer would go to the old version, or to another day.
  const canUpdate = takesOver && trustAssessment?.level !== 'warning';
  const guestName = answerReport?.guest?.name || answerReport?.guest?.email || actorName;
  const guestAnswers = answerReport ? answerLines(answerReport).map(({ answer, text }) => {
    const said = getActorMessage(t, 'reply', guestName, getParticipationLabel(t, answer.status));
    return {
      said: answer.recurrenceId ? `${occurrenceDate(answer.recurrenceId)}: ${said}` : said,
      comment: answer.comment,
      // The warning about the sender names both addresses already.
      text: text && !(text === 'answer_not_from_guest' && trustMessage) ? tUpdate(text, { name: guestName }) : null,
    };
  }) : [];
  const canTakeAnswer = !!answerReport?.answers.some((answer) => answer.outcome === 'newer') && trustAssessment?.level !== 'warning';
  const canRespond = supportsCalendar && allowsRsvp && !isResponseOnly && !userIsOrganizer
    && (Boolean(myParticipant) || method === 'request')
    && (!takesOver || canUpdate) && !otherDayOnly && !isDayGone;
  // A counter proposal applies to the occurrence it names, or to the meeting itself.
  const proposalTarget = method === 'counter' && parsedEvent ? counterTarget(storedCopies, parsedEvent) : existingEvent;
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

  /**
   * Puts the organizer's version over the copy in the calendar. When nothing
   * confirms the sender the user is asked first: the message may change the
   * event, and only they can know whether it is the organizer's. Null when
   * they don't want it.
   */
  const takeOver = async (): Promise<CalendarEvent | null> => {
    if (!client || !parsedEvent?.uid) return null;
    if (trustAssessment?.level !== 'trusted' && !(await confirmUpdate({
      title: tUpdate('newer_confirm_title'),
      message: tUpdate('newer_confirm'),
      confirmText: tUpdate('update_event'),
    }))) return null;
    setIsProcessing(true);
    const taken = await applyInvitationUpdate(client, attachment.blobId, parsedEvent, activeLocalAccountId, update === 'otherDays');
    if (isSeries) setSeriesMaster(taken);
    setRsvpStatus(null);
    markTaken();
    return taken;
  };

  const handleUpdate = async () => {
    if (isProcessing) return;
    setActionNotice(null);
    setActionError(null);
    try {
      if (await takeOver()) setActionNotice(tCalendar('notifications.event_updated'));
    } catch (err) {
      console.error('[CalendarInvitation] update failed:', err);
      setActionError(isMailGone(err) ? tUpdate('mail_gone') : describeError(err, t('action_failed')));
    } finally {
      setIsProcessing(false);
    }
  };

  /** Writes the guest's answer into the event; asked first when nothing confirms that it is theirs. */
  const handleTakeAnswer = async () => {
    if (!client || !parsedEvent || isProcessing) return;
    setActionNotice(null);
    setActionError(null);
    try {
      if (trustAssessment?.level !== 'trusted' && !(await confirmUpdate({
        title: tUpdate('newer_confirm_title'),
        message: tUpdate('answer_confirm'),
        confirmText: tUpdate('update_event'),
      }))) return;
      setIsProcessing(true);
      setAnswerReport(await takeOverGuestAnswer(client, attachment.blobId, parsedEvent, activeLocalAccountId));
    } catch (err) {
      console.error('[CalendarInvitation] taking an answer over failed:', err);
      setActionError(isMailGone(err) ? tUpdate('mail_gone') : describeError(err, t('action_failed')));
    } finally {
      setIsProcessing(false);
    }
  };

  const handleRsvp = async (status: 'accepted' | 'tentative' | 'declined') => {
    if (!client || !parsedEvent || isProcessing) return;
    // An invitation of a shared or group mailbox goes into that account's calendar.
    const calId = sharedMailAccount
      ? sharedCalendar?.id
      : selectedCalendarId || calendars.find((c) => c.isDefault)?.id || calendars[0]?.id;
    setActionNotice(null);
    setActionError(null);
    // Nobody heard of an answer when the server says so (the meeting is over, say).
    let sent = true;
    const stopListening = onNotTold(() => { sent = false; });
    try {
      if (update === 'failed' || update === 'gone') {
        setIsProcessing(true);
        const outcome = await checkAgain();
        // Another version after all: the banner shows it now, before it is answered.
        if (outcome === 'newer' || outcome === 'otherDays') return;
        if (outcome === 'failed') { setActionError(t('action_failed')); return; }
        if (outcome === 'gone') { setActionError(tUpdate('mail_gone')); return; }
        if (noSuchDay) return;
      }
      const taken = takesOver ? await takeOver() : null;
      if (takesOver && !taken) return;
      const stored = taken ?? existingEvent;
      setIsProcessing(true);
      const outcome = await answerInvitation({
        client,
        login: activeLocalAccountId,
        store: { rsvpEvent, updateEvent, importEvents, events: () => useCalendarStore.getState().events },
        parsedEvent,
        existingEvent: stored,
        myParticipant: (taken && findParticipantByEmails(taken, actingEmails)) ?? myParticipant,
        actingEmails,
        calendarId: calId,
        sharedMailAccount,
        answerOptions,
        // Not listed (a forwarded invitation): join with the address it came to.
        joinAs: otherLogin ? undefined : joinAddress(email, [primaryIdentity, ...ownIdentities].filter((i) => i != null)),
        resolveExisting: () => (taken ? Promise.resolve(taken) : existingEvent
          ? resolveExistingEventForRsvp()
          : parsedEvent.uid ? loadSharedCopy(parsedEvent.uid) : Promise.resolve(null)),
        // The copy just added, when the calendar hasn't loaded its dates.
        findImported: (uid) => (sharedMailAccount ? loadSharedCopy(uid) : loadOwnCopy()),
      }, status);
      // 'stopped': a plugin stopped it and said why; keep the old answer.
      if (outcome === 'answered') {
        setRsvpStatus(status);
        setAnsweredAt(new Date());
        if (sent) setActionNotice(t('rsvp_sent'));
        setState('parsed');
      } else if (outcome === 'added') {
        setActionNotice(t('added'));
        setState('parsed');
      } else if (outcome === 'failed') {
        setActionError(t('action_failed'));
      }
    } catch (err) {
      console.error('[CalendarInvitation] RSVP failed:', err);
      setActionError(isMailGone(err) ? tUpdate('mail_gone') : describeError(err, t('action_failed')));
    } finally {
      stopListening();
      setIsProcessing(false);
    }
  };

  const handleViewInCalendar = () => {
    const target = existingEvent?.start && !isDayGone ? existingEvent : parsedEvent;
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

  // A newer version of one day of a series is compared with that day.
  const updateTarget = isNewer && parsedEvent ? (parsedEvent.recurrenceId ? storedVersion ?? null : existingEvent) : null;
  const proposedChanges = method === 'counter' && proposalTarget
    ? buildInvitationChangeItems(t, tCalendar('form.meeting_link'), proposalTarget, proposalPatch, formatSchedule)
    : updateTarget
      ? buildInvitationChangeItems(t, tCalendar('form.meeting_link'), updateTarget, buildProposalPatch(updateTarget, parsedEvent, true), formatSchedule)
      : [];
  // An event that became a series, one with another rhythm, or a single one again.
  if (updateTarget && !parsedEvent?.recurrenceId) {
    const ruleOf = (event: Partial<CalendarEvent> | null) =>
      (event?.recurrenceRules?.[0] ? buildRecurrenceSummary(event.recurrenceRules[0], tCalendar, locale) : null) ?? t('change_empty');
    const [before, after] = [ruleOf(updateTarget), ruleOf(parsedEvent)];
    if (before !== after) proposedChanges.push({ label: tCalendar('print.repeats'), before, after });
  }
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

  if (state === 'loading') return renderInvitationLoading(t);

  if (state === 'error') return renderInvitationError(t, parseError);

  const hasStatusPills = Boolean(
    (existingEvent && !saysMoreOnAnswer && !isDayGone)
    || userIsOrganizer
    || (participationLabel && myParticipant && !saysMoreOnAnswer && !isDayGone)
    || userIsOptional
    || actionNotice
    || (parsedEvent?.status && parsedEvent.status !== 'confirmed')
  );

  // Someone the invitation was forwarded to answered: the organiser may add
  // them. Only for an answer that is theirs, checked like any reply.
  const replier = client && supportsCalendar && !sharedMailAccount && !otherLogin
    && trustAssessment?.level === 'trusted' && !existingEvent?.recurrenceId && !replierAdded
    ? uninvitedReplier(existingEvent, parsedEvent, method, identityEmails, senderAddress)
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
    || canUpdate
    || canTakeAnswer
    || guestAnswer === 'failed'
    || canRespond
    || (supportsCalendar && !existingEvent && allowsImport && !isResponseOnly && !isCancellation)
    || canApplyProposal
    || (supportsCalendar && (existingEvent || parsedEvent))
    || !supportsCalendar
  );

  // The reader's notice row (ReaderNotice): the icon plain, the event and
  // what kind of message it is as the notice's name, the buttons under the
  // details, as they always were. Folded away, the whole row opens it.
  const collapsedRow = isCollapsed ? {
    onClick: () => setIsCollapsed(false),
    onKeyDown: (e: { key: string; preventDefault: () => void }) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        setIsCollapsed(false);
      }
    },
    role: 'button',
    tabIndex: 0,
    'aria-expanded': false,
  } : {};
  return (
    <ReaderNotice
      icon={isCancellation ? CalendarX : CalendarEventIcon}
      tone={isCancellation ? 'muted' : 'foreground'}
      label={summary?.title ? `${bannerTitle}: ${summary.title}` : bannerTitle}
      rootProps={{ className: cn('rounded-md transition-colors', isCollapsed && 'cursor-pointer hover:bg-muted/50'), ...collapsedRow }}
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
      <div className="space-y-2">
        {/* Title + collapse. Without a title the banner's own title is the line. */}
        <div>
          <div className="flex items-start justify-between gap-2">
            <h3 className={cn(
              "min-w-0 flex-1 text-sm font-semibold leading-snug break-words",
              isCancellation ? "line-through text-muted-foreground" : "text-foreground",
            )}>
              {summary?.title || bannerTitle}
            </h3>

            <div className="flex items-center gap-1.5 flex-shrink-0">
              {/* A reply or proposal carries the event's sequence too: it is no update (#1755). */}
              {!isResponseOnly && !takesOver && parsedEvent?.sequence != null && parsedEvent.sequence > 0 && (
                <span className="rounded-full bg-muted px-2 py-0.5 text-3xs font-medium text-muted-foreground whitespace-nowrap">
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
          {/* What kind of message it is, folded away too. */}
          {summary?.title && <div className="text-xs text-muted-foreground">{bannerTitle}</div>}
        </div>

        {renderInvitationDetails({
          actionError, actionNotice, actorMessage, actorSummary, bannerInfo, cancelNotice, cancellationOutdated,
          currentRsvp, declinedInfo, existingEvent: isDayGone ? null : existingEvent, formatSchedule, guestAnswer, guestAnswers, hasStatusPills, saysMoreOnAnswer, myParticipant: isDayGone ? null : myParticipant, parsedEvent,
          participationLabel, proposedChanges, replier, seriesRule, showDetails, summary, t, tForward, tSeries, tUpdate,
          trustAssessment, trustMessage, updateState: update, userIsOptional, userIsOrganizer,
        })}
        {renderInvitationActions({
          allowsImport, calendars, canApplyProposal, canForward, canRemoveCancelled, canRespond, canUpdate: canUpdate || canTakeAnswer, checkAnswerAgain: guestAnswer === 'failed' ? checkAnswerAgain : null, isChecking,
          currentRsvp: takesOver ? null : currentRsvp, handleUpdate: canTakeAnswer ? handleTakeAnswer : handleUpdate, existingEvent, handleAddReplier, handleApplyProposal, handleImport, handleRemoveCancelled, handleRsvp,
          handleViewInCalendar, isCancellation, isProcessing, isResponseOnly, isSeries, onForward, otherLogin,
          parsedEvent, pickerPosition, pickerTriggerRef, replier, setPickerPosition, setShowCalendarPicker,
          showActionsRow, showCalendarPicker, shownName, supportsCalendar, t, tForward, tRouting, tSeries, tUpdate,
          viewActionLabel,
        })}
        <ConfirmDialog {...updateDialogProps} />
      </div>
    </ReaderNotice>
  );
}
