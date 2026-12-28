import { act, fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { pluginStorage } from '@/lib/plugin-storage';
import { useThemeStore } from '@/stores/theme-store';
import { ThemeCustomTokens } from '../theme-custom-tokens';

vi.mock('@/lib/plugin-storage', async () => (await import('@/lib/__tests__/helpers/plugin-storage')).emptyPluginStorage());

it('shows the colours of a theme that finishes loading while the editor is open', async () => {
  const theme = { ...useThemeStore.getState().installedThemes[0], id: 'sea', builtIn: false, css: '', skin: undefined };
  useThemeStore.setState({ installedThemes: [theme], activeThemeId: null, resolvedTheme: 'light' });
  const sheet = Promise.withResolvers<string>();
  vi.mocked(pluginStorage.getThemeCSS).mockReturnValue(sheet.promise);
  render(<ThemeCustomTokens isDark={false} />);
  fireEvent.click(screen.getByTestId('toggle-custom-tokens'));
  act(() => useThemeStore.getState().activateTheme(theme.id));
  await act(async () => { sheet.resolve(':root { --color-primary: #124578; }'); });
  expect(getComputedStyle(document.documentElement).getPropertyValue('--color-primary')).toBe('#124578');
  expect(screen.getByLabelText('tokens.primary hex')).toHaveValue('#124578');
});
