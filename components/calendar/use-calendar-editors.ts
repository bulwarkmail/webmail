"use client";

import { useState, useEffect, useLayoutEffect, useCallback, useRef, useMemo } from "react";
import { useTranslations } from "next-intl";
import type { PendingEventPreview } from "@/components/calendar/event-modal";
import type { EventEditorState } from "@/lib/recurrence-series-changes";
import { getClientByLocalAccountId } from "@/stores/client-registry";
import { displayNow } from "@/lib/timezone";
import type { QuickCreateDraft } from "@/components/calendar/quick-create-popover";
import type { CalendarEvent, CalendarParticipant, CalendarTask } from "@/lib/jmap/types";
import { useConfirmDialog } from "@/hooks/use-confirm-dialog";
import { usePromiseDialog } from "@/hooks/use-promise-dialog";
import type { ParsedWebcal } from "@/lib/protocol-handlers/webcal";
import { useCloseOnBack } from "@/hooks/use-close-on-back";
import { isAppLockedNow } from "@/lib/app-lock/state";
import { getDesktopBridge } from "@/lib/desktop/bridge";
import { useAuthStore } from "@/stores/auth-store";
import { toast } from "@/stores/toast-store";
import type { PendingTaskScopeAction } from "@/lib/calendar-task-scope";
import { syncOpenEditTask } from "@/lib/calendar-tasks";
import type { useCalendarShell } from "@/components/calendar/use-calendar-shell";
import type { useCalendarData } from "@/components/calendar/use-calendar-data";
import type { useCalendarDetails } from "@/components/calendar/use-calendar-details";
import type { useCalendarEventActions } from "@/components/calendar/use-calendar-event-actions";
import type { useCalendarLinks } from "@/components/calendar/use-calendar-links";
import { isOpenedOnGone, returnToCalendar, useCalendarOnScreen, useCalendarReturnStore, type CalendarReturn } from "@/components/calendar/calendar-return";
import type { EventFormDraft } from "@/components/calendar/use-event-changes";
import type { TaskFormDraft } from "@/components/calendar/task-modal";
import type { MoveQuestionRequest } from "@/components/calendar/move-question";

// A change of one occurrence that waits for the scope: a drag, a due date from a
// task's menu, an answer. `inEditor`: the open event view asks in its button row.
type PendingScopeAction =
  | { type: "edit"; event: CalendarEvent; updates: Partial<CalendarEvent>; editor?: EventEditorState; sendScheduling?: boolean; note?: string }
  | { type: "rsvp"; event: CalendarEvent; participantId: string; status: CalendarParticipant["participationStatus"]; sentBy?: string; inEditor?: boolean }
  | Extract<PendingTaskScopeAction, { type: "edit_task" }>;

/** An event or task to be deleted, and the place that asks: its card, its editor, its row in the list, or a dialog where none of them is on screen. */
type DeleteAsk =
  | { item: "event"; event: CalendarEvent; sendScheduling?: boolean; at: "card" | "editor" | "dialog" }
  | { item: "task"; task: CalendarTask; at: "editor" | "row" };

