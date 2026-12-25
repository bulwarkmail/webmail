import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { automaticViewId, customViewId, CROSS_VIEW_IDS, UNIFIED_MAILBOX_IDS, type Mailbox } from '@/lib/jmap/types';

// "All accounts" is a choice of the account menu, not a block of rows above
// the account's folders: while one of its folders is open the sidebar lists
// the merged folders, with the plain folder names, in place of the account's.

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
const { useAccountStore } = await import('@/stores/account-store');
const { useSettingsStore } = await import('@/stores/settings-store');
const { useEmailStore } = await import('@/stores/email-store');
const { usePolicyStore } = await import('@/stores/policy-store');

const box = (id: string, name: string, role: string | null, unreadEmails = 0) => ({
  id, name, role, parentId: null, totalEmails: unreadEmails + 1, unreadEmails, myRights: { mayAddItems: true },
}) as unknown as Mailbox;

const own: Mailbox[] = [box('inbox', 'Inbox', 'inbox', 1), box('sent', 'Sent', 'sent'), box('projects', 'Projects', null)];

const account = (id: string) => ({
  id, label: `${id}@example.com`, email: `${id}@example.com`, username: `${id}@example.com`,
  cookieSlot: id === 'a' ? 0 : 1, isConnected: true,
});

const scope = () => [
  { accountId: 'a', accountLabel: 'a', clientAccountId: 'a', mailboxes: [box('a-inbox', 'Inbox', 'inbox', 1), box('a-trash', 'Trash', 'trash'), box('a-junk', 'Junk', 'junk', 2), box('a-drafts', 'Drafts', 'drafts')] },
  { accountId: 'b', accountLabel: 'b', clientAccountId: 'b', mailboxes: [box('b-inbox', 'Inbox', 'inbox', 2), box('b-trash', 'Trash', 'trash'), box('b-junk', 'Junk', 'junk')] },
];

const rowIds = () => screen.queryAllByTestId('folder-row').map((el) => el.getAttribute('data-mailbox-id') ?? el.getAttribute('data-folder-name'));

