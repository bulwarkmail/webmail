import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { RecentFilesMenuSection } from '@/components/email/recent-files-menu-section';
import { DesktopRecentFilesSettings } from '../desktop-recent-files-settings';

// Taking back the permission to see recently opened files. The stored yes lives in the shell.

const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() }));
vi.mock('@/stores/toast-store', () => ({ toast }));
vi.mock('../settings-section', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../settings-section')>()),
  SettingsSection: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));

const FILE = { id: '1', name: 'Budget.xlsx', folder: 'C:\\Docs', path: 'C:\\Docs\\Budget.xlsx', usedAt: Date.now() };

function bridge(recentFiles: Record<string, unknown>) {
  (window as unknown as { bulwarkDesktop?: unknown }).bulwarkDesktop = {
    version: 1,
    platform: 'win32',
    recentFiles: { list: async () => ({ ok: true, files: [FILE] }), attach: vi.fn(), ...recentFiles },
  };
}

afterEach(() => {
  delete (window as unknown as { bulwarkDesktop?: unknown }).bulwarkDesktop;
  vi.clearAllMocks();
});

describe('the recent files access row', () => {
  it('takes back a stored yes, goes away, and clears a list still open', async () => {
    const revokeAccess = vi.fn(async () => {});
    bridge({ accessState: async () => 'stored', revokeAccess });
    render(<><RecentFilesMenuSection onPick={vi.fn()} /><DesktopRecentFilesSettings /></>);
    expect(await screen.findByText('Budget.xlsx')).toBeInTheDocument();
    fireEvent.click(await screen.findByRole('button', { name: 'revoke' }));
    await waitFor(() => expect(screen.queryByRole('button', { name: 'revoke' })).toBeNull());
    expect(revokeAccess).toHaveBeenCalledTimes(1);
    expect(screen.queryByText('Budget.xlsx')).toBeNull();
    expect(toast.success).toHaveBeenCalledWith('revoked');
  });

  it('stays and says so when the shell fails', async () => {
    bridge({ accessState: async () => 'stored', revokeAccess: async () => { throw new Error('no'); } });
    render(<DesktopRecentFilesSettings />);
    fireEvent.click(await screen.findByRole('button', { name: 'revoke' }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('save_failed'));
    expect(screen.getByRole('button', { name: 'revoke' })).toBeEnabled();
    expect(toast.success).not.toHaveBeenCalled();
  });

  it.each([
    ['nothing is stored', () => bridge({ accessState: async () => 'none', revokeAccess: vi.fn() })],
    ['the policy decides', () => bridge({ accessState: async () => 'policy', revokeAccess: vi.fn() })],
    ['the shell is older', () => bridge({})],
    ['there is no shell', () => {}],
  ])('shows nothing when %s', async (_name, prepare) => {
    prepare();
    const { container } = render(<DesktopRecentFilesSettings />);
    await act(async () => {});
    expect(container.textContent).toBe('');
  });
});
