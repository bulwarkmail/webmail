import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Email, Mailbox } from '@/lib/jmap/types';
import { rememberTrashOrigins } from '@/lib/trash-origin';

// The menu's only far-reaching child - the plugin host iframe slot. It is
// never what these tests are about, so stub it out.
vi.mock('@/components/plugins/plugin-slot', () => ({
  PluginSlot: () => null,
}));

// vitest.setup.ts mocks next-intl's useTranslations to return the key itself,
// so labels render as raw keys ("forward_as_attachments" etc.).

import { EmailContextMenu } from '../email-context-menu';
import { messageActionShortcut } from '../message-action-shortcuts';
import { useAuthStore } from '@/stores/auth-store';
import { useSettingsStore } from '@/stores/settings-store';
import { loadSharedTags, resetSharedTags, sharedTagsKey, useSharedTagsStore } from '@/stores/shared-tags-store';
import { useEmailStore } from '@/stores/email-store';

describe('batch forward and scheduled messages', () => {
  const email: Email = {
    id: 'e1',
    blobId: 'b1',
    threadId: 't1',
    mailboxIds: { inbox: true },
    keywords: { $seen: true },
    from: [{ name: 'Alice', email: 'alice@example.com' }],
    subject: 'Hello',
    receivedAt: '2026-01-01T00:00:00Z',
    hasAttachment: false,
    size: 100,
  } as unknown as Email;

  const mailboxes: Mailbox[] = [
    { id: 'inbox', name: 'Inbox', role: 'inbox', parentId: null, myRights: { mayAddItems: true } },
  ] as unknown as Mailbox[];

  type MenuProps = React.ComponentProps<typeof EmailContextMenu>;

  function renderMenu(props: Partial<MenuProps> = {}) {
    const onClose = vi.fn();
    render(
      <EmailContextMenu
        email={email}
        position={{ x: 10, y: 10 }}
        isOpen
        onClose={onClose}
        menuRef={{ current: null }}
        mailboxes={mailboxes}
        selectedMailbox="inbox"
        currentMailboxRole="inbox"
        {...props}
      />,
    );
    return { onClose };
  }

  describe('EmailContextMenu batch forward as attachment', () => {
    it('shows the batch header and batch forward item in a multi-selection; the item forwards and closes the menu', () => {
      const onBatchForwardAsAttachment = vi.fn();
      const { onClose } = renderMenu({ isMultiSelect: true, selectedCount: 3, onBatchForwardAsAttachment });
      fireEvent.click(screen.getByTestId('ctx-more'));
      expect(screen.getByText('items_selected')).toBeInTheDocument();
      fireEvent.click(screen.getByTestId('ctx-batch-forward-as-attachment'));
      expect(onBatchForwardAsAttachment).toHaveBeenCalledTimes(1);
      expect(onClose).toHaveBeenCalledTimes(1);
    });

    it('hides the single-message forward-as-attachment item in batch mode', () => {
      renderMenu({ isMultiSelect: true, selectedCount: 3, onBatchForwardAsAttachment: vi.fn() });
      fireEvent.click(screen.getByTestId('ctx-more'));
      // vitest's next-intl mock renders labels as raw keys; the singular key
      // must be absent while the plural batch key is present.
      expect(screen.queryByText('forward_as_attachment')).toBeNull();
      expect(screen.getByText('forward_as_attachments')).toBeInTheDocument();
    });

    it('hides the batch item when only one email is selected', () => {
      renderMenu({ isMultiSelect: true, selectedCount: 1, onBatchForwardAsAttachment: vi.fn() });
      expect(screen.queryByTestId('ctx-batch-forward-as-attachment')).toBeNull();
    });

    it('hides the batch item when the right-clicked email is outside the selection', () => {
      renderMenu({ isMultiSelect: false, selectedCount: 3, onBatchForwardAsAttachment: vi.fn() });
      expect(screen.queryByTestId('ctx-batch-forward-as-attachment')).toBeNull();
    });

    it('hides the batch item for scheduled emails', () => {
      const scheduled = { ...email, isScheduled: true } as unknown as Email;
      renderMenu({
        email: scheduled,
        isMultiSelect: true,
        selectedCount: 3,
        onBatchForwardAsAttachment: vi.fn(),
      });
      expect(screen.queryByTestId('ctx-batch-forward-as-attachment')).toBeNull();
    });

    it('disables the batch item when no handler is passed', () => {
      renderMenu({ isMultiSelect: true, selectedCount: 3 });
      fireEvent.click(screen.getByTestId('ctx-more'));
      expect((screen.getByTestId('ctx-batch-forward-as-attachment') as HTMLButtonElement).disabled).toBe(true);
    });
  });

  describe('EmailContextMenu on a scheduled message', () => {
    const scheduled = { ...email, isScheduled: true, scheduledUndoStatus: 'pending' } as unknown as Email;

    it('offers Cancel send', () => {
      const onCancelScheduledSend = vi.fn();
      renderMenu({ email: scheduled, onCancelScheduledSend, onCancelScheduledForEdit: vi.fn(), onRescheduleScheduled: vi.fn() });
      fireEvent.click(screen.getByTestId('ctx-cancel-scheduled-send'));
      expect(onCancelScheduledSend).toHaveBeenCalledTimes(1);
    });

    it('leaves it out for an encrypted message, which cannot go back to Drafts', () => {
      renderMenu({ email: { ...scheduled, isSmimeScheduled: true } as Email, onCancelScheduledSend: vi.fn(), onCancelScheduledForEdit: vi.fn() });
      expect(screen.queryByTestId('ctx-cancel-scheduled-send')).toBeNull();
    });
  });
});

