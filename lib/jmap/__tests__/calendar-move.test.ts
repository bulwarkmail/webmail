import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { JMAPClient } from '@/lib/jmap/client';
import { SessionConnection } from '@/lib/jmap/core/session';
import {
  AccountUnavailableError,
  CredentialsRefusedError,
  jmapSetError,
  RateLimitError,
  RequestNotSentError,
  RequestTimeoutError,
} from '@/lib/jmap/core/errors';
import {
  assertEventMovableAcrossAccounts,
  buildMovedPayload,
  CalendarMoveError,
  compareMovedCalendarObject,
  hasCustomTimeZone,
  hasEventGuests,
  isDefiniteNonWrite,
  markServerRefusal,
  moveCalendarObjectAcrossAccounts,
  preflightCrossAccountEventMove,
} from '@/lib/jmap/calendar-move';
import { BIRTHDAY_CALENDAR_ID } from '@/lib/birthday-calendar';
import { makeCalendar } from '@/stores/__tests__/helpers/calendars';
import type { IJMAPClient } from '@/lib/jmap/client-interface';
import type { Calendar, CalendarEvent } from '@/lib/jmap/types';

const fullRights = {
  mayReadFreeBusy: true, mayReadItems: true, mayWriteAll: true, mayWriteOwn: true,
  mayUpdatePrivate: true, mayRSVP: true, mayShare: true, mayDelete: true,
};

/**
 * In-memory fake JMAP calendar server with fault injection (lost responses,
 * server refusals, dropped properties on create, blob copy/download/upload).
 */
class FakeMoveServer {
  readonly accounts = new Map<string, Map<string, Record<string, unknown>>>();
  readonly states = new Map<string, number>();
  readonly blobs = new Map<string, Map<string, { data: Uint8Array; type: string }>>();
  readonly calls: Array<{ method: string; args: Record<string, unknown> }> = [];
  nextId = 1;
  nextBlob = 1;

  // Fault injection knobs
  offline = false;
  dropCreateResponseAfterWrite = false;
  dropCreateResponseBeforeWrite = false;
  dropDestroyResponseAfterWrite = false;
  dropDestroyResponseBeforeWrite = false;
  dropDestroyResponsesCount = 0;
  throwOnCreate: Error | null = null;
  throwOnDestroy: Error | null = null;
  httpStatusOnCreate: number | null = null;
  httpStatusOnDestroy: number | null = null;
  rawResponseOnCreate: (() => Response) | null = null;
  rawResponseOnCreateAfterWrite: (() => Response) | null = null;
  rawResponseOnDestroy: (() => Response) | null = null;
  rawResponseOnDestroyAfterWrite: (() => Response) | null = null;
  rawResponseOnRollback: (() => Response) | null = null;
  rawResponseOnRollbackAfterWrite: (() => Response) | null = null;
  refuseCreatePrivacy = false;
  refuseDestroy = false;
  refuseRollback = false;
  dropRollbackResponseAfterWrite = false;
  failBlobCopyFor: Set<string> = new Set();
  failUpload = false;
  mutateOnCreate: ((obj: Record<string, unknown>) => void) | null = null;
  onBeforeDestroy: ((accId: string, ids: string[], ifInState: string | undefined) => void) | null = null;
  onBeforeCreateDrop: (() => void) | null = null;
  serverGoesDownAfterCreate = false;
  serverGoesDownAfterDestroyAttempt = false;
  private destroyedOnce = false;

  constructor(readonly url: string, accountIds: string[]) {
    for (const acc of accountIds) {
      this.accounts.set(acc, new Map());
      this.states.set(acc, 1);
      this.blobs.set(acc, new Map());
    }
  }

  stateOf(accountId: string): string {
    return `s-${this.states.get(accountId) ?? 1}`;
  }

  bumpState(accountId: string): string {
    const next = (this.states.get(accountId) ?? 1) + 1;
    this.states.set(accountId, next);
    return `s-${next}`;
  }

  seed(accountId: string, obj: Record<string, unknown>): void {
    const id = String(obj.id ?? `ev-${this.nextId++}`);
    this.accounts.get(accountId)!.set(id, structuredClone({ ...obj, id }));
    this.bumpState(accountId);
  }

  seedBlob(accountId: string, blobId: string, content: string, type = 'application/pdf'): void {
    this.blobs.get(accountId)!.set(blobId, { data: new TextEncoder().encode(content), type });
  }

  allEvents(accountId: string): Record<string, unknown>[] {
    return Array.from(this.accounts.get(accountId)!.values());
  }

  sessionJson(username: string, primaryAccountId: string): Record<string, unknown> {
    const accountsObj: Record<string, unknown> = {};
    for (const acc of this.accounts.keys()) {
      accountsObj[acc] = {
        name: acc === primaryAccountId ? username : `${acc}@example.test`,
        isPersonal: acc === primaryAccountId,
        accountCapabilities: {
          'urn:ietf:params:jmap:mail': {},
          'urn:ietf:params:jmap:calendars': { maxExpandedQueryDuration: 'P52W1D' },
          'urn:ietf:params:jmap:blob': {},
        },
      };
    }
    return {
      apiUrl: `${this.url}/jmap/`,
      downloadUrl: `${this.url}/jmap/download/{accountId}/{blobId}/{name}?accept={type}`,
      uploadUrl: `${this.url}/jmap/upload/{accountId}/`,
      accounts: accountsObj,
      primaryAccounts: {
        'urn:ietf:params:jmap:mail': primaryAccountId,
        'urn:ietf:params:jmap:calendars': primaryAccountId,
      },
      capabilities: {
        'urn:ietf:params:jmap:core': { maxObjectsInGet: 500, maxObjectsInSet: 500, maxCallsInRequest: 16, maxSizeUpload: 50_000_000 },
        'urn:ietf:params:jmap:mail': {},
        'urn:ietf:params:jmap:calendars': {},
        'urn:ietf:params:jmap:blob': {},
      },
      username,
    };
  }

