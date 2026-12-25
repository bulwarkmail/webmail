import { describe, it, expect, beforeAll, vi } from 'vitest';
import { answerMethodCalls } from '../../app/api/dev-jmap/_mock/dispatch';

// Mock the environment variable
beforeAll(() => {
  vi.stubEnv('DEV_MOCK_JMAP', 'true');
  // Inlined from DEV_MOCK_JMAP at build time in a real build.
  vi.stubEnv('NEXT_PUBLIC_DEV_MOCK_JMAP', 'true');
});

// We test via dynamic import to get a fresh module with env set
async function loadRoute() {
  // Clear module cache to reset mock email state between test suites
  const mod = await import('../../app/api/dev-jmap/[...path]/route');
  return mod;
}

function makeRequest(url: string, options?: globalThis.RequestInit): Request {
  return new Request(url, options);
}

describe('dev-jmap mock server', () => {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let POST: (request: any, ctx: { params: Promise<{ path: string[] }> }) => Promise<Response>;

  beforeAll(async () => {
    const mod = await loadRoute();
    POST = mod.POST as typeof POST;
  });

  describe('POST /api - text conditions as the app sends them', () => {
    // Search sends each quoted phrase and each `word*` as its own condition.
    async function queryIds(method: string, filter: Record<string, unknown>): Promise<string[]> {
      const req = makeRequest('http://localhost:3000/api/dev-jmap/api', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', host: 'localhost:3000' },
        body: JSON.stringify({ methodCalls: [[method, { accountId: 'dev-account-001', filter }, 'c0']] }),
      });
      const res = await POST(req, { params: Promise.resolve({ path: ['api'] }) });
      const data = await res.json();
      return data.methodResponses[0][1].ids;
    }

    it('matches a quoted phrase ANDed with a prefix in Email/query', async () => {
      const found = await queryIds('Email/query', { operator: 'AND', conditions: [{ text: '"sprint priorities"' }, { text: 'wee*' }] });
      expect(found.length).toBeGreaterThan(0);
      expect(await queryIds('Email/query', { operator: 'AND', conditions: [{ text: '"priorities sprint"' }, { text: 'wee*' }] })).toEqual([]);
    });

    it('resolves an AND of bounds and text parts in CalendarEvent/query', async () => {
      expect(await queryIds('CalendarEvent/query', {
        operator: 'AND',
        conditions: [
          { after: '2000-01-01T00:00:00Z' },
          { before: '2100-01-01T23:59:59Z' },
          { text: '"sprint planning"' },
          { text: 'plan*' },
        ],
      })).toEqual(['evt-002']);
    });

    it('resolves an AND of text parts in ContactCard/query', async () => {
      expect(await queryIds('ContactCard/query', {
        operator: 'AND',
        conditions: [{ text: '"sophie müller"' }, { text: 'euro*' }],
      })).toEqual(['contact-001']);
    });
  });

  it('puts a new subfolder and a moved folder where they were asked to go', async () => {
    const call = async (methodCalls: unknown[]) => {
      const req = makeRequest('http://localhost:3000/api/dev-jmap/api', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', host: 'localhost:3000' },
        body: JSON.stringify({ methodCalls }),
      });
      return (await (await POST(req, { params: Promise.resolve({ path: ['api'] }) })).json()).methodResponses;
    };
    const accountId = 'dev-account-001';
    const [[, made]] = await call([['Mailbox/set', { accountId, create: { a: { name: 'A', parentId: 'mb-inbox' }, b: { name: 'B' } } }, 'c0']]);
    const [a, b] = [made.created.a.id, made.created.b.id];
    const parents = async () => {
      const [[, got]] = await call([['Mailbox/get', { accountId, ids: null }, 'c0']]);
      return [a, b].map((id) => got.list.find((m: { id: string }) => m.id === id).parentId ?? null);
    };
    expect(await parents()).toEqual(['mb-inbox', null]);
    await call([['Mailbox/set', { accountId, update: { [a]: { parentId: null }, [b]: { parentId: a } } }, 'c0']]);
    expect(await parents()).toEqual([null, a]);
    await call([['Mailbox/set', { accountId, destroy: [a, b] }, 'c0']]);
  });

  describe('POST /api - Email/get', () => {
    it('should filter properties when specified', async () => {
      const req = makeRequest('http://localhost:3000/api/dev-jmap/api', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', host: 'localhost:3000' },
        body: JSON.stringify({
          methodCalls: [['Email/get', { accountId: 'dev-account-001', ids: ['email-001'], properties: ['id', 'subject'] }, 'c0']],
        }),
      });
      const res = await POST(req, { params: Promise.resolve({ path: ['api'] }) });
      const data = await res.json();
      const email = data.methodResponses[0][1].list[0];
      expect(email.id).toBe('email-001');
      expect(email.subject).toBeDefined();
      expect(email.bodyValues).toBeUndefined();
    });
  });

  describe('POST /api - PushSubscription lifecycle', () => {
    it('creates, verifies, lists, and destroys a push subscription', async () => {
      const relayFetch = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
        new Response(null, { status: 202 }),
      );

      try {
        const createReq = makeRequest('http://localhost:3000/api/dev-jmap/api', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', host: 'localhost:3000' },
          body: JSON.stringify({
            methodCalls: [['PushSubscription/set', {
              create: {
                new: {
                  deviceClientId: 'browser-device-1',
                  url: 'https://notifications.relay.bulwarkmail.org/api/push/jmap/browser-device-1',
                  types: ['Email'],
                  expires: '2030-01-01T00:00:00.000Z',
                },
              },
            }, 'c0']],
          }),
        });
        const createRes = await POST(createReq, { params: Promise.resolve({ path: ['api'] }) });
        const createData = await createRes.json();
        const id = createData.methodResponses[0][1].created.new.id as string;
        const verificationBody = JSON.parse(
          String(relayFetch.mock.calls[0]?.[1]?.body),
        ) as { verificationCode: string };

        expect(id).toMatch(/^push-/);
        expect(relayFetch).toHaveBeenCalledOnce();

        const verifyReq = makeRequest('http://localhost:3000/api/dev-jmap/api', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', host: 'localhost:3000' },
          body: JSON.stringify({
            methodCalls: [['PushSubscription/set', {
              update: { [id]: { verificationCode: verificationBody.verificationCode } },
            }, 'v0']],
          }),
        });
        const verifyRes = await POST(verifyReq, { params: Promise.resolve({ path: ['api'] }) });
        const verifyData = await verifyRes.json();
        expect(verifyData.methodResponses[0][1].updated[id]).toBeNull();

        const getReq = makeRequest('http://localhost:3000/api/dev-jmap/api', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', host: 'localhost:3000' },
          body: JSON.stringify({
            methodCalls: [['PushSubscription/get', { ids: [id] }, 'g0']],
          }),
        });
        const getRes = await POST(getReq, { params: Promise.resolve({ path: ['api'] }) });
        const getData = await getRes.json();
        expect(getData.methodResponses[0][1].list).toEqual([
          expect.objectContaining({ id, deviceClientId: 'browser-device-1' }),
        ]);

        const destroyReq = makeRequest('http://localhost:3000/api/dev-jmap/api', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', host: 'localhost:3000' },
          body: JSON.stringify({
            methodCalls: [['PushSubscription/set', { destroy: [id] }, 'd0']],
          }),
        });
        const destroyRes = await POST(destroyReq, { params: Promise.resolve({ path: ['api'] }) });
        const destroyData = await destroyRes.json();
        expect(destroyData.methodResponses[0][1].destroyed).toEqual([id]);
      } finally {
        relayFetch.mockRestore();
      }
    });
  });

  describe('POST /api - EmailSubmission destroy', () => {
    async function call(methodCalls: unknown[]) {
      const req = makeRequest('http://localhost:3000/api/dev-jmap/api', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', host: 'localhost:3000' },
        body: JSON.stringify({ methodCalls }),
      });
      const res = await POST(req, { params: Promise.resolve({ path: ['api'] }) });
      return (await res.json()).methodResponses;
    }

    it('removes a canceled scheduled submission and reports unknown ids as notFound', async () => {
      const [[, created]] = await call([['EmailSubmission/set', {
        accountId: 'dev-account-001',
        create: { s1: { emailId: 'email-001', identityId: 'identity-001', envelope: { mailFrom: { email: 'me@example.com', parameters: { HOLDFOR: '3600' } }, rcptTo: [] } } },
      }, 'c0']]);
      const id = created.created.s1.id as string;
      await call([['EmailSubmission/set', { accountId: 'dev-account-001', update: { [id]: { undoStatus: 'canceled' } } }, 'u0']]);

      const [[, result]] = await call([['EmailSubmission/set', { accountId: 'dev-account-001', destroy: [id, 'submission-unknown'] }, 'd0']]);

      expect(result.destroyed).toEqual([id]);
      expect(result.notDestroyed).toEqual({ 'submission-unknown': { type: 'notFound' } });
      const [[, got]] = await call([['EmailSubmission/get', { accountId: 'dev-account-001', ids: [id] }, 'g0']]);
      expect(got.list).toEqual([]);
    });
  });

  describe('POST /api - back-references', () => {
    it('should resolve #ids from Email/query result', async () => {
      const req = makeRequest('http://localhost:3000/api/dev-jmap/api', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', host: 'localhost:3000' },
        body: JSON.stringify({
          methodCalls: [
            ['Email/query', { accountId: 'dev-account-001', filter: { inMailbox: 'mb-inbox' }, limit: 2 }, 'q0'],
            ['Email/get', { accountId: 'dev-account-001', '#ids': { resultOf: 'q0', name: 'Email/query', path: 'ids' }, properties: ['id', 'subject'] }, 'g0'],
          ],
        }),
      });
      const res = await POST(req, { params: Promise.resolve({ path: ['api'] }) });
      const data = await res.json();
      expect(data.methodResponses).toHaveLength(2);
      expect(data.methodResponses[1][0]).toBe('Email/get');
      // The get should have resolved ids from the query
      expect(data.methodResponses[1][1].list.length).toBeGreaterThan(0);
    });
  });

  describe('POST /api - FileNode/set', () => {
    it('reads the size of a new file off its blob, like a real server', async () => {
      const upload = await POST(makeRequest('http://localhost:3000/api/dev-jmap/upload/dev-account-001/', {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain', host: 'localhost:3000' },
        body: 'hello',
      }), { params: Promise.resolve({ path: ['upload', 'dev-account-001'] }) });
      const { blobId } = await upload.json();

      const res = await POST(makeRequest('http://localhost:3000/api/dev-jmap/api', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', host: 'localhost:3000' },
        body: JSON.stringify({
          methodCalls: [['FileNode/set', {
            accountId: 'dev-account-001',
            create: {
              uploaded: { name: 'hello.txt', type: 'text/plain', blobId },
              // A copy points at the blob of a seeded node.
              copied: { name: 'copy.pdf', type: 'application/pdf', blobId: 'demo-blob-quarterly-report' },
            },
          }, '0']],
        }),
      }), { params: Promise.resolve({ path: ['api'] }) });
      const { created } = (await res.json()).methodResponses[0][1];
      expect(created.uploaded.size).toBe(5);
      expect(created.copied.size).toBe(40644);
    });

    it('keeps a folder that still holds something unless onDestroyRemoveChildren is set, like a real server', async () => {
      const fileNodeSet = async (args: Record<string, unknown>) => {
        const res = await POST(makeRequest('http://localhost:3000/api/dev-jmap/api', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', host: 'localhost:3000' },
          body: JSON.stringify({ methodCalls: [['FileNode/set', { accountId: 'dev-account-001', ...args }, '0']] }),
        }), { params: Promise.resolve({ path: ['api'] }) });
        return (await res.json()).methodResponses[0][1];
      };
      const folder = (await fileNodeSet({ create: { f: { name: 'Rollback test' } } })).created.f.id;
      const inside = (await fileNodeSet({ create: { x: { name: 'x.pdf', type: 'application/pdf', blobId: 'demo-blob-quarterly-report', parentId: folder } } })).created.x.id;

      expect((await fileNodeSet({ destroy: [folder] })).notDestroyed[folder].type).toBe('nodeHasChildren');
      expect((await fileNodeSet({ destroy: [inside] })).destroyed).toEqual([inside]);
      expect((await fileNodeSet({ destroy: [folder] })).destroyed).toEqual([folder]);
    });
  });
});

