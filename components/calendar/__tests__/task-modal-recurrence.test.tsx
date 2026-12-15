import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { useSettingsStore } from '@/stores/settings-store';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { TaskModal } from '../task-modal';
import type { CalendarTask, Calendar } from '@/lib/jmap/types';
import { createRecurrenceRule } from '@/lib/recurrence-rule';

const calendars = [{ id: 'cal-1', name: 'Tasks', isShared: false }] as unknown as Calendar[];

function makeTask(overrides: Partial<CalendarTask> = {}): CalendarTask {
  return {
    id: 'task-1',
    '@type': 'Task',
    uid: 'uid-1',
    title: 'Lauf 🚶',
    description: '',
    due: '2026-09-21',
    showWithoutTime: true,
    priority: 0,
    progress: 'needs-action',
    progressUpdated: null,
    calendarIds: { 'cal-1': true },
    recurrenceRules: null,
    alerts: null,
    ...overrides,
  } as unknown as CalendarTask;
}

describe('TaskModal recurrence handling', () => {
  it('renders recurrence selector defaulting to none for non-recurring task', () => {
    render(<TaskModal task={makeTask()} calendars={calendars} onSave={vi.fn()} onClose={vi.fn()} />);

    const recurrenceSelect = screen.getByLabelText(/recurrence\.title/i);
    expect(recurrenceSelect).toBeInTheDocument();
    expect((recurrenceSelect as HTMLSelectElement).value).toBe('none');
  });

  it('selects daily recurrence when editing a recurring task', () => {
    const task = makeTask({
      recurrenceRules: [createRecurrenceRule('daily')],
    });
    render(<TaskModal task={task} calendars={calendars} onSave={vi.fn()} onClose={vi.fn()} />);

    const recurrenceSelect = screen.getByLabelText(/recurrence\.title/i);
    expect((recurrenceSelect as HTMLSelectElement).value).toBe('daily');
  });

  it('does not save the last due date while the typed one cannot be read', async () => {
    const onSave = vi.fn().mockResolvedValue(undefined);
    render(<TaskModal calendars={calendars} onSave={onSave} onClose={vi.fn()} />);
    fireEvent.change(screen.getByPlaceholderText('tasks.title_placeholder'), { target: { value: 'Pay rent' } });
    const due = screen.getByLabelText('tasks.due_date', { selector: 'input:not([aria-labelledby])' });
    fireEvent.change(due, { target: { value: '2026-11-16' } });
    fireEvent.change(due, { target: { value: '31/31/2026' } });
    fireEvent.blur(due);
    fireEvent.click(screen.getByText('tasks.save'));
    await Promise.resolve();
    expect(onSave).not.toHaveBeenCalled();
    expect(due).toHaveFocus();
  });

  it('saves recurrenceRules when user selects daily recurrence on new task', async () => {
    const onSave = vi.fn().mockResolvedValue(undefined);
    render(<TaskModal calendars={calendars} onSave={onSave} onClose={vi.fn()} />);

    fireEvent.change(screen.getByPlaceholderText('tasks.title_placeholder'), { target: { value: 'Daily Jog' } });
    fireEvent.change(screen.getByLabelText('tasks.due_date', { selector: 'input:not([aria-labelledby])' }), { target: { value: '2026-11-16' } });
    fireEvent.change(screen.getByLabelText(/recurrence\.title/i), { target: { value: 'daily' } });
    fireEvent.click(screen.getByText('tasks.save'));

    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    const patch = onSave.mock.calls[0][0] as Partial<CalendarTask>;
    expect(patch.title).toBe('Daily Jog');
    expect(patch.recurrenceRules).toHaveLength(1);
    expect(patch.recurrenceRules![0]).toMatchObject({
      '@type': 'RecurrenceRule',
      frequency: 'daily',
    });
  });

  it('does not touch recurrenceRules or start when only editing title or due date of an existing recurring task', async () => {
    const onSave = vi.fn().mockResolvedValue(undefined);
    const rule1 = createRecurrenceRule('daily');
    const rule2 = createRecurrenceRule('weekly');
    const task = makeTask({
      due: '2026-09-21',
      start: '2026-09-21T08:00:00',
      recurrenceRules: [rule1, rule2],
    });
    render(<TaskModal task={task} calendars={calendars} onSave={onSave} onClose={vi.fn()} />);

    // Change only due date
    const dueDateInput = screen.getByDisplayValue('09/21/2026');
    fireEvent.change(dueDateInput, { target: { value: '2026-10-01' } });
    fireEvent.click(screen.getByText('tasks.save'));

    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    const patch = onSave.mock.calls[0][0] as Partial<CalendarTask>;
    expect(patch.due).toBe('2026-10-01');
    // recurrence was not touched: recurrenceRules is omitted so multiple rules remain on server
    expect(patch.recurrenceRules).toBeUndefined();
    // start was not in the modal: start is omitted so server start is untouched
    expect(patch).not.toHaveProperty('start');
  });

  it('anchors start at due when an existing task without start is made recurring', async () => {
    const onSave = vi.fn().mockResolvedValue(undefined);
    const task = makeTask({
      due: '2026-09-21',
      start: null,
      recurrenceRules: null,
    });
    render(<TaskModal task={task} calendars={calendars} onSave={onSave} onClose={vi.fn()} />);

    fireEvent.change(screen.getByLabelText(/recurrence\.title/i), { target: { value: 'weekly' } });
    fireEvent.click(screen.getByText('tasks.save'));

    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    const patch = onSave.mock.calls[0][0] as Partial<CalendarTask>;
    expect(patch.recurrenceRules).toHaveLength(1);
    expect(patch.recurrenceRules![0]).toMatchObject({ frequency: 'weekly' });
    expect(patch.start).toBe('2026-09-21');
  });

  it('sets recurrenceRules to null when user removes recurrence from recurring task', async () => {
    const onSave = vi.fn().mockResolvedValue(undefined);
    const task = makeTask({
      recurrenceRules: [createRecurrenceRule('daily')],
    });
    render(<TaskModal task={task} calendars={calendars} onSave={onSave} onClose={vi.fn()} />);

    fireEvent.change(screen.getByLabelText(/recurrence\.title/i), { target: { value: 'none' } });
    fireEvent.click(screen.getByText('tasks.save'));

    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    const patch = onSave.mock.calls[0][0] as Partial<CalendarTask>;
    expect(patch.recurrenceRules).toBeNull();
  });

  it('saves weekly recurrence when selected on new task', async () => {
    const onSave = vi.fn().mockResolvedValue(undefined);
    render(<TaskModal calendars={calendars} onSave={onSave} onClose={vi.fn()} />);

    fireEvent.change(screen.getByPlaceholderText('tasks.title_placeholder'), { target: { value: 'Weekly Review' } });
    fireEvent.change(screen.getByLabelText('tasks.due_date', { selector: 'input:not([aria-labelledby])' }), { target: { value: '2026-11-16' } });
    fireEvent.change(screen.getByLabelText(/recurrence\.title/i), { target: { value: 'weekly' } });
    fireEvent.click(screen.getByText('tasks.save'));

    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    const patch = onSave.mock.calls[0][0] as Partial<CalendarTask>;
    expect(patch.title).toBe('Weekly Review');
    expect(patch.recurrenceRules).toHaveLength(1);
    expect(patch.recurrenceRules![0]).toMatchObject({
      '@type': 'RecurrenceRule',
      frequency: 'weekly',
    });
  });

  it('offers recurrence only once the task has a due date to repeat from', () => {
    render(<TaskModal calendars={calendars} onSave={vi.fn()} onClose={vi.fn()} />);

    expect(screen.queryByLabelText(/recurrence\.title/i)).toBeNull();
    fireEvent.change(screen.getByLabelText('tasks.due_date', { selector: 'input:not([aria-labelledby])' }), { target: { value: '2026-11-16' } });
    expect(screen.getByLabelText(/recurrence\.title/i)).toBeInTheDocument();
  });

  it('sends no rule and no start while a custom rule is still unsaved in the editor', async () => {
    const onSave = vi.fn().mockResolvedValue(undefined);
    render(<TaskModal task={makeTask()} calendars={calendars} onSave={onSave} onClose={vi.fn()} />);

    fireEvent.change(screen.getByLabelText(/recurrence\.title/i), { target: { value: 'custom' } });
    fireEvent.click(screen.getByText('tasks.save'));

    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    const patch = onSave.mock.calls[0][0] as Partial<CalendarTask>;
    expect(patch).not.toHaveProperty('recurrenceRules');
    expect(patch).not.toHaveProperty('start');
  });

  it('moves a start anchored at the due date along when the due date changes', async () => {
    const onSave = vi.fn().mockResolvedValue(undefined);
    const task = makeTask({
      due: '2026-09-21T00:00:00',
      start: '2026-09-21T00:00:00',
      recurrenceRules: [createRecurrenceRule('weekly')],
    });
    render(<TaskModal task={task} calendars={calendars} onSave={onSave} onClose={vi.fn()} />);

    fireEvent.change(screen.getByDisplayValue('09/21/2026'), { target: { value: '2026-09-23' } });
    fireEvent.click(screen.getByText('tasks.save'));

    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    const patch = onSave.mock.calls[0][0] as Partial<CalendarTask>;
    expect(patch.due).toBe('2026-09-23');
    expect(patch.start).toBe('2026-09-23');
    expect(patch).not.toHaveProperty('recurrenceRules');
  });

  it('drops the occurrences done or moved when the task stops repeating', async () => {
    const onSave = vi.fn().mockResolvedValue(undefined);
    const task = makeTask({
      start: '2026-09-21T00:00:00',
      recurrenceRules: [createRecurrenceRule('daily')],
      recurrenceOverrides: { '2026-09-22T00:00:00': { progress: 'completed' } },
    } as Partial<CalendarTask>);
    render(<TaskModal task={task} calendars={calendars} onSave={onSave} onClose={vi.fn()} />);

    fireEvent.change(screen.getByLabelText(/recurrence\.title/i), { target: { value: 'none' } });
    fireEvent.click(screen.getByText('tasks.save'));

    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    const patch = onSave.mock.calls[0][0] as Partial<CalendarTask>;
    expect(patch.recurrenceRules).toBeNull();
    expect(patch.recurrenceOverrides).toBeNull();
  });

  it('keeps the modal open when onSave returns false (save failed)', async () => {
    const onSave = vi.fn().mockResolvedValue(false);
    const onClose = vi.fn();
    render(<TaskModal calendars={calendars} onSave={onSave} onClose={onClose} />);

    fireEvent.change(screen.getByPlaceholderText('tasks.title_placeholder'), { target: { value: 'Failing Task' } });
    fireEvent.click(screen.getByText('tasks.save'));

    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByDisplayValue('Failing Task')).toBeInTheDocument();
  });
});