  async handleFetch(url: string, init?: RequestInit, username = 'alice@example.test', primaryAccount = 'acct-a'): Promise<Response> {
    if (url.endsWith('/.well-known/jmap')) {
      return new Response(JSON.stringify(this.sessionJson(username, primaryAccount)), { status: 200 });
    }
    if (this.offline) {
      throw new TypeError('Failed to fetch');
    }
    // Blob download
    if (url.includes('/jmap/download/')) {
      const m = /\/jmap\/download\/([^/]+)\/([^/]+)\//.exec(url);
      if (!m) return new Response('bad download url', { status: 400 });
      const acc = decodeURIComponent(m[1]);
      const blobId = decodeURIComponent(m[2]);
      const found = this.blobs.get(acc)?.get(blobId);
      if (!found) return new Response('not found', { status: 404 });
      return new Response(Buffer.from(found.data), { status: 200, headers: { 'Content-Type': found.type } });
    }
    // Blob upload
    if (url.includes('/jmap/upload/')) {
      if (this.failUpload) return new Response('upload refused', { status: 413 });
      const m = /\/jmap\/upload\/([^/]+)\//.exec(url);
      const acc = decodeURIComponent(m![1]);
      const body = init?.body;
      const bytes = body instanceof Blob ? new Uint8Array(await body.arrayBuffer()) : new Uint8Array(0);
      const type = (init?.headers as Record<string, string> | undefined)?.['Content-Type'] || 'application/octet-stream';
      const blobId = `blob-${this.nextBlob++}`;
      this.blobs.get(acc)!.set(blobId, { data: bytes, type });
      return new Response(JSON.stringify({ accountId: acc, blobId, type, size: bytes.byteLength }), { status: 201 });
    }

    const body = JSON.parse(String(init?.body)) as { methodCalls: Array<[string, Record<string, unknown>, string]> };
    const methodResponses: Array<[string, Record<string, unknown>, string]> = [];

    for (const [method, args, callId] of body.methodCalls) {
      this.calls.push({ method, args: structuredClone(args) });
      const accId = String(args.accountId ?? primaryAccount);

      if (method === 'Blob/copy') {
        const fromAcc = String(args.fromAccountId);
        const toAcc = String(args.accountId);
        const ids = (args.blobIds as string[]) ?? [];
        const copied: Record<string, string> = {};
        const notCopied: Record<string, { type: string; description: string }> = {};
        for (const id of ids) {
          const src = this.blobs.get(fromAcc)?.get(id);
          if (!src || this.failBlobCopyFor.has(id)) {
            notCopied[id] = { type: 'notFound', description: `Blob ${id} could not be copied` };
          } else {
            const newId = `copied-${this.nextBlob++}`;
            this.blobs.get(toAcc)!.set(newId, { data: new Uint8Array(src.data), type: src.type });
            copied[id] = newId;
          }
        }
        methodResponses.push(['Blob/copy', { fromAccountId: fromAcc, accountId: toAcc, copied, notCopied }, callId]);
        continue;
      }

      if (method === 'CalendarEvent/query') {
        const map = this.accounts.get(accId) ?? new Map();
        const filter = (args.filter ?? {}) as Record<string, unknown>;
        const ids: string[] = [];
        for (const [id, ev] of map.entries()) {
          if (filter.uid && ev.uid !== filter.uid) continue;
          if (filter.inCalendar) {
            const cids = (ev.calendarIds ?? {}) as Record<string, boolean>;
            if (!cids[String(filter.inCalendar)]) continue;
          }
          ids.push(id);
        }
        methodResponses.push(['CalendarEvent/query', { accountId: accId, ids, position: 0, total: ids.length }, callId]);
        continue;
      }

      if (method === 'CalendarEvent/get') {
        const map = this.accounts.get(accId) ?? new Map();
        const ids = (args.ids as string[] | null) ?? Array.from(map.keys());
        const props = args.properties as string[] | undefined;
        const list: Record<string, unknown>[] = [];
        const notFound: string[] = [];
        for (const id of ids) {
          const obj = map.get(id);
          if (!obj) {
            notFound.push(id);
            continue;
          }
          if (!props) {
            // Simulate Stalwart omitting `iCalendar` when `properties` is absent.
            const clone = structuredClone(obj);
            delete clone.iCalendar;
            list.push(clone);
          } else {
            const picked: Record<string, unknown> = { id: obj.id };
            for (const p of props) {
              if (p in obj) picked[p] = structuredClone(obj[p]);
            }
            list.push(picked);
          }
        }
        methodResponses.push(['CalendarEvent/get', { accountId: accId, state: this.stateOf(accId), list, notFound }, callId]);
        continue;
      }

      if (method === 'CalendarEvent/set') {
        const map = this.accounts.get(accId) ?? new Map();
        if (args.create) {
          if (this.throwOnCreate) {
            const err = this.throwOnCreate;
            this.throwOnCreate = null;
            throw err;
          }
          if (this.rawResponseOnCreate) {
            const make = this.rawResponseOnCreate;
            this.rawResponseOnCreate = null;
            return make();
          }
          if (this.httpStatusOnCreate != null) {
            const status = this.httpStatusOnCreate;
            this.httpStatusOnCreate = null;
            return new Response(`HTTP ${status}`, { status });
          }
          if (this.refuseCreatePrivacy) {
            const notCreated = Object.fromEntries(
              Object.keys(args.create as Record<string, unknown>).map((k) => [
                k,
                { type: 'invalidProperties', properties: ['privacy'], description: 'Only the calendar owner can set a privacy other than public.' },
              ]),
            );
            methodResponses.push(['CalendarEvent/set', { accountId: accId, notCreated }, callId]);
            continue;
          }
          if (this.dropCreateResponseBeforeWrite) {
            this.dropCreateResponseBeforeWrite = false;
            this.onBeforeCreateDrop?.();
            throw new TypeError('Failed to fetch');
          }
          const created: Record<string, { id: string; uid: string }> = {};
          for (const [key, raw] of Object.entries(args.create as Record<string, Record<string, unknown>>)) {
            const id = `new-${this.nextId++}`;
            const stored: Record<string, unknown> = structuredClone({ ...raw, id, created: '2026-12-28T10:00:00Z', updated: '2026-12-28T10:00:00Z', sequence: 0, isOrigin: true });
            if (this.mutateOnCreate) this.mutateOnCreate(stored);
            map.set(id, stored);
            created[key] = { id, uid: String(stored.uid) };
          }
          const newState = this.bumpState(accId);
          if (this.serverGoesDownAfterCreate) {
            this.offline = true;
          }
          if (this.rawResponseOnCreateAfterWrite) {
            const make = this.rawResponseOnCreateAfterWrite;
            this.rawResponseOnCreateAfterWrite = null;
            return make();
          }
          if (this.dropCreateResponseAfterWrite) {
            this.dropCreateResponseAfterWrite = false;
            throw new TypeError('Failed to fetch');
          }
          methodResponses.push(['CalendarEvent/set', { accountId: accId, newState, created }, callId]);
          continue;
        }
        if (args.destroy) {
          const ids = args.destroy as string[];
          const isRollbackCall = ids.some((id) => id.startsWith('new-'));
          if (isRollbackCall) {
            if (this.rawResponseOnRollback) {
              const make = this.rawResponseOnRollback;
              this.rawResponseOnRollback = null;
              return make();
            }
            if (this.refuseRollback) {
              methodResponses.push(['CalendarEvent/set', {
                accountId: accId,
                notDestroyed: Object.fromEntries(ids.map((id) => [id, { type: 'forbidden', description: 'Rollback refused' }])),
              }, callId]);
              continue;
            }
            for (const id of ids) map.delete(id);
            const newState = this.bumpState(accId);
            if (this.rawResponseOnRollbackAfterWrite) {
              const make = this.rawResponseOnRollbackAfterWrite;
              this.rawResponseOnRollbackAfterWrite = null;
              return make();
            }
            if (this.dropRollbackResponseAfterWrite) {
              this.dropRollbackResponseAfterWrite = false;
              throw new TypeError('Failed to fetch');
            }
            methodResponses.push(['CalendarEvent/set', { accountId: accId, newState, destroyed: ids }, callId]);
            continue;
          }

          if (this.onBeforeDestroy) {
            this.onBeforeDestroy(accId, ids, typeof args.ifInState === 'string' ? args.ifInState : undefined);
          }

          if (this.throwOnDestroy) {
            const err = this.throwOnDestroy;
            this.throwOnDestroy = null;
            throw err;
          }
          if (this.rawResponseOnDestroy) {
            const make = this.rawResponseOnDestroy;
            this.rawResponseOnDestroy = null;
            return make();
          }
          if (this.httpStatusOnDestroy != null) {
            const status = this.httpStatusOnDestroy;
            this.httpStatusOnDestroy = null;
            return new Response(`HTTP ${status}`, { status });
          }
          if (typeof args.ifInState === 'string' && args.ifInState !== this.stateOf(accId)) {
            methodResponses.push(['error', { type: 'stateMismatch', description: 'State changed' }, callId]);
            continue;
          }
          if (this.refuseDestroy) {
            methodResponses.push(['CalendarEvent/set', {
              accountId: accId,
              notDestroyed: Object.fromEntries(ids.map((id) => [id, { type: 'forbidden', description: 'Cannot delete' }])),
            }, callId]);
            continue;
          }
          if (this.dropDestroyResponsesCount > 0) {
            this.dropDestroyResponsesCount -= 1;
            throw new RequestTimeoutError(30_000);
          }
          if (this.dropDestroyResponseBeforeWrite) {
            this.dropDestroyResponseBeforeWrite = false;
            if (this.serverGoesDownAfterDestroyAttempt) this.offline = true;
            throw new TypeError('Failed to fetch');
          }
          const destroyed: string[] = [];
          const notDestroyed: Record<string, { type: string; description: string }> = {};
          for (const id of ids) {
            if (map.delete(id)) destroyed.push(id);
            else notDestroyed[id] = { type: 'notFound', description: 'Already gone' };
          }
          const newState = destroyed.length > 0 ? this.bumpState(accId) : this.stateOf(accId);
          if (this.rawResponseOnDestroyAfterWrite) {
            const make = this.rawResponseOnDestroyAfterWrite;
            this.rawResponseOnDestroyAfterWrite = null;
            return make();
          }
          if (this.dropDestroyResponseAfterWrite && !this.destroyedOnce) {
            this.destroyedOnce = true;
            if (this.serverGoesDownAfterDestroyAttempt) this.offline = true;
            throw new TypeError('Failed to fetch');
          }
          methodResponses.push(['CalendarEvent/set', {
            accountId: accId,
            newState,
            ...(destroyed.length > 0 ? { destroyed } : {}),
            ...(Object.keys(notDestroyed).length > 0 ? { notDestroyed } : {}),
          }, callId]);
          continue;
        }
      }
    }

    return new Response(JSON.stringify({ methodResponses }), { status: 200 });
  }
}

function makeRichEvent(): Record<string, unknown> {
  return {
    id: 'orig-1',
    '@type': 'Event',
    uid: 'uid-rich-1',
    calendarIds: { 'cal-a': true },
    title: 'Quarterly planning',
    description: 'Bring all metrics',
    descriptionContentType: 'text/plain',
    start: '2026-11-10T09:00:00',
    duration: 'PT1H30M',
    timeZone: 'Europe/Berlin',
    showWithoutTime: false,
    status: 'confirmed',
    freeBusyStatus: 'busy',
    privacy: 'private',
    color: '#10b981',
    keywords: { Finance: true, Important: true },
    locations: { l1: { '@type': 'Location', name: 'Room 4B' } },
    virtualLocations: { v1: { '@type': 'VirtualLocation', uri: 'https://meet.example.test/q4', name: 'Call' } },
    useDefaultAlerts: false,
    alerts: {
      a1: { '@type': 'Alert', action: 'display', trigger: { '@type': 'OffsetTrigger', offset: '-PT15M', relativeTo: 'start' } },
    },
    links: {
      att1: { '@type': 'Link', rel: 'enclosure', blobId: 'blob-src-1', title: 'report.pdf', contentType: 'application/pdf', size: 11 },
      web1: { '@type': 'Link', rel: 'describedby', href: 'https://docs.example.test/q4', title: 'Docs' },
    },
    recurrenceRule: { '@type': 'RecurrenceRule', frequency: 'weekly', count: 5 },
    recurrenceOverrides: {
      '2026-11-17T09:00:00': { title: 'Quarterly planning (moved)', start: '2026-11-17T11:00:00' },
      '2026-11-24T09:00:00': { excluded: true },
    },
    iCalendar: {
      name: 'vevent',
      properties: [['x-custom-tag', {}, 'text', 'board-2026']],
    },
    'example.test:customProp': 'keep-unknown-jscalendar',
  };
}

let serverA: FakeMoveServer;
let serverB: FakeMoveServer;
let clientA: JMAPClient;
let clientB: JMAPClient;
const prevRetryDelay = SessionConnection.NETWORK_RETRY_DELAY_MS;

beforeEach(async () => {
  SessionConnection.NETWORK_RETRY_DELAY_MS = 0;
  serverA = new FakeMoveServer('https://mail-a.example.test', ['acct-a', 'acct-shared']);
  serverB = new FakeMoveServer('https://mail-b.example.test', ['acct-b']);

  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    const u = String(url);
    if (u.startsWith(serverA.url)) return serverA.handleFetch(u, init, 'alice@a.test', 'acct-a');
    if (u.startsWith(serverB.url)) return serverB.handleFetch(u, init, 'carol@b.test', 'acct-b');
    throw new Error(`Unexpected URL ${u}`);
  }));

  clientA = new JMAPClient(serverA.url, 'alice@a.test', 'pw');
  clientB = new JMAPClient(serverB.url, 'carol@b.test', 'pw');
  await clientA.connect();
  await clientB.connect();
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  SessionConnection.NETWORK_RETRY_DELAY_MS = prevRetryDelay;
});

describe('moveCalendarObjectAcrossAccounts — happy paths', () => {
  it('moves a full recurring event with attachment, alerts, overrides, iCalendar X-prop and unknown props to a shared calendar on one server using Blob/copy and sendSchedulingMessages: false', async () => {
    serverA.seed('acct-a', makeRichEvent());
    serverA.seedBlob('acct-a', 'blob-src-1', 'PDF-CONTENT', 'application/pdf');

    const result = await moveCalendarObjectAcrossAccounts(
      { client: clientA, accountId: 'acct-a', id: 'orig-1' },
      { client: clientA, accountId: 'acct-shared', calendarId: 'cal-shared' },
      { kind: 'event', userEmails: ['alice@a.test'] },
    );

    expect(serverA.allEvents('acct-a')).toHaveLength(0);
    expect(serverA.allEvents('acct-shared')).toHaveLength(1);
    const moved = serverA.allEvents('acct-shared')[0];
    expect(moved.id).toBe(result.createdId);
    expect(moved.uid).toBe('uid-rich-1');
    expect(moved.calendarIds).toEqual({ 'cal-shared': true });
    expect(moved.iCalendar).toEqual({ name: 'vevent', properties: [['x-custom-tag', {}, 'text', 'board-2026']] });
    expect(moved['example.test:customProp']).toBe('keep-unknown-jscalendar');
    expect(moved.recurrenceOverrides).toEqual(makeRichEvent().recurrenceOverrides);

    // Attachment copied via Blob/copy with new blobId in destination account
    expect(serverA.calls.some((c) => c.method === 'Blob/copy')).toBe(true);
    const destLinks = moved.links as Record<string, { blobId?: string }>;
    expect(destLinks.att1.blobId).not.toBe('blob-src-1');
    expect(serverA.blobs.get('acct-shared')!.has(destLinks.att1.blobId!)).toBe(true);

    // Every CalendarEvent/set had sendSchedulingMessages: false
    const sets = serverA.calls.filter((c) => c.method === 'CalendarEvent/set');
    expect(sets).toHaveLength(2);
    for (const s of sets) expect(s.args.sendSchedulingMessages).toBe(false);
  });

  it('moves an event across two servers by downloading and re-uploading attachment blobs', async () => {
    serverA.seed('acct-a', makeRichEvent());
    serverA.seedBlob('acct-a', 'blob-src-1', 'PDF-CONTENT', 'application/pdf');

    await moveCalendarObjectAcrossAccounts(
      { client: clientA, accountId: 'acct-a', id: 'orig-1' },
      { client: clientB, accountId: 'acct-b', calendarId: 'cal-b' },
      { kind: 'event', userEmails: ['alice@a.test'] },
    );

    expect(serverA.allEvents('acct-a')).toHaveLength(0);
    expect(serverB.allEvents('acct-b')).toHaveLength(1);
    const moved = serverB.allEvents('acct-b')[0];
    const destBlobId = (moved.links as Record<string, { blobId: string }>).att1.blobId;
    const uploaded = serverB.blobs.get('acct-b')!.get(destBlobId);
    expect(new TextDecoder().decode(uploaded!.data)).toBe('PDF-CONTENT');
    expect(serverA.calls.some((c) => c.method === 'Blob/copy')).toBe(false);
  });

  it('stops before creating anything if an attachment blob cannot be copied and names the attachment', async () => {
    serverA.seed('acct-a', makeRichEvent());
    serverA.seedBlob('acct-a', 'blob-src-1', 'PDF-CONTENT', 'application/pdf');
    serverA.failBlobCopyFor.add('blob-src-1');

    await expect(moveCalendarObjectAcrossAccounts(
      { client: clientA, accountId: 'acct-a', id: 'orig-1' },
      { client: clientA, accountId: 'acct-shared', calendarId: 'cal-shared' },
      { kind: 'event', userEmails: ['alice@a.test'] },
    )).rejects.toMatchObject({ name: 'CalendarMoveError', code: 'attachment_failed', attachmentName: 'report.pdf' });

    expect(serverA.allEvents('acct-a')).toHaveLength(1);
    expect(serverA.allEvents('acct-shared')).toHaveLength(0);
    expect(serverA.calls.filter((c) => c.method === 'CalendarEvent/set')).toHaveLength(0);
  });
});

