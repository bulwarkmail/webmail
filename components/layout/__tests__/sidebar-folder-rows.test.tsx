import { fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BUILTIN_THEMES } from '@/lib/builtin-themes';
import type { Mailbox } from '@/lib/jmap/types';

// The rows of the folder list: their icons, a cut name's title, their counters,
// their depth, and what a click anywhere on a row does.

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
const { useAuthStore } = await import('@/stores/auth-store');
const { useUIStore } = await import('@/stores/ui-store');
const { useAccountStore } = await import('@/stores/account-store');

// #1235: the folder icon follows the JMAP role, not the name. A user folder
// called "Spamhaus" used to get the spam icon because its name contains "spam".
describe('folder icons', () => {
  function mailbox(id: string, name: string, role: string | null = null): Mailbox {
    return {
      id, name, role, parentId: null, totalEmails: 0, unreadEmails: 0, myRights: { mayAddItems: true },
    } as unknown as Mailbox;
  }

  function iconOf(id: string): string {
    const row = document.querySelector(`[data-mailbox-id="${id}"]`);
    return row?.querySelector('svg')?.getAttribute('class') ?? '';
  }

  describe('Sidebar folder icons (#1235)', () => {
    beforeEach(() => {
      useSettingsStore.setState({ hideAccountSwitcher: true } as never);
    });

    it('gives user folders that merely contain a system name the plain folder icon', () => {
      render(
        <Sidebar
          mailboxes={[
            mailbox('inbox', 'Inbox', 'inbox'),
            mailbox('spamhaus', 'Spamhaus'),
            mailbox('consent', 'Consent forms'),
          ]}
          selectedMailbox="inbox"
        />,
      );

      expect(iconOf('spamhaus')).toContain('tabler-icon-folder');
      expect(iconOf('spamhaus')).not.toContain('tabler-icon-shield-exclamation');
      expect(iconOf('consent')).toContain('tabler-icon-folder');
    });

    it('gives the junk folder the spam icon by its role, whatever it is called', () => {
      render(
        <Sidebar
          mailboxes={[mailbox('inbox', 'Inbox', 'inbox'), mailbox('junk', 'Unerwünscht', 'junk')]}
          selectedMailbox="inbox"
        />,
      );

      expect(iconOf('junk')).toContain('tabler-icon-shield-exclamation');
    });
  });
});

// R11: text cut with an ellipsis gets a title with the full text. A folder
// name the sidebar had no shorter form for was cut by CSS with no title
// ("Gemeinsamer Postein…").
describe('folder names cut with an ellipsis', () => {
  const box = (id: string, name: string) => ({
    id, name, role: null, parentId: null, totalEmails: 0, unreadEmails: 0, myRights: {},
  }) as unknown as Mailbox;
  const mailboxes: Mailbox[] = [box('a', 'A very long folder name that does not fit'), box('b', 'Short')];

  function label(name: string): HTMLElement {
    return screen.getByText(name);
  }
  function setWidths(el: HTMLElement, scroll: number, client: number) {
    Object.defineProperty(el, 'scrollWidth', { configurable: true, value: scroll });
    Object.defineProperty(el, 'clientWidth', { configurable: true, value: client });
  }

  describe('cut folder names', () => {
    beforeEach(() => {
      useAuthStore.setState({ activeAccountId: 'login-a', client: { getAccountId: () => 'me', getCapabilities: () => ({}) } } as never);
      useSettingsStore.setState({ hideAccountSwitcher: true } as never);
    });
    afterEach(() => vi.restoreAllMocks());

    it('show the full name as a title when the ellipsis cuts them', () => {
      render(<Sidebar mailboxes={mailboxes} selectedMailbox="b" />);
      const long = label('A very long folder name that does not fit');
      setWidths(long, 300, 120);
      fireEvent.pointerEnter(long);
      expect(long.title).toBe('A very long folder name that does not fit');
    });

    it('get no title when they fit', () => {
      render(<Sidebar mailboxes={mailboxes} selectedMailbox="b" />);
      const short = label('Short');
      setWidths(short, 40, 120);
      fireEvent.pointerEnter(short);
      expect(short.title).toBe('');
    });
  });
});

