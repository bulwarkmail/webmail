/**
 * ui.setActionState: a plugin's action on a composer surface shows per
 * composer (S/MIME's Sign and Encrypt per draft), and proofreading follows
 * the ticks of the composer it checks.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { InstalledPlugin } from '../plugin-types';

vi.mock('@/stores/toast-store', () => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() },
}));

import { dispatchApiCall } from '../plugin-sandbox/host-api';
import { actionsFor, actionsForComposer, resetActions } from '../plugin-sandbox/actions';
import { registerComposer, resetComposers, type ComposerHandle } from '../plugin-sandbox/composer-registry';
import { draftProtection, OPTIONS_SURFACE } from '../proofreading/protection';

const smime = {
  id: 'smime', name: 'S/MIME', version: '3.0.0', permissions: ['ui:composer-toolbar', 'email:raw-send'],
  grantedPermissions: ['ui:composer-toolbar', 'email:raw-send'], settings: {},
} as unknown as InstalledPlugin;

let a: { id: string; unregister: () => void };
let b: { id: string; unregister: () => void };

beforeEach(async () => {
  resetActions();
  resetComposers();
  a = registerComposer({} as ComposerHandle);
  b = registerComposer({} as ComposerHandle);
  await dispatchApiCall(smime, 'ui.setActions', [OPTIONS_SURFACE, [
    { id: 'sign', label: 'Sign', checked: false, protects: 'sign' },
    { id: 'encrypt', label: 'Encrypt', checked: false, protects: 'encrypt' },
  ]]);
});
afterEach(() => { resetActions(); resetComposers(); });

const entry = (list: ReturnType<typeof actionsFor>, id: string) => list.find((x) => x.id === id)!;

describe('ui.setActionState', () => {
  it('changes the action for one composer only', async () => {
    await dispatchApiCall(smime, 'ui.setActionState', [OPTIONS_SURFACE, 'encrypt', { composerId: a.id, checked: true, label: 'Encrypt (2 keys)' }]);
    expect(entry(actionsForComposer(OPTIONS_SURFACE, a.id), 'encrypt')).toMatchObject({ checked: true, label: 'Encrypt (2 keys)' });
    expect(entry(actionsForComposer(OPTIONS_SURFACE, b.id), 'encrypt')).toMatchObject({ checked: false, label: 'Encrypt' });
    expect(entry(actionsFor(OPTIONS_SURFACE), 'encrypt').checked).toBe(false);
  });

  it('greys an action out for a composer, and goes back with the composer id alone', async () => {
    await dispatchApiCall(smime, 'ui.setActionState', [OPTIONS_SURFACE, 'encrypt', { composerId: a.id, disabled: true }]);
    expect(entry(actionsForComposer(OPTIONS_SURFACE, a.id), 'encrypt').disabled).toBe(true);
    await dispatchApiCall(smime, 'ui.setActionState', [OPTIONS_SURFACE, 'encrypt', { composerId: a.id }]);
    expect(entry(actionsForComposer(OPTIONS_SURFACE, a.id), 'encrypt').disabled).toBeUndefined();
  });

  it('forgets the state when the composer closes', async () => {
    await dispatchApiCall(smime, 'ui.setActionState', [OPTIONS_SURFACE, 'sign', { composerId: a.id, checked: true }]);
    const id = a.id;
    a.unregister();
    expect(entry(actionsForComposer(OPTIONS_SURFACE, id), 'sign').checked).toBe(false);
  });

  it('refuses a closed composer, a surface outside the composer and unknown fields', async () => {
    await expect(dispatchApiCall(smime, 'ui.setActionState', [OPTIONS_SURFACE, 'sign', { composerId: 'nope', checked: true }])).rejects.toThrow(/not open/);
    await expect(dispatchApiCall(smime, 'ui.setActionState', ['reader-actions', 'sign', { composerId: a.id, checked: true }])).rejects.toThrow(/not a composer surface/);
    await expect(dispatchApiCall(smime, 'ui.setActionState', [OPTIONS_SURFACE, 'sign', { composerId: a.id, icon: 'x' }])).rejects.toThrow(/unknown property "icon"/);
  });

  it('refuses a plugin that may not use the surface', async () => {
    const other = { ...smime, id: 'other', permissions: [], grantedPermissions: [] } as unknown as InstalledPlugin;
    await expect(dispatchApiCall(other, 'ui.setActionState', [OPTIONS_SURFACE, 'sign', { composerId: a.id, checked: true }])).rejects.toThrow(/may not add actions/);
  });

  it('pauses proofreading only in the composer whose message is encrypted', async () => {
    await dispatchApiCall(smime, 'ui.setActionState', [OPTIONS_SURFACE, 'encrypt', { composerId: a.id, checked: true }]);
    expect(draftProtection(actionsForComposer(OPTIONS_SURFACE, a.id), [])).toMatchObject({ protected: true, reason: 'encrypt' });
    expect(draftProtection(actionsForComposer(OPTIONS_SURFACE, b.id), [])).toEqual({ protected: false });
  });
});
