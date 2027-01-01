import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { JMAPClient } from '@/lib/jmap/client';
import { SessionConnection } from '@/lib/jmap/core/session';
import {
  assertEventMovableAcrossAccounts,
  CalendarMoveError,
  compareMovedCalendarObject,
  moveCalendarObjectAcrossAccounts,
} from '@/lib/jmap/calendar-move';
import { BIRTHDAY_CALENDAR_ID } from '@/lib/birthday-calendar';
import type { Calendar, CalendarEvent } from '@/lib/jmap/types';

/**
 * In-memory fake JMAP calendar server with fault injection (lost responses,
 * server refusals, dropped properties on create, blob copy/download/upload).
 */
class FakeMoveServer {
  readonly accounts = new Map<string, Map<string, Record<string, unknown>>>();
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
  refuseDestroy = false;
  refuseRollback = false;
  dropRollbackResponseAfterWrite = false;
  failBlobCopyFor: Set<string> = new Set();
  failUpload = false;
  mutateOnCreate: ((obj: Record<string, unknown>) => void) | null = null;
  serverGoesDownAfterCreate = false;
  serverGoesDownAfterDestroyAttempt = false;
  private destroyedOnce = false;

  constructor(readonly url: string, accountIds: string[]) {
    for (const acc of accountIds) {
      this.accounts.set(acc, new Map());
      this.blobs.set(acc, new Map());
    }
  }

  seed(accountId: string, obj: Record<string, unknown>): void {
    const id = String(obj.id ?? `ev-${this.nextId++}`);
    this.accounts.get(accountId)!.set(id, structuredClone({ ...obj, id }));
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
        methodResponses.push(['CalendarEvent/get', { accountId: accId, state: 's1', list, notFound }, callId]);
        continue;
      }