describe('the row menu', () => {
  // A row's right-click menu had 22 entries and was 640 px tall. It now has what
  // people use from a row, as Outlook and Gmail have it, and the rest under
  // "More actions". Spam's "Not spam" and Trash's "Restore" stay at the top.

  const email = {
    id: 'e1',
    blobId: 'b1',
    threadId: 't1',
    mailboxIds: { inbox: true },
    keywords: { $seen: true },
    from: [{ name: 'Alice', email: 'alice@example.com' }],
    subject: 'Hello',
    receivedAt: '2026-01-01T00:00:00Z',
    hasAttachment: false,
    size: 100,
  } as unknown as Email;

  const mailboxes = [
    { id: 'inbox', name: 'Inbox', role: 'inbox', parentId: null, myRights: { mayAddItems: true } },
    { id: 'work', name: 'Work', role: null, parentId: null, myRights: { mayAddItems: true } },
    { id: 'junk', name: 'Spam', role: 'junk', parentId: null, myRights: { mayAddItems: true } },
    { id: 'trash', name: 'Trash', role: 'trash', parentId: null, myRights: { mayAddItems: true } },
  ] as unknown as Mailbox[];

  type MenuProps = React.ComponentProps<typeof EmailContextMenu>;

  function renderMenu(props: Partial<MenuProps> = {}) {
    const onClose = vi.fn();
    render(
      <EmailContextMenu
        rowMenu
        email={email}
        position={{ x: 10, y: 10 }}
        isOpen
        onClose={onClose}
        menuRef={{ current: null }}
        mailboxes={mailboxes}
        selectedMailbox="inbox"
        currentMailboxRole="inbox"
        onReply={vi.fn()}
        onReplyAll={vi.fn()}
        onForward={vi.fn()}
        onForwardAsAttachment={vi.fn()}
        onArchive={vi.fn()}
        onDelete={vi.fn()}
        onMarkAsRead={vi.fn()}
        onToggleStar={vi.fn()}
        onTogglePinned={vi.fn()}
        onSetTag={vi.fn()}
        onMoveToMailbox={vi.fn()}
        onMarkAsSpam={vi.fn()}
        onUndoSpam={vi.fn()}
        onOpenInWindow={vi.fn()}
        onExport={vi.fn()}
        onPrint={vi.fn()}
        onViewSource={vi.fn()}
        {...props}
      />,
    );
    return { onClose };
  }

  const topLevel = () => {
    const menu = screen.getAllByRole('menu')[0];
    return Array.from(menu.querySelectorAll<HTMLElement>(':scope > div > [role="menuitem"], :scope > div > div > [role="menuitem"]'))
      .map((row) => row.querySelector('[data-menu-label]')?.textContent ?? '');
  };

  afterEach(() => {
    localStorage.clear();
  });

  describe("a row's right-click menu", () => {
    it('has the usual few at the top and the rest under More actions', () => {
      renderMenu();
      const top = topLevel();
      expect(top).toEqual(expect.arrayContaining(['reply', 'reply_all', 'forward', 'archive', 'delete', 'move_to', 'mark_unread', 'star', 'tag', 'mark_as_spam', 'open_in_window', 'more_actions']));
      for (const label of ['forward_as_attachment', 'copy_message', 'pin', 'print', 'view_source', 'export_email', 'rules.title']) {
        expect(top).not.toContain(label);
      }
      fireEvent.click(screen.getByTestId('ctx-more'));
      const more = screen.getByRole('menu', { name: 'more_actions' });
      for (const id of ['ctx-print', 'ctx-view-source', 'ctx-export']) expect(within(more).getByTestId(id)).toBeTruthy();
      expect(within(more).getByText('forward_as_attachment')).toBeTruthy();
      expect(within(more).getByText('pin')).toBeTruthy();
    });

    // #1645: it was only in Mountain View's menu.
    it('finds the mail from the sender, under More actions', () => {
      const onFindFromSender = vi.fn();
      renderMenu({ onFindFromSender });
      expect(screen.queryByTestId('ctx-find-from')).toBeNull();
      fireEvent.click(screen.getByTestId('ctx-more'));
      const more = screen.getByRole('menu', { name: 'more_actions' });
      fireEvent.click(within(more).getByTestId('ctx-find-from'));
      expect(onFindFromSender).toHaveBeenCalledTimes(1);
    });

    it('shows Not spam at the top in Spam', () => {
      renderMenu({ selectedMailbox: 'junk', currentMailboxRole: 'junk', email: { ...email, mailboxIds: { junk: true } } as Email });
      expect(topLevel()).toContain('not_spam');
    });

    it('the reader\'s ⋮ keeps every entry at the top: it is the "more" already', () => {
      renderMenu({ rowMenu: false });
      expect(screen.queryByTestId('ctx-more')).toBeNull();
      expect(screen.getByTestId('ctx-print')).toBeTruthy();
    });
  });

  describe('Restore in Trash', () => {
    const trashed = { ...email, mailboxIds: { trash: true } } as Email;

    it('puts a message back in the folder it was deleted from', () => {
      rememberTrashOrigins(useEmailStore.getState, [{ id: 'e1', mailboxIds: { work: true } }], mailboxes);
      const onMoveToMailbox = vi.fn();
      renderMenu({ email: trashed, selectedMailbox: 'trash', currentMailboxRole: 'trash', onMoveToMailbox });
      expect(topLevel()).toContain('restore');
      fireEvent.click(screen.getByTestId('ctx-restore'));
      expect(onMoveToMailbox).toHaveBeenCalledWith('work');
    });

    it('puts it in the Inbox when nothing says where it came from', () => {
      const onMoveToMailbox = vi.fn();
      renderMenu({ email: trashed, selectedMailbox: 'trash', currentMailboxRole: 'trash', onMoveToMailbox });
      fireEvent.click(screen.getByTestId('ctx-restore'));
      expect(onMoveToMailbox).toHaveBeenCalledWith('inbox');
    });

    // Pass 2, mail-9: Trash's Delete removes for good, so it says so, and
    // reporting spam from the bin makes no sense.
    it('says Delete forever and offers no Report spam', () => {
      renderMenu({ email: trashed, selectedMailbox: 'trash', currentMailboxRole: 'trash' });
      expect(screen.getByTestId('ctx-delete').textContent).toContain('delete_forever');
      expect(screen.queryByTestId('ctx-spam')).toBeNull();
      fireEvent.click(screen.getByTestId('ctx-more'));
      expect(screen.queryByTestId('ctx-spam')).toBeNull();
    });

    it('says Delete forever for a selection in Trash too', () => {
      renderMenu({
        email: trashed, selectedMailbox: 'trash', currentMailboxRole: 'trash', isMultiSelect: true, selectedCount: 2,
        batchEmails: [trashed, { ...trashed, id: 'e2' } as Email], onBatchDelete: vi.fn(), onBatchMarkAsSpam: vi.fn(),
      });
      expect(screen.getByTestId('ctx-delete').textContent).toContain('delete_forever');
      expect(screen.queryByTestId('ctx-spam')).toBeNull();
    });

    it('is in the selection menu too', () => {
      rememberTrashOrigins(useEmailStore.getState, [{ id: 'e1', mailboxIds: { work: true } }, { id: 'e2', mailboxIds: { work: true } }], mailboxes);
      const onBatchMoveToMailbox = vi.fn();
      renderMenu({
        email: trashed, selectedMailbox: 'trash', currentMailboxRole: 'trash', isMultiSelect: true, selectedCount: 2,
        batchEmails: [trashed, { ...trashed, id: 'e2' } as Email], onBatchMoveToMailbox,
      });
      fireEvent.click(screen.getByTestId('ctx-restore'));
      expect(onBatchMoveToMailbox).toHaveBeenCalledWith('work');
    });
  });

  describe('Mark read and unread on a selection', () => {
    it('offers both when the selection has read and unread mail', () => {
      const onBatchMarkAsRead = vi.fn();
      renderMenu({
        isMultiSelect: true, selectedCount: 2, onBatchMarkAsRead,
        batchEmails: [email, { ...email, id: 'e2', keywords: {} } as Email],
      });
      expect(screen.getByTestId('ctx-mark-unread')).toBeTruthy();
      fireEvent.click(screen.getByTestId('ctx-mark-read'));
      expect(onBatchMarkAsRead).toHaveBeenCalledWith(true);
    });

    it('offers only Mark as unread when all are read', () => {
      renderMenu({ isMultiSelect: true, selectedCount: 2, onBatchMarkAsRead: vi.fn(), batchEmails: [email, { ...email, id: 'e2' } as Email] });
      expect(screen.queryByTestId('ctx-mark-read')).toBeNull();
      expect(screen.getByTestId('ctx-mark-unread')).toBeTruthy();
    });
  });
});

