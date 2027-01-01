import { describe, it, expect } from 'vitest';
import type { Calendar, CalendarTask } from '@/lib/jmap/types';
import { applyPatchObject } from '@/lib/jmap/patch-object';
import { filterTasksForList } from '@/lib/calendar-tasks';
import { nestTasks } from '@/lib/task-subtasks';
import {
  TASK_ORDER_STEP,
  MAX_TASK_SORT_ORDER,
  getTaskSortOrder,
  taskSortOrderPatch,
  computeTaskOrderUpdates,
  groupNestedTasksByList,
  isTaskReorderable,
} from '@/lib/task-order';

function makeTask(id: string, overrides: Partial<CalendarTask> = {}): CalendarTask {
  return {
    id,
    uid: `uid-${id}`,
    '@type': 'Task',
    calendarIds: { cal1: true },
    title: `Task ${id}`,
    description: '',
    due: null,
    start: null,
    duration: null,
    timeZone: null,
    showWithoutTime: true,
    progress: 'needs-action',
    priority: 0,
    privacy: 'public',
    keywords: null,
    categories: null,
    color: null,
    created: '2026-12-20T00:00:00Z',
    updated: '2026-12-20T00:00:00Z',
    recurrenceRules: null,
    alerts: null,
    relatedTo: null,
    ...overrides,
  };
}

function withOrder(task: CalendarTask, order: number, extraProps: Array<[string, Record<string, unknown>, string, string]> = []): CalendarTask {
  return {
    ...task,
    iCalendar: {
      name: 'vtodo',
      properties: [...extraProps, ['x-apple-sort-order', {}, 'unknown', String(order)]],
    },
  };
}

describe('getTaskSortOrder & taskSortOrderPatch', () => {
  it('reads X-APPLE-SORT-ORDER from iCalendar.properties regardless of case or numeric type', () => {
    expect(getTaskSortOrder(makeTask('a'))).toBeNull();
    expect(getTaskSortOrder(withOrder(makeTask('a'), 123456))).toBe(123456);
    expect(getTaskSortOrder(makeTask('a', {
      iCalendar: { name: 'vtodo', properties: [['X-APPLE-SORT-ORDER', {}, 'integer', 42]] },
    }))).toBe(42);
    expect(getTaskSortOrder(makeTask('a', {
      iCalendar: { name: 'vtodo', properties: [['x-apple-sort-order', {}, 'unknown', 'not-a-number']] },
    }))).toBeNull();
  });

  it('creates iCalendar when absent and patches iCalendar/properties while keeping unrelated X- properties', () => {
    const plain = makeTask('a');
    const createPatch = taskSortOrderPatch(plain, 65536);
    expect(createPatch).toEqual({
      iCalendar: { name: 'vtodo', properties: [['x-apple-sort-order', {}, 'unknown', '65536']] },
    });

    const withExtra = withOrder(makeTask('b'), 100, [['x-extra-keep', {}, 'unknown', 'hello']]);
    const updatePatch = taskSortOrderPatch(withExtra, 200);
    expect(updatePatch).toEqual({
      'iCalendar/properties': [
        ['x-extra-keep', {}, 'unknown', 'hello'],
        ['x-apple-sort-order', {}, 'unknown', '200'],
      ],
    });
    const applied = applyPatchObject(withExtra, updatePatch) as CalendarTask;
    expect(getTaskSortOrder(applied)).toBe(200);
    expect(applied.iCalendar?.properties).toContainEqual(['x-extra-keep', {}, 'unknown', 'hello']);
    expect(applied.iCalendar?.name).toBe('vtodo');

    const clearPatch = taskSortOrderPatch(withExtra, null);
    expect(clearPatch).toEqual({
      'iCalendar/properties': [['x-extra-keep', {}, 'unknown', 'hello']],
    });
    expect(taskSortOrderPatch(plain, null)).toEqual({});
  });
});

