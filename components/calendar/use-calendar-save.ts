"use client";

import { useState, useCallback, useRef, useLayoutEffect } from "react";
import { format } from "date-fns";
import { useCalendarStore } from "@/stores/calendar-store";
import { toast, useToastStore } from "@/stores/toast-store";
import type { RecurrenceEditScope } from "@/components/calendar/recurrence-scope-dialog";
import { baseEventStoreId, isServerRecurrenceInstance, storeIdBeside } from "@/lib/recurrence-instances";
import { movedEvent, whenAfterMove, type EventEditorState } from "@/lib/recurrence-series-changes";
import { deleteOccurrence, saveOccurrenceEdit } from "@/lib/recurrence-scope-edit";
import { getClientByLocalAccountId } from "@/stores/client-registry";
import { isInOtherAccount } from "@/stores/calendar/routing";
import { CalendarMoveError } from "@/lib/jmap/calendar-move-error";
import type { EventSaveOptions } from "@/components/calendar/event-modal";
import { currentStoreEpoch } from "@/lib/store-epoch";
import { useAuthStore } from "@/stores/auth-store";
import { getEventDisplayEndDate, getEventEndDate, getEventStartDate, getPrimaryCalendarId } from "@/lib/calendar-utils";
import type { CalendarEvent, CalendarParticipant } from "@/lib/jmap/types";
import { useFormatEventDate } from "@/hooks/use-format-event-date";
import { SchedulingDeniedError } from "@/lib/jmap/scheduling-error";
import { canGoOnWithoutTelling } from "@/lib/jmap/not-told";
import { onNotTold } from "@/lib/jmap/not-told";
import { useTellingReason } from "@/hooks/use-telling-reason";
import { eventOrganizer, userOrganizes, getParticipantList } from "@/lib/calendar-participants";
import type { MoveEventHandler } from "@/hooks/use-time-grid-interactions";
import type { RevealTime } from "@/hooks/use-display-hours";
import { debug } from "@/lib/debug";
import { isRecurringEvent } from "@/components/calendar/series-scope";
import { calendarItemRect } from "@/components/calendar/calendar-anchor";
import type { useCalendarShell } from "@/components/calendar/use-calendar-shell";
import type { useCalendarData, useCalendarIdentity } from "@/components/calendar/use-calendar-data";
import type { useCalendarEditors } from "@/components/calendar/use-calendar-editors";
import type { useCalendarDetails } from "@/components/calendar/use-calendar-details";
import type { useCalendarTaskActions } from "@/components/calendar/use-calendar-task-actions";
import type { useCalendarRefresh } from "@/components/calendar/use-calendar-loading";
import type { useCalendarWindow } from "@/components/calendar/use-calendar-navigation";

/** A change to one occurrence of a series, for the part of the series the user picks. `fromEditor`: the editor closes once it is made. */
type SeriesChange =
  | { type: "edit"; event: CalendarEvent; updates: Partial<CalendarEvent>; editor?: EventEditorState; sendScheduling?: boolean; fromEditor?: boolean }
  | { type: "delete"; event: CalendarEvent; sendScheduling?: boolean; fromEditor?: boolean };

