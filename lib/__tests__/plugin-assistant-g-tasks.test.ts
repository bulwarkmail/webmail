import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { InstalledPlugin } from '../plugin-types';
import type { IJMAPClient } from '../jmap/client-interface';
import type { Calendar, CalendarTask } from '../jmap/types';
import { useAuthStore } from '@/stores/auth-store';
import { useCalendarStore } from '@/stores/calendar-store';
import { useTaskStore } from '@/stores/task-store';
import { taskHooks } from '../plugin-hooks';
import { clearUndoTokens } from '../plugin-sandbox/assistant/c.undo';

vi.mock('@/stores/toast-store', () => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() },
}));

import { dispatchApiCall } from '../plugin-sandbox/host-api';
import { onOpenTask, resetOpenTask } from '../plugin-sandbox/open-task';
import { onPageNavigation, resetPageNavigation } from '../plugin-sandbox/page-navigation';
import { OPEN_TASK_WAIT_MS } from '../plugin-sandbox/assistant/g.open';
import { useSettingsStore } from '@/stores/settings-store';

// Area g: a plugin deletes a task and can take that back. The host keeps the
// task as the server held it and hands out a token; only a single task of
// the user's own account comes with one.

function plugin(id: string, perms: string[]): InstalledPlugin {
  return {
    id, name: id, version: '1.0.0', author: 'test', description: '',
    type: 'hook', permissions: perms, grantedPermissions: perms, entrypoint: 'index.js',
    enabled: true, status: 'running', settings: {},
  };
}
const WRITE = plugin('assistant', ['tasks:read', 'tasks:write']);
const OTHER = plugin('other', ['tasks:read', 'tasks:write']);
const READ = plugin('reader', ['tasks:read']);

const todo = { id: 'cal-todo', name: 'To do', color: null, isVisible: true, isDefault: false, isTasksOnly: true } as Calendar;

function task(over: Partial<CalendarTask> = {}): CalendarTask {
  return {
    id: 't1', uid: 'tu1', '@type': 'Task', calendarIds: { 'cal-todo': true }, title: 'Pay rent',
    description: 'Before the 3rd', due: '2026-05-01T17:00:00', showWithoutTime: false, progress: 'completed', priority: 1,
    keywords: { home: true }, created: '2026-04-01T08:00:00Z', updated: '2026-04-02T08:00:00Z',
    alerts: { a1: { '@type': 'Alert', trigger: { '@type': 'OffsetTrigger', offset: '-PT15M', relativeTo: 'end' }, action: 'display', acknowledged: null, relatedTo: null } },
    links: { mail: { '@type': 'Link', href: 'https://mail.example/mail/message/m1', cid: null, contentType: null, size: null, rel: 'describedby', display: null, title: 'Rent' } },
    relatedTo: { '<m1@example.com>': { '@type': 'Relation', relation: null } },
    recurrenceRules: null,
    ...over,
  } as CalendarTask;
}

let client: Record<string, ReturnType<typeof vi.fn>>;
let onServer: CalendarTask[];

beforeEach(() => {
  clearUndoTokens();
  onServer = [task()];
  client = {
    getAccountId: vi.fn(() => 'acc1'),
    getCalendarTasks: vi.fn(async () => onServer),
    getCalendarTask: vi.fn(async (id: string) => onServer.find((t) => t.id === id) ?? null),
    createCalendarTask: vi.fn(async (t: Partial<CalendarTask>) => task({ ...t, id: 'restored' })),
    deleteCalendarTask: vi.fn(async () => undefined),
  };
  useAuthStore.setState({ client: client as unknown as IJMAPClient });
  useCalendarStore.setState({ calendars: [todo], events: [], error: null });
  useTaskStore.setState({ tasks: [] });
});

afterEach(() => {
  useAuthStore.setState({ client: null });
  useCalendarStore.setState({ calendars: [], events: [] });
  useTaskStore.setState({ tasks: [] });
  taskHooks.onBeforeTaskDelete.removePlugin('veto');
  taskHooks.onBeforeTaskCreate.removePlugin('veto');
});

const call = (p: InstalledPlugin, method: string, ...args: unknown[]) => dispatchApiCall(p, method, args);
const remove = (id = 't1', p = WRITE) => call(p, 'tasks.delete', id) as Promise<{ undoToken: string | null }>;

