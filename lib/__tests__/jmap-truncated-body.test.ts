import { describe, it, expect, vi, beforeEach, afterEach, beforeAll, afterAll } from 'vitest';
import { JMAPClient } from '../jmap/client';
import { SessionConnection } from '../jmap/core/session';

// A dropped connection is retried after a pause; the pause is not what these
// tests are about, so it doesn't hold them up.
const networkRetryDelay = SessionConnection.NETWORK_RETRY_DELAY_MS;
beforeAll(() => { SessionConnection.NETWORK_RETRY_DELAY_MS = 0; });
afterAll(() => { SessionConnection.NETWORK_RETRY_DELAY_MS = networkRetryDelay; });

// Minimal valid JMAP session response
function makeSession(overrides?: Record<string, unknown>) {
  return {
    capabilities: { 'urn:ietf:params:jmap:core': {} },
    accounts: { 'acct-1': { name: 'test', isPersonal: true, accountCapabilities: {} } },
    primaryAccounts: { 'urn:ietf:params:jmap:mail': 'acct-1' },
    apiUrl: 'https://mail.example.com/jmap/api',
    downloadUrl: 'https://mail.example.com/jmap/download/{accountId}/{blobId}/{name}',
    uploadUrl: 'https://mail.example.com/jmap/upload/{accountId}/',
    eventSourceUrl: 'https://mail.example.com/jmap/eventsource',
    ...overrides,
  };
}

