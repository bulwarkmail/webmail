import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { JMAPClient } from '../jmap/client';
import * as webdav from '../webdav/calendar-collection';

// Which calendars hold only tasks, read from their content and the CalDAV
// component sets of the login's own calendar home.

// Every block sets up its own stubs; none outlives its test.
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('content scan', () => {
  // Tasks-only calendars are hidden from the event calendar UI. Stalwart exposes
  // no supported-component set, so getCalendars() inspects each calendar's
  // objects. The scan must respect the server's request limits and must never
  // hide a calendar that holds an event, however far down that event sits.

  const MAX_CALLS = 16;
  const MAX_GET = 500;

  function makeSession() {
    return {
      capabilities: {
        'urn:ietf:params:jmap:core': { maxCallsInRequest: MAX_CALLS, maxObjectsInGet: MAX_GET },
        'urn:ietf:params:jmap:calendars': {},
      },
      accounts: {
        'acct-1': { name: 'test', isPersonal: true, accountCapabilities: { 'urn:ietf:params:jmap:calendars': {} } },
      },
      primaryAccounts: { 'urn:ietf:params:jmap:mail': 'acct-1', 'urn:ietf:params:jmap:calendars': 'acct-1' },
      apiUrl: 'https://mail.example.com/jmap/api',
      downloadUrl: 'https://mail.example.com/jmap/download/{accountId}/{blobId}/{name}',
      uploadUrl: 'https://mail.example.com/jmap/upload/{accountId}/',
      eventSourceUrl: '',
    };
  }

  function jsonResponse(body: unknown, status = 200): Response {
    return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
  }

  type Obj = { id: string; '@type': 'Event' | 'Task'; calendarIds: Record<string, boolean> };

  describe('getCalendars tasks-only detection', () => {
    let fetchSpy: ReturnType<typeof vi.spyOn>;
    let client: JMAPClient;
    let calendars: Record<string, Obj[]>;

    function fill(calId: string, kinds: Array<'Event' | 'Task'>) {
      calendars[calId] = kinds.map((type, i) => ({ id: `${calId}-${i}`, '@type': type, calendarIds: { [calId]: true } }));
    }

    beforeEach(async () => {
      fetchSpy = vi.spyOn(globalThis, 'fetch');
      fetchSpy.mockResolvedValueOnce(jsonResponse(makeSession()));
      client = new JMAPClient('https://mail.example.com', 'user@test.com', 'pass123');
      await client.connect();
      fetchSpy.mockReset();
      calendars = {};

      fetchSpy.mockImplementation(async (_url: RequestInfo | URL, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body ?? '{}'));
        const calls = body.methodCalls as [string, Record<string, unknown>, string][];
        if (calls.length > MAX_CALLS) {
          return jsonResponse({ type: 'urn:ietf:params:jmap:error:limit', limit: 'maxCallsInRequest', status: 400 }, 400);
        }
        const all = Object.values(calendars).flat();
        const methodResponses = calls.map(([method, args, tag]) => {
          if (method === 'Calendar/get') {
            return ['Calendar/get', { list: Object.keys(calendars).map((id) => ({ id, name: id })) }, tag];
          }
          if (method === 'CalendarEvent/query') {
            const calId = (args.filter as { inCalendar?: string } | undefined)?.inCalendar;
            const matching = calId ? calendars[calId] ?? [] : all;
            const position = (args.position as number | undefined) ?? 0;
            const limit = (args.limit as number | undefined) ?? matching.length;
            return ['CalendarEvent/query', { ids: matching.slice(position, position + limit).map((o) => o.id) }, tag];
          }
          if (method === 'CalendarEvent/get') {
            const ids = args.ids as string[];
            if (ids.length > MAX_GET) return ['error', { type: 'requestTooLarge' }, tag];
            return ['CalendarEvent/get', { list: all.filter((o) => ids.includes(o.id)) }, tag];
          }
          return ['error', { type: 'unknownMethod' }, tag];
        });
        return jsonResponse({ methodResponses });
      });
    });

    afterEach(() => {
      client.disconnect();
      fetchSpy.mockRestore();
    });

    async function tasksOnlyIds() {
      const result = await client.getCalendars();
      return result.filter((c) => c.isTasksOnly).map((c) => c.id).sort();
    }

    it('marks a calendar with only tasks and keeps event and empty calendars visible', async () => {
      fill('events', ['Event', 'Task']);
      fill('todos', ['Task', 'Task']);
      fill('empty', []);
      expect(await tasksOnlyIds()).toEqual(['todos']);
    });

    it('detects a task list when another calendar holds thousands of events', async () => {
      fill('archive', Array(5100).fill('Event'));
      fill('todos', ['Task', 'Task']);
      expect(await tasksOnlyIds()).toEqual(['todos']);
    });

    it('does not hide a calendar whose first event sits past the first page', async () => {
      fill('mixed', [...Array(250).fill('Task'), 'Event']);
      fill('todos', ['Task']);
      expect(await tasksOnlyIds()).toEqual(['todos']);
    });

    it('still detects a task list longer than one page', async () => {
      fill('todos', Array(450).fill('Task'));
      fill('events', ['Event']);
      expect(await tasksOnlyIds()).toEqual(['todos']);
    });

    it('stays within maxCallsInRequest when the account has many calendars', async () => {
      for (let i = 0; i < 20; i++) fill(`cal-${String(i).padStart(2, '0')}`, ['Event']);
      fill('todos', ['Task']);
      expect(await tasksOnlyIds()).toEqual(['todos']);
    });

    it('stays within maxObjectsInGet when several calendars return full pages', async () => {
      fill('a', Array(300).fill('Event'));
      fill('b', Array(300).fill('Event'));
      fill('c', Array(300).fill('Event'));
      fill('todos', ['Task']);
      expect(await tasksOnlyIds()).toEqual(['todos']);
    });
  });
});

