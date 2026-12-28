/**
 * The file list's columns: select, name, then modified and size where there is
 * room, then the row actions. By the width of the list (`@container` on what
 * holds it) and not of the window, as it may stand in one half of it. A narrow
 * list drops the size first, then the date. A plain module, so the page
 * skeleton (components/boot-skeleton/files-skeleton.tsx) lays its rows out on
 * the same grid as FileListView without importing a client component.
 */
export const FILE_LIST_COLUMNS =
  "grid grid-cols-[auto_minmax(0,1fr)_auto] @min-[34rem]:grid-cols-[auto_minmax(0,1fr)_7rem_auto] @min-[44rem]:grid-cols-[auto_minmax(0,1fr)_9rem_5.5rem_auto] items-center gap-x-3";
/** The date's cell in each row. */
export const FILE_DATE_CELL = "hidden @min-[34rem]:block";
/** The size's cell in each row. */
export const FILE_SIZE_CELL = "hidden @min-[44rem]:block";
