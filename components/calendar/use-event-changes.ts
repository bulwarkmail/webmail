"use client";

import { useState, useEffect, useLayoutEffect, useCallback, useRef, useMemo } from "react";
import { useOwnsKeyboard } from "@/hooks/use-pane-context";
import type { CalendarEvent, CalendarEventAlert, CalendarParticipant, CalendarRecurrenceRule } from "@/lib/jmap/types";
import type { AlertRow } from "@/lib/calendar-alerts";
import type { EditorAttendee } from "@/lib/recurrence-series-changes";
import type { PendingAttachment } from "@/components/calendar/event-attachments";
import { useAnswerView } from "./answer-bars";
import type { AnswerTarget } from "@/lib/calendar-delegate";
import { useFocusTrap } from "@/hooks/use-focus-trap";
import type { RecurrenceEditScope } from "@/components/calendar/recurrence-scope-dialog";
import { isRecurringEvent, useScopeSeen } from "@/components/calendar/series-scope";
import { guestAddress } from "@/lib/validation";
import type { RecurrenceOption, useRecurrenceField } from "@/components/calendar/recurrence-field";
import type { editorProps, useEventDisplay } from "@/components/calendar/event-modal";
import type { useEventPermissions, useEventGuests, useEventFiles } from "@/components/calendar/use-event-guests";
import type { useEventFields, useEventCalendar, useEventAlerts } from "@/components/calendar/use-event-fields";

/** What the user fills in. */
interface EventFormFields {
  title: string;
  description: string;
  location: string;
  virtualLocation: string;
  startDate: string;
  startTime: string;
  endDate: string;
  endTime: string;
  allDay: boolean;
  timeZone: string | null;
  /** The end's own zone, when it is not the start's. */
  endTimeZone: string | null;
  calendarId: string;
  recurrence: RecurrenceOption;
  customRule: CalendarRecurrenceRule | null;
  useDefaultAlerts: boolean;
  alertRows: AlertRow[];
  preservedAlerts: Record<string, CalendarEventAlert>;
  attendees: EditorAttendee[];
  sendInvitations: boolean;
  guestText: string;
  freeBusyStatus: CalendarEvent["freeBusyStatus"];
  privacy: CalendarEvent["privacy"];
  status: CalendarEvent["status"];
  color: string | null;
  keywordsStr: string;
  categoryDraft: string;
  removedAttachments: string[];
  pendingAttachments: PendingAttachment[];
}

/** What an event editor held when it closed, for Undo (EventModal's `restore`). */
export interface EventFormDraft {
  fields: EventFormFields;
  scope: RecurrenceEditScope;
  /** The custom repeat was open. */
  editingRule: boolean;
  showAsPicked: boolean;
}

/** The form's fields a save gives the whole series, whichever occurrences it is for, or that change nothing by themselves. */
const FIELDS_WITHOUT_SCOPE = new Set<keyof EventFormFields>(["privacy", "keywordsStr", "categoryDraft", "sendInvitations", "guestText"]);

