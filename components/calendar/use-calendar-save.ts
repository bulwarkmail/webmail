"use client";

import { useState, useCallback } from "react";
import { format } from "date-fns";
import { useCalendarStore } from "@/stores/calendar-store";
import { toast, useToastStore } from "@/stores/toast-store";
import type { RecurrenceEditScope } from "@/components/calendar/recurrence-scope-dialog";
import { baseEventStoreId, isServerRecurrenceInstance, storeIdBeside } from "@/lib/recurrence-instances";
import { deleteOccurrence, movedEvent, saveOccurrenceEdit, whenAfterMove, type EventEditorState } from "@/lib/recurrence-scope-edit";
import { getClientByLocalAccountId } from "@/stores/client-registry";
import { getEventDisplayEndDate, getEventEndDate, getEventStartDate } from "@/lib/calendar-utils";
import type { CalendarEvent, CalendarParticipant } from "@/lib/jmap/types";
import { useFormatEventDate } from "@/hooks/use-format-event-date";
import { SchedulingDeniedError } from "@/lib/jmap/scheduling-error";
import { userOrganizes, getParticipantList } from "@/lib/calendar-participants";
import type { MoveEventHandler } from "@/hooks/use-time-grid-interactions";
import type { RevealTime } from "@/hooks/use-display-hours";
import { debug } from "@/lib/debug";
import { executeTaskScopeAction } from "@/lib/calendar-task-scope";
import type { useCalendarShell } from "@/components/calendar/use-calendar-shell";
import type { useCalendarData, useCalendarIdentity } from "@/components/calendar/use-calendar-data";
import type { useCalendarEditors } from "@/components/calendar/use-calendar-editors";
import type { useCalendarRefresh } from "@/components/calendar/use-calendar-loading";
import type { useCalendarWindow } from "@/components/calendar/use-calendar-navigation";

