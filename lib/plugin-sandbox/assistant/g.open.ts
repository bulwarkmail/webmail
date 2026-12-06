// Area g of the assistant's host APIs: opening a task from any page
// (ui.openTask). The call as it was opens a task only while the calendar is
// on screen and has loaded it, which is all a plugin drawing the task view
// needs. A plugin elsewhere (the assistant next to a message) gets the same
// result in two steps here: the tab moves to the task view, and the task
// opens in the editor once the calendar there has loaded it.

import type { InstalledPlugin } from '../../plugin-types';
import { openLoadedTask, requestOpenTask } from '../open-task';
import { requestCalendarView } from '../calendar-navigation';

/**
 * How long the task view may take to load the task after the tab moved
 * there: the calendar's code and the task list both come over the network.
 */
export const OPEN_TASK_WAIT_MS = 20_000;
const OPEN_TASK_POLL_MS = 150;

/**
 * Opens the task in Bulwark's task editor: at once when the calendar on
 * screen has it, else in the task view the tab moves to. Resolves to true
 * when the editor opened, false when the task view could not be opened
 * (tasks turned off, no router yet) or does not have the task in time.
 * Permission (ui:tasks or tasks:read) and rate are checked as before.
 */
export async function doOpenTaskAnywhere(plugin: InstalledPlugin, taskId: unknown): Promise<boolean> {
  if (requestOpenTask(plugin, taskId)) return true;
  if (!requestCalendarView(plugin, { view: 'tasks' })) return false;
  const id = taskId as string;
  const deadline = Date.now() + OPEN_TASK_WAIT_MS;
  for (;;) {
    await new Promise((resolve) => setTimeout(resolve, OPEN_TASK_POLL_MS));
    if (openLoadedTask(id)) return true;
    if (Date.now() >= deadline) return false;
  }
}
