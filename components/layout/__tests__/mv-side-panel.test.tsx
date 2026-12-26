import { act, render, screen, fireEvent, waitFor } from '@testing-library/react';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { MvSidePanel } from '../mv-side-panel';
import { SidePanelToggle } from '../side-panel-toggle';
import { runLayoutCommand } from '@/lib/layout-commands';
import { usePolicyStore } from '@/stores/policy-store';
import { useCalendarStore } from '@/stores/calendar-store';
import { useSettingsStore } from '@/stores/settings-store';
import { useAuthStore } from '@/stores/auth-store';
import { useTaskStore } from '@/stores/task-store';
import { useToastStore } from '@/stores/toast-store';
import type { CalendarTask } from '@/lib/jmap/types';
import { INTERNAL_MAILTO_EVENT, type ParsedMailto } from '@/lib/protocol-handlers/mailto';
import { useContactStore } from '@/stores/contact-store';

// The app's language, whatever the browser's is.
vi.mock('@/hooks/use-display-date-formatter', () => ({
  useDisplayDateFormatter: () => ({ dateTime: (date: Date, options?: Intl.DateTimeFormatOptions) => date.toLocaleString('de-DE', options) }),
}));

describe('MvSidePanel', () => {
  beforeEach(() => {
    localStorage.clear();
    useCalendarStore.setState({ supportsCalendar: true, calendars: [], events: [] } as never);
    useSettingsStore.setState({ enableCalendarTasks: false } as never);
    useTaskStore.setState({ tasks: [] } as never);
  });

  it('offers only the apps that are there, and opens and closes their panel', () => {
    const { container } = render(<MvSidePanel />);
    expect(screen.getByRole('button', { name: 'calendar' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'mv_tasks' })).toBeNull();
    expect(container.querySelector('[data-mv-side-panel]')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'calendar' }));
    expect(container.querySelector('[data-mv-side-panel="calendar"]')).not.toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'calendar' }));
    expect(container.querySelector('[data-mv-side-panel]')).toBeNull();
  });

  it('shows date-only task due dates on their local calendar day', () => {
    useSettingsStore.setState({ enableCalendarTasks: true } as never);
    useTaskStore.setState({
      tasks: [{
        id: 't1',
        '@type': 'Task',
        title: 'Tax return',
        calendarIds: { cal: true },
        progress: 'needs-action',
        priority: 0,
        due: '2031-10-30',
        showWithoutTime: true,
      } as unknown as CalendarTask],
    } as never);
    render(<MvSidePanel />);
    fireEvent.click(screen.getByRole('button', { name: 'mv_tasks' }));
    expect(screen.getByText('30. Okt. 2031')).toBeInTheDocument();
  });

  it('keeps the typed task and says so when it cannot be saved', async () => {
    useSettingsStore.setState({ enableCalendarTasks: true } as never);
    useAuthStore.setState({ client: { supportsContacts: () => false } as never });
    useCalendarStore.setState({ calendars: [{ id: 'cal', name: 'Work' }] } as never);
    const before = useTaskStore.getState();
    useTaskStore.setState({ createTask: vi.fn().mockRejectedValue(new Error('offline')), fetchTasks: vi.fn().mockResolvedValue(undefined) });
    render(<MvSidePanel />);
    fireEvent.click(screen.getByRole('button', { name: 'mv_tasks' }));
    const field = screen.getByPlaceholderText('tasks.create');
    fireEvent.change(field, { target: { value: 'Buy milk' } });
    fireEvent.submit(field.closest('form')!);
    await waitFor(() => expect(useToastStore.getState().toasts.at(-1)?.title).toBe('notifications.task_save_error'));
    expect(field).toHaveValue('Buy milk');
    useTaskStore.setState(before, true);
    useAuthStore.setState({ client: null });
  });

  it('writes to the whole address of a contact, also with a question mark in it', () => {
    const before = useContactStore.getState();
    useContactStore.setState({ contacts: [{ id: 'c1', name: { full: 'Sam Lee' }, emails: { e: { address: 'sam?bcc=kim@example.org' } } }] as never });
    useAuthStore.setState({ client: { supportsContacts: () => true } as never });
    const seen: ParsedMailto[] = [];
    const take = (event: Event) => { seen.push((event as CustomEvent<ParsedMailto>).detail); event.preventDefault(); };
    window.addEventListener(INTERNAL_MAILTO_EVENT, take);
    try {
      const { container } = render(<MvSidePanel />);
      fireEvent.click(screen.getByRole('button', { name: 'contacts' }));
      fireEvent.click(container.querySelector('[data-mv-panel-contact]')!);
      expect(seen).toMatchObject([{ to: ['sam?bcc=kim@example.org'], bcc: [] }]);
    } finally {
      window.removeEventListener(INTERNAL_MAILTO_EVENT, take);
      useContactStore.setState(before, true);
      useAuthStore.setState({ client: null });
    }
  });

  it("draws the calendar's now line at the time in the zone set in Settings", () => {
    vi.useFakeTimers({ now: Date.UTC(2026, 10, 14, 23, 0) });
    try {
      useSettingsStore.setState({ timeZone: 'Asia/Tokyo' });
      const { container } = render(<MvSidePanel />);
      fireEvent.click(screen.getByRole('button', { name: 'calendar' }));
      // 08:00 on the 15th in Tokyo: a third of the way down that day.
      const line = container.querySelector<HTMLElement>('[data-mv-day-grid] .bg-red-500');
      const grid = container.querySelector<HTMLElement>('[data-mv-day-grid] > div');
      expect(parseFloat(line!.style.top) / parseFloat(grid!.style.height)).toBeCloseTo(8 / 24);
      expect(container.querySelector('[data-side-panel-subtitle]')).toHaveTextContent('15');
    } finally {
      vi.useRealTimers();
      useSettingsStore.setState({ timeZone: 'auto' });
    }
  });

  it('says that the events of the day could not be loaded, and loads them again', async () => {
    const queryAllCalendarEvents = vi.fn().mockRejectedValue(new Error('offline'));
    useAuthStore.setState({ client: { supportsContacts: () => false, queryAllCalendarEvents } as never });
    useCalendarStore.setState({ calendars: [{ id: 'cal', name: 'Work' }] } as never);
    render(<MvSidePanel />);
    fireEvent.click(screen.getByRole('button', { name: 'calendar' }));
    expect(await screen.findByText('status.events_load_failed')).toBeInTheDocument();
    queryAllCalendarEvents.mockResolvedValue([]);
    fireEvent.click(screen.getByRole('button', { name: 'status.retry' }));
    await waitFor(() => expect(screen.queryByText('status.events_load_failed')).toBeNull());
    useAuthStore.setState({ client: null });
  });

  it('leaves the apps out with pluginsOnly', () => {
    useSettingsStore.setState({ enableCalendarTasks: true } as never);
    const { container } = render(<MvSidePanel pluginsOnly />);
    expect(screen.queryByRole('button', { name: 'calendar' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'mv_tasks' })).toBeNull();
    expect(container.firstChild).toBeNull();
  });

  it('draws nothing without any app to show', () => {
    useCalendarStore.setState({ supportsCalendar: false } as never);
    const { container } = render(<MvSidePanel />);
    expect(container.firstChild).toBeNull();
  });

  it('leaves Tasks out when the policy turns them off', () => {
    useSettingsStore.setState({ enableCalendarTasks: true } as never);
    const before = usePolicyStore.getState().isFeatureEnabled;
    usePolicyStore.setState({ isFeatureEnabled: ((name: string) => name !== 'calendarTasksEnabled') as never });
    render(<MvSidePanel />);
    expect(screen.queryByRole('button', { name: 'mv_tasks' })).toBeNull();
    usePolicyStore.setState({ isFeatureEnabled: before });
  });

  it('in the Pro shell starts closed without a strip, opens on Today by the command, and is open again next time', () => {
    const first = render(<MvSidePanel pro />);
    expect(first.container.firstChild).toBeNull();
    let answered = false;
    act(() => { answered = runLayoutCommand('side-panel'); });
    expect(answered).toBe(true);
    expect(first.container.querySelector('[data-side-panel="today"]')).not.toBeNull();
    fireEvent.click(first.container.querySelector('[data-side-panel-button="calendar"]')!);
    first.unmount();

    const second = render(<MvSidePanel pro />);
    expect(second.container.querySelector('[data-side-panel="calendar"]')).not.toBeNull();
    act(() => { runLayoutCommand('side-panel'); });
    expect(second.container.firstChild).toBeNull();
  });

  describe('the strip in the Pro shell', () => {
    const KEY = 'sidePanelView';
    const toggle = () => act(() => { runLayoutCommand('side-panel'); });
    const strip = () => document.querySelector('[data-side-rail]');
    const panel = () => document.querySelector('[data-side-panel]')?.getAttribute('data-side-panel') ?? null;
    const icon = (view: string) => document.querySelector<HTMLElement>(`[data-side-panel-button="${view}"]`)!;

    it('stays when its panel closes, by its icon or Escape, and is there again next time', () => {
      const { unmount } = render(<MvSidePanel pro />);
      toggle();
      expect(screen.queryByRole('button', { name: 'close' })).toBeNull();
      fireEvent.keyDown(document.querySelector('[data-side-panel]')!, { key: 'Escape' });
      expect([panel(), !!strip()]).toEqual([null, true]);
      fireEvent.click(icon('calendar'));
      expect(panel()).toBe('calendar');
      fireEvent.click(icon('calendar'));
      expect([panel(), !!strip()]).toEqual([null, true]);
      unmount();
      render(<MvSidePanel pro />);
      expect([panel(), !!strip()]).toEqual([null, true]);
    });

    it('comes back as it was: with the view that was open, or alone', () => {
      render(<MvSidePanel pro />);
      toggle();
      fireEvent.click(icon('calendar'));
      toggle();
      expect(strip()).toBeNull();
      toggle();
      expect(panel()).toBe('calendar');
      fireEvent.click(icon('calendar'));
      toggle();
      expect(strip()).toBeNull();
      toggle();
      expect([panel(), !!strip()]).toEqual([null, true]);
    });

    it('says in its button that it is there, with or without a panel', () => {
      render(<><MvSidePanel pro /><SidePanelToggle labelled /></>);
      const button = document.querySelector('[data-side-panel-toggle]')!;
      expect(button).toHaveAttribute('aria-pressed', 'false');
      toggle();
      fireEvent.click(icon('calendar'));
      expect(button).toHaveTextContent('views.today');
      fireEvent.click(icon('calendar'));
      expect(button).toHaveAttribute('aria-pressed', 'true');
      toggle();
      expect(button).toHaveAttribute('aria-pressed', 'false');
    });

    it('takes the focus to the icon when the panel is closed inside', async () => {
      render(<MvSidePanel pro />);
      toggle();
      const inside = document.querySelector('[data-side-panel]')!.appendChild(document.createElement('button'));
      inside.focus();
      fireEvent.keyDown(inside, { key: 'Escape' });
      await waitFor(() => expect(icon('today')).toHaveFocus());
    });

    it('reads what the version before stored', () => {
      localStorage.setItem(KEY, 'calendar:open');
      const { unmount } = render(<MvSidePanel pro />);
      expect(panel()).toBe('calendar');
      unmount();
      localStorage.setItem(KEY, 'calendar:shut');
      render(<MvSidePanel pro />);
      expect(strip()).toBeNull();
      toggle();
      expect(panel()).toBe('calendar');
    });

    it('tells the next page load what to draw', () => {
      const hint = () => JSON.parse(localStorage.getItem('bulwark-boot-hints') ?? '{}').side;
      render(<MvSidePanel pro />);
      toggle();
      const { buttons } = hint();
      expect(buttons).toBeGreaterThan(0);
      expect(hint().panel).toBe(true);
      fireEvent.click(icon('today'));
      expect(hint()).toEqual({ buttons, panel: false });
      toggle();
      expect(hint()).toEqual({ buttons: 0, panel: false });
    });
  });

  it('answers no command with nothing to show', () => {
    useCalendarStore.setState({ supportsCalendar: false } as never);
    render(<MvSidePanel pro />);
    expect(runLayoutCommand('side-panel')).toBe(false);
  });
});
