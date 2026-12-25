import { act, fireEvent, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EMAIL_IDS_DRAG_MIME, EMAIL_SOURCES_DRAG_MIME } from '@/lib/email-drag-payload';
import type { Email } from '@/lib/jmap/types';

// Until the session is up the Pro page draws the same skeleton the server
// sent (the Pro frame), not a spinner and not a blank page, so the first
// paint and the loaded page line up.

vi.mock('next-intl', () => ({
  useTranslations: () => (key: string) => (key === 'common.loading' ? 'Loading…' : key),
}));

const device = vi.hoisted(() => ({ isMobile: false, isCompact: false, isDesktop: true }));
vi.mock('@/hooks/use-media-query', () => ({ useDeviceDetection: () => device, atLeast: (px: number) => `(width >= ${px}px)`, PHONE_BELOW: 600 }));
const routerReplace = vi.hoisted(() => vi.fn());
vi.mock('@/i18n/navigation', () => ({ useRouter: () => ({ replace: routerReplace }) }));

const auth = vi.hoisted(() => ({
  state: {
    isAuthenticated: false,
    client: null as unknown,
    isLoading: false,
    checkAuth: () => new Promise<void>(() => {}),
    logout: () => {},
  },
}));
vi.mock('@/stores/auth-store', () => {
  const useAuthStore = Object.assign(
    (selector: (s: typeof auth.state) => unknown) => selector(auth.state),
    { subscribe: () => () => {}, getState: () => auth.state },
  );
  return { useAuthStore };
});
vi.mock('@/stores/auth/login-redirect', () => ({ redirectToLogin: vi.fn() }));

// The apps the panes host and the shell's dialogs are not under test.
vi.mock('@/components/mail/mail-app', () => ({ MailApp: () => <div data-testid="mail-app" /> }));
vi.mock('@/components/calendar/calendar-app', () => ({ CalendarApp: () => null }));
vi.mock('@/components/contacts/contacts-app', () => ({ ContactsApp: () => null }));
vi.mock('@/components/files/files-app', () => ({ FilesApp: () => null }));
vi.mock('@/components/settings/settings-app', () => ({ SettingsApp: () => null }));
vi.mock('@/components/pro/pro-compose-tab-body', () => ({ ProComposeTabBody: () => null }));
vi.mock('@/components/pro/pro-email-tab-body', () => ({ ProEmailTabBody: () => null }));
vi.mock('@/components/pro/pro-folder-tab-body', () => ({ ProFolderTabBody: () => null }));
vi.mock('@/components/global-search/search-tab-body', () => ({ SearchTabBody: () => null }));
vi.mock('@/components/global-search/global-search-palette', () => ({ GlobalSearchPalette: () => null }));
vi.mock('@/components/layout/navigation-rail', () => ({ NavigationRail: () => <nav data-testid="rail" /> }));
vi.mock('@/components/keyboard-shortcuts-modal', () => ({ KeyboardShortcutsModal: () => null }));
vi.mock('@/components/layout/sidebar-apps-modal', () => ({ SidebarAppsModal: () => null }));
vi.mock('@/components/layout/inline-app-view', () => ({ InlineAppView: () => null }));
vi.mock('@/components/tour/tabs-intro', () => ({ TabsIntro: () => null }));
vi.mock('@/components/org/org-announcement', () => ({ OrgAnnouncement: () => null }));
vi.mock('@/components/pro/pro-tab-bar', () => ({ ProTabBar: () => <div role="tablist" /> }));
vi.mock('@/hooks/use-sidebar-apps', () => ({
  useSidebarApps: () => ({
    showAppsModal: false,
    inlineApp: null,
    handleManageApps: () => {},
    handleInlineApp: () => {},
    closeInlineApp: () => {},
    closeAppsModal: () => {},
  }),
}));
vi.mock('@/hooks/use-deep-link-url', () => ({ useDeepLinkUrl: () => {} }));
const { default: ProHome } = await import('../page');
const { useSettingsStore } = await import('@/stores/settings-store');
const { useEmailStore } = await import('@/stores/email-store');
const { useProTabStore, takeHandedOffComposeDraft } = await import('@/stores/pro-tab-store');
const { PRO_TAB_DRAG_MIME } = await import('@/components/pro/pro-shell-drop');
const { registerComposeFlush, resetComposeFlushRegistry } = await import('@/lib/compose-flush-registry');
const { toast } = await import('@/stores/toast-store');

