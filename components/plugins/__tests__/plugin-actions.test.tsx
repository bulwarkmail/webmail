import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, fireEvent, render, renderHook, screen } from '@testing-library/react';
import { foldedPluginActionKeys, PluginActions, PluginMenuSection, useMessageActionTarget } from '../plugin-actions';
import { useAuthStore } from '@/stores/auth-store';
import { useEmailStore } from '@/stores/email-store';
import { usePolicyStore } from '@/stores/policy-store';
import type { IJMAPClient } from '@/lib/jmap/client-interface';
import { resetConfirmedGroups, useConfirmedGroups } from '@/lib/plugin-sandbox/account-kind';
import { DEFAULT_POLICY } from '@/lib/admin/types';
import type { Email, Mailbox } from '@/lib/jmap/types';
import { resetActions, restoreRememberedActions, setActionDispatcher, setPluginActions, settleRememberedActions } from '@/lib/plugin-sandbox/actions';
import { useAccountStore } from '@/stores/account-store';

const dispatch = vi.fn().mockResolvedValue(undefined);

beforeEach(() => {
  // Remembered actions are kept for the account signed in.
  useAccountStore.setState({ activeAccountId: 'acc-1' });
  resetActions();
  dispatch.mockClear();
  setActionDispatcher(dispatch);
});

describe('PluginActions', () => {
  it('renders nothing when no plugin declared actions', () => {
    const { container } = render(<PluginActions surface="message-bulk-actions" context={{ emailIds: ['e1'] }} />);

    expect(container).toBeEmptyDOMElement();
  });

  it('draws declared buttons and sends the click with the context', async () => {
    render(<PluginActions surface="message-bulk-actions" context={{ emailIds: ['e1', 'e2'] }} />);
    act(() => setPluginActions('tasks', 'Email to task', 'message-bulk-actions', [{ id: 'make', label: 'Make tasks' }]));

    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Make tasks' })); });

    expect(dispatch).toHaveBeenCalledWith('tasks', 'message-bulk-actions', 'make', { emailIds: ['e1', 'e2'] });
  });

  it('shows only actions meant for the folder or file type', () => {
    act(() => setPluginActions('p', 'P', 'attachment-menu', [
      { id: 'pdf', label: 'Send PDF', mimeTypes: ['application/pdf'] },
      { id: 'img', label: 'Edit image', mimeTypes: ['image/'] },
    ]));

    render(<PluginActions surface="attachment-menu" context={{}} variant="menu" mimeType="image/png" />);

    expect(screen.queryByRole('menuitem', { name: 'Send PDF' })).toBeNull();
    expect(screen.getByRole('menuitem', { name: 'Edit image' })).toBeInTheDocument();
  });

  it('draws a badge on the button, tinted, as the filter button its count', () => {
    act(() => setPluginActions('p', 'P', 'top-bar-actions', [
      { id: 'labels', label: 'Labels', icon: 'tags', badge: 2 },
      { id: 'other', label: 'Other' },
    ]));

    render(<PluginActions surface="top-bar-actions" context={{}} compact />);

    const button = screen.getByRole('button', { name: 'Labels' });
    expect(button.querySelector('[data-plugin-action-badge]')).toHaveTextContent('2');
    expect(button).toHaveClass('bg-primary/10', 'text-primary');
    const other = screen.getByRole('button', { name: 'Other' });
    expect(other.querySelector('[data-plugin-action-badge]')).toBeNull();
    expect(other).not.toHaveClass('bg-primary/10');
  });

  it('draws "99+" past two digits and the count after a menu entry\'s label', () => {
    act(() => setPluginActions('p', 'P', 'top-bar-actions', [{ id: 'labels', label: 'Labels', badge: 120 }]));

    const { unmount } = render(<PluginActions surface="top-bar-actions" context={{}} compact />);
    expect(screen.getByRole('button', { name: 'Labels' })).toHaveTextContent('99+');
    unmount();

    render(<PluginActions surface="top-bar-actions" context={{}} variant="menu" />);
    expect(screen.getByRole('menuitem', { name: /Labels/ })).toHaveTextContent('99+');
  });
});

