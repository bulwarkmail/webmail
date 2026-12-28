import { createElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { SchedulingTimeline, useSchedulingAvailable } from '../scheduling-assistant';
import { useAuthStore } from '@/stores/auth-store';
import { useCalendarStore } from '@/stores/calendar-store';
import { useSettingsStore } from '@/stores/settings-store';
import type { IJMAPClient } from '@/lib/jmap/client-interface';
import type { BusyPeriod, Principal } from '@/lib/jmap/types';
import { availabilityWindow, setServerRefusesHiddenFreeBusy } from '@/lib/jmap/free-busy';

vi.mock('../free-busy-share-button', () => ({ FreeBusyShareButton: () => createElement('div', { 'data-testid': 'share-button' }) }));
// Messages as their key and values, and rich text with its tags filled in.
vi.mock('next-intl', () => {
  const t = (key: string, values?: Record<string, unknown>) => (values ? `${key}:${JSON.stringify(values)}` : key);
  const rich = (key: string, values: Record<string, (chunks: unknown) => React.ReactNode>) => createElement('span', null, `${key}:`, values.times?.(''));
  return { useTranslations: () => Object.assign(t, { rich }), useLocale: () => 'en' };
});

const DIRECTORY: Principal[] = [
  { id: 'me', type: 'individual', name: 'me', email: 'me@example.org' },
  { id: 'bob', type: 'individual', name: 'bob', email: 'bob@example.org' },
  { id: 'carol', type: 'individual', name: 'carol', email: 'carol@example.org' },
  { id: 'dan', type: 'individual', name: 'dan', email: 'dan@example.org' },
];

function fakeClient(periods: Record<string, BusyPeriod[]>, options: { mayGetAvailability?: boolean; refused?: string[] } = {}) {
  const calls: Array<{ ids: string[]; start: string }> = [];
  const client = {
    getUsername: () => 'me@example.org',
    getAccountId: () => 'me',
    supportsAvailability: () => true,
    mayGetAvailability: async () => options.mayGetAvailability ?? true,
    listPrincipals: async () => ({ principals: DIRECTORY, status: 'ok' }),
    getPrincipals: async () => DIRECTORY,
    getPrincipalsAvailability: async (ids: string[], start: Date) => {
      calls.push({ ids, start: start.toISOString() });
      return Object.fromEntries(ids.map((id) => [id, options.refused?.includes(id) ? { error: 'forbidden' } : { periods: periods[id] ?? [] }]));
    },
  };
  return { client: client as unknown as IJMAPClient, calls };
}

// The lookup asks for the machine's local days around the Berlin day, so the
// expected start depends on where the tests run.
const lookupStart = (dayStart: string, dayEnd: string) => availabilityWindow(new Date(dayStart), new Date(dayEnd)).start.toISOString();

const busy = (utcStart: string, utcEnd: string, busyStatus: BusyPeriod['busyStatus'] = 'confirmed'): BusyPeriod => ({ utcStart, utcEnd, busyStatus });

// Thursday 5 November 2026, 10:00-11:00 in Berlin.
const START = new Date('2026-11-05T09:00:00Z');
const END = new Date('2026-11-05T10:00:00Z');

const PEOPLE = [
  { name: 'Bob', email: 'bob@example.org' },
  { name: 'Carol', email: 'carol@example.org' },
  { name: 'Dan', email: 'dan@example.org', optional: true },
  { name: '', email: 'x@outside.com' },
];

function show(props: Partial<Parameters<typeof SchedulingTimeline>[0]> = {}) {
  const onPick = vi.fn();
  const view = render(createElement(SchedulingTimeline, { attendees: PEOPLE, start: START, end: END, onPick, ...props }));
  return { onPick, ...view };
}

const row = (key: string) => document.querySelector(`[data-row="${key}"]`) as HTMLElement;
const slot = () => document.querySelector('[data-slot-block]') as HTMLElement;
// The working hours (9 to 17) are 480px wide from x = 0: a pixel a minute, x = 0 at 09:00.
const at = (hour: number, minute = 0) => (hour - 9) * 60 + minute;
function layOut() {
  const hours = screen.getByTestId('scheduling-timeline-hours');
  vi.spyOn(hours, 'getBoundingClientRect').mockReturnValue({ left: 0, right: 480, width: 480, top: 0, bottom: 200, height: 200, x: 0, y: 0, toJSON: () => ({}) });
}

/** Lets the answers come in (a real macrotask), then runs the timeline's 250 ms lookup pause out on the fake clock. */
const answers = () => new Promise((resolve) => setImmediate(resolve));
// Each step in its own act(), so React renders and runs the effects that start the next.
async function settle() {
  await act(answers);
  await act(() => vi.advanceTimersByTimeAsync(250));
  await act(answers);
}

describe('SchedulingTimeline', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    useSettingsStore.setState({ timeZone: 'Europe/Berlin', calendarWorkingDays: [1, 2, 3, 4, 5], calendarDayStartHour: 9, calendarDayEndHour: 17, timeFormat: '24h' });
    useCalendarStore.setState({ calendars: [] } as never);
  });
  afterEach(() => {
    useAuthStore.setState({ client: null } as never);
    useSettingsStore.setState({ timeZone: 'auto' });
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('shows everyone’s busy time over the working hours of the event’s day, with one lookup for all of them', async () => {
    const { client, calls } = fakeClient({
      me: [busy('2026-11-05T07:00:00Z', '2026-11-05T08:00:00Z')], // 8-9, before the working hours
      bob: [busy('2026-11-05T12:00:00Z', '2026-11-05T13:00:00Z'), busy('2026-11-05T14:00:00Z', '2026-11-05T14:30:00Z', 'tentative')],
      dan: [busy('2026-11-05T15:00:00Z', '2026-11-05T16:00:00Z')],
    });
    useAuthStore.setState({ client } as never);
    show();
    await settle();
    expect(row('bob@example.org').getAttribute('data-row-state')).toBe('known');

    expect(screen.getByTestId('scheduling-timeline-hours').getAttribute('data-range-from')).toBe(String(9 * 60));
    expect(screen.getByTestId('scheduling-timeline-hours').getAttribute('data-range-to')).toBe(String(17 * 60));
    // Outside the hours shown: not drawn.
    expect(row('you').querySelectorAll('[data-busy]')).toHaveLength(0);
    expect(row('bob@example.org').querySelectorAll('[data-busy="busy"]')).toHaveLength(1);
    expect(row('bob@example.org').querySelectorAll('[data-busy="tentative"]')).toHaveLength(1);
    // No busy time and no calendar of hers in sight: can't tell free from not shared.
    expect(row('carol@example.org').getAttribute('data-row-state')).toBe('not_checked');
    expect(row('x@outside.com').getAttribute('data-row-state')).toBe('not_checked');
    expect(row('dan@example.org').className).toMatch(/opacity-50/);
    expect(screen.getByTestId('share-button')).toBeInTheDocument();
    expect(calls).toEqual([{ ids: ['me', 'bob', 'carol', 'dan'], start: lookupStart('2026-11-04T23:00:00Z', '2026-11-05T23:00:00Z') }]);
  });

  it('shows an empty day as known only when STALWART_VERSION says so and nobody is refused (#2218)', async () => {
    setServerRefusesHiddenFreeBusy(true);
    try {
      const { client: cleanClient } = fakeClient({});
      useAuthStore.setState({ client: cleanClient } as never);
      const first = show();
      await settle();
      expect(row('bob@example.org').getAttribute('data-row-state')).toBe('known');
      first.unmount();

      const { client: refusedClient } = fakeClient({}, { refused: ['carol'] });
      useAuthStore.setState({ client: refusedClient } as never);
      show();
      await settle();
      expect(row('bob@example.org').getAttribute('data-row-state')).toBe('not_checked');
      expect(row('carol@example.org').getAttribute('data-row-state')).toBe('not_checked');
    } finally {
      setServerRefusesHiddenFreeBusy(undefined);
    }
  });

  it('says who is busy and moves the event to one of the free times nearest it', async () => {
    const { client } = fakeClient({
      bob: [busy('2026-11-05T13:30:00Z', '2026-11-05T14:30:00Z')], // 14:30-15:30
      dan: [busy('2026-11-05T12:00:00Z', '2026-11-05T13:00:00Z')], // optional: doesn't count
    });
    useAuthStore.setState({ client } as never);
    // 14:00-15:00 in Berlin.
    const { onPick } = show({ attendees: [PEOPLE[0], PEOPLE[2]], start: new Date('2026-11-05T13:00:00Z'), end: new Date('2026-11-05T14:00:00Z') });

    await settle();
    const line = screen.getByTestId('scheduling-timeline-busy');
    expect(line.textContent).toBe('person_busy:{"name":"Bob","time":"14:30 – 15:30"}');
    expect(screen.getAllByTestId('scheduling-timeline-busy')).toHaveLength(1);
    // The free hours closest to 14:00, not the first ones of the day (a tie
    // goes to the earlier one: 12:30 over 15:30).
    const free = [...document.querySelectorAll('[data-free-start]')].map((b) => Number(b.getAttribute('data-free-start')));
    expect(free).toEqual([12 * 60 + 30, 13 * 60, 13 * 60 + 30]);
    fireEvent.click(document.querySelector(`[data-free-start="${13 * 60 + 30}"]`)!);
    expect(onPick).toHaveBeenCalledWith({ start: new Date('2026-11-05T12:30:00Z'), end: new Date('2026-11-05T13:30:00Z') });
  });

  it('says everyone is free when no one who counts is busy', async () => {
    const { client } = fakeClient({ bob: [busy('2026-11-05T14:00:00Z', '2026-11-05T15:00:00Z')] });
    useAuthStore.setState({ client } as never);
    show({ attendees: [PEOPLE[0]] });
    await settle();
    expect(screen.getByTestId('scheduling-timeline-all-free')).toHaveTextContent('all_free');
    expect(screen.queryByTestId('scheduling-timeline-busy')).toBeNull();
  });

  it('moves the event with a click, a drag and the arrow keys', async () => {
    const { client } = fakeClient({ bob: [busy('2026-11-05T14:00:00Z', '2026-11-05T15:00:00Z')] });
    useAuthStore.setState({ client } as never);
    const { onPick } = show({ attendees: [PEOPLE[0]] });
    await settle();
    expect(row('bob@example.org').getAttribute('data-row-state')).toBe('known');
    layOut();

    // A click at 14:05 puts the start at 14:00, keeping the hour.
    fireEvent.click(screen.getByTestId('scheduling-timeline-hours'), { clientX: at(14, 5) });
    expect(onPick).toHaveBeenLastCalledWith({ start: new Date('2026-11-05T13:00:00Z'), end: new Date('2026-11-05T14:00:00Z') });

    // Dragged by half an hour: drawn while it moves, handed on when it is let go.
    onPick.mockClear();
    fireEvent.pointerDown(slot(), { button: 0, pointerId: 1, clientX: at(10, 20) });
    fireEvent.pointerMove(slot(), { pointerId: 1, clientX: at(10, 50) });
    expect(slot().getAttribute('data-slot-start')).toBe('2026-11-05T09:30:00.000Z');
    expect(onPick).not.toHaveBeenCalled();
    fireEvent.pointerUp(slot(), { pointerId: 1, clientX: at(10, 50) });
    expect(onPick).toHaveBeenCalledWith({ start: new Date('2026-11-05T09:30:00Z'), end: new Date('2026-11-05T10:30:00Z') });

    // The system takes the pointer: the event goes back.
    onPick.mockClear();
    fireEvent.pointerDown(slot(), { button: 0, pointerId: 3, clientX: at(10, 20) });
    fireEvent.pointerMove(slot(), { pointerId: 3, clientX: at(10, 50) });
    fireEvent.pointerCancel(slot(), { pointerId: 3 });
    expect(slot().getAttribute('data-slot-start')).toBe(START.toISOString());
    expect(onPick).not.toHaveBeenCalled();

    // Its end dragged to 12:00.
    const handle = slot().querySelector('[data-slot-resize]')!;
    fireEvent.pointerDown(handle, { button: 0, pointerId: 2, clientX: at(11) });
    fireEvent.pointerMove(handle, { pointerId: 2, clientX: at(12) });
    fireEvent.pointerUp(handle, { pointerId: 2, clientX: at(12) });
    expect(onPick).toHaveBeenLastCalledWith({ start: START, end: new Date('2026-11-05T11:00:00Z') });

    // A quarter of an hour later, and a quarter of an hour longer.
    fireEvent.keyDown(slot(), { key: 'ArrowRight' });
    expect(onPick).toHaveBeenLastCalledWith({ start: new Date('2026-11-05T09:15:00Z'), end: new Date('2026-11-05T10:15:00Z') });
    fireEvent.keyDown(slot(), { key: 'ArrowRight', shiftKey: true });
    expect(onPick).toHaveBeenLastCalledWith({ start: START, end: new Date('2026-11-05T10:15:00Z') });
  });

  it('finds the next free time when the day has none', async () => {
    vi.setSystemTime(new Date('2026-11-02T08:00:00Z'));
    // Bob is busy all of Thursday's working hours.
    const { client } = fakeClient({ bob: [busy('2026-11-05T08:00:00Z', '2026-11-05T16:00:00Z')] });
    useAuthStore.setState({ client } as never);
    const { onPick } = show({ attendees: [PEOPLE[0]] });
    await settle();
    expect(screen.getByTestId('scheduling-timeline-none')).toBeInTheDocument();
    expect(document.querySelectorAll('[data-free-start]')).toHaveLength(0);
    fireEvent.click(screen.getByTestId('scheduling-timeline-find-next'));
    await settle();
    expect(onPick).toHaveBeenCalledTimes(1);
    // The first free hour after that day: Friday morning.
    const picked = onPick.mock.calls[0][0] as { start: Date; end: Date };
    expect(picked.start.toISOString().startsWith('2026-11-06')).toBe(true);
    expect(picked.end.getTime() - picked.start.getTime()).toBe(60 * 60 * 1000);
  });

  it('leaves the event where it is when the people changed before the next free time was found', async () => {
    vi.setSystemTime(new Date('2026-11-02T08:00:00Z'));
    const { client } = fakeClient({ bob: [busy('2026-11-05T08:00:00Z', '2026-11-05T16:00:00Z')] });
    useAuthStore.setState({ client } as never);
    const { onPick, rerender } = show({ attendees: [PEOPLE[0]] });
    await settle();
    expect(screen.getByTestId('scheduling-timeline-none')).toBeInTheDocument();
    // The search answers only when let go.
    const lookUp = client.getPrincipalsAvailability.bind(client);
    let release: () => void = () => {};
    const held = new Promise<void>((resolve) => { release = resolve; });
    (client as unknown as { getPrincipalsAvailability: typeof lookUp }).getPrincipalsAvailability = async (...args) => {
      await held;
      return lookUp(...args);
    };
    fireEvent.click(screen.getByTestId('scheduling-timeline-find-next'));
    rerender(createElement(SchedulingTimeline, { attendees: [PEOPLE[1]], start: START, end: END, onPick }));
    release();
    await settle();
    expect(onPick).not.toHaveBeenCalled();
  });

  it('offers the search again on a day left and come back to while it searched', async () => {
    vi.setSystemTime(new Date('2026-11-02T08:00:00Z'));
    const { client } = fakeClient({ bob: [busy('2026-11-05T08:00:00Z', '2026-11-05T16:00:00Z')] });
    useAuthStore.setState({ client } as never);
    const { onPick, rerender } = show({ attendees: [PEOPLE[0]] });
    await settle();
    expect(screen.getByTestId('scheduling-timeline-none')).toBeInTheDocument();
    const lookUp = client.getPrincipalsAvailability.bind(client);
    let release: () => void = () => {};
    const held = new Promise<void>((resolve) => { release = resolve; });
    (client as unknown as { getPrincipalsAvailability: typeof lookUp }).getPrincipalsAvailability = async (...args) => {
      await held;
      return lookUp(...args);
    };
    fireEvent.click(screen.getByTestId('scheduling-timeline-find-next'));
    const nextDay = (d: Date) => new Date(d.getTime() + 24 * 60 * 60 * 1000);
    rerender(createElement(SchedulingTimeline, { attendees: [PEOPLE[0]], start: nextDay(START), end: nextDay(END), onPick }));
    release();
    await settle();
    (client as unknown as { getPrincipalsAvailability: typeof lookUp }).getPrincipalsAvailability = lookUp;
    rerender(createElement(SchedulingTimeline, { attendees: [PEOPLE[0]], start: START, end: END, onPick }));
    await settle();
    expect(screen.getByTestId('scheduling-timeline-find-next')).toBeTruthy();
    expect(onPick).not.toHaveBeenCalled();
  });

  it('says so when the server refuses free/busy', async () => {
    const { client, calls } = fakeClient({}, { mayGetAvailability: false });
    useAuthStore.setState({ client } as never);
    show({ attendees: [PEOPLE[0]] });
    await settle();
    expect(screen.getByText('unavailable_on_server')).toBeInTheDocument();
    expect(screen.queryByTestId('scheduling-timeline-grid')).toBeNull();
    expect(calls).toHaveLength(0);
  });
});

describe('useSchedulingAvailable', () => {
  function Probe(props: { attendees: Array<{ name: string; email: string }>; start: Date | null; end: Date | null }) {
    return createElement('span', null, String(useSchedulingAvailable(props.attendees, props.start, props.end)));
  }
  afterEach(() => useAuthStore.setState({ client: null } as never));

  it('needs people, a valid time and a server that answers free/busy', () => {
    const { client } = fakeClient({});
    useAuthStore.setState({ client } as never);
    const bob = [PEOPLE[0]];
    const { container, rerender } = render(createElement(Probe, { attendees: bob, start: START, end: END }));
    expect(container.textContent).toBe('true');
    rerender(createElement(Probe, { attendees: [], start: START, end: END }));
    expect(container.textContent).toBe('false');
    rerender(createElement(Probe, { attendees: bob, start: END, end: START }));
    expect(container.textContent).toBe('false');
    useAuthStore.setState({ client: { ...client, supportsAvailability: () => false } } as never);
    rerender(createElement(Probe, { attendees: bob, start: START, end: END }));
    expect(container.textContent).toBe('false');
  });
});
