// @vitest-environment node
import { afterEach, describe, expect, it } from 'vitest';
import { INVITATION_UPDATES_CAPABILITY } from '@/lib/jmap/core/protocol';
import type { CalendarEvent } from '@/lib/jmap/types';
import { calendarArea } from '../calendar';
import { collides, holdsPatch } from '../calendar/patches';
import { listUpcomingAlerts } from '../calendar/reminders';
import { TransportError, type JmapResponse, type MethodCall, type StoreSession } from '../engine/transport';
import { NOW, calendarStore, conflicts, flush, getOne, queryIds, setCalls, setEvent, type CalendarStore } from './helpers/calendar-store';
import { wire, type Wire } from './helpers/client-wire';
import { CAL, CALENDAR_SESSION, FakeCalendarJmap, WEEKLY, type StalwartVersion } from './helpers/fake-calendar';
import { JMAP_ACCOUNT } from './helpers/fake-jmap';

const K1 = '2026-11-17T10:00:00';
const K2 = '2026-11-24T10:00:00';

const pending = (s: Pick<CalendarStore, 'db'>) => s.db.all<{ kind: string; patch: string; record_id: string; send_scheduling: number | null }>('SELECT kind, patch, record_id, send_scheduling FROM calendar_pending ORDER BY seq');
const NEW = { title: 'Fresh', calendarIds: { cal1: true }, start: '2026-11-20T09:00:00', duration: 'PT1H', timeZone: 'Europe/Berlin' };

async function synced(version: StalwartVersion = '1.0', add?: (server: FakeCalendarJmap) => void) {
  const s = calendarStore(version);
  s.server.addEvent({ id: 'e1', title: 'Meeting', description: 'Old' });
  add?.(s.server);
  await s.engine.requestSync();
  s.server.calls.length = 0;
  return s;
}

function failSets(s: CalendarStore, decide: (args: Record<string, unknown>) => JmapResponse | Error | null) {
  const real = s.server.request.bind(s.server);
  s.server.request = async (calls: MethodCall[]) => {
    for (const [name, args] of calls) {
      if (name !== 'CalendarEvent/set' || (args.update && 'h333333' in (args.update as object))) continue;
      const outcome = decide(args);
      if (outcome instanceof Error) throw outcome;
      if (outcome) return outcome;
    }
    return real(calls);
  };
}

describe('an edit after a create whose answer got lost', () => {
  it('reaches the server as an update, without a second create', async () => {
    const s = await synced();
    const id = (await setEvent(s, { create: { c: NEW } })).created.c.id as string;
    s.server.loseNextSetResponse = true;
    await flush(s);
    await setEvent(s, { update: { [id]: { title: 'Edited after the attempt' } } });
    expect(await flush(s)).toMatchObject({ pending: 0 });
    expect(s.server.events.size).toBe(2);
    expect(setCalls(s.server).filter(([, args]) => args.create)).toHaveLength(1);
    const onServer = [...s.server.events.values()].find((event) => event.uid !== 'e1@example.org');
    expect(onServer?.title).toBe('Edited after the attempt');
    expect(await getOne(s, onServer!.id)).toMatchObject({ title: 'Edited after the attempt' });
  });

  it('also removes what the edit removed', async () => {
    const s = await synced();
    const id = (await setEvent(s, { create: { c: { ...NEW, description: 'To go' } } })).created.c.id as string;
    s.server.loseNextSetResponse = true;
    await flush(s);
    await setEvent(s, { update: { [id]: { description: null } } });
    await flush(s);
    const onServer = [...s.server.events.values()].find((event) => event.title === 'Fresh');
    expect(onServer?.description ?? null).toBeNull();
  });

  it('applies an import whose uid the server already has as an update', async () => {
    const s = await synced();
    await setEvent(s, { create: { c: { ...NEW, uid: 'e1@example.org', title: 'Imported', description: 'Old' } } });
    await flush(s);
    expect(setCalls(s.server).filter(([, args]) => args.create)).toEqual([]);
    expect(s.server.events.size).toBe(1);
    expect(s.server.events.get('e1')).toMatchObject({ title: 'Imported', description: 'Old' });
    expect(await queryIds(s)).toEqual(['e1']);
  });

  it('sends no update when the server already holds the same event', async () => {
    const s = await synced();
    const held = s.server.events.get('e1')!;
    await setEvent(s, { create: { c: { uid: 'e1@example.org', title: held.title, calendarIds: held.calendarIds, start: held.start, duration: held.duration, timeZone: held.timeZone, '@type': 'Event' } } });
    await flush(s);
    expect(setCalls(s.server)).toEqual([]);
    expect(pending(s)).toEqual([]);
  });
});

describe('a queued change that reached the server, but not everybody', () => {
  it('is said, as one made online', async () => {
    const s = await synced();
    await setEvent(s, { update: { e1: { title: 'Moved' } }, sendSchedulingMessages: true });
    failSets(s, () => ({ methodResponses: [['CalendarEvent/set', { updated: { e1: null }, notTold: { e1: [{ code: 'over', description: 'the meeting is over' }] } }, 's']] }) as unknown as JmapResponse);
    await flush(s);
    expect(s.events.filter((event) => event.type === 'notTold')).toEqual([{ type: 'notTold', account: 'a@fake.test', reasons: [{ code: 'over', description: 'the meeting is over' }] }]);
  });
});

