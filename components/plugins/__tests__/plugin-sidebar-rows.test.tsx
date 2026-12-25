import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { InstalledPlugin } from '@/lib/plugin-types';

vi.mock('@/lib/plugin-sandbox/host-bridge', () => ({ createSlotInstance: vi.fn(() => ({ destroy: vi.fn(), updateProps: vi.fn(), setTheme: vi.fn() })) }));
vi.mock('@/lib/plugin-sandbox/host-theme', () => ({ snapshotHostTheme: () => ({}) }));
vi.mock('@/contexts/drag-drop-context', () => ({ useDragDropContext: () => ({ isDragging: false }) }));
vi.mock('@/stores/toast-store', () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() } }));

const registry = await import('@/lib/plugin-sandbox/registry');
const { dispatchApiCall } = await import('@/lib/plugin-sandbox/host-api');
const { setActionDispatcher } = await import('@/lib/plugin-sandbox/actions');
const sections = await import('@/lib/plugin-sandbox/sidebar-sections');
const { forgetHostKeysOf } = await import('@/lib/plugin-sandbox/host-keys');
const { PluginSidebarSections } = await import('../plugin-sidebar-sections');
const { useAccountStore } = await import('@/stores/account-store');
const { clearPluginStorageForAccount } = await import('@/lib/plugin-sandbox/storage-scope');

function plugin(id: string, permissions = ['ui:sidebar-widget']): InstalledPlugin {
  return {
    id, name: `Plugin ${id}`, version: '1.0.0', author: '', description: '', type: 'ui-extension', bundleHash: 'abc',
    permissions: permissions as InstalledPlugin['permissions'], grantedPermissions: permissions as InstalledPlugin['permissions'],
    entrypoint: 'index.js', enabled: true, status: 'running', settings: {}, managed: true,
  };
}

function activate(p: InstalledPlugin, slots: string[] = []) {
  registry.register({
    plugin: p, code: '', tier: 'untrusted', background: { evaluateShouldShow: vi.fn(async () => true) } as never,
    slotOffers: slots.map((name) => ({ name: name as never, order: 100, hasShouldShow: false })), hookDisposables: [],
  });
}

const SECTION = {
  title: 'Deliveries',
  rows: [
    { id: 'p1', icon: 'truck', label: 'Shoes‮', detail: 'Tomorrow', tone: 'success' },
    { id: 'p2', icon: 'package', label: 'Books', badge: 3 },
    { id: 'bad id', label: 'dropped' },
  ],
  actions: [{ id: 'refresh', label: 'Refresh', icon: 'refresh' }],
  empty: 'No deliveries',
};

let clicks: unknown[][];
beforeEach(() => {
  localStorage.clear();
  // Remembered rows are kept for the account signed in.
  useAccountStore.setState({ activeAccountId: 'acc-1' });
  clicks = [];
  setActionDispatcher(async (...args) => { clicks.push(args); });
});
afterEach(() => {
  for (const p of registry.all()) registry.deregister(p.plugin.id);
  sections.resetSidebarSections();
  setActionDispatcher(null);
});

