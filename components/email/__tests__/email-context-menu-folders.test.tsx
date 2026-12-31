import { render, screen, fireEvent } from '@testing-library/react';
import { beforeEach, describe, it, expect, vi } from 'vitest';
import type { Email, Mailbox } from '@/lib/jmap/types';
import { useEmailStore } from '@/stores/email-store';
import { useSettingsStore } from '@/stores/settings-store';
import { DEFAULT_SEARCH_FILTERS } from '@/lib/jmap/search-utils';

vi.mock('@/components/plugins/plugin-slot', () => ({ PluginSlot: () => null }));
vi.mock('../rules-menu', () => ({ RulesContextSubMenu: () => null }));
vi.mock('@/hooks/use-copy-link', () => ({ useCopyLink: () => vi.fn() }));

const { EmailContextMenu } = await import('../email-context-menu');

function mailbox(id: string, extra: Partial<Mailbox> = {}): Mailbox {
  return {
    id, name: id, role: undefined, parentId: undefined, totalEmails: 0, unreadEmails: 0,
    myRights: { mayAddItems: true }, ...extra,
  } as unknown as Mailbox;
}

/** The mailboxes of the parts with one open folder. */
const mailboxes = [mailbox('inbox', { role: 'inbox', name: 'Inbox' }), mailbox('work', { name: 'Work' })];

