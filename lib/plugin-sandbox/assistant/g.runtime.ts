// Area g of the assistant's host APIs, inside the plugin sandbox (see README.md).

import type { CallApi, RuntimeAdditions } from './runtime';
import type { TaskDeleteResult } from './g.types';

/** The methods this area adds to the plugin's api, by namespace. */
export function runtime(callApi: CallApi): RuntimeAdditions {
  return {
    tasks: {
      // Delete a task. Resolves to a token for undoDelete, or to no token
      // when the task can't be put back as it was (tasks:write).
      delete: (id: string) => callApi('tasks.delete', [id]) as Promise<TaskDeleteResult>,
      // Put back a task tasks.delete deleted, from its undo token (tasks:write).
      undoDelete: (undoToken: string) => callApi('tasks.undoDelete', [undoToken]) as Promise<{ id: string }>,
    },
  };
}