describe('sidebar section rows', () => {
  it('draws the rows and header buttons with the sidebar\'s own parts, instead of the frame', async () => {
    const p = plugin('parcels');
    activate(p, ['sidebar-section']);
    await dispatchApiCall(p, 'ui.setSidebarSection', [SECTION]);
    render(<PluginSidebarSections mailboxId={null} />);
    expect(screen.getByText('Deliveries')).toBeTruthy();
    const rows = screen.getAllByTestId('plugin-sidebar-row');
    expect(rows).toHaveLength(2);
    expect(rows[0].textContent).toContain('Shoes');
    expect(rows[0].textContent).not.toContain('‮');
    expect(rows[0].textContent).toContain('Tomorrow');
    expect(rows[1].textContent).toContain('3');
    // No frame for a plugin that gives its section as data.
    expect(document.querySelector('[data-plugin-sidebar-rows]')).toBeTruthy();
    expect(document.querySelector('iframe')).toBeNull();

    await act(async () => { fireEvent.click(screen.getByText('Books')); });
    await act(async () => { fireEvent.click(screen.getByLabelText('Refresh')); });
    expect(clicks).toEqual([
      ['parcels', 'sidebar-rows', 'p2', { place: 'row' }],
      ['parcels', 'sidebar-rows', 'refresh', { place: 'header' }],
    ]);
  });

  it('folds like the folders and shows the empty line', async () => {
    const p = plugin('stats');
    activate(p);
    await dispatchApiCall(p, 'ui.setSidebarSection', [{ rows: [], empty: 'Nothing yet' }]);
    render(<PluginSidebarSections mailboxId={null} />);
    expect(screen.getByText('Nothing yet')).toBeTruthy();
    fireEvent.click(screen.getByText('Plugin stats'));
    expect(screen.queryByText('Nothing yet')).toBeNull();
    expect(localStorage.getItem('plugin-sidebar-section-collapsed:stats')).toBe('1');
  });

  it('draws the last rows at the next start before the plugin runs, then settles', async () => {
    vi.useFakeTimers();
    try {
      const p = plugin('birthdays');
      activate(p);
      await dispatchApiCall(p, 'ui.setSidebarSection', [{ title: 'Birthdays', rows: [{ id: 'a', label: 'Ada' }] }]);
      registry.deregister('birthdays');
      sections.resetSidebarSections();
      // Next page load: nothing runs yet.
      act(() => { sections.showRememberedSidebarSectionsOf([p]); });
      render(<PluginSidebarSections mailboxId={null} />);
      expect(screen.getByText('Ada')).toBeTruthy();
      // Started, but gave nothing in time: taken down.
      act(() => { sections.settleRememberedSidebarSections([p]); });
      act(() => { vi.advanceTimersByTime(sections.REMEMBERED_SECTION_GRACE_MS + 1); });
      expect(screen.queryByText('Ada')).toBeNull();
      // Another bundle doesn't get this one's rows.
      expect(sections.rememberedSidebarSectionOf({ ...p, bundleHash: 'other' })).toBeNull();
      // Removed: forgotten.
      forgetHostKeysOf('birthdays');
      expect(sections.rememberedSidebarSectionOf(p)).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps the last rows for the account signed in only, and drops them when it signs out', async () => {
    const p = plugin('birthdays');
    activate(p);
    await dispatchApiCall(p, 'ui.setSidebarSection', [{ title: 'Birthdays', rows: [{ id: 'a', label: 'Ada Lovelace' }] }]);
    registry.deregister('birthdays');
    expect(sections.rememberedSidebarSectionOf(p)?.rows[0].label).toBe('Ada Lovelace');
    // Someone else at this browser: nothing.
    useAccountStore.setState({ activeAccountId: 'acc-2' });
    expect(sections.rememberedSidebarSectionOf(p)).toBeNull();
    // The first account signs out: its rows go.
    useAccountStore.setState({ activeAccountId: 'acc-1' });
    clearPluginStorageForAccount('acc-1');
    expect(sections.rememberedSidebarSectionOf(p)).toBeNull();
    expect(Object.keys(localStorage).filter((k) => k.includes('birthdays') && k.includes('rows'))).toEqual([]);
  });

  it('needs ui:sidebar-widget, checks the shape and drops a stopped plugin\'s section', async () => {
    await expect(dispatchApiCall(plugin('x', []), 'ui.setSidebarSection', [SECTION])).rejects.toThrow(/lacks permission/);
    const p = plugin('x');
    activate(p);
    await expect(dispatchApiCall(p, 'ui.setSidebarSection', [{ rows: 'no' }])).rejects.toThrow(/rows must be a list/);
    const many = { rows: Array.from({ length: 80 }, (_, i) => ({ id: `r${i}`, label: 'x'.repeat(300) })), actions: [{ id: 'r1', label: 'clash', icon: 'x' }] };
    await dispatchApiCall(p, 'ui.setSidebarSection', [many]);
    const kept = sections.sidebarSections().find((s) => s.pluginId === 'x')!;
    expect(kept.rows).toHaveLength(sections.MAX_SIDEBAR_ROWS);
    expect(kept.rows[0].label.length).toBeLessThanOrEqual(80);
    expect(kept.actions).toHaveLength(0);
    registry.deregister('x');
    expect(sections.sidebarSections().find((s) => s.pluginId === 'x')).toBeUndefined();
  });
});

describe('sidebar rows given in activate()', () => {
  it('go when a plugin stops that gave its first rows long after its start', async () => {
    const { setKnownPlugins } = await import('@/lib/plugin-sandbox/known-plugins');
    const p = plugin('agenda5');
    setKnownPlugins([p]);
    try {
      activate(p);
      sections.setSidebarSection(p, { rows: [{ id: 'a', label: 'Standup' }] });
      registry.deregister('agenda5');
      expect(sections.sidebarSections().find((s) => s.pluginId === 'agenda5')).toBeUndefined();
    } finally {
      setKnownPlugins([]);
    }
  });

  it('stay while the plugin is still starting and go once it stops', async () => {
    const { setKnownPlugins } = await import('@/lib/plugin-sandbox/known-plugins');
    const p = { ...plugin('agenda4'), status: 'enabled' as const };
    setKnownPlugins([p]);
    try {
      // activate() runs before the host lists the plugin as running.
      sections.setSidebarSection(p, { rows: [{ id: 'a', label: 'Standup' }] });
      activate(plugin('other'));
      expect(sections.sidebarSections().find((s) => s.pluginId === 'agenda4')).toBeTruthy();
      activate(p);
      registry.deregister('agenda4');
      expect(sections.sidebarSections().find((s) => s.pluginId === 'agenda4')).toBeUndefined();
    } finally {
      setKnownPlugins([]);
    }
  });
});

describe('sidebar rows: calendar colours, group headings, tooltips', () => {
  it("draws a dot in a calendar colour, never a colour of the plugin's own", async () => {
    const { useCalendarStore } = await import('@/stores/calendar-store');
    useCalendarStore.setState({ calendars: [{ id: 'cal-work', name: 'Work', color: '#14b8a6' }] } as never);
    const p = plugin('agenda');
    activate(p);
    await dispatchApiCall(p, 'ui.setSidebarSection', [{ rows: [
      { id: 'a', label: 'Standup', calendarId: 'cal-work' },
      { id: 'b', label: 'Lunch', color: 1 },
      { id: 'c', label: 'Review', color: 'red' },
      { id: 'd', label: 'Party', color: 99 },
    ] }]);
    render(<PluginSidebarSections mailboxId={null} />);
    const dots = [...document.querySelectorAll('[data-plugin-sidebar-dot] > span')].map((el) => (el as HTMLElement).style.backgroundColor);
    expect(dots).toEqual(['rgb(20, 184, 166)', 'rgb(239, 68, 68)']);
    useCalendarStore.setState({ calendars: [] } as never);
  });

  it('draws the dot of a calendar without a colour in the blue the calendar shows it in', async () => {
    const { useCalendarStore } = await import('@/stores/calendar-store');
    useCalendarStore.setState({ calendars: [{ id: 'cal-plain', name: 'Calendar' }] } as never);
    const p = plugin('agenda-plain');
    activate(p);
    await dispatchApiCall(p, 'ui.setSidebarSection', [{ rows: [{ id: 'a', label: 'Standup', calendarId: 'cal-plain' }] }]);
    render(<PluginSidebarSections mailboxId={null} />);
    const dots = [...document.querySelectorAll('[data-plugin-sidebar-dot] > span')].map((el) => (el as HTMLElement).style.backgroundColor);
    expect(dots).toEqual(['rgb(59, 130, 246)']);
    useCalendarStore.setState({ calendars: [] } as never);
  });

  it('puts a heading over each run of rows of one group', async () => {
    const p = plugin('agenda2');
    activate(p);
    await dispatchApiCall(p, 'ui.setSidebarSection', [{ rows: [
      { id: 'a', label: 'Standup', group: 'Today' },
      { id: 'b', label: 'Lunch', group: 'Today' },
      { id: 'c', label: 'Review', group: 'Tomorrow' },
    ] }]);
    render(<PluginSidebarSections mailboxId={null} />);
    const groups = screen.getAllByRole('group');
    expect(groups.map((g) => g.getAttribute('aria-labelledby') && document.getElementById(g.getAttribute('aria-labelledby')!)?.textContent)).toEqual(['Today', 'Tomorrow']);
    expect(groups.map((g) => g.querySelectorAll('[role="listitem"]').length)).toEqual([2, 1]);
  });

  it("keeps the line breaks of a row's tooltip", async () => {
    const p = plugin('agenda3');
    activate(p);
    await dispatchApiCall(p, 'ui.setSidebarSection', [{ rows: [{ id: 'a', label: 'Standup', title: 'Today, 09:00\nRoom 4' }] }]);
    render(<PluginSidebarSections mailboxId={null} />);
    expect(document.querySelector('[title^="Today"]')?.getAttribute('title')).toBe('Today, 09:00\nRoom 4');
  });

  it('remembers the colour of a calendar for its own account only', async () => {
    const { useCalendarStore } = await import('@/stores/calendar-store');
    const { useAuthStore } = await import('@/stores/auth-store');
    const dot = () => (document.querySelector('[data-plugin-sidebar-dot] > span') as HTMLElement).style.backgroundColor;
    useAuthStore.setState({ activeAccountId: 'login-a' });
    useCalendarStore.setState({ calendars: [{ id: 'cal', name: 'Work', color: '#14b8a6' }] } as never);
    const p = plugin('agenda-accounts');
    activate(p);
    await dispatchApiCall(p, 'ui.setSidebarSection', [{ rows: [{ id: 'a', label: 'Standup', calendarId: 'cal' }] }]);
    render(<PluginSidebarSections mailboxId={null} />);
    act(() => useCalendarStore.setState({ calendars: [] } as never));
    expect(dot()).toBe('rgb(20, 184, 166)');
    act(() => useAuthStore.setState({ activeAccountId: 'login-b' }));
    expect(dot()).toBe('');
    useAuthStore.setState({ activeAccountId: null });
  });

  it('reads the calendars once more after they failed to load, not beside the load at sign-in', async () => {
    const { useCalendarStore } = await import('@/stores/calendar-store');
    const { useAuthStore } = await import('@/stores/auth-store');
    const before = { calendar: useCalendarStore.getState(), auth: useAuthStore.getState() };
    const fetchCalendars = vi.fn(async () => {});
    useAuthStore.setState({ client: {} as never });
    useCalendarStore.setState({ calendars: [], isLoading: true, error: null, fetchCalendars });
    const p = plugin('agenda-retry');
    activate(p);
    await dispatchApiCall(p, 'ui.setSidebarSection', [{ rows: [{ id: 'a', label: 'One', calendarId: 'c1' }, { id: 'b', label: 'Two', calendarId: 'c2' }] }]);
    vi.useFakeTimers();
    try {
      const { unmount } = render(<PluginSidebarSections mailboxId={null} />);
      act(() => { vi.advanceTimersByTime(120_000); });
      expect(fetchCalendars).not.toHaveBeenCalled();
      act(() => useCalendarStore.setState({ isLoading: false, error: 'Failed to load calendars' }));
      act(() => { vi.advanceTimersByTime(60_000); });
      expect(fetchCalendars).toHaveBeenCalledTimes(1);
      unmount();
    } finally {
      vi.useRealTimers();
      useCalendarStore.setState(before.calendar, true);
      useAuthStore.setState(before.auth, true);
    }
  });
});
