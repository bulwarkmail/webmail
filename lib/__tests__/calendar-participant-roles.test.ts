import { afterEach, describe, expect, it, vi } from 'vitest';
import { JMAPClient } from '@/lib/jmap/client';
import type { CalendarEvent } from '@/lib/jmap/types';
import { canUserRsvp, getEventEditability } from '@/lib/calendar-editability';
import { normalizeCalendarEventLike } from '@/lib/calendar-event-normalization';
import { eventToICS } from '@/lib/calendar-ics-export';
import { getInvitationMethod } from '@/lib/calendar-invitation';
import { formatEventSummary } from '@/lib/calendar-invitation-schedule';
import { participantsAskedAgain, getParticipantList, isOrganizer } from '@/lib/calendar-participants';
import { writeParticipantRoles } from '@/lib/calendar-participant-roles';
import { attendeeOf } from '@/lib/calendar-rsvp';
import { eventToView } from '@/lib/plugin-projection';
import { applyOverridePatch } from '@/lib/recurrence-instances';

/*
 * Stalwart 1.4 gives a participant one `role` and `isOwner`, where 1.3 and
 * older give `roles`. The answers below are what 1.3.2 and 1.4.0 returned for
 * the same iCalendar files on 2026-12-28.
 */

type Fields = Record<string, unknown>;
const person = (address: string, fields: Fields = {}) => ({ '@type': 'Participant', calendarAddress: `mailto:${address}`, ...fields });
const event = (participants: Record<string, Fields>, fields: Fields = {}) => ({
  '@type': 'Event', id: 'e1', uid: 'u1', title: 'Meeting', start: '2027-02-01T10:00:00', timeZone: 'Europe/Berlin', duration: 'PT1H',
  calendarIds: { cal1: true }, participants, ...fields,
}) as unknown as CalendarEvent;
const BOSS = { organizerCalendarAddress: 'mailto:boss@ext.test' };
const rolesOf = (e: Partial<CalendarEvent>) => Object.fromEntries(Object.entries(e.participants ?? {}).map(([id, p]) => [id, p.roles]));

const OLD = event({
  plain: person('plain@ext.test'), req: person('req@ext.test', { roles: { required: true } }), opt: person('opt@ext.test', { roles: { optional: true } }),
  chair: person('chair@ext.test', { roles: { chair: true } }), info: person('info@ext.test', { roles: { informational: true } }),
  boss: person('boss@ext.test', { roles: { required: true, owner: true }, participationStatus: 'accepted' }),
}, BOSS);
const NEW = event({
  plain: person('plain@ext.test'), req: person('req@ext.test', { role: 'required' }), opt: person('opt@ext.test', { role: 'optional' }),
  chair: person('chair@ext.test', { role: 'chair' }), info: person('info@ext.test', { role: 'informational' }),
  boss: person('boss@ext.test', { role: 'required', isOwner: true, participationStatus: 'accepted' }),
}, BOSS);

afterEach(() => vi.restoreAllMocks());

describe('reading participants of either form', () => {
  it('gives the same roles for both', () => {
    expect(rolesOf(normalizeCalendarEventLike(NEW))).toEqual(rolesOf(OLD));
    expect(normalizeCalendarEventLike(OLD).participants).toBe(OLD.participants);
  });

  it('gives plugins the same view for both', () => {
    expect(eventToView(normalizeCalendarEventLike(NEW)).participants).toEqual(eventToView(OLD).participants);
  });

  it('goes by role when roles still say something older', () => {
    // A CalDAV client changed ROLE of an attendee Bulwark had written.
    const read = normalizeCalendarEventLike(event({ a: person('a@ext.test', { role: 'required', roles: { attendee: true, optional: true } }) }, BOSS));
    expect(read.participants?.a.roles).toEqual({ attendee: true });
  });

  it('takes an event without an organizer address from its owner', () => {
    const read = normalizeCalendarEventLike(event({ me: person('me@example.org', { isOwner: true }), a: person('a@ext.test', { role: 'required' }) }));
    expect(isOrganizer(read, ['me@example.org'])).toBe(true);
    expect(getParticipantList(read).map((p) => p.isOrganizer)).toEqual([true, false]);
  });

  it('reads the change of one date in either form', () => {
    const series = normalizeCalendarEventLike(event({ a: person('a@ext.test', { role: 'optional' }), b: person('b@ext.test', { role: 'required' }) }, BOSS));
    const occurrence = applyOverridePatch(series, { 'participants/a/role': null, 'participants/b/role': 'optional' });
    expect(rolesOf(occurrence)).toEqual({ a: { required: true }, b: { optional: true } });
    expect(applyOverridePatch(series, { 'participants/gone/role': null }).participants).not.toHaveProperty('gone');
    const older = applyOverridePatch(OLD, { 'participants/opt/roles': null, 'participants/req/roles': { optional: true } });
    expect(older.participants?.opt.roles).toBeUndefined();
    expect(older.participants?.req.roles).toEqual({ optional: true });
  });
});