export function useEventDiscard(
  { event, startInEditMode, restore, onClose, onDraftChange, onDiscard }: ReturnType<typeof editorProps>,
  { mode, setMode }: ReturnType<typeof useEventDisplay>,
  { title, setTitle, description, setDescription, location, setLocation, virtualLocation,
    setVirtualLocation, timeZone, setTimeZone, setShowZonePicker, endZone, setEndTimeZone, setShowEndZonePicker, startDate, setStartDate,
    startTime, setStartTime, endDate, setEndDate, endTime, setEndTime, allDay, setAllDay,
    freeBusyStatus, setFreeBusyStatus, showAsPickedRef, privacy, setPrivacy, status,
    setStatus, color, setColor, keywordsStr, setKeywordsStr, categoryDraft, setCategoryDraft }: ReturnType<typeof useEventFields>,
  { calendarId, setCalendarId, isCrossAccountMove }: ReturnType<typeof useEventCalendar>,
  { recurrence, customRule, showRecurrenceEditor, restoreRecurrence }: ReturnType<typeof useRecurrenceField>,
  { useDefaultAlerts, setUseDefaultAlerts, preservedAlerts, setPreservedAlerts, alertRows,
    setAlertRows, setRefreshDefaults }: ReturnType<typeof useEventAlerts>,
  { attendees, setAttendees, sendInvitations, setSendInvitations, guestText, setGuestText }: ReturnType<typeof useEventGuests>,
  { removedAttachments, setRemovedAttachments, pendingAttachments, setPendingAttachments }: ReturnType<typeof useEventFiles>,
) {
  // Which occurrences of a series Save changes.
  const [scope, setScope] = useState<RecurrenceEditScope>("this");
  // What the form holds against what it opened with.
  const formState = useMemo<EventFormFields>(() => ({
    title, description, location, virtualLocation, startDate, startTime, endDate, endTime, allDay, timeZone,
    endTimeZone: endZone,
    calendarId, recurrence, customRule, useDefaultAlerts, alertRows, preservedAlerts, attendees, sendInvitations, guestText,
    freeBusyStatus, privacy, status, color, keywordsStr, categoryDraft, removedAttachments, pendingAttachments,
  }), [title, description, location, virtualLocation, startDate, startTime, endDate, endTime, allDay, timeZone, endZone,
    calendarId, recurrence, customRule, useDefaultAlerts, alertRows, preservedAlerts, attendees, sendInvitations, guestText,
    freeBusyStatus, privacy, status, color, keywordsStr, categoryDraft, removedAttachments, pendingAttachments]);
  const [initialForm] = useState(formState);
  const changed = useMemo(() => (mode !== "edit" ? [] : (Object.keys(formState) as (keyof EventFormFields)[]).filter((key) => (
    key === "pendingAttachments" ? pendingAttachments.length > 0 : JSON.stringify(formState[key]) !== JSON.stringify(initialForm[key])
  ))), [mode, formState, initialForm, pendingAttachments]);
  const isDirty = changed.length > 0;

  // The page keeps what the form holds, for the Undo of a close that drops it.
  const draft = useMemo<EventFormDraft | null>(
    () => (isDirty ? { fields: formState, scope, editingRule: showRecurrenceEditor, showAsPicked: showAsPickedRef.current } : null),
    [isDirty, formState, scope, showRecurrenceEditor, showAsPickedRef],
  );
  useEffect(() => { onDraftChange?.(draft); }, [draft, onDraftChange]);
  useEffect(() => () => onDraftChange?.(null), [onDraftChange]);

  const repeats = !!event && isRecurringEvent(event);
  const scoped = repeats && (changed.some((key) => !FIELDS_WITHOUT_SCOPE.has(key)) || !!guestAddress(guestText));
  const scopeSeen = useScopeSeen(scoped);
  // Moving a series to another account only moves the whole series: offer "all" as the choice.
  const onlyWholeSeries = repeats && isCrossAccountMove;
  const effectiveScope: RecurrenceEditScope = onlyWholeSeries ? "all" : scope;
  const series = {
    repeats,
    /** The changes are for some of the occurrences, so the editor asks for which. */
    scoped,
    seen: scopeSeen,
    /** A change every occurrence takes, whichever is saved. */
    seriesWide: privacy !== initialForm.privacy || keywordsStr !== initialForm.keywordsStr || !!categoryDraft.trim(),
    scope: effectiveScope,
    setScope,
    disabledScopes: onlyWholeSeries ? (["this", "this_and_future"] as const) : undefined,
  };

  const fillForm = useCallback((f: EventFormFields, editingRule = false, showAsPicked = false) => {
    setTitle(f.title); setDescription(f.description); setLocation(f.location); setVirtualLocation(f.virtualLocation);
    setStartDate(f.startDate); setStartTime(f.startTime); setEndDate(f.endDate); setEndTime(f.endTime); setAllDay(f.allDay);
    setTimeZone(f.timeZone); setShowZonePicker(false); setEndTimeZone(f.endTimeZone ?? null); setShowEndZonePicker(false);
    setRemovedAttachments(f.removedAttachments); setPendingAttachments(f.pendingAttachments);
    setCalendarId(f.calendarId); restoreRecurrence({ recurrence: f.recurrence, customRule: f.customRule, editing: editingRule });
    setUseDefaultAlerts(f.useDefaultAlerts); setAlertRows(f.alertRows); setPreservedAlerts(f.preservedAlerts); setRefreshDefaults(false);
    setAttendees(f.attendees); setSendInvitations(f.sendInvitations); setGuestText(f.guestText);
    setFreeBusyStatus(f.freeBusyStatus); setPrivacy(f.privacy); setStatus(f.status); setColor(f.color); showAsPickedRef.current = showAsPicked;
    setKeywordsStr(f.keywordsStr); setCategoryDraft(f.categoryDraft);
  }, [
    restoreRecurrence, setAlertRows, setAllDay, setAttendees, setCalendarId, setCategoryDraft, setColor,
    setDescription, setEndDate, setEndTime, setFreeBusyStatus, setGuestText, setKeywordsStr, setLocation,
    setPendingAttachments, setPreservedAlerts, setPrivacy, setRefreshDefaults,
    setRemovedAttachments, setSendInvitations, setShowZonePicker, setEndTimeZone, setShowEndZonePicker,
    setStartDate, setStartTime, setStatus, setTimeZone, setTitle, setUseDefaultAlerts,
    setVirtualLocation, showAsPickedRef,
  ]);

  // Opened again by Undo: over the fields it starts with, so they still say what is changed.
  const restoreRef = useRef(restore);
  useLayoutEffect(() => {
    const held = restoreRef.current;
    if (!held) return;
    fillForm(held.fields, held.editingRule, held.showAsPicked);
    setScope(held.scope);
  }, [fillForm]);

  // Leaving the form of an existing event goes back to where the user came
  // from: its summary when that was open, else the grid. The form opened
  // straight from the event's card or menu (Edit, E) has no summary behind
  // it; showing one then put the event in the panel and the card at once
  // (pim-p3-8).
  const backToView = useCallback(() => {
    if (startInEditMode) { onClose(); return; }
    if (isDirty) onDiscard?.();
    fillForm(initialForm);
    setScope("this");
    setMode("view");
  }, [startInEditMode, onClose, isDirty, onDiscard, fillForm, initialForm, setMode]);

  /** Closes a form whose changes are saved, or that has none to save. */
  const closeSaved = useCallback(() => {
    onDraftChange?.(null);
    onClose();
  }, [onDraftChange, onClose]);

  const hasOtherChanges = changed.some((key) => key !== "calendarId")
    || pendingAttachments.length > 0
    || removedAttachments.length > 0;

  return { initialForm, series, backToView, closeSaved, hasOtherChanges };
}

