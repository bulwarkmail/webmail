/**
 * api.storage.onChange: every frame of a plugin, and its background, hears
 * when one of its keys changes, from this tab, another tab, or (synced keys)
 * another browser of the account. Plugins polled storage for this before.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useAccountStore } from '@/stores/account-store';

vi.mock('@/stores/toast-store', () => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() },
}));

const plugin = { id: 'notes', name: 'Notes', version: '1.0.0', permissions: [], settings: {}, settingsSchema: {} } as never;

// The bridge is a large module: its first import is slow under a loaded test run.
describe('host side', { timeout: 30_000 }, () => {
  let sent: unknown[];
  let destroy: () => void;

  beforeEach(async () => {
    localStorage.clear();
    useAccountStore.setState({ activeAccountId: 'acc1' } as never);
    const { createBackgroundInstance } = await import('@/lib/plugin-sandbox/host-bridge');
    const instance = createBackgroundInstance({ plugin, tier: 'privileged', code: '', locale: 'en' });
    sent = [];
    (instance as unknown as { pendingInit: unknown }).pendingInit = null;
    (instance as unknown as { send: (m: unknown) => void }).send = (m) => sent.push(m);
    destroy = () => instance.destroy();
  }, 30_000);

  afterEach(() => {
    destroy();
    document.body.innerHTML = '';
  });

  const storageChanges = () => sent.filter((m) => (m as { type: string }).type === 'storage-change');

  it('tells the plugin\'s frames about a set and a remove in this tab', async () => {
    const { dispatchApiCall } = await import('@/lib/plugin-sandbox/host-api');
    await dispatchApiCall(plugin, 'storage.set', ['draft', { text: 'hi' }]);
    await dispatchApiCall(plugin, 'storage.remove', ['draft']);
    expect(storageChanges()).toEqual([
      { type: 'storage-change', key: 'draft', value: { text: 'hi' }, removed: false },
      { type: 'storage-change', key: 'draft', value: null, removed: true },
    ]);
  });

  it('stays quiet for the same value again and for removing a missing key', async () => {
    const { dispatchApiCall } = await import('@/lib/plugin-sandbox/host-api');
    await dispatchApiCall(plugin, 'storage.set', ['n', 1]);
    await dispatchApiCall(plugin, 'storage.set', ['n', 1]);
    await dispatchApiCall(plugin, 'storage.remove', ['missing']);
    expect(storageChanges()).toHaveLength(1);
  });

  it('passes on another tab\'s change of the signed-in account\'s keys only', () => {
    const fire = (key: string, newValue: string | null) =>
      window.dispatchEvent(new StorageEvent('storage', { key, newValue, storageArea: localStorage }));
    fire('plugin:notes:@acc1:count', '3');
    fire('plugin:notes:@acc2:count', '4');
    fire('plugin:other:@acc1:count', '5');
    fire('settings', '{}');
    expect(storageChanges()).toEqual([{ type: 'storage-change', key: 'count', value: 3, removed: false }]);
  });

  it('passes on a synced value that arrived from another browser', async () => {
    const { importPluginSync } = await import('@/lib/plugin-sandbox/synced-prefs');
    const { pluginSyncKey } = await import('@/lib/plugin-sync');
    importPluginSync('acc1', { [pluginSyncKey.storage('notes', 'list')]: { at: Date.now(), v: ['a'] } });
    expect(storageChanges()).toEqual([{ type: 'storage-change', key: 'list', value: ['a'], removed: false }]);
  });
});
