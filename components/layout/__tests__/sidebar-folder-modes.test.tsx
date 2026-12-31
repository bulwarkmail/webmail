import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Mailbox } from '@/lib/jmap/types';

// The bar above the folders (folderHeader) and the sections it switches on and off (folderModes).

vi.mock('@/components/plugins/plugin-slot', () => ({ PluginSlot: () => null }));
vi.mock('@/components/tour/tour-provider', () => ({
  useTour: () => ({ startTour: vi.fn(), resetTourCompletion: vi.fn(), activeTour: null, endTour: vi.fn(), registerStep: vi.fn() }),
}));
vi.mock('@/contexts/drag-drop-context', () => ({ useDragDropContext: () => ({ isDragging: false }) }));
vi.mock('@/hooks/use-mailbox-drop', () => ({
  useMailboxDrop: () => ({ dropHandlers: {}, isValidDropTarget: false, isInvalidDropTarget: false }),
}));
vi.mock('@/hooks/use-tag-drop', () => ({ useTagDrop: () => ({ dropHandlers: {}, isValidDropTarget: false }) }));
vi.mock('../account-switcher', () => ({ AccountSwitcher: () => null }));

const { Sidebar } = await import('../sidebar');
const { useAccountStore } = await import('@/stores/account-store');
const { useAuthStore } = await import('@/stores/auth-store');
const { useSettingsStore } = await import('@/stores/settings-store');
const { useUIStore } = await import('@/stores/ui-store');

const box = (id: string, name: string, role: string | null, unreadEmails = 0) => ({
  id, name, role, parentId: null, totalEmails: 9, unreadEmails, myRights: { mayAddItems: true },
}) as unknown as Mailbox;
const mailboxes = (newsUnread = 2) => [
  box('inbox', 'Inbox', 'inbox', 4), box('trash', 'Trash', 'trash', 7), box('news', 'Newsletters', null, newsUnread), box('receipts', 'Receipts', null),
];
const listed = (section: string) => [...document.querySelectorAll(`[data-folder-section="${section}"] [data-mailbox-id]`)].map((row) => row.getAttribute('data-mailbox-id'));

describe('the folder pane\'s sections', () => {
  beforeEach(() => {
    localStorage.clear();
    useAccountStore.setState({ accounts: [] } as never);
    useAuthStore.setState({ activeAccountId: 'login-a', client: { getAccountId: () => 'me', getCapabilities: () => ({}) } } as never);
    useSettingsStore.setState({ interfaceLayout: 'default', emailKeywords: [], favoriteFolders: {}, folderHeader: true, folderModes: null } as never);
    useUIStore.setState({ sidebarCollapsed: false } as never);
  });
  afterEach(() => {
    cleanup();
    useSettingsStore.setState({ folderHeader: false, folderModes: null } as never);
  });

  it('are switched from the menu of the bar', () => {
    render(<Sidebar mailboxes={mailboxes()} selectedMailbox="inbox" onCompose={vi.fn()} />);
    expect(listed('unread')).toEqual([]);
    fireEvent.click(document.querySelector('[data-folder-header-options]')!);
    fireEvent.click(screen.getByTestId('folder-mode-unread'));
    // Trash isn't mail that waits to be read.
    expect(listed('unread')).toEqual(['inbox', 'news']);
    fireEvent.click(screen.getByTestId('folder-mode-all'));
    expect(screen.queryByTestId('section-your-folders')).toBeNull();
    expect(useSettingsStore.getState().folderModes).toEqual(['unified', 'unread', 'favorites', 'tags']);
  });

  it('every entry of that menu has an icon, and the only section shown says it is on without being greyed out', () => {
    useSettingsStore.setState({ folderModes: ['all'] } as never);
    render(<Sidebar mailboxes={mailboxes()} selectedMailbox="inbox" onCompose={vi.fn()} />);
    fireEvent.click(document.querySelector('[data-folder-header-options]')!);
    const rows = [...document.querySelectorAll('[role="menu"] [role^="menuitem"]')];
    expect(rows.length).toBeGreaterThan(4);
    expect(rows.filter((row) => row.firstElementChild?.tagName !== 'svg')).toEqual([]);
    const all = screen.getByTestId('folder-mode-all');
    expect(all).toBeChecked();
    expect(all).toBeEnabled();
    fireEvent.click(all);
    expect(useSettingsStore.getState().folderModes).toEqual(['all']);
  });

  it('Unread keeps the open folder until another one is opened', () => {
    useSettingsStore.setState({ folderModes: ['unread'] } as never);
    const { rerender } = render(<Sidebar mailboxes={mailboxes()} selectedMailbox="news" />);
    rerender(<Sidebar mailboxes={mailboxes(0)} selectedMailbox="news" />);
    expect(listed('unread')).toEqual(['inbox', 'news']);
    rerender(<Sidebar mailboxes={mailboxes(0)} selectedMailbox="inbox" />);
    expect(listed('unread')).toEqual(['inbox']);
  });

  it('hides an open folder from Unread and Recent while in Trash', () => {
    useSettingsStore.setState({ folderModes: ['unread', 'recent'] } as never);
    const { rerender } = render(<Sidebar mailboxes={mailboxes()} selectedMailbox="news" />);
    const moved = mailboxes().map(m => m.id === 'news' ? { ...m, parentId: 'trash' } : m);
    rerender(<Sidebar mailboxes={moved} selectedMailbox="inbox" />);
    expect(listed('unread')).toEqual(['inbox']);
    expect(listed('recent')).toEqual(['inbox']);
  });

  it('Recent lists the folders that were opened', () => {
    useSettingsStore.setState({ folderModes: ['recent'] } as never);
    const { rerender } = render(<Sidebar mailboxes={mailboxes()} selectedMailbox="receipts" />);
    rerender(<Sidebar mailboxes={mailboxes()} selectedMailbox="inbox" />);
    expect(listed('recent')).toEqual(['inbox', 'receipts']);
  });

  it('with the bar, one account is a row and all its folders are one tree under it', () => {
    useAccountStore.setState({ accounts: [{ id: 'login-a', label: 'me@example.com', email: 'me@example.com', isConnected: true }] } as never);
    render(<Sidebar mailboxes={mailboxes()} selectedMailbox="inbox" multiAccountMode />);
    const account = screen.getByTestId('account-row');
    expect(account).toHaveTextContent('me@example.com');
    expect(screen.queryByTestId('section-your-folders-header-login-a')).toBeNull();
    expect([...document.querySelectorAll('[data-mailbox-id][data-depth="1"]')].map((row) => row.getAttribute('data-mailbox-id'))).toEqual(expect.arrayContaining(['inbox', 'trash', 'news', 'receipts']));
    fireEvent.click(account);
    expect(document.querySelector('[data-mailbox-id="news"]')).toBeNull();
  });

  it('never leave the pane empty', () => {
    useSettingsStore.setState({ folderModes: ['favorites'] } as never);
    render(<Sidebar mailboxes={mailboxes()} selectedMailbox="inbox" />);
    expect(screen.getByTestId('section-your-folders')).toBeTruthy();
  });
});