describe('writing participants', () => {
  it('sends both forms, in overrides too', () => {
    const attendee = person('a@ext.test', { roles: { attendee: true, optional: true } });
    const patch: Record<string, unknown> = {
      participants: { me: person('me@example.org', { roles: { owner: true } }), a: attendee, b: person('b@ext.test', { roles: { attendee: true } }) },
      recurrenceOverrides: { '2027-02-02T10:00:00': { participants: { a: attendee } } },
      'recurrenceOverrides/2027-02-03T10:00:00': { 'participants/a': attendee },
    };
    writeParticipantRoles(patch);
    const optional = { roles: { attendee: true, optional: true }, role: 'optional' };
    expect(patch).toMatchObject({
      participants: { me: { roles: { owner: true }, isOwner: true }, a: optional, b: { roles: { attendee: true }, role: 'required' } },
      recurrenceOverrides: { '2027-02-02T10:00:00': { participants: { a: optional } } },
      'recurrenceOverrides/2027-02-03T10:00:00': { 'participants/a': optional },
    });
    expect((patch.participants as Record<string, Fields>).me).not.toHaveProperty('role');
    expect(attendee).not.toHaveProperty('role');
  });

  it('sends both from the client, for a new event, an import and a change', async () => {
    const client = new JMAPClient('https://jmap.example.com', 'user@example.com', 'pass');
    vi.spyOn(client, 'getCalendarsAccountId').mockReturnValue('me');
    const sent: Fields[] = [];
    vi.spyOn(client as unknown as { request: (calls: [string, Fields, string][]) => Promise<unknown> }, 'request').mockImplementation(async ([[method, args, id]]) => {
      if (method === 'CalendarEvent/set') sent.push(...Object.values((args.create ?? args.update) as Record<string, Fields>));
      const created = args.create && Object.fromEntries(Object.keys(args.create).map((key) => [key, { id: 'e1' }]));
      return { methodResponses: [[method, { created, updated: { e1: null }, list: [] }, id]] };
    });
    const { participants } = event({ a: person('a@ext.test', { roles: { attendee: true, optional: true } }) });
    await client.createCalendarEvent({ uid: 'u1', participants });
    await client.batchCreateCalendarEvents([{ uid: 'u1', participants }]);
    await client.updateCalendarEvent('e1', { participants });
    expect(sent.map((e) => (e.participants as Record<string, Fields>).a)).toEqual(Array(3).fill({ ...participants!.a, role: 'optional' }));
  });

  // On 1.3 an attendee without `required` in roles loses ROLE=REQ-PARTICIPANT.
  it('keeps a role another client spelled out, edit after edit', () => {
    let guest: Fields = person('a@ext.test', { roles: { required: true, attendee: true } });
    for (let edit = 0; edit < 2; edit += 1) {
      const patch: Record<string, unknown> = { participants: normalizeCalendarEventLike(event({ a: guest }, BOSS)).participants };
      writeParticipantRoles(patch);
      guest = (patch.participants as Record<string, Fields>).a;
      expect(guest).toMatchObject({ roles: { required: true, attendee: true }, role: 'required' });
    }
  });

  it('leaves an override as the server gave it', () => {
    const entry = { 'participants/a/role': 'optional', 'participants/n': person('n@ext.test', { role: 'chair', roles: { attendee: true } }) };
    const patch: Record<string, unknown> = { recurrenceOverrides: { k: entry } };
    writeParticipantRoles(patch);
    expect(patch).toEqual({ recurrenceOverrides: { k: entry } });
  });

  it('keeps the mark of an owner who is not the organizer', () => {
    const read = normalizeCalendarEventLike(event({ a: person('a@ext.test', { isOwner: true, role: 'required', participationStatus: 'accepted' }) }, BOSS));
    const patch: Record<string, unknown> = { participants: participantsAskedAgain(read) };
    writeParticipantRoles(patch);
    expect((patch.participants as Record<string, Fields>).a).toMatchObject({ isOwner: true, role: 'required' });
  });

  // As an attendee, Stalwart's scheduling lists the organizer a second time.
  it('does not make an organizer with a role an attendee', () => {
    for (const read of [normalizeCalendarEventLike(NEW), OLD]) {
      const patch: Record<string, unknown> = { participants: read.participants };
      writeParticipantRoles(patch);
      const boss = (patch.participants as Record<string, Fields>).boss;
      expect(boss).toMatchObject({ roles: { owner: true, required: true }, isOwner: true, role: 'required' });
      expect(boss.roles).not.toHaveProperty('attendee');
      const back = normalizeCalendarEventLike({ ...read, participants: patch.participants } as CalendarEvent);
      expect(attendeeOf({ id: 'boss', participant: back.participants!.boss }, back).isOrganizer).toBe(true);
    }
  });

  it('exports chair, optional and informational', () => {
    const ics = eventToICS(normalizeCalendarEventLike(NEW)).replace(/\r\n /g, '');
    expect(ics).toMatch(/^ATTENDEE;ROLE=OPT-PARTICIPANT[^\r\n]*opt@ext\.test/m);
    expect(ics).toMatch(/^ATTENDEE;ROLE=CHAIR[^\r\n]*chair@ext\.test/m);
    expect(ics).toMatch(/^ATTENDEE;ROLE=NON-PARTICIPANT[^\r\n]*info@ext\.test/m);
    expect(ics).toMatch(/^ORGANIZER:mailto:boss@ext\.test/m);
  });
});

