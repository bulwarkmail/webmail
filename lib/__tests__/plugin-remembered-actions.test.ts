/**
 * Plugin actions drawn from the last start: kept per bundle hash, drawn
 * before the plugin is up, replaced by its own list, and a click on one
 * waits for the plugin (or gives up after a limit).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ACTION_WAIT_MS,
  ActionNotReadyError,
  actionsFor,
  dropRememberedActions,
  isStaticAction,
  resetActions,
  restoreRememberedActions,
  runAction,
  setActionDispatcher,
  setPluginActions,
  settleRememberedActions,
  settleRememberedActionsOf,
  showRememberedActionsOf,
} from '../plugin-sandbox/actions';
import type { InstalledPlugin } from '../plugin-types';
import { ACTIONS_PREFIX, forgetHostKeysOf } from '../plugin-sandbox/host-keys';
import { clearPluginStorageForAccount, hostOnlyPluginKey } from '../plugin-sandbox/storage-scope';
import { useAccountStore } from '@/stores/account-store';

/** Where the actions of 'tasks' are kept for the account signed in (acc-1). */
const KEY = hostOnlyPluginKey('tasks', 'acc-1', 'actions');

const dispatch = vi.fn().mockResolvedValue(undefined);
const flush = () => new Promise((r) => setTimeout(r, 0));
const labels = (surface: string) => actionsFor(surface).map((a) => a.label);

/** A first start with bundle `hash` that set these actions, written to storage. */
async function firstStart(hash: string, surface: string, actions: Parameters<typeof setPluginActions>[3]) {
  restoreRememberedActions('tasks', 'Tasks', hash);
  setPluginActions('tasks', 'Tasks', surface, actions);
  settleRememberedActions('tasks');
  await flush();
  // The page reloads: nothing in memory.
  resetActions();
}

beforeEach(() => {
  localStorage.clear();
  useAccountStore.setState({ activeAccountId: 'acc-1' });
  resetActions();
  dispatch.mockClear();
  setActionDispatcher(dispatch);
});
afterEach(() => { vi.useRealTimers(); });

