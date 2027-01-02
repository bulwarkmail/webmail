/**
 * A scripted JMAP server behind a stubbed `fetch`, for tests that pin down
 * which requests the client sends and what it makes of the answers.
 *
 * Every API request is recorded with its `using` list and method calls. In
 * `ok` mode each call gets a plausible answer for its method; in `error`
 * mode every call is answered with a method error, which shows how a client
 * method treats a refused call (throw, empty result, or carry on).
 */
import { vi } from 'vitest';
import type { JmapMethodCall } from '../core/protocol';

export const SERVER = 'https://jmap.example.test';
export const PRIMARY = 'A';
export const SHARED = 'B';


export interface RecordedRequest {
  using: string[];
  calls: JmapMethodCall[];
}

/**
 * How the server answers:
 * - ok: every call with a plausible result;
 * - error / errnodesc: every call with a method error, with or without a description;
 * - seterror: /set, /copy and /import calls with a method error, the rest ok;
 * - notset / notsetnodesc: every object of a /set, /copy or /import refused
 *   (notCreated, notUpdated, notDestroyed), with or without a description;
 * - missing: a response with no answers at all;
 * - http500: an HTTP 500 problem document;
 * - throw: fetch itself fails, as on a dropped connection;
 * - firstok: the first call of each request answered, the others refused.
 */
export const SERVER_MODES = ['ok', 'error', 'errnodesc', 'seterror', 'notset', 'notsetnodesc', 'missing', 'http500', 'throw', 'firstok'] as const;
export type ServerMode = typeof SERVER_MODES[number];

const WRITE_METHOD = /\/(set|copy|import)$/;

/** The answer to one call under `mode`; null when the call is answered normally. */
function refusedAnswer(mode: ServerMode, index: number, method: string, args: Record<string, unknown>, ok: () => Record<string, unknown>): [string, Record<string, unknown>] | null {
  const refused = { type: 'forbidden', description: `${method} refused` };
  switch (mode) {
    case 'error': return ['error', { type: 'serverFail', description: `${method} refused` }];
    case 'errnodesc': return ['error', { type: 'serverFail' }];
    case 'seterror': return WRITE_METHOD.test(method) ? ['error', { type: 'serverFail', description: `${method} refused` }] : null;
    case 'firstok': return index === 0 ? null : ['error', { type: 'serverFail', description: `${method} refused` }];
    case 'notset':
    case 'notsetnodesc': {
      if (!WRITE_METHOD.test(method)) return null;
      const setError = mode === 'notset' ? refused : { type: 'forbidden' };
      const keys = (value: unknown) => (Array.isArray(value) ? value as string[] : Object.keys((value ?? {}) as object));
      const all = (ids: string[]) => (ids.length ? Object.fromEntries(ids.map((id) => [id, setError])) : null);
      if (method === 'Blob/copy') return [method, { copied: {}, notCopied: all(keys(args.blobIds)) }];
      const result = ok();
      return [method, {
        ...result, created: null, updated: null, destroyed: [],
        notCreated: all(keys(args.create ?? args.emails)), notUpdated: all(keys(args.update)), notDestroyed: all(keys(args.destroy)),
      }];
    }
    default: return null;
  }
}

/** The folders a Mailbox/get without ids lists, one per role (`mb-<role>`). */
const ROLE_FOLDERS = ['inbox', 'drafts', 'sent', 'trash', 'junk', 'archive'];

