import { act, render, screen, fireEvent, waitFor } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { useCalendarStore } from '@/stores/calendar-store';
import { useAuthStore } from '@/stores/auth-store';

// Pass 3 of the PIM usability audit, on the whole calendar page (harness as
// in calendar-app.test.tsx). The Day view is a stub that reports a sideways
// scroll, which jsdom can't lay out.

vi.mock('@/hooks/use-media-query', async () => (await import('./helpers/media-query')).screenSize());
vi.mock('@/components/layout/navigation-rail', () => ({ NavigationRail: () => null }));
vi.mock('@/components/layout/sidebar-apps-modal', () => ({ SidebarAppsModal: () => null }));
vi.mock('@/components/layout/inline-app-view', () => ({ InlineAppView: () => null }));
vi.mock('@/components/layout/mv-top-bar', () => ({ MvTopBar: () => null }));
vi.mock('@/components/plugins/app-top-banner-slot', () => ({ AppTopBannerSlot: () => null }));
vi.mock('@/hooks/use-refresh-gesture', () => ({ useRefreshGesture: () => ({ indicator: null }) }));
vi.mock('@/hooks/use-calendar-push-refresh', () => ({ useCalendarPushRefresh: () => {} }));
vi.mock('@/hooks/use-account-principal-emails', () => ({ useAccountPrincipalEmails: () => [] }));
vi.mock('@/components/calendar/calendar-day-view', () => ({
  CalendarDayView: (props: { onVisibleDateChange?: (date: Date) => void }) => (
    <button type="button" onClick={() => props.onVisibleDateChange?.(new Date(2026, 9, 15))}>swipe-stub</button>
  ),
}));
const config = vi.hoisted(() => ({ demoMode: false }));
vi.mock('@/hooks/use-config', () => ({ useConfig: () => config }));

import { CalendarApp } from '../calendar-app';
import { makeEvent, client, store, setUp } from './helpers/calendar-page';

// The first render loads the whole page and is slow under load.
vi.setConfig({ testTimeout: 30000 });

beforeEach(() => setUp());

const sameDay = (a: Date, y: number, m: number, d: number) => a.getFullYear() === y && a.getMonth() === m && a.getDate() === d;

describe('the mini calendar (pim-p3-4)', () => {
  it('pages only itself with its arrows; a picked day moves the view', async () => {
    render(<CalendarApp />);
    const before = useCalendarStore.getState().selectedDate;
    const shown = () => Array.from(document.querySelectorAll<HTMLElement>('[data-mini-day]')).map((b) => b.dataset.miniDay!);
    const firstMonth = shown()[10].slice(0, 7);
    fireEvent.click(screen.getByRole('button', { name: 'mini_next_month' }));
    await waitFor(() => expect(shown()[10].slice(0, 7)).not.toBe(firstMonth));
    // The week on screen stays.
    expect(useCalendarStore.getState().selectedDate).toEqual(before);
    const target = shown()[10];
    fireEvent.click(document.querySelector<HTMLElement>(`[data-mini-day="${target}"]`)!);
    const [y, m, d] = target.split('-').map(Number);
    expect(sameDay(useCalendarStore.getState().selectedDate, y, m - 1, d)).toBe(true);
  });
});

describe('leaving the event editor (pim-p3-8)', () => {
  it.each(['cancel', 'escape'] as const)('returns to the grid from an editor opened on the card (%s), with the event focused', async (how) => {
    render(<CalendarApp />);
    fireEvent.click(screen.getAllByRole('button', { name: /Standup/ })[0]);
    fireEvent.click(await screen.findByRole('button', { name: 'events.edit' }));
    await screen.findByRole('dialog', { name: 'events.edit' });
    if (how === 'cancel') fireEvent.click(screen.getByRole('button', { name: 'form.cancel' }));
    else fireEvent.keyDown(window, { key: 'Escape' });
    // No panel showing the event, and no card for it either.
    await waitFor(() => expect(screen.queryByTestId('event-panel')).toBeNull());
    expect(screen.queryByRole('dialog', { name: 'Standup' })).toBeNull();
    await waitFor(() => expect((document.activeElement as HTMLElement | null)?.getAttribute('data-event-id')).toBe('e1'));
  });
});