describe('a queued change nobody can be told of', () => {
  const refusal = (reason: Record<string, unknown>) => ({ type: 'forbidden', description: 'nobody can be told', reason });
  /** The server refuses writes that tell the others, for the reason `why` gives. */
  const refuse = (s: CalendarStore, why: () => Record<string, unknown> | null) => failSets(s, (args) => {
    const reason = args.sendSchedulingMessages ? why() : null;
    if (!reason) return null;
    const refused = (ids: string[]) => Object.fromEntries(ids.map((id) => [id, refusal(reason)]));
    return { methodResponses: [['CalendarEvent/set', {
      notCreated: refused(Object.keys((args.create ?? {}) as object)),
      notUpdated: refused(Object.keys((args.update ?? {}) as object)),
      notDestroyed: refused((args.destroy ?? []) as string[]),
    }, 's']] } as unknown as JmapResponse;
  });
  const goOn = (s: CalendarStore, id: number) => s.engine.areaCall('calendar.goOnWithoutTelling', { id });
  const waiting = (s: CalendarStore) => s.engine.areaCall('calendar.waiting', {}) as Promise<{ id: number; recordId: string; kind: string; title: string | null; telling: { code: string } | null }[]>;
  const sendQuietly = (s: CalendarStore, id: number) => s.engine.areaCall('calendar.sendWithoutTelling', { id });

  it('waits with its message while that may pass, and goes out later', async () => {
    const s = await synced();
    await setEvent(s, { update: { e1: { title: 'Moved' } }, sendSchedulingMessages: true });
    let reason: Record<string, unknown> | null = null;
    refuse(s, () => reason);
    for (const code of ['unreachable', 'tooMany', 'notTried']) {
      reason = { code };
      expect(await flush(s), code).toMatchObject({ conflicts: 0, pending: 1 });
    }
    reason = null;
    expect(await flush(s)).toMatchObject({ pending: 0 });
    expect(setCalls(s.server).at(-1)![1]).toMatchObject({ sendSchedulingMessages: true, update: { e1: { title: 'Moved' } } });
    expect(await conflicts(s)).toEqual([]);
  });

  it('is listed with the reason from the first refusal, until it went out', async () => {
    const s = await synced();
    await setEvent(s, { update: { e1: { title: 'Moved' } }, sendSchedulingMessages: true });
    // Not tried yet: said at the event only.
    expect(await waiting(s)).toMatchObject([{ recordId: 'e1', telling: null }]);
    let reason: Record<string, unknown> | null = { code: 'unreachable' };
    refuse(s, () => reason);
    await flush(s);
    expect(await waiting(s)).toMatchObject([{ kind: 'update', title: 'Moved', telling: { code: 'unreachable' } }]);
    reason = { code: 'tooMany', limit: 100, emails: ['ben@example.org'] };
    await flush(s);
    expect(await waiting(s)).toMatchObject([{ telling: { code: 'tooMany' } }]);
    reason = null;
    await flush(s);
    expect(await waiting(s)).toEqual([]);
  });

  it('goes out without telling them while it waits, when the user wants that', async () => {
    const s = await synced('1.0', (server) => server.addEvent({ id: 'e2', title: 'Other' }));
    await setEvent(s, { update: { e1: { title: 'Moved' } }, sendSchedulingMessages: true });
    await setEvent(s, { destroy: ['e2'], sendSchedulingMessages: true });
    refuse(s, () => ({ code: 'unreachable' }));
    await flush(s);
    const [moved, deleted] = await waiting(s);
    expect([moved.kind, deleted.kind]).toEqual(['update', 'destroy']);
    await sendQuietly(s, moved.id);
    await flush(s);
    expect(s.server.events.get('e1')?.title).toBe('Moved');
    // Only the one that was picked.
    expect(s.server.events.has('e2')).toBe(true);
    await s.engine.areaCall('calendar.sendWithoutTelling', { id: deleted.id, destroy: true });
    await flush(s);
    expect(s.server.events.has('e2')).toBe(false);
    expect(await waiting(s)).toEqual([]);
  });

  it('ignores a stale silent save after a waiting edit turns into a delete at the same sequence', async () => {
    const s = await synced();
    await setEvent(s, { update: { e1: { title: 'Moved' } }, sendSchedulingMessages: true });
    refuse(s, () => ({ code: 'unreachable' }));
    await flush(s);
    const [edit] = await waiting(s);
    await setEvent(s, { destroy: ['e1'], sendSchedulingMessages: true });
    await flush(s);
    const [deleted] = await waiting(s);
    expect(deleted.id).toBe(edit.id);
    expect(deleted.kind).toBe('destroy');
    await sendQuietly(s, edit.id);
    await flush(s);
    expect(s.server.events.has('e1')).toBe(true);
    expect(await waiting(s)).toMatchObject([{ id: deleted.id, kind: 'destroy', telling: { code: 'unreachable' } }]);
  });

  it('keeps the cancellation queued when only a waiting edit is sent quietly', async () => {
    const s = await synced();
    await setEvent(s, { update: { e1: { title: 'Moved' } }, sendSchedulingMessages: true });
    await setEvent(s, { update: { e1: { description: 'Bring the plan' } }, sendSchedulingMessages: false });
    await setEvent(s, { destroy: ['e1'], sendSchedulingMessages: true });
    refuse(s, () => ({ code: 'unreachable' }));
    await flush(s);
    await sendQuietly(s, (await waiting(s))[0].id);
    await flush(s);
    expect(await waiting(s)).toMatchObject([{ kind: 'destroy', telling: { code: 'unreachable' } }]);
    expect(s.server.events.get('e1')?.title).toBe('Moved');
  });

  it('leaves the list when the new event is deleted without telling them', async () => {
    const s = await synced();
    const id = (await setEvent(s, { create: { c: NEW }, sendSchedulingMessages: true })).created.c.id as string;
    refuse(s, () => ({ code: 'unreachable' }));
    await flush(s);
    expect(await waiting(s)).toMatchObject([{ recordId: id, telling: { code: 'unreachable' } }]);
    await setEvent(s, { destroy: [id], sendSchedulingMessages: false });
    expect(await waiting(s)).toEqual([]);
  });

  it('is given up at once when the meeting has more people than ever get a message in an hour', async () => {
    const s = await synced();
    await setEvent(s, { update: { e1: { title: 'Moved' } }, sendSchedulingMessages: true });
    const emails = ['ben@example.org', 'cara@example.org', 'dan@example.org'];
    // Those who were invited before don't count.
    let counted: number | undefined = 2;
    refuse(s, () => ({ code: 'tooMany', limit: 2, emails, counted }));
    expect(await flush(s)).toMatchObject({ conflicts: 0, pending: 1 });
    expect(await waiting(s)).toMatchObject([{ telling: { code: 'tooMany' } }]);
    // From a server that doesn't say how many do, all of them.
    counted = undefined;
    expect(await flush(s)).toMatchObject({ conflicts: 1, pending: 0 });
    expect(await conflicts(s)).toMatchObject([{ reason: 'refused', telling: { code: 'tooMany' } }]);
  });

  it('leaves alone what lost against somebody else\'s newer change', async () => {
    const s = await synced();
    await setEvent(s, { update: { e1: { title: 'Mine' } } });
    s.server.patchEvent('e1', { title: 'Theirs' });
    await flush(s);
    await setEvent(s, { update: { e1: { description: 'Bring the plan' } }, sendSchedulingMessages: true });
    refuse(s, () => ({ code: 'noAddress', emails: ['Ben'] }));
    await flush(s);
    const [older, picked] = await conflicts(s);
    expect([older.reason, picked.reason]).toEqual(['changedOnServer', 'refused']);
    await goOn(s, picked.id);
    await flush(s);
    expect(s.server.events.get('e1')).toMatchObject({ title: 'Theirs', description: 'Bring the plan' });
    expect(await conflicts(s)).toMatchObject([{ id: older.id, reason: 'changedOnServer' }]);
  });

  it('only lets the delete retry a refused edit followed by a delete', async () => {
    const s = await synced();
    await setEvent(s, { update: { e1: { title: 'Moved' } }, sendSchedulingMessages: true });
    await setEvent(s, { update: { e1: { description: 'Bring the plan' } }, sendSchedulingMessages: false });
    await setEvent(s, { destroy: ['e1'], sendSchedulingMessages: true });
    refuse(s, () => ({ code: 'noAddress', emails: ['Ben'] }));
    await flush(s);
    const [edit, , deletion] = await conflicts(s);
    await goOn(s, edit.id);
    await flush(s);
    expect(s.server.events.get('e1')?.title).toBe('Meeting');
    expect((await conflicts(s)).filter((row) => !row.hasLaterWrite)).toMatchObject([{ kind: 'destroy' }]);
    await goOn(s, deletion.id);
    await flush(s);
    expect(s.server.events.has('e1')).toBe(false);
    expect(await conflicts(s)).toEqual([]);
  });

  it('leaves alone what was refused at another time', async () => {
    const s = await synced();
    refuse(s, () => ({ code: 'noAddress', emails: ['Ben'] }));
    await setEvent(s, { update: { e1: { title: 'First' } }, sendSchedulingMessages: true });
    await flush(s);
    s.db.run('UPDATE calendar_conflict SET created_at = created_at - 60000');
    await setEvent(s, { update: { e1: { description: 'Second' } }, sendSchedulingMessages: true });
    await flush(s);
    const [first, second] = await conflicts(s);
    await goOn(s, second.id);
    await flush(s);
    expect(s.server.events.get('e1')).toMatchObject({ title: 'Meeting', description: 'Second' });
    expect(await conflicts(s)).toMatchObject([{ id: first.id }]);
  });

  it('says so when the event is gone by the time it is made without telling them', async () => {
    const s = await synced('1.0', (server) => server.addEvent({ id: 'e2', title: 'Other' }));
    await setEvent(s, { update: { e1: { title: 'Moved' } }, sendSchedulingMessages: true });
    await setEvent(s, { destroy: ['e2'], sendSchedulingMessages: true });
    refuse(s, () => ({ code: 'noAddress', emails: ['Ben'] }));
    await flush(s);
    s.server.removeEvent('e1');
    s.server.removeEvent('e2');
    await s.engine.requestSync();
    for (const { id } of await conflicts(s)) await goOn(s, id);
    // Nothing is left to do for the one that was to be deleted.
    expect(await conflicts(s)).toMatchObject([{ recordId: 'e1', reason: 'destroyedOnServer', telling: null }]);
  });

  it('invites nobody when a new event is sent again without telling them', async () => {
    const s = await synced();
    await setEvent(s, { create: { c: NEW }, sendSchedulingMessages: true });
    refuse(s, () => ({ code: 'noAddress', emails: ['Ben'] }));
    await flush(s);
    const [kept] = await conflicts(s);
    expect(kept).toMatchObject({ kind: 'create', telling: { code: 'noAddress' } });
    await goOn(s, kept.id);
    await flush(s);
    const creates = setCalls(s.server).filter(([, args]) => args.create);
    expect(creates.map(([, args]) => args.sendSchedulingMessages)).toEqual([false]);
    expect([...s.server.events.values()].filter((event) => event.title === 'Fresh')).toHaveLength(1);
  });

  it('isn\'t sent again once some of them have the message', async () => {
    const s = await synced();
    await setEvent(s, { update: { e1: { title: 'Moved' } }, sendSchedulingMessages: true });
    refuse(s, () => ({ code: 'tooMany', told: ['ben@example.org'] }));
    expect(await flush(s)).toMatchObject({ conflicts: 1, pending: 0 });
  });

  it('is kept with the reason, and made without telling them when the user wants that', async () => {
    const s = await synced();
    await setEvent(s, { update: { e1: { title: 'Moved' } }, sendSchedulingMessages: true });
    await setEvent(s, { update: { e1: { description: 'Bring the plan' } }, sendSchedulingMessages: false });
    refuse(s, () => ({ code: 'noAddress', emails: ['Ben'] }));
    await flush(s);
    const kept = await conflicts(s);
    expect(kept).toHaveLength(2);
    expect(kept[0].telling).toEqual({ code: 'noAddress', emails: ['Ben'], description: 'nobody can be told' });
    await goOn(s, kept[0].id);
    expect(await waiting(s)).toEqual([]);
    expect(await getOne(s, 'e1')).toMatchObject({ title: 'Moved', description: 'Bring the plan' });
    await flush(s);
    expect(await conflicts(s)).toEqual([]);
    expect(s.server.events.get('e1')).toMatchObject({ title: 'Moved', description: 'Bring the plan' });
  });

  it('names what the server needs to give a reason, exactly when it lists it', async () => {
    for (const lists of [true, false]) {
      const s = calendarStore('1.0', lists ? { ...CALENDAR_SESSION, capabilities: { ...CALENDAR_SESSION.capabilities, [INVITATION_UPDATES_CAPABILITY]: {} } } : CALENDAR_SESSION);
      s.server.addEvent({ id: 'e1', title: 'Meeting' });
      await s.engine.requestSync();
      const named: string[][] = [];
      const real = s.server.request.bind(s.server);
      s.server.request = async (calls: MethodCall[], using?: string[]) => {
        if (calls.some(([name]) => name === 'CalendarEvent/set')) named.push(using ?? []);
        return real(calls, using);
      };
      await setEvent(s, { update: { e1: { title: 'Moved' } }, sendSchedulingMessages: true });
      await flush(s);
      expect(named.map((using) => using.includes(INVITATION_UPDATES_CAPABILITY))).toEqual([lists]);
    }
  });
});

