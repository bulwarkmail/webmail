/**
 * Submitting an imported message (the S/MIME send) that the server refuses
 * as a whole fails: it used to resolve, and a message that never left
 * looked sent.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { JMAPClient, clientHostOf } from '../client';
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

  it('resolves when the submission was created', async () => {
    await expect(client.submitEmail('e1', 'id-1')).resolves.toBeUndefined();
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
