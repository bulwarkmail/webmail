import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Calendar, CalendarEvent } from '@/lib/jmap/types';
import type { InstalledPlugin } from '@/lib/plugin-types';
import { register as registerActive, deregister as deregisterActive } from '@/lib/plugin-sandbox/registry';
import { dispatchApiCall } from '@/lib/plugin-sandbox/host-api';
import { resetActions } from '@/lib/plugin-sandbox/actions';
import { EventModal } from '../event-modal';

const RIGHTS = {
  mayReadFreeBusy: true, mayReadItems: true, mayWriteAll: true, mayWriteOwn: true,
  mayUpdatePrivate: true, mayRSVP: true, mayShare: true, mayDelete: true,
};
const calendar = (extra: Partial<Calendar> = {}) =>
  ({ id: 'cal', name: 'Team', color: '#123456', isDefault: true, myRights: RIGHTS, ...extra }) as unknown as Calendar;
const field = (label: string) => screen.getByLabelText(label) as HTMLInputElement;

afterEach(() => {
  deregisterActive('jitsi');
  resetActions();
});

describe('the calendar an event goes to', () => {
  it.each([
    ['is named when it is the only one and someone else\'s', true, 1],
    ['goes without saying when it is the only one and one\'s own', false, 0],
  ])('%s (#2520)', (_case, isShared, fields) => {
    render(<EventModal calendars={[calendar({ isShared })]} onSave={vi.fn()} onClose={vi.fn()} defaultDate={new Date(2026, 8, 3, 9, 0)} />);
    expect(screen.queryAllByLabelText('form.calendar_select')).toHaveLength(fields);
  });
});

describe('an event opened from its link', () => {
  it('has the buttons plugins add to an event (#2520)', async () => {
    const plugin = {
      id: 'jitsi', name: 'Jitsi', version: '1.0.0', author: '', description: '', type: 'hook', entrypoint: 'index.js',
      permissions: ['ui:calendar-action'], grantedPermissions: ['ui:calendar-action'],
      enabled: true, status: 'running', settings: {}, managed: true,
    } as unknown as InstalledPlugin;
    registerActive({ plugin, code: '', tier: 'untrusted', background: { invokeHook: vi.fn() }, slotOffers: [], hookDisposables: [] } as never);
    await dispatchApiCall(plugin, 'ui.setActions', ['calendar-event-detail', [{ id: 'join', label: 'Join as moderator', hasMeetingLink: 'https://meet.example.com/' }]]);
    const event = {
      id: 'e1', uid: 'u1', title: 'Standup', start: '2026-09-03T09:00:00', duration: 'PT1H', timeZone: 'Europe/Berlin', calendarIds: { cal: true },
      virtualLocations: { v: { uri: 'https://meet.example.com/standup' } },
    } as unknown as CalendarEvent;
    render(<EventModal event={event} calendars={[calendar()]} onSave={vi.fn()} onClose={vi.fn()} />);
    expect(screen.getByRole('button', { name: 'Join as moderator' })).toBeInTheDocument();
  });
});

describe('a new length set on the night of the clock change', () => {
  it.each([
    ['this', 'short_this_event', 'PT2H'],
    ['all', 'all_events', 'PT3H'],
  ])('is counted for the occurrences it is for: %s (#2520)', async (_scope, option, expected) => {
    const occurrence = {
      id: 'e1', uid: 'u1', title: 'Night shift', start: '2026-03-29T01:00:00', duration: 'PT4H', timeZone: 'Europe/Berlin',
      calendarIds: { cal: true }, recurrenceId: '2026-03-29T01:00:00',
      recurrenceRules: [{ '@type': 'RecurrenceRule', frequency: 'daily' }],
    } as unknown as CalendarEvent;
    const onSave = vi.fn();
    render(<EventModal event={occurrence} calendars={[calendar()]} onSave={onSave} onClose={vi.fn()} startInEditMode />);
    const end = field('form.end_time');
    fireEvent.change(end, { target: { value: '04:00' } });
    fireEvent.blur(end);
    fireEvent.click(await screen.findByText(option));
    const save = { short_this_event: 'save_this_event', all_events: 'save_all_events' }[option]!;
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: save })); });
    await waitFor(() => expect(onSave).toHaveBeenCalled());
    expect(onSave.mock.calls[0][0].duration).toBe(expected);
  });

  it.each([
    ['forward', '2026-03-29T01:00:00', 'PT2H'],
    ['back', '2026-10-25T01:00:00', 'PT4H'],
  ])('counts on the clock when a single event on the night clocks go %s becomes a series', async (_night, start, singleDuration) => {
    const single = {
      id: 'e1', uid: 'u1', title: 'Night shift', start, duration: singleDuration, timeZone: 'Europe/Berlin',
      calendarIds: { cal: true },
    } as unknown as CalendarEvent;
    const onSave = vi.fn();
    render(<EventModal event={single} calendars={[calendar()]} onSave={onSave} onClose={vi.fn()} startInEditMode />);
    fireEvent.change(field('recurrence.title'), { target: { value: 'weekly' } });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'form.save' })); });
    await waitFor(() => expect(onSave).toHaveBeenCalled());
    expect(onSave.mock.calls[0][0].duration).toBe('PT3H');
  });
});
