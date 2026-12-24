import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// The entries that do not fit the rail's height go into More at the end of
// its upper part (#1932): listed in its menu, a dot while one of them shows a
// count. The open page's entry stays on the rail.

const push = vi.fn();
let pathname = '/';
vi.mock('next-intl', () => ({
  useTranslations: () => (key: string, params?: Record<string, unknown>) =>
    key === 'name_count' && params ? `${params.name}, ${params.count}` : key,
  useLocale: () => 'en',
}));
vi.mock('../account-switcher', () => ({ AccountSwitcher: () => null }));
vi.mock('@/components/plugins/plugin-slot', () => ({ PluginSlot: () => null }));
vi.mock('@/components/keyboard-shortcuts-modal', () => ({ KeyboardShortcutsModal: () => null }));
vi.mock('@/components/search/search-box', () => ({ SearchBox: () => null }));
vi.mock('@/hooks/use-config', () => ({ useConfig: () => ({ appName: 'Mail' }) }));
vi.mock('@/hooks/use-stalwart-admin', () => ({ useStalwartAdmin: () => false }));
vi.mock('@/i18n/navigation', () => ({
  useRouter: () => ({ push, back: vi.fn(), replace: vi.fn() }),
  usePathname: () => pathname,
  Link: ({ children, href, ...rest }: { children: React.ReactNode; href: string }) => <a href={href} {...rest}>{children}</a>,
}));

const { NavigationRail } = await import('../navigation-rail');
const { railFit } = await import('@/hooks/use-rail-overflow');
const pages = await import('@/lib/plugin-sandbox/pages');
const { useUpdateStore } = await import('@/stores/update-store');
const { useSettingsStore } = await import('@/stores/settings-store');
const { useSidebarAppFramesStore } = await import('@/stores/sidebar-app-frames-store');
const { anchorPosition } = await import('@/hooks/use-context-menu');
const { placeMenu } = await import('@/lib/menu-placement');

describe('railFit', () => {
  it('keeps every entry while they fit', () => {
    expect(railFit([40, 40, 40], 120, 0, 40)).toBeNull();
    expect(railFit([40, 40, 40], 128, 4, 40)).toBeNull();
  });

  it('keeps as many as fit beside More', () => {
    expect(railFit([40, 40, 40, 40], 120, 0, 40)).toBe(2);
    expect(railFit([40, 40, 40, 40], 127, 4, 40)).toBe(1);
    expect(railFit([40, 40], 30, 0, 40)).toBe(0);
  });
});

// Layout jsdom does not do: each entry `entryHeight` tall, the rail's upper part `room`.
// Compose heads the rail and takes one entry's height of it.
let room = 1000;
let entryHeight = 40;
beforeEach(() => {
  vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (this: HTMLElement) {
    return this.matches('[data-rail-entry], [data-rail-more], [data-rail-fixed]') ? entryHeight : 0;
  });
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockImplementation(function (this: HTMLElement) {
    return this.getAttribute('role') === 'navigation' ? room : 0;
  });
  push.mockClear();
  pathname = '/';
  room = 1000;
  entryHeight = 40;
  useUpdateStore.setState({ startPolling: vi.fn() } as never);
  useSettingsStore.setState({ unreadCountStyle: 'count' });
  // Mail, then six pages: seven entries of 40px.
  act(() => pages.setPluginPages('crm', 'CRM', [
    { id: 'addressbook', title: 'Address book' },
    { id: 'opportunities', title: 'Opportunities' },
    { id: 'tradeshows', title: 'Trade shows' },
    { id: 'calls', title: 'Calls', icon: 'phone' },
    { id: 'presence', title: 'Team' },
    { id: 'jira', title: 'Jira' },
  ]));
});
afterEach(() => {
  pages.resetPages();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  useSettingsStore.setState({ sidebarApps: [], showAccessibilityButton: false } as never);
  useSidebarAppFramesStore.setState({ frames: [], shown: [], badges: {} });
  document.documentElement.dir = '';
});

const more = () => document.querySelector<HTMLElement>('[data-rail-more]');
const onRail = (id: string) => document.querySelector(`[data-plugin-page-link="crm/${id}"]`) !== null;
const openMore = () => fireEvent.click(more()!);