/** An editor opened again with what it held: a new `nonce` mounts it afresh. */
interface RestoredForm {
  nonce: number;
  event?: EventFormDraft;
  task?: TaskFormDraft;
}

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
  const [defaultTaskTitle, setDefaultTaskTitle] = useState<string | undefined>();
  useEffect(() => {
    if (!showTaskModal) {
      setDefaultTaskDueDate(undefined);
      setDefaultTaskTitle(undefined);
    }
  }, [showTaskModal]);
  const [editTaskRevision, setEditTaskRevision] = useState(0);
  const [editTaskAutoFocus, setEditTaskAutoFocus] = useState(true);
  const [newTaskParent, setNewTaskParent] = useState<CalendarTask | null>(null);
  const [mobileReturnToMonth, setMobileReturnToMonth] = useState(false);
  // What the open event or task editor holds while it has unsaved changes.
  const eventDraftRef = useRef<EventFormDraft | null>(null);
  const taskDraftRef = useRef<TaskFormDraft | null>(null);
  const eventSavingRef = useRef(false);
  const [eventSaving, setEventSavingState] = useState(false);
  const setEventSaving = useCallback((saving: boolean) => {
    eventSavingRef.current = saving;
    setEventSavingState(saving);
  }, []);
  const [editorDirty, setEditorDirty] = useState(false);
  const keepEventDraft = useCallback((draft: EventFormDraft | null) => {
    eventDraftRef.current = draft;
    setEditorDirty(!!draft || !!taskDraftRef.current);
  }, []);
  const keepTaskDraft = useCallback((draft: TaskFormDraft | null) => {
    taskDraftRef.current = draft;
    setEditorDirty(!!draft || !!eventDraftRef.current);
  }, []);
  const [restored, setRestored] = useState<RestoredForm | null>(null);
  const [deleteAsk, setDeleteAsk] = useState<DeleteAsk | null>(null);
  const moveQuestion = usePromiseDialog<MoveQuestionRequest, boolean>(false);
  // Closed editors ask nothing and have nothing to put back.
  useEffect(() => {
    if (showEventModal || showTaskModal) return;
    setRestored(null);
    setDeleteAsk((ask) => (ask?.at === "editor" ? null : ask));
  }, [showEventModal, showTaskModal]);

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
  // while the open editor has no unsaved changes and no scope question is pending.
  useEffect(() => {
    if (!showTaskModal || !editTask || taskDraftRef.current || pendingScopeAction) return;
    const synced = syncOpenEditTask(editTask, taskStore.tasks);
    if (!synced) {
      setShowTaskModal(false);
      setEditTask(null);
      return;
    }
    if (synced !== editTask) {
      setRestored(null);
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
    setEditTask, defaultTaskDueDate, setDefaultTaskDueDate, defaultTaskTitle, setDefaultTaskTitle, editTaskRevision, editTaskAutoFocus, setEditTaskAutoFocus, newTaskParent, setNewTaskParent, mobileReturnToMonth, setMobileReturnToMonth,
    eventDraftRef, taskDraftRef, keepEventDraft, keepTaskDraft, eventSavingRef, eventSaving, setEventSaving, editorDirty, restored, setRestored,
    deleteAsk, setDeleteAsk, moveQuestion,
  };
}

export function useCalendarOpenEditors(
  { t, tasksSurface, activeAccountId }: ReturnType<typeof useCalendarShell>,
  { selectedDate, setSelectedDate }: ReturnType<typeof useCalendarData>,
  editors: ReturnType<typeof useCalendarEditors>,
) {
  const { setShowEventModal, setDefaultCalendarIdForCreate, setEditEvent,
    setDefaultModalDate, setDefaultModalEndDate, setDefaultModalAllDay, setPendingPreview,
    setQuickDraft, setDefaultModalTitle, setModalStartsInEdit, setCopySource,
    setShowTaskModal, setEditTask, setDefaultTaskDueDate, setDefaultTaskTitle, setEditTaskAutoFocus, setNewTaskParent,
    eventDraftRef, taskDraftRef, eventSavingRef, setRestored, setDeleteAsk } = editors;

  // Read as an editor closes, which can be while the page itself goes away.
  const latest = useRef({ editors, login: activeAccountId });
  useLayoutEffect(() => {
    latest.current = { editors, login: activeAccountId };
  });
  // An open editor with unsaved changes is about to close: says so, with an Undo that
  // opens it again as it was. True when there was something to keep. `login`: whose
  // event it is, when that isn't the active one any more.
  const discardEditors = useCallback((login?: string | null): boolean => {
    setRestored(null);
    const eventForm = eventDraftRef.current;
    const taskForm = taskDraftRef.current;
    if (!eventForm && !taskForm) return false;
    eventDraftRef.current = null;
    taskDraftRef.current = null;
    // Signed out: nobody is left to go back to it.
    if (!useAuthStore.getState().isAuthenticated) return true;
    const e = latest.current.editors;
    const kept: CalendarReturn = {
      surface: tasksSurface ? "tasks" : "calendar",
      login: login ?? latest.current.login,
      action: eventForm
        ? {
            kind: "event", event: e.editEvent, copyOf: e.copySource, date: e.defaultModalDate, endDate: e.defaultModalEndDate,
            allDay: e.defaultModalAllDay, title: e.defaultModalTitle, calendarId: e.defaultCalendarIdForCreate,
            startInEdit: e.modalStartsInEdit, form: eventForm,
          }
        : { kind: "task", task: e.editTask, parent: e.newTaskParent, dueDate: e.defaultTaskDueDate, form: taskForm! },
    };
    const offerUndo = () => {
      toast.success(t("discard.done"), {
        group: "calendar-discarded",
        // Its login couldn't be reached just now: the input isn't given up for that.
        action: { label: t("notifications.undo"), onClick: () => returnToCalendar(kept, offerUndo) },
      });
    };
    offerUndo();
    return true;
  }, [t, tasksSurface, eventDraftRef, taskDraftRef, setRestored]);

  // Closes an editor in the way, then runs `then`. The Undo of one closed before stays:
  // opening the form again by hand is what people do after closing it by mistake.
  const whenEditorsDiscarded = useCallback((then: () => void) => {
    if (eventSavingRef.current) return;
    discardEditors();
    setDeleteAsk(null);
    then();
  }, [discardEditors, eventSavingRef, setDeleteAsk]);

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

  const openCreateTaskModal = useCallback((dueDate?: Date, title?: string) => whenEditorsDiscarded(() => {
    closeEventPanelForTask();
    setEditTask(null);
    setDefaultTaskDueDate(dueDate);
    setDefaultTaskTitle(title);
    setEditTaskAutoFocus(true);
    setNewTaskParent(null);
    setShowTaskModal(true);
  }), [closeEventPanelForTask, whenEditorsDiscarded, setEditTask, setDefaultTaskDueDate, setDefaultTaskTitle, setEditTaskAutoFocus, setNewTaskParent, setShowTaskModal]);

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
    discardEditors, whenEditorsDiscarded, openCreateModal, openEditModal, openCreateTaskModal, openCreateSubtaskModal,
    openEditTaskModal,
  };
}