describe('computeTaskOrderUpdates', () => {
  it('writes only the moved task when there is an integer gap between neighbours', () => {
    const a = withOrder(makeTask('a'), 100);
    const b = withOrder(makeTask('b'), 200);
    const c = withOrder(makeTask('c'), 300);

    const updates = computeTaskOrderUpdates([a, b, c], 'c', 1);
    expect(updates).toHaveLength(1);
    expect(updates[0].task.id).toBe('c');
    expect(updates[0].beforeOrder).toBe(300);
    expect(updates[0].afterOrder).toBe(150);
  });

  it('writes only the moved task when moving before the first or after the last numbered task', () => {
    const a = withOrder(makeTask('a'), 820_454_400);
    const b = withOrder(makeTask('b'), 820_454_500);

    const toTop = computeTaskOrderUpdates([a, b], 'b', 0);
    expect(toTop).toHaveLength(1);
    expect(toTop[0].afterOrder).toBe(820_454_400 - TASK_ORDER_STEP);

    const toBottom = computeTaskOrderUpdates([a, b], 'a', 1);
    expect(toBottom).toHaveLength(1);
    expect(toBottom[0].afterOrder).toBe(820_454_500 + TASK_ORDER_STEP);
  });

  it('numbers only the moved task when dragging an unnumbered task to the top of unnumbered tasks', () => {
    const a = makeTask('a');
    const b = makeTask('b');
    const c = makeTask('c');

    const updates = computeTaskOrderUpdates([a, b, c], 'c', 0);
    expect(updates.map((u) => [u.task.id, u.afterOrder])).toEqual([['c', TASK_ORDER_STEP]]);
  });

  it('numbers only the minimal prefix when moving behind unnumbered tasks, leaving trailing tasks unnumbered', () => {
    const a = makeTask('a');
    const b = makeTask('b');
    const c = makeTask('c');

    const updates = computeTaskOrderUpdates([a, b, c], 'c', 1);
    expect(updates.map((u) => [u.task.id, u.afterOrder])).toEqual([
      ['a', TASK_ORDER_STEP],
      ['c', TASK_ORDER_STEP * 2],
    ]);
  });

  it('renumbers the needed prefix when there is no integer room between adjacent neighbours', () => {
    const a = withOrder(makeTask('a'), 100);
    const b = withOrder(makeTask('b'), 101);
    const c = withOrder(makeTask('c'), 200);
    const d = makeTask('d'); // trailing unnumbered

    const updates = computeTaskOrderUpdates([a, b, c, d], 'c', 1);
    expect(updates.map((u) => [u.task.id, u.afterOrder])).toEqual([
      ['a', TASK_ORDER_STEP],
      ['c', TASK_ORDER_STEP * 2],
      ['b', TASK_ORDER_STEP * 3],
    ]);
    // d stayed unnumbered.
    expect(updates.find((u) => u.task.id === 'd')).toBeUndefined();
  });

  it('renumbers when appending past MAX_TASK_SORT_ORDER or before 0', () => {
    const zero = withOrder(makeTask('z'), 0);
    const one = withOrder(makeTask('o'), 1);
    const beforeZero = computeTaskOrderUpdates([zero, one], 'o', 0);
    expect(beforeZero.map((u) => [u.task.id, u.afterOrder])).toEqual([
      ['o', TASK_ORDER_STEP],
      ['z', TASK_ORDER_STEP * 2],
    ]);

    const huge = withOrder(makeTask('h'), MAX_TASK_SORT_ORDER);
    const first = withOrder(makeTask('f'), 10);
    const afterHuge = computeTaskOrderUpdates([first, huge], 'f', 1);
    expect(afterHuge.map((u) => [u.task.id, u.afterOrder])).toEqual([
      ['h', TASK_ORDER_STEP],
      ['f', TASK_ORDER_STEP * 2],
    ]);
  });

  it('renumbers to match visible order when dragging from due-date sort over mismatched existing numbers', () => {
    // Visible due-date order is [a, b, c], but old manual numbers were a=300, b=100, c=200.
    const a = withOrder(makeTask('a'), 300);
    const b = withOrder(makeTask('b'), 100);
    const c = withOrder(makeTask('c'), 200);

    const updates = computeTaskOrderUpdates([a, b, c], 'c', 0);
    expect(updates.map((u) => [u.task.id, u.afterOrder])).toEqual([
      ['c', TASK_ORDER_STEP],
      ['a', TASK_ORDER_STEP * 2],
      ['b', TASK_ORDER_STEP * 3],
    ]);
  });
});

