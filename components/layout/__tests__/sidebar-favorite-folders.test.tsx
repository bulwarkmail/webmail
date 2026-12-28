import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Mailbox } from '@/lib/jmap/types';

// #1965: favourite folders. Add to Favourites in a folder's menu puts a
// shortcut at the top of the folder list; the folder stays where it is. The
// shortcut shows the unread count, opens the folder and takes dropped mail.

const drag = vi.hoisted(() => ({ isDragging: false, drops: [] as string[] }));

vi.mock('@/components/plugins/plugin-slot', () => ({ PluginSlot: () => null }));
vi.mock('@/components/tour/tour-provider', () => ({
  useTour: () => ({ startTour: vi.fn(), resetTourCompletion: vi.fn(), activeTour: null, endTour: vi.fn(), registerStep: vi.fn() }),
}));
vi.mock('@/contexts/drag-drop-context', () => ({
  useDragDropContext: () => ({ isDragging: drag.isDragging }),
}));
vi.mock('@/hooks/use-mailbox-drop', () => ({
  useMailboxDrop: ({ mailbox }: { mailbox: { id: string } }) => ({
    dropHandlers: { onDrop: () => drag.drops.push(mailbox.id) },
    isValidDropTarget: false,
    isInvalidDropTarget: false,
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
  ({ id, name, role, parentId, totalEmails: 4, unreadEmails: 0, sortOrder: 0, myRights: { mayAddItems: true }, ...extra }) as unknown as Mailbox;

const mailboxes = [
  box('inbox', 'Inbox', 'inbox'),
  box('projects', 'Projects', null, 'inbox'),
  box('budget', 'Budget 2027', null, 'projects', { unreadEmails: 3 }),
  box('team-inbox', 'Inbox', 'inbox', null, { accountId: 'team', accountName: 'team@example.org', isShared: true }),
];

const favorites = () => [...document.querySelectorAll<HTMLElement>('[data-testid="favorite-folder"]')]
  .map((el) => el.getAttribute('data-favorite-id'));
const favoriteRow = (id: string) =>
  document.querySelector<HTMLElement>(`[data-favorite-id="${id}"] [data-testid="folder-row"]`)!;

describe('Sidebar favourite folders (#1965)', () => {
  beforeEach(() => {
    drag.isDragging = false;
    drag.drops = [];
    localStorage.clear();
    // Projects closed: Budget is out of sight in the tree.
    localStorage.setItem('expandedMailboxes', '[]');
    useUIStore.setState({ sidebarCollapsed: false } as never);
    useAccountStore.setState({ accounts: [] } as never);
    useAuthStore.setState({ activeAccountId: 'a@h' } as never);
    useSettingsStore.setState({
      emailKeywords: [],
      enableUnifiedMailbox: false,
      hideAccountSwitcher: true,
      showSharedMailAccounts: true,
      hiddenSharedMailAccounts: {},
      compactSharedMailboxes: false,
      favoriteFolders: {},
      favoriteFolderNames: {},
      showFolderTotalCount: false,
      unreadCountStyle: 'count',
    } as never);
  });

  it('hides a favourite while its parent is in Trash and shows it again on Undo', () => {
    useSettingsStore.setState({ favoriteFolders: { 'a@h': ['budget'] } });
    const trashed = [...mailboxes.map(m => m.id === 'projects' ? { ...m, parentId: 'bin' } : m), box('bin', 'Trash', 'trash')];
    const { rerender } = render(<Sidebar mailboxes={trashed} selectedMailbox="inbox" />);
    expect(favorites()).toEqual([]);
    rerender(<Sidebar mailboxes={mailboxes} selectedMailbox="inbox" />);
    expect(favorites()).toEqual(['budget']);
  });

  it('shows no Favourites section without favourites', () => {
    render(<Sidebar mailboxes={mailboxes} selectedMailbox="inbox" />);
    expect(screen.queryByTestId('section-favorites')).toBeNull();
  });

  it('adds a subfolder from its menu, at the top, while it stays in the tree', () => {
    localStorage.setItem('expandedMailboxes', JSON.stringify(['inbox']));
    render(<Sidebar mailboxes={mailboxes} selectedMailbox="inbox" />);

    fireEvent.contextMenu(document.querySelector('[data-mailbox-id="projects"]')!);
    fireEvent.click(screen.getByTestId('mailbox-favorite'));

    expect(useSettingsStore.getState().favoriteFolders).toEqual({ 'a@h': ['projects'] });
    const section = screen.getByTestId('section-favorites');
    expect(within(section).getByText('favorites')).toBeInTheDocument();
    expect(favorites()).toEqual(['projects']);
    // Still in the tree, and the section comes first.
    const treeRow = document.querySelector('[data-mailbox-id="projects"]')!;
    expect(section.compareDocumentPosition(treeRow) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('lists a folder hidden in a closed parent and one of a shared mailbox, with unread counts', () => {
    useSettingsStore.setState({ favoriteFolders: { 'a@h': ['budget', 'team-inbox'] } } as never);
    render(<Sidebar mailboxes={mailboxes} selectedMailbox="inbox" />);

    expect(favorites()).toEqual(['budget', 'team-inbox']);
    expect(document.querySelector('[data-mailbox-id="budget"]')).toBeNull();
    expect(favoriteRow('budget')).toHaveTextContent('Budget 2027');
    expect(favoriteRow('budget')).toHaveTextContent('3');
    expect(favoriteRow('team-inbox')).toHaveTextContent('team@example.org');
  });

  it('opens the folder on click', () => {
    useSettingsStore.setState({ favoriteFolders: { 'a@h': ['budget'] } } as never);
    const onMailboxSelect = vi.fn();
    render(<Sidebar mailboxes={mailboxes} selectedMailbox="inbox" onMailboxSelect={onMailboxSelect} />);

    fireEvent.click(favoriteRow('budget'));
    expect(onMailboxSelect).toHaveBeenCalledWith('budget');
  });

  it('takes dropped mail for its folder', () => {
    drag.isDragging = true;
    useSettingsStore.setState({ favoriteFolders: { 'a@h': ['budget'] } } as never);
    render(<Sidebar mailboxes={mailboxes} selectedMailbox="inbox" />);

    fireEvent.drop(favoriteRow('budget'));
    expect(drag.drops).toEqual(['budget']);
  });

  it('moves favourites up and down and removes them from their own menu', () => {
    useSettingsStore.setState({ favoriteFolders: { 'a@h': ['budget', 'inbox', 'team-inbox'] } } as never);
    render(<Sidebar mailboxes={mailboxes} selectedMailbox="inbox" />);

    fireEvent.contextMenu(favoriteRow('budget'));
    fireEvent.click(screen.getByTestId('ctx-more'));
    expect(screen.queryByTestId('mailbox-move-favorite-up')).toBeNull();
    fireEvent.click(screen.getByTestId('mailbox-move-favorite-down'));
    expect(favorites()).toEqual(['inbox', 'budget', 'team-inbox']);

    fireEvent.contextMenu(favoriteRow('team-inbox'));
    fireEvent.click(screen.getByTestId('ctx-more'));
    expect(screen.queryByTestId('mailbox-move-favorite-down')).toBeNull();
    fireEvent.click(screen.getByTestId('mailbox-move-favorite-up'));
    expect(favorites()).toEqual(['inbox', 'team-inbox', 'budget']);

    fireEvent.contextMenu(favoriteRow('inbox'));
    fireEvent.click(screen.getByTestId('ctx-more'));
    expect(screen.getByTestId('mailbox-favorite')).toHaveTextContent('remove_from_favorites');
    fireEvent.click(screen.getByTestId('mailbox-favorite'));
    expect(favorites()).toEqual(['team-inbox', 'budget']);
  });

  it("gives a shared mailbox's favourite its own name and the folder's back", async () => {
    useSettingsStore.setState({ favoriteFolders: { 'a@h': ['inbox', 'team-inbox'] } } as never);
    render(<Sidebar mailboxes={mailboxes} selectedMailbox="inbox" />);
    expect(favoriteRow('team-inbox')).toHaveTextContent('team@example.org');

    fireEvent.contextMenu(favoriteRow('team-inbox'));
    fireEvent.click(screen.getByTestId('ctx-more'));
    expect(screen.queryByTestId('mailbox-reset-favorite-name')).toBeNull();
    fireEvent.click(screen.getByTestId('mailbox-rename-favorite'));
    // Typed in the favourite's own row.
    const field = within(screen.getByTestId('section-favorites')).getByRole('textbox');
    expect(field).toHaveFocus();
    fireEvent.change(field, { target: { value: 'Team' } });
    fireEvent.keyDown(field, { key: 'Enter' });

    await waitFor(() => expect(favoriteRow('team-inbox')).toHaveTextContent('Team'));
    expect(favoriteRow('team-inbox')).not.toHaveTextContent('team@example.org');
    expect(useSettingsStore.getState().favoriteFolderNames).toEqual({ 'a@h': { 'team-inbox': 'Team' } });
    // Only the shortcut: the other favourite and the folder itself keep their names.
    expect(favoriteRow('inbox')).not.toHaveTextContent('Team');

    fireEvent.contextMenu(favoriteRow('team-inbox'));
    fireEvent.click(screen.getByTestId('ctx-more'));
    fireEvent.click(screen.getByTestId('mailbox-reset-favorite-name'));
    expect(favoriteRow('team-inbox')).toHaveTextContent('team@example.org');
    expect(useSettingsStore.getState().favoriteFolderNames).toEqual({});
  });

  it('never gives a name typed for one account to the folder with that id in another', async () => {
    useSettingsStore.setState({ favoriteFolders: { 'a@h': ['inbox'], 'b@h': ['inbox'] }, favoriteFolderNames: {} } as never);
    render(<Sidebar mailboxes={mailboxes} selectedMailbox="inbox" />);
    fireEvent.contextMenu(favoriteRow('inbox'));
    fireEvent.click(screen.getByTestId('ctx-more'));
    fireEvent.click(screen.getByTestId('mailbox-rename-favorite'));
    const favorites = within(screen.getByTestId('section-favorites'));
    fireEvent.change(favorites.getByRole('textbox'), { target: { value: 'Mine' } });
    act(() => { useAuthStore.setState({ activeAccountId: 'b@h' } as never); });
    expect(favorites.queryByRole('textbox')).toBeNull();
    expect(useSettingsStore.getState().favoriteFolderNames).not.toHaveProperty('b@h');
  });

  it('forgets the own name when the folder stops being a favourite', () => {
    useSettingsStore.setState({
      favoriteFolders: { 'a@h': ['budget'] },
      favoriteFolderNames: { 'a@h': { budget: 'Money' } },
    } as never);
    render(<Sidebar mailboxes={mailboxes} selectedMailbox="inbox" />);
    expect(favoriteRow('budget')).toHaveTextContent('Money');

    fireEvent.contextMenu(favoriteRow('budget'));
    fireEvent.click(screen.getByTestId('ctx-more'));
    fireEvent.click(screen.getByTestId('mailbox-favorite'));
    expect(favorites()).toEqual([]);
    expect(useSettingsStore.getState().favoriteFolderNames).toEqual({});
  });

  it('offers no moving in the folder tree, only adding or removing', () => {
    useSettingsStore.setState({ favoriteFolders: { 'a@h': ['inbox', 'team-inbox'] } } as never);
    render(<Sidebar mailboxes={mailboxes} selectedMailbox="inbox" />);

    fireEvent.contextMenu(document.querySelector('[data-mailbox-id="inbox"]')!);
    expect(screen.queryByTestId('mailbox-move-favorite-down')).toBeNull();
    expect(screen.getByTestId('mailbox-favorite')).toHaveTextContent('remove_from_favorites');
  });

  // #2027: the app's own Scheduled view of the login's own account.
  const scheduledRow = () => document.querySelector<HTMLElement>('[data-mailbox-id="__scheduled__"]')!;

  it('adds Scheduled from its own menu, with its count, and opens the view', () => {
    // The pending count is a total, shown as the tree's Scheduled row shows it.
    useSettingsStore.setState({ showFolderTotalCount: true } as never);
    const onMailboxSelect = vi.fn();
    render(<Sidebar mailboxes={mailboxes} selectedMailbox="inbox" showScheduledMailbox scheduledTotal={2} onMailboxSelect={onMailboxSelect} />);

    fireEvent.contextMenu(scheduledRow());
    expect(screen.getByTestId('mailbox-favorite')).toHaveTextContent('add_to_favorites');
    fireEvent.click(screen.getByTestId('mailbox-favorite'));

    expect(useSettingsStore.getState().favoriteFolders).toEqual({ 'a@h': ['__scheduled__'] });
    expect(favorites()).toEqual(['__scheduled__']);
    expect(favoriteRow('__scheduled__')).toHaveTextContent('scheduled');
    expect(favoriteRow('__scheduled__')).toHaveTextContent('2');
    // Still in its place in the tree.
    expect(scheduledRow()).not.toBeNull();

    fireEvent.click(favoriteRow('__scheduled__'));
    expect(onMailboxSelect).toHaveBeenCalledWith('__scheduled__');
  });

  it('moves Scheduled among the favourites and removes it from its own menu', () => {
    useSettingsStore.setState({ favoriteFolders: { 'a@h': ['budget', '__scheduled__'] } } as never);
    render(<Sidebar mailboxes={mailboxes} selectedMailbox="inbox" showScheduledMailbox scheduledTotal={1} />);

    fireEvent.contextMenu(favoriteRow('__scheduled__'));
    expect(screen.queryByTestId('mailbox-move-favorite-down')).toBeNull();
    fireEvent.click(screen.getByTestId('mailbox-move-favorite-up'));
    expect(favorites()).toEqual(['__scheduled__', 'budget']);

    fireEvent.contextMenu(favoriteRow('__scheduled__'));
    fireEvent.click(screen.getByTestId('mailbox-favorite'));
    expect(favorites()).toEqual(['budget']);
  });

  it('leaves Scheduled out where the app shows no Scheduled view', () => {
    useSettingsStore.setState({ favoriteFolders: { 'a@h': ['__scheduled__'] } } as never);
    render(<Sidebar mailboxes={mailboxes} selectedMailbox="inbox" />);
    expect(screen.queryByTestId('section-favorites')).toBeNull();
  });

  it("keeps each login's favourites apart", () => {
    useSettingsStore.setState({ favoriteFolders: { 'b@h': ['budget'] } } as never);
    render(<Sidebar mailboxes={mailboxes} selectedMailbox="inbox" />);
    expect(screen.queryByTestId('section-favorites')).toBeNull();
  });
});