export function useCalendarSave(
  { t, describeError, client }: ReturnType<typeof useCalendarShell>,
  { events, createEvent, updateEvent }: ReturnType<typeof useCalendarData>,
  { rememberEventCalendar }: ReturnType<typeof useCalendarIdentity>,
  { setShowEventModal, confirmAction, editEvent, setEditEvent, setPendingScopeAction,
    setJustSaved }: ReturnType<typeof useCalendarEditors>,
  { jumpTo }: ReturnType<typeof useCalendarWindow>,
) {
  const findMasterEvent = useCallback(async (occurrence: CalendarEvent): Promise<CalendarEvent | null> => {
    if ((occurrence.recurrenceRules?.length ?? 0) > 0 && !occurrence.recurrenceId) {
      return occurrence;
    }
    // Only through the occurrence's own login, and nothing while that login
    // has no client: through any other login the base event's id, or its
    // uid, names another event or none.
    const login = occurrence.localAccountId;
    const loginClient = login ? getClientByLocalAccountId(login) ?? null : client;
    // An occurrence expanded by the server names its base event outright.
    // Fetch it through the occurrence's own account and hand it back under
    // the store id the base would have, so the store routes mutations on it
    // through the same account (see resolveMutationTarget).
    if (isServerRecurrenceInstance(occurrence) && occurrence.baseEventId) {
      if (!loginClient) return null;
      const master = await loginClient.getCalendarEvent(occurrence.baseEventId, occurrence.accountId);
      if (!master) return null;
      return {
        ...master,
        id: baseEventStoreId(occurrence) ?? master.id,
        originalId: master.id,
        originalCalendarIds: master.calendarIds,
        calendarIds: occurrence.calendarIds,
        accountId: occurrence.accountId,
        accountName: occurrence.accountName,
        localAccountId: occurrence.localAccountId,
        isShared: occurrence.isShared,
      };
    }
    // A uid is the same in every calendar that got the invitation: the series
    // has to be in the occurrence's login and account too.
    const master = events.find(e =>
      e.uid === occurrence.uid && !e.recurrenceId && (e.recurrenceRules?.length ?? 0) > 0
      && e.localAccountId === login && e.accountId === occurrence.accountId
    );
    if (master) return master;
    if (!loginClient) return null;
    try {
      const results = await loginClient.queryCalendarEvents({ uid: occurrence.uid }, undefined, undefined, login ? occurrence.accountId : undefined);
      const found = results.find(e => !e.recurrenceId && (e.recurrenceRules?.length ?? 0) > 0);
      if (!found || !login) return found ?? null;
      // Under the store id it has in that login, so the store routes what is
      // done to it there (see resolveMutationTarget).
      const id = storeIdBeside(occurrence, found.id);
      if (!id) return null;
      return {
        ...found,
        id,
        originalId: found.id,
        originalCalendarIds: found.calendarIds,
        calendarIds: occurrence.calendarIds,
        accountId: occurrence.accountId,
        accountName: occurrence.accountName,
        localAccountId: login,
        isShared: occurrence.isShared,
      };
    } catch (error) {
      debug.error("Failed to query master event for UID:", occurrence.uid, error);
      throw error;
    }
  }, [events, client]);

  // The time a saved event starts at, for the week and day grids to show it
  // even when it is outside the hours on screen.
  const [revealAt, setRevealAt] = useState<RevealTime | null>(null);
  const focusCalendarOnEvent = useCallback((event: Pick<Partial<CalendarEvent>, "start" | "utcStart" | "showWithoutTime">) => {
    if (!event.start) {
      return;
    }

    const eventDate = getEventStartDate({
      start: event.start,
      utcStart: event.utcStart ?? null,
      showWithoutTime: event.showWithoutTime ?? false,
    });
    if (Number.isNaN(eventDate.getTime())) {
      return;
    }

    jumpTo(eventDate);
    if (!event.showWithoutTime) {
      setRevealAt((prev) => ({ minutes: eventDate.getHours() * 60 + eventDate.getMinutes(), nonce: (prev?.nonce ?? 0) + 1 }));
    }
  }, [jumpTo]);

  const handleSaveEvent = useCallback(async (data: Partial<CalendarEvent>, requestedScheduling?: boolean, editor?: EventEditorState) => {
    if (!client) { toast.error(t("notifications.event_error")); return; }
    const save = async (sendSchedulingMessages: boolean | undefined): Promise<void> => {
      try {
        if (editEvent) {
          if (isRecurringEvent(editEvent)) {
            setPendingScopeAction({
              type: "edit",
              event: editEvent,
              updates: data,
              editor,
              sendScheduling: sendSchedulingMessages,
              fromEditor: true,
            });
            return;
          }
          // false: a plugin stopped it and said why; the form stays open.
          if (!(await updateEvent(client, editEvent.id, data, sendSchedulingMessages))) return;
          if (data.start) {
            // An all-day event keeps the hours in view (#1970).
            focusCalendarOnEvent({ start: data.start, showWithoutTime: data.showWithoutTime ?? editEvent.showWithoutTime });
          }
          toast.success(t("notifications.event_updated"));
        } else {
          const created = await createEvent(client, data, sendSchedulingMessages);
          if (!created) {
            toast.error(t("notifications.event_error"));
            return;
          }
          // The next new event in this account starts in the same calendar (pim-p2-4).
          const pickedId = Object.keys(data.calendarIds ?? {})[0];
          const picked = pickedId ? useCalendarStore.getState().calendars.find((c) => c.id === pickedId) : undefined;
          if (picked) rememberEventCalendar(picked);
          focusCalendarOnEvent(created);
          setJustSaved({ id: created.id, marked: true });
          if (sendSchedulingMessages) {
            toast.success(t("notifications.invitation_sent"));
          } else {
            toast.success(t("notifications.event_created"));
          }
        }
        setShowEventModal(false);
        setEditEvent(null);
      } catch (error) {
        // The server refuses to send the invitations (Stalwart 0.16.21+ fails
        // the whole save then). Offer to keep the event without them.
        if (error instanceof SchedulingDeniedError && sendSchedulingMessages) {
          const ok = await confirmAction({
            title: t("notifications.invitations_denied_title"),
            message: t("notifications.invitations_denied", { reason: error.reason }),
            confirmText: t("notifications.save_without_invitations"),
          });
          if (ok) await save(false);
          return;
        }
        toast.error(describeError(error, t("notifications.event_error")));
      }
    };
    await save(requestedScheduling);
  }, [
    client, editEvent, createEvent, updateEvent, focusCalendarOnEvent, confirmAction, describeError,
    t, rememberEventCalendar, setShowEventModal, setEditEvent, setPendingScopeAction,
    setJustSaved,
  ]);

  return { findMasterEvent, revealAt, handleSaveEvent };
}

