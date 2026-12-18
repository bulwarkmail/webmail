import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { JMAPClient } from '../jmap/client';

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

  function makeSession() {
    return {
      capabilities: { 'urn:ietf:params:jmap:core': {}, 'urn:ietf:params:jmap:calendars': {} },
      accounts: {
        'acct-1': { name: 'test', isPersonal: true, accountCapabilities: { 'urn:ietf:params:jmap:calendars': {} } },
        // Shared accounts are probed on suspicion because they are non-personal.
        'team': { name: 'Team', isPersonal: false, accountCapabilities: {} },
        'ev': { name: 'No access', isPersonal: false, accountCapabilities: {} },
      },
      primaryAccounts: { 'urn:ietf:params:jmap:mail': 'acct-1', 'urn:ietf:params:jmap:calendars': 'acct-1' },
      apiUrl: 'https://mail.example.com/jmap/api',
      downloadUrl: 'https://mail.example.com/jmap/download/{accountId}/{blobId}/{name}',
      uploadUrl: 'https://mail.example.com/jmap/upload/{accountId}/',
      eventSourceUrl: '',
    };
  }

  function jsonResponse(body: unknown): Response {
    return new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
  }

  type Answer = 'ok' | 'serverFail' | 'network';

  describe('getAllCalendarsWithFailures', () => {
    let fetchSpy: ReturnType<typeof vi.spyOn>;
    let consoleErrorSpy: ReturnType<typeof vi.spyOn>;
    let client: JMAPClient;
    let answers: Record<string, Answer>;

    beforeEach(async () => {
      fetchSpy = vi.spyOn(globalThis, 'fetch');
      fetchSpy.mockResolvedValueOnce(jsonResponse(makeSession()));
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

    it('lists every account and reports nothing failed when all load', async () => {
      const { calendars, failedAccountIds } = await client.getAllCalendarsWithFailures();

      expect(calendars.map((c) => c.id)).toEqual(['b', 'team:b']);
      expect(failedAccountIds).toEqual([]);
    });

    it('throws when the primary account answers with a method error', async () => {
      answers['acct-1'] = 'serverFail';

      await expect(client.getAllCalendarsWithFailures()).rejects.toThrow('Try again');
    });

    it('throws when the primary account cannot be reached', async () => {
      answers['acct-1'] = 'network';

      await expect(client.getAllCalendarsWithFailures()).rejects.toThrow();
    });

    it('names a shared account that failed instead of silently leaving it out', async () => {
      answers.team = 'serverFail';

      const { calendars, failedAccountIds } = await client.getAllCalendarsWithFailures();

      expect(calendars.map((c) => c.id)).toEqual(['b']);
      expect(failedAccountIds).toEqual(['team']);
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

  function makeSession() {
    return {
      capabilities: { 'urn:ietf:params:jmap:core': {}, 'urn:ietf:params:jmap:calendars': {} },
      accounts: {
        'acct-1': { name: 'test', isPersonal: true, accountCapabilities: {} },
        // Shared account without calendar access: probed because it is
        // non-personal, rejected by the server.
        'ev': { name: 'shared', isPersonal: false, accountCapabilities: {} },
      },
      primaryAccounts: { 'urn:ietf:params:jmap:mail': 'acct-1' },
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
      fetchSpy.mockResolvedValueOnce(jsonResponse(makeSession()));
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
      fetchSpy.mockResolvedValueOnce(jsonResponse(makeSession()));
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
