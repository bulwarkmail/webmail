import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { addDays, format } from 'date-fns';
import { useSettingsStore } from '@/stores/settings-store';
import {
  asListedTask, filterTasksByCalendars, groupTasksByDueDay, nextOpenOccurrence, occurrenceRecurrenceId, syncOpenEditTask, taskDueDayKey, taskDueDisplayDate,
} from '../calendar-tasks';
import type { CalendarTask } from '@/lib/jmap/types';
import { createRecurrenceRule } from '@/lib/recurrence-rule';

// #1107: the month, week and day views place tasks on their due day and
// hide tasks from calendars switched off in the sidebar.

function makeTask(id: string, overrides: Partial<CalendarTask> = {}): CalendarTask {
  return {
    id,
    '@type': 'Task',
    uid: id,
    title: 'Task ' + id,
    description: '',
    due: '2026-09-10',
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
    created: null,
    updated: '2026-09-01T00:00:00Z',
    recurrenceRules: null,
    alerts: null,
    relatedTo: null,
    calendarIds: { 'cal-1': true },
    ...overrides,
  };
}

describe('filterTasksByCalendars', () => {
  it('keeps tasks in at least one visible calendar', () => {
    const tasks = [
      makeTask('a', { calendarIds: { 'cal-1': true } }),
      makeTask('b', { calendarIds: { 'cal-2': true } }),
      makeTask('c', { calendarIds: { 'cal-2': true, 'cal-3': true } }),
    ];
    expect(filterTasksByCalendars(tasks, ['cal-1', 'cal-3']).map((t) => t.id)).toEqual(['a', 'c']);
    expect(filterTasksByCalendars(tasks, [])).toEqual([]);
  });

  describe('task-only lists', () => {
    // A task-only list is never among the selected calendars, so its tasks
    // follow the task list tick instead (hiddenTaskListIds).
    const calendars = [
      { id: 'events', isTasksOnly: false },
      { id: 'list', isTasksOnly: true },
    ];
    const tasks = [
      makeTask('in-events', { calendarIds: { events: true } }),
      makeTask('in-list', { calendarIds: { list: true } }),
    ];

    it('shows the tasks of a task-only list that is not hidden', () => {
      expect(filterTasksByCalendars(tasks, ['events'], calendars, []).map((t) => t.id)).toEqual([
        'in-events',
        'in-list',
      ]);
    });

    it('hides the tasks of a hidden task-only list', () => {
      expect(filterTasksByCalendars(tasks, ['events'], calendars, ['list']).map((t) => t.id)).toEqual(['in-events']);
    });

    it('hides a hidden task-only list even when an older selection still holds it', () => {
      expect(filterTasksByCalendars(tasks, ['events', 'list'], calendars, ['list']).map((t) => t.id)).toEqual([
        'in-events',
      ]);
    });

    it('keeps tasks in event calendars on the calendar selection', () => {
      expect(filterTasksByCalendars(tasks, [], calendars, []).map((t) => t.id)).toEqual(['in-list']);
      expect(filterTasksByCalendars(tasks, [], calendars, ['events']).map((t) => t.id)).toEqual(['in-list']);
    });
  });
});

describe('taskDueDayKey', () => {
  it('is the local day of the due date, with or without a time', () => {
    expect(taskDueDayKey(makeTask('a', { due: '2026-09-10' }))).toBe('2026-09-10');
    expect(taskDueDayKey(makeTask('a', { due: '2026-09-10T23:30:00', showWithoutTime: false }))).toBe('2026-09-10');
  });

  it('is null for tasks without a usable due date', () => {
    expect(taskDueDayKey(makeTask('a', { due: null }))).toBeNull();
    expect(taskDueDayKey(makeTask('a', { due: 'not a date' }))).toBeNull();
  });
});

