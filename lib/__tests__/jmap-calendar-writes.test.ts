import { describe, it, expect, vi, afterEach } from 'vitest';
import { JMAPClient } from '../jmap/client';
import { SchedulingDeniedError } from '../jmap/scheduling-error';
import { jmapErrorProperties, jmapErrorType } from '../jmap/core/errors';
import { participantLimitOf } from '../calendar-participants';
import { stalwartCalendarSession } from './helpers/stalwart-calendar';
import { onNotTold, type TellingReason } from '../jmap/not-told';
import { INVITATION_UPDATES_CAPABILITY } from '../jmap/core/protocol';
import type { Calendar, CalendarEvent } from '../jmap/types';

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

  // A server that sends the invitations itself, or a Legacy Proxy from before it
  // said who wasn't told, lists no such capability; a newer one does.
  describe('who hears of a change', () => {
    type Answer = Record<string, unknown>;
    function clientOf(capabilities: string[], answer: Answer) {
      const client = new JMAPClient('https://jmap.example.com', 'user@example.com', 'pass');
      Object.assign(client, { accountId: 'me', capabilities: Object.fromEntries(['urn:ietf:params:jmap:calendars', ...capabilities].map((c) => [c, {}])) });
      vi.spyOn(client as unknown as { getCalendarsAccountId: () => string }, 'getCalendarsAccountId').mockReturnValue('me');
      const sent: { call: Call; using: string[] }[] = [];
      vi.spyOn(client as unknown as { request: (c: Call[], using: string[]) => Promise<unknown> }, 'request')
        .mockImplementation(async (calls, using) => {
          const [method, , id] = calls[0];
          sent.push({ call: calls[0], using });
          return { methodResponses: [[method, method === 'CalendarEvent/get' ? { list: [] } : answer, id]] };
        });
      return { client, sent };
    }
    const lists = [INVITATION_UPDATES_CAPABILITY];
    const heard = () => {
      const reasons: TellingReason[] = [];
      return { reasons, stop: onNotTold((list) => reasons.push(...list)) };
    };
    const over = { code: 'over', description: 'the meeting is over' };
    const noAddress = { code: 'noAddress', emails: ['Ben'], description: 'no address' };
    const notInvited = { code: 'notInvited', emails: ['cara@example.org'], description: 'not invited' };

    it('says who was not told of a created, changed or deleted meeting', async () => {
      const { reasons, stop } = heard();
      await clientOf(lists, { created: { 'new-event': { id: 'n1' } }, notTold: { 'new-event': [over] } }).client.createCalendarEvent({ title: 'Meet' }, true);
      await clientOf(lists, { updated: { e1: null }, notTold: { e1: [noAddress, notInvited] } }).client.updateCalendarEvent('e1', { title: 'Meet' }, true);
      await clientOf(lists, { destroyed: ['e1'], notTold: { e1: [notInvited] } }).client.deleteCalendarEvent('e1', true);
      // Without a word from the server nothing is said, neither that somebody missed it.
      await clientOf([], { destroyed: ['e1'] }).client.deleteCalendarEvent('e1', true);
      stop();
      expect(reasons).toEqual([over, noAddress, notInvited, notInvited]);
    });

    it('says who was not told of an imported meeting', async () => {
      const { reasons, stop } = heard();
      await clientOf(lists, { created: { 'new-0': { id: 'n1' }, 'new-1': { id: 'n2' } }, notTold: { 'new-1': [over] } }).client
        .batchCreateCalendarEvents([{ title: 'One' }, { title: 'Two' }], undefined, true);
      stop();
      expect(reasons).toEqual([over]);
    });

    it('sends what a guest wrote with their answer only to a server that keeps it from the other guests', async () => {
      const guest = { '@type': 'Participant', email: 'ben@example.org', participationStatus: 'accepted', participationComment: 'only for you' };
      const event = { title: 'Meet', participants: { g: guest }, recurrenceOverrides: { '2027-01-13T10:00:00': { participants: { g: guest }, 'participants/g/participationComment': 'only for you' } } } as unknown as Partial<CalendarEvent>;
      for (const [capabilities, kept] of [[lists, true], [[], false]] as const) {
        const { client, sent } = clientOf([...capabilities], { created: { 'new-event': { id: 'n1' }, 'new-0': { id: 'n2' } }, updated: { e1: null } });
        await client.createCalendarEvent(event, true);
        await client.updateCalendarEvent('e1', { ...event, 'participants/g/participationComment': 'only for you' } as Partial<CalendarEvent>, true);
        await client.batchCreateCalendarEvents([event]);
        const writes = sent.map(({ call: [name, args] }) => [name, JSON.stringify(args)]).filter(([name]) => name === 'CalendarEvent/set');
        expect(writes).toHaveLength(3);
        expect(writes.map(([, args]) => args.includes('only for you'))).toEqual([kept, kept, kept]);
        expect(writes.every(([, args]) => args.includes('accepted'))).toBe(true);
      }
    });

    it('names the capability in a write exactly when the server lists it', async () => {
      const { client, sent } = clientOf(lists, { destroyed: ['e1'] });
      await client.deleteCalendarEvent('e1', true);
      expect(sent[0].using).toContain(INVITATION_UPDATES_CAPABILITY);
      const today = clientOf([], { destroyed: ['e1'] });
      await today.client.deleteCalendarEvent('e1', true);
      expect(today.sent[0].using).not.toContain(INVITATION_UPDATES_CAPABILITY);
    });

    it('reports a delete nobody could be told of as such where it can be made without telling', async () => {
      const refusal = { notDestroyed: { e1: { type: 'forbidden', description: "the mail server can't be reached", reason: { code: 'unreachable' } } } };
      await expect(clientOf(lists, refusal).client.deleteCalendarEvent('e1', true))
        .rejects.toMatchObject({ name: 'SchedulingDeniedError', reason: "the mail server can't be reached", offerWithout: true, details: { code: 'unreachable', description: "the mail server can't be reached" } });
      await expect(clientOf(lists, refusal).client.deleteCalendarEvent('e1', false)).rejects.not.toBeInstanceOf(SchedulingDeniedError);
      await expect(clientOf([], refusal).client.deleteCalendarEvent('e1', true)).rejects.not.toBeInstanceOf(SchedulingDeniedError);
    });

    it('says that the message is out when only the saving failed, whatever the refusal is called, and offers nothing', async () => {
      const refusal = { e1: { type: 'serverFail', description: 'the message is out', reason: { code: 'notSaved', told: ['ben@example.org'] } } };
      const { client } = clientOf(lists, { notCreated: { 'new-event': refusal.e1 }, notUpdated: refusal, notDestroyed: refusal });
      const said = { name: 'SchedulingDeniedError', offerWithout: false, details: { code: 'notSaved', told: ['ben@example.org'] } };
      await expect(client.createCalendarEvent({ title: 'Meet' }, true)).rejects.toMatchObject(said);
      await expect(client.updateCalendarEvent('e1', { title: 'Meet' }, true)).rejects.toMatchObject(said);
      await expect(client.deleteCalendarEvent('e1', true)).rejects.toMatchObject(said);
    });

    it('asks to take a newer version over only where the server lists it', async () => {
      const { client, sent } = clientOf(lists, { outcome: 'newer' });
      await expect(client.takeOverInvitation('P1', { onlyCheck: true })).resolves.toBe('newer');
      expect(sent[0].call.slice(0, 2)).toEqual(['CalendarEvent/takeOver', { accountId: 'me', blobId: 'P1', onlyCheck: true }]);
      const today = clientOf([], {});
      await expect(today.client.takeOverInvitation('P1')).resolves.toBeNull();
      expect(today.sent).toEqual([]);
    });
  });

  it('hands on what the server says of a guest\'s answer, and asks only where it is listed', async () => {
    const client = new JMAPClient('https://jmap.example.com', 'user@example.com', 'pass');
    vi.spyOn(client as unknown as { getCalendarsAccountId: () => string }, 'getCalendarsAccountId').mockReturnValue('me');
    const answers = [{ recurrenceId: null, status: 'accepted', oldStatus: 'needs-action', comment: null, outcome: 'newer' }];
    const request = vi.spyOn(client as unknown as { request: (c: Call[], using: string[]) => Promise<unknown> }, 'request')
      .mockImplementation(async ([[method, , id]]) => ({ methodResponses: [[method, { accountId: 'me', outcome: 'newer', ids: ['e1'], guest: { email: 'ben@example.org', name: 'Ben' }, answers }, id]] }));
    await expect(client.takeOverGuestAnswer('P1')).resolves.toBeNull();
    expect(request).not.toHaveBeenCalled();
    Object.assign(client, { capabilities: { 'urn:ietf:params:jmap:calendars': {}, [INVITATION_UPDATES_CAPABILITY]: {} } });
    await expect(client.takeOverGuestAnswer('P1', { onlyCheck: true })).resolves.toEqual({ outcome: 'newer', guest: { email: 'ben@example.org', name: 'Ben' }, answers });
    expect(request.mock.calls[0][0][0].slice(0, 2)).toEqual(['CalendarEvent/takeOver', { accountId: 'me', blobId: 'P1', onlyCheck: true }]);
    // With its type, by which a deleted mail is told from a failure.
    request.mockImplementation(async ([[, , id]]) => ({ methodResponses: [['error', { type: 'blobNotFound', description: 'this mail is no longer there' }, id]] }));
    await expect(client.takeOverGuestAnswer('P1')).rejects.toMatchObject({ jmapType: 'blobNotFound' });
  });

  describe('a mail whose file is something else than the mail says', () => {
    const asked = (result: Record<string, unknown>) => {
      const client = new JMAPClient('https://jmap.example.com', 'user@example.com', 'pass');
      Object.assign(client, { capabilities: { 'urn:ietf:params:jmap:calendars': {}, [INVITATION_UPDATES_CAPABILITY]: {} } });
      vi.spyOn(client as unknown as { getCalendarsAccountId: () => string }, 'getCalendarsAccountId').mockReturnValue('me');
      const calls: unknown[] = [];
      vi.spyOn(client as unknown as { request: (c: Call[], using: string[]) => Promise<unknown> }, 'request').mockImplementation(async ([[method, args, id]]) => {
        calls.push((args as { onlyCheck?: boolean }).onlyCheck ? 'check' : 'write');
        return { methodResponses: [[method, { accountId: 'me', ids: ['e1'], ...result }, id]] };
      });
      return { client, calls };
    };
    const answers = [{ recurrenceId: null, status: 'accepted', oldStatus: null, comment: null, outcome: 'newer' }];

    it('puts no guest\'s answer in place of the organizer\'s version', async () => {
      const { client, calls } = asked({ outcome: 'newer', guest: null, answers });
      await expect(client.takeOverInvitation('P1', { onlyCheck: true })).resolves.toBe('notAnUpdate');
      await expect(client.takeOverInvitation('P1')).resolves.toBe('notAnUpdate');
      expect(calls).toEqual(['check', 'check']);
    });

    it('puts no organizer\'s version in place of a guest\'s answer', async () => {
      const { client, calls } = asked({ outcome: 'newer' });
      await expect(client.takeOverGuestAnswer('P1', { onlyCheck: true })).resolves.toBeNull();
      await expect(client.takeOverGuestAnswer('P1')).resolves.toBeNull();
      expect(calls).toEqual(['check', 'check']);
    });

    it('is written once checked when it is what the mail says', async () => {
      const update = asked({ outcome: 'newer' });
      await update.client.takeOverInvitation('P1', { addDays: true });
      const reply = asked({ outcome: 'newer', guest: null, answers });
      await reply.client.takeOverGuestAnswer('P1');
      expect([update.calls, reply.calls]).toEqual([['check', 'write'], ['check', 'write']]);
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
