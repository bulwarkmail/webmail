import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { JMAPClient } from '../jmap/client';
import { useSettingsStore } from '@/stores/settings-store';
import { jsonResponse } from './helpers/jmap-server';
import { stalwartCalendarSession } from './helpers/stalwart-calendar';

// Reading every account's calendars: what counts as a failure, and what as a
// share without calendar access.

// Every block sets up its own stubs; none outlives its test.
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('failed accounts', () => {
  // The calendar store reconciles its persisted selection against the calendars
  // list. getAllCalendars() swallowed every failure into an empty (or partial)
  // list, which the store read as "these calendars are gone" and dropped from
  // the selection for good. getAllCalendarsWithFailures() lets it tell the two
  // apart.

  const session = stalwartCalendarSession('1.0', {
    accounts: {
      // Shared accounts are probed on suspicion because they are non-personal.
      'team': { name: 'Team', isPersonal: false, accountCapabilities: {} },
      'ev': { name: 'No access', isPersonal: false, accountCapabilities: {} },
    },
  });

  type Answer = 'ok' | 'serverFail' | 'network';

  describe('getAllCalendarsWithFailures', () => {
    let fetchSpy: ReturnType<typeof vi.spyOn>;
    let consoleErrorSpy: ReturnType<typeof vi.spyOn>;
    let client: JMAPClient;
    let answers: Record<string, Answer>;

    beforeEach(async () => {
      fetchSpy = vi.spyOn(globalThis, 'fetch');
      fetchSpy.mockResolvedValueOnce(jsonResponse(session));
      client = new JMAPClient('https://mail.example.com', 'user@test.com', 'pass123');
      await client.connect();
      fetchSpy.mockReset();

      answers = { 'acct-1': 'ok', team: 'ok' };
      fetchSpy.mockImplementation(async (_url: RequestInfo | URL, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body ?? '{}'));
        const [method, args] = body.methodCalls?.[0] ?? [];
        const accountId = args?.accountId as string;
        if (accountId === 'ev') {
          return jsonResponse({
            methodResponses: [['error', { type: 'accountNotFound', description: 'You do not have access to account ev' }, '0']],
          });
        }
        if (method === 'CalendarEvent/query') {
          return jsonResponse({ methodResponses: [['CalendarEvent/query', { ids: [] }, '0']] });
        }
        const answer = answers[accountId];
        if (answer === 'network') throw new TypeError('Failed to fetch');
        if (answer === 'serverFail') {
          return jsonResponse({ methodResponses: [['error', { type: 'serverFail', description: 'Try again' }, '0']] });
        }
        return jsonResponse({ methodResponses: [['Calendar/get', { list: [{ id: 'b', name: `${accountId} cal` }] }, '0']] });
      });
      consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    });

    afterEach(() => {
      client.disconnect();
      consoleErrorSpy.mockRestore();
      fetchSpy.mockRestore();
    });

    it('throws when the primary account cannot be reached', async () => {
      answers['acct-1'] = 'network';

      await expect(client.getAllCalendarsWithFailures()).rejects.toThrow();
    });

    it('keeps getAllCalendars lenient for callers that only display the list', async () => {
      answers['acct-1'] = 'serverFail';

      await expect(client.getAllCalendars()).resolves.toEqual([]);
    });
  });
});

