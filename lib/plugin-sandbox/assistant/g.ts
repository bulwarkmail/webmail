// Area g of the assistant's host APIs, host side (see README.md): deleting
// a task so it can be taken back.
//
// One existing call is taken over here and keeps its permission:
// tasks.delete now also returns an undo token.

import type { InstalledPlugin, Permission } from '../../plugin-types';
import { NOT_MINE } from './not-mine';
import type { AreaHostFeaturesG } from './g.types';

/** Method → permission, joined into PERM_PER_METHOD. */
export const PERMS: Readonly<Record<string, Permission | null>> = {
  'tasks.delete': 'tasks:write',
  'tasks.undoDelete': 'tasks:write',
};

// Loaded on first use: it reaches the task and calendar stores, which
// register themselves with the settings store on import. host-features
// imports this file, and every view that offers plugin slots imports
// host-features.
const tasks = () => import('./g.tasks');

/** Runs a method of this area; NOT_MINE for any other. */
export async function dispatch(plugin: InstalledPlugin, method: string, args: unknown[]): Promise<unknown> {
  switch (method) {
    case 'tasks.delete': return (await tasks()).doTasksDeleteWithUndo(plugin.id, args[0]);
    case 'tasks.undoDelete': return (await tasks()).doTasksUndoDelete(plugin.id, args[0]);
    default: return NOT_MINE;
  }
}

/** This area's flags in api.host.features, right now. */
export function features(_plugin?: InstalledPlugin): AreaHostFeaturesG {
  return { taskUndo: true };
}
