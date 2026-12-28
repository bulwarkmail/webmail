/** A store with the calendar on a FakeCalendarJmap, and the calls the tests make on it. */

import { expect } from 'vitest';
import { DEFAULT_SCOPE, type StoreEvent } from '../../area';
import { calendarArea } from '../../calendar';
import type { CalendarConflict } from '../../calendar/writes';
import { AccountEngine } from '../../engine/account-engine';
import type { MethodCall } from '../../engine/transport';
import { CALENDAR_SESSION, FakeCalendarJmap, type StalwartVersion } from './fake-calendar';
import { JMAP_ACCOUNT } from './fake-jmap';
import { openMemoryStore } from './node-adapter';

export const NOW = Date.UTC(2026, 10, 3, 12);

export function calendarStore(version: StalwartVersion = '1.0', session = CALENDAR_SESSION, scope = DEFAULT_SCOPE) {
  const server = new FakeCalendarJmap(version);
  const db = openMemoryStore();
  const events: StoreEvent[] = [];
  const engine = new AccountEngine({
    account: 'a@fake.test',
    db,
    session,
    transport: server,
    areas: [calendarArea],
    scope,
    emit: (event) => events.push(event),
    now: () => NOW,
    sleep: async () => {},
  });
  return { server, db, engine, events };
}

export type CalendarStore = ReturnType<typeof calendarStore>;
type WithEngine = Pick<CalendarStore, 'engine'>;

export async function call(s: WithEngine, name: string, args: Record<string, unknown>) {
  // A companion call: the engine answers null when nothing at all could be answered.
  const response = await s.engine.answer([
    [name, { accountId: JMAP_ACCOUNT, ...args }, 'x'],
    ['CalendarEventNotification/get', { accountId: JMAP_ACCOUNT, ids: [] }, 'y'],
  ]);
  return response!.methodResponses[0];
}

export async function queryIds(s: WithEngine, args: Record<string, unknown> = {}): Promise<string[]> {
  const [name, result] = await call(s, 'CalendarEvent/query', args);
  expect(name, JSON.stringify(result)).toBe('CalendarEvent/query');
  return result.ids;
}

export async function getOne(s: WithEngine, id: string, properties?: string[], timeZone?: string): Promise<Record<string, unknown> | undefined> {
  const [, result] = await call(s, 'CalendarEvent/get', { ids: [id], ...(properties ? { properties } : {}), ...(timeZone ? { timeZone } : {}) });
  return result.list[0];
}

export async function setEvent(s: WithEngine, args: Record<string, unknown>) {
  const [name, result] = await call(s, 'CalendarEvent/set', args);
  expect(name).toBe('CalendarEvent/set');
  return result;
}

export const flush = (s: WithEngine) => s.engine.areaCall('calendar.flush', undefined) as Promise<{ sent: number; conflicts: number; pending: number }>;
export const conflicts = (s: WithEngine) => s.engine.areaCall('calendar.conflicts', undefined) as Promise<CalendarConflict[]>;

/** The writes the server got, without the store's probe for synthetic ids. */
export const setCalls = (server: FakeCalendarJmap): MethodCall[] => server.calls
  .filter(([name, args]) => name === 'CalendarEvent/set' && !(args.update && 'h333333' in (args.update as object)));