const ACCOUNT_CAPABILITIES = {
  'urn:ietf:params:jmap:mail': { emailQuerySortOptions: ['receivedAt', 'sentAt', 'hasKeyword', 'from', 'subject'], maxMailboxDepth: 10 },
  'urn:ietf:params:jmap:submission': { maxDelayedSend: 7 * 24 * 3600, submissionExtensions: { DSN: [], REQUIRETLS: [] } },
  'urn:ietf:params:jmap:vacationresponse': {},
  'urn:ietf:params:jmap:sieve': { implementation: 'test', maxSizeScriptName: 512, sieveExtensions: ['fileinto', 'vacation'] },
  'urn:ietf:params:jmap:contacts': { mayCreateAddressBook: true, mediaTypes: ['image/png'] },
  'urn:ietf:params:jmap:calendars': { maxParticipantsPerEvent: 50, mayCreateCalendar: true, maxExpandedQueryDuration: 'P400D' },
  'urn:ietf:params:jmap:principals': { currentUserPrincipalId: 'p-me' },
  'urn:ietf:params:jmap:principals:owner': { accountIdForPrincipal: 'A', principalId: 'p-me' },
  'urn:ietf:params:jmap:principals:availability': { maxAvailabilityDuration: 'P365D' },
  'urn:ietf:params:jmap:filenode': { maxFileNodeDepth: 8, maxSizeFileNodeName: 255 },
  'urn:ietf:params:jmap:quota': {},
  'urn:ietf:params:jmap:blob': { maxSizeBlobSet: 10_000_000, supportedDigestAlgorithms: [] },
  'urn:ietf:params:jmap:mail:share': {},
  'urn:ietf:params:jmap:emailpush': {},
  'urn:ietf:params:jmap:metadata': { dataTypes: { Mailbox: { supportsVendorNamespaces: true, supportsPrivate: true } } },
  'urn:stalwart:jmap': {},
};

export function sessionResource(futureRelease = false) {
  const accountCapabilities = structuredClone(ACCOUNT_CAPABILITIES);
  if (futureRelease) Object.assign(accountCapabilities['urn:ietf:params:jmap:submission'].submissionExtensions, { FUTURERELEASE: [] });
  return {
    username: 'me@example.test',
    apiUrl: `${SERVER}/jmap/`,
    downloadUrl: `${SERVER}/jmap/download/{accountId}/{blobId}/{name}?accept={type}`,
    uploadUrl: `${SERVER}/jmap/upload/{accountId}/`,
    eventSourceUrl: `${SERVER}/jmap/eventsource/?types={types}&closeafter={closeafter}&ping={ping}`,
    state: 'session-1',
    capabilities: {
      'urn:ietf:params:jmap:core': {
        maxSizeUpload: 50_000_000, maxConcurrentUpload: 4, maxSizeRequest: 10_000_000, maxConcurrentRequests: 4,
        maxCallsInRequest: 16, maxObjectsInGet: 500, maxObjectsInSet: 500, collationAlgorithms: [],
      },
      ...accountCapabilities,
    },
    accounts: {
      [PRIMARY]: { name: 'me@example.test', isPersonal: true, isReadOnly: false, accountCapabilities },
      [SHARED]: { name: 'team@example.test', isPersonal: false, isReadOnly: false, accountCapabilities },
    },
    primaryAccounts: Object.fromEntries(Object.keys(ACCOUNT_CAPABILITIES).map((urn) => [urn, PRIMARY])),
  };
}

