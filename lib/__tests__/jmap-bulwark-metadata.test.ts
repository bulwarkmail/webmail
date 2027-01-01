import { afterEach, beforeEach, describe, expect, it, vi, beforeAll, afterAll } from 'vitest';
import { JMAPClient } from '../jmap/client';
import { MetadataChangedError, MetadataRefusedError, MetadataTooLargeError, MetadataUnsupportedError, bulwarkEntries, isValidMetadataKey } from '../jmap/bulwark-metadata';
import recorded from './fixtures/stalwart-1.0.0-template-metadata.json';
import { SessionConnection } from '../jmap/core/session';

// A dropped connection is retried after a pause; the pause is not what these
// tests are about, so it doesn't hold them up.
const networkRetryDelay = SessionConnection.NETWORK_RETRY_DELAY_MS;
beforeAll(() => { SessionConnection.NETWORK_RETRY_DELAY_MS = 0; });
afterAll(() => { SessionConnection.NETWORK_RETRY_DELAY_MS = networkRetryDelay; });

// Bulwark keeps shared tags and templates in the Inbox metadata of an
// account, one namespace per item (each namespace holds at most 8 KB on
// Stalwart v1.0.0). Servers without metadata, and a request that fails,
// count as "not supported".

const METADATA_CAP = {
  'urn:ietf:params:jmap:metadata': {
    dataTypes: { Mailbox: { namespaces: [], supportsVendorNamespaces: true, supportsPrivate: true, maxDepth: 8 } },
  },
};

function session() {
  return {
    capabilities: { 'urn:ietf:params:jmap:core': {}, 'urn:ietf:params:jmap:mail': {}, 'urn:ietf:params:jmap:metadata': {} },
    accounts: {
      me: { name: 'me@example.org', isPersonal: true, accountCapabilities: { 'urn:ietf:params:jmap:mail': {}, ...METADATA_CAP } },
      team: { name: 'team@example.org', isPersonal: false, accountCapabilities: { 'urn:ietf:params:jmap:mail': {}, ...METADATA_CAP } },
      old: { name: 'old@example.org', isPersonal: false, accountCapabilities: { 'urn:ietf:params:jmap:mail': {} } },
    },
    primaryAccounts: { 'urn:ietf:params:jmap:mail': 'me' },
    apiUrl: 'https://mail.example.com/jmap/api',
    downloadUrl: 'https://mail.example.com/jmap/download/{accountId}/{blobId}/{name}',
    uploadUrl: 'https://mail.example.com/jmap/upload/{accountId}/',
    eventSourceUrl: '',
  };
}

const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });

let fetchSpy: ReturnType<typeof vi.spyOn>;
let client: JMAPClient;
let requests: Array<{ using: string[]; methodCalls: Array<[string, Record<string, unknown>, string]> }>;
let answer: (body: (typeof requests)[number]) => Response | Promise<Response>;

beforeEach(async () => {
  vi.useRealTimers();
  fetchSpy = vi.spyOn(globalThis, 'fetch');
  fetchSpy.mockResolvedValueOnce(json(session()));
  client = new JMAPClient('https://mail.example.com', 'me@example.org', 'pw');
  await client.connect();
  fetchSpy.mockReset();
  requests = [];
  fetchSpy.mockImplementation(async (_url: RequestInfo | URL, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body ?? '{}'));
    requests.push(body);
    return answer(body);
  });
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => vi.restoreAllMocks());

const inboxAnswer = (metadata: unknown, property = 'metadata') => json({
  methodResponses: [
    ['Mailbox/query', { ids: ['inbox-1'] }, 'q'],
    ['Mailbox/get', { list: [{ id: 'inbox-1', [property]: metadata }] }, 'g'],
  ],
});

describe('getBulwarkMetadata', () => {
  it('reads Bulwark\'s namespaces of the Inbox in a request of its own', async () => {
    answer = () => inboxAnswer({ 'org.bulwarkmail.tags': [{ id: 'urgent' }], 'org.bulwarkmail.template.a': { name: 'A' }, 'other.example': 1 });
    expect(await client.getBulwarkMetadata('team')).toEqual({ tags: [{ id: 'urgent' }], 'template.a': { name: 'A' } });
    expect(requests).toHaveLength(1);
    expect(requests[0].using).toContain('urn:ietf:params:jmap:metadata');
    expect(requests[0].methodCalls.map((c) => c[0])).toEqual(['Mailbox/query', 'Mailbox/get']);
    expect(requests[0].methodCalls[1][1].properties).toEqual(['id', 'metadata']);
  });

  it('reads private metadata when asked', async () => {
    answer = () => inboxAnswer({ 'org.bulwarkmail.templates': { x: 1 } }, 'privateMetadata');
    expect(await client.getBulwarkMetadata('me', { private: true })).toEqual({ templates: { x: 1 } });
    expect(requests[0].methodCalls[1][1].properties).toEqual(['id', 'privateMetadata']);
  });

  it('asks nothing of an account without the capability', async () => {
    answer = () => { throw new Error('should not be asked'); };
    expect(client.supportsBulwarkMetadata('old')).toBe(false);
    expect(await client.getBulwarkMetadata('old')).toBeNull();
    expect(requests).toHaveLength(0);
  });

  it('treats a dropped connection as unsupported and leaves the account alone afterwards', async () => {
    answer = () => { throw new TypeError('Failed to fetch'); };
    expect(await client.getBulwarkMetadata('team')).toBeNull();
    const asked = requests.length;
    expect(client.supportsBulwarkMetadata('team')).toBe(false);
    expect(await client.getBulwarkMetadata('team')).toBeNull();
    expect(requests).toHaveLength(asked);
    // Other accounts are not affected.
    expect(client.supportsBulwarkMetadata('me')).toBe(true);
  });
});