describe('remembered actions', () => {
  it('draws the last list at once on the next start with the same bundle', async () => {
    await firstStart('h1', 'reader-actions', [{ id: 'make', label: 'Make task', icon: 'checkbox' }]);
    expect(labels('reader-actions')).toEqual([]);

    restoreRememberedActions('tasks', 'Tasks', 'h1');

    expect(labels('reader-actions')).toEqual(['Make task']);
    expect(actionsFor('reader-actions')[0].remembered).toBe(true);
  });

  it('draws nothing from another bundle and forgets the old record', async () => {
    await firstStart('h1', 'reader-actions', [{ id: 'make', label: 'Make task' }]);

    restoreRememberedActions('tasks', 'Tasks', 'h2');

    expect(labels('reader-actions')).toEqual([]);
    expect(localStorage.getItem(KEY)).toBeNull();
  });

  it("is replaced by the plugin's own list, and what it doesn't set again goes once it is up", async () => {
    restoreRememberedActions('tasks', 'Tasks', 'h1');
    setPluginActions('tasks', 'Tasks', 'reader-actions', [{ id: 'make', label: 'Make task' }]);
    setPluginActions('tasks', 'Tasks', 'top-bar-actions', [{ id: 'open', label: 'Open tasks' }]);
    settleRememberedActions('tasks');
    await flush();
    resetActions();

    restoreRememberedActions('tasks', 'Tasks', 'h1');
    expect(labels('top-bar-actions')).toEqual(['Open tasks']);
    setPluginActions('tasks', 'Tasks', 'reader-actions', [{ id: 'make', label: 'Create task' }]);
    expect(labels('reader-actions')).toEqual(['Create task']);
    expect(actionsFor('reader-actions')[0].remembered).toBeUndefined();

    settleRememberedActions('tasks');
    expect(labels('top-bar-actions')).toEqual([]);
    await flush();
    expect(JSON.parse(localStorage.getItem(KEY)!).surfaces).toEqual({ 'reader-actions': [{ id: 'make', label: 'Create task' }] });
  });

  it('waits for the plugin with actions whose look the plugin decides', async () => {
    await firstStart('h1', 'top-bar-actions', [
      { id: 'filter', label: 'Filter', pressed: true },
      { id: 'count', label: 'Inbox zero', badge: 3 },
      { id: 'mine', label: 'Mine', notBadge: 'assigned' },
      { id: 'fixed', label: 'Fixed', pressed: false, static: true },
      { id: 'plain', label: 'Plain' },
    ]);

    restoreRememberedActions('tasks', 'Tasks', 'h1');

    expect(labels('top-bar-actions')).toEqual(['Fixed', 'Plain']);
  });

  it('infers which actions are static', () => {
    expect(isStaticAction({ id: 'a', label: 'A' })).toBe(true);
    expect(isStaticAction({ id: 'a', label: 'A', checked: false })).toBe(false);
    expect(isStaticAction({ id: 'a', label: 'A', disabled: true })).toBe(false);
    expect(isStaticAction({ id: 'a', label: 'A', checked: true, static: true })).toBe(true);
    expect(isStaticAction({ id: 'a', label: 'A', hasBadge: 'x', static: true })).toBe(false);
  });

  it('takes the remembered actions down, and forgets them, when the plugin fails to start', async () => {
    await firstStart('h1', 'reader-actions', [{ id: 'make', label: 'Make task' }]);
    restoreRememberedActions('tasks', 'Tasks', 'h1');

    dropRememberedActions('tasks');

    expect(labels('reader-actions')).toEqual([]);
    expect(localStorage.getItem(KEY)).toBeNull();
  });

  it('are removed with the plugin', async () => {
    await firstStart('h1', 'reader-actions', [{ id: 'make', label: 'Make task' }]);
    forgetHostKeysOf('tasks');
    expect(localStorage.getItem(KEY)).toBeNull();
  });

  it('ignores a record that fails the checks', () => {
    localStorage.setItem(KEY, JSON.stringify({ hash: 'h1', surfaces: { 'reader-actions': [{ id: 'bad id!', label: 'X' }], 'not-a-surface': [{ id: 'a', label: 'A' }] } }));

    restoreRememberedActions('tasks', 'Tasks', 'h1');

    expect(labels('reader-actions')).toEqual([]);
    expect(labels('not-a-surface')).toEqual([]);
  });
});

describe('remembered actions and accounts', () => {
  it('are kept for the account signed in, and another account draws none of them', async () => {
    await firstStart('h1', 'reader-actions', [{ id: 'make', label: 'Task for Anna Becker' }]);
    useAccountStore.setState({ activeAccountId: 'acc-2' });
    restoreRememberedActions('tasks', 'Tasks', 'h1');
    expect(labels('reader-actions')).toEqual([]);
  });

  it('go when the account signs out', async () => {
    await firstStart('h1', 'reader-actions', [{ id: 'make', label: 'Task for Anna Becker' }]);
    expect(localStorage.getItem(KEY)).not.toBeNull();
    clearPluginStorageForAccount('acc-1');
    expect(localStorage.getItem(KEY)).toBeNull();
    restoreRememberedActions('tasks', 'Tasks', 'h1');
    expect(labels('reader-actions')).toEqual([]);
  });

  it('are not kept while nobody is signed in', async () => {
    useAccountStore.setState({ activeAccountId: null });
    await firstStart('h1', 'reader-actions', [{ id: 'make', label: 'Make task' }]);
    expect(Object.keys(localStorage).filter((k) => k.includes('actions'))).toEqual([]);
  });

  it('removes the record kept for everyone before', () => {
    localStorage.setItem(ACTIONS_PREFIX + 'tasks', JSON.stringify({ hash: 'h1', surfaces: { 'reader-actions': [{ id: 'make', label: 'Task for Anna Becker' }] } }));
    restoreRememberedActions('tasks', 'Tasks', 'h1');
    expect(labels('reader-actions')).toEqual([]);
    expect(localStorage.getItem(ACTIONS_PREFIX + 'tasks')).toBeNull();
  });
});