/** A minimal object of the data type a /get returns, so callers can map it. */
function objectOf(type: string, id: string): Record<string, unknown> {
  switch (type) {
    case 'Email':
      return { id, threadId: `t-${id}`, blobId: `blob-${id}`, mailboxIds: { 'mb-inbox': true }, keywords: { $seen: true }, size: 10,
        receivedAt: '2026-01-02T03:04:05Z', sentAt: '2026-01-02T03:04:05Z', subject: 'Hello', from: [{ name: 'Ann', email: 'ann@example.test' }],
        to: [{ email: 'me@example.test' }], messageId: [`${id}@example.test`], preview: 'Hi' };
    case 'Mailbox':
      return { id, name: `Folder ${id}`, parentId: null, role: ROLE_FOLDERS.find((role) => id === `mb-${role}`) ?? null, sortOrder: 0, totalEmails: 1, unreadEmails: 0, totalThreads: 1, unreadThreads: 0, isSubscribed: true };
    case 'Thread':
      return { id, emailIds: [`e-${id}`] };
    case 'Identity':
      return { id, name: 'Me', email: 'me@example.test', mayDelete: true };
    case 'EmailSubmission':
      return { id, emailId: 'e1', identityId: 'id-1', threadId: 't-e1', undoStatus: 'pending', sendAt: '2099-01-01T00:00:00Z',
        envelope: { mailFrom: { email: 'me@example.test' }, rcptTo: [{ email: 'ann@example.test' }] } };
    case 'SieveScript':
      return { id, name: `script-${id}`, blobId: `blob-${id}`, isActive: false };
    case 'AddressBook':
      return { id, name: `Book ${id}`, isDefault: id === 'q1', isSubscribed: true, myRights: { mayRead: true, mayWrite: true, mayShare: true, mayDelete: true } };
    case 'ContactCard':
      return { id, uid: `uid-${id}`, addressBookIds: { q1: true }, name: { full: 'Ann' }, emails: { e: { address: 'ann@example.test' } } };
    case 'Calendar':
      return { id, name: `Calendar ${id}`, color: '#000', isDefault: id === 'q1', isSubscribed: true, isVisible: true, myRights: { mayReadItems: true, mayWriteAll: true, mayDelete: true, mayShare: true } };
    case 'CalendarEvent':
      return { id, '@type': 'Event', uid: `uid-${id}`, calendarIds: { q1: true }, title: 'Meeting', start: '2026-01-02T10:00:00', duration: 'PT1H',
        timeZone: 'Europe/Berlin', utcStart: '2026-01-02T09:00:00Z', utcEnd: '2026-01-02T10:00:00Z' };
    case 'FileNode':
      return { id, name: `file-${id}`, parentId: null, blobId: `blob-${id}`, type: 'text/plain', size: 5, created: '2026-01-01T00:00:00Z', modified: '2026-01-01T00:00:00Z',
        myRights: { mayRead: true, mayAddChildren: true, mayRename: true, mayDelete: true, mayModifyContent: true, mayShare: true } };
    case 'Principal':
      return { id, type: 'individual', name: `Person ${id}`, email: `${id}@example.test` };
    case 'PushSubscription':
      return { id, deviceClientId: 'device', url: 'https://push.example.test', types: ['Email'] };
    case 'VacationResponse':
      return { id: 'singleton', isEnabled: false, subject: null, textBody: null };
    case 'Quota':
      return { id, resourceType: 'octets', used: 10, hardLimit: 100, scope: 'account', name: 'mail', types: ['Mail'] };
    default:
      return { id };
  }
}

