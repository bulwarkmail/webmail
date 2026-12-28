import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { UNIFIED_MAILBOX_IDS, type Mailbox } from '@/lib/jmap/types';

// Pro keeps the merged folders in a separate section. The default layout's
// account menu switches the whole list (see sidebar-all-accounts.test.tsx).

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

function account(id: string) {
  return {
    id,
    label: `${id}@example.com`,
    email: `${id}@example.com`,
    username: `${id}@example.com`,
    cookieSlot: id === 'a' ? 0 : 1,
    isConnected: true,
  };
}

// #843: the "Unified Mailbox" header used to appear as soon as two accounts
// were connected, but mail-app only populates the section when the admin gate
// and the user's cross-account toggle are both on (`crossAccountActive`), or a
// merged group inbox / cross view exists. An empty header is not shown.
describe('the unified section heading', () => {
  const mailboxes: Mailbox[] = [
    { id: 'inbox', name: 'Inbox', role: 'inbox', parentId: null, totalEmails: 0, unreadEmails: 0, myRights: { mayAddItems: true } },
  ] as unknown as Mailbox[];

  describe('Sidebar unified mailbox section (#843)', () => {
    beforeEach(() => {
      useAccountStore.setState({ accounts: [account('a'), account('b')] } as never);
      useSettingsStore.setState({
        enableUnifiedMailbox: true,
        includeGroupInUnified: false,
        hideAccountSwitcher: true,
      } as never);
    });

    it('hides the header with two accounts when cross-account is not active', () => {
      render(<Sidebar multiAccountMode mailboxes={mailboxes} selectedMailbox="inbox" crossAccountActive={false} />);

      expect(screen.queryByText('unified_mailbox')).toBeNull();
      expect(screen.queryByText('all_accounts')).toBeNull();
    });

    it('shows the header once cross-account is active', () => {
      render(<Sidebar multiAccountMode mailboxes={mailboxes} selectedMailbox="inbox" crossAccountActive />);

      expect(screen.getByText('all_accounts')).toBeInTheDocument();
    });

    // #2616: with tabs on, merged group inboxes stayed after the switch went off.
    it('follows the Unified Mailbox switch for merged group inboxes', () => {
      const withGroup = [...mailboxes, { ...mailboxes[0], id: 'group-inbox', accountId: 'group', isShared: true }] as Mailbox[];
      useSettingsStore.setState({ includeGroupInUnified: true });
      const { unmount } = render(<Sidebar multiAccountMode mailboxes={withGroup} selectedMailbox="inbox" crossAccountActive={false} />);
      expect(screen.getByText('unified_mailbox')).toBeInTheDocument();
      unmount();

      useSettingsStore.setState({ enableUnifiedMailbox: false });
      render(<Sidebar multiAccountMode mailboxes={withGroup} selectedMailbox="inbox" crossAccountActive={false} />);
      expect(screen.queryByText('unified_mailbox')).toBeNull();
    });

    it('shows the header for a cross view even without cross-account', () => {
      render(<Sidebar multiAccountMode mailboxes={mailboxes} selectedMailbox="inbox" crossAccountActive={false} showCrossUnread />);

      expect(screen.getByText('unified_mailbox')).toBeInTheDocument();
    });
  });
});

