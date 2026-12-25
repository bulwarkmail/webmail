"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { endOfDay, format, parseISO, startOfDay } from "date-fns";
import { useCalendarPushRefresh } from "@/hooks/use-calendar-push-refresh";
import { useConnectionState } from "@/hooks/use-connection-state";
import { useCvdColor } from "@/hooks/use-cvd-color";
import { useProMultiAccountCalendars } from "@/hooks/use-pro-multi-account-calendars";
import { getEventColor } from "@/lib/calendar-event-color";
import { isUnsubscribedShare } from "@/lib/calendar-visibility";
import { debug } from "@/lib/debug";
import type { IJMAPClient } from "@/lib/jmap/client-interface";
import type { CalendarEvent } from "@/lib/jmap/types";
import { isCalendarEventArray } from "@/lib/plugin-calendar-hooks";
import { calendarHooks } from "@/lib/plugin-hooks";
import { expandRecurringEvents } from "@/lib/recurrence-expansion";
import { useAuthStore } from "@/stores/auth-store";
import { useCalendarStore } from "@/stores/calendar-store";
import { prefixEventsWithLocalAccount } from "@/stores/calendar/routing";
import { withoutDuplicateCalendarEvents } from "@/stores/calendar/slices/calendar-list";
import { useSettingsStore } from "@/stores/settings-store";

export interface PanelAccount {
  client: IJMAPClient;
  /** The login its ids name, while the calendar shows several; null for the active one alone. */
  login: string | null;
}

/** The logins whose calendars the side panel shows, the same as the Calendar app's, with their calendars loaded. */
export function usePanelAccounts(): PanelAccount[] {
  const client = useAuthStore((s) => s.client);
  const { accountClients } = useProMultiAccountCalendars(null, null);
  const calendarCount = useCalendarStore((s) => s.calendars.length);
  const fetchCalendars = useCalendarStore((s) => s.fetchCalendars);
  const merged = accountClients.length > 0;
  useEffect(() => {
    if (client && !merged && calendarCount === 0) void fetchCalendars(client);
  }, [client, merged, calendarCount, fetchCalendars]);
  return useMemo(() => {
    if (merged) return accountClients.map((a) => ({ client: a.client, login: a.localAccountId }));
    return client ? [{ client, login: null }] : [];
  }, [client, merged, accountClients]);
}

async function loadEvents({ client, login }: PanelAccount, after: string, before: string): Promise<CalendarEvent[]> {
  let raw = await client.queryAllCalendarEvents({ after, before });
  if (calendarHooks.onFetchingEvents.size > 0) {
    const edited = await calendarHooks.onFetchingEvents.transform(raw);
    if (isCalendarEventArray(edited)) raw = edited;
  }
  const valid = raw.filter((e) => typeof e.start === "string" && !isNaN(parseISO(e.start).getTime()));
  const events = expandRecurringEvents(valid, after, before);
  return login ? prefixEventsWithLocalAccount(events, login) : events;
}

/**
 * The events from `first` to `last` (whole days) that the calendar would show. Kept here
 * and not in the calendar store, whose one range belongs to the Calendar app: in the Pro
 * shell it is on screen beside the panel. Loads nothing while `first` is null.
 */
export function usePanelEvents(accounts: PanelAccount[], first: Date | null, last: Date) {
  const after = first ? format(startOfDay(first), "yyyy-MM-dd'T'HH:mm:ss") : null;
  const before = format(endOfDay(last), "yyyy-MM-dd'T'HH:mm:ss");
  const [events, setEvents] = useState<CalendarEvent[]>([]);
  const [failed, setFailed] = useState(false);
  const { offline } = useConnectionState();
  // Only the latest load's answer counts.
  const latest = useRef(0);
  const load = useCallback(async () => {
    if (!after || accounts.length === 0) return;
    const mine = ++latest.current;
    const answers = await Promise.allSettled(accounts.map((account) => loadEvents(account, after, before)));
    if (mine !== latest.current) return;
    const loaded = answers.flatMap((answer) => (answer.status === "fulfilled" ? answer.value : []));
    for (const answer of answers) if (answer.status === "rejected") debug.error("Side panel: events not loaded", answer.reason);
    // With nothing loaded, what is there stays.
    if (answers.some((answer) => answer.status === "fulfilled")) setEvents(withoutDuplicateCalendarEvents(loaded));
    setFailed(answers.some((answer) => answer.status === "rejected"));
  }, [accounts, after, before]);
  // Again when the connection comes back.
  useEffect(() => { void load(); }, [load, offline]);
  useEffect(() => () => { latest.current += 1; }, []);
  useCalendarPushRefresh(() => { void load(); }, { enabled: true, includeBackground: accounts.some((account) => account.login !== null) });

  const calendars = useCalendarStore((s) => s.calendars);
  const selectedCalendarIds = useCalendarStore((s) => s.selectedCalendarIds);
  // Leaves out the shared calendars the user hasn't subscribed to, as the calendar does (#1731).
  const hideUnsubscribed = useSettingsStore((s) => s.hideUnsubscribedCalendars);
  const visible = useMemo(() => {
    const hiddenShares = new Set(hideUnsubscribed ? calendars.filter(isUnsubscribedShare).map((c) => c.id) : []);
    return events.filter((event) => {
      const ids = Object.keys(event.calendarIds ?? {});
      if (ids.length > 0 && ids.every((id) => hiddenShares.has(id))) return false;
      return selectedCalendarIds.length === 0 || ids.some((id) => selectedCalendarIds.includes(id));
    });
  }, [events, calendars, selectedCalendarIds, hideUnsubscribed]);
  return { events: visible, failed, reload: load };
}

/** The colour the calendar draws an event in. */
export function usePanelEventColor(): (event: CalendarEvent) => string {
  const calendars = useCalendarStore((s) => s.calendars);
  const paint = useCvdColor();
  return (event) => {
    const calendarId = Object.keys(event.calendarIds ?? {})[0];
    return paint(getEventColor(event, calendars.find((c) => c.id === calendarId)));
  };
}
