"use client";

import { useState, useEffect, useCallback, useRef, useMemo } from "react";
import { format, addDays, addHours, isSameDay } from "date-fns";
import { getEventEndDate, getEventStartDate } from "@/lib/calendar-utils";
import { fromDisplayDate, fromWallClock, getEffectiveTimeZone, parseLocalDateTime, toZonedDisplayDate } from "@/lib/timezone";
import { zoneWallToDisplay } from "@/lib/event-time-zone";
import { formEnd, formStart } from "@/lib/calendar-event-form-values";
import type { ParticipantStatus } from "./participant-input";
import { useAttendeeAvailability } from "./participant-availability";
import { useSchedulingAvailable } from "./scheduling-assistant";
import type { EditorAttendee } from "@/lib/recurrence-series-changes";
import { useEventUserEmails } from "@/hooks/use-event-user-emails";
import { findOverlappingEvents } from "@/lib/calendar-overlaps";
import { calendarHooks } from "@/lib/plugin-hooks";
import type { ConflictWarning } from "@/lib/plugin-types";
import type { editorProps, useEventDisplay } from "@/components/calendar/event-modal";
import { usesMoreOptions, formatDateInput, formatTimeInput } from "@/lib/calendar-event-form-values";
import type { useEventPermissions, useEventGuests, useEventFiles } from "@/components/calendar/use-event-guests";
import type { useEventFields, useEventCalendar } from "@/components/calendar/use-event-fields";
import { calendarAddressKey } from "@/lib/calendar-address";

