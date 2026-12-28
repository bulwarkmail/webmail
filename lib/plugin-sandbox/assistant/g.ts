// Area g of the assistant's host APIs, host side (see README.md): deleting
// a task so it can be taken back, and opening a task from any page.
//
// Two existing calls are taken over here and keep their permission:
// tasks.delete now also returns an undo token, and ui.openTask now also
// works while the calendar is not on screen (it moves the tab to the task
// view first).

import type { InstalledPlugin } from '../../plugin-types';
import { WRITE_RATES, type ApiMethods } from '../api-method';
import type { AreaHostFeaturesG } from './g.types';

// Loaded on first use: it reaches the task and calendar stores, which
// register themselves with the settings store on import. host-features
// imports this file, and every view that offers plugin slots imports
// host-features.
const tasks = () => import('./g.tasks');
const open = () => import('./g.open');

/** This area's methods, joined into the host's method list. */
export const METHODS: ApiMethods = {
  'tasks.delete': { permission: 'tasks:write', rate: WRITE_RATES.tasks, run: async (plugin, args) => (await tasks()).doTasksDeleteWithUndo(plugin.id, args[0]) },
  'tasks.undoDelete': { permission: 'tasks:write', rate: WRITE_RATES.tasks, run: async (plugin, args) => (await tasks()).doTasksUndoDelete(plugin.id, args[0]) },
  // ui:tasks or tasks:read, checked per call (open-task.ts).
  'ui.openTask': { permission: null, run: async (plugin, args) => (await open()).doOpenTaskAnywhere(plugin, args[0]) },
};

/** This area's flags in api.host.features, right now. */
export function features(_plugin?: InstalledPlugin): AreaHostFeaturesG {
  return { taskUndo: true, openTaskAnywhere: true };
}