describe('Copy to', () => {
  const email = { id: 'e1', keywords: { $seen: true }, mailboxIds: { inbox: true } } as unknown as Email;
  const ownMailboxes = [mailbox('inbox', { role: 'inbox', name: 'Inbox' }), mailbox('archive', { role: 'archive', name: 'Archive' })];
  const otherMailboxes = [
    mailbox('b-inbox', { role: 'inbox', name: 'Inbox' }),
    mailbox('b-drafts', { role: 'drafts', name: 'Drafts' }),
    mailbox('b-work', { name: 'Work' }),
    mailbox('b-readonly', { name: 'Read only', myRights: { mayAddItems: false } as Mailbox['myRights'] }),
  ];

  function renderMenu(props: Partial<React.ComponentProps<typeof EmailContextMenu>> = {}) {
    return render(
      <EmailContextMenu
        email={email}
        position={{ x: 0, y: 0 }}
        isOpen
        onClose={() => {}}
        menuRef={{ current: null }}
        mailboxes={ownMailboxes}
        selectedMailbox="inbox"
        {...props}
      />,
    );
  }

  describe('Copy to entry of the message menu', () => {
    it('is hidden without another connected account', () => {
      renderMenu({ onCopyToAccount: vi.fn(), copyTargets: [] });
      expect(screen.queryByTestId('ctx-copy-to')).toBeNull();
    });

    it('lists the writable folders of the other accounts and copies into the picked one', () => {
      const onCopyToAccount = vi.fn();
      renderMenu({
        onCopyToAccount,
        copyTargets: [{ accountId: 'local-B', label: 'bob@example.org', mailboxes: otherMailboxes }],
      });
      fireEvent.mouseEnter(screen.getByTestId('ctx-copy-to').parentElement!);

      expect(screen.getByText('bob@example.org')).toBeTruthy();
      expect(screen.getByTestId('copy-to:local-B:b-inbox')).toBeTruthy();
      expect(screen.getByTestId('copy-to:local-B:b-work')).toBeTruthy();
      expect(screen.queryByTestId('copy-to:local-B:b-drafts')).toBeNull();
      expect(screen.queryByTestId('copy-to:local-B:b-readonly')).toBeNull();

      fireEvent.click(screen.getByTestId('copy-to:local-B:b-work'));
      expect(onCopyToAccount).toHaveBeenCalledWith('local-B', 'b-work');
    });

    it('leaves Move to on the current account', () => {
      renderMenu({
        onCopyToAccount: vi.fn(),
        copyTargets: [{ accountId: 'local-B', label: 'bob@example.org', mailboxes: otherMailboxes }],
      });
      fireEvent.mouseEnter(screen.getByTestId('ctx-move-to').parentElement!);
      expect(screen.getByTestId('move-to:archive')).toBeTruthy();
      expect(screen.queryByTestId('move-to:b-work')).toBeNull();
    });

    it('offers the shared account folders first for a message in a shared mailbox (#1149)', () => {
      const sharedBox = (id: string, name: string, role?: string) =>
        mailbox(`S:${id}`, { name, role, originalId: id, accountId: 'S', accountName: 'info@example.org', isShared: true });
      const mailboxes = [
        mailbox('inbox', { role: 'inbox', name: 'Inbox', accountId: 'A', accountName: 'me@example.org' }),
        mailbox('junk', { role: 'junk', name: 'Junk', accountId: 'A', accountName: 'me@example.org' }),
        sharedBox('inbox', 'Inbox', 'inbox'),
        sharedBox('junk', 'Junk', 'junk'),
      ];
      const onMoveToMailbox = vi.fn();
      renderMenu({
        email: { id: 'e1', keywords: { $seen: true }, mailboxIds: { 'S:inbox': true } } as unknown as Email,
        mailboxes,
        selectedMailbox: 'S:inbox',
        onMoveToMailbox,
      });
      fireEvent.mouseEnter(screen.getByTestId('ctx-move-to').parentElement!);

      // The shared account's own folders at the top, the open one greyed; the
      // login's own folders one level down, under its name.
      const items = screen.getAllByTestId(/^move-to:/).map((el) => el.getAttribute('data-testid'));
      expect(items).toEqual(['move-to:S:inbox', 'move-to:S:junk']);
      expect(screen.getByTestId('move-to:S:inbox')).toBeDisabled();
      expect(screen.getByTestId('move-account:A')).toHaveTextContent('me@example.org');

      fireEvent.click(screen.getByTestId('move-to:S:junk'));
      expect(onMoveToMailbox).toHaveBeenCalledWith('S:junk');
    });

    it('does not open Move to from emulated mouse events after a touch tap before the click', () => {
      const onMoveToMailbox = vi.fn();
      renderMenu({ onMoveToMailbox });
      const trigger = screen.getByTestId('ctx-move-to');

      fireEvent.pointerDown(trigger, { pointerType: 'touch' });
      fireEvent.mouseEnter(trigger.parentElement!);
      fireEvent.mouseMove(trigger);
      expect(screen.queryByTestId('move-to:archive')).toBeNull();
      expect(onMoveToMailbox).not.toHaveBeenCalled();

      fireEvent.click(trigger);
      expect(screen.getByTestId('move-to:archive')).toBeTruthy();
      expect(onMoveToMailbox).not.toHaveBeenCalled();

      fireEvent.click(screen.getByTestId('move-to:archive'));
      expect(onMoveToMailbox).toHaveBeenCalledTimes(1);
      expect(onMoveToMailbox).toHaveBeenCalledWith('archive');
    });
  });

  // #1888: Copy to a folder of the message's own login, a shared (team)
  // mailbox's folders included, also with no other account connected.
  describe('Copy to a folder of the same login', () => {
    const sharedBox = (id: string, name: string, role?: string) =>
      mailbox(`S:${id}`, { name, role, originalId: id, accountId: 'S', accountName: 'team@example.org', isShared: true });
    const mailboxes = [
      mailbox('inbox', { role: 'inbox', name: 'Inbox', accountId: 'A', accountName: 'me@example.org' }),
      mailbox('projects', { name: 'Projects', accountId: 'A', accountName: 'me@example.org' }),
      sharedBox('inbox', 'Inbox', 'inbox'),
      sharedBox('cases', 'Cases'),
    ];
    const copyOwn = { accountId: 'local-A', label: 'me@example.org' };

    it("offers the login's own folders and the team mailbox's, and copies into the picked one", () => {
      const onCopyToAccount = vi.fn();
      renderMenu({ mailboxes, onCopyToAccount, copyOwn, copyTargets: [] });
      const entry = screen.getByTestId('ctx-copy-to');
      expect(entry).toHaveTextContent('copy_to');
      fireEvent.mouseEnter(entry.parentElement!);
      expect(screen.getByTestId('copy-to-folder:projects')).toBeTruthy();
      // The open folder can't take a copy of what it holds.
      expect(screen.getByTestId('copy-to-folder:inbox')).toBeDisabled();
      fireEvent.click(screen.getByTestId('copy-to-folder:projects'));
      expect(onCopyToAccount).toHaveBeenCalledWith('local-A', 'projects');
    });

    it("copies into a folder of the team mailbox", () => {
      const onCopyToAccount = vi.fn();
      renderMenu({ mailboxes, onCopyToAccount, copyOwn, copyTargets: [] });
      fireEvent.mouseEnter(screen.getByTestId('ctx-copy-to').parentElement!);
      fireEvent.mouseEnter(screen.getByTestId('move-account:S').parentElement!);
      fireEvent.click(screen.getByTestId('copy-to-folder:S:cases'));
      expect(onCopyToAccount).toHaveBeenCalledWith('local-A', 'S:cases');
    });

    it('lists them above the other accounts, under the login\'s name', () => {
      renderMenu({
        mailboxes,
        onCopyToAccount: vi.fn(),
        copyOwn,
        copyTargets: [{ accountId: 'local-B', label: 'bob@example.org', mailboxes: otherMailboxes }],
      });
      fireEvent.mouseEnter(screen.getByTestId('ctx-copy-to').parentElement!);
      const ids = screen.getAllByTestId(/^copy-to(-folder)?:/).map((el) => el.getAttribute('data-testid'));
      expect(ids.indexOf('copy-to-folder:projects')).toBeLessThan(ids.indexOf('copy-to:local-B:b-work'));
      expect(screen.getByText('me@example.org')).toBeTruthy();
    });
  });
});

