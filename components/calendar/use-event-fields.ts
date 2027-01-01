"use client";

import { useCollectionDefaults } from '@/stores/collection-defaults';
import { useState, useCallback, useRef, useMemo, useEffect } from "react";
import { descriptionAsText } from "@/lib/calendar-description";
import { format, isSameDay } from "date-fns";
import type { CalendarEvent, CalendarEventAlert } from "@/lib/jmap/types";
import { alertsToRows, getCalendarDefaultAlerts, type AlertRow } from "@/lib/calendar-alerts";
import { getEventDisplayEndDate, getEventEndDate, getEventStartDate, getPrimaryCalendarId } from "@/lib/calendar-utils";
import { eventEndInstant, eventStartInstant, formatLocalDateTime, shiftWallClock } from "@/lib/calendar-event-time";
import { displayNow, getEffectiveTimeZone, getWallClock, type WallClock } from "@/lib/timezone";
import { compareWall, displayToZoneWall, eventFormEndTimeZone, eventFormTimeZone, wallFields, wallInZone, zoneWallToDisplay } from "@/lib/event-time-zone";
import { eventTargets, preferredTarget } from "@/lib/calendar-targets";
import { useAccountStore } from "@/stores/account-store";
import { useCalendarStore } from "@/stores/calendar-store";
import { isInOtherAccount } from "@/stores/calendar/routing";
import { endAfterEventLength } from "@/lib/calendar-event-length";
import type { editorProps, useEventDisplay } from "@/components/calendar/event-modal";
import { shiftedEnd, defaultShowAs, endDateForTime, formatDateInput, formatTimeInput } from "@/lib/calendar-event-form-values";
import { contactKeywordNames } from "@/lib/contacts/keywords";
import { loadAccountCategories } from "@/lib/calendar-categories";
import type { useEventFiles } from "@/components/calendar/use-event-guests";

const DAY_MS = 86_400_000;