describe('actions for team mailboxes', () => {
  const TEAM_ACTIONS = [
    { id: 'assign', label: 'Assign to me', accounts: ['group' as const] },
    { id: 'done', label: 'Mark done', accounts: ['group' as const], notKeyword: '$done' },
    { id: 'reopen', label: 'Reopen', accounts: ['group' as const], hasKeyword: '$done' },
  ];

  it("shows them only on a group account's message, by its keywords, and sends its account", async () => {
    act(() => setPluginActions('team', 'Team inbox', 'message-row-actions', TEAM_ACTIONS));
    const view = render(
      <PluginActions surface="message-row-actions" context={{ emailId: 'm1' }} variant="menu"
        target={{ accountId: 'ch', accountKind: 'group', keywords: ['$seen'] }} />,
    );
    expect(screen.getAllByRole('menuitem').map((m) => m.textContent)).toEqual(['Assign to me', 'Mark done']);

    await act(async () => { fireEvent.click(screen.getByRole('menuitem', { name: 'Mark done' })); });
    expect(dispatch).toHaveBeenCalledWith('team', 'message-row-actions', 'done', { emailId: 'm1', accountId: 'ch' });

    view.rerender(
      <PluginActions surface="message-row-actions" context={{ emailId: 'm1' }} variant="menu"
        target={{ accountId: 'ch', accountKind: 'group', keywords: ['$done'] }} />,
    );
    expect(screen.getAllByRole('menuitem').map((m) => m.textContent)).toEqual(['Assign to me', 'Reopen']);

    view.rerender(
      <PluginActions surface="message-row-actions" context={{ emailId: 'm1' }} variant="menu"
        target={{ accountKind: 'personal', keywords: [] }} />,
    );
    expect(screen.queryAllByRole('menuitem')).toHaveLength(0);
  });

  it("drops team inbox's buttons while Bulwark's own team mailboxes are on", () => {
    const client = {
      getAccountId: () => 'ci',
      getUsername: () => 'tm-alice@example.org',
      getAccountInfo: (id: string) => (id === 'ch' ? { name: 'tm-team@example.org', isPersonal: false, isReadOnly: false, accountCapabilities: {} } : null),
    } as unknown as IJMAPClient;
    const groups = new WeakMap<object, ReadonlySet<string>>();
    groups.set(client, new Set(['ch']));
    useConfirmedGroups.setState({ groups, revision: 1 });
    useAuthStore.setState({ client, activeAccountId: 'login' } as never);
    act(() => {
      setPluginActions('team-inbox', 'Team inbox', 'message-row-actions', TEAM_ACTIONS);
      setPluginActions('other', 'Other', 'message-row-actions', [{ id: 'x', label: 'Other action' }]);
    });
    const target = { accountId: 'ch', accountKind: 'group' as const, keywords: [] };
    render(<PluginActions surface="message-row-actions" context={{ emailId: 'm1' }} variant="menu" target={target} />);
    expect(screen.getAllByRole('menuitem').map((m) => m.textContent)).toEqual(['Assign to me', 'Mark done', 'Other action']);

    act(() => usePolicyStore.setState({ rawPolicy: { ...DEFAULT_POLICY, organisation: { teamMailboxes: { enabled: true } } } as never }));
    expect(screen.getAllByRole('menuitem').map((m) => m.textContent)).toEqual(['Other action']);

    usePolicyStore.setState({ rawPolicy: DEFAULT_POLICY as never });
    useAuthStore.setState({ client: null, activeAccountId: null } as never);
    resetConfirmedGroups();
  });

  it("hides them where the surface isn't about a message", () => {
    act(() => setPluginActions('team', 'Team inbox', 'message-row-actions', TEAM_ACTIONS));
    const { container } = render(<PluginActions surface="message-row-actions" context={{ emailId: 'm1' }} />);
    expect(container).toBeEmptyDOMElement();
  });

  it("works out a message's account from the open folder and follows the server's word on groups", async () => {
    let answer!: (types: Record<string, string>) => void;
    const client = {
      getAccountId: () => 'ci',
      getAccountInfo: (id: string) => (id === 'ch' ? { name: 'org-team@example.org', isPersonal: false, isReadOnly: false, accountCapabilities: {} } : null),
      getSharedAccounts: () => [{ id: 'ci', isPrimary: true }, { id: 'ch', isPrimary: false }],
      getPrincipalTypes: () => new Promise((resolve) => { answer = resolve; }),
    } as unknown as IJMAPClient;
    resetConfirmedGroups();
    const team = { id: 'ch:a', originalId: 'a', role: 'inbox', isShared: true, accountId: 'ch' } as unknown as Mailbox;
    useAuthStore.setState({ client });
    useEmailStore.setState({ mailboxes: [team], selectedMailbox: 'ch:a', viewingAccountId: null });
    // The policy subject counting it a group is not enough.
    usePolicyStore.setState({ subject: { email: 'org-alice@example.org', groups: ['org-team@example.org'] } });
    const email = { id: 'm1', keywords: { $seen: true, $done: true } } as unknown as Email;

    const { result } = renderHook(() => useMessageActionTarget(email));
    expect(result.current).toEqual({ accountId: 'ch', accountKind: 'shared', keywords: ['$done', '$seen'] });

    await act(async () => { answer({ ch: 'group' }); });
    expect(result.current.accountKind).toBe('group');

    act(() => useEmailStore.setState({ selectedMailbox: 'inbox', mailboxes: [team, { id: 'inbox', role: 'inbox' } as Mailbox] }));
    expect(result.current).toEqual({ accountKind: 'personal', keywords: ['$done', '$seen'] });

    useAuthStore.setState({ client: null });
    usePolicyStore.setState({ subject: null });
    useEmailStore.setState({ mailboxes: [], selectedMailbox: '' });
  });
});

