import { describe, it, expect, vi } from 'vitest';
import type { Calendar, CalendarTask } from '@/lib/jmap/types';
import { applyPatchObject } from '@/lib/jmap/patch-object';
import { filterTasksForList } from '@/lib/calendar-tasks';
import { nestTasks } from '@/lib/task-subtasks';
import { CalendarSteps, isPartialTaskUpdateError } from '@/lib/jmap/calendars';
import type { ClientHost } from '@/lib/jmap/client-host';
import {
  TASK_ORDER_STEP,
  MIN_TASK_SORT_ORDER,
  MAX_TASK_SORT_ORDER,
  getTaskSortOrder,
  taskSortOrderPatch,
  computeTaskOrderUpdates,
  computeTaskOrderUpdatesForAnchor,
  edgeScrollStep,
  groupNestedTasksByList,
  isTaskReorderable,
} from '@/lib/task-order';
import { hydrateTaskSortOrders } from '@/lib/store/calendar/records';
import type { SyncContext } from '@/lib/store/area';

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

  it('writes 1 update before 0 or negative numbers and renumbers only at MIN_TASK_SORT_ORDER or past MAX_TASK_SORT_ORDER', () => {
    const neg = withOrder(makeTask('n'), -1000);
    const pos = withOrder(makeTask('p'), 100_000);
    const beforeNeg = computeTaskOrderUpdates([neg, pos], 'p', 0);
    expect(beforeNeg.map((u) => [u.task.id, u.afterOrder])).toEqual([['p', -1000 - TASK_ORDER_STEP]]);

    const minInt = withOrder(makeTask('m'), MIN_TASK_SORT_ORDER);
    const next = withOrder(makeTask('x'), 1);
    const beforeMin = computeTaskOrderUpdates([minInt, next], 'x', 0);
    expect(beforeMin.map((u) => [u.task.id, u.afterOrder])).toEqual([
      ['x', TASK_ORDER_STEP],
      ['m', TASK_ORDER_STEP * 2],
    ]);

    const huge = withOrder(makeTask('h'), MAX_TASK_SORT_ORDER);
    const first = withOrder(makeTask('f'), 10);
    const afterHuge = computeTaskOrderUpdates([first, huge], 'f', 1);
    expect(afterHuge.map((u) => [u.task.id, u.afterOrder])).toEqual([
      ['h', TASK_ORDER_STEP],
      ['f', TASK_ORDER_STEP * 2],
    ]);
  });

  it('writes only the moved task even when unrelated duplicates exist elsewhere in the list', () => {
    const a = withOrder(makeTask('a'), 100);
    const b = withOrder(makeTask('b'), 100);
    const c = withOrder(makeTask('c'), 100_000);
    const d = withOrder(makeTask('d'), 200_000);

    const beforeDup = computeTaskOrderUpdatesForAnchor([a, b, c, d], 'd', { beforeId: 'a' });
    expect(beforeDup.map((u) => [u.task.id, u.afterOrder])).toEqual([['d', 50]]);

    const afterDup = computeTaskOrderUpdatesForAnchor([a, b, c, d], 'd', { afterId: 'b' });
    expect(afterDup.map((u) => [u.task.id, u.afterOrder])).toEqual([['d', 50_050]]);
  });

  it('keeps written values within signed 32-bit integers even when existing tasks carry >32-bit numbers', () => {
    const a = withOrder(makeTask('a'), 2_000_000_100);
    const b = withOrder(makeTask('b'), 1_700_000_000_000);
    const c = withOrder(makeTask('c'), 100);

    const between = computeTaskOrderUpdatesForAnchor([c, a, b], 'c', { afterId: 'a' });
    expect(between).toHaveLength(1);
    expect(between[0].afterOrder).toBeGreaterThan(2_000_000_100);
    expect(between[0].afterOrder).toBeLessThanOrEqual(2_147_483_647);

    const beforeHuge = computeTaskOrderUpdatesForAnchor([b, c], 'c', { beforeId: 'b' });
    expect(beforeHuge).toHaveLength(1);
    expect(beforeHuge[0].afterOrder).toBeLessThanOrEqual(2_147_483_647);
    expect(beforeHuge[0].afterOrder).toBeGreaterThanOrEqual(MIN_TASK_SORT_ORDER);
  });

  it('preserves an existing manual order when dragging in due-date view, with one write', () => {
    // Manual order is A(100000), B(200000), C(300000), D(400000), while due dates
    // contradict it (screen shows D, B, A, C). Dragging D behind B moves only D
    // inside the manual order, keeping A, B, C untouched.
    const a = withOrder(makeTask('a', { due: '2026-12-20' }), 100_000);
    const b = withOrder(makeTask('b', { due: '2026-12-10' }), 200_000);
    const c = withOrder(makeTask('c', { due: '2026-12-30' }), 300_000);
    const d = withOrder(makeTask('d', { due: '2026-12-01' }), 400_000);
    const manualSiblings = filterTasksForList([a, b, c, d], [], 'all', 'UTC', 'manual');

    const updates = computeTaskOrderUpdatesForAnchor(manualSiblings, 'd', { afterId: 'b' });
    expect(updates).toHaveLength(1);
    expect(updates[0].task.id).toBe('d');
    expect(updates[0].afterOrder).toBe(250_000);

    // Relative order of A, B, C is unchanged; D now sits right behind B.
    const updatedTasks = [a, b, c, d].map((t) =>
      t.id === 'd' ? (applyPatchObject(t, updates[0].patch) as CalendarTask) : t,
    );
    expect(filterTasksForList(updatedTasks, [], 'all', 'UTC', 'manual').map((t) => t.id)).toEqual([
      'a', 'b', 'd', 'c',
    ]);
  });

  it('keeps hidden siblings in place when reordering under a filter, including on tight renumber', () => {
    // B(101) is hidden by a filter while A(100) and C(102) are visible.
    // Dragging C behind A has no integer room between 100 and 101, so all three
    // renumber together and B stays behind C instead of jumping out of order.
    const a = withOrder(makeTask('a'), 100);
    const b = withOrder(makeTask('b'), 101);
    const c = withOrder(makeTask('c'), 102);

    const updates = computeTaskOrderUpdatesForAnchor([a, b, c], 'c', { afterId: 'a' });
    expect(updates.map((u) => [u.task.id, u.afterOrder])).toEqual([
      ['a', TASK_ORDER_STEP],
      ['c', TASK_ORDER_STEP * 2],
      ['b', TASK_ORDER_STEP * 3],
    ]);
  });

  it('computes edgeScrollStep near top and bottom edges and 0 in the middle', () => {
    expect(edgeScrollStep(110, 100, 500)).toBeLessThan(0);
    expect(edgeScrollStep(490, 100, 500)).toBeGreaterThan(0);
    expect(edgeScrollStep(300, 100, 500)).toBe(0);
  });
});

