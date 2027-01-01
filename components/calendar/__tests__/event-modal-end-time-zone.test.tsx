import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EventModal } from '../event-modal';
import { useSettingsStore } from '@/stores/settings-store';
import { AUTO_TIME_ZONE, fromDisplayDate } from '@/lib/timezone';
import type { Calendar, CalendarEvent } from '@/lib/jmap/types';
import type { EventEditorState } from '@/lib/recurrence-series-changes';

// #2749: an event that ends in another zone than it starts in (JSCalendar
// endTimeZone), a flight from New York to London.

const slots = vi.hoisted(() => [] as { name: string; extraProps?: { eventData?: { start: string; end: string } } }[]);
vi.mock('@/components/plugins/plugin-slot', () => ({
  PluginSlot: (props: (typeof slots)[number]) => { slots.push(props); return null; },
}));

vi.mock('next-intl', () => ({
  useTranslations: () => (key: string, values?: Record<string, unknown>) => (values ? `${key}:${JSON.stringify(values)}` : key),
  useLocale: () => 'en',
  useFormatter: () => ({ dateTime: (d: Date | string) => String(d), relativeTime: (d: Date | string) => String(d), number: (n: number) => String(n) }),
}));

const RIGHTS = {
  mayReadFreeBusy: true, mayReadItems: true, mayWriteAll: true, mayWriteOwn: true,
  mayUpdatePrivate: true, mayRSVP: true, mayShare: true, mayDelete: true,
};
const calendars = [
  { id: 'cal', name: 'Work', color: '#123456', isDefault: true, myRights: RIGHTS },
] as unknown as Calendar[];

// 10:00 in New York on 10 December (UTC-5) to 22:00 in London (UTC): 15:00Z to 22:00Z.
const flight = {
  id: 'e1', uid: 'u1', '@type': 'Event', title: 'Flight to London', description: '',
  start: '2026-12-10T10:00:00', duration: 'PT7H', timeZone: 'America/New_York', endTimeZone: 'Europe/London',
  utcStart: '2026-12-10T15:00:00Z', utcEnd: '2026-12-10T22:00:00Z',
  showWithoutTime: false, calendarIds: { cal: true }, participants: null, alerts: null, recurrenceRules: null,
} as unknown as CalendarEvent;
const { endTimeZone: _none, ...meeting } = flight;
const newYork = { ...meeting, title: 'Call', duration: 'PT1H', utcEnd: '2026-12-10T16:00:00Z' } as unknown as CalendarEvent;

function editor(event: CalendarEvent | null, extra: Partial<Parameters<typeof EventModal>[0]> = {}) {
  const onSave = vi.fn().mockResolvedValue(undefined);
  const onDraftChange = vi.fn();
  const view = render(<EventModal event={event} startInEditMode calendars={calendars} onSave={onSave} onClose={vi.fn()} onDraftChange={onDraftChange} {...extra} />);
  return { onSave, onDraftChange, view };
}

async function save(onSave: ReturnType<typeof vi.fn>): Promise<{ data: Partial<CalendarEvent>; state: EventEditorState }> {
  fireEvent.click(screen.getByText('form.save'));
  await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
  return { data: onSave.mock.calls[0][0], state: onSave.mock.calls[0][2] };
}

/** The end zone is offered beside the start zone's picker. */
const offerEndZone = () => fireEvent.click(screen.getByTestId('event-time-zone'));

const field = (label: string) => screen.getByLabelText(label) as HTMLInputElement;

async function pickZone(city: string) {
  const search = await screen.findByRole('combobox', { name: 'time_zone_search' });
  fireEvent.change(search, { target: { value: city } });
  fireEvent.click(await screen.findByRole('option', { name: new RegExp(`^${city}`) }));
}

beforeEach(() => useSettingsStore.setState({ timeZone: 'Europe/Berlin' }));
beforeEach(() => { Element.prototype.scrollIntoView = vi.fn(); });
afterEach(() => useSettingsStore.setState({ timeZone: AUTO_TIME_ZONE }));

