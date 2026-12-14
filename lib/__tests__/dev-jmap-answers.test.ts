/**
 * Pins every answer of the in-process JMAP server (app/api/dev-jmap) for a
 * fixed clock and fixed randomness: the session, each method against the
 * seeded data, writes and what later reads see of them, back-references,
 * request limits, uploads and downloads. Development, the tests and the
 * public demo all talk to it, so its answers must not drift.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

// The seeded calendar puts its events at local times of the machine it runs
// on. The answers below were recorded in this zone; set before the server
// module loads, so they are the same on a machine in any zone.
vi.hoisted(() => { process.env.TZ = 'Europe/Berlin'; });

vi.mock('@/lib/admin/third-party-mode', () => ({ isNoThirdPartyTrafficOn: async () => false }));

type Handler = (request: Request, ctx: { params: Promise<{ path: string[] }> }) => Promise<Response>;
let GET: Handler;
let POST: Handler;

const BASE = 'http://localhost:3000/api/dev-jmap/';

function ctx(url: string) {
  const path = new URL(url).pathname.replace('/api/dev-jmap/', '').split('/').filter(Boolean);
  return { params: Promise.resolve({ path }) };
}

async function describeResponse(res: Response) {
  const type = res.headers.get('content-type') ?? '';
  const headers = Object.fromEntries([...res.headers.entries()].filter(([k]) => k !== 'date' && k !== 'vary'));
  const body = type.includes('json') ? await res.json() : type.includes('event-stream') ? null : await res.text();
  return { status: res.status, headers, body };
}

async function get(path: string) {
  const url = BASE + path;
  return describeResponse(await GET(new Request(url, { headers: { host: 'localhost:3000' } }), ctx(url)));
}

async function post(path: string, body: BodyInit, type = 'application/json') {
  const url = BASE + path;
  return describeResponse(await POST(new Request(url, { method: 'POST', body, headers: { 'content-type': type, host: 'localhost:3000' } }), ctx(url)));
}

const jmap = (methodCalls: unknown[]) => post('api', JSON.stringify({ using: [], methodCalls }));
const A = 'dev-account-001';

beforeAll(async () => {
  vi.stubEnv('DEV_MOCK_JMAP', 'true');
  vi.stubEnv('NEXT_PUBLIC_DEV_MOCK_JMAP', 'true');
  vi.stubEnv('DEV_MOCK_JMAP_TODAY', '');
  vi.stubEnv('DEV_MOCK_JMAP_BENCH', '');
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-03-10T09:30:00Z'));
  let seed = 1;
  vi.spyOn(Math, 'random').mockImplementation(() => {
    seed = (seed * 16807) % 2147483647;
    return seed / 2147483647;
  });
  let uuid = 0;
  vi.spyOn(crypto, 'randomUUID').mockImplementation(() => `00000000-0000-4000-8000-${String(++uuid).padStart(12, '0')}` as `${string}-${string}-${string}-${string}-${string}`);
  vi.resetModules();
  const mod = await import('../../app/api/dev-jmap/[...path]/route');
  GET = mod.GET as unknown as Handler;
  POST = mod.POST as unknown as Handler;
});

afterAll(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

// One sequence: the server keeps state, so each step sees the ones before.
describe('dev-jmap answers', () => {
  it('session', async () => {
    expect(await get('.well-known/jmap')).toMatchSnapshot();
  });

  it('reads the seeded data', async () => {
    expect(await jmap([
      ['Core/echo', { hello: 'world' }, 'c0'],
      ['Mailbox/get', { accountId: A, ids: null }, 'c1'],
      ['Email/query', { accountId: A, filter: { inMailbox: 'mb-inbox' }, sort: [{ property: 'receivedAt', isAscending: false }], limit: 10, calculateTotal: true, collapseThreads: true }, 'c2'],
      ['Email/get', { accountId: A, '#ids': { resultOf: 'c2', name: 'Email/query', path: '/ids' }, properties: null, fetchHTMLBodyValues: true }, 'c3'],
      ['Thread/get', { accountId: A, '#ids': { resultOf: 'c3', name: 'Email/get', path: '/list/*/threadId' } }, 'c4'],
      ['Email/changes', { accountId: A, sinceState: 'x' }, 'c5'],
      ['Identity/get', { accountId: A }, 'c6'],
      ['Quota/get', { accountId: A }, 'c7'],
      ['VacationResponse/get', { accountId: A }, 'c8'],
    ])).toMatchSnapshot();
  });

  it('answers email queries with filters, search and paging', async () => {
    expect(await jmap([
      ['Email/query', { accountId: A, filter: { text: 'invoice' } }, 'q1'],
      ['Email/query', { accountId: A, filter: { operator: 'OR', conditions: [{ from: 'anna' }, { subject: '"quarterly report"' }] } }, 'q2'],
      ['Email/query', { accountId: A, filter: { operator: 'NOT', conditions: [{ hasKeyword: '$seen' }] }, position: 2, limit: 3 }, 'q3'],
      ['Email/query', { accountId: A, filter: { inMailbox: 'mb-sent', hasAttachment: true }, sort: [{ property: 'size', isAscending: true }] }, 'q4'],
      ['Email/query', { accountId: A, filter: { after: '2026-03-01T00:00:00Z', before: '2026-03-09T00:00:00Z' } }, 'q5'],
      ['Email/query', { accountId: A, filter: { inMailbox: 'mb-inbox', hasKeyword: '$flagged' } }, 'q6'],
      ['Email/query', { accountId: A, filter: { inMailboxOtherThan: ['mb-trash', 'mb-junk'], notKeyword: '$seen' } }, 'q7'],
    ])).toMatchSnapshot();
  });

  it('reads contacts, calendars, files, sieve and push', async () => {
    expect(await jmap([
      ['AddressBook/get', { accountId: A }, 'a1'],
      ['ContactCard/query', { accountId: A, filter: { text: 'mar' } }, 'a2'],
      ['ContactCard/get', { accountId: A, '#ids': { resultOf: 'a2', name: 'ContactCard/query', path: '/ids' } }, 'a3'],
      ['ContactCard/get', { accountId: A, ids: null }, 'a3b'],
      ['Calendar/get', { accountId: A }, 'a4'],
      ['CalendarEvent/query', { accountId: A, filter: { after: '2026-03-01T00:00:00', before: '2026-03-31T00:00:00' } }, 'a5'],
      ['CalendarEvent/get', { accountId: A, ids: null }, 'a6'],
      ['SieveScript/get', { accountId: A }, 'a7'],
      ['PushSubscription/get', { ids: null }, 'a8'],
      ['FileNode/query', { accountId: A, filter: { parentId: null } }, 'a9'],
      ['FileNode/get', { accountId: A, ids: null }, 'a10'],
      ['EmailSubmission/query', { accountId: A }, 'a11'],
      ['EmailSubmission/get', { accountId: A, ids: null }, 'a12'],
    ])).toMatchSnapshot();
  });

  it('writes mail and sees the writes', async () => {
    expect(await jmap([
      ['Mailbox/set', { accountId: A, create: { nf: { name: 'Projects', parentId: null } }, update: { 'mb-archive': { name: 'Old', sortOrder: 9 } } }, 's1'],
      ['Email/set', { accountId: A, update: { 'email-001': { 'keywords/$seen': true, 'keywords/$flagged': true }, 'email-002': { mailboxIds: { 'mb-archive': true } } } }, 's2'],
      ['Email/set', { accountId: A, create: { d1: { mailboxIds: { 'mb-drafts': true }, keywords: { $draft: true, $seen: true }, from: [{ name: 'Dev', email: 'dev@localhost' }], to: [{ name: 'X', email: 'x@example.com' }], subject: 'Draft', bodyValues: { b: { value: 'Hello' } }, textBody: [{ partId: 'b', type: 'text/plain' }] } } }, 's3'],
      ['EmailSubmission/set', { accountId: A, create: { sub1: { '#emailId': 'd1', emailId: '#d1', identityId: 'identity-001', envelope: null } }, onSuccessUpdateEmail: { '#sub1': { 'mailboxIds/mb-drafts': null, 'mailboxIds/mb-sent': true, 'keywords/$draft': null } } }, 's4'],
      ['EmailSubmission/set', { accountId: A, create: { sub2: { emailId: 'email-003', identityId: 'identity-001', envelope: { mailFrom: { email: 'dev@localhost', parameters: { HOLDUNTIL: '2026-03-11T08:00:00Z' } }, rcptTo: [{ email: 'y@example.com' }] } } } }, 's5'],
      ['EmailSubmission/query', { accountId: A, filter: { undoStatus: 'pending' } }, 's6'],
      ['EmailSubmission/get', { accountId: A, '#ids': { resultOf: 's6', name: 'EmailSubmission/query', path: '/ids' } }, 's7'],
      ['Email/set', { accountId: A, destroy: ['email-004', 'missing-id'] }, 's8'],
      ['Mailbox/get', { accountId: A }, 's9'],
      ['Email/get', { accountId: A, ids: ['email-001', 'email-002', 'email-004'] }, 's10'],
    ])).toMatchSnapshot();
    expect(await jmap([
      ['Mailbox/set', { accountId: A, destroy: ['mb-archive', 'mb-none'] }, 't1'],
      ['Email/query', { accountId: A, filter: { inMailbox: 'mb-trash' } }, 't2'],
    ])).toMatchSnapshot();
  });

  it('writes identities, contacts, calendars, vacation and sieve', async () => {
    expect(await jmap([
      ['Identity/set', { accountId: A, create: { i1: { name: 'Alias', email: 'alias@localhost' } }, update: { 'identity-001': { name: 'Renamed' } }, destroy: ['identity-404'] }, 'w1'],
      ['Identity/get', { accountId: A }, 'w2'],
      ['ContactCard/set', { accountId: A, create: { k1: { name: { components: [{ kind: 'given', value: 'Zed' }] }, emails: { e: { address: 'zed@example.com' } } } }, update: { 'contact-001': { notes: 'x' } }, destroy: ['contact-002'] }, 'w3'],
      ['ContactCard/query', { accountId: A, filter: { email: 'zed@' } }, 'w4'],
      ['AddressBook/set', { accountId: A, create: { b1: { name: 'Work' } }, update: { 'ab-1': { name: 'Mine' } } }, 'w5'],
      ['AddressBook/get', { accountId: A }, 'w6'],
      ['CalendarEvent/set', { accountId: A, create: { e1: { title: 'x' } } }, 'w7'],
      ['VacationResponse/set', { accountId: A, update: { singleton: { isEnabled: true } } }, 'w8'],
      ['SieveScript/set', { accountId: A, create: { s: { name: 'filters' } } }, 'w9'],
    ])).toMatchSnapshot();
  });

  it('keeps push subscriptions', async () => {
    const created = await jmap([
      ['PushSubscription/set', { create: { p1: { deviceClientId: 'device-1', url: 'https://notifications.relay.bulwarkmail.org/push/abc', types: ['Email', 'Mailbox'] } } }, 'p1'],
      ['PushSubscription/set', { create: { p2: { deviceClientId: 'device-2', url: 'https://evil.example/push', types: null } } }, 'p2'],
      ['PushSubscription/get', { ids: null }, 'p3'],
    ]);
    expect(created).toMatchSnapshot();
    const list = (created.body as { methodResponses: [string, { list?: Array<{ id: string }> }, string][] }).methodResponses[2][1].list ?? [];
    expect(await jmap([
      ['PushSubscription/set', { update: Object.fromEntries(list.map((s) => [s.id, { verificationCode: 'wrong' }])) }, 'p4'],
      ['PushSubscription/set', { destroy: [...list.map((s) => s.id), 'nope'] }, 'p5'],
      ['PushSubscription/get', { ids: null }, 'p6'],
    ])).toMatchSnapshot();
  });

  it('writes files and round-trips uploads', async () => {
    const upload = await post(`upload/${A}/`, 'file bytes', 'text/plain');
    expect(upload).toMatchSnapshot();
    const blobId = (upload.body as { blobId: string }).blobId;
    expect(await get(`download/${A}/${blobId}/note.txt?accept=text/plain`)).toMatchSnapshot();
    expect(await jmap([
      ['FileNode/set', { accountId: A, create: { f1: { '@type': 'Directory', parentId: null, name: 'Folder' }, f2: { '@type': 'File', parentId: '#f1', name: 'note.txt', blobId, mediaType: 'text/plain', size: 10 } } }, 'f1'],
      ['FileNode/query', { accountId: A, filter: { text: 'note' } }, 'f2'],
      ['FileNode/get', { accountId: A, '#ids': { resultOf: 'f2', name: 'FileNode/query', path: '/ids' } }, 'f3'],
    ])).toMatchSnapshot();
    const nodes = await jmap([['FileNode/get', { accountId: A, ids: null }, 'f4']]);
    const list = (nodes.body as { methodResponses: [string, { list: Array<{ id: string; name: string; type: string | null; blobId: string | null }> }, string][] }).methodResponses[0][1].list;
    const doc = list.find((n) => n.name.endsWith('.odt'));
    const file = list.find((n) => n.name === 'note.txt');
    expect(await jmap([
      ['FileNode/set', { accountId: A, update: { [file!.id]: { name: 'renamed.txt' } }, destroy: ['missing'] }, 'f5'],
      ['FileNode/set', { accountId: A, destroy: [file!.id], onDestroyRemoveChildren: true }, 'f6'],
    ])).toMatchSnapshot();
    if (doc?.blobId) {
      const res = await GET(new Request(`${BASE}download/${A}/${doc.blobId}/x.odt`), ctx(`${BASE}download/${A}/${doc.blobId}/x.odt`));
      expect({ status: res.status, type: res.headers.get('content-type'), size: (await res.arrayBuffer()).byteLength > 100 }).toMatchSnapshot();
    }
  });

  it('serves attachment and unknown blobs', async () => {
    expect(await get(`download/${A}/blob-att-001/Q1-Bericht.pdf?accept=application/pdf`)).toMatchSnapshot();
    expect(await get(`download/${A}/blob-nope/thing%20one.bin`)).toMatchSnapshot();
  });

  it('opens the event stream with a state event', async () => {
    const url = `${BASE}eventsource?types=*&ping=30`;
    const res = await GET(new Request(url), ctx(url));
    const reader = res.body!.getReader();
    const first = new TextDecoder().decode((await reader.read()).value);
    await reader.cancel();
    expect({ status: res.status, type: res.headers.get('content-type'), first }).toMatchSnapshot();
  });

  it('enforces limits and refuses what it does not know', async () => {
    const many = Array.from({ length: 17 }, (_, i) => ['Core/echo', {}, `m${i}`]);
    expect(await jmap(many)).toMatchSnapshot();
    expect(await jmap([
      ['Email/get', { accountId: A, ids: Array.from({ length: 501 }, (_, i) => `e${i}`) }, 'l1'],
      ['Email/set', { accountId: A, destroy: Array.from({ length: 501 }, (_, i) => `e${i}`) }, 'l2'],
      ['Foo/bar', {}, 'l3'],
    ])).toMatchSnapshot();
    expect(await post('api', '{not json')).toMatchSnapshot();
    expect(await post('api', JSON.stringify({ using: [] }))).toMatchSnapshot();
    expect(await post('nowhere', '{}')).toMatchSnapshot();
    expect(await get('nowhere')).toMatchSnapshot();
  });

  it('is off without the switch', async () => {
    vi.stubEnv('DEV_MOCK_JMAP', 'false');
    expect(await get('.well-known/jmap')).toMatchSnapshot();
    expect(await post('api', '{}')).toMatchSnapshot();
    vi.stubEnv('DEV_MOCK_JMAP', 'true');
  });
});