describe('key hints and offline state', () => {
  const email = {
    id: 'e1',
    blobId: 'b1',
    threadId: 't1',
    mailboxIds: { inbox: true },
    keywords: {},
    from: [{ name: 'Alice', email: 'alice@example.com' }],
    subject: 'Hello',
    receivedAt: '2026-01-01T00:00:00Z',
    hasAttachment: false,
    size: 100,
  } as unknown as Email;

  const mailboxes = [
    { id: 'inbox', name: 'Inbox', role: 'inbox', parentId: null, myRights: { mayAddItems: true } },
  ] as unknown as Mailbox[];

  function renderMenu(props: Partial<React.ComponentProps<typeof EmailContextMenu>> = {}) {
    render(
      <EmailContextMenu
        email={email}
        position={{ x: 10, y: 10 }}
        isOpen
        onClose={vi.fn()}
        menuRef={{ current: null }}
        mailboxes={mailboxes}
        selectedMailbox="inbox"
        currentMailboxRole="inbox"
        onReply={vi.fn()}
        onReplyAll={vi.fn()}
        onForward={vi.fn()}
        onDelete={vi.fn()}
        onToggleStar={vi.fn()}
        onMarkAsRead={vi.fn()}
        onMarkAsSpam={vi.fn()}
        {...props}
      />,
    );
  }

  const row = (name: string) => screen.getByText(name).closest('button') as HTMLElement;

  describe('message menu key hints', () => {
    afterEach(() => useSettingsStore.setState({ singleKeyShortcuts: true }));

    it('shows the keys the list runs each action with', () => {
      renderMenu();
      expect(within(row('reply')).getByText('R')).toBeInTheDocument();
      expect(within(row('reply_all')).getByText('Shift + R')).toBeInTheDocument();
      expect(within(row('forward')).getByText('F')).toBeInTheDocument();
      expect(within(row('star')).getByText('S')).toBeInTheDocument();
      expect(within(row('mark_read')).getByText('Shift + I')).toBeInTheDocument();
      expect(within(row('mark_as_spam')).getByText('!')).toBeInTheDocument();
      expect(within(screen.getByTestId('ctx-delete')).getByText('Del')).toBeInTheDocument();
    });

    it('leaves single keys out when they are turned off, and keeps Del', () => {
      useSettingsStore.setState({ singleKeyShortcuts: false });
      renderMenu();
      expect(within(row('reply')).queryByText('R')).toBeNull();
      expect(within(row('star')).queryByText('S')).toBeNull();
      expect(within(screen.getByTestId('ctx-delete')).getByText('Del')).toBeInTheDocument();
    });

    it('shows them on a selection too', () => {
      renderMenu({ isMultiSelect: true, selectedCount: 2, onBatchDelete: vi.fn(), onBatchMarkAsRead: vi.fn(), onBatchMarkAsSpam: vi.fn() });
      expect(within(screen.getByTestId('ctx-delete')).getByText('Del')).toBeInTheDocument();
      expect(within(screen.getByTestId('ctx-mark-read')).getByText('Shift + I')).toBeInTheDocument();
      expect(within(screen.getByTestId('ctx-spam')).getByText('!')).toBeInTheDocument();
    });

    it('matches the read state: U marks a read message unread', () => {
      expect(messageActionShortcut('read', { unread: false, singleKeys: true })).toBe('U');
      expect(messageActionShortcut('read', { unread: true, singleKeys: true })).toBe('Shift + I');
      expect(messageActionShortcut('print', { singleKeys: true })).toBeUndefined();
    });
  });

  describe('message menu offline', () => {
    afterEach(async () => {
      const { useOfflineStore } = await import('@/lib/offline/state');
      useOfflineStore.setState({ browserOffline: false, enabled: [] });
    });

    it('greys out changes that would fail without a connection, and says why', async () => {
      const { useOfflineStore } = await import('@/lib/offline/state');
      useOfflineStore.setState({ browserOffline: true, enabled: [] });
      renderMenu();
      expect(screen.getByText('offline_header')).toBeInTheDocument();
      expect((screen.getByTestId('ctx-delete') as HTMLButtonElement).disabled).toBe(true);
      expect((screen.getByTestId('ctx-star') as HTMLButtonElement).disabled).toBe(true);
      expect((screen.getByTestId('ctx-mark-read') as HTMLButtonElement).disabled).toBe(true);
      // Writing a reply still works: the composer keeps the draft.
      expect(row('reply')).not.toBeDisabled();
    });

    it('leaves them on while online', () => {
      renderMenu();
      expect(screen.queryByText('offline_header')).toBeNull();
      expect((screen.getByTestId('ctx-delete') as HTMLButtonElement).disabled).toBe(false);
    });
  });
});