describe('writes with different scheduling flags', () => {
  it('stay separate and go out in order', async () => {
    const s = await synced();
    await setEvent(s, { update: { e1: { title: 'Quiet edit' } }, sendSchedulingMessages: false });
    await setEvent(s, { update: { e1: { 'participants/me/participationStatus': 'accepted' } }, sendSchedulingMessages: true });
    expect(pending(s).map((row) => row.send_scheduling)).toEqual([0, 1]);
    expect(await getOne(s, 'e1')).toMatchObject({ title: 'Quiet edit', participants: { me: { participationStatus: 'accepted' } } });

    await flush(s);
    const sent = setCalls(s.server);
    expect(sent.map(([, args]) => args.sendSchedulingMessages)).toEqual([false, true]);
    expect((sent[0][1].update as Record<string, unknown>).e1).toEqual({ title: 'Quiet edit' });
    expect((sent[1][1].update as Record<string, unknown>).e1).toEqual({ 'participants/me/participationStatus': 'accepted' });
  });

  it('create and a later edit that notifies go out as two writes, the second under the real id', async () => {
    const s = await synced();
    const id = (await setEvent(s, { create: { c: NEW }, sendSchedulingMessages: false })).created.c.id as string;
    await setEvent(s, { update: { [id]: { title: 'Told everyone' } }, sendSchedulingMessages: true });
    expect(pending(s).map((row) => row.kind)).toEqual(['create', 'update']);
    await flush(s);
    const sent = setCalls(s.server);
    expect(sent).toHaveLength(2);
    expect(sent[0][1].sendSchedulingMessages).toBe(false);
    const real = Object.keys(sent[1][1].update as object)[0];
    expect(s.server.events.get(real)).toMatchObject({ title: 'Told everyone' });
    expect(sent[1][1].sendSchedulingMessages).toBe(true);
    expect(await flush(s)).toMatchObject({ pending: 0 });
  });

  it('a create deleted before it left takes its later rows with it', async () => {
    const s = await synced();
    const id = (await setEvent(s, { create: { c: NEW }, sendSchedulingMessages: true })).created.c.id as string;
    await setEvent(s, { update: { [id]: { title: 'Quiet' } }, sendSchedulingMessages: false });
    await setEvent(s, { destroy: [id] });
    expect(pending(s)).toEqual([]);
    await flush(s);
    expect(setCalls(s.server)).toEqual([]);
  });

  it('a conflict on the first takes the ones built on it along', async () => {
    const s = await synced();
    await setEvent(s, { update: { e1: { title: 'Mine' } }, sendSchedulingMessages: false });
    await setEvent(s, { update: { e1: { description: 'Mine too' } }, sendSchedulingMessages: true });
    s.server.patchEvent('e1', { title: 'Theirs' });
    await flush(s);
    expect(setCalls(s.server)).toEqual([]);
    expect((await conflicts(s)).map((conflict) => conflict.local)).toEqual([{ title: 'Mine' }, { description: 'Mine too' }]);
    expect(await getOne(s, 'e1')).toMatchObject({ title: 'Theirs', description: 'Old' });
  });
});

