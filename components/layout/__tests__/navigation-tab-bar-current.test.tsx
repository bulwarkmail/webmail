import React from 'react';
import { act, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// The phone tab bar scrolls when its entries do not fit, and brings the
// current entry into view. On a plugin page opened from a link or a reload,
// the plugin pages (and the apps the session offers) arrive after the bar is
// drawn, and the entries get their width once the bar is measured: the
// current entry is brought into view again then, not only when the address
// changes, so the current plugin page's entry is not left half off the end
// of the bar.

vi.mock('../account-switcher', () => ({ AccountSwitcher: () => null }));
vi.mock('@/components/plugins/plugin-slot', () => ({ PluginSlot: () => null }));
vi.mock('@/components/keyboard-shortcuts-modal', () => ({ KeyboardShortcutsModal: () => null }));
vi.mock('@/components/search/search-box', () => ({ SearchBox: () => null }));
vi.mock('@/hooks/use-config', () => ({ useConfig: () => ({ appName: 'Mail' }) }));
vi.mock('@/hooks/use-stalwart-admin', () => ({ useStalwartAdmin: () => false }));
vi.mock('@/i18n/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), back: vi.fn(), replace: vi.fn() }),
  usePathname: () => '/apps/tasks/board',
  Link: ({ children, href, ...rest }: { children: React.ReactNode; href: string }) => <a href={href} {...rest}>{children}</a>,
}));

// A ResizeObserver the test drives: the bar's measured width.
const observers = vi.hoisted(() => [] as Array<() => void>);
class FakeResizeObserver {
  constructor(private cb: () => void) {}
  observe() { observers.push(this.cb); }
  unobserve() {}
  disconnect() { const i = observers.indexOf(this.cb); if (i >= 0) observers.splice(i, 1); }
}

const { NavigationRail } = await import('../navigation-rail');
const pages = await import('@/lib/plugin-sandbox/pages');
const { useUpdateStore } = await import('@/stores/update-store');
const { useAuthStore } = await import('@/stores/auth-store');

const scrollIntoView = vi.fn();
let original: typeof Element.prototype.scrollIntoView;
let originalRO: typeof globalThis.ResizeObserver;

beforeEach(() => {
  useUpdateStore.setState({ startPolling: vi.fn() } as never);
  useAuthStore.setState({ client: null } as never);
  original = Element.prototype.scrollIntoView;
  Element.prototype.scrollIntoView = scrollIntoView;
  originalRO = globalThis.ResizeObserver;
  globalThis.ResizeObserver = FakeResizeObserver as never;
  scrollIntoView.mockClear();
  observers.length = 0;
});
afterEach(() => {
  Element.prototype.scrollIntoView = original;
  globalThis.ResizeObserver = originalRO;
  pages.resetPages();
  useAuthStore.setState({ client: null } as never);
});

const others = () => act(() => {
  pages.setPluginPages('docs', 'Docs', [{ id: 'files', title: 'Docs' }]);
});
const tasks = () => act(() => {
  pages.setPluginPages('tasks', 'Tasks', [{ id: 'board', title: 'Tasks' }]);
});
const current = (container: HTMLElement) => container.querySelector('[data-mobile-navigation-scroll] [aria-current="page"]');
const scrolledTo = () => scrollIntoView.mock.instances;

describe('the phone tab bar brings the current plugin page into view', () => {
  it('when the page\'s entry arrives after the bar is drawn', () => {
    const { container } = render(<NavigationRail orientation="horizontal" />);
    expect(current(container)).toBeNull();
    others();
    tasks();
    const entry = current(container);
    expect(entry).toHaveAttribute('data-plugin-page-link', 'tasks/board');
    expect(scrolledTo()).toContain(entry);
    expect(scrollIntoView).toHaveBeenLastCalledWith({ block: 'nearest', inline: 'nearest' });
  });

  it('when an app arrives before it and moves it along', () => {
    tasks();
    const { container } = render(<NavigationRail orientation="horizontal" />);
    const before = scrollIntoView.mock.calls.length;
    // The session arrives and offers calendars.
    act(() => useAuthStore.setState({
      client: { supportsCalendars: () => true, supportsFiles: () => false, supportsContacts: () => false },
    } as never));
    expect(container.querySelector('a[href="/calendar"]')).not.toBeNull();
    expect(scrollIntoView.mock.calls.length).toBeGreaterThan(before);
    expect(scrolledTo().at(-1)).toBe(current(container));
  });

  it('when the bar is measured and the entries get their width', () => {
    others();
    tasks();
    const { container } = render(<NavigationRail orientation="horizontal" />);
    const bar = container.querySelector<HTMLElement>('[data-mobile-navigation]')!;
    Object.defineProperty(bar, 'clientWidth', { configurable: true, value: 390 });
    const before = scrollIntoView.mock.calls.length;
    act(() => { for (const cb of observers) cb(); });
    expect(scrollIntoView.mock.calls.length).toBeGreaterThan(before);
    expect(scrolledTo().at(-1)).toBe(current(container));
  });

  it('not when only a page\'s badge changes, so a bar the user scrolled stays put', () => {
    others();
    tasks();
    render(<NavigationRail orientation="horizontal" />);
    const before = scrollIntoView.mock.calls.length;
    act(() => pages.setPluginPageBadge('docs', 'files', 3));
    expect(scrollIntoView.mock.calls.length).toBe(before);
  });
});
