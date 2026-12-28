import { act, fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { InstalledTheme } from '@/lib/plugin-types';

// Settings > Appearance > Interface layout: with Tabs chosen and a theme installed that is
// made for them, one row asks once whether to use it.

vi.mock('@/hooks/use-media-query', async (importOriginal) => ({ ...(await importOriginal<object>()), useIsDesktop: () => true, useMediaQuery: () => false }));

const { LayoutSection } = await import('../layout-settings');
const { useTabsThemeQuestion } = await import('@/lib/tabs-theme-question');
const { usePolicyStore } = await import('@/stores/policy-store');
const { useSettingsStore } = await import('@/stores/settings-store');
const { useThemeStore } = await import('@/stores/theme-store');
const { DEFAULT_POLICY, DEFAULT_THEME_POLICY } = await import('@/lib/admin/types');

const theme: InstalledTheme = {
  id: 'made-for-tabs', name: 'Panes', version: '1.0.0', author: 'A', description: '', css: ':root { --color-background: #fff; }',
  variants: ['light', 'dark'], enabled: true, builtIn: false, layout: { proInterface: true },
};
const question = () => screen.queryByTestId('tabs-theme-question');
const [use, no] = [0, 1].map((i) => () => question()!.querySelectorAll('button')[i]);

beforeEach(() => {
  localStorage.clear();
  useTabsThemeQuestion.setState({ over: false });
  usePolicyStore.setState({ policy: { ...DEFAULT_POLICY } });
  useThemeStore.setState({ installedThemes: [theme], activeThemeId: null });
  useSettingsStore.setState({ proInterface: false });
});

describe('the question about a theme made for tabs', () => {
  it('comes with Tabs, and an answer ends it for good', () => {
    const view = render(<LayoutSection />);
    expect(question()).toBeNull();
    act(() => useSettingsStore.setState({ proInterface: true }));
    fireEvent.click(no());
    expect(question()).toBeNull();
    expect(useThemeStore.getState().activeThemeId).toBeNull();
    expect(localStorage.getItem('bulwark.tabsTheme.v1')).not.toBeNull();
    view.unmount();
    render(<LayoutSection />);
    expect(question()).toBeNull();
  });

  it('switches the theme on, and stays away once the theme is off again', () => {
    useSettingsStore.setState({ proInterface: true });
    render(<LayoutSection />);
    fireEvent.click(use());
    expect(useThemeStore.getState().activeThemeId).toBe(theme.id);
    act(() => useThemeStore.getState().activateTheme(null));
    expect(question()).toBeNull();
  });

  it.each([
    ['forces a theme', { forceEnabledThemes: ['made-for-tabs'] }],
    ['turned the theme off', { themePolicy: { ...DEFAULT_THEME_POLICY, disabledThemes: ['made-for-tabs'] } }],
    ['decides about tabs', { restrictions: { proInterface: { locked: true } } }],
  ])('is not asked where the organisation %s', (_, policy) => {
    useSettingsStore.setState({ proInterface: true });
    usePolicyStore.setState({ policy: { ...DEFAULT_POLICY, ...policy } as never });
    render(<LayoutSection />);
    expect(question()).toBeNull();
  });
});
