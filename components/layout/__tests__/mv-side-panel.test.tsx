import { act, render, screen, fireEvent } from '@testing-library/react';
import { describe, it, expect, beforeEach } from 'vitest';
import { MvSidePanel } from '../mv-side-panel';
import { runLayoutCommand } from '@/lib/layout-commands';
import { usePolicyStore } from '@/stores/policy-store';
import { useCalendarStore } from '@/stores/calendar-store';
import { useSettingsStore } from '@/stores/settings-store';
import { useTaskStore } from '@/stores/task-store';
import type { CalendarTask } from '@/lib/jmap/types';

describe('MvSidePanel', () => {
  beforeEach(() => {
    localStorage.clear();
    useCalendarStore.setState({ supportsCalendar: true, calendars: [], events: [] } as never);
    useSettingsStore.setState({ enableCalendarTasks: false } as never);
    useTaskStore.setState({ tasks: [] } as never);
  });

  it('offers only the apps that are there, and opens and closes their panel', () => {
    const { container } = render(<MvSidePanel />);
    expect(screen.getByRole('button', { name: 'calendar' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'mv_tasks' })).toBeNull();
    expect(container.querySelector('[data-mv-side-panel]')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'calendar' }));
    expect(container.querySelector('[data-mv-side-panel="calendar"]')).not.toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'calendar' }));
    expect(container.querySelector('[data-mv-side-panel]')).toBeNull();
  });

  it('adds Tasks when tasks are turned on', () => {
    useSettingsStore.setState({ enableCalendarTasks: true } as never);
    render(<MvSidePanel />);
    expect(screen.getByRole('button', { name: 'mv_tasks' })).toBeInTheDocument();
  });

  it('shows date-only task due dates on their local calendar day', () => {
    useSettingsStore.setState({ enableCalendarTasks: true } as never);
    useTaskStore.setState({
      tasks: [{
        id: 't1',
        '@type': 'Task',
        title: 'Tax return',
        calendarIds: { cal: true },
        progress: 'needs-action',
        priority: 0,
        due: '2031-10-30',
        showWithoutTime: true,
      } as unknown as CalendarTask],
    } as never);
    render(<MvSidePanel />);
    fireEvent.click(screen.getByRole('button', { name: 'mv_tasks' }));
    expect(screen.getByText('Oct 30, 2031')).toBeInTheDocument();
  });

  it('leaves the apps out with pluginsOnly', () => {
    useSettingsStore.setState({ enableCalendarTasks: true } as never);
    const { container } = render(<MvSidePanel pluginsOnly />);
    expect(screen.queryByRole('button', { name: 'calendar' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'mv_tasks' })).toBeNull();
    expect(container.firstChild).toBeNull();
  });

  it('draws nothing without any app to show', () => {
    useCalendarStore.setState({ supportsCalendar: false } as never);
    const { container } = render(<MvSidePanel />);
    expect(container.firstChild).toBeNull();
  });

  it('leaves Tasks out when the policy turns them off', () => {
    useSettingsStore.setState({ enableCalendarTasks: true } as never);
    const before = usePolicyStore.getState().isFeatureEnabled;
    usePolicyStore.setState({ isFeatureEnabled: ((name: string) => name !== 'calendarTasksEnabled') as never });
    render(<MvSidePanel />);
    expect(screen.queryByRole('button', { name: 'mv_tasks' })).toBeNull();
    usePolicyStore.setState({ isFeatureEnabled: before });
  });

  it('in the Pro shell starts closed without a strip, opens on Today by the command, and is open again next time', () => {
    const first = render(<MvSidePanel pro />);
    expect(first.container.firstChild).toBeNull();
    let answered = false;
    act(() => { answered = runLayoutCommand('side-panel'); });
    expect(answered).toBe(true);
    expect(first.container.querySelector('[data-side-panel="today"]')).not.toBeNull();
    fireEvent.click(first.container.querySelector('[data-side-panel-button="calendar"]')!);
    first.unmount();

    const second = render(<MvSidePanel pro />);
    expect(second.container.querySelector('[data-side-panel="calendar"]')).not.toBeNull();
    act(() => { runLayoutCommand('side-panel'); });
    expect(second.container.firstChild).toBeNull();
  });

  it('answers no command with nothing to show', () => {
    useCalendarStore.setState({ supportsCalendar: false } as never);
    render(<MvSidePanel pro />);
    expect(runLayoutCommand('side-panel')).toBe(false);
  });
});
