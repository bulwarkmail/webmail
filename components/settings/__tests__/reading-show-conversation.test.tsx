import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ReadingSettings } from '../reading-settings';
import { useSettingsStore } from '@/stores/settings-store';
import { usePolicyStore } from '@/stores/policy-store';

// Settings > Reading has "Show the whole conversation", on by default.

vi.mock('../settings-section', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../settings-section')>()),
  SettingsSection: ({ children }: { children: React.ReactNode }) => <div data-testid="section">{children}</div>,
}));
vi.mock('../downloads-settings', () => ({ DownloadsSettings: () => null }));

describe('Reading > Show the whole conversation', () => {
  beforeEach(() => {
    useSettingsStore.getState().resetToDefaults();
    usePolicyStore.setState({ isSettingHidden: () => false, isSettingLocked: () => false });
  });

  it('is on by default and turns off', () => {
    render(<ReadingSettings />);
    const toggle = screen.getByTestId('settings-show-conversation');
    expect(screen.getByText('show_conversation.label')).toBeInTheDocument();
    expect(toggle.getAttribute('aria-checked')).toBe('true');

    fireEvent.click(toggle);

    expect(useSettingsStore.getState().showConversationInReader).toBe(false);
  });

  it('is gone when the organisation hides it', () => {
    usePolicyStore.setState({ isSettingHidden: (key: string) => key === 'showConversationInReader' });
    render(<ReadingSettings />);
    expect(screen.queryByTestId('settings-show-conversation')).toBeNull();
    expect(screen.getByTestId('settings-mark-read-on-reply')).toBeInTheDocument();
  });
});