function okAnswer(method: string, args: Record<string, unknown>, served: Map<string, number>): Record<string, unknown> {
  const [type, verb] = method.split('/');
  const accountId = args.accountId ?? PRIMARY;
  if (method === 'Blob/copy') {
    const blobIds = (args.blobIds ?? []) as string[];
    return { fromAccountId: args.fromAccountId, accountId, copied: Object.fromEntries(blobIds.map(id => [id, `copy-${id}`])) };
  }
  switch (verb) {
    case 'get': {
      const raw = args.ids ?? (args['#ids'] ? ['r1'] : null);
      const ids = Array.isArray(raw) ? raw as string[]
        : type === 'VacationResponse' ? ['singleton']
          : type === 'Mailbox' ? ROLE_FOLDERS.map((role) => `mb-${role}`)
            : ['q1', 'q2'];
      return { accountId, state: `${type}-state-1`, list: ids.map((id) => objectOf(type, String(id))), notFound: [] };
    }
    case 'query': {
      // The first query of a kind lists two ids, every later one none: paging
      // loops in the client end after one page.
      const key = `${method} ${JSON.stringify(args.filter ?? null)} ${args.position ?? 0}`;
      const seen = served.get(key) ?? 0;
      served.set(key, seen + 1);
      const filter = args.filter as { role?: string } | undefined;
      const first = type === 'Mailbox' && filter?.role ? [`mb-${filter.role}`] : ['q1', 'q2'];
      const ids = seen === 0 && !args.position ? first : [];
      return { accountId, queryState: `${type}-query-1`, canCalculateChanges: false, position: 0, ids, total: ids.length };
    }
    case 'set': {
      const created = Object.fromEntries(Object.keys((args.create ?? {}) as object).map((key) => [key, { id: `new-${key}`, blobId: `blob-new-${key}`, threadId: `t-new-${key}`, size: 1 }]));
      const updated = Object.fromEntries(Object.keys((args.update ?? {}) as object).map((key) => [key, null]));
      return { accountId, oldState: `${type}-state-1`, newState: `${type}-state-2`, created, updated, destroyed: args.destroy ?? [], notCreated: {}, notUpdated: {}, notDestroyed: {} };
    }
    case 'changes':
      return { accountId, oldState: args.sinceState, newState: `${type}-state-2`, hasMoreChanges: false, created: [], updated: [], destroyed: [] };
    case 'copy':
    case 'import': {
      const source = (args.create ?? args.emails ?? {}) as Record<string, unknown>;
      return { accountId, fromAccountId: args.fromAccountId, created: Object.fromEntries(Object.keys(source).map((key) => [key, { id: `new-${key}`, blobId: `blob-new-${key}` }])), notCreated: {} };
    }
    case 'parse':
      return { accountId, parsed: Object.fromEntries(((args.blobIds ?? []) as string[]).map((id) => [id, type === 'CalendarEvent' ? [objectOf('CalendarEvent', 'p1')] : objectOf('Email', 'parsed')])), notParsable: [], notFound: [] };
    case 'validate':
      return { accountId, error: null };
    case 'echo':
      return args;
    case 'getAvailability':
      return { list: [{ utcStart: '2026-01-02T09:00:00Z', utcEnd: '2026-01-02T10:00:00Z', busyStatus: 'confirmed' }] };
    default:
      return { accountId };
  }
}

export interface FakeServer {
  requests: RecordedRequest[];
  mode: ServerMode;
  fetch: ReturnType<typeof vi.fn>;
}

