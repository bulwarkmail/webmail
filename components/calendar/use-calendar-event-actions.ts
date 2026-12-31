"use client";

import { useCopyEvent } from "@/components/calendar/use-copy-event";
import { useState, useCallback } from "react";
import { format } from "date-fns";
import { useAuthStore } from "@/stores/auth-store";
import { useAccountStore } from "@/stores/account-store";
import { toast } from "@/stores/toast-store";
import { downloadEventICS } from "@/lib/calendar-ics-export";
import { returnToCalendar } from "@/components/calendar/calendar-return";
import { asCardAnchor, calendarItemRect } from "@/components/calendar/calendar-anchor";
import { captureVisibleAnchorRect, pointAnchorRect, type PopoverAnchorRect } from "@/components/ui/anchored-popover";
import { loadSeries } from "@/components/calendar/load-series";
import { useForwardInvitation } from "@/components/calendar/use-forward-invitation";
import { answerTargetId } from "@/lib/calendar-pending-invitations";
import { descriptionWithNoteAboveJoinLine } from "@/lib/calendar-join-line";
import { getEventStartDate } from "@/lib/calendar-utils";
import { displayNow } from "@/lib/timezone";
import { accountAddress, buildCopyToCalendarData, copyTargetsFor } from "@/lib/calendar-targets";
import type { Calendar, CalendarEvent, CalendarParticipant } from "@/lib/jmap/types";
import { getUserParticipantId } from "@/lib/calendar-participants";
import type { AnswerTarget } from "@/lib/calendar-delegate";
import type { useCalendarShell } from "@/components/calendar/use-calendar-shell";
import type { useCalendarData, useCalendarIdentity } from "@/components/calendar/use-calendar-data";
import type { useCalendarEditors, useCalendarOpenEditors } from "@/components/calendar/use-calendar-editors";
import type { useCalendarWindow } from "@/components/calendar/use-calendar-navigation";
import type { useCalendarDetails, RsvpStatus } from "@/components/calendar/use-calendar-details";
import type { useCalendarMutations } from "@/components/calendar/use-calendar-save";
import type { useCalendarCreate } from "@/components/calendar/use-calendar-create";