describe('setBulwarkMetadata', () => {
  it('patches one namespace of the Inbox and nothing else', async () => {
    answer = (body) => body.methodCalls[0][0] === 'Mailbox/set'
      ? json({ methodResponses: [['Mailbox/set', { updated: { 'inbox-1': null } }, '0']] })
      : inboxAnswer({});
    await client.setBulwarkMetadata('team', 'tags', [{ id: 'urgent', color: '#f00' }]);
    const set = requests.find((r) => r.methodCalls[0][0] === 'Mailbox/set')!;
    expect(set.methodCalls[0][1]).toEqual({
      accountId: 'team',
      update: { 'inbox-1': { 'metadata/org.bulwarkmail.tags': [{ id: 'urgent', color: '#f00' }] } },
    });
  });

  it('refuses an entry over 8 KB before asking, and passes on the server\'s size refusal', async () => {
    answer = (body) => body.methodCalls[0][0] === 'Mailbox/set'
      ? json({ methodResponses: [['Mailbox/set', { notUpdated: { 'inbox-1': { type: 'invalidProperties', description: 'Metadata size 70413 exceeds the maximum of 65536 bytes.' } } }, '0']] })
      : inboxAnswer({});
    await expect(client.setBulwarkMetadata('team', 'template.big', { body: 'x'.repeat(9000) })).rejects.toBeInstanceOf(MetadataTooLargeError);
    expect(requests.some((r) => r.methodCalls[0][0] === 'Mailbox/set')).toBe(false);
    await expect(client.setBulwarkMetadata('team', 'template.ok', { body: 'small' })).rejects.toBeInstanceOf(MetadataTooLargeError);
  });

  it('says unsupported for an account without metadata', async () => {
    await expect(client.setBulwarkMetadata('old', 'tags', [])).rejects.toBeInstanceOf(MetadataUnsupportedError);
  });

  it('passes on the type of Stalwart\'s refusal (recorded on v1.0.0)', async () => {
    answer = (body) => body.methodCalls[0][0] === 'Mailbox/set'
      ? json({ methodResponses: [['Mailbox/set', { ...(recorded.setForbidden.methodResponses[0][1] as object), notUpdated: { 'inbox-1': (recorded.setForbidden.methodResponses[0][1] as { notUpdated: { a: unknown } }).notUpdated.a } }, '0']] })
      : inboxAnswer({});
    const error = await client.setBulwarkMetadata('team', 'template.x', { name: 'x' }).catch((e) => e);
    expect(error).toBeInstanceOf(MetadataRefusedError);
    expect(error.type).toBe('forbidden');
    expect(error.message).toBe('Not allowed to modify metadata.');
  });
});

describe('patchBulwarkMetadata tied to a read', () => {
  const get = (state: string) => json({ methodResponses: [['Mailbox/query', { ids: ['a'] }, 'q'], ['Mailbox/get', { state, list: [{ id: 'a', metadata: {}, privateMetadata: {} }] }, 'g']] });

  it('asks for the state of that read, whatever was read after it, and tells a change apart', async () => {
    let state = 's1';
    answer = (body) => (body.methodCalls[0][0] === 'Mailbox/set'
      ? json({ methodResponses: [['error', { type: 'stateMismatch' }, '0']] })
      : get(state));
    const entries = (await client.getBulwarkMetadata('me'))!;
    state = 's2';
    await client.getBulwarkMetadata('me', { private: true });
    await expect(client.patchBulwarkMetadata('me', 'tags', [{ path: [], value: {} }], { since: entries })).rejects.toBeInstanceOf(MetadataChangedError);
    expect(requests.at(-1)!.methodCalls[0][1]).toMatchObject({ accountId: 'me', ifInState: 's1' });
  });
});

describe('a read without a connection', () => {
  it('says nothing about the server: it is asked again once there is one', async () => {
    const online = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    answer = () => { throw new TypeError('Failed to fetch'); };
    expect(await client.getBulwarkMetadata('me')).toBeNull();
    online.mockReturnValue(true);
    expect(client.supportsBulwarkMetadata('me')).toBe(true);
  });
});

describe('an answer without the metadata property', () => {
  it('means unsupported, never "every entry was removed"', async () => {
    answer = () => json({
      methodResponses: [
        ['Mailbox/query', { ids: ['inbox-1'] }, 'q'],
        ['Mailbox/get', { list: [{ id: 'inbox-1' }] }, 'g'],
      ],
    });
    expect(await client.getBulwarkMetadata('team')).toBeNull();
    expect(client.supportsBulwarkMetadata('team')).toBe(false);
  });
});

describe('helpers', () => {
  it('accepts lowercase dotted keys only', () => {
    expect(isValidMetadataKey('template.abc-1')).toBe(true);
    expect(isValidMetadataKey('Tags')).toBe(false);
    expect(isValidMetadataKey('a/b')).toBe(false);
    expect(isValidMetadataKey('.x')).toBe(false);
  });

  it('ignores other vendors and non-objects', () => {
    expect(bulwarkEntries(null)).toEqual({});
    expect(bulwarkEntries({ 'org.bulwarkmail': 1, 'org.bulwarkmailx.a': 2, 'org.bulwarkmail.a': 3 })).toEqual({ a: 3 });
  });
});