/** Stubs `fetch` with the fake server; the caller unstubs globals after the test. */
export function installFakeServer(fixture: { futureRelease?: boolean; fileId?: string; inboxMetadata?: boolean; resolveIds?: boolean } = {}): FakeServer {
  // Identity and script creation both read back the newly created object.
  const created = new Map<string, Record<string, unknown>[]>();
  const served = new Map<string, number>();
  const server: FakeServer = { requests: [], mode: 'ok', fetch: vi.fn() };
  server.fetch.mockImplementation(async (input: unknown, init?: RequestInit) => {
    const url = String(input);
    const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
    if (url.includes('/.well-known/jmap')) return json(sessionResource(fixture.futureRelease));
    if (url.includes('/jmap/upload/')) {
      const body = init?.body as Blob | undefined;
      return json({ accountId: PRIMARY, blobId: 'uploaded-blob', type: body?.type || 'application/octet-stream', size: body?.size ?? 0 });
    }
    if (url.includes('/jmap/download/')) return new Response('BEGIN:VCALENDAR\r\nEND:VCALENDAR\r\n', { status: 200, headers: { 'Content-Type': 'text/plain' } });
    if (url.startsWith(`${SERVER}/jmap/`) && init?.method === 'POST') {
      const body = JSON.parse(String(init.body)) as { using: string[]; methodCalls: JmapMethodCall[] };
      server.requests.push({ using: body.using, calls: body.methodCalls });
      const echo = body.methodCalls.every(([method]) => method === 'Core/echo');
      if (!echo && server.mode === 'throw') throw new TypeError('Failed to fetch');
      if (!echo && server.mode === 'http500') {
        return new Response(JSON.stringify({ type: 'about:blank', status: 500, detail: 'Internal server error' }), { status: 500, headers: { 'Content-Type': 'application/problem+json' } });
      }
      if (!echo && server.mode === 'missing') return json({ methodResponses: [], sessionState: 'session-1' });
      const methodResponses: Array<[string, Record<string, unknown>, string]> = [];
      body.methodCalls.forEach(([method, args, callId], index) => {
        const [type, verb] = method.split('/');
        const ok = (): Record<string, unknown> => {
          if (method === 'Mailbox/get' && fixture.inboxMetadata && args['#ids']) {
            return { accountId: args.accountId, list: [{ id: 'mb-inbox', metadata: {} }], notFound: [] };
          }
          if (method === 'FileNode/get' && fixture.fileId && !args.ids) {
            return okAnswer(method, { ...args, ids: [fixture.fileId] }, served);
          }
          if (verb === 'get' && !args.ids && created.has(type)) {
            return { accountId: args.accountId, list: created.get(type), notFound: [] };
          }
          const idRef = fixture.resolveIds ? (args['#ids'] as { resultOf: string } | undefined) : undefined;
          const resolvedIds = idRef && methodResponses.find(([, , id]) => id === idRef.resultOf)?.[1].ids;
          const ref = args['#destroy'] as { resultOf: string } | undefined;
          const destroy = ref && methodResponses.find(([, , id]) => id === ref.resultOf)?.[1].ids;
          const answer = okAnswer(method, destroy ? { ...args, destroy } : resolvedIds ? { ...args, ids: resolvedIds } : args, served);
          if (idRef && method === 'Email/get' && Array.isArray(answer.list)) {
            const queryCall = body.methodCalls.find(([, , cid]) => cid === idRef.resultOf);
            const inMailbox = (queryCall?.[1]?.filter as { inMailbox?: string } | undefined)?.inMailbox;
            if (inMailbox) {
              answer.list = (answer.list as Array<Record<string, unknown>>).map((item) => ({ ...item, mailboxIds: { [inMailbox]: true } }));
            }
          }
          return answer;
        };
        const refused = method === 'Core/echo' ? null : refusedAnswer(server.mode, index, method, args, ok);
        if (refused) methodResponses.push([...refused, callId]);
        else {
          const result = ok();
          if (method === 'Identity/set' || method === 'SieveScript/set') {
            const input = args.create as Record<string, Record<string, unknown>>;
            const objects = Object.entries(result.created as Record<string, { id: string }>).map(([key, { id }]) => ({
              ...objectOf(type, id), ...input[key],
              ...(type === 'SieveScript' && { isActive: args.onSuccessActivateScript === '#' + key }),
            }));
            if (objects.length) created.set(type, objects);
          }
          if (method === 'EmailSubmission/set' && fixture.futureRelease) {
            const input = args.create as { replacement?: { envelope?: { mailFrom?: { parameters?: { HOLDFOR?: string } } } } } | undefined;
            const hold = input?.replacement?.envelope?.mailFrom?.parameters?.HOLDFOR;
            const replacement = (result.created as Record<string, { sendAt?: string }>).replacement;
            if (hold && replacement) replacement.sendAt = new Date(Date.now() + Number(hold) * 1000).toISOString();
          }
          methodResponses.push([method, result, callId]);
        }
      });
      return json({ methodResponses, sessionState: 'session-1' });
    }
    return new Response('not found', { status: 404 });
  });
  vi.stubGlobal('fetch', server.fetch);
  return server;
}

/** Replaces values that change from run to run (UUIDs, generated message ids, timestamps). */
export function stable(value: unknown): unknown {
  return JSON.parse(JSON.stringify(value ?? null, (_key, v) => {
    if (typeof v !== 'string') return v;
    return v
      .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, '<uuid>')
      .replace(/^[0-9a-z]{6,12}\.<uuid>@/, '<msgid>@');
  }));
}
