import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { InstalledPlugin } from '../plugin-types';

vi.mock('@/stores/toast-store', () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() } }));

import { register, deregister, offersForSlot, subscribe } from '../plugin-sandbox/registry';
import { dispatchApiCall } from '../plugin-sandbox/host-api';
import { forgetHostKeysOf } from '../plugin-sandbox/host-keys';
import { offersNow } from '../plugin-sandbox/slot-narrowing';
import { clearPluginStorageForAccount } from '../plugin-sandbox/storage-scope';
import { useAccountStore } from '@/stores/account-store';

const plugin = {
  id: 'agenda', name: 'Agenda', version: '1.0.0', author: '', description: '', type: 'hook', entrypoint: 'index.js',
  permissions: ['ui:sidebar-widget', 'ui:email-details'], grantedPermissions: ['ui:sidebar-widget', 'ui:email-details'],
  enabled: true, status: 'running', settings: {}, managed: true,
} as unknown as InstalledPlugin;

function activate() {
  register({
    plugin, code: '', tier: 'untrusted', background: {} as never, hookDisposables: [],
    slotOffers: [
      { name: 'sidebar-section', order: 100, hasShouldShow: false },
      { name: 'email-detail-sidebar', order: 100, hasShouldShow: false },
    ],
  });
}

beforeEach(() => {
  useAccountStore.setState({ activeAccountId: 'acc-1' });
});

afterEach(() => {
  deregister('agenda');
  localStorage.clear();
});

describe('api.ui.setOfferedSlots', () => {
  it('takes declared slots down and puts them back without a reload', async () => {
    activate();
    const seen = vi.fn();
    const off = subscribe(seen);
    expect(offersForSlot('email-detail-sidebar').map((o) => o.pluginId)).toEqual(['agenda']);
    await dispatchApiCall(plugin, 'ui.setOfferedSlots', [['sidebar-section']]);
    expect(seen).toHaveBeenCalled();
    expect(offersForSlot('email-detail-sidebar')).toEqual([]);
    expect(offersForSlot('sidebar-section').map((o) => o.pluginId)).toEqual(['agenda']);
    await dispatchApiCall(plugin, 'ui.setOfferedSlots', [null]);
    expect(offersForSlot('email-detail-sidebar').map((o) => o.pluginId)).toEqual(['agenda']);
    off();
  });

  it('keeps the choice for the next page load, until the plugin is removed', async () => {
    activate();
    await dispatchApiCall(plugin, 'ui.setOfferedSlots', [['email-detail-sidebar']]);
    deregister('agenda');
    // Next load: the remembered offers come back, narrowed from the first render.
    activate();
    expect(offersForSlot('sidebar-section')).toEqual([]);
    forgetHostKeysOf('agenda');
    expect(offersNow('agenda', 'sidebar-section')).toBe(true);
  });

  // A choice of the account's (where calendar-agenda goes), not of the browser's.
  it('keeps the choice per account, and drops it with the account at sign-out', async () => {
    activate();
    await dispatchApiCall(plugin, 'ui.setOfferedSlots', [['email-detail-sidebar']]);
    expect(offersNow('agenda', 'sidebar-section')).toBe(false);
    useAccountStore.setState({ activeAccountId: 'acc-2' });
    expect(offersNow('agenda', 'sidebar-section')).toBe(true);
    useAccountStore.setState({ activeAccountId: 'acc-1' });
    expect(offersNow('agenda', 'sidebar-section')).toBe(false);
    clearPluginStorageForAccount('acc-1');
    expect(offersNow('agenda', 'sidebar-section')).toBe(true);
  });

  it('takes over a choice kept per browser by an older version', () => {
    localStorage.setItem('plugin-slot-narrowing:agenda', JSON.stringify(['email-detail-sidebar']));
    expect(offersNow('agenda', 'sidebar-section')).toBe(true);
    expect(localStorage.getItem('plugin-slot-narrowing:agenda')).toBeNull();
  });

  it('only takes away: an undeclared slot does not appear, and a name must be a slot', async () => {
    activate();
    await dispatchApiCall(plugin, 'ui.setOfferedSlots', [['side-panel']]);
    expect(offersForSlot('side-panel')).toEqual([]);
    await expect(dispatchApiCall(plugin, 'ui.setOfferedSlots', [['nope']])).rejects.toThrow(/not a slot/);
    await expect(dispatchApiCall(plugin, 'ui.setOfferedSlots', ['sidebar-section'])).rejects.toThrow(/list/);
  });
});