describe('groupTasksByDueDay', () => {
  it('groups by due day and skips tasks without one', () => {
    const map = groupTasksByDueDay([
      makeTask('a', { due: '2026-09-10' }),
      makeTask('b', { due: '2026-09-11' }),
      makeTask('c', { due: null }),
      makeTask('d', { due: '2026-09-10T09:00:00', showWithoutTime: false }),
    ]);
    expect([...map.keys()].sort()).toEqual(['2026-09-10', '2026-09-11']);
    expect(map.get('2026-09-10')?.map((t) => t.id).sort()).toEqual(['a', 'd']);
  });

  it('orders a day by untimed first, then due time, then title', () => {
    const map = groupTasksByDueDay([
      makeTask('late', { due: '2026-09-10T17:00:00', showWithoutTime: false, title: 'A' }),
      makeTask('early', { due: '2026-09-10T08:00:00', showWithoutTime: false, title: 'Z' }),
      makeTask('allday-b', { due: '2026-09-10', title: 'B' }),
      makeTask('allday-a', { due: '2026-09-10', title: 'A' }),
    ]);
    expect(map.get('2026-09-10')?.map((t) => t.id)).toEqual(['allday-a', 'allday-b', 'early', 'late']);
  });

  it('is empty for no tasks', () => {
    expect(groupTasksByDueDay(undefined).size).toBe(0);
    expect(groupTasksByDueDay([]).size).toBe(0);
  });
});

describe('task due time zones', () => {
  const previousTimeZone = useSettingsStore.getState().timeZone;

  beforeEach(() => {
    useSettingsStore.setState({ timeZone: 'Europe/Berlin' });
  });

  afterEach(() => {
    useSettingsStore.setState({ timeZone: previousTimeZone });
  });

  it.each([
    ['2027-01-15T14:00:00', 'Etc/UTC'],
    ['2027-07-15T13:00:00', 'Etc/UTC'],
    ['2026-12-13T15:00:00', 'Europe/Berlin'],
    ['2027-07-15T15:00:00', null],
  ])('displays %s in %s at 15:00', (due, timeZone) => {
    const display = taskDueDisplayDate(makeTask('timed', {
      due,
      timeZone,
      showWithoutTime: false,
    }));

    expect(display?.getHours()).toBe(15);
    expect(display?.getMinutes()).toBe(0);
  });

  it('places a UTC task on its local due day in summer', () => {
    expect(taskDueDayKey(makeTask('utc-summer', {
      due: '2027-07-15T23:30:00',
      timeZone: 'Etc/UTC',
      showWithoutTime: false,
    }))).toBe('2027-07-16');
  });

  it('preserves the due day of a floating task', () => {
    expect(taskDueDayKey(makeTask('floating', {
      due: '2027-07-15T23:30:00',
      timeZone: null,
      showWithoutTime: false,
    }))).toBe('2027-07-15');
  });

  it('preserves the date of an untimed task', () => {
    expect(taskDueDayKey(makeTask('all-day', {
      due: '2027-07-15T00:00:00',
      timeZone: 'Asia/Tokyo',
      showWithoutTime: true,
    }))).toBe('2027-07-15');
  });

  it('orders timed tasks by their actual due time', () => {
    const map = groupTasksByDueDay([
      makeTask('later', {
        due: '2027-07-15T13:00:00',
        timeZone: 'Etc/UTC',
        showWithoutTime: false,
      }),
      makeTask('earlier', {
        due: '2027-07-15T14:00:00',
        timeZone: 'Europe/Berlin',
        showWithoutTime: false,
      }),
    ]);

    expect(map.get('2027-07-15')?.map(t => t.id))
      .toEqual(['earlier', 'later']);
  });
});