describe('accounts without access', () => {
  // The calendar fan-out probes shared accounts on suspicion (Stalwart does not
  // always advertise calendar capability on group accounts), so a shared account
  // without any calendar access answers every probe with an access rejection.
  // That rejection must be remembered and the account skipped afterwards -
  // before, every calendar interaction re-probed it and logged a console error.

  const session = stalwartCalendarSession('1.0', {
    accounts: {
      // Shared account without calendar access: probed because it is
      // non-personal, rejected by the server.
      'ev': { name: 'shared', isPersonal: false, accountCapabilities: {} },
    },
  });

  // How a server turns away a calendar call to an account that only shared a
  // mail folder: Stalwart with accountNotSupportedByMethod (seen live), other
  // JMAP servers with forbidden.
  const DENIALS = {
    forbidden: { type: 'forbidden', description: 'You do not have access to account ev' },
    accountNotSupportedByMethod: { type: 'accountNotSupportedByMethod', description: 'The accountId given corresponds to a valid account, but the account does not support this method or data type.' },
  };

  describe('calendar fan-out to shared accounts without access', () => {
    let fetchSpy: ReturnType<typeof vi.spyOn>;
    let consoleErrorSpy: ReturnType<typeof vi.spyOn>;
    let client: JMAPClient;
    let denial: { type: string; description: string };

    beforeEach(async () => {
      denial = { type: 'accountNotFound', description: 'You do not have access to account ev' };
      fetchSpy = vi.spyOn(globalThis, 'fetch');
      fetchSpy.mockResolvedValueOnce(jsonResponse(session));
      client = new JMAPClient('https://mail.example.com', 'user@test.com', 'pass123');
      await client.connect();
      fetchSpy.mockReset();

      fetchSpy.mockImplementation(async (_url: RequestInfo | URL, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body ?? '{}'));
        const [method, args] = body.methodCalls?.[0] ?? [];
        if (args?.accountId === 'ev') {
          return jsonResponse({
            methodResponses: [
              ['error', denial, '0'],
            ],
          });
        }
        if (method === 'CalendarEvent/query') {
          return jsonResponse({ methodResponses: [['CalendarEvent/query', { ids: [] }, '0']] });
        }
        return jsonResponse({ methodResponses: [['Calendar/get', { list: [] }, '0']] });
      });
      consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    });

    it.each(Object.entries(DENIALS))('takes %s as no access', async (_version, answer) => {
      denial = answer;
      const { failedAccountIds } = await client.getAllCalendarsWithFailures();
      await client.queryAllCalendarEvents({});
      await client.queryAllCalendarEvents({});

      expect(failedAccountIds).toEqual([]);
      expect(callsForAccount('ev')).toHaveLength(2);
      expect(consoleErrorSpy).not.toHaveBeenCalled();
    });

    afterEach(() => {
      client.disconnect();
      consoleErrorSpy.mockRestore();
      fetchSpy.mockRestore();
    });

    function callsForAccount(accountId: string): unknown[][] {
      return fetchSpy.mock.calls.filter((call: unknown[]) => {
        const body = (call[1] as RequestInit | undefined)?.body;
        return typeof body === 'string' && body.includes(`"accountId":"${accountId}"`);
      });
    }

    it('probes a no-access shared account once, then skips it without console noise', async () => {
      await client.queryAllCalendarEvents({});
      await client.queryAllCalendarEvents({});

      expect(callsForAccount('ev')).toHaveLength(1);
      // The primary account keeps being queried normally.
      expect(callsForAccount('acct-1')).toHaveLength(2);
      // An expected rejection is not an error worth red console output.
      expect(consoleErrorSpy).not.toHaveBeenCalled();
    });

    it.each(Object.entries(DENIALS))('lists the own tasks past a share refused with %s, before any event query', async (_version, answer) => {
      denial = answer;
      fetchSpy.mockImplementation(async (_url: RequestInfo | URL, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body ?? '{}'));
        const [method, args] = body.methodCalls?.[0] ?? [];
        if (args?.accountId === 'ev') return jsonResponse({ methodResponses: [['error', denial, '0']] });
        if (method === 'CalendarEvent/query') return jsonResponse({ methodResponses: [[method, { ids: ['t1'] }, '0']] });
        return jsonResponse({ methodResponses: [['CalendarEvent/get', {
          list: [{ id: 't1', '@type': 'Task', title: 'Follow up', progress: 'needs-action', calendarIds: { c: true } }],
          notFound: [],
        }, '0']] });
      });

      const tasks = await client.getCalendarTasks();
      await client.getCalendarTasks();

      expect(tasks.map((t) => t.title)).toEqual(['Follow up']);
      expect(callsForAccount('ev')).toHaveLength(1);
      expect(consoleErrorSpy).not.toHaveBeenCalled();
    });

    it('queries only the accounts it is asked for (#1857)', async () => {
      await client.queryAllCalendarEvents({}, undefined, undefined, { accountIds: ['acct-1'] });

      expect(callsForAccount('acct-1')).toHaveLength(1);
      expect(callsForAccount('ev')).toHaveLength(0);
    });

    it('getAllCalendars skips an account already known to be inaccessible', async () => {
      await client.queryAllCalendarEvents({});
      fetchSpy.mockClear();

      await client.getAllCalendars();

      expect(callsForAccount('ev')).toHaveLength(0);
      expect(callsForAccount('acct-1')).toHaveLength(1);
    });
  });

  describe('calendar fan-out when an account fails', () => {
    let fetchSpy: ReturnType<typeof vi.spyOn>;
    let consoleErrorSpy: ReturnType<typeof vi.spyOn>;
    let client: JMAPClient;
    let failing: Record<string, { type: string; description: string }>;

    beforeEach(async () => {
      failing = {};
      fetchSpy = vi.spyOn(globalThis, 'fetch');
      fetchSpy.mockResolvedValueOnce(jsonResponse(session));
      client = new JMAPClient('https://mail.example.com', 'user@test.com', 'pass123');
      await client.connect();
      fetchSpy.mockReset();

      fetchSpy.mockImplementation(async (_url: RequestInfo | URL, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body ?? '{}'));
        const methodResponses = (body.methodCalls ?? []).map(([method, args, callId]: [string, Record<string, unknown>, string]) => {
          const failure = failing[args.accountId as string];
          if (failure) return ['error', failure, callId];
          if (method === 'CalendarEvent/query') return ['CalendarEvent/query', { ids: ['e1'] }, callId];
          return ['CalendarEvent/get', {
            list: [{ id: 'e1', '@type': 'Event', title: `Event of ${args.accountId}`, start: '2026-09-22T10:00:00', calendarIds: { c: true } }],
          }, callId];
        });
        return jsonResponse({ methodResponses });
      });
      consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    });

    afterEach(() => {
      client.disconnect();
      consoleErrorSpy.mockRestore();
      fetchSpy.mockRestore();
    });

    it('fails the whole query when the user’s own calendars fail', async () => {
      failing['acct-1'] = { type: 'invalidArguments', description: 'recurrenceOverrides cannot be requested together with utcStart or utcEnd' };

      await expect(client.queryAllCalendarEvents({})).rejects.toThrow(/recurrenceOverrides cannot be requested/);
    });

    it('does not take a refusal of the user’s own account for a share without access', async () => {
      failing['acct-1'] = { type: 'forbidden', description: 'You do not have access to this account' };
      await expect(client.queryAllCalendarEvents({})).rejects.toThrow(/do not have access/);

      // Not remembered as "no access": the next load asks again.
      delete failing['acct-1'];
      const events = await client.queryAllCalendarEvents({});
      expect(events.map((e) => e.title)).toEqual(['Event of acct-1', 'Event of ev']);
    });

    it('leaves out a shared account that fails for another reason and keeps the rest', async () => {
      failing.ev = { type: 'serverFail', description: 'Temporary failure' };

      const events = await client.queryAllCalendarEvents({});

      expect(events.map((e) => e.title)).toEqual(['Event of acct-1']);
      expect(consoleErrorSpy).toHaveBeenCalledTimes(1);
    });
  });
});