function isRecurringEvent(event: CalendarEvent): boolean {
  return (event.recurrenceRules?.length ?? 0) > 0 || event.recurrenceId != null;
}

/**
 * Who a drag or resize of `event` reaches (#1752): the user as its
 * organizer moves it for its attendees, anyone else only their own copy.
 * Null for an event without attendees, which moves at once.
 */
function moveAudience(event: CalendarEvent, userEmails: string[]): { organizes: boolean; attendees: number } | null {
  const attendees = getParticipantList(event).filter((p) => !p.isOrganizer).length;
  return attendees > 0 ? { organizes: userOrganizes(event, userEmails), attendees } : null;
}

/**
 * While the toast about a moved event shows, the event's blocks count as something docked
 * at the bottom (lib/toast-placement), so the toast stands above the event instead of over
 * it (pim-p3-17).
 */
function keepEventClearOfToast(eventId: string, toastId: string): void {
  const selector = `[data-event-id="${CSS.escape(eventId)}"]`;
  const blocks = () => Array.from(document.querySelectorAll<HTMLElement>(selector));
  requestAnimationFrame(() => {
    for (const el of blocks()) if (!el.hasAttribute("data-toast-avoid")) el.setAttribute("data-toast-avoid", "bottom");
  });
  const stop = useToastStore.subscribe((state) => {
    if (state.toasts.some((t) => t.id === toastId)) return;
    stop();
    for (const el of blocks()) if (el.getAttribute("data-toast-avoid") === "bottom") el.removeAttribute("data-toast-avoid");
  });
}