// #982: the per-folder counter setting overrides the global total count.
describe('folder counters', () => {
  const box = (id: string, name: string, role: string | null, extra: Partial<Mailbox> = {}) => ({
    id, name, role, parentId: null, totalEmails: 0, unreadEmails: 0, myRights: { mayAddItems: true }, ...extra,
  }) as unknown as Mailbox;

  const mailboxes: Mailbox[] = [
    box('inbox', 'Inbox', 'inbox', { totalEmails: 120, unreadEmails: 4 }),
    box('drafts', 'Drafts', 'drafts', { totalEmails: 7 }),
    box('news', 'News', null, { totalEmails: 30, unreadEmails: 2 }),
  ];

  const counts = (mailboxId: string) => {
    const row = screen.getAllByTestId('folder-row').find((el) => el.getAttribute('data-mailbox-id') === mailboxId)!;
    const el = row.querySelector('[data-testid="folder-counts"]');
    return el ? { unread: el.getAttribute('data-unread'), total: el.getAttribute('data-total') } : null;
  };

  describe('Sidebar folder counter modes (#982)', () => {
    beforeEach(() => {
      useAuthStore.setState({ activeAccountId: 'login-a', client: { getAccountId: () => 'me', getCapabilities: () => ({}) } } as never);
      useSettingsStore.setState({
        hideAccountSwitcher: true,
        interfaceLayout: 'default',
        showFolderTotalCount: false,
        folderCountModes: {},
      } as never);
    });

    it('keeps the Drafts counter while total counts are off elsewhere', () => {
      useSettingsStore.setState({ folderCountModes: { drafts: 'all' } } as never);
      render(<Sidebar mailboxes={mailboxes} selectedMailbox="inbox" />);

      expect(counts('drafts')).toEqual({ unread: '0', total: '7' });
      expect(counts('inbox')).toEqual({ unread: '4', total: '0' });
    });

    it('hides one folder counter and limits another to unread with total counts on', () => {
      useSettingsStore.setState({ showFolderTotalCount: true, folderCountModes: { news: 'none', inbox: 'unread' } } as never);
      render(<Sidebar mailboxes={mailboxes} selectedMailbox="inbox" />);

      expect(counts('news')).toBeNull();
      expect(counts('inbox')).toEqual({ unread: '4', total: '0' });
      expect(counts('drafts')).toEqual({ unread: '0', total: '7' });
    });
  });
});

// A folder row says how deep it sits in its tree (data-depth, 0 at the top).
// The indent is an inline padding computed from the depth, which a theme's
// stylesheet cannot read; with the attribute a theme can indent, or draw a
// tree line, per level.
describe('folder row depth', () => {
  const box = (id: string, name: string, parentId: string | null = null, role: string | null = null) => ({
    id, name, role, parentId, totalEmails: 0, unreadEmails: 0, sortOrder: 0, myRights: {},
  }) as unknown as Mailbox;
  const mailboxes: Mailbox[] = [
    box('inbox', 'Inbox', null, 'inbox'),
    box('p', 'Projects'),
    box('a', 'Alpha', 'p'),
    box('d', 'Drawings', 'a'),
  ];

  const row = (name: string) => document.querySelector<HTMLElement>(`[data-folder-name="${name}"]`)!;
  const open = (name: string) => fireEvent.click(within(row(name)).getByTestId('folder-expand-toggle'));

  describe('folder rows carry their depth', () => {
    beforeEach(() => {
      localStorage.clear();
      useUIStore.setState({ sidebarCollapsed: false } as never);
      useAccountStore.setState({ accounts: [] } as never);
      useAuthStore.setState({ activeAccountId: 'login-a', client: { getAccountId: () => 'me', getCapabilities: () => ({}) } } as never);
      useSettingsStore.setState({ hideAccountSwitcher: true, enableUnifiedMailbox: false } as never);
    });
    afterEach(() => vi.restoreAllMocks());

    it('0 at the top of a tree, one more per level below', () => {
      render(<Sidebar mailboxes={mailboxes} selectedMailbox="inbox" />);
      expect(row('Inbox')).toHaveAttribute('data-depth', '0');
      expect(row('Projects')).toHaveAttribute('data-depth', '0');

      if (!document.querySelector('[data-folder-name="Alpha"]')) open('Projects');
      expect(row('Alpha')).toHaveAttribute('data-depth', '1');

      if (!document.querySelector('[data-folder-name="Drawings"]')) open('Alpha');
      expect(row('Drawings')).toHaveAttribute('data-depth', '2');
      // The attribute follows the indent Bulwark draws: 4px inside the
      // redesigned row's own inset, then 12px per level.
      expect(row('Drawings').firstElementChild).toHaveStyle({ paddingInlineStart: '28px' });
    });
  });
});

