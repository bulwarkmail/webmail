// Area g of the assistant's host APIs, host side (see README.md): deleting
// a task so it can be taken back, and opening a task from any page.
//
// Two existing calls are taken over here and keep their permission:
// tasks.delete now also returns an undo token, and ui.openTask now also
// works while the calendar is not on screen (it moves the tab to the task
// view first).

import type { InstalledPlugin, Permission } from '../../plugin-types';
import { NOT_MINE } from './not-mine';
import type { AreaHostFeaturesG } from './g.types';

/** Method → permission, joined into PERM_PER_METHOD. */
export const PERMS: Readonly<Record<string, Permission | null>> = {
  'tasks.delete': 'tasks:write',
  'tasks.undoDelete': 'tasks:write',
  // ui:tasks or tasks:read, checked per call (open-task.ts).
  'ui.openTask': null,
};

// Loaded on first use: it reaches the task and calendar stores, which
// register themselves with the settings store on import. host-features
// imports this file, and every view that offers plugin slots imports
// host-features.
const tasks = () => import('./g.tasks');
const open = () => import('./g.open');

/** Runs a method of this area; NOT_MINE for any other. */
export async function dispatch(plugin: InstalledPlugin, method: string, args: unknown[]): Promise<unknown> {
  switch (method) {
    case 'tasks.delete': return (await tasks()).doTasksDeleteWithUndo(plugin.id, args[0]);
    case 'tasks.undoDelete': return (await tasks()).doTasksUndoDelete(plugin.id, args[0]);
    case 'ui.openTask': return (await open()).doOpenTaskAnywhere(plugin, args[0]);
    default: return NOT_MINE;
  }
}

/** This area's flags in api.host.features, right now. */
export function features(_plugin?: InstalledPlugin): AreaHostFeaturesG {
  return { taskUndo: true, openTaskAnywhere: true };
}
