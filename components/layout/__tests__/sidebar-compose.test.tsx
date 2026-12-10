import { render, screen } from '@testing-library/react';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import type { Mailbox } from '@/lib/jmap/types';

// The folder sidebar's header holds the account switcher and nothing to
// compose with: Compose heads the app rail (the tab bar on a phone). Only
// Mountain View, which has no rail, keeps a Compose button in this column.

vi.mock('@/components/plugins/plugin-slot', () => ({ PluginSlot: () => null }));
vi.mock('@/components/tour/tour-provider', () => ({
  useTour: () => ({ startTour: vi.fn(), resetTourCompletion: vi.fn(), activeTour: null, endTour: vi.fn(), registerStep: vi.fn() }),
}));
vi.mock('@/contexts/drag-drop-context', () => ({
  useDragDropContext: () => ({ isDragging: false }),
}));
vi.mock('@/hooks/use-mailbox-drop', () => ({
  useMailboxDrop: () => ({ dropHandlers: {}, isValidDropTarget: false, isInvalidDropTarget: false }),
}));
vi.mock('@/hooks/use-tag-drop', () => ({
  useTagDrop: () => ({ dropHandlers: {}, isValidDropTarget: false }),
}));

const { Sidebar } = await import('../sidebar');
const { useSettingsStore } = await import('@/stores/settings-store');
const { useUIStore } = await import('@/stores/ui-store');

const mailboxes = [
  { id: 'inbox', name: 'Inbox', role: 'inbox', parentId: null, totalEmails: 9, unreadEmails: 4, sortOrder: 0, myRights: { mayAddItems: true } },
] as unknown as Mailbox[];

describe('folder sidebar header', () => {
  beforeEach(() => {
    useSettingsStore.setState({
      interfaceLayout: 'default',
      enableUnifiedMailbox: false,
      sidebarAccountSwitcher: useSettingsStore.getInitialState().sidebarAccountSwitcher,
    } as never);
    useUIStore.setState({ sidebarCollapsed: false } as never);
  });
  afterEach(() => {
    useSettingsStore.setState({ interfaceLayout: 'default' } as never);
  });

  it('has the account switcher and no Compose', () => {
    render(<Sidebar mailboxes={mailboxes} selectedMailbox="inbox" onCompose={vi.fn()} />);
    expect(screen.getByTestId('account-switcher')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'compose' })).toBeNull();
  });

  it('has no Compose icon when the sidebar is collapsed', () => {
    useUIStore.setState({ sidebarCollapsed: true } as never);
    render(<Sidebar mailboxes={mailboxes} selectedMailbox="inbox" onCompose={vi.fn()} />);
    expect(screen.queryByRole('button', { name: 'compose' })).toBeNull();
  });

  it('with the switcher off has no switcher of its own and names the account when several are signed in', async () => {
    useSettingsStore.setState({ sidebarAccountSwitcher: false } as never);
    const { useAccountStore } = await import('@/stores/account-store');
    const { useAuthStore } = await import('@/stores/auth-store');
    const entry = (id: string, email: string) => ({ id, label: email, serverUrl: 'https://mail.example.org', username: email, email, authMode: 'basic', cookieSlot: 0, rememberMe: true, displayName: '', avatarColor: '#000', lastLoginAt: 0, isConnected: true, hasError: false, isDefault: false });
    useAuthStore.setState({ activeAccountId: 'b' } as never);
    useAccountStore.setState({ accounts: [entry('a', 'ann@example.org'), entry('b', 'bob@example.org')] } as never);
    const { unmount } = render(<Sidebar mailboxes={mailboxes} selectedMailbox="inbox" onCompose={vi.fn()} />);
    expect(screen.queryByTestId('account-switcher')).toBeNull();
    expect(screen.queryByRole('button', { name: 'compose' })).toBeNull();
    expect(screen.getByTestId('sidebar-account-line')).toHaveTextContent('bob@example.org');
    unmount();
    useAccountStore.setState({ accounts: [entry('b', 'bob@example.org')] } as never);
    render(<Sidebar mailboxes={mailboxes} selectedMailbox="inbox" onCompose={vi.fn()} />);
    expect(screen.queryByTestId('sidebar-account-line')).toBeNull();
    useAccountStore.setState({ accounts: [] } as never);
  });
});
