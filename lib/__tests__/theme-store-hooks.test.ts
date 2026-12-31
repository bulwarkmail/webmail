import { describe, it, expect, vi, beforeEach } from 'vitest';
import { clearAllHooks, themeHooks } from '@/lib/plugin-hooks';
import { useThemeStore } from '@/stores/theme-store';

beforeEach(() => {
  clearAllHooks();
  useThemeStore.setState({ theme: 'light', resolvedTheme: 'light', activeThemeId: null });
});

describe('theme hooks', () => {
  it('ignores a light theme transform that finishes after switching to dark', async () => {
    const light = Promise.withResolvers<string>();
    themeHooks.onThemeBeforeApply.register('slow', (css, { variant }) => variant === 'light' ? light.promise : css);
    const store = useThemeStore.getState();
    store.activateTheme('builtin-qui');
    store.setTheme('dark');
    light.resolve(':root { --color-primary: #112233; }');
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(document.getElementById('active-theme')?.textContent).toContain('.dark');
  });

  it('tells plugins when the colour scheme changes', () => {
    const fn = vi.fn();
    themeHooks.onThemeChange.register('t', fn);

    useThemeStore.getState().setTheme('dark');

    expect(fn).toHaveBeenCalledWith({ theme: 'dark', resolved: 'dark' });
  });

  it('tells plugins when another theme is activated, and not when nothing changed', () => {
    const fn = vi.fn();
    themeHooks.onCustomThemeChange.register('t', fn);

    useThemeStore.setState({ activeThemeId: 'ocean' });
    useThemeStore.setState({ activeThemeId: 'ocean' });

    expect(fn).toHaveBeenCalledTimes(1);
    expect(fn).toHaveBeenCalledWith({ themeId: 'ocean' });
  });
});
