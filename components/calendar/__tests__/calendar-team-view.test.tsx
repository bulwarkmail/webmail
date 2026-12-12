import { createElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { CalendarTeamView } from '../calendar-team-view';
import { useAuthStore } from '@/stores/auth-store';
import { useCalendarStore } from '@/stores/calendar-store';
import { useSettingsStore } from '@/stores/settings-store';
import type { IJMAPClient } from '@/lib/jmap/client-interface';
import type { BusyPeriod, Principal } from '@/lib/jmap/types';
import { availabilityWindow } from '@/lib/jmap/free-busy';

vi.mock('../free-busy-share-button', () => ({ FreeBusyShareButton: () => createElement('div', { 'data-testid': 'share-button' }) }));
// Messages as their key and values.
vi.mock('next-intl', () => {
  const t = (key: string, values?: Record<string, unknown>) => (values ? `${key}:${JSON.stringify(values)}` : key);
  return { useTranslations: () => t, useLocale: () => 'en' };
});

const DIRECTORY: Principal[] = [
  { id: 'me', type: 'individual', name: 'me', email: 'me@example.org' },
  { id: 'bob', type: 'individual', name: 'bob', email: 'bob@example.org' },
  { id: 'carol', type: 'individual', name: 'carol', email: 'carol@example.org' },
  { id: 'dan', type: 'individual', name: 'dan', email: 'dan@example.org' },
];

function fakeClient(periods: Record<string, BusyPeriod[]>, options: { mayGetAvailability?: boolean } = {}) {
  const calls: Array<{ ids: string[]; start: string; end: string }> = [];
  const client = {
    getUsername: () => 'me@example.org',
    getAccountId: () => 'me',
    supportsAvailability: () => true,
    mayGetAvailability: async () => options.mayGetAvailability ?? true,
    listPrincipals: async () => ({ principals: DIRECTORY, status: 'ok' }),
    getPrincipals: async () => DIRECTORY,
    getPrincipalsAvailability: async (ids: string[], start: Date, end: Date) => {
      calls.push({ ids, start: start.toISOString(), end: end.toISOString() });
      return Object.fromEntries(ids.map((id) => [id, { periods: periods[id] ?? [] }]));
    },
  };
  return { client: client as unknown as IJMAPClient, calls };
}

// The lookup asks for the machine's local days around the Berlin ones, so
// the expected window depends on where the tests run.
const lookupWindow = (start: string, end: string) => {
  const days = availabilityWindow(new Date(start), new Date(end));
  return { start: days.start.toISOString(), end: days.end.toISOString() };
};

const busy = (utcStart: string, utcEnd: string, busyStatus: BusyPeriod['busyStatus'] = 'confirmed'): BusyPeriod => ({ utcStart, utcEnd, busyStatus });

const ACCOUNT = 'account-a';

const TEAM = [
  { name: 'Bob', email: 'bob@example.org' },
  { name: 'Carol', email: 'carol@example.org' },
  { name: 'Dan', email: 'dan@example.org' },
];

// Wednesday 4 November 2026; its week runs from Monday 2 to Sunday 8 November.
const WEDNESDAY = new Date(2026, 10, 4);
const MONDAY = 0;
const THURSDAY = 3;
const FRIDAY = 4;

const row = (key: string) => document.querySelector(`[data-row="${key}"]`) as HTMLElement;
const day = (key: string, index: number) => row(key).querySelectorAll('td')[index];
const awayCounts = () => [...document.querySelectorAll('[data-away-count]')].map((cell) => cell.getAttribute('data-away-count'));

describe('CalendarTeamView', () => {
  beforeEach(() => {
    useSettingsStore.setState({ timeZone: 'Europe/Berlin', firstDayOfWeek: 1, calendarWorkingDays: [1, 2, 3, 4, 5], calendarDayStartHour: 9, calendarDayEndHour: 17, timeFormat: '24h' });
    useAuthStore.setState({ activeAccountId: ACCOUNT } as never);
    useCalendarStore.setState({ calendars: [], teamMembers: { [ACCOUNT]: TEAM, 'other-account': [{ name: 'Zoe', email: 'zoe@example.org' }] }, teamRange: 'week' } as never);
  });
  afterEach(() => {
    useAuthStore.setState({ client: null, activeAccountId: null } as never);
    useSettingsStore.setState({ timeZone: 'auto' });
    useCalendarStore.setState({ teamMembers: {}, teamRange: 'week' } as never);
  });

  it('shows who is away on each day of the week and how many are away at once, with one lookup for everyone', async () => {
    const { client, calls } = fakeClient({
      // Maybe away on Friday: tentative over all of the day hours.
      me: [busy('2026-11-06T08:00:00Z', '2026-11-06T16:00:00Z', 'tentative')],
      // On holiday Thursday and Friday.
      bob: [busy('2026-11-04T23:00:00Z', '2026-11-06T23:00:00Z', 'unavailable')],
      // Busy from 9 to 17 on Thursday.
      carol: [busy('2026-11-05T08:00:00Z', '2026-11-05T16:00:00Z')],
      // A meeting on Monday morning.
      dan: [busy('2026-11-02T09:00:00Z', '2026-11-02T10:00:00Z')],
    });
    useAuthStore.setState({ client } as never);
    render(createElement(CalendarTeamView, { selectedDate: WEDNESDAY }));
    await waitFor(() => expect(row('bob@example.org').getAttribute('data-row-state')).toBe('known'));

    // Another account's team isn't this one's.
    expect(row('zoe@example.org')).toBeNull();
    expect(day('bob@example.org', THURSDAY).getAttribute('data-status')).toBe('away');
    expect(day('bob@example.org', FRIDAY).getAttribute('data-status')).toBe('away');
    expect(day('carol@example.org', THURSDAY).getAttribute('data-status')).toBe('away');
    expect(day('carol@example.org', FRIDAY).getAttribute('data-status')).toBe('free');
    expect(day('dan@example.org', MONDAY).getAttribute('data-status')).toBe('partly');
    expect(day('you', FRIDAY).getAttribute('data-status')).toBe('away-tentative');
    expect(awayCounts()).toEqual(['0', '0', '0', '2', '2', '0', '0']);
    // Two or more away on one day: the count stands out.
    expect(document.querySelectorAll('[data-away-count]')[THURSDAY].className).toMatch(/text-destructive/);
    expect(document.querySelectorAll('[data-away-count]')[MONDAY].className).not.toMatch(/text-destructive/);
    expect(calls).toEqual([{ ids: ['me', 'bob', 'carol', 'dan'], ...lookupWindow('2026-11-01T23:00:00Z', '2026-11-08T23:00:00Z') }]);
  });

  it('shows every day of the month and looks the month up at once', async () => {
    useCalendarStore.setState({ teamRange: 'month' } as never);
    const { client, calls } = fakeClient({ bob: [busy('2026-11-30T08:00:00Z', '2026-11-30T16:00:00Z')] });
    useAuthStore.setState({ client } as never);
    render(createElement(CalendarTeamView, { selectedDate: WEDNESDAY }));
    await waitFor(() => expect(row('bob@example.org').getAttribute('data-row-state')).toBe('known'));

    expect(row('bob@example.org').querySelectorAll('td')).toHaveLength(30);
    expect(day('bob@example.org', 29).getAttribute('data-status')).toBe('away');
    expect(calls).toEqual([{ ids: ['me', 'bob', 'carol', 'dan'], ...lookupWindow('2026-10-31T23:00:00Z', '2026-11-30T23:00:00Z') }]);
  });

  it('marks people it can’t tell free from not shared, like the event editor does', async () => {
    const { client } = fakeClient({ bob: [busy('2026-11-02T09:00:00Z', '2026-11-02T10:00:00Z')] });
    useAuthStore.setState({ client } as never);
    render(createElement(CalendarTeamView, { selectedDate: WEDNESDAY }));
    await waitFor(() => expect(row('bob@example.org').getAttribute('data-row-state')).toBe('known'));

    expect(row('carol@example.org').getAttribute('data-row-state')).toBe('not_checked');
    expect(day('carol@example.org', MONDAY).hasAttribute('data-status')).toBe(false);
    expect(screen.getByText('unknown_note')).toBeInTheDocument();
  });

  it('starts with the field for people when the account has none, and adds whoever is typed in', async () => {
    useCalendarStore.setState({ teamMembers: { 'other-account': TEAM } } as never);
    const { client, calls } = fakeClient({});
    useAuthStore.setState({ client } as never);
    render(createElement(CalendarTeamView, { selectedDate: WEDNESDAY }));

    expect(screen.getByText('empty_title')).toBeInTheDocument();
    const field = screen.getByLabelText('add_people');
    fireEvent.change(field, { target: { value: 'Bob@Example.org' } });
    fireEvent.keyDown(field, { key: 'Enter' });

    expect(useCalendarStore.getState().teamMembers).toEqual({ [ACCOUNT]: [{ name: '', email: 'bob@example.org' }], 'other-account': TEAM });
    await waitFor(() => expect(row('bob@example.org').getAttribute('data-row-state')).toBe('not_checked'));
    expect(calls).toHaveLength(1);
  });

  it('says so when the server doesn’t answer free/busy for this user', async () => {
    const { client, calls } = fakeClient({}, { mayGetAvailability: false });
    useAuthStore.setState({ client } as never);
    render(createElement(CalendarTeamView, { selectedDate: WEDNESDAY }));

    expect(await screen.findByText('unavailable_on_server')).toBeInTheDocument();
    expect(screen.queryByTestId('team-availability-grid')).toBeNull();
    expect(calls).toHaveLength(0);
  });
});
