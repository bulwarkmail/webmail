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
  /**
   * ui.openTask works from any page: where the calendar is not on screen
   * the tab moves to the task view and the task opens there. Missing
   * (false) on webmails before it, where the call resolves to false then.
   */
  openTaskAnywhere?: boolean;
}

/** What tasks.delete returns now: a token for tasks.undoDelete, or null when the task can't be put back as it was. */
export interface TaskDeleteResult {
  undoToken: string | null;
}
