import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useSettingsStore } from '@/stores/settings-store';
import { useAuthStore } from '@/stores/auth-store';
import { useEmailStore } from '@/stores/email-store';
import { MailFolderMenu, sortChoiceFor } from '../mail-list-menus';
import { usePolicyStore } from '@/stores/policy-store';

// Each part sets the settings it needs; none may carry over into the next.
const settingsAtStart = useSettingsStore.getState();
afterEach(() => { useSettingsStore.setState(settingsAtStart, true); });

describe('Sort', () => {
  // The mail list's Sort submenu (in the list header's ⋮) writes the "Message list order" setting, like the
  // Files header's sort menu writes its own.

  const fetchEmails = vi.fn().mockResolvedValue(undefined);

  beforeEach(() => {
    fetchEmails.mockClear();
    useSettingsStore.setState({ messageListOrder: [], messageListOrderScope: 'inbox' } as never);
    useAuthStore.setState({ client: { getEmailQuerySortOptions: () => null } } as never);
    useEmailStore.setState({ selectedMailbox: 'sent', fetchEmails } as never);
  });

  function openSort(folderRole: string) {
    render(<MailFolderMenu folderRole={folderRole} onMarkAllFoldersRead={vi.fn()} />);
    fireEvent.click(screen.getByTestId('mail-folder-menu'));
    fireEvent.click(screen.getByTestId('mail-sort'));
  }

  describe('mail list Sort menu', () => {
    it('checks the current order', () => {
      openSort('inbox');
      expect(screen.getByTestId('mail-sort-newest').getAttribute('aria-checked')).toBe('true');
      expect(screen.getByTestId('mail-sort-oldest').getAttribute('aria-checked')).toBe('false');
    });

    it('writes the setting, makes it reach this folder, and reloads the list', () => {
      openSort('sent');
      fireEvent.click(screen.getByTestId('mail-sort-oldest'));
      const { messageListOrder, messageListOrderScope } = useSettingsStore.getState();
      expect(messageListOrder).toEqual([{ criterion: 'receivedAt', direction: 'asc' }]);
      // The order applied to the Inbox only, so in Sent the pick did nothing.
      expect(messageListOrderScope).toBe('all');
      expect(fetchEmails).toHaveBeenCalledWith(expect.anything(), 'sent', { background: true });
    });

    it('keeps the order of the Inbox when Newest is picked in another folder', () => {
      const order = [{ criterion: 'from', direction: 'asc' }];
      useSettingsStore.setState({ messageListOrder: order } as never);
      openSort('sent');
      fireEvent.click(screen.getByTestId('mail-sort-newest'));
      expect(useSettingsStore.getState().messageListOrder).toEqual(order);
    });

    it('leaves out read state and stars when the server cannot order by them', () => {
      useAuthStore.setState({ client: { getEmailQuerySortOptions: () => ['receivedAt', 'from'] } } as never);
      openSort('inbox');
      expect(screen.queryByTestId('mail-sort-unread')).toBeNull();
      expect(screen.getByTestId('mail-sort-sender')).toBeTruthy();
    });

    it('recognises the orders Settings can make', () => {
      expect(sortChoiceFor([{ criterion: 'unread', direction: 'desc' }, { criterion: 'receivedAt', direction: 'desc' }])).toBe('unread');
      expect(sortChoiceFor([{ criterion: 'unread', direction: 'desc' }, { criterion: 'from', direction: 'asc' }])).toBeNull();
    });
  });
});