export function useEventKeyboard(
  { event, calendars, onDuplicate, onRsvp, onClose, currentUserEmails, isMobile, expanded,
    onToggleExpand, question }: ReturnType<typeof editorProps>,
  { isEdit, mode }: ReturnType<typeof useEventDisplay>,
  { canEditBody, canRsvp, userParticipantId }: ReturnType<typeof useEventPermissions>,
  { backToView, series: { seen } }: ReturnType<typeof useEventDiscard>,
  handleSave: () => Promise<void>,
  blockDismissal = false,
) {
  // The user's own answer, and the owner's in a calendar shared with them
  // (lib/calendar-delegate.ts).
  const eventCalendar = useMemo(
    () => (event ? calendars.find((c) => event.calendarIds?.[c.id]) ?? null : null),
    [event, calendars],
  );
  const answerView = useAnswerView(event ?? null, eventCalendar, currentUserEmails, canRsvp && !!userParticipantId);
  const handleAnswer = useCallback((target: AnswerTarget, status: CalendarParticipant['participationStatus']) => {
    if (!onRsvp) return;
    // false: it asks here first which occurrences the answer is for.
    if (onRsvp(target.eventId, target.participantId, status, target.sentBy) === false) return;
    onClose();
  }, [onRsvp, onClose]);

  const handleDuplicate = useCallback(() => {
    if (!event || !onDuplicate) return;
    onDuplicate(event);
  }, [event, onDuplicate]);

  const titleRef = useRef<HTMLInputElement>(null);
  const primaryRef = useRef<HTMLButtonElement>(null);
  const initialFocusTarget = useCallback(
    (): HTMLElement | null => (mode === "edit" ? titleRef.current : primaryRef.current),
    [mode],
  );
  // Full screen on the phone, or expanded on a wide screen: a modal that
  // holds the focus.
  const isModal = !!isMobile || expanded;
  const modalRef = useFocusTrap({ isActive: isModal, initialFocus: initialFocusTarget });

  // Beside the grid on wide screens: the focus moves in on open and with
  // each switch between summary and form, and goes back on close.
  useEffect(() => {
    if (isMobile) return;
    initialFocusTarget()?.focus();
  }, [isMobile, initialFocusTarget]);
  useEffect(() => {
    if (isMobile) return;
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    return () => {
      const active = document.activeElement;
      if (opener?.isConnected && (!active || active === document.body)) opener.focus();
    };
  }, [isMobile]);

  const saveRef = useRef(handleSave);
  useLayoutEffect(() => {
    saveRef.current = handleSave;
  });
  const ownsKeyboard = useOwnsKeyboard();
  useEffect(() => {
    if (!ownsKeyboard) return;
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        if (blockDismissal) return;
        // Expanded first goes back to the sheet, as the composer's full screen does.
        if (expanded && onToggleExpand) {
          onToggleExpand();
          return;
        }
        if (mode === "edit" && isEdit) {
          backToView();
        } else {
          onClose();
        }
      }
      if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
        if (blockDismissal) return;
        e.preventDefault();
        // A time field hands on its typed time on this Enter, and React
        // renders it in a microtask queued before this one: save after that,
        // not with the time from before it.
        if (!canEditBody || mode !== "edit" || question) return;
        seen.press();
        queueMicrotask(() => { if (seen.counts()) void saveRef.current(); });
      }
    };
    window.addEventListener("keydown", handleKey);
    return () => window.removeEventListener("keydown", handleKey);
  }, [ownsKeyboard, blockDismissal, onClose, backToView, canEditBody, mode, isEdit, expanded, onToggleExpand, question, seen]);

  return {
    answerView, handleAnswer, handleDuplicate, titleRef, primaryRef, isModal, modalRef,
  };
}
