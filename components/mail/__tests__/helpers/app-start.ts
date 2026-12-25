import { vi } from 'vitest';
import { usePluginStore } from '@/stores/plugin-store';
import { useThemeStore } from '@/stores/theme-store';

/**
 * Lets the mail page start in jsdom: no network, no plugins, no themes from the server. For
 * `beforeEach`; the globals go with `vi.unstubAllGlobals()`.
 */
export function stubAppStart() {
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('Unexpected network request')));
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  usePluginStore.setState({ initializePlugins: vi.fn().mockResolvedValue(undefined) });
  useThemeStore.setState({ syncServerThemes: vi.fn().mockResolvedValue(undefined) });
}
