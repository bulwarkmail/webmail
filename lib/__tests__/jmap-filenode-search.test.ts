import { afterEach, describe, expect, it, vi } from 'vitest';
import { JMAPClient } from '../jmap/client';
import type { FileContentSearch } from '../jmap/files';

// The search inside files (#2752): what goes to the server for each account,
// and what its answers mean.

type Answer = { ids: string[] } | { type: string };
const FILES = 'urn:ietf:params:jmap:filenode';
const STALWART = 'urn:stalwart:jmap';

afterEach(() => { vi.restoreAllMocks(); });

/** The user's account, and Ann's that shares files, where Stalwart leaves its own capability out; `answers` by account. */
function setUp(answers: Record<string, Answer>, capabilities: Record<string, unknown> = { [FILES]: {}, [STALWART]: {} }) {
  const client = new JMAPClient('https://jmap.example.com', 'user', 'pass');
  const account = (name: string, accountCapabilities: object) => ({ name, isPersonal: name === 'user', isReadOnly: false, accountCapabilities });
  const accounts = { me: account('user', capabilities), ann: account('ann', { [FILES]: {} }) };
  Object.assign(client, {
    apiUrl: 'https://jmap.example.com/api', accountId: 'me', accounts, session: { accounts },
    capabilities: { 'urn:ietf:params:jmap:core': {}, [FILES]: {} },
  });
  const asked: Record<string, Record<string, unknown>> = {};
  vi.spyOn(globalThis, 'fetch').mockImplementation((async (_url: string, init: RequestInit) => {
    const { methodCalls } = JSON.parse(init.body as string) as { methodCalls: [string, Record<string, unknown>, string][] };
    const methodResponses = methodCalls.map(([method, args, id]) => {
      asked[args.accountId as string] = args;
      const answer = answers[args.accountId as string];
      return 'type' in answer ? ['error', answer, id] : [method, answer, id];
    });
    return { ok: true, status: 200, text: async () => JSON.stringify({ methodResponses }) } as Response;
  }) as never);
  return { asked, search: (query: string, options: Partial<FileContentSearch> = {}) => client.searchFileContents(query, { limit: 10, ...options }) };
}

describe('searchFileContents', () => {
  it('asks every account, and keeps files with the same id in two of them apart', async () => {
    const { asked, search } = setUp({ me: { ids: ['f1'] }, ann: { ids: ['f1', 'f2'] } });
    expect(await search('harbour', { exceptFolderId: 'trash' })).toEqual({ ids: ['f1', 'ann:f1', 'ann:f2'], hasMore: false, supported: true, failed: false });
    const words = { operator: 'OR', conditions: [{ body: 'harbour' }, { body: 'harbour*' }] };
    // The trash is the user's own: its id may be any folder of Ann's.
    expect(asked.me.filter).toEqual({ operator: 'AND', conditions: [{ operator: 'NOT', conditions: [{ ancestorId: 'trash' }] }, words] });
    expect(asked.ann.filter).toEqual(words);
  });

  it('looks in a folder of a shared drive by its own id, in its account only', async () => {
    const { asked, search } = setUp({ me: { ids: ['f9'] }, ann: { ids: ['f1'] } });
    expect((await search('"due soon"', { folderId: 'ann:d1' })).ids).toEqual(['ann:f1']);
    expect(asked.me).toBeUndefined();
    expect(asked.ann.filter).toEqual({ operator: 'AND', conditions: [{ ancestorId: 'd1' }, { body: '"due soon"' }] });
  });

  it('says when there is more than it was asked for', async () => {
    const { search } = setUp({ me: { ids: ['a', 'b', 'c'] }, ann: { ids: [] } });
    expect(await search('x', { limit: 2 })).toMatchObject({ ids: ['a', 'b'], hasMore: true });
  });

  it('tells a server that does not search inside files from one where it broke off', async () => {
    const refused = { type: 'unsupportedFilter' };
    expect(await setUp({ me: refused, ann: refused }).search('x')).toMatchObject({ ids: [], supported: false, failed: false });
    expect(await setUp({ me: { ids: ['f1'] }, ann: { type: 'serverFail' } }).search('x')).toMatchObject({ ids: ['f1'], supported: true, failed: true });
    // An account that shares no files with the user has nothing to find.
    expect(await setUp({ me: { ids: ['f1'] }, ann: { type: 'accountNotFound' } }).search('x')).toMatchObject({ ids: ['f1'], failed: false });
  });

  it('sends other servers the words as typed', async () => {
    const { asked, search } = setUp({ me: { ids: [] }, ann: { ids: [] } }, { [FILES]: {} });
    await search('harbour');
    expect(asked.me.filter).toEqual({ body: 'harbour' });
  });
});
