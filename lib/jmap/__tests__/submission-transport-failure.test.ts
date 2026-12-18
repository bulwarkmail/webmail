/**
 * A submission request that fails without an answer. When the request can
 * have reached the server (a connection dropped after it left, a timeout, a
 * 5xx from the server or a proxy, an answer that is not JSON), the message may
 * have gone out: the send is unconfirmed, never "failed, send it again". Only
 * a refusal before anything ran (offline, a rate limit, a refused login, a 4xx
 * for the request as a whole) is a plain failure.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { JMAPClient, clientHostOf } from '../client';
import { installFakeServer, SERVER } from './fake-jmap-server';
import { AccountUnavailableError, CredentialsRefusedError, RateLimitError, RequestTimeoutError } from '../core/errors';
import { OfflineUnavailableError } from '../core/interceptor';

let client: JMAPClient;

beforeEach(async () => {
  installFakeServer();
  client = new JMAPClient(SERVER, 'me@example.test', 'secret');
  await client.connect();
});

afterEach(() => {
  client.disconnect();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const named = (name: string, message: string) => Object.assign(new Error(message), { name });

// Every send path with one error per way the outcome is decided; every error
// below for one send path.
const MAY_HAVE_ARRIVED: Array<[string, () => Error]> = [
  ['a dropped connection', () => new TypeError('Failed to fetch')],
  ['a 502 from a proxy', () => named('GatewayError', 'Request failed: 502 - Bad Gateway')],
];

const NEVER_RAN: Array<[string, () => Error]> = [
  ['a rate limit', () => new RateLimitError(1000, '1')],
  ['a 400 for the request', () => new Error('Request failed: 400 - {"type":"urn:ietf:params:jmap:error:limit"}')],
];

const SENDS: Array<[string, (c: JMAPClient) => Promise<unknown>]> = [
  ['sendEmail', (c) => c.sendEmail(['ann@example.test'], 'Hi', 'Body', [], [], 'q1', 'me@example.test')],
  ['sendRawEmail', (c) => c.sendRawEmail(new Blob(['raw'], { type: 'message/rfc822' }), 'q1', 'mb-sent', 'mb-drafts', undefined, ['ann@example.test'])],
  ['submitRawEmail', (c) => c.submitRawEmail(new Blob(['raw'], { type: 'message/rfc822' }), 'q1', undefined, ['ann@example.test'])],
  ['sendReadReceipt', (c) => c.sendReadReceipt({ to: 'ann@example.test', fromEmail: 'me@example.test', identityId: 'q1', originalMessageId: 'm1@example.test', originalSubject: 'Hello' })],
  ['sendImipReply', (c) => c.sendImipReply({ organizerEmail: 'ann@example.test', attendeeEmail: 'me@example.test', uid: 'uid-1', status: 'ACCEPTED', identityId: 'q1' })],
  ['submitEmail', (c) => c.submitEmail('e1', 'q1')],
];

/** The request that holds the EmailSubmission/set create fails with `error`; the rest is answered. */
function failSubmission(error: () => Error) {
  const { transport } = clientHostOf(client);
  const send = transport.request.bind(transport);
  vi.spyOn(transport, 'request').mockImplementation((calls, ...rest) =>
    calls.some(([method, args]) => method === 'EmailSubmission/set' && (args as { create?: unknown }).create)
      ? Promise.reject(error())
      : send(calls, ...rest));
}

describe.each(SENDS)('%s', (_, sending) => {
  it.each(MAY_HAVE_ARRIVED)('is unconfirmed after %s', async (_label, error) => {
    failSubmission(error);
    const outcome = await sending(client).catch((e: unknown) => e);
    expect(outcome).toMatchObject({ name: 'SendUnconfirmedError' });
    expect((outcome as { reason?: unknown }).reason).toMatchObject({ message: error().message });
  });

  it.each(NEVER_RAN)('fails with %s', async (_label, error) => {
    failSubmission(error);
    const outcome = await sending(client).catch((e: unknown) => e);
    expect(outcome).toBeInstanceOf(Error);
    expect(outcome).not.toMatchObject({ name: 'SendUnconfirmedError' });
    expect((outcome as Error).message).toBe(error().message);
  });
});

describe('submitEmail, for every kind of failure', () => {
  it.each([
    ['a timeout', () => new RequestTimeoutError(30_000)],
    ['a 504 from a proxy', () => named('GatewayError', 'Request failed: 504 - Gateway Timeout')],
    ['a 500', () => new Error('Request failed: 500 - Internal Server Error')],
    ['an answer that is not JSON', () => new Error('Invalid JSON response from server')],
  ] as Array<[string, () => Error]>)('is unconfirmed after %s', async (_label, error) => {
    failSubmission(error);
    await expect(client.submitEmail('e1', 'q1')).rejects.toMatchObject({ name: 'SendUnconfirmedError' });
  });

  it.each([
    ['a refused login', () => new CredentialsRefusedError()],
    ['a refused account', () => new AccountUnavailableError()],
    ['no network on the device', () => new OfflineUnavailableError()],
  ] as Array<[string, () => Error]>)('fails with %s', async (_label, error) => {
    failSubmission(error);
    await expect(client.submitEmail('e1', 'q1')).rejects.toMatchObject({ name: error().name });
  });
});