export function useCalendarMutations(
  { t, describeError, tOffline, client }: ReturnType<typeof useCalendarShell>,
  { events, createEvent, updateEvent, deleteEvent, rsvpEvent, timeFormat, taskStore }: ReturnType<typeof useCalendarData>,
  { userEmailsFor, resolveContactName }: ReturnType<typeof useCalendarIdentity>,
  { showEventModal, setShowEventModal, confirmAction, editEvent, setEditEvent,
    pendingScopeAction, setPendingScopeAction, setShowTaskModal, setEditTask }: ReturnType<typeof useCalendarEditors>,
  { findMasterEvent }: ReturnType<typeof useCalendarSave>,
  { refetchCurrentRange }: ReturnType<typeof useCalendarRefresh>,
) {
  const handleDeleteEvent = useCallback(async (id: string, sendSchedulingMessages?: boolean) => {
    if (!client) { toast.error(t("notifications.event_error")); return; }
    const eventToDelete = events.find(e => e.id === id) || editEvent;
    if (eventToDelete && isRecurringEvent(eventToDelete)) {
      setPendingScopeAction({
        type: "delete",
        event: eventToDelete,
        sendScheduling: sendSchedulingMessages || undefined,
        fromEditor: showEventModal && editEvent?.id === eventToDelete.id,
      });
      return;
    }
    // One event: asked here, from every place Delete is offered (R3). A
    // series gets the scope question above instead.
    const title = eventToDelete?.title || t("events.no_title");
    const cancels = !!sendSchedulingMessages && !!eventToDelete && userOrganizes(eventToDelete, userEmailsFor(eventToDelete));
    const ok = await confirmAction({
      title: t("delete_dialog.event_title"),
      message: cancels
        ? t("delete_dialog.event_message_attendees", { title })
        : t("delete_dialog.event_message", { title }),
      confirmText: t("delete_dialog.confirm"),
      variant: "destructive",
    });
    if (!ok) return;
    try {
      if (!(await deleteEvent(client, id, sendSchedulingMessages))) return;
      toast.success(t("notifications.event_deleted"));
      if (editEvent?.id === id) {
        setShowEventModal(false);
        setEditEvent(null);
      }
    } catch (error) {
      toast.error(describeError(error, t("notifications.event_delete_error")));
    }
  }, [
    client, deleteEvent, events, editEvent, showEventModal, confirmAction, userEmailsFor,
    describeError, t, setPendingScopeAction, setShowEventModal, setEditEvent,
  ]);

  const submitRsvp = useCallback(async (
    eventId: string,
    participantId: string,
    status: CalendarParticipant['participationStatus'],
    scope: 'occurrence' | 'series' = 'series',
    sentBy?: string,
  ) => {
    if (!client) return;
    try {
      if (await rsvpEvent(client, eventId, participantId, status, undefined, scope, sentBy ? { sentBy } : undefined)) toast.success(t("notifications.rsvp_updated"));
    } catch (error) {
      toast.error(describeError(error, t("notifications.rsvp_error")));
    }
  }, [client, rsvpEvent, describeError, t]);

  const handleScopeSelect = useCallback(async (scope: RecurrenceEditScope) => {
    if (!client || !pendingScopeAction) { toast.error(t("notifications.event_error")); return; }
    if (pendingScopeAction.type === "rsvp") {
      const { event, participantId, status, sentBy } = pendingScopeAction;
      setPendingScopeAction(null);
      await submitRsvp(event.id, participantId, status, scope === "this" ? "occurrence" : "series", sentBy);
      return;
    }
    if (pendingScopeAction.type === "edit_task" || pendingScopeAction.type === "delete_task") {
      const action = pendingScopeAction;
      setPendingScopeAction(null);
      try {
        // false: a plugin stopped it and said why; keep the editor open.
        if (!(await executeTaskScopeAction(client, taskStore, action, scope))) return;
        if (action.fromEditor) {
          setShowTaskModal(false);
          setEditTask(null);
        }
        toast.success(t(action.type === "delete_task" ? "notifications.task_deleted" : "notifications.task_updated"));
      } catch (error) {
        debug.error("Failed to execute task scope action:", error);
        toast.error(describeError(error, t(action.type === "delete_task" ? "notifications.task_delete_error" : "notifications.task_save_error")));
      }
      return;
    }
    const { type, event, sendScheduling, fromEditor } = pendingScopeAction;
    const updates = type === "edit" ? pendingScopeAction.updates : undefined;
    const editor = type === "edit" ? pendingScopeAction.editor : undefined;
    setPendingScopeAction(null);
    // The editor the question came from closes once the change went through.
    const closeEditor = () => {
      if (!fromEditor) return;
      setShowEventModal(false);
      setEditEvent(null);
    };

    // false when a plugin stopped the change (it says why): no "updated".
    let done = true;
    try {
      if (type === "edit" && updates) {
        const saved = await saveOccurrenceEdit(scope, {
          event,
          updates,
          editor,
          sendScheduling,
          userEmails: userEmailsFor(event),
          resolveName: resolveContactName,
        }, { client, updateEvent, createEvent, findMasterEvent });
        done = saved !== "stopped";
        if (!saved) {
          toast.error(t("notifications.event_error"));
          return;
        }
        if (!done) return;
        closeEditor();
        toast.success(t("notifications.event_updated"));
      } else {
        const deleted = await deleteOccurrence(scope, {
          event,
          sendScheduling,
          userEmails: userEmailsFor(event),
        }, { client, updateEvent, deleteEvent, findMasterEvent });
        done = deleted !== "stopped";
        if (!deleted) {
          toast.error(t("notifications.event_error"));
          return;
        }
        if (!done) return;
        closeEditor();
        toast.success(t("notifications.event_deleted"));
      }
      try {
        // The series' account only: the calendars shared with the user
        // didn't change (#1857).
        await refetchCurrentRange([event.accountId ?? client.getCalendarsAccountId()]);
      } catch {
        debug.error("Failed to refresh calendar after scope operation");
      }
    } catch (error) {
      if (error instanceof Error && error.name === "SeriesSplitNeedsServerError") {
        toast.error(tOffline("split_needs_server"));
        return;
      }
      toast.error(describeError(error, t(type === "delete" ? "notifications.event_delete_error" : "notifications.event_error")));
    }
  }, [
    client, pendingScopeAction, taskStore, updateEvent, deleteEvent, createEvent, findMasterEvent,
    userEmailsFor, resolveContactName, refetchCurrentRange, submitRsvp, describeError, t,
    tOffline, setPendingScopeAction, setShowTaskModal, setEditTask, setShowEventModal,
    setEditEvent,
  ]);

  // When a moved event happens, as the move question names it: its day,
  // and its times for a timed one.
  const formatEventDate = useFormatEventDate();
  const movedWhen = useCallback((moved: CalendarEvent) => {
    const start = getEventStartDate(moved);
    if (moved.showWithoutTime) {
      const last = getEventDisplayEndDate(moved);
      return last.getTime() > start.getTime() ? `${formatEventDate(start)} – ${formatEventDate(last)}` : formatEventDate(start);
    }
    const time = timeFormat === "12h" ? "h:mm a" : "HH:mm";
    return `${formatEventDate(start)}, ${format(start, time)}–${format(getEventEndDate(moved), time)}`;
  }, [formatEventDate, timeFormat]);

  // A drag or resize. A series asks which occurrences it covers, as the
  // editor does; one event moves at once and can be moved back. With
  // attendees, the user says first that the move goes out to them, or that
  // only their own copy moves (#1752).
  const handleMoveEvent = useCallback<MoveEventHandler>(async (event, updates, sendScheduling, kind) => {
    if (!client) { toast.error(t("notifications.event_move_error")); return; }
    const audience = moveAudience(event, userEmailsFor(event));
    const audienceNote = audience
      ? (audience.organizes ? t("move_confirm_organizer_message") : t("move_confirm_attendee_message"))
      : undefined;
    if (isRecurringEvent(event)) {
      // The attendees stay as they are; the save works out the rest from
      // where the occurrence went, as for a time changed in the editor.
      const attendees = getParticipantList(event, { resolveName: resolveContactName })
        .filter((p) => !p.isOrganizer && p.email)
        .map((p) => ({ name: p.name, email: p.email.trim() }));
      setPendingScopeAction({
        type: "edit",
        event,
        updates,
        sendScheduling,
        editor: {
          initialAttendees: attendees,
          attendees,
          when: whenAfterMove(event, updates),
          ruleChanged: false,
        },
        // The scope question says it too: one dialog, not two in a row.
        note: audienceNote,
      });
      return;
    }
    if (audience) {
      const moved = movedEvent(event, updates);
      const title = event.title || t("events.no_title");
      const confirmed = await confirmAction(audience.organizes
        ? {
            title: t("move_confirm_organizer_title", { title, when: movedWhen(moved) }),
            message: audienceNote!,
            confirmText: t("move_confirm_organizer_confirm"),
          }
        : {
            title: t("move_confirm_attendee_title", { title }),
            message: audienceNote!,
            confirmText: t("move_confirm_attendee_confirm"),
          });
      if (!confirmed) return;
    }
    try {
      // false: a plugin stopped it and said why.
      if (!(await updateEvent(client, event.id, updates, sendScheduling))) return;
    } catch (error) {
      toast.error(describeError(error, t(kind === "resize" ? "notifications.event_resize_error" : "notifications.event_move_error")));
      return;
    }
    const before: Partial<CalendarEvent> = { start: event.start, duration: event.duration };
    if (updates.timeZone !== undefined) before.timeZone = event.timeZone;
    const shown = toast.success(t(kind === "resize" ? "notifications.event_updated" : "notifications.event_moved"), {
      action: {
        label: t("notifications.undo"),
        onClick: () => {
          void updateEvent(client, event.id, before, sendScheduling).catch((error: unknown) => {
            toast.error(describeError(error, t("notifications.event_move_error")));
          });
        },
      },
    });
    keepEventClearOfToast(event.id, shown);
  }, [
    client, updateEvent, resolveContactName, describeError, t, userEmailsFor, confirmAction,
    movedWhen, setPendingScopeAction,
  ]);

  const handleRsvp = useCallback(async (eventId: string, participantId: string, status: CalendarParticipant['participationStatus'], sentBy?: string) => {
    if (!client) return;
    // An answer on one occurrence of a series asks whether it covers just
    // that occurrence or the whole series (#1086).
    const occurrence = events.find(e => e.id === eventId && e.recurrenceId != null);
    if (occurrence) {
      setPendingScopeAction({ type: "rsvp", event: occurrence, participantId, status, sentBy });
      return;
    }
    await submitRsvp(eventId, participantId, status, "series", sentBy);
  }, [client, events, submitRsvp, setPendingScopeAction]);

  return { handleDeleteEvent, handleScopeSelect, handleMoveEvent, handleRsvp };
}
