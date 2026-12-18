import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { useEmailStore } from '@/stores/email-store';
import { useAuthStore } from '@/stores/auth-store';
import { useSettingsStore } from '@/stores/settings-store';
import { useAccountStore } from '@/stores/account-store';
import { conversationInList, emailKeyFor } from '@/lib/thread-utils';
import type { Email, Mailbox } from '@/lib/jmap/types';
import { EmailList } from '../email-list';

vi.mock('@/stores/toast-store', () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() } }));
vi.mock('@/components/plugins/plugin-slot', () => ({ PluginSlot: () => null }));
vi.mock('@/hooks/use-email-drag', () => ({ useEmailDrag: () => ({ dragHandlers: {}, isDragging: false }) }));
vi.mock('@/components/ui/avatar', () => ({ Avatar: () => null }));

// Each part sets the settings it needs; none may carry over into the next.
const settingsAtStart = useSettingsStore.getState();
afterEach(() => { useSettingsStore.setState(settingsAtStart, true); });

describe('a conversation row\'s read state', () => {
  // #1683: a conversation row is bold while any of its messages is unread. Its
  // read/unread action has to say and do the same: offer "Mark as read" then,
  // and mark every message of the conversation, not only the newest.

  const initial = useEmailStore.getState();
  const initialAccounts = useAccountStore.getState();
  const inbox = { id: 'inbox', name: 'inbox', role: 'inbox', accountId: 'c',
    totalEmails: 2, unreadEmails: 1, totalThreads: 1, unreadThreads: 1,
    myRights: { mayReadItems: true, mayAddItems: true, mayRemoveItems: true } } as Mailbox;

  const mail = (id: string, receivedAt: string, seen: boolean): Email => ({
    id, threadId: 't1', blobId: `b-${id}`, mailboxIds: { inbox: true }, keywords: seen ? { $seen: true } : {},
    subject: 'Planning', receivedAt, from: [{ email: 'someone@example.invalid' }], size: 1, hasAttachment: false,
  } as Email);

  // The older message is still unread, the newest one read.
  const older = mail('older', '2026-10-01T08:00:00Z', false);
  const newest = mail('newest', '2026-10-01T09:00:00Z', true);

  beforeEach(() => {
    useAuthStore.setState({ activeAccountId: 'test', client: { getAccountId: () => 'c', getSieveAccountId: () => null, getCapabilities: () => ({}) }, getClientForAccount: () => undefined } as never);
    useSettingsStore.setState({ interfaceLayout: 'default', disableThreading: false, hoverActions: ['markRead'] } as never);
    useEmailStore.setState(initial, true);
    useAccountStore.setState(initialAccounts, true);
    useEmailStore.setState({ emails: [newest, older], mailboxes: [inbox], selectedMailbox: 'inbox', totalEmails: 2 });
    // Give jsdom's virtualized rows a layout so they render.
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(300);
    vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(600);
    vi.spyOn(Element.prototype, 'scrollHeight', 'get').mockReturnValue(600);
    vi.spyOn(Element.prototype, 'clientHeight', 'get').mockReturnValue(300);
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      const height = this.hasAttribute('data-index') ? 60 : 300;
      return { x: 0, y: 0, width: 600, height, top: 0, left: 0, right: 600, bottom: height, toJSON: () => ({}) } as DOMRect;
    });
  });
  afterEach(() => { vi.restoreAllMocks(); });

  const conversationRow = (container: HTMLElement) => container.querySelector('[data-thread-keys="newest older"]') as HTMLElement;

  describe('a conversation row with an older unread message (#1683)', () => {
    it('offers and does Mark as read for the whole conversation from its menu', () => {
      const onMarkAsRead = vi.fn();
      const { container } = render(<EmailList emails={[newest, older]} onMarkAsRead={onMarkAsRead} />);
      const row = conversationRow(container);
      expect(row.getAttribute('data-unread')).toBe('true');

      fireEvent.contextMenu(row);
      expect(screen.queryByTestId('ctx-mark-unread')).toBeNull();
      fireEvent.click(screen.getByTestId('ctx-mark-read'));

      expect(onMarkAsRead).toHaveBeenCalledTimes(1);
      const [, read, conversation] = onMarkAsRead.mock.calls[0];
      expect(read).toBe(true);
      expect((conversation as Email[]).map((e) => e.id).sort()).toEqual(['newest', 'older']);
    });

    it('offers and does Mark as read for the whole conversation from its hover button', () => {
      const onMarkAsRead = vi.fn();
      const { container } = render(<EmailList emails={[newest, older]} onMarkAsRead={onMarkAsRead} />);
      const row = conversationRow(container);
      fireEvent.pointerOver(row);
      const button = container.querySelector('[data-testid="hover-action-markRead"]') as HTMLElement;
      expect(button.getAttribute('aria-label') ?? button.getAttribute('title')).toBe('mark_read');

      fireEvent.click(button);
      const [, read, conversation] = onMarkAsRead.mock.calls[0];
      expect(read).toBe(true);
      expect((conversation as Email[]).map((e) => e.id).sort()).toEqual(['newest', 'older']);
    });

    it('marks the whole conversation unread once all of it is read', () => {
      const allRead = [newest, { ...older, keywords: { $seen: true } }];
      useEmailStore.setState({ emails: allRead });
      const onMarkAsRead = vi.fn();
      const { container } = render(<EmailList emails={allRead} onMarkAsRead={onMarkAsRead} />);
      fireEvent.contextMenu(conversationRow(container));
      fireEvent.click(screen.getByTestId('ctx-mark-unread'));
      const [, read, conversation] = onMarkAsRead.mock.calls[0];
      expect(read).toBe(false);
      expect((conversation as Email[]).map((e) => e.id).sort()).toEqual(['newest', 'older']);
    });
  });

  describe('conversationInList (the keyboard shortcut on a conversation row)', () => {
    const other = { ...mail('other', '2026-10-01T10:00:00Z', false), threadId: 't2' } as Email;

    it('gives every message of the open message’s conversation in the list', () => {
      expect(conversationInList(newest, [other, newest, older]).map((e) => e.id).sort()).toEqual(['newest', 'older']);
    });

    it('keeps a message the list doesn’t hold on its own', () => {
      const elsewhere = mail('elsewhere', '2026-10-01T07:00:00Z', false);
      expect(conversationInList(elsewhere, [newest, older])).toEqual([elsewhere]);
    });
  });
});

