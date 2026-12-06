import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { InstalledPlugin } from '../plugin-types';

vi.mock('@/stores/toast-store', () => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() },
}));

import { dispatchApiCall } from '../plugin-sandbox/host-api';
import { snapshotHostFeatures } from '../plugin-sandbox/host-features';
import { onOpenTask, resetOpenTask } from '../plugin-sandbox/open-task';
import { onPageNavigation, resetPageNavigation } from '../plugin-sandbox/page-navigation';
import { OPEN_TASK_WAIT_MS } from '../plugin-sandbox/assistant/g.open';
import { useCalendarStore } from '@/stores/calendar-store';
import { useSettingsStore } from '@/stores/settings-store';

// Area g: ui.openTask from a page without the calendar. The tab moves to
// the task view, and the task opens once the calendar there has loaded it.

let n = 0;
function plugin(permissions: string[]): InstalledPlugin {
  n += 1;
  return {
    id: `opener-${n}`, name: 'Opener', version: '1.0.0', author: '', description: '', type: 'hook',
    permissions, grantedPermissions: permissions, entrypoint: 'index.js', enabled: true, status: 'running', settings: {}, managed: true,
  };
}
const open = (p: InstalledPlugin, id: unknown = 't1') => dispatchApiCall(p, 'ui.openTask', [id]) as Promise<boolean>;

let moved: string[];

beforeEach(() => {
  vi.useFakeTimers();
  resetOpenTask();
  resetPageNavigation();
  moved = [];
  useSettingsStore.setState({ enableCalendarTasks: true });
  useCalendarStore.setState({ viewMode: 'month' });
});
afterEach(() => { vi.useRealTimers(); });

describe('ui.openTask from any page', () => {
  it('says so in api.host.features', () => {
    expect(snapshotHostFeatures()).toMatchObject({ openTaskAnywhere: true });
  });

  it('moves the tab to the task view and opens the task once the calendar there has it', async () => {
    onPageNavigation((href) => { moved.push(href); });
    const result = open(plugin(['tasks:read']));
    await vi.advanceTimersByTimeAsync(200);
    expect(moved).toEqual(['/calendar/tasks']);
    expect(useCalendarStore.getState().viewMode).toBe('tasks');
    // The calendar mounts; its tasks arrive a moment later.
    let loaded = false;
    const asked: string[] = [];
    onOpenTask((id) => { asked.push(id); return loaded; });
    await vi.advanceTimersByTimeAsync(400);
    expect(asked.length).toBeGreaterThan(0);
    loaded = true;
    await vi.advanceTimersByTimeAsync(200);
    await expect(result).resolves.toBe(true);
    expect(new Set(asked)).toEqual(new Set(['t1']));
    // Once open it is not opened again.
    const calls = asked.length;
    await vi.advanceTimersByTimeAsync(2000);
    expect(asked).toHaveLength(calls);
  });

  it('gives up when the task view does not have the task in time', async () => {
    onPageNavigation((href) => { moved.push(href); });
    onOpenTask(() => false);
    const result = open(plugin(['ui:tasks']), 'gone');
    await vi.advanceTimersByTimeAsync(OPEN_TASK_WAIT_MS + 500);
    await expect(result).resolves.toBe(false);
    expect(moved).toEqual(['/calendar/tasks']);
  });

  it('opens the task at once, without moving the tab, when the calendar on screen has it', async () => {
    onPageNavigation((href) => { moved.push(href); });
    onOpenTask((id) => id === 't1');
    await expect(open(plugin(['tasks:read']))).resolves.toBe(true);
    expect(moved).toEqual([]);
  });

  it('answers false and leaves the tab where it is while the user has tasks turned off', async () => {
    useSettingsStore.setState({ enableCalendarTasks: false });
    onPageNavigation((href) => { moved.push(href); });
    await expect(open(plugin(['tasks:read']))).resolves.toBe(false);
    expect(moved).toEqual([]);
  });

  it('answers false while nothing can move the tab', async () => {
    await expect(open(plugin(['tasks:read']))).resolves.toBe(false);
  });

  it('needs ui:tasks or tasks:read and a task id, before anything moves', async () => {
    onPageNavigation((href) => { moved.push(href); });
    await expect(open(plugin(['calendar:read']))).rejects.toThrow(/lacks permission "ui:tasks" or "tasks:read"/);
    await expect(open(plugin(['tasks:read']), 42)).rejects.toThrow(/taskId/);
    expect(moved).toEqual([]);
  });
});