describe('moveCalendarObjectAcrossAccounts — refusal rules', () => {
  const fullRights = {
    mayReadFreeBusy: true, mayReadItems: true, mayWriteAll: true, mayWriteOwn: true,
    mayUpdatePrivate: true, mayRSVP: true, mayShare: true, mayDelete: true,
  };
  const readOnlyRights = { ...fullRights, mayWriteAll: false, mayWriteOwn: false };
  const calA = { id: 'cal-a', originalId: 'cal-a', accountId: 'acct-a', name: 'Mine', myRights: fullRights } as unknown as Calendar;
  const calB = { id: 'acct-shared:cal-b', originalId: 'cal-b', accountId: 'acct-shared', isShared: true, name: 'Shared', myRights: fullRights } as unknown as Calendar;
  const calReadOnly = { id: 'acct-shared:ro', originalId: 'ro', accountId: 'acct-shared', isShared: true, name: 'RO', myRights: readOnlyRights } as unknown as Calendar;
  const calSub = { id: 'sub-1', originalId: 'sub-1', accountId: 'acct-a', name: 'Feed', myRights: fullRights } as unknown as Calendar;
  const calBirthday = { id: BIRTHDAY_CALENDAR_ID, name: 'Birthdays', myRights: readOnlyRights } as unknown as Calendar;
  const baseEvent = {
    id: 'e1', uid: 'u1', '@type': 'Event', title: 'Plain', start: '2026-11-10T09:00:00', duration: 'PT1H',
    calendarIds: { 'cal-a': true }, isOrigin: true,
  } as unknown as CalendarEvent;

  const baseCtx = {
    calendars: [calA, calB, calReadOnly, calSub, calBirthday],
    isSubscriptionCalendar: (id: string) => id === 'sub-1',
    userEmails: ['alice@a.test'],
    destCalendarId: calB.id,
  };

  it('refuses events with guests (top-level or in an override or in incoming updates)', () => {
    const withGuest = {
      ...baseEvent,
      organizerCalendarAddress: 'mailto:alice@a.test',
      participants: {
        p1: { calendarAddress: 'mailto:alice@a.test', roles: { owner: true } },
        p2: { calendarAddress: 'mailto:bob@a.test', roles: { attendee: true } },
      },
    } as unknown as CalendarEvent;
    expect(() => assertEventMovableAcrossAccounts(withGuest, baseCtx)).toThrow(CalendarMoveError);
    try { assertEventMovableAcrossAccounts(withGuest, baseCtx); } catch (e) {
      expect((e as CalendarMoveError).code).toBe('guests');
    }

    const withOverrideGuest = {
      ...baseEvent,
      recurrenceRules: [{ frequency: 'weekly' }],
      recurrenceOverrides: {
        '2026-11-17T09:00:00': {
          participants: { p2: { calendarAddress: 'mailto:bob@a.test', roles: { attendee: true } } },
        },
      },
    } as unknown as CalendarEvent;
    try { assertEventMovableAcrossAccounts(withOverrideGuest, { ...baseCtx, scope: 'all' }); expect.unreachable(); } catch (e) {
      expect((e as CalendarMoveError).code).toBe('guests');
    }
  });

  it('refuses received invitations', () => {
    const invite = {
      ...baseEvent,
      isOrigin: false,
      organizerCalendarAddress: 'mailto:boss@other.test',
      participants: {
        p1: { calendarAddress: 'mailto:boss@other.test', roles: { owner: true } },
        p2: { calendarAddress: 'mailto:alice@a.test', roles: { attendee: true } },
      },
    } as unknown as CalendarEvent;
    try { assertEventMovableAcrossAccounts(invite, baseCtx); expect.unreachable(); } catch (e) {
      expect((e as CalendarMoveError).code).toBe('invitation');
    }
  });

  it('refuses single occurrence and this_and_future of a series, allows whole series', () => {
    const series = { ...baseEvent, recurrenceRules: [{ frequency: 'weekly' }] } as unknown as CalendarEvent;
    for (const scope of ['this', 'this_and_future'] as const) {
      try { assertEventMovableAcrossAccounts(series, { ...baseCtx, scope }); expect.unreachable(); } catch (e) {
        expect((e as CalendarMoveError).code).toBe('occurrence');
      }
    }
    expect(() => assertEventMovableAcrossAccounts(series, { ...baseCtx, scope: 'all' })).not.toThrow();
  });

  it('refuses read-only source or destination, subscriptions, and birthdays', () => {
    const fromRo = { ...baseEvent, calendarIds: { [calReadOnly.id]: true } };
    try { assertEventMovableAcrossAccounts(fromRo, baseCtx); expect.unreachable(); } catch (e) {
      expect((e as CalendarMoveError).code).toBe('readonly');
    }
    try { assertEventMovableAcrossAccounts(baseEvent, { ...baseCtx, destCalendarId: calReadOnly.id }); expect.unreachable(); } catch (e) {
      expect((e as CalendarMoveError).code).toBe('readonly');
    }
    const fromSub = { ...baseEvent, calendarIds: { [calSub.id]: true } };
    try { assertEventMovableAcrossAccounts(fromSub, baseCtx); expect.unreachable(); } catch (e) {
      expect((e as CalendarMoveError).code).toBe('subscription');
    }
    const fromBday = { ...baseEvent, calendarIds: { [BIRTHDAY_CALENDAR_ID]: true } };
    try { assertEventMovableAcrossAccounts(fromBday, baseCtx); expect.unreachable(); } catch (e) {
      expect((e as CalendarMoveError).code).toBe('birthday');
    }
  });

  it('refuses when destination already has an event with the same uid', async () => {
    serverA.seed('acct-a', { id: 'orig-1', '@type': 'Event', uid: 'dup-uid', title: 'Mine', start: '2026-11-10T09:00:00', duration: 'PT1H', calendarIds: { 'cal-a': true } });
    serverA.seed('acct-shared', { id: 'other-1', '@type': 'Event', uid: 'dup-uid', title: 'Already there', start: '2026-11-10T09:00:00', duration: 'PT1H', calendarIds: { 'cal-shared': true } });

    await expect(moveCalendarObjectAcrossAccounts(
      { client: clientA, accountId: 'acct-a', id: 'orig-1' },
      { client: clientA, accountId: 'acct-shared', calendarId: 'cal-shared' },
      { kind: 'event', userEmails: ['alice@a.test'] },
    )).rejects.toMatchObject({ code: 'already_exists' });

    expect(serverA.allEvents('acct-a')).toHaveLength(1);
    expect(serverA.allEvents('acct-shared')).toHaveLength(1);
    expect(serverA.calls.filter((c) => c.method === 'CalendarEvent/set')).toHaveLength(0);
  });

  it('refuses offline (server unreachable) without writing anything', async () => {
    serverA.seed('acct-a', { id: 'orig-1', '@type': 'Event', uid: 'u-off', title: 'Offline', start: '2026-11-10T09:00:00', duration: 'PT1H', calendarIds: { 'cal-a': true } });
    serverA.offline = true;

    await expect(moveCalendarObjectAcrossAccounts(
      { client: clientA, accountId: 'acct-a', id: 'orig-1' },
      { client: clientA, accountId: 'acct-shared', calendarId: 'cal-shared' },
      { kind: 'event', userEmails: ['alice@a.test'] },
    )).rejects.toMatchObject({ code: 'offline' });
  });
});