describe('actions shown by a row badge', () => {
  const FOLLOW_UP_ACTIONS = [
    { id: 'follow-up', label: 'Follow up', notBadge: 'follow-up' },
    { id: 'done', label: 'Done', hasBadge: 'follow-up' },
  ];

  it("shows each by the row's badges, in any account, and hides both where the surface has no row", () => {
    act(() => setPluginActions('fu', 'Follow-ups', 'message-row-actions', FOLLOW_UP_ACTIONS));
    const items = () => screen.queryAllByRole('menuitem').map((m) => m.textContent);
    const view = render(
      <PluginActions surface="message-row-actions" context={{ emailId: 'm1' }} variant="menu"
        target={{ accountId: 'ch', accountKind: 'group', keywords: [], badges: ['follow-up'] }} />,
    );
    expect(items()).toEqual(['Done']);
    view.rerender(
      <PluginActions surface="message-row-actions" context={{ emailId: 'm1' }} variant="menu"
        target={{ accountKind: 'personal', keywords: ['$flagged'], badges: [] }} />,
    );
    expect(items()).toEqual(['Follow up']);
    view.rerender(
      <PluginActions surface="message-row-actions" context={{ emailId: 'm1' }} variant="menu"
        target={{ accountKind: 'personal', keywords: [] }} />,
    );
    expect(items()).toEqual([]);
  });
});

/** Lays the fold out as a browser would: the group `group` px wide, each button `button` px. */
function fakeLayout({ group, button, more = 32 }: { group: number; button: number; more?: number }) {
  const spies = [
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(function (this: HTMLElement) {
      return this.hasAttribute('data-plugin-actions') ? group : 0;
    }),
    vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockImplementation(function (this: HTMLElement) {
      if (this.hasAttribute('data-plugin-fold-more')) return more;
      return this.hasAttribute('data-plugin-action-key') ? button : 0;
    }),
  ];
  return () => spies.forEach((spy) => spy.mockRestore());
}

const shownButtons = () => Array.from(document.querySelectorAll<HTMLElement>('[data-plugin-action-key]'))
  .filter((b) => b.style.display !== 'none').map((b) => b.getAttribute('aria-label'));