describe('a sideways scroll in Day view (pim-p3-9)', () => {
  it('moves the selection, the address and the mini calendar to the day it rests on', async () => {
    setUp([makeEvent()], 'day');
    render(<CalendarApp />);
    fireEvent.click(screen.getByRole('button', { name: 'swipe-stub' }));
    await waitFor(() => expect(sameDay(useCalendarStore.getState().selectedDate, 2026, 9, 15)).toBe(true));
    await waitFor(() => expect(window.location.pathname).toContain('/calendar/day/2026-10-15'));
    expect(document.querySelector('[data-mini-day="2026-10-15"]')?.closest('[role="gridcell"]')?.getAttribute('aria-selected')).toBe('true');
  });
});

describe('an address with a view (#1727)', () => {
  it('shows the view of /calendar/<view>/<date> without replacing the picked one', async () => {
    setUp([makeEvent()], 'week');
    expect(JSON.parse(localStorage.getItem('calendar-storage')!).state.viewMode).toBe('week');
    render(<CalendarApp linkSegments={['month', '2026-10-12']} />);
    await waitFor(() => expect(useCalendarStore.getState().viewMode).toBe('month'));
    expect(JSON.parse(localStorage.getItem('calendar-storage')!).state.viewMode).toBe('week');
  });

  const views = ['month', 'week', 'day', 'agenda'] as const;
  describe.each([
    ['a stored view', 'week'],
    ['no stored view', null],
  ] as const)('on a direct load with %s', (_label, stored) => {
    it.each(views)('opens /calendar/%s/<date> in that view and keeps it in the address', async (view) => {
      setUp([makeEvent()], stored ?? 'month');
      if (!stored) localStorage.removeItem('calendar-storage');
      // A direct load: the session comes up after the page has rendered.
      useAuthStore.setState({ isAuthenticated: false, client: null } as never);
      window.history.replaceState(null, '', `/calendar/${view}/2027-02-10`);
      const writes: string[] = [];
      const original = History.prototype.replaceState;
      vi.spyOn(window.history, 'replaceState').mockImplementation((d, u, url) => { writes.push(String(url)); original.call(window.history, d, u, url); });
      render(<CalendarApp linkSegments={[view, '2027-02-10']} />);
      await new Promise((r) => setTimeout(r, 0));
      useAuthStore.setState({ isAuthenticated: true, client: client as never });
      await waitFor(() => expect(useCalendarStore.getState().viewMode).toBe(view));
      await waitFor(() => expect(window.location.pathname).toBe(`/calendar/${view}/2027-02-10`));
      vi.restoreAllMocks();
      // The address never shows another view or day on the way.
      expect(writes.filter((url) => url !== `/calendar/${view}/2027-02-10`)).toEqual([]);
      expect(sameDay(useCalendarStore.getState().selectedDate, 2027, 1, 10)).toBe(true);
    });
  });
});

describe('an address with a view, signed in without a client yet', () => {
  it('shows the view and day of the address from the device copy, and follows the view from then on', async () => {
    setUp([makeEvent()], 'week');
    // A start from the device's copy: signed in, the client still to come.
    useAuthStore.setState({ isAuthenticated: true, client: null } as never);
    window.history.replaceState(null, '', '/calendar/day/2027-02-10');
    render(<CalendarApp linkSegments={['day', '2027-02-10']} />);
    await waitFor(() => expect(useCalendarStore.getState().viewMode).toBe('day'));
    expect(sameDay(useCalendarStore.getState().selectedDate, 2027, 1, 10)).toBe(true);
    act(() => { useCalendarStore.getState().showViewMode('month'); });
    await waitFor(() => expect(window.location.pathname).toBe('/calendar/month/2027-02-10'));
  });
});

describe('an event without a title (pim-p3-12)', () => {
  it('saves from the full editor too, with an empty title', async () => {
    render(<CalendarApp />);
    fireEvent.keyDown(document.body, { key: 'n', code: 'KeyN' });
    const save = await screen.findByRole('button', { name: 'form.save' });
    expect(save).toBeEnabled();
    fireEvent.click(save);
    await waitFor(() => expect(store.createEvent).toHaveBeenCalledTimes(1));
    expect(store.createEvent.mock.calls[0][1]).toMatchObject({ title: '' });
  });
});