describe('moveCalendarObjectAcrossAccounts — faults and lost responses', () => {
  const simple = {
    id: 'orig-1', '@type': 'Event', uid: 'uid-fault-1', title: 'Fault test',
    start: '2026-11-10T09:00:00', duration: 'PT1H', timeZone: 'Europe/Berlin',
    calendarIds: { 'cal-a': true },
  };

  it('recovers when the create response is lost AFTER the server created the event: completes move with 1 event and never repeats create', async () => {
    serverA.seed('acct-a', simple);
    serverB.dropCreateResponseAfterWrite = true;

    const result = await moveCalendarObjectAcrossAccounts(
      { client: clientA, accountId: 'acct-a', id: 'orig-1' },
      { client: clientB, accountId: 'acct-b', calendarId: 'cal-b' },
      { kind: 'event', userEmails: ['alice@a.test'] },
    );

    expect(result.createdId).toBeTruthy();
    expect(serverA.allEvents('acct-a')).toHaveLength(0);
    expect(serverB.allEvents('acct-b')).toHaveLength(1);
    expect(serverB.calls.filter((c) => c.method === 'CalendarEvent/set' && c.args.create)).toHaveLength(1);
  });

  it('leaves original untouched and reports create_uncertain (never offline) when create gets no answer and nothing is found', async () => {
    serverA.seed('acct-a', simple);
    serverB.dropCreateResponseBeforeWrite = true;

    await expect(moveCalendarObjectAcrossAccounts(
      { client: clientA, accountId: 'acct-a', id: 'orig-1' },
      { client: clientB, accountId: 'acct-b', calendarId: 'cal-b' },
      { kind: 'event', userEmails: ['alice@a.test'], createRecoveryDelaysMs: [0] },
    )).rejects.toMatchObject({ code: 'create_uncertain' });

    expect(serverA.allEvents('acct-a')).toHaveLength(1);
    expect(serverB.allEvents('acct-b')).toHaveLength(0);
    // Asked by uid AND destination calendar (with retry after pause).
    const recoveryQueries = serverB.calls.filter(
      (c) => c.method === 'CalendarEvent/query' && (c.args.filter as Record<string, unknown>)?.inCalendar === 'cal-b',
    );
    expect(recoveryQueries.length).toBeGreaterThanOrEqual(2);
  });

  it('reports create_uncertain and keeps original when destination server disappears during create', async () => {
    serverA.seed('acct-a', simple);
    serverB.dropCreateResponseAfterWrite = true;
    serverB.serverGoesDownAfterCreate = true;

    await expect(moveCalendarObjectAcrossAccounts(
      { client: clientA, accountId: 'acct-a', id: 'orig-1' },
      { client: clientB, accountId: 'acct-b', calendarId: 'cal-b' },
      { kind: 'event', userEmails: ['alice@a.test'], createRecoveryDelaysMs: [0] },
    )).rejects.toMatchObject({ code: 'create_uncertain' });

    expect(serverA.allEvents('acct-a')).toHaveLength(1);
  });

  it('never deletes somebody else\'s event sharing the uid during lost-response create recovery', async () => {
    serverA.seed('acct-a', simple);
    serverB.dropCreateResponseBeforeWrite = true;
    serverB.onBeforeCreateDrop = () => {
      // Another event with the same uid appears in another calendar AND a different event in cal-b.
      serverB.seed('acct-b', { ...simple, id: 'other-cal-ev', title: 'Other cal', calendarIds: { 'cal-other': true } });
      serverB.seed('acct-b', { ...simple, id: 'foreign-same-cal', title: 'Different title', calendarIds: { 'cal-b': true } });
    };

    await expect(moveCalendarObjectAcrossAccounts(
      { client: clientA, accountId: 'acct-a', id: 'orig-1' },
      { client: clientB, accountId: 'acct-b', calendarId: 'cal-b' },
      { kind: 'event', userEmails: ['alice@a.test'], createRecoveryDelaysMs: [0] },
    )).rejects.toMatchObject({ code: 'create_uncertain' });

    // Neither foreign event was touched or deleted, and original stayed intact.
    expect(serverB.allEvents('acct-b').map((e) => e.id).sort()).toEqual(['foreign-same-cal', 'other-cal-ev']);
    expect(serverA.allEvents('acct-a')).toHaveLength(1);
  });

  it('rolls back destination copy and keeps original when comparison finds lost data', async () => {
    serverA.seed('acct-a', makeRichEvent());
    serverA.seedBlob('acct-a', 'blob-src-1', 'PDF-CONTENT', 'application/pdf');
    // Simulate destination server dropping recurrenceOverrides silently
    serverB.mutateOnCreate = (obj) => { delete obj.recurrenceOverrides; };

    await expect(moveCalendarObjectAcrossAccounts(
      { client: clientA, accountId: 'acct-a', id: 'orig-1' },
      { client: clientB, accountId: 'acct-b', calendarId: 'cal-b' },
      { kind: 'event', userEmails: ['alice@a.test'] },
    )).rejects.toMatchObject({ code: 'verification_failed', missing: ['recurrenceOverrides'] });

    expect(serverA.allEvents('acct-a')).toHaveLength(1);
    expect(serverB.allEvents('acct-b')).toHaveLength(0);
  });

  it('rolls back destination copy when destroy is refused on source', async () => {
    serverA.seed('acct-a', simple);
    serverA.refuseDestroy = true;

    await expect(moveCalendarObjectAcrossAccounts(
      { client: clientA, accountId: 'acct-a', id: 'orig-1' },
      { client: clientB, accountId: 'acct-b', calendarId: 'cal-b' },
      { kind: 'event', userEmails: ['alice@a.test'] },
    )).rejects.toMatchObject({ code: 'delete_refused' });

    expect(serverA.allEvents('acct-a')).toHaveLength(1);
    expect(serverB.allEvents('acct-b')).toHaveLength(0);
  });

  it('reports both_exist when destroy is refused AND rollback also fails', async () => {
    serverA.seed('acct-a', simple);
    serverA.refuseDestroy = true;
    serverB.refuseRollback = true;

    await expect(moveCalendarObjectAcrossAccounts(
      { client: clientA, accountId: 'acct-a', id: 'orig-1' },
      { client: clientB, accountId: 'acct-b', calendarId: 'cal-b' },
      { kind: 'event', userEmails: ['alice@a.test'] },
    )).rejects.toMatchObject({ code: 'both_exist' });

    expect(serverA.allEvents('acct-a')).toHaveLength(1);
    expect(serverB.allEvents('acct-b')).toHaveLength(1);
  });

  it('recognizes rollback succeeded when rollback response is lost after delete', async () => {
    serverA.seed('acct-a', simple);
    serverA.refuseDestroy = true;
    serverB.dropRollbackResponseAfterWrite = true;

    await expect(moveCalendarObjectAcrossAccounts(
      { client: clientA, accountId: 'acct-a', id: 'orig-1' },
      { client: clientB, accountId: 'acct-b', calendarId: 'cal-b' },
      { kind: 'event', userEmails: ['alice@a.test'] },
    )).rejects.toMatchObject({ code: 'delete_refused' });

    expect(serverA.allEvents('acct-a')).toHaveLength(1);
    expect(serverB.allEvents('acct-b')).toHaveLength(0);
  });

  it('succeeds with 1 event when destroy response is lost AFTER source server deleted the original', async () => {
    serverA.seed('acct-a', simple);
    serverA.dropDestroyResponseAfterWrite = true;

    const result = await moveCalendarObjectAcrossAccounts(
      { client: clientA, accountId: 'acct-a', id: 'orig-1' },
      { client: clientB, accountId: 'acct-b', calendarId: 'cal-b' },
      { kind: 'event', userEmails: ['alice@a.test'] },
    );

    expect(result.createdId).toBeTruthy();
    expect(serverA.allEvents('acct-a')).toHaveLength(0);
    expect(serverB.allEvents('acct-b')).toHaveLength(1);
  });

  it('repeats destroy on lost response instead of rolling back destination copy', async () => {
    serverA.seed('acct-a', simple);
    // First destroy drops before write; second destroy succeeds cleanly.
    serverA.dropDestroyResponseBeforeWrite = true;

    const result = await moveCalendarObjectAcrossAccounts(
      { client: clientA, accountId: 'acct-a', id: 'orig-1' },
      { client: clientB, accountId: 'acct-b', calendarId: 'cal-b' },
      { kind: 'event', userEmails: ['alice@a.test'], destroyRetryDelaysMs: [0, 0] },
    );

    expect(result.createdId).toBeTruthy();
    expect(result.recoveredByUid).toBe(true);
    expect(serverA.allEvents('acct-a')).toHaveLength(0);
    expect(serverB.allEvents('acct-b')).toHaveLength(1);
    // Destination copy was NEVER rolled back!
    expect(serverB.calls.filter((c) => c.method === 'CalendarEvent/set' && c.args.destroy)).toHaveLength(0);
  });

  it('never rolls back destination copy when destroy times out repeatedly; reports delete_uncertain', async () => {
    serverA.seed('acct-a', simple);
    serverA.dropDestroyResponsesCount = 10;

    await expect(moveCalendarObjectAcrossAccounts(
      { client: clientA, accountId: 'acct-a', id: 'orig-1' },
      { client: clientB, accountId: 'acct-b', calendarId: 'cal-b' },
      { kind: 'event', userEmails: ['alice@a.test'], destroyRetryDelaysMs: [0, 0] },
    )).rejects.toMatchObject({ code: 'delete_uncertain' });

    // Destination copy is kept so a late-arriving destroy can never delete both copies.
    expect(serverB.allEvents('acct-b')).toHaveLength(1);
    expect(serverB.calls.filter((c) => c.method === 'CalendarEvent/set' && c.args.destroy)).toHaveLength(0);
  });

  it('keeps destination copy and reports delete_uncertain when source server disappears during destroy', async () => {
    serverA.seed('acct-a', simple);
    serverA.dropDestroyResponseAfterWrite = true;
    serverA.serverGoesDownAfterDestroyAttempt = true;

    await expect(moveCalendarObjectAcrossAccounts(
      { client: clientA, accountId: 'acct-a', id: 'orig-1' },
      { client: clientB, accountId: 'acct-b', calendarId: 'cal-b' },
      { kind: 'event', userEmails: ['alice@a.test'], destroyRetryDelaysMs: [0] },
    )).rejects.toMatchObject({ code: 'delete_uncertain' });

    // Destination copy MUST NOT be rolled back when source state is unknown
    expect(serverB.allEvents('acct-b')).toHaveLength(1);
  });

  it('retries destroy with updated ifInState when another object in the account changed', async () => {
    serverA.seed('acct-a', simple);
    let bumped = false;
    serverA.onBeforeDestroy = () => {
      if (!bumped) {
        bumped = true;
        // Another unrelated event is created in acct-a, advancing state without touching orig-1.
        serverA.seed('acct-a', { id: 'unrelated-1', '@type': 'Event', uid: 'u-other', title: 'Other', start: '2026-11-12T10:00:00', duration: 'PT1H', calendarIds: { 'cal-a': true } });
      }
    };

    const result = await moveCalendarObjectAcrossAccounts(
      { client: clientA, accountId: 'acct-a', id: 'orig-1' },
      { client: clientB, accountId: 'acct-b', calendarId: 'cal-b' },
      { kind: 'event', userEmails: ['alice@a.test'] },
    );

    expect(result.createdId).toBeTruthy();
    expect(serverA.allEvents('acct-a').map((e) => e.id)).toEqual(['unrelated-1']);
    expect(serverB.allEvents('acct-b')).toHaveLength(1);
    const destroyCalls = serverA.calls.filter((c) => c.method === 'CalendarEvent/set' && c.args.destroy);
    expect(destroyCalls).toHaveLength(2);
    expect(destroyCalls[0].args.ifInState).toBeTruthy();
    expect(destroyCalls[1].args.ifInState).not.toBe(destroyCalls[0].args.ifInState);
  });

  it('rolls back and starts over once when original is edited between read and destroy, then moves updated version', async () => {
    serverA.seed('acct-a', simple);
    let editedOnce = false;
    serverB.mutateOnCreate = () => {
      if (!editedOnce) {
        editedOnce = true;
        serverA.accounts.get('acct-a')!.set('orig-1', { ...simple, title: 'Edited concurrently' });
        serverA.bumpState('acct-a');
      }
    };

    const result = await moveCalendarObjectAcrossAccounts(
      { client: clientA, accountId: 'acct-a', id: 'orig-1' },
      { client: clientB, accountId: 'acct-b', calendarId: 'cal-b' },
      { kind: 'event', userEmails: ['alice@a.test'] },
    );

    expect(result.createdObject.title).toBe('Edited concurrently');
    expect(serverA.allEvents('acct-a')).toHaveLength(0);
    expect(serverB.allEvents('acct-b')).toHaveLength(1);
    expect(serverB.allEvents('acct-b')[0].title).toBe('Edited concurrently');
  });

  it('rolls back and reports changed_elsewhere if original is edited again on the retry', async () => {
    serverA.seed('acct-a', simple);
    let editCount = 0;
    serverB.mutateOnCreate = () => {
      editCount += 1;
      serverA.accounts.get('acct-a')!.set('orig-1', { ...simple, title: `Concurrent edit ${editCount}` });
      serverA.bumpState('acct-a');
    };

    await expect(moveCalendarObjectAcrossAccounts(
      { client: clientA, accountId: 'acct-a', id: 'orig-1' },
      { client: clientB, accountId: 'acct-b', calendarId: 'cal-b' },
      { kind: 'event', userEmails: ['alice@a.test'] },
    )).rejects.toMatchObject({ code: 'changed_elsewhere' });

    expect(serverA.allEvents('acct-a')).toHaveLength(1);
    expect(serverA.allEvents('acct-a')[0].title).toBe('Concurrent edit 2');
    expect(serverB.allEvents('acct-b')).toHaveLength(0);
  });

  it('treats 4xx, auth/rate-limit errors, and RequestNotSentError as clear refusals, never lost responses', async () => {
    const clearErrors: Array<{ label: string; setup: (s: FakeMoveServer) => void; expectName?: string }> = [
      { label: 'CredentialsRefusedError', setup: (s) => { s.throwOnCreate = new CredentialsRefusedError(); }, expectName: 'CredentialsRefusedError' },
      { label: 'AccountUnavailableError', setup: (s) => { s.throwOnCreate = new AccountUnavailableError(); }, expectName: 'AccountUnavailableError' },
      { label: 'RateLimitError', setup: (s) => { s.throwOnCreate = new RateLimitError(5000); }, expectName: 'RateLimitError' },
      { label: 'RequestNotSentError', setup: (s) => { s.throwOnCreate = new RequestNotSentError(1000); }, expectName: 'RequestNotSentError' },
      { label: 'HTTP 400', setup: (s) => { s.httpStatusOnCreate = 400; } },
      { label: 'HTTP 403', setup: (s) => { s.httpStatusOnCreate = 403; } },
      { label: 'HTTP 404', setup: (s) => { s.httpStatusOnCreate = 404; } },
      { label: 'HTTP 413', setup: (s) => { s.httpStatusOnCreate = 413; } },
    ];

    for (const { setup, expectName } of clearErrors) {
      serverA.accounts.get('acct-a')!.clear();
      serverB.accounts.get('acct-b')!.clear();
      serverB.calls.length = 0;
      serverA.seed('acct-a', simple);
      setup(serverB);

      let caught: unknown;
      try {
        await moveCalendarObjectAcrossAccounts(
          { client: clientA, accountId: 'acct-a', id: 'orig-1' },
          { client: clientB, accountId: 'acct-b', calendarId: 'cal-b' },
          { kind: 'event', userEmails: ['alice@a.test'], createRecoveryDelaysMs: [0] },
        );
      } catch (e) { caught = e; }

      expect(caught).toBeInstanceOf(Error);
      expect(caught).not.toBeInstanceOf(CalendarMoveError);
      if (expectName) expect((caught as Error).name).toBe(expectName);
      // Must NOT run UID recovery after a clear refusal.
      expect(serverB.calls.filter((c) => c.method === 'CalendarEvent/query' && (c.args.filter as Record<string, unknown>)?.inCalendar)).toHaveLength(0);
    }

    // On destroy: a clear refusal (RequestNotSentError / HTTP 403) rolls back copy as delete_refused.
    for (const setup of [
      () => { serverA.throwOnDestroy = new RequestNotSentError(1000); },
      () => { serverA.httpStatusOnDestroy = 403; },
    ]) {
      serverA.accounts.get('acct-a')!.clear();
      serverB.accounts.get('acct-b')!.clear();
      serverA.seed('acct-a', simple);
      setup();
      await expect(moveCalendarObjectAcrossAccounts(
        { client: clientA, accountId: 'acct-a', id: 'orig-1' },
        { client: clientB, accountId: 'acct-b', calendarId: 'cal-b' },
        { kind: 'event', userEmails: ['alice@a.test'], destroyRetryDelaysMs: [0] },
      )).rejects.toMatchObject({ code: 'delete_refused' });
      expect(serverA.allEvents('acct-a')).toHaveLength(1);
      expect(serverB.allEvents('acct-b')).toHaveLength(0);
    }
  });

  it('never replays a write by itself in JMAPClient and treats every 5xx and non-JMAP response as no answer on create, destroy, and rollback', async () => {
    const noAnswerCases: Array<{ name: string; makeResponse: () => Response }> = [
      { name: 'HTTP 500', makeResponse: () => new Response('Internal Server Error', { status: 500 }) },
      { name: 'HTTP 502', makeResponse: () => new Response('Bad Gateway', { status: 502 }) },
      { name: 'HTTP 503', makeResponse: () => new Response('Service Unavailable', { status: 503 }) },
      { name: 'HTTP 504', makeResponse: () => new Response('Gateway Timeout', { status: 504 }) },
      { name: 'HTML page with 200', makeResponse: () => new Response('<!doctype html><html><body>Maintenance</body></html>', { status: 200, headers: { 'Content-Type': 'text/html' } }) },
      { name: 'truncated JSON with 200', makeResponse: () => new Response('{"methodResponses":[["CalendarEvent/set",{"accountId":', { status: 200, headers: { 'Content-Type': 'application/json' } }) },
      { name: 'empty 200', makeResponse: () => new Response('', { status: 200 }) },
      { name: 'non-JMAP JSON object with 200', makeResponse: () => new Response('{"ok":true}', { status: 200, headers: { 'Content-Type': 'application/json' } }) },
      { name: 'half CalendarEvent/set answer with neither created/destroyed nor error', makeResponse: () => new Response(JSON.stringify({ methodResponses: [['CalendarEvent/set', { accountId: 'acct-a' }, '0']] }), { status: 200, headers: { 'Content-Type': 'application/json' } }) },
    ];

    // 1. Direct JMAPClient calls never replay a CalendarEvent/set write on their own, and every case has isDefiniteNonWrite === false.
    for (const { name, makeResponse } of noAnswerCases) {
      serverB.calls.length = 0;
      serverB.rawResponseOnCreate = makeResponse;
      let createErr: unknown;
      try {
        await clientB.createCalendarObjectRaw({ '@type': 'Event', uid: 'u-direct', title: 'Direct', calendarIds: { 'cal-b': true } }, 'acct-b');
      } catch (e) { createErr = e; }
      expect(createErr, `create ${name}`).toBeInstanceOf(Error);
      expect(isDefiniteNonWrite(createErr), `isDefiniteNonWrite(create ${name})`).toBe(false);
      expect(serverB.calls.filter((c) => c.method === 'CalendarEvent/set'), `single create attempt for ${name}`).toHaveLength(1);

      serverA.calls.length = 0;
      serverA.rawResponseOnDestroy = makeResponse;
      let destroyErr: unknown;
      try {
        await clientA.destroyCalendarObjectRaw('orig-1', 'acct-a');
      } catch (e) { destroyErr = e; }
      expect(destroyErr, `destroy ${name}`).toBeInstanceOf(Error);
      expect(isDefiniteNonWrite(destroyErr), `isDefiniteNonWrite(destroy ${name})`).toBe(false);
      expect(serverA.calls.filter((c) => c.method === 'CalendarEvent/set'), `single destroy attempt for ${name}`).toHaveLength(1);
    }

    // 2. End-to-end create: every 5xx / non-JMAP answer enters UID+calendar recovery (reports create_uncertain if not written; recovers if written).
    for (const { name, makeResponse } of noAnswerCases) {
      serverA.accounts.get('acct-a')!.clear();
      serverB.accounts.get('acct-b')!.clear();
      serverB.calls.length = 0;
      serverA.seed('acct-a', simple);
      serverB.rawResponseOnCreate = makeResponse;

      await expect(moveCalendarObjectAcrossAccounts(
        { client: clientA, accountId: 'acct-a', id: 'orig-1' },
        { client: clientB, accountId: 'acct-b', calendarId: 'cal-b' },
        { kind: 'event', userEmails: ['alice@a.test'], createRecoveryDelaysMs: [0] },
      ), `create-not-written ${name}`).rejects.toMatchObject({ code: 'create_uncertain' });
      expect(serverA.allEvents('acct-a'), `original kept for ${name}`).toHaveLength(1);
      expect(serverB.calls.filter((c) => c.method === 'CalendarEvent/set'), `create never retried for ${name}`).toHaveLength(1);

      // Same fault AFTER the server already wrote the event: recovers cleanly by uid + inCalendar.
      serverA.accounts.get('acct-a')!.clear();
      serverB.accounts.get('acct-b')!.clear();
      serverA.seed('acct-a', simple);
      serverB.rawResponseOnCreateAfterWrite = makeResponse;

      const recovered = await moveCalendarObjectAcrossAccounts(
        { client: clientA, accountId: 'acct-a', id: 'orig-1' },
        { client: clientB, accountId: 'acct-b', calendarId: 'cal-b' },
        { kind: 'event', userEmails: ['alice@a.test'], createRecoveryDelaysMs: [0] },
      );
      expect(recovered.recoveredByUid, `recovered create ${name}`).toBe(true);
      expect(serverA.allEvents('acct-a')).toHaveLength(0);
      expect(serverB.allEvents('acct-b')).toHaveLength(1);
    }

    // 3. End-to-end destroy: every 5xx / non-JMAP answer keeps destination copy and repeats destroy instead of rolling back.
    for (const { name, makeResponse } of noAnswerCases) {
      serverA.accounts.get('acct-a')!.clear();
      serverB.accounts.get('acct-b')!.clear();
      serverB.calls.length = 0;
      serverA.seed('acct-a', simple);
      serverA.rawResponseOnDestroyAfterWrite = makeResponse;

      const moved = await moveCalendarObjectAcrossAccounts(
        { client: clientA, accountId: 'acct-a', id: 'orig-1' },
        { client: clientB, accountId: 'acct-b', calendarId: 'cal-b' },
        { kind: 'event', userEmails: ['alice@a.test'], destroyRetryDelaysMs: [0] },
      );
      expect(moved.recoveredByUid, `destroy after write ${name}`).toBe(true);
      expect(serverA.allEvents('acct-a')).toHaveLength(0);
      expect(serverB.allEvents('acct-b')).toHaveLength(1);
      // Destination copy was NEVER rolled back!
      expect(serverB.calls.filter((c) => c.method === 'CalendarEvent/set' && c.args.destroy), `no rollback for ${name}`).toHaveLength(0);
    }

    // 4. End-to-end rollback: 5xx / non-JMAP answer on rollback checks by uid+inCalendar and retries instead of treating it as refused.
    for (const { name, makeResponse } of noAnswerCases) {
      serverA.accounts.get('acct-a')!.clear();
      serverB.accounts.get('acct-b')!.clear();
      serverA.seed('acct-a', simple);
      serverA.refuseDestroy = true;
      serverB.rawResponseOnRollback = makeResponse;

      await expect(moveCalendarObjectAcrossAccounts(
        { client: clientA, accountId: 'acct-a', id: 'orig-1' },
        { client: clientB, accountId: 'acct-b', calendarId: 'cal-b' },
        { kind: 'event', userEmails: ['alice@a.test'], destroyRetryDelaysMs: [0] },
      ), `rollback retry ${name}`).rejects.toMatchObject({ code: 'delete_refused' });
      expect(serverA.allEvents('acct-a')).toHaveLength(1);
      expect(serverB.allEvents('acct-b')).toHaveLength(0);

      // Rollback response lost AFTER destination deleted the copy: recognizes it is gone right away.
      serverA.accounts.get('acct-a')!.clear();
      serverB.accounts.get('acct-b')!.clear();
      serverA.seed('acct-a', simple);
      serverB.rawResponseOnRollbackAfterWrite = makeResponse;

      await expect(moveCalendarObjectAcrossAccounts(
        { client: clientA, accountId: 'acct-a', id: 'orig-1' },
        { client: clientB, accountId: 'acct-b', calendarId: 'cal-b' },
        { kind: 'event', userEmails: ['alice@a.test'], destroyRetryDelaysMs: [0] },
      ), `rollback after write ${name}`).rejects.toMatchObject({ code: 'delete_refused' });
      expect(serverA.allEvents('acct-a')).toHaveLength(1);
      expect(serverB.allEvents('acct-b')).toHaveLength(0);
    }
    serverA.refuseDestroy = false;
  });

  it('refuses private or secret event when a shared calendar rejects privacy with private_in_shared', async () => {
    serverA.seed('acct-a', { ...simple, privacy: 'private' });
    serverB.refuseCreatePrivacy = true;

    await expect(moveCalendarObjectAcrossAccounts(
      { client: clientA, accountId: 'acct-a', id: 'orig-1' },
      { client: clientB, accountId: 'acct-b', calendarId: 'cal-b' },
      { kind: 'event', userEmails: ['alice@a.test'] },
    )).rejects.toMatchObject({ code: 'private_in_shared' });

    expect(serverA.allEvents('acct-a')).toHaveLength(1);
    expect(serverB.allEvents('acct-b')).toHaveLength(0);
  });

  it('refuses events with custom non-IANA VTIMEZONE rules before writing', async () => {
    const customTzEvent = {
      ...simple,
      timeZone: null,
      iCalendar: {
        name: 'vevent',
        convertedProperties: {
          start: { name: 'dtstart', parameters: { tzid: 'Custom/MyWeirdZone' } },
        },
      },
    };
    expect(hasCustomTimeZone(customTzEvent)).toBe(true);
    serverA.seed('acct-a', customTzEvent);

    await expect(moveCalendarObjectAcrossAccounts(
      { client: clientA, accountId: 'acct-a', id: 'orig-1' },
      { client: clientB, accountId: 'acct-b', calendarId: 'cal-b' },
      { kind: 'event', userEmails: ['alice@a.test'] },
    )).rejects.toMatchObject({ code: 'custom_timezone' });

    expect(serverB.allEvents('acct-b')).toHaveLength(0);
    expect(serverA.allEvents('acct-a')).toHaveLength(1);
  });

  it('refuses guests stored under participants/<id> JSON Pointer keys in recurrenceOverrides, while allowing lone owner', async () => {
    const overrideGuest = {
      ...simple,
      recurrenceOverrides: {
        '2026-11-17T09:00:00': {
          'participants/g1': { '@type': 'Participant', email: 'bob@x.test', roles: { attendee: true } },
        },
      },
    };
    expect(hasEventGuests(overrideGuest)).toBe(true);
    serverA.seed('acct-a', overrideGuest);
    await expect(moveCalendarObjectAcrossAccounts(
      { client: clientA, accountId: 'acct-a', id: 'orig-1' },
      { client: clientB, accountId: 'acct-b', calendarId: 'cal-b' },
      { kind: 'event', userEmails: ['alice@a.test'] },
    )).rejects.toMatchObject({ code: 'guests' });

    // Lone owner in override with isOwner: true and no roles.owner is NOT falsely flagged as guests.
    const loneOwnerOverride = {
      ...simple,
      organizerCalendarAddress: 'mailto:alice@a.test',
      recurrenceOverrides: {
        '2026-11-17T09:00:00': {
          'participants/owner1': { '@type': 'Participant', email: 'alice@a.test', isOwner: true },
        },
      },
    };
    expect(hasEventGuests(loneOwnerOverride)).toBe(false);
  });

  it('transfers and verifies per-occurrence attachments under links/<id> JSON Pointer keys', async () => {
    const seriesWithOverrideBlob = {
      ...simple,
      recurrenceRule: { '@type': 'RecurrenceRule', frequency: 'weekly', count: 3 },
      recurrenceOverrides: {
        '2026-11-17T09:00:00': {
          title: 'Occurrence with handout',
          'links/ov-att': {
            '@type': 'Link',
            rel: 'enclosure',
            blobId: 'blob-ov-1',
            title: 'handout.pdf',
            contentType: 'application/pdf',
            size: 11,
          },
        },
      },
    };
    serverA.seed('acct-a', seriesWithOverrideBlob);
    serverA.seedBlob('acct-a', 'blob-ov-1', 'HANDOUT-PDF', 'application/pdf');

    const result = await moveCalendarObjectAcrossAccounts(
      { client: clientA, accountId: 'acct-a', id: 'orig-1' },
      { client: clientB, accountId: 'acct-b', calendarId: 'cal-b' },
      { kind: 'event', userEmails: ['alice@a.test'] },
    );

    const movedOv = (result.createdObject.recurrenceOverrides as Record<string, Record<string, unknown>>)['2026-11-17T09:00:00'];
    const movedLink = movedOv['links/ov-att'] as { blobId: string; title: string };
    expect(movedLink.title).toBe('handout.pdf');
    expect(movedLink.blobId).not.toBe('blob-ov-1');
    expect(serverB.blobs.get('acct-b')!.has(movedLink.blobId)).toBe(true);
    expect(serverA.allEvents('acct-a')).toHaveLength(0);
  });

  it('accepts harmless UTC vs Etc/UTC and task progress spelling differences', async () => {
    serverA.seed('acct-a', { ...simple, timeZone: 'UTC' });
    serverB.mutateOnCreate = (obj) => { obj.timeZone = 'Etc/UTC'; };

    const result = await moveCalendarObjectAcrossAccounts(
      { client: clientA, accountId: 'acct-a', id: 'orig-1' },
      { client: clientB, accountId: 'acct-b', calendarId: 'cal-b' },
      { kind: 'event', userEmails: ['alice@a.test'] },
    );
    expect(result.createdObject.timeZone).toBe('Etc/UTC');
    expect(serverA.allEvents('acct-a')).toHaveLength(0);

    // Task progress spellings: needs_action === needs-action, canceled === cancelled.
    expect(compareMovedCalendarObject(
      { '@type': 'Task', uid: 'u1', title: 'T', calendarIds: { b: true }, progress: 'needs_action' },
      { '@type': 'Task', uid: 'u1', title: 'T', calendarIds: { b: true }, progress: 'needs-action' },
      'task',
    )).toEqual([]);
    expect(compareMovedCalendarObject(
      { '@type': 'Task', uid: 'u1', title: 'T', calendarIds: { b: true }, progress: 'canceled' },
      { '@type': 'Task', uid: 'u1', title: 'T', calendarIds: { b: true }, progress: 'cancelled' },
      'task',
    )).toEqual([]);
  });

  it('preserves default reminders when destination calendar has none, and keeps useDefaultAlerts when it does', () => {
    const srcWithDefaults = {
      defaultAlertsWithTime: { d1: { '@type': 'Alert' as const, trigger: { '@type': 'OffsetTrigger' as const, offset: '-PT15M', relativeTo: 'start' as const }, action: 'display' as const, acknowledged: null, relatedTo: null } },
      defaultAlertsWithoutTime: null,
    };
    const dstWithDefaults = {
      defaultAlertsWithTime: { d2: { '@type': 'Alert' as const, trigger: { '@type': 'OffsetTrigger' as const, offset: '-PT10M', relativeTo: 'start' as const }, action: 'display' as const, acknowledged: null, relatedTo: null } },
      defaultAlertsWithoutTime: null,
    };
    const dstWithoutDefaults = { defaultAlertsWithTime: null, defaultAlertsWithoutTime: null };
    const ev = { ...simple, useDefaultAlerts: true };

    const keptDefault = buildMovedPayload(ev, 'cal-b', { kind: 'event', sourceCalendar: srcWithDefaults, destCalendar: dstWithDefaults });
    expect(keptDefault.useDefaultAlerts).toBe(true);
    expect(keptDefault.alerts).toBeUndefined();

    const materialized = buildMovedPayload(ev, 'cal-b', { kind: 'event', sourceCalendar: srcWithDefaults, destCalendar: dstWithoutDefaults });
    expect(materialized.useDefaultAlerts).toBe(false);
    expect(materialized.alerts).toEqual(srcWithDefaults.defaultAlertsWithTime);
  });

  it('shares the same safety guarantees when moving tasks across accounts via updateCalendarTask', async () => {
    serverA.seed('acct-a', {
      id: 'task-1',
      '@type': 'Task',
      uid: 'uid-task-1',
      title: 'File taxes',
      due: '2026-12-31T18:00:00',
      progress: 'needs-action',
      calendarIds: { 'cal-a': true },
      links: { f1: { '@type': 'Link', rel: 'enclosure', blobId: 'blob-task-1', title: 'receipt.pdf', contentType: 'application/pdf' } },
      iCalendar: { name: 'vtodo', properties: [['x-apple-sort-order', {}, 'unknown', '128']] },
    });
    serverA.seedBlob('acct-a', 'blob-task-1', 'RECEIPT', 'application/pdf');
    serverA.refuseDestroy = true;

    await expect(clientA.updateCalendarTask('task-1', { calendarIds: { 'acct-shared:cal-shared': true } }))
      .rejects.toMatchObject({ code: 'delete_refused' });

    // Original kept, copy rolled back cleanly
    expect(serverA.allEvents('acct-a')).toHaveLength(1);
    expect(serverA.allEvents('acct-shared')).toHaveLength(0);
  });

  it('never rolls back a destination copy found by UID when a concurrent move already finished removing the original, and reports removed_elsewhere', async () => {
    serverA.seed('acct-a', { ...makeRichEvent(), id: 'ev-1', uid: 'uid-race-2', title: 'Concurrent', links: undefined });

    // Move 1 gets a 504 before reaching serverB; while Move 1 pauses, Move 2 completes the whole move (src=0, dst=1).
    serverB.rawResponseOnCreate = () => {
      const copy = buildMovedPayload(serverA.accounts.get('acct-a')!.get('ev-1')!, 'cal-b', { kind: 'event' });
      serverB.seed('acct-b', { ...copy, id: 'dst-from-move-2' });
      serverA.accounts.get('acct-a')!.delete('ev-1');
      serverA.bumpState('acct-a');
      return new Response('<html>504</html>', { status: 504, headers: { 'Content-Type': 'text/html' } });
    };

    await expect(moveCalendarObjectAcrossAccounts(
      { client: clientA, accountId: 'acct-a', id: 'ev-1' },
      { client: clientB, accountId: 'acct-b', calendarId: 'cal-b' },
      { kind: 'event', createRecoveryDelaysMs: [0], destroyRetryDelaysMs: [0] },
    )).rejects.toMatchObject({ code: 'removed_elsewhere' });

    expect(serverA.allEvents('acct-a')).toHaveLength(0);
    expect(serverB.allEvents('acct-b')).toHaveLength(1);
    expect(serverB.allEvents('acct-b')[0].id).toBe('dst-from-move-2');
  });

  it('throws delete_uncertain without rolling back a UID-recovered copy when source changed or cannot be read', async () => {
    serverA.seed('acct-a', { ...makeRichEvent(), id: 'ev-1', uid: 'uid-race-chg', title: 'Original', links: undefined });

    serverB.rawResponseOnCreate = () => {
      const copy = buildMovedPayload(serverA.accounts.get('acct-a')!.get('ev-1')!, 'cal-b', { kind: 'event' });
      serverB.seed('acct-b', { ...copy, id: 'dst-other-tab' });
      serverA.accounts.get('acct-a')!.get('ev-1')!.title = 'Edited Elsewhere';
      serverA.bumpState('acct-a');
      return new Response('<html>504</html>', { status: 504, headers: { 'Content-Type': 'text/html' } });
    };

    await expect(moveCalendarObjectAcrossAccounts(
      { client: clientA, accountId: 'acct-a', id: 'ev-1' },
      { client: clientB, accountId: 'acct-b', calendarId: 'cal-b' },
      { kind: 'event', createRecoveryDelaysMs: [0], destroyRetryDelaysMs: [0] },
    )).rejects.toMatchObject({ code: 'delete_uncertain' });

    expect(serverA.accounts.get('acct-a')!.get('ev-1')?.title).toBe('Edited Elsewhere');
    expect(serverB.allEvents('acct-b')).toHaveLength(1);
  });

  it('moves an event with useDefaultAlerts between calendars with different defaults without verification mismatch', async () => {
    const srcDefaults = { da1: { '@type': 'Alert', action: 'display', trigger: { '@type': 'OffsetTrigger', offset: '-PT15M', relativeTo: 'start' } } } as unknown as Calendar['defaultAlertsWithTime'];
    const dstDefaults = { da2: { '@type': 'Alert', action: 'display', trigger: { '@type': 'OffsetTrigger', offset: '-PT30M', relativeTo: 'start' } } } as unknown as Calendar['defaultAlertsWithTime'];
    serverA.seed('acct-a', {
      id: 'ev-def-1', '@type': 'Event', uid: 'uid-def-1', title: 'Standup',
      start: '2026-11-10T09:00:00', duration: 'PT30M', timeZone: 'Europe/Berlin',
      calendarIds: { 'cal-a': true }, useDefaultAlerts: true, alerts: srcDefaults,
    });
    serverB.mutateOnCreate = (obj) => {
      if (obj.useDefaultAlerts) obj.alerts = structuredClone(dstDefaults);
    };

    const result = await moveCalendarObjectAcrossAccounts(
      { client: clientA, accountId: 'acct-a', id: 'ev-def-1' },
      { client: clientB, accountId: 'acct-b', calendarId: 'cal-b' },
      {
        kind: 'event',
        sourceCalendar: { defaultAlertsWithTime: srcDefaults },
        destCalendar: { defaultAlertsWithTime: dstDefaults },
      },
    );

    expect(result.createdObject.useDefaultAlerts).toBe(true);
    expect(Object.keys((result.createdObject.alerts as Record<string, unknown>) ?? {})).toEqual(['da2']);
    expect(serverA.allEvents('acct-a')).toHaveLength(0);
    const setCall = serverB.calls.find((c) => c.method === 'CalendarEvent/set');
    const sent = ((setCall?.args.create as Record<string, Record<string, unknown>>)['new-event']);
    expect(sent.useDefaultAlerts).toBe(true);
    expect(sent.alerts).toBeUndefined();
  });

  it('materializes source default alerts once (without doubling) when moving into a calendar with no defaults', async () => {
    const srcDefaults = { da1: { '@type': 'Alert', action: 'display', trigger: { '@type': 'OffsetTrigger', offset: '-PT15M', relativeTo: 'start' } } } as unknown as Calendar['defaultAlertsWithTime'];
    serverA.seed('acct-a', {
      id: 'ev-def-2', '@type': 'Event', uid: 'uid-def-2', title: 'Standup',
      start: '2026-11-10T09:00:00', duration: 'PT30M', timeZone: 'Europe/Berlin',
      calendarIds: { 'cal-a': true }, useDefaultAlerts: true, alerts: srcDefaults,
    });

    const result = await moveCalendarObjectAcrossAccounts(
      { client: clientA, accountId: 'acct-a', id: 'ev-def-2' },
      { client: clientB, accountId: 'acct-b', calendarId: 'cal-b' },
      {
        kind: 'event',
        sourceCalendar: { defaultAlertsWithTime: srcDefaults },
        destCalendar: { defaultAlertsWithTime: null },
      },
    );

    expect(result.createdObject.useDefaultAlerts).toBe(false);
    expect(Object.keys((result.createdObject.alerts as Record<string, unknown>) ?? {})).toHaveLength(1);
    expect(serverA.allEvents('acct-a')).toHaveLength(0);
  });

  it('refuses to move a task that relies on a custom VTIMEZONE rule', async () => {
    serverA.seed('acct-a', {
      id: 'task-tz', '@type': 'Task', uid: 'uid-task-tz', title: 'Zone task',
      due: '2026-11-10T10:00:00', timeZone: 'Custom/Mars',
      calendarIds: { 'cal-a': true },
    });

    await expect(moveCalendarObjectAcrossAccounts(
      { client: clientA, accountId: 'acct-a', id: 'task-tz' },
      { client: clientB, accountId: 'acct-b', calendarId: 'cal-b' },
      { kind: 'task' },
    )).rejects.toMatchObject({ code: 'custom_timezone', kind: 'task' });

    expect(serverA.allEvents('acct-a')).toHaveLength(1);
    expect(serverB.allEvents('acct-b')).toHaveLength(0);
  });

  it('puts the destination copy back from memory once when it disappears before post-destroy verification', async () => {
    serverA.seed('acct-a', { ...makeRichEvent(), id: 'ev-1', uid: 'uid-putback-dst', title: 'Standup', links: undefined });

    // Simulate another move rolling back the destination copy right as our destroy succeeds.
    const origDestroy = clientA.destroyCalendarObjectRaw.bind(clientA);
    vi.spyOn(clientA, 'destroyCalendarObjectRaw').mockImplementation(async (id, acc, opts) => {
      await origDestroy(id, acc, opts);
      serverB.accounts.get('acct-b')!.clear();
      serverB.bumpState('acct-b');
    });

    const result = await moveCalendarObjectAcrossAccounts(
      { client: clientA, accountId: 'acct-a', id: 'ev-1' },
      { client: clientB, accountId: 'acct-b', calendarId: 'cal-b' },
      { kind: 'event', sourceCalendarName: 'Personal', destCalendarName: 'Team', createRecoveryDelaysMs: [0], destroyRetryDelaysMs: [0] },
    );

    expect(serverA.allEvents('acct-a')).toHaveLength(0);
    expect(serverB.allEvents('acct-b')).toHaveLength(1);
    expect(serverB.accounts.get('acct-b')!.get(result.createdId)?.title).toBe('Standup');
  });

  it('puts the copy back into destination and reports removed_elsewhere when the original disappears while taking the copy back', async () => {
    serverA.seed('acct-a', { ...makeRichEvent(), id: 'ev-1', uid: 'uid-putback-rb', title: 'Design Sync', links: undefined });
    serverA.refuseDestroy = true;

    // While rollback deletes the destination copy, another client removes the original in source.
    const origDstDestroy = clientB.destroyCalendarObjectRaw.bind(clientB);
    vi.spyOn(clientB, 'destroyCalendarObjectRaw').mockImplementation(async (id, acc, opts) => {
      await origDstDestroy(id, acc, opts);
      serverA.accounts.get('acct-a')!.delete('ev-1');
      serverA.bumpState('acct-a');
    });

    await expect(moveCalendarObjectAcrossAccounts(
      { client: clientA, accountId: 'acct-a', id: 'ev-1' },
      { client: clientB, accountId: 'acct-b', calendarId: 'cal-b' },
      { kind: 'event', sourceCalendarName: 'Personal', destCalendarName: 'Team', createRecoveryDelaysMs: [0], destroyRetryDelaysMs: [0] },
    )).rejects.toMatchObject({ code: 'removed_elsewhere' });

    expect(serverA.allEvents('acct-a')).toHaveLength(0);
    expect(serverB.allEvents('acct-b')).toHaveLength(1);
    expect(serverB.allEvents('acct-b')[0].title).toBe('Design Sync');
  });

  it('reports move_uncertain naming both calendars when the post-removal verification read gets no answer', async () => {
    serverA.seed('acct-a', { ...makeRichEvent(), id: 'ev-1', uid: 'uid-uncertain-look', title: 'Retro', links: undefined });

    let destGetCalls = 0;
    const origDestGet = clientB.getCalendarObjectFull.bind(clientB);
    vi.spyOn(clientB, 'getCalendarObjectFull').mockImplementation(async (id, acc) => {
      destGetCalls += 1;
      if (destGetCalls === 2) throw new Error('Network error');
      return origDestGet(id, acc);
    });

    await expect(moveCalendarObjectAcrossAccounts(
      { client: clientA, accountId: 'acct-a', id: 'ev-1' },
      { client: clientB, accountId: 'acct-b', calendarId: 'cal-b' },
      { kind: 'event', sourceCalendarName: 'Personal', destCalendarName: 'Team', createRecoveryDelaysMs: [0], destroyRetryDelaysMs: [0] },
    )).rejects.toMatchObject({
      code: 'move_uncertain',
      sourceCalendarName: 'Personal',
      destCalendarName: 'Team',
    });
  });

  it('keeps the copy and reports removed_elsewhere on first-removal notFound, while post-unanswered-destroy notFound succeeds', async () => {
    serverA.seed('acct-a', { ...makeRichEvent(), id: 'ev-first-nf', uid: 'uid-first-nf', title: 'First NF', links: undefined });
    vi.spyOn(clientA, 'destroyCalendarObjectRaw').mockRejectedValueOnce(
      markServerRefusal(jmapSetError('notFound', { type: 'notFound' })),
    );

    await expect(moveCalendarObjectAcrossAccounts(
      { client: clientA, accountId: 'acct-a', id: 'ev-first-nf' },
      { client: clientB, accountId: 'acct-b', calendarId: 'cal-b' },
      { kind: 'event', createRecoveryDelaysMs: [0], destroyRetryDelaysMs: [0] },
    )).rejects.toMatchObject({ code: 'removed_elsewhere' });
    expect(serverB.allEvents('acct-b')).toHaveLength(1);

    // By contrast, after an unanswered destroy (504), notFound confirms our own removal succeeded.
    serverB.accounts.get('acct-b')!.clear();
    serverA.seed('acct-a', { ...makeRichEvent(), id: 'ev-retry-nf', uid: 'uid-retry-nf', title: 'Retry NF', links: undefined });
    let calls = 0;
    vi.spyOn(clientA, 'destroyCalendarObjectRaw').mockImplementation(async (id, acc) => {
      calls += 1;
      if (calls === 1) {
        serverA.accounts.get(acc!)!.delete(id);
        serverA.bumpState(acc!);
        const err = new Error('Request failed: 504 - Gateway Timeout') as Error & { httpStatus?: number };
        err.httpStatus = 504;
        throw err;
      }
      throw markServerRefusal(jmapSetError('notFound', { type: 'notFound' }));
    });

    const ok = await moveCalendarObjectAcrossAccounts(
      { client: clientA, accountId: 'acct-a', id: 'ev-retry-nf' },
      { client: clientB, accountId: 'acct-b', calendarId: 'cal-b' },
      { kind: 'event', createRecoveryDelaysMs: [0], destroyRetryDelaysMs: [0] },
    );
    expect(ok.recoveredByUid).toBe(true);
    expect(serverA.accounts.get('acct-a')!.has('ev-retry-nf')).toBe(false);
    expect(serverB.allEvents('acct-b')).toHaveLength(1);
  });

  it('allows moving private events into shared group calendars with mayUpdatePrivate and rejects only when mayUpdatePrivate is false', async () => {
    const srcCal = makeCalendar({ id: 'cal-a', accountId: 'acct-a', isShared: false });
    const groupCal = makeCalendar({
      id: 'acct-group:cal-g',
      originalId: 'cal-g',
      accountId: 'acct-group',
      isShared: true,
      myRights: { ...fullRights, mayUpdatePrivate: true },
    });
    const restrictedCal = makeCalendar({
      id: 'acct-alice:cal-r',
      originalId: 'cal-r',
      accountId: 'acct-alice',
      isShared: true,
      myRights: { ...fullRights, mayUpdatePrivate: false },
    });
    const privEv = {
      id: 'ev-priv-g',
      originalId: 'ev-priv-g',
      uid: 'uid-priv-g',
      title: 'Private in group',
      start: '2026-11-10T09:00:00',
      duration: 'PT1H',
      timeZone: 'Europe/Berlin',
      calendarIds: { 'cal-a': true },
      accountId: 'acct-a',
      isOrigin: true,
      privacy: 'private',
    } as unknown as CalendarEvent;

    expect(() => assertEventMovableAcrossAccounts(privEv, {
      calendars: [srcCal, groupCal, restrictedCal],
      isSubscriptionCalendar: () => false,
      userEmails: ['me@example.test'],
      destCalendarId: groupCal.id,
    })).not.toThrow();

    expect(() => assertEventMovableAcrossAccounts(privEv, {
      calendars: [srcCal, groupCal, restrictedCal],
      isSubscriptionCalendar: () => false,
      userEmails: ['me@example.test'],
      destCalendarId: restrictedCal.id,
    })).toThrow(expect.objectContaining({ code: 'private_in_shared' }));
  });

  it('maps offline errors during recurring master lookup in preflightCrossAccountEventMove to CalendarMoveError offline', async () => {
    const srcCal = makeCalendar({ id: 'cal-a', accountId: 'acct-a', isShared: false });
    const dstCal = makeCalendar({ id: 'acct-b:cal-b', originalId: 'cal-b', accountId: 'acct-b', isShared: true });
    const occurrence = {
      id: 'ev-base::2026-11-17T09:00:00',
      baseEventId: 'ev-base',
      uid: 'uid-rec-offline',
      title: 'Weekly',
      start: '2026-11-17T09:00:00',
      duration: 'PT1H',
      timeZone: 'Europe/Berlin',
      recurrenceId: '2026-11-17T09:00:00',
      calendarIds: { 'cal-a': true },
      accountId: 'acct-a',
      isOrigin: true,
    } as unknown as CalendarEvent;

    const offlineClient = {
      isOfflineOnly: () => false,
      getServerUrl: () => 'https://mail.example.test',
      getCalendarsAccountId: () => 'acct-a',
      getCalendarObjectFull: vi.fn(async () => { throw new TypeError('Failed to fetch'); }),
      findCalendarObjectIdsByUid: vi.fn(async () => { throw new TypeError('Failed to fetch'); }),
    } as unknown as IJMAPClient;

    await expect(preflightCrossAccountEventMove({
      client: offlineClient,
      event: occurrence,
      destCalendarId: dstCal.id,
      calendars: [srcCal, dstCal],
      isSubscriptionCalendar: () => false,
      userEmails: ['me@example.test'],
      scope: 'all',
    })).rejects.toMatchObject({ code: 'offline' });
  });
});

