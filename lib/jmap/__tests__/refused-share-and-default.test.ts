/**
 * A share change or a new default the server refuses as a whole: the error
 * says why, as the server put it. The setters of mailboxes, address books and
 * calendars always did; the calendar, address book and file share setters and
 * the participant-identity and Sieve setters fell back to a fixed message.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { JMAPClient } from '../client';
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

/** Every call of the next requests is refused with this method error. */
function refuseWith(error: { type: string; description?: string }) {
  const answer = server.fetch.getMockImplementation() as (input: unknown, init?: RequestInit) => Promise<Response>;
  server.fetch.mockImplementation(async (input: unknown, init?: RequestInit) => {
    if (init?.method !== 'POST' || String(input).includes('/upload/')) return answer(input, init);
    const { methodCalls } = JSON.parse(String(init.body)) as { methodCalls: Array<[string, unknown, string]> };
    const methodResponses = methodCalls.map(([, , callId]) => ['error', error, callId]);
    return new Response(JSON.stringify({ methodResponses }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  });
}

describe('a share change the server refuses', () => {
  const forbidden = { type: 'forbidden', description: 'You may not share this.' };

  it.each([
    ['calendar', (c: JMAPClient) => c.setCalendarShare('cal-1', 'p-ann', { mayReadItems: true } as never)],
    ['address book', (c: JMAPClient) => c.setAddressBookShare('book-1', 'p-ann', { mayRead: true } as never)],
    ['file', (c: JMAPClient) => c.setFileNodeShare('node-1', 'p-ann', { mayRead: true } as never)],
    ['mailbox', (c: JMAPClient) => c.setMailboxShare('mb-1', 'p-ann', { mayReadItems: true } as never)],
  ])('names the reason for a %s', async (_kind, share) => {
    refuseWith(forbidden);
    await expect(share(client)).rejects.toThrow('You may not share this.');
  });
});

describe('a refusal without a description', () => {
  it.each([
    ['default calendar', (c: JMAPClient) => c.setDefaultCalendar('cal-1')],
    ['default address book', (c: JMAPClient) => c.setDefaultAddressBook('book-1')],
    ['default participant identity', (c: JMAPClient) => c.setDefaultParticipantIdentity('pi-1')],
    ['active Sieve script', (c: JMAPClient) => c.activateSieveScript('s1')],
    ['Sieve script deactivation', (c: JMAPClient) => c.deactivateSieveScript()],
  ])('names the error type for the %s', async (_what, set) => {
    refuseWith({ type: 'forbidden' });
    await expect(set(client)).rejects.toThrow('forbidden');
  });
});
