import { fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { TroubleshootingSettings } from '../about-data-settings';
import { useSettingsMetadataSyncStore } from '@/stores/settings-metadata-sync';

// #1967: Lite has no settings sync of its own, but syncs the settings the
// mobile app shares through the account's metadata. A reset reaches the
// other devices then, and the confirm says so.

vi.mock('@/lib/lite', async (original) => ({ ...(await original<typeof import('@/lib/lite')>()), IS_LITE: true }));
vi.mock('../settings-section', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../settings-section')>()),
  SettingsSection: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));
vi.mock('../debug-settings', () => ({ DebugSettings: () => null }));

function resetMessage(): string {
  render(<TroubleshootingSettings />);
  fireEvent.click(screen.getByRole('button', { name: 'reset_settings.button' }));
  return within(screen.getByRole('alertdialog')).getByText(/reset\.message/).textContent ?? '';
}

describe('Lite reset note', () => {
  it('says the other devices change while the account metadata syncs', () => {
    useSettingsMetadataSyncStore.setState({ status: 'synced' });
    expect(resetMessage()).toContain('reset.sync_on');
  });

  it('says they keep their settings on a server without it', () => {
    useSettingsMetadataSyncStore.setState({ status: 'unsupported' });
    expect(resetMessage()).toContain('reset.sync_off');
  });
});