describe('compareMovedCalendarObject', () => {
  it('flags missing attachments, alerts, recurrenceOverrides, iCalendar properties and components, relations, and metadata', () => {
    const expected: Record<string, unknown> = {
      ...makeRichEvent(),
      descriptionContentType: 'text/html',
      priority: 3,
      relatedTo: { 'parent-uid': { '@type': 'Relation', relation: { parent: true } } },
      iCalendar: {
        name: 'vevent',
        properties: [
          ['x-custom-tag', { 'x-param': '1' }, 'text', 'alpha'],
          ['resources', {}, 'text', 'Projector'],
        ],
        components: [['x-custom-comp', [['x-k', {}, 'text', 'v']], []]],
      },
      links: {
        ...(makeRichEvent().links as Record<string, unknown>),
        u1: { '@type': 'Link', href: 'https://docs.example.test', title: 'Agenda', rel: 'describedby', contentType: 'text/html' },
      },
    };
    const missingX = structuredClone(expected);
    delete (missingX as Record<string, unknown>).iCalendar;
    expect(compareMovedCalendarObject(expected, missingX, 'event')).toContain('iCalendar');

    const missingLink = structuredClone(expected);
    delete (missingLink.links as Record<string, unknown>).att1;
    expect(compareMovedCalendarObject(expected, missingLink, 'event')).toContain('links');

    const changedUriMeta = structuredClone(expected);
    ((changedUriMeta.links as Record<string, Record<string, unknown>>).u1).title = 'Wrong title';
    expect(compareMovedCalendarObject(expected, changedUriMeta, 'event')).toContain('links');

    const missingAlert = structuredClone(expected);
    missingAlert.alerts = {};
    expect(compareMovedCalendarObject(expected, missingAlert, 'event')).toContain('alerts');

    // Server injecting an alert when expected has useDefaultAlerts: false and empty alerts is caught.
    expect(compareMovedCalendarObject(
      { '@type': 'Event', uid: 'u', title: 'A', calendarIds: { c: true }, useDefaultAlerts: false, alerts: {} },
      { '@type': 'Event', uid: 'u', title: 'A', calendarIds: { c: true }, useDefaultAlerts: false, alerts: { a1: { action: 'display', trigger: { offset: '-PT15M' } } } },
      'event',
    )).toContain('alerts');

    // When expected has useDefaultAlerts: true, destination supplies its own defaults so alerts are not compared.
    expect(compareMovedCalendarObject(
      { '@type': 'Event', uid: 'u', title: 'A', calendarIds: { c: true }, useDefaultAlerts: true },
      { '@type': 'Event', uid: 'u', title: 'A', calendarIds: { c: true }, useDefaultAlerts: true, alerts: { da2: { action: 'display', trigger: { offset: '-PT30M' } } } },
      'event',
    )).toEqual([]);

    // Dropping useDefaultAlerts: true itself is caught.
    expect(compareMovedCalendarObject(
      { '@type': 'Event', uid: 'u', title: 'A', calendarIds: { c: true }, useDefaultAlerts: true },
      { '@type': 'Event', uid: 'u', title: 'A', calendarIds: { c: true }, useDefaultAlerts: false },
      'event',
    )).toContain('useDefaultAlerts');

    // Task override fields (due, progress, percentComplete) inside recurrenceOverrides are compared.
    const taskWithOverrides: Record<string, unknown> = {
      '@type': 'Task',
      uid: 'u-task-ov',
      title: 'Weekly report',
      start: '2026-11-10T09:00:00',
      due: '2026-11-10T17:00:00',
      calendarIds: { c: true },
      recurrenceRules: [{ '@type': 'RecurrenceRule', frequency: 'weekly' }],
      recurrenceOverrides: {
        '2026-11-17T09:00:00': {
          due: '2026-11-17T18:00:00',
          progress: 'completed',
          percentComplete: 100,
        },
      },
    };
    expect(compareMovedCalendarObject(taskWithOverrides, structuredClone(taskWithOverrides), 'task')).toEqual([]);
    const alteredProgress = structuredClone(taskWithOverrides);
    ((alteredProgress.recurrenceOverrides as Record<string, Record<string, unknown>>)['2026-11-17T09:00:00']).progress = 'needs-action';
    expect(compareMovedCalendarObject(taskWithOverrides, alteredProgress, 'task')).toContain('recurrenceOverrides');
    const alteredDue = structuredClone(taskWithOverrides);
    ((alteredDue.recurrenceOverrides as Record<string, Record<string, unknown>>)['2026-11-17T09:00:00']).due = '2026-11-18T18:00:00';
    expect(compareMovedCalendarObject(taskWithOverrides, alteredDue, 'task')).toContain('recurrenceOverrides');
    const alteredPct = structuredClone(taskWithOverrides);
    ((alteredPct.recurrenceOverrides as Record<string, Record<string, unknown>>)['2026-11-17T09:00:00']).percentComplete = 50;
    expect(compareMovedCalendarObject(taskWithOverrides, alteredPct, 'task')).toContain('recurrenceOverrides');

    const missingRelated = structuredClone(expected);
    delete (missingRelated as Record<string, unknown>).relatedTo;
    expect(compareMovedCalendarObject(expected, missingRelated, 'event')).toContain('relatedTo');

    const changedCt = structuredClone(expected);
    changedCt.descriptionContentType = 'text/plain';
    expect(compareMovedCalendarObject(expected, changedCt, 'event')).toContain('descriptionContentType');

    const changedPriority = structuredClone(expected);
    changedPriority.priority = 0;
    expect(compareMovedCalendarObject(expected, changedPriority, 'event')).toContain('priority');

    const missingComp = structuredClone(expected);
    (missingComp.iCalendar as Record<string, unknown>).components = [];
    expect(compareMovedCalendarObject(expected, missingComp, 'event')).toContain('iCalendar');
  });
});