describe('Move to the open folder', () => {
  // A search across folders keeps the open folder selected. Its hits from other
  // folders can be moved into that folder (#1452); a message already in it can't.

  const inWork = { id: 'e1', keywords: { $seen: true }, mailboxIds: { work: true } } as unknown as Email;
  const inInbox = { id: 'e2', keywords: { $seen: true }, mailboxIds: { inbox: true } } as unknown as Email;

  beforeEach(() => {
    useEmailStore.setState({
      mailboxes,
      accountMailboxes: {},
      viewingAccountId: null,
      selectedMailbox: 'inbox',
      selectedKeyword: null,
      isUnifiedView: false,
      crossView: null,
      isScheduledView: false,
      searchQuery: 'invoice',
      searchFilters: DEFAULT_SEARCH_FILTERS,
      searchMailboxId: '',
    });
  });

  function openMoveMenu(props: Partial<React.ComponentProps<typeof EmailContextMenu>>) {
    const result = render(
      <EmailContextMenu
        email={inWork}
        position={{ x: 0, y: 0 }}
        isOpen
        onClose={() => {}}
        menuRef={{ current: null }}
        mailboxes={mailboxes}
        selectedMailbox="inbox"
        onMoveToMailbox={vi.fn()}
        {...props}
      />,
    );
    fireEvent.mouseEnter(screen.getByTestId('ctx-move-to').parentElement!);
    return result;
  }

  describe('Move to the open folder from search results', () => {
    it('offers the open folder for a hit from another folder, and moves it there', () => {
      const onMoveToMailbox = vi.fn();
      openMoveMenu({ onMoveToMailbox });
      fireEvent.click(screen.getByTestId('move-to:inbox'));
      expect(onMoveToMailbox).toHaveBeenCalledWith('inbox');
    });

    it('shows the open folder greyed for a message already in it', () => {
      openMoveMenu({ email: inInbox });
      // Shown, as in the sidebar, but it can't be picked.
      expect(screen.getByTestId('move-to:inbox')).toBeDisabled();
      expect(screen.getByTestId('move-to:work')).not.toBeDisabled();
    });

    it('offers it for a selection when one of the messages is elsewhere', () => {
      const onBatchMoveToMailbox = vi.fn();
      openMoveMenu({ isMultiSelect: true, selectedCount: 2, batchEmails: [inInbox, inWork], onBatchMoveToMailbox });
      fireEvent.click(screen.getByTestId('move-to:inbox'));
      expect(onBatchMoveToMailbox).toHaveBeenCalledWith('inbox');
    });
  });
});