describe('Group by date', () => {
  // "Group by date" in the list header's ⋮, right after Sort: it shows and
  // flips the same setting as the toggle in Settings → Message list.

  const initial = { policy: usePolicyStore.getState(), settings: useSettingsStore.getState() };

  beforeEach(() => {
    useSettingsStore.setState({ groupListByDate: false });
    useAuthStore.setState({ client: { getEmailQuerySortOptions: () => null } } as never);
  });

  afterEach(() => {
    usePolicyStore.setState(initial.policy, true);
    useSettingsStore.setState(initial.settings, true);
  });

  function openMenu() {
    render(<MailFolderMenu folderRole="inbox" onMarkAllFoldersRead={vi.fn()} />);
    fireEvent.click(screen.getByTestId('mail-folder-menu'));
  }

  const restrict = (rule: { hidden?: boolean; locked?: boolean }) =>
    usePolicyStore.setState((state) => ({
      policy: { ...state.policy, restrictions: { ...state.policy.restrictions, groupListByDate: rule } },
    }));

  describe('Grouping in the list ⋮', () => {
    it('sits right after Sort and shows the setting', () => {
      openMenu();
      const item = screen.getByTestId('mail-group-by-date');
      expect(item.getAttribute('role')).toBe('menuitemcheckbox');
      expect(item.getAttribute('aria-checked')).toBe('false');
      expect(item.textContent).toContain('group_by_sort');
      const entries = [...screen.getByRole('menu').querySelectorAll('[role^="menuitem"]')];
      expect(entries.indexOf(item)).toBe(entries.indexOf(screen.getByTestId('mail-sort')) + 1);
    });

    it('turns the setting on and closes the menu', () => {
      openMenu();
      fireEvent.click(screen.getByTestId('mail-group-by-date'));
      expect(useSettingsStore.getState().groupListByDate).toBe(true);
      expect(screen.queryByRole('menu')).toBeNull();
    });

    it('is ticked while the setting is on, and turns it off', () => {
      useSettingsStore.setState({ groupListByDate: true });
      openMenu();
      expect(screen.getByTestId('mail-group-by-date').getAttribute('aria-checked')).toBe('true');
      fireEvent.click(screen.getByTestId('mail-group-by-date'));
      expect(useSettingsStore.getState().groupListByDate).toBe(false);
    });

    it('is left out when policy hides the setting, and disabled when it locks it', () => {
      restrict({ hidden: true });
      const { unmount } = render(<MailFolderMenu folderRole="inbox" />);
      fireEvent.click(screen.getByTestId('mail-folder-menu'));
      expect(screen.queryByTestId('mail-group-by-date')).toBeNull();
      unmount();

      restrict({ locked: true });
      openMenu();
      expect(screen.getByTestId('mail-group-by-date')).toBeDisabled();
    });
  });
});

describe('Sort while the admin fixes "Apply to all folders"', () => {
  // #2231: picked outside the Inbox while the order applies to the Inbox only,
  // Sort turns "Apply to all folders" on. With that setting locked or hidden by
  // the admin it can't, so Sort is disabled there.

  const initial = { policy: usePolicyStore.getState() };
  const fetchEmails = vi.fn().mockResolvedValue(undefined);

  beforeEach(() => {
    useSettingsStore.setState({ messageListOrder: [], messageListOrderScope: 'inbox' } as never);
    useAuthStore.setState({ client: { getEmailQuerySortOptions: () => null } } as never);
    useEmailStore.setState({ selectedMailbox: 'sent', fetchEmails } as never);
  });

  afterEach(() => {
    usePolicyStore.setState(initial.policy, true);
  });

  const restrictScope = (rule: { hidden?: boolean; locked?: boolean }) =>
    usePolicyStore.setState((state) => ({
      policy: { ...state.policy, restrictions: { ...state.policy.restrictions, messageListOrderScope: rule } },
    }));

  function openMenu(folderRole: string) {
    render(<MailFolderMenu folderRole={folderRole} onMarkAllFoldersRead={vi.fn()} />);
    fireEvent.click(screen.getByTestId('mail-folder-menu'));
  }

  it.each([{ locked: true }, { hidden: true }])('is disabled outside the Inbox with the scope %o', (rule) => {
    restrictScope(rule);
    openMenu('sent');
    const sort = screen.getByTestId('mail-sort');
    expect(sort.getAttribute('aria-disabled')).toBe('true');
    fireEvent.click(sort);
    expect(screen.queryByTestId('mail-sort-oldest')).toBeNull();
    expect(useSettingsStore.getState().messageListOrderScope).toBe('inbox');
  });

  it('still sorts the Inbox and leaves the scope alone', () => {
    restrictScope({ locked: true });
    openMenu('inbox');
    fireEvent.click(screen.getByTestId('mail-sort'));
    fireEvent.click(screen.getByTestId('mail-sort-oldest'));
    const { messageListOrder, messageListOrderScope } = useSettingsStore.getState();
    expect(messageListOrder).toEqual([{ criterion: 'receivedAt', direction: 'asc' }]);
    expect(messageListOrderScope).toBe('inbox');
  });

  it('sorts any folder while the admin applies the order to all folders', () => {
    useSettingsStore.setState({ messageListOrderScope: 'all' } as never);
    restrictScope({ locked: true });
    openMenu('sent');
    expect(screen.getByTestId('mail-sort').getAttribute('aria-disabled')).toBeNull();
  });
});
