"use client";

import { useEffect, useCallback, useRef } from "react";
import { useCalendarStore } from "@/stores/calendar-store";
import { subscribeCalendarMoveBroadcast } from "@/stores/calendar/slices/event-range";
import { useProTabStore } from "@/stores/pro-tab-store";
import { useAuthGate } from "@/hooks/use-auth-gate";
import { toast } from "@/stores/toast-store";
import { useRefreshGesture } from "@/hooks/use-refresh-gesture";
import { useCalendarPushRefresh } from "@/hooks/use-calendar-push-refresh";
import { useProMultiAccountCalendars } from "@/hooks/use-pro-multi-account-calendars";
import { BIRTHDAY_CALENDAR_ID } from "@/lib/birthday-calendar";
import { hasPendingWebcal } from "@/lib/protocol-handlers/session";
import type { useCalendarShell } from "@/components/calendar/use-calendar-shell";
import type { useCalendarData } from "@/components/calendar/use-calendar-data";
import type { useCalendarViewMode } from "@/components/calendar/use-calendar-view-mode";
import type { useCalendarEditors } from "@/components/calendar/use-calendar-editors";
import type { useCalendarWindow } from "@/components/calendar/use-calendar-navigation";

export function useCalendarLoading(
  { isEmbedded, proInterfaceActive, client }: ReturnType<typeof useCalendarShell>,
  { fetchEvents, enableCalendarTasks, showTasksOnCalendar, calendars, fetchTasksFn }: ReturnType<typeof useCalendarData>,
  { normalizedViewMode }: ReturnType<typeof useCalendarViewMode>,
  { dateRange }: ReturnType<typeof useCalendarWindow>,
) {
  // Fetch tasks when tasks view is active or when tasks are shown on calendar grid
  useEffect(() => {
    if (client && enableCalendarTasks && (normalizedViewMode === "tasks" || showTasksOnCalendar)) {
      fetchTasksFn(client);
    }
  }, [client, enableCalendarTasks, normalizedViewMode, showTasksOnCalendar, fetchTasksFn]);

  useEffect(() => {
    if (isEmbedded || proInterfaceActive) return;
    if (client && calendars.length > 0 && dateRange) {
      fetchEvents(client, dateRange.start, dateRange.end);
    }
  }, [client, calendars.length, dateRange, fetchEvents, isEmbedded, proInterfaceActive]);

  // Aggregate calendars and events from every connected account so the
  // sidebar lists them all (and the views render their events together):
  // in the Pro shell, and with two or more signed-in logins (pim-12). The
  // standard instance behind the Pro shell leaves the loading to the shell.
  const { enabled: multiAccountEnabled, accountClients } = useProMultiAccountCalendars(
    isEmbedded || !proInterfaceActive ? dateRange?.start ?? null : null,
    isEmbedded || !proInterfaceActive ? dateRange?.end ?? null : null,
  );
  const fetchAllAccountsCalendarsFn = useCalendarStore((s) => s.fetchAllAccountsCalendars);
  const fetchAllAccountsEventsFn = useCalendarStore((s) => s.fetchAllAccountsEvents);

  // Loads the range the view shows now - after a failed load the same as the
  // store's dateRange, which then holds the range asked for.
  const retryEventsLoad = useCallback(() => {
    if (!client || !dateRange) return;
    if (multiAccountEnabled && accountClients.length > 0) {
      void fetchAllAccountsEventsFn(accountClients, dateRange.start, dateRange.end);
      return;
    }
    void fetchEvents(client, dateRange.start, dateRange.end);
  }, [client, dateRange, multiAccountEnabled, accountClients, fetchAllAccountsEventsFn, fetchEvents]);

  return {
    multiAccountEnabled, accountClients, fetchAllAccountsCalendarsFn, fetchAllAccountsEventsFn,
    retryEventsLoad,
  };
}

