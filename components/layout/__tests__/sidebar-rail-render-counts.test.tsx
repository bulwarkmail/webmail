import React, { Profiler, useState } from 'react';
import { act, fireEvent, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Mailbox } from '@/lib/jmap/types';
import { renderCounter } from './helpers/render-counter';

// What the folder sidebar with two logins and the navigation rail cost in
// commits and component renders, counted as CI's performance guard counts
// them: mounting, a folder switch inside the second login's group, and a
// click on another section of the rail, on a computer and on a phone. The
// limits are what they cost when the test was written: reworking how they
// are built must not draw more.

let pathname = '/';
vi.mock('@/components/plugins/plugin-slot', () => ({ PluginSlot: () => null }));
vi.mock('@/components/tour/tour-provider', () => ({
  useTour: () => ({ startTour: vi.fn(), resetTourCompletion: vi.fn(), activeTour: null, endTour: vi.fn(), registerStep: vi.fn() }),
}));
vi.mock('@/contexts/drag-drop-context', () => ({ useDragDropContext: () => ({ isDragging: false }) }));
vi.mock('@/hooks/use-mailbox-drop', () => ({
  useMailboxDrop: () => ({ dropHandlers: {}, isValidDropTarget: false, isInvalidDropTarget: false }),
}));
vi.mock('@/hooks/use-tag-drop', () => ({ useTagDrop: () => ({ dropHandlers: {}, isValidDropTarget: false }) }));
vi.mock('../account-switcher', () => ({ AccountSwitcher: () => null }));
vi.mock('@/components/keyboard-shortcuts-modal', () => ({ KeyboardShortcutsModal: () => null }));
vi.mock('@/components/search/search-box', () => ({ SearchBox: () => null }));
vi.mock('@/hooks/use-config', () => ({ useConfig: () => ({ appName: 'Mail' }) }));
vi.mock('@/hooks/use-stalwart-admin', () => ({ useStalwartAdmin: () => false }));
vi.mock('@/i18n/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), back: vi.fn(), replace: vi.fn(), prefetch: vi.fn() }),
  usePathname: () => pathname,
  Link: ({ children, href, ...rest }: { children: React.ReactNode; href: string }) => <a href={href} {...rest}>{children}</a>,
}));

const { Sidebar } = await import('../sidebar');
const { NavigationRail } = await import('../navigation-rail');
const { useSettingsStore } = await import('@/stores/settings-store');
const { useUIStore } = await import('@/stores/ui-store');
const { useAccountStore } = await import('@/stores/account-store');
const { useAuthStore } = await import('@/stores/auth-store');
const { useEmailStore } = await import('@/stores/email-store');
const { useUpdateStore } = await import('@/stores/update-store');

const own = (id: string, name: string, role: string | null, parentId: string | null = null) =>
  ({ id, name, role, parentId, totalEmails: 3, unreadEmails: 1, sortOrder: 0, myRights: { mayAddItems: true } }) as unknown as Mailbox;
const shared = (accountId: string, accountName: string, id: string, name: string, role: string | null) =>
  ({
    id: `${accountId}-${id}`, name, role, parentId: null, totalEmails: 2, unreadEmails: 1,
    sortOrder: 0, myRights: { mayAddItems: true }, accountId, accountName, isShared: true,
  }) as unknown as Mailbox;
const folders = (prefix: string) => [
  own(`${prefix}inbox`, 'Inbox', 'inbox'), own(`${prefix}drafts`, 'Drafts', 'drafts'), own(`${prefix}sent`, 'Sent', 'sent'),
  own(`${prefix}trash`, 'Trash', 'trash'), own(`${prefix}projects`, 'Projects', null), own(`${prefix}2026`, '2026', null, `${prefix}projects`),
  own(`${prefix}family`, 'Family', null),
];
const account = (id: string, slot: number) => ({
  id, label: `${id}@example.com`, email: `${id}@example.com`, username: `${id}@example.com`, cookieSlot: slot, isConnected: true,
});

beforeEach(() => {
  localStorage.clear();
  pathname = '/';
  useUIStore.setState({ sidebarCollapsed: false } as never);
  useAccountStore.setState({ accounts: [account('a', 0), account('b', 1)] } as never);
  useAuthStore.setState({ activeAccountId: 'a' } as never);
  useEmailStore.setState({ tagCounts: {} } as never);
  useUpdateStore.setState({ startPolling: vi.fn() } as never);
  useSettingsStore.setState({
    emailKeywords: [], enableUnifiedMailbox: false, hideAccountSwitcher: true, showSharedMailAccounts: true,
    hiddenSharedMailAccounts: {}, sharedMailAccountOrder: {}, compactSharedMailboxes: false, sidebarApps: [],
  } as never);
});
afterEach(() => {
  vi.restoreAllMocks();
});