describe('a whole recurrenceOverrides map from stale state', () => {
  const series = (server: FakeCalendarJmap) => server.addEvent({ id: 's', title: 'Weekly', start: '2026-11-03T10:00:00', recurrenceRule: WEEKLY });

  it('does not erase an override someone else added', async () => {
    const s = await synced('1.0', series);
    await setEvent(s, { update: { s: { recurrenceOverrides: { [K1]: { title: 'Mine' } } } } });
    s.server.patchEvent('s', { recurrenceOverrides: { [K2]: { title: 'Theirs' } } });
    await flush(s);
    expect(await conflicts(s)).toEqual([]);
    expect(s.server.events.get('s')?.recurrenceOverrides).toEqual({ [K1]: { title: 'Mine' }, [K2]: { title: 'Theirs' } });
  });

  it('goes out as a whole map only when the server has none', async () => {
    const s = await synced('1.0', series);
    await setEvent(s, { update: { s: { recurrenceOverrides: { [K1]: { title: 'Mine' } } } } });
    await flush(s);
    expect((setCalls(s.server)[0][1].update as Record<string, unknown>).s).toEqual({ recurrenceOverrides: { [K1]: { title: 'Mine' } } });
    expect(s.server.events.get('s')?.recurrenceOverrides).toEqual({ [K1]: { title: 'Mine' } });
  });

  it('removes only the entries the sender knew and left out', async () => {
    const s = await synced('1.0', (server) => {
      series(server);
      server.patchEvent('s', { recurrenceOverrides: { [K1]: { title: 'Dropped' } } });
    });
    await setEvent(s, { update: { s: { recurrenceOverrides: { [K2]: { title: 'Kept' } } } } });
    s.server.patchEvent('s', { [`recurrenceOverrides/2026-12-01T10:00:00`]: { title: 'Theirs' } });
    await flush(s);
    expect(s.server.events.get('s')?.recurrenceOverrides).toEqual({ [K2]: { title: 'Kept' }, '2026-12-01T10:00:00': { title: 'Theirs' } });
  });

  it('collides on the same entry', async () => {
    const s = await synced('1.0', series);
    await setEvent(s, { update: { s: { recurrenceOverrides: { [K1]: { title: 'Mine' } } } } });
    s.server.patchEvent('s', { recurrenceOverrides: { [K1]: { title: 'Theirs' } } });
    await flush(s);
    expect((await conflicts(s))[0]).toMatchObject({ reason: 'changedOnServer' });
  });
});

