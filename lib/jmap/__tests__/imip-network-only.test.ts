import { afterEach, describe, expect, it, vi } from 'vitest';
import { JMAPClient } from '../client';
import type { CalendarEvent } from '../types';
import { installFakeServer, SERVER } from './fake-jmap-server';

// An invitation is a send like any other: only the server may answer it. With
// offline mode on, a dropped connection let the device's store answer the
// Email/set part, and the send read as a plain failure instead of
// "unconfirmed". (#2125)
describe('sending an iMIP message', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('never lets offline mode answer', async () => {
    installFakeServer();
    const client = new JMAPClient(SERVER, 'me@example.test', 'secret');
    await client.connect();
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
    const sends = request.mock.calls.filter(([calls]) => (calls as Array<[string]>).some(([method]) => method === 'EmailSubmission/set'));
    expect(sends).toHaveLength(1);
    expect(sends[0][2]).toEqual(expect.objectContaining({ networkOnly: true }));
    client.disconnect();
  });
});
