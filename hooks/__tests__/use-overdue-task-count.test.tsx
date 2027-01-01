import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useOverdueTaskCount } from '../use-overdue-task-count';
import { emitPushStateChange } from '@/lib/push-events';
import { useAccountStore } from '@/stores/account-store';
import { useAuthStore } from '@/stores/auth-store';
import { useCalendarStore } from '@/stores/calendar-store';
import { useSettingsStore } from '@/stores/settings-store';
import { useTaskStore } from '@/stores/task-store';
import type { IJMAPClient } from '@/lib/jmap/client-interface';
import type { CalendarTask } from '@/lib/jmap/types';

const task = (id: string, extra: Partial<CalendarTask> = {}) =>
  ({ id, calendarIds: { work: true }, due: '2026-03-01T09:00:00', ...extra }) as CalendarTask;

const getCalendarTasks = vi.fn(async () => [] as CalendarTask[]);
const client = { getCalendarTasks } as unknown as IJMAPClient;

function push(role: 'active' | 'background' = 'active', type = 'CalendarEvent') {
  emitPushStateChange({ '@type': 'StateChange', changed: { a: { [type]: 's' } } }, client, role as never);
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date(2026, 2, 10, 23, 59, 30));
  getCalendarTasks.mockClear();
  useAuthStore.setState({ client: client as never });
  useSettingsStore.setState({ timeZone: 'auto', proInterface: false });
  useAccountStore.setState({ accounts: [] });
  useCalendarStore.setState({ hiddenTaskListIds: [] });
  useTaskStore.setState({ tasks: [], loads: 0, accountClients: null });
});

afterEach(() => {
  vi.useRealTimers();
});

describe('useOverdueTaskCount', () => {
  it('counts what the Tasks app lists under Overdue, in the lists switched on', () => {
    useTaskStore.setState({
      tasks: [
        task('late'),
        task('done', { progress: 'completed' }),
        task('cancelled', { progress: 'cancelled' }),
        task('today', { due: '2026-03-10T08:00:00' }),
        task('unticked', { calendarIds: { home: true } }),
      ],
    });
    useCalendarStore.setState({ hiddenTaskListIds: ['home'] });
    const { result } = renderHook(() => useOverdueTaskCount(true));
    expect(result.current).toBe(1);
  });

  it('counts a task due today once the day is over', () => {
    useTaskStore.setState({ tasks: [task('today', { due: '2026-03-10T08:00:00' })] });
    const { result } = renderHook(() => useOverdueTaskCount(true));
    expect(result.current).toBe(0);
    act(() => { vi.advanceTimersByTime(60_000); });
    expect(result.current).toBe(1);
  });

  it('reads the tasks once, shortly after the bar appears, and only with Tasks in it', async () => {
    renderHook(() => useOverdueTaskCount(false));
    await act(() => vi.advanceTimersByTimeAsync(5000));
    expect(getCalendarTasks).not.toHaveBeenCalled();
    const bar = renderHook(() => useOverdueTaskCount(true));
    expect(getCalendarTasks).not.toHaveBeenCalled();
    await act(() => vi.advanceTimersByTimeAsync(5000));
    bar.unmount();
    renderHook(() => useOverdueTaskCount(true));
    await act(() => vi.advanceTimersByTimeAsync(5000));
    expect(getCalendarTasks).toHaveBeenCalledTimes(1);
  });

  it('reads the tasks of every login where the Tasks view shows them together', async () => {
    useSettingsStore.setState({ proInterface: true });
    useAccountStore.setState({ accounts: [{ id: 'one', isConnected: true }] as never });
    useAuthStore.setState({ getClientForAccount: () => ({ ...client, supportsCalendars: () => true }) as never });
    getCalendarTasks.mockResolvedValueOnce([task('late')]);
    useCalendarStore.setState({ hiddenTaskListIds: ['one::home'] });
    const { result } = renderHook(() => useOverdueTaskCount(true));
    await act(() => vi.advanceTimersByTimeAsync(5000));
    expect(useTaskStore.getState().tasks[0].calendarIds).toEqual({ 'one::work': true });
    expect(result.current).toBe(1);
  });

  it('reads the tasks again after a push when no page did', async () => {
    renderHook(() => useOverdueTaskCount(true));
    await act(() => useTaskStore.getState().fetchTasks(client));
    getCalendarTasks.mockClear();
    push();
    push();
    await act(() => vi.advanceTimersByTimeAsync(5000));
    expect(getCalendarTasks).toHaveBeenCalledTimes(1);
  });

  it('leaves it to a page that reads them itself', async () => {
    renderHook(() => useOverdueTaskCount(true));
    await act(() => useTaskStore.getState().fetchTasks(client));
    push();
    await act(() => useTaskStore.getState().fetchTasks(client));
    getCalendarTasks.mockClear();
    await act(() => vi.advanceTimersByTimeAsync(5000));
    expect(getCalendarTasks).not.toHaveBeenCalled();
  });

  it('asks nothing after a push while Tasks is not in the bar', async () => {
    const hidden = renderHook(() => useOverdueTaskCount(false));
    useTaskStore.setState({ loads: 1, tasks: [task('late')] });
    expect(hidden.result.current).toBe(0);
    push();
    await act(() => vi.advanceTimersByTimeAsync(5000));
    expect(getCalendarTasks).not.toHaveBeenCalled();
  });
});