describe('an event without an end zone', () => {
  it('looks as before, and offers a different end zone once the start zone was clicked', () => {
    editor(newYork);
    expect(screen.queryByTestId('event-end-time-zone-add')).toBeNull();
    expect(screen.queryByTestId('event-end-time-zone')).toBeNull();
    expect(screen.queryByTestId('event-end-time-zone-clear')).toBeNull();
    expect(field('form.end_time').value).toBe('11:00');
    offerEndZone();
    expect(screen.getByTestId('event-end-time-zone-add').textContent).toBe('different_end_time_zone');
  });

  it('opens one zone picker at a time', () => {
    editor(newYork);
    offerEndZone();
    fireEvent.click(screen.getByTestId('event-end-time-zone-add'));
    expect(screen.getAllByRole('combobox', { name: 'time_zone_search' })).toHaveLength(1);
    expect(document.querySelector('[aria-label="end_time_zone: New York"]')).toBeTruthy();
    offerEndZone();
    expect(document.querySelector('[aria-label="end_time_zone: New York"]')).toBeNull();
    expect(document.querySelector('[aria-label="time_zone: New York"]')).toBeTruthy();
  });

  it('sends no end zone when the link was not touched', async () => {
    const { onSave } = editor(newYork);
    fireEvent.change(field('form.title'), { target: { value: 'Call, room 2' } });
    const { data, state } = await save(onSave);
    expect('endTimeZone' in data).toBe(false);
    expect(state.endTimeZoneChanged).toBeUndefined();
  });

  it('opens a picker that starts at the start zone, and saves the flight in two zones', async () => {
    const { onSave } = editor(null, { defaultDate: new Date(2026, 11, 10, 16, 0), defaultEndDate: new Date(2026, 11, 10, 17, 0) });
    fireEvent.click(screen.getByRole('button', { name: /^time_zone_line:/ }));
    await pickZone('New York');
    expect(field('form.start_time').value).toBe('16:00');
    fireEvent.change(field('form.start_time'), { target: { value: '10:00' } });
    fireEvent.click(screen.getByTestId('event-end-time-zone-add'));
    expect(screen.getByRole('combobox', { name: 'time_zone_search' })).toBeTruthy();
    expect(document.querySelector('[aria-label="end_time_zone: New York"]')).toBeTruthy();
    await pickZone('London');
    // The end stays the same moment: 11:00 in New York is 16:00 in London.
    expect(field('form.end_time').value).toBe('16:00');
    fireEvent.change(field('form.end_time'), { target: { value: '22:00' } });
    // Not run into the next day: 22:00 in London is after 10:00 in New York.
    expect(screen.queryByLabelText('form.end_date')).toBeNull();
    const { data, state } = await save(onSave);
    expect(data).toMatchObject({
      start: '2026-12-10T10:00:00', timeZone: 'America/New_York', endTimeZone: 'Europe/London', duration: 'PT7H',
    });
    expect(fromDisplayDate(state.when.end).toISOString()).toBe('2026-12-10T22:00:00.000Z');
  });

  it('picking the start zone as the end zone is no end zone', async () => {
    const { onSave } = editor(newYork);
    offerEndZone();
    fireEvent.click(screen.getByTestId('event-end-time-zone-add'));
    await pickZone('New York');
    // The picker is gone: the focus stays in the form, on the start's zone.
    expect(document.activeElement).toBe(screen.getByTestId('event-time-zone'));
    expect(screen.queryByTestId('event-end-time-zone')).toBeNull();
    fireEvent.change(field('form.title'), { target: { value: 'Call, room 2' } });
    const { data } = await save(onSave);
    expect('endTimeZone' in data).toBe(false);
  });
});