describe('a conversation row\'s star', () => {
  // #1985: a conversation row shows a star while any of its messages has one.
  // Its star buttons say so, and hand the whole conversation over so the star
  // comes off every message, not only the newest one.

  const initial = useEmailStore.getState();
  const initialAccounts = useAccountStore.getState();
  const inbox = { id: 'inbox', name: 'inbox', role: 'inbox', accountId: 'c',
    totalEmails: 2, unreadEmails: 0, totalThreads: 1, unreadThreads: 0,
    myRights: { mayReadItems: true, mayAddItems: true, mayRemoveItems: true, maySetKeywords: true } } as Mailbox;

  const mail = (id: string, receivedAt: string, keywords: Record<string, boolean>): Email => ({
    id, threadId: 't1', blobId: `b-${id}`, mailboxIds: { inbox: true }, keywords: { $seen: true, ...keywords },
    subject: 'Planning', receivedAt, from: [{ email: 'someone@example.invalid' }], size: 1, hasAttachment: false,
  } as Email);

  // Only the older message carries the star.
  const older = mail('older', '2026-10-01T08:00:00Z', { $flagged: true });
  const newest = mail('newest', '2026-10-01T09:00:00Z', {});

  beforeEach(() => {
    useAuthStore.setState({ activeAccountId: 'test', client: { getAccountId: () => 'c', getSieveAccountId: () => null, getCapabilities: () => ({}) }, getClientForAccount: () => undefined } as never);
    useSettingsStore.setState({
      interfaceLayout: 'default', disableThreading: false, hoverActions: ['star'],
      emailKeywords: [{ id: 'work', label: 'Work', color: 'blue' }, { id: 'home', label: 'Home', color: 'green' }],
      nestedTags: false,
    } as never);
    useEmailStore.setState(initial, true);
    useAccountStore.setState(initialAccounts, true);
    useEmailStore.setState({ emails: [newest, older], mailboxes: [inbox], selectedMailbox: 'inbox', totalEmails: 2 });
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(300);
    vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(600);
    vi.spyOn(Element.prototype, 'scrollHeight', 'get').mockReturnValue(600);
    vi.spyOn(Element.prototype, 'clientHeight', 'get').mockReturnValue(300);
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      const height = this.hasAttribute('data-index') ? 60 : 300;
      return { x: 0, y: 0, width: 600, height, top: 0, left: 0, right: 600, bottom: height, toJSON: () => ({}) } as DOMRect;
    });
  });
  afterEach(() => { vi.restoreAllMocks(); });

  const conversationRow = (container: HTMLElement) => container.querySelector('[data-thread-keys="newest older"]') as HTMLElement;

  describe('the star of a collapsed conversation row (#1985)', () => {
    it('reads as starred on the hover button and covers every message', () => {
      const onToggleStar = vi.fn();
      const { container } = render(<EmailList emails={[newest, older]} onToggleStar={onToggleStar} />);

      fireEvent.pointerOver(conversationRow(container));
      const star = container.querySelector('[data-testid="hover-action-star"]') as HTMLElement;
      expect(star.getAttribute('title')).toBe('unstar');
      fireEvent.click(star);
      expect(onToggleStar).toHaveBeenCalledTimes(1);
      const [email, conversation] = onToggleStar.mock.calls[0];
      expect((email as Email).id).toBe('newest');
      expect((conversation as Email[]).map((e) => e.id).sort()).toEqual(['newest', 'older']);
    });

    it('offers Unstar in the row menu and covers every message', () => {
      const onToggleStar = vi.fn();
      const { container } = render(<EmailList emails={[newest, older]} onToggleStar={onToggleStar} />);

      fireEvent.contextMenu(conversationRow(container));
      fireEvent.click(screen.getByTestId('ctx-unstar'));
      expect(onToggleStar).toHaveBeenCalledTimes(1);
      const [, conversation] = onToggleStar.mock.calls[0];
      expect((conversation as Email[]).map((e) => e.id).sort()).toEqual(['newest', 'older']);
    });
  });
});

