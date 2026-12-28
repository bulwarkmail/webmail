"use client";

import { useEffect, useCallback, useRef, useState } from "react";
import { useAuthStore } from "@/stores/auth-store";
import { useAccountStore } from "@/stores/account-store";
import { useCalendarStore } from "@/stores/calendar-store";
import { asStoreEvent } from "@/stores/calendar/routing";
import { toast } from "@/stores/toast-store";
import { useIsFocusedProTab, useIsPaneScoped } from "@/hooks/use-pane-context";
import { getClientByLocalAccountId } from "@/stores/client-registry";
import { getEventStartDate } from "@/lib/calendar-utils";
import { occurrenceOf } from "@/lib/recurrence-expansion";
import { debug } from "@/lib/debug";
import { consumePendingWebcal, subscribeToPendingWebcal } from "@/lib/protocol-handlers/session";
import type { ParsedWebcal } from "@/lib/protocol-handlers/webcal";
import { appPath, buildCalendarPath, calendarEventLinkState, parseCalendarPath, type CalendarDeepLink } from "@/lib/deep-links";
import { consumePendingDeepLinkEntry, subscribePendingDeepLink } from "@/lib/deep-link-handoff";
import { useDeepLinkUrl } from "@/hooks/use-deep-link-url";
import { onOpenEvent } from "@/lib/plugin-sandbox/open-event";
import { useFocusTrap } from "@/hooks/use-focus-trap";
import type { useCalendarShell } from "@/components/calendar/use-calendar-shell";
import type { useCalendarData, useCalendarIdentity } from "@/components/calendar/use-calendar-data";
import type { useCalendarViewMode } from "@/components/calendar/use-calendar-view-mode";
import type { useCalendarEditors, useCalendarOpenEditors } from "@/components/calendar/use-calendar-editors";
import type { useCalendarWindow } from "@/components/calendar/use-calendar-navigation";

export function useCalendarLinks(
  { tasksSurface, linkSegments, router, tDeepLink, isMobile, isEmbedded, proInterfaceActive,
    client, isAuthenticated }: ReturnType<typeof useCalendarShell>,
  { selectedDate, showViewMode }: ReturnType<typeof useCalendarData>,
  { tasksAppOn, normalizedViewMode }: ReturnType<typeof useCalendarViewMode>,
  { activeLocalAccountId }: ReturnType<typeof useCalendarIdentity>,
  { showEventModal, editEvent, showTaskModal }: ReturnType<typeof useCalendarEditors>,
  { jumpTo }: ReturnType<typeof useCalendarWindow>,
  { openEditModal }: ReturnType<typeof useCalendarOpenEditors>,
) {
  // ---- Deep links (#733) ---------------------------------------------------
  // `/calendar/<view>/<date>` moves the grid; `/calendar/event/<id>` opens the
  // event's sidebar and parks the grid on the day it starts. Applied once the
  // JMAP session is up, then the URL becomes an output of the view (below).
  // Held in a ref so the live-delivery subscription (Pro shell) always calls
  // the copy that closes over the current client and handlers.
  const applyCalendarDeepLink = (link: CalendarDeepLink) => {
    if (link.kind === 'view') {
      // Shown in this tab only: an old address must not replace the view the
      // user picked since, in this tab or another (#1727).
      if (link.view === 'tasks' && tasksAppOn) router.push('/tasks');
      else showViewMode(link.view);
      if (link.date) jumpTo(link.date);
      return;
    }

    // A hit from another login (global search) is fetched through that
    // login's client - the active one can't see it (#847), and asked for the
    // same id it may answer with another event.
    const reachingClient = link.login ? getClientByLocalAccountId(link.login) : client;
    if (!reachingClient) {
      if (link.login) toast.error(tDeepLink('event_not_found'));
      return;
    }
    void (async () => {
      try {
        const found = await reachingClient.getCalendarEvent(link.id, link.accountId);
        if (!found) {
          toast.error(tDeepLink('event_not_found'));
          return;
        }
        const otherLogin = link.login && link.login !== activeLocalAccountId ? link.login : null;
        const linked = asStoreEvent(found, {
          accountId: link.accountId,
          ownAccountId: reachingClient.getCalendarsAccountId(),
          localAccountId: otherLogin ?? (useCalendarStore.getState().accountClients ? activeLocalAccountId : null),
        });
        const event = (link.recurrenceId && occurrenceOf(linked, link.recurrenceId)) || linked;
        const start = getEventStartDate(event);
        if (start) jumpTo(start);
        openEditModal(event);
      } catch (err) {
        debug.error('Failed to open calendar deep link:', err);
        toast.error(tDeepLink('event_not_found'));
      }
    })();
  };
  const applyCalendarDeepLinkRef = useRef(applyCalendarDeepLink);
  applyCalendarDeepLinkRef.current = applyCalendarDeepLink;

  const deepLinkHandledRef = useRef(false);
  // The address is the link until it has been applied: written from the view
  // before, it showed the stored view and today while the session came up,
  // and the link was gone from the address.
  const [linkApplied, setLinkApplied] = useState(false);
  // Read once signed in. A view and a day need no server; an event does, so
  // it waits for the client (a start from the device's copy has none yet).
  const parsedLinkRef = useRef<CalendarDeepLink | null | undefined>(undefined);
  useEffect(() => {
    if (deepLinkHandledRef.current) return;
    if (!isAuthenticated) return;
    if (tasksSurface) return;

    if (parsedLinkRef.current === undefined) {
      const entry = linkSegments ? { segments: linkSegments } : consumePendingDeepLinkEntry('calendar');
      const segments = entry?.segments ?? [];
      parsedLinkRef.current = parseCalendarPath(segments, new URLSearchParams(entry?.search ?? window.location.search));
    }
    const link = parsedLinkRef.current;
    if (link?.kind === 'event' && !client) return;
    deepLinkHandledRef.current = true;
    setLinkApplied(true);
    if (!link) return;
    applyCalendarDeepLinkRef.current(link);
  }, [isAuthenticated, client, linkSegments, tasksSurface]);

  // Pro shell only: this surface stays mounted for the whole session, so links
  // arriving after mount are delivered live instead of being parked forever.
  // Embedded-only: during a cold-load redirect the standard instance renders
  // briefly and must not steal the link parked for the Pro one.
  useEffect(() => {
    if (!isEmbedded || tasksSurface) return;
    return subscribePendingDeepLink('calendar', (segments, search) => {
      const link = parseCalendarPath(segments, new URLSearchParams(search ?? window.location.search));
      if (link) applyCalendarDeepLinkRef.current(link);
    });
  }, [isEmbedded, tasksSurface]);

  // The permalink for what the calendar is currently showing. In the Pro
  // shell only the focused tab writes the address bar; the standard instance
  // that renders while Pro takes over a route stays silent.
  const isFocusedProTab = useIsFocusedProTab();
  const isPaneScoped = useIsPaneScoped();
  // This app is the one on screen: in the Pro shell its focused tab, outside
  // it the page (and not the standard page the Pro shell is taking over).
  const inFront = isEmbedded ? isFocusedProTab : !proInterfaceActive;
  // A plugin's api.ui.openEvent opens the event here, as its link would,
  // while this calendar is the one in front.
  useEffect(() => {
    if (!inFront || tasksSurface) return;
    return onOpenEvent(({ id, accountId }) => applyCalendarDeepLinkRef.current({ kind: 'event', id, accountId }));
  }, [inFront, tasksSurface]);
  // The phone's full-screen task editor: Tab stays in it and the focus goes
  // back to the button that opened it. Escape is the editor's own (it asks
  // about unsaved changes).
  const mobileTaskEditorRef = useFocusTrap({ isActive: showTaskModal && isMobile, restoreFocus: true });
  const calendarLinkPath = appPath(tasksSurface ? "/tasks" : buildCalendarPath({
    view: normalizedViewMode,
    date: selectedDate,
    ...(showEventModal && editEvent ? calendarEventLinkState(editEvent, activeLocalAccountId) : {}),
  }));
  const linkPathShown = tasksSurface || linkApplied ? calendarLinkPath : null;
  useDeepLinkUrl(
    isEmbedded
      ? (isFocusedProTab ? linkPathShown : null)
      : proInterfaceActive ? null : linkPathShown,
  );

  return { isFocusedProTab, isPaneScoped, inFront, mobileTaskEditorRef };
}

