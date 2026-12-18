/**
 * Writes and counts the server refuses, wholly or in part, fail the call
 * instead of reading as done; answers that belong to another call or object
 * are not taken for this one's.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { JMAPClient, clientHostOf } from '../client';
import { countsGivenBefore } from '../tag-counts';
import { installFakeServer, SERVER, type FakeServer } from './fake-jmap-server';

let server: FakeServer;
let client: JMAPClient;

beforeEach(async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  server = installFakeServer();
  client = new JMAPClient(SERVER, 'me@example.test', 'secret');
  await client.connect();
  server.requests.length = 0;
});

afterEach(() => {
  client.disconnect();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

// A move the server refuses as a whole (a method error, not a refused
// message) fails: it used to resolve, and the message looked moved until the
// next refresh put it back.
describe('moveEmail', () => {
  it('fails when the server refuses the Email/set', async () => {
    server.mode = 'error';
    await expect(client.moveEmail('e1', 'mb-archive')).rejects.toThrow('Email/set refused');
  });

  it('still fails with the refused message', async () => {
    server.mode = 'notset';
    await expect(client.moveEmail('e1', 'mb-archive')).rejects.toThrow('Failed to move email: forbidden');
  });

  it('fails when no answer comes back', async () => {
    server.mode = 'missing';
    await expect(client.moveEmail('e1', 'mb-archive')).rejects.toThrow('Failed to move email: no response');
  });
});

// Deleting an address book the server refuses as a whole (a method error,
// not a refused book) fails: it used to resolve, and the book looked deleted
// until the next refresh brought it back.
describe('deleteAddressBook', () => {
  it('fails when the server refuses the AddressBook/set', async () => {
    server.mode = 'error';
    await expect(client.deleteAddressBook('book-1')).rejects.toThrow('AddressBook/set refused');
  });

  it('still fails with the refused book', async () => {
    server.mode = 'notset';
    await expect(client.deleteAddressBook('book-1')).rejects.toThrow('AddressBook/set refused');
  });

  it('fails when no answer comes back', async () => {
    server.mode = 'missing';
    await expect(client.deleteAddressBook('book-1')).rejects.toThrow('Failed to delete address book');
  });
});

describe('bulk changes require the list of messages to change', () => {
  it.each(['error', 'missing'] as const)('rejects a failed query before moving a folder or marking it read (%s)', async (mode) => {
    server.mode = mode;
    await expect(client.moveMailboxContents('inbox', 'trash')).rejects.toThrow('Email/query');
    await expect(client.markMailboxAsRead('inbox')).rejects.toThrow('Email/query');
    await expect(client.markAllAsRead()).rejects.toThrow('Email/query');
    expect(server.requests.flatMap(r => r.calls.map(c => c[0]))).not.toContain('Email/set');
  });

  it('requires the mailbox lookup when some folders are excluded', async () => {
    server.mode = 'firstok';
    await expect(client.markAllAsRead(['trash'])).rejects.toThrow('Email/get');
    expect(server.requests).toHaveLength(1);
  });

  it('does not report a finished tag migration when the query went unanswered', async () => {
    server.mode = 'missing';
    await expect(client.migrateKeyword('old', 'new')).rejects.toThrow('Failed to list emails with the keyword');
  });
});

// Tag and category-tab counts the server refused fail the call instead of
// reading as 0. Every caller keeps the count it showed before when the call
// fails (the tag and tab stores, the shared tags in the sidebar), so a badge
// no longer drops to a wrong zero.
const tabs = [{ id: 'all', filter: null }, { id: 'promo', filter: { hasKeyword: '$promo' } }];

describe('a refused count', () => {
  it.each(['error', 'firstok', 'missing'] as const)('fails getTagCounts (%s)', async (mode) => {
    server.mode = mode;
    await expect(client.getTagCounts(['red', 'blue'])).rejects.toThrow();
  });

  it.each(['error', 'firstok', 'missing'] as const)('fails getCategoryUnreadCounts (%s)', async (mode) => {
    server.mode = mode;
    await expect(client.getCategoryUnreadCounts('mb-inbox', tabs)).rejects.toThrow();
  });

  it('hands over the tag counts the server did give with the failure', async () => {
    const answer = server.fetch.getMockImplementation() as (input: unknown, init?: RequestInit) => Promise<Response>;
    server.fetch.mockImplementation(async (input: unknown, init?: RequestInit) => {
      const body = typeof init?.body === 'string' ? JSON.parse(init.body) : null;
      if (init?.method !== 'POST' || !body?.methodCalls?.[0]?.[0]?.startsWith('Email/query')) return answer(input, init);
      // red is counted, blue refused.
      const methodResponses = body.methodCalls.map(([, , id]: [string, unknown, string]) => id.endsWith('_0')
        ? ['Email/query', { ids: [], total: id.startsWith('total') ? 5 : 1 }, id]
        : ['error', { type: 'forbidden' }, id]);
      return new Response(JSON.stringify({ methodResponses }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    });
    const failure = await client.getTagCounts(['red', 'blue']).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(Error);
    expect(countsGivenBefore(failure)).toEqual({ red: { total: 5, unread: 1 } });
  });

  it('leaves answered counts as they are', async () => {
    await expect(client.getTagCounts(['red'])).resolves.toEqual({ red: { total: 2, unread: 2 } });
    await expect(client.getCategoryUnreadCounts('mb-inbox', tabs)).resolves.toEqual({ all: 2, promo: 2 });
  });
});

// Dismissing calendar notifications the server refused fails: the answer
// used to be ignored, and a dismissed notification came back on the next
// load.
describe('destroyCalendarEventNotifications', () => {
  it.each(['error', 'seterror', 'missing'] as const)('fails when the server refuses the call (%s)', async (mode) => {
    server.mode = mode;
    await expect(client.destroyCalendarEventNotifications(['n1'])).rejects.toThrow('Failed to dismiss calendar notifications');
  });

  it('fails when the server keeps the notification', async () => {
    server.mode = 'notset';
    await expect(client.destroyCalendarEventNotifications(['n1'])).rejects.toThrow('Failed to dismiss calendar notifications');
  });
});

describe('destroyShareNotifications', () => {
  it.each(['error', 'seterror', 'missing', 'notset', 'notsetnodesc'] as const)('rejects a dismissal the server did not accept (%s)', async (mode) => {
    server.mode = mode;
    await expect(client.destroyShareNotifications(['n1'])).rejects.toThrow('Failed to dismiss share notifications');
  });
});

// Turning notifications off destroys the device's PushSubscription. When the
// server refuses that, the call fails: it used to resolve, the user was told
// notifications were off, and the server kept sending them.
describe('destroyPushSubscription', () => {
  it('fails when the server refuses the call', async () => {
    server.mode = 'error';
    await expect(client.destroyPushSubscription('ps1')).rejects.toThrow('PushSubscription/set refused');
  });

  it('fails when the server keeps the subscription', async () => {
    server.mode = 'notset';
    await expect(client.destroyPushSubscription('ps1')).rejects.toThrow('PushSubscription/set refused');
  });

  it('fails when no answer comes back', async () => {
    server.mode = 'missing';
    await expect(client.destroyPushSubscription('ps1')).rejects.toThrow();
  });

  it('resolves when it was gone already', async () => {
    const answer = server.fetch.getMockImplementation() as (input: unknown, init?: RequestInit) => Promise<Response>;
    server.fetch.mockImplementation(async (input: unknown, init?: RequestInit) => {
      if (init?.method !== 'POST') return answer(input, init);
      const methodResponses = [['PushSubscription/set', { notDestroyed: { ps1: { type: 'notFound' } } }, '0']];
      return new Response(JSON.stringify({ methodResponses }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    });
    await expect(client.destroyPushSubscription('ps1')).resolves.toBeUndefined();
  });
});

// A share change or a new default the server refuses as a whole: the error
// says why, as the server put it. The setters of mailboxes, address books and
// calendars always did; the calendar, address book and file share setters and
// the participant-identity and Sieve setters fell back to a fixed message.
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

// Submitting an imported message (the S/MIME send) that the server refuses
// as a whole fails: it used to resolve, and a message that never left
// looked sent.
describe('submitEmail', () => {
  it('fails when the server refuses the EmailSubmission/set', async () => {
    server.mode = 'error';
    await expect(client.submitEmail('e1', 'id-1')).rejects.toThrow('EmailSubmission/set refused');
  });

  it('still fails with the refused submission', async () => {
    server.mode = 'notset';
    await expect(client.submitEmail('e1', 'id-1')).rejects.toThrow('EmailSubmission/set refused');
  });

  it('fails when no answer comes back', async () => {
    server.mode = 'missing';
    await expect(client.submitEmail('e1', 'id-1')).rejects.toThrow('Failed to submit email: no response');
  });

  it.each([
    ['no submission', [['EmailSubmission/set', { created: null }, '0']]],
    ['a submission under another key', [['EmailSubmission/set', { created: { other: { id: 's1' } } }, '0']]],
    ['the submission under another call id', [['EmailSubmission/set', { created: null }, '0'], ['EmailSubmission/set', { created: { 'smime-submit': { id: 's1' } } }, '1']]],
  ])('is unconfirmed when the answer has %s', async (_, methodResponses) => {
    const { transport } = clientHostOf(client);
    vi.spyOn(transport, 'request').mockResolvedValue({ methodResponses } as never);
    await expect(client.submitEmail('e1', 'id-1')).rejects.toMatchObject({ name: 'SendUnconfirmedError' });
  });
});

describe('unanswered writes', () => {
  it('does not continue a reschedule after an unanswered cancellation', async () => {
    server.mode = 'missing';
    await expect(client.cancelEmailSubmission('s1', 'a1')).rejects.toThrow('Failed to cancel scheduled send');
    expect(server.requests.flatMap(r => r.calls).some(([, args]) => args.destroy)).toBe(false);
  });

  it('does not report a move to Drafts without an answer', async () => {
    server.mode = 'missing';
    await expect(client.restoreEmailToDraft('e1', 'drafts')).rejects.toThrow('Failed to restore email to drafts');
  });

  it.each([true, false])('requires the requested update key even for a null value (present %s)', async present => {
    const { transport } = clientHostOf(client);
    vi.spyOn(transport, 'request').mockImplementation(async ([[method, args, id]]) => {
      const updated = present ? { [Object.keys(args.update ?? {})[0]]: null } : { unrelated: null };
      return { methodResponses: [[method, { updated }, id]] };
    });
    const cancel = client.cancelEmailSubmission('s1', 'a1');
    if (present) await expect(cancel).resolves.toBeUndefined();
    else await expect(cancel).rejects.toThrow('Failed to cancel');
    const restore = client.restoreEmailToDraft('e1', 'drafts');
    if (present) await expect(restore).resolves.toBeUndefined();
    else await expect(restore).rejects.toThrow('Failed to restore');
  });

  it('requires every dismissal to be acknowledged or already gone', async () => {
    const { transport } = clientHostOf(client);
    vi.spyOn(transport, 'request').mockResolvedValueOnce({ methodResponses: [
      ['ShareNotification/set', { destroyed: ['one'], notDestroyed: { two: { type: 'notFound' } } }, '0'],
    ] }).mockResolvedValueOnce({ methodResponses: [['ShareNotification/set', { destroyed: ['one'] }, '0']] });
    await expect(client.destroyShareNotifications(['one', 'two'])).resolves.toBeUndefined();
    await expect(client.destroyShareNotifications(['one', 'two'])).rejects.toThrow('Failed to dismiss');
  });

  it.each([
    ['raw mail', 'absent'], ['iMIP reply', 'absent'], ['read receipt', 'absent'],
    ['iMIP reply', 'incomplete'], ['read receipt', 'incomplete'],
  ])('keeps %s unconfirmed when the submission answer is %s', async (kind, shape) => {
    const { transport } = clientHostOf(client);
    const send = transport.request.bind(transport);
    vi.spyOn(transport, 'request').mockImplementation((calls, ...rest) =>
      calls.some(([method]) => method === 'EmailSubmission/set')
        ? Promise.resolve({ methodResponses: shape === 'absent' ? [] : [
          ['EmailSubmission/set', { created: { other: { id: 's1' } }, notCreated: {} }, kind === 'iMIP reply' ? '1' : '0'],
        ] })
        : send(calls, ...rest));
    const sending = kind === 'raw mail'
      ? client.submitRawEmail(new Blob(['raw'], { type: 'message/rfc822' }), 'q1', undefined, ['ann@example.test'])
      : kind === 'iMIP reply'
        ? client.sendImipReply({ organizerEmail: 'ann@example.test', attendeeEmail: 'me@example.test', uid: 'uid-1', status: 'ACCEPTED', identityId: 'q1' })
        : client.sendReadReceipt({ to: 'ann@example.test', fromEmail: 'me@example.test', identityId: 'q1', originalMessageId: 'm1@example.test', originalSubject: 'Hello' });
    await expect(sending).rejects.toMatchObject({ name: 'SendUnconfirmedError' });
  });
});

// A broken client could read another call's answer as this one's. Each
// write reads only its own call id and, where it names objects, its own keys.
describe('answers that belong to another call', () => {
  it('reads a raw submission only from its own call id', async () => {
    const { transport } = clientHostOf(client);
    const send = transport.request.bind(transport);
    vi.spyOn(transport, 'request').mockImplementation((calls, ...rest) =>
      calls.some(([method]) => method === 'EmailSubmission/set')
        ? Promise.resolve({ methodResponses: [
          ['Email/import', { created: { 'temp-submit': { id: 'imported' } } }, '0'],
          ['EmailSubmission/set', { created: { 'raw-submit': { id: 's1' } } }, '1'],
          ['EmailSubmission/set', { notCreated: { 'raw-submit': { type: 'forbidden', description: 'not this call' } } }, 'other'],
        ] })
        : send(calls, ...rest));
    await expect(client.submitRawEmail(new Blob(['raw'], { type: 'message/rfc822' }), 'q1', undefined, ['ann@example.test']))
      .resolves.toMatchObject({ emailSubmissionId: 's1' });
  });

  it('takes no refusal of another object for the raw submission', async () => {
    const { transport } = clientHostOf(client);
    const send = transport.request.bind(transport);
    vi.spyOn(transport, 'request').mockImplementation((calls, ...rest) =>
      calls.some(([method]) => method === 'EmailSubmission/set')
        ? Promise.resolve({ methodResponses: [
          ['Email/import', { created: { 'temp-submit': { id: 'imported' } } }, '0'],
          ['EmailSubmission/set', { created: { 'raw-submit': { id: 's1' } }, notCreated: { other: { type: 'forbidden', description: 'another object' } } }, '1'],
        ] })
        : send(calls, ...rest));
    await expect(client.submitRawEmail(new Blob(['raw'], { type: 'message/rfc822' }), 'q1', undefined, ['ann@example.test']))
      .resolves.toMatchObject({ emailSubmissionId: 's1' });
  });

  it('requires each dismissed calendar notification in the answer', async () => {
    const { transport } = clientHostOf(client);
    vi.spyOn(transport, 'request').mockResolvedValue({ methodResponses: [['CalendarEventNotification/set', { destroyed: [] }, '0']] });
    await expect(client.destroyCalendarEventNotifications(['n1'])).rejects.toThrow('Failed to dismiss calendar notifications');
  });

  it('dismisses calendar notifications the server destroyed or no longer has', async () => {
    const { transport } = clientHostOf(client);
    vi.spyOn(transport, 'request').mockResolvedValue({ methodResponses: [
      ['CalendarEventNotification/set', { destroyed: ['n1'], notDestroyed: { n2: { type: 'notFound' } } }, '0'],
    ] });
    await expect(client.destroyCalendarEventNotifications(['n1', 'n2'])).resolves.toBeUndefined();
  });
});