// The mock accepts any password; a build made without DEV_MOCK_JMAP (every
// release image) must not be able to switch it on at runtime.
describe('dev-jmap mock in a build made without it', () => {
  it('stays off even when DEV_MOCK_JMAP is set at runtime', async () => {
    vi.stubEnv('NEXT_PUBLIC_DEV_MOCK_JMAP', '');
    try {
      const { GET } = await loadRoute();
      const req = makeRequest('http://localhost:3000/api/dev-jmap/.well-known/jmap', {
        headers: { host: 'localhost:3000' },
      });
      const res = await GET(req as never, { params: Promise.resolve({ path: ['.well-known', 'jmap'] }) });
      expect(res.status).toBe(404);
    } finally {
      vi.stubEnv('NEXT_PUBLIC_DEV_MOCK_JMAP', 'true');
    }
  });
});

describe('development JMAP server method names', () => {
  it('answers names of object members as unknown methods', async () => {
    const names = ['constructor', '__proto__', 'toString', 'hasOwnProperty', 'valueOf'];
    const responses = await answerMethodCalls(names.map((name, i) => [name, {}, `c${i}`]));
    expect(responses).toEqual(names.map((name, i) => [
      'error',
      { type: 'unknownMethod', description: `Mock server does not implement ${name}` },
      `c${i}`,
    ]));
  });
});