describe('batchSetTaskSortOrder read-before-write, ifInState retries, limits and cross-account move', () => {
  type JmapCall = [string, Record<string, unknown>, string];

  function makeSteps(
    maxObjectsInSet: number,
    handler: (calls: JmapCall[]) => Array<[string, Record<string, unknown>, string]>,
    maxObjectsInGet = maxObjectsInSet,
  ) {
    const history: JmapCall[][] = [];
    const transport = {
      request: vi.fn(async (calls: JmapCall[]) => {
        history.push(calls);
        return { methodResponses: handler(calls) };
      }),
    };
    const host = {
      accountId: 'acc1',
      transport,
      calendarUsing: () => ['urn:ietf:params:jmap:core', 'urn:ietf:params:jmap:calendars'],
      api: {
        getMaxObjectsInSet: () => maxObjectsInSet,
        getMaxObjectsInGet: () => maxObjectsInGet,
      },
    } as unknown as ClientHost;
    return { steps: new CalendarSteps(host), history };
  }

  it('reads fresh iCalendar before writing, merges external X- properties and components, and retries stateMismatch', async () => {
    let serverState = 's1';
    let setAttempts = 0;
    let serverICalendar: Record<string, unknown> = {
      name: 'vtodo',
      properties: [['x-other-app', {}, 'unknown', 'from-caldav']],
      components: [['valarm', [['action', {}, 'text', 'DISPLAY']], []]],
    };

    const { steps, history } = makeSteps(50, (calls) => {
      const [method, args, callId] = calls[0];
      if (method === 'CalendarEvent/get') {
        return [['CalendarEvent/get', {
          accountId: args.accountId,
          state: serverState,
          list: [{ id: 't1', iCalendar: structuredClone(serverICalendar) }],
          notFound: [],
        }, callId]];
      }
      if (method === 'CalendarEvent/set') {
        setAttempts++;
        if (setAttempts === 1) {
          // Another app modified the task between our read and our write!
          serverState = 's2';
          serverICalendar = {
            name: 'vtodo',
            properties: [
              ['x-other-app', {}, 'unknown', 'from-caldav'],
              ['x-added-mid-flight', {}, 'unknown', 'keep-this'],
            ],
            components: [['valarm', [['action', {}, 'text', 'DISPLAY']], []]],
          };
          return [['error', { type: 'stateMismatch' }, callId]];
        }
        const patch = (args.update as Record<string, Record<string, unknown>>).t1;
        // Must send iCalendar/properties (not whole iCalendar) and preserve both external properties!
        serverICalendar = applyPatchObject(serverICalendar, patch);
        return [['CalendarEvent/set', { accountId: args.accountId, updated: { t1: null } }, callId]];
      }
      throw new Error(`Unexpected method ${method}`);
    });

    await steps.batchSetTaskSortOrder([{ id: 't1', sortOrder: 65_536 }], 'acc1');

    expect(setAttempts).toBe(2);
    // Attempt 1 sent ifInState: s1; attempt 2 re-read and sent ifInState: s2.
    const setCalls = history.filter((c) => c[0][0] === 'CalendarEvent/set');
    expect(setCalls[0][0][1].ifInState).toBe('s1');
    expect(setCalls[1][0][1].ifInState).toBe('s2');
    expect(setCalls[1][0][1].update).toEqual({
      t1: {
        'iCalendar/properties': [
          ['x-other-app', {}, 'unknown', 'from-caldav'],
          ['x-added-mid-flight', {}, 'unknown', 'keep-this'],
          ['x-apple-sort-order', {}, 'unknown', '65536'],
        ],
      },
    });
    expect(serverICalendar.components).toEqual([['valarm', [['action', {}, 'text', 'DISPLAY']], []]]);
  });

  it('falls back to one final fresh read and unconditional write after 3 stateMismatch retries', async () => {
    let setAttempts = 0;
    const { steps, history } = makeSteps(50, (calls) => {
      const [method, args, callId] = calls[0];
      if (method === 'CalendarEvent/get') {
        return [['CalendarEvent/get', {
          accountId: args.accountId,
          state: `s${setAttempts}`,
          list: [{ id: 't1' }],
          notFound: [],
        }, callId]];
      }
      if (method === 'CalendarEvent/set') {
        setAttempts++;
        if (args.ifInState) {
          return [['error', { type: 'stateMismatch' }, callId]];
        }
        return [['CalendarEvent/set', { accountId: args.accountId, updated: { t1: null } }, callId]];
      }
      throw new Error(`Unexpected method ${method}`);
    });

    await steps.batchSetTaskSortOrder([{ id: 't1', sortOrder: 123 }], 'acc1');

    // 3 conditional attempts + 1 unconditional final attempt = 4 sets, 4 reads.
    expect(setAttempts).toBe(4);
    const setCalls = history.filter((c) => c[0][0] === 'CalendarEvent/set');
    expect(setCalls.slice(0, 3).every((c) => typeof c[0][1].ifInState === 'string')).toBe(true);
    expect(setCalls[3][0][1].ifInState).toBeUndefined();
    // Whole iCalendar object is written ONLY because the server just said there was none.
    expect(setCalls[3][0][1].update).toEqual({
      t1: { iCalendar: { name: 'vtodo', properties: [['x-apple-sort-order', {}, 'unknown', '123']] } },
    });
  });

  it('splits updates across maxObjectsInSet batches and marks partial failures only when >=1 task succeeded', async () => {
    const sentUpdateBatches: string[][] = [];
    const { steps } = makeSteps(2, (calls) => {
      const [method, args, callId] = calls[0];
      if (method === 'CalendarEvent/get') {
        const ids = args.ids as string[];
        return [['CalendarEvent/get', {
          accountId: args.accountId,
          state: 's1',
          list: ids.map((id) => ({ id })),
          notFound: [],
        }, callId]];
      }
      const update = args.update as Record<string, unknown>;
      sentUpdateBatches.push(Object.keys(update));
      return [['CalendarEvent/set', {
        accountId: args.accountId,
        updated: Object.fromEntries(Object.keys(update).map((id) => [id, null])),
      }, callId]];
    });

    await steps.batchSetTaskSortOrder(
      ['t1', 't2', 't3', 't4', 't5'].map((id, i) => ({ id, sortOrder: (i + 1) * TASK_ORDER_STEP })),
      'acc1',
    );
    expect(sentUpdateBatches).toEqual([['t1', 't2'], ['t3', 't4'], ['t5']]);

    // 0 accepted -> NOT partial.
    const allRefused = makeSteps(10, (calls) => {
      const [method, args, callId] = calls[0];
      if (method === 'CalendarEvent/get') {
        return [['CalendarEvent/get', { accountId: args.accountId, state: 's1', list: [{ id: 't1' }], notFound: [] }, callId]];
      }
      return [['CalendarEvent/set', { accountId: args.accountId, updated: {}, notUpdated: { t1: { type: 'forbidden' } } }, callId]];
    });
    let errAll: unknown;
    try { await allRefused.steps.batchSetTaskSortOrder([{ id: 't1', sortOrder: 10 }], 'acc1'); } catch (e) { errAll = e; }
    expect(isPartialTaskUpdateError(errAll)).toBe(false);

    // Batch 1 accepted, batch 2 refused -> partial.
    let setIdx = 0;
    const partialSteps = makeSteps(2, (calls) => {
      const [method, args, callId] = calls[0];
      if (method === 'CalendarEvent/get') {
        const ids = args.ids as string[];
        return [['CalendarEvent/get', { accountId: args.accountId, state: 's1', list: ids.map((id) => ({ id })), notFound: [] }, callId]];
      }
      const update = args.update as Record<string, unknown>;
      return setIdx++ === 0
        ? [['CalendarEvent/set', { accountId: args.accountId, updated: Object.fromEntries(Object.keys(update).map((id) => [id, null])) }, callId]]
        : [['CalendarEvent/set', { accountId: args.accountId, updated: {}, notUpdated: { t3: { type: 'forbidden' } } }, callId]];
    });
    let errPartial: unknown;
    try {
      await partialSteps.steps.batchSetTaskSortOrder(
        [{ id: 't1', sortOrder: 1 }, { id: 't2', sortOrder: 2 }, { id: 't3', sortOrder: 3 }],
        'acc1',
      );
    } catch (e) { errPartial = e; }
    expect(isPartialTaskUpdateError(errPartial)).toBe(true);
  });

  it('keeps iCalendar (X-APPLE-SORT-ORDER and extra X- properties) when moving a task across accounts', async () => {
    let createdPayload: Record<string, unknown> | null = null;
    const host = {
      accountId: 'acc1',
      api: { getCalendarsAccountId: () => 'acc1', getMaxObjectsInSet: () => 500, getMaxObjectsInGet: () => 500, getMaxCallsInRequest: () => 16 },
      calendarUsing: () => ['urn:ietf:params:jmap:core', 'urn:ietf:params:jmap:calendars'],
      transport: {
        request: vi.fn(async (calls: JmapCall[]) => {
          return {
            methodResponses: calls.map(([method, args, callId]) => {
              if (method === 'CalendarEvent/query') {
                return ['CalendarEvent/query', { accountId: args.accountId, ids: [] }, callId];
              }
              if (method === 'CalendarEvent/get') {
                const props = args.properties as string[] | undefined;
                const reqId = (args.ids as string[] | undefined)?.[0] ?? 't1';
                if (reqId === 't1-new' && createdPayload) {
                  return ['CalendarEvent/get', {
                    accountId: args.accountId,
                    list: [{ ...createdPayload, id: 't1-new' }],
                  }, callId];
                }
                if (props?.includes('iCalendar')) {
                  return ['CalendarEvent/get', {
                    accountId: args.accountId,
                    list: [{
                      id: reqId,
                      '@type': 'Task',
                      uid: 'u1',
                      title: 'Move me',
                      calendarIds: { c2: true },
                      iCalendar: {
                        name: 'vtodo',
                        properties: [
                          ['x-apple-sort-order', {}, 'unknown', '65536'],
                          ['x-extra-keep', {}, 'unknown', 'yes'],
                        ],
                      },
                    }],
                  }, callId];
                }
                return ['CalendarEvent/get', {
                  accountId: args.accountId,
                  list: [{ id: reqId, '@type': 'Task', uid: 'u1', title: 'Move me', calendarIds: { c1: true } }],
                }, callId];
              }
              if (method === 'CalendarEvent/set' && args.create) {
                createdPayload = Object.values(args.create as Record<string, Record<string, unknown>>)[0];
                return ['CalendarEvent/set', { accountId: args.accountId, created: { [Object.keys(args.create as object)[0]]: { id: 't1-new', uid: 'u1' } } }, callId];
              }
              if (method === 'CalendarEvent/set' && args.destroy) {
                return ['CalendarEvent/set', { accountId: args.accountId, destroyed: args.destroy }, callId];
              }
              throw new Error(`Unexpected call ${method}`);
            }),
          };
        }),
      },
    } as unknown as ClientHost;

    const steps = new CalendarSteps(host);
    // Moving task from acc1 to acc2:calendarIds { 'acc2:c2': true }
    const newId = await steps.updateCalendarTask('t1', { calendarIds: { 'acc2:c2': true } });
    expect(newId).toBe('acc2:t1-new');
    expect(createdPayload).not.toBeNull();
    expect((createdPayload as unknown as CalendarTask).iCalendar).toEqual({
      name: 'vtodo',
      properties: [
        ['x-apple-sort-order', {}, 'unknown', '65536'],
        ['x-extra-keep', {}, 'unknown', 'yes'],
      ],
    });
  });

  it('skips tasks omitted from CalendarEvent/get list without writing a whole iCalendar, and sends networkOnly', async () => {
    const seenOpts: Array<{ networkOnly?: boolean } | undefined> = [];
    const seenSets: Array<Record<string, unknown>> = [];
    const host = {
      calendarUsing: () => ['urn:ietf:params:jmap:core', 'urn:ietf:params:jmap:calendars'],
      api: {
        getCalendarsAccountId: () => 'acc1',
        getMaxObjectsInGet: () => 500,
        getMaxObjectsInSet: () => 500,
      },
      transport: {
        request: vi.fn(async (calls: JmapCall[], _using?: string[], opts?: { networkOnly?: boolean }) => {
          seenOpts.push(opts);
          const [method, args, callId] = calls[0];
          if (method === 'CalendarEvent/get') {
            // Server omits 't-omitted' from list without listing it in notFound.
            return {
              methodResponses: [['CalendarEvent/get', {
                accountId: args.accountId,
                state: 's1',
                list: [{ id: 't-present', iCalendar: { name: 'vtodo', properties: [['x-keep', {}, 'unknown', '1']] } }],
                notFound: [],
              }, callId]],
            };
          }
          if (method === 'CalendarEvent/set') {
            seenSets.push(args.update as Record<string, unknown>);
            return {
              methodResponses: [['CalendarEvent/set', { accountId: args.accountId, updated: { 't-present': null } }, callId]],
            };
          }
          throw new Error(`Unexpected ${method}`);
        }),
      },
    } as unknown as ClientHost;

    const steps = new CalendarSteps(host);
    await steps.batchSetTaskSortOrder([
      { id: 't-present', sortOrder: 65_536 },
      { id: 't-omitted', sortOrder: 131_072 },
    ], 'acc1');

    expect(seenOpts).toEqual([{ networkOnly: true }, { networkOnly: true }]);
    expect(seenSets).toHaveLength(1);
    expect(Object.keys(seenSets[0])).toEqual(['t-present']);
  });

  it('uses distinct call ids in cross-account move and respects maxCallsInRequest=1', async () => {
    const runMove = async (maxCalls: number) => {
      const batches: JmapCall[][] = [];
      const host = {
        calendarUsing: () => ['urn:ietf:params:jmap:core', 'urn:ietf:params:jmap:calendars'],
        api: {
          getCalendarsAccountId: () => 'acc1',
          getMaxObjectsInGet: () => 500,
          getMaxObjectsInSet: () => 500,
          getMaxCallsInRequest: () => maxCalls,
        },
        transport: {
          request: vi.fn(async (calls: JmapCall[]) => {
            batches.push(calls);
            return {
              methodResponses: calls.map(([method, args, callId]) => {
                if (method === 'CalendarEvent/query') {
                  return ['CalendarEvent/query', { accountId: args.accountId, ids: [] }, callId];
                }
                if (method === 'CalendarEvent/get') {
                  const reqId = (args.ids as string[] | undefined)?.[0] ?? 't1';
                  const isDest = reqId === 't1-new';
                  if ((args.properties as string[] | undefined)?.includes('iCalendar')) {
                    return ['CalendarEvent/get', {
                      accountId: args.accountId,
                      list: [{ id: reqId, '@type': 'Task', uid: 'u1', title: 'Move', calendarIds: { [isDest ? 'c2' : 'c1']: true }, iCalendar: { name: 'vtodo', properties: [['x-apple-sort-order', {}, 'unknown', '50']] } }],
                    }, callId];
                  }
                  return ['CalendarEvent/get', {
                    accountId: args.accountId,
                    list: [{ id: reqId, '@type': 'Task', uid: 'u1', title: 'Move', calendarIds: { [isDest ? 'c2' : 'c1']: true } }],
                  }, callId];
                }
                if (method === 'CalendarEvent/set' && args.create) {
                  return ['CalendarEvent/set', { accountId: args.accountId, created: { [Object.keys(args.create as object)[0]]: { id: 't1-new', uid: 'u1' } } }, callId];
                }
                return ['CalendarEvent/set', { accountId: args.accountId, destroyed: args.destroy }, callId];
              }),
            };
          }),
        },
      } as unknown as ClientHost;
      const steps = new CalendarSteps(host);
      await steps.updateCalendarTask('t1', { calendarIds: { 'acc2:c2': true } });
      return batches;
    };

    const batchedCalls = await runMove(16);
    expect(batchedCalls[0].map((c) => c[2])).toEqual(['0', '1']);

    const singleCalls = await runMove(1);
    expect(singleCalls[0]).toHaveLength(1);
    expect(singleCalls[1]).toHaveLength(1);
  });
});

