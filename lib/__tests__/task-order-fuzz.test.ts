import { describe, it, expect } from 'vitest';
import type { CalendarTask, JcalProperty } from '@/lib/jmap/types';
import { applyPatchObject } from '@/lib/jmap/patch-object';
import {
  computeTaskOrderUpdatesForAnchor,
  compareTasksByManualOrder,
  getTaskSortOrder,
  MIN_TASK_SORT_ORDER,
  MAX_TASK_SORT_ORDER,
} from '@/lib/task-order';

// Seeded PRNG (mulberry32) for deterministic fuzzing of task-order invariants.
function makeRng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function randInt(rng: () => number, lo: number, hi: number): number {
  return lo + Math.floor(rng() * (hi - lo + 1));
}

function pick<T>(rng: () => number, arr: readonly T[]): T {
  return arr[Math.floor(rng() * arr.length)];
}

function compareDefault(a: CalendarTask, b: CalendarTask): number {
  if (a.progress === 'completed' && b.progress !== 'completed') return 1;
  if (a.progress !== 'completed' && b.progress === 'completed') return -1;
  if (a.due && !b.due) return -1;
  if (!a.due && b.due) return 1;
  if (a.due && b.due) {
    const da = Date.parse(a.due);
    const db = Date.parse(b.due);
    if (!Number.isNaN(da) && !Number.isNaN(db) && da !== db) return da - db;
  }
  return (a.priority || 10) - (b.priority || 10);
}

function sortManual(tasks: CalendarTask[]): CalendarTask[] {
  return [...tasks].sort((a, b) => compareTasksByManualOrder(a, b, compareDefault));
}

function sortDefault(tasks: CalendarTask[]): CalendarTask[] {
  return [...tasks].sort(compareDefault);
}

const SPECIAL_RAW_VALUES: ReadonlyArray<string | number | null> = [
  null,
  '0', '1', '2', '3', '-1', '-2', '-100', '-2147483648', '-9007199254740991', '-9007199254740980',
  '65536', '131072', '1999999999', '2000000000', '2000000001', '2147483647', '2147483648',
  '1700000000000', '9007199254740980', '9007199254740982', '9007199254740990', '9007199254740991',
  '9007199254740992', '99999999999999999999',
  '1.5', '-0.5', '1e5', 'abc', '', ' 42 ', '+10',
  0, 1, -5, 1.5, NaN, Infinity, 9007199254740991,
];

function makeFuzzTask(id: string, rng: () => number, mode: 'normal' | 'extreme' | 'duplicates' | 'near_max'): CalendarTask {
  const due = rng() < 0.7 ? `2026-06-${String(randInt(rng, 1, 28)).padStart(2, '0')}` : null;
  const priority = pick(rng, [0, 0, 1, 5, 9]);
  const extraProps: JcalProperty[] = rng() < 0.5 ? [['x-extra-keep', {}, 'unknown', `keep-${id}`]] : [];

  let rawVal: string | number | null = null;
  if (mode === 'normal') {
    const r = rng();
    if (r < 0.3) rawVal = null;
    else if (r < 0.6) rawVal = String(randInt(rng, 0, 500_000));
    else if (r < 0.8) rawVal = String(pick(rng, [0, 1, 2, 100, 100, 200, 65_536]));
    else rawVal = String(randInt(rng, -50, 50));
  } else if (mode === 'extreme') {
    rawVal = pick(rng, SPECIAL_RAW_VALUES);
  } else if (mode === 'duplicates') {
    rawVal = pick(rng, [null, '100', '100', '100', '200', '200', '101', '0', '-1']);
  } else {
    rawVal = pick(rng, [
      null,
      String(MAX_TASK_SORT_ORDER - 2),
      String(MAX_TASK_SORT_ORDER - 1),
      String(MAX_TASK_SORT_ORDER),
      String(MAX_TASK_SORT_ORDER + 1),
      String(MAX_TASK_SORT_ORDER + 100),
      String(Number.MAX_SAFE_INTEGER - 11),
      String(Number.MAX_SAFE_INTEGER - 9),
      String(Number.MAX_SAFE_INTEGER - 1),
      String(Number.MAX_SAFE_INTEGER),
      String(Number.MIN_SAFE_INTEGER),
      String(Number.MIN_SAFE_INTEGER + 2),
      String(Number.MIN_SAFE_INTEGER + 10),
    ]);
  }

  let iCalendar: CalendarTask['iCalendar'];
  if (rawVal !== null) {
    const props: JcalProperty[] = [...extraProps, ['x-apple-sort-order', {}, typeof rawVal === 'number' ? 'integer' : 'unknown', rawVal]];
    if (mode === 'extreme' && rng() < 0.15) {
      props.push(['X-APPLE-SORT-ORDER', {}, 'unknown', String(randInt(rng, -10, 1000))]);
    }
    iCalendar = {
      name: 'vtodo',
      properties: props,
      ...(rng() < 0.3 ? { components: [['valarm', [], []]], convertedProperties: { summary: {} } } : {}),
    };
  } else if (extraProps.length > 0) {
    iCalendar = { name: 'vtodo', properties: extraProps };
  }

  return {
    id,
    uid: `uid-${id}`,
    '@type': 'Task',
    title: `Task ${id}`,
    description: '',
    calendarIds: { 'cal-1': true },
    due,
    start: null,
    duration: null,
    timeZone: null,
    showWithoutTime: true,
    priority,
    privacy: 'public',
    progress: 'needs-action',
    keywords: null,
    categories: null,
    color: null,
    created: '2026-06-01T00:00:00Z',
    updated: '2026-06-01T00:00:00Z',
    recurrenceRules: null,
    alerts: null,
    relatedTo: null,
    ...(iCalendar ? { iCalendar } : {}),
  };
}

