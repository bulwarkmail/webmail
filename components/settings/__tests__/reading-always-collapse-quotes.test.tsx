import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ReadingSettings } from '../reading-settings';
import { useSettingsStore } from '@/stores/settings-store';
import { usePolicyStore } from '@/stores/policy-store';

// Settings > Reading has "Always collapse quoted text", off by default.

vi.mock('../settings-section', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../settings-section')>()),
  SettingsSection: ({ children }: { children: React.ReactNode }) => <div data-testid="section">{children}</div>,
}));
vi.mock('../downloads-settings', () => ({ DownloadsSettings: () => null }));

describe('Reading > Always collapse quoted text', () => {
  beforeEach(() => {
    useSettingsStore.getState().resetToDefaults();
    usePolicyStore.setState({ isSettingHidden: () => false, isSettingLocked: () => false });
  });

  it('is off by default and turns on', () => {
    render(<ReadingSettings />);
    const toggle = screen.getByTestId('settings-always-collapse-quotes');
    expect(screen.getByText('always_collapse_quotes.label')).toBeInTheDocument();
    expect(toggle.getAttribute('aria-checked')).toBe('false');

    fireEvent.click(toggle);

    expect(useSettingsStore.getState().alwaysCollapseQuotes).toBe(true);
  });

  it('is gone when the organisation hides it', () => {
    usePolicyStore.setState({ isSettingHidden: (key: string) => key === 'alwaysCollapseQuotes' });
    render(<ReadingSettings />);
    expect(screen.queryByTestId('settings-always-collapse-quotes')).toBeNull();
    expect(screen.getByTestId('settings-mark-read-on-reply')).toBeInTheDocument();
  });
});