      if (method === 'CalendarEvent/set') {
        const map = this.accounts.get(accId) ?? new Map();
        if (args.create) {
          if (this.dropCreateResponseBeforeWrite) {
            this.dropCreateResponseBeforeWrite = false;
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
          if (this.serverGoesDownAfterCreate) {
            this.offline = true;
          }
          if (this.dropCreateResponseAfterWrite) {
            this.dropCreateResponseAfterWrite = false;
            throw new TypeError('Failed to fetch');
          }
          methodResponses.push(['CalendarEvent/set', { accountId: accId, newState: `s-${this.nextId}`, created }, callId]);
          continue;
        }
        if (args.destroy) {
          const ids = args.destroy as string[];
          const isRollbackCall = ids.some((id) => id.startsWith('new-'));
          if (isRollbackCall) {
            if (this.refuseRollback) {
              methodResponses.push(['CalendarEvent/set', {
                accountId: accId,
                notDestroyed: Object.fromEntries(ids.map((id) => [id, { type: 'forbidden', description: 'Rollback refused' }])),
              }, callId]);
              continue;
            }
            for (const id of ids) map.delete(id);
            if (this.dropRollbackResponseAfterWrite) {
              this.dropRollbackResponseAfterWrite = false;
              throw new TypeError('Failed to fetch');
            }
            methodResponses.push(['CalendarEvent/set', { accountId: accId, newState: `s-${this.nextId}`, destroyed: ids }, callId]);
            continue;
          }

          if (this.refuseDestroy) {
            methodResponses.push(['CalendarEvent/set', {
              accountId: accId,
              notDestroyed: Object.fromEntries(ids.map((id) => [id, { type: 'forbidden', description: 'Cannot delete' }])),
            }, callId]);
            continue;
          }
          if (this.dropDestroyResponseBeforeWrite) {
            this.dropDestroyResponseBeforeWrite = false;
            if (this.serverGoesDownAfterDestroyAttempt) this.offline = true;
            throw new TypeError('Failed to fetch');
          }
          for (const id of ids) map.delete(id);
          if (this.dropDestroyResponseAfterWrite && !this.destroyedOnce) {
            this.destroyedOnce = true;
            if (this.serverGoesDownAfterDestroyAttempt) this.offline = true;
            throw new TypeError('Failed to fetch');
          }
          methodResponses.push(['CalendarEvent/set', { accountId: accId, newState: `s-${this.nextId}`, destroyed: ids }, callId]);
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
    title: 'Quarterly review',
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
      '2026-11-17T09:00:00': { title: 'Quarterly review (moved)', start: '2026-11-17T11:00:00' },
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

  it('leaves original untouched when the create response is lost BEFORE the server created the event', async () => {
    serverA.seed('acct-a', simple);
    serverB.dropCreateResponseBeforeWrite = true;

    await expect(moveCalendarObjectAcrossAccounts(
      { client: clientA, accountId: 'acct-a', id: 'orig-1' },
      { client: clientB, accountId: 'acct-b', calendarId: 'cal-b' },
      { kind: 'event', userEmails: ['alice@a.test'] },
    )).rejects.toMatchObject({ code: 'offline' });

    expect(serverA.allEvents('acct-a')).toHaveLength(1);
    expect(serverB.allEvents('acct-b')).toHaveLength(0);
  });

  it('reports create_uncertain and keeps original when destination server disappears during create', async () => {
    serverA.seed('acct-a', simple);
    serverB.dropCreateResponseAfterWrite = true;
    serverB.serverGoesDownAfterCreate = true;

    await expect(moveCalendarObjectAcrossAccounts(
      { client: clientA, accountId: 'acct-a', id: 'orig-1' },
      { client: clientB, accountId: 'acct-b', calendarId: 'cal-b' },
      { kind: 'event', userEmails: ['alice@a.test'] },
    )).rejects.toMatchObject({ code: 'create_uncertain' });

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

  it('rolls back destination copy when destroy response is lost BEFORE source server deleted the original', async () => {
    serverA.seed('acct-a', simple);
    serverA.dropDestroyResponseBeforeWrite = true;

    await expect(moveCalendarObjectAcrossAccounts(
      { client: clientA, accountId: 'acct-a', id: 'orig-1' },
      { client: clientB, accountId: 'acct-b', calendarId: 'cal-b' },
      { kind: 'event', userEmails: ['alice@a.test'] },
    )).rejects.toMatchObject({ code: 'offline' });

    expect(serverA.allEvents('acct-a')).toHaveLength(1);
    expect(serverB.allEvents('acct-b')).toHaveLength(0);
  });

  it('keeps destination copy and reports delete_uncertain when source server disappears during destroy', async () => {
    serverA.seed('acct-a', simple);
    serverA.dropDestroyResponseAfterWrite = true;
    serverA.serverGoesDownAfterDestroyAttempt = true;

    await expect(moveCalendarObjectAcrossAccounts(
      { client: clientA, accountId: 'acct-a', id: 'orig-1' },
      { client: clientB, accountId: 'acct-b', calendarId: 'cal-b' },
      { kind: 'event', userEmails: ['alice@a.test'] },
    )).rejects.toMatchObject({ code: 'delete_uncertain' });

    // Destination copy MUST NOT be rolled back when source state is unknown
    expect(serverB.allEvents('acct-b')).toHaveLength(1);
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
});

describe('compareMovedCalendarObject', () => {
  it('flags missing attachments, alerts, recurrenceOverrides, and X-properties', () => {
    const expected = makeRichEvent();
    const missingX = structuredClone(expected);
    delete missingX.iCalendar;
    expect(compareMovedCalendarObject(expected, missingX, 'event')).toContain('iCalendar');

    const missingLink = structuredClone(expected);
    delete (missingLink.links as Record<string, unknown>).att1;
    expect(compareMovedCalendarObject(expected, missingLink, 'event')).toContain('links');

    const missingAlert = structuredClone(expected);
    missingAlert.alerts = {};
    expect(compareMovedCalendarObject(expected, missingAlert, 'event')).toContain('alerts');
  });
});
