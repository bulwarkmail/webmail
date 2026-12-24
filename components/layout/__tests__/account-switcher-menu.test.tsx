import { fireEvent, render, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import type { Mailbox } from '@/lib/jmap/types';

// The account switcher's menu: its rows, how two accounts of one name tell
// apart, the unread of each account, and moving accounts with the keyboard.

const { AccountSwitcher } = await import('../account-switcher');
const { useAccountStore } = await import('@/stores/account-store');
const { useAuthStore } = await import('@/stores/auth-store');
const { useSettingsStore } = await import('@/stores/settings-store');
const { useEmailStore } = await import('@/stores/email-store');

// The popover's rows: no remove button (settings-p2-11), whole addresses,
// and sign-out rows in the menu's plain text colour.
describe('the rows', () => {
  function account(id: string) {
    return {
      id, label: `${id}@example.com`, email: `${id}@example.com`, username: `${id}@example.com`,
      displayName: id.toUpperCase(), serverUrl: 'https://mail.example.com', avatarColor: '#336699',
      cookieSlot: 0, isConnected: true, isDefault: id === 'a',
    };
  }

  beforeEach(() => {
    useAccountStore.setState({ accounts: [account('a'), account('b')] } as never);
    useAuthStore.setState({ activeAccountId: 'a' } as never);
    useSettingsStore.setState({ interfaceLayout: 'default' } as never);
  });

  describe('removing an account from the popover', () => {
    // settings-p2-11: each row had a hidden X next to "Sign out of …" below.
    // An account you're not in is removed under Settings > Account, where
    // "Manage accounts…" leads.
    it('has no remove button on the rows', () => {
      render(<AccountSwitcher variant="rail" />);
      fireEvent.click(screen.getByTestId('account-switcher'));
      expect(screen.queryByRole('menuitem', { name: 'remove_account' })).toBeNull();
      expect(screen.getAllByTestId('account-option')).toHaveLength(2);
    });

    // The address is what tells two same-named accounts apart, and it was cut
    // ("dso-ux-settings@example…").
    it('shows the whole address, wrapped, with the full text as a tooltip', () => {
      const long = (id: string, email: string) => ({ ...account(id), email, username: email, label: 'Sam', displayName: 'Sam' });
      useAccountStore.setState({ accounts: [long('a', 'dso-ux-settings@example.org'), long('b', 'dso-ux-settings-b@example.org')] } as never);
      render(<AccountSwitcher variant="rail" />);
      fireEvent.click(screen.getByTestId('account-switcher'));
      const title = screen.getByText('dso-ux-settings-b@example.org');
      expect(title.className).not.toContain('truncate');
      expect(title.className).toContain('wrap-anywhere');
      expect(title.getAttribute('title')).toBe('dso-ux-settings-b@example.org');
      // It breaks after the @, dashes and dots, not in the middle of a word
      // ("nora@meridianlabs.exampl" / "e").
      expect(title.innerHTML).toContain('dso-<wbr>ux-<wbr>settings-<wbr>b@example.org');
    });

    it('draws "sign out of all accounts" like the other rows, start-aligned', () => {
      render(<AccountSwitcher variant="rail" />);
      fireEvent.click(screen.getByTestId('account-switcher'));
      const all = screen.getByRole('menuitem', { name: 'sign_out_all' });
      expect(all.className).not.toContain('text-destructive');
      expect(all.className).toContain('text-start');
    });
  });
});

// One person signed in to two mailboxes: same name, same picture, same server.
// The rows have to differ in their bold line, not only in the small one.
describe('two accounts of the same name', () => {
  function account(id: string, displayName: string, email: string) {
    return {
      id, label: email, email, username: email, displayName,
      serverUrl: 'https://demo.example.com', avatarColor: '#336699',
      cookieSlot: 0, isConnected: true, isDefault: id === 'work',
    };
  }

  beforeEach(() => {
    useAccountStore.setState({
      accounts: [
        account('work', 'Nora Lindqvist', 'nora@meridianlabs.example'),
        account('home', 'Nora Lindqvist', 'nora@lindqvist.example'),
        account('team', 'Sarah Kim', 'sarah@meridianlabs.example'),
      ],
    } as never);
    useAuthStore.setState({ activeAccountId: 'work' } as never);
    useSettingsStore.setState({ interfaceLayout: 'default' } as never);
  });

  function rowFor(id: string) {
    return screen.getAllByTestId('account-option').find((row) => row.dataset.accountId === id)!;
  }

  describe('account switcher with two accounts of the same name', () => {
    it('titles each of them with its address and drops the shared name', () => {
      render(<AccountSwitcher variant="expanded" />);
      fireEvent.click(screen.getByTestId('account-switcher'));

      for (const [id, email] of [['work', 'nora@meridianlabs.example'], ['home', 'nora@lindqvist.example']]) {
        const row = rowFor(id);
        expect(within(row).getByText(email).className).toContain('font-medium');
        expect(within(row).queryByText('Nora Lindqvist')).toBeNull();
      }
    });

    it('keeps name over address for an account whose name is its own', () => {
      render(<AccountSwitcher variant="expanded" />);
      fireEvent.click(screen.getByTestId('account-switcher'));

      const row = rowFor('team');
      expect(within(row).getByText('Sarah Kim').className).toContain('font-medium');
      expect(within(row).getByText('sarah@meridianlabs.example')).toBeInTheDocument();
    });

    // settings-14: the button names one account, with its address under it, so
    // its name doesn't jump to the address when a second account is added.
    it("keeps the open account's name in the sidebar button, with the address under it", () => {
      render(<AccountSwitcher variant="expanded" />);
      const button = screen.getByTestId('account-switcher');
      expect(within(button).getByText('Nora Lindqvist').className).toContain('font-medium');
      expect(within(button).getByText('nora@meridianlabs.example')).toBeInTheDocument();
    });
  });
});

// Usability test 2026-11-04, mail-6: with two accounts the new mail in the
// other one was nowhere to be seen. The switcher now lists the unread of every
// account, and the avatar carries a dot while another account has unread mail.
describe('unread per account', () => {
  const inbox = (unread: number): Mailbox[] =>
    [{ id: 'inbox', name: 'Inbox', role: 'inbox', totalEmails: 40, unreadEmails: unread }] as unknown as Mailbox[];

  function account(id: string, overrides: Record<string, unknown> = {}) {
    return {
      id,
      label: `${id}@example.com`,
      email: `${id}@example.com`,
      username: `${id}@example.com`,
      displayName: 'Robin Kessler',
      serverUrl: 'https://mail.example.com',
      avatarColor: '#336699',
      cookieSlot: 0,
      isConnected: true,
      isDefault: id === 'work',
      ...overrides,
    };
  }

  describe('AccountSwitcher unread per account', () => {
    beforeEach(() => {
      useAccountStore.setState({ accounts: [account('work'), account('home')] } as never);
      useAuthStore.setState({ activeAccountId: 'work' } as never);
      useEmailStore.setState({ mailboxes: inbox(11), accountMailboxes: { home: inbox(20) } } as never);
      useSettingsStore.setState({ interfaceLayout: 'default' } as never);
    });

    it('lists the unread of each account in the rail menu', () => {
      render(<AccountSwitcher variant="rail" />);
      fireEvent.click(screen.getByTestId('account-switcher'));

      const [work, home] = screen.getAllByTestId('account-option');
      expect(work).toHaveAttribute('data-account-id', 'work');
      expect(within(work).getByText('11')).toBeInTheDocument();
      expect(within(home).getByText('20')).toBeInTheDocument();
    });

    it('puts a dot on the avatar and says why while another account has unread mail', () => {
      render(<AccountSwitcher variant="rail" />);
      const button = screen.getByTestId('account-switcher');
      expect(within(button).getByTestId('other-accounts-unread')).toBeInTheDocument();
      expect(button.getAttribute('aria-label')).toContain('others');
    });

    it('shows no dot when the other accounts are read', () => {
      useEmailStore.setState({ accountMailboxes: { home: inbox(0) } } as never);
      render(<AccountSwitcher variant="rail" />);
      expect(screen.queryByTestId('other-accounts-unread')).toBeNull();
    });

    it('shows no count with a single account', () => {
      useAccountStore.setState({ accounts: [account('work')] } as never);
      render(<AccountSwitcher variant="rail" />);
      fireEvent.click(screen.getByTestId('account-switcher'));
      expect(within(screen.getByTestId('account-option')).queryByText('11')).toBeNull();
    });

    it('gives two accounts with the same name different initials', () => {
      useAccountStore.setState({
        accounts: [account('work', { email: 'dso-ux-mail@example.org' }), account('home', { email: 'dso-ux-mail-b@example.org' })],
      } as never);
      render(<AccountSwitcher variant="rail" />);
      fireEvent.click(screen.getByTestId('account-switcher'));
      const [work, home] = screen.getAllByTestId('account-option');
      expect(within(work).getByText('DM')).toBeInTheDocument();
      expect(within(home).getByText('DB')).toBeInTheDocument();
    });
  });
});

// MO-06: the account order in the switcher was drag-only. Alt+Shift+↑/↓ on
// an account moves it.
describe('reordering with the keyboard', () => {
  function account(id: string) {
    return {
      id, label: `${id}@example.com`, email: `${id}@example.com`, username: `${id}@example.com`,
      displayName: id.toUpperCase(), serverUrl: 'https://mail.example.com', avatarColor: '#336699',
      cookieSlot: 0, isConnected: true, isDefault: id === 'a',
    };
  }

  beforeEach(() => {
    useAccountStore.setState({ accounts: [account('a'), account('b'), account('c'), account('d')] } as never);
    useAuthStore.setState({ activeAccountId: 'a' } as never);
    useSettingsStore.setState({ interfaceLayout: 'default' } as never);
  });

  const ids = () => useAccountStore.getState().accounts.map((a) => a.id);
  const option = (id: string) => screen.getAllByTestId('account-option').find((el) => el.getAttribute('data-account-id') === id)!;

  describe('account switcher reorder keys', () => {
    it('moves an account down and up', () => {
      render(<AccountSwitcher variant="rail" />);
      fireEvent.click(screen.getByTestId('account-switcher'));
      fireEvent.keyDown(option('b'), { key: 'ArrowDown', altKey: true, shiftKey: true });
      expect(ids()).toEqual(['a', 'c', 'b', 'd']);
      fireEvent.keyDown(option('d'), { key: 'ArrowUp', altKey: true, shiftKey: true });
      expect(ids()).toEqual(['a', 'c', 'd', 'b']);
    });

    it('does the same from the right-click menu, which keeps the list open', () => {
      render(<AccountSwitcher variant="expanded" />);
      fireEvent.click(screen.getByTestId('account-switcher'));
      const order = () => screen.getAllByTestId('account-option').map((row) => row.getAttribute('data-account-id'));
      const before = order();
      fireEvent.contextMenu(screen.getAllByTestId('account-option')[1], { clientX: 5, clientY: 5 });
      const down = screen.getByRole('menuitem', { name: 'move_down' });
      fireEvent.mouseDown(down);
      fireEvent.click(down);
      expect(order()).toEqual([before[0], before[2], before[1], ...before.slice(3)]);
    });

    it('leaves plain arrows to the menu', () => {
      render(<AccountSwitcher variant="rail" />);
      fireEvent.click(screen.getByTestId('account-switcher'));
      fireEvent.keyDown(option('b'), { key: 'ArrowDown' });
      expect(ids()).toEqual(['a', 'b', 'c', 'd']);
    });

    it('never moves the default account', () => {
      render(<AccountSwitcher variant="rail" />);
      fireEvent.click(screen.getByTestId('account-switcher'));
      fireEvent.keyDown(option('b'), { key: 'ArrowUp', altKey: true, shiftKey: true });
      expect(ids()).toEqual(['a', 'b', 'c', 'd']);
    });
  });
});
