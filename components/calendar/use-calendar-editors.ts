"use client";

import { useState, useEffect, useCallback, useRef, useMemo } from "react";
import { useTranslations } from "next-intl";
import type { PendingEventPreview } from "@/components/calendar/event-modal";
import type { EventEditorState } from "@/lib/recurrence-series-changes";
import { getClientByLocalAccountId } from "@/stores/client-registry";
import { displayNow } from "@/lib/timezone";
import type { QuickCreateDraft } from "@/components/calendar/quick-create-popover";
import type { CalendarEvent, CalendarParticipant, CalendarTask } from "@/lib/jmap/types";
import { useConfirmDialog } from "@/hooks/use-confirm-dialog";
import type { ParsedWebcal } from "@/lib/protocol-handlers/webcal";
import { useCloseOnBack } from "@/hooks/use-close-on-back";
import { useLeaveGuard } from "@/lib/leave-guard";
import type { PendingTaskScopeAction } from "@/lib/calendar-task-scope";
import { syncOpenEditTask } from "@/lib/calendar-tasks";
import type { useCalendarShell } from "@/components/calendar/use-calendar-shell";
import type { useCalendarData } from "@/components/calendar/use-calendar-data";
import type { useCalendarDetails } from "@/components/calendar/use-calendar-details";
import type { useCalendarLinks } from "@/components/calendar/use-calendar-links";

// `fromEditor`: asked on the way out of the event or task editor, which stays
// open until a scope is picked, so Cancel goes back to it with the changes.
type PendingScopeAction =
  | { type: "edit"; event: CalendarEvent; updates: Partial<CalendarEvent>; editor?: EventEditorState; sendScheduling?: boolean; fromEditor?: boolean; note?: string }
  | { type: "delete"; event: CalendarEvent; sendScheduling?: boolean; fromEditor?: boolean }
  | { type: "rsvp"; event: CalendarEvent; participantId: string; status: CalendarParticipant["participationStatus"]; sentBy?: string }
  | PendingTaskScopeAction;

/** How long a just-created event stays marked. */
const JUST_SAVED_MARK_MS = 3000;

