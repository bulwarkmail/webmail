// Area g of the assistant's host APIs: deleting a task so it can be taken
// back (tasks.delete with an undo token, tasks.undoDelete).

import type { IJMAPClient } from '../../jmap/client-interface';
import type { CalendarTask } from '../../jmap/types';
import { useTaskStore } from '@/stores/task-store';
import { doTasksDelete } from '../host-api-calendar';
import { readId, sessionClient } from '../host-api-input';
import { issueUndoToken, undoAccount, withUndoToken } from './c.undo';
import type { TaskDeleteResult } from './g.types';

/** What the server sets itself, and the app's own fields: left out when the task is created again. */
const NOT_RECREATED = [
  'id', 'created', 'updated', 'progressUpdated', 'originalId', 'accountId', 'isShared', 'localAccountId',
  'recurrenceId', 'seriesId',
] as const;

/** The task as the server holds it now, or null when it can't be read. */
async function serverTask(client: IJMAPClient, id: string): Promise<CalendarTask | null> {
  try {
    return (await client.getCalendarTask?.(id)) ?? null;
  } catch {
    return null;
  }
}

/**
 * A single task of the user's own account: the only kind an undo can put
 * back as it was. A repeating task, one occurrence of it, a task of a
 * calendar someone shared and a task of another login are not.
 */
function restorable(task: CalendarTask | null, id: string): task is CalendarTask {
  return !!task && task.id === id && !task.isShared && !task.accountId && !task.localAccountId
    && !task.recurrenceId && !task.seriesId
    && !(task.recurrenceRules && task.recurrenceRules.length > 0)
    && !(task.recurrenceOverrides && Object.keys(task.recurrenceOverrides).length > 0);
}

/**
 * tasks.delete as before, and now with an undo token for a single task of
 * the user's own account. The host keeps the copy as the server held it;
 * undoDelete creates it again with the same uid. Resolves to no token when
 * the task can't be put back as it was, or another plugin stopped the
 * delete.
 */
export async function doTasksDeleteWithUndo(pluginId: string, idArg: unknown): Promise<TaskDeleteResult> {
  const method = 'tasks.delete';
  const id = readId(idArg, method);
  const client = sessionClient(method);
  // Whose task it is (a shared calendar's, another login's) the list's copy
  // says; what comes back on undo is the server's copy.
  const listed = useTaskStore.getState().tasks.find((t) => t.id === id);
  const task = listed && !restorable(listed, id) ? null : await serverTask(client, id);
  if (!restorable(task, id)) {
    await doTasksDelete(id);
    return { undoToken: null };
  }
  // In the list while it is deleted, so plugins that watch deletes get its title.
  if (!listed) useTaskStore.setState((s) => ({ tasks: [...s.tasks, task] }));
  const deleted = await useTaskStore.getState().deleteTask(client, id);
  if (!deleted) {
    // Another plugin stopped it: the list is as it was.
    if (!listed) useTaskStore.setState((s) => ({ tasks: s.tasks.filter((t) => t.id !== id) }));
    return { undoToken: null };
  }
  const copy: Record<string, unknown> = { ...task };
  for (const key of NOT_RECREATED) delete copy[key];
  return { undoToken: issueUndoToken(pluginId, undoAccount(client), 'task', copy) };
}

/**
 * Puts back a task tasks.delete deleted, from the host's copy. When it
 * can't be created (another plugin stopped it, the server refused) the
 * token stays for another try.
 */
export async function doTasksUndoDelete(pluginId: string, tokenArg: unknown): Promise<{ id: string }> {
  const method = 'tasks.undoDelete';
  const client = sessionClient(method);
  return withUndoToken<Partial<CalendarTask>, { id: string }>(method, pluginId, undoAccount(client), 'task', tokenArg, async (copy) => {
    const created = await useTaskStore.getState().createTask(client, copy);
    if (!created) throw new Error(`${method}: the task was not created again`);
    return { id: created.id };
  });
}
