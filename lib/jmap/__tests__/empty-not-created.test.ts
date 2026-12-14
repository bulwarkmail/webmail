/**
 * A /set answer may carry `notCreated: {}` when nothing failed (RFC 8620
 * allows an empty map as well as null). sendEmail and createDraft always read
 * it that way; the raw send (S/MIME) and the iMIP senders took the empty map
 * for a failure, threw, and the raw send discarded the copy it had made.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { JMAPClient } from '../client';
import type { CalendarEvent } from '../types';
import { installFakeServer, SERVER } from './fake-jmap-server';

let client: JMAPClient;

beforeEach(async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  installFakeServer();
  client = new JMAPClient(SERVER, 'me@example.test', 'secret');
  await client.connect();
});

afterEach(() => {
  client.disconnect();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const event = {
  id: 'ev1', uid: 'uid-ev1', title: 'Planning', start: '2026-01-02T10:00:00', duration: 'PT1H', timeZone: 'Europe/Berlin',
  calendarIds: { q1: true },
  participants: {
    me: { '@type': 'Participant', email: 'me@example.test', name: 'Me', roles: { owner: true } },
    ann: { '@type': 'Participant', email: 'ann@example.test', name: 'Ann', roles: { attendee: true } },
  },
} as unknown as CalendarEvent;

describe('an empty notCreated map', () => {
  it('is no failure of an iMIP reply', async () => {
    await expect(client.sendImipReply({
      organizerEmail: 'ann@example.test', attendeeEmail: 'me@example.test', uid: 'uid-1', status: 'ACCEPTED', identityId: 'q1',
    })).resolves.toBeUndefined();
  });

  it('is no failure of an iMIP invitation', async () => {
    await expect(client.sendImipInvitation(event)).resolves.toBeUndefined();
  });

  it('is no failure of an iMIP cancellation', async () => {
    await expect(client.sendImipCancellation(event)).resolves.toBeUndefined();
  });

  it('is no failure of a raw send', async () => {
    const result = await client.submitRawEmail(new Blob(['raw'], { type: 'message/rfc822' }), 'q1', undefined, ['ann@example.test']);
    expect(result).toBeDefined();
  });
});
