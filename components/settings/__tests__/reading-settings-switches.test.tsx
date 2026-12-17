import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ReadingSettings } from '../reading-settings';
import { useSettingsStore } from '@/stores/settings-store';
import { usePolicyStore } from '@/stores/policy-store';

// Switches on Settings > Reading.

vi.mock('../settings-section', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../settings-section')>()),
  SettingsSection: ({ children }: { children: React.ReactNode }) => <div data-testid="section">{children}</div>,
}));
vi.mock('../downloads-settings', () => ({ DownloadsSettings: () => null }));


describe('always collapse quoted text', () => {
  // Settings > Reading has "Always collapse quoted text", off by default.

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
});

describe('mark as read after replying', () => {
  // #1756: Settings > Reading has "Mark as read after replying or forwarding", on
  // by default and apart from "Mark as read".

  describe('Reading > Mark as read after replying or forwarding (#1756)', () => {
    beforeEach(() => {
      useSettingsStore.getState().resetToDefaults();
    });

    it('is on by default and turns off without touching "Mark as read"', () => {
      useSettingsStore.setState({ markAsReadDelay: -1 });
      render(<ReadingSettings />);
      const toggle = screen.getByTestId('settings-mark-read-on-reply');
      expect(screen.getByText('mark_read_on_reply.label')).toBeInTheDocument();
      expect(toggle.getAttribute('aria-checked')).toBe('true');

      fireEvent.click(toggle);

      expect(useSettingsStore.getState().markReadOnReply).toBe(false);
      expect(useSettingsStore.getState().markAsReadDelay).toBe(-1);
    });
  });
});

describe('show the whole conversation', () => {
  // Settings > Reading has "Show the whole conversation", on by default.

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
});
