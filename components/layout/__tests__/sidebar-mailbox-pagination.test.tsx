import { fireEvent, render, screen, within } from '@testing-library/react';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { Mailbox } from '@/lib/jmap/types';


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

function folder(id: string, parentId: string | null = null): Mailbox {
  return { id, name: id, parentId, totalEmails: 0, unreadEmails: 0, myRights: { mayAddItems: true } } as Mailbox;
}
const children = (count: number, parentId: string | null = null) =>
  Array.from({ length: count }, (_, i) => folder(`Folder ${String(i).padStart(4, '0')}`, parentId));
const rows = () => screen.getAllByTestId('folder-row').filter((row) => row.getAttribute('data-mailbox-id'));

// Each test renders hundreds of folder rows several times, which takes
// longer than the default five seconds on a busy machine.
describe('Sidebar mailbox pagination', () => {
  beforeEach(() => {
    localStorage.clear();
    useAuthStore.setState({ activeAccountId: null } as never);
    useSettingsStore.setState({ hideAccountSwitcher: true, showSharedMailAccounts: true } as never);
  });

  it('batches visible descendants together with their parent and preserves paging on unread updates', () => {
    const mailboxes = [folder('Projects'), ...children(520, 'Projects')];
    const onMailboxSelect = vi.fn();
    const { rerender } = render(<Sidebar mailboxes={mailboxes} selectedMailbox="" onMailboxSelect={onMailboxSelect} />);
    expect(rows()).toHaveLength(250);
    expect(rows()[0]).toHaveAttribute('data-mailbox-id', 'Projects');
    fireEvent.click(screen.getByText('show_more'));
    expect(rows()).toHaveLength(500);
    rerender(<Sidebar mailboxes={mailboxes.map((mb) => ({ ...mb, unreadEmails: 1 }))} selectedMailbox="" onMailboxSelect={onMailboxSelect} />);
    expect(rows()).toHaveLength(500);
    fireEvent.click(screen.getByText('show_more'));
    expect(rows()).toHaveLength(521);
    expect(screen.queryByText('show_more')).toBeNull();
    fireEvent.click(screen.getByText('Folder 0519'));
    expect(onMailboxSelect).toHaveBeenCalledWith('Folder 0519');
    fireEvent.click(within(rows()[0]).getByTestId('folder-expand-toggle'));
    expect(rows()).toHaveLength(1);
  }, 30_000);

  it('batches root folders and reveals the selected folder beyond the first batch', () => {
    const mailboxes = children(270);
    const { rerender } = render(<Sidebar mailboxes={mailboxes} selectedMailbox="" />);
    expect(rows()).toHaveLength(250);
    rerender(<Sidebar mailboxes={mailboxes} selectedMailbox="Folder 0269" />);
    expect(rows()).toHaveLength(270);
    expect(screen.getByText('Folder 0269').closest('[aria-current]')).toHaveAttribute('aria-current', 'page');
  }, 30_000);

  it('keeps Scheduled after the complete Drafts subtree across a batch boundary', () => {
    const mailboxes = [{ ...folder('drafts'), role: 'drafts' }, ...children(260, 'drafts')];
    render(<Sidebar mailboxes={mailboxes} selectedMailbox="" showScheduledMailbox />);
    expect(screen.queryByText('scheduled')).toBeNull();
    fireEvent.click(screen.getByText('show_more'));
    const names = screen.getAllByTestId('folder-row').map((row) => row.getAttribute('data-folder-name')).filter(Boolean);
    expect(names.slice(-2)).toEqual(['Folder 0259', 'scheduled']);
  }, 30_000);

  it('starts large imports folded and honors saved expansion choices', () => {
    const mailboxes = [folder('Projects'), ...children(1000, 'Projects')];
    const { unmount } = render(<Sidebar mailboxes={mailboxes} selectedMailbox="" />);
    expect(rows()).toHaveLength(1);
    unmount();
    localStorage.setItem('expandedMailboxes', JSON.stringify(['Projects']));
    render(<Sidebar mailboxes={mailboxes} selectedMailbox="" />);
    expect(rows()).toHaveLength(250);
  }, 30_000);
});