describe('explicit task display time zone', () => {
  it.each([
    '2027-01-15T14:00:00',
    '2027-07-15T13:00:00',
  ])('converts %s to the requested display zone', (due) => {
    const task = makeTask('zoned', {
      due,
      timeZone: 'Etc/UTC',
      showWithoutTime: false,
    });

    expect(taskDueDisplayDate(task, 'Europe/Berlin')?.getHours())
      .toBe(15);

    expect(taskDueDisplayDate(task, 'America/New_York')?.getHours())
      .toBe(9);
  });

  it('groups the same task on different days in different display zones', () => {
    const tasks = [makeTask('zoned', {
      due: '2027-07-15T23:30:00',
      timeZone: 'Etc/UTC',
      showWithoutTime: false,
    })];

    const berlin = groupTasksByDueDay(
      tasks, undefined, 'display', 'Europe/Berlin',
    );

    const newYork = groupTasksByDueDay(
      tasks, undefined, 'display', 'America/New_York',
    );

    expect([...berlin.keys()]).toEqual(['2027-07-16']);
    expect([...newYork.keys()]).toEqual(['2027-07-15']);

    expect(tasks[0].due).toBe('2027-07-15T23:30:00');
    expect(tasks[0].timeZone).toBe('Etc/UTC');
  });

  it('preserves floating wall-clock times across display zones', () => {
    const task = makeTask('floating', {
      due: '2027-07-15T15:00:00',
      timeZone: null,
      showWithoutTime: false,
    });

    for (const zone of ['UTC', 'Europe/Berlin', 'America/New_York']) {
      expect(taskDueDisplayDate(task, zone)?.getHours()).toBe(15);
      expect(taskDueDayKey(task, zone)).toBe('2027-07-15');
    }
  });

  it('sorts midnight as a timed task after untimed tasks', () => {
    const tasks = [
      makeTask('midnight', {
        title: 'A',
        due: '2027-07-15T00:00:00',
        showWithoutTime: false,
      }),
      makeTask('untimed', {
        title: 'Z',
        due: '2027-07-15',
        showWithoutTime: true,
      }),
    ];

    const map = groupTasksByDueDay(
      tasks, undefined, 'display', 'Europe/Berlin',
    );

    expect(map.get('2027-07-15')?.map(task => task.id))
      .toEqual(['untimed', 'midnight']);
  });
});

