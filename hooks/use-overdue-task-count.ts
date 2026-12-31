"use client";

import { useEffect, useMemo, useState } from "react";
import { useCalendarAccounts } from "@/hooks/use-pro-multi-account-calendars";
import { filterTasksForList } from "@/lib/calendar-tasks";
import { changesAnyType, subscribePushStateChanges } from "@/lib/push-events";
import { displayNow, resolveTimeZone } from "@/lib/timezone";
import { useAuthStore } from "@/stores/auth-store";
import { useCalendarStore } from "@/stores/calendar-store";
import { useSettingsStore } from "@/stores/settings-store";
import { useTaskStore } from "@/stores/task-store";

/** The tasks are read this long after the bar appears: the page comes first. */
const FIRST_READ_AFTER_MS = 2000;
/** How long a page that shows tasks has to ask for them again after a push. */
const FOLLOW_AFTER_MS = 2000;

/**
 * The number on the Tasks entry of the navigation bar: what the Tasks app
 * lists under Overdue, or 0 while the entry is not `shown`.
 *
 * Counted from the task list itself, which is read once for it. Stalwart
 * can't be asked for the open tasks that are due: CalendarEvent/query filters
 * neither on the type nor on the progress.
 */
export function useOverdueTaskCount(shown: boolean): number {
  const client = useAuthStore((s) => s.client);
  const tasks = useTaskStore((s) => s.tasks);
  const read = useTaskStore((s) => s.loads > 0);
  const hidden = useCalendarStore((s) => s.hiddenTaskListIds);
  const timeZone = useSettingsStore((s) => s.timeZone);
  const { accountClients } = useCalendarAccounts();

  useEffect(() => {
    if (!shown || !client) return;
    const timer = setTimeout(() => {
      // The logins the Tasks view would show: it reads them again if they
      // changed, and their ids are what the unticked lists are stored under.
      useTaskStore.getState().setAccountClients(accountClients.length > 0 ? accountClients : null, client);
      const { loads, fetchTasks } = useTaskStore.getState();
      if (!loads) void fetchTasks(client);
    }, FIRST_READ_AFTER_MS);
    return () => clearTimeout(timer);
  }, [shown, client, read, accountClients]);

  // A task turns overdue when its due day ends: count again on a new day.
  const [today, setToday] = useState(() => displayNow().toDateString());
  const counting = shown && tasks.length > 0;
  useEffect(() => {
    if (!counting) return;
    const look = () => setToday(displayNow().toDateString());
    look();
    const timer = setInterval(look, 60_000);
    document.addEventListener("visibilitychange", look);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", look);
    };
  }, [counting]);

  // The mail page and the calendar read the tasks again on a push; the other
  // pages do not, and the number would stay as it was there.
  useEffect(() => {
    if (!shown) return;
    return subscribePushStateChanges((change, _client, role) => {
      const { loads, accountClients: merged } = useTaskStore.getState();
      if (!loads || (role !== "active" && !merged)) return;
      if (!changesAnyType(change, ["Calendar", "CalendarEvent"])) return;
      // Left running when the bar goes, so that a page change loses nothing.
      setTimeout(() => {
        const state = useTaskStore.getState();
        const active = useAuthStore.getState().client;
        // A read that began since the push has the change.
        if (active && state.loads === loads) void state.fetchTasks(active);
      }, FOLLOW_AFTER_MS);
    });
  }, [shown]);

  return useMemo(
    () => (counting ? filterTasksForList(tasks, hidden, "overdue", resolveTimeZone(timeZone)).length : 0),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `today` says when to count again
    [counting, tasks, hidden, timeZone, today],
  );
}
