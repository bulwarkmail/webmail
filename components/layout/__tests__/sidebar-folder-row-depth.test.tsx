import { fireEvent, render, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Mailbox } from '@/lib/jmap/types';

// A folder row says how deep it sits in its tree (data-depth, 0 at the top).
// The indent is an inline padding computed from the depth, which a theme's
// stylesheet cannot read; with the attribute a theme can indent, or draw a
// tree line, per level.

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
vi.mock('../account-switcher', () => ({ AccountSwitcher: () => null }));

const { Sidebar } = await import('../sidebar');
const { useAuthStore } = await import('@/stores/auth-store');
const { useSettingsStore } = await import('@/stores/settings-store');
const { useUIStore } = await import('@/stores/ui-store');
const { useAccountStore } = await import('@/stores/account-store');

const box = (id: string, name: string, parentId: string | null = null, role: string | null = null) => ({
  id, name, role, parentId, totalEmails: 0, unreadEmails: 0, sortOrder: 0, myRights: {},
}) as unknown as Mailbox;
const mailboxes: Mailbox[] = [
  box('inbox', 'Inbox', null, 'inbox'),
  box('p', 'Projects'),
  box('a', 'Alpha', 'p'),
  box('d', 'Drawings', 'a'),
];

const row = (name: string) => document.querySelector<HTMLElement>(`[data-folder-name="${name}"]`)!;
const open = (name: string) => fireEvent.click(within(row(name)).getByTestId('folder-expand-toggle'));

describe('folder rows carry their depth', () => {
  beforeEach(() => {
    localStorage.clear();
    useUIStore.setState({ sidebarCollapsed: false } as never);
    useAccountStore.setState({ accounts: [] } as never);
    useAuthStore.setState({ activeAccountId: 'login-a', client: { getAccountId: () => 'me', getCapabilities: () => ({}) } } as never);
    useSettingsStore.setState({ hideAccountSwitcher: true, enableUnifiedMailbox: false } as never);
  });
  afterEach(() => vi.restoreAllMocks());

  it('0 at the top of a tree, one more per level below', () => {
    render(<Sidebar mailboxes={mailboxes} selectedMailbox="inbox" />);
    expect(row('Inbox')).toHaveAttribute('data-depth', '0');
    expect(row('Projects')).toHaveAttribute('data-depth', '0');

    if (!document.querySelector('[data-folder-name="Alpha"]')) open('Projects');
    expect(row('Alpha')).toHaveAttribute('data-depth', '1');

    if (!document.querySelector('[data-folder-name="Drawings"]')) open('Alpha');
    expect(row('Drawings')).toHaveAttribute('data-depth', '2');
    // The attribute follows the indent Bulwark draws.
    expect(row('Drawings').firstElementChild).toHaveStyle({ paddingInlineStart: '32px' });
  });
});
