import { describe, it, expect, vi, afterEach } from 'vitest';
import { isJmapSetError, jmapError, jmapErrorProperties, jmapErrorType, jmapSetError, RequestTimeoutError, jmapErrorFailedIds } from '../jmap/core/errors';
import { JMAPClient, clientHostOf } from '../jmap/client';
import { sendMethodErrors, ScheduleTooLateError, parseHoldLimit } from '../jmap/email-submission';
import { SubmissionSteps } from '../jmap/submission';

// How the client reads the server's refusals and keeps what they say.

// Every block sets up its own stubs; none outlives its test.
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('error helpers', () => {
  describe('jmapError', () => {
    it('keeps the SetError type and properties on the thrown error', () => {
      const error = jmapError('Could not save the contact', {
        type: 'invalidProperties',
        description: 'blobIds in media is not supported.',
        properties: ['media'],
      });

      expect(error).toBeInstanceOf(Error);
      expect(error.message).toBe('Could not save the contact');
      expect(jmapErrorType(error)).toBe('invalidProperties');
      expect(jmapErrorProperties(error)).toEqual(['media']);
    });

    it('copies the properties so later edits to the response do not leak in', () => {
      const properties = ['name'];
      const error = jmapError('rejected', { type: 'invalidProperties', properties });
      properties.push('parentId');

      expect(jmapErrorProperties(error)).toEqual(['name']);
    });

    it('works without error details', () => {
      const error = jmapError('failed', null);

      expect(jmapErrorType(error)).toBeUndefined();
      expect(jmapErrorProperties(error)).toEqual([]);
    });

    it('reads nothing from values that are not JMAP errors', () => {
      expect(jmapErrorType(new Error('plain'))).toBeUndefined();
      expect(jmapErrorType(undefined)).toBeUndefined();
      expect(jmapErrorType('overQuota')).toBeUndefined();
      expect(jmapErrorProperties(null)).toEqual([]);
    });
  });

  describe('jmapSetError', () => {
    it('tells a refused object apart from a refused method call of the same type', () => {
      const setError = jmapSetError('PushSubscription/set create failed', {
        type: 'forbidden',
        description: 'No access to one of the accounts in the emailPush map.',
      });
      const methodError = jmapError('PushSubscription/set failed', { type: 'forbidden' });

      expect(jmapErrorType(setError)).toBe('forbidden');
      expect(isJmapSetError(setError)).toBe(true);
      expect(jmapErrorType(methodError)).toBe('forbidden');
      expect(isJmapSetError(methodError)).toBe(false);
    });

    it('is false for anything that is not a SetError', () => {
      expect(isJmapSetError(new Error('Failed to fetch'))).toBe(false);
      expect(isJmapSetError(undefined)).toBe(false);
      expect(isJmapSetError({ jmapSetError: 'yes' })).toBe(false);
    });
  });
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

describe('bulk deletion', () => {
  const refused = { type: 'invalidProperties', properties: ['id'], description: 'Synthetic refusal' };
  const response = (result: object) => new Response(JSON.stringify({ methodResponses: [['Email/set', result, '0']] }));
  function setup(replies: Array<Response | Error>, size = 2) {
    const client = JMAPClient.withBearer('https://delete.example.invalid', 'synthetic-delete', 'test@example.invalid');
    Object.assign(client, { accountId: 'owner', apiUrl: 'https://delete.example.invalid/jmap',
      capabilities: { 'urn:ietf:params:jmap:core': { maxObjectsInSet: size } } });
    const requests: string[][] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
      expect(url).toBe('https://delete.example.invalid/jmap');
      expect(new Headers(init.headers).get('Authorization')).toBe('Bearer synthetic-delete');
      const [[method, args]] = JSON.parse(String(init.body)).methodCalls;
      expect(method).toBe('Email/set'); expect(args.accountId).toBe('owner');
      requests.push(args.destroy);
      const reply = replies.shift();
      if (reply instanceof Error) throw reply;
      if (!reply) throw new Error('Unexpected synthetic request');
      return reply;
    }));
    return { client, requests };
  }
  afterEach(() => vi.unstubAllGlobals());

  describe('bulk permanent deletion confirmations', () => {
    it('keeps Promise<void> success and request limits when every ID is confirmed', async () => {
      const { client, requests } = setup([response({ destroyed: ['a', 'b'] }), response({ destroyed: ['c'] })]);
      await expect(client.batchDeleteEmails(['a', 'b', 'c'])).resolves.toBeUndefined();
      expect(requests).toEqual([['a', 'b'], ['c']]);
    });

    it('throws typed partial progress and preserves SetError metadata and cause', async () => {
      const { client } = setup([response({ destroyed: ['a'], notDestroyed: { b: refused } })]);
      const error = await client.batchDeleteEmails(['a', 'b']).catch(e => e);
      expect(error).toMatchObject({ name: 'IncompleteDeleteError', destroyedIds: ['a'], notDestroyed: { b: refused }, unknownIds: [], unattemptedIds: [] });
      expect(jmapErrorType(error)).toBe('invalidProperties'); expect(jmapErrorProperties(error)).toEqual(['id']);
      expect(jmapErrorFailedIds(error)).toEqual(['b']); expect(error.cause).toBeInstanceOf(Error);
    });

    it.each([{}, { destroyed: [] }, { destroyed: ['a'] }])('does not infer success from missing rejection maps: %j', async result => {
      const { client } = setup([response(result)]);
      const error = await client.batchDeleteEmails(['a', 'b']).catch(e => e);
      const destroyed = (result as { destroyed?: string[] }).destroyed ?? [];
      expect(error).toMatchObject({ name: 'IncompleteDeleteError', destroyedIds: destroyed,
        unknownIds: destroyed.length ? ['b'] : ['a', 'b'], unattemptedIds: [] });
    });

    it('ignores confirmations from an unexpected method response', async () => {
      const { client } = setup([new Response(JSON.stringify({ methodResponses: [['Email/get', { destroyed: ['a'] }, '0']] }))]);
      await expect(client.batchDeleteEmails(['a'])).rejects.toMatchObject({ destroyedIds: [], unknownIds: ['a'] });
    });

    it('retains earlier confirmations and stops after an incomplete response', async () => {
      const { client, requests } = setup([response({ destroyed: ['a', 'b'] }), response({ destroyed: ['d'], notDestroyed: { c: refused } })]);
      await expect(client.batchDeleteEmails(['a', 'b', 'c', 'd', 'e'])).rejects.toMatchObject({
        destroyedIds: ['a', 'b', 'd'], notDestroyed: { c: refused }, unknownIds: [], unattemptedIds: ['e'],
      });
      expect(requests).toEqual([['a', 'b'], ['c', 'd']]);
    });

    it('preserves method refusal details separately from a missing confirmation', async () => {
      const reply = new Response(JSON.stringify({ methodResponses: [['error', { type: 'accountReadOnly', description: 'Read only' }, '0']] }));
      const { client } = setup([response({ destroyed: ['a', 'b'] }), reply]);
      const error = await client.batchDeleteEmails(['a', 'b', 'c', 'd', 'e']).catch(e => e);
      expect(error).toMatchObject({ destroyedIds: ['a', 'b'], notDestroyed: { c: { type: 'accountReadOnly' }, d: { type: 'accountReadOnly' } }, unknownIds: [], unattemptedIds: ['e'] });
      expect(jmapErrorType(error)).toBe('accountReadOnly');
    });

    it('keeps the lost-response batch unknown, later IDs unattempted, and the transport cause', async () => {
      const cause = new RequestTimeoutError(30_000);
      const { client, requests } = setup([response({ destroyed: ['a', 'b'] }), cause]);
      const error = await client.batchDeleteEmails(['a', 'b', 'c', 'd', 'e']).catch(e => e);
      expect(error).toMatchObject({ destroyedIds: ['a', 'b'], notDestroyed: {}, unknownIds: ['c', 'd'], unattemptedIds: ['e'], cause });
      expect(requests).toHaveLength(2);
    });
  });
});
