import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { TaskModal } from '../task-modal';
import type { Calendar, CalendarTask } from '@/lib/jmap/types';

// What the task window sends on Save, and how often.

const calendars = [{ id: 'cal-1', name: 'Tasks', isShared: false }] as unknown as Calendar[];

const taskWithPriority = (priority: number) => ({
  id: 'task-1', '@type': 'Task', uid: 'uid-1', title: 'Pay rent', description: '', due: null, showWithoutTime: true,
  priority, progress: 'needs-action', progressUpdated: null, calendarIds: { 'cal-1': true }, alerts: null,
} as unknown as CalendarTask);

const priorityField = () => screen.getByLabelText('tasks.priority');

describe('the priority of a task another app set', () => {
  it.each([3, 7])('stays %i when only the title changes', async (priority) => {
    const onSave = vi.fn().mockResolvedValue(undefined);
    render(<TaskModal task={taskWithPriority(priority)} calendars={calendars} onSave={onSave} onClose={vi.fn()} />);
    fireEvent.change(screen.getByLabelText('tasks.title_placeholder'), { target: { value: 'Pay the rent' } });
    fireEvent.click(screen.getByText('tasks.save'));
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    expect({ priority, ...onSave.mock.calls[0][0] }).toMatchObject({ title: 'Pay the rent', priority });
  });

  it('changes when another level is picked', async () => {
    const onSave = vi.fn().mockResolvedValue(undefined);
    render(<TaskModal task={taskWithPriority(3)} calendars={calendars} onSave={onSave} onClose={vi.fn()} />);
    fireEvent.change(priorityField(), { target: { value: 'low' } });
    fireEvent.click(screen.getByText('tasks.save'));
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    expect(onSave.mock.calls[0][0].priority).toBe(9);
  });
});

describe('Ctrl+Enter in the task window', () => {
  it('saves once while the save is running, and again after it failed', async () => {
    const answers: ((saved: boolean) => void)[] = [];
    const onSave = vi.fn(() => new Promise<boolean>((resolve) => { answers.push(resolve); }));
    render(<TaskModal calendars={calendars} onSave={onSave} onClose={vi.fn()} />);
    const title = screen.getByLabelText('tasks.title_placeholder');
    fireEvent.change(title, { target: { value: 'Pay rent' } });
    const press = () => act(async () => { fireEvent.keyDown(title, { key: 'Enter', ctrlKey: true }); });
    await press();
    await press();
    expect(onSave).toHaveBeenCalledTimes(1);
    await act(async () => answers[0](false));
    await press();
    expect(onSave).toHaveBeenCalledTimes(2);
  });
});
