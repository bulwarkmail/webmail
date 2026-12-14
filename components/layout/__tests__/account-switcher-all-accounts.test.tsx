import { render, screen, fireEvent, within } from '@testing-library/react';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { UNIFIED_MAILBOX_IDS, type Mailbox } from '@/lib/jmap/types';

// The default layout's account menu offers "All accounts" first, when the
// folders of several accounts can be merged. Picking it, or an account while
// it is shown, is a command for the mail page (lib/app-commands).

vi.mock('@/i18n/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), back: vi.fn(), replace: vi.fn() }),
  usePathname: () => '/',
}));

const { AccountSwitcher } = await import('../account-switcher');
const { useAccountStore } = await import('@/stores/account-store');
const { useAuthStore } = await import('@/stores/auth-store');
const { useEmailStore } = await import('@/stores/email-store');
const { useSettingsStore } = await import('@/stores/settings-store');
const { usePolicyStore } = await import('@/stores/policy-store');

const inbox = (unread: number): Mailbox[] =>
  [{ id: 'inbox', name: 'Inbox', role: 'inbox', totalEmails: 10, unreadEmails: unread }] as unknown as Mailbox[];

const account = (id: string) => ({
  id, label: `${id}@example.com`, email: `${id}@example.com`, username: `${id}@example.com`, displayName: id.toUpperCase(),
  serverUrl: 'https://mail.example.com', avatarColor: '#336699', cookieSlot: 0, isConnected: true, isDefault: id === 'a',
});

const commands: string[] = [];
const onCommand = (event: Event) => { commands.push((event as CustomEvent<string>).detail); event.preventDefault(); };
const openMenu = () => fireEvent.click(screen.getByTestId('account-switcher'));

describe('All accounts in the account menu', () => {
  beforeEach(() => {
    commands.length = 0;
    window.addEventListener('bulwark:app-command', onCommand);
    useAccountStore.setState({ accounts: [account('a'), account('b')] } as never);
    useAuthStore.setState({ activeAccountId: 'a' } as never);
    useEmailStore.setState({ mailboxes: inbox(3), accountMailboxes: { b: inbox(5) }, selectedMailbox: 'inbox', selectedKeyword: null, unifiedCounts: [] } as never);
    useSettingsStore.setState({ interfaceLayout: 'default', enableUnifiedMailbox: true, unifiedCrossAccount: true } as never);
    usePolicyStore.setState({ demoFeatureOverrides: { unifiedCrossAccountEnabled: true } } as never);
  });
  afterEach(() => {
    window.removeEventListener('bulwark:app-command', onCommand);
    useSettingsStore.setState({ unifiedCrossAccount: false, enableUnifiedMailbox: false } as never);
    usePolicyStore.setState({ demoFeatureOverrides: {} } as never);
  });

  it('comes first, with the unread of every inbox, and opens the merged folders', () => {
    render(<AccountSwitcher variant="expanded" />);
    openMenu();
    const row = screen.getByTestId('all-accounts');
    const first = screen.getAllByRole('menuitem')[0];
    expect(first).toBe(row);
    expect(within(row).getByText('8')).toBeInTheDocument();
    fireEvent.click(row);
    expect(commands).toEqual(['all-inboxes']);
  });

  it('shows the unread of the merged Inbox it opens, shared inboxes included', () => {
    useEmailStore.setState({ unifiedCounts: [{ role: 'inbox', unreadEmails: 10, totalEmails: 30 }] } as never);
    render(<AccountSwitcher variant="expanded" />);
    openMenu();
    const row = screen.getByTestId('all-accounts');
    expect(within(row).getByText('10')).toBeInTheDocument();
    expect(within(row).queryByText('8')).toBeNull();
  });

  it('is not offered with a single account', () => {
    useAccountStore.setState({ accounts: [account('a')] } as never);
    render(<AccountSwitcher variant="expanded" />);
    openMenu();
    expect(screen.queryByTestId('all-accounts')).toBeNull();
  });

  it('names All accounts on the button while it is shown, and the open account leads back to its own Inbox', () => {
    useEmailStore.setState({ selectedMailbox: UNIFIED_MAILBOX_IDS.inbox } as never);
    render(<AccountSwitcher variant="expanded" />);
    const button = screen.getByTestId('account-switcher');
    expect(button).toHaveTextContent('all_accounts');
    expect(within(button).getByTestId('all-accounts-avatar')).toBeInTheDocument();
    openMenu();
    expect(screen.getByTestId('all-accounts')).toBeDisabled();
    const open = screen.getAllByTestId('account-option').find((el) => el.getAttribute('data-account-id') === 'a')!;
    expect(open).not.toBeDisabled();
    fireEvent.click(open);
    expect(commands).toEqual(['account-inbox']);
  });

  it('keeps the open account drawn as the current one while its own folders are shown', () => {
    render(<AccountSwitcher variant="expanded" />);
    expect(screen.getByTestId('account-switcher')).not.toHaveTextContent('all_accounts');
    openMenu();
    expect(screen.getByTestId('all-accounts')).not.toBeDisabled();
    const open = screen.getAllByTestId('account-option').find((el) => el.getAttribute('data-account-id') === 'a')!;
    expect(open).toBeDisabled();
  });
});