describe('an event with an end zone', () => {
  it('shows the end on the end zone clock with its city', () => {
    editor(flight);
    expect(field('form.start_time').value).toBe('10:00');
    expect(field('form.end_time').value).toBe('22:00');
    const chip = screen.getByTestId('event-end-time-zone');
    expect(chip.getAttribute('aria-label')).toBe('end_time_zone_line:{"zone":"London"}');
    expect(chip.textContent).toBe('London');
    expect(screen.getByTestId('event-end-time-zone-clear').getAttribute('aria-label')).toBe('use_start_time_zone');
    expect(screen.queryByTestId('event-end-time-zone-add')).toBeNull();
  });

  it('gives a meeting link plugin both ends on one clock', () => {
    slots.length = 0;
    editor(flight);
    const { eventData } = slots.filter((s) => s.name === 'calendar-event-actions').pop()!.extraProps!;
    // 22:00 in London is 17:00 in New York: seven hours, as the flight lasts.
    expect(eventData).toMatchObject({ start: '2026-12-10T10:00', end: '2026-12-10T17:00' });
  });

  it("gives the user's times through each zone", () => {
    editor(flight);
    // 15:00Z and 22:00Z in Berlin.
    expect(screen.getByText(/^your_time:/).textContent).toBe('your_time:{"times":"16:00–23:00"}');
  });

  it('shows the your-time line when only the end zone differs from the user zone', () => {
    useSettingsStore.setState({ timeZone: 'America/New_York' });
    editor(flight);
    expect(screen.getByText(/^your_time:/).textContent).toBe('your_time:{"times":"10:00–17:00"}');
  });

  it('saves an unchanged flight without the end zone', async () => {
    const { onSave } = editor(flight);
    fireEvent.change(field('form.title'), { target: { value: 'Flight to London, seat 3A' } });
    const { data, state } = await save(onSave);
    expect('endTimeZone' in data).toBe(false);
    expect(data).toMatchObject({ duration: 'PT7H', timeZone: 'America/New_York' });
    expect(state.endTimeZoneChanged).toBeUndefined();
  });

  it('keeps the length when the start moves, the end on its own clock', async () => {
    const { onSave } = editor(flight);
    fireEvent.change(field('form.start_time'), { target: { value: '11:00' } });
    expect(field('form.end_time').value).toBe('23:00');
    const { data } = await save(onSave);
    expect(data).toMatchObject({ start: '2026-12-10T11:00:00', duration: 'PT7H' });
  });

  it('runs an end before the start into the next day', () => {
    editor({ ...flight, start: '2026-12-10T22:00:00', utcStart: '2026-12-11T03:00:00Z', utcEnd: '2026-12-11T10:00:00Z' } as CalendarEvent);
    expect(field('form.end_date').value).toBe('12/11/2026');
    fireEvent.change(field('form.end_date'), { target: { value: '2026-12-10' } });
    fireEvent.change(field('form.end_time'), { target: { value: '09:00' } });
    // 09:00 in London on the 10th is before 22:00 in New York on the 10th.
    expect(field('form.end_date').value).toBe('12/11/2026');
  });

  it('lands on the start day over the date line, not the day before', async () => {
    // 11:00 in Sydney on 10 December is 16:00 on the 9th in Los Angeles.
    const { onSave } = editor({
      ...flight, start: '2026-12-10T11:00:00', duration: 'PT1H', timeZone: 'Australia/Sydney', endTimeZone: 'America/Los_Angeles',
      utcStart: '2026-12-10T00:00:00Z', utcEnd: '2026-12-10T01:00:00Z',
    } as CalendarEvent);
    expect(field('form.end_date').value).toBe('12/09/2026');
    fireEvent.change(field('form.end_time'), { target: { value: '06:00' } });
    const { data } = await save(onSave);
    // 06:00 on the 10th there, 14 hours later, instead of an end before the start.
    expect(data).toMatchObject({ start: '2026-12-10T11:00:00', duration: 'PT14H' });
  });

  it('keeps the length when another start zone would put the end before the start', async () => {
    const { onSave } = editor({
      ...flight, start: '2026-12-10T16:00:00', duration: 'PT1H', timeZone: 'Europe/Berlin',
      utcStart: '2026-12-10T15:00:00Z', utcEnd: '2026-12-10T16:00:00Z',
    } as CalendarEvent);
    fireEvent.click(screen.getByTestId('event-time-zone'));
    await pickZone('New York');
    // 17:00 in New York.
    expect(field('form.end_time').value).toBe('22:00');
    const { data } = await save(onSave);
    expect(data).toMatchObject({ start: '2026-12-10T16:00:00', timeZone: 'America/New_York', duration: 'PT1H' });
  });

  it('"Use start time zone" removes it, keeping the end where it was', async () => {
    const { onSave } = editor(flight);
    fireEvent.click(screen.getByTestId('event-end-time-zone-clear'));
    expect(screen.queryByTestId('event-end-time-zone')).toBeNull();
    expect(document.activeElement).toBe(screen.getByTestId('event-time-zone'));
    // 22:00 in London is 17:00 in New York.
    expect(field('form.end_time').value).toBe('17:00');
    const { data, state } = await save(onSave);
    expect(data).toMatchObject({ endTimeZone: null, timeZone: 'America/New_York', duration: 'PT7H' });
    expect(state.endTimeZoneChanged).toBe(true);
  });

  it('the picker offers "Use start time zone" too', async () => {
    const { onSave } = editor(flight);
    fireEvent.click(screen.getByTestId('event-end-time-zone'));
    expect(await screen.findByRole('combobox', { name: 'time_zone_search' })).toBeTruthy();
    fireEvent.click(screen.getByTestId('event-end-time-zone-picker-clear'));
    expect(screen.queryByRole('combobox', { name: 'time_zone_search' })).toBeNull();
    const { data } = await save(onSave);
    expect(data.endTimeZone).toBeNull();
  });

  it('another end zone is a change of the time', async () => {
    const { onSave } = editor(flight);
    fireEvent.click(screen.getByTestId('event-end-time-zone'));
    await pickZone('Paris');
    // The same moment on the clock in Paris.
    expect(field('form.end_time').value).toBe('23:00');
    const { data, state } = await save(onSave);
    expect(data).toMatchObject({ endTimeZone: 'Europe/Paris', duration: 'PT7H' });
    expect(state.endTimeZoneChanged).toBe(true);
  });

  it('a start moved to the end zone leaves it none', async () => {
    const { onSave } = editor(flight);
    fireEvent.click(screen.getByRole('button', { name: /^time_zone_line:/ }));
    await pickZone('London');
    const { data } = await save(onSave);
    expect(data).toMatchObject({ timeZone: 'Europe/London', endTimeZone: null });
  });

  it('a copy keeps it', async () => {
    const onSave = vi.fn().mockResolvedValue(undefined);
    render(<EventModal event={null} copyOf={flight} startInEditMode calendars={calendars} onSave={onSave} onClose={vi.fn()} />);
    expect(screen.getByTestId('event-end-time-zone').textContent).toBe('London');
    const { data } = await save(onSave);
    expect(data).toMatchObject({ timeZone: 'America/New_York', endTimeZone: 'Europe/London', duration: 'PT7H' });
  });
});

