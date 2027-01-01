import type { Calendar, CalendarTask, JcalProperty, JmapTaskICalendar } from '@/lib/jmap/types';
import { canCreateEventsIn } from '@/lib/calendar-editability';
import type { NestedTaskRow } from '@/lib/task-subtasks';

export const X_APPLE_SORT_ORDER = 'x-apple-sort-order';
/** Spacing between consecutive renumbered tasks (16 midpoint halvings before renumbering). */
export const TASK_ORDER_STEP = 65_536;
/** Stay inside signed 32-bit int so Apple Reminders, Tasks.org and Nextcloud Tasks all agree. */
export const MIN_TASK_SORT_ORDER = -2_147_483_648;
export const MAX_TASK_SORT_ORDER = 2_000_000_000;
const INT32_MAX = 2_147_483_647;

export type TaskSortOrder = 'default' | 'manual';

export type TaskOrderDropAnchor =
  | { afterId: string }
  | { beforeId: string };

export interface TaskSortOrderUpdate {
  task: CalendarTask;
  beforeOrder: number | null;
  afterOrder: number;
  beforeICalendar: JmapTaskICalendar | null | undefined;
  patch: Partial<CalendarTask>;
}

const INT_RE = /^-?\d+$/;

function isSortOrderProperty(prop: unknown): boolean {
  return Array.isArray(prop) && typeof prop[0] === 'string' && prop[0].toLowerCase() === X_APPLE_SORT_ORDER;
}

/**
 * Reads the integer `X-APPLE-SORT-ORDER` stored on a task's JSCalendar
 * `iCalendar.properties` (RFC 5545 / draft-ietf-calext-jscalendar-icalendar),
 * or null when the task has no valid manual sort order.
 */
export function getTaskSortOrder(task: Pick<CalendarTask, 'iCalendar'>): number | null {
  const props = task.iCalendar?.properties;
  if (!Array.isArray(props)) return null;
  for (const prop of props) {
    if (!isSortOrderProperty(prop)) continue;
    const raw = prop[3];
    if (typeof raw === 'number' && Number.isSafeInteger(raw)) return raw;
    if (typeof raw === 'string') {
      const trimmed = raw.trim();
      if (INT_RE.test(trimmed)) {
        const parsed = Number(trimmed);
        if (Number.isSafeInteger(parsed)) return parsed;
      }
    }
  }
  return null;
}

/**
 * Builds the minimal JMAP CalendarEvent/set patch that sets (or clears, when
 * null) `X-APPLE-SORT-ORDER` while keeping all other `iCalendar` properties,
 * `components` and `convertedProperties` intact.
 */
export function taskSortOrderPatch(
  task: Pick<CalendarTask, 'iCalendar'>,
  sortOrder: number | null,
): Partial<CalendarTask> {
  const existingProps: JcalProperty[] = Array.isArray(task.iCalendar?.properties)
    ? task.iCalendar.properties.filter((prop) => !isSortOrderProperty(prop))
    : [];
  const nextProps: JcalProperty[] = sortOrder === null
    ? existingProps
    : [...existingProps, [X_APPLE_SORT_ORDER, {}, 'unknown', String(Math.trunc(sortOrder))]];

  if (task.iCalendar && typeof task.iCalendar === 'object') {
    return { 'iCalendar/properties': nextProps } as unknown as Partial<CalendarTask>;
  }
  if (sortOrder === null) {
    return {};
  }
  return {
    iCalendar: {
      name: 'vtodo',
      properties: nextProps,
    },
  };
}

/** The primary task list id of a task, or '' when it belongs to no calendar. */
export function primaryTaskCalendarId(task: Pick<CalendarTask, 'calendarIds'>): string {
  for (const [id, present] of Object.entries(task.calendarIds ?? {})) {
    if (present) return id;
  }
  return '';
}

/** Whether a task's calendar(s) allow reordering (read-only / subscription / company lists do not). */
export function isTaskReorderable(
  task: Pick<CalendarTask, 'calendarIds'>,
  calendarsById: ReadonlyMap<string, Pick<Calendar, 'id' | 'myRights' | 'isCompany'>>,
  isSubscriptionCalendar?: (calendarId: string) => boolean,
): boolean {
  const calIds = Object.keys(task.calendarIds ?? {}).filter((id) => task.calendarIds[id]);
  if (calIds.length === 0) return false;
  return calIds.every((id) => {
    const cal = calendarsById.get(id);
    if (!cal || cal.isCompany) return false;
    return canCreateEventsIn(cal, isSubscriptionCalendar);
  });
}

