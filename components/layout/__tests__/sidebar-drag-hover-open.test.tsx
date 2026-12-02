import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Mailbox } from '@/lib/jmap/types';

// #1952: dragged mail resting on a closed folder (or a closed shared account
// heading) opens it after a moment, so a subfolder hidden under it can take
// the drop.

const drag = vi.hoisted(() => ({ isDragging: true }));

vi.mock('@/components/plugins/plugin-slot', () => ({ PluginSlot: () => null }));
vi.mock('@/components/tour/tour-provider', () => ({
  useTour: () => ({ startTour: vi.fn(), resetTourCompletion: vi.fn(), activeTour: null, endTour: vi.fn(), registerStep: vi.fn() }),
}));
vi.mock('@/contexts/drag-drop-context', () => ({
  useDragDropContext: () => ({
    isDragging: drag.isDragging,
    draggedEmails: [],
    dragCount: 1,
    sourceMailboxId: 'inbox',
    startDrag: vi.fn(),
    endDrag: vi.fn(),
    markDropped: vi.fn(),
  }),
}));
vi.mock('@/hooks/use-tag-drop', () => ({
  useTagDrop: () => ({ dropHandlers: {}, isValidDropTarget: false }),
}));
vi.mock('../account-switcher', () => ({ AccountSwitcher: () => null }));

const { Sidebar } = await import('../sidebar');
const { useSettingsStore } = await import('@/stores/settings-store');
const { useUIStore } = await import('@/stores/ui-store');
const { useAccountStore } = await import('@/stores/account-store');
const { useAuthStore } = await import('@/stores/auth-store');

const box = (id: string, name: string, role: string | null, parentId: string | null = null, extra = {}) =>
  ({ id, name, role, parentId, totalEmails: 0, unreadEmails: 0, sortOrder: 0, myRights: { mayAddItems: true }, ...extra }) as unknown as Mailbox;

const mailboxes = [
  box('inbox', 'Inbox', 'inbox'),
  box('projects', 'Projects', null),
  box('budget', 'Budget', null, 'projects'),
  box('team-inbox', 'Inbox', 'inbox', null, { accountId: 'team', accountName: 'Team mailbox', isShared: true }),
];

const row = (name: string) => document.querySelector<HTMLElement>(`[data-folder-name="${name}"]`);

describe('Sidebar opens closed folders under dragged mail (#1952)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    drag.isDragging = true;
    localStorage.clear();
    localStorage.setItem('expandedMailboxes', '[]');
    localStorage.setItem('sidebarSharedExpanded', 'true');
    useUIStore.setState({ sidebarCollapsed: false } as never);
    useAccountStore.setState({ accounts: [] } as never);
    useAuthStore.setState({ activeAccountId: 'a' } as never);
    useSettingsStore.setState({
      emailKeywords: [],
      enableUnifiedMailbox: false,
      hideAccountSwitcher: true,
      showSharedMailAccounts: true,
      hiddenSharedMailAccounts: {},
      compactSharedMailboxes: false,
    } as never);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('opens a closed folder once the drag rests on it', () => {
    render(<Sidebar mailboxes={mailboxes} selectedMailbox="inbox" />);
    expect(row('Budget')).toBeNull();

    fireEvent.dragEnter(row('Projects')!);
    act(() => { vi.advanceTimersByTime(400); });
    expect(row('Budget')).toBeNull();

    act(() => { vi.advanceTimersByTime(400); });
    expect(row('Budget')).not.toBeNull();
    expect(JSON.parse(localStorage.getItem('expandedMailboxes')!)).toContain('projects');
  });

  it('leaves the folder closed when the drag moves on before then', () => {
    render(<Sidebar mailboxes={mailboxes} selectedMailbox="inbox" />);

    fireEvent.dragEnter(row('Projects')!);
    act(() => { vi.advanceTimersByTime(300); });
    fireEvent.dragLeave(row('Projects')!, { relatedTarget: document.body });
    act(() => { vi.advanceTimersByTime(1000); });

    expect(row('Budget')).toBeNull();
  });

  it('does nothing on hover without a mail drag', () => {
    drag.isDragging = false;
    render(<Sidebar mailboxes={mailboxes} selectedMailbox="inbox" />);

    fireEvent.dragEnter(row('Projects')!);
    act(() => { vi.advanceTimersByTime(1000); });

    expect(row('Budget')).toBeNull();
  });

  it('opens a closed shared account heading', () => {
    render(<Sidebar mailboxes={mailboxes} selectedMailbox="inbox" />);
    const header = screen.getByTestId('section-shared-account');
    expect(header).toHaveAttribute('data-expanded', 'false');
    expect(document.querySelector('[data-mailbox-id="team-inbox"]')).toBeNull();

    fireEvent.dragEnter(header);
    act(() => { vi.advanceTimersByTime(800); });

    expect(screen.getByTestId('section-shared-account')).toHaveAttribute('data-expanded', 'true');
    expect(document.querySelector('[data-mailbox-id="team-inbox"]')).not.toBeNull();
  });
});
