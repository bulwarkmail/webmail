import { act, fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Mailbox } from '@/lib/jmap/types';

// What the folder sidebar draws for its own folders, the Scheduled rows and
// the Shared section, on its own and inside each login's group of the Pro
// sidebar: the markup of each state, so a rework of how these parts are
// built can't change what is on screen.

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
const { useSettingsStore } = await import('@/stores/settings-store');
const { useUIStore } = await import('@/stores/ui-store');
const { useAccountStore } = await import('@/stores/account-store');
const { useAuthStore } = await import('@/stores/auth-store');
const { useEmailStore } = await import('@/stores/email-store');

const own = (id: string, name: string, role: string | null, parentId: string | null = null) =>
  ({ id, name, role, parentId, totalEmails: 3, unreadEmails: 1, sortOrder: 0, myRights: { mayAddItems: true } }) as unknown as Mailbox;
const shared = (accountId: string, accountName: string, id: string, name: string, role: string | null) =>
  ({
    id: `${accountId}-${id}`, name, role, parentId: null, totalEmails: 2, unreadEmails: 1,
    sortOrder: 0, myRights: { mayAddItems: true }, accountId, accountName, isShared: true,
  }) as unknown as Mailbox;

const account = (id: string, slot: number) => ({
  id, label: `${id}@example.com`, email: `${id}@example.com`, username: `${id}@example.com`,
  cookieSlot: slot, isConnected: true,
});

const folders = (prefix: string) => [
  own(`${prefix}inbox`, 'Inbox', 'inbox'), own(`${prefix}drafts`, 'Drafts', 'drafts'), own(`${prefix}sent`, 'Sent', 'sent'),
  own(`${prefix}trash`, 'Trash', 'trash'), own(`${prefix}projects`, 'Projects', null), own(`${prefix}2026`, '2026', null, `${prefix}projects`),
  own(`${prefix}family`, 'Family', null),
];
const sharedMailboxes = [
  shared('team', 'Team mailbox', 'inbox', 'Inbox', 'inbox'), shared('team', 'Team mailbox', 'drafts', 'Drafts', 'drafts'),
  shared('team', 'Team mailbox', 'orders', 'Orders', null),
  shared('boss', 'Boss', 'notes', 'Notes', null),
];

function openEverything() {
  // Every collapsed heading of a shared account, opened.
  for (const header of screen.queryAllByTestId('section-shared-account')) {
    const toggle = header.querySelector('button') ?? header;
    if (toggle.getAttribute('aria-expanded') === 'false') fireEvent.click(toggle);
  }
}

describe('the sidebar\'s own folders, Scheduled and Shared', () => {
  beforeEach(() => {
    localStorage.clear();
    useUIStore.setState({ sidebarCollapsed: false } as never);
    useAccountStore.setState({ accounts: [account('a', 0)] } as never);
    useAuthStore.setState({ activeAccountId: 'a' } as never);
    useEmailStore.setState({ tagCounts: {} } as never);
    useSettingsStore.setState({
      emailKeywords: [],
      enableUnifiedMailbox: false,
      hideAccountSwitcher: true,
      showSharedMailAccounts: true,
      hiddenSharedMailAccounts: {},
      sharedMailAccountOrder: {},
      compactSharedMailboxes: false,
    } as never);
  });

  const states: Array<[string, () => void, Record<string, unknown>]> = [
    ['one login', () => {}, {}],
    ['one login, Scheduled shown with counts', () => {}, { showScheduledMailbox: true, scheduledTotal: 2, scheduledTotalByAccount: { team: 1 } }],
    ['one login, Scheduled of a shared account open', () => {}, { showScheduledMailbox: true, scheduledTotal: 2, scheduledTotalByAccount: { team: 1 }, selectedMailbox: '__scheduled__', scheduledAccountScope: 'team' }],
    ['one login, compact shared mailboxes', () => { useSettingsStore.setState({ compactSharedMailboxes: true } as never); }, { showScheduledMailbox: true, scheduledTotalByAccount: { team: 1 } }],
    ['one login, folded column', () => { useUIStore.setState({ sidebarCollapsed: true } as never); }, { showScheduledMailbox: true }],
  ];

  it.each(states)('%s', (_name, setUp, props) => {
    setUp();
    const { container } = render(
      <Sidebar mailboxes={[...folders(''), ...sharedMailboxes]} selectedMailbox="inbox" {...props} />,
    );
    act(() => openEverything());
    expect(container.innerHTML).toMatchSnapshot();
  });

  const proStates: Array<[string, () => void, Record<string, unknown>]> = [
    ['two logins', () => {}, {}],
    ['two logins, the other one viewed', () => {}, { viewingAccountId: 'b', selectedMailbox: 'b-inbox' }],
    ['two logins, Scheduled shown', () => {}, { showScheduledMailbox: true, scheduledTotal: 1, scheduledTotalByAccount: { team: 2 } }],
    ['two logins, compact shared mailboxes', () => { useSettingsStore.setState({ compactSharedMailboxes: true } as never); }, { showScheduledMailbox: true }],
    ['two logins, folded column', () => { useUIStore.setState({ sidebarCollapsed: true } as never); }, {}],
  ];

  it.each(proStates)('%s', (_name, setUp, props) => {
    useAccountStore.setState({ accounts: [account('a', 0), account('b', 1)] } as never);
    setUp();
    const { container } = render(
      <Sidebar
        mailboxes={[...folders(''), ...sharedMailboxes]}
        selectedMailbox="inbox"
        multiAccountMode
        accountMailboxes={{ b: folders('b-') }}
        accountSharedMailboxes={{ b: [shared('desk', 'Help desk', 'inbox', 'Inbox', 'inbox')] }}
        {...props}
      />,
    );
    act(() => openEverything());
    expect(container.innerHTML).toMatchSnapshot();
  });
});