describe('one bad write', () => {
  it('a 4xx refuses that write and the next one still goes', async () => {
    const s = await synced('1.0', (server) => server.addEvent({ id: 'e2', title: 'Other' }));
    await setEvent(s, { update: { e1: { title: 'Bad' } } });
    await setEvent(s, { update: { e2: { title: 'Good' } } });
    failSets(s, (args) => (args.update && 'e1' in (args.update as object) ? new TransportError('http', 'Bad request', 400) : null));
    expect(await flush(s)).toMatchObject({ sent: 1, conflicts: 1, pending: 0 });
    expect((await conflicts(s))[0]).toMatchObject({ recordId: 'e1', reason: 'refused' });
    expect(s.server.events.get('e2')?.title).toBe('Good');
    expect(await getOne(s, 'e1')).toMatchObject({ title: 'Meeting' });
  });

  it('401, 429 and a 5xx stay pending', async () => {
    for (const error of [new TransportError('auth', 'x', 401), new TransportError('rate', 'x', 429), new TransportError('http', 'x', 500)]) {
      const s = await synced();
      await setEvent(s, { update: { e1: { title: 'Later' } } });
      failSets(s, () => error);
      expect(await flush(s)).toMatchObject({ conflicts: 0, pending: 1 });
      expect(await conflicts(s)).toEqual([]);
    }
  });

  it('an answer without a verdict, or a passing refusal, retries instead of deleting or finishing', async () => {
    const s = await synced();
    const id = (await setEvent(s, { create: { c: NEW } })).created.c.id as string;
    await setEvent(s, { update: { e1: { title: 'Later' } } });
    let round = 0;
    failSets(s, (args) => {
      if (round > 3) return null;
      if (args.create) {
        const notCreated = round === 1 ? { c: { type: 'serverFail' } } : round === 2 ? { c: { type: 'rateLimit' } } : undefined;
        return { methodResponses: [['CalendarEvent/set', notCreated ? { notCreated } : {}, 's']] };
      }
      return { methodResponses: [['CalendarEvent/set', {}, 's']] };
    });
    for (round = 1; round <= 3; round += 1) {
      await flush(s);
      expect(await conflicts(s)).toEqual([]);
      expect(pending(s)).toHaveLength(2);
      expect(await getOne(s, id)).toMatchObject({ title: 'Fresh' });
    }
    expect(await flush(s)).toMatchObject({ pending: 0 });
    expect(s.server.events.get('e1')?.title).toBe('Later');
    expect([...s.server.events.values()].filter((event) => event.title === 'Fresh')).toHaveLength(1);
  });
});

describe('a lost answer on an edit', () => {
  const series = (server: FakeCalendarJmap) => server.addEvent({
    id: 's',
    title: 'Weekly',
    description: 'Series',
    start: '2026-11-03T10:00:00',
    recurrenceRule: WEEKLY,
    participants: {
      me: { '@type': 'Participant', calendarAddress: 'mailto:a@example.org', participationStatus: 'needs-action', roles: { attendee: true } },
      boss: { '@type': 'Participant', calendarAddress: 'mailto:boss@example.org', participationStatus: 'accepted', roles: { owner: true } },
    },
  });

  for (const version of ['1.0', '0.16'] as const) {
    it(`an occurrence answer that read back changed on ${version} is not a conflict, and isn't sent twice`, async () => {
      const s = await synced(version, series);
      const master = s.server.events.get('s') as unknown as { participants: Record<string, Record<string, unknown>> } & Record<string, unknown>;
      const entry = {
        title: 'Weekly',
        description: 'Series',
        start: K1,
        duration: 'PT1H',
        sequence: 0,
        participants: { ...master.participants, me: { ...master.participants.me, participationStatus: 'accepted' } },
      };
      await setEvent(s, { update: { s: { recurrenceOverrides: { [K1]: entry } } }, sendSchedulingMessages: true });
      s.server.loseNextSetResponse = true;
      expect(await flush(s)).toMatchObject({ pending: 1 });
      expect(await flush(s)).toMatchObject({ conflicts: 0, pending: 0 });
      expect(await conflicts(s)).toEqual([]);
      expect(setCalls(s.server)).toHaveLength(1);
    });

    it(`a change to another override on ${version} is not a conflict on this one`, async () => {
      const s = await synced(version, (server) => {
        series(server);
        server.patchEvent('s', { recurrenceOverrides: { [K1]: { title: 'One' }, [K2]: { title: 'Two' } } });
      });
      await setEvent(s, { update: { s: { [`recurrenceOverrides/${K1}`]: { title: 'Mine' } } } });
      s.server.patchEvent('s', { [`recurrenceOverrides/${K2}`]: { title: 'Theirs' } });
      await flush(s);
      expect(await conflicts(s)).toEqual([]);
      expect((s.server.events.get('s')?.recurrenceOverrides as Record<string, { title: string }>)[K1].title).toBe('Mine');
    });
  }

  it('an edit made after the lost one reads the lost value as ours, and goes out', async () => {
    const s = await synced();
    await setEvent(s, { update: { e1: { title: 'First' } } });
    s.server.loseNextSetResponse = true;
    await flush(s);
    await setEvent(s, { update: { e1: { title: 'Second' } } });
    await flush(s);
    expect(await conflicts(s)).toEqual([]);
    expect(s.server.events.get('e1')?.title).toBe('Second');
  });

  it('drops an RSVP whose value the server already holds, without sending', async () => {
    const s = await synced('1.0', (server) => server.addEvent({ id: 'r', participants: { me: { participationStatus: 'accepted' } } }));
    await setEvent(s, { update: { r: { 'participants/me/participationStatus': 'accepted' } }, sendSchedulingMessages: true });
    await flush(s);
    expect(setCalls(s.server)).toEqual([]);
    expect(pending(s)).toEqual([]);
    expect(await conflicts(s)).toEqual([]);
  });
});

