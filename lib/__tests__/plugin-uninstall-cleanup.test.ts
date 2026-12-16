/**
 * Uninstalling a plugin: its onUninstall runs within a budget while it still
 * runs, and what the account keeps for it in synced settings goes on every
 * browser.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/stores/toast-store', () => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() },
}));

import { appLifecycleHooks, UNINSTALL_HOOK_BUDGET_MS } from '../plugin-hooks';
import { runUninstallHook } from '../plugin-sandbox/loader';
import { register, deregister } from '../plugin-sandbox/registry';
import { exportPluginSync, forgetSyncedPlugin, importPluginSync, setPluginSyncAccount } from '../plugin-sandbox/synced-prefs';
import { pluginSyncKey } from '../plugin-sync';

describe('onUninstall', () => {
  afterEach(() => {
    appLifecycleHooks.onUninstall.removePlugin('p');
    deregister('p');
    vi.useRealTimers();
  });

  function activate(): void {
    register({ plugin: { id: 'p' } as never, code: '', tier: 'untrusted', background: {} as never, slotOffers: [], hookDisposables: [] });
  }

  it('reaches only the plugin being removed, with the reason', async () => {
    activate();
    const mine = vi.fn();
    const other = vi.fn();
    appLifecycleHooks.onUninstall.register('p', mine);
    appLifecycleHooks.onUninstall.register('q', other);
    await runUninstallHook('p', 'admin');
    expect(mine).toHaveBeenCalledWith({ reason: 'admin' });
    expect(other).not.toHaveBeenCalled();
    appLifecycleHooks.onUninstall.removePlugin('q');
  });

  it('stops waiting after the budget', async () => {
    vi.useFakeTimers();
    activate();
    appLifecycleHooks.onUninstall.register('p', () => new Promise(() => {}));
    let done = false;
    void runUninstallHook('p', 'user').then(() => { done = true; });
    await vi.advanceTimersByTimeAsync(UNINSTALL_HOOK_BUDGET_MS - 100);
    expect(done).toBe(false);
    await vi.advanceTimersByTimeAsync(200);
    expect(done).toBe(true);
  });

  it('does nothing for a plugin that is not running', async () => {
    const handler = vi.fn();
    appLifecycleHooks.onUninstall.register('p', handler);
    await runUninstallHook('p', 'user');
    expect(handler).not.toHaveBeenCalled();
  });
});

describe('synced settings of an uninstalled plugin', () => {
  beforeEach(() => {
    localStorage.clear();
    setPluginSyncAccount(() => 'acc1');
  });

  it('turns its synced keys into tombstones and clears its settings, so other browsers drop them', () => {
    const at = Date.now() - 1000;
    importPluginSync('acc1', {
      [pluginSyncKey.storage('papra', 'organization')]: { at, v: 'org-1' },
      [pluginSyncKey.settings('papra')]: { at, v: { size: 2 } },
      [pluginSyncKey.storage('other', 'k')]: { at, v: 1 },
    });
    forgetSyncedPlugin('papra');
    const record = exportPluginSync('acc1');
    expect(record[pluginSyncKey.storage('papra', 'organization')]).toMatchObject({ gone: true });
    expect(record[pluginSyncKey.settings('papra')]).toMatchObject({ v: {} });
    expect(record[pluginSyncKey.storage('other', 'k')]).toMatchObject({ v: 1 });

    // Another browser that still has the old value takes the removal.
    localStorage.setItem('plugin:papra:@acc1:organization', '"org-1"');
    localStorage.removeItem('plugin-sync:@acc1');
    importPluginSync('acc1', { [pluginSyncKey.storage('papra', 'organization')]: { at, v: 'org-1' } });
    importPluginSync('acc1', record);
    expect(localStorage.getItem('plugin:papra:@acc1:organization')).toBeNull();
  });
});