// #1691: "No counter" on each account's Trash and Junk hid their counts, but
// the unified "All Trash" and "All Junk" rows kept theirs. A unified row now
// takes the counter setting its folders share.
describe('unified counters', () => {
  const box = (id: string, name: string, role: string | null, unreadEmails = 0) => ({
    id, name, role, parentId: null, totalEmails: unreadEmails + 1, unreadEmails, myRights: { mayAddItems: true },
  }) as unknown as Mailbox;

  const mailboxes: Mailbox[] = [box('inbox', 'Inbox', 'inbox')];

  // Two logins, each with its own Trash and Junk. The store adds up the
  // unified counts from these folders.
  const scope = () => [
    { accountId: 'a', accountLabel: 'a', clientAccountId: 'a', mailboxes: [box('a-inbox', 'Inbox', 'inbox', 1), box('a-trash', 'Trash', 'trash', 1), box('a-junk', 'Junk', 'junk', 2)] },
    { accountId: 'b', accountLabel: 'b', clientAccountId: 'b', mailboxes: [box('b-inbox', 'Inbox', 'inbox', 2), box('b-trash', 'Trash', 'trash', 1), box('b-junk', 'Junk', 'junk', 2)] },
  ];

  const counts = (mailboxId: string) => {
    const row = screen.getAllByTestId('folder-row').find((el) => el.getAttribute('data-mailbox-id') === mailboxId)!;
    expect(row).toBeTruthy();
    const el = row.querySelector('[data-testid="folder-counts"]');
    return el ? el.getAttribute('data-unread') : null;
  };

  describe('unified rows follow the per-folder counter setting (#1691)', () => {
    beforeEach(() => {
      useAccountStore.setState({ accounts: [account('a'), account('b')] } as never);
      useSettingsStore.setState({
        enableUnifiedMailbox: true,
        includeGroupInUnified: false,
        hideAccountSwitcher: true,
        interfaceLayout: 'default',
        showFolderTotalCount: false,
        unreadCountStyle: 'number',
        folderCountModes: {},
      } as never);
      useEmailStore.setState({ unifiedScope: [], unifiedCounts: [] } as never);
      useEmailStore.setState({ unifiedScope: scope() } as never);
      expect(useEmailStore.getState().unifiedCounts.map((c) => [c.role, c.unreadEmails])).toEqual([
        ['inbox', 3], ['trash', 2], ['junk', 4],
      ]);
    });

    it('hides All Trash and All Junk when every Trash and Junk has no counter', () => {
      useSettingsStore.setState({
        folderCountModes: { 'a-trash': 'none', 'b-trash': 'none', 'a-junk': 'none', 'b-junk': 'none' },
      } as never);
      render(<Sidebar multiAccountMode mailboxes={mailboxes} selectedMailbox="inbox" crossAccountActive />);

      expect(counts(UNIFIED_MAILBOX_IDS.trash)).toBeNull();
      expect(counts(UNIFIED_MAILBOX_IDS.junk)).toBeNull();
      expect(counts(UNIFIED_MAILBOX_IDS.inbox)).toBe('3');
      // Nor is the hidden count said in the row's name.
      expect(screen.getByRole('button', { name: 'unified_trash' })).toBeInTheDocument();
    });

    it('keeps the count while one account still shows it', () => {
      useSettingsStore.setState({ folderCountModes: { 'a-trash': 'none' } } as never);
      render(<Sidebar multiAccountMode mailboxes={mailboxes} selectedMailbox="inbox" crossAccountActive />);

      expect(counts(UNIFIED_MAILBOX_IDS.trash)).toBe('2');
      expect(counts(UNIFIED_MAILBOX_IDS.junk)).toBe('4');
    });
  });
});

// Right-clicking the unified "All Trash" sidebar row did nothing at
// all - no context menu, so no way to empty trash across every connected
// account short of doing it one account at a time. This pins that the row
// now gets a context menu with an "empty across all accounts" action wired
// to Sidebar's onEmptyUnifiedMailbox prop.
describe('the All Trash menu', () => {
  const mailboxes: Mailbox[] = [
    { id: 'inbox', name: 'Inbox', role: 'inbox', parentId: null, totalEmails: 0, unreadEmails: 0, myRights: { mayAddItems: true } },
  ] as unknown as Mailbox[];

  describe('Sidebar unified "All Trash" context menu', () => {
    beforeEach(() => {
      useAccountStore.setState({ accounts: [account('a'), account('b')] } as never);
      useSettingsStore.setState({
        enableUnifiedMailbox: true,
        includeGroupInUnified: false,
        hideAccountSwitcher: true,
      } as never);
      useEmailStore.setState({
        unifiedCounts: [{ role: 'trash', unreadEmails: 0, totalEmails: 5 }],
      } as never);
    });

    it('opens a context menu with an all-accounts empty action on right-click', () => {
      const onEmptyUnifiedMailbox = vi.fn();
      render(
        <Sidebar
          multiAccountMode
          mailboxes={mailboxes}
          selectedMailbox="inbox"
          crossAccountActive
          onEmptyUnifiedMailbox={onEmptyUnifiedMailbox}
        />
      );

      fireEvent.contextMenu(screen.getByText('unified_trash'));

      const item = screen.getByText('empty_folder_all_accounts');
      expect(item).toBeInTheDocument();
      fireEvent.click(item);
      expect(onEmptyUnifiedMailbox).toHaveBeenCalledWith('trash');
    });

    it('does not render the action when there is nothing to empty', () => {
      useEmailStore.setState({
        unifiedCounts: [{ role: 'trash', unreadEmails: 0, totalEmails: 0 }],
      } as never);
      render(
        <Sidebar
          multiAccountMode
          mailboxes={mailboxes}
          selectedMailbox="inbox"
          crossAccountActive
          onEmptyUnifiedMailbox={vi.fn()}
        />
      );

      fireEvent.contextMenu(screen.getByText('unified_trash'));
      const item = screen.getByText('empty_folder_all_accounts');
      expect(item.closest('button')).toBeDisabled();
    });

    // The item, its dialog and its toasts all say Trash, and the handler is
    // only meant for Trash, so All Junk must not offer it.
    it('does not offer the all-accounts empty on All Junk', () => {
      useEmailStore.setState({
        unifiedCounts: [{ role: 'junk', unreadEmails: 0, totalEmails: 5 }],
      } as never);
      render(
        <Sidebar
          multiAccountMode
          mailboxes={mailboxes}
          selectedMailbox="inbox"
          crossAccountActive
          onEmptyUnifiedMailbox={vi.fn()}
        />
      );

      fireEvent.contextMenu(screen.getByText('unified_junk'));
      expect(screen.getByText('refresh')).toBeInTheDocument();
      expect(screen.queryByText('empty_folder_all_accounts')).toBeNull();
    });
  });
});