// Stalwart 1.4 answers a taken uid with alreadyExists, and gives participants
// `role` and `isOwner` for the `roles` an older one stored (measured 2026-12-28).
describe('Stalwart 1.4', () => {
  const guests = (a: Record<string, unknown>, boss: Record<string, unknown>) => ({
    a: { '@type': 'Participant', calendarAddress: 'mailto:a@example.org', participationStatus: 'needs-action', ...a },
    boss: { '@type': 'Participant', calendarAddress: 'mailto:boss@example.org', participationStatus: 'accepted', ...boss },
  });
  const OLD = guests({ roles: { attendee: true, optional: true } }, { roles: { owner: true } });
  const NEW_FORM = guests({ roles: { attendee: true }, role: 'optional' }, { isOwner: true });

  it('finds the event of a create it refuses as alreadyExists', async () => {
    const s = await synced();
    await setEvent(s, { create: { c: { ...NEW, uid: 'taken@example.org' } } });
    s.db.run('UPDATE calendar_pending SET attempted = 0');
    failSets(s, (args) => {
      if (!args.create) return null;
      // It got there after the sync a flush starts with.
      s.server.addEvent({ ...NEW, id: 'there', uid: 'taken@example.org' });
      return { methodResponses: [['CalendarEvent/set', { notCreated: { c: { type: 'alreadyExists', description: 'An event with UID taken@example.org already exists.', existingId: 'there' } } }, 's']] };
    });
    expect(await flush(s)).toMatchObject({ conflicts: 0, pending: 0 });
    expect(await conflicts(s)).toEqual([]);
    expect(await queryIds(s, {})).toContain('there');
  });

  it('gets the delegate of an answer as a bare address once it refuses mailto:', async () => {
    const s = await synced('1.0', (server) => server.addEvent({ id: 'r', participants: OLD }));
    await setEvent(s, { update: { r: { 'participants/a/participationStatus': 'accepted', 'participants/a/sentBy': 'mailto:me@example.org' } }, sendSchedulingMessages: true });
    failSets(s, (args) => (JSON.stringify(args).includes('"mailto:me@')
      ? { methodResponses: [['CalendarEvent/set', { notUpdated: { r: { type: 'invalidProperties', description: 'The email and sentBy properties must be valid email addresses.', properties: ['participants'] } } }, 's']] }
      : null));
    expect(await flush(s)).toMatchObject({ sent: 1, conflicts: 0, pending: 0 });
    expect(s.server.events.get('r')?.participants).toMatchObject({ a: { participationStatus: 'accepted', sentBy: 'me@example.org' } });
  });

  it('takes that bare address for the one sent, so a lost answer mails nobody twice', () => {
    const bare = { participants: { a: { ...NEW_FORM.a, sentBy: 'me@example.org' } } };
    const patch = { 'participants/a/sentBy': 'mailto:me@example.org' };
    expect(holdsPatch(bare, patch)).toBe(true);
    expect(holdsPatch(bare, { participants: { a: { ...NEW_FORM.a, sentBy: 'mailto:me@example.org' } } })).toBe(true);
    expect(collides({ patch: { 'participants/a/sentBy': null }, base: patch, sent: null }, bare)).toBe(false);
    expect(holdsPatch(bare, { 'participants/a/sentBy': 'mailto:you@example.org' })).toBe(false);
  });

  it('sees a guest who lost a role or the event', () => {
    const guest = { '@type': 'Participant', calendarAddress: 'mailto:a@example.org' };
    expect(holdsPatch({ participants: { a: { ...guest, role: 'optional' } } }, { participants: { a: guest } })).toBe(false);
    expect(holdsPatch({ participants: { a: { ...guest, isOwner: true } } }, { participants: { a: { ...guest, roles: { attendee: true }, role: 'required' } } })).toBe(false);
    expect(holdsPatch({ participants: { a: guest } }, { participants: { a: { ...guest, roles: { attendee: true }, role: 'required' } } })).toBe(true);
  });

  it('is no conflict for a waiting change to one date when the server was updated meanwhile', () => {
    const key = `recurrenceOverrides/${K1}`;
    const state = { patch: { [key]: { title: 'B', participants: OLD } }, base: { [key]: { title: 'A', participants: OLD } }, sent: null };
    expect(collides(state, { recurrenceOverrides: { [K1]: { title: 'A', participants: NEW_FORM } } })).toBe(false);
    expect(collides(state, { recurrenceOverrides: { [K1]: { title: 'C', participants: NEW_FORM } } })).toBe(true);
  });

  it('takes participants it gives back in the other form for the ones sent', () => {
    expect(holdsPatch({ participants: NEW_FORM }, { participants: OLD })).toBe(true);
    expect(holdsPatch({ participants: OLD }, { participants: NEW_FORM })).toBe(true);
    expect(collides({ patch: { participants: null }, base: { participants: OLD }, sent: null }, { participants: NEW_FORM })).toBe(false);
  });

  it('does not take an optional attendee for a required one', () => {
    const required = guests({ roles: { attendee: true }, role: 'required' }, { isOwner: true });
    expect(holdsPatch({ participants: NEW_FORM }, { participants: required })).toBe(false);
    expect(holdsPatch({ participants: OLD }, { participants: guests({ roles: { attendee: true } }, { roles: { owner: true } }) })).toBe(false);
    expect(collides({ patch: { participants: null }, base: { participants: OLD }, sent: null }, { participants: required })).toBe(true);
  });
});