describe('offline calendar sync hydrateTaskSortOrders', () => {
  it('stores only X-APPLE-SORT-ORDER for tasks and skips VEVENTs', async () => {
    const requestedIds: string[][] = [];
    const ctx = {
      session: { capabilities: { 'urn:ietf:params:jmap:core': { maxObjectsInGet: 500 } } },
      stopped: () => false,
      transport: {
        request: vi.fn(async (calls: Array<[string, Record<string, unknown>, string]>) => {
          const ids = calls[0][1].ids as string[];
          requestedIds.push(ids);
          return {
            methodResponses: [['CalendarEvent/get', {
              list: [{
                id: 'task1',
                iCalendar: {
                  name: 'vtodo',
                  properties: [
                    ['x-apple-sort-order', {}, 'unknown', '131072'],
                    ['x-huge-blob', {}, 'unknown', 'should-not-be-cached'],
                  ],
                  components: [['valarm', [], []]],
                },
              }],
            }, 'g']],
          };
        }),
      },
    } as unknown as SyncContext;

    const eventObj: Record<string, unknown> & { id: string } = { id: 'evt1', '@type': 'Event', title: 'Meeting' };
    const taskObj: Record<string, unknown> & { id: string } = { id: 'task1', '@type': 'Task', title: 'Buy milk', progress: 'needs-action' };
    await hydrateTaskSortOrders(ctx, 'acc1', [eventObj, taskObj]);

    expect(requestedIds).toEqual([['task1']]);
    expect(eventObj.iCalendar).toBeUndefined();
    expect(taskObj.iCalendar).toEqual({
      name: 'vtodo',
      properties: [['x-apple-sort-order', {}, 'unknown', '131072']],
    });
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