/**
 * "My order" comparator: completed tasks stay at the bottom; numbered tasks come
 * first in ascending `X-APPLE-SORT-ORDER`, and tasks without a number follow
 * behind using `fallback` (today's default due-date/priority order).
 */
export function compareTasksByManualOrder(
  a: CalendarTask,
  b: CalendarTask,
  fallback: (x: CalendarTask, y: CalendarTask) => number,
): number {
  if (a.progress === 'completed' && b.progress !== 'completed') return 1;
  if (a.progress !== 'completed' && b.progress === 'completed') return -1;

  const aOrder = getTaskSortOrder(a);
  const bOrder = getTaskSortOrder(b);
  if (aOrder !== null && bOrder === null) return -1;
  if (aOrder === null && bOrder !== null) return 1;
  if (aOrder !== null && bOrder !== null && aOrder !== bOrder) {
    return aOrder - bOrder;
  }

  return fallback(a, b);
}

function makeUpdate(task: CalendarTask, afterOrder: number): TaskSortOrderUpdate {
  return {
    task,
    beforeOrder: getTaskSortOrder(task),
    afterOrder,
    beforeICalendar: task.iCalendar,
    patch: taskSortOrderPatch(task, afterOrder),
  };
}

/**
 * Computes the minimal `X-APPLE-SORT-ORDER` updates to move `movedTaskId` to
 * `toIndex` within its sibling group (`siblings` in current visible order).
 *
 * - Updates only the moved task when there is an integer gap between its
 *   neighbours (and preceding siblings already have strictly increasing numbers).
 * - Assigns numbers to unnumbered preceding siblings only when the moved task
 *   lands behind them; trailing unnumbered tasks stay unnumbered.
 * - Renumbers the needed prefix cleanly only when there is no room (adjacent
 *   integers, non-monotonic existing numbers, or values past MAX_TASK_SORT_ORDER).
 */
export function computeTaskOrderUpdates(
  siblings: CalendarTask[],
  movedTaskId: string,
  toIndex: number,
): TaskSortOrderUpdate[] {
  const fromIndex = siblings.findIndex((t) => t.id === movedTaskId);
  if (fromIndex < 0 || fromIndex === toIndex || toIndex < 0 || toIndex >= siblings.length) {
    return [];
  }

  const desired = [...siblings];
  const [moved] = desired.splice(fromIndex, 1);
  desired.splice(toIndex, 0, moved);

  const orders = desired.map((t) => getTaskSortOrder(t));

  // Find the furthest index after `toIndex` that already carries a number.
  let lastNumberedAfter = -1;
  for (let i = desired.length - 1; i > toIndex; i--) {
    if (orders[i] !== null) {
      lastNumberedAfter = i;
      break;
    }
  }

  // Check whether tasks strictly after `toIndex` are already valid as-is:
  // all numbered ones contiguous from toIndex + 1 and non-decreasing.
  // Existing duplicate numbers elsewhere do not force a renumber when the drop
  // slot itself has room.
  let afterValid = true;
  if (lastNumberedAfter !== -1) {
    let prev: number | null = null;
    for (let i = toIndex + 1; i <= lastNumberedAfter; i++) {
      const o = orders[i];
      if (o === null || (prev !== null && o < prev)) {
        afterValid = false;
        break;
      }
      prev = o;
    }
  }

  // Check whether tasks strictly before `toIndex` have all numbered ones
  // non-decreasing at the front, followed by zero or more unnumbered ones.
  let beforeValid = true;
  let firstUnnumberedBefore = toIndex;
  let lastNumBefore: number | null = null;
  for (let i = 0; i < toIndex; i++) {
    const o = orders[i];
    if (o === null) {
      if (firstUnnumberedBefore === toIndex) firstUnnumberedBefore = i;
    } else {
      if (firstUnnumberedBefore !== toIndex) {
        // A numbered task sits after an unnumbered one.
        beforeValid = false;
        break;
      }
      if (lastNumBefore !== null && o < lastNumBefore) {
        beforeValid = false;
        break;
      }
      lastNumBefore = o;
    }
  }

  if (beforeValid && afterValid) {
    const nextOrder = toIndex + 1 < desired.length ? orders[toIndex + 1] : null;
    const toAssignIndices: number[] = [];
    for (let i = firstUnnumberedBefore; i <= toIndex; i++) {
      toAssignIndices.push(i);
    }
    const count = toAssignIndices.length;
    const assigned = allocateBetween(lastNumBefore, nextOrder, count);
    if (assigned) {
      const updates: TaskSortOrderUpdate[] = [];
      for (let k = 0; k < count; k++) {
        const task = desired[toAssignIndices[k]];
        const afterOrder = assigned[k];
        if (getTaskSortOrder(task) !== afterOrder) {
          updates.push(makeUpdate(task, afterOrder));
        }
      }
      return updates;
    }
  }

  // No room (or existing numbers did not match the visible order): renumber the
  // needed prefix cleanly, keeping any trailing unnumbered tasks unnumbered.
  const lastNeeded = Math.max(toIndex, lastNumberedAfter);
  const updates: TaskSortOrderUpdate[] = [];
  for (let i = 0; i <= lastNeeded; i++) {
    const task = desired[i];
    const afterOrder = (i + 1) * TASK_ORDER_STEP;
    if (getTaskSortOrder(task) !== afterOrder) {
      updates.push(makeUpdate(task, afterOrder));
    }
  }
  return updates;
}