export function useCalendarEditors(
  { client }: ReturnType<typeof useCalendarShell>,
  { events, taskStore }: ReturnType<typeof useCalendarData>,
) {
  const [showEventModal, setShowEventModal] = useState(false);
  // The desktop editor as a large dialog (#1757). Like the composer's full
  // screen it isn't remembered: each editor opens as the sheet.
  const [eventEditorExpanded, setEventEditorExpanded] = useState(false);
  const toggleEventEditorExpanded = useCallback(() => setEventEditorExpanded((v) => !v), []);
  useEffect(() => {
    if (!showEventModal) setEventEditorExpanded(false);
  }, [showEventModal]);
  const [showImportModal, setShowImportModal] = useState(false);
  // Event search (CAL-16): the query in the toolbar box; on phones the box
  // opens as a row of its own.
  const [searchQuery, setSearchQuery] = useState("");
  const [mobileSearchOpen, setMobileSearchOpen] = useState(false);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const [showSubscriptionModal, setShowSubscriptionModal] = useState(false);
  const [pendingSubscription, setPendingSubscription] = useState<{ url: string; name: string } | null>(null);
  const [pendingWebcalAccountChoice, setPendingWebcalAccountChoice] = useState<ParsedWebcal | null>(null);
  const [isProtocolAccountSwitching, setIsProtocolAccountSwitching] = useState(false);
  const [editingSubscription, setEditingSubscription] = useState<string | null>(null);
  const [sharingCalendarId, setSharingCalendarId] = useState<string | null>(null);
  const [defaultCalendarIdForCreate, setDefaultCalendarIdForCreate] = useState<string | undefined>(undefined);
  const [showCreateCalendar, setShowCreateCalendar] = useState(false);
  const { dialogProps: confirmDialogProps, confirm: confirmAction } = useConfirmDialog();
  const tMgmt = useTranslations("calendar.management");
  const [editEvent, setEditEvent] = useState<CalendarEvent | null>(null);
  // The attendee limit of the account the edited (or a new) event is in, for
  // the editor's warning.
  const maxParticipants = useMemo(() => {
    const accountClient = (editEvent?.localAccountId && getClientByLocalAccountId(editEvent.localAccountId)) || client;
    return accountClient?.getMaxParticipantsPerEvent?.(editEvent?.accountId) ?? null;
  }, [client, editEvent]);
  const [defaultModalDate, setDefaultModalDate] = useState<Date | undefined>();
  const [defaultModalEndDate, setDefaultModalEndDate] = useState<Date | undefined>();
  const [defaultModalAllDay, setDefaultModalAllDay] = useState(false);
  const [miniMonth, setMiniMonth] = useState(() => displayNow());
  const [pendingScopeAction, setPendingScopeAction] = useState<PendingScopeAction | null>(null);
  const [detailEvent, setDetailEvent] = useState<CalendarEvent | null>(null);
  // The event created last keeps the top row of its week in Month, so a full
  // day doesn't hide it, and is marked for a moment so it can be found
  // (pim-p3-3).
  const [justSaved, setJustSaved] = useState<{ id: string; marked: boolean } | null>(null);
  useEffect(() => {
    if (!justSaved?.marked) return;
    const timer = setTimeout(() => setJustSaved((prev) => (prev ? { ...prev, marked: false } : prev)), JUST_SAVED_MARK_MS);
    return () => clearTimeout(timer);
  }, [justSaved]);
  const [detailAnchorRect, setDetailAnchorRect] = useState<DOMRect | null>(null);
  // A clicked event's card stays until closed; a hover preview goes when
  // the pointer leaves. Held in a ref too for the hover timers.
  const [detailPinned, setDetailPinned] = useState(false);
  const detailPinnedRef = useRef(false);
  useEffect(() => { detailPinnedRef.current = detailPinned; }, [detailPinned]);
  const [pendingPreview, setPendingPreview] = useState<PendingEventPreview | null>(null);
  // Quick create (#calendar redesign): an empty slot clicked in the week or
  // day view opens a small editor beside a placeholder block.
  const [quickDraft, setQuickDraft] = useState<QuickCreateDraft | null>(null);
  const [defaultModalTitle, setDefaultModalTitle] = useState<string | undefined>();
  const [modalStartsInEdit, setModalStartsInEdit] = useState(false);
  // Duplicate opens the editor on an unsaved copy of this event (pim-p2-17).
  const [copySource, setCopySource] = useState<CalendarEvent | null>(null);
  useEffect(() => {
    if (!showEventModal) setCopySource(null);
  }, [showEventModal]);
  const [showTaskModal, setShowTaskModal] = useState(false);
  const [editTask, setEditTask] = useState<import("@/lib/jmap/types").CalendarTask | null>(null);
  const [defaultTaskDueDate, setDefaultTaskDueDate] = useState<Date | undefined>();
  useEffect(() => {
    if (!showTaskModal) setDefaultTaskDueDate(undefined);
  }, [showTaskModal]);
  const [editTaskRevision, setEditTaskRevision] = useState(0);
  const [editTaskAutoFocus, setEditTaskAutoFocus] = useState(true);
  const [newTaskParent, setNewTaskParent] = useState<CalendarTask | null>(null);
  const [mobileReturnToMonth, setMobileReturnToMonth] = useState(false);
  // Whether the open event or task editor holds unsaved changes (R5).
  const eventEditorDirtyRef = useRef(false);
  const taskEditorDirtyRef = useRef(false);
  const setEventEditorDirty = useCallback((dirty: boolean) => { eventEditorDirtyRef.current = dirty; }, []);
  const setTaskEditorDirty = useCallback((dirty: boolean) => { taskEditorDirtyRef.current = dirty; }, []);

  // Keep detailEvent in sync with store events (e.g. after update + refetch)
  useEffect(() => {
    if (detailEvent) {
      const updated = events.find(e => e.id === detailEvent.id);
      if (updated && updated !== detailEvent) {
        setDetailEvent(updated);
      }
    }
  }, [events, detailEvent]);

  // Keep editTask in sync with store tasks (e.g. after completing or deleting in the list)
  // while the open editor has no unsaved changes and no scope dialog is pending.
  useEffect(() => {
    if (!showTaskModal || !editTask || taskEditorDirtyRef.current || pendingScopeAction) return;
    const synced = syncOpenEditTask(editTask, taskStore.tasks);
    if (!synced) {
      setShowTaskModal(false);
      setEditTask(null);
      return;
    }
    if (synced !== editTask) {
      setEditTaskAutoFocus(false);
      setEditTaskRevision((r) => r + 1);
      setEditTask(synced);
    }
  }, [taskStore.tasks, showTaskModal, editTask, pendingScopeAction]);

  return {
    showEventModal, setShowEventModal, eventEditorExpanded, toggleEventEditorExpanded, showImportModal,
    setShowImportModal, searchQuery, setSearchQuery, mobileSearchOpen, setMobileSearchOpen,
    searchInputRef, showSubscriptionModal, setShowSubscriptionModal, pendingSubscription,
    setPendingSubscription, pendingWebcalAccountChoice, setPendingWebcalAccountChoice,
    isProtocolAccountSwitching, setIsProtocolAccountSwitching, editingSubscription,
    setEditingSubscription, sharingCalendarId, setSharingCalendarId, defaultCalendarIdForCreate,
    setDefaultCalendarIdForCreate, showCreateCalendar, setShowCreateCalendar, confirmDialogProps,
    confirmAction, tMgmt, editEvent, setEditEvent, maxParticipants, defaultModalDate,
    setDefaultModalDate, defaultModalEndDate, setDefaultModalEndDate, defaultModalAllDay,
    setDefaultModalAllDay, miniMonth, setMiniMonth, pendingScopeAction, setPendingScopeAction,
    detailEvent, setDetailEvent, justSaved, setJustSaved, detailAnchorRect, setDetailAnchorRect,
    detailPinned, setDetailPinned, detailPinnedRef, pendingPreview, setPendingPreview, quickDraft,
    setQuickDraft, defaultModalTitle, setDefaultModalTitle, modalStartsInEdit,
    setModalStartsInEdit, copySource, setCopySource, showTaskModal, setShowTaskModal, editTask,
    setEditTask, defaultTaskDueDate, setDefaultTaskDueDate, editTaskRevision, editTaskAutoFocus, setEditTaskAutoFocus, newTaskParent, setNewTaskParent, mobileReturnToMonth, setMobileReturnToMonth,
    eventEditorDirtyRef, taskEditorDirtyRef, setEventEditorDirty, setTaskEditorDirty,
  };
}