describe('recurring tasks', () => {
  function makeTask(id: string, overrides: Partial<CalendarTask> = {}): CalendarTask {
    return {
      id,
      '@type': 'Task',
      uid: id,
      title: 'Task ' + id,
      description: '',
      due: '2026-09-20',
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
      created: null,
      updated: '2026-09-01T00:00:00Z',
      recurrenceRules: null,
      alerts: null,
      relatedTo: null,
      calendarIds: { 'cal-1': true },
      ...overrides,
    };
  }

  describe('groupTasksByDueDay recurrence expansion', () => {
    it('expands a daily recurring task across the given date range', () => {
      const task = makeTask('walk', {
        title: 'Lauf 🚶',
        due: '2026-09-20',
        recurrenceRules: [createRecurrenceRule('daily')],
      });

      const range = {
        start: new Date('2026-09-20T00:00:00'),
        end: new Date('2026-09-23T23:59:59'),
      };

      const map = groupTasksByDueDay([task], range);
      expect([...map.keys()].sort()).toEqual([
        '2026-09-20',
        '2026-09-21',
        '2026-09-22',
        '2026-09-23',
      ]);

      // Check each day has the task instance with matching due date and occurrence metadata
      const day21 = map.get('2026-09-21');
      expect(day21).toHaveLength(1);
      expect(day21![0].id).toBe('walk:2026-09-21T00:00:00');
      expect(day21![0].seriesId).toBe('walk');
      expect(day21![0].recurrenceId).toBe('2026-09-21T00:00:00');
      expect(day21![0].due).toBe('2026-09-21');
    });

    it('respects recurrenceOverrides by excluding and modifying occurrences', () => {
      const task = makeTask('walk', {
        title: 'Lauf 🚶',
        due: '2026-09-20',
        recurrenceRules: [createRecurrenceRule('daily')],
        recurrenceOverrides: {
          '2026-09-21': { excluded: true },
          '2026-09-22': { title: 'Lauf mit Hund 🐕' },
        },
      });

      const range = {
        start: new Date('2026-09-20T00:00:00'),
        end: new Date('2026-09-23T23:59:59'),
      };

      const map = groupTasksByDueDay([task], range);
      // 2026-09-21 is excluded
      expect([...map.keys()].sort()).toEqual([
        '2026-09-20',
        '2026-09-22',
        '2026-09-23',
      ]);

      // 2026-09-22 has overridden title
      const day22 = map.get('2026-09-22');
      expect(day22).toHaveLength(1);
      expect(day22![0].id).toBe('walk:2026-09-22T00:00:00');
      expect(day22![0].title).toBe('Lauf mit Hund 🐕');
    });

    it('respects until parameter in recurrence rule', () => {
      const task = makeTask('walk', {
        title: 'Lauf 🚶',
        due: '2026-09-20',
        recurrenceRules: [createRecurrenceRule('daily', { until: '2026-09-21T23:59:59' })],
      });

      const range = {
        start: new Date('2026-09-20T00:00:00'),
        end: new Date('2026-09-25T23:59:59'),
      };

      const map = groupTasksByDueDay([task], range);
      expect([...map.keys()].sort()).toEqual([
        '2026-09-20',
        '2026-09-21',
      ]);
    });

    it('renders completed occurrences from recurrenceOverrides including past dates', () => {
      const task = makeTask('weekly', {
        title: 'Weekly Review',
        due: '2026-09-28', // series was advanced to 28th
        recurrenceRules: [createRecurrenceRule('weekly')],
        recurrenceOverrides: {
          '2026-09-21': { progress: 'completed' },
        },
      });

      const range = {
        start: new Date('2026-09-20T00:00:00'),
        end: new Date('2026-10-05T23:59:59'),
      };

      const map = groupTasksByDueDay([task], range);
      // 2026-09-21 must be present because of the completed override!
      expect(map.has('2026-09-21')).toBe(true);
      const occ21 = map.get('2026-09-21')![0];
      expect(occ21.progress).toBe('completed');
      expect(occ21.id).toBe('weekly:2026-09-21T00:00:00');

      // 2026-09-28 must be present as pending
      expect(map.has('2026-09-28')).toBe(true);
      const occ28 = map.get('2026-09-28')![0];
      expect(occ28.progress).toBe('needs-action');
    });

    it('applies overrides keyed by JSCalendar LocalDateTime for all-day tasks (as stored by the server)', () => {
      const task = makeTask('walk', {
        due: '2026-09-20',
        recurrenceRules: [createRecurrenceRule('daily')],
        recurrenceOverrides: {
          '2026-09-21T00:00:00': { excluded: true },
          '2026-09-22T00:00:00': { title: 'Lauf mit Hund 🐕', due: '2026-09-23' },
        },
      });
      const range = { start: new Date('2026-09-20T00:00:00'), end: new Date('2026-09-23T23:59:59') };

      const map = groupTasksByDueDay([task], range);

      expect(map.has('2026-09-21')).toBe(false);
      expect(map.has('2026-09-22')).toBe(false);
      const moved = map.get('2026-09-23')!.find((t) => t.recurrenceId === '2026-09-22T00:00:00');
      expect(moved?.title).toBe('Lauf mit Hund 🐕');
    });
  });

  describe('occurrenceRecurrenceId of a series itself', () => {
    it('is its start, the key servers give the first occurrence', () => {
      const task = makeTask('series', { start: '2026-11-16T00:00:00', due: '2026-11-18T00:00:00', recurrenceRules: [createRecurrenceRule('weekly')] });
      expect(occurrenceRecurrenceId(task)).toBe('2026-11-16T00:00:00');
    });
  });

  describe('recurring tasks across time zone day boundaries', () => {
    const range = {
      start: new Date(2027, 6, 15),
      end: new Date(2027, 6, 15),
    };

    it.each([
      [
        'Etc/UTC',
        '2027-07-10T23:30:00',
        '2027-07-14T23:30:00',
      ],
      [
        'Asia/Tokyo',
        '2027-07-10T01:30:00',
        '2027-07-16T01:30:00',
      ],
    ])('includes occurrences from adjacent days in %s', (
      timeZone, due, expected,
    ) => {
      const previous = useSettingsStore.getState().timeZone;
      useSettingsStore.setState({ timeZone: 'Europe/Berlin' });

      try {
        const task = makeTask('timed', {
          due,
          timeZone,
          showWithoutTime: false,
          recurrenceRules: [createRecurrenceRule('daily')],
        });

        const map = groupTasksByDueDay([task], range);

        expect([...map.keys()]).toEqual(['2027-07-15']);
        expect(map.get('2027-07-15')).toHaveLength(1);
        expect(map.get('2027-07-15')![0]).toMatchObject({
          recurrenceId: expected,
          due: expected,
          timeZone,
        });
      } finally {
        useSettingsStore.setState({ timeZone: previous });
      }
    });
  });
});

