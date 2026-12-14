import { beforeEach, describe, expect, it } from 'vitest';
import { useSettingsStore } from '../settings-store';
import { DEFAULT_SETTINGS } from '../settings-state';
import { migrateSettings } from '../settings-migrations';

// Upgrades start at 1.10.0, which stored version 7. A copy left by an older
// build starts over from the defaults instead of being converted, and the
// app still starts.

const initial = useSettingsStore.getState();

function store(state: Record<string, unknown>, version: number) {
  localStorage.setItem('settings-storage', JSON.stringify({ state, version }));
}

beforeEach(() => {
  localStorage.clear();
  useSettingsStore.setState(initial, true);
});

describe('settings stored before 1.10.0', () => {
  it.each([0, 1, 4, 6])('a copy from version %i starts from the defaults, without throwing', async (version) => {
    store({
      listDensity: 'compact',
      density: 'compact',
      protocolMailtoOpenMode: 'active-session',
      allMailFolderIds: ['inbox'],
      preferredIdentityIds: ['id-1'],
      enableAllMailView: true,
      sendDelaySeconds: 30,
      showPreview: false,
    }, version);

    await expect(useSettingsStore.persist.rehydrate()).resolves.not.toThrow();

    const state = useSettingsStore.getState() as unknown as Record<string, unknown>;
    expect(state.density).toBe(DEFAULT_SETTINGS.density);
    expect(state.showPreview).toBe(DEFAULT_SETTINGS.showPreview);
    expect(state.sendDelaySeconds).toBe(DEFAULT_SETTINGS.sendDelaySeconds);
    expect(state.allMailFolderIds).toEqual({});
    expect(state.preferredIdentityIds).toEqual({});
    expect(state).not.toHaveProperty('listDensity');
    expect(state).not.toHaveProperty('protocolMailtoOpenMode');
    expect(state).not.toHaveProperty('enableAllMailView');
  });

  it('a copy from version 7 (1.10.0) keeps what the user set', async () => {
    store({ density: 'compact', showPreview: false, allMailFolderIds: { a: ['inbox'] }, preferredIdentityIds: { a: 'id-1' } }, 7);

    await useSettingsStore.persist.rehydrate();

    const state = useSettingsStore.getState();
    expect(state.density).toBe('compact');
    expect(state.showPreview).toBe(false);
    expect(state.allMailFolderIds).toEqual({ a: ['inbox'] });
    expect(state.preferredIdentityIds).toEqual({ a: 'id-1' });
  });

  it('a malformed folder or identity map from version 7 on becomes an empty map', () => {
    const out = migrateSettings({ allMailFolderIds: ['inbox'], preferredIdentityIds: 'id-1' }, 7) as unknown as Record<string, unknown>;
    expect(out.allMailFolderIds).toEqual({});
    expect(out.preferredIdentityIds).toEqual({});
  });

  it('an imported file from before 1.10.0 no longer carries its mailto open mode over', () => {
    useSettingsStore.getState().importSettings(JSON.stringify({ protocolMailtoOpenMode: 'active-session' }));
    expect(useSettingsStore.getState().protocolOpenMode).toBe(DEFAULT_SETTINGS.protocolOpenMode);
  });
});