describe('All accounts in the folder sidebar', () => {
  beforeEach(() => {
    useAccountStore.setState({ accounts: [account('a'), account('b')] } as never);
    useSettingsStore.setState({
      enableUnifiedMailbox: true,
      unifiedCrossAccount: true,
      includeGroupInUnified: false,
      enableCrossUnreadView: true,
      interfaceLayout: 'default',
      emailKeywords: [{ id: 'work', label: 'Work', color: 'blue' }],
    } as never);
    useEmailStore.setState({ unifiedScope: scope() } as never);
    // The admin lets the merged folders span accounts.
    usePolicyStore.setState({ demoFeatureOverrides: { unifiedCrossAccountEnabled: true, crossAllViewEnabled: true } } as never);
  });
  it('leaves a missing automatic view only after every connected login has loaded', () => {
    const select = vi.fn();
    const [a, b] = scope().map(entry => ({ ...entry, automaticFolders: [] }));
    useEmailStore.setState({ unifiedScope: [a] } as never);
    render(<Sidebar mailboxes={own} selectedMailbox={automaticViewId('Family')}
      multiAccountMode crossAccountActive onMailboxSelect={select} />);
    expect(select).not.toHaveBeenCalled();
    act(() => useEmailStore.setState({ unifiedScope: [a, { ...b, loadError: 'offline' }] } as never));
    expect(select).not.toHaveBeenCalled();
    act(() => useEmailStore.setState({ unifiedScope: [a, b] } as never));
    expect(select).toHaveBeenCalledExactlyOnceWith(UNIFIED_MAILBOX_IDS.inbox);
  });

  it('returns to the personal inbox when spanning accounts is turned off', () => {
    const select = vi.fn();
    render(<Sidebar mailboxes={own} selectedMailbox={automaticViewId('Family')}
      crossAccountActive={false} onMailboxSelect={select} />);
    expect(select).toHaveBeenCalledExactlyOnceWith('inbox');
  });

  afterEach(() => {
    useAccountStore.setState({ accounts: [] } as never);
    useSettingsStore.setState({ customUnifiedFolders: {}, unifiedCrossAccount: false, enableUnifiedMailbox: false } as never);
    usePolicyStore.setState({ demoFeatureOverrides: {} } as never);
  });

  it.each(['default', 'Pro', 'Mountain View'])('lists personal folders once across logins in %s', (layout) => {
    const [a, b] = scope();
    const names = ['Alpha', 'Bravo', 'Charlie', 'Delta', 'Echo', 'Foxtrot'];
    const folders = names.map(name => ({ name, mailboxIds: [name] }));
    useEmailStore.setState({ unifiedScope: [
      { ...a, automaticFolders: folders }, { ...b, automaticFolders: [] },
    ] } as never);
    useSettingsStore.setState({ customUnifiedFolders: { a: [folders[0]] } });
    const onMailboxSelect = vi.fn();
    render(<Sidebar mailboxes={own} selectedMailbox={UNIFIED_MAILBOX_IDS.inbox}
      multiAccountMode={layout === 'Pro'} mvShell={layout === 'Mountain View'}
      crossAccountActive onMailboxSelect={onMailboxSelect} />);
    const rows = () => rowIds().filter(id => id?.startsWith('__automatic_unified__'));
    expect(rows()).toEqual(names.map(automaticViewId));
    expect(rowIds()).toContain(customViewId('Alpha'));
    const section = screen.getByTestId('unified-personal-folders');
    fireEvent.click(within(section).getByText('Alpha'));
    expect(onMailboxSelect).toHaveBeenCalledWith(automaticViewId('Alpha'));
    act(() => useEmailStore.setState({ unifiedScope: [
      { ...a, automaticFolders: folders }, { ...b, automaticFolders: [folders[0]] },
    ] } as never));
    expect(rows()).toEqual(names.map(automaticViewId));
    fireEvent.click(within(section).getByText('your_folders'));
    expect(rows()).toEqual([]);
    fireEvent.click(within(section).getByText('your_folders'));
  });

  it('shows a custom view above the individual login groups in Pro and opens it once', () => {
    useSettingsStore.setState({ customUnifiedFolders: {
      a: [{ name: 'Invoices', mailboxIds: ['projects'] }],
      b: [{ name: 'Invoices', mailboxIds: ['work'] }],
    } });
    const onMailboxSelect = vi.fn();
    render(<Sidebar mailboxes={own} selectedMailbox="inbox" multiAccountMode crossAccountActive
      showCrossUnread showCrossStarred showCrossAll onMailboxSelect={onMailboxSelect} />);
    expect(rowIds().slice(0, 5)).toEqual([
      CROSS_VIEW_IDS.unread, CROSS_VIEW_IDS.starred, customViewId('Invoices'), CROSS_VIEW_IDS.all, UNIFIED_MAILBOX_IDS.inbox,
    ]);
    fireEvent.click(screen.getByText('Invoices'));
    expect(onMailboxSelect).toHaveBeenCalledExactlyOnceWith(customViewId('Invoices'));
  });

  it('combines matching names into one selected row across connected accounts', () => {
    useSettingsStore.setState({ customUnifiedFolders: {
      a: [{ name: 'Invoices', mailboxIds: ['projects'] }],
      b: [{ name: 'Invoices', mailboxIds: ['work'] }],
      c: [{ name: 'Offline', mailboxIds: ['other'] }],
    } });
    render(<Sidebar mailboxes={own} selectedMailbox={customViewId('Invoices')} crossAccountActive />);
    expect(screen.getAllByText('Invoices')).toHaveLength(1);
    expect(screen.queryByText('Offline')).toBeNull();
  });

  it('shows only the account folders while an account is open, with no block of merged rows above them', () => {
    render(<Sidebar mailboxes={own} selectedMailbox="inbox" crossAccountActive showCrossUnread />);
    const ids = rowIds();
    expect(ids).toContain('inbox');
    expect(ids).toContain('projects');
    expect(ids).not.toContain(UNIFIED_MAILBOX_IDS.inbox);
    expect(ids).not.toContain(CROSS_VIEW_IDS.unread);
    expect(screen.queryByText('all_accounts')).toBeNull();
    expect(screen.queryByTestId('all-accounts-folders')).toBeNull();
  });

  it('lists the merged folders in place of the account folders once All accounts is open', () => {
    render(<Sidebar mailboxes={own} selectedMailbox={UNIFIED_MAILBOX_IDS.inbox} crossAccountActive showCrossUnread />);
    expect(screen.getByTestId('all-accounts-folders')).toBeInTheDocument();
    // The views across accounts first (#2242), then the folders in the order an account lists them.
    expect(rowIds()).toEqual([
      CROSS_VIEW_IDS.unread, UNIFIED_MAILBOX_IDS.inbox, UNIFIED_MAILBOX_IDS.drafts, UNIFIED_MAILBOX_IDS.junk, UNIFIED_MAILBOX_IDS.trash,
    ]);
    // With the plain folder names: the account menu already says "All accounts".
    expect(screen.getByText('mailboxes.inbox')).toBeInTheDocument();
    expect(screen.getByText('mailboxes.spam')).toBeInTheDocument();
    expect(screen.queryByText('unified_inbox')).toBeNull();
    // The account's own sections go: its folders, its tags.
    expect(screen.queryByText('Projects')).toBeNull();
    expect(screen.queryByText('Work')).toBeNull();
  });

  it('lists a custom view between All starred and All mail, before the folders', () => {
    useSettingsStore.setState({ customUnifiedFolders: { a: [{ name: 'Invoices', mailboxIds: ['projects'] }] } });
    render(<Sidebar mailboxes={own} selectedMailbox={UNIFIED_MAILBOX_IDS.inbox} crossAccountActive showCrossUnread showCrossStarred showCrossAll />);
    expect(rowIds().slice(0, 5)).toEqual([
      CROSS_VIEW_IDS.unread, CROSS_VIEW_IDS.starred, customViewId('Invoices'), CROSS_VIEW_IDS.all, UNIFIED_MAILBOX_IDS.inbox,
    ]);
  });

  it('stays on the merged folders for a cross view', () => {
    render(<Sidebar mailboxes={own} selectedMailbox={CROSS_VIEW_IDS.unread} crossAccountActive showCrossUnread />);
    expect(screen.getByTestId('all-accounts-folders')).toBeInTheDocument();
  });

  it('keeps the merged block above the folders when the folders cannot span accounts', () => {
    useSettingsStore.setState({ unifiedCrossAccount: false } as never);
    render(<Sidebar mailboxes={own} selectedMailbox="inbox" showCrossUnread />);
    expect(rowIds()).toContain(CROSS_VIEW_IDS.unread);
    expect(rowIds()).toContain('inbox');
    expect(screen.queryByTestId('all-accounts-folders')).toBeNull();
  });
});