describe('invitations', () => {
  it('tells a reply from an invitation when the file names no method', () => {
    const me = person('me@example.org', { role: 'required', roles: { attendee: true } });
    const parsed = (fields: Fields) => normalizeCalendarEventLike(event({ boss: person('boss@ext.test', { isOwner: true, roles: { attendee: true }, participationStatus: 'accepted' }), me: { ...me, ...fields } }, BOSS), true);
    expect(getInvitationMethod(parsed({ participationStatus: 'accepted' }))).toBe('reply');
    expect(getInvitationMethod(parsed({ participationStatus: 'needs-action' }))).toBe('request');
  });

  // Legacy Proxy reads ORGANIZER into a participant with roles.owner, and sends no organizerCalendarAddress.
  it('keeps the organizer of an invitation read by Legacy Proxy', () => {
    const boss = person('boss@ext.test', { roles: { owner: true } });
    const parsed = normalizeCalendarEventLike(event({ boss, me: person('me@example.org', { roles: { attendee: true }, participationStatus: 'needs-action' }) }), true);
    expect(getInvitationMethod(parsed)).toBe('request');
    expect(isOrganizer(parsed, ['boss@ext.test'])).toBe(true);
    expect(attendeeOf({ id: 'me', participant: parsed.participants!.me }, parsed).isOrganizer).toBe(false);
    const written: Record<string, unknown> = { participants: parsed.participants };
    writeParticipantRoles(written);
    expect((written.participants as Record<string, Fields>).boss).toMatchObject({ roles: { owner: true } });
  });

  it('counts the attendees', () => {
    expect(formatEventSummary(normalizeCalendarEventLike(NEW, true)).attendeeCount).toBe(formatEventSummary(OLD).attendeeCount);
    expect(formatEventSummary(normalizeCalendarEventLike(NEW, true)).attendeeCount).toBe(3);
  });

  it('asks a chair who does not organize for an answer, and not the organizer', () => {
    const { participants } = normalizeCalendarEventLike(NEW, true);
    const match = (id: string) => ({ id, participant: participants![id] }) as Parameters<typeof attendeeOf>[0];
    expect(attendeeOf(match('chair'), NEW).isOrganizer).toBe(false);
    expect(attendeeOf(match('boss'), NEW).isOrganizer).toBe(true);
  });
});

