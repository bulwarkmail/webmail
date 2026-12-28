import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { RailFoldButton, RailUnfoldButton } from '../navigation-rail/rail-fold';
import { ownSettings } from '@/stores/settings-layer';
import { useSettingsStore } from '@/stores/settings-store';
import { useThemeStore } from '@/stores/theme-store';

afterEach(() => { act(() => useThemeStore.setState({ activeThemeId: null, installedThemes: [] })); });

it('folds the rail only under a theme that lays out the window, and never in the user\'s own settings', () => {
  // A phone's width has no layer.
  window.matchMedia = vi.fn((media: string) => ({ matches: true, media, addEventListener: () => {}, removeEventListener: () => {} })) as never;
  render(<><RailFoldButton /><RailUnfoldButton /></>);
  expect(screen.queryByRole('button')).toBeNull();
  act(() => useThemeStore.setState({ activeThemeId: 'th', installedThemes: [{ id: 'th', layout: { statusBar: true } }] as never }));
  fireEvent.click(screen.getByRole('button', { name: 'hide_rail' }));
  expect(useSettingsStore.getState().railFolded).toBe(true);
  expect(ownSettings(useSettingsStore.getState()).railFolded).toBe(false);
  fireEvent.click(screen.getByRole('button', { name: 'show_rail' }));
  expect(useSettingsStore.getState().railFolded).toBe(false);
});
