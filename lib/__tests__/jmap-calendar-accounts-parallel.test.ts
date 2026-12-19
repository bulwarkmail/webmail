import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { JMAPClient } from '../jmap/client';

// The calendar list and every range load went through the calendar accounts
// one after the other: with a few shared accounts the calendar sat on
// "Loading..." for a round trip (or three) per account each time it opened.
// They now go out a few at a time - half of maxConcurrentRequests, as the
// folder tree does - and the answers keep the accounts' order.

const ACCOUNTS = ['acct-1', 'a', 'b', 'c'];

function makeSession() {
  return {
    capabilities: {
      'urn:ietf:params:jmap:core': { maxConcurrentRequests: 4 },
      'urn:ietf:params:jmap:calendars': {},
    },
    accounts: {
      'acct-1': { name: 'me', isPersonal: true, accountCapabilities: { 'urn:ietf:params:jmap:calendars': {} } },
      // Shared accounts are probed on suspicion because they are non-personal.
      a: { name: 'Team A', isPersonal: false, accountCapabilities: {} },
      b: { name: 'Team B', isPersonal: false, accountCapabilities: {} },
      c: { name: 'Team C', isPersonal: false, accountCapabilities: {} },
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

/** A promise the test settles by hand, to hold one account's answer back. */
function deferred() {
  let release!: () => void;
  const promise = new Promise<void>((resolve) => { release = resolve; });
  return { promise, release };
}

const flush = async () => {
  for (let i = 0; i < 20; i++) await new Promise((resolve) => setTimeout(resolve, 0));
};

describe('calendar accounts load side by side', () => {
  let fetchSpy: ReturnType<typeof vi.spyOn>;
  let consoleErrorSpy: ReturnType<typeof vi.spyOn>;
  let client: JMAPClient;
  // The account whose first call is held back (method "Calendar/get" or "CalendarEvent/query").
  let held: Map<string, ReturnType<typeof deferred>>;
  let heldMethod: string;
  let started: string[];
  let inFlight: number;
  let maxInFlight: number;
  let failing: Record<string, string>;

  beforeEach(async () => {
    fetchSpy = vi.spyOn(globalThis, 'fetch');
    fetchSpy.mockResolvedValueOnce(jsonResponse(makeSession()));
    client = new JMAPClient('https://mail.example.com', 'user@test.com', 'pass123');
    await client.connect();
    // Calendar calls load on first use (lib/jmap/client.ts); preload them so
    // the concurrency checks below do not race the dynamic import.
    await import('../jmap/calendars');
    fetchSpy.mockReset();

    held = new Map(ACCOUNTS.map((id) => [id, deferred()]));
    heldMethod = 'Calendar/get';
    started = [];
    inFlight = 0;
    maxInFlight = 0;
    failing = {};
    fetchSpy.mockImplementation(async (_url: RequestInfo | URL, init?: RequestInit) => {
      const text = typeof init?.body === 'string' ? init.body : '';
      // The CalDAV component lookup of the own calendar home: not under test.
      if (!text.startsWith('{')) return new Response('', { status: 404 });
      const calls = JSON.parse(text).methodCalls as Array<[string, Record<string, unknown>, string]>;
      const [firstMethod, firstArgs] = calls[0];
      if (firstMethod === heldMethod) {
        const accountId = firstArgs.accountId as string;
        started.push(accountId);
        inFlight++;
        maxInFlight = Math.max(maxInFlight, inFlight);
        await held.get(accountId)!.promise;
        inFlight--;
      }
      return jsonResponse({ methodResponses: calls.map(([method, args, id]) => {
        const accountId = args.accountId as string;
        if (failing[accountId] === method) return ['error', { type: 'serverFail', description: `${accountId} is down` }, id];
        if (method === 'Calendar/get') return [method, { list: [{ id: 'cal', name: `${accountId} calendar` }] }, id];
        if (method === 'CalendarEvent/query') {
          // The task scan of a calendar (inCalendar) finds nothing; a range load finds one event.
          return [method, { ids: (args.filter as { inCalendar?: string } | undefined)?.inCalendar ? [] : [`${accountId}-e`] }, id];
        }
        if (method === 'CalendarEvent/get') {
          return [method, {
            list: ((args.ids as string[] | null) ?? []).map((eventId) => ({ id: eventId, '@type': 'Event', title: eventId, start: '2026-12-17T10:00:00', duration: 'PT1H', calendarIds: { cal: true } })),
            notFound: [],
          }, id];
        }
        return [method, {}, id];
      }) });
    });
    consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    client.disconnect();
    consoleErrorSpy.mockRestore();
    fetchSpy.mockRestore();
  });

  it('asks for the calendars of two accounts at once, then the next as one answers', async () => {
    const pending = client.getAllCalendarsWithFailures();
    await flush();

    // maxConcurrentRequests 4: two accounts at a time, in the session's order.
    expect(started).toEqual(['acct-1', 'a']);

    held.get('acct-1')!.release();
    await flush();
    expect(started).toEqual(['acct-1', 'a', 'b']);

    // Later accounts answer first.
    for (const id of ['b', 'c', 'a']) {
      held.get(id)!.release();
      await flush();
    }
    const { calendars, failedAccountIds } = await pending;

    expect(maxInFlight).toBe(2);
    // The order is the accounts', not the order the answers came in.
    expect(calendars.map((c) => c.id)).toEqual(['cal', 'a:cal', 'b:cal', 'c:cal']);
    expect(failedAccountIds).toEqual([]);
  });

  it('names failed shared accounts in the accounts\' order', async () => {
    failing = { c: 'Calendar/get', a: 'Calendar/get' };
    held.get('c')!.release();
    held.get('b')!.release();
    held.get('a')!.release();
    held.get('acct-1')!.release();

    const { calendars, failedAccountIds } = await client.getAllCalendarsWithFailures();

    expect(calendars.map((c) => c.id)).toEqual(['cal', 'b:cal']);
    expect(failedAccountIds).toEqual(['a', 'c']);
  });

  it('still fails the whole list when the own account fails, starts no further account, and settles once the account under way answered', async () => {
    failing = { 'acct-1': 'Calendar/get' };
    let settled = false;
    const pending = client.getAllCalendarsWithFailures().finally(() => { settled = true; });
    const outcome = expect(pending).rejects.toThrow('acct-1 is down');
    await flush();
    held.get('acct-1')!.release();
    await flush();

    // Nothing is sent for the call after the caller has its answer.
    expect(settled).toBe(false);
    expect(started).toEqual(['acct-1', 'a']);

    held.get('a')!.release();
    await outcome;
    await flush();
    expect(started).toEqual(['acct-1', 'a']);
  });

  it('loads a range from two accounts at once and keeps the accounts\' order', async () => {
    heldMethod = 'CalendarEvent/query';
    const pending = client.queryAllCalendarEvents({});
    await flush();

    expect(started).toEqual(['acct-1', 'a']);

    for (const id of ['c', 'b', 'a', 'acct-1']) {
      held.get(id)!.release();
      await flush();
    }
    const events = await pending;

    expect(maxInFlight).toBe(2);
    expect(events.map((e) => e.id)).toEqual(['acct-1-e', 'a:a-e', 'b:b-e', 'c:c-e']);
    expect(events.map((e) => e.accountId)).toEqual(ACCOUNTS);
  });

  it('leaves a failed shared account out of a range and still fails it for the own account', async () => {
    heldMethod = 'none';
    failing = { b: 'CalendarEvent/query' };

    const events = await client.queryAllCalendarEvents({});
    expect(events.map((e) => e.accountId)).toEqual(['acct-1', 'a', 'c']);

    failing = { 'acct-1': 'CalendarEvent/query' };
    await expect(client.queryAllCalendarEvents({})).rejects.toThrow();
  });

  it('stops a range load that was cancelled', async () => {
    heldMethod = 'none';
    const controller = new AbortController();
    controller.abort();

    await expect(client.queryAllCalendarEvents({}, undefined, undefined, { signal: controller.signal }))
      .rejects.toMatchObject({ name: 'AbortError' });
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});
