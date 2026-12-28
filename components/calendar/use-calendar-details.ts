"use client";

import { hoverOpens } from "@/lib/open-on-hover";
import { useState, useCallback, useEffect, useLayoutEffect, useRef, useMemo } from "react";
import { useContextMenu } from "@/hooks/use-context-menu";
import { useMenuTarget } from "@/hooks/use-menu-target";
import { canUserRsvp } from "@/lib/calendar-editability";
import type { CalendarEvent, CalendarParticipant } from "@/lib/jmap/types";
import type { AnswerTarget } from "@/lib/calendar-delegate";
import { gridAnswerTargets, useAccountOwners } from "./answer-bars";
import { ownerOfCalendar } from "@/hooks/use-reply-emails";
import { useHoverPreviewGate } from "@/hooks/use-hover-preview-gate";
import { calendarHooks } from "@/lib/plugin-hooks";
import { eventToView } from "@/lib/plugin-projection";
import { useAppSidePanel } from "@/components/plugins/app-side-panel";
import type { useCalendarShell } from "@/components/calendar/use-calendar-shell";
import type { useCalendarData, useCalendarIdentity } from "@/components/calendar/use-calendar-data";
import type { useCalendarViewMode } from "@/components/calendar/use-calendar-view-mode";
import type { useCalendarEditors, useCalendarOpenEditors } from "@/components/calendar/use-calendar-editors";
import type { useCalendarMutations } from "@/components/calendar/use-calendar-save";
import type { useCalendarVisibility } from "@/components/calendar/use-calendar-visibility";