describe('a guest an outside invitation marks as owner (ATTENDEE;OWNER=TRUE)', () => {
  const GUEST = ['guest@example.org'];
  const FORGED = { boss: person('boss@ext.test', { isOwner: true }), guest: person(GUEST[0], { isOwner: true, participationStatus: 'needs-action' }) };
  const context = (rights: Fields) => ({
    calendarsById: new Map([['cal1', { myRights: rights as never }]]), userCalendarAddresses: GUEST, isSubscriptionCalendar: () => false,
  });

  it.each([
    ['1.4 form', FORGED],
    ['older form', { boss: person('boss@ext.test', { roles: { owner: true } }), guest: person(GUEST[0], { roles: { owner: true, attendee: true }, participationStatus: 'needs-action' }) }],
  ])('stays a guest who can answer, %s', (_form, participants) => {
    for (const read of [normalizeCalendarEventLike(event(participants, BOSS)), normalizeCalendarEventLike(event(participants, BOSS), true)]) {
      expect(isOrganizer(read, GUEST)).toBe(false);
      expect(getParticipantList(read).filter((p) => p.isOrganizer).map((p) => p.id)).toEqual(['boss']);
      expect(canUserRsvp(read, context({ mayRSVP: true, mayWriteAll: true }))).toBe(true);
      expect(getEventEditability(read, context({ mayRSVP: true, mayWriteOwn: true }))).toBe('rsvp-only');
    }
  });

  it('is not written to the server as an owner after reading the message', () => {
    const { participants } = normalizeCalendarEventLike(event(FORGED, BOSS), true);
    const patch: Record<string, unknown> = { participants };
    writeParticipantRoles(patch);
    expect((patch.participants as Record<string, Fields>).guest).not.toHaveProperty('isOwner');
    expect((patch.participants as Record<string, Fields>).boss).toHaveProperty('isOwner', true);
  });

  it('owns nothing in a file that names no organizer', () => {
    const read = normalizeCalendarEventLike(event({ guest: FORGED.guest }), true);
    expect(isOrganizer(read, GUEST)).toBe(false);
    expect(read.participants?.guest).not.toHaveProperty('isOwner');
  });

  it('is taken off by the client when it parses the file', async () => {
    const client = new JMAPClient('https://jmap.example.com', 'user@example.com', 'pass');
    vi.spyOn(client as unknown as { request: () => Promise<unknown> }, 'request')
      .mockResolvedValue({ methodResponses: [['CalendarEvent/parse', { parsed: { b1: [event(FORGED, BOSS)] } }, '0']] });
    const [read] = await client.parseCalendarEvents('me', 'b1');
    expect(isOrganizer(read as CalendarEvent, GUEST)).toBe(false);
    expect(isOrganizer(read as CalendarEvent, ['boss@ext.test'])).toBe(true);
  });
});

it('offers an organizer no change the server refuses while somebody else is the owner', () => {
  const read = normalizeCalendarEventLike(event({ boss: person('boss@ext.test'), a: person('a@ext.test', { isOwner: true }) }, BOSS));
  const context = (rights: Fields) => ({
    calendarsById: new Map([['cal1', { myRights: rights as never }]]), userCalendarAddresses: ['boss@ext.test'], isSubscriptionCalendar: () => false,
  });
  expect(getEventEditability(read, context({ mayWriteOwn: true }))).toBe('read-only');
  expect(getEventEditability(read, context({ mayWriteAll: true }))).toBe('editable');
});