describe('servers with small maxCallsInRequest', () => {
  it.each([2, 1])('loads calendars, events with overrides, and event notifications within maxCallsInRequest=%i', async (maxCalls) => {
    const prevTz = useSettingsStore.getState().timeZone;
    useSettingsStore.setState({ timeZone: 'Europe/Berlin' });
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    fetchSpy.mockResolvedValueOnce(jsonResponse(stalwartCalendarSession('1.0', { maxCallsInRequest: maxCalls })));
    const client = new JMAPClient('https://mail.example.org', 'user@example.org', 'pass123');
    await client.connect();
    fetchSpy.mockReset();

    const batchSizes: number[] = [];
    fetchSpy.mockImplementation(async (_url: RequestInfo | URL, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? '{}'));
      const calls: Array<[string, Record<string, unknown>, string]> = body.methodCalls ?? [];
      batchSizes.push(calls.length);
      if (calls.length > maxCalls) {
        return new Response(
          JSON.stringify({ type: 'urn:ietf:params:jmap:error:limit', limit: 'maxCallsInRequest', status: 400 }),
          { status: 400, headers: { 'Content-Type': 'application/json' } },
        );
      }
      const methodResponses = calls.map(([method, args, callId]) => {
        if (method === 'Calendar/get') return ['Calendar/get', { list: [{ id: 'b', name: 'Personal' }] }, callId];
        if (method === 'CalendarEvent/set') return ['CalendarEvent/set', { notUpdated: { [Object.keys((args.update as object) ?? {})[0]]: { type: 'notFound' } } }, callId];
        if (method === 'CalendarEvent/query') return ['CalendarEvent/query', { ids: [] }, callId];
        if (method === 'CalendarEvent/get') {
          const props = (args.properties as string[] | undefined) ?? [];
          if ((args.ids as string[])?.length === 0) return ['CalendarEvent/get', { list: [] }, callId];
          if (props.includes('recurrenceOverrides')) return ['CalendarEvent/get', { list: [{ id: 'e1', recurrenceOverrides: { '2026-09-08T10:00:00': { title: 'Moved' } } }] }, callId];
          return ['CalendarEvent/get', { list: [{ id: 'e1', '@type': 'Event', title: 'Standup', start: '2026-09-08T10:00:00', calendarIds: { b: true } }] }, callId];
        }
        if (method === 'CalendarEventNotification/query') return ['CalendarEventNotification/query', { ids: ['n1'] }, callId];
        if (method === 'CalendarEventNotification/get') return ['CalendarEventNotification/get', { list: [{ id: 'n1', created: '2026-09-08T10:00:00Z', type: 'created', calendarEventId: 'e1' }] }, callId];
        return ['error', { type: 'unknownMethod' }, callId];
      });
      return jsonResponse({ methodResponses });
    });

    try {
      const { calendars } = await client.getAllCalendarsWithFailures();
      expect(calendars.map((c) => c.id)).toEqual(['b']);

      const event = await client.getCalendarEvent('e1');
      expect(event).toMatchObject({ id: 'e1', title: 'Standup', recurrenceOverrides: { '2026-09-08T10:00:00': { title: 'Moved' } } });

      const notifications = await client.getCalendarEventNotifications();
      expect(notifications.map((n) => n.id)).toEqual(['n1']);

      expect(Math.max(...batchSizes)).toBeLessThanOrEqual(maxCalls);
    } finally {
      client.disconnect();
      useSettingsStore.setState({ timeZone: prevTz });
    }
  });
});