/**
 * Computes the minimal `X-APPLE-SORT-ORDER` updates to move `movedTaskId` to
 * the place named by `anchor` within `manualSiblings` (ALL siblings of the
 * same task list, parent and completion state, sorted in manual order: numbers
 * first, the rest behind in default order).
 *
 * Anchoring inside `manualSiblings` keeps an existing manual order intact when
 * dragging in "Due date" view, and keeps hidden siblings in place when dragging
 * under a filter (such as Pending or Overdue).
 */
export function computeTaskOrderUpdatesForAnchor(
  manualSiblings: CalendarTask[],
  movedTaskId: string,
  anchor: TaskOrderDropAnchor,
): TaskSortOrderUpdate[] {
  const fromIndex = manualSiblings.findIndex((t) => t.id === movedTaskId);
  if (fromIndex < 0) return [];

  const others = manualSiblings.filter((t) => t.id !== movedTaskId);
  let toIndex: number;
  if ('afterId' in anchor) {
    const anchorIdx = others.findIndex((t) => t.id === anchor.afterId);
    if (anchorIdx < 0) return [];
    toIndex = anchorIdx + 1;
  } else {
    const anchorIdx = others.findIndex((t) => t.id === anchor.beforeId);
    if (anchorIdx < 0) return [];
    toIndex = anchorIdx;
  }

  return computeTaskOrderUpdates(manualSiblings, movedTaskId, toIndex);
}

/**
 * Scroll delta (px) for one animation frame when dragging near the top or
 * bottom edge of a scrollable task list. Returns 0 in the middle zone.
 */
export function edgeScrollStep(
  clientY: number,
  top: number,
  bottom: number,
  dtMs = 16,
): number {
  const height = bottom - top;
  if (height <= 0) return 0;
  const zone = Math.min(56, height / 3);
  const scale = Math.min(3, Math.max(0.25, dtMs / 16));
  if (clientY < top + zone) {
    const intensity = Math.min(1.5, Math.max(0, (top + zone - clientY) / zone));
    return -Math.max(2, Math.round(intensity * 12 * scale));
  }
  if (clientY > bottom - zone) {
    const intensity = Math.min(1.5, Math.max(0, (clientY - (bottom - zone)) / zone));
    return Math.max(2, Math.round(intensity * 12 * scale));
  }
  return 0;
}

/**
 * Allocates `count` strictly increasing signed 32-bit integers in `(prev, next)`,
 * or returns null when there is no room (triggering a clean renumber).
 */
