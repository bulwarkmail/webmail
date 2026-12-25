/** A store with reminders on a clock the test moves. */

import { DEFAULT_SCOPE } from '../../area';
import { calendarArea } from '../../calendar';
import { AccountEngine } from '../../engine/account-engine';
import { remindersArea } from '../../reminders';
import type { TickResult } from '../../reminders/ledger';
import type { StorageAdapter } from '../../storage';
import { CALENDAR_SESSION, FakeCalendarJmap, type StalwartVersion } from './fake-calendar';
import { openMemoryStore } from './node-adapter';

export const MIN = 60_000;
/** 10:00 in Berlin on 2026-11-10, a Tuesday. The events' alert goes 15 minutes before. */
export const START = Date.UTC(2026, 10, 10, 9);
export const FIRE = START - 15 * MIN;
export const ALERT = { '@type': 'Alert', action: 'display', trigger: { '@type': 'OffsetTrigger', offset: '-PT15M' } };
export const PARAMS = { timeZone: 'Europe/Berlin', tasks: true };

export interface Rig {
  server: FakeCalendarJmap;
  db: StorageAdapter;
  engine: AccountEngine;
  now: number;
  /** What a tab, a window or the next start of the app asks. */
  tick(params?: Partial<typeof PARAMS> & { muted?: boolean }): Promise<TickResult>;
  call<T>(name: string, params?: unknown): Promise<T>;
  restart(): void;
}

function makeEngine(rig: Pick<Rig, 'server' | 'db' | 'now'>): AccountEngine {
  return new AccountEngine({
    account: 'a@fake.test',
    db: rig.db,
    session: CALENDAR_SESSION,
    transport: rig.server,
    areas: [calendarArea, remindersArea],
    scope: DEFAULT_SCOPE,
    now: () => rig.now,
    sleep: async () => {},
  });
}

export function reminderRig(version: StalwartVersion = '1.0', startAt = FIRE - 60 * MIN): Rig {
  const rig = {
    server: new FakeCalendarJmap(version),
    db: openMemoryStore(),
    now: startAt,
  } as Rig;
  rig.engine = makeEngine(rig);
  rig.call = <T,>(name: string, params?: unknown) => rig.engine.areaCall(name, params) as Promise<T>;
  rig.tick = (params = {}) => rig.call<TickResult>('reminders.tick', { ...PARAMS, ...params });
  rig.restart = () => {
    rig.engine = makeEngine(rig);
  };
  return rig;
}

/** Synced, with a first check done, so the store has been watching since before the alert. */
export async function synced(rig: Rig): Promise<Rig> {
  await rig.engine.requestSync();
  await rig.tick();
  return rig;
}

/** An event at START with one alert, at FIRE. */
export function event(partial: Record<string, unknown> = {}) {
  return { id: 'e1', uid: 'uid-1', title: 'Standup', start: '2026-11-10T10:00:00', timeZone: 'Europe/Berlin', duration: 'PT30M', alerts: { a: ALERT }, ...partial };
}