describe('TaskModal due time zones', () => {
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
    ['2027-07-15T15:00:00', 'Europe/Berlin'],
    ['2027-07-15T15:00:00', null],
  ])('preserves the original due time %s in %s when editing the title', async (due, timeZone) => {
    const onSave = vi.fn().mockResolvedValue(undefined);
    const task = makeTask({
      due,
      timeZone,
      showWithoutTime: false,
    });

    render(<TaskModal task={task} calendars={calendars}
      onSave={onSave} onClose={vi.fn()} />);

    fireEvent.change(
      screen.getByPlaceholderText('tasks.title_placeholder'),
      { target: { value: 'Updated task' } },
    );

    fireEvent.click(screen.getByText('tasks.save'));

    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));

    const patch = onSave.mock.calls[0][0];
    expect(patch.title).toBe('Updated task');
    expect(patch.due).toBe(due);
    expect(patch.showWithoutTime).toBe(false);
    expect(patch).not.toHaveProperty('timeZone');
  });

  it.each([
    ['2027-01-15T14:00:00', '2027-07-15', '2027-07-15T13:00:00'],
    ['2027-07-15T13:00:00', '2027-01-15', '2027-01-15T14:00:00'],
  ])('preserves the displayed time when moving %s to %s', async (due, newDate, expectedDue) => {
    const onSave = vi.fn().mockResolvedValue(undefined);
    const task = makeTask({
      due,
      timeZone: 'Etc/UTC',
      showWithoutTime: false,
    });

    render(<TaskModal task={task} calendars={calendars}
      onSave={onSave} onClose={vi.fn()} />);

    fireEvent.change(
      screen.getByLabelText('tasks.due_date', { selector: 'input:not([aria-labelledby])' }),
      { target: { value: newDate } },
    );

    fireEvent.click(screen.getByText('tasks.save'));

    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));

    expect(onSave.mock.calls[0][0].due).toBe(expectedDue);
    expect(onSave.mock.calls[0][0]).not.toHaveProperty('timeZone');
  });

  it('displays the correct local date after midnight', () => {
    const task = makeTask({
      due: '2027-07-15T23:30:00',
      timeZone: 'Etc/UTC',
      showWithoutTime: false,
    });

    render(<TaskModal task={task} calendars={calendars}
      onSave={vi.fn()} onClose={vi.fn()} />);

    expect(screen.getByLabelText('tasks.due_date', { selector: 'input:not([aria-labelledby])' }))
      .toHaveValue('07/16/2027');
  });
});
