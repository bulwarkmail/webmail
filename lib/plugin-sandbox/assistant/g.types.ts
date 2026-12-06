// Area g of the assistant's host APIs: its permissions, its flags in
// api.host.features and the shapes its calls return (see README.md). Pure:
// no imports from the app.

/** Permissions this area adds to ALL_PERMISSIONS: none, its calls use tasks:write. */
export const PERMISSIONS = [] as const;

/** Flags this area adds to api.host.features (missing on older hosts). */
export interface AreaHostFeaturesG {
  /**
   * tasks.delete returns an undo token and tasks.undoDelete puts the task
   * back as it was. Missing (false) on webmails before it, where
   * tasks.delete resolves to nothing.
   */
  taskUndo?: boolean;
}

/** What tasks.delete returns now: a token for tasks.undoDelete, or null when the task can't be put back as it was. */
export interface TaskDeleteResult {
  undoToken: string | null;
}