describe('remembered actions on the first render', () => {
  const plugin = (over: Partial<InstalledPlugin>) => ({ id: 'tasks', name: 'Tasks', enabled: true, status: 'installed', bundleHash: '"H1"', ...over }) as InstalledPlugin;

  it('are drawn when the plugin list is read from storage, before the bundle loads', async () => {
    await firstStart('h1', 'reader-actions', [{ id: 'make', label: 'Make task' }]);

    showRememberedActionsOf([plugin({})]);

    expect(labels('reader-actions')).toEqual(['Make task']);
  });

  it('are not drawn for a plugin that is off, failed, or has another bundle', async () => {
    await firstStart('h1', 'reader-actions', [{ id: 'make', label: 'Make task' }]);
    showRememberedActionsOf([plugin({ enabled: false })]);
    showRememberedActionsOf([plugin({ status: 'error' })]);
    expect(labels('reader-actions')).toEqual([]);
    showRememberedActionsOf([plugin({ bundleHash: 'h2' })]);
    expect(labels('reader-actions')).toEqual([]);
  });

  it('come down once the plugins have started, for one that is not running', async () => {
    await firstStart('h1', 'reader-actions', [{ id: 'make', label: 'Make task' }]);
    showRememberedActionsOf([plugin({})]);

    settleRememberedActionsOf([{ id: 'tasks', status: 'disabled' }]);

    expect(labels('reader-actions')).toEqual([]);
  });
});

describe('a click before the plugin is up', () => {
  it('waits and is delivered once the plugin is up', async () => {
    await firstStart('h1', 'reader-actions', [{ id: 'make', label: 'Make task' }]);
    restoreRememberedActions('tasks', 'Tasks', 'h1');
    const action = actionsFor('reader-actions')[0];

    const click = runAction(action, 'reader-actions', { emailId: 'e1' });
    await flush();
    expect(dispatch).not.toHaveBeenCalled();

    setPluginActions('tasks', 'Tasks', 'reader-actions', [{ id: 'make', label: 'Make task' }]);
    settleRememberedActions('tasks');
    await click;

    expect(dispatch).toHaveBeenCalledWith('tasks', 'reader-actions', 'make', { emailId: 'e1' });
  });

  it('gives up after the limit', async () => {
    await firstStart('h1', 'reader-actions', [{ id: 'make', label: 'Make task' }]);
    vi.useFakeTimers();
    restoreRememberedActions('tasks', 'Tasks', 'h1');

    const click = runAction(actionsFor('reader-actions')[0], 'reader-actions', {});
    const settled = expect(click).rejects.toBeInstanceOf(ActionNotReadyError);
    await vi.advanceTimersByTimeAsync(ACTION_WAIT_MS + 10);
    await settled;
    expect(dispatch).not.toHaveBeenCalled();
  });

  it('fails when the plugin fails to start or no longer offers the action', async () => {
    await firstStart('h1', 'reader-actions', [{ id: 'make', label: 'Make task' }, { id: 'old', label: 'Old' }]);
    restoreRememberedActions('tasks', 'Tasks', 'h1');
    const [make, old] = actionsFor('reader-actions');

    const gone = runAction(old, 'reader-actions', {});
    setPluginActions('tasks', 'Tasks', 'reader-actions', [{ id: 'make', label: 'Make task' }]);
    settleRememberedActions('tasks');
    await expect(gone).rejects.toBeInstanceOf(ActionNotReadyError);

    resetActions();
    restoreRememberedActions('tasks', 'Tasks', 'h1');
    const failed = runAction(make, 'reader-actions', {});
    dropRememberedActions('tasks');
    await expect(failed).rejects.toBeInstanceOf(ActionNotReadyError);
    expect(dispatch).not.toHaveBeenCalled();
  });

  it('goes straight through for a plugin the loader did not start from memory', async () => {
    setPluginActions('p', 'P', 'reader-actions', [{ id: 'a', label: 'A' }]);
    await runAction(actionsFor('reader-actions')[0], 'reader-actions', {});
    expect(dispatch).toHaveBeenCalledOnce();
  });
});
