"use client";

import { useEffect, useCallback, useMemo } from "react";
import { useCalendarStore } from "@/stores/calendar-store";
import { useSettingsStore } from "@/stores/settings-store";
import { filterTasksForList } from "@/components/calendar/task-list-view";
import { usePluginTaskView } from "@/components/plugins/plugin-task-view";
import { filterTasksByCalendars } from "@/lib/calendar-tasks";
import { distinctAccountDefaultColors } from "@/lib/calendar-targets";
import { getEventEditability, type EditabilityContext } from "@/lib/calendar-editability";
import type { CalendarEvent } from "@/lib/jmap/types";
import { generateBirthdayEvents, createBirthdayCalendar, BIRTHDAY_CALENDAR_ID } from "@/lib/birthday-calendar";
import { feedIdOf, isCompanyCalendarId } from "@/lib/company-calendars";
import { expandRecurringEvents } from "@/lib/recurrence-expansion";
import { useCompanyCalendars } from "./use-company-calendars";
import { sharedCalendarColorKey, autoAssignSharedCalendarColors } from "@/lib/shared-calendar-colors";
import { debug } from "@/lib/debug";
import { useCalendarEventSearch } from "@/hooks/use-calendar-event-search";
import type { useCalendarShell } from "@/components/calendar/use-calendar-shell";
import type { useCalendarData, useCalendarIdentity } from "@/components/calendar/use-calendar-data";
import type { useCalendarEditors } from "@/components/calendar/use-calendar-editors";
import type { useCalendarWindow } from "@/components/calendar/use-calendar-navigation";
import type { useCalendarCreate } from "@/components/calendar/use-calendar-create";