export function useCalendarOpenEditors(
  { t }: ReturnType<typeof useCalendarShell>,
  { selectedDate, setSelectedDate }: ReturnType<typeof useCalendarData>,
  { setShowEventModal, setDefaultCalendarIdForCreate, confirmAction, setEditEvent,
    setDefaultModalDate, setDefaultModalEndDate, setDefaultModalAllDay, setPendingPreview,
    setQuickDraft, setDefaultModalTitle, setModalStartsInEdit, setCopySource,
    setShowTaskModal, setEditTask, setDefaultTaskDueDate, setEditTaskAutoFocus, setNewTaskParent, eventEditorDirtyRef,
    taskEditorDirtyRef }: ReturnType<typeof useCalendarEditors>,
) {
  // Runs `then` at once, or, while an editor holds unsaved changes, after
  // the user agreed to drop them: a click elsewhere in the calendar must
  // not throw away what was typed (R5).
  const discardingRef = useRef(false);
  const whenEditorsDiscarded = useCallback((then: () => void) => {
    const dirty = eventEditorDirtyRef.current || taskEditorDirtyRef.current;
    if (!dirty) { then(); return; }
    if (discardingRef.current) return;
    discardingRef.current = true;
    void confirmAction({
      title: t("discard.title"),
      message: t("discard.message"),
      confirmText: t("discard.confirm"),
      cancelText: t("discard.keep"),
      variant: "destructive",
    }).then((ok) => {
      discardingRef.current = false;
      if (!ok) return;
      eventEditorDirtyRef.current = false;
      taskEditorDirtyRef.current = false;
      then();
    });
  }, [confirmAction, t, eventEditorDirtyRef, taskEditorDirtyRef]);

  const openCreateModal = useCallback((date?: Date, endDate?: Date, allDay?: boolean) => whenEditorsDiscarded(() => {
    setQuickDraft(null);
    setDefaultModalTitle(undefined);
    setEditEvent(null);
    setCopySource(null);
    const d = date || selectedDate;
    setDefaultModalDate(d);
    setDefaultModalEndDate(endDate);
    setDefaultModalAllDay(allDay ?? false);
    setSelectedDate(d);
    setShowTaskModal(false);
    setEditTask(null);
    setShowEventModal(true);
  }), [
    selectedDate, setSelectedDate, whenEditorsDiscarded, setCopySource, setDefaultModalAllDay,
    setDefaultModalDate, setDefaultModalEndDate, setDefaultModalTitle, setEditEvent,
    setEditTask, setQuickDraft, setShowEventModal, setShowTaskModal,
  ]);

  const openEditModal = useCallback((event: CalendarEvent, startInForm = false) => whenEditorsDiscarded(() => {
    setModalStartsInEdit(startInForm);
    setCopySource(null);
    setEditEvent(event);
    setDefaultModalDate(undefined);
    setShowTaskModal(false);
    setEditTask(null);
    setShowEventModal(true);
  }), [
    whenEditorsDiscarded, setCopySource, setDefaultModalDate, setEditEvent, setEditTask,
    setModalStartsInEdit, setShowEventModal, setShowTaskModal,
  ]);

  // The event and task panels share the space beside the grid; now that
  // tasks open from the month, week and day views (#1107), opening one
  // closes the other.
  const closeEventPanelForTask = useCallback(() => {
    setShowEventModal(false);
    setEditEvent(null);
    setPendingPreview(null);
    setDefaultCalendarIdForCreate(undefined);
    setDefaultModalAllDay(false);
  }, [
    setDefaultCalendarIdForCreate, setDefaultModalAllDay, setEditEvent, setPendingPreview,
    setShowEventModal,
  ]);

  const openCreateTaskModal = useCallback((dueDate?: Date) => whenEditorsDiscarded(() => {
    closeEventPanelForTask();
    setEditTask(null);
    setDefaultTaskDueDate(dueDate);
    setEditTaskAutoFocus(true);
    setNewTaskParent(null);
    setShowTaskModal(true);
  }), [closeEventPanelForTask, whenEditorsDiscarded, setEditTask, setDefaultTaskDueDate, setEditTaskAutoFocus, setNewTaskParent, setShowTaskModal]);

  // The list's "Add subtask…" (#1048): a new task under `parent`.
  const openCreateSubtaskModal = useCallback((parent: CalendarTask) => whenEditorsDiscarded(() => {
    closeEventPanelForTask();
    setEditTask(null);
    setDefaultTaskDueDate(undefined);
    setEditTaskAutoFocus(true);
    setNewTaskParent(parent);
    setShowTaskModal(true);
  }), [closeEventPanelForTask, whenEditorsDiscarded, setEditTask, setDefaultTaskDueDate, setEditTaskAutoFocus, setNewTaskParent, setShowTaskModal]);

  const openEditTaskModal = useCallback((task: CalendarTask) => whenEditorsDiscarded(() => {
    closeEventPanelForTask();
    // The occurrence itself: the scope dialog needs its recurrenceId; saving
    // finds the series through seriesId.
    setDefaultTaskDueDate(undefined);
    setEditTaskAutoFocus(true);
    setEditTask(task);
    setShowTaskModal(true);
  }), [closeEventPanelForTask, whenEditorsDiscarded, setEditTask, setDefaultTaskDueDate, setEditTaskAutoFocus, setShowTaskModal]);

  return {
    whenEditorsDiscarded, openCreateModal, openEditModal, openCreateTaskModal, openCreateSubtaskModal,
    openEditTaskModal,
  };
}