describe('the occurrence a tick completes', () => {
  // Ticking off a series completes one occurrence, the first one still open:
  // which one is that?
  function series(overrides: Partial<CalendarTask> = {}): CalendarTask {
    return {
      id: 's1',
      '@type': 'Task',
      calendarIds: { c1: true },
      title: 'Walk',
      due: '2026-09-20T00:00:00',
      showWithoutTime: true,
      progress: 'needs-action',
      recurrenceRules: [createRecurrenceRule('daily')],
      ...overrides,
    } as CalendarTask;
  }

  describe('nextOpenOccurrence', () => {
    it('is the first occurrence of a series nothing was done to', () => {
      expect(nextOpenOccurrence(series())).toMatchObject({ recurrenceId: '2026-09-20T00:00:00', seriesId: 's1', due: '2026-09-20' });
    });

    it('skips occurrences completed, cancelled or left out', () => {
      const next = nextOpenOccurrence(series({
        recurrenceOverrides: {
          '2026-09-20T00:00:00': { progress: 'completed' },
          '2026-09-21T00:00:00': { progress: 'cancelled' },
          '2026-09-22T00:00:00': { excluded: true },
        } as CalendarTask['recurrenceOverrides'],
      }));
      expect(next?.recurrenceId).toBe('2026-09-23T00:00:00');
    });

    it('keeps the due date an override moved the occurrence to', () => {
      const next = nextOpenOccurrence(series({
        recurrenceOverrides: { '2026-09-20T00:00:00': { due: '2026-09-25T00:00:00' } } as CalendarTask['recurrenceOverrides'],
      }));
      expect(next).toMatchObject({ recurrenceId: '2026-09-20T00:00:00', due: '2026-09-25T00:00:00' });
    });

    it('repeats from the start and is due as far after it as the series', () => {
      const next = nextOpenOccurrence(series({
        start: '2026-09-18T09:00:00',
        due: '2026-09-20T17:00:00',
        showWithoutTime: false,
        recurrenceRules: [createRecurrenceRule('weekly')],
        recurrenceOverrides: { '2026-09-18T09:00:00': { progress: 'completed' } } as CalendarTask['recurrenceOverrides'],
      }));
      expect(next).toMatchObject({ recurrenceId: '2026-09-25T09:00:00', due: '2026-09-27T17:00:00' });
    });

    it('repeats a series without a due date by its start, and leaves it without one', () => {
      const next = nextOpenOccurrence(series({ due: null, start: '2026-09-20T08:00:00', showWithoutTime: false }));
      expect(next).toMatchObject({ recurrenceId: '2026-09-20T08:00:00', due: null });
    });

    it('finds an open occurrence years after the start', () => {
      const done = Object.fromEntries(Array.from({ length: 400 }, (_, i) =>
        [format(addDays(new Date(2026, 8, 20), i), "yyyy-MM-dd'T'00:00:00"), { progress: 'completed' }]));
      const next = nextOpenOccurrence(series({ recurrenceOverrides: done as CalendarTask['recurrenceOverrides'] }));
      expect(next?.recurrenceId).toBe('2027-10-25T00:00:00');
    });

    it('is none when every occurrence of a counted series is done', () => {
      expect(nextOpenOccurrence(series({
        recurrenceRules: [createRecurrenceRule('daily', { count: 2 })],
        recurrenceOverrides: {
          '2026-09-20T00:00:00': { progress: 'completed' },
          '2026-09-21T00:00:00': { progress: 'completed' },
        } as CalendarTask['recurrenceOverrides'],
      }))).toBeNull();
    });

    it('is none for a series completed as a whole, and for a task that does not repeat', () => {
      expect(nextOpenOccurrence(series({ progress: 'completed' }))).toBeNull();
      expect(nextOpenOccurrence(series({ recurrenceRules: null }))).toBeNull();
    });
  });

  describe('asListedTask', () => {
    it('expands a series once per task object, and again once the store replaces it', () => {
      const task = series();
      const listed = asListedTask(task);
      expect(listed).toMatchObject({ id: 's1', recurrenceId: '2026-09-20T00:00:00' });
      // The list, its filter counts and the side panel all ask for it.
      expect(asListedTask(task)).toBe(listed);

      const ticked = { ...task, recurrenceOverrides: { '2026-09-20T00:00:00': { progress: 'completed' } } } as CalendarTask;
      expect(asListedTask(ticked)).toMatchObject({ id: 's1', recurrenceId: '2026-09-21T00:00:00' });
    });
  });
});

