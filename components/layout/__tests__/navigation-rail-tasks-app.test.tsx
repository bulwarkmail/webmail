import React from 'react';
import { render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// #1698: with Settings > Calendar > Tasks as their own app, Tasks get an
// entry of their own in the rail, after the calendar, marked on /tasks.

let pathname = '/tasks';

vi.mock('next-intl', () => ({
  useTranslations: () => (key: string, params?: { name?: string; count?: number }) =>
    key === 'name_overdue' && params ? `${params.name}, ${params.count} overdue` : key,
  useLocale: () => 'en',
}));

vi.mock('../account-switcher', () => ({ AccountSwitcher: () => null }));
vi.mock('@/components/plugins/plugin-slot', () => ({ PluginSlot: () => null }));
vi.mock('@/components/keyboard-shortcuts-modal', () => ({ KeyboardShortcutsModal: () => null }));
vi.mock('@/components/search/search-box', () => ({ SearchBox: () => null }));
vi.mock('@/hooks/use-config', () => ({ useConfig: () => ({ appName: 'Mail' }) }));
vi.mock('@/hooks/use-stalwart-admin', () => ({ useStalwartAdmin: () => false }));
vi.mock('@/i18n/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), back: vi.fn(), replace: vi.fn() }),
  usePathname: () => pathname,
  Link: ({ children, href, ...rest }: { children: React.ReactNode; href: string }) => <a href={href} {...rest}>{children}</a>,
}));

const { NavigationRail } = await import('../navigation-rail');
const { useUpdateStore } = await import('@/stores/update-store');
const { useSettingsStore } = await import('@/stores/settings-store');
const { useAuthStore } = await import('@/stores/auth-store');
const { usePolicyStore } = await import('@/stores/policy-store');
const { useTaskStore } = await import('@/stores/task-store');
const { useCalendarStore } = await import('@/stores/calendar-store');

const tasksLink = () => document.querySelector('a[href="/tasks"]');

beforeEach(() => {
  pathname = '/tasks';
  useUpdateStore.setState({ startPolling: vi.fn() } as never);
  // The rail asks the session whether the account has calendars.
  useAuthStore.setState({
    client: { supportsCalendars: () => true, supportsFiles: () => false, supportsContacts: () => false } as never,
  });
  useSettingsStore.setState({ enableCalendarTasks: true, showTasksApp: true, unreadCountStyle: 'count' });
  usePolicyStore.setState({ isFeatureEnabled: () => true } as never);
  useTaskStore.setState({ tasks: [], loads: 0, fetchTasks: vi.fn().mockResolvedValue(undefined) } as never);
});

const overdue = (count: number) =>
  Array.from({ length: count }, (_, i) => ({ id: `t${i}`, calendarIds: { c: true }, due: '2020-01-01T09:00:00' })) as never;

describe.each([
  ['rail', { orientation: 'vertical', collapsed: true }],
  ['bottom bar', { orientation: 'horizontal', collapsed: false }],
] as const)('%s', (_name, props) => {
  it('has no Tasks entry while the option is off', () => {
    useSettingsStore.setState({ showTasksApp: false });
    render(<NavigationRail {...props} />);
    expect(tasksLink()).toBeNull();
  });

  it('lists Tasks right after Calendar, marked on the Tasks page', () => {
    render(<NavigationRail {...props} />);
    const hrefs = Array.from(document.querySelectorAll('a[data-tour^="nav-"]')).map((a) => a.getAttribute('href'));
    expect(hrefs.indexOf('/tasks')).toBe(hrefs.indexOf('/calendar') + 1);
    expect(tasksLink()?.getAttribute('aria-current')).toBe('page');
    expect(document.querySelector('a[href="/calendar"]')?.getAttribute('aria-current')).toBeNull();
  });

  it('carries the number of overdue tasks, and says it', () => {
    useTaskStore.setState({ tasks: overdue(3) });
    render(<NavigationRail {...props} />);
    expect(tasksLink()?.textContent).toContain('3');
    expect(tasksLink()?.getAttribute('aria-label')).toBe('tasks, 3 overdue');
  });

  it('drops the entry when tasks are turned off, by the user or the admin', () => {
    useSettingsStore.setState({ enableCalendarTasks: false });
    const { unmount } = render(<NavigationRail {...props} />);
    expect(tasksLink()).toBeNull();
    unmount();
    useSettingsStore.setState({ enableCalendarTasks: true });
    usePolicyStore.setState({ isFeatureEnabled: (f: string) => f !== 'calendarTasksEnabled' } as never);
    render(<NavigationRail {...props} />);
    expect(tasksLink()).toBeNull();
  });
});

it('names the entry from the sidebar strings', () => {
  render(<NavigationRail orientation="vertical" collapsed />);
  expect(screen.getByRole('link', { name: 'tasks' })).toBeTruthy();
});

// #2754: the Tasks entry carries the overdue count, like Mail carries unread.
function overdueTask(id: string, due: string, progress = 'needs-action', calendar = 'cal') {
  return { id, title: id, calendarIds: { [calendar]: true }, progress, priority: 0, due, showWithoutTime: true };
}

describe('the overdue badge (#2754)', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(2026, 10, 4, 15, 0));
    useTaskStore.setState({ tasks: [] });
    useCalendarStore.setState({ hiddenTaskListIds: [] });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  const badge = () => tasksLink()?.querySelector('[data-rail-badge]');

  it('is hidden when nothing is overdue', () => {
    useTaskStore.setState({ tasks: [overdueTask('today', '2026-11-04'), overdueTask('done', '2026-10-01', 'completed')] } as never);
    render(<NavigationRail orientation="vertical" collapsed={false} />);
    expect(badge()).toBeNull();
    expect(screen.getByRole('link', { name: 'tasks' })).toBeTruthy();
  });

  it('counts incomplete tasks past their due date, capped at 99+', () => {
    const tasks = [
      overdueTask('a', '2026-10-01'),
      overdueTask('b', '2026-10-02'),
      overdueTask('later', '2026-12-01'),
      overdueTask('unticked', '2026-10-01', 'needs-action', 'hidden'),
    ];
    useCalendarStore.setState({ hiddenTaskListIds: ['hidden'] });
    useTaskStore.setState({ tasks } as never);
    const { rerender } = render(<NavigationRail orientation="vertical" collapsed={false} />);
    expect(badge()?.textContent).toBe('2');
    expect(screen.getByRole('link', { name: 'tasks, 2 overdue' })).toBeTruthy();

    useTaskStore.setState({ tasks: Array.from({ length: 120 }, (_, i) => overdueTask(`t${i}`, '2026-10-01')) } as never);
    rerender(<NavigationRail orientation="vertical" collapsed={false} />);
    expect(badge()?.textContent).toBe('99+');
  });

  it('is a dot or nothing as the mail badge is set, a dot still naming the count', () => {
    useTaskStore.setState({ tasks: [overdueTask('a', '2026-10-01')] } as never);
    useSettingsStore.setState({ unreadCountStyle: 'dot' });
    const dot = render(<NavigationRail orientation="vertical" collapsed />);
    expect(badge()).toBeNull();
    expect(tasksLink()?.querySelector('[data-testid="rail-unread-dot"]')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'tasks, 1 overdue' })).toBeTruthy();
    dot.unmount();
    useSettingsStore.setState({ unreadCountStyle: 'hidden' });
    render(<NavigationRail orientation="vertical" collapsed />);
    expect(badge()).toBeNull();
    expect(tasksLink()?.querySelector('[data-testid="rail-unread-dot"]')).toBeNull();
    expect(screen.getByRole('link', { name: 'tasks' })).toBeTruthy();
  });
});
