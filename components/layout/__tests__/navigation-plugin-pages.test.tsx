import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Every plugin page gets an entry in the navigation, after the built-in apps:
// the rail (desktop), the bottom bar (phones) and Mountain View's app grid.

vi.mock('../account-switcher', () => ({ AccountSwitcher: () => null }));
vi.mock('@/components/plugins/plugin-slot', () => ({ PluginSlot: () => null }));
vi.mock('@/components/keyboard-shortcuts-modal', () => ({ KeyboardShortcutsModal: () => null }));
vi.mock('@/components/search/search-box', () => ({ SearchBox: () => null }));
vi.mock('@/hooks/use-config', () => ({ useConfig: () => ({ appName: 'Mail' }) }));
vi.mock('@/hooks/use-stalwart-admin', () => ({ useStalwartAdmin: () => false }));
vi.mock('@/i18n/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), back: vi.fn(), replace: vi.fn() }),
  usePathname: () => '/apps/kanban/board',
  Link: ({ children, href, ...rest }: { children: React.ReactNode; href: string }) => <a href={href} {...rest}>{children}</a>,
}));

const { NavigationRail } = await import('../navigation-rail');
const { MvTopBar } = await import('../mv-top-bar');
const pages = await import('@/lib/plugin-sandbox/pages');
const { useUpdateStore } = await import('@/stores/update-store');

beforeEach(() => {
  useUpdateStore.setState({ startPolling: vi.fn() } as never);
});
afterEach(() => pages.resetPages());

const register = () => act(() => pages.setPluginPages('kanban', 'Kanban', [
  { id: 'board', title: 'Board', icon: 'LayoutGrid' },
  { id: 'stats', title: 'Stats' },
]));

