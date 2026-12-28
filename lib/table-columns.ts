import type { SortCriterion } from '@/lib/message-list-order';

/**
 * The columns the message list has as a table, with the width each starts at in pixels.
 * `sort`: what a click on its title sorts by; the server can't sort by the others.
 * `icon`: a narrow column whose title is an icon.
 */
export const TABLE_COLUMNS = {
  select: { width: 28, icon: true },
  thread: { width: 28, icon: true },
  star: { width: 28, icon: true, sort: 'starred' },
  attachment: { width: 28, icon: true },
  subject: { width: 320, sort: 'subject' },
  unread: { width: 28, icon: true, sort: 'unread' },
  correspondent: { width: 180, sort: 'from' },
  sender: { width: 180, sort: 'from' },
  recipient: { width: 180 },
  junk: { width: 28, icon: true },
  date: { width: 132, sort: 'receivedAt' },
  received: { width: 132, sort: 'receivedAt' },
  status: { width: 90 },
  size: { width: 72, sort: 'size' },
  tags: { width: 140 },
  account: { width: 140 },
  priority: { width: 80 },
  unreadCount: { width: 64 },
  total: { width: 64 },
  folder: { width: 120 },
  delete: { width: 28, icon: true },
} as const satisfies Record<string, { width: number; icon?: true; sort?: SortCriterion }>;

export type TableColumnId = keyof typeof TABLE_COLUMNS;
/** A column that is shown, at its place in the list. Without a width it has the one it starts at. */
export interface TableColumn { id: TableColumnId; width?: number }

export const TABLE_COLUMN_IDS = Object.keys(TABLE_COLUMNS) as TableColumnId[];

export const DEFAULT_TABLE_COLUMNS: TableColumn[] = (['thread', 'star', 'attachment', 'subject', 'unread', 'correspondent', 'junk', 'date'] as const).map((id) => ({ id }));

export const MIN_COLUMN_WIDTH = 40;
const MAX_COLUMN_WIDTH = 1200;

export const isIconColumn = (id: TableColumnId): boolean => 'icon' in TABLE_COLUMNS[id];
export const columnSort = (id: TableColumnId): SortCriterion | undefined => (TABLE_COLUMNS[id] as { sort?: SortCriterion }).sort;

/** Columns from storage or a theme: known ones, each once, with a width a column can have. Never none. */
export function readTableColumns(value: unknown): TableColumn[] {
  if (!Array.isArray(value)) return DEFAULT_TABLE_COLUMNS;
  const seen = new Set<string>();
  const columns = value.flatMap((entry: { id?: unknown; width?: unknown } | null): TableColumn[] => {
    const id = entry?.id;
    if (typeof id !== 'string' || !Object.prototype.hasOwnProperty.call(TABLE_COLUMNS, id) || seen.has(id)) return [];
    seen.add(id);
    const width = entry?.width;
    return [typeof width === 'number' && Number.isFinite(width) ? { id: id as TableColumnId, width: clampColumnWidth(width) } : { id: id as TableColumnId }];
  });
  return columns.length > 0 ? columns : DEFAULT_TABLE_COLUMNS;
}

/** Whether `value` is a list of columns as it stands, for a theme's manifest: nothing unknown, nothing twice, no width out of range. */
export function areTableColumns(value: unknown): boolean {
  if (!Array.isArray(value) || value.length === 0) return false;
  const read = readTableColumns(value);
  return read.length === value.length && read.every(({ id, width }, at) => id === value[at]?.id && width === value[at]?.width);
}

export function clampColumnWidth(width: number): number {
  return Math.round(Math.min(MAX_COLUMN_WIDTH, Math.max(MIN_COLUMN_WIDTH, width)));
}

/** The column that takes the room that is left: the subject, or without it the last one. Its width isn't the user's. */
export const isFillingColumn = (columns: readonly TableColumn[], id: TableColumnId): boolean =>
  id === (columns.some((column) => column.id === 'subject') ? 'subject' : columns.at(-1)?.id);

/**
 * The columns as a CSS grid, the same for the titles and the rows. The subject takes the
 * room that is left; in a narrow list the wide columns give way before anything is cut off.
 */
export function gridOfColumns(columns: readonly TableColumn[]): string {
  return columns.map(({ id, width }) => {
    const size = width ?? TABLE_COLUMNS[id].width;
    // The variable is for a theme.
    if (isIconColumn(id)) return `var(--list-icon-column, ${TABLE_COLUMNS[id].width}px)`;
    if (isFillingColumn(columns, id)) return `minmax(${Math.min(100, size)}px, 1fr)`;
    return `minmax(${Math.min(56, size)}px, ${size}px)`;
  }).join(' ');
}

/** `id` moved to the place `target` has, before or after it. */
export function moveColumn(columns: readonly TableColumn[], id: TableColumnId, target: TableColumnId, edge: 'before' | 'after'): TableColumn[] {
  const moved = columns.find((column) => column.id === id);
  if (!moved || id === target) return [...columns];
  const rest = columns.filter((column) => column.id !== id);
  const at = rest.findIndex((column) => column.id === target);
  if (at < 0) return [...columns];
  return [...rest.slice(0, at + (edge === 'after' ? 1 : 0)), moved, ...rest.slice(at + (edge === 'after' ? 1 : 0))];
}

/** Shown or not: a new one goes to the place it has among all of them. */
export function toggleColumn(columns: readonly TableColumn[], id: TableColumnId): TableColumn[] {
  if (columns.some((column) => column.id === id)) return columns.length > 1 ? columns.filter((column) => column.id !== id) : [...columns];
  const order = (column: TableColumnId) => TABLE_COLUMN_IDS.indexOf(column);
  const at = columns.findIndex((column) => order(column.id) > order(id));
  return at < 0 ? [...columns, { id }] : [...columns.slice(0, at), { id }, ...columns.slice(at)];
}
