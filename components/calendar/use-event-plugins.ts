"use client";

import { useState, useEffect, useRef, useMemo } from "react";
import { buildAllDayDuration } from "@/lib/calendar-utils";
import { wallFields, zoneWallToDisplay } from "@/lib/event-time-zone";
import { calendarFormHooks, calendarHooks } from "@/lib/plugin-hooks";
import type { CalendarEventView } from "@/lib/plugin-types";
import { eventToView } from "@/lib/plugin-projection";
import { formMeetingLink } from "@/components/calendar/plugin-event-actions";
import type { useRecurrenceField } from "@/components/calendar/recurrence-field";
import type { editorProps, useEventDisplay } from "@/components/calendar/event-modal";
import { formEnd, formStart, timedFormDuration } from "@/lib/calendar-event-form-values";
import type { useEventGuests } from "@/components/calendar/use-event-guests";
import type { useEventFields, useEventCalendar } from "@/components/calendar/use-event-fields";
import { calendarAddressKey } from "@/lib/calendar-address";

export function useEventPlugins(
  { event, onPreviewChange }: ReturnType<typeof editorProps>,
  { t, isEdit, mode }: ReturnType<typeof useEventDisplay>,
  { title, description, location, virtualLocation, startDate, startTime, zoneEnd: { endDate, endTime },
    allDay, fieldZone, keywordsStr, privacy }: ReturnType<typeof useEventFields>,
  { calendarId }: ReturnType<typeof useEventCalendar>,
  { recurrence }: ReturnType<typeof useRecurrenceField>,
  { attendees }: ReturnType<typeof useEventGuests>,
) {
  // Plugins hear about an existing event opened for reading once per event,
  // and about the form each time it opens (new event, or view -> edit).
  const reportedOpenRef = useRef<string | null>(null);
  useEffect(() => {
    if (!event || mode !== "view" || reportedOpenRef.current === event.id) return;
    reportedOpenRef.current = event.id;
    void calendarHooks.onCalendarEventOpen.emit(eventToView(event));
  }, [event, mode]);

  useEffect(() => {
    if (mode !== "edit" || calendarFormHooks.onCalendarEventFormOpen.size === 0) return;
    void calendarFormHooks.onCalendarEventFormOpen.emit({
      title,
      description,
      start: formStart(startDate, startTime, allDay),
      end: formEnd(endDate, endTime, allDay),
      isAllDay: allDay,
      location,
      virtualLocation,
      calendarId,
      uid: event?.uid,
      attendees: attendees.map((a) => a.email),
    });
    // Only the opening counts; the fields are read as they are at that moment.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode]);

  // calendar-event-detail: the event as plugins see it, in the read views.
  const eventDetailProps = useMemo(() => (event ? { event: eventToView(event) } : null), [event]);

  // calendar-event-form: the form's current state in the same shape. Typing
  // would hand the plugin iframe new props on every key, so the view settles
  // for half a second first.
  const formEventView = useMemo<CalendarEventView>(() => {
    const startStr = formStart(startDate, startTime || "00:00", allDay);
    const start = new Date(startStr);
    let duration = event?.duration ?? "PT1H";
    if (!isNaN(start.getTime())) {
      if (allDay) {
        const inclusiveEnd = new Date(`${endDate}T00:00:00`);
        if (!isNaN(inclusiveEnd.getTime())) duration = buildAllDayDuration(start, inclusiveEnd < start ? start : inclusiveEnd);
      } else {
        const end = new Date(`${endDate}T${endTime || "00:00"}:00`);
        if (!isNaN(end.getTime())) {
          duration = timedFormDuration(
            wallFields(startDate, startTime || "00:00"), wallFields(endDate, endTime || "00:00"),
            fieldZone, event?.duration,
          );
        }
      }
    }
    const base = event ? eventToView(event) : null;
    return {
      id: event?.id ?? "",
      uid: event?.uid ?? "",
      calendarId,
      title,
      description,
      start: startStr,
      duration,
      timeZone: fieldZone,
      utcStart: null,
      utcEnd: null,
      isAllDay: allDay,
      location,
      virtualLocation: formMeetingLink({ virtualLocation, location, description }) ?? "",
      status: base?.status ?? "confirmed",
      privacy,
      participants: attendees.map((a) => {
        const known = base?.participants.find((p) => calendarAddressKey(p.email) === calendarAddressKey(a.email));
        return known ?? { name: a.name, email: a.email, role: "attendee", status: "needs-action" };
      }),
      isRecurring: recurrence !== "none",
      keywords: keywordsStr.split(",").map((k) => k.trim()).filter(Boolean),
    };
  }, [event, calendarId, title, description, startDate, startTime, endDate, endTime, allDay, fieldZone, location, virtualLocation, attendees, recurrence, keywordsStr, privacy]);
  const [settledFormEvent, setSettledFormEvent] = useState(formEventView);
  useEffect(() => {
    const timer = setTimeout(() => setSettledFormEvent(formEventView), 500);
    return () => clearTimeout(timer);
  }, [formEventView]);
  const eventFormProps = useMemo(() => ({ event: settledFormEvent }), [settledFormEvent]);

  // Report live preview to parent for grid outline. The label as a string:
  // a new `t` on every render would report it again on each.
  const noTitle = t("events.no_title");
  useEffect(() => {
    if (!onPreviewChange || isEdit) return;
    const startStr = formStart(startDate, startTime, allDay);
    const endStr = formEnd(endDate, endTime, allDay);
    // Where the grid shows it: the fields are on the form's clock.
    const s = zoneWallToDisplay(new Date(startStr), fieldZone);
    const e = zoneWallToDisplay(new Date(endStr), fieldZone);
    if (isNaN(s.getTime()) || isNaN(e.getTime())) return;
    onPreviewChange({ start: s, end: e, title: title || noTitle, allDay, calendarId });
    return () => onPreviewChange(null);
  }, [startDate, startTime, endDate, endTime, allDay, fieldZone, title, noTitle, calendarId, isEdit, onPreviewChange]);

  return {
    eventDetailProps, eventFormProps,
  };
}