describe.each(['vertical', 'horizontal'] as const)('navigation rail (%s)', (orientation) => {
  it('lists no plugin pages when none are registered', () => {
    const { container } = render(<NavigationRail orientation={orientation} />);
    expect(container.querySelector('[data-plugin-page-link]')).toBeNull();
  });

  it('links each page after the built-in apps and marks the open one', () => {
    register();
    const { container } = render(<NavigationRail orientation={orientation} />);

    const links = [...container.querySelectorAll('[data-plugin-page-link]')];
    expect(links.map((a) => a.getAttribute('href'))).toEqual(['/apps/kanban/board', '/apps/kanban/stats']);
    const mail = container.querySelector('a[href="/"]')!;
    expect(mail.compareDocumentPosition(links[0]) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(links[0]).toHaveAttribute('aria-current', 'page');
    expect(links[1]).not.toHaveAttribute('aria-current');
    // Title in the entry (as label on the collapsed rail).
    expect(screen.getAllByText('Board').length + screen.queryAllByLabelText('Board').length).toBeGreaterThan(0);
  });
});

describe('the next page load\'s skeleton', () => {
  it('is told how many plugin pages the rail lists, once a session is up', async () => {
    const { useAuthStore } = await import('@/stores/auth-store');
    localStorage.removeItem('bulwark-boot-hints');
    const hint = () => JSON.parse(localStorage.getItem('bulwark-boot-hints') || '{}').pluginPages;
    render(<NavigationRail />);
    expect(hint()).toBeUndefined();
    // A client that supports nothing in particular.
    const client = new Proxy({}, { get: () => () => false });
    try {
      act(() => useAuthStore.setState({ client: client as never }));
      expect(hint()).toBe(0);
      register();
      expect(hint()).toBe(2);
      act(() => pages.clearPluginPages('kanban'));
      expect(hint()).toBe(0);
    } finally {
      act(() => useAuthStore.setState({ client: null }));
    }
  });
});

describe('Mountain View app grid', () => {
  it('offers plugin pages next to the built-in apps', () => {
    register();
    const { container } = render(<MvTopBar />);
    fireEvent.click(screen.getByRole('button', { name: 'add_app' }));

    const links = [...container.querySelectorAll('[data-plugin-page-link]')];
    expect(links.map((a) => a.getAttribute('href'))).toEqual(['/apps/kanban/board', '/apps/kanban/stats']);
    expect(links[0]).toHaveAttribute('role', 'menuitem');
    expect(screen.getByText('Stats')).toBeInTheDocument();
  });
});

describe('phone tab bar with plugin pages', () => {
  it('keeps Settings out of the entries and scrolls to the open page', () => {
    const scrollIntoView = vi.fn();
    Element.prototype.scrollIntoView = scrollIntoView;
    register();
    const { container } = render(<NavigationRail orientation="horizontal" />);

    const scroller = container.querySelector('[data-mobile-navigation-scroll]')!;
    expect(scroller.querySelector('a[href="/apps/kanban/board"]')).not.toBeNull();
    const settings = container.querySelector('a[href="/settings"]')!;
    expect(scroller.contains(settings)).toBe(false);
    expect(scrollIntoView.mock.instances[0]).toBe(scroller.querySelector('[aria-current="page"]'));
  });

  it('puts the pages that do not fit into More, keeping the open one on the bar', async () => {
    // A 390 px phone: room for six entries next to Settings.
    class Observer {
      constructor(private cb: ResizeObserverCallback) {}
      observe() { this.cb([], this as unknown as ResizeObserver); }
      unobserve() {}
      disconnect() {}
    }
    vi.stubGlobal('ResizeObserver', Observer);
    const width = vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(function (this: HTMLElement) {
      return this.hasAttribute('data-mobile-navigation') ? 390 : 0;
    });
    try {
      // Six pages; the open one (/apps/kanban/board, see the router mock) is the last.
      act(() => {
        pages.setPluginPages('a', 'A', [{ id: 'one', title: 'One' }, { id: 'two', title: 'Two' }, { id: 'three', title: 'Three' }]);
        pages.setPluginPages('b', 'B', [{ id: 'four', title: 'Four' }, { id: 'five', title: 'Five' }]);
        pages.setPluginPages('kanban', 'Kanban', [{ id: 'board', title: 'Board' }]);
      });
      const { container } = render(<NavigationRail orientation="horizontal" />);
      const onBar = () => [...container.querySelectorAll('[data-plugin-page-link]')].map((a) => a.getAttribute('href'));
      // Mail is the only built-in app here: four pages fit, then More.
      expect(onBar()).toEqual(['/apps/a/one', '/apps/a/two', '/apps/a/three', '/apps/kanban/board']);
      expect(container.querySelector('a[href="/apps/kanban/board"]')).toHaveAttribute('aria-current', 'page');
      // No sideways scrolling: every entry stands on the bar.
      expect(container.querySelector('[data-mobile-navigation-scroll]')!.className).not.toContain('overflow-x-auto');

      const more = container.querySelector('[data-tab-more]') as HTMLElement;
      expect(more).toHaveAttribute('aria-label', 'more_apps');
      fireEvent.click(more);
      const items = (await screen.findAllByRole('menuitem')).map((el) => el.textContent);
      expect(items).toEqual(['Four', 'Five']);
    } finally {
      width.mockRestore();
      vi.unstubAllGlobals();
    }
  });
});

describe('tabBarFit', () => {
  const apps = ['app:mail', 'app:calendar', 'app:contacts', 'app:files'];
  const pagesOf = (n: number) => Array.from({ length: n }, (_, i) => `page:p/${i}`);
  const foldable = (key: string) => key.startsWith('page:') || key.startsWith('sidebar-app:');

  it('leaves the bar alone while everything fits', async () => {
    const { tabBarFit } = await import('../navigation-rail/tab-bar');
    for (const width of [360, 390]) {
      expect(tabBarFit([...apps, ...pagesOf(0)], width, null, foldable)).toBeNull();
      expect(tabBarFit([...apps, ...pagesOf(1)], width, null, foldable)).toBeNull();
    }
    expect(tabBarFit([...apps, ...pagesOf(6)], 0, null, foldable)).toBeNull();
  });

  it('keeps the apps and as many pages as fit next to More', async () => {
    const { tabBarFit } = await import('../navigation-rail/tab-bar');
    // 390: six places next to Settings, one of them More.
    expect([...tabBarFit([...apps, ...pagesOf(3)], 390, null, foldable)!]).toEqual([...apps, 'page:p/0']);
    expect([...tabBarFit([...apps, ...pagesOf(6)], 390, null, foldable)!]).toEqual([...apps, 'page:p/0']);
    // 360: five places, all taken by the apps and More.
    expect([...tabBarFit([...apps, ...pagesOf(3)], 360, null, foldable)!]).toEqual(apps);
  });

  it('always shows the open page, in place of the last page that fit', async () => {
    const { tabBarFit } = await import('../navigation-rail/tab-bar');
    expect([...tabBarFit([...apps, ...pagesOf(6)], 390, 'page:p/5', foldable)!].sort()).toEqual([...apps, 'page:p/5'].sort());
    // With no page on the bar, it joins the apps.
    expect(tabBarFit([...apps, ...pagesOf(3)], 360, 'page:p/2', foldable)!.has('page:p/2')).toBe(true);
  });
});