export function useCalendarAccess(
  { tasksSurface, router, isEmbedded, proInterfaceActive, client, isAuthenticated, authLoading }: ReturnType<typeof useCalendarShell>,
  { supportsCalendar, error, fetchCalendars, toggleCalendarVisibility, calendarEnabled,
    enableCalendarTasks, showBirthdayCalendar, selectedCalendarIds, tasksPolicyEnabled }: ReturnType<typeof useCalendarData>,
  { pendingSubscription, pendingWebcalAccountChoice, isProtocolAccountSwitching }: ReturnType<typeof useCalendarEditors>,
) {
  const hasFetched = useRef(false);

  const initialCheckDone = useAuthGate();

  useEffect(() => {
    // Signed out: the gate above goes to the login.
    if (initialCheckDone && !isAuthenticated && !authLoading) return;
    if (isEmbedded) {
      // A Pro tab has no page to leave for: the standard one goes back to Pro,
      // which would mount this tab again, and so on. Its tab closes instead.
      const off = tasksSurface ? !(calendarEnabled && enableCalendarTasks && tasksPolicyEnabled) : !calendarEnabled;
      const unsupported = !supportsCalendar && !pendingWebcalAccountChoice && !isProtocolAccountSwitching && !pendingSubscription && !hasPendingWebcal();
      if (client && (off || unsupported)) useProTabStore.getState().closeAppTab(tasksSurface ? "tasks" : "calendar");
      return;
    }
    if (client && !calendarEnabled) {
      // Calendar disabled by admin policy - send the user back to mail.
      router.push("/");
    } else if (client && tasksSurface && !(enableCalendarTasks && tasksPolicyEnabled)) {
      // Tasks turned off: the Tasks app has nothing to show.
      router.replace("/calendar");
    } else if (client && !supportsCalendar && !pendingWebcalAccountChoice && !isProtocolAccountSwitching && !pendingSubscription && !hasPendingWebcal()) {
      router.push("/");
    }
  }, [initialCheckDone, isAuthenticated, authLoading, client, calendarEnabled, supportsCalendar, pendingWebcalAccountChoice, isProtocolAccountSwitching, pendingSubscription, router, tasksSurface, enableCalendarTasks, tasksPolicyEnabled, isEmbedded]);

  useEffect(() => {
    if (error) {
      toast.error(error);
    }
  }, [error]);

  // Single-account fetch path. The Pro shell aggregates calendars from
  // every connected account via [[useProMultiAccountCalendars]] below, so
  // skip this fetch there to avoid clobbering the merged list with the
  // active client's calendars only. That includes the standard instance
  // that renders while the Pro interface takes over the route: its raw ids
  // replaced the merged list after the Pro tab loaded it, and the selection
  // the user made in between went to another account's calendar.
  useEffect(() => {
    if (isEmbedded || proInterfaceActive) return;
    if (client && !hasFetched.current) {
      hasFetched.current = true;
      void fetchCalendars(client, { joinRunning: true });
    }
  }, [client, fetchCalendars, isEmbedded, proInterfaceActive]);

  // Auto-add birthday calendar to selected IDs only when the setting flips
  // off→on. Firing on every mount would undo a user's manual hide via the
  // sidebar each time they navigate back to the calendar (see #204).
  const prevShowBirthdayRef = useRef(showBirthdayCalendar);
  useEffect(() => {
    const wasShown = prevShowBirthdayRef.current;
    prevShowBirthdayRef.current = showBirthdayCalendar;
    if (!wasShown && showBirthdayCalendar && !selectedCalendarIds.includes(BIRTHDAY_CALENDAR_ID)) {
      toggleCalendarVisibility(BIRTHDAY_CALENDAR_ID);
    }
  }, [showBirthdayCalendar]); // eslint-disable-line react-hooks/exhaustive-deps
}