function mockFetchResponse(status: number, body?: unknown): Response {
  return new Response(body ? JSON.stringify(body) : null, {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('JMAPClient truncated body refetch (#884)', () => {
  let fetchSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    fetchSpy = vi.spyOn(globalThis, 'fetch');
  });

  afterEach(() => {
    fetchSpy.mockRestore();
  });

  async function createConnectedClient(): Promise<JMAPClient> {
    fetchSpy.mockResolvedValueOnce(mockFetchResponse(200, makeSession()));
    const client = new JMAPClient('https://mail.example.com', 'user@test.com', 'pass123');
    await client.connect();
    fetchSpy.mockReset();
    return client;
  }

  function truncatedEmail() {
    return {
      id: 'email-1',
      threadId: 'thread-1',
      mailboxIds: { mb1: true },
      keywords: {},
      size: 600000,
      receivedAt: '2026-08-01T00:00:00Z',
      from: [{ email: 'a@example.com' }],
      to: [],
      subject: 'Big report',
      preview: '',
      htmlBody: [{ partId: 'html1', blobId: 'b1', size: 600000, type: 'text/html' }],
      textBody: [],
      bodyValues: {
        html1: { value: '<html><img src="data:image/jpeg;base64,AAAA', isTruncated: true },
      },
      attachments: [],
    };
  }

  it('getEmail refetches with a larger cap when the displayed html part is truncated', async () => {
    const client = await createConnectedClient();

    fetchSpy.mockResolvedValueOnce(
      mockFetchResponse(200, {
        methodResponses: [['Email/get', { list: [truncatedEmail()] }, '0']],
      }),
    );
    fetchSpy.mockResolvedValueOnce(
      mockFetchResponse(200, {
        methodResponses: [
          [
            'Email/get',
            {
              list: [
                {
                  id: 'email-1',
                  bodyValues: { html1: { value: '<html><img src="data:image/jpeg;base64,AAAA...full" />', isTruncated: false } },
                },
              ],
            },
            '0',
          ],
        ],
      }),
    );

    const email = await client.getEmail('email-1');

    expect(fetchSpy).toHaveBeenCalledTimes(2);
    const refetchBody = JSON.parse((fetchSpy.mock.calls[1]![1] as RequestInit).body as string);
    expect(refetchBody.methodCalls[0][1].maxBodyValueBytes).toBe(8_000_000);
    expect(refetchBody.methodCalls[0][1].ids).toEqual(['email-1']);
    expect(email?.bodyValues?.html1.value).toContain('full');
    expect(email?.bodyValues?.html1.isTruncated).toBe(false);
  });

  it.each([
    ['cut short', { h: { value: '<p>a</p>' }, f: { value: 'foot', isTruncated: true } }],
    ['missing', { h: { value: '<p>a</p>' } }],
  ])('getEmail asks again for a later part of the body that is %s', async (_state, bodyValues) => {
    const client = await createConnectedClient();
    const parts = [{ partId: 'h', blobId: 'b1', size: 1, type: 'text/html' }, { partId: 'f', blobId: 'b2', size: 1, type: 'text/plain' }];
    const answer = (list: unknown[]) => mockFetchResponse(200, { methodResponses: [['Email/get', { list }, '0']] });
    fetchSpy.mockResolvedValueOnce(answer([{ ...truncatedEmail(), htmlBody: parts, textBody: parts, bodyValues }]));
    fetchSpy.mockResolvedValueOnce(answer([{ id: 'email-1', bodyValues: { h: { value: '<p>a</p>' }, f: { value: 'footer' } } }]));

    const email = await client.getEmail('email-1');

    expect(fetchSpy).toHaveBeenCalledTimes(2);
    expect(email?.bodyValues?.f.value).toBe('footer');
  });

  it('getEmail does not refetch when the body is not truncated', async () => {
    const client = await createConnectedClient();
    const email = truncatedEmail();
    email.bodyValues.html1.isTruncated = false;

    fetchSpy.mockResolvedValueOnce(
      mockFetchResponse(200, { methodResponses: [['Email/get', { list: [email] }, '0']] }),
    );

    await client.getEmail('email-1');

    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });

  it('getEmail keeps the truncated value if the refetch fails', async () => {
    const client = await createConnectedClient();

    fetchSpy.mockResolvedValueOnce(
      mockFetchResponse(200, {
        methodResponses: [['Email/get', { list: [truncatedEmail()] }, '0']],
      }),
    );
    fetchSpy.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    fetchSpy.mockRejectedValueOnce(new TypeError('Failed to fetch'));

    const email = await client.getEmail('email-1');

    expect(email?.bodyValues?.html1.isTruncated).toBe(true);
    expect(email?.bodyValues?.html1.value).toContain('AAAA');
  });

  it('getThreadEmails throws when the conversation cannot be read, rather than give it as empty', async () => {
    const client = await createConnectedClient();
    fetchSpy.mockRejectedValue(new TypeError('Failed to fetch'));
    await expect(client.getThreadEmails('thread-1')).rejects.toThrow();
    fetchSpy.mockResolvedValue(mockFetchResponse(200, { methodResponses: [['error', { type: 'serverFail' }, '0'], ['error', { type: 'invalidResultReference' }, '1']] }));
    await expect(client.getThreadEmails('thread-1')).rejects.toThrow('serverFail');
  });

  it('getThreadEmails batches truncated messages into a single follow-up Email/get', async () => {
    const client = await createConnectedClient();

    fetchSpy.mockResolvedValueOnce(
      mockFetchResponse(200, {
        methodResponses: [['Thread/get', { list: [{ id: 'thread-1', emailIds: ['email-1', 'email-2'] }] }, '0']],
      }),
    );

    const secondTruncated = { ...truncatedEmail(), id: 'email-2' };
    fetchSpy.mockResolvedValueOnce(
      mockFetchResponse(200, {
        methodResponses: [['Email/get', { list: [truncatedEmail(), secondTruncated] }, '0']],
      }),
    );

    fetchSpy.mockResolvedValueOnce(
      mockFetchResponse(200, {
        methodResponses: [
          [
            'Email/get',
            {
              list: [
                { id: 'email-1', bodyValues: { html1: { value: 'full-1', isTruncated: false } } },
                { id: 'email-2', bodyValues: { html1: { value: 'full-2', isTruncated: false } } },
              ],
            },
            '0',
          ],
        ],
      }),
    );

    const emails = await client.getThreadEmails('thread-1');

    // Thread/get, Email/get, then exactly ONE batched refetch (not one per message)
    expect(fetchSpy).toHaveBeenCalledTimes(3);
    const refetchBody = JSON.parse((fetchSpy.mock.calls[2]![1] as RequestInit).body as string);
    expect(refetchBody.methodCalls[0][1].ids.sort()).toEqual(['email-1', 'email-2']);
    expect(emails.find((e) => e.id === 'email-1')?.bodyValues?.html1.value).toBe('full-1');
    expect(emails.find((e) => e.id === 'email-2')?.bodyValues?.html1.value).toBe('full-2');
  });

  it('getEmail fetches a body just over the list cap in one request', async () => {
    // Opening one message needs all of its body; at the list-sized 256 kB cap
    // a 300 kB newsletter came back truncated and was fetched twice.
    const client = await createConnectedClient();
    const html = '<html>' + 'x'.repeat(300_000) + '</html>';
    fetchSpy.mockImplementation(async (_input: unknown, init?: RequestInit) => {
      const call = JSON.parse((init as RequestInit).body as string).methodCalls[0][1];
      const cap = call.maxBodyValueBytes as number;
      return mockFetchResponse(200, {
        methodResponses: [['Email/get', { list: [{
          ...truncatedEmail(),
          bodyValues: { html1: { value: html.slice(0, cap), isTruncated: html.length > cap } },
        }] }, '0']],
      });
    });

    const email = await client.getEmail('email-1');

    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(email?.bodyValues?.html1.value).toBe(html);
  });
});