/** Tells one time an editor is put back from the next. */
let restores = 0;

export function useCalendarDismissal(
  { isMobile, isEmbedded, proInterfaceActive, activeAccountId, inlineApp, tasksSurface }: ReturnType<typeof useCalendarShell>,
  { showEventModal, setShowEventModal, setDefaultCalendarIdForCreate, editEvent,
    setEditEvent, setDefaultModalAllDay, setPendingScopeAction, detailEvent,
    setPendingPreview, setQuickDraft, setCopySource, showTaskModal, setShowTaskModal,
    setEditTask, eventDraftRef, taskDraftRef, eventSavingRef, eventSaving, editorDirty, setRestored, setDeleteAsk, moveQuestion }: ReturnType<typeof useCalendarEditors>,
  { discardEditors, whenEditorsDiscarded, openEditModal }: ReturnType<typeof useCalendarOpenEditors>,
  { closeDetail }: ReturnType<typeof useCalendarDetails>,
  { isFocusedProTab, inFront }: ReturnType<typeof useCalendarLinks>,
) {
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
  // The editors, the event's card and the questions hold the ids of the
  // login they were opened under (the event, its calendar, the task), and the
  // same ids name other events and tasks in every other login. When the
  // active login changes they close, as the contact editor does, instead of
  // saving through the new one. Undo goes back to that login first.
  const editorsLoginRef = useRef(activeAccountId);
  const closeMoveQuestion = moveQuestion.close;
  useEffect(() => {
    const before = editorsLoginRef.current;
    editorsLoginRef.current = activeAccountId;
    if (!before || before === activeAccountId) return;
    discardEditors(before);
    closeEditors();
    setCopySource(null);
    setQuickDraft(null);
    setPendingScopeAction(null);
    setDeleteAsk(null);
    closeMoveQuestion();
    closeDetail();
  }, [
    activeAccountId, closeEditors, closeDetail, discardEditors, setCopySource, setQuickDraft,
    setPendingScopeAction, setDeleteAsk, closeMoveQuestion,
  ]);

  // Browser Back closes the event or task editor instead of leaving the calendar (R5).
  const editorsInView = (showEventModal || showTaskModal) && (isEmbedded ? isFocusedProTab : !proInterfaceActive);
  useCloseOnBack({
    active: editorsInView,
    onBack: () => {
      if (eventSavingRef.current) return;
      whenEditorsDiscarded(closeEditors);
    },
  });

  // Another page, or a sidebar app shown in place of the calendar, takes the editor off
  // the screen. In a layout effect: the editor's own clean-up, which comes after, forgets
  // what it held.
  const discardRef = useRef(discardEditors);
  useLayoutEffect(() => {
    discardRef.current = discardEditors;
  });
  useLayoutEffect(() => () => { discardRef.current(); }, []);
  const covered = !!inlineApp;
  useLayoutEffect(() => {
    if (!covered) return;
    discardRef.current();
    closeEditors();
  }, [covered, closeEditors]);
  // The phone's editor is drawn in another place than the panel beside the grid: what is
  // typed goes along when the window or the pane gets narrower or wider.
  const laidOutMobile = useRef(isMobile);
  useLayoutEffect(() => {
    if (laidOutMobile.current === isMobile) return;
    laidOutMobile.current = isMobile;
    const event = eventDraftRef.current ?? undefined;
    const task = taskDraftRef.current ?? undefined;
    if (event || task) setRestored({ nonce: ++restores, event, task });
  }, [isMobile, eventDraftRef, taskDraftRef, setRestored]);
  // A reload, or a page outside the app, can't be undone: the browser asks.
  useEffect(() => {
    if (!editorDirty && !eventSaving) return;
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      // The app lock asks nobody: the page is going to the lock screen. Nor does the
      // desktop app, where a stopped unload is a window that doesn't close.
      if (!isAppLockedNow() && !getDesktopBridge()?.lifecycle) e.preventDefault();
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [editorDirty, eventSaving]);
  useCalendarOnScreen(tasksSurface ? "tasks" : "calendar", inFront);

  // Closing the event panel or editor goes back to the grid with the event
  // focused, when the focus would otherwise fall to the page: the card's
  // Edit button it came from is gone (pim-p3-8).
  const closeEventEditor = useCallback(() => {
    if (eventSavingRef.current) return;
    const closedId = editEvent?.id ?? null;
    discardEditors();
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
    editEvent, eventSavingRef, discardEditors, setCopySource, setDefaultCalendarIdForCreate, setDefaultModalAllDay,
    setEditEvent, setPendingPreview, setShowEventModal,
  ]);

  const handleEditFromDetail = useCallback(() => {
    if (detailEvent) {
      const ev = detailEvent;
      closeDetail();
      // The pencil on the event card goes straight to the form.
      openEditModal(ev, true);
    }
  }, [detailEvent, closeDetail, openEditModal]);

  const closeTaskEditor = useCallback(() => {
    discardEditors();
    setShowTaskModal(false);
    setEditTask(null);
  }, [discardEditors, setShowTaskModal, setEditTask]);

  return { closeEventEditor, closeTaskEditor, handleEditFromDetail };
}

/** Takes up what a toast's button left for the calendar: an editor to open again, an event to delete. */
export function useCalendarReturn(
  { tasksSurface, isEmbedded, proInterfaceActive, client, activeAccountId, closeInlineApp }: ReturnType<typeof useCalendarShell>,
  { calendars, supportsCalendar }: ReturnType<typeof useCalendarData>,
  { setShowEventModal, setEditEvent, setCopySource, setDefaultModalDate, setDefaultModalEndDate, setDefaultModalAllDay,
    setDefaultModalTitle, setDefaultCalendarIdForCreate, setModalStartsInEdit, setQuickDraft, setShowTaskModal, setEditTask,
    setNewTaskParent, setDefaultTaskDueDate, setEditTaskAutoFocus, setRestored }: ReturnType<typeof useCalendarEditors>,
  { whenEditorsDiscarded }: ReturnType<typeof useCalendarOpenEditors>,
  { closeDetail }: ReturnType<typeof useCalendarDetails>,
  { requestDelete }: ReturnType<typeof useCalendarEventActions>,
) {
  const waiting = useCalendarReturnStore((s) => s.waiting);
  const ready = !!client && supportsCalendar && calendars.length > 0 && (isEmbedded || !proInterfaceActive);
  const mountedRef = useRef(false);
  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);
  /** Opens a discarded form again. `gone`: what it was opened on is deleted, so it comes back as a new one. */
  const reopen = (action: Exclude<CalendarReturn["action"], { kind: "delete" }>, gone: boolean) => {
    whenEditorsDiscarded(() => {
      setQuickDraft(null);
      closeDetail();
      if (action.kind === "event") {
        setShowTaskModal(false);
        setEditTask(null);
        setEditEvent(gone ? null : action.event);
        setCopySource(gone ? action.event : action.copyOf);
        setDefaultModalDate(action.date);
        setDefaultModalEndDate(action.endDate);
        setDefaultModalAllDay(action.allDay);
        setDefaultModalTitle(action.title);
        setDefaultCalendarIdForCreate(action.calendarId);
        setModalStartsInEdit(action.startInEdit);
        setRestored({ nonce: ++restores, event: action.form });
        setShowEventModal(true);
      } else {
        setShowEventModal(false);
        setEditEvent(null);
        setEditTask(gone ? null : action.task);
        setNewTaskParent(action.parent);
        setDefaultTaskDueDate(action.dueDate);
        setEditTaskAutoFocus(true);
        setRestored({ nonce: ++restores, task: action.form });
        setShowTaskModal(true);
      }
    });
  };
  const reopenRef = useRef(reopen);
  useLayoutEffect(() => {
    reopenRef.current = reopen;
  });
  useEffect(() => {
    if (!waiting || !ready || !client || waiting.surface !== (tasksSurface ? "tasks" : "calendar")) return;
    if (waiting.login && waiting.login !== activeAccountId) return;
    useCalendarReturnStore.setState({ waiting: null });
    const { action } = waiting;
    closeInlineApp();
    if (action.kind === "delete") {
      requestDelete(action.event);
      return;
    }
    if (!(action.kind === "event" ? action.event : action.task)) {
      reopenRef.current(action, false);
      return;
    }
    void isOpenedOnGone(client, action).then((gone) => {
      // The page or the login changed while the server was asked: the next one takes it up.
      if (mountedRef.current && useAuthStore.getState().activeAccountId === activeAccountId) reopenRef.current(action, gone);
      else useCalendarReturnStore.setState({ waiting });
    });
  }, [waiting, ready, client, tasksSurface, activeAccountId, closeInlineApp, requestDelete]);
}