export function useEventAvailability(
  { event, calendars, currentUserEmails, overlapEvents }: ReturnType<typeof editorProps>,
  { t, shownName, locale, timeDisplayFmt, mode }: ReturnType<typeof useEventDisplay>,
  { title, description, location, virtualLocation, startDate, setStartDate, startTime,
    setStartTime, zoneEnd: { endDate, endTime }, setEndDate, setEndTime, allDay, freeBusyStatus,
    fieldZone, endFieldZone }: ReturnType<typeof useEventFields>,
  { calendarId }: ReturnType<typeof useEventCalendar>,
  { attendees }: ReturnType<typeof useEventGuests>,
) {
  // The end is read on the start's clock (zoneEnd) here: one that ends in
  // another zone is the same moment on it.
  // The event window the attendees' free/busy is checked against. The
  // fields are a wall clock in the form's zone, as the save path labels
  // them, not in the browser's; an all-day event spans its whole days.
  const availabilityWindow = useMemo(() => {
    const zone = fieldZone ?? getEffectiveTimeZone();
    const instant = (value: string) => {
      const wall = parseLocalDateTime(value);
      if (!wall) return null;
      const date = fromWallClock(wall, zone);
      return Number.isNaN(date.getTime()) ? null : date;
    };
    const startStr = formStart(startDate, startTime || "00:00", allDay);
    const endStr = formEnd(endDate, endTime || "00:00", allDay);
    return {
      start: startDate ? instant(startStr) : null,
      end: endDate ? instant(endStr) : null,
    };
  }, [startDate, startTime, endDate, endTime, allDay, fieldZone]);

  // An existing event's own time, as saved: Suggest times doesn't count it
  // as busy (the attendees who have it in their calendar show it so).
  const savedWindow = useMemo(() => (event?.start && !event.showWithoutTime
    ? { start: fromDisplayDate(getEventStartDate(event)), end: fromDisplayDate(getEventEndDate(event)) }
    : null), [event]);

  // A suggested slot moves the event there; the fields are a wall clock in
  // the form's zone, so the instants are turned back into one.
  const handlePickSlot = useCallback((slot: { start: Date; end: Date }) => {
    const zone = fieldZone ?? getEffectiveTimeZone();
    const from = toZonedDisplayDate(slot.start, zone);
    const to = toZonedDisplayDate(slot.end, endFieldZone ?? zone);
    setStartDate(formatDateInput(from));
    setStartTime(formatTimeInput(from));
    setEndDate(formatDateInput(to));
    setEndTime(formatTimeInput(to));
  }, [fieldZone, endFieldZone, setEndDate, setEndTime, setStartDate, setStartTime]);

  // Plugin transform: collect conflict warnings for the current event form.
  // Re-runs (debounced) whenever fields that affect scheduling change.
  const [pluginConflictWarnings, setPluginConflictWarnings] = useState<ConflictWarning[]>([]);
  useEffect(() => {
    let cancelled = false;
    const t = setTimeout(async () => {
      const startStr = formStart(startDate, startTime, allDay);
      const endStr = formEnd(endDate, endTime, allDay);
      const warnings = await calendarHooks.onCheckEventConflicts.transform([] as ConflictWarning[], {
        event: {
          title,
          description,
          start: startStr,
          end: endStr,
          isAllDay: allDay,
          location,
          virtualLocation,
          calendarId,
          uid: event?.uid,
          attendees: attendees.map((a) => a.email),
        },
      });
      if (!cancelled) setPluginConflictWarnings(warnings);
    }, 250);
    return () => { cancelled = true; clearTimeout(t); };
  }, [title, description, startDate, startTime, endDate, endTime, allDay, location, virtualLocation, calendarId, event?.uid, attendees]);

  // Loaded events that share the form's time (#1685): a notice, not a
  // block. A free event takes no time, so it overlaps nothing.
  const userEmailsForEvent = useEventUserEmails(currentUserEmails);
  const overlaps = useMemo(() => {
    if (mode !== "edit" || freeBusyStatus === "free" || !overlapEvents?.length) return [];
    let window: { start: Date; end: Date; allDay: boolean };
    if (allDay) {
      const start = new Date(`${startDate}T00:00:00`);
      const last = new Date(`${endDate}T00:00:00`);
      window = { start, end: addDays(last < start ? start : last, 1), allDay: true };
    } else {
      // The fields are a wall clock in the form's zone, as for the grid preview.
      const start = zoneWallToDisplay(new Date(`${startDate}T${startTime || "00:00"}:00`), fieldZone);
      const end = zoneWallToDisplay(new Date(`${endDate}T${endTime || "00:00"}:00`), fieldZone);
      window = { start, end: end < start ? addHours(start, 1) : end, allDay: false };
    }
    return findOverlappingEvents(window, overlapEvents, { excludeUid: event?.uid, userEmailsFor: userEmailsForEvent });
  }, [mode, freeBusyStatus, overlapEvents, allDay, startDate, startTime, endDate, endTime, fieldZone, event?.uid, userEmailsForEvent]);
  const overlapWarnings = useMemo<ConflictWarning[]>(() => {
    const formDay = new Date(`${startDate}T00:00:00`);
    const time = (d: Date) => format(d, timeDisplayFmt);
    const shown: ConflictWarning[] = overlaps.slice(0, 3).map((other) => {
      const details: string[] = [];
      if (!other.showWithoutTime) {
        const start = getEventStartDate(other);
        const day = isSameDay(start, formDay) ? "" : `${new Intl.DateTimeFormat(locale, { weekday: "short" }).format(start)} `;
        details.push(`${day}${time(start)}–${time(getEventEndDate(other))}`);
      }
      const otherCalendar = calendars.find((c) => other.calendarIds?.[c.id]);
      if (otherCalendar) details.push(shownName.calendar(otherCalendar));
      const otherTitle = other.title || t("events.no_title");
      return {
        key: `overlap:${other.id}`,
        severity: "warning",
        message: details.length > 0
          ? t("form.overlap", { title: otherTitle, details: details.join(", ") })
          : t("form.overlap_plain", { title: otherTitle }),
      };
    });
    if (overlaps.length > 3) {
      shown.push({ key: "overlap:more", severity: "warning", message: t("form.overlap_more", { count: overlaps.length - 3 }) });
    }
    return shown;
  }, [overlaps, startDate, timeDisplayFmt, locale, calendars, shownName, t]);
  const conflictWarnings = useMemo(() => [...overlapWarnings, ...pluginConflictWarnings], [overlapWarnings, pluginConflictWarnings]);

  return {
    availabilityWindow, savedWindow, handlePickSlot, conflictWarnings,
  };
}

