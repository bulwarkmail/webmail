"use client";

import { useState, useEffect, useLayoutEffect, useCallback, useRef, useMemo } from "react";
import { useOwnsKeyboard } from "@/hooks/use-pane-context";
import type { CalendarParticipant } from "@/lib/jmap/types";
import { useAnswerView } from "./answer-bars";
import type { AnswerTarget } from "@/lib/calendar-delegate";
import { useFocusTrap } from "@/hooks/use-focus-trap";
import { useEditorDiscard } from "@/components/calendar/use-editor-discard";
import type { useRecurrenceField } from "@/components/calendar/recurrence-field";
import type { editorProps, useEventDisplay } from "@/components/calendar/event-modal";
import type { useEventPermissions, useEventGuests, useEventFiles } from "@/components/calendar/use-event-guests";
import type { useEventFields, useEventCalendar, useEventAlerts } from "@/components/calendar/use-event-fields";

export function useEventDiscard(
  { startInEditMode, onClose, onDirtyChange }: ReturnType<typeof editorProps>,
  { mode, setMode }: ReturnType<typeof useEventDisplay>,
  { title, setTitle, description, setDescription, location, setLocation, virtualLocation,
    setVirtualLocation, timeZone, setTimeZone, setShowZonePicker, startDate, setStartDate,
    startTime, setStartTime, endDate, setEndDate, endTime, setEndTime, allDay, setAllDay,
    freeBusyStatus, setFreeBusyStatus, showAsPickedRef, privacy, setPrivacy, status,
    setStatus, color, setColor, keywordsStr, setKeywordsStr, categoryDraft, setCategoryDraft }: ReturnType<typeof useEventFields>,
  { calendarId, setCalendarId }: ReturnType<typeof useEventCalendar>,
  { recurrence, setRecurrence, customRule, setCustomRule, setShowRecurrenceEditor }: ReturnType<typeof useRecurrenceField>,
  { useDefaultAlerts, setUseDefaultAlerts, preservedAlerts, setPreservedAlerts, alertRows,
    setAlertRows, setRefreshDefaults }: ReturnType<typeof useEventAlerts>,
  { attendees, setAttendees, sendInvitations, setSendInvitations }: ReturnType<typeof useEventGuests>,
  { removedAttachments, setRemovedAttachments, pendingAttachments, setPendingAttachments }: ReturnType<typeof useEventFiles>,
) {
  // What the form holds against what it opened with: a form with changes
  // asks before X, Cancel or Escape drop them (R5).
  const formState = useMemo(() => ({
    title, description, location, virtualLocation, startDate, startTime, endDate, endTime, allDay, timeZone,
    calendarId, recurrence, customRule, useDefaultAlerts, alertRows, preservedAlerts, attendees, sendInvitations,
    freeBusyStatus, privacy, status, color, keywordsStr, categoryDraft, removedAttachments, pendingAttachments: pendingAttachments.map((p) => p.id),
  }), [title, description, location, virtualLocation, startDate, startTime, endDate, endTime, allDay, timeZone,
    calendarId, recurrence, customRule, useDefaultAlerts, alertRows, preservedAlerts, attendees, sendInvitations,
    freeBusyStatus, privacy, status, color, keywordsStr, categoryDraft, removedAttachments, pendingAttachments]);
  const [initialForm] = useState(formState);
  const isDirty = mode === "edit" && JSON.stringify(formState) !== JSON.stringify(initialForm);
  const { askingRef, requestClose, whenDiscarded, discardDialogProps } = useEditorDiscard(isDirty, onClose, onDirtyChange);

  const resetForm = useCallback(() => {
    const f = initialForm;
    setTitle(f.title); setDescription(f.description); setLocation(f.location); setVirtualLocation(f.virtualLocation);
    setStartDate(f.startDate); setStartTime(f.startTime); setEndDate(f.endDate); setEndTime(f.endTime); setAllDay(f.allDay);
    setTimeZone(f.timeZone); setShowZonePicker(false);
    setRemovedAttachments(f.removedAttachments); setPendingAttachments([]);
    setCalendarId(f.calendarId); setRecurrence(f.recurrence); setCustomRule(f.customRule); setShowRecurrenceEditor(false);
    setUseDefaultAlerts(f.useDefaultAlerts); setAlertRows(f.alertRows); setPreservedAlerts(f.preservedAlerts); setRefreshDefaults(false);
    setAttendees(f.attendees); setSendInvitations(f.sendInvitations);
    setFreeBusyStatus(f.freeBusyStatus); setPrivacy(f.privacy); setStatus(f.status); setColor(f.color); showAsPickedRef.current = false;
    setKeywordsStr(f.keywordsStr); setCategoryDraft("");
  }, [
    initialForm, setAlertRows, setAllDay, setAttendees, setCalendarId, setCategoryDraft, setColor, setCustomRule,
    setDescription, setEndDate, setEndTime, setFreeBusyStatus, setKeywordsStr, setLocation,
    setPendingAttachments, setPreservedAlerts, setPrivacy, setRecurrence, setRefreshDefaults,
    setRemovedAttachments, setSendInvitations, setShowRecurrenceEditor, setShowZonePicker,
    setStartDate, setStartTime, setStatus, setTimeZone, setTitle, setUseDefaultAlerts,
    setVirtualLocation, showAsPickedRef,
  ]);

  // Leaving the form of an existing event goes back to where the user came
  // from: its summary when that was open, else the grid. The form opened
  // straight from the event's card or menu (Edit, E) has no summary behind
  // it; showing one then put the event in the panel and the card at once
  // (pim-p3-8).
  const backToView = useCallback(
    () => (startInEditMode ? requestClose() : whenDiscarded(() => { resetForm(); setMode("view"); })),
    [startInEditMode, requestClose, whenDiscarded, resetForm, setMode],
  );

  return {
    initialForm, discardDialogProps, askingRef, requestClose, backToView,
  };
}

export function useEventKeyboard(
  { event, calendars, onDuplicate, onRsvp, onClose, currentUserEmails, isMobile, expanded,
    onToggleExpand }: ReturnType<typeof editorProps>,
  { isEdit, mode }: ReturnType<typeof useEventDisplay>,
  { canEditBody, canRsvp, userParticipantId }: ReturnType<typeof useEventPermissions>,
  { askingRef, requestClose, backToView }: ReturnType<typeof useEventDiscard>,
  handleSave: () => Promise<void>,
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
    onRsvp(target.eventId, target.participantId, status, target.sentBy);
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
        if (askingRef.current) return;
        // Expanded first goes back to the sheet, as the composer's full screen does.
        if (expanded && onToggleExpand) {
          onToggleExpand();
          return;
        }
        if (mode === "edit" && isEdit) {
          backToView();
        } else {
          requestClose();
        }
      }
      if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
        e.preventDefault();
        // A time field hands on its typed time on this Enter, and React
        // renders it in a microtask queued before this one: save after that,
        // not with the time from before it.
        if (canEditBody && mode === "edit") queueMicrotask(() => void saveRef.current());
      }
    };
    window.addEventListener("keydown", handleKey);
    return () => window.removeEventListener("keydown", handleKey);
  }, [ownsKeyboard, requestClose, backToView, canEditBody, mode, isEdit, expanded, onToggleExpand, askingRef]);

  return {
    answerView, handleAnswer, handleDuplicate, titleRef, primaryRef, isModal, modalRef,
  };
}