const replace = vi.fn();

beforeEach(() => {
  auth.state.isAuthenticated = false;
  auth.state.client = null;
  auth.state.isLoading = false;
  useSettingsStore.setState({ proInterface: true });
  Object.assign(device, { isMobile: false, isCompact: false, isDesktop: true });
  Object.defineProperty(window, 'location', {
    configurable: true,
    value: { ...window.location, replace, pathname: '/pro', search: '' },
  });
});

afterEach(() => {
  vi.clearAllMocks();
  // Also after a test that failed halfway: the next one would wait for its save.
  resetComposeFlushRegistry();
  takeHandedOffComposeDraft();
});

describe('Pro page gate', () => {
  it('draws the Pro skeleton while the session is restored', async () => {
    const { container } = render(<ProHome />);
    await act(async () => {});
    const region = container.querySelector('[data-boot-skeleton="pro"]');
    expect(region).not.toBeNull();
    expect(region?.querySelector('[data-pro-shell]')).not.toBeNull();
    expect(container.querySelectorAll('[data-sk-pro-pane]')).toHaveLength(2);
    expect(container.querySelector('.animate-spin')).toBeNull();
    expect(container.querySelector('[data-testid="mail-app"]')).toBeNull();
  });

  it('keeps the skeleton up, not a blank page, below desktop width', async () => {
    auth.state.isAuthenticated = true;
    auth.state.client = { supportsContacts: () => false };
    Object.assign(device, { isMobile: true, isCompact: false, isDesktop: false });
    const { container } = render(<ProHome />);
    await act(async () => {});
    expect(container.querySelector('[data-boot-skeleton="pro"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="mail-app"]')).toBeNull();
  });

  // A half-screen window or a laptop at 150 % is a compact desktop, which
  // keeps the Pro shell (usability test 2026-11-04, mail-28).
  it('runs on a compact desktop', async () => {
    auth.state.isAuthenticated = true;
    auth.state.client = { supportsContacts: () => false };
    Object.assign(device, { isMobile: false, isCompact: true, isDesktop: true });
    const { container } = render(<ProHome />);
    await act(async () => {});
    expect(container.querySelector('[data-pro-shell] [data-testid="mail-app"]')).not.toBeNull();
    expect(routerReplace).not.toHaveBeenCalled();
  });

  it('marks the loaded shell so a skeleton inside a pane keeps its own frame', async () => {
    auth.state.isAuthenticated = true;
    auth.state.client = { supportsContacts: () => false };
    const { container } = render(<ProHome />);
    await act(async () => {});
    expect(container.querySelector('[data-boot-skeleton]')).toBeNull();
    const shell = container.querySelector('[data-pro-shell]');
    expect(shell).not.toBeNull();
    expect(shell?.querySelector('[data-testid="mail-app"]')).not.toBeNull();
  });

  // Drawn again, every tab started anew: a composer without a draft yet then took the
  // account just switched to as its own.
  it('keeps its tabs while another account connects', async () => {
    auth.state.isAuthenticated = true;
    auth.state.client = { supportsContacts: () => false };
    const { container, rerender } = render(<ProHome />);
    await act(async () => {});
    const mail = container.querySelector('[data-testid="mail-app"]');
    auth.state.client = null;
    auth.state.isLoading = true;
    rerender(<ProHome />);
    await act(async () => {});
    expect(container.querySelector('[data-testid="mail-app"]')).toBe(mail);
    auth.state.isAuthenticated = false;
    rerender(<ProHome />);
    await act(async () => {});
    expect(container.querySelector('[data-testid="mail-app"]')).toBeNull();
  });

  it('hides the strip while Mail is the only tab, but never the last row with its buttons', async () => {
    auth.state.isAuthenticated = true;
    auth.state.client = { supportsContacts: () => false };
    const home = { id: 'home-mail', kind: 'mail' as const, labelKey: 'mail', closeable: false, paneId: 'main' as const };
    useProTabStore.setState({ tabs: [home], activeTabId: 'home-mail', activeSplitTabId: null, focusedPaneId: 'main', loadedTabIds: ['home-mail'] });
    useSettingsStore.setState({ hideSingleTab: true, statusBar: true });
    const { container } = render(<ProHome />);
    await act(async () => {});
    const mail = container.querySelector('[data-testid="mail-app"]');
    expect(container.querySelector('[role="tablist"]')).toBeNull();
    act(() => { useProTabStore.getState().openTab('calendar'); });
    expect(container.querySelector('[role="tablist"]')).not.toBeNull();
    act(() => { useProTabStore.setState({ tabs: [home], activeTabId: 'home-mail', loadedTabIds: ['home-mail'] }); });
    expect(container.querySelector('[role="tablist"]')).toBeNull();
    // Coming and going, it leaves the Mail body alone.
    expect(container.querySelector('[data-testid="mail-app"]')).toBe(mail);
    act(() => { useSettingsStore.setState({ statusBar: false }); });
    expect(container.querySelector('[role="tablist"]')).not.toBeNull();
    act(() => { useSettingsStore.setState({ hideSingleTab: false }); });
  });

  describe('when the device flags say the window is not desktop-wide', () => {
    const setWindowWide = (matches: boolean) => {
      window.matchMedia = vi.fn(() => ({ matches, addEventListener: () => {}, removeEventListener: () => {} })) as never;
    };
    const original = window.matchMedia;
    afterEach(() => { window.matchMedia = original; });

    beforeEach(() => {
      auth.state.isAuthenticated = true;
      auth.state.client = { supportsContacts: () => false };
      Object.assign(device, { isMobile: true, isCompact: false, isDesktop: false });
      const compose = { id: 'c1', kind: 'compose' as const, labelKey: '', closeable: true, paneId: 'main' as const, composeData: { sessionId: 1, mode: 'compose' as const, title: 'x', initialData: { subject: 'Typed', mode: 'compose' } as never } };
      useProTabStore.setState({
        tabs: [{ id: 'home-mail', kind: 'mail', labelKey: 'mail', closeable: false, paneId: 'main' }, compose],
        activeTabId: 'c1', activeSplitTabId: null, focusedPaneId: 'main', splitOrientation: null, splitSide: 'right', loadedTabIds: ['home-mail', 'c1'],
      });
    });

    it('goes to the standard page without a reload, taking the compose tab in front along', async () => {
      setWindowWide(false);
      render(<ProHome />);
      await act(async () => {});
      expect(routerReplace).toHaveBeenCalledWith('/');
      expect(replace).not.toHaveBeenCalled();
      expect(takeHandedOffComposeDraft()?.draft.subject).toBe('Typed');
      expect(useProTabStore.getState().tabs.some((t) => t.id === 'c1')).toBe(false);
    });

    it('saves every open composer before it leaves', async () => {
      setWindowWide(false);
      let finish = () => {};
      registerComposeFlush(() => new Promise<void>((resolve) => { finish = resolve; }));
      render(<ProHome />);
      await act(async () => {});
      expect(routerReplace).not.toHaveBeenCalled();
      await act(async () => { finish(); });
      expect(routerReplace).toHaveBeenCalledWith('/');
    });

    it('stays when the window is wide and only the flags are behind', async () => {
      setWindowWide(true);
      render(<ProHome />);
      await act(async () => {});
      expect(routerReplace).not.toHaveBeenCalled();
      expect(takeHandedOffComposeDraft()).toBeNull();
    });

    it('stays in a window as wide as a compact desktop (800px)', async () => {
      window.matchMedia = vi.fn((query: string) => {
        const px = Number(/\(width >= (\d+)px\)/.exec(query)?.[1] ?? NaN);
        return { matches: 800 >= px, addEventListener: () => {}, removeEventListener: () => {} };
      }) as never;
      render(<ProHome />);
      await act(async () => {});
      expect(routerReplace).not.toHaveBeenCalled();
    });
  });

  describe('turned off with a message open', () => {
    beforeEach(() => {
      auth.state.isAuthenticated = true;
      auth.state.client = { supportsContacts: () => false };
    });

    it('goes to the standard page once the message is saved', async () => {
      const save = vi.fn(async () => {});
      registerComposeFlush(save);
      render(<ProHome />);
      await act(async () => {});
      await act(async () => { useSettingsStore.setState({ proInterface: false }); });
      expect(save).toHaveBeenCalledTimes(1);
      expect(replace).toHaveBeenCalledTimes(1);
    });

    it('stays on when the message could not be saved', async () => {
      registerComposeFlush(async () => { throw new Error('refused'); });
      render(<ProHome />);
      await act(async () => {});
      await act(async () => { useSettingsStore.setState({ proInterface: false }); });
      expect(replace).not.toHaveBeenCalled();
      expect(useSettingsStore.getState().proInterface).toBe(true);
    });
  });

  it('moves a tab dropped on a surface that stops every drop', async () => {
    auth.state.isAuthenticated = true;
    auth.state.client = { supportsContacts: () => false };
    const main = { id: 'home-mail', kind: 'mail' as const, labelKey: 'mail', closeable: false, paneId: 'main' as const };
    const other = { id: 'cal', kind: 'calendar' as const, labelKey: 'calendar', closeable: true, paneId: 'main' as const };
    const split = { id: 'files', kind: 'files' as const, labelKey: 'files', closeable: true, paneId: 'split' as const };
    useProTabStore.setState({
      tabs: [main, other, split], activeTabId: main.id, activeSplitTabId: split.id, focusedPaneId: 'main',
      splitOrientation: 'vertical', splitSide: 'right', loadedTabIds: ['home-mail', 'cal', 'files'],
    });
    const { container } = render(<ProHome />);
    await act(async () => {});
    const surface = container.querySelector('[data-testid="mail-app"]')!;
    for (const type of ['dragover', 'drop']) {
      surface.addEventListener(type, (e) => { e.preventDefault(); e.stopPropagation(); });
    }
    const dataTransfer = { types: [PRO_TAB_DRAG_MIME], getData: () => 'cal', dropEffect: '' };
    // No layout in jsdom: the position resolves to the right half, the split.
    fireEvent.dragOver(surface, { dataTransfer });
    fireEvent.drop(surface, { dataTransfer });
    expect(useProTabStore.getState().tabs.find((t) => t.id === 'cal')?.paneId).toBe('split');
  });

  it('stops a message row dropped where it can go nowhere, so no field takes its subject', async () => {
    auth.state.isAuthenticated = true;
    auth.state.client = { supportsContacts: () => false };
    const main = { id: 'home-mail', kind: 'mail' as const, labelKey: 'mail', closeable: false, paneId: 'main' as const };
    useProTabStore.setState({
      tabs: [main], activeTabId: main.id, activeSplitTabId: null, focusedPaneId: 'main',
      splitOrientation: null, splitSide: 'right', loadedTabIds: ['home-mail'],
    });
    const { container } = render(<ProHome />);
    await act(async () => {});
    const surface = container.querySelector('[data-testid="mail-app"]')!;
    const payload = JSON.stringify([{ emailId: 'm1', clientAccountId: 'login-a', accountId: 'primary' }]);
    const dataTransfer = { types: [EMAIL_SOURCES_DRAG_MIME, 'text/plain'], getData: () => payload, dropEffect: '' };
    // No layout in jsdom: the position resolves to the middle, not a split edge.
    const notPrevented = fireEvent.drop(surface, { dataTransfer });
    expect(notPrevented).toBe(false);
    expect(useProTabStore.getState().tabs).toHaveLength(1);
  });

  it('requires the dragged source to open a tab in the target pane', async () => {
    auth.state.isAuthenticated = true;
    auth.state.client = { supportsContacts: () => false };
    const main = { id: 'home-mail', kind: 'mail' as const, labelKey: 'mail', closeable: false, paneId: 'main' as const };
    const split = { id: 'cal', kind: 'calendar' as const, labelKey: 'calendar', closeable: true, paneId: 'split' as const };
    useProTabStore.setState({
      tabs: [main, split], activeTabId: main.id, activeSplitTabId: split.id, focusedPaneId: 'main',
      splitOrientation: 'vertical', splitSide: 'right', loadedTabIds: [main.id, split.id],
    });
    const { emails } = useEmailStore.getState();
    const source = { emailId: 'm1', clientAccountId: 'login-b', accountId: 'primary' };
    const other = { id: 'm1', sourceClientAccountId: 'login-a', sourceAccountId: 'primary', subject: 'Not dragged' } as Email;
    useEmailStore.setState({ emails: [other] });
    try {
      const { getByTestId } = render(<ProHome />);
      await act(async () => {});
      const surface = getByTestId('mail-app');
      // No layout in jsdom: the midpoint targets the right-hand (split) pane.
      expect(fireEvent.drop(surface, {
        dataTransfer: { types: [EMAIL_IDS_DRAG_MIME], getData: () => '["m1"]' },
      })).toBe(false);
      expect(useProTabStore.getState().tabs.some((tab) => tab.kind === 'email')).toBe(false);

      act(() => useEmailStore.setState({ emails: [
        other,
        { id: 'm1', sourceClientAccountId: 'login-b', sourceAccountId: 'primary', subject: 'Dragged' } as Email,
      ] }));
      fireEvent.drop(surface, {
        dataTransfer: {
          types: [EMAIL_SOURCES_DRAG_MIME, EMAIL_IDS_DRAG_MIME],
          getData: (type: string) => type === EMAIL_SOURCES_DRAG_MIME ? JSON.stringify([source]) : '["m1"]',
        },
      });
      expect(useProTabStore.getState().tabs.filter((tab) => tab.kind === 'email'))
        .toMatchObject([{ paneId: 'split', emailData: { ...source, title: 'Dragged' } }]);
    } finally {
      useEmailStore.setState({ emails });
    }
  });

  it('opens ten of more messages dropped at once, and says so', async () => {
    auth.state.isAuthenticated = true;
    auth.state.client = { supportsContacts: () => false };
    const main = { id: 'home-mail', kind: 'mail' as const, labelKey: 'mail', closeable: false, paneId: 'main' as const };
    const split = { id: 'cal', kind: 'calendar' as const, labelKey: 'calendar', closeable: true, paneId: 'split' as const };
    useProTabStore.setState({
      tabs: [main, split], activeTabId: main.id, activeSplitTabId: split.id, focusedPaneId: 'main',
      splitOrientation: 'vertical', splitSide: 'right', loadedTabIds: [main.id, split.id],
    });
    const { emails } = useEmailStore.getState();
    const ids = Array.from({ length: 12 }, (_, i) => `m${i}`);
    useEmailStore.setState({ emails: ids.map((id) => ({ id, sourceClientAccountId: 'login-a', sourceAccountId: 'primary', subject: id }) as Email) });
    const said = vi.spyOn(toast, 'info').mockImplementation(() => '');
    try {
      const { getByTestId } = render(<ProHome />);
      await act(async () => {});
      const payload = (count: number) => ({ dataTransfer: {
        types: [EMAIL_SOURCES_DRAG_MIME],
        getData: () => JSON.stringify(ids.slice(0, count).map((emailId) => ({ emailId, clientAccountId: 'login-a', accountId: 'primary' }))),
      } });
      fireEvent.drop(getByTestId('mail-app'), payload(3));
      expect(said).not.toHaveBeenCalled();
      fireEvent.drop(getByTestId('mail-app'), payload(12));
      expect(useProTabStore.getState().tabs.filter((tab) => tab.kind === 'email')).toHaveLength(10);
      expect(said).toHaveBeenCalledWith('pro_tabs.opened_some');
    } finally {
      said.mockRestore();
      useEmailStore.setState({ emails });
    }
  });

  it('leaves a tab dropped on a tab strip to the strip', async () => {
    auth.state.isAuthenticated = true;
    auth.state.client = { supportsContacts: () => false };
    const main = { id: 'home-mail', kind: 'mail' as const, labelKey: 'mail', closeable: false, paneId: 'main' as const };
    const other = { id: 'cal', kind: 'calendar' as const, labelKey: 'calendar', closeable: true, paneId: 'main' as const };
    const split = { id: 'files', kind: 'files' as const, labelKey: 'files', closeable: true, paneId: 'split' as const };
    useProTabStore.setState({
      tabs: [main, other, split], activeTabId: main.id, activeSplitTabId: split.id, focusedPaneId: 'main',
      splitOrientation: 'vertical', splitSide: 'right', loadedTabIds: ['home-mail', 'cal', 'files'],
    });
    const { container } = render(<ProHome />);
    await act(async () => {});
    const strip = container.querySelector('[role="tablist"]')!;
    strip.setAttribute('data-pane-strip', 'main');
    const seen = vi.fn((e: Event) => { e.preventDefault(); });
    strip.addEventListener('drop', seen);
    const dataTransfer = { types: [PRO_TAB_DRAG_MIME], getData: () => 'cal', dropEffect: '' };
    fireEvent.drop(strip, { dataTransfer });
    expect(seen).toHaveBeenCalled();
    expect(useProTabStore.getState().tabs.find((t) => t.id === 'cal')?.paneId).toBe('main');
  });
});
