import React from 'react';
import { act, fireEvent, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// What the navigation rail draws: the column beside the mail with its apps,
// plugin pages, More and its footer, and the phone's tab bar. The markup of
// each state, so a rework of how the rail is built can't change what is on
// screen.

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
const pages = await import('@/lib/plugin-sandbox/pages');
const { useUpdateStore } = await import('@/stores/update-store');
const { useSettingsStore } = await import('@/stores/settings-store');
const { useSidebarAppFramesStore } = await import('@/stores/sidebar-app-frames-store');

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
  useSidebarAppFramesStore.setState({ frames: [], shown: null, badges: {} });
  document.documentElement.dir = '';
});

const more = () => document.querySelector<HTMLElement>('[data-rail-more]');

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