function report(path: string, cost: { commits: number; renders: number; byName: Record<string, number> }) {
  console.info(`[render-counts] ${path}: ${cost.commits} commits, ${cost.renders} renders`, JSON.stringify(cost.byName));
}

// The limits: what each path drew when this test was written.
const LIMITS = {
  // One more on mount: the shared account's picture resolves its address in a component of its own.
  sidebarMount: { commits: 2, renders: 113 },
  sidebarSwitch: { commits: 2, renders: 221 },
  railMount: { commits: 1, renders: 1 },
  // One of them is the closed right-click menu.
  railClick: { commits: 1, renders: 14 },
  tabBarMount: { commits: 2, renders: 6 },
  tabBarClick: { commits: 1, renders: 5 },
};

describe('what the Pro sidebar with two logins draws', () => {
  it('mounting, then opening a folder in the second login\'s group', () => {
    const counter = renderCounter();
    let show!: () => void;
    function Host() {
      const [shown, setShown] = useState(false);
      const [selected, setSelected] = useState('inbox');
      const [viewing, setViewing] = useState<string | null>(null);
      show = () => setShown(true);
      if (!shown) return null;
      return (
        <Sidebar
          mailboxes={[...folders(''), shared('team', 'Team mailbox', 'inbox', 'Inbox', 'inbox')]}
          selectedMailbox={selected}
          multiAccountMode
          accountMailboxes={{ b: folders('b-') }}
          accountSharedMailboxes={{ b: [shared('desk', 'Help desk', 'inbox', 'Inbox', 'inbox')] }}
          viewingAccountId={viewing}
          showScheduledMailbox
          onAccountMailboxSelect={(accountId, mailboxId) => { setViewing(accountId); setSelected(mailboxId); }}
        />
      );
    }
    const view = render(<Profiler id="sidebar" onRender={counter.onRender}><Host /></Profiler>);
    counter.attach(view.container);

    const beforeMount = counter.snapshot();
    act(() => show());
    const mount = counter.since(beforeMount);
    report('sidebar mount', mount);

    const beforeSwitch = counter.snapshot();
    const row = view.container.querySelector('[data-mailbox-id="b-trash"] > button');
    expect(row).not.toBeNull();
    act(() => { fireEvent.click(row!); });
    const sw = counter.since(beforeSwitch);
    report('sidebar folder switch', sw);

    expect(mount.commits).toBeLessThanOrEqual(LIMITS.sidebarMount.commits);
    expect(mount.renders).toBeLessThanOrEqual(LIMITS.sidebarMount.renders);
    expect(sw.commits).toBeLessThanOrEqual(LIMITS.sidebarSwitch.commits);
    expect(sw.renders).toBeLessThanOrEqual(LIMITS.sidebarSwitch.renders);
  });
});

describe.each([
  ['the rail', 'vertical', 'railMount', 'railClick'],
  ['the phone tab bar', 'horizontal', 'tabBarMount', 'tabBarClick'],
] as const)('what %s draws', (name, orientation, mountKey, clickKey) => {
  it('mounting, then a click on another section', () => {
    const counter = renderCounter();
    let show!: () => void;
    function Host() {
      const [shown, setShown] = useState(false);
      const [active, setActive] = useState<string>('mail');
      show = () => setShown(true);
      if (!shown) return null;
      return (
        <NavigationRail
          orientation={orientation}
          collapsed
          activeItemId={active as never}
          onNavigate={(itemId) => { setActive(itemId); }}
          quota={{ used: 600, total: 1000 } as never}
        />
      );
    }
    const view = render(<Profiler id="rail" onRender={counter.onRender}><Host /></Profiler>);
    counter.attach(view.container);

    const beforeMount = counter.snapshot();
    act(() => show());
    const mount = counter.since(beforeMount);
    report(`${name} mount`, mount);

    const beforeClick = counter.snapshot();
    const settings = view.container.querySelector('a[href="/settings"]');
    expect(settings).not.toBeNull();
    act(() => { fireEvent.click(settings!); });
    const click = counter.since(beforeClick);
    report(`${name} click`, click);

    expect(mount.commits).toBeLessThanOrEqual(LIMITS[mountKey].commits);
    expect(mount.renders).toBeLessThanOrEqual(LIMITS[mountKey].renders);
    expect(click.commits).toBeLessThanOrEqual(LIMITS[clickKey].commits);
    expect(click.renders).toBeLessThanOrEqual(LIMITS[clickKey].renders);
  });
});