export function useCalendarDetails(
  { isMobile }: ReturnType<typeof useCalendarShell>,
  { calendarHoverPreview, selectedDate }: ReturnType<typeof useCalendarData>,
  { showEventModal, editEvent, detailEvent, setDetailEvent, setDetailAnchorRect, detailPinned,
    setDetailPinned, detailPinnedRef, quickDraft, setQuickDraft, showTaskModal, setDeleteAsk }: ReturnType<typeof useCalendarEditors>,
  { openEditModal }: ReturnType<typeof useCalendarOpenEditors>,
  mode?: Pick<ReturnType<typeof useCalendarViewMode>, "normalizedViewMode">,
) {
  const hoverTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const closeDetail = useCallback(() => {
    if (hoverTimerRef.current) { clearTimeout(hoverTimerRef.current); hoverTimerRef.current = null; }
    detailPinnedRef.current = false;
    setDetailPinned(false);
    setDetailEvent(null);
    setDetailAnchorRect(null);
    // A question the card asked goes with it.
    setDeleteAsk((ask) => (ask?.at === "card" ? null : ask));
  }, [detailPinnedRef, setDetailAnchorRect, setDetailEvent, setDetailPinned, setDeleteAsk]);

  const handleSelectEvent = useCallback((event: CalendarEvent, anchorRect: DOMRect) => {
    // Phones open the full editor; wide screens show the event's card next
    // to it, with edit and delete at the top (as in Google Calendar).
    if (isMobile) {
      closeDetail();
      openEditModal(event);
      return;
    }
    // The panel already shows it: no card on top of it for the same event (pim-p3-8).
    if (showEventModal && editEvent?.id === event.id) {
      closeDetail();
      return;
    }
    if (hoverTimerRef.current) { clearTimeout(hoverTimerRef.current); hoverTimerRef.current = null; }
    setQuickDraft(null);
    setDeleteAsk((ask) => (ask?.at === "card" ? null : ask));
    detailPinnedRef.current = true;
    setDetailPinned(true);
    setDetailEvent(event);
    setDetailAnchorRect(anchorRect);
    // A click opens the event's card; the hover preview does not count as
    // opening it. The editor reports its own opens (event-modal).
    void calendarHooks.onCalendarEventOpen.emit(eventToView(event));
  }, [
    isMobile, closeDetail, openEditModal, showEventModal, editEvent, setQuickDraft, detailPinnedRef,
    setDetailPinned, setDetailEvent, setDetailAnchorRect, setDeleteAsk,
  ]);

  // In a ref, so that the views' click handler stays the same while the card changes.
  const detailEventRef = useRef(detailEvent);
  useLayoutEffect(() => {
    detailEventRef.current = detailEvent;
  });
  /** A click on an event in a view: its card, or away with it when it is open already. */
  const handleClickEvent = useCallback((event: CalendarEvent, anchorRect: DOMRect) => {
    if (detailPinnedRef.current && detailEventRef.current?.id === event.id) closeDetail();
    else handleSelectEvent(event, anchorRect);
  }, [closeDetail, detailPinnedRef, handleSelectEvent]);

  const {
    contextMenu: eventContextMenu,
    openContextMenu: openEventContextMenu,
    openContextMenuFrom: openEventContextMenuFrom,
    closeContextMenu: closeEventContextMenu,
    menuRef: eventContextMenuRef,
  } = useContextMenu<CalendarEvent>();
  // The grid's "?" / "Reply" marker opens the answers alone (pim-9).
  const [answersOnlyMenu, setAnswersOnlyMenu] = useState(false);

  const handleContextMenuEvent = useCallback((e: React.MouseEvent, event: CalendarEvent) => {
    closeDetail();
    setAnswersOnlyMenu(false);
    openEventContextMenu(e, event);
  }, [closeDetail, openEventContextMenu]);

  const handleMoreFromDetail = useCallback((e: React.MouseEvent) => {
    setAnswersOnlyMenu(false);
    const target = e.currentTarget instanceof HTMLElement ? e.currentTarget : null;
    if (target && detailEvent) {
      openEventContextMenuFrom(target, detailEvent, "end");
    } else if (detailEvent) {
      openEventContextMenu(e, detailEvent);
    }
  }, [detailEvent, openEventContextMenu, openEventContextMenuFrom]);

  const {
    contextMenu: emptyContextMenu,
    openContextMenu: openEmptyContextMenu,
    openContextMenuFrom: openEmptyContextMenuFrom,
    closeContextMenu: closeEmptyContextMenu,
    menuRef: emptyContextMenuRef,
  } = useContextMenu<{ date: Date; hour?: number; allDayArea?: boolean }>();

  const handleContextMenuEmpty = useCallback(
    (e: React.MouseEvent, date: Date, hour?: number, allDayArea?: boolean) => {
      closeDetail();
      openEmptyContextMenu(e, { date, hour, allDayArea });
    },
    [closeDetail, openEmptyContextMenu],
  );

  // A day of the sidebar's small month: the menu its cell in the month view has.
  const dayMenuTarget = useMenuTarget({ openContextMenu: openEmptyContextMenu, openContextMenuFrom: openEmptyContextMenuFrom });
  const dayMenu = (date: Date) => dayMenuTarget({ date, allDayArea: true });

  // No preview over an open editor, card or dialog, nor after one closed or
  // after switching view/day until the pointer moves.
  const viewKey = `${mode?.normalizedViewMode ?? ""}:${selectedDate ? selectedDate.toDateString() : ""}`;
  const canHoverPreview = useHoverPreviewGate(showEventModal || showTaskModal || detailPinned || quickDraft !== null, viewKey);

  const handleHoverEvent = useCallback((event: CalendarEvent, anchorRect: DOMRect) => {
    if (isMobile) return;
    if (detailPinnedRef.current) return;
    if (calendarHoverPreview === 'off') return;
    // Settings > Accessibility: previews open on click only.
    if (!hoverOpens()) return;
    if (hoverTimerRef.current) { clearTimeout(hoverTimerRef.current); hoverTimerRef.current = null; }
    if (!canHoverPreview()) return;
    if (calendarHoverPreview === 'delay-500ms' || calendarHoverPreview === 'delay-1s' || calendarHoverPreview === 'delay-2s') {
      const ms = calendarHoverPreview === 'delay-500ms' ? 500 : calendarHoverPreview === 'delay-1s' ? 1000 : 2000;
      hoverTimerRef.current = setTimeout(() => {
        if (!canHoverPreview()) return;
        setDetailEvent(event);
        setDetailAnchorRect(anchorRect);
      }, ms);
    } else {
      setDetailEvent(event);
      setDetailAnchorRect(anchorRect);
    }
  }, [
    isMobile, calendarHoverPreview, canHoverPreview, detailPinnedRef, setDetailEvent,
    setDetailAnchorRect,
  ]);

  const handleHoverLeave = useCallback(() => {
    if (hoverTimerRef.current) { clearTimeout(hoverTimerRef.current); hoverTimerRef.current = null; }
    if (detailPinnedRef.current) return;
    hoverTimerRef.current = setTimeout(() => {
      if (detailPinnedRef.current) return;
      setDetailEvent(null);
      setDetailAnchorRect(null);
    }, 300);
  }, [detailPinnedRef, setDetailAnchorRect, setDetailEvent]);
  useEffect(() => () => {
    if (hoverTimerRef.current) clearTimeout(hoverTimerRef.current);
  }, []);

  // A drag fires no mouseleave: without this the card opens during it, over
  // the day the event is dropped on. Captured, as the event's own handler
  // stops the dragstart there.
  useEffect(() => {
    const onDragStart = (e: DragEvent) => {
      if (e.target instanceof Element && e.target.closest("[data-event-id]")) closeDetail();
    };
    window.addEventListener("dragstart", onDragStart, true);
    return () => window.removeEventListener("dragstart", onDragStart, true);
  }, [closeDetail]);

  return {
    hoverTimerRef, closeDetail, handleSelectEvent, handleClickEvent, eventContextMenu, openEventContextMenuFrom,
    closeEventContextMenu, eventContextMenuRef, answersOnlyMenu, setAnswersOnlyMenu,
    handleContextMenuEvent, handleMoreFromDetail, emptyContextMenu, closeEmptyContextMenu,
    emptyContextMenuRef, dayMenu, handleContextMenuEmpty, handleHoverEvent, handleHoverLeave,
  };
}