describe('a conversation row\'s tags', () => {
  // #460: a collapsed conversation row shows every tag of its messages. Tagging
  // it from the row's menu or hover button covers every message, and its tag
  // list shows a tag as set while any message has it.

  const initial = useEmailStore.getState();
  const initialAccounts = useAccountStore.getState();
  const inbox = { id: 'inbox', name: 'inbox', role: 'inbox', accountId: 'c',
    totalEmails: 2, unreadEmails: 0, totalThreads: 1, unreadThreads: 0,
    myRights: { mayReadItems: true, mayAddItems: true, mayRemoveItems: true, maySetKeywords: true } } as Mailbox;

  const mail = (id: string, receivedAt: string, keywords: Record<string, boolean>): Email => ({
    id, threadId: 't1', blobId: `b-${id}`, mailboxIds: { inbox: true }, keywords: { $seen: true, ...keywords },
    subject: 'Planning', receivedAt, from: [{ email: 'someone@example.invalid' }], size: 1, hasAttachment: false,
  } as Email);

  // Only the older message carries the tag.
  const older = mail('older', '2026-10-01T08:00:00Z', { '$label:work': true });
  const newest = mail('newest', '2026-10-01T09:00:00Z', {});

  beforeEach(() => {
    useAuthStore.setState({ activeAccountId: 'test', client: { getAccountId: () => 'c', getSieveAccountId: () => null, getCapabilities: () => ({}) }, getClientForAccount: () => undefined } as never);
    useSettingsStore.setState({
      interfaceLayout: 'default', disableThreading: false, hoverActions: ['tag'],
      emailKeywords: [{ id: 'work', label: 'Work', color: 'blue' }, { id: 'home', label: 'Home', color: 'green' }],
      nestedTags: false,
    } as never);
    useEmailStore.setState(initial, true);
    useAccountStore.setState(initialAccounts, true);
    useEmailStore.setState({ emails: [newest, older], mailboxes: [inbox], selectedMailbox: 'inbox', totalEmails: 2 });
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(300);
    vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(600);
    vi.spyOn(Element.prototype, 'scrollHeight', 'get').mockReturnValue(600);
    vi.spyOn(Element.prototype, 'clientHeight', 'get').mockReturnValue(300);
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      const height = this.hasAttribute('data-index') ? 60 : 300;
      return { x: 0, y: 0, width: 600, height, top: 0, left: 0, right: 600, bottom: height, toJSON: () => ({}) } as DOMRect;
    });
  });
  afterEach(() => { vi.restoreAllMocks(); });

  const conversationRow = (container: HTMLElement) => container.querySelector('[data-thread-keys="newest older"]') as HTMLElement;
  const tagItem = (label: string) => screen.getAllByRole('menuitemcheckbox').find((item) => item.textContent?.includes(label))!;

  describe('tagging a collapsed conversation row (#460)', () => {
    it('shows a tag of an older message as set in the row menu, and covers every message', () => {
      const onSetTag = vi.fn();
      const { container } = render(<EmailList emails={[newest, older]} onSetTag={onSetTag} />);

      fireEvent.contextMenu(conversationRow(container));
      act(() => { fireEvent.mouseEnter(screen.getByTestId('ctx-tag')); });
      expect(tagItem('Work').getAttribute('aria-checked')).toBe('true');
      expect(tagItem('Home').getAttribute('aria-checked')).toBe('false');

      fireEvent.click(tagItem('Home'));
      expect(onSetTag).toHaveBeenCalledTimes(1);
      const [, tagId, , conversation] = onSetTag.mock.calls[0];
      expect(tagId).toBe('home');
      expect((conversation as Email[]).map((e) => e.id).sort()).toEqual(['newest', 'older']);
    });

    it('covers every message from the hover tag button', () => {
      const onSetTag = vi.fn();
      const { container } = render(<EmailList emails={[newest, older]} onSetTag={onSetTag} />);
      fireEvent.pointerOver(conversationRow(container));
      fireEvent.click(container.querySelector('[data-testid="hover-action-tag"]') as HTMLElement);
      expect(tagItem('Work').getAttribute('aria-checked')).toBe('true');

      fireEvent.click(tagItem('Work'));
      const [, tagId, , conversation] = onSetTag.mock.calls[0];
      expect(tagId).toBe('work');
      expect((conversation as Email[]).map((e) => e.id).sort()).toEqual(['newest', 'older']);
    });
  });
});

