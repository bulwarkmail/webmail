"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from "react";
import type { Calendar, CalendarEvent, Email } from "@/lib/jmap/types";
import type { IJMAPClient } from "@/lib/jmap/client-interface";
import { eventTargets, preferredTarget } from "@/lib/calendar-targets";
import { useCalendarStore } from "@/stores/calendar-store";
import { findCalendarAttachment, getInvitationMethod, isSeriesInvitation } from "@/lib/calendar-invitation";
import { planCancellationRemoval, type CancellationRemoval } from "@/lib/calendar-cancellation";
import { cancellationTargets } from "./invitation-proposal";
import { errorMessage } from "@/lib/error-message";
import { inInvitationAccount } from "@/lib/invitation-update";

type BannerState = 'loading' | 'parsed' | 'rsvp-sent' | 'imported' | 'error';

/**
 * The invitation as the banner knows it: parsed from the message's .ics, its
 * method, the calendars it can go into, what the user did with it here, and
 * what the calendar already holds for it (the series it answers, the events
 * a cancellation would remove).
 */
export function useInvitationState({ email, activeLocalAccountId, allCalendars, blobAccountId, calendarInvitationParsingEnabled, client, loadSharedCopyRef, otherLogin, parseClient, sharedMailAccount, storeSupportsCalendar }: {
  email: Email;
  activeLocalAccountId: string | null;
  allCalendars: Calendar[];
  blobAccountId: string | undefined;
  calendarInvitationParsingEnabled: boolean;
  client: IJMAPClient | null;
  loadSharedCopyRef: RefObject<(uid: string) => Promise<CalendarEvent | null>>;
  otherLogin: boolean;
  parseClient: IJMAPClient | null | undefined;
  sharedMailAccount: string | null;
  storeSupportsCalendar: boolean;
}) {
  // No calendar to act on for a message of another login (see otherLogin).
  const supportsCalendar = storeSupportsCalendar && !otherLogin;

  // Where an invitation can go: the calendars of the account on screen that show
  // in the grid. A task list would hide the event, and another login's calendar
  // would put the meeting in the wrong account (pim-p2-2).
  const calendars = useMemo(() => {
    const mine = allCalendars.filter((c) => !c.localAccountId || c.localAccountId === activeLocalAccountId);
    const targets = eventTargets(mine);
    return targets.length > 0 ? targets : mine;
  }, [allCalendars, activeLocalAccountId]);

  const [state, setState] = useState<BannerState>('loading');
  // Whether the calendar is still being asked for the event of a message whose
  // event isn't listed.
  const [isLookingUp, setIsLookingUp] = useState(false);
  const [parsedEvent, setParsedEvent] = useState<Partial<CalendarEvent> | null>(null);
  const [rsvpStatus, setRsvpStatus] = useState<string | null>(null);
  const [answeredAt, setAnsweredAt] = useState<Date | null>(null);
  const [actionNotice, setActionNotice] = useState<string | null>(null);
  const [replierAdded, setReplierAdded] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [isProcessing, setIsProcessing] = useState(false);
  const [showCalendarPicker, setShowCalendarPicker] = useState(false);
  const [pickerPosition, setPickerPosition] = useState<{ top: number; left?: number; right?: number } | null>(null);
  const pickerTriggerRef = useRef<HTMLButtonElement>(null);
  const [selectedCalendarId, setSelectedCalendarId] = useState<string>('');
  // The raw .ics, for its METHOD line (JMAP drops the Content-Type parameters).
  const [rawIcs, setRawIcs] = useState<string | null>(null);
  const [isCollapsed, setIsCollapsed] = useState(false);
  // Underlying failure shown under the generic parse error, so "wrong account"
  // or a network failure is distinguishable from an unparsable file.
  const [parseError, setParseError] = useState<string | null>(null);
  // What removing a cancelled meeting from the calendar takes, read from the
  // events stored with its uid; null until known.
  const [cancelRemoval, setCancelRemoval] = useState<CancellationRemoval | null>(null);
  // The stored events that removal would take out, for who organizes them.
  const [cancelTargets, setCancelTargets] = useState<CalendarEvent[]>([]);
  // An invitation to a series is answered as a series (pim-p2-8): the series as
  // stored, with the occurrences answered on their own. The calendar holds the
  // occurrences, and the first of them was read as the answer.
  const [seriesMaster, setSeriesMaster] = useState<CalendarEvent | null>(null);

  const attachment = findCalendarAttachment(email);

  const parseEvent = useCallback(async () => {
    if (!parseClient || !blobAccountId || !attachment || !calendarInvitationParsingEnabled) return;
    setState('loading');
    setActionNotice(null);
    setActionError(null);
    setParseError(null);
    try {
      // JMAP strips parameters from Content-Type (RFC 8621), so method=REQUEST
      // is lost. Fetch raw ICS to extract METHOD as a reliable fallback - in
      // parallel with parsing to save a roundtrip.
      const [events, rawText] = await Promise.all([
        parseClient.parseCalendarEvents(blobAccountId, attachment.blobId),
        (async () => {
          try {
            const blob = await parseClient.fetchBlob(attachment.blobId, 'invite.ics', 'text/calendar', blobAccountId);
            return await blob.text();
          } catch {
            return null;
          }
        })(),
      ]);

      if (events.length === 0) {
        setState('error');
        return;
      }

      const parsed = events[0];
      setParsedEvent(parsed);

      setRawIcs(rawText);

      setState('parsed');
      setIsLookingUp(false);

      // Hydrate the calendar store with the matching event in the background -
      // only needed for the "already in calendar" pill, must not block the banner.
      // Filter by UID server-side; the previous unfiltered query fetched up to
      // 1000 events plus multiple /get batches just to find one match.
      if (parsed.uid && supportsCalendar && sharedMailAccount) {
        // The copy in the shared or group account the message belongs to.
        setIsLookingUp(true);
        void loadSharedCopyRef.current(parsed.uid).catch(() => { /* ignore lookup failure */ })
          .finally(() => setIsLookingUp(false));
      } else if (parsed.uid && supportsCalendar && client) {
        const storeHasIt = useCalendarStore.getState().events.some((e) => inInvitationAccount(e, activeLocalAccountId) && e.uid === parsed.uid);
        if (!storeHasIt) {
          setIsLookingUp(true);
          client.queryCalendarEvents({ uid: parsed.uid })
            .then((matching) => {
              if (matching.length === 0) return;
              useCalendarStore.setState((s) => {
                const existingIds = new Set(s.events.map((e) => e.id));
                const newEvents = matching.filter((e) => !existingIds.has(e.id));
                return newEvents.length > 0 ? { events: [...s.events, ...newEvents] } : s;
              });
            })
            .catch(() => { /* ignore lookup failure */ })
            .finally(() => setIsLookingUp(false));
        }
      }
    } catch (err) {
      setParseError(errorMessage(err));
      setState('error');
    }
  }, [calendarInvitationParsingEnabled, client, parseClient, blobAccountId, attachment, supportsCalendar, sharedMailAccount, loadSharedCopyRef, activeLocalAccountId]);

  useEffect(() => {
    if (attachment && calendarInvitationParsingEnabled) {
      parseEvent();
    }
  }, [calendarInvitationParsingEnabled, email.id]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (calendars.length > 0 && !selectedCalendarId) {
      const defaultCal = preferredTarget(calendars, activeLocalAccountId) ?? calendars[0];
      setSelectedCalendarId(defaultCal.id);
    }
  }, [calendars, selectedCalendarId, activeLocalAccountId]);

  useEffect(() => {
    if (!showCalendarPicker) return;
    const close = () => setShowCalendarPicker(false);
    window.addEventListener('scroll', close, true);
    window.addEventListener('resize', close);
    return () => {
      window.removeEventListener('scroll', close, true);
      window.removeEventListener('resize', close);
    };
  }, [showCalendarPicker]);

  const method = parsedEvent && attachment ? getInvitationMethod(parsedEvent, { email, attachment, rawIcs }) : 'unknown';
  const isCancellation = method === 'cancel';

  const seriesUid = isSeriesInvitation(parsedEvent) ? parsedEvent?.uid ?? null : null;
  useEffect(() => {
    setSeriesMaster(null);
    if (!client || !supportsCalendar || !seriesUid || sharedMailAccount) return;
    let current = true;
    client.queryCalendarEvents({ uid: seriesUid })
      .then((stored) => {
        const master = stored.find((e) => e.uid === seriesUid && !e.recurrenceId && !e.isShared) ?? null;
        if (current) setSeriesMaster(master);
      })
      .catch(() => { /* the occurrence the calendar holds stands in */ });
    return () => { current = false; };
  }, [client, supportsCalendar, seriesUid, sharedMailAccount]);

  useEffect(() => {
    setCancelRemoval(null);
    setCancelTargets([]);
    if (!client || !supportsCalendar || !isCancellation || !parsedEvent?.uid) return;
    let current = true;
    client.queryCalendarEvents({ uid: parsedEvent.uid })
      .then((stored) => {
        if (!current) return;
        const removal = planCancellationRemoval(stored, parsedEvent);
        setCancelRemoval(removal);
        setCancelTargets(cancellationTargets(stored, removal));
      })
      .catch(() => { /* no remove action then */ });
    return () => { current = false; };
  }, [client, supportsCalendar, isCancellation, parsedEvent]);
  return { supportsCalendar, calendars, state, setState, isLookingUp, parsedEvent, rsvpStatus, setRsvpStatus, answeredAt, setAnsweredAt, actionNotice, setActionNotice, replierAdded, setReplierAdded, actionError, setActionError, isProcessing, setIsProcessing, showCalendarPicker, setShowCalendarPicker, pickerPosition, setPickerPosition, pickerTriggerRef, selectedCalendarId, isCollapsed, setIsCollapsed, parseError, cancelRemoval, setCancelRemoval, cancelTargets, setCancelTargets, seriesMaster, setSeriesMaster, attachment, method, isCancellation };
}