export function useCalendarWebcal(
  { canSubscribe, client, isAuthenticated, switchAccount, activeAccountId }: ReturnType<typeof useCalendarShell>,
  { supportsCalendar }: ReturnType<typeof useCalendarData>,
  { setShowImportModal, setShowSubscriptionModal, setPendingSubscription,
    setPendingWebcalAccountChoice, setIsProtocolAccountSwitching }: ReturnType<typeof useCalendarEditors>,
) {
  const getWebcalProtocolAccounts = useCallback(() => {
    const connectedClients = useAuthStore.getState().getAllConnectedClients();
    return useAccountStore.getState().accounts.filter((account) => {
      if (!account.isConnected) return false;
      return connectedClients.get(account.id)?.supportsCalendars() === true;
    });
  }, []);

  // A webcal: link asks to subscribe, so that dialog opens with the address and name filled
  // in and is the one question. Where subscribing isn't offered (Lite, demo) it's the import.
  const openWebcalDialog = useCallback((pending: ParsedWebcal) => {
    setPendingSubscription({
      url: pending.subscriptionUrl,
      name: pending.suggestedName,
    });
    if (canSubscribe) setShowSubscriptionModal(true);
    else setShowImportModal(true);
  }, [canSubscribe, setPendingSubscription, setShowImportModal, setShowSubscriptionModal]);

  const openWebcalForAccount = useCallback(async (pending: ParsedWebcal, accountId: string) => {
    setIsProtocolAccountSwitching(true);
    try {
      if (useAuthStore.getState().activeAccountId !== accountId) {
        await switchAccount(accountId);
      }
      setPendingWebcalAccountChoice(null);
      openWebcalDialog(pending);
    } finally {
      setIsProtocolAccountSwitching(false);
    }
  }, [switchAccount, openWebcalDialog, setIsProtocolAccountSwitching, setPendingWebcalAccountChoice]);

  const handleWebcalProtocolRequest = useCallback((pending: ParsedWebcal) => {
    const protocolAccounts = getWebcalProtocolAccounts();
    if (protocolAccounts.length > 1) {
      setPendingWebcalAccountChoice(pending);
      return;
    }

    if (protocolAccounts.length === 0 && !supportsCalendar) {
      return;
    }

    const accountId = protocolAccounts[0]?.id ?? activeAccountId;
    if (accountId) {
      void openWebcalForAccount(pending, accountId);
      return;
    }

    openWebcalDialog(pending);
  }, [
    activeAccountId, getWebcalProtocolAccounts, openWebcalForAccount, openWebcalDialog,
    supportsCalendar, setPendingWebcalAccountChoice,
  ]);

  useEffect(() => {
    if (!isAuthenticated || !client) return;

    const openPendingWebcal = () => {
      const pending = consumePendingWebcal();
      if (!pending) return;

      handleWebcalProtocolRequest(pending);
    };

    openPendingWebcal();
    return subscribeToPendingWebcal(openPendingWebcal);
  }, [isAuthenticated, client, handleWebcalProtocolRequest]);

  return { getWebcalProtocolAccounts, openWebcalForAccount };
}