describe('the selection bar', () => {
  // The selection bar offers what the selection's context menu offers (R6):
  // Archive, Delete, Tag, Report spam and Mark read/unread as buttons, the rest
  // (Move to, Forward as attachments, ...) in its ⋮, which is that menu.

  const initial = useEmailStore.getState();
  const initialAccounts = useAccountStore.getState();
  const folder = (id: string, role: string): Mailbox => ({ id, name: id, role, accountId: 'c',
    totalEmails: 2, unreadEmails: 0, totalThreads: 2, unreadThreads: 0,
    myRights: { mayReadItems: true, mayAddItems: true, mayRemoveItems: true } } as Mailbox);

  beforeEach(() => {
    useAuthStore.setState({ activeAccountId: 'test', client: { getAccountId: () => 'c', getSieveAccountId: () => null, getCapabilities: () => ({}) }, getClientForAccount: () => undefined } as never);
    useSettingsStore.setState({ confirmBulkDelete: false, deleteAction: 'trash', interfaceLayout: 'default' } as never);
    useEmailStore.setState(initial, true);
    useAccountStore.setState(initialAccounts, true);
    const emails = ['one', 'two'].map(id => ({ id, threadId: 't-' + id, blobId: 'b-' + id,
      mailboxIds: { inbox: true }, keywords: { $seen: true }, subject: id, receivedAt: '2026-10-01T00:00:00Z',
      from: [{ email: 'someone@example.invalid' }], size: 1, hasAttachment: false } as Email));
    useEmailStore.setState({ emails, mailboxes: [folder('inbox', 'inbox'), folder('work', '')],
      selectedMailbox: 'inbox', selectedEmailKeys: new Set(['one', 'two']), totalEmails: 2 });
  });
  afterEach(() => { vi.restoreAllMocks(); });

  describe('selection bar', () => {
    it('archives and reports spam from its own buttons', async () => {
      const batchArchive = vi.fn().mockResolvedValue(true);
      const batchMarkAsSpam = vi.fn().mockResolvedValue(true);
      useEmailStore.setState({ batchArchive, batchMarkAsSpam });
      render(<EmailList emails={useEmailStore.getState().emails} />);

      fireEvent.click(screen.getByTestId('batch-archive'));
      await waitFor(() => expect(batchArchive).toHaveBeenCalled());
      await new Promise(r => setTimeout(r, 600));
      fireEvent.click(screen.getByTestId('batch-spam'));
      await waitFor(() => expect(batchMarkAsSpam).toHaveBeenCalledWith(expect.anything(), ['one', 'two']));
    });

    // What a delete does is decided by where each message is: messages in
    // Trash are deleted for good, also in the unified Trash, whose id names no
    // folder (#1738).
    it('deletes for good in the unified Trash, whose id names no folder (#1738)', async () => {
      const batchDelete = vi.fn().mockResolvedValue(true);
      const inTrash = useEmailStore.getState().emails.map((e) => ({ ...e, mailboxIds: { trash: true } }) as Email);
      useEmailStore.setState({
        batchDelete, emails: inTrash, mailboxes: [folder('inbox', 'inbox'), folder('trash', 'trash')],
        isUnifiedView: true, unifiedRole: 'trash', selectedMailbox: '__unified_trash__',
      });
      render(<EmailList emails={inTrash} />);
      fireEvent.click(screen.getByTestId('batch-delete'));
      fireEvent.click(await screen.findByRole('button', { name: 'reader_actions.delete_forever' }));
      // The ticked messages, by key (listSelectionFor), each destroyed as the question said.
      await waitFor(() => expect(batchDelete).toHaveBeenCalledWith(expect.anything(), new Set(inTrash.map(emailKeyFor)), new Set(inTrash.map(emailKeyFor))));
    });

    it('counts conversations in its toasts, as its title does (mail-18)', async () => {
      const { toast } = await import('@/stores/toast-store');
      const batchArchive = vi.fn().mockResolvedValue(true);
      useEmailStore.setState({ batchArchive });
      render(<EmailList emails={useEmailStore.getState().emails} />);
      fireEvent.click(screen.getByTestId('batch-archive'));
      await waitFor(() => expect(toast.success).toHaveBeenCalledWith('mail_p2_list.conversations_archived', expect.anything()));
    });

    it('opens the selection’s menu from ⋮, with Move to and Forward as attachments', () => {
      render(<EmailList emails={useEmailStore.getState().emails} />);
      fireEvent.click(screen.getByTestId('batch-more'));
      expect(screen.getByText('items_selected')).toBeTruthy();
      expect(screen.getByTestId('ctx-move-to')).toBeTruthy();
      fireEvent.click(screen.getByTestId('ctx-more'));
      expect(screen.getByTestId('ctx-batch-forward-as-attachment')).toBeTruthy();
    });
  });

  // mail-10: Move on the bar, one read/unread button that offers "Mark as read"
  // while anything selected is unread, and the same buttons in the reading pane.
  describe('selection bar: Move, read state and the reading pane', () => {
    it('moves the selection from its Move button', async () => {
      const batchMoveToMailbox = vi.fn().mockResolvedValue(true);
      useEmailStore.setState({ batchMoveToMailbox });
      render(<EmailList emails={useEmailStore.getState().emails} />);
      fireEvent.click(screen.getByTestId('batch-move'));
      fireEvent.click(await screen.findByRole('menuitem', { name: /work/ }));
      await waitFor(() => expect(batchMoveToMailbox).toHaveBeenCalledWith(expect.anything(), 'work', undefined, expect.any(Array), useEmailStore.getState().selectedEmailKeys));
    });

    it('offers Mark as read while one selected message is unread', async () => {
      const emails = useEmailStore.getState().emails.map((email, i) => (i === 0 ? { ...email, keywords: {} } : email));
      useEmailStore.setState({ emails });
      render(<EmailList emails={emails} />);
      expect(screen.getByTestId('batch-mark-read').getAttribute('aria-label')).toBe('batch_actions.mark_read');
      expect(screen.queryByRole('button', { name: 'batch_actions.mark_unread' })).toBeNull();
    });

    it('offers Mark as unread when everything selected is read', () => {
      render(<EmailList emails={useEmailStore.getState().emails} />);
      expect(screen.getByTestId('batch-mark-read').getAttribute('aria-label')).toBe('batch_actions.mark_unread');
    });

    it('draws the count and the same buttons into the reading pane', async () => {
      const batchArchive = vi.fn().mockResolvedValue(true);
      useEmailStore.setState({ batchArchive });
      const host = document.createElement('div');
      document.body.appendChild(host);
      render(<EmailList emails={useEmailStore.getState().emails} selectionPaneHost={host} />);
      const pane = host.querySelector('[data-testid="selection-pane"]') as HTMLElement;
      expect(pane).not.toBeNull();
      expect(pane.textContent).toContain('selected_conversations');
      // All read: the pane offers Mark as unread, as the selection's menu does.
      // One account, no plugins: More would hold two entries, so they're buttons (mail-p3-8).
      for (const id of ['archive', 'delete', 'move', 'mark-unread', 'star', 'tag', 'spam', 'batch-forward-as-attachment', 'rules']) {
        expect(pane.querySelector(`[data-testid="pane-batch-${id}"]`)).not.toBeNull();
      }
      fireEvent.click(pane.querySelector('[data-testid="pane-batch-archive"]')!);
      await waitFor(() => expect(batchArchive).toHaveBeenCalled());
      host.remove();
    });
  });

  describe('select all in the folder (mail-p2-11)', () => {
    it('offers the rest of the folder once every loaded row is ticked, and ticks it', async () => {
      const third = { ...useEmailStore.getState().emails[0], id: 'three', threadId: 't-three', blobId: 'b-three' } as Email;
      const loadMoreEmails = vi.fn(async () => {
        useEmailStore.setState({ emails: [...useEmailStore.getState().emails, third], hasMoreEmails: false });
      });
      useEmailStore.setState({ hasMoreEmails: true, loadMoreEmails, totalEmails: 3 });
      render(<EmailList emails={useEmailStore.getState().emails} />);
      const offer = screen.getByTestId('select-all-in-view');
      expect(offer.textContent).toBe('mail_p2_list.select_all_in_folder');
      fireEvent.click(offer.querySelector('button')!);
      await waitFor(() => expect([...useEmailStore.getState().selectedEmailKeys].sort()).toEqual(['one', 'three', 'two']));
      expect(loadMoreEmails).toHaveBeenCalledTimes(1);
    });

    it('offers nothing while only some loaded rows are ticked', () => {
      useEmailStore.setState({ hasMoreEmails: true, selectedEmailKeys: new Set(['one']) });
      render(<EmailList emails={useEmailStore.getState().emails} />);
      expect(screen.queryByTestId('select-all-in-view')).toBeNull();
    });
  });

  describe('the reading pane for a selection (mail-p2-15)', () => {
    it('names its buttons in words, while the bar beside the list keeps icons', () => {
      const host = document.createElement('div');
      document.body.appendChild(host);
      render(<EmailList emails={useEmailStore.getState().emails} selectionPaneHost={host} />);
      const pane = host.querySelector('[data-testid="selection-pane"]') as HTMLElement;
      for (const button of Array.from(pane.querySelectorAll('button'))) {
        expect(button.textContent?.trim()).not.toBe('');
      }
      expect(screen.getByTestId('batch-archive').textContent).toBe('');
      host.remove();
    });
  });

  // The selection view shows the selection menu's top level as buttons, in its order,
  // with More actions as a labelled button, not a bare icon.
  describe('the selection view', () => {
    const paneLabels = (pane: HTMLElement) =>
      Array.from(pane.querySelectorAll('[data-testid="selection-actions"] button'))
        .map((button) => button.querySelector('[data-selection-label]')?.textContent ?? '');

    it('has the same buttons as the selection menu has entries, in the same order', () => {
      const emails = useEmailStore.getState().emails.map((email, i) => (i === 0 ? { ...email, keywords: {} } : email));
      useEmailStore.setState({ emails });
      const host = document.createElement('div');
      document.body.appendChild(host);
      render(<EmailList emails={emails} selectionPaneHost={host} />);
      const pane = host.querySelector('[data-testid="selection-pane"]') as HTMLElement;
      fireEvent.click(screen.getByTestId('batch-more'));
      const menu = screen.getAllByRole('menu').find((m) => m.textContent?.includes('items_selected'))!;
      const menuTop = Array.from(menu.querySelectorAll<HTMLElement>('[role="menuitem"]'))
        .filter((row) => row.parentElement?.closest('[role="menu"]') === menu)
        .map((row) => row.querySelector('[data-menu-label]')?.textContent ?? '');
      // The menu's top level, then what its More actions holds (two entries,
      // so buttons of their own, mail-p3-8).
      expect(paneLabels(pane)).toEqual([...menuTop.filter((label) => label !== 'more_actions'), 'forward_as_attachments', 'rules.title']);
      expect(paneLabels(pane)).toEqual(['archive', 'delete', 'move_to', 'mark_read', 'mark_unread', 'star', 'tag', 'mark_as_spam', 'forward_as_attachments', 'rules.title']);
      host.remove();
    });

    it('opens what the menu has under More actions from its More actions button', () => {
      // A second signed-in account adds Copy to account: three entries, so More stays.
      useAccountStore.setState({ accounts: [{ id: 'a', isConnected: true }, { id: 'b', isConnected: true }] } as never);
      const host = document.createElement('div');
      document.body.appendChild(host);
      render(<EmailList emails={useEmailStore.getState().emails} selectionPaneHost={host} />);
      fireEvent.click(host.querySelector('[data-testid="pane-batch-more"]')!);
      const menu = screen.getByRole('menu', { name: 'more_actions' });
      expect(within(menu).getByTestId('ctx-batch-forward-as-attachment')).toBeTruthy();
      expect(within(menu).queryByTestId('ctx-archive')).toBeNull();
      host.remove();
    });

    it('opens the Rules list from its own button when More would hold two entries (mail-p3-8)', () => {
      const host = document.createElement('div');
      document.body.appendChild(host);
      render(<EmailList emails={useEmailStore.getState().emails} selectionPaneHost={host} />);
      expect(host.querySelector('[data-testid="pane-batch-more"]')).toBeNull();
      fireEvent.click(host.querySelector('[data-testid="pane-batch-rules"]')!);
      expect(screen.getByRole('menu', { name: 'rules.title' })).toBeTruthy();
      host.remove();
    });

    const lineLengths = (width: number) => {
      vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(width);
      const emails = useEmailStore.getState().emails.map((email, i) => (i === 0 ? { ...email, keywords: {} } : email));
      useEmailStore.setState({ emails });
      const host = document.createElement('div');
      document.body.appendChild(host);
      const { unmount } = render(<EmailList emails={emails} selectionPaneHost={host} />);
      const lengths = Array.from(host.querySelectorAll('[data-selection-line]')).map((line) => line.querySelectorAll('button').length);
      unmount();
      host.remove();
      vi.restoreAllMocks();
      return lengths;
    };

    it('leaves no button alone on a line in a narrow pane', () => {
      // Ten buttons (More's two as buttons), even lines, nothing alone at the end.
      expect(lineLengths(560)).toEqual([4, 3, 3]);
      // Room for two: pairs.
      expect(lineLengths(360)).toEqual([2, 2, 2, 2, 2]);
      // Eleven, room for two: pairs, and the last across the width.
      useAccountStore.setState({ accounts: [{ id: 'a', isConnected: true }, { id: 'b', isConnected: true }] } as never);
      expect(lineLengths(360)).toEqual([2, 2, 2, 2, 1]);
    });
  });

  describe('selection bar and rows from the keyboard', () => {
    it('keeps the collapsed bar out of the Tab order', () => {
      useEmailStore.setState({ selectedEmailKeys: new Set() });
      render(<EmailList emails={useEmailStore.getState().emails} />);
      expect(screen.queryByTestId('batch-delete')).toBeNull();
    });

    it('names each row checkbox after its message', () => {
      // Give jsdom's virtualized rows a layout so they render.
      vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(300);
      vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(600);
      vi.spyOn(Element.prototype, 'scrollHeight', 'get').mockReturnValue(600);
      vi.spyOn(Element.prototype, 'clientHeight', 'get').mockReturnValue(300);
      vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
        const height = this.hasAttribute('data-index') ? 60 : 300;
        return { x: 0, y: 0, width: 600, height, top: 0, left: 0, right: 600, bottom: height, toJSON: () => ({}) } as DOMRect;
      });
      useEmailStore.setState({ selectedEmailKeys: new Set() });
      render(<EmailList emails={useEmailStore.getState().emails} />);
      // The i18n mock renders the key: "Select {sender}: {subject}".
      const boxes = screen.getAllByRole('checkbox');
      expect(boxes.length).toBeGreaterThan(0);
      for (const box of boxes) expect(box.getAttribute('aria-label')).toBe('select_row');
    });
  });

  describe('empty list', () => {
    it('offers Clear search when a search found nothing', () => {
      const onClearSearch = vi.fn();
      useEmailStore.setState({ emails: [], selectedEmailKeys: new Set(), searchQuery: 'zebra' });
      render(<EmailList emails={[]} onClearSearch={onClearSearch} />);
      fireEvent.click(screen.getByRole('button', { name: 'clear_search' }));
      expect(onClearSearch).toHaveBeenCalled();
    });

    it('offers Compose in an empty Drafts folder', () => {
      const onCompose = vi.fn();
      useEmailStore.setState({ emails: [], selectedEmailKeys: new Set(), searchQuery: '', mailboxes: [folder('drafts', 'drafts')], selectedMailbox: 'drafts' });
      render(<EmailList emails={[]} onCompose={onCompose} />);
      fireEvent.click(screen.getByRole('button', { name: 'compose' }));
      expect(onCompose).toHaveBeenCalled();
    });
  });
});