describe('CalDAV component sets', () => {
  function makeMultiAccountSession() {
    return {
      capabilities: {
        'urn:ietf:params:jmap:core': {},
        'urn:ietf:params:jmap:calendars': {},
      },
      accounts: {
        'acct-primary': { name: 'primary', isPersonal: true, accountCapabilities: { 'urn:ietf:params:jmap:calendars': {} } },
        'acct-shared-1': { name: 'team', isPersonal: false, accountCapabilities: { 'urn:ietf:params:jmap:calendars': {} } },
        'acct-shared-2': { name: 'family', isPersonal: false, accountCapabilities: { 'urn:ietf:params:jmap:calendars': {} } },
      },
      primaryAccounts: {
        'urn:ietf:params:jmap:mail': 'acct-primary',
        'urn:ietf:params:jmap:calendars': 'acct-primary',
      },
      apiUrl: 'https://mail.example.com/jmap/api',
      downloadUrl: 'https://mail.example.com/jmap/download/{accountId}/{blobId}/{name}',
      uploadUrl: 'https://mail.example.com/jmap/upload/{accountId}/',
      eventSourceUrl: '',
    };
  }

  function jsonResponse(body: unknown): Response {
    return new Response(JSON.stringify(body), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  describe('getAllCalendars CalDAV PROPFIND deduplication', () => {
    let fetchSpy: ReturnType<typeof vi.spyOn>;
    let fetchDavSpy: ReturnType<typeof vi.spyOn>;
    let client: JMAPClient;

    beforeEach(async () => {
      fetchSpy = vi.spyOn(globalThis, 'fetch');
      fetchSpy.mockResolvedValueOnce(jsonResponse(makeMultiAccountSession()));

      client = new JMAPClient('https://mail.example.com', 'user@test.com', 'pass123');
      await client.connect();
      fetchSpy.mockReset();

      fetchSpy.mockImplementation(async (_url: RequestInfo | URL, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body ?? '{}'));
        const [method, args] = body.methodCalls?.[0] ?? [];
        if (method === 'Calendar/get') {
          return jsonResponse({
            methodResponses: [
              ['Calendar/get', {
                list: [
                  { id: `cal-${args.accountId}`, name: `Calendar ${args.accountId}` }
                ]
              }, '0']
            ]
          });
        }
        return jsonResponse({ methodResponses: [] });
      });

      fetchDavSpy = vi.spyOn(webdav, 'fetchCalendarCollectionComponents').mockResolvedValue({
        'cal-acct-primary': ['VEVENT'],
        'cal-acct-shared-1': ['VTODO'],
        'cal-acct-shared-2': ['VEVENT', 'VTODO'],
      });
    });

    it('queries CalDAV components only once during getAllCalendars across all accounts', async () => {
      const calendars = await client.getAllCalendars();
      expect(calendars.length).toBe(3);
      // With 3 accounts, it must NOT call fetchCalendarCollectionComponents 3 times!
      expect(fetchDavSpy).toHaveBeenCalledTimes(1);
    });

    it("doesn't match a shared account's calendar against the login's own collections", async () => {
      // The PROPFIND lists the login's own calendar home; a collection there
      // whose path happens to equal a shared calendar's id says nothing about it.
      const calendars = await client.getAllCalendars();
      const shared = calendars.find((c) => (c.originalId ?? c.id) === 'cal-acct-shared-1');
      expect(shared).toBeDefined();
      expect(shared?.isTasksOnly).not.toBe(true);
    });

    it('keeps scanning a calendar that advertises both VEVENT and VTODO to check its content', async () => {
      // When a collection has both components (e.g. Stalwart default), it must
      // still be scanned rather than discarded from detection.
      const querySpy = vi.fn();
      const fetchSpy = vi.spyOn(globalThis, 'fetch');
      fetchSpy.mockImplementation(async (_url: RequestInfo | URL, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body ?? '{}'));
        const [method, args, callId] = body.methodCalls?.[0] ?? [];
        if (method === 'Calendar/get') {
          return jsonResponse({
            methodResponses: [
              ['Calendar/get', { list: [{ id: 'cal-dual', name: 'Dual' }] }, callId]
            ]
          });
        }
        if (method === 'CalendarEvent/query') {
          querySpy(args.filter?.inCalendar);
          return jsonResponse({
            methodResponses: [
              ['CalendarEvent/query', { ids: ['task-1'] }, callId]
            ]
          });
        }
        if (method === 'CalendarEvent/get') {
          return jsonResponse({
            methodResponses: [
              ['CalendarEvent/get', {
                list: [
                  { id: 'task-1', '@type': 'Task', due: '2026-10-10' }
                ]
              }, callId]
            ]
          });
        }
        return jsonResponse({ methodResponses: [] });
      });

      vi.spyOn(webdav, 'fetchCalendarCollectionComponents').mockResolvedValue({
        'cal-dual': ['VEVENT', 'VTODO'],
      });

      const calendars = await client.getAllCalendars();
      expect(querySpy).toHaveBeenCalledWith('cal-dual');
      const dual = calendars.find((c) => c.id === 'cal-dual');
      expect(dual?.isTasksOnly).toBe(true);
      // Only tasks so far, but it takes events.
      expect(dual?.refusesEvents).toBeUndefined();
    });
  });

  // A CalDAV collection's path is not the JMAP calendar id on Stalwart (a
  // phone's UUID, or mkCalendarCollection's random name), so an empty task list
  // was found by neither path nor content. The PROPFIND reads
  // the login's own calendar home: only its calendars are matched by name.
  describe('getAllCalendars finds task-only collections by display name', () => {
    let client: JMAPClient;

    beforeEach(async () => {
      const fetchSpy = vi.spyOn(globalThis, 'fetch');
      fetchSpy.mockResolvedValueOnce(jsonResponse(makeMultiAccountSession()));
      client = new JMAPClient('https://mail.example.com', 'user@test.com', 'pass123');
      await client.connect();
      fetchSpy.mockReset();
      fetchSpy.mockImplementation(async (_url: RequestInfo | URL, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body ?? '{}'));
        const [method, args] = body.methodCalls?.[0] ?? [];
        if (method === 'Calendar/get') {
          return jsonResponse({ methodResponses: [['Calendar/get', { list: [{ id: `cal-${args.accountId}`, name: 'Errands' }] }, '0']] });
        }
        return jsonResponse({ methodResponses: [] });
      });
      vi.spyOn(webdav, 'fetchCalendarCollectionComponents').mockResolvedValue(
        webdav.parseCalendarCollectionComponents(`<?xml version="1.0"?>
<D:multistatus xmlns:D="DAV:" xmlns:A="urn:ietf:params:xml:ns:caldav">
<D:response><D:href>/dav/cal/user%40test.com/4f0c2a9e-uuid/</D:href><D:propstat><D:prop>
<D:displayname>Errands</D:displayname><D:resourcetype><D:collection/><A:calendar/></D:resourcetype>
<A:supported-calendar-component-set><A:comp name="VTODO"/></A:supported-calendar-component-set>
</D:prop></D:propstat></D:response></D:multistatus>`),
      );
    });

    it("classifies the login's own empty list as task-only, and no other account's list of the same name", async () => {
      const calendars = await client.getAllCalendars();
      const byId = Object.fromEntries(calendars.map((c) => [c.originalId ?? c.id, c]));
      expect(byId['cal-acct-primary']).toMatchObject({ isTasksOnly: true, refusesEvents: true });
      expect(byId['cal-acct-shared-1']?.isTasksOnly).not.toBe(true);
    });
  });
});