// A folder row opens its folder wherever it is clicked, not only on the
// button inside it. Mountain View draws a 32px pill around a ~20px button,
// and clicks on the pill's padding, the chevron slot or the count did
// nothing (#1501). The row's own controls keep their click.
describe('folder row click area', () => {
  const mailboxes = [
    { id: 'inbox', name: 'Inbox', role: 'inbox', parentId: null, totalEmails: 9, unreadEmails: 4, sortOrder: 0, myRights: { mayAddItems: true } },
    { id: 'receipts', name: 'Receipts', role: null, parentId: null, totalEmails: 5, unreadEmails: 3, sortOrder: 1, myRights: { mayAddItems: true } },
    { id: 'shops', name: 'Shops', role: null, parentId: 'receipts', totalEmails: 0, unreadEmails: 0, sortOrder: 0, myRights: { mayAddItems: true } },
  ] as unknown as Mailbox[];

  const row = (id: string) => document.querySelector<HTMLElement>(`[data-testid="folder-row"][data-mailbox-id="${id}"]`)!;

  describe.each([
    ['Mountain View', 'mountain-view', true],
    ['the default layout', 'default', false],
  ] as const)('folder row click area in %s', (_name, interfaceLayout, mvShell) => {
    beforeEach(() => {
      useUIStore.setState({ sidebarCollapsed: false } as never);
      useSettingsStore.setState({ interfaceLayout, hideAccountSwitcher: true, enableUnifiedMailbox: false } as never);
    });

    it('opens the folder from a click on the row outside its button', () => {
      const onMailboxSelect = vi.fn();
      render(<Sidebar mailboxes={mailboxes} selectedMailbox="inbox" onMailboxSelect={onMailboxSelect} mvShell={mvShell} />);
      fireEvent.click(row('receipts'));
      expect(onMailboxSelect).toHaveBeenCalledWith('receipts');
    });

    it('opens the folder from a click on its count', () => {
      const onMailboxSelect = vi.fn();
      render(<Sidebar mailboxes={mailboxes} selectedMailbox="inbox" onMailboxSelect={onMailboxSelect} mvShell={mvShell} />);
      fireEvent.click(row('receipts').querySelector('[data-testid="folder-counts"]')!);
      expect(onMailboxSelect).toHaveBeenCalledWith('receipts');
    });

    it('shows the pointer over the whole row', () => {
      render(<Sidebar mailboxes={mailboxes} selectedMailbox="inbox" onMailboxSelect={() => {}} mvShell={mvShell} />);
      expect(row('receipts').className).toContain('cursor-pointer');
    });

    it('only expands or collapses the folder from its chevron', () => {
      const onMailboxSelect = vi.fn();
      render(<Sidebar mailboxes={mailboxes} selectedMailbox="inbox" onMailboxSelect={onMailboxSelect} mvShell={mvShell} />);
      const shownBefore = row('shops') !== null;
      fireEvent.click(row('receipts').querySelector('[data-testid="folder-expand-toggle"]')!);
      expect(row('shops') !== null).toBe(!shownBefore);
      expect(onMailboxSelect).not.toHaveBeenCalled();
    });
  });

  // Usability test 2026-11-04, mail-8: the count was a button of its own that
  // turned on an Unread filter and an "Inbox" search scope, both of which stayed
  // and broke later searches. It is part of the row now and opens the folder.
  describe('folder row click area on the unread count', () => {
    it('opens the folder from the unread count', () => {
      useSettingsStore.setState({ interfaceLayout: 'default', hideAccountSwitcher: true, enableUnifiedMailbox: false } as never);
      const onMailboxSelect = vi.fn();
      render(<Sidebar mailboxes={mailboxes} selectedMailbox="inbox" onMailboxSelect={onMailboxSelect} />);
      const counts = row('receipts').querySelector('[data-testid="folder-counts"]')!;
      expect(counts.querySelector('button')).toBeNull();
      fireEvent.click(counts.firstElementChild!);
      expect(onMailboxSelect).toHaveBeenCalledWith('receipts');
    });
  });
});

// The skins of built-in themes hang on attributes of the folder list; layout
// classes they used to name were renamed under them.
describe('the folder list under a theme with a skin', () => {
  afterEach(() => {
    document.getElementById('skin')?.remove();
    document.body.removeAttribute('data-theme-skin');
  });

  function skinned(id: string) {
    const style = document.createElement('style');
    style.id = 'skin';
    style.textContent = BUILTIN_THEMES.find((theme) => theme.id === id)!.skin!;
    document.head.append(style);
    document.body.setAttribute('data-theme-skin', id);
    const inbox = { id: 'inbox', name: 'Inbox', role: 'inbox', parentId: null, totalEmails: 9, unreadEmails: 4, myRights: {} } as unknown as Mailbox;
    const { container } = render(<Sidebar mailboxes={[inbox]} selectedMailbox="inbox" />);
    return container;
  }

  it('has the unread count in a pill in Roundcube Elastic', () => {
    const container = skinned('builtin-roundcube-elastic');
    expect(getComputedStyle(container.querySelector('[data-testid="folder-counts"]')!).backgroundColor).toBe('rgb(228, 232, 234)');
  });

  it('is frosted in Aurora Glass', () => {
    const container = skinned('builtin-aurora-glass');
    expect(getComputedStyle(container.querySelector('.bg-secondary')!).backgroundColor).toBe('rgba(255, 255, 255, 0.55)');
  });
});
