"use client";

import { useCollectionDefaults } from '@/stores/collection-defaults';
import { formatTimedDuration } from "@/lib/calendar-duration";
import { useEffect, useCallback, useMemo } from "react";
import { format } from "date-fns";
import type { PendingEventPreview } from "@/components/calendar/event-modal";
import { defaultShowAs } from "@/lib/calendar-event-form-values";
import { consumePendingEventDraft } from "@/lib/event-from-mail";
import { buildAllDayDuration, getPrimaryCalendarId } from "@/lib/calendar-utils";
import { fromDisplayDate, getEffectiveTimeZone } from "@/lib/timezone";
import { distinctAccountDefaultColors, eventTargets, preferredTarget } from "@/lib/calendar-targets";
import { useWritableTaskLists } from "./use-writable-task-lists";
import { canCreateEventsIn } from "@/lib/calendar-editability";
import { generateUUID } from "@/lib/uuid";
import type { CalendarEvent } from "@/lib/jmap/types";
import { endAfterEventLength } from "@/lib/calendar-event-length";
import type { useCalendarShell } from "@/components/calendar/use-calendar-shell";
import type { useCalendarData, useCalendarIdentity } from "@/components/calendar/use-calendar-data";
import type { useCalendarViewMode } from "@/components/calendar/use-calendar-view-mode";
import type { useCalendarEditors, useCalendarOpenEditors } from "@/components/calendar/use-calendar-editors";
import type { useCalendarDetails } from "@/components/calendar/use-calendar-details";
import type { useCalendarSave } from "@/components/calendar/use-calendar-save";