export function useEventFields(
  { event, defaultDate, defaultEndDate, defaultAllDay, defaultTitle }: ReturnType<typeof editorProps>,
  { locale, defaultEventLength, timeDisplayFmt, seed }: ReturnType<typeof useEventDisplay>,
) {
  const getInitialStart = (): Date => {
    if (seed?.start) return getEventStartDate(seed);
    if (defaultDate) {
      const d = new Date(defaultDate);
      if (defaultEndDate) return d;
      const now = displayNow();
      d.setHours(now.getHours() + 1, 0, 0, 0);
      return d;
    }
    const d = displayNow();
    d.setHours(d.getHours() + 1, 0, 0, 0);
    return d;
  };

  const getInitialEnd = (): Date => {
    if (seed?.start) {
      if (seed.showWithoutTime) {
        return getEventDisplayEndDate(seed);
      }
      return getEventEndDate(seed);
    }
    if (defaultEndDate) return new Date(defaultEndDate);
    return endAfterEventLength(getInitialStart(), defaultEventLength);
  };

  const [title, setTitle] = useState(seed?.title || defaultTitle || "");
  // An HTML description is shown and edited as its text.
  const eventDescription = useMemo(() => (seed ? descriptionAsText(seed) : ""), [seed]);
  const [description, setDescription] = useState(eventDescription);
  const [location, setLocation] = useState(
    seed?.locations ? Object.values(seed.locations)[0]?.name || "" : ""
  );
  const [virtualLocation, setVirtualLocation] = useState(
    seed?.virtualLocations ? Object.values(seed.virtualLocations)[0]?.uri || "" : ""
  );
  // The zone the date and time fields are in, and a save writes: the
  // event's own, the user's for a new event, none for a floating one. An
  // edit used to save every event in the user's zone (pim-2).
  const userTimeZone = getEffectiveTimeZone();
  const [timeZone, setTimeZone] = useState<string | null>(() => eventFormTimeZone(seed, userTimeZone));
  const [showZonePicker, setShowZonePicker] = useState(false);
  // The zone the end date and time are in when it is not the start's (a
  // flight from New York to London, JSCalendar endTimeZone); none for the
  // start's. A copy keeps it.
  const [endTimeZone, setEndTimeZone] = useState<string | null>(() => eventFormEndTimeZone(seed, timeZone));
  const [showEndZonePicker, setShowEndZonePicker] = useState(false);
  const [initial] = useState(() => {
    // Converting an instant through a display Date can shift it by an hour
    // when the user's clock falls in a gap on the device's clock.
    if (seed?.start && timeZone) {
      const start = eventStartInstant(seed);
      const end = start && eventEndInstant(seed, start);
      if (start && end) {
        const from = formatLocalDateTime(getWallClock(start, timeZone));
        const to = formatLocalDateTime(getWallClock(end, endTimeZone ?? timeZone));
        return {
          startDate: from.slice(0, 10), startTime: from.slice(11, 16),
          endDate: to.slice(0, 10), endTime: to.slice(11, 16),
        };
      }
    }
    const start = displayToZoneWall(getInitialStart(), timeZone);
    const end = displayToZoneWall(getInitialEnd(), timeZone);
    return {
      startDate: formatDateInput(start), startTime: formatTimeInput(start),
      endDate: formatDateInput(end), endTime: formatTimeInput(end),
    };
  });
  const [startDate, setStartDate] = useState(initial.startDate);
  const [startTime, setStartTime] = useState(initial.startTime);
  const [endDate, setEndDate] = useState(initial.endDate);
  const [endTime, setEndTime] = useState(initial.endTime);
  const [allDay, setAllDay] = useState(seed?.showWithoutTime || defaultAllDay || false);
  // A new all-day event starts as free, a timed one as busy (#1684), until
  // the user picks one under Show as.
  const [freeBusyStatus, setFreeBusyStatus] = useState<CalendarEvent["freeBusyStatus"]>(
    () => (seed ? seed.freeBusyStatus ?? "busy" : defaultShowAs(!!defaultAllDay)),
  );
  const showAsPickedRef = useRef(false);
  const handleAllDayChange = (next: boolean) => {
    setAllDay(next);
    // An all-day event has no end zone, and one made timed again starts without.
    if (next && endZone) {
      const end = wallInZone(wallFields(endDate, endTime), endZone, timeZone);
      setEndDate(formatLocalDateTime(end).slice(0, 10));
      setEndTime(formatLocalDateTime(end).slice(11, 16));
    }
    if (next) { setEndTimeZone(null); setShowEndZonePicker(false); }
    if (!seed && !showAsPickedRef.current) setFreeBusyStatus(defaultShowAs(next));
  };
  const [privacy, setPrivacy] = useState<CalendarEvent["privacy"]>(seed?.privacy ?? "public");
  // Confirmed, tentative or cancelled (#1909). A copy starts confirmed.
  const [status, setStatus] = useState<CalendarEvent["status"]>(event?.status ?? "confirmed");
  // The event's own colour; null paints it in its calendar's (#1668).
  const [color, setColor] = useState<string | null>(seed?.color || null);
  // The event's categories (JSCalendar keywords, #1820), kept as the contacts
  // form keeps a card's. Text typed but not added with Enter yet: Save adds it.
  const [keywordsStr, setKeywordsStr] = useState(() => contactKeywordNames(seed?.keywords ?? undefined).join(", "));
  const [categoryDraft, setCategoryDraft] = useState("");
  // The zone the fields are on: none for an all-day event.
  const fieldZone = allDay ? null : timeZone;
  // The end's own zone, when it has one other than the start's: only for a
  // timed event in a zone. A start moved to the end's zone leaves it none.
  const endZone = fieldZone && endTimeZone && endTimeZone !== fieldZone ? endTimeZone : null;
  // The zone the end fields are on.
  const endFieldZone = endZone ?? fieldZone;
  // The end on the start's clock, as the length, the save and everything
  // that knows one zone count it: 22:00 in London is 17:00 in New York.
  const zoneEnd = useMemo(() => {
    if (!endZone) return { endDate, endTime };
    const value = formatLocalDateTime(wallInZone(wallFields(endDate, endTime), endZone, fieldZone));
    return { endDate: value.slice(0, 10), endTime: value.slice(11, 16) };
  }, [endZone, fieldZone, endDate, endTime]);
  // The form's times on the user's clock, beside another zone's: the start
  // through its zone, the end through its own.
  const formYourTimes = useMemo(() => {
    if (!fieldZone || (fieldZone === userTimeZone && (!endZone || endZone === userTimeZone))) return null;
    const from = zoneWallToDisplay(new Date(`${startDate}T${startTime || "00:00"}:00`), fieldZone);
    const to = zoneWallToDisplay(new Date(`${endDate}T${endTime || "00:00"}:00`), endFieldZone);
    if (isNaN(from.getTime()) || isNaN(to.getTime())) return null;
    const time = (d: Date) => format(d, timeDisplayFmt);
    const weekday = (d: Date) => `${new Intl.DateTimeFormat(locale, { weekday: "short" }).format(d)} `;
    const onOtherDay = !isSameDay(from, new Date(`${startDate}T00:00:00`));
    const day = onOtherDay ? weekday(from) : "";
    // An end on another zone's clock may fall on another day than the start on the user's.
    if (endZone && !isSameDay(from, to)) return `${weekday(from)}${time(from)} – ${weekday(to)}${time(to)}`;
    return `${day}${time(from)}–${time(to)}`;
  }, [fieldZone, endZone, endFieldZone, userTimeZone, startDate, startTime, endDate, endTime, timeDisplayFmt, locale]);

  /** Sets the end fields from the end on the start's clock. */
  const setEndFromZoneEnd = (end: WallClock) => {
    const value = formatLocalDateTime(wallInZone(end, fieldZone, endZone));
    setEndDate(value.slice(0, 10));
    if (!allDay) setEndTime(value.slice(11, 16));
  };

  // Editing the start shifts the end with it, preserving the event's current
  // length (end - start) - so moving the start never leaves the end before it
  // and never silently changes the duration. An end in another zone is
  // counted on the start's clock, and shown on its own again.
  const shiftEndKeepingDuration = (nextStartDate: string, nextStartTime: string) => {
    const wall = (date: string, time: string) => wallFields(date, allDay ? "" : time);
    const nextEnd = shiftedEnd(
      wall(startDate, startTime), wall(zoneEnd.endDate, zoneEnd.endTime), wall(nextStartDate, nextStartTime), fieldZone, seed?.duration,
    );
    if (nextEnd) setEndFromZoneEnd(nextEnd);
  };
  const handleStartDateChange = (v: string) => { setStartDate(v); shiftEndKeepingDuration(v, startTime); };
  const handleStartTimeChange = (v: string) => { setStartTime(v); shiftEndKeepingDuration(startDate, v); };
  // A timed event shows its end date when it ends on another day, and keeps
  // it shown once it was, so the field doesn't vanish while it is edited.
  const [showEndDate, setShowEndDate] = useState(() => startDate !== endDate);
  const endDateShown = showEndDate || startDate !== endDate;
  const handleEndDateChange = (v: string) => { setEndDate(v); setShowEndDate(true); };
  const handleEndTimeChange = (v: string) => {
    setEndTime(v);
    if (endZone) {
      // The clocks of two zones don't compare: an end before the start moves
      // to the first day it is after it (New York 22:00 to London 10:00, or
      // Sydney 11:00 to Los Angeles 06:00, whose end was on the day before),
      // one after it stays on its day (New York 10:00 to London 22:00).
      if (!startTime || !v) return;
      const start = wallFields(startDate, startTime);
      const end = wallFields(endDate, v);
      const early = compareWall(start, wallInZone(end, endZone, fieldZone));
      // Only what the clocks of two zones can be apart: a date further back was typed.
      if (!(early > 0) || early > 2 * DAY_MS) return;
      setEndDate(formatLocalDateTime(shiftWallClock(end, Math.ceil(early / DAY_MS), 0)).slice(0, 10));
      setShowEndDate(true);
      return;
    }
    const next = endDateForTime(startDate, startTime, endDate, v);
    if (next !== endDate) { setEndDate(next); setShowEndDate(true); }
  };

  // The start's zone, from its picker: an end zone that is now the start's is
  // none. The clocks stay as they are, but an end in a zone of its own that
  // would then be before the start keeps the event's length.
  const handleTimeZoneChange = (zone: string) => {
    setTimeZone(zone);
    if (zone === endTimeZone) return setEndTimeZone(null);
    if (!endZone) return;
    const start = wallFields(startDate, startTime);
    const length = compareWall(wallFields(zoneEnd.endDate, zoneEnd.endTime), start);
    if (!(length >= 0) || !(compareWall(wallInZone(wallFields(endDate, endTime), endZone, zone), start) < 0)) return;
    const end = formatLocalDateTime(wallInZone(shiftWallClock(start, 0, length / 1000), zone, endZone));
    setEndDate(end.slice(0, 10));
    setEndTime(end.slice(11, 16));
  };
  // The end's zone, from its picker, or none (`null`, Use start time zone):
  // the end stays the same moment, read on the new zone's clock. The
  // start's zone is none.
  const handleEndTimeZoneChange = (zone: string | null) => {
    const next = zone && zone !== fieldZone ? zone : null;
    if (!fieldZone) return;
    const value = formatLocalDateTime(wallInZone(wallFields(endDate, endTime), endFieldZone, next ?? fieldZone));
    setEndDate(value.slice(0, 10));
    setEndTime(value.slice(11, 16));
    setEndTimeZone(next);
    if (!next) setShowEndZonePicker(false);
  };

  return {
    title, setTitle, eventDescription, description, setDescription, location, setLocation,
    virtualLocation, setVirtualLocation, userTimeZone, timeZone, setTimeZone, showZonePicker,
    setShowZonePicker, handleTimeZoneChange, endTimeZone, setEndTimeZone, showEndZonePicker,
    setShowEndZonePicker, handleEndTimeZoneChange, endZone, endFieldZone, zoneEnd, startDate,
    setStartDate, startTime, setStartTime, endDate, setEndDate,
    endTime, setEndTime, allDay, setAllDay, freeBusyStatus, setFreeBusyStatus, showAsPickedRef,
    handleAllDayChange, privacy, setPrivacy, status, setStatus, color, setColor, keywordsStr,
    setKeywordsStr, categoryDraft, setCategoryDraft, fieldZone,
    formYourTimes, handleStartDateChange, handleStartTimeChange, endDateShown, handleEndDateChange,
    handleEndTimeChange,
  };
}