describe('changes to the end zone', () => {
  it('make the form dirty, and Undo restores them', async () => {
    const { onDraftChange, view } = editor(flight);
    expect(onDraftChange).not.toHaveBeenCalledWith(expect.objectContaining({ fields: expect.anything() }));
    fireEvent.click(screen.getByTestId('event-end-time-zone-clear'));
    const draft = onDraftChange.mock.calls.map(([d]) => d).filter(Boolean).pop();
    expect(draft.fields.endTimeZone).toBeNull();
    view.unmount();
    // Undo opens the form again with what it held.
    render(<EventModal event={flight} startInEditMode calendars={calendars} onSave={vi.fn()} onClose={vi.fn()} restore={draft} />);
    expect(screen.queryByTestId('event-end-time-zone')).toBeNull();
    expect(field('form.end_time').value).toBe('17:00');
  });

  it('Undo of a picked end zone brings it back', () => {
    const { onDraftChange, view } = editor(newYork);
    offerEndZone();
    fireEvent.click(screen.getByTestId('event-end-time-zone-add'));
    return pickZone('London').then(() => {
      const draft = onDraftChange.mock.calls.map(([d]) => d).filter(Boolean).pop();
      expect(draft.fields.endTimeZone).toBe('Europe/London');
      view.unmount();
      render(<EventModal event={newYork} startInEditMode calendars={calendars} onSave={vi.fn()} onClose={vi.fn()} restore={draft} />);
      expect(screen.getByTestId('event-end-time-zone').textContent).toBe('London');
    });
  });
});

describe('all-day and floating events', () => {
  it('do not offer an end zone', () => {
    editor({ ...newYork, timeZone: null, utcStart: undefined, utcEnd: undefined } as unknown as CalendarEvent);
    expect(screen.queryByTestId('event-end-time-zone-add')).toBeNull();
  });

  it('an all-day save drops the end zone, and timed again starts without', async () => {
    const { onSave } = editor(flight);
    fireEvent.click(screen.getByLabelText('events.all_day'));
    expect(screen.queryByTestId('event-end-time-zone')).toBeNull();
    expect(screen.queryByTestId('event-end-time-zone-add')).toBeNull();
    const { data } = await save(onSave);
    expect(data).toMatchObject({ showWithoutTime: true, timeZone: null, endTimeZone: null });
  });

  it('a new all-day event sends none', async () => {
    const { onSave } = editor(null, { defaultDate: new Date(2026, 11, 10), defaultAllDay: true });
    expect(screen.queryByTestId('event-end-time-zone-add')).toBeNull();
    const { data } = await save(onSave);
    expect('endTimeZone' in data).toBe(false);
  });

  it('switching all day off again starts without an end zone', () => {
    editor(flight);
    fireEvent.click(screen.getByLabelText('events.all_day'));
    fireEvent.click(screen.getByLabelText('events.all_day'));
    expect(screen.queryByTestId('event-end-time-zone')).toBeNull();
    offerEndZone();
    expect(screen.getByTestId('event-end-time-zone-add')).toBeTruthy();
  });
});

describe('the summary of an event with an end zone', () => {
  it('shows each end on its own clock with its city, and the user times', () => {
    render(<EventModal event={flight} calendars={calendars} onSave={vi.fn()} onClose={vi.fn()} />);
    expect(screen.getByTestId('event-zone-times').textContent)
      .toBe('zone_times:{"times":"10:00 New York – 22:00","zone":"London","local":"16:00–23:00"}');
  });
});