describe('sync finding a created event', () => {
  it('adopts the stand-in by uid during the delta, without a flush', async () => {
    const s = await synced();
    const id = (await setEvent(s, { create: { c: NEW } })).created.c.id as string;
    s.server.loseNextSetResponse = true;
    await flush(s);
    expect(await queryIds(s)).toHaveLength(2);
    // Only the delta gets through: no lookup by uid, no writes.
    const real = s.server.request.bind(s.server);
    s.server.request = async (calls: MethodCall[]) => {
      if (calls.some(([name, args]) => (name === 'CalendarEvent/set' && !(args.update && 'h333333' in (args.update as object)))
        || (name === 'CalendarEvent/query' && (args.filter as { uid?: string } | undefined)?.uid))) {
        throw new TransportError('network', 'Failed to fetch');
      }
      return real(calls);
    };
    await s.engine.requestSync();
    const ids = await queryIds(s);
    expect(ids).toHaveLength(2);
    expect(ids.filter((value) => value.startsWith('local-'))).toEqual([]);
    expect(pending(s)).toEqual([]);
    expect((await getOne(s, id))?.id).toBe(ids.find((value) => value !== 'e1'));
  });
});

describe('a full list', () => {
  it('keeps a live event the paging skipped, and drops only what is really gone', async () => {
    const s = calendarStore();
    for (let i = 0; i < 620; i += 1) s.server.addEvent({ id: `e${String(i).padStart(3, '0')}` });
    await s.engine.requestSync();
    // The stored state can't be used, so this pass lists everything again.
    s.db.run("UPDATE sync_state SET state = 'not usable!' WHERE type = 'CalendarEvent'");
    let pages = 0;
    const real = s.server.request.bind(s.server);
    s.server.request = async (calls: MethodCall[]) => {
      const answer = await real(calls);
      if (calls.some(([name]) => name === 'CalendarEvent/query') && (pages += 1) === 1) {
        // A delete before the page boundary moves one event across it.
        s.server.removeEvent('e000');
      }
      return answer;
    };
    await s.engine.requestSync();
    const ids = new Set(s.db.all<{ id: string }>('SELECT id FROM calendar_event').map((row) => row.id));
    expect(ids.has('e000')).toBe(false);
    expect(ids.has('e500')).toBe(true);
    expect(ids.size).toBe(619);
  });
});

describe('flush around other accounts', () => {
  const session: StoreSession = {
    ...CALENDAR_SESSION,
    accounts: {
      ...CALENDAR_SESSION.accounts,
      shared: { name: 'shared', isPersonal: false, accountCapabilities: { [CAL]: {} } },
    },
  };

  it('does not touch the network for a never-synced account once stopped', async () => {
    const s = calendarStore();
    await setEvent(s, { create: { c: NEW } });
    s.engine.setOnline(false);
    const before = s.server.requests;
    await flush(s);
    expect(s.server.requests).toBe(before);
    expect(pending(s)).toHaveLength(1);
  });

  it('goes on with the next account after one answers accountNotFound', async () => {
    const s = calendarStore('1.0', session);
    s.server.addEvent({ id: 'e1', title: 'Meeting' });
    await s.engine.requestSync();
    // The primary account comes first and fails, the shared one must still go.
    await setEvent(s, { update: { e1: { title: 'Primary' } } });
    await setEvent(s, { accountId: 'shared', update: { e1: { title: 'Shared' } } });
    const real = s.server.request.bind(s.server);
    s.server.request = async (calls: MethodCall[]) => {
      if (calls[0][1].accountId === JMAP_ACCOUNT && calls[0][0] === 'CalendarEvent/changes') {
        return { methodResponses: [['error', { type: 'accountNotFound' }, calls[0][2]]] };
      }
      return real(calls);
    };
    await flush(s);
    expect(s.server.events.get('e1')?.title).toBe('Shared');
    expect(pending(s).map((row) => JSON.parse(row.patch))).toEqual([{ title: 'Primary' }]);
  });

  it('keeps a waiting change of an account that only an old session does not list', async () => {
    const s = calendarStore('1.0', session);
    s.server.addEvent({ id: 'e1', title: 'Meeting' });
    await s.engine.requestSync();
    s.engine.setOnline(false);
    await setEvent(s, { accountId: 'shared', update: { e1: { title: 'Shared' } } });
    s.engine.setSession(CALENDAR_SESSION);
    s.server.sessionState = 'session2';
    s.engine.setOnline(true);
    await flush(s);
    expect(await conflicts(s)).toEqual([]);
    expect(s.server.events.get('e1')?.title).toBe('Shared');
  });

  it('forgets an account the session no longer lists, and its reminders', async () => {
    const s = calendarStore('1.0', session);
    s.server.addEvent({
      id: 'e1',
      start: '2026-11-10T10:00:00',
      alerts: { a: { '@type': 'Alert', action: 'display', trigger: { '@type': 'OffsetTrigger', offset: '-PT15M' } } },
    });
    await s.engine.requestSync();
    // The same uid in both accounts rings once, from the account asked for:
    // the shared one for as long as it has the event.
    const options = { from: Date.UTC(2026, 10, 10), to: Date.UTC(2026, 10, 11), timeZone: 'Europe/Berlin', prefer: 'shared' };
    expect(listUpcomingAlerts(s.db, options).map((alert) => alert.jmap)).toEqual(['shared']);
    s.engine.setSession(CALENDAR_SESSION);
    await s.engine.requestSync();
    expect(s.db.all("SELECT 1 FROM calendar_event WHERE jmap = 'shared'")).toEqual([]);
    expect(s.db.all("SELECT 1 FROM object WHERE jmap = 'shared'")).toEqual([]);
    expect(listUpcomingAlerts(s.db, options).map((alert) => alert.jmap)).toEqual([JMAP_ACCOUNT]);
  });
});