/**
 * The categories offered in the Categories field: those the account's
 * events have, and those of the events loaded, a new one among them.
 */
export function useEventCategories(
  { mode }: ReturnType<typeof useEventDisplay>,
  { attachTarget }: ReturnType<typeof useEventFiles>,
) {
  const categoryClient = attachTarget?.client;
  const categoryAccountId = attachTarget?.accountId;
  const [accountCategories, setAccountCategories] = useState<string[]>([]);
  useEffect(() => {
    if (mode !== "edit" || !categoryClient || !categoryAccountId) return;
    let live = true;
    void loadAccountCategories(categoryClient, categoryAccountId).then((names) => { if (live) setAccountCategories(names); });
    return () => { live = false; };
  }, [mode, categoryClient, categoryAccountId]);
  const loadedEvents = useCalendarStore((s) => s.events);
  const knownCategories = useMemo(() => {
    const names = new Set<string>(accountCategories);
    for (const e of loadedEvents) for (const name of contactKeywordNames(e.keywords ?? undefined)) names.add(name);
    return Array.from(names).sort((a, b) => a.localeCompare(b));
  }, [accountCategories, loadedEvents]);
  return { knownCategories };
}

export function useEventCalendar(
  { event, calendars, defaultCalendarId, isSubscriptionCalendar }: ReturnType<typeof editorProps>,
) {
  // New events go to the account on screen (pim-p2-4): the calendar last
  // picked there, else its default one. Never a task list (pim-p2-2).
  const activeLocalAccountId = useAccountStore((s) => s.activeAccountId);
  const accountClientsActiveId = useCalendarStore((s) => s.accountClientsActiveId);
  const lastEventCalendarIds = useCalendarStore((s) => s.lastEventCalendarIds);
  const preferred = useCollectionDefaults('calendar', calendars).current;
  const [calendarId, setCalendarId] = useState<string>(() => {
    if (event?.calendarIds) return getPrimaryCalendarId(event) || calendars[0]?.id || "";
    const targets = eventTargets(calendars, isSubscriptionCalendar);
    if (defaultCalendarId && targets.some(c => c.id === defaultCalendarId)) return defaultCalendarId;
    if (preferred?.isShared && targets.some(c => c.id === preferred.id)) return preferred.id;
    // Never default new events into a subscription / read-only calendar (#762).
    return preferredTarget(targets, activeLocalAccountId, lastEventCalendarIds)?.id
      || calendars[0]?.id || "";
  });

  // Calendars offered as create/move targets: writable, non-subscription,
  // holding events (a task list never shows in the grid, so an event saved
  // there seemed lost, pim-p2-2), across all accounts (including shared
  // calendars and other signed-in logins), plus the event's current calendar
  // so an in-place edit never blanks the select.
  const eventPrimaryCalendarId = useMemo(
    () => (event?.calendarIds ? getPrimaryCalendarId(event) : undefined),
    [event],
  );
  const selectableCalendars = useMemo(
    () => eventTargets(calendars, isSubscriptionCalendar, eventPrimaryCalendarId),
    [calendars, isSubscriptionCalendar, eventPrimaryCalendarId],
  );
  // Whether the selected calendar belongs to another JMAP account or login than the event.
  const isCrossAccountMove = useMemo(
    () => !!event && calendarId !== eventPrimaryCalendarId
      && isInOtherAccount(event, { [calendarId]: true }, calendars, accountClientsActiveId),
    [event, calendarId, eventPrimaryCalendarId, calendars, accountClientsActiveId],
  );
  // Only the calendar's owner sets an event's privacy (Stalwart answers a
  // sharee's change with forbidden), so a shared calendar offers no field.
  // When moving across accounts, edits save in the source calendar first, so
  // keep privacy editable when the source calendar allows it (letting the user
  // change a private event to public before moving it to a shared calendar).
  const sourceCalendar = eventPrimaryCalendarId
    ? calendars.find((c) => c.id === eventPrimaryCalendarId)
    : undefined;
  const privacyEditable = isCrossAccountMove
    ? sourceCalendar?.isShared !== true
    : calendars.find((c) => c.id === calendarId)?.isShared !== true;

  return {
    calendarId, setCalendarId, selectableCalendars, privacyEditable, isCrossAccountMove,
  };
}