export function useEventSchedule(
  { event }: ReturnType<typeof editorProps>,
  { t, tFind, locale, timeFormat, seed }: ReturnType<typeof useEventDisplay>,
  { userIsOrganizer }: ReturnType<typeof useEventPermissions>,
  { allDay }: ReturnType<typeof useEventFields>,
  { attendees }: ReturnType<typeof useEventGuests>,
  { attachments }: ReturnType<typeof useEventFiles>,
  { availabilityWindow }: ReturnType<typeof useEventAvailability>,
) {
  const hasParticipants = attendees.length > 0 || (event?.participants && Object.keys(event.participants).length > 0);

  // The rarely used fields wait under More options; an event that uses one
  // opens with them shown.
  const [moreOpen, setMoreOpen] = useState(() => usesMoreOptions(seed, { isCopy: !event, attachmentCount: attachments.length }));

  // Each attendee's free/busy for the event's time, under their name.
  const availability = useAttendeeAvailability(attendees, availabilityWindow.start, availabilityWindow.end);
  const availabilityTime = useMemo(() => new Intl.DateTimeFormat(locale, {
    hour: "numeric", minute: "2-digit", hour12: timeFormat === "12h", timeZone: getEffectiveTimeZone(),
  }), [locale, timeFormat]);
  const participantStatus = useCallback((p: EditorAttendee): ParticipantStatus | null => {
    if (availability.kind !== "ok") return null;
    const entry = availability.statuses[calendarAddressKey(p.email)];
    if (!entry) return null;
    const period = entry.period ? `${availabilityTime.format(entry.period.start)} – ${availabilityTime.format(entry.period.end)}` : null;
    switch (entry.status) {
      case "checking": return { text: t("participants.availability.checking"), tone: "muted", checking: true };
      case "free": return { text: t("participants.availability.free"), tone: "free" };
      // An optional attendee's busy time doesn't block the slot: muted, not red.
      case "busy": return { text: period ? t("participants.availability.busy_at", { time: period }) : t("participants.availability.busy"), tone: p.optional ? "muted" : "busy" };
      case "tentative": return { text: period ? t("participants.availability.tentative_at", { time: period }) : t("participants.availability.tentative"), tone: p.optional ? "muted" : "tentative" };
      case "not_looked_up": return { text: tFind("not_looked_up"), tone: "muted" };
      default: return { text: t(`participants.availability.${entry.status}`), tone: "muted" };
    }
  }, [availability, availabilityTime, t, tFind]);

  // The people and their free time, under More options: for the organizer
  // of a timed event, on a server that answers free/busy.
  const schedulingAvailable = useSchedulingAvailable(attendees, availabilityWindow.start, availabilityWindow.end);
  const timelineOffered = userIsOrganizer && !allDay && schedulingAvailable && availability.kind !== "unavailable";
  const timelineRef = useRef<HTMLDivElement>(null);
  const [revealTimeline, setRevealTimeline] = useState(false);
  const openTimeline = useCallback(() => {
    setMoreOpen(true);
    setRevealTimeline(true);
  }, []);
  useEffect(() => {
    if (!revealTimeline || !moreOpen) return;
    setRevealTimeline(false);
    const el = timelineRef.current;
    el?.scrollIntoView?.({ block: "nearest" });
    el?.querySelector<HTMLElement>("[data-slot-block]")?.focus({ preventScroll: true });
  }, [revealTimeline, moreOpen]);

  return {
    hasParticipants, moreOpen, setMoreOpen, availability, participantStatus, timelineOffered,
    timelineRef, openTimeline,
  };
}