export function useCalendarCreate(
  { t, isMobile, client }: ReturnType<typeof useCalendarShell>,
  { isSubscriptionCalendar, calendars, defaultEventLength, taskStore }: ReturnType<typeof useCalendarData>,
  { normalizedViewMode }: ReturnType<typeof useCalendarViewMode>,
  { activeLocalAccountId, lastEventCalendarIds }: ReturnType<typeof useCalendarIdentity>,
  { setShowEventModal, setDefaultCalendarIdForCreate, setEditEvent, setDefaultModalDate,
    setDefaultModalEndDate, pendingPreview, quickDraft, setQuickDraft, setDefaultModalTitle,
    setModalStartsInEdit, setCopySource, setShowTaskModal, setEditTask }: ReturnType<typeof useCalendarEditors>,
  { whenEditorsDiscarded, openCreateModal, openCreateTaskModal }: ReturnType<typeof useCalendarOpenEditors>,
  { closeDetail }: ReturnType<typeof useCalendarDetails>,
  { handleSaveEvent }: ReturnType<typeof useCalendarSave>,
) {
  // Lists a new task can go into: task lists, writable, not a subscription (pim-p2-13).
  const writableTaskCalendars = useWritableTaskLists(calendars, taskStore.tasks, isSubscriptionCalendar);

  // Calendars a new event can go into: never a subscription or read-only one
  // (#762), nor a task list (pim-p2-2). Coloured as the grid shows them.
  const writableCalendars = useMemo(
    () => eventTargets(distinctAccountDefaultColors(calendars), isSubscriptionCalendar),
    [calendars, isSubscriptionCalendar],
  );

  const chosen = useCollectionDefaults('calendar', writableCalendars).current;

  // A click or drag on empty grid space. On wide screens it opens the quick
  // editor at that spot; on phones the full editor, as before.
  const handleGridCreate = useCallback((start: Date, end?: Date, allDay = false) => {
    if (isMobile) {
      openCreateModal(start, end, allDay);
      return;
    }
    whenEditorsDiscarded(() => {
      const finalEnd = end ?? (allDay ? start : endAfterEventLength(start, defaultEventLength));
      // The account on screen's calendar, not the first account's (pim-p2-4).
      const preferred = chosen?.isShared ? chosen : preferredTarget(writableCalendars, activeLocalAccountId, lastEventCalendarIds);
      setShowEventModal(false);
      setEditEvent(null);
      setShowTaskModal(false);
      setEditTask(null);
      closeDetail();
      setQuickDraft((prev) => ({
        start,
        end: finalEnd,
        title: "",
        allDay,
        calendarId: prev && writableCalendars.some((c) => c.id === prev.calendarId)
          ? prev.calendarId
          : preferred?.id ?? "",
      }));
    });
  }, [
    isMobile, openCreateModal, writableCalendars, chosen, closeDetail, whenEditorsDiscarded,
    activeLocalAccountId, lastEventCalendarIds, defaultEventLength, setShowEventModal,
    setEditEvent, setShowTaskModal, setEditTask, setQuickDraft,
  ]);

  // A day in the month view or the all-day row: an all-day event, the same
  // quick editor as a slot in week and day view.
  const handleGridCreateAllDay = useCallback((day: Date) => {
    const start = new Date(day);
    start.setHours(0, 0, 0, 0);
    handleGridCreate(start, start, true);
  }, [handleGridCreate]);

  // Days picked in the calendar: an all-day event from the first to the
  // last, in the same quick editor. Not offered without a calendar that can
  // take it (read-only and subscribed ones only).
  const canCreateEvents = writableCalendars.length > 0;
  const handleGridCreateDays = useCallback((first: Date, last: Date) => {
    const start = new Date(first);
    start.setHours(0, 0, 0, 0);
    const end = new Date(last);
    end.setHours(0, 0, 0, 0);
    handleGridCreate(start, end, true);
  }, [handleGridCreate]);

  const closeQuickCreate = useCallback(() => setQuickDraft(null), [setQuickDraft]);

  // The create button and `n` make what the view shows: a task in Tasks.
  const inTasksView = normalizedViewMode === "tasks";
  const openCreateForView = useCallback(() => {
    if (inTasksView) openCreateTaskModal();
    else openCreateModal();
  }, [inTasksView, openCreateTaskModal, openCreateModal]);
  const createLabel = inTasksView ? t("events.new_task") : t("events.create");

  const handleQuickCreateMoreOptions = useCallback(() => {
    if (!quickDraft) return;
    const draft = quickDraft;
    openCreateModal(draft.start, draft.end, draft.allDay);
    setDefaultCalendarIdForCreate(draft.calendarId || undefined);
    setDefaultModalTitle(draft.title || undefined);
  }, [quickDraft, openCreateModal, setDefaultCalendarIdForCreate, setDefaultModalTitle]);

  const handleQuickCreateSave = useCallback(async () => {
    if (!quickDraft) return;
    const { start, end, calendarId, allDay } = quickDraft;
    // Saving without a title is allowed, as in Google Calendar. The title
    // stays empty on the server, and only the screen says "(No title)", in
    // each reader's language: other apps and attendees saw the words
    // (pim-p3-12).
    const title = quickDraft.title.trim();
    if (allDay) {
      setQuickDraft(null);
      // Every day from the first to the last one picked (a drag in the month view or the week's all-day row).
      await handleSaveEvent({
        uid: generateUUID(),
        title,
        start: format(start, "yyyy-MM-dd'T'00:00:00"),
        duration: buildAllDayDuration(start, end),
        timeZone: null,
        showWithoutTime: true,
        calendarIds: { [calendarId]: true },
        status: "confirmed",
        // An all-day event doesn't block the day, as in the full editor (#1684).
        freeBusyStatus: defaultShowAs(true),
        privacy: "public",
      });
      return;
    }
    // The grid's endpoints are both wall times in the display zone (#755).
    const elapsed = fromDisplayDate(end).getTime() - fromDisplayDate(start).getTime();
    const minutes = Math.max(15, Math.round(elapsed / 60000));
    const duration = formatTimedDuration(minutes);
    setQuickDraft(null);
    // Grid dates are wall-clock times in the user's zone (#755), the same
    // as the full editor's fields, so they are labelled with that zone.
    await handleSaveEvent({
      uid: generateUUID(),
      title,
      start: format(start, "yyyy-MM-dd'T'HH:mm:ss"),
      duration,
      timeZone: getEffectiveTimeZone(),
      showWithoutTime: false,
      calendarIds: { [calendarId]: true },
      status: "confirmed",
      freeBusyStatus: defaultShowAs(false),
      privacy: "public",
    });
  }, [quickDraft, handleSaveEvent, setQuickDraft]);

  // While the quick editor is open its placeholder takes the preview slot.
  const gridPreview = useMemo<PendingEventPreview | null>(() => {
    if (!quickDraft) return pendingPreview;
    return {
      start: quickDraft.start,
      end: quickDraft.end,
      title: quickDraft.title.trim() || t("events.no_title"),
      allDay: !!quickDraft.allDay,
      calendarId: quickDraft.calendarId,
    };
  }, [quickDraft, pendingPreview, t]);

  // Duplicate, from every place that offers it: the editor opens on a copy at
  // the same date and time, as in Google and Outlook. Nothing is saved until
  // Save, so a mistaken click leaves nothing behind (pim-p2-17). The copy goes
  // to the original's calendar when the user can write there.
  const handleDuplicateEvent = useCallback((event: CalendarEvent) => whenEditorsDiscarded(() => {
    const primary = getPrimaryCalendarId(event);
    const calendar = calendars.find((c) => c.id === primary);
    setDefaultCalendarIdForCreate(calendar && !calendar.isTasksOnly && canCreateEventsIn(calendar, isSubscriptionCalendar) ? calendar.id : undefined);
    setEditEvent(null);
    setCopySource(event);
    setModalStartsInEdit(true);
    setDefaultModalDate(undefined);
    setDefaultModalEndDate(undefined);
    setDefaultModalTitle(undefined);
    setShowTaskModal(false);
    setEditTask(null);
    setShowEventModal(true);
  }), [
    calendars, isSubscriptionCalendar, whenEditorsDiscarded, setCopySource,
    setDefaultCalendarIdForCreate, setDefaultModalDate, setDefaultModalEndDate,
    setDefaultModalTitle, setEditEvent, setEditTask, setModalStartsInEdit, setShowEventModal,
    setShowTaskModal,
  ]);

  // A new event from a message (#1579), parked by the mail page: the
  // editor opens on it once the calendars are there.
  useEffect(() => {
    if (!client || calendars.length === 0) return;
    const draft = consumePendingEventDraft();
    if (draft) handleDuplicateEvent({ id: "", calendarIds: {}, ...draft } as CalendarEvent);
  }, [client, calendars.length, handleDuplicateEvent]);

  return {
    writableTaskCalendars, writableCalendars, handleGridCreate, handleGridCreateAllDay,
    canCreateEvents, handleGridCreateDays, closeQuickCreate, openCreateForView, createLabel,
    handleQuickCreateMoreOptions, handleQuickCreateSave, gridPreview, handleDuplicateEvent,
  };
}
