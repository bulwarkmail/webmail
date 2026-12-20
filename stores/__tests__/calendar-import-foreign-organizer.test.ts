import { describe, it, expect, vi, beforeEach } from 'vitest';
import { useCalendarStore } from '../calendar-store';
import { clearAllHooks } from '@/lib/plugin-hooks';
import type { IJMAPClient } from '@/lib/jmap/client-interface';
import type { CalendarEvent } from '@/lib/jmap/types';

// A ticket file names the box office as organizer and does not invite the
// user. Imported as is, Stalwart stores it as someone else's event
// (isOrigin false) and the editor locks its guests.

function fakeClient() {
  return {
    getCalendarEvents: vi.fn().mockResolvedValue([]),
    queryAllCalendarEvents: vi.fn().mockResolvedValue([]),
    batchCreateCalendarEvents: vi.fn(async (batch: unknown[]) => ({
      created: batch.map((_, i) => ({ id: `imp-${i}` })), failed: [], notCreated: {},
    })),
  } as unknown as IJMAPClient;
}

const ticket = {
  uid: 'ticket@cinema.example', title: 'Film', start: '2026-12-21T20:00:00', timeZone: 'Europe/Berlin', duration: 'PT2H',
  organizerCalendarAddress: 'mailto:box-office@cinema.example',
  participants: { org: { '@type': 'Participant', calendarAddress: 'mailto:box-office@cinema.example', roles: { owner: true } } },
} as unknown as Partial<CalendarEvent>;

const invitation = {
  uid: 'meeting@work.example', title: 'Meeting', start: '2026-12-22T10:00:00', timeZone: 'Europe/Berlin', duration: 'PT1H',
  organizerCalendarAddress: 'mailto:boss@work.example',
  participants: {
    org: { '@type': 'Participant', calendarAddress: 'mailto:boss@work.example', roles: { owner: true } },
    me: { '@type': 'Participant', calendarAddress: 'mailto:me@example.com', roles: { attendee: true }, participationStatus: 'needs-action' },
  },
} as unknown as Partial<CalendarEvent>;

async function importBatch(events: Partial<CalendarEvent>[], options?: { userEmails?: string[] }) {
  const client = fakeClient();
  await useCalendarStore.getState().importEvents(client, events, 'c1', options);
  return vi.mocked(client.batchCreateCalendarEvents).mock.calls[0][0];
}

beforeEach(() => {
  clearAllHooks();
  useCalendarStore.getState().clearState();
  useCalendarStore.setState({ events: [], calendars: [], error: null, dateRange: null });
});

describe('importEvents with the user\'s addresses', () => {
  it('imports a published event the user was not invited to as the user\'s own', async () => {
    const [sent] = await importBatch([ticket], { userEmails: ['me@example.com'] });
    expect(sent).not.toHaveProperty('organizerCalendarAddress');
    expect(sent).not.toHaveProperty('participants');
    expect(sent).toMatchObject({ uid: 'ticket@cinema.example', title: 'Film', duration: 'PT2H' });
  });

  it('drops the organizer and participants of a published series\' overrides too', async () => {
    const series = {
      ...ticket, uid: 'series@cinema.example',
      recurrenceRules: [{ '@type': 'RecurrenceRule', frequency: 'weekly', count: 3 }],
      recurrenceOverrides: {
        '2026-12-28T20:00:00': {
          title: 'Film (OV)',
          organizerCalendarAddress: 'mailto:box-office@cinema.example',
          participants: { org: { '@type': 'Participant', calendarAddress: 'mailto:box-office@cinema.example', roles: { owner: true } } },
          'participants/org/participationStatus': 'accepted',
        },
      },
    } as unknown as Partial<CalendarEvent>;
    const [sent] = await importBatch([series], { userEmails: ['me@example.com'] });
    expect(sent.recurrenceOverrides).toEqual({ '2026-12-28T20:00:00': { title: 'Film (OV)' } });
  });

  it('keeps organizer and participants of an invitation to the user', async () => {
    const [sent] = await importBatch([invitation], { userEmails: ['me@example.com'] });
    expect(sent.organizerCalendarAddress).toBe('mailto:boss@work.example');
    expect(Object.keys(sent.participants ?? {})).toEqual(['org', 'me']);
  });

  it('keeps the organizer when no addresses are given (subscriptions, joining an invitation)', async () => {
    const [sent] = await importBatch([ticket]);
    expect(sent.organizerCalendarAddress).toBe('mailto:box-office@cinema.example');
    expect(sent.participants).toBeDefined();
  });
});