describe('syncOpenEditTask', () => {
  it('returns the updated task when a non-recurring task is completed', () => {
    const open = makeTask('t1', { progress: 'needs-action' });
    const completed = { ...open, progress: 'completed' as const };
    expect(syncOpenEditTask(open, [completed])).toBe(completed);
  });

  it('advances a recurring task opened from the list to the new next open occurrence', () => {
    const series = makeTask('s1', {
      start: '2026-12-16T00:00:00',
      due: '2026-12-16T00:00:00',
      recurrenceRules: [createRecurrenceRule('weekly')],
    });
    const open = asListedTask(series);
    expect(open.due).toBe('2026-12-16');

    const updatedSeries: CalendarTask = {
      ...series,
      recurrenceOverrides: { '2026-12-16T00:00:00': { progress: 'completed' } },
    };
    const synced = syncOpenEditTask(open, [updatedSeries]);
    expect(synced?.id).toBe('s1');
    expect(synced?.due).toBe('2026-12-23');
    expect(synced?.recurrenceId).toBe('2026-12-23T00:00:00');
    expect(synced?.progress).toBe('needs-action');
  });

  it('shows the completed master when the last occurrence of a bounded series is completed', () => {
    const series = makeTask('s2', {
      start: '2026-12-16T00:00:00',
      due: '2026-12-16T00:00:00',
      recurrenceRules: [{ ...createRecurrenceRule('weekly'), count: 1 }],
    });
    const open = asListedTask(series);
    const doneSeries: CalendarTask = {
      ...series,
      progress: 'completed',
      recurrenceOverrides: { '2026-12-16T00:00:00': { progress: 'completed' } },
    };
    const synced = syncOpenEditTask(open, [doneSeries]);
    expect(synced).toBe(doneSeries);
    expect(synced?.progress).toBe('completed');
  });

  it('updates progress of a specific grid occurrence and returns null if excluded', () => {
    const series = makeTask('s3', {
      start: '2026-12-16T00:00:00',
      due: '2026-12-16T00:00:00',
      recurrenceRules: [createRecurrenceRule('weekly')],
    });
    const gridOcc: CalendarTask = {
      ...series,
      id: 's3:2026-12-23T00:00:00',
      seriesId: 's3',
      recurrenceId: '2026-12-23T00:00:00',
      due: '2026-12-23',
    };
    const completedSeries: CalendarTask = {
      ...series,
      recurrenceOverrides: { '2026-12-23T00:00:00': { progress: 'completed' } },
    };
    const synced = syncOpenEditTask(gridOcc, [completedSeries]);
    expect(synced?.id).toBe('s3:2026-12-23T00:00:00');
    expect(synced?.due).toBe('2026-12-23');
    expect(synced?.progress).toBe('completed');

    const excludedSeries: CalendarTask = {
      ...series,
      recurrenceOverrides: { '2026-12-23T00:00:00': { excluded: true } },
    };
    expect(syncOpenEditTask(gridOcc, [excludedSeries])).toBeNull();
  });

  it('returns null when the task is deleted from the store', () => {
    const open = makeTask('gone');
    expect(syncOpenEditTask(open, [])).toBeNull();
  });

  it('keeps the exact same reference when the store task did not change', () => {
    const series = makeTask('same', {
      start: '2026-12-16T00:00:00',
      due: '2026-12-16T00:00:00',
      recurrenceRules: [createRecurrenceRule('weekly')],
    });
    const open = asListedTask(series);
    expect(syncOpenEditTask(open, [series])).toBe(open);
  });

  it('updates a grid occurrence when moved to another calendar and falls back to master if recurrence is removed', () => {
    const series = makeTask('s4', {
      start: '2026-12-16T00:00:00',
      due: '2026-12-16T00:00:00',
      calendarIds: { 'cal-a': true },
      recurrenceRules: [createRecurrenceRule('weekly')],
    });
    const gridOcc: CalendarTask = {
      ...series,
      id: 's4:2026-12-23T00:00:00',
      seriesId: 's4',
      recurrenceId: '2026-12-23T00:00:00',
      due: '2026-12-23',
    };
    const moved = { ...series, calendarIds: { 'cal-b': true } };
    expect(syncOpenEditTask(gridOcc, [moved])?.calendarIds).toEqual({ 'cal-b': true });

    const nonRecurring = { ...series, recurrenceRules: null };
    expect(syncOpenEditTask(gridOcc, [nonRecurring])).toBe(nonRecurring);
  });
});
