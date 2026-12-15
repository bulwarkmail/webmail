import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { useSettingsStore } from '@/stores/settings-store';
import { asListedTask, filterTasksByCalendars, groupTasksByDueDay, syncOpenEditTask, taskDueDayKey, taskDueDisplayDate } from '../calendar-tasks';
import { createRecurrenceRule } from '../recurrence-rule';
import type { CalendarTask } from '@/lib/jmap/types';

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

  it('places a UTC task on its local due day in winter', () => {
    expect(taskDueDayKey(makeTask('utc-winter', {
      due: '2027-01-15T23:30:00',
      timeZone: 'Etc/UTC',
      showWithoutTime: false,
    }))).toBe('2027-01-16');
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