export function useCalendarSave(
  { t, describeError, tOffline, client }: ReturnType<typeof useCalendarShell>,
  { events, createEvent, updateEvent, moveEventToAccount, deleteEvent }: ReturnType<typeof useCalendarData>,
  { rememberEventCalendar, userEmailsFor, resolveContactName }: ReturnType<typeof useCalendarIdentity>,
  { showEventModal, setShowEventModal, confirmAction, editEvent, setEditEvent,
    setJustSaved }: ReturnType<typeof useCalendarEditors>,
  { jumpTo }: ReturnType<typeof useCalendarWindow>,
  { refetchCurrentRange }: ReturnType<typeof useCalendarRefresh>,
) {
  const say = useTellingReason();
  // Track each open editor instance so a slow move that finishes after the user
  // closed its editor (and possibly opened another event) closes only its own editor.
  const editorOpen = showEventModal ?? true;
  const editorInstanceRef = useRef(0);
  const editorStateRef = useRef<{ open: boolean; eventId: string | null }>({
    open: editorOpen,
    eventId: editEvent?.id ?? null,
  });
  useLayoutEffect(() => {
    const prev = editorStateRef.current;
    const nextEventId = editEvent?.id ?? null;
    if (prev.open !== editorOpen || prev.eventId !== nextEventId) {
      editorInstanceRef.current += 1;
      editorStateRef.current = { open: editorOpen, eventId: nextEventId };
    }
  }, [editorOpen, editEvent?.id]);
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

  /**
   * Makes a change that tells the others of it. When the server can't tell
   * them (its mail server is down, say), asks whether to make it all the
   * same; undefined when the user doesn't want to.
   */
  const orWithoutTelling = useCallback(async <T,>(
    kind: "save" | "delete", sendScheduling: boolean | undefined, change: (send: boolean | undefined) => Promise<T>,
  ): Promise<T | undefined> => {
    try {
      return await change(sendScheduling);
    } catch (error) {
      if (!(error instanceof SchedulingDeniedError) || !error.offerWithout || !sendScheduling) throw error;
      const goOn = await confirmAction({
        title: t("notifications.telling_denied_title"),
        message: t("notifications.telling_denied", { reason: say(error.details ?? { code: "", description: error.reason }) }),
        confirmText: t(kind === "delete" ? "notifications.delete_without_telling" : "notifications.save_without_telling"),
        variant: kind === "delete" ? "destructive" : "default",
      });
      return goOn ? change(false) : undefined;
    }
  }, [confirmAction, t, say]);

  /** Changes or deletes the part of a series `scope` names, from one of its occurrences, and says how it went. */
  const changeSeries = useCallback(async (scope: RecurrenceEditScope, action: SeriesChange) => {
    if (!client) { toast.error(t("notifications.event_error")); return; }
    const { event } = action;
    try {
      const userEmails = userEmailsFor(event);
      const result = await orWithoutTelling(action.type === "edit" ? "save" : "delete", action.sendScheduling, async (sendScheduling) => action.type === "edit"
        ? await saveOccurrenceEdit(scope, {
            event, updates: action.updates, editor: action.editor, sendScheduling,
            userEmails, resolveName: resolveContactName,
          }, { client, updateEvent, createEvent, findMasterEvent })
        : await deleteOccurrence(scope, {
            event, sendScheduling, userEmails,
          }, { client, updateEvent, deleteEvent, findMasterEvent }));
      if (result === undefined) return;
      if (!result) {
        toast.error(t("notifications.event_error"));
        return;
      }
      // A plugin that stops the change explains why. Keep the editor open.
      if (result === "stopped") return;
      if (action.fromEditor) {
        setShowEventModal(false);
        setEditEvent(null);
      }
      toast.success(t(action.type === "edit" ? "notifications.event_updated" : "notifications.event_deleted"));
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
      toast.error(describeError(error, t(action.type === "delete" ? "notifications.event_delete_error" : "notifications.event_error")));
    }
  }, [
    client, updateEvent, deleteEvent, createEvent, findMasterEvent, userEmailsFor, resolveContactName,
    refetchCurrentRange, describeError, t, tOffline, setShowEventModal, setEditEvent, orWithoutTelling,
  ]);

  const handleSaveEvent = useCallback(async (
    data: Partial<CalendarEvent>,
    requestedScheduling?: boolean,
    editor?: EventEditorState,
    scope: RecurrenceEditScope = "this",
    saveOptions?: EventSaveOptions,
  ) => {
    if (!client) { toast.error(t("notifications.event_error")); return; }
    // Capture epoch and auth client at the click (before any await) so an
    // account switch or sign-out while a move runs never touches the new
    // account's editor or shows a toast/Undo there.
    const startEpoch = currentStoreEpoch();
    const startAuthClient = useAuthStore.getState().client;
    const isSameSession = () => currentStoreEpoch() === startEpoch && useAuthStore.getState().client === startAuthClient;
    const startedEditorInstance = editorInstanceRef.current;
    const isOwnEditorStillOpen = () =>
      isSameSession()
      && editorStateRef.current.open
      && editorInstanceRef.current === startedEditorInstance;

    const save = async (sendSchedulingMessages: boolean | undefined): Promise<void> => {
      try {
        if (editEvent) {
          const recurring = isRecurringEvent(editEvent);
          const { calendars: allCalendars, accountClientsActiveId, isSubscriptionCalendar } = useCalendarStore.getState();
          if (isInOtherAccount(editEvent, data.calendarIds, allCalendars, accountClientsActiveId)) {
            if (recurring && scope !== "all") {
              throw new CalendarMoveError("occurrence");
            }
            const destCalendarId = Object.entries(data.calendarIds ?? {}).find(([, v]) => v)?.[0];
            if (!destCalendarId) throw new CalendarMoveError("readonly");
            const sourceCalendarId = getPrimaryCalendarId(editEvent);
            const userEmails = userEmailsFor(editEvent);

            // Check every move precondition against the fresh server copy
            // (and resolve the recurring master) BEFORE saving any edit so a
            // refused move never leaves a half-saved change and removing
            // recurrence does not lose the master id.
            let targetEvent: CalendarEvent;
            if (saveOptions?.preflightChecked && saveOptions.preflightMaster) {
              targetEvent = saveOptions.preflightMaster;
            } else {
              const { preflightCrossAccountEventMove } = await import("@/lib/jmap/calendar-move");
              const preflight = await preflightCrossAccountEventMove({
                client,
                event: editEvent,
                destCalendarId,
                calendars: allCalendars,
                isSubscriptionCalendar,
                userEmails,
                updates: data,
                scope: recurring ? "all" : undefined,
                findMasterEvent,
              });
              targetEvent = preflight.targetEvent;
            }

            // Determine whether anything besides the calendar changed.
            const hasOtherChanges = saveOptions?.hasOtherChanges ?? hasNonCalendarUpdates(editEvent, data);

            // Save field edits first in the source account, then move the saved event unchanged.
            let editSaved = false;
            if (hasOtherChanges) {
              const sourceData: Partial<CalendarEvent> = { ...data, calendarIds: editEvent.calendarIds };
              if (recurring) {
                const editResult = await saveOccurrenceEdit("all", {
                  event: editEvent,
                  updates: sourceData,
                  editor,
                  sendScheduling: false,
                  userEmails,
                  resolveName: resolveContactName,
                }, { client, updateEvent, createEvent, findMasterEvent });
                if (!editResult || editResult === "stopped") return;
              } else {
                const editOk = await updateEvent(client, editEvent.id, sourceData, false);
                if (!editOk) return;
              }
              editSaved = true;
              // Reflect saved fields (e.g. privacy changed from private to public)
              // on the local target passed to moveEventToAccount.
              targetEvent = {
                ...targetEvent,
                ...(data.privacy !== undefined ? { privacy: data.privacy } : {}),
                ...(data.title !== undefined ? { title: data.title } : {}),
              };
            }

            // After an account switch the calendars on screen are the other account's.
            if (!isSameSession()) {
              const reason = t("notifications.event_move_error");
              toast.error(editSaved ? t("notifications.event_saved_move_failed", { reason }) : reason);
              return;
            }

            let moved: CalendarEvent | null;
            try {
              moved = await moveEventToAccount(client, targetEvent, destCalendarId, {
                userEmails,
                scope: recurring ? "all" : undefined,
              });
            } catch (moveError) {
              if (!isSameSession()) return;
              if (editSaved) {
                if (isOwnEditorStillOpen()) {
                  setShowEventModal(false);
                  setEditEvent(null);
                }
                const reason = describeError(moveError, t("notifications.event_move_error"));
                if (
                  moveError instanceof CalendarMoveError
                  && (moveError.code === "both_exist"
                    || moveError.code === "delete_uncertain"
                    || moveError.code === "removed_elsewhere")
                ) {
                  toast.error(reason);
                } else {
                  toast.error(t("notifications.event_saved_move_failed", { reason }));
                }
                return;
              }
              if (
                moveError instanceof CalendarMoveError
                && moveError.code === "removed_elsewhere"
              ) {
                if (isOwnEditorStillOpen()) {
                  setShowEventModal(false);
                  setEditEvent(null);
                }
                toast.error(describeError(moveError, t("notifications.event_move_error")));
                return;
              }
              throw moveError;
            }

            // null: a plugin stopped the move and said why.
            if (!moved) {
              if (editSaved && isSameSession()) {
                if (isOwnEditorStillOpen()) {
                  setShowEventModal(false);
                  setEditEvent(null);
                }
                toast.success(t("notifications.event_updated"));
              }
              return;
            }

            // After a login switch or sign-out, leave the new account's UI alone.
            if (!isSameSession()) return;

            if (isOwnEditorStillOpen()) {
              if (data.start) {
                focusCalendarOnEvent({ start: data.start, showWithoutTime: data.showWithoutTime ?? editEvent.showWithoutTime });
              }
              setShowEventModal(false);
              setEditEvent(null);
            }
            // Undo takes back the move only and offers Retry only when retrying can succeed.
            let undoInFlight = false;
            let undoDone = false;
            const runUndo = () => {
              if (!sourceCalendarId || undoInFlight || undoDone) return;
              if (!isSameSession()) return;
              undoInFlight = true;
              void moveEventToAccount(client, moved, sourceCalendarId, {
                userEmails: userEmailsFor(moved),
                scope: isRecurringEvent(moved) ? "all" : undefined,
              }).then((restored) => {
                undoInFlight = false;
                if (!restored) return;
                undoDone = true;
                if (isSameSession()) toast.success(t("notifications.event_moved"));
              }).catch((error: unknown) => {
                undoInFlight = false;
                if (isSameSession()) {
                  toast.error(
                    describeError(error, t("notifications.event_move_error")),
                    isRetryableUndoError(error)
                      ? { action: { label: t("status.retry"), onClick: runUndo } }
                      : undefined,
                  );
                }
              });
            };
            const toastId = toast.success(t("notifications.event_moved"), {
              action: sourceCalendarId ? {
                label: t("notifications.undo"),
                onClick: runUndo,
              } : undefined,
            });
            keepEventClearOfToast(moved.id, toastId);
            return;
          }
          if (recurring) {
            await changeSeries(scope, {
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
          let everybodyTold = true;
          const stop = onNotTold(() => { everybodyTold = false; });
          const created = await createEvent(client, data, sendSchedulingMessages).finally(stop);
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
          if (sendSchedulingMessages && everybodyTold) {
            toast.success(t("notifications.invitation_sent"));
          } else {
            toast.success(t("notifications.event_created"));
          }
        }
        setShowEventModal(false);
        setEditEvent(null);
      } catch (error) {
        // The server refuses to send the invitations (Stalwart fails the
        // whole save then). Offer to keep the event without them, unless that
        // wouldn't help.
        if (error instanceof SchedulingDeniedError && sendSchedulingMessages && canGoOnWithoutTelling(error.details)) {
          const ok = await confirmAction({
            title: t("notifications.invitations_denied_title"),
            message: error.details
              ? t("notifications.telling_denied", { reason: say(error.details) })
              : t("notifications.invitations_denied", { reason: error.reason }),
            confirmText: t("notifications.save_without_invitations"),
          });
          if (ok) await save(false);
          return;
        }
        if (isSameSession()) {
          toast.error(describeError(error, t("notifications.event_error")));
        }
      }
    };
    await save(requestedScheduling);
  }, [
    client, editEvent, createEvent, updateEvent, moveEventToAccount, findMasterEvent, userEmailsFor,
    resolveContactName, focusCalendarOnEvent, confirmAction, describeError,
    t, rememberEventCalendar, setShowEventModal, setEditEvent, changeSeries, setJustSaved, say,
  ]);

  return { changeSeries, orWithoutTelling, revealAt, handleSaveEvent };
}

/** Whether retrying an Undo move after `error` can safely succeed. */
function isRetryableUndoError(error: unknown): boolean {
  if (error instanceof CalendarMoveError) {
    return (
      error.code === "offline"
      || error.code === "changed_elsewhere"
      || error.code === "delete_refused"
      || error.code === "verification_failed"
    );
  }
  if (error && typeof error === "object") {
    const status = (error as { httpStatus?: unknown }).httpStatus;
    if (typeof status === "number" && status >= 400 && status < 500) return false;
    const name = (error as { name?: string }).name;
    if (name === "CredentialsRefusedError" || name === "AccountUnavailableError") return false;
  }
  return true;
}

/** Whether `data` modifies any field of `event` besides its calendar assignment. */
function hasNonCalendarUpdates(event: CalendarEvent, data: Partial<CalendarEvent>): boolean {
  for (const [key, value] of Object.entries(data)) {
    if (key === "calendarIds" || value === undefined) continue;
    const prev = (event as unknown as Record<string, unknown>)[key];
    if (JSON.stringify(prev ?? null) !== JSON.stringify(value ?? null)) {
      return true;
    }
  }
  return false;
}

/**
 * Who a drag or resize of `event` reaches (#1752): the user as its
 * organizer moves it for its attendees, anyone else only their own copy.
 * Null for an event without attendees, which moves at once.
 */
function moveAudience(event: CalendarEvent, userEmails: string[]): { organizes: boolean; attendees: number } | null {
  const attendees = getParticipantList(event).filter((p) => !p.isOrganizer).length;
  return attendees > 0 ? { organizes: !!eventOrganizer(event) && userOrganizes(event, userEmails), attendees } : null;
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
  { t, describeError, client }: ReturnType<typeof useCalendarShell>,
  { events, updateEvent, deleteEvent, rsvpEvent, timeFormat }: ReturnType<typeof useCalendarData>,
  { userEmailsFor, resolveContactName }: ReturnType<typeof useCalendarIdentity>,
  { setShowEventModal, editEvent, setEditEvent, pendingScopeAction, setPendingScopeAction,
    deleteAsk, setDeleteAsk, moveQuestion }: ReturnType<typeof useCalendarEditors>,
  { closeDetail }: ReturnType<typeof useCalendarDetails>,
  { deleteTask, changeTaskSeries }: ReturnType<typeof useCalendarTaskActions>,
  { changeSeries, orWithoutTelling }: ReturnType<typeof useCalendarSave>,
) {
  /** Delete in the event's editor or view: its button row asks (R3). */
  const askDeleteInEditor = useCallback((_id: string, sendSchedulingMessages?: boolean) => {
    if (editEvent) setDeleteAsk({ item: "event", event: editEvent, sendScheduling: sendSchedulingMessages || undefined, at: "editor" });
  }, [editEvent, setDeleteAsk]);

  // The answer to the delete question, from whichever place asked it: a
  // scope, or null for no.
  const answerDelete = useCallback(async (scope: RecurrenceEditScope | null) => {
    const ask = deleteAsk;
    setDeleteAsk(null);
    if (!ask || !scope) return;
    if (ask.item === "task") {
      await deleteTask(ask.task, scope, ask.at === "editor");
      return;
    }
    if (!client) { toast.error(t("notifications.event_error")); return; }
    const { event, sendScheduling, at } = ask;
    if (at === "card") closeDetail();
    if (isRecurringEvent(event)) {
      await changeSeries(scope, { type: "delete", event, sendScheduling, fromEditor: at === "editor" });
      return;
    }
    try {
      if (!(await orWithoutTelling("delete", sendScheduling, (send) => deleteEvent(client, event.id, send)))) return;
      toast.success(t("notifications.event_deleted"));
      if (editEvent?.id === event.id) {
        setShowEventModal(false);
        setEditEvent(null);
      }
    } catch (error) {
      toast.error(describeError(error, t("notifications.event_delete_error")));
    }
  }, [
    deleteAsk, setDeleteAsk, deleteTask, client, closeDetail, changeSeries, deleteEvent, editEvent,
    describeError, t, setShowEventModal, setEditEvent, orWithoutTelling,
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
    const action = pendingScopeAction;
    if (!client || !action) { toast.error(t("notifications.event_error")); return; }
    setPendingScopeAction(null);
    if (action.type === "rsvp") {
      const { event, participantId, status, sentBy } = action;
      if (action.inEditor) {
        setShowEventModal(false);
        setEditEvent(null);
      }
      await submitRsvp(event.id, participantId, status, scope === "this" ? "occurrence" : "series", sentBy);
    } else if (action.type === "edit_task") {
      await changeTaskSeries(scope, action);
    } else {
      await changeSeries(scope, action);
    }
  }, [
    client, pendingScopeAction, submitRsvp, changeSeries, changeTaskSeries, t, setPendingScopeAction,
    setShowEventModal, setEditEvent,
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
  const askMove = moveQuestion.open;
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
        // The scope question says it too: one question, not two in a row.
        note: audienceNote,
      });
      return;
    }
    if (audience) {
      const moved = movedEvent(event, updates);
      const title = event.title || t("events.no_title");
      const confirmed = await askMove({ eventId: event.id, anchorRect: calendarItemRect(event.id), ...(audience.organizes
        ? {
            title: t("move_confirm_organizer_title", { title, when: movedWhen(moved) }),
            message: audienceNote!,
            confirmText: t("move_confirm_organizer_confirm"),
          }
        : {
            title: t("move_confirm_attendee_title", { title }),
            message: audienceNote!,
            confirmText: t("move_confirm_attendee_confirm"),
          }) });
      if (!confirmed) return;
    }
    // Taking it back tells the others only when they heard of the move.
    let told = sendScheduling;
    try {
      // false: a plugin stopped it and said why.
      if (!(await orWithoutTelling("save", sendScheduling, (send) => {
        told = send;
        return updateEvent(client, event.id, updates, send);
      }))) return;
    } catch (error) {
      toast.error(describeError(error, t(kind === "resize" ? "notifications.event_resize_error" : "notifications.event_move_error")));
      return;
    }
    const before: Partial<CalendarEvent> = { start: event.start, duration: event.duration };
    if (updates.timeZone !== undefined) before.timeZone = event.timeZone;
    // The move asked the attendees again; back at the old time their answers count as before.
    if (updates.participants !== undefined) before.participants = event.participants;
    const shown = toast.success(t(kind === "resize" ? "notifications.event_updated" : "notifications.event_moved"), {
      action: {
        label: t("notifications.undo"),
        onClick: () => {
          void updateEvent(client, event.id, before, told).catch((error: unknown) => {
            toast.error(describeError(error, t("notifications.event_move_error")));
          });
        },
      },
    });
    keepEventClearOfToast(event.id, shown);
  }, [
    client, updateEvent, resolveContactName, describeError, t, userEmailsFor, askMove,
    movedWhen, setPendingScopeAction, orWithoutTelling,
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

  /** An answer given in the open event view. False when the view asks first which occurrences it is for. */
  const answerInEditor = useCallback((eventId: string, participantId: string, status: CalendarParticipant['participationStatus'], sentBy?: string): void | false => {
    const occurrence = client ? events.find(e => e.id === eventId && e.recurrenceId != null) : undefined;
    if (!occurrence) {
      void handleRsvp(eventId, participantId, status, sentBy);
      return;
    }
    setPendingScopeAction({ type: "rsvp", event: occurrence, participantId, status, sentBy, inEditor: true });
    return false;
  }, [client, events, handleRsvp, setPendingScopeAction]);

  return { askDeleteInEditor, answerDelete, handleScopeSelect, handleMoveEvent, handleRsvp, answerInEditor };
}