export function useCalendarAnswers(
  { client }: ReturnType<typeof useCalendarShell>,
  { events }: ReturnType<typeof useCalendarData>,
  { userEmailsFor }: ReturnType<typeof useCalendarIdentity>,
  { showEventModal, editEvent, detailEvent, detailPinned }: ReturnType<typeof useCalendarEditors>,
  { closeDetail, handleSelectEvent, openEventContextMenuFrom, setAnswersOnlyMenu }: ReturnType<typeof useCalendarDetails>,
  { handleRsvp }: ReturnType<typeof useCalendarMutations>,
  { allCalendars, editabilityContext }: ReturnType<typeof useCalendarVisibility>,
) {
  // Answering an invitation from the grid (pim-9), as the login the event is
  // in, the popover's way (handleRsvp: a series asks "this event or all").
  // In a calendar of another person's or a group's account, for its owner
  // as the popover offers it (#1760, lib/calendar-delegate.ts).
  const accountOwners = useAccountOwners(client, allCalendars);
  const gridAnswerFor = useCallback((event: CalendarEvent): AnswerTarget[] | null => {
    const emails = userEmailsFor(event);
    const canRsvpSelf = canUserRsvp(event, { ...editabilityContext, userCalendarAddresses: emails });
    const calendar = allCalendars.find((c) => event.calendarIds?.[c.id]);
    const owner = ownerOfCalendar(accountOwners, calendar);
    const targets = gridAnswerTargets({ event, calendar, userEmails: emails, canRsvpSelf, owner, events });
    return targets.length > 0 ? targets : null;
  }, [userEmailsFor, editabilityContext, allCalendars, accountOwners, events]);
  const handleRespondFromGrid = useCallback((target: AnswerTarget, status: RsvpStatus) => {
    void handleRsvp(target.eventId, target.participantId, status, target.sentBy);
  }, [handleRsvp]);
  const handleReplyEvent = useCallback((anchor: HTMLElement, event: CalendarEvent) => {
    closeDetail();
    // Nothing to answer here (no right to): the event's card says why.
    if (!gridAnswerFor(event)) { handleSelectEvent(event, anchor.getBoundingClientRect()); return; }
    setAnswersOnlyMenu(true);
    openEventContextMenuFrom(anchor, event, "end");
  }, [closeDetail, gridAnswerFor, handleSelectEvent, openEventContextMenuFrom, setAnswersOnlyMenu]);

  // The event the user opened, marked in the grid (APP.md: the selected
  // event gets the primary ring).
  const selectedEventId = detailPinned ? detailEvent?.id ?? null : showEventModal ? editEvent?.id ?? null : null;

  // The plugin side panel (app-side-panel), with the event the user opened.
  const openEvent = detailPinned ? detailEvent : showEventModal ? editEvent : null;
  const sidePanelContext = useMemo(() => (openEvent ? { event: eventToView(openEvent) } : {}), [openEvent]);
  const sidePanel = useAppSidePanel({ view: "calendar", context: sidePanelContext });

  return {
    accountOwners, gridAnswerFor, handleRespondFromGrid, handleReplyEvent, selectedEventId, sidePanel,
  };
}

export type RsvpStatus = CalendarParticipant['participationStatus'];