describe('task order fuzz invariants', () => {
  it('preserves drop position, untouched relative order, 32-bit bounds, minimal writes, and extra iCalendar data across 4,000 randomized trials', () => {
    const rng = makeRng(20262626);
    const modes = ['normal', 'extreme', 'duplicates', 'near_max'] as const;
    const INT32_MAX = 2_147_483_647;

    for (let trial = 0; trial < 4000; trial++) {
      const mode = modes[trial % modes.length];
      const n = randInt(rng, 2, 12);
      const tasks = Array.from({ length: n }, (_, i) => makeFuzzTask(`t${i}`, rng, mode));
      const manualBefore = sortManual(tasks);
      const manualIdsBefore = manualBefore.map((t) => t.id);

      const viewMode = rng() < 0.5 ? 'manual' : 'default';
      const filtered = rng() < 0.5 ? tasks : tasks.filter(() => rng() < 0.65);
      if (filtered.length < 2) continue;

      const visible = viewMode === 'manual' ? sortManual(filtered) : sortDefault(filtered);
      const fromIdx = randInt(rng, 0, visible.length - 1);
      let toIdx = randInt(rng, 0, visible.length - 2);
      if (toIdx >= fromIdx) toIdx++;

      const movedTask = visible[fromIdx];
      const visibleAfter = [...visible];
      const [spliced] = visibleAfter.splice(fromIdx, 1);
      visibleAfter.splice(toIdx, 0, spliced);

      const anchorId = toIdx > 0 ? visibleAfter[toIdx - 1].id : visibleAfter[1].id;
      const anchor = toIdx > 0 ? { afterId: anchorId } : { beforeId: anchorId };

      const updates = computeTaskOrderUpdatesForAnchor(manualBefore, movedTask.id, anchor);

      const expectedOthers = manualBefore.filter((t) => t.id !== movedTask.id);
      const anchorPos = expectedOthers.findIndex((t) => t.id === anchorId);
      const expectedToIdx = 'afterId' in anchor ? anchorPos + 1 : anchorPos;
      const expectedManualIds = expectedOthers.map((t) => t.id);
      expectedManualIds.splice(expectedToIdx, 0, movedTask.id);

      const patchById = new Map(updates.map((u) => [u.task.id, u]));
      const tasksAfter = tasks.map((t) => {
        const u = patchById.get(t.id);
        return u ? (applyPatchObject(t, u.patch) as CalendarTask) : t;
      });

      // 1. Extra iCalendar properties & components stay intact.
      for (const t of tasksAfter) {
        const orig = tasks.find((x) => x.id === t.id)!;
        if (orig.iCalendar?.properties?.some((p) => p[0] === 'x-extra-keep')) {
          expect(t.iCalendar?.properties?.some((p) => p[0] === 'x-extra-keep')).toBe(true);
        }
        if (orig.iCalendar?.components) {
          expect(t.iCalendar?.components).toEqual(orig.iCalendar.components);
        }
      }

      // 2. Every written value is a signed 32-bit safe integer.
      for (const u of updates) {
        expect(Number.isSafeInteger(u.afterOrder)).toBe(true);
        expect(u.afterOrder).toBeGreaterThanOrEqual(MIN_TASK_SORT_ORDER);
        expect(u.afterOrder).toBeLessThanOrEqual(INT32_MAX);
      }

      // 3. Moved task lands at exact anchor position and untouched tasks keep their relative order.
      const manualAfterIds = sortManual(tasksAfter).map((t) => t.id);
      const movedPos = manualAfterIds.indexOf(movedTask.id);
      const anchorAfterPos = manualAfterIds.indexOf(anchorId);
      expect(movedPos).toBe('afterId' in anchor ? anchorAfterPos + 1 : anchorAfterPos - 1);
      expect(manualAfterIds.filter((id) => id !== movedTask.id)).toEqual(
        manualIdsBefore.filter((id) => id !== movedTask.id),
      );

      // 4. When the drop slot itself has 32-bit room (and no unnumbered tasks precede it),
      // only the moved task is written regardless of duplicates or negatives elsewhere.
      const movedAlreadyThere = manualIdsBefore.indexOf(movedTask.id) === expectedToIdx;
      if (!movedAlreadyThere) {
        const prevId = expectedToIdx > 0 ? expectedManualIds[expectedToIdx - 1] : null;
        const nextId = expectedToIdx + 1 < expectedManualIds.length ? expectedManualIds[expectedToIdx + 1] : null;
        const prevOrd = prevId ? getTaskSortOrder(manualBefore.find((t) => t.id === prevId)!) : null;
        const nextOrd = nextId ? getTaskSortOrder(manualBefore.find((t) => t.id === nextId)!) : null;
        const hasPrecedingUnnumbered = expectedManualIds.slice(0, expectedToIdx).some(
          (id) => getTaskSortOrder(manualBefore.find((t) => t.id === id)!) === null,
        );
        const has32BitRoom = !hasPrecedingUnnumbered && (
          (prevOrd === null && nextOrd !== null && nextOrd > MIN_TASK_SORT_ORDER) ||
          (prevOrd !== null && nextOrd === null && prevOrd <= MAX_TASK_SORT_ORDER - 65_536) ||
          (prevOrd !== null && nextOrd !== null && prevOrd < INT32_MAX && nextOrd > MIN_TASK_SORT_ORDER
            && Math.min(INT32_MAX, nextOrd - 1) >= Math.max(MIN_TASK_SORT_ORDER, prevOrd + 1))
        );
        if (has32BitRoom) {
          expect(updates.length).toBeLessThanOrEqual(1);
        }
      }
    }
  });

  it('handles float64 midpoint extremes and 100 x 30-move sequences without drift', () => {
    const mk = (id: string, ord: number | null, due: string | null = null): CalendarTask => ({
      id, uid: `uid-${id}`, '@type': 'Task', title: id, description: '',
      calendarIds: { 'cal-1': true }, due, start: null, duration: null, timeZone: null,
      showWithoutTime: true, priority: 0, privacy: 'public', progress: 'needs-action',
      keywords: null, categories: null, color: null, created: '2026-06-01T00:00:00Z',
      updated: '2026-06-01T00:00:00Z', recurrenceRules: null, alerts: null, relatedTo: null,
      ...(ord === null ? {} : { iCalendar: { name: 'vtodo', properties: [['x-apple-sort-order', {}, 'unknown', String(ord)]] } }),
    });

    // Float64 midpoint overflow extreme (9007199254740980 & 9007199254740982)
    const manualExtreme = sortManual([
      mk('a', 9007199254740980, '2026-01-03'),
      mk('b', 9007199254740982, '2026-01-02'),
      mk('c', 100, '2026-01-05'),
    ]);
    const extUpdates = computeTaskOrderUpdatesForAnchor(manualExtreme, 'c', { afterId: 'a' });
    const extAfter = sortManual(manualExtreme.map((t) => {
      const u = extUpdates.find((x) => x.task.id === t.id);
      return u ? (applyPatchObject(t, u.patch) as CalendarTask) : t;
    }));
    expect(extAfter.map((t) => t.id)).toEqual(['a', 'c', 'b']);

    // 100 sequences of 30 moves each
    for (let s = 0; s < 100; s++) {
      let tasks = Array.from({ length: 10 }, (_, i) =>
        mk(`t${i}`, i < 5 ? (i + 1) * 10 : null, `2026-06-${String(i + 1).padStart(2, '0')}`),
      );
      for (let step = 0; step < 30; step++) {
        const manual = sortManual(tasks);
        const from = (s * 7 + step * 3) % manual.length;
        const to = (s * 11 + step * 5 + 1) % manual.length;
        if (from === to) continue;
        const moved = manual[from];
        const visAfter = [...manual];
        visAfter.splice(from, 1);
        visAfter.splice(to, 0, moved);
        const anchor = to > 0 ? { afterId: visAfter[to - 1].id } : { beforeId: visAfter[1].id };
        const updates = computeTaskOrderUpdatesForAnchor(manual, moved.id, anchor);
        const byId = new Map(updates.map((u) => [u.task.id, u]));
        tasks = tasks.map((t) => (byId.has(t.id) ? (applyPatchObject(t, byId.get(t.id)!.patch) as CalendarTask) : t));
        expect(sortManual(tasks).map((t) => t.id)).toEqual(visAfter.map((t) => t.id));
      }
    }
  });
});