describe('reminder keys', () => {
  it('stay the same when a stand-in becomes real', async () => {
    const s = await synced();
    await setEvent(s, { create: { c: { ...NEW, alerts: { a: { '@type': 'Alert', action: 'display', trigger: { '@type': 'OffsetTrigger', offset: '-PT15M' } } } } } });
    const options = { from: Date.UTC(2026, 10, 20), to: Date.UTC(2026, 10, 21), timeZone: 'Europe/Berlin' };
    const [before] = listUpcomingAlerts(s.db, options);
    await flush(s);
    const [after] = listUpcomingAlerts(s.db, options);
    expect(before.baseEventId).toMatch(/^local-/);
    expect(after.baseEventId).not.toMatch(/^local-/);
    expect(after.key).toBe(before.key);
  });

  it('differ between two accounts holding the same id', async () => {
    const s = calendarStore('1.0', {
      ...CALENDAR_SESSION,
      accounts: { ...CALENDAR_SESSION.accounts, shared: { name: 'shared', isPersonal: false, accountCapabilities: { [CAL]: {} } } },
    });
    s.server.addEvent({ id: 'e1', start: '2026-11-10T10:00:00', alerts: { a: { '@type': 'Alert', action: 'display', trigger: { '@type': 'OffsetTrigger', offset: '-PT15M' } } } });
    await s.engine.requestSync();
    const day = { from: Date.UTC(2026, 10, 10), to: Date.UTC(2026, 10, 11), timeZone: 'Europe/Berlin' };
    // The same uid too: one meeting, which rings once, under the key of the account it rings from.
    const [own, ...moreOwn] = listUpcomingAlerts(s.db, { ...day, prefer: JMAP_ACCOUNT });
    const [shared, ...moreShared] = listUpcomingAlerts(s.db, { ...day, prefer: 'shared' });
    expect([...moreOwn, ...moreShared]).toEqual([]);
    expect(own.key).not.toBe(shared.key);
    // Only the id in common: two events, which both ring. The fake server has one
    // set of events, so the second account's gets its own uid here.
    s.db.run("UPDATE calendar_event SET json = json_set(json, '$.uid', 'other@example.org') WHERE jmap = 'shared'");
    const alerts = listUpcomingAlerts(s.db, day);
    expect(alerts.map((alert) => alert.jmap).sort()).toEqual([JMAP_ACCOUNT, 'shared'].sort());
    expect(alerts[0].baseEventId).toBe(alerts[1].baseEventId);
    expect(alerts[0].key).not.toBe(alerts[1].key);
  });
});

describe('creates through the real client', () => {
  let w: Wire;
  afterEach(() => w?.restore());

  async function online() {
    w = wire(new FakeCalendarJmap('1.0'), [calendarArea], NOW);
    await w.engine.requestSync();
    return w.newClient();
  }
  const created = () => w.sent.flatMap(([name, args]) => (name === 'CalendarEvent/set' ? Object.values((args.create ?? {}) as Record<string, { uid?: string }>) : []));

  it('createCalendarEvent has a uid on its first send, and a lost answer does not duplicate', async () => {
    const client = await online();
    w.server.loseNextSetResponse = true;
    const event = await client.createCalendarEvent({ ...NEW } as Partial<CalendarEvent>);
    expect(created()[0].uid).toBeTruthy();
    expect(event.id).toMatch(/^local-/);
    expect(w.server.events.size).toBe(1);
    await flush(w);
    expect(w.server.events.size).toBe(1);
    expect(await conflicts(w)).toEqual([]);
    expect(pending(w)).toEqual([]);
  });

  it('batchCreateCalendarEvents does the same, which covers import', async () => {
    const client = await online();
    w.server.loseNextSetResponse = true;
    const result = await client.batchCreateCalendarEvents([{ ...NEW } as Partial<CalendarEvent>, { ...NEW, title: 'Two' } as Partial<CalendarEvent>]);
    expect(result.created).toHaveLength(2);
    expect(created().every((event) => event.uid)).toBe(true);
    expect(w.server.events.size).toBe(2);
    await flush(w);
    expect(w.server.events.size).toBe(2);
    expect(await conflicts(w)).toEqual([]);
  });

  it('createCalendarTask does the same', async () => {
    const client = await online();
    w.server.loseNextSetResponse = true;
    await client.createCalendarTask({ title: 'Task', calendarIds: { cal1: true }, due: '2026-12-01T10:00:00' });
    expect(created()[0].uid).toBeTruthy();
    await flush(w);
    expect(w.server.events.size).toBe(1);
  });

  it('keeps a uid the caller chose', async () => {
    const client = await online();
    await client.createCalendarEvent({ ...NEW, uid: 'chosen@example.org' } as Partial<CalendarEvent>);
    expect(created()[0].uid).toBe('chosen@example.org');
  });
});
