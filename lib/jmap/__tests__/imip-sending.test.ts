/**
 * Sending iMIP messages. The iCalendar object folds its lines at 75 octets
 * (RFC 5545 section 3.1) without splitting a character, as the calendar
 * export does. Folded by UTF-16 units, a title with umlauts or an emoji made
 * lines longer than 75 octets and could cut an emoji in half.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { JMAPClient } from '../client';
import type { CalendarEvent } from '../types';
import { installFakeServer, SERVER, type FakeServer } from './fake-jmap-server';

let server: FakeServer;
let client: JMAPClient;

beforeEach(async () => {
  server = installFakeServer();
  client = new JMAPClient(SERVER, 'me@example.test', 'secret');
  await client.connect();
});

afterEach(() => {
  client.disconnect();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function sentIcs(): string {
  for (const request of server.requests) {
    for (const [method, args] of request.calls) {
      if (method !== 'Email/set') continue;
      const create = Object.values(args.create as Record<string, { bodyValues: { cal: { value: string } } }>)[0];
      return create.bodyValues.cal.value;
    }
  }
  throw new Error('no iMIP message was sent');
}

const octets = (line: string) => new TextEncoder().encode(line).length;

describe('iMIP iCalendar lines', () => {
  it('stay within 75 octets and keep every character whole', async () => {
    const title = 'Grüße aus Köln 🎉🎉🎉 '.repeat(8);
    await client.sendImipInvitation({
      id: 'ev1', uid: 'uid-ev1', title, start: '2026-01-02T10:00:00', duration: 'PT1H', timeZone: 'Europe/Berlin',
      calendarIds: { q1: true },
      participants: {
        me: { '@type': 'Participant', email: 'me@example.test', name: 'Me', roles: { owner: true } },
        ann: { '@type': 'Participant', email: 'ann@example.test', name: 'Ann: Ops, "Lead"\nTeam', roles: { attendee: true } },
      },
    } as unknown as CalendarEvent);

    const ics = sentIcs();
    const lines = ics.split('\r\n').filter(Boolean);
    expect(lines.every((line) => octets(line) <= 75)).toBe(true);
    expect(ics).not.toContain('�');
    const unfolded = ics.replace(/\r\n /g, '');
    expect(unfolded).toContain(`SUMMARY:${title}`);
    // A line break in a parameter value becomes a space; ":" and "," quote it.
    expect(unfolded).toContain(`ATTENDEE;CN="Ann: Ops, 'Lead' Team";PARTSTAT=NEEDS-ACTION:mailto:ann@example.test`);
  });
});

// An invitation is a send like any other: only the server may answer it. With
// offline mode on, a dropped connection let the device's store answer the
// Email/set part, and the send read as a plain failure instead of
// "unconfirmed". (#2125)
describe('sending an iMIP message', () => {
  it('never lets offline mode answer', async () => {
    const transport = (client as unknown as { transport: { request: (...args: unknown[]) => Promise<unknown> } }).transport;
    const request = vi.spyOn(transport, 'request');
    const event = {
      id: 'ev1', uid: 'uid-ev1', title: 'Planning', start: '2026-01-02T10:00:00', duration: 'PT1H', timeZone: 'Europe/Berlin',
      calendarIds: { q1: true }, organizerCalendarAddress: 'mailto:me@example.test', sequence: 1,
      participants: {
        me: { '@type': 'Participant', email: 'me@example.test', calendarAddress: 'mailto:me@example.test', roles: { owner: true, attendee: true }, participationStatus: 'accepted' },
        ann: { '@type': 'Participant', email: 'ann@example.test', calendarAddress: 'mailto:ann@example.test', roles: { attendee: true }, participationStatus: 'needs-action' },
      },
    } as unknown as CalendarEvent;
    await client.sendImipInvitation(event).catch(() => {});
    const sends = request.mock.calls.filter(([calls]) => (calls as Array<[string, { create?: unknown }]>)
      .some(([method, args]) => method === 'EmailSubmission/set' && args.create));
    expect(sends).toHaveLength(1);
    expect(sends[0][2]).toEqual(expect.objectContaining({ networkOnly: true }));
  });
});
