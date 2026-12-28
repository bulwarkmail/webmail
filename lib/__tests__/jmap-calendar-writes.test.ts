import { describe, it, expect, vi, afterEach } from 'vitest';
import { JMAPClient } from '../jmap/client';
import { SchedulingDeniedError } from '../jmap/scheduling-error';
import { jmapErrorProperties, jmapErrorType } from '../jmap/core/errors';
import { participantLimitOf } from '../calendar-participants';
import { stalwartCalendarSession } from './helpers/stalwart-calendar';
import type { Calendar } from '../jmap/types';

// Calendar writes the server refuses or filters: scheduling, participants, alerts.

// Every block sets up its own stubs; none outlives its test.
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('scheduling', () => {
  type Call = [string, Record<string, unknown>, string];

  function clientAnswering(setError: Record<string, unknown>) {
    const client = new JMAPClient('https://jmap.example.com', 'user@example.com', 'pass');
    Object.assign(client, { accountId: 'me' });
    vi.spyOn(client as unknown as { getCalendarsAccountId: () => string }, 'getCalendarsAccountId').mockReturnValue('me');
    vi.spyOn(client as unknown as { request: (c: Call[]) => Promise<unknown> }, 'request')
      .mockImplementation(async (calls: Call[]) => {
        const [method, args, id] = calls[0];
        if (method === 'CalendarEvent/get') return { methodResponses: [['CalendarEvent/get', { list: [] }, id]] };
        if (args.create) {
          return { methodResponses: [['CalendarEvent/set', { notCreated: { 'new-event': setError } }, id]] };
        }
        return { methodResponses: [['CalendarEvent/set', { notUpdated: { e1: setError } }, id]] };
      });
    return client;
  }

  // Stalwart 0.16.21+ fails the whole CalendarEvent/set with `forbidden` when
  // the account may not send iTIP messages; the UI can then save without them.
  const clientRefusing = (type: string) => clientAnswering({ type, description: 'Scheduling is not allowed for this account' });

  describe('calendar scheduling refusals', () => {
    it('reports a refused invitation as SchedulingDeniedError', async () => {
      const client = clientRefusing('forbidden');
      await expect(client.createCalendarEvent({ title: 'Meet' }, true)).rejects.toBeInstanceOf(SchedulingDeniedError);
      await expect(client.updateCalendarEvent('e1', { title: 'Meet' }, true)).rejects.toThrow(SchedulingDeniedError);
    });

    it('keeps other failures as plain errors', async () => {
      await expect(clientRefusing('forbidden').createCalendarEvent({ title: 'Meet' }, false))
        .rejects.not.toBeInstanceOf(SchedulingDeniedError);
      await expect(clientRefusing('invalidProperties').createCalendarEvent({ title: 'Meet' }, true))
        .rejects.not.toBeInstanceOf(SchedulingDeniedError);
    });
  });

  // 1.0 copies sentBy into SENT-BY, which needs the mailto:, and 1.4 refuses it
  // with one (measured on 1.0.3, 1.3.2 and 1.4.0 on 2026-12-28).
  describe('a delegate in sentBy', () => {
    const REFUSAL = { type: 'invalidProperties', description: 'The email and sentBy properties must be valid email addresses.', properties: ['participants'] };
    const boss = { calendarAddress: 'mailto:boss@example.com', sentBy: 'mailto:me@example.com' };

    function serverTaking(form: RegExp) {
      const client = new JMAPClient('https://jmap.example.com', 'user@example.com', 'pass');
      vi.spyOn(client, 'getCalendarsAccountId').mockReturnValue('me');
      const sent: string[] = [];
      vi.spyOn(client as unknown as { request: (c: Call[]) => Promise<unknown> }, 'request').mockImplementation(async ([[method, args, id]]) => {
        if (method !== 'CalendarEvent/set') return { methodResponses: [[method, { list: [] }, id]] };
        const sentBy = /sentBy":"([^"]*)"/.exec(JSON.stringify(args))![1];
        sent.push(sentBy);
        const [key] = Object.keys((args.create ?? args.update) as object);
        const taken = form.test(sentBy);
        const result = args.create
          ? (taken ? { created: { [key]: { id: 'e1' } } } : { notCreated: { [key]: REFUSAL } })
          : (taken ? { updated: { [key]: null } } : { notUpdated: { [key]: REFUSAL } });
        return { methodResponses: [[method, result, id]] };
      });
      return { client, sent };
    }

    it('goes out bare once the server refuses the mailto: form', async () => {
      const { client, sent } = serverTaking(/^me@/);
      expect((await client.createCalendarEvent({ participants: { boss } } as never, true)).id).toBe('e1');
      await client.updateCalendarEvent('e1', { 'participants/boss/sentBy': boss.sentBy } as never, true);
      expect(sent).toEqual(['mailto:me@example.com', 'me@example.com', 'mailto:me@example.com', 'me@example.com']);
    });

    it('goes out once, with mailto:, to a server that takes it', async () => {
      const { client, sent } = serverTaking(/^mailto:/);
      await client.updateCalendarEvent('e1', { 'participants/boss/sentBy': boss.sentBy } as never, true);
      expect(sent).toEqual(['mailto:me@example.com']);
    });
  });

  // Stalwart 1.0 enforces maxParticipantsPerEvent (default 20) on every JMAP
  // create and update, an answer to an invitation included:
  //   invalidProperties on `participants`, "An event cannot have more than 20
  //   participants." (jmap/src/calendar_event/set.rs, assert_participants_limit)
  // 0.16 advertises the same capability value and accepts any number.
  describe('the participant limit', () => {
    const refusal = {
      type: 'invalidProperties',
      properties: ['participants'],
      description: 'An event cannot have more than 20 participants.',
    };

    it('reports the limit of a refused create and answer on Stalwart 1.0', async () => {
      const client = clientAnswering(refusal);

      const created = await client.createCalendarEvent({ title: 'All hands' }, true).then(() => null, (e: unknown) => e);
      expect(jmapErrorType(created)).toBe('invalidProperties');
      expect(jmapErrorProperties(created)).toEqual(['participants']);
      expect(participantLimitOf(created)).toBe(20);

      const answered = await client.updateCalendarEvent('e1', { 'participants/p1/participationStatus': 'accepted' } as never, true)
        .then(() => null, (e: unknown) => e);
      expect(participantLimitOf(answered)).toBe(20);
    });

    it('reads the limit from the calendars capability on both versions', () => {
      for (const version of ['0.16', '1.0'] as const) {
        const client = new JMAPClient('https://jmap.example.com', 'user@example.com', 'pass');
        const session = stalwartCalendarSession(version, {
          accounts: { shared: { name: 'Team', isPersonal: false, accountCapabilities: {} } },
        });
        Object.assign(client, { session, accounts: session.accounts, accountId: 'acct-1' });
        expect(client.getMaxParticipantsPerEvent()).toBe(20);
        // A shared account that names no limit falls back to the user's own.
        expect(client.getMaxParticipantsPerEvent('shared')).toBe(20);
      }
      const bare = new JMAPClient('https://jmap.example.com', 'user@example.com', 'pass');
      Object.assign(bare, { session: { accounts: {}, primaryAccounts: {} }, accountId: 'me' });
      expect(bare.getMaxParticipantsPerEvent()).toBeNull();
    });
  });
});

describe('default alerts', () => {
  type Call = [string, Record<string, unknown>, string];

  // #1209: calendar default alerts are edited through updateCalendar, which
  // drops every key Stalwart's Calendar/set would reject.
  function capturingClient() {
    const client = new JMAPClient('https://jmap.example.com', 'user@example.com', 'pass');
    vi.spyOn(client as unknown as { getCalendarsAccountId: () => string }, 'getCalendarsAccountId').mockReturnValue('me');
    const calls: Call[] = [];
    vi.spyOn(client as unknown as { request: (c: Call[]) => Promise<unknown> }, 'request')
      .mockImplementation(async (sent: Call[]) => {
        calls.push(sent[0]);
        return { methodResponses: [['Calendar/set', { updated: { cal1: null } }, '0']] };
      });
    return { client, calls };
  }

  describe('updateCalendar default alerts', () => {
    it('sends both default alert maps, including email alerts', async () => {
      const { client, calls } = capturingClient();
      const withTime = {
        a: { '@type': 'Alert', trigger: { '@type': 'OffsetTrigger', offset: '-PT15M', relativeTo: 'start' }, action: 'email', acknowledged: null, relatedTo: null },
      } as Calendar['defaultAlertsWithTime'];
      await client.updateCalendar('cal1', {
        defaultAlertsWithTime: withTime,
        defaultAlertsWithoutTime: null,
        myRights: {} as Calendar['myRights'],
      });
      const update = (calls[0][1].update as Record<string, Record<string, unknown>>).cal1;
      expect(update).toEqual({ defaultAlertsWithTime: withTime, defaultAlertsWithoutTime: null });
    });
  });
});