describe.each([
  ['collapsed rail', { collapsed: true }],
  ['expanded rail', { collapsed: false }],
] as const)('%s', (_name, props) => {
  it('shows every entry and no More while they fit', () => {
    render(<NavigationRail {...props} />);
    expect(more()).toBeNull();
    expect(onRail('jira')).toBe(true);
  });

  it('puts the last entries into More when they do not fit', () => {
    room = 240; // Mail and three pages, then More
    render(<NavigationRail {...props} />);
    expect(more()).not.toBeNull();
    expect(onRail('tradeshows')).toBe(true);
    expect(onRail('calls')).toBe(false);

    openMore();
    const items = screen.getAllByRole('menuitem').map((item) => item.textContent);
    expect(items).toEqual(['Calls', 'Team', 'Jira']);
  });

  it('marks More while an entry in it has a count, and lists the count', () => {
    room = 240;
    render(<NavigationRail {...props} />);
    expect(screen.queryByTestId('rail-more-dot')).toBeNull();
    expect(more()!.getAttribute('aria-label')).toBe('more_apps');

    act(() => pages.setPluginPageBadge('crm', 'calls', 2));
    expect(screen.getByTestId('rail-more-dot')).not.toBeNull();
    expect(more()!.getAttribute('aria-label')).toBe('more_apps_marked');
    openMore();
    expect(screen.getByRole('menuitem', { name: /Calls/ }).textContent).toBe('Calls2');
  });

  it('shows no dot when counts are hidden', () => {
    room = 240;
    useSettingsStore.setState({ unreadCountStyle: 'hidden' });
    render(<NavigationRail {...props} />);
    act(() => pages.setPluginPageBadge('crm', 'calls', 2));
    expect(screen.queryByTestId('rail-more-dot')).toBeNull();
  });

  it('keeps the open page on the rail, in place of the last one that fit', () => {
    room = 240;
    pathname = '/apps/crm/calls';
    const { container } = render(<NavigationRail {...props} />);
    expect(container.querySelector('[data-rail-entry][href="/apps/crm/calls"], [data-rail-entry] a[href="/apps/crm/calls"], a[href="/apps/crm/calls"]')).toHaveAttribute('aria-current', 'page');
    expect(more()!.className).not.toContain('bg-primary/10');
    openMore();
    expect(screen.queryByRole('menuitem', { name: 'Calls' })).toBeNull();
    expect(screen.getByRole('menuitem', { name: 'Jira' }).getAttribute('aria-current')).toBeNull();
  });

  it('goes to an entry chosen in More', () => {
    room = 240;
    render(<NavigationRail {...props} />);
    openMore();
    fireEvent.click(screen.getByRole('menuitem', { name: 'Jira' }));
    expect(push).toHaveBeenCalledWith('/apps/crm/jira');
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('brings the entries back when the rail grows', () => {
    room = 240;
    const { rerender } = render(<NavigationRail {...props} />);
    expect(onRail('jira')).toBe(false);
    room = 1000;
    rerender(<NavigationRail {...props} collapsed={!props.collapsed} />);
    rerender(<NavigationRail {...props} />);
    expect(more()).toBeNull();
    expect(onRail('jira')).toBe(true);
  });
});

describe('phone tab bar', () => {
  it('has no More', () => {
    room = 240;
    render(<NavigationRail orientation="horizontal" />);
    expect(more()).toBeNull();
    expect(onRail('jira')).toBe(true);
  });
});

describe('More on the collapsed rail', () => {
  it('closes its menu when the rail grows and More goes', () => {
    room = 240;
    const { rerender } = render(<NavigationRail collapsed />);
    openMore();
    expect(screen.getByRole('menu')).toBeInTheDocument();
    room = 1000;
    rerender(<NavigationRail collapsed={false} />);
    expect(more()).toBeNull();
    expect(screen.queryByRole('menu')).toBeNull();
    room = 240;
    rerender(<NavigationRail collapsed />);
    expect(more()).not.toBeNull();
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('measures again when the entries grow and the rail does not (density, text size)', () => {
    let observe: ResizeObserverCallback = () => {};
    vi.stubGlobal('ResizeObserver', class {
      constructor(callback: ResizeObserverCallback) { observe = callback; }
      observe() {}
      unobserve() {}
      disconnect() {}
    });
    room = 320; // Mail and six pages, 40px each: they fit
    render(<NavigationRail collapsed />);
    expect(more()).toBeNull();
    entryHeight = 50;
    const entry = document.querySelector('[data-rail-entry="app:mail"]')!;
    act(() => observe([{ target: entry } as ResizeObserverEntry], {} as ResizeObserver));
    expect(more()).not.toBeNull();
    expect(onRail('tradeshows')).toBe(true);
    expect(onRail('calls')).toBe(false);
  });

  it('is not there on a short window, where the whole rail scrolls', () => {
    room = 240;
    vi.spyOn(window, 'matchMedia').mockImplementation((query: string) => ({
      matches: query === '(max-height: 32rem)', media: query, onchange: null,
      addListener: () => {}, removeListener: () => {}, addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
    }) as MediaQueryList);
    render(<NavigationRail collapsed />);
    expect(more()).toBeNull();
    expect(onRail('jira')).toBe(true);
  });

  it('takes a built-in app the host navigates to, or lets it navigate', () => {
    act(() => pages.resetPages());
    room = 30; // not even Mail fits beside More (the Pro rail has no Compose)
    const onNavigate = vi.fn(() => true);
    const { rerender } = render(<NavigationRail collapsed onNavigate={onNavigate} />);
    openMore();
    fireEvent.click(screen.getByRole('menuitem', { name: 'mail' }));
    expect(onNavigate).toHaveBeenCalledWith('mail');
    expect(push).not.toHaveBeenCalled();

    onNavigate.mockReturnValue(false as never);
    rerender(<NavigationRail collapsed onNavigate={onNavigate} />);
    openMore();
    fireEvent.click(screen.getByRole('menuitem', { name: 'mail' }));
    expect(push).toHaveBeenCalledWith('/');
  });
});

describe('sidebar apps in More', () => {
  const chat = { id: 'chat', name: 'Chat', url: 'https://chat.example.com/', icon: 'Globe', openMode: 'inline' as const, showOnMobile: false };
  const wiki = { id: 'wiki', name: 'Wiki', url: 'https://wiki.example.com/', icon: 'Globe', openMode: 'tab' as const, showOnMobile: false };
  beforeEach(() => {
    act(() => pages.resetPages());
    useSettingsStore.setState({ sidebarApps: [chat, wiki] });
    useSidebarAppFramesStore.setState({ frames: [{ id: chat.id, url: chat.url, name: chat.name }], shown: [], badges: {} });
    room = 160; // Mail and the separator, then More: the separator is not left last
  });

  it('leaves no separator before More and lists the apps', () => {
    render(<NavigationRail collapsed />);
    expect(document.querySelector('[data-rail-entry="separator"]')).toBeNull();
    expect(document.querySelector('[data-rail-entry="app:mail"]')).not.toBeNull();
    openMore();
    expect(screen.getAllByRole('menuitem').map((item) => item.textContent)).toEqual(['Chat', 'Wiki']);
  });

  it('opens an inline app, closes the open one, and opens a tab app in a tab', () => {
    const onInlineApp = vi.fn();
    const onCloseInlineApp = vi.fn();
    const open = vi.spyOn(window, 'open').mockImplementation(() => null);
    const { rerender } = render(<NavigationRail collapsed onInlineApp={onInlineApp} onCloseInlineApp={onCloseInlineApp} />);
    openMore();
    fireEvent.click(screen.getByRole('menuitem', { name: 'Chat' }));
    expect(onInlineApp).toHaveBeenCalledWith('chat', chat.url, 'Chat');

    rerender(<NavigationRail collapsed onInlineApp={onInlineApp} onCloseInlineApp={onCloseInlineApp} activeAppId="chat" />);
    expect(more()!.getAttribute('aria-current')).toBe('page');
    openMore();
    fireEvent.click(screen.getByRole('menuitem', { name: 'Chat' }));
    expect(onCloseInlineApp).toHaveBeenCalled();

    openMore();
    fireEvent.click(screen.getByRole('menuitem', { name: 'Wiki' }));
    expect(open).toHaveBeenCalledWith(wiki.url, '_blank', 'noopener,noreferrer');
  });

  it('shows a dot for an app\'s count, not for a state such as signed out', () => {
    render(<NavigationRail collapsed />);
    act(() => useSidebarAppFramesStore.getState().setBadge(chat.id, { count: 0, state: 'signed-out' }));
    expect(screen.queryByTestId('rail-more-dot')).toBeNull();
    openMore();
    expect(screen.getByRole('menuitem', { name: /Chat/ }).textContent).toBe('Chat!');

    act(() => useSidebarAppFramesStore.getState().setBadge(chat.id, { count: 4, mentions: 2 }));
    expect(screen.getByTestId('rail-more-dot')).not.toBeNull();
  });
});

describe('a menu opened beside an element', () => {
  const button = (left: number) => {
    const el = document.createElement('button');
    el.getBoundingClientRect = () => ({ left, right: left + 40, top: 300, bottom: 340, width: 40, height: 40, x: left, y: 300, toJSON: () => ({}) });
    return el;
  };
  const place = (left: number, height: number, viewportHeight: number, rtl = false) => {
    const { x, y, anchor } = anchorPosition(button(left), 'beside');
    return placeMenu({ point: { x, y }, anchor, size: { width: 200, height }, viewport: { width: 1000, height: viewportHeight }, rtl });
  };

  it('goes down from its top, a gap beside it', () => {
    expect(place(8, 100, 800)).toMatchObject({ x: 56, y: 304 });
  });

  it('goes up from its bottom when there is no room below', () => {
    expect(place(8, 100, 380)).toMatchObject({ x: 56, y: 236 });
  });

  it('goes to its left in RTL', () => {
    document.documentElement.dir = 'rtl';
    // The rail at the right edge: the menu ends a gap before the button.
    expect(place(952, 100, 800, true)).toMatchObject({ x: 744, y: 304 });
  });
});

// The markup of each state of the rail and the phone's tab bar, so a rework of
// how the rail is built can't change what is on screen.
const states: Array<[string, Record<string, unknown>, () => void]> = [
  ['the collapsed rail', { collapsed: true }, () => {}],
  ['the expanded rail', { collapsed: false }, () => {}],
  ['the collapsed rail with More open', { collapsed: true }, () => { room = 240; }],
  ['the rail with storage and a count', { collapsed: true, quota: { used: 600, total: 1000 } }, () => {
    useSettingsStore.setState({ showAccessibilityButton: true } as never);
  }],
  ['the rail in a settings page', { collapsed: true }, () => { pathname = '/settings/general'; }],
  ['the phone tab bar', { orientation: 'horizontal' }, () => {}],
  ['the phone tab bar in the calendar', { orientation: 'horizontal' }, () => { pathname = '/calendar'; }],
];

describe("the navigation rail's markup", () => {
  it.each(states)('%s', (_name, props, setUp) => {
    setUp();
    const { container } = render(<NavigationRail {...props} />);
    act(() => pages.setPluginPageBadge('crm', 'calls', 2));
    if (more()) fireEvent.click(more()!);
    expect(container.innerHTML).toMatchSnapshot();
    expect(Array.from(document.querySelectorAll('[role="menu"]')).map((menu) => menu.outerHTML)).toMatchSnapshot();
  });
});

describe('the right-click menu of an entry', () => {
  const labels = () => screen.getAllByRole('menuitem').map((item) => item.textContent);

  it('Mail: open it, another browser tab, a new message', () => {
    pathname = '/calendar';
    render(<NavigationRail collapsed />);
    fireEvent.contextMenu(document.querySelector('[data-rail-entry="app:mail"]')!, { clientX: 5, clientY: 5 });
    expect(labels()).toEqual(['files.open', 'pro_tabs.open_in_tab', 'email_composer.new_message']);
    fireEvent.click(screen.getByTestId('rail-open'));
    expect(push).toHaveBeenCalledWith('/');
  });

  it('a plugin\'s page opens in another browser tab', () => {
    const open = vi.spyOn(window, 'open').mockReturnValue(null);
    render(<NavigationRail collapsed />);
    fireEvent.contextMenu(document.querySelector('[data-plugin-page-link="crm/calls"]')!, { clientX: 5, clientY: 5 });
    fireEvent.click(screen.getByTestId('rail-open-tab'));
    expect(open.mock.calls[0][0]).toContain('calls');
  });
});