describe('filterTasksForList manual vs default sort', () => {
  it('orders numbered tasks ascending, unnumbered tasks behind in default order, and completed at the bottom', () => {
    const tasks = [
      makeTask('done', { progress: 'completed', due: '2026-12-01', iCalendar: { name: 'vtodo', properties: [['x-apple-sort-order', {}, 'unknown', '1']] } }),
      makeTask('unnumbered-later', { due: '2026-12-20' }),
      makeTask('unnumbered-sooner', { due: '2026-12-10' }),
      withOrder(makeTask('second', { due: '2026-12-05' }), 200),
      withOrder(makeTask('first', { due: '2026-12-30' }), 100),
    ];

    expect(filterTasksForList(tasks, [], 'all', 'UTC', 'default').map((t) => t.id)).toEqual([
      'second', 'unnumbered-sooner', 'unnumbered-later', 'first', 'done',
    ]);
    expect(filterTasksForList(tasks, [], 'all', 'UTC', 'manual').map((t) => t.id)).toEqual([
      'first', 'second', 'unnumbered-sooner', 'unnumbered-later', 'done',
    ]);
  });
});

describe('groupNestedTasksByList & isTaskReorderable', () => {
  it('hides section headers for one list and groups by calendar order with subtasks attached for multiple lists', () => {
    const calendars = [
      { id: 'cal1', name: 'Personal' },
      { id: 'cal2', name: 'Work' },
    ] as Calendar[];
    const parent = makeTask('p', { calendarIds: { cal2: true } });
    const child = makeTask('sub', {
      calendarIds: { cal2: true },
      relatedTo: { [parent.uid]: { '@type': 'Relation', relation: { parent: true } } },
    });
    const other = makeTask('o', { calendarIds: { cal1: true } });

    const single = groupNestedTasksByList(nestTasks([parent, child]), calendars);
    expect(single.showHeaders).toBe(false);
    expect(single.sections).toHaveLength(1);

    const multi = groupNestedTasksByList(nestTasks([parent, child, other]), calendars);
    expect(multi.showHeaders).toBe(true);
    expect(multi.sections.map((s) => s.calendarId)).toEqual(['cal1', 'cal2']);
    expect(multi.sections[1].rows.map((r) => r.task.id)).toEqual(['p', 'sub']);
  });

  it('disallows reordering on read-only, subscription, and company calendars', () => {
    const rw = { id: 'rw', myRights: { mayWriteAll: true, mayWriteOwn: true } } as unknown as Calendar;
    const ro = { id: 'ro', myRights: { mayWriteAll: false, mayWriteOwn: false } } as unknown as Calendar;
    const sub = { id: 'sub', myRights: { mayWriteAll: true, mayWriteOwn: true } } as unknown as Calendar;
    const corp = { id: 'corp', isCompany: true, myRights: { mayWriteAll: true, mayWriteOwn: true } } as unknown as Calendar;
    const map = new Map([rw, ro, sub, corp].map((c) => [c.id, c]));
    const isSub = (id: string) => id === 'sub';

    expect(isTaskReorderable(makeTask('1', { calendarIds: { rw: true } }), map, isSub)).toBe(true);
    expect(isTaskReorderable(makeTask('2', { calendarIds: { ro: true } }), map, isSub)).toBe(false);
    expect(isTaskReorderable(makeTask('3', { calendarIds: { sub: true } }), map, isSub)).toBe(false);
    expect(isTaskReorderable(makeTask('4', { calendarIds: { corp: true } }), map, isSub)).toBe(false);
  });
});
