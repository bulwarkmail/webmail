import { describe, it, expect, vi, afterEach } from 'vitest';
import { JMAPClient, clientHostOf } from '../jmap/client';
import { sendMethodErrors, ScheduleTooLateError, parseHoldLimit } from '../jmap/email-submission';
import { SubmissionSteps } from '../jmap/submission';

// How the client reads the server's refusals of a send.

// Every block sets up its own stubs; none outlives its test.
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('method errors', () => {
  // JMAP names a failed method call "error" (RFC 8620 §3.6.2); the client used
  // to test for "<Method>/error", which never matches.

  function clientResponding(methodResponses: unknown[]): JMAPClient {
    const client = new JMAPClient('https://jmap.example.com', 'user@example.com', 'pass');
    Object.assign(client, { apiUrl: 'https://jmap.example.com/api', accountId: 'a1' });
    vi.spyOn(client as unknown as { request: () => Promise<unknown> }, 'request')
      .mockResolvedValue({ methodResponses });
    return client;
  }

  describe('sendMethodErrors', () => {
    it('reports an error before the submission as a failed send', () => {
      const { failure, filing } = sendMethodErrors([
        ['error', { type: 'forbidden', description: 'nope' }, '0'],
        ['error', { type: 'invalidResultReference' }, '1'],
      ]);
      expect(failure).toEqual({ type: 'forbidden', description: 'nope' });
      expect(filing).toBeUndefined();
    });

    it('reports an error after a created submission as a filing problem', () => {
      const { failure, filing } = sendMethodErrors([
        ['Email/set', { created: { draft: { id: 'e1' } } }, '0'],
        ['EmailSubmission/set', { created: { 1: { id: 's1' } } }, '1'],
        ['error', { type: 'serverFail' }, '1'],
      ]);
      expect(failure).toBeUndefined();
      expect(filing).toEqual({ type: 'serverFail' });
    });

    it('reports a refused message create instead of the dangling reference it causes', () => {
      const refused = { type: 'invalidProperties', description: 'Invalid blobId', properties: ['attachments'] };
      const { failure } = sendMethodErrors([
        ['Email/set', { created: {}, notCreated: { 'send-1': refused } }, '0'],
        ['error', { type: 'invalidResultReference', description: 'Invalid reference to non-existing object "send-1" from "1"' }, '1'],
        ['error', { type: 'invalidResultReference' }, 'deliveryStatus'],
      ]);
      expect(failure).toEqual(refused);
    });

    it('treats a submission that created nothing as not sent', () => {
      const { failure } = sendMethodErrors([
        ['EmailSubmission/set', { created: {}, notCreated: { 1: { type: 'forbiddenFrom' } } }, '1'],
        ['error', { type: 'serverFail' }, '1'],
      ]);
      expect(failure).toEqual({ type: 'serverFail' });
    });
  });

  describe('search method errors', () => {
    const unsupported = ['error', { type: 'unsupportedFilter', description: 'Unsupported filter' }, '0'];

    it('searchEmails throws instead of returning "no results"', async () => {
      const client = clientResponding([unsupported, ['error', { type: 'invalidResultReference' }, '1']]);
      vi.spyOn(console, 'error').mockImplementation(() => {});
      await expect(client.searchEmails('x')).rejects.toThrow('Search failed: Unsupported filter');
    });

    it('advancedSearchEmails throws on a failed Email/query', async () => {
      const client = clientResponding([unsupported]);
      vi.spyOn(console, 'error').mockImplementation(() => {});
      await expect(client.advancedSearchEmails({ text: 'x' })).rejects.toThrow('Search failed: Unsupported filter');
    });
  });

  describe('submission method errors', () => {
    it('cancelEmailSubmission reports a failed call instead of a cancel, and destroys nothing', async () => {
      const client = clientResponding([['error', { type: 'serverFail', description: 'Temporary failure' }, '0']]);

      await expect(client.cancelEmailSubmission('sub-1', 'a1')).rejects.toThrow('Temporary failure');

      // The mail may still be queued, and its record is the only way to cancel it.
      const request = (client as unknown as { request: ReturnType<typeof vi.fn> }).request;
      expect(request).toHaveBeenCalledTimes(1);
    });
  });
});

describe('the scheduled send limit', () => {
  const THIRTY_DAYS = 30 * 24 * 60 * 60;
  const SEVEN_DAYS = 7 * 24 * 60 * 60;

  function clientWith(maxDelayedSend: number, stalwart: boolean): JMAPClient {
    const client = new JMAPClient('https://jmap.example.com', 'user@example.com', 'pass');
    const accountCapabilities: Record<string, unknown> = {
      'urn:ietf:params:jmap:submission': { maxDelayedSend, submissionExtensions: { FUTURERELEASE: [] } },
    };
    if (stalwart) Object.assign(accountCapabilities, { 'urn:stalwart:jmap': {}, 'urn:ietf:params:jmap:principals:owner': {} });
    Object.assign(client, {
      accountId: 'a1',
      capabilities: { 'urn:ietf:params:jmap:submission': {} },
      session: {
        primaryAccounts: { 'urn:ietf:params:jmap:submission': 'a1' },
        accounts: { a1: { accountCapabilities } },
      },
    });
    return client;
  }

  describe('scheduled send limit', () => {
    it('clamps the fixed 30 days Stalwart advertises to its 7-day hold limit', () => {
      expect(clientWith(THIRTY_DAYS, true).getMaxDelayedSend()).toBe(SEVEN_DAYS);
    });

    it('trusts the advertised limit on other servers and other values', () => {
      expect(clientWith(THIRTY_DAYS, false).getMaxDelayedSend()).toBe(THIRTY_DAYS);
      expect(clientWith(3600, true).getMaxDelayedSend()).toBe(3600);
    });

    it('learns the limit from a rejected submission', () => {
      const steps = new SubmissionSteps(clientHostOf(clientWith(THIRTY_DAYS, false)));
      const reject = () => steps.throwIfHoldTooLong({
          description: 'Server rejected MAIL-FROM: 501 5.5.4 Requested hold time exceeds maximum of 172800 seconds.',
        });
      expect(reject).toThrow(ScheduleTooLateError);
      expect(steps.getMaxDelayedSend()).toBe(172800);
    });

    it('parses only hold-limit rejections', () => {
      expect(parseHoldLimit('501 5.5.4 Requested hold time exceeds maximum of 604800 seconds.')).toBe(604800);
      expect(parseHoldLimit('Server rejected MAIL-FROM: 550 nope')).toBeNull();
      expect(parseHoldLimit(undefined)).toBeNull();
    });
  });
});
