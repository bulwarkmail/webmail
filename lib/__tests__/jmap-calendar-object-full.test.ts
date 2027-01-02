import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { JMAPClient } from '../jmap/client';
import { jsonResponse } from './helpers/jmap-server';
import { stalwartCalendarSession } from './helpers/stalwart-calendar';

// A move to another account deletes the original once the copy equals what
// getCalendarObjectFull read. A part that couldn't be read has to throw, or
// both sides lack it and look the same.

const event = { id: 'e1', '@type': 'Event', uid: 'u1', title: 'Standup', calendarIds: { b: true } };
const overrides = { '2027-01-12T09:00:00': { title: 'Moved standup' } };
const whole = { ...event, iCalendar: { name: 'vevent' }, recurrenceOverrides: overrides };

type Call = [string, { properties?: string[] }, string];
type Answer = Record<string, unknown> | { error: string } | null;

describe.each([['two calls in one request', 16], ['one call per request', 1]])('getCalendarObjectFull with %s', (_name, maxCallsInRequest) => {
  let fetchSpy: ReturnType<typeof vi.spyOn>;
  let client: JMAPClient;

  beforeEach(async () => {
    fetchSpy = vi.spyOn(globalThis, 'fetch');
    fetchSpy.mockResolvedValueOnce(jsonResponse(stalwartCalendarSession('1.0', { maxCallsInRequest })));
    client = new JMAPClient('https://mail.example.com', 'user@test.com', 'pass123');
    await client.connect();
    fetchSpy.mockReset();
  });

  afterEach(() => {
    client.disconnect();
    fetchSpy.mockRestore();
  });

  /** Answers each read by the properties it names; null leaves the call without an answer. */
  function serve(answer: (properties: string[] | undefined) => Answer) {
    fetchSpy.mockImplementation(async (_url: unknown, init?: RequestInit) => {
      const { methodCalls } = JSON.parse(String(init?.body)) as { methodCalls: Call[] };
      return jsonResponse({
        methodResponses: methodCalls.flatMap(([method, args, id]): unknown[][] => {
          const found = answer(args.properties);
          if (!found) return [];
          return 'error' in found
            ? [['error', { type: found.error }, id]]
            : [[method, { state: 's1', list: [found], notFound: [] }, id]];
        }),
      });
    });
  }

  it('reads the changed occurrences and the iCalendar part along', async () => {
    serve((properties) => (properties ? whole : event));
    await expect(client.getCalendarObjectFull('e1')).resolves.toEqual({ object: whole, state: 's1' });
  });

  it('reads the changed occurrences alone where the server refuses iCalendar', async () => {
    serve((properties) => {
      if (properties?.includes('iCalendar')) return { error: 'invalidArguments' };
      return properties ? { id: 'e1', recurrenceOverrides: overrides } : event;
    });
    await expect(client.getCalendarObjectFull('e1')).resolves.toEqual({ object: { ...event, recurrenceOverrides: overrides }, state: 's1' });
  });

  it.each([
    ['fails', { error: 'serverFail' }],
    ['gets no answer', null],
  ])('throws when the read of the changed occurrences %s', async (_what, answer) => {
    serve((properties) => (properties ? answer : event));
    await expect(client.getCalendarObjectFull('e1')).rejects.toThrow('CalendarEvent/get failed');
  });

  it('throws when the read without iCalendar fails too', async () => {
    serve((properties) => {
      if (properties?.includes('iCalendar')) return { error: 'invalidArguments' };
      return properties ? { error: 'serverFail' } : event;
    });
    await expect(client.getCalendarObjectFull('e1')).rejects.toThrow('serverFail');
  });
});