describe('tasks.delete with undo', () => {
  it('deletes a task and puts it back as the server held it, with the same uid', async () => {
    const { undoToken } = await remove();
    expect(undoToken).toEqual(expect.any(String));
    expect(client.deleteCalendarTask).toHaveBeenCalledWith('t1');
    expect(useTaskStore.getState().tasks).toEqual([]);

    expect(await call(WRITE, 'tasks.undoDelete', undoToken)).toEqual({ id: 'restored' });
    const { id: _id, created: _created, updated: _updated, ...kept } = task();
    // Everything but what the server sets itself: done, due, priority, alerts, links and relations too.
    expect(client.createCalendarTask.mock.calls).toEqual([[kept]]);
    expect(useTaskStore.getState().tasks.map((t) => t.id)).toEqual(['restored']);
    // A token works once.
    await expect(call(WRITE, 'tasks.undoDelete', undoToken)).rejects.toThrow(/can't be undone any more/);
    expect(client.createCalendarTask).toHaveBeenCalledTimes(1);
  });

  it('takes the server\'s copy, not an older one from the list', async () => {
    useTaskStore.setState({ tasks: [task({ title: 'Old title', description: '' })] });
    const { undoToken } = await remove();
    await call(WRITE, 'tasks.undoDelete', undoToken);
    expect(client.createCalendarTask.mock.calls[0][0]).toMatchObject({ title: 'Pay rent', description: 'Before the 3rd', uid: 'tu1' });
  });

  it('gives no token for a task it can\'t put back as it was, and still deletes it', async () => {
    const cases: [string, Partial<CalendarTask>][] = [
      ['a repeating task', { recurrenceRules: [{ '@type': 'RecurrenceRule', frequency: 'weekly' }] as never }],
      ['a task with changed occurrences', { recurrenceOverrides: { '2026-05-08T17:00:00': { title: 'Once' } } }],
      ['a task of a shared calendar', { isShared: true, accountId: 'acc2' }],
    ];
    for (const [name, over] of cases) {
      onServer = [task(over)];
      client.deleteCalendarTask.mockClear();
      expect(await remove(), name).toEqual({ undoToken: null });
      expect(client.deleteCalendarTask, name).toHaveBeenCalledTimes(1);
    }
    // One the list knows as another login's is not even read from the server.
    client.getCalendarTask.mockClear();
    useTaskStore.setState({ tasks: [task({ localAccountId: 'login2' })] });
    expect(await remove()).toEqual({ undoToken: null });
    expect(client.getCalendarTask).not.toHaveBeenCalled();
  });

  it('deletes nothing and gives no token when another plugin stops the delete', async () => {
    taskHooks.onBeforeTaskDelete.register('veto', () => false);
    expect(await remove()).toEqual({ undoToken: null });
    expect(client.deleteCalendarTask).not.toHaveBeenCalled();
    expect(useTaskStore.getState().tasks).toEqual([]);
  });

  it('keeps the token when the task could not be created again', async () => {
    const { undoToken } = await remove();
    taskHooks.onBeforeTaskCreate.register('veto', () => false);
    await expect(call(WRITE, 'tasks.undoDelete', undoToken)).rejects.toThrow(/was not created again/);
    taskHooks.onBeforeTaskCreate.removePlugin('veto');
    expect(await call(WRITE, 'tasks.undoDelete', undoToken)).toEqual({ id: 'restored' });
  });

  it('lets only the plugin that deleted the task undo it, and only with tasks:write', async () => {
    const { undoToken } = await remove();
    await expect(call(OTHER, 'tasks.undoDelete', undoToken)).rejects.toThrow(/can't be undone any more/);
    await expect(call(READ, 'tasks.undoDelete', undoToken)).rejects.toThrow(/lacks permission "tasks:write"/);
    await expect(call(READ, 'tasks.delete', 't1')).rejects.toThrow(/lacks permission "tasks:write"/);
    await expect(call(WRITE, 'tasks.undoDelete', 42)).rejects.toThrow(/undoToken must be a string/);
    expect(client.createCalendarTask).not.toHaveBeenCalled();
  });

  it('refuses a task that does not exist', async () => {
    await expect(remove('nope')).rejects.toThrow(/no task with id "nope"/);
  });
});

// Area g: ui.openTask from a page without the calendar. The tab moves to
// the task view, and the task opens once the calendar there has loaded it.

let n = 0;
function opener(permissions: string[]): InstalledPlugin {
  n += 1;
  return {
    id: `opener-${n}`, name: 'Opener', version: '1.0.0', author: '', description: '', type: 'hook',
    permissions, grantedPermissions: permissions, entrypoint: 'index.js', enabled: true, status: 'running', settings: {}, managed: true,
  };
}
const open = (p: InstalledPlugin, id: unknown = 't1') => dispatchApiCall(p, 'ui.openTask', [id]) as Promise<boolean>;

describe('ui.openTask from any page', () => {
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

  it('moves the tab to the task view and opens the task once the calendar there has it', async () => {
    onPageNavigation((href) => { moved.push(href); });
    const result = open(opener(['tasks:read']));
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
    const result = open(opener(['ui:tasks']), 'gone');
    await vi.advanceTimersByTimeAsync(OPEN_TASK_WAIT_MS + 500);
    await expect(result).resolves.toBe(false);
    expect(moved).toEqual(['/calendar/tasks']);
  });

  it('opens the task at once, without moving the tab, when the calendar on screen has it', async () => {
    onPageNavigation((href) => { moved.push(href); });
    onOpenTask((id) => id === 't1');
    await expect(open(opener(['tasks:read']))).resolves.toBe(true);
    expect(moved).toEqual([]);
  });

  it('answers false and leaves the tab where it is while the user has tasks turned off', async () => {
    useSettingsStore.setState({ enableCalendarTasks: false });
    onPageNavigation((href) => { moved.push(href); });
    await expect(open(opener(['tasks:read']))).resolves.toBe(false);
    expect(moved).toEqual([]);
  });

  it('answers false while nothing can move the tab', async () => {
    await expect(open(opener(['tasks:read']))).resolves.toBe(false);
  });

  it('needs ui:tasks or tasks:read and a task id, before anything moves', async () => {
    onPageNavigation((href) => { moved.push(href); });
    await expect(open(opener(['calendar:read']))).rejects.toThrow(/lacks permission "ui:tasks" or "tasks:read"/);
    await expect(open(opener(['tasks:read']), 42)).rejects.toThrow(/taskId/);
    expect(moved).toEqual([]);
  });
});