export function useCalendarDismissal(
  { t, isEmbedded, proInterfaceActive, activeAccountId }: ReturnType<typeof useCalendarShell>,
  { showEventModal, setShowEventModal, setDefaultCalendarIdForCreate, confirmAction, editEvent,
    setEditEvent, setDefaultModalAllDay, setPendingScopeAction, detailEvent,
    setPendingPreview, setQuickDraft, setCopySource, showTaskModal, setShowTaskModal,
    setEditTask, eventEditorDirtyRef, taskEditorDirtyRef }: ReturnType<typeof useCalendarEditors>,
  { whenEditorsDiscarded, openEditModal }: ReturnType<typeof useCalendarOpenEditors>,
  { closeDetail }: ReturnType<typeof useCalendarDetails>,
  { isFocusedProTab }: ReturnType<typeof useCalendarLinks>,
) {
  // Browser Back closes the event or task editor (asking first when it has
  // unsaved changes) instead of leaving the calendar (R5).
  const closeEditors = useCallback(() => {
    setShowEventModal(false);
    setEditEvent(null);
    setPendingPreview(null);
    setDefaultCalendarIdForCreate(undefined);
    setDefaultModalAllDay(false);
    setShowTaskModal(false);
    setEditTask(null);
  }, [
    setDefaultCalendarIdForCreate, setDefaultModalAllDay, setEditEvent, setEditTask,
    setPendingPreview, setShowEventModal, setShowTaskModal,
  ]);
  // The editors, the event's card and the scope question hold the ids of the
  // login they were opened under (the event, its calendar, the task), and the
  // same ids name other events and tasks in every other login. When the
  // active login changes they close, as the contact editor does, instead of
  // saving through the new one.
  const editorsLoginRef = useRef(activeAccountId);
  useEffect(() => {
    const before = editorsLoginRef.current;
    editorsLoginRef.current = activeAccountId;
    if (!before || before === activeAccountId) return;
    eventEditorDirtyRef.current = false;
    taskEditorDirtyRef.current = false;
    closeEditors();
    setCopySource(null);
    setQuickDraft(null);
    setPendingScopeAction(null);
    closeDetail();
  }, [
    activeAccountId, closeEditors, closeDetail, eventEditorDirtyRef, taskEditorDirtyRef,
    setCopySource, setQuickDraft, setPendingScopeAction,
  ]);
  const editorsInView = (showEventModal || showTaskModal) && (isEmbedded ? isFocusedProTab : !proInterfaceActive);
  useCloseOnBack({
    active: editorsInView,
    shouldHold: () => eventEditorDirtyRef.current || taskEditorDirtyRef.current,
    onBack: () => whenEditorsDiscarded(closeEditors),
  });
  // The rail, the phone tab bar and the Mountain View top bar ask too,
  // before they leave the calendar (R5). Only ask there: leaving unmounts
  // the editor, and clearing it first would let the Back guard above take
  // its history step back over the navigation.
  useLeaveGuard(
    (closingTab) => (editorsInView || !!closingTab) && (eventEditorDirtyRef.current || taskEditorDirtyRef.current),
    () => confirmAction({
      title: t("discard.title"),
      message: t("discard.message"),
      confirmText: t("discard.confirm"),
      cancelText: t("discard.keep"),
      variant: "destructive",
    }),
  );

  // Closing the event panel or editor goes back to the grid with the event
  // focused, when the focus would otherwise fall to the page: the card's
  // Edit button it came from is gone (pim-p3-8).
  const closeEventEditor = useCallback(() => {
    const closedId = editEvent?.id ?? null;
    setShowEventModal(false);
    setEditEvent(null);
    setCopySource(null);
    setPendingPreview(null);
    setDefaultCalendarIdForCreate(undefined);
    setDefaultModalAllDay(false);
    if (!closedId) return;
    requestAnimationFrame(() => {
      const active = document.activeElement;
      if (active && active !== document.body && active.isConnected) return;
      document.querySelector<HTMLElement>(`[data-event-id="${CSS.escape(closedId)}"]`)?.focus();
    });
  }, [
    editEvent, setCopySource, setDefaultCalendarIdForCreate, setDefaultModalAllDay, setEditEvent,
    setPendingPreview, setShowEventModal,
  ]);

  const handleEditFromDetail = useCallback(() => {
    if (detailEvent) {
      const ev = detailEvent;
      closeDetail();
      // The pencil on the event card goes straight to the form.
      openEditModal(ev, true);
    }
  }, [detailEvent, closeDetail, openEditModal]);

  return { closeEventEditor, handleEditFromDetail };
}