describe('folding plugin buttons', () => {
  const FOUR = [
    { id: 'a', label: 'A' }, { id: 'b', label: 'B' }, { id: 'c', label: 'C' }, { id: 'd', label: 'D' },
  ];

  it('shows the buttons that fit the room and hides the rest, the last first', () => {
    const restore = fakeLayout({ group: 70, button: 32 });
    try {
      act(() => setPluginActions('p', 'P', 'message-bulk-actions', FOUR));
      render(<PluginActions surface="message-bulk-actions" context={{}} compact fold />);
      expect(shownButtons()).toEqual(['A', 'B']);
      expect(foldedPluginActionKeys(document, 'message-bulk-actions')).toEqual(new Set(['p:c', 'p:d']));
    } finally { restore(); }
  });

  it('shows all of them with room to spare, and draws no puzzle button anywhere', () => {
    const restore = fakeLayout({ group: 400, button: 32 });
    try {
      act(() => setPluginActions('p', 'P', 'message-bulk-actions', FOUR));
      render(<PluginActions surface="message-bulk-actions" context={{}} compact fold />);
      expect(shownButtons()).toEqual(['A', 'B', 'C', 'D']);
      expect(document.querySelector('.tabler-icon-puzzle')).toBeNull();
    } finally { restore(); }
  });

  it('keeps room for its own ⋮ on a bar without a More, which lists the hidden ones', async () => {
    const restore = fakeLayout({ group: 100, button: 32, more: 32 });
    try {
      act(() => setPluginActions('p', 'P', 'top-bar-actions', FOUR));
      render(<PluginActions surface="top-bar-actions" context={{}} compact fold foldMenu />);
      // 100 px: two buttons and the ⋮, not three buttons.
      expect(shownButtons()).toEqual(['A', 'B']);
      const more = screen.getByRole('button', { name: 'more_actions' });
      expect(more.style.display).toBe('');
      fireEvent.click(more);
      expect(await screen.findByRole('menuitem', { name: 'C' })).toBeInTheDocument();
      expect(screen.getByRole('menuitem', { name: 'D' })).toBeInTheDocument();
      expect(screen.queryByRole('menuitem', { name: 'A' })).toBeNull();
    } finally { restore(); }
  });

  it('hides its ⋮ while every button fits', () => {
    const restore = fakeLayout({ group: 400, button: 32 });
    try {
      act(() => setPluginActions('p', 'P', 'top-bar-actions', FOUR));
      render(<PluginActions surface="top-bar-actions" context={{}} compact fold foldMenu />);
      expect(document.querySelector<HTMLElement>('[data-plugin-fold-more]')!.style.display).toBe('none');
    } finally { restore(); }
  });

  it('shows no more than `max`, whatever room its bar leaves', () => {
    // A row's hover strip sizes the group to what it holds: the limit alone decides.
    const restore = fakeLayout({ group: 20, button: 32 });
    try {
      act(() => setPluginActions('p', 'P', 'message-row-actions', FOUR));
      render(<PluginActions surface="message-row-actions" context={{}} compact max={2} />);
      expect(shownButtons()).toEqual(['A', 'B']);
    } finally { restore(); }
  });

  it('lists only the folded ones in the bar\'s menu section, named for screen readers', async () => {
    const restore = fakeLayout({ group: 40, button: 32 });
    try {
      act(() => setPluginActions('p', 'P', 'message-bulk-actions', FOUR));
      const bar = { current: null as HTMLDivElement | null };
      render(
        <div ref={(el) => { bar.current = el; }}>
          <PluginActions surface="message-bulk-actions" context={{}} compact fold />
        </div>,
      );
      render(<PluginMenuSection surface="message-bulk-actions" context={{}} root={bar} />);
      const section = await screen.findByRole('group', { name: 'section' });
      expect(Array.from(section.querySelectorAll('[role="menuitem"]')).map((el) => el.textContent)).toEqual(['B', 'C', 'D']);
    } finally { restore(); }
  });
});

describe('a click on a button drawn from the last start', () => {
  it('shows the button busy until the plugin is up, then delivers it', async () => {
    restoreRememberedActions('p', 'P', 'h1');
    setPluginActions('p', 'P', 'message-bulk-actions', [{ id: 'make', label: 'Make tasks' }]);
    settleRememberedActions('p');
    await new Promise((r) => setTimeout(r, 0));
    resetActions();
    setActionDispatcher(dispatch);
    act(() => restoreRememberedActions('p', 'P', 'h1'));

    render(<PluginActions surface="message-bulk-actions" context={{ emailIds: ['e1'] }} />);
    const button = screen.getByRole('button', { name: 'Make tasks' });
    await act(async () => { fireEvent.click(button); });
    expect(button).toHaveAttribute('aria-busy', 'true');
    expect(dispatch).not.toHaveBeenCalled();

    await act(async () => {
      setPluginActions('p', 'P', 'message-bulk-actions', [{ id: 'make', label: 'Make tasks' }]);
      settleRememberedActions('p');
    });
    expect(dispatch).toHaveBeenCalledWith('p', 'message-bulk-actions', 'make', { emailIds: ['e1'] });
    expect(screen.getByRole('button', { name: 'Make tasks' })).not.toHaveAttribute('aria-busy');
  });
});
