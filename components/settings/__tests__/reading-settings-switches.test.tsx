import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ReadingSettings } from '../reading-settings';
import { useSettingsStore } from '@/stores/settings-store';
import { usePolicyStore } from '@/stores/policy-store';
import { useUIStore } from '@/stores/ui-store';

// Switches on Settings > Reading.

vi.mock('../settings-section', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../settings-section')>()),
  SettingsSection: ({ children }: { children: React.ReactNode }) => <div data-testid="section">{children}</div>,
}));
vi.mock('../downloads-settings', () => ({ DownloadsSettings: () => null }));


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

// #2748: Settings > Reading has "Select messages like a desktop mail program",
// off by default and apart from the theme that sets desktopClicks.
describe('Reading > Select messages like a desktop mail program (#2748)', () => {
  beforeEach(() => {
    useSettingsStore.getState().resetToDefaults();
    usePolicyStore.setState({ isSettingHidden: () => false, isSettingLocked: () => false });
  });

  it('is off by default and turns on without touching the theme default', () => {
    render(<ReadingSettings />);
    const toggle = screen.getByTestId('settings-desktop-clicks');
    expect(screen.getByText('desktop_clicks.label')).toBeInTheDocument();
    expect(toggle.getAttribute('aria-checked')).toBe('false');

    fireEvent.click(toggle);

    expect(useSettingsStore.getState().desktopClicks).toBe(true);
    expect(useSettingsStore.getState().ownLayout).toEqual({});
  });

  it('is not offered on a phone', () => {
    useUIStore.setState({ isMobile: true });
    render(<ReadingSettings />);
    expect(screen.queryByTestId('settings-desktop-clicks')).toBeNull();
    useUIStore.setState({ isMobile: false });
  });

  it('is gone when the organisation hides it', () => {
    usePolicyStore.setState({ isSettingHidden: (key: string) => key === 'desktopClicks' });
    render(<ReadingSettings />);
    expect(screen.queryByTestId('settings-desktop-clicks')).toBeNull();
    expect(screen.getByTestId('settings-show-conversation')).toBeInTheDocument();
  });
});

describe('Reading > Open previews (#2642)', () => {
  beforeEach(() => {
    useSettingsStore.getState().resetToDefaults();
    usePolicyStore.setState({ isSettingHidden: () => false, isSettingLocked: () => false });
  });

  const choice = () => document.querySelector<HTMLSelectElement>('[data-search-label="attachment_preview_in.label"] select, [data-label="attachment_preview_in.label"] select');

  it('opens over the whole window until the mail area is picked', () => {
    render(<ReadingSettings />);
    expect(choice()).toHaveValue('window');
    fireEvent.change(choice()!, { target: { value: 'mail-area' } });
    expect(useSettingsStore.getState().attachmentPreviewIn).toBe('mail-area');
  });

  it('is not offered on a phone, nor the section with only this row left', () => {
    usePolicyStore.setState({ isSettingHidden: (key: string) => ['mailAttachmentAction', 'attachmentImagePreviewsEnabled', 'hideInlineImageAttachments', 'attachmentActions'].includes(key) });
    render(<ReadingSettings />).unmount();
    useUIStore.setState({ isMobile: true });
    render(<ReadingSettings />);
    expect(screen.queryByText('attachment_preview_in.label')).toBeNull();
    expect(screen.queryByText('sections.attachments')).toBeNull();
    useUIStore.setState({ isMobile: false });
  });
});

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