export function useCalendarEventActions(
  { shownName, t, describeError, tP2Cal, setNarrowSidebarOpen, isMobile, activeAccountId, client }: ReturnType<typeof useCalendarShell>,
  { createEvent, updateEvent, rsvpEvent, calendars }: ReturnType<typeof useCalendarData>,
  { userEmailsFor }: ReturnType<typeof useCalendarIdentity>,
  { detailEvent, setDetailEvent, setDetailPinned, detailPinnedRef, showEventModal, editEvent, setDeleteAsk }: ReturnType<typeof useCalendarEditors>,
  { jumpTo }: ReturnType<typeof useCalendarWindow>,
  { openEditModal }: ReturnType<typeof useCalendarOpenEditors>,
  { closeDetail, handleSelectEvent, hoverTimerRef, eventContextMenu }: ReturnType<typeof useCalendarDetails>,
  { writableCalendars, handleDuplicateEvent }: ReturnType<typeof useCalendarCreate>,
  { handleRsvp }: ReturnType<typeof useCalendarMutations>,
) {
  // Deleting asks in the event itself (R3): in its card, or in the editor or
  // the phone's view when that shows it. From a menu or a toast the card
  // opens for it, beside the event or at `at`; a dialog asks when there is
  // no place for the card.
  const requestDelete = useCallback((event: CalendarEvent, at?: PopoverAnchorRect | null) => {
    const hasParticipants = !!event.participants && Object.keys(event.participants).length > 0;
    const ask = { item: "event", event, sendScheduling: hasParticipants || undefined } as const;
    if (showEventModal && editEvent?.id === event.id) {
      setDeleteAsk({ ...ask, at: "editor" });
      return;
    }
    if (detailEvent?.id === event.id) {
      // A preview shown on hover stays from now on.
      if (hoverTimerRef.current) { clearTimeout(hoverTimerRef.current); hoverTimerRef.current = null; }
      detailPinnedRef.current = true;
      setDetailPinned(true);
      setDeleteAsk({ ...ask, at: "card" });
      return;
    }
    if (isMobile) {
      setNarrowSidebarOpen(false);
      openEditModal(event);
      setDeleteAsk({ ...ask, at: "editor" });
      return;
    }
    const anchor = at ?? calendarItemRect(event.id);
    if (!anchor) {
      setDeleteAsk({ ...ask, at: "dialog" });
      return;
    }
    handleSelectEvent(event, asCardAnchor(anchor));
    setDeleteAsk({ ...ask, at: "card" });
  }, [
    showEventModal, editEvent, detailEvent, isMobile, hoverTimerRef, detailPinnedRef, setDetailPinned,
    setDeleteAsk, setNarrowSidebarOpen, openEditModal, handleSelectEvent,
  ]);
  const handleDeleteFromDetail = useCallback(() => {
    if (detailEvent) requestDelete(detailEvent);
  }, [detailEvent, requestDelete]);

  /** False when the note wasn't saved: the card keeps the text. */
  const handleSaveNoteFromDetail = useCallback(async (note: string) => {
    if (!detailEvent) return false;
    if (!client) {
      toast.error(t("notifications.event_error"));
      return false;
    }
    const timestamp = format(displayNow(), "yyyy-MM-dd HH:mm");
    const fields = descriptionWithNoteAboveJoinLine(detailEvent, `--- ${timestamp} ---`, note);
    try {
      // false: a plugin stopped it and said why.
      if (!(await updateEvent(client, detailEvent.id, fields))) return false;
      setDetailEvent({ ...detailEvent, ...fields });
      toast.success(t("detail.note_saved"));
      return true;
    } catch (error) {
      toast.error(describeError(error, t("notifications.event_error")));
      return false;
    }
  }, [detailEvent, client, updateEvent, describeError, t, setDetailEvent]);

  const handleDuplicateContextMenu = useCallback((event: CalendarEvent) => {
    if (detailEvent?.id === event.id) closeDetail();
    handleDuplicateEvent(event);
  }, [detailEvent, closeDetail, handleDuplicateEvent]);

  const forwardInvitation = useForwardInvitation();

  // The sidebar's list of invitations not answered yet (#1669).
  const handlePendingRespond = useCallback(async (event: CalendarEvent, participantId: string, status: RsvpStatus) => {
    if (!client) return false;
    try {
      const sent = await rsvpEvent(client, answerTargetId(event), participantId, status, undefined, "series");
      if (sent) toast.success(t("notifications.rsvp_updated"));
      return sent;
    } catch (error) {
      toast.error(describeError(error, t("notifications.rsvp_error")));
      return false;
    }
  }, [client, rsvpEvent, describeError, t]);
  const handlePendingOpen = useCallback((event: CalendarEvent) => {
    setNarrowSidebarOpen(false);
    const start = getEventStartDate(event);
    if (!Number.isNaN(start.getTime())) jumpTo(start);
    openEditModal(event);
  }, [jumpTo, openEditModal, setNarrowSidebarOpen]);

  const handleExportICS = useCallback(async (event: CalendarEvent) => {
    try {
      downloadEventICS(await loadSeries(event));
      toast.success(t("notifications.event_exported"));
    } catch {
      toast.error(t("notifications.event_error"));
    }
  }, [t]);

  const { copyTitle: handleCopyTitle, copyMeetingLink: handleCopyMeetingLink } = useCopyEvent();

  const handleDeleteContextMenu = useCallback((event: CalendarEvent) => {
    const { opener, x, y } = eventContextMenu.position;
    requestDelete(event, captureVisibleAnchorRect(opener) ?? pointAnchorRect(x, y));
  }, [eventContextMenu, requestDelete]);

  // "Copy to <other account>" (pim-p2-16): an event can't move between
  // accounts, so the other one gets a copy, and the toast offers to delete
  // the original. A series is copied whole, read from its own server.
  const localAccounts = useAccountStore((s) => s.accounts);
  const copyTargetsOf = useCallback(
    (event: CalendarEvent) => copyTargetsFor(event, writableCalendars, localAccounts),
    [writableCalendars, localAccounts],
  );
  // An independent copy in another calendar, under a new UID; a series
  // whole. False when it couldn't be made, after saying so.
  const copyEventInto = useCallback(async (event: CalendarEvent, calendarId: string): Promise<boolean> => {
    if (!client) { toast.error(t("notifications.event_error")); return false; }
    let source = event;
    if (event.recurrenceId && event.recurrenceRules?.length && event.originalId) {
      // From its own login only: the same id is another event elsewhere.
      const sourceClient = event.localAccountId ? useAuthStore.getState().getClientForAccount(event.localAccountId) : client;
      if (!sourceClient) { toast.error(t("notifications.event_error")); return false; }
      const isSharedSource = calendars.some((c) => event.calendarIds?.[c.id] && c.isShared);
      const master = await sourceClient.getCalendarEvent(event.originalId, isSharedSource ? event.accountId : undefined).catch(() => null);
      if (master) source = master;
    }
    try {
      return !!(await createEvent(client, buildCopyToCalendarData(source, calendarId)));
    } catch (error) {
      toast.error(describeError(error, t("notifications.event_error")));
      return false;
    }
  }, [client, calendars, createEvent, describeError, t]);
  const handleCopyToAccount = useCallback(async (event: CalendarEvent, target: { account: { email?: string; username?: string; id: string }; calendar: Calendar }) => {
    if (!(await copyEventInto(event, target.calendar.id))) return;
    toast.success(tP2Cal("copied_to_account", { address: accountAddress(target.account) }), {
      action: {
        label: tP2Cal("delete_original"),
        onClick: () => returnToCalendar(
          { surface: "calendar", login: activeAccountId, action: { kind: "delete", event } },
          () => toast.error(t("notifications.event_delete_error")),
        ),
      },
    });
  }, [copyEventInto, tP2Cal, activeAccountId]);

  // "Copy to calendar…" (#1513): a subscription's event, or another one the
  // user can't change, kept as their own in a calendar they pick. Refreshing
  // the subscription leaves the copy alone.
  const [copyToCalendarEvent, setCopyToCalendarEvent] = useState<CalendarEvent | null>(null);
  const handleCopyToCalendar = useCallback(async (event: CalendarEvent, calendar: Calendar) => {
    setCopyToCalendarEvent(null);
    if (!(await copyEventInto(event, calendar.id))) return;
    toast.success(tP2Cal("copied_to_calendar", { calendar: shownName.calendar(calendar) }));
  }, [copyEventInto, tP2Cal, shownName]);

  const handleRsvpFromDetail = useCallback(async (status: CalendarParticipant['participationStatus'], target?: AnswerTarget) => {
    if (!detailEvent || !client) return;
    // A target names the event and participant: the owner's in a calendar
    // shared with the user, or the user's own copy (lib/calendar-delegate.ts).
    const participantId = target?.participantId ?? getUserParticipantId(detailEvent, userEmailsFor(detailEvent));
    if (!participantId) return;
    closeDetail();
    await handleRsvp(target?.eventId ?? detailEvent.id, participantId, status, target?.sentBy);
  }, [detailEvent, client, userEmailsFor, closeDetail, handleRsvp]);

  return {
    requestDelete, handleDeleteFromDetail, handleSaveNoteFromDetail,
    handleDuplicateContextMenu, forwardInvitation, handlePendingRespond, handlePendingOpen,
    handleExportICS, handleCopyTitle, handleCopyMeetingLink, handleDeleteContextMenu,
    copyTargetsOf, handleCopyToAccount, copyToCalendarEvent, setCopyToCalendarEvent,
    handleCopyToCalendar, handleRsvpFromDetail,
  };
}
