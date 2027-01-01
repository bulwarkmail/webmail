// A plugin opening one of the user's tasks in Bulwark's task editor
// (api.ui.openTask): what a click on a task in the calendar's task list
// does. A plugin drawing the task view itself (the calendar-task-view slot)
// lists the tasks but cannot open one otherwise. The calendar opens it
// through the handler it sets while it is on screen; without one (another
// page) the request resolves to false. A task the calendar has not loaded
// resolves to false too.

import type { InstalledPlugin, Permission } from '../plugin-types';
import { readId, assertWithinRate } from './host-api-input';
import { needPermission } from './permissions';
import { latestHandler } from './latest-handler';

const METHOD = 'ui.openTask';

/** Either one lets a plugin open a task. */
export const OPEN_TASK_PERMISSIONS: readonly Permission[] = ['ui:tasks', 'tasks:read'];

/** At most this many a minute. */
export const TASK_OPENS_PER_MINUTE = 20;

/** Opens the task in the editor: true when it opened, false when the calendar does not have it. */
export type OpenTaskHandler = (taskId: string) => boolean;
export type OpenNewTaskHandler = (title?: string) => boolean;

// The calendars on screen, the latest mounted last; it takes the request.
const handlers = latestHandler<OpenTaskHandler>();
const newTaskHandlers = latestHandler<OpenNewTaskHandler>();

export const onOpenTask = handlers.add;
export const onOpenNewTask = newTaskHandlers.add;

/** Checks the request and opens the task: true when the editor opened, else false. */
export function requestOpenTask(plugin: InstalledPlugin, taskId: unknown): boolean {
  needPermission(plugin, ...OPEN_TASK_PERMISSIONS);
  const id = readId(taskId, METHOD, 'taskId');
  const handler = handlers.current();
  if (!handler) return false;
  assertWithinRate(METHOD, 'open-task', plugin.id, TASK_OPENS_PER_MINUTE, 'a minute');
  return handler(id);
}

/**
 * Opens a task through the calendar on screen, without a plugin's request:
 * for the host's own follow-up after it moved the tab to the task view.
 * False while no calendar is mounted or it has not loaded the task.
 */
export function openLoadedTask(taskId: string): boolean {
  const handler = handlers.current();
  return handler ? handler(taskId) : false;
}

/** Opens the new-task form on the mounted calendar/tasks screen, prefilled with `title`. */
export function openLoadedNewTask(title?: string): boolean {
  const handler = newTaskHandlers.current();
  return handler ? handler(title) : false;
}

/** Test helper. */
export const resetOpenTask = () => { handlers.clear(); newTaskHandlers.clear(); };