describe('shared tags of a selection', () => {
  // The context menu's tag list for a selection offers the tags of the
  // selection's account (commonTagScope, like the toolbar), not those of the
  // row that was right-clicked.

  const TEAM = { loginId: 'login-1', accountId: 'team' };

  // A message in the group account, right-clicked.
  const email = {
    id: 'e1',
    threadId: 't1',
    mailboxIds: { 'team:inbox': true },
    keywords: { $seen: true },
    from: [{ email: 'alice@example.com' }],
    subject: 'Hello',
    receivedAt: '2026-01-01T00:00:00Z',
    size: 100,
    sourceClientAccountId: 'login-1',
    sourceAccountId: 'team',
  } as unknown as Email;

  const mailboxes = [{ id: 'inbox', name: 'Inbox', role: 'inbox', parentId: null, myRights: { mayAddItems: true } }] as unknown as Mailbox[];

  function openTags(batchTagScope: typeof TEAM | null) {
    render(
      <EmailContextMenu
        email={email}
        position={{ x: 10, y: 10 }}
        isOpen
        onClose={vi.fn()}
        menuRef={{ current: null }}
        mailboxes={mailboxes}
        selectedMailbox="inbox"
        currentMailboxRole="inbox"
        isMultiSelect
        selectedCount={2}
        batchTagIds={[]}
        batchPartialTagIds={[]}
        batchTagScope={batchTagScope}
        onBatchToggleTag={vi.fn()}
      />,
    );
    act(() => { fireEvent.mouseEnter(screen.getByTestId('ctx-tag')); });
  }

  beforeEach(async () => {
    resetSharedTags();
    // The group's tags come through the real loading path.
    const client = {
      getAccountId: () => 'me',
      getSieveAccountId: () => 'me',
      supportsSieve: () => false,
      getSharedAccounts: () => [],
      getAccountInfo: () => ({ isPersonal: false }),
      getPrincipalTypes: async () => ({ team: 'group' }),
      advertisesBulwarkMetadata: () => true,
      supportsBulwarkMetadata: () => true,
      getBulwarkMetadata: async () => ({ tags: { tags: { urgent: { label: 'Team urgent', color: 'red' } } } }),
      discoverKeywords: async () => ({ keywords: {}, scanned: 0, total: 0, complete: true }),
    };
    useAuthStore.setState({
      client: client as never,
      activeAccountId: 'login-1',
      getClientForAccount: ((id: string) => (id === 'login-1' ? client : undefined)) as never,
    });
    useSettingsStore.setState({ emailKeywords: [{ id: 'mine', label: 'Mine', color: 'blue' }], nestedTags: false });
    await loadSharedTags(sharedTagsKey(TEAM.loginId, TEAM.accountId), TEAM.accountId, client);
    expect(useSharedTagsStore.getState().entries[sharedTagsKey(TEAM.loginId, TEAM.accountId)]?.status).toBe('ready');
  });
  afterEach(() => resetSharedTags());

  describe('EmailContextMenu tags for a selection', () => {
    it('offers the group\'s shared tags when the whole selection is in the group', async () => {
      openTags(TEAM);
      expect(await screen.findByText('Team urgent')).toBeInTheDocument();
      expect(screen.queryByText('Mine')).not.toBeInTheDocument();
    });

    it('offers the own tags when the selection mixes accounts, even from a group row', async () => {
      openTags(null);
      expect(await screen.findByText('Mine')).toBeInTheDocument();
      expect(screen.queryByText('Team urgent')).not.toBeInTheDocument();
    });
  });
});