export function useCalendarVisibility(
  { t, client }: ReturnType<typeof useCalendarShell>,
  { events, toggleCalendarVisibility, isSubscriptionCalendar, enableCalendarTasks,
    showTasksOnCalendar, showBirthdayCalendar, birthdayCalendarColor, updateSetting,
    sharedCalendarColors, calendars, selectedCalendarIds, setSharedCalendarColor, taskStore,
    contacts }: ReturnType<typeof useCalendarData>,
  { currentUserEmails }: ReturnType<typeof useCalendarIdentity>,
  { searchQuery }: ReturnType<typeof useCalendarEditors>,
  { dateRange }: ReturnType<typeof useCalendarWindow>,
  { writableCalendars }: ReturnType<typeof useCalendarCreate>,
) {
  const birthdayEvents = useMemo(() => {
    if (!showBirthdayCalendar || !dateRange) return [];
    return generateBirthdayEvents(contacts, dateRange.start, dateRange.end);
  }, [showBirthdayCalendar, contacts, dateRange]);

  // Loaded events answer a search at once; the server adds the rest.
  const searchableEvents = useMemo(() => [...events, ...birthdayEvents], [events, birthdayEvents]);
  const searchResults = useCalendarEventSearch(searchQuery, client, searchableEvents);

  const birthdayCalendarName = (() => {
    try { return t('birthday_calendar'); } catch { return 'Birthdays'; }
  })();

  // Apply each shared calendar's local color override (per-viewer recolor,
  // #345). The override replaces the calendar's color and wins over per-event
  // colors via the `colorIsLocalOverride` flag (see getEventColor). Personal
  // calendars are passed through untouched.
  const displayCalendars = useMemo(() => {
    // Two accounts' default calendars come in one blue: the second gets a colour of its own (pim-p2-3).
    return distinctAccountDefaultColors(calendars).map((cal) => {
      if (!cal.isShared) return cal;
      const override = sharedCalendarColors[sharedCalendarColorKey(cal)];
      if (!override) return cal;
      return { ...cal, color: override, colorIsLocalOverride: true, serverColor: cal.color };
    });
  }, [calendars, sharedCalendarColors]);

  // Auto-assign a random, not-yet-used palette color to any freshly shared
  // calendar the server gives no color, so multiple shared calendars don't
  // collide on one color. Runs once per calendar (guarded by the presence of
  // an existing key), and the user can still overwrite it from the sidebar.
  useEffect(() => {
    const assigned = autoAssignSharedCalendarColors(calendars, sharedCalendarColors);
    for (const [key, color] of Object.entries(assigned)) {
      setSharedCalendarColor(key, color);
    }
  }, [calendars, sharedCalendarColors, setSharedCalendarColor]);

  // Company calendars the admin set (lib/company-calendars.ts): read-only,
  // shown under "Organisation"; hiding one is a synced setting of its own.
  const company = useCompanyCalendars(client);
  const hiddenCompanyCalendars = useSettingsStore((s) => s.hiddenCompanyCalendars);
  const shownCalendarIds = useMemo(() => {
    if (company.calendars.length === 0) return selectedCalendarIds;
    const hidden = new Set(company.hiddenIds);
    return [...selectedCalendarIds, ...company.calendars.map((c) => c.id).filter((id) => !hidden.has(id))];
  }, [selectedCalendarIds, company.calendars, company.hiddenIds]);
  const toggleShownCalendar = useCallback((calendarId: string) => {
    if (!isCompanyCalendarId(calendarId)) {
      toggleCalendarVisibility(calendarId);
      return;
    }
    const feedId = feedIdOf(calendarId);
    const hidden = Array.isArray(hiddenCompanyCalendars) ? hiddenCompanyCalendars : [];
    updateSetting('hiddenCompanyCalendars', hidden.includes(feedId) ? hidden.filter((id) => id !== feedId) : [...hidden, feedId]);
  }, [toggleCalendarVisibility, hiddenCompanyCalendars, updateSetting]);
  const companyEvents = useMemo(() => {
    if (!dateRange || company.events.length === 0) return [];
    const hidden = new Set(company.hiddenIds);
    return expandRecurringEvents(company.events.filter((e) => !Object.keys(e.calendarIds).some((id) => hidden.has(id))), dateRange.start, dateRange.end);
  }, [company.events, company.hiddenIds, dateRange]);

  const allCalendars = useMemo(() => {
    const withBirthdays = showBirthdayCalendar
      ? [...displayCalendars, createBirthdayCalendar(birthdayCalendarName, birthdayCalendarColor)]
      : displayCalendars;
    return company.calendars.length > 0 ? [...withBirthdays, ...company.calendars] : withBirthdays;
  }, [displayCalendars, showBirthdayCalendar, birthdayCalendarName, birthdayCalendarColor, company.calendars]);

  // What the user may change, by the rights of each event's calendar
  // (birthdays, subscriptions and read-only shares can't be changed).
  const editabilityContext = useMemo<EditabilityContext>(() => ({
    calendarsById: new Map(allCalendars.map((c) => [c.id, c])),
    userCalendarAddresses: currentUserEmails,
    isSubscriptionCalendar,
  }), [allCalendars, currentUserEmails, isSubscriptionCalendar]);
  const canEditEvent = useCallback(
    (event: CalendarEvent) => getEventEditability(event, editabilityContext) === "editable",
    [editabilityContext],
  );
  // An event the user can neither change nor answer can be copied into one
  // of their calendars instead (#1513).
  const canCopyToCalendar = useCallback(
    (event: CalendarEvent) => writableCalendars.length > 0 && getEventEditability(event, editabilityContext) === "read-only",
    [writableCalendars, editabilityContext],
  );

  const visibleEvents = useMemo(() => {
    const filtered = events.filter((e) => {
      if (!e.start || !e.calendarIds) return false;
      const calIds = Object.keys(e.calendarIds);
      return calIds.some((id) => selectedCalendarIds.includes(id));
    });
    const withCompany = companyEvents.length > 0 ? [...filtered, ...companyEvents] : filtered;
    if (showBirthdayCalendar && selectedCalendarIds.includes(BIRTHDAY_CALENDAR_ID)) {
      return [...withCompany, ...birthdayEvents];
    }
    return withCompany;
  }, [events, selectedCalendarIds, showBirthdayCalendar, birthdayEvents, companyEvents]);

  // The plugin drawing the task view's list, if one offers it.
  const pluginTaskView = usePluginTaskView();
  const hiddenTaskListIds = useCalendarStore((s) => s.hiddenTaskListIds);
  // The tasks the task list shows; plugin buttons in its toolbar act on them.
  const listedTaskIds = useMemo(
    () => filterTasksForList(taskStore.tasks, hiddenTaskListIds, taskStore.filter).map((task) => task.id),
    [taskStore.tasks, hiddenTaskListIds, taskStore.filter],
  );
  const taskPluginContext = useMemo(() => ({ taskIds: listedTaskIds }), [listedTaskIds]);

  // Tasks on the month, week and day grids follow the calendar filter like
  // the events do (#1107); tasks in task-only lists follow the task list tick.
  const calendarTasks = useMemo(() => {
    if (!enableCalendarTasks || !showTasksOnCalendar) return undefined;
    return filterTasksByCalendars(taskStore.tasks, selectedCalendarIds, calendars, hiddenTaskListIds);
  }, [enableCalendarTasks, showTasksOnCalendar, taskStore.tasks, selectedCalendarIds, calendars, hiddenTaskListIds]);

  useEffect(() => {
    const hiddenEvents = events.filter((event) => {
      if (!event.start || !event.calendarIds) {
        return true;
      }

      return !Object.keys(event.calendarIds).some((calendarId) => selectedCalendarIds.includes(calendarId));
    });

    if (hiddenEvents.length === 0) {
      return;
    }

    debug.log('calendar', 'Calendar visibility summary', {
      totalEvents: events.length,
      visibleEvents: visibleEvents.length,
      hiddenEvents: hiddenEvents.length,
      selectedCalendarIds,
      hiddenSamples: hiddenEvents.slice(0, 5).map((event) => ({
        id: event.id,
        originalId: event.originalId,
        title: event.title,
        calendarIds: event.calendarIds,
        originalCalendarIds: event.originalCalendarIds,
        accountId: event.accountId,
      })),
    });
  }, [events, selectedCalendarIds, visibleEvents]);

  return {
    searchResults, displayCalendars, shownCalendarIds, toggleShownCalendar, allCalendars,
    editabilityContext, canEditEvent, canCopyToCalendar, visibleEvents, pluginTaskView,
    hiddenTaskListIds, listedTaskIds, taskPluginContext, calendarTasks,
  };
}
