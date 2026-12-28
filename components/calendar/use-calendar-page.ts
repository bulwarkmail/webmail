"use client";

import { type CalendarAppProps, useCalendarShell } from "@/components/calendar/use-calendar-shell";
import { useCalendarData, useCalendarIdentity } from "@/components/calendar/use-calendar-data";
import { useCalendarViewMode } from "@/components/calendar/use-calendar-view-mode";
import { useCalendarEditors, useCalendarOpenEditors, useCalendarDismissal, useCalendarReturn } from "@/components/calendar/use-calendar-editors";
import { useCalendarLoading, useCalendarAccess, useCalendarRefresh } from "@/components/calendar/use-calendar-loading";
import { useCalendarNavigation, useCalendarPane, useCalendarWindow } from "@/components/calendar/use-calendar-navigation";
import { useCalendarTaskActions } from "@/components/calendar/use-calendar-task-actions";
import { useCalendarDetails, useCalendarAnswers } from "@/components/calendar/use-calendar-details";
import { useCalendarLinks, useCalendarWebcal } from "@/components/calendar/use-calendar-links";
import { useCalendarSave, useCalendarMutations } from "@/components/calendar/use-calendar-save";
import { useCalendarCreate } from "@/components/calendar/use-calendar-create";
import { useCalendarEventActions } from "@/components/calendar/use-calendar-event-actions";
import { useCalendarCommands } from "@/components/calendar/use-calendar-commands";
import { useCalendarVisibility } from "@/components/calendar/use-calendar-visibility";

export function useCalendarPage(props: CalendarAppProps) {
  const shell = useCalendarShell(props);
  const data = useCalendarData();
  const mode = useCalendarViewMode(shell, data);
  const identity = useCalendarIdentity(shell);
  const editors = useCalendarEditors(shell, data);
  const pane = useCalendarPane();
  // The redirect check runs first: it has to see a pending webcal link
  // before the webcal hook takes it, or it leaves for mail.
  useCalendarAccess(shell, data, editors);
  const webcal = useCalendarWebcal(shell, data, editors);
  const dateWindow = useCalendarWindow(data, mode, editors);
  const loading = useCalendarLoading(shell, data, mode, dateWindow);
  const navigation = useCalendarNavigation(shell, data, mode, editors, pane, dateWindow);
  const openEditors = useCalendarOpenEditors(shell, data, editors);
  const tasks = useCalendarTaskActions(shell, data, editors, openEditors);
  const details = useCalendarDetails(shell, data, editors, openEditors, mode);
  const links = useCalendarLinks(shell, data, mode, identity, editors, dateWindow, openEditors);
  const dismissal = useCalendarDismissal(shell, editors, openEditors, details, links);
  const refresh = useCalendarRefresh(shell, data, mode, loading);
  const save = useCalendarSave(shell, data, identity, editors, dateWindow, refresh);
  const create = useCalendarCreate(shell, data, mode, identity, editors, openEditors, details, save);
  const mutations = useCalendarMutations(shell, data, identity, editors, details, tasks, save);
  const actions = useCalendarEventActions(shell, data, identity, editors, dateWindow, openEditors, details, create, mutations);
  useCalendarReturn(shell, data, editors, openEditors, details, actions);
  const commands = useCalendarCommands(shell, data, mode, editors, navigation, openEditors, links, refresh, create);
  const visible = useCalendarVisibility(shell, data, identity, editors, dateWindow, create);
  const answers = useCalendarAnswers(shell, data, identity, editors, details, mutations, visible);
  return {
    shell, data, mode, identity, editors, pane, webcal, dateWindow, loading, navigation, openEditors,
    tasks, details, links, dismissal, refresh, save, create, mutations, actions, commands, visible,
    answers,
  };
}

export type CalendarPage = ReturnType<typeof useCalendarPage>;