export function useCalendarRefresh(
  { isEmbedded, proInterfaceActive, client, isAuthenticated, activeAccountId }: ReturnType<typeof useCalendarShell>,
  { supportsCalendar, fetchCalendars, fetchEvents, refreshAllSubscriptions, enableCalendarTasks,
    showTasksOnCalendar, fetchTasksFn }: ReturnType<typeof useCalendarData>,
  { normalizedViewMode }: ReturnType<typeof useCalendarViewMode>,
  { multiAccountEnabled, accountClients, fetchAllAccountsCalendarsFn, fetchAllAccountsEventsFn }: ReturnType<typeof useCalendarLoading>,
) {
  // `accountIds`: reload only these accounts' events (see fetchEvents).
  const refetchCurrentRange = useCallback(async (accountIds?: string[]) => {
    if (!client || !activeAccountId) return;
    const { dateRange: currentRange } = useCalendarStore.getState();
    if (!currentRange) return;
    if (multiAccountEnabled && accountClients.length > 0) {
      await fetchAllAccountsEventsFn(accountClients, currentRange.start, currentRange.end);
      return;
    }
    if (accountIds) await fetchEvents(client, currentRange.start, currentRange.end, { accountIds });
    else await fetchEvents(client, currentRange.start, currentRange.end);
  }, [client, fetchEvents, multiAccountEnabled, accountClients, activeAccountId, fetchAllAccountsEventsFn]);

  // Intercept browser refresh gestures (F5, Ctrl/Cmd+R, pull-to-refresh)
  // and refresh calendar data via JMAP instead of reloading the page.
  const refreshCalendar = useCallback(async () => {
    if (!client) return;
    const calendarRefresh = multiAccountEnabled && accountClients.length > 0 && activeAccountId
      ? fetchAllAccountsCalendarsFn(accountClients, activeAccountId)
      : fetchCalendars(client);
    await Promise.all([
      calendarRefresh,
      refetchCurrentRange(),
      refreshAllSubscriptions(client),
    ]);
  }, [client, multiAccountEnabled, accountClients, activeAccountId, fetchAllAccountsCalendarsFn, fetchCalendars, refetchCurrentRange, refreshAllSubscriptions]);
  const { indicator: refreshIndicator } = useRefreshGesture({
    enabled: isAuthenticated && !!client,
    onRefresh: refreshCalendar,
  });

  // Changes made elsewhere (another device, another session, an invitation)
  // reach the open calendar through push (#1349).
  useCalendarPushRefresh((changes) => {
    if (!client || !supportsCalendar) return;
    // The standard instance under the Pro takeover leaves the data to the Pro tab.
    if (!isEmbedded && proInterfaceActive) return;
    const merged = multiAccountEnabled && accountClients.length > 0 && activeAccountId;
    // A changed event reloads its account's events only: a reload of every
    // calendar shared with the user took seconds for each save (#1857).
    if (changes.calendars || changes.eventAccountIds === null || merged) {
      void (merged ? fetchAllAccountsCalendarsFn(accountClients, activeAccountId) : fetchCalendars(client));
      void refetchCurrentRange();
    } else if (changes.eventAccountIds.length > 0) {
      const { dateRange: currentRange } = useCalendarStore.getState();
      if (currentRange) void fetchEvents(client, currentRange.start, currentRange.end, { accountIds: changes.eventAccountIds });
    }
    // Tasks are calendar objects too (e.g. one created over CalDAV).
    if (enableCalendarTasks && (normalizedViewMode === "tasks" || showTasksOnCalendar)) void fetchTasksFn(client);
  }, { enabled: isAuthenticated && !!client, includeBackground: multiAccountEnabled });

  // Another tab moved an event between accounts: reload affected accounts right away.
  useEffect(() => {
    if (!isAuthenticated || !client || !supportsCalendar) return;
    if (!isEmbedded && proInterfaceActive) return;
    return subscribeCalendarMoveBroadcast((accountIds) => {
      const merged = multiAccountEnabled && accountClients.length > 0 && activeAccountId;
      if (merged || accountIds.length === 0) {
        void refetchCurrentRange();
      } else {
        const { dateRange: currentRange } = useCalendarStore.getState();
        if (currentRange) void fetchEvents(client, currentRange.start, currentRange.end, { silent: true, accountIds });
      }
    });
  }, [isAuthenticated, client, supportsCalendar, isEmbedded, proInterfaceActive, multiAccountEnabled, accountClients.length, activeAccountId, refetchCurrentRange, fetchEvents]);

  return { refetchCurrentRange, refreshCalendar, refreshIndicator };
}
