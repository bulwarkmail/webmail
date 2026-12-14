import { describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/browser-navigation', () => ({ apiFetch: vi.fn() }));

import { useSettingsStore } from '../settings-store';

// An export file or a server copy is JSON from outside this page: a name
// every object has (toString, constructor, __proto__) is no setting.

describe('importing a settings blob', () => {
  it('takes only the settings, not names every object has', () => {
    const ok = useSettingsStore.getState().importSettings('{"toString":"x","constructor":1,"__proto__":{"polluted":true},"showPreview":false}');
    expect(ok).toBe(true);
    const state = useSettingsStore.getState() as unknown as Record<string, unknown>;
    expect(state.showPreview).toBe(false);
    expect(Object.prototype.hasOwnProperty.call(state, 'toString')).toBe(false);
    expect(Object.prototype.hasOwnProperty.call(state, 'constructor')).toBe(false);
    expect(state.polluted).toBeUndefined();
    expect(Object.getPrototypeOf(state)).toBe(Object.prototype);
  });
});