function allocateBetween(prev: number | null, next: number | null, count: number): number[] | null {
  if (count <= 0) return [];

  // Unbounded on both sides (all-unnumbered list).
  if (prev === null && next === null) {
    if (count * TASK_ORDER_STEP > MAX_TASK_SORT_ORDER) return null;
    return Array.from({ length: count }, (_, k) => (k + 1) * TASK_ORDER_STEP);
  }

  // Before the first numbered task (`next`).
  if (prev === null && next !== null) {
    if (next > INT32_MAX) {
      // External app wrote >32-bit number: place clean positive 32-bit values before it.
      if (count * TASK_ORDER_STEP > MAX_TASK_SORT_ORDER) return null;
      return Array.from({ length: count }, (_, k) => (k + 1) * TASK_ORDER_STEP);
    }
    if (next >= count) {
      if (count === 1) {
        if (next >= TASK_ORDER_STEP) return [next - TASK_ORDER_STEP];
        if (next >= 2) return [Math.floor(next / 2)];
        return [0];
      }
      const step = Math.min(TASK_ORDER_STEP, Math.floor(next / (count + 1)));
      if (step >= 1 && next - count * step >= 0) {
        const start = next - count * step;
        return Array.from({ length: count }, (_, k) => start + k * step);
      }
    }
    // Negative or near-zero `next`: step downward inside signed 32-bit range.
    if (next < MIN_TASK_SORT_ORDER + count) return null;
    const room = next - MIN_TASK_SORT_ORDER;
    const step = Math.min(TASK_ORDER_STEP, Math.floor(room / count));
    if (step < 1) return null;
    return Array.from({ length: count }, (_, k) => next - (count - k) * step);
  }

  // After the last numbered task (`prev`).
  if (prev !== null && next === null) {
    if (prev < MIN_TASK_SORT_ORDER) {
      // External app wrote <-2^31 number: place clean positive 32-bit values after it.
      if (count * TASK_ORDER_STEP > MAX_TASK_SORT_ORDER) return null;
      return Array.from({ length: count }, (_, k) => (k + 1) * TASK_ORDER_STEP);
    }
    if (prev + count * TASK_ORDER_STEP > MAX_TASK_SORT_ORDER) return null;
    return Array.from({ length: count }, (_, k) => prev + (k + 1) * TASK_ORDER_STEP);
  }

  // Strictly between `prev` and `next`, clamped to signed 32-bit integers so
  // arithmetic never overflows float64 and written numbers stay 32-bit safe.
  if (prev !== null && next !== null) {
    if (prev >= INT32_MAX || next <= MIN_TASK_SORT_ORDER) return null;
    const lo = Math.max(MIN_TASK_SORT_ORDER, prev + 1);
    const hi = Math.min(INT32_MAX, next - 1);
    const available = hi - lo + 1;
    if (available < count) return null;
    if (count === 1) {
      return [lo + Math.floor((hi - lo) / 2)];
    }
    const range = hi - lo + 2;
    const out: number[] = [];
    for (let k = 0; k < count; k++) {
      out.push((lo - 1) + Math.floor(((k + 1) * range) / (count + 1)));
    }
    return out;
  }

  return null;
}

export interface TaskListSection {
  calendarId: string;
  calendar: Calendar | null;
  rows: NestedTaskRow[];
}

/**
 * Groups nested task rows by their top-level task's list when multiple task
 * lists are shown in "My order", keeping each parent together with its
 * subtasks and ordering sections by the calendars' display order.
 */
export function groupNestedTasksByList(
  rows: NestedTaskRow[],
  calendars: Calendar[],
): { sections: TaskListSection[]; showHeaders: boolean } {
  const byCal = new Map<string, NestedTaskRow[]>();
  let currentCalId = '';
  for (const row of rows) {
    if (row.depth === 0) {
      currentCalId = primaryTaskCalendarId(row.task);
    }
    const list = byCal.get(currentCalId);
    if (list) list.push(row);
    else byCal.set(currentCalId, [row]);
  }

  if (byCal.size <= 1) {
    const onlyId = byCal.keys().next().value ?? '';
    const onlyCal = calendars.find((c) => c.id === onlyId) ?? null;
    return {
      sections: rows.length > 0 ? [{ calendarId: onlyId, calendar: onlyCal, rows }] : [],
      showHeaders: false,
    };
  }

  const calOrder = new Map(calendars.map((c, idx) => [c.id, idx]));
  const calById = new Map(calendars.map((c) => [c.id, c]));
  const sections: TaskListSection[] = [...byCal.entries()]
    .sort(([a], [b]) => (calOrder.get(a) ?? Number.MAX_SAFE_INTEGER) - (calOrder.get(b) ?? Number.MAX_SAFE_INTEGER))
    .map(([calendarId, sectionRows]) => ({
      calendarId,
      calendar: calById.get(calendarId) ?? null,
      rows: sectionRows,
    }));

  return { sections, showHeaders: true };
}
