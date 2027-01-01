import type { MouseEvent } from 'react';
import { buildCalendarPath, calendarEventLinkState } from '@/lib/deep-links';
import type { CalendarEvent } from '@/lib/jmap/types';
import { openLoadedNewTask, openLoadedTask } from '@/lib/plugin-sandbox/open-task';
import { navigateInApp } from '@/lib/plugin-sandbox/page-navigation';
import { isProShellUp } from '@/lib/pro-shell';
import { useAuthStore } from '@/stores/auth-store';

/** How long the task list may take to load the task after the app moved there. */
const TASK_WAIT_MS = 20_000;
const TASK_POLL_MS = 150;

/** Opens the event in the Calendar app, as a link to it does. */
export function openPanelEvent(event: CalendarEvent): void {
  navigateInApp(buildCalendarPath({ view: 'month', date: null, ...calendarEventLinkState(event, useAuthStore.getState().activeAccountId) }));
}

/** Opens the task in its editor: in the Tasks app where there is one, else in the calendar's task view. */
export async function openPanelTask(taskId: string, tasksApp: boolean): Promise<boolean> {
  if (!navigateInApp(tasksApp ? '/tasks' : '/calendar/tasks')) return false;
  const deadline = Date.now() + TASK_WAIT_MS;
  while (Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, TASK_POLL_MS));
    if (openLoadedTask(taskId)) return true;
  }
  return false;
}

/** Opens the new-task form prefilled with `title` when quick add has no own default list. */
export async function openPanelNewTask(title: string, tasksApp: boolean): Promise<boolean> {
  if (!navigateInApp(tasksApp ? '/tasks' : '/calendar/tasks')) return false;
  const deadline = Date.now() + TASK_WAIT_MS;
  while (Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, TASK_POLL_MS));
    if (openLoadedNewTask(title)) return true;
  }
  return false;
}

/** For a link to an app: in the Pro shell a plain click goes to its tab, where the router would leave the shell. */
export function openAppLink(event: MouseEvent, href: string): void {
  if (!isProShellUp() || event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
  if (navigateInApp(href)) event.preventDefault();
}