describe('Remove from this folder', () => {
  // "Remove from this folder" (#615): only for a message that is in the open
  // folder and in at least one other, and only while one folder is open.

  const inBoth = { id: 'e1', keywords: { $seen: true }, mailboxIds: { inbox: true, work: true } } as unknown as Email;
  const inboxOnly = { id: 'e2', keywords: { $seen: true }, mailboxIds: { inbox: true } } as unknown as Email;

  function openFolder(id: string, extra: Partial<ReturnType<typeof useEmailStore.getState>> = {}) {
    useEmailStore.setState({
      mailboxes,
      accountMailboxes: {},
      viewingAccountId: null,
      selectedMailbox: id,
      selectedKeyword: null,
      isUnifiedView: false,
      crossView: null,
      isScheduledView: false,
      searchQuery: '',
      searchFilters: DEFAULT_SEARCH_FILTERS,
      searchMailboxId: '',
      ...extra,
    });
  }

  function renderMenu(props: Partial<React.ComponentProps<typeof EmailContextMenu>> = {}) {
    return render(
      <EmailContextMenu
        email={inBoth}
        position={{ x: 0, y: 0 }}
        isOpen
        onClose={() => {}}
        menuRef={{ current: null }}
        mailboxes={mailboxes}
        selectedMailbox="inbox"
        onMoveToMailbox={vi.fn()}
        onRemoveFromFolder={vi.fn()}
        {...props}
      />,
    );
  }

  beforeEach(() => openFolder('inbox'));

  describe('Remove from this folder in the message menu', () => {
    it('is offered for a message that is also in another folder, and runs', () => {
      const onRemoveFromFolder = vi.fn();
      renderMenu({ onRemoveFromFolder });
      fireEvent.click(screen.getByTestId('ctx-remove-from-folder'));
      expect(onRemoveFromFolder).toHaveBeenCalledTimes(1);
    });

    it('is hidden for a message that is only in the open folder', () => {
      renderMenu({ email: inboxOnly });
      expect(screen.queryByTestId('ctx-remove-from-folder')).toBeNull();
    });

    it('is hidden for a message that is not in the open folder', () => {
      openFolder('work');
      renderMenu({ email: { ...inboxOnly, mailboxIds: { inbox: true, other: true } } as unknown as Email, selectedMailbox: 'work' });
      expect(screen.queryByTestId('ctx-remove-from-folder')).toBeNull();
    });

    it('is hidden where no single folder is open', () => {
      openFolder('inbox', { isUnifiedView: true });
      const { unmount } = renderMenu();
      expect(screen.queryByTestId('ctx-remove-from-folder')).toBeNull();
      unmount();

      openFolder('inbox', { selectedKeyword: '$label:red' });
      const second = renderMenu();
      expect(screen.queryByTestId('ctx-remove-from-folder')).toBeNull();
      second.unmount();

      // A search across all folders has no folder to leave either.
      openFolder('inbox', { searchQuery: 'invoice', searchMailboxId: '' });
      renderMenu();
      expect(screen.queryByTestId('ctx-remove-from-folder')).toBeNull();
    });

    it('is offered in a search scoped to the open folder', () => {
      openFolder('inbox', { searchQuery: 'invoice', searchMailboxId: 'inbox' });
      renderMenu();
      expect(screen.getByTestId('ctx-remove-from-folder')).toBeTruthy();
    });

    it('offers it for a selection only when every message is in another folder too', () => {
      const onBatchRemoveFromFolder = vi.fn();
      const batch = { isMultiSelect: true, selectedCount: 2, onBatchRemoveFromFolder };
      const { unmount } = renderMenu({ ...batch, batchEmails: [inBoth, inboxOnly] });
      fireEvent.click(screen.getByTestId('ctx-more'));
      expect(screen.queryByTestId('ctx-remove-from-folder')).toBeNull();
      unmount();

      const both = { ...inBoth, id: 'e3' } as Email;
      renderMenu({ ...batch, batchEmails: [inBoth, both] });
      fireEvent.click(screen.getByTestId('ctx-more'));
      fireEvent.click(screen.getByTestId('ctx-remove-from-folder'));
      expect(onBatchRemoveFromFolder).toHaveBeenCalledTimes(1);
    });
  });
});

describe('Mountain View order', () => {
  const rights = { mayAddItems: true } as Mailbox['myRights'];
  const mailboxes = [
    { id: 'inbox', name: 'Inbox', role: 'inbox', myRights: rights },
    { id: 'archive', name: 'Archive', role: 'archive', myRights: rights },
  ] as unknown as Mailbox[];
  const email = {
    id: 'e1',
    keywords: { $seen: true },
    mailboxIds: { inbox: true },
    from: [{ name: 'Sarah Kim', email: 'sarah@example.com' }],
  } as unknown as Email;

  function renderMenu(props: Partial<React.ComponentProps<typeof EmailContextMenu>> = {}) {
    return render(
      <EmailContextMenu
        email={email}
        position={{ x: 0, y: 0 }}
        isOpen
        onClose={() => {}}
        menuRef={{ current: null }}
        mailboxes={mailboxes}
        selectedMailbox="inbox"
        onArchive={() => {}}
        onDelete={() => {}}
        {...props}
      />,
    );
  }

  /** The menu's entries by test id, top to bottom. */
  const order = () => [...document.querySelectorAll('[data-testid^="ctx-"]')].map((e) => e.getAttribute('data-testid'));

  describe('message menu under Mountain View', () => {
    beforeEach(() => useSettingsStore.setState({ interfaceLayout: 'mountain-view' } as never));

    it("puts Mark as read with Archive and Delete, before Move to, as Gmail does", () => {
      renderMenu();
      const ids = order();
      expect(ids.indexOf('ctx-delete')).toBeLessThan(ids.indexOf('ctx-mark-unread'));
      expect(ids.indexOf('ctx-mark-unread')).toBeLessThan(ids.indexOf('ctx-move-to'));
    });

    it('finds the mail from the sender', () => {
      const onFindFromSender = vi.fn();
      renderMenu({ onFindFromSender });
      fireEvent.click(screen.getByTestId('ctx-find-from'));
      expect(onFindFromSender).toHaveBeenCalledTimes(1);
    });

    it('keeps the default order outside Mountain View', () => {
      useSettingsStore.setState({ interfaceLayout: 'default' } as never);
      renderMenu({ onFindFromSender: vi.fn() });
      const ids = order();
      expect(ids.indexOf('ctx-move-to')).toBeLessThan(ids.indexOf('ctx-mark-unread'));
    });
  });
});