export function useEventAlerts(
  { event, calendars }: ReturnType<typeof editorProps>,
  { seed }: ReturnType<typeof useEventDisplay>,
  { allDay }: ReturnType<typeof useEventFields>,
  { calendarId, isCrossAccountMove }: ReturnType<typeof useEventCalendar>,
) {
  // A new event starts on the calendar's default alerts.
  const [useDefaultAlerts, setUseDefaultAlerts] = useState(() => (seed ? seed.useDefaultAlerts === true : true));
  // Alerts the rows can't represent (absolute triggers, offsets after the
  // start or relative to the end) are kept here so they survive a save.
  const [initialAlerts] = useState(() =>
    seed && !seed.useDefaultAlerts ? alertsToRows(seed.alerts) : { rows: [], preserved: {} }
  );
  const [preservedAlerts, setPreservedAlerts] = useState<Record<string, CalendarEventAlert>>(initialAlerts.preserved);
  const [alertRows, setAlertRows] = useState<AlertRow[]>(initialAlerts.rows);

  // Set once "Use calendar defaults" is clicked: from then on the event takes
  // the calendar's current defaults, not the copy it stored.
  const [refreshDefaults, setRefreshDefaults] = useState(false);

  // What defaults mode stands for. Stalwart copies the calendar's defaults
  // into an event only when it is created, so an existing event that stays
  // in its calendar and keeps its all-day state shows the copy it stored;
  // otherwise the selected calendar's current defaults apply. During a
  // cross-account move, edits save in the source calendar first, so defaults
  // stay tied to the calendar the event is in rather than the destination.
  const alertCalendarId = isCrossAccountMove && event
    ? (getPrimaryCalendarId(event) || calendarId)
    : calendarId;
  const defaultAlerts = useMemo(() => {
    if (
      !refreshDefaults &&
      event?.useDefaultAlerts &&
      event.alerts && Object.keys(event.alerts).length > 0 &&
      getPrimaryCalendarId(event) === alertCalendarId &&
      !!event.showWithoutTime === allDay
    ) {
      return event.alerts;
    }
    return getCalendarDefaultAlerts(calendars.find((c) => c.id === alertCalendarId), allDay);
  }, [refreshDefaults, event, calendars, alertCalendarId, allDay]);

  const customizeAlerts = useCallback(() => {
    const { rows, preserved } = alertsToRows(defaultAlerts);
    setAlertRows(rows);
    setPreservedAlerts(preserved);
    setUseDefaultAlerts(false);
  }, [defaultAlerts]);

  return {
    useDefaultAlerts, setUseDefaultAlerts, preservedAlerts, setPreservedAlerts, alertRows,
    setAlertRows, setRefreshDefaults, defaultAlerts, customizeAlerts,
  };
}