describe('the Draft marker', () => {
  // #1798: a conversation with a reply saved as a draft shows a red "Draft" in
  // the list, as the reading pane's draft bar does. Derived from the drafts'
  // conversations the folder page brought (draftThreads), not read per row.

  const initial = useEmailStore.getState();
  const initialAccounts = useAccountStore.getState();
  const folder = (role: string) => ({ id: role, name: role, role, accountId: 'c',
    totalEmails: 3, unreadEmails: 0, totalThreads: 2, unreadThreads: 0,
    myRights: { mayReadItems: true, mayAddItems: true, mayRemoveItems: true, maySetKeywords: true } } as Mailbox);

  const mail = (id: string, threadId: string, subject: string, receivedAt: string): Email => ({
    id, threadId, blobId: `b-${id}`, mailboxIds: { inbox: true }, keywords: { $seen: true },
    subject, receivedAt, from: [{ email: 'someone@example.invalid' }], size: 1, hasAttachment: false,
  } as Email);

  // A conversation of two, and two messages on their own.
  const newest = mail('newest', 't1', 'Planning', '2026-10-01T09:00:00Z');
  const older = mail('older', 't1', 'Planning', '2026-10-01T08:00:00Z');
  const lunch = mail('lunch', 't2', 'Lunch', '2026-09-30T09:00:00Z');
  const other = mail('other', 't3', 'Other', '2026-09-29T09:00:00Z');
  const EMAILS = [newest, older, lunch, other];

  function show(role: string, draftThreads: Record<string, string>) {
    useEmailStore.setState({
      emails: EMAILS, mailboxes: [folder(role)], selectedMailbox: role, totalEmails: EMAILS.length,
      threadEmailCounts: new Map([['t1', 3], ['t2', 2], ['t3', 1]]),
      draftThreads: new Map(Object.entries(draftThreads)),
    });
  }

  beforeEach(() => {
    useAuthStore.setState({ activeAccountId: 'test', client: { getAccountId: () => 'c', getSieveAccountId: () => null, getCapabilities: () => ({}) }, getClientForAccount: () => undefined } as never);
    useSettingsStore.setState({ interfaceLayout: 'default', disableThreading: false, hoverActions: [] } as never);
    useEmailStore.setState(initial, true);
    useAccountStore.setState(initialAccounts, true);
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(600);
    vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(600);
    vi.spyOn(Element.prototype, 'scrollHeight', 'get').mockReturnValue(600);
    vi.spyOn(Element.prototype, 'clientHeight', 'get').mockReturnValue(600);
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      const height = this.hasAttribute('data-index') ? 60 : 600;
      return { x: 0, y: 0, width: 600, height, top: 0, left: 0, right: 600, bottom: height, toJSON: () => ({}) } as DOMRect;
    });
  });
  afterEach(() => { vi.restoreAllMocks(); });

  const conversationRow = (container: HTMLElement) => container.querySelector('[data-thread-keys="newest older"]') as HTMLElement;
  /** The list item a subject is drawn in, whatever kind of row it is. */
  const rowOf = (container: HTMLElement, subject: string) =>
    Array.from(container.querySelectorAll<HTMLElement>('[data-index]')).find((item) => item.textContent?.includes(subject))!;
  const marker = (rowEl: HTMLElement) => rowEl.querySelector('[data-testid="row-reply-draft"]');

  describe('the "Draft" marker in the message list (#1798)', () => {
    it('marks a conversation row and a message row whose conversation has a draft, and no other', () => {
      show('inbox', { d1: 't1', d2: 't2' });
      const { container } = render(<EmailList emails={EMAILS} />);

      expect(marker(conversationRow(container))?.textContent).toBe('draft');
      expect(marker(rowOf(container, 'Lunch'))?.textContent).toBe('draft');
      expect(marker(rowOf(container, 'Other'))).toBeNull();
      expect(container.querySelectorAll('[data-testid="row-reply-draft"]')).toHaveLength(2);
    });

    it('says it to screen readers in the row name', () => {
      show('inbox', { d2: 't2' });
      const { container } = render(<EmailList emails={EMAILS} />);
      const named = rowOf(container, 'Lunch').querySelector('[aria-label*="Lunch"]');
      expect(named?.getAttribute('aria-label')).toContain('draft');
    });

    it('marks a message row with threading off', () => {
      useSettingsStore.setState({ disableThreading: true } as never);
      show('inbox', { d2: 't2' });
      const { container } = render(<EmailList emails={EMAILS} />);
      expect(marker(rowOf(container, 'Lunch'))?.textContent).toBe('draft');
      expect(container.querySelectorAll('[data-testid="row-reply-draft"]')).toHaveLength(1);
    });

    it('shows nothing while the folder knows of no draft', () => {
      show('inbox', {});
      const { container } = render(<EmailList emails={EMAILS} />);
      expect(container.querySelector('[data-testid="row-reply-draft"]')).toBeNull();
    });

    it('shows nothing in Drafts, whose rows are the drafts', () => {
      show('drafts', { d2: 't2' });
      const { container } = render(<EmailList emails={EMAILS} />);
      expect(container.querySelector('[data-testid="row-reply-draft"]')).toBeNull();
    });

    it('opens the message as before on a click', () => {
      show('inbox', { d2: 't2' });
      const onEmailSelect = vi.fn();
      const { container } = render(<EmailList emails={EMAILS} onEmailSelect={onEmailSelect} />);
      fireEvent.click(within(rowOf(container, 'Lunch')).getByText('Lunch'));
      expect(onEmailSelect).toHaveBeenCalledWith(expect.objectContaining({ id: 'lunch' }));
    });
  });
});
