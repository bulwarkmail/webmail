import { vi } from 'vitest';

/**
 * A plugin storage with nothing in it (jsdom has no IndexedDB), for `vi.mock`:
 *
 *   vi.mock('@/lib/plugin-storage', async () => (await import('./helpers/plugin-storage')).emptyPluginStorage());
 *
 * `over` replaces single methods, for a test that finds something stored.
 */
export const emptyPluginStorage = (over: Record<string, unknown> = {}) => ({
  pluginStorage: {
    saveCode: vi.fn(async () => {}),
    getCode: vi.fn(async () => null),
    codeIds: vi.fn(async () => []),
    deleteCode: vi.fn(async () => {}),
    saveThemeCSS: vi.fn(async () => {}),
    getThemeCSS: vi.fn(async () => null),
    deleteThemeCSS: vi.fn(async () => {}),
    saveThemeSkin: vi.fn(async () => {}),
    getThemeSkin: vi.fn(async () => null),
    deleteThemeSkin: vi.fn(async () => {}),
    savePreview: vi.fn(async () => {}),
    deletePreview: vi.fn(async () => {}),
    ...over,
  },
  fileStorage: { clearFiles: vi.fn(async () => {}) },
});
